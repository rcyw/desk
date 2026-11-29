---
title: '阿里云 ECS 与云盘：从虚拟化到 Pod 存储'
description: 从 ECS 实例和云盘的关系出发，理解块设备如何 Attach 到节点、挂载到 Pod，以及虚拟机和容器各自位于哪一层。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: '阿里云 ECS 挂载数据盘'
    url: https://help.aliyun.com/zh/ecs/user-guide/attach-a-data-disk
  - label: 'Container Storage Interface Specification v1.12.0'
    url: https://github.com/container-storage-interface/spec/blob/v1.12.0/spec.md
    revision: 'v1.12.0'
  - label: 'Kubernetes StorageClass volume binding mode'
    url: https://kubernetes.io/docs/concepts/storage/storage-classes/#volume-binding-mode
---

本文先梳理 ECS、云盘和 Pod 的关系，说明云盘为什么需要先 Attach 到节点，再由 Linux 挂载。后半部分对照虚拟机、容器和常见沙箱，补足这条存储路径所处的运行环境。

熟悉 ECS 与云盘的读者可以直接读 [阿里云云盘 CSI：从 PVC 到 Pod 挂载](../aliyun-cloud-disk-csi/)。

---

## 1. ECS 是什么？

ECS 全称是 **Elastic Compute Service**，可以理解为阿里云提供的一种 **云服务器实例**。

从用户视角看，ECS 通常就是一台可以远程登录、安装软件、运行服务的服务器。

例如你购买一台 ECS 时，会选择：

```text
实例规格：2C4G / 4C8G / 8C16G
操作系统：Alibaba Cloud Linux / Ubuntu / CentOS / Windows
磁盘：系统盘 + 数据盘
网络：VPC / vSwitch / 安全组 / 公网 IP
```

如果你选择 Linux 镜像，那么登录进去之后，它就像一台普通 Linux 机器：

```bash
ssh root@x.x.x.x
uname -a
ip addr
df -h
systemctl status kubelet
```

所以可以先简单理解为：

> **ECS = 阿里云上的一台云服务器。**

---

## 2. ECS 是 Linux 虚拟机吗？

大多数情况下，可以这样理解：

> **ECS 通常是运行在阿里云物理服务器上的虚拟机。**

也就是：

```text
阿里云物理服务器
  └── 虚拟化层 / 云平台调度层
        ├── ECS 实例 A
        ├── ECS 实例 B
        └── ECS 实例 C
```

每个 ECS 实例拥有自己看到的：

```text
vCPU
内存
虚拟网卡
系统盘
数据盘
操作系统
网络配置
安全组规则
```

如果 ECS 上运行的是 Linux，那么对用户来说，它就是一台 Linux 服务器。

不过更准确地说：

> **ECS 不是 Linux 本身，而是云平台提供的一台计算实例；Linux 是运行在 ECS 里的操作系统。**

---

## 3. ECS 是物理机吗？

一般不是。

ECS 背后一定运行在真实物理服务器上，但用户通常不直接使用那台物理机，而是使用云平台虚拟化出来的计算实例。

可以这样理解：

```text
真实物理机
  └── Hypervisor / 云平台虚拟化层
        └── ECS 虚拟机
              └── Linux / Windows 操作系统
```

所以 ECS 和物理机的关系是：

```text
物理机：真实硬件资源
ECS：从物理机资源中虚拟化出来的云服务器实例
```

---

## 4. ECS 和本地虚拟机有什么不同？

本地虚拟机，例如 VirtualBox / VMware：

```text
你的电脑
  └── VirtualBox / VMware
        └── Ubuntu VM
```

阿里云 ECS：

```text
阿里云数据中心
  └── 云平台
        ├── ECS
        ├── 云盘
        ├── VPC
        ├── 安全组
        ├── 快照
        ├── 镜像
        ├── 弹性 IP
        └── OpenAPI
```

二者都可以是虚拟机，但 ECS 多了很多云平台能力：

- API 创建 / 删除
- 弹性扩容
- 云盘挂载
- 快照备份
- 镜像管理
- 安全组控制
- VPC 网络接入
- 监控告警
- Kubernetes 节点接入

所以：

> **ECS 可以理解为云厂商托管和管理的虚拟机。**

---

## 5. 在 Kubernetes 中，ECS 是什么角色？

