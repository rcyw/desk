---
title: '阿里云云盘 CSI：从 PVC 到 Pod 挂载'
description: 沿着阿里云 ACK 云盘的供给、Attach 和节点挂载流程，理解 PVC、StorageClass、CSI Controller 和 kubelet 的分工。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: '阿里云 ACK 使用动态云盘卷'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/use-dynamically-provisioned-disk-volumes/
  - label: 'Container Storage Interface Specification v1.12.0'
    url: https://github.com/container-storage-interface/spec/blob/v1.12.0/spec.md
    revision: 'v1.12.0'
  - label: 'Kubernetes StorageClass volume binding mode'
    url: https://kubernetes.io/docs/concepts/storage/storage-classes/#volume-binding-mode
  - label: 'Kubernetes Persistent Volumes'
    url: https://kubernetes.io/docs/concepts/storage/persistent-volumes/
---

本文沿着 PVC 到 Pod 的挂载链路，解释 CSI Controller、Node 插件和 kubelet 各自做什么，并给出常见故障的排查入口。计算节点与块存储的背景见 [阿里云 ECS 与云盘：从虚拟化到 Pod 存储](../ecs-cloud-disk-and-virtualization/)。

## 1. 先一句话理解 CSI

**CSI，全称 Container Storage Interface，本质是 Kubernetes 和外部存储系统之间的一套标准接口。**

也就是说，Kubernetes 自己不直接懂“阿里云云盘、AWS EBS、Ceph RBD、NAS、OSS”这些具体存储怎么创建、挂载、扩容、卸载。它只定义一套标准动作：

```text
我要一个盘
把这个盘挂到某个节点
把这个盘格式化 / mount 到 Pod 可用的位置
Pod 不用了就卸载
PVC 删除了就释放后端存储
```

具体怎么调用云厂商 API、怎么 attach、怎么 mount，由 **CSI Driver** 实现。

你可以把 CSI 理解成：

```text
Kubernetes 存储插件标准化接口
```

类似 Go interface：

```go
type StorageDriver interface {
    CreateVolume()
    DeleteVolume()
    ControllerPublishVolume() // attach
    ControllerUnpublishVolume()
    NodeStageVolume()
    NodePublishVolume()       // mount 到 Pod
    NodeUnpublishVolume()
}
```

不同云厂商只要实现这套接口，Kubernetes 就可以用统一的 PVC / PV / StorageClass 模型来管理存储。

---

## 2. 为什么需要 CSI？

早期 Kubernetes 内置了很多存储插件，比如 AWS EBS、GCE PD、Ceph、NFS 等。问题是：

```text
每接入一种存储，就要改 Kubernetes 核心代码
```

这会导致几个问题：

```text
Kubernetes 核心越来越臃肿
云厂商存储能力迭代慢
插件和 Kubernetes 版本强绑定
Bug 修复需要跟 Kubernetes 发版节奏
```

CSI 解决的问题就是：

```text
把存储厂商逻辑从 Kubernetes 核心中解耦出去
```

Kubernetes 只保留通用控制逻辑，具体存储实现由独立的 CSI Driver 提供。

所以 CSI 的本质不是“某一种存储”，而是：

```text
Kubernetes 与外部存储系统交互的协议 / 标准 / 插件机制
```

---

## 3. 云盘 CSI 是什么？

**云盘 CSI，就是一个实现了 CSI 标准的云盘驱动。**

比如阿里云云盘 CSI，本质上负责把 Kubernetes 的 PVC 需求翻译成阿里云云盘相关操作。

例如你写：

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data-mysql
spec:
  accessModes:
    - ReadWriteOnce
  storageClassName: alicloud-disk-essd
  resources:
    requests:
      storage: 100Gi
```

Kubernetes 看到这个 PVC 后，不会自己去调用阿里云 API，而是通过 CSI 体系，把请求交给阿里云 CSI Driver。

阿里云 CSI Driver 可能会做这些事：

```text
调用阿里云 ECS / 云盘 API 创建一块 ESSD 云盘
把云盘 attach 到目标 ECS 节点
在节点上发现对应块设备
格式化成 ext4 / xfs
mount 到 kubelet 指定路径
最终 bind mount 到 Pod 容器目录
```

---

## 4. CSI 的核心组件：Controller + Node

CSI Driver 通常分成两类组件：

```text
Controller 侧组件
Node 侧组件
```

可以这样理解：

```text
Controller：负责云资源生命周期
Node：负责节点本地挂载
```

---

### 4.1 Controller 侧负责什么？

Controller 侧一般运行在集群中，通常是 Deployment。

它主要负责：

```text
CreateVolume      创建云盘
DeleteVolume      删除云盘
AttachVolume      把云盘挂到某个 ECS 节点
DetachVolume      从 ECS 节点卸载云盘
ExpandVolume      扩容云盘
CreateSnapshot    创建快照
DeleteSnapshot    删除快照
```

对于阿里云云盘来说，Controller 侧本质上就是：

```text
Kubernetes CSI 请求 → 阿里云 OpenAPI / ECS 云盘 API
```

例如：

```text
PVC 创建
  ↓
