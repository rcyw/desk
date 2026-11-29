---
title: '容器的可写层：Docker overlay2、containerd OverlayFS 与 gVisor --overlay2'
description: 对照 Docker overlay2、containerd OverlayFS snapshotter 和 gVisor 的运行时 overlay，追踪容器写入落到哪一层。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: 'Docker · containerd image store'
    url: https://docs.docker.com/engine/storage/containerd/
  - label: 'Linux Kernel · OverlayFS'
    url: https://docs.kernel.org/filesystems/overlayfs.html
  - label: 'gVisor Filesystem 文档'
    url: https://gvisor.dev/docs/user_guide/filesystem/
  - label: 'gVisor Rootfs Overlay 博客'
    url: https://gvisor.dev/blog/2023/05/08/rootfs-overlay/
  - label: 'gVisor Directfs 博客'
    url: https://gvisor.dev/blog/2023/06/27/directfs/
  - label: 'gVisor containerd Quick Start'
    url: https://gvisor.dev/docs/user_guide/containerd/quick_start/
  - label: 'Docker OverlayFS storage driver'
    url: https://docs.docker.com/engine/storage/drivers/overlayfs-driver/
  - label: 'containerd snapshotters 文档'
    url: https://containerd.io/docs/2.2/snapshotters/readme/
    revision: '2.2'
  - label: 'Kata Containers storage architecture'
    url: https://github.com/kata-containers/kata-containers/blob/main/docs/design/architecture/storage.md
  - label: 'Kata + EROFS snapshotter 文档'
    url: https://github.com/kata-containers/kata-containers/blob/main/docs/how-to/how-to-use-erofs-snapshotter-with-kata.md
---

> 本文比较镜像存储提供的可写层与 gVisor 沙箱内的 overlay，说明它们各自接收什么、将写入放在哪里。OCI 运行时如何准备容器 rootfs，见 [runc 如何创建容器：从 `config.json` 到 rootfs 和挂载选项](../runc-container-lifecycle-and-mounts/)。

---

## 0. 先给结论

`runsc 的 overlay2` 和 Docker 的 `overlay2` **不是同一个东西**。

它们都用了 “overlay / upper / lower / copy-on-write” 这类思想，但所在层级不同：

```text
Docker overlay2 / containerd overlayfs snapshotter
  = 宿主机内核 OverlayFS
  = 用来把 image layers + container writable layer 合成为容器 rootfs
  = 发生在 runtime 启动容器之前

runsc --overlay2
  = gVisor / runsc 内部的 rootfs overlay 优化
  = 用来减少 sandbox 访问 host filesystem / gofer 的开销
  = 发生在 gVisor sandbox 内部的文件系统访问路径上
```

一句话：

> Docker/containerd 的 overlay 是“宿主机为容器准备 rootfs”；runsc 的 overlay2 是“gVisor 在 sandbox 内部再做一层 rootfs 写入优化”。

---

## 1. 先回顾普通 runc + overlayfs 的 rootfs 链路

普通 Linux 容器大致是：

```text
image layers
  |
  | pull + unpack
  v
containerd overlayfs snapshotter / Docker overlay2
  |
  | lowerdir = image layers
  | upperdir = container writable layer
  | workdir  = overlayfs work dir
  v
merged rootfs
  |
  v
runc
  |
  | pivot_root / mount / namespace / cgroup
  v
container process
```

例如 Docker overlay2 里可以看到类似 mount：

```bash
mount | grep overlay
```

输出类似：

```text
overlay on /var/lib/docker/overlay2/<id>/merged type overlay (
  rw,
  lowerdir=/var/lib/docker/overlay2/l/<lower>/root,
  upperdir=/var/lib/docker/overlay2/l/<id>/upper,
  workdir=/var/lib/docker/overlay2/l/<id>/work
)
```

这时：

```text
lowerdir = 镜像只读层
upperdir = 当前容器可写层
workdir  = OverlayFS 工作目录
merged   = 容器看到的合并视图
```

读文件：

