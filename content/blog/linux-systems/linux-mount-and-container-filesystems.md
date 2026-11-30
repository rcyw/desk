---
title: Linux 挂载与容器文件系统
description: 从 Linux 的挂载和路径视图出发，理解 OverlayFS 如何组成容器根文件系统，以及 bind mount、tmpfs 和 Kubernetes 卷如何接入容器。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: util-linux · mount(8)
    url: https://man7.org/linux/man-pages/man8/mount.8.html
  - label: util-linux · findmnt(8)
    url: https://man7.org/linux/man-pages/man8/findmnt.8.html
  - label: util-linux · unshare(1)
    url: https://man7.org/linux/man-pages/man1/unshare.1.html
  - label: Linux man-pages · mount_namespaces(7)
    url: https://man7.org/linux/man-pages/man7/mount_namespaces.7.html
  - label: Linux man-pages · proc_pid_mountinfo(5)
    url: https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html
  - label: Linux man-pages · tmpfs(5)
    url: https://man7.org/linux/man-pages/man5/tmpfs.5.html
  - label: Linux man-pages · proc(5)
    url: https://man7.org/linux/man-pages/man5/proc.5.html
  - label: Linux Kernel · OverlayFS
    url: https://docs.kernel.org/filesystems/overlayfs.html
  - label: Linux Kernel · tmpfs
    url: https://docs.kernel.org/filesystems/tmpfs.html
  - label: Linux Kernel · procfs
    url: https://docs.kernel.org/filesystems/proc.html
  - label: Linux Kernel · sysfs
    url: https://docs.kernel.org/filesystems/sysfs.html
  - label: Linux Kernel · devpts
    url: https://docs.kernel.org/filesystems/devpts.html
  - label: Linux Kernel · cgroup v2
    url: https://docs.kernel.org/admin-guide/cgroup-v2.html
  - label: OCI Runtime Specification · Mounts
    url: https://github.com/opencontainers/runtime-spec/blob/v1.3.0/config.md#mounts
    revision: v1.3.0
  - label: containerd · OverlayFS snapshotter
    url: https://github.com/containerd/containerd/blob/v2.1.0/plugins/snapshots/overlay/overlay.go
    revision: v2.1.0
  - label: Docker · Storage
    url: https://docs.docker.com/engine/storage/
  - label: Docker · Bind mounts
    url: https://docs.docker.com/engine/storage/bind-mounts/
  - label: Docker · tmpfs mounts
    url: https://docs.docker.com/engine/storage/tmpfs/
  - label: Kubernetes · Volumes
    url: https://kubernetes.io/docs/concepts/storage/volumes/
  - label: CSI Specification · Node Service RPC
    url: https://github.com/container-storage-interface/spec/blob/v1.12.0/spec.md#node-service-rpc
    revision: v1.12.0
---

> 面向后端 / Kubernetes / Linux / Go 开发者。
>
> 目标：系统理解 `mount`、常见文件系统、容器 rootfs、OverlayFS、bind mount、tmpfs、proc/sys/devpts/cgroup 等在容器中的作用。

## 1. 为什么学习 mount 对理解容器很关键

容器本质上不是一个“轻量虚拟机”，它更像是：

```text
进程
  + namespace 隔离
  + cgroup 资源限制
  + capabilities/seccomp 安全限制
  + rootfs 文件系统视图
```

其中 rootfs 的构建大量依赖 `mount`。

以 containerd 的 OverlayFS snapshotter 为例，镜像层到容器根文件系统的路径可以简化为：

```text
OCI image layer
  -> containerd content store
  -> unpack
  -> snapshotter
  -> overlayfs rootfs
  -> runc
```

这条链路的后半段，本质就是各种 mount 的组合：

```text
overlay mount     -> 合成容器 rootfs
bind mount        -> 把宿主机目录/文件挂进容器
tmpfs mount       -> 提供内存临时目录
proc mount        -> 提供 /proc
sysfs mount       -> 提供 /sys
devpts mount      -> 提供 /dev/pts
cgroup2 mount     -> 提供 /sys/fs/cgroup
```

所以学习容器底层时，`mount` 是绕不开的核心概念。

---

## 2. 一句话理解 mount

一句话：

> `mount` 是把一个文件系统、目录、设备或虚拟内核接口，接入到 Linux 的统一目录树中的某个路径。

Linux 中所有路径都在一棵树下面：

```text
/
├── bin
├── etc
├── proc
├── sys
├── dev
├── run
├── var
└── home
```

但这棵树背后可以由很多不同来源组成：

```text
/                    -> ext4/xfs/root disk
/proc                -> procfs
/sys                 -> sysfs
/dev                 -> devtmpfs 或 tmpfs
/dev/pts             -> devpts
/run                 -> tmpfs
/var/lib/containerd  -> ext4/xfs
容器 rootfs           -> overlayfs
容器 volume           -> bind mount / tmpfs / block fs / network fs
```

从用户视角看，它们都是路径；从内核视角看，它们可能是完全不同的 filesystem instance。

---

## 3. Linux 文件系统视角：不是只有磁盘文件系统

很多人刚开始理解“文件系统”时，会以为文件系统就是 ext4、xfs 这种“磁盘格式”。

实际上 Linux 中的文件系统可以分成几类。