在阿里云 ACK 或自建 Kubernetes 集群中，一台 ECS 通常就是一个 Kubernetes Node。

关系如下：

```text
阿里云物理机
  └── ECS 实例
        └── Linux OS
              └── kubelet / containerd
                    └── Kubernetes Node
                          └── Pod
```

所以在 K8s 语境中：

```text
ECS 实例 ≈ Kubernetes Worker Node 所在的云服务器
```

如果你创建一个 ACK 节点池，节点池里的节点大多数情况下就是 ECS 实例。

---

## 6. 云盘是什么？

云盘可以理解为云厂商提供的一块 **云上块存储设备**。

但要注意：

> **云盘不一定是一块独占的物理硬盘，而是云平台抽象出来的一块持久化块存储。**

从 ECS 内部看，它表现为一块普通块设备：

```text
/dev/vdb
/dev/xvdb
/dev/disk/by-id/xxx
```

从云平台视角看，它可能来自一个分布式存储系统：

```text
底层物理磁盘集群
  └── 分布式存储系统
        └── 云盘 Volume
              └── Attach 到 ECS
                    └── Linux 看到 /dev/vdb
```

所以可以这样理解：

```text
云盘的本质：云平台提供的虚拟块存储
云盘的表现：ECS 里的一个块设备
云盘的使用方式：Attach 到 ECS 后再格式化、挂载
```

---

## 7. 云盘为什么需要 Attach？

因为云盘不是天然就在某台 ECS 上可见。

云盘需要先通过云平台 API 挂载到某台 ECS，Linux 内核才能看到对应块设备。

可以类比成插移动硬盘：

```text
插入移动硬盘
  ≈ Attach 云盘到 ECS

/dev/sdb 出现
  ≈ Linux 看到块设备

mkfs.ext4 /dev/sdb
  ≈ 仅在没有文件系统的新空盘上初始化文件系统

mount /dev/sdb /mnt/data
  ≈ 挂载文件系统

umount /mnt/data
  ≈ 卸载

拔出移动硬盘
  ≈ Detach 云盘
```

云盘的真实流程更像：

```text
阿里云云盘
  ↓ Attach
ECS 实例
  ↓ Linux 发现块设备
/dev/vdb
  ↓ mkfs / mount
宿主机目录
  ↓ bind mount
Pod 容器目录
```

所以：

> **Attach 的作用是让某台 ECS 能够看到这块云盘对应的块设备。**

---

## 8. CSI 是什么？

CSI 全称是 **Container Storage Interface**。

它是 Kubernetes 和外部存储系统之间的标准接口。

Kubernetes 本身不直接内置所有云厂商的存储逻辑，而是通过 CSI 插件调用具体存储系统的能力。

对于阿里云云盘来说：

```text
Kubernetes
  ↓ CSI 接口
阿里云 CSI Plugin
  ↓ 阿里云 OpenAPI
阿里云云盘服务
```

CSI 插件负责完成：

- 创建云盘
- 删除云盘
- Attach 云盘到 ECS
- Detach 云盘
- 在 Node 上等待块设备出现
- 格式化文件系统
- mount 到宿主机
- bind mount 到 Pod
- 扩容
- 快照等操作

---

## 9. CSI 云盘的核心流程

以文件系统模式和 `Immediate` 绑定为例。使用 `WaitForFirstConsumer` 时，云盘供给会等到调度器根据 Pod 的约束选出候选节点，再在相应拓扑下创建云盘。

```text
PVC
 ↓
CSI Controller 创建云盘
 ↓
Pod 被调度到某个 Node / ECS
 ↓
CSI Controller Attach 云盘到这个 ECS
 ↓
ECS Linux 内核发现新的块设备
 ↓
CSI Node 插件等待设备路径出现
 ↓
新空盘需要时才 mkfs
 ↓
mount 到 kubelet staging 目录
 ↓
bind mount 到 Pod 目录
 ↓
容器内使用
```

更贴近 CSI 标准接口的流程是：

```text
CreateVolume
  创建云盘

ControllerPublishVolume
  Attach 云盘到 ECS Node

NodeStageVolume
  在 Node 上格式化并挂载到 staging 目录

NodePublishVolume
  再挂载到 Pod 对应目录

NodeUnpublishVolume
  从 Pod 目录卸载

NodeUnstageVolume
  从 staging 目录卸载

ControllerUnpublishVolume
  Detach 云盘

DeleteVolume
  按 PV 回收策略删除云盘
```