```text
先看 upperdir
  如果 upperdir 有，读 upperdir
  如果 upperdir 没有，读 lowerdir
```

第一次写 lowerdir 中已有文件：

```text
copy_up:
  lowerdir/file -> upperdir/file
然后修改 upperdir/file
```

删除 lowerdir 中已有文件：

```text
在 upperdir 创建 whiteout
用于遮蔽 lowerdir 中的文件
lowerdir 本身不被删除
```

---

## 2. Docker overlay2、containerd overlayfs snapshotter 的定位

### 2.1 Docker overlay2 是 storage driver

以下以传统 `overlay2` 驱动为例。Docker Engine 29.0 及以后版本的全新安装默认使用 containerd image store。升级安装可能继续使用原来的驱动，具体可用 `docker info` 查看。

传统驱动常见路径：

```text
/var/lib/docker/overlay2/
```

Docker 的 `overlay2` 是 Docker Engine 的 storage driver。

它负责：

```text
image layer 管理
container writable layer 管理
lowerdir / upperdir / workdir / merged 管理
```

Docker 视角：

```text
docker pull
  -> 下载镜像层

docker run
  -> 创建 container writable layer
  -> overlay mount 出 merged rootfs
  -> 调用 OCI runtime，比如 runc 或 runsc
```

### 2.2 containerd overlayfs 是 snapshotter

containerd 里常见路径：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
```

containerd 不叫 `overlay2`，而是叫：

```text
overlayfs snapshotter
```

它负责：

```text
content store 中的 layer blob
  -> unpack
  -> committed snapshots
  -> container active snapshot
  -> overlay mount rootfs
```

大致结构：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
├── metadata.db
└── snapshots/
    ├── 1/
    │   └── fs/
    ├── 2/
    │   └── fs/
    └── 3/
        ├── fs/
        └── work/
```

containerd 官方文档也明确说：

```text
overlayfs snapshotter
  类似 Docker/Moby 的 overlay2 storage driver
  但 containerd 自己不叫 overlay2
```

所以：

```text
Docker overlay2
  = Docker storage driver

containerd overlayfs snapshotter
  = containerd snapshotter

二者思想类似，但实现归属不同。
```

---

## 3. runsc / gVisor 的位置在哪里？

`runsc` 是 gVisor 提供的 OCI runtime。

普通 runc 是：

```text
containerd / Docker
  -> runc
  -> Linux kernel namespace/cgroup/seccomp
  -> container process 直接使用宿主机 Linux kernel syscall interface
```

runsc 是：

```text
containerd / Docker
  -> runsc
  -> gVisor Sentry
  -> 应用 syscall 先进入 gVisor application kernel
  -> 再由 gVisor 决定如何访问宿主机资源
```

可以这样类比：

```text
runc:
  应用进程直接跑在 host Linux kernel 上
  隔离靠 namespace / cgroup / seccomp / capability

runsc:
  应用进程跑在 gVisor sandbox 里
  syscall 先被 gVisor Sentry 接住
  Sentry 模拟/实现一部分 Linux kernel 行为
  host Linux kernel 暴露面更小
```

---

## 4. gVisor 文件系统访问为什么特殊？

在 gVisor 里，容器应用不是直接对宿主机 rootfs 做普通 syscall。

gVisor 有两个重要角色：

```text
Sentry
  gVisor 的 application kernel
  容器应用的 syscall 先进入 Sentry

Gofer
  可信文件系统代理进程
  负责代表 sandbox 访问宿主机上的文件系统
```

早期/基础模型可以理解为：

```text
container app
  |
  | open/read/write syscall
  v
gVisor Sentry
  |
  | RPC / LISAFS
  v
Gofer process
  |
  | host filesystem syscall
  v
host rootfs / bind mount / overlay rootfs
```

这带来一个问题：

```text
文件系统密集型 workload
  -> 大量 open/stat/mkdir/rename/write
  -> 大量 Sentry <-> Gofer 通信
  -> 性能开销明显
```

所以 gVisor 引入了 rootfs overlay、Directfs 等优化。

---

## 5. runsc 的 overlay2 到底是什么？