### 3.1 磁盘 / 块设备文件系统

这类文件系统把数据真正存储到磁盘或块设备上。

常见类型：

```text
ext4
xfs
btrfs
zfs
f2fs
```

例子：

```bash
mount -t ext4 /dev/vdb1 /data
mount -t xfs  /dev/vdc1 /data
```

在云原生场景中，云盘、EBS、阿里云云盘、Ceph RBD 等块设备最终通常会格式化成 ext4 或 xfs 后挂载到节点或容器路径。

### 3.2 虚拟 / 伪文件系统

这类文件系统不一定对应真实磁盘，而是内核暴露给用户态的接口。

常见类型：

```text
proc
sysfs
cgroup2
tmpfs
devtmpfs
devpts
mqueue
securityfs
debugfs
tracefs
bpf
hugetlbfs
```

例子：

```bash
mount -t proc    proc    /proc
mount -t sysfs   sysfs   /sys
mount -t tmpfs   tmpfs   /run
mount -t cgroup2 cgroup2 /sys/fs/cgroup
```

它们很像“把内核对象暴露成文件”。

例如：

```text
/proc/<pid>/status      -> 进程状态
/sys/class/net/eth0     -> 网卡设备信息
/sys/fs/cgroup/...      -> cgroup 控制文件
```

### 3.3 联合文件系统 / 叠加文件系统

这类文件系统不是把单个设备挂到目录，而是把多个目录叠加成一个视图。

容器中最常见的是：

```text
overlayfs
```

例如：

```bash
mount -t overlay overlay \
  -o lowerdir=/lower,upperdir=/upper,workdir=/work \
  /merged
```

它可以把：

```text
只读镜像层 lowerdir
可写容器层 upperdir
```

合成一个最终容器看到的 rootfs。

### 3.4 网络文件系统

常见类型：

```text
nfs
cifs/smb
cephfs
glusterfs
```

例子：

```bash
mount -t nfs 10.0.0.10:/export /mnt/nfs
```

Kubernetes 的一些存储插件或 CSI driver 可能会把远端存储 mount 到节点，再 bind mount 进容器。

### 3.5 FUSE 用户态文件系统

FUSE 允许用户态程序实现文件系统。

常见例子：

```text
sshfs
s3fs
gcsfuse
rclone mount
nydus/fuse 模式
一些加密文件系统
```

FUSE 的特点是：

```text
VFS
  -> fuse kernel module
  -> user-space filesystem daemon
```

在 lazy pulling、远程文件系统、对象存储挂载场景中很常见。

---

## 4. `mount` 命令基础

最常见形式：

```text
mount -t <type> -o <options> <source> <target>
```

对应关系：

```text
type     = 文件系统类型
options  = 挂载参数
source   = 来源，可以是设备、目录、伪名称、server 地址等
target   = 挂载点，必须是已有目录或文件
```

例子：

```bash
mount -t ext4 /dev/vdb1 /data
mount -t tmpfs -o size=64m tmpfs /mnt/tmp
mount -t proc proc /mnt/proc
mount --bind /host/path /container/path
mount -t overlay overlay -o lowerdir=/lower,upperdir=/upper,workdir=/work /merged
```

可以理解成：

```text
source + filesystem type + options
  -> 挂到 target 路径
```

---

## 5. mount 不是复制，而是“挂到目录树上”

假设原本：

```text
/mnt
└── old.txt
```

现在执行：

```bash
mount -t tmpfs tmpfs /mnt
```

此时你再看 `/mnt`，看到的是 tmpfs 的内容，不是原来的目录内容。

原来的 `/mnt/old.txt` 没有被删除，只是被新的 mount 覆盖了。

```text
before mount:

/
└── mnt
    └── old.txt

after mount tmpfs on /mnt:

/
└── mnt        -> tmpfs root
```

卸载后：

```bash
umount /mnt
```

原来的内容又可见：

```text
/mnt/old.txt
```

这也是为什么 Docker 文档会说：如果 bind mount 到容器里一个已有数据的目录，原来的内容会被挂载内容遮住。

容器中也一样：

```bash
docker run -v /host/conf:/etc/nginx nginx
```

这会把容器镜像里原本的 `/etc/nginx` 遮住，改成宿主机 `/host/conf` 的内容。

---

## 6. 如何查看当前系统的挂载

### 6.1 `mount`

```bash
mount
```

输出很长，例如：

```text
proc on /proc type proc (rw,nosuid,nodev,noexec,relatime)
sysfs on /sys type sysfs (rw,nosuid,nodev,noexec,relatime)
tmpfs on /run type tmpfs (rw,nosuid,nodev,mode=755)
overlay on / type overlay (...)
```

### 6.2 `findmnt`

更推荐：

```bash
findmnt
```

查看某个路径：

```bash
findmnt /proc
findmnt /sys
findmnt /
findmnt -T /etc/hosts
```

输出示例：

```text
TARGET SOURCE FSTYPE OPTIONS
/proc proc   proc   rw,nosuid,nodev,noexec,relatime
```

### 6.3 `/proc/self/mountinfo`

最底层、最准确的方式之一：

```bash
cat /proc/self/mountinfo
```

其中会包含：

```text
mount ID
parent ID
major:minor
root
mount point
mount options
optional fields
filesystem type
mount source
super options
```