---

## 10. NodeStageVolume 和 NodePublishVolume 的区别

这是 CSI 里非常重要的一层抽象。

### NodeStageVolume

作用：

```text
把真实块设备准备好，并挂载到一个 Node 级别的 staging 目录
```

例如：

```text
/dev/vdb
  ↓ mkfs.ext4，如果第一次使用
  ↓ mount
/var/lib/kubelet/plugins/kubernetes.io/csi/.../globalmount
```

它通常是 Node 级别的一次性准备。

### NodePublishVolume

作用：

```text
把 staging 目录再 bind mount 到具体 Pod 的 volume 目录
```

例如：

```text
/var/lib/kubelet/plugins/.../globalmount
  ↓ bind mount
/var/lib/kubelet/pods/<pod-uid>/volumes/kubernetes.io~csi/<volume>/mount
  ↓
容器内 /data
```

所以二者区别是：

```text
NodeStageVolume：准备设备，格式化，挂载到全局目录
NodePublishVolume：发布给某个具体 Pod 使用
```

---

## 11. 云盘、ECS、Pod 的完整关系

整体关系可以画成：

```text
阿里云物理数据中心
  └── 物理服务器
        └── 虚拟化 / 云平台
              └── ECS 实例
                    └── Linux 操作系统
                          └── kubelet / containerd
                                └── Pod
                                      └── 容器
```

云盘路径是：

```text
阿里云云盘
  └── Attach 到 ECS
        └── Linux 看到块设备
              └── CSI Node 格式化 / 挂载
                    └── kubelet bind mount
                          └── Pod 使用
```

一句话总结：

> **ECS 是计算节点，云盘是块存储资源，CSI 是 Kubernetes 调用云盘能力的标准驱动，Pod 最终通过挂载目录使用这块盘。**

---

## 12. VM 是什么？

VM 全称是 **Virtual Machine**，即虚拟机。

VM 属于一种经典的 **硬件级虚拟化 / 机器级虚拟化** 技术。

它的目标是在一台真实物理机上，虚拟出多台“看起来像真实机器”的计算机。

```text
物理机 Hardware
  └── Hypervisor / VMM
        ├── VM 1
        │    └── Guest OS: Ubuntu
        ├── VM 2
        │    └── Guest OS: Windows
        └── VM 3
             └── Guest OS: CentOS
```

每个 VM 都有自己看到的：

```text
虚拟 CPU
虚拟内存
虚拟磁盘
虚拟网卡
虚拟 BIOS/UEFI
Guest Kernel
Guest OS
```

所以 VM 的隔离边界很强，因为每个 VM 都有自己的完整操作系统内核。

---

## 13. 常见 VM 技术

常见的 VM 或虚拟化实现包括：

```text
KVM / QEMU
VMware
VirtualBox
Hyper-V
Xen
阿里云 ECS
AWS EC2
Google Compute Engine
```

阿里云 ECS、AWS EC2 这类云服务器，本质上通常就是云平台基于虚拟化技术提供出来的 VM 实例。

---

## 14. VM 和 Container 的区别

这是最核心的一组对比。

### VM：虚拟一台完整机器

```text
物理机
  └── Hypervisor
        └── VM
              └── Guest Kernel
                    └── 用户进程
```

### Container：隔离一组进程

```text
物理机
  └── Host Linux Kernel
        ├── Container A 进程
        ├── Container B 进程
        └── Container C 进程
```

容器没有自己的独立内核，它共享宿主机 Linux Kernel。

容器的本质是：

> **Linux 上一组被 namespace、cgroup、capability、seccomp 等机制隔离和限制的进程。**

### 对比表

| 对比项         | VM              | Container                |
| -------------- | --------------- | ------------------------ |
| 隔离层级       | 硬件 / 机器级   | 操作系统进程级           |
| 是否有独立内核 | 有 Guest Kernel | 没有，共享 Host Kernel   |
| 启动速度       | 相对慢          | 快                       |
| 资源开销       | 大              | 小                       |
| 隔离强度       | 强              | 相对弱                   |
| 镜像形态       | VM 镜像、云镜像 | OCI 镜像、Docker 镜像    |
| 典型产品       | ECS、EC2、KVM   | Docker、containerd、runc |

一句话：

> **VM 虚拟的是一台机器；容器隔离的是一组进程。**