gVisor 文档里的 `--overlay2` 是 runsc 的 runtime 参数：

```text
--overlay2={mount}:{medium}[,size={size}]
```

其中：

```text
mount:
  root = 只 overlay root filesystem
  all  = overlay 所有 mounts

medium:
  memory     = overlay upper 使用内存
  self       = overlay upper 数据存放在 rootfs 自身隐藏文件中
  dir=/path  = overlay upper 数据存放到宿主机指定路径

size:
  可选，限制 tmpfs upper layer 大小
```

常见例子：

```bash
--overlay2=root:self
--overlay2=all:memory
--overlay2=root:dir=/tmp/overlay
--overlay2=none
```

官方文档说明：

```text
--overlay2=root:self
  是 rootfs overlay 的常见默认模式

--overlay2=none
  可以关闭 runsc 的 rootfs overlay
```

注意这里的关键词：

```text
tmpfs overlay
sandbox-internal overlay
rootfs overlay
```

这不是宿主机上的 `/var/lib/docker/overlay2`。

---

## 6. runsc overlay2 的核心思想

假设 containerd/Docker 已经准备好了一个 rootfs：

```text
host 上的 rootfs
  = Docker overlay2 或 containerd overlayfs snapshotter 生成的 merged rootfs
```

普通 runc：

```text
runc 直接把这个 rootfs 作为容器根目录
```

runsc：

```text
runsc / gVisor 会把这个 rootfs 暴露给 sandbox
同时在 sandbox 内部再建立一层 overlay
```

核心目标：

```text
lower layer:
  host 上已有的 container rootfs
  由 Gofer / Directfs 暴露给 sandbox
  通常看作只读或尽量少写

upper layer:
  sandbox 内部的 tmpfs / self-backed overlay
  存放容器运行时对 rootfs 的修改

merged view:
  容器应用在 gVisor 里看到的 /
```

图示：

```text
                         host side
+----------------------------------------------------+
| Docker overlay2 / containerd overlayfs rootfs       |
|                                                    |
| /run/containerd/.../rootfs                          |
| or /var/lib/docker/overlay2/.../merged              |
+------------------------------+---------------------+
                               |
                               | exposed by gofer/directfs
                               v
                         gVisor sandbox
+----------------------------------------------------+
| sandbox-internal rootfs overlay                    |
|                                                    |
| lower = host-provided rootfs                       |
| upper = tmpfs / self-backed / dir-backed overlay   |
|                                                    |
| merged = container app sees "/"                    |
+----------------------------------------------------+
                               |
                               v
                         container app
```

所以 runsc overlay2 的本质是：

> 把容器对 rootfs 的写入尽量留在 gVisor sandbox 内部的 upper layer，避免每次写文件都走昂贵的 Gofer 路径。

---

## 7. 为什么 runsc 还需要一层 overlay？

你可能会问：

> containerd/Docker 不是已经用 overlayfs 做了 writable layer 吗？runsc 为什么还要 overlay？

原因是它们解决的问题不同。

### 7.1 Docker/containerd overlay 解决的是镜像层合成问题

```text
多个 image layers
  + container writable layer
  -> 合成为 rootfs
```

它关心：

```text
如何复用镜像层
如何给每个容器创建独立可写层
如何把 lower/upper 合成 rootfs
```

### 7.2 runsc overlay2 解决的是 gVisor sandbox 内部文件系统性能问题

gVisor 里文件访问路径更复杂：

```text
application syscall
  -> Sentry
  -> Gofer / LISAFS / Directfs
  -> host filesystem
```

如果应用频繁在 rootfs 写文件，比如：

```text
npm install
go build
bazel build
apt install
pip install
写 /tmp
写 ~/.cache
写编译产物
```

很多写入会变成：

```text
Sentry -> Gofer -> host syscall
```

开销较大。

runsc rootfs overlay 的优化方式是：

```text
第一次写:
  从 lower 拷贝到 sandbox-internal upper

后续写:
  直接写 sandbox upper

新建文件:
  直接写 sandbox upper
```

这样很多操作不需要频繁经过 Gofer。