这在排查容器 rootfs、mount namespace、mount propagation 时非常重要。

例如：

```bash
cat /proc/self/mountinfo | grep overlay
cat /proc/self/mountinfo | grep /dev/pts
cat /proc/self/mountinfo | grep cgroup
```

---

## 7. 常用 mount 参数

### 7.1 基础读写参数

```text
rw      读写挂载
ro      只读挂载
remount 重新挂载并修改参数
```

例子：

```bash
mount -o remount,ro /data
mount -o remount,rw /data
```

容器中常见：

```text
readOnlyRootFilesystem: true
```

底层可能会让 rootfs 以只读方式挂载，然后额外挂载 tmpfs 或 volume 提供可写路径。

### 7.2 安全相关参数

```text
nosuid   忽略 setuid/setgid 位
noexec   不允许直接执行二进制
nodev    不解释设备文件
```

容器里的 `/proc`、`/sys`、`/dev/shm` 等经常会带这些参数。

例如 OCI config 常见：

```json
{
  "destination": "/proc",
  "type": "proc",
  "source": "proc",
  "options": ["nosuid", "noexec", "nodev"]
}
```

含义：

```text
/proc 是给进程查看内核信息的
不应该在里面执行程序
不应该让里面的设备文件生效
不应该使用 suid 提权语义
```

### 7.3 访问时间参数

常见：

```text
atime       启用访问时间更新，具体时机受其他 atime 选项影响
noatime     不更新访问时间
relatime    按相对时间条件更新访问时间，现代 Linux 常见默认值
strictatime 使用传统访问时间语义，读取文件时更新
```

容器里经常看到：

```text
relatime
```

### 7.4 bind 参数

```text
bind     把已有路径挂到另一个路径
rbind    recursive bind，把子挂载也带过去
```

例子：

```bash
mount --bind /host/path /mnt/path
mount --rbind /host/path /mnt/path
```

### 7.5 propagation 参数

常见：

```text
private
shared
slave
unbindable

rprivate
rshared
rslave
runbindable
```

容器和 Kubernetes 场景中，`rslave`、`rshared` 很常见，后面单独讲。

---

## 8. bind mount：容器 volume / hostPath 的基础

bind mount 的本质：

> 把宿主机上已经存在的一个文件或目录，挂到另一个路径。

例子：

```bash
mkdir -p /tmp/source /tmp/target
echo hello > /tmp/source/a.txt

mount --bind /tmp/source /tmp/target

cat /tmp/target/a.txt
```

你会看到：

```text
hello
```

现在：

```text
/tmp/source
└── a.txt

/tmp/target
└── a.txt
```

它们看起来像两份路径，但背后是同一个文件系统对象。

修改任意一个：

```bash
echo world >> /tmp/target/a.txt
cat /tmp/source/a.txt
```

输出：

```text
hello
world
```

### 8.1 容器中的 bind mount

Docker：

```bash
docker run --rm \
  --mount type=bind,src=/host/data,dst=/data \
  busybox ls /data
```

Kubernetes hostPath：

```yaml
volumes:
  - name: host-data
    hostPath:
      path: /host/data
      type: Directory

containers:
  - name: app
    image: busybox
    volumeMounts:
      - name: host-data
        mountPath: /data
```

底层核心就是：

```text
宿主机 /host/data
  --bind-->
容器 mount namespace 里的 /data
```

### 8.2 文件 bind mount

bind mount 不只能挂目录，也能挂单个文件。

例子：

```bash
touch /tmp/hosts-copy
mount --bind /etc/hosts /tmp/hosts-copy
cat /tmp/hosts-copy
```

容器里常见：

```text
/etc/hosts
/etc/hostname
/etc/resolv.conf
```

这些路径经常是 runtime 或 kubelet 生成后 bind mount 进容器的。

---

## 9. recursive bind：`--bind` 和 `--rbind`

假设：

```text
/source
├── a.txt
└── submount/      -> 这里又挂了一个 tmpfs
```

如果使用：

```bash
mount --bind /source /target
```

只绑定 `/source` 所在的挂载，已有子挂载不会一并出现在目标路径下。

如果使用：

```bash
mount --rbind /source /target
```

会递归复制已有子挂载，标记为 `unbindable` 的挂载会被跳过。

区别：

```text
--bind
  只绑定当前 mount

--rbind
  绑定当前 mount + 下面已有的 submounts
```

容器场景中非常重要。

例如 Kubernetes 挂载某些宿主机目录时，如果目录下面还有设备、插件、CSI mount，就可能需要递归 bind。

---

## 10. mount namespace：为什么容器有自己的挂载视图

mount namespace 让不同进程看到不同的挂载表。

普通系统中：

```text
host process A
host process B
看到同一套 mount table
```

创建 mount namespace 后：

```text
host mount namespace
  /
  /proc
  /sys
  /data

container mount namespace
  /
  /proc
  /sys
  /app
  /data
```

同一个路径 `/`，在不同 namespace 里可以代表不同 rootfs。

容器启动大致过程：

```text
1. runtime 创建新的 mount namespace
2. 准备容器 rootfs
3. bind/overlay/tmpfs/proc/sys/devpts 等挂载
4. pivot_root 或 chroot 到新 rootfs
5. execve 启动容器进程
```