external-provisioner 观察到 PVC
  ↓
调用 CSI Controller CreateVolume
  ↓
阿里云 CSI Driver 调用阿里云 API 创建云盘
  ↓
返回 volumeID
  ↓
Kubernetes 创建 PV
```

---

### 4.2 Node 侧负责什么？

Node 侧通常是 DaemonSet，每个节点上跑一个。

它主要负责：

```text
NodeStageVolume     节点级准备，比如格式化、mount 到 staging path
NodePublishVolume   把 volume bind mount 到 Pod 目录
NodeUnpublishVolume 从 Pod 目录卸载
NodeUnstageVolume   从节点 staging path 卸载
```

也就是说，**Controller 负责“云上资源动作”，Node 负责“本机 Linux mount 动作”。**

对 Linux 视角来说，Node 侧会涉及：

```text
/dev/disk/by-id/xxx
mkfs.ext4 / mkfs.xfs
mount
bind mount
umount
```

---

## 5. 一次 PVC 到 Pod 挂载的完整流程

以下以文件系统模式和 `Immediate` 绑定的阿里云云盘为例。示例假定集群中的 `alicloud-disk-essd` StorageClass 使用 `Immediate`。运行前请查看该 StorageClass 的实际绑定模式。延迟绑定的流程见第 10 节。

你创建一个 PVC：

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: disk-data
spec:
  storageClassName: alicloud-disk-essd
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 100Gi
```

整体链路大概是：

```text
用户创建 PVC
  ↓
kube-controller-manager 发现 PVC 没有绑定 PV
  ↓
external-provisioner 监听 PVC
  ↓
根据 StorageClass 找到对应 CSI Driver
  ↓
调用 CSI CreateVolume
  ↓
阿里云 CSI Controller 调用阿里云 API 创建云盘
  ↓
创建成功后返回 volumeID
  ↓
Kubernetes 创建 PV，并与 PVC 绑定
  ↓
Pod 使用这个 PVC
  ↓
scheduler 调度 Pod 到某个节点
  ↓
external-attacher 调用 ControllerPublishVolume
  ↓
阿里云 CSI Controller 调用阿里云 API attach 云盘到 ECS
  ↓
目标节点上出现块设备
  ↓
kubelet 调用 CSI NodeStageVolume
  ↓
节点把文件系统挂载到 staging path，新空盘按需格式化
  ↓
kubelet 调用 CSI NodePublishVolume
  ↓
bind mount 到 Pod 的 volume 目录
  ↓
容器内看到挂载目录
```

可以画成这样：

```text
PVC
 ↓
StorageClass
 ↓
CSI Controller
 ↓
阿里云云盘 API
 ↓
Cloud Disk 创建
 ↓
PV 绑定
 ↓
Pod 调度到 Node
 ↓
Attach 云盘到 ECS
 ↓
Node CSI Plugin
 ↓
Linux mount / bind mount
 ↓
容器内目录可用
```

---

## 6. 云盘 CSI 的本质

云盘 CSI 的本质可以分成三层。

---

### 第一层：Kubernetes API 抽象

用户看到的是：

```text
PVC
PV
StorageClass
VolumeSnapshot
```

用户不需要关心云盘 ID、ECS 实例 ID、设备路径、mount 细节。

例如：

```yaml
storageClassName: alicloud-disk-essd
resources:
  requests:
    storage: 100Gi
```

这就是声明式意图：

```text
我需要一块 100Gi 的持久化块存储
```

---

### 第二层：CSI 标准接口

Kubernetes 把这个意图转成 CSI 调用：

```text
CreateVolume
ControllerPublishVolume
NodeStageVolume
NodePublishVolume
```

这就是标准化接口层。

---

### 第三层：云厂商实现

阿里云 CSI Driver 把 CSI 调用转成阿里云真实动作：

```text
创建 ESSD 云盘
查询云盘状态
Attach 到 ECS
等待设备出现
格式化文件系统
mount 到节点
bind mount 到 Pod
扩容云盘
创建快照
删除云盘
```