---

## 8. runsc overlay2 与 Docker overlay2 的关键区别

| 对比项 | Docker overlay2 / containerd overlayfs | runsc `--overlay2` |
| --- | --- | --- |
| 所在层级 | container engine / snapshotter 层 | OCI runtime / gVisor sandbox 层 |
| 发生位置 | 宿主机 Linux kernel OverlayFS | gVisor sandbox 内部 rootfs overlay |
| 主要目标 | 合成 image layers + writable layer | 减少 gVisor 文件访问开销，提升 rootfs 写性能 |
| lower | image committed layers | host 提供给 gVisor 的 rootfs |
| upper | 容器 writable layer，在宿主机上 | tmpfs / self-backed / dir-backed overlay |
| workdir | Linux OverlayFS 需要的工作目录 | runsc 内部 overlay 机制管理，不等同 Docker workdir |
| merged | 容器 rootfs mount point | gVisor 内部给应用看的 `/` |
| 生命周期 | 容器生命周期内存在，Docker/containerd 管理 | runsc sandbox 生命周期内存在，runsc 管理 |
| 是否负责 unpack 镜像 | 是，或与 snapshotter 相关 | 否 |
| 是否是 Docker storage driver | 是 | 不是 |
| 是否是 containerd snapshotter | containerd 叫 overlayfs snapshotter | 不是 |

---

## 9. 一个完整链路：containerd + runsc

当 Kubernetes 用 containerd + runsc 时，链路更像这样：

```text
kubelet
  |
  v
containerd CRI plugin
  |
  | pull image
  v
content store
  |
  | unpack image
  v
containerd overlayfs snapshotter
  |
  | prepare container active snapshot
  v
host rootfs mount
  /run/containerd/io.containerd.runtime.v2.task/k8s.io/<id>/rootfs
  |
  | OCI runtime = runsc
  v
containerd-shim-runsc-v1
  |
  v
runsc
  |
  +--> gofer
  |
  +--> sentry
         |
         | optional rootfs overlay2
         v
      sandbox-internal merged rootfs
         |
         v
      container process
```

这里有两次“overlay 思想”：

```text
第一次:
  containerd overlayfs snapshotter
  用宿主机 OverlayFS 生成 rootfs

第二次:
  runsc --overlay2
  在 gVisor sandbox 内部对 rootfs 做 overlay 优化
```

所以更完整的分层是：

```text
OCI image layers
  |
  v
containerd content store
  |
  v
containerd overlayfs snapshotter
  |
  v
host rootfs merged directory
  |
  v
runsc / gVisor
  |
  v
sandbox-internal rootfs overlay
  |
  v
container app sees /
```

---

## 10. Docker + runsc 的配置示例

Docker 配置 runsc runtime：

```json
{
  "runtimes": {
    "runsc": {
      "path": "/usr/local/bin/runsc",
      "runtimeArgs": ["--overlay2=root:self"]
    }
  }
}
```

运行：

```bash
docker run --runtime=runsc --rm -it alpine sh
```

如果想把所有 mount 都使用 memory-backed overlay：

```json
{
  "runtimes": {
    "runsc": {
      "path": "/usr/local/bin/runsc",
      "runtimeArgs": ["--overlay2=all:memory"]
    }
  }
}
```

如果你希望 rootfs 修改能更直接反映到 host rootfs，可关闭：

```json
{
  "runtimes": {
    "runsc": {
      "path": "/usr/local/bin/runsc",
      "runtimeArgs": ["--overlay2=none"]
    }
  }
}
```

不过关闭后可能牺牲 gVisor 的 rootfs 写性能。

---

## 11. containerd + runsc 的配置示例

以下 runtime handler 配置使用 containerd 2.x 的第 3 版配置格式。

```toml
version = 3

[plugins."io.containerd.cri.v1.runtime".containerd.runtimes.runc]
  runtime_type = "io.containerd.runc.v2"

[plugins."io.containerd.cri.v1.runtime".containerd.runtimes.runsc]
  runtime_type = "io.containerd.runsc.v1"
```