---

## 15. runc 是什么？

runc 是 OCI runtime，用来创建 Linux 容器。

它不是 VM 虚拟化，而是基于 Linux 内核能力创建隔离进程。

它主要使用：

```text
namespace
cgroup
capability
seccomp
mount
pivot_root
```

架构如下：

```text
Linux Host
  └── containerd
        └── runc
              └── container process
```

所以：

> **runc 的本质是基于 Linux 内核机制创建容器进程。**

---

## 16. gVisor 是什么？

gVisor 不是传统 VM，也不是普通容器。

它的核心思想是在容器进程和宿主机 Linux Kernel 之间增加一个 **用户态内核**，用来拦截和处理系统调用。

普通 runc：

```text
Container App
  ↓ syscall
Host Linux Kernel
```

gVisor：

```text
Container App
  ↓ syscall
gVisor Sentry 用户态内核
  ↓ 受控访问
Host Linux Kernel
```

所以 gVisor 的本质是：

> **系统调用级沙箱 / 用户态内核虚拟化。**

它比 runc 隔离更强，但兼容性和性能通常会比 runc 差一些。

---

## 17. Kata Containers 是什么？

Kata Containers 是一种 **轻量级 VM 容器运行时**。

它把每个 Pod 或 Container 放进一个轻量 VM 里运行。

```text
Kubernetes Pod
  ↓
Kata Runtime
  ↓
Lightweight VM
  └── Guest Kernel
        └── Container Process
```

对比 runc：

```text
runc:
  Pod 直接跑在宿主机 Kernel 上

Kata:
  Pod 跑在轻量 VM 的 Guest Kernel 里
```

所以 Kata 的目标是：

> **让用户像使用容器一样使用，但底层隔离接近 VM。**

---

## 18. Firecracker 是什么？

Firecracker 是一种轻量级 VMM，用来启动 microVM。

它常用于 Serverless、多租户沙箱、短生命周期任务等场景。

```text
物理机
  └── KVM
        └── Firecracker microVM
              └── Guest Kernel
                    └── 应用 / 容器
```

可以把它理解成：

> **比传统 VM 更轻量、更快、更适合大规模沙箱场景的 VM 技术。**

---

## 19. QEMU 和 KVM 的关系

### KVM

KVM 是 Linux 内核里的虚拟化模块。

它负责利用 CPU 的硬件虚拟化能力，例如：

```text
Intel VT-x
AMD-V
ARM Virtualization Extensions
```

KVM 更靠近内核和硬件。

### QEMU

QEMU 可以模拟硬件设备，也可以做 CPU 模拟。

当 QEMU 配合 KVM 时：

```text
QEMU 负责设备模拟、VM 管理
KVM 负责 CPU / 内存虚拟化加速
```

整体结构：

```text
Linux Host
  └── QEMU 进程
        └── KVM 加速
              └── Guest VM
```

所以常见说法是：

> **QEMU + KVM = Linux 上非常常见的虚拟机方案。**

---

## 20. chroot 算虚拟化吗？

chroot 很轻量，它只是改变一个进程看到的根目录。

```text
普通进程看到：
/

chroot 后进程看到：
/some/rootfs 被当成 /
```

它只隔离文件系统视图，不隔离完整进程空间、网络、用户、IPC 等资源。

对比：

```text
chroot:
  只改变文件系统根目录

container:
  隔离 mount、pid、net、ipc、uts、user 等 namespace

VM:
  隔离完整机器
```

所以 chroot 更像容器技术的早期基础组件之一，而不是完整虚拟化方案。

---

## 21. 网络虚拟化是什么？

网络虚拟化的目标是：

> **在一套物理网络之上，抽象出多套逻辑网络。**

常见技术包括：

```text
VPC
vSwitch
VXLAN
VRF
Linux Bridge
OVS
CNI 网络
iptables NAT
```

例如阿里云 VPC：

```text
物理网络
  └── 云平台网络虚拟化
        ├── VPC A
        ├── VPC B
        └── VPC C
```

Kubernetes CNI 网络：

```text
Node 物理/虚拟网络
  └── CNI
        ├── Pod 网段
        ├── Service 网段
        ├── Overlay 网络
        └── NAT / 路由规则
```

网络虚拟化不是虚拟一台机器，而是虚拟网络拓扑和转发路径。

---

## 22. 存储虚拟化是什么？