所以一句话总结：

```text
云盘 CSI 的本质 = Kubernetes 存储抽象 + CSI 标准接口 + 云厂商 API + Linux 本地挂载能力
```

---

## 7. 阿里云 CSI 具体支持什么？

在 ACK 场景下，阿里云 CSI 不是只支持云盘。ACK 通过 CSI 集成了多种存储，包括：

```text
Cloud Disk 云盘
NAS
OSS
CPFS
```

其中：

- 云盘是块存储，通常用于数据库、中间件、单副本有状态服务等。
- NAS 是文件存储，适合多 Pod 共享读写。
- OSS 更偏对象存储。
- CPFS 偏高性能并行文件系统。

---

## 8. 云盘、NAS、OSS 的 CSI 本质差异

虽然都叫 CSI，但底层完全不同。

### 8.1 云盘 CSI

云盘是块设备。

类似：

```text
/dev/vdb
/dev/disk/by-id/xxx
```

使用方式通常是：

```text
先 attach 到 ECS
新空盘按需格式化
再 mount
```

特点：

```text
性能高
适合数据库
一般 ReadWriteOnce
通常同一时刻只能挂到一个节点
```

---

### 8.2 NAS CSI

NAS 是文件存储。

它不是 attach 一块盘，而是类似：

```text
mount -t nfs xxx:/path /mnt/xxx
```

特点：

```text
多个 Pod 可以共享
适合共享文件、配置、模型文件、用户上传内容
性能通常不如本地块存储 / 高性能云盘
```

---

### 8.3 OSS CSI

OSS 是对象存储。

它不是传统 POSIX 文件系统，CSI 挂载时通常会通过类似 FUSE 的方式把对象存储“伪装”成文件系统。

特点：

```text
容量大
成本低
适合对象数据
不适合强 POSIX 语义场景
不适合高频小文件随机写
```

所以：

```text
云盘 CSI：块设备 → 格式化 → mount
NAS CSI：远程文件系统 → NFS mount
OSS CSI：对象存储 → FUSE 类挂载
```

---

## 9. StorageClass 在这里起什么作用？

StorageClass 是“存储模板”。

比如阿里云云盘 StorageClass 里会定义：

```text
用什么类型的云盘
在哪个 zone 创建
是否允许扩容
回收策略是什么
绑定模式是什么
文件系统类型是什么
```

你可以把它理解成：

```text
PVC 只说我要多大
StorageClass 说具体怎么创建
CSI Driver 负责真正创建
```

例如逻辑上是：

```text
PVC:
  我要 100Gi

StorageClass:
  用 ESSD
  PL1
  ext4
  删除 PVC 时删除云盘
  延迟到 Pod 调度后再创建

CSI Driver:
  调阿里云 API 真正创建
```

---

## 10. WaitForFirstConsumer 很重要

对于云盘 CSI，一个非常关键的点是：

```text
云盘有可用区限制
```

比如云盘在杭州可用区 H 创建，它通常只能挂载到同可用区的 ECS 节点。

所以如果 PVC 创建时就立刻创建云盘，可能会出现：

```text
云盘创建在 zone-a
Pod 被调度到 zone-b
结果无法 attach
```

为了解决这个问题，StorageClass 经常使用：

```yaml
volumeBindingMode: WaitForFirstConsumer
```

意思是：

```text
不要 PVC 一创建就马上创建云盘
等 Pod 被调度时，结合 Pod 目标节点的 zone 再创建云盘
```

这样可以避免云盘和节点可用区不匹配。

这是理解云盘 CSI 的核心点之一：

```text
云盘不是全局随便挂的，它和节点所在可用区强相关
```

---

## 11. attach 和 mount 的区别

这个非常重要。

### attach 是云平台动作

例如：

```text
把云盘 disk-xxx 挂载到 ECS 实例 i-xxx
```

这个动作发生在阿里云控制面。

对应 CSI：

```text
ControllerPublishVolume
```

---

### mount 是节点 Linux 动作

下面是节点侧动作的示意。只有在确认设备是需要初始化的新空盘时才运行 `mkfs`。已有文件系统的盘直接挂载。

```text
mkfs.ext4 /dev/vdb
mount /dev/vdb /var/lib/kubelet/plugins/kubernetes.io/csi/...
```

这个动作发生在 ECS 节点本机。

对应 CSI：

```text
NodeStageVolume
NodePublishVolume
```

所以：