Kubernetes RuntimeClass：

```yaml
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: runsc
handler: runsc
```

Pod 使用：

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: alpine-runsc
spec:
  runtimeClassName: runsc
  containers:
    - name: alpine
      image: alpine:latest
      command: ['sh', '-c', 'sleep 3600']
```

注意：

```text
snapshotter 仍然可以是 overlayfs
runtime handler 是 runsc
```

也就是：

```text
snapshotter:
  决定 rootfs 如何从 image layers 变成宿主机目录/挂载

runtime:
  决定容器进程如何被隔离和启动
```

---

## 12. runsc overlay2 的几种 backing medium

### 12.1 memory

```bash
--overlay2=all:memory
```

含义：

```text
upper layer 数据存在应用内存中
```

优点：

```text
快
适合临时、小量写入
```

缺点：

```text
可能导致容器内存膨胀
大量写入会消耗 memory limit
```

适合：

```text
短生命周期
写入少
对性能敏感
```

---

### 12.2 self

```bash
--overlay2=root:self
```

含义：

```text
overlay 数据存放在 rootfs 自身的隐藏文件中
```

特点：

```text
这是 runsc rootfs overlay 的常见默认选择
能够让 Kubernetes ephemeral storage 统计更合理
```

为什么？

```text
如果 upper 完全在 sandbox 内存中
kubelet 扫描宿主机 container upperdir 时可能看不到真实磁盘占用

self-backed 会把 filestore 放在 host upper layer 中
让 kubelet 统计 ephemeral storage 时能感知到使用量
```

---

### 12.3 dir=/path

```bash
--overlay2=root:dir=/tmp/overlay
```

含义：

```text
overlay backing file 放在宿主机指定目录
```

适合：

```text
你想控制 overlay 数据落在哪个宿主机路径
比如特定磁盘、临时盘、隔离目录
```

---

### 12.4 none

```bash
--overlay2=none
```

含义：

```text
关闭 runsc rootfs overlay
```

可能使用场景：

```text
你需要 rootfs 修改能更直接地从 host 侧观察
你在排查 gVisor overlay 相关问题
你想验证性能差异
```

---

## 13. runsc 的 Directfs 又是什么？和 overlay2 什么关系？

Directfs 是 gVisor 的另一个文件系统优化。

可以粗略理解为：

```text
Gofer 模型:
  Sentry 通过 RPC 让 Gofer 访问文件

Directfs:
  Gofer 把文件描述符交给 Sentry
  Sentry 使用 openat/fchownat 等 fd-based syscall 直接访问受限文件树
```

图示：

```text
传统 Gofer 路径:

container app
  -> Sentry
  -> RPC to Gofer
  -> host syscall
  -> filesystem


Directfs 路径:

container app
  -> Sentry
  -> fd-based syscall on donated FDs
  -> filesystem
```

Directfs 解决的是：

```text
减少 Sentry <-> Gofer 往返
```

runsc overlay2 解决的是：

```text
把 rootfs 写入尽量留在 sandbox upper layer
```

二者可以一起提升 filesystem-heavy workload。

---

## 14. 和 Nydus / Dragonfly 的关系

现在可以把整个图放大：

```text
Registry
  |
  | blob download
  | 这里 Dragonfly 可加速
  v
containerd content store
  |
  | unpack
  v
snapshotter
  |
  | overlayfs / nydus / stargz / devmapper / erofs ...
  v
host rootfs representation
  |
  | OCI runtime
  v
runc / runsc / kata / crun
  |
  v
container process
```

对比：

```text
Dragonfly:
  优化镜像 blob 下载路径

Nydus:
  改变 snapshotter/rootfs materialization
  支持 lazy pulling / 按需加载

Docker overlay2 / containerd overlayfs:
  常规 eager unpack + OverlayFS rootfs

runsc overlay2:
  gVisor 内部 rootfs overlay 优化
  不负责镜像下载，也不负责 OCI layer unpack
```

---

## 15. 其他容器运行时是否使用不同方式？

这里要区分两个维度：

```text
snapshotter / storage driver:
  负责 image layers -> rootfs