简单实验：

```bash
sudo unshare --mount --propagation private bash
```

进入新的 mount namespace 后：

```bash
mount -t tmpfs tmpfs /mnt
```

这里使用 `--propagation private` 把新命名空间内的挂载递归设为私有，所以新建的挂载只出现在该命名空间。退出实验 shell 后，命名空间中没有其他进程继续引用时，这个挂载也会释放。

---

## 11. mount propagation：shared / private / slave

mount namespace 解决“挂载表隔离”，但有些时候我们希望挂载事件在 namespace 之间传播。

这就是 mount propagation。

### 11.1 private

```text
private:
  该挂载下发生的 mount/unmount 不向其他挂载传播
  该挂载也不接收其他挂载的传播
```

容器默认通常偏向 private，避免容器影响宿主机。

### 11.2 shared

```text
shared:
  当前 mount 下发生的 mount/unmount 会传播给同一个 peer group
```

适合需要双向传播的场景。

### 11.3 slave

```text
slave:
  可以接收 master 的传播
  但自己的 mount/unmount 不会传播回 master
```

这在容器中很常见：

```text
宿主机新增挂载
  -> 容器能看到

容器内部新增挂载
  -> 不影响宿主机
```

Kubernetes 中一些 volume、CSI、设备插件相关场景会涉及 `rslave` / `rshared`。

---

## 12. 容器里常见的文件系统总览

| 文件系统 / 挂载方式 | 常见路径 | 容器中的作用 |
| --- | --- | --- |
| overlayfs | `/` | 合成容器 rootfs |
| bind mount | `/data`, `/etc/hosts` | 把宿主机文件/目录挂进容器 |
| tmpfs | `/dev`, `/run`, `/dev/shm`, `/tmp` | 内存临时目录 |
| proc | `/proc` | 进程与内核信息 |
| sysfs | `/sys` | 设备与内核对象信息 |
| devpts | `/dev/pts` | pseudo terminal，支持 shell/tty |
| cgroup2 | `/sys/fs/cgroup` | 资源限制与统计接口 |
| mqueue | `/dev/mqueue` | POSIX message queue |
| ext4/xfs | 宿主机磁盘、云盘 | 持久化存储 |
| nfs/cifs/cephfs | volume 路径 | 网络共享存储 |
| fuse | 特定挂载点 | 用户态文件系统，例如对象存储、lazy pull |
| squashfs | 只读镜像/系统 | 某些只读 rootfs 场景 |
| virtiofs/9p | VM/桌面容器/沙箱 | Host 与 VM 共享文件 |

---

## 13. OverlayFS：容器镜像 rootfs 的核心

OverlayFS 是容器 rootfs 最常见的实现方式之一。

它把多个目录合成一个 merged view。

核心参数：

```text
lowerdir  只读层
upperdir  可写层
workdir   内部工作目录
merged    最终看到的挂载点
```

例子：

```bash
mount -t overlay overlay \
  -o lowerdir=/lower,upperdir=/upper,workdir=/work \
  /merged
```

图示：

```mermaid
flowchart TD
  View["merged：容器看到的目录树"]
  Upper["upperdir：可写上层"]
  Lower["lowerdir：镜像底层"]
  Work["workdir：OverlayFS 工作目录"]
  View -->|读取时优先查找| Upper
  View -->|上层未覆盖时查找| Lower
  View -->|新增和修改写入| Upper
  Upper -.->|同一文件系统| Work
```

读取文件时：

```text
先看 upperdir
如果没有，再看 lowerdir
```

写文件时：

```text
新增文件写入 upperdir
首次修改仅存在于 lowerdir 的文件时，按需 copy-up 到 upperdir
```

删除 lowerdir 里的文件时：

```text
在 upperdir 创建 whiteout
用来遮住 lowerdir 里的文件
```

容器镜像场景：

```text
image layer 0 -> lowerdir
image layer 1 -> lowerdir
image layer 2 -> lowerdir
container writable layer -> upperdir
```

最终：

```text
container rootfs = overlay merged view
```

### 13.1 containerd overlayfs snapshotter 中的对应关系

containerd unpack 后：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
├── metadata.db
└── snapshots/
    ├── 10/
    │   └── fs/
    ├── 11/
    │   └── fs/
    ├── 12/
    │   └── fs/
    └── 20/
        ├── fs/
        └── work/
```

可能对应：

```text
snapshots/10/fs  -> image layer 0 committed snapshot
snapshots/11/fs  -> image layer 1 committed snapshot
snapshots/12/fs  -> image layer 2 committed snapshot
snapshots/20/fs  -> container active snapshot upperdir
snapshots/20/work -> container active snapshot workdir
```

生成 mount 参数：

```text
lowerdir=snapshots/12/fs:snapshots/11/fs:snapshots/10/fs
upperdir=snapshots/20/fs
workdir=snapshots/20/work
```

最终挂载到：

```text
/run/containerd/io.containerd.runtime.v2.task/k8s.io/<container-id>/rootfs
```

---

## 14. tmpfs：内存文件系统

tmpfs 是内存文件系统。

特点：

```text
文件位于虚拟内存中
允许交换时可使用 swap
卸载后数据消失
可以设置 size
```

例子：

```bash
mkdir -p /mnt/tmpfs
mount -t tmpfs -o size=64m tmpfs /mnt/tmpfs