```text
attach 解决“这块云盘属于这个节点”
mount 解决“这个节点上的目录能访问这块盘”
```

---

## 12. kubelet 在 CSI 中扮演什么角色？

kubelet 是节点上的执行者。

当 Pod 被调度到某个节点后，kubelet 会负责准备这个 Pod 的 volume。

简化过程：

```text
kubelet 收到 Pod
  ↓
发现 Pod 需要 PVC
  ↓
等待 PV attach 完成
  ↓
调用节点上的 CSI socket
  ↓
执行 NodeStageVolume / NodePublishVolume
  ↓
启动容器
```

CSI Node Plugin 一般会在节点上暴露 Unix Socket，例如：

```text
/var/lib/kubelet/plugins/<driver-name>/csi.sock
```

kubelet 通过这个 socket 调用 CSI Node 服务。

---

## 13. external-provisioner、external-attacher 是什么？

CSI Driver 旁边通常会跑一些 sidecar 容器。

常见有：

```text
external-provisioner
external-attacher
external-resizer
external-snapshotter
node-driver-registrar
```

它们的作用是把 Kubernetes API 事件转成 CSI 调用。

例如：

```text
external-provisioner:
  watch PVC
  调 CreateVolume

external-attacher:
  watch VolumeAttachment
  调 ControllerPublishVolume

external-resizer:
  watch PVC 扩容
  调 ControllerExpandVolume / NodeExpandVolume

node-driver-registrar:
  把 CSI Driver 注册给 kubelet
```

所以完整结构大概是：

```text
Kubernetes API Server
        ↑
        |
external-provisioner / attacher / resizer
        |
        ↓
CSI Controller Plugin
        |
        ↓
阿里云 OpenAPI
```

Node 侧：

```text
kubelet
  ↓
CSI socket
  ↓
CSI Node Plugin
  ↓
Linux mount / umount
```

---

## 14. 云盘 CSI 和传统 in-tree volume plugin 的区别

以前可能是：

```text
Kubernetes 核心代码内置 aliyun disk / aws ebs / gce pd 逻辑
```

CSI 之后变成：

```text
Kubernetes 核心只认 CSI
具体云厂商逻辑放到独立 CSI Driver
```

好处是：

```text
云厂商可以独立发版
不用等 Kubernetes 核心版本
功能演进更快
兼容多种 Kubernetes 发行版
问题定位边界更清晰
```

这和 CNI 很像。

你可以类比：

```text
CNI：Kubernetes 不关心具体网络怎么建，交给网络插件
CSI：Kubernetes 不关心具体存储怎么建，交给存储插件
CRI：Kubernetes 不关心容器怎么跑，交给容器运行时
```

也就是：

```text
CRI → 容器运行时接口
CNI → 网络接口
CSI → 存储接口
```

---

## 15. 从 Linux 角度看云盘 CSI

如果你从节点上看，云盘 CSI 最后一定会落到 Linux 的块设备和挂载系统上。

大致类似：

```text
阿里云云盘 attach 到 ECS
  ↓
节点出现 /dev/vdX 或 /dev/disk/by-id/xxx
  ↓
CSI Node Plugin 发现设备
  ↓
如果首次使用，执行 mkfs
  ↓
mount 到 kubelet staging path
  ↓
bind mount 到 Pod volume path
  ↓
容器内看到 /data
```

容器里看到的是：

```bash
/data
```

宿主机上可能对应：

```text
/var/lib/kubelet/pods/<pod-uid>/volumes/kubernetes.io~csi/<pvc-name>/mount
```

底层再 bind 到 CSI staging 目录。

所以本质不是神秘机制，而是：

```text
云厂商 attach + Linux mount + kubelet bind mount
```

---

## 16. PVC 删除时发生什么？

取决于 PV 的 `spec.persistentVolumeReclaimPolicy`。动态供给时，这个字段通常继承 StorageClass 的 `reclaimPolicy`。

### Delete

```yaml
reclaimPolicy: Delete
```

PVC 删除后：

```text
PVC 删除
  ↓
PV 释放
  ↓
external-provisioner 调 DeleteVolume
  ↓
CSI Driver 调阿里云 API 删除云盘
```

这种适合临时环境或自动化场景。

---

### Retain

```yaml
reclaimPolicy: Retain
```

PVC 删除后：

```text
PV 不自动删除后端云盘
数据保留
需要人工处理
```

这种适合重要数据，避免误删。

---

## 17. 云盘 CSI 的常见限制

云盘 CSI 最常见限制是：

```text
ReadWriteOnce
```