OCI runtime / sandbox runtime:
  负责 rootfs -> container process
```

### 15.1 runc

`runc` 本身通常不关心镜像层，也不负责 overlay2。

它拿到的是：

```text
OCI bundle
├── config.json
└── rootfs/
```

它做的是：

```text
namespace
mount
pivot_root
cgroup
capabilities
seccomp
execve
```

所以 runc 依赖上游：

```text
Docker overlay2
containerd overlayfs snapshotter
containerd native snapshotter
devmapper
btrfs
zfs
...
```

runc 自己不实现 Docker overlay2。

---

### 15.2 crun

`crun` 和 `runc` 类似，也是 OCI runtime。

区别主要是：

```text
runc:
  Go 实现

crun:
  C 实现
  更轻量
  Podman / CRI-O 场景常见
```

但从 rootfs 角度：

```text
crun 也通常消费已经准备好的 OCI bundle rootfs
不负责 Docker overlay2 / containerd snapshotter
```

所以 crun 和 runc 在这里的模型类似：

```text
storage/snapshotter 在上游
runtime 只消费 rootfs
```

---

### 15.3 gVisor / runsc

runsc 是特殊的。

它既是 OCI runtime，又包含自己的 sandbox kernel 模型。

它消费上游准备好的 rootfs，但不会像 runc 一样让应用直接使用 host kernel 文件系统接口。

```text
上游:
  Docker/containerd 准备 rootfs

runsc:
  创建 gVisor sandbox
  用 Gofer / Directfs 暴露 filesystem
  可启用 sandbox-internal rootfs overlay2
```

所以 runsc 的文件系统路径更复杂。

---

### 15.4 Kata Containers

Kata Containers 的隔离模型是轻量 VM。

大致是：

```text
containerd
  |
  v
kata-runtime
  |
  v
lightweight VM
  |
  v
kata-agent inside guest
  |
  v
container process inside VM
```

Kata 的 rootfs 处理方式会因为 snapshotter/storage 后端不同而不同。

常见方式包括：

#### 方式一：virtio-fs

```text
host rootfs / overlay rootfs
  |
  | virtio-fs
  v
guest VM
  |
  v
kata-agent mount as container rootfs
```

特点：

```text
宿主机上的目录通过 virtio-fs 暴露给 VM
实现简单
适合通用场景
```

#### 方式二：devmapper / block device

```text
containerd devmapper snapshotter
  |
  v
block device snapshot
  |
  | hotplug into VM
  v
guest VM sees /dev/vda
  |
  v
mount as container rootfs
```

特点：

```text
块设备级别
通常 I/O 性能更好
和 overlayfs 文件级共享路径不同
```

#### 方式三：EROFS snapshotter

较新的方向是：

```text
OCI image layers
  |
  v
EROFS-formatted blobs
  |
  v
block-level pass-through to Kata guest VM
```

特点：

```text
绕过传统 virtio-fs / 9p 文件共享路径
更偏块级镜像传递
适合安全容器 / VM runtime 场景优化
```

所以 Kata 和 runsc 不同：

```text
runsc:
  sandbox 是用户态 application kernel
  文件系统通过 Gofer / Directfs / internal overlay

Kata:
  sandbox 是真实 VM
  文件系统需要从 host 传入 guest
  可用 virtio-fs / block device / erofs 等方式
```

---

### 15.5 Firecracker-based runtime

Firecracker 本身是 VMM，不是完整容器 runtime。

在容器场景中常见组合是：

```text
Kata + Firecracker
```

或者其他 serverless runtime 基于 Firecracker 构建。

rootfs 常见方向：

```text
把 rootfs 作为 block device 提供给 microVM
或者通过特定共享文件系统/镜像机制提供
```

这类 runtime 更关心：

```text
VM 启动速度
rootfs block device 准备
快照恢复
读写层生命周期
```

---

### 15.6 Nydus snapshotter

Nydus 不主要是 runtime，而是 snapshotter / image service 方向。

它改变的是：

```text
image layers -> rootfs
```

传统 overlayfs：

```text
pull full compressed layer
  -> decompress
  -> apply tar
  -> local filesystem snapshot
  -> container start