df -h /mnt/tmpfs
echo hello > /mnt/tmpfs/a.txt
umount /mnt/tmpfs
```

卸载后 `/mnt/tmpfs/a.txt` 消失。

### 14.1 容器中 tmpfs 的常见用途

常见路径：

```text
/dev
/dev/shm
/run
/tmp
```

Docker 例子：

```bash
docker run --rm \
  --mount type=tmpfs,dst=/cache,tmpfs-size=67108864 \
  busybox sh -c 'mount | grep /cache && df -h /cache'
```

Kubernetes 例子：

```yaml
volumes:
  - name: cache
    emptyDir:
      medium: Memory
      sizeLimit: 64Mi

containers:
  - name: app
    image: busybox
    volumeMounts:
      - name: cache
        mountPath: /cache
```

底层通常就是 tmpfs。

### 14.2 为什么容器里经常用 tmpfs

原因：

```text
1. 临时文件无需常驻持久存储，允许交换时仍可能进入 swap
2. 可以减少对持久存储的读写
3. tmpfs 被卸载后，实例中的数据会释放
4. 可以配合只读 rootfs 提供局部可写目录
5. 用于 /dev/shm 支持共享内存
```

典型场景：

```text
readOnlyRootFilesystem: true
  + /tmp tmpfs
  + /run tmpfs
  + /var/run tmpfs
```

---

## 15. procfs：`/proc`

procfs 是内核提供的进程与系统信息接口。

常见路径：

```text
/proc/self
/proc/<pid>
/proc/cpuinfo
/proc/meminfo
/proc/mounts
/proc/self/mountinfo
/proc/sys
```

挂载：

```bash
mount -t proc proc /proc
```

容器里的 `/proc` 很重要，因为很多程序会读取：

```text
/proc/self/status
/proc/self/cgroup
/proc/meminfo
/proc/cpuinfo
/proc/sys/net
```

但是容器 runtime 通常会配合 namespace 和 masked paths 限制 `/proc` 暴露的信息。

OCI 中常见配置：

```json
{
  "destination": "/proc",
  "type": "proc",
  "source": "proc",
  "options": ["nosuid", "noexec", "nodev"]
}
```

### 15.1 `/proc/self/mountinfo`

这个文件非常关键。

```bash
cat /proc/self/mountinfo
```

容器中也可以看：

```bash
docker run --rm busybox cat /proc/self/mountinfo
```

它告诉你当前进程看到的 mount table。

排查容器挂载时，比单纯 `mount` 更可靠。

---

## 16. sysfs：`/sys`

sysfs 是内核对象和设备模型的用户态接口。

常见路径：

```text
/sys/class
/sys/devices
/sys/block
/sys/bus
/sys/fs
/sys/kernel
```

挂载：

```bash
mount -t sysfs sysfs /sys
```

容器中 `/sys` 常用于：

```text
查看网络设备
查看 block 设备
查看 cgroup
查看内核参数
```

但出于安全原因，容器中的 `/sys` 通常会被限制为只读，或者隐藏某些敏感路径。

OCI 中可能有：

```json
{
  "destination": "/sys",
  "type": "sysfs",
  "source": "sysfs",
  "options": ["nosuid", "noexec", "nodev", "ro"]
}
```

---

## 17. devtmpfs / devpts：`/dev` 与伪终端

### 17.1 `/dev`

`/dev` 用于设备文件。

例如：

```text
/dev/null
/dev/zero
/dev/random
/dev/urandom
/dev/tty
/dev/pts
/dev/shm
```

容器里通常不会把宿主机完整 `/dev` 暴露进去，而是由 runtime 准备一个受控的 `/dev`。

常见方式：

```text
tmpfs 挂载到 /dev
然后创建必要设备节点
再挂载 devpts 到 /dev/pts
再挂载 tmpfs 到 /dev/shm
```

### 17.2 devpts：`/dev/pts`

devpts 用于 pseudo terminal。

当你执行：

```bash
docker exec -it <container> sh
```

或者：

```bash
kubectl exec -it <pod> -- sh
```

就会涉及 pty。

挂载示例：

```bash
mount -t devpts devpts /dev/pts
```

容器里常见参数：

```text
newinstance
ptmxmode=0666
mode=0620
gid=5
```

典型 OCI mount：

```json
{
  "destination": "/dev/pts",
  "type": "devpts",
  "source": "devpts",
  "options": ["nosuid", "noexec", "newinstance", "ptmxmode=0666", "mode=0620"]
}
```

理解：

```text
newinstance
  为容器创建独立 devpts 实例，避免和宿主机 pty 混在一起

ptmxmode
  控制 /dev/pts/ptmx 权限

mode
  控制创建出来的 pts 设备权限