存储虚拟化的目标是：

> **把底层复杂的物理磁盘、分布式存储、网络存储，抽象成用户可使用的块设备或文件系统。**

常见技术包括：

```text
云盘
Ceph RBD
LVM
CSI
NAS
OSS Fuse
```

云盘就是一个典型例子：

```text
底层物理磁盘集群
  └── 分布式存储系统
        └── 云盘 Volume
              └── Attach 到 ECS
                    └── /dev/vdb
```

用户看到的是：

```bash
/dev/vdb
```

但背后可能包含：

```text
多副本
分布式存储
网络访问
快照
备份
QoS
迁移
故障恢复
```

所以：

> **云盘不是简单的一块物理硬盘，而是云平台暴露出来的块存储抽象。**

---

## 23. 几类虚拟化技术总览

可以按照“虚拟化的对象”来理解：

| 技术        | 虚拟化对象          | 用户看到什么      | 典型例子         |
| ----------- | ------------------- | ----------------- | ---------------- |
| VM          | 一整台机器          | 一台完整服务器    | ECS、EC2、KVM    |
| Container   | 进程运行环境        | 一个隔离进程组    | Docker、runc     |
| gVisor      | 系统调用 / 内核接口 | 更安全的容器沙箱  | runsc            |
| Kata        | 容器背后的轻量 VM   | 像容器一样用的 VM | Kata Containers  |
| Firecracker | microVM             | 极轻量 VM         | Serverless 沙箱  |
| chroot      | 文件系统根目录      | 隔离目录视图      | chroot jail      |
| VPC / VXLAN | 网络拓扑            | 虚拟网络          | 云 VPC、Pod 网络 |
| 云盘 / CSI  | 块存储设备          | /dev/vdb、PVC     | 阿里云云盘、EBS  |

---

## 24. 回到 CSI 云盘语境的总图

可以把阿里云 ACK / Kubernetes / CSI 云盘整体理解为：

```text
阿里云物理服务器
  ↓ 计算虚拟化
ECS 虚拟机
  ↓ 操作系统
Linux
  ↓ Kubernetes Node
kubelet / containerd
  ↓ 容器运行时
Pod / Container
  ↓ 存储挂载
PVC / CSI Volume
  ↓ 云平台存储
阿里云云盘
```

另一种展开方式：

```text
物理资源层
────────────────────
CPU / 内存 / 磁盘 / 网卡 / 交换机

虚拟化层
────────────────────
计算虚拟化：
  VM / KVM / QEMU / Xen / VMware

操作系统级虚拟化：
  Container / namespace / cgroup / runc

沙箱虚拟化：
  gVisor / Kata / Firecracker

网络虚拟化：
  VPC / VXLAN / VRF / OVS / CNI

存储虚拟化：
  云盘 / Ceph RBD / LVM / CSI

用户看到的资源
────────────────────
ECS 实例
Pod
Container
Volume
PVC
VPC
Service
```

---

## 25. 最终核心理解

可以用几句话总结：

1. **ECS 是计算虚拟化的结果**

   它通常是一台运行在云平台物理服务器上的虚拟机。

2. **Pod / Container 是操作系统级隔离的结果**

   容器不是完整虚拟机，而是共享宿主机内核的一组隔离进程。

3. **云盘是存储虚拟化的结果**

   它不是简单等于一块物理硬盘，而是云平台抽象出来的持久化块存储。

4. **Attach 是把云盘映射给某台 ECS**

   Attach 之后，ECS 的 Linux 才能看到对应块设备，例如 `/dev/vdb`。

5. **Mount 是 Linux 层面的文件系统挂载**

   CSI Node 插件会在 Node 上完成设备发现、格式化、挂载，再交给 Pod 使用。

6. **CSI 是 Kubernetes 对接外部存储系统的标准接口**

   它让 Kubernetes 可以用统一方式管理阿里云云盘、AWS EBS、Ceph RBD、NAS 等不同存储。

最终一句话：

> **ECS 是云上的计算节点，云盘是云上的块存储，CSI 是 Kubernetes 操作云盘的标准驱动，Pod 最终通过 Linux mount 机制使用这块盘。**

想继续追踪 PVC、PV、StorageClass 和具体的挂载步骤，可以读 [阿里云云盘 CSI：从 PVC 到 Pod 挂载](../aliyun-cloud-disk-csi/)。