```

Nydus：

```text
准备 bootstrap metadata
  -> mount Nydus filesystem
  -> 容器启动
  -> 文件访问时按需拉取 chunk/blob
```

所以：

```text
Nydus 和 runsc 可以在不同层配合
Nydus 负责 lazy rootfs
runsc 负责 sandbox runtime
```

但实际兼容性要看具体 runtime、snapshotter 和平台配置。

---

## 16. 总体对比表

| 技术 | 层级 | 主要解决什么 | rootfs 方式 |
| --- | --- | --- | --- |
| Docker overlay2 | Docker storage driver | 镜像层 + 容器可写层合成 | host OverlayFS |
| containerd overlayfs | containerd snapshotter | unpack layer 并生成 snapshot | host OverlayFS |
| containerd native | containerd snapshotter | 简单文件复制 snapshot | copy-based |
| containerd devmapper | containerd snapshotter | 块设备级 snapshot | block device |
| Nydus | containerd external snapshotter / image service | lazy pulling / 按需加载 | Nydus filesystem |
| Stargz snapshotter | containerd external snapshotter | lazy pulling for eStargz | FUSE / remote snapshotter |
| runsc overlay2 | gVisor runtime 内部机制 | 减少 rootfs 写入经过 Gofer 的开销 | sandbox-internal overlay |
| runsc Directfs | gVisor runtime 内部机制 | 减少 Gofer RPC 往返 | fd-based direct access |
| runc | OCI runtime | 启动普通 Linux 容器 | 消费上游 rootfs |
| crun | OCI runtime | 启动普通 Linux 容器 | 消费上游 rootfs |
| Kata + virtio-fs | VM-based runtime | VM 隔离下共享 rootfs | virtio-fs |
| Kata + devmapper | VM-based runtime + block snapshotter | 高性能块设备 rootfs | block device hotplug |
| Kata + EROFS | VM-based runtime + EROFS snapshotter | 块级镜像传递，绕过 virtio-fs/9p | EROFS block-level pass-through |

---

## 17. 用一张图总结

```text
                         image distribution
                              |
                              v
+----------------------------------------------------------+
| containerd content store                                  |
| manifest / config / compressed layer blobs                |
+------------------------------+---------------------------+
                               |
                               | unpack / prepare snapshot
                               v
+----------------------------------------------------------+
| snapshotter layer                                         |
|                                                          |
| overlayfs / native / devmapper / nydus / stargz / erofs  |
+------------------------------+---------------------------+
                               |
                               | produces rootfs representation
                               v
+----------------------------------------------------------+
| runtime layer                                             |
|                                                          |
| runc/crun: directly consume rootfs                        |
| runsc: consume rootfs, then expose via gVisor sandbox     |
| kata: pass rootfs into VM via virtio-fs/block/erofs       |
+------------------------------+---------------------------+
                               |
                               v
                         container process
```

如果是 runsc：

```text
containerd overlayfs snapshotter
  |
  v
host rootfs
  |
  v
runsc
  |
  +--> gofer/directfs exposes lower rootfs
  |
  +--> sandbox-internal overlay2
          lower = host rootfs
          upper = memory/self/dir backed overlay
          merged = container sees /
```

如果是 runc：

```text
containerd overlayfs snapshotter
  |
  v
host rootfs
  |
  v
runc pivot_root(rootfs)
  |
  v
container sees /
```

如果是 Kata：

```text
containerd snapshotter
  |
  v
host rootfs / block snapshot / erofs blob
  |
  v
kata runtime
  |
  v
VM
  |
  v
kata-agent mounts rootfs
  |
  v