```

---

## 18. cgroup2：资源控制的文件系统接口

cgroup v2 通常挂载在：

```text
/sys/fs/cgroup
```

挂载：

```bash
mount -t cgroup2 cgroup2 /sys/fs/cgroup
```

它看起来像文件系统：

```text
/sys/fs/cgroup/
├── cgroup.controllers
├── cgroup.subtree_control
├── cpu.max
├── memory.max
├── memory.current
├── io.max
└── pids.max
```

但它的作用不是存普通文件，而是提供资源控制接口。

例如：

```bash
cat /sys/fs/cgroup/memory.current
cat /sys/fs/cgroup/cpu.max
```

容器 runtime 会把容器进程加入某个 cgroup，再通过相应控制器的文件设置资源限制。可用文件取决于启用的控制器、当前层级以及容器所见的 cgroup 视图。

在容器里：

```bash
cat /proc/self/cgroup
cat /sys/fs/cgroup/memory.max
```

可以看到当前容器所在的 cgroup 视图。

---

## 19. ext4 / xfs / btrfs / zfs / nfs / fuse 等常见文件系统

### 19.1 ext4

最常见的 Linux 通用文件系统之一。

特点：

```text
成熟
稳定
通用
适合普通系统盘和数据盘
```

云服务器、VM、开发机中很常见。

### 19.2 xfs

生产环境也很常见，尤其是大文件、大容量、高并发写入场景。

特点：

```text
成熟
扩展性好
大容量支持好
常用于云盘、数据盘、容器节点磁盘
```

很多 Kubernetes 节点或云盘场景中会使用 xfs。

### 19.3 btrfs

btrfs 支持：

```text
快照
子卷
校验
压缩
copy-on-write
```

Docker/containerd 曾经或仍可支持 btrfs 相关 snapshotter/storage driver。

但在 Kubernetes 生产节点上，最常见的容器 rootfs 组合仍然是：

```text
宿主机 ext4/xfs
  +
overlayfs snapshotter
```

### 19.4 zfs

zfs 支持：

```text
快照
数据校验
压缩
存储池
copy-on-write
```

在部分场景中可作为容器存储后端，但不是最通用默认选择。

### 19.5 nfs / cifs / cephfs

这些是网络文件系统。

Kubernetes 中可能通过 CSI 挂载：

```text
NFS server
  -> node mount
  -> bind mount into container
```

典型路径：

```text
remote storage
  -> mounted on node
  -> bind mounted into pod
```

### 19.6 FUSE

FUSE 允许用户态程序实现文件系统。

容器相关场景：

```text
对象存储挂载
远程文件系统
加密文件系统
lazy pulling
nydus fuse 模式
gVisor / sandbox 场景中的特殊文件系统
```

注意：在容器里使用 FUSE 往往需要额外权限，例如 `/dev/fuse`、CAP_SYS_ADMIN 或特定 runtime 支持。

### 19.7 squashfs

squashfs 是只读压缩文件系统。

常见于：

```text
LiveCD
嵌入式系统
只读镜像
某些应用分发格式
```

在标准 OCI 容器 rootfs 里不如 overlayfs 常见，但在只读镜像和特殊运行时中可能出现。

---

## 20. OCI `config.json` 中的 mounts

OCI Runtime Spec 中，容器的挂载会写在 `config.json` 的 `mounts` 字段中。

简化示例：

```json
{
  "root": {
    "path": "rootfs",
    "readonly": false
  },
  "mounts": [
    {
      "destination": "/proc",
      "type": "proc",
      "source": "proc",
      "options": ["nosuid", "noexec", "nodev"]
    },
    {
      "destination": "/dev",
      "type": "tmpfs",
      "source": "tmpfs",
      "options": ["nosuid", "strictatime", "mode=755", "size=65536k"]
    },
    {
      "destination": "/dev/pts",
      "type": "devpts",
      "source": "devpts",
      "options": [
        "nosuid",
        "noexec",
        "newinstance",
        "ptmxmode=0666",
        "mode=0620"
      ]
    },
    {
      "destination": "/dev/shm",
      "type": "tmpfs",
      "source": "shm",
      "options": ["nosuid", "noexec", "nodev", "mode=1777", "size=65536k"]
    },
    {
      "destination": "/sys",
      "type": "sysfs",
      "source": "sysfs",
      "options": ["nosuid", "noexec", "nodev", "ro"]
    },
    {
      "destination": "/data",
      "type": "bind",
      "source": "/var/lib/my-data",
      "options": ["rbind", "rw"]
    }
  ]
}
```

要点：

```text
root.path
  是容器根文件系统路径，通常已经由 containerd/shim/runc 准备好

mounts
  是额外挂进去的路径，例如 /proc、/sys、/dev、volume
```

---

## 21. containerd / runc 如何准备容器 rootfs

以下以 containerd 的 OverlayFS snapshotter 和 runc 为例。不同 snapshotter 或运行时可能采用其他根文件系统和挂载路径。

```text
1. containerd pull image
   |
   v
2. content store 保存 manifest/config/layers
   |
   v
3. unpack layers
   |
   v
4. overlayfs snapshotter 生成 committed snapshots
   |
   v
5. 创建容器时基于 image snapshot 创建 active snapshot
   |
   v
6. 生成 overlay mount：
      lowerdir = image layers
      upperdir = container writable layer
      workdir  = overlay workdir
   |
   v
7. containerd-shim 准备 OCI bundle：
      config.json
      rootfs/
   |
   v
8. runc 在新的 mount namespace 中：
      mount rootfs
      mount /proc
      mount /sys
      mount /dev
      mount volumes
      pivot_root/chroot
      解析目标路径，再用 execve 加载容器入口程序