`ReadWriteOnce` 表示卷可以在单个节点上以读写方式挂载。同一节点上的多个 Pod 仍可能使用该卷。多节点并发写入需要云盘、驱动和上层文件系统或应用共同支持。

所以：

```text
MySQL / PostgreSQL / Redis 单实例：适合云盘
多个 Pod 共享文件：适合 NAS
对象数据归档：适合 OSS
高性能共享并行文件：考虑 CPFS
```

---

## 18. StatefulSet 和云盘 CSI 的关系

StatefulSet 经常和云盘 CSI 搭配。

例如：

```yaml
volumeClaimTemplates:
  - metadata:
      name: data
    spec:
      storageClassName: alicloud-disk-essd
      resources:
        requests:
          storage: 100Gi
```

如果 StatefulSet 有 3 个副本：

```text
mysql-0 → data-mysql-0 → 云盘 A
mysql-1 → data-mysql-1 → 云盘 B
mysql-2 → data-mysql-2 → 云盘 C
```

每个 Pod 有自己独立的 PVC 和云盘。

这就是有状态服务的核心：

```text
Pod 可以重建
但 PVC / 云盘 / 数据保留
```

如果 `mysql-0` 挂了，被重新调度到另一个节点：

```text
旧节点 detach 云盘
新节点 attach 云盘
新节点 mount
mysql-0 恢复使用原来的数据
```

---

## 19. 故障排查应该看哪里？

如果云盘 CSI 出问题，可以按链路排查。

### PVC 阶段

```bash
kubectl get pvc
kubectl describe pvc <name>
```

重点看：

```text
是否 Pending
StorageClass 是否存在
是否有 provision 失败事件
```

---

### PV 阶段

```bash
kubectl get pv
kubectl describe pv <pv-name>
```

重点看：

```text
是否绑定 PVC
volumeHandle / volumeID 是否存在
reclaimPolicy 是否符合预期
```

---

### Pod 阶段

```bash
kubectl describe pod <pod>
```

重点看事件：

```text
FailedAttachVolume
FailedMount
MountVolume.MountDevice failed
Unable to attach or mount volumes
```

---

### CSI Controller 日志

看创建、删除、attach、detach 相关问题：

```bash
kubectl -n kube-system logs deploy/<csi-controller> -c csi-plugin
kubectl -n kube-system logs deploy/<csi-controller> -c external-provisioner
kubectl -n kube-system logs deploy/<csi-controller> -c external-attacher
```

---

### CSI Node 日志

看节点 mount、格式化、设备发现问题：

```bash
kubectl -n kube-system logs ds/<csi-node> -c csi-plugin
```

---

### 节点上看设备和挂载

```bash
lsblk
blkid
mount | grep kubelet
findmnt
dmesg | tail -n 100
```

常见问题包括：

```text
云盘没有 attach 成功
节点上设备没出现
设备路径不对
文件系统格式化失败
mount 失败
Pod 目录 bind mount 失败
可用区不匹配
权限不足
云盘达到单节点挂载限制
```

---

## 20. 最后用一个类比总结

你可以把 Kubernetes 使用云盘 CSI 类比成“租仓库 + 搬到机器旁边 + 接到容器里”。

```text
PVC：
  我需要一个 100Gi 仓库

StorageClass：
  仓库类型要 ESSD，性能 PL1，删除策略是 Delete

CSI Controller：
  去阿里云控制台/API 创建仓库，并把仓库分配给某台机器

CSI Node：
  在这台机器上把仓库门打开，挂到指定目录

kubelet：
  把这个目录放进 Pod 的 /data

容器：
  直接读写 /data
```

所以最核心的一句话是：

```text
阿里云云盘 CSI 不是“存储本身”，而是 Kubernetes 操作阿里云云盘的一套驱动和桥梁。
```

更底层一点说：

```text
它把 PVC/PV/StorageClass 这些 Kubernetes 抽象，转换成阿里云云盘 API 调用和 Linux 节点上的 mount 操作。
```

---

## 核心总结

```text
CSI 是标准接口。
云盘 CSI 是实现这个接口的云盘驱动。
阿里云 CSI 是把 Kubernetes 存储请求转成阿里云云盘、NAS、OSS、CPFS 等真实存储操作的插件。
云盘 CSI 的本质是：云厂商 attach + Linux mount + kubelet bind mount。
```

想看 CSI 接口如何用于另一种存储架构，可以继续读 [Local Async CSI 设计：本地卷、异步同步与备份恢复](../local-async-csi-design/)。