container sees /
```

---

## 18. 如何验证 runsc overlay2 和 Docker overlay2 不是一个东西？

### 18.1 看 Docker storage driver

```bash
docker info | grep -i "Storage Driver"
```

如果输出：

```text
Storage Driver: overlay2
```

说明 Docker Engine 使用 overlay2 存储驱动。

这和 runtime 是什么无关。

你可以同时使用：

```bash
docker run --runtime=runc ...
docker run --runtime=runsc ...
```

它们都可能共享 Docker 的 overlay2 storage driver。

---

### 18.2 看 runtime

```bash
docker info | grep -A5 -i "Runtimes"
```

或者运行：

```bash
docker run --runtime=runsc --rm hello-world
```

这说明 OCI runtime 是 runsc。

---

### 18.3 给 runsc 配 overlay2 参数

Docker daemon 配置：

```json
{
  "runtimes": {
    "runsc": {
      "path": "/usr/local/bin/runsc",
      "runtimeArgs": ["--overlay2=root:self"]
    }
  }
}
```

这里的 `--overlay2=root:self` 是传给 runsc 的 runtime 参数。

对比：

```text
Docker Storage Driver: overlay2
  Docker daemon 的存储驱动

runsc runtimeArgs: --overlay2=root:self
  runsc / gVisor 的 sandbox rootfs overlay 配置
```

二者名字相同，但层级完全不同。

---

## 19. 学习时最容易混淆的点

### 混淆一：看到 overlay2 就以为是 Docker overlay2

不是。

```text
Docker overlay2:
  storage driver

runsc --overlay2:
  gVisor runtime 参数
```

---

### 混淆二：以为 runsc overlay2 负责镜像 unpack

不是。

镜像 unpack 仍然由 Docker/containerd 的 storage/snapshotter 层负责。

runsc 拿到的是已经准备好的 OCI rootfs。

---

### 混淆三：以为 runc / crun / runsc 都只是“启动进程”

不完全对。

```text
runc/crun:
  更接近传统 OCI runtime
  主要配置 Linux kernel 隔离能力并启动进程

runsc:
  是 OCI runtime
  但内部还有 gVisor Sentry application kernel
  对 syscall 和 filesystem 都有额外中间层
```

---

### 混淆四：以为 Kata 和 runsc 类似

它们都增强隔离，但方式不同：

```text
runsc:
  用户态 application kernel
  不启动完整 VM

Kata:
  每个 pod/container 进入轻量 VM
  有 guest kernel 和 kata-agent
```

文件系统自然也不同：

```text
runsc:
  Gofer / Directfs / internal overlay

Kata:
  virtio-fs / block device / erofs 等 host-to-guest 传递方式
```

---

## 20. 推荐阅读顺序

建议你后续按这个顺序继续深入：

```text
1. Linux OverlayFS
   lowerdir / upperdir / workdir / merged / copy_up / whiteout

2. Docker overlay2
   /var/lib/docker/overlay2
   storage driver
   container writable layer

3. containerd overlayfs snapshotter
   content store -> unpack -> committed snapshot -> active snapshot

4. gVisor runsc filesystem
   Sentry / Gofer / LISAFS / Directfs

5. runsc --overlay2
   rootfs overlay
   memory / self / dir backing

6. Kata Containers storage
   virtio-fs
   devmapper block device
   EROFS snapshotter

7. Nydus / Stargz
   lazy pulling
   remote snapshotter
   chunk-level on-demand loading
```

---

## 21. 最终总结

最重要的是分清两个层级：

```text
snapshotter / storage driver 层:
  负责 image layers -> rootfs

runtime / sandbox 层:
  负责 rootfs -> container process
```

于是：

```text
Docker overlay2:
  storage driver 层

containerd overlayfs:
  snapshotter 层

runsc --overlay2:
  runtime / sandbox 内部文件系统优化层

Kata virtio-fs / devmapper / erofs:
  VM runtime 如何把 rootfs 传进 guest 的层

Nydus:
  lazy rootfs snapshotter 层
```

如果用一句话记忆：

> Docker/containerd overlayfs 是“容器运行前，在宿主机上合成 rootfs”；runsc overlay2 是“容器运行时，在 gVisor sandbox 里优化 rootfs 写入路径”；Kata 则是“把 rootfs 传进 VM”，可能走 virtio-fs、block device 或 EROFS。