```

图示：

```mermaid
flowchart TD
  Store["Content store 保存镜像层"]
  Snapshots["Snapshotter 解包镜像层并准备 active snapshot"]
  Mount["OverlayFS 挂载合并为 rootfs"]
  Config["OCI config.json 描述 root 和额外挂载"]
  Runtime["runc 在挂载命名空间内准备容器视图"]
  Process["execve 加载容器入口程序"]
  Store --> Snapshots --> Mount --> Runtime --> Process
  Config --> Runtime
```

完成挂载和隔离设置以后，容器进程的程序镜像仍由 Linux 的 exec 机制加载。 [《Linux 进程如何启动：fork、exec 与 execve》](../fork-exec-execve/)

---

## 22. Kubernetes 中常见挂载类型如何对应 Linux mount

### 22.1 emptyDir

普通 emptyDir：

```yaml
volumes:
  - name: cache
    emptyDir: {}
```

通常是节点上的一个目录，然后 bind mount 进容器。

```text
node path
  -> bind mount
  -> container /cache
```

Memory emptyDir：

```yaml
volumes:
  - name: cache
    emptyDir:
      medium: Memory
```

通常对应 tmpfs。

```text
tmpfs
  -> container /cache
```

### 22.2 hostPath

```yaml
volumes:
  - name: host
    hostPath:
      path: /var/log
```

本质：

```text
host /var/log
  --bind-->
container /host-log
```

### 22.3 configMap / secret / projected

这类 volume 由 kubelet 在节点上准备文件内容，再挂进容器。

抽象上可以理解为：

```text
kubelet prepared volume directory
  -> bind mount
  -> container target path
```

Kubernetes 的 Secret 卷使用 tmpfs 存放挂载内容。应用写到其他路径的数据仍遵循对应文件系统的存储规则。

### 22.4 PVC / CSI volume

典型流程取决于驱动。文件系统模式卷通常由驱动准备并发布给 Pod，再由运行时挂入容器。按需附加块设备和暂存卷是可选阶段，例如 NFS 可以直接挂载网络文件系统。原始块设备模式则把设备交给容器。

```text
驱动按需附加设备、挂载文件系统或暂存卷
  -> 发布到节点上的 Pod 卷路径
  -> 挂入容器的目标路径
```

示意：

```text
cloud disk /dev/vdb
  |
  | 挂载已有的 ext4 或 XFS 文件系统
  v
/var/lib/kubelet/plugins/kubernetes.io/csi/.../mount
  |
  | bind mount
  v
container /data
```

---

## 23. 动手实验

> 建议在 Linux VM 中执行，不要在生产机器上执行。
>
> 部分命令需要 root 权限。

### 23.1 实验一：tmpfs

```bash
sudo mkdir -p /mnt/demo-tmpfs
sudo mount -t tmpfs -o size=32m tmpfs /mnt/demo-tmpfs

findmnt /mnt/demo-tmpfs
df -h /mnt/demo-tmpfs

echo hello | sudo tee /mnt/demo-tmpfs/a.txt
cat /mnt/demo-tmpfs/a.txt

sudo umount /mnt/demo-tmpfs
ls /mnt/demo-tmpfs
```

观察：

```text
挂载后 /mnt/demo-tmpfs 是 tmpfs
卸载后内容消失
```

### 23.2 实验二：bind mount

```bash
sudo mkdir -p /mnt/src /mnt/dst
echo hello | sudo tee /mnt/src/a.txt

sudo mount --bind /mnt/src /mnt/dst

cat /mnt/dst/a.txt
echo world | sudo tee -a /mnt/dst/a.txt
cat /mnt/src/a.txt

findmnt /mnt/dst

sudo umount /mnt/dst
```

观察：

```text
/mnt/src 和 /mnt/dst 看到同一份内容
```

### 23.3 实验三：mount 会遮住原目录内容

```bash
sudo mkdir -p /mnt/cover
echo before | sudo tee /mnt/cover/original.txt

ls /mnt/cover

sudo mount -t tmpfs tmpfs /mnt/cover

ls /mnt/cover
echo after | sudo tee /mnt/cover/tmpfs.txt

sudo umount /mnt/cover

ls /mnt/cover
cat /mnt/cover/original.txt
```

观察：

```text
挂载 tmpfs 后 original.txt 暂时不可见
卸载后 original.txt 又出现
```

### 23.4 实验四：OverlayFS

```bash
sudo mkdir -p /mnt/ovl/lower /mnt/ovl/upper /mnt/ovl/work /mnt/ovl/merged

echo "from lower" | sudo tee /mnt/ovl/lower/a.txt

sudo mount -t overlay overlay \
  -o lowerdir=/mnt/ovl/lower,upperdir=/mnt/ovl/upper,workdir=/mnt/ovl/work \
  /mnt/ovl/merged

cat /mnt/ovl/merged/a.txt

echo "new file" | sudo tee /mnt/ovl/merged/b.txt
ls /mnt/ovl/upper

echo "modified" | sudo tee /mnt/ovl/merged/a.txt
cat /mnt/ovl/upper/a.txt

sudo rm /mnt/ovl/merged/a.txt
ls -la /mnt/ovl/upper

sudo umount /mnt/ovl/merged
```

观察：

```text
lowerdir 是只读来源
新文件写入 upperdir
修改 lower 文件时，会 copy-up 到 upperdir
删除 lower 文件时，会在 upperdir 产生 whiteout
```

### 23.5 实验五：mount namespace

```bash
sudo mkdir -p /mnt/ns-demo

# 进入新的 mount namespace
sudo unshare --mount --propagation private bash
```

在新的 shell 中：

```bash
mount -t tmpfs tmpfs /mnt/ns-demo
findmnt /mnt/ns-demo
```

在另一个宿主机 shell 中：

```bash
findmnt /mnt/ns-demo
```

观察：

```text
新命名空间中能找到该 tmpfs 挂载；宿主机原命名空间中找不到这条挂载记录。退出实验 shell 后，tmpfs 随命名空间释放。
```

### 23.6 实验六：查看容器的 mountinfo

启动一个临时容器，再从容器和宿主机分别查看同一份挂载视图：

```bash
container_id=$(docker run --rm -d busybox sleep 600)
docker exec "$container_id" cat /proc/self/mountinfo

pid=$(docker inspect --format '{{.State.Pid}}' "$container_id")
sudo findmnt --task "$pid"
docker stop "$container_id"
```

`findmnt --task` 读取指定进程的挂载表。命令假设 Docker 守护进程运行在当前 Linux 主机上。

---

## 24. 排障命令与常见问题

### 24.1 常用命令

```bash
mount
findmnt
findmnt -T <path>
cat /proc/self/mountinfo
cat /proc/self/mounts
lsns -t mnt
nsenter -t <pid> -m sh
df -h
stat -f <path>
```

查看文件系统类型：

```bash
stat -f -c %T /
stat -f -c %T /proc
stat -f -c %T /sys
stat -f -c %T /dev/shm
```

### 24.2 `permission denied`

常见原因：

```text
1. 没有 CAP_SYS_ADMIN
2. 当前在非特权容器内
3. mount namespace / user namespace 限制
4. SELinux/AppArmor 限制
5. 文件系统不允许对应操作
```

容器内执行 mount 通常需要额外权限。

### 24.3 overlayfs 挂载失败

常见原因：

```text
1. upperdir 和 workdir 不在同一个文件系统
2. workdir 不是空目录
3. upperdir 是只读的
4. lowerdir 路径不存在
5. 底层文件系统不支持 overlayfs 需要的特性
6. 当前内核不支持相关 overlayfs 参数
```

基础要求：

```text
workdir 必须是空目录
workdir 必须和 upperdir 在同一个 filesystem 上
upperdir 必须可写
```

### 24.4 bind mount 后容器目录内容“消失”

这不是删除，而是被 mount 覆盖。

例子：

```bash
docker run -v /empty:/usr/share/nginx/html nginx
```

如果 `/empty` 是空目录，那么容器镜像里原本的 `/usr/share/nginx/html` 会被遮住。

### 24.5 Kubernetes volume 挂载看不到宿主机后续新增 mount

这可能和 mount propagation 有关。

需要关注：

```text
rprivate
rslave
rshared
```

如果容器只需要看到来自节点的挂载，可以配置：

```yaml
mountPropagation: HostToContainer
```

确实需要把容器产生的挂载传播回节点时，Kubernetes 只允许在特权容器中使用以下模式，并要求容器结束时清理这些挂载：

```yaml
mountPropagation: Bidirectional
```

大致对应：

```text
HostToContainer -> rslave
Bidirectional   -> rshared
```

---

## 25. 总结：容器底层常见 mount 模式

### 25.1 rootfs

```text
overlayfs:
  lowerdir = image layers
  upperdir = container writable layer
  workdir  = overlay workdir
  merged   = container rootfs
```

### 25.2 volume

```text
bind mount:
  host path / kubelet prepared path
    -> container path
```

### 25.3 临时目录

```text
tmpfs:
  /dev
  /dev/shm
  /run
  /tmp
  emptyDir medium=Memory
```

### 25.4 内核接口

```text
proc:
  /proc

sysfs:
  /sys

cgroup2:
  /sys/fs/cgroup

devpts:
  /dev/pts

mqueue:
  /dev/mqueue
```

### 25.5 持久化存储

```text
cloud disk / block device:
  ext4/xfs
    -> node mount
    -> bind mount into container

network storage:
  nfs/cephfs/cifs
    -> node mount
    -> bind mount into container
```

---

## 26. 后续学习建议

下一步可以选一个使用文件系统模式 CSI 卷的 Pod，沿着容器内的挂载路径追溯到节点上的存储来源。

1. 在容器内查看 `/proc/self/mountinfo`，找到业务挂载路径对应的记录，记下文件系统类型、设备号，以及该挂载在源文件系统中的根路径。
2. 在 Pod 所在节点用 `findmnt` 查看 kubelet 管理的挂载，结合设备号和源文件系统中的根路径，确认容器里的目录对应节点上的哪一处挂载。
3. 对照 CSI 驱动日志或规范，区分 `NodePublishVolume` 使用的目标路径和 `NodeStageVolume` 使用的暂存路径。暂存步骤取决于驱动是否支持 `STAGE_UNSTAGE_VOLUME`。可以重点看 [CSI 规范的 Node Service RPC](https://github.com/container-storage-interface/spec/blob/v1.12.0/spec.md#node-service-rpc)。
