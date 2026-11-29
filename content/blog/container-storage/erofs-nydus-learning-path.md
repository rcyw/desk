---
title: 'EROFS 与 Nydus 学习路线：从磁盘结构到镜像按需加载'
description: 按阶段学习和验证 EROFS 磁盘结构、VFS 文件读取、Nydus 按需加载和 containerd 集成。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: 'Linux Kernel · EROFS'
    url: https://docs.kernel.org/filesystems/erofs.html
  - label: 'EROFS · erofs-utils'
    url: https://github.com/erofs/erofs-utils
  - label: 'Nydus · Design'
    url: https://github.com/dragonflyoss/nydus/blob/master/docs/nydus-design.md
  - label: 'containerd · Nydus snapshotter'
    url: https://github.com/containerd/nydus-snapshotter
---

## 1. 阅读准备

本篇按阶段给出学习目标、动手步骤和检查问题。可以先读 [EROFS 与 VFS：从镜像结构到容器 rootfs](../erofs-vfs-and-rootfs/)，熟悉 EROFS 的磁盘结构和 VFS 读路径，再沿着本篇学习 Nydus 的镜像按需加载。

---

## 2. 推荐学习主线

建议分成 6 个阶段：

```text
阶段 1：EROFS 内部结构
阶段 2：EROFS 与 VFS / page cache
阶段 3：EROFS 基础实验
阶段 4：Nydus 基础架构
阶段 5：EROFS over fscache
阶段 6：containerd snapshotter 集成与横向对比
```

这条路线的目标是：

```text
从“知道 EROFS 是什么”
  ↓
到“理解 EROFS image 内部如何组织”
  ↓
到“理解容器 read() 如何穿过 VFS/EROFS/page cache”
  ↓
到“理解 Nydus 如何把镜像变成可按需读取的文件系统”
  ↓
到“理解 remote snapshotter 如何接入 containerd”
```

---

## 3. 阶段 1：深入 EROFS 内部结构

### 3.1 学习目标

这一阶段要搞清楚：

```text
一个 EROFS image 文件内部到底长什么样？
目录、文件、inode、数据块是如何组织的？
压缩数据如何定位？
小文件如何优化？
EROFS 为什么适合作为只读镜像格式？
```

---

### 3.2 核心概念

#### 3.2.1 superblock

superblock 是文件系统的全局描述信息。

在 EROFS 中，可以把 superblock 理解为：

```text
整个 EROFS image 的入口
记录文件系统 block size
记录 metadata 起始位置
记录 root inode
记录 feature flags
记录 checksum / UUID 等信息
```

从 VFS 视角看，mount 一个 EROFS image 后，内核会创建：

```text
struct super_block
```

它代表这个挂载实例。

---

#### 3.2.2 inode

inode 描述一个文件或目录的元数据。

EROFS 中的 inode 可能描述：

```text
普通文件
目录
符号链接
设备文件
```

inode 中通常包含：

```text
文件类型
权限 mode
uid / gid
文件大小
数据布局方式
xattr 信息
数据块索引
```

从 VFS 视角看：

```text
路径解析之后，最终会找到 inode
read/write/mmap 主要围绕 inode 对应的 address_space 展开
```

---

#### 3.2.3 compact inode / extended inode

EROFS 有不同 inode 格式：

```text
compact inode:
  metadata 更小
  镜像体积更省
  适合常规文件

extended inode:
  metadata 更完整
  支持更丰富的时间戳、uid/gid、文件大小等信息
```

需要理解的问题：

```text
为什么只读文件系统要压缩 metadata？
为什么容器镜像场景里 metadata 大小也很重要？
compact inode 节省的是哪些空间？
```

容器镜像里通常有大量小文件和 metadata，例如：

```text
Python package metadata
npm package.json
Java class / jar 内部文件
/etc 配置文件
动态库 symlink
```

所以 metadata 本身也会影响启动和读取性能。

---

#### 3.2.4 dentry / directory entry

目录项用于描述：

```text
文件名 → inode
```

例如：

```text
/bin/sh → inode 123
/lib/libc.so.6 → inode 456
/etc/resolv.conf → inode 789
```

从 VFS 视角看：

```text
路径解析：
  /usr/bin/python
    ↓
  /
    ↓
  usr
    ↓
  bin
    ↓
  python
```

每一级路径都会涉及 dentry 查找。

EROFS 作为只读文件系统，目录结构不会变化，因此 dentry cache 的一致性问题比读写文件系统简单。

---

#### 3.2.5 data block

data block 是文件真实内容所在的位置。

普通未压缩文件可以简单理解为：

```text
inode
  ↓
data block index
  ↓
physical block
  ↓
文件内容
```

但压缩 EROFS 更复杂，因为逻辑文件偏移和物理压缩块之间不是一一对应关系。

---

#### 3.2.6 compressed cluster / pcluster

EROFS 的压缩不是把整个文件压成一个大 blob，而是按 cluster 组织。

需要理解：

```text
logical block:
  文件逻辑视角的 block

physical block:
  image 中真实存放数据的 block

compressed cluster:
  一组逻辑数据压缩后的物理区域

pcluster:
  physical cluster，压缩后的物理 cluster
```

读路径中会遇到的问题：

```text
应用只读 4KB
  ↓
可能需要读取一个更大的 compressed cluster
  ↓
解压后得到目标 4KB
```

这涉及：

```text
压缩率
随机读取性能
read amplification
CPU 解压开销
page cache 命中率
```

---

#### 3.2.7 tail packing / inline data

容器镜像中有大量小文件，如果每个小文件都占完整 block，会造成空间浪费。

例如：

```text
/etc/hostname
/etc/hosts
/etc/resolv.conf
package.json
*.dist-info/METADATA
*.pem
*.conf
```

tail packing / inline data 的思路是：

```text
普通方式：
  小文件也单独占 data block

tail packing / inline data：
  小文件内容可以更紧凑地和 metadata 或其他区域放在一起
```

需要理解的问题：

```text
为什么小文件对容器镜像性能影响很大？
为什么 metadata 和小文件优化对冷启动重要？
```

---

#### 3.2.8 xattr

xattr 是 extended attributes。

容器 rootfs 中可能涉及：

```text
security.capability
SELinux label
其他扩展属性
```

学习重点：

```text
EROFS 如何保存 xattr？
OCI layer 里的 xattr 如何转换到 EROFS image？
容器 runtime 是否依赖这些 xattr？
```

---

### 3.3 阶段 1 检查问题

```text
1. mount 一个 EROFS image 后，VFS 中的 super_block 对应什么？
2. EROFS inode 和 VFS inode 是什么关系？
3. 目录项是如何把文件名映射到 inode 的？
4. 压缩文件读取时，逻辑 offset 如何找到物理压缩块？
5. 为什么只读文件系统可以省掉 journal？
6. 为什么 tail packing 对容器镜像重要？
7. compact inode 和 extended inode 的取舍是什么？
```

---

## 4. 阶段 2：EROFS 与 VFS / page cache

### 4.1 学习目标

这一阶段要把 EROFS 和你已经学过的 VFS 联系起来。

重点理解：

```text
read() 如何从 fd 走到 EROFS？
page cache 如何缓存 EROFS 文件内容？
压缩数据什么时候解压？
解压后的数据缓存在哪里？
mmap 和 read 的路径有什么区别？
```

---

### 4.2 read() 路径

典型路径：

```text
应用 read(fd)
  ↓
系统调用入口
  ↓
根据 fd 找到 struct file
  ↓
file 指向 dentry
  ↓
dentry 指向 inode
  ↓
inode 对应 EROFS 文件
  ↓
VFS 调用 EROFS readpage / readahead / iomap 等路径
  ↓
查 page cache
  ↓
命中：返回
  ↓
未命中：读取底层 block
  ↓
必要时解压
  ↓
填充 page cache
  ↓
copy_to_user
```

你需要重点观察：

```text
fd → file → dentry → inode → address_space → page cache
```

---

### 4.3 page cache 命中与未命中

### 第一次读取

```text
应用 read()
  ↓
page cache miss
  ↓
EROFS 定位物理块
  ↓
从 block device / loop image / fscache 读取
  ↓
解压
  ↓
放入 page cache
  ↓
返回给应用
```

### 第二次读取

```text
应用 read()
  ↓
page cache hit
  ↓
直接返回
```

因为 EROFS 是只读文件系统，所以 page cache 中的数据不需要处理复杂的写回一致性问题。

---

### 4.4 mmap 路径

mmap 读取文件时，不是立刻把文件全部读进来，而是建立虚拟地址映射。

大致路径：

```text
应用 mmap(file)
  ↓
建立 VMA
  ↓
访问某个地址
  ↓
触发 page fault
  ↓
根据 inode/address_space 查 page cache
  ↓
miss 则由 EROFS 读取并解压
  ↓
填充 page cache
  ↓
建立 PTE 映射
```

需要理解：

```text
mmap 也是通过 page cache 读取文件内容
page fault 触发实际 IO
EROFS 压缩数据仍然需要解压后进入 page cache
```

---

### 4.5 compressed read 与 page cache

一个关键点：

```text
磁盘上存的是压缩数据
page cache 中通常缓存的是解压后的文件页
```

也就是说：

```text
erofs image:
  compressed physical blocks

page cache:
  decompressed logical file pages
```

这对理解性能很重要：

```text
第一次读：
  IO + 解压

后续读：
  如果 page cache 命中，则不需要再次解压
```

---

### 4.6 阶段 2 检查问题

```text
1. page cache 缓存的是压缩前还是压缩后的数据？
2. mmap 访问 EROFS 文件时，什么时候真正发生 IO？
3. read 4KB 为什么可能导致读取和解压更大的 cluster？
4. EROFS 只读特性如何简化 page cache 一致性？
5. 多个容器共享同一个 EROFS lower 时，page cache 能否共享？
```

---

## 5. 阶段 3：EROFS 基础实验

### 5.1 学习目标

这一阶段要从理论进入实践。

建议你在 Linux 环境中完成：

```text
创建普通 rootfs 目录
打包成 EROFS image
loop mount
观察 mount 信息
观察文件读取
对比 ext4 / squashfs
观察 page cache 行为
```

---

### 5.2 准备目录

```bash
mkdir -p rootfs/{bin,etc,lib,usr/bin}
echo "hello erofs" > rootfs/etc/hello.txt
echo "config" > rootfs/etc/app.conf
```

---

### 5.3 创建 EROFS image

```bash
mkfs.erofs app.erofs rootfs
```

如果系统没有工具，需要安装 erofs-utils：

```bash
apt install erofs-utils
```

---

### 5.4 挂载 EROFS image

```bash
mkdir -p /mnt/erofs-test
mount -t erofs -o loop app.erofs /mnt/erofs-test
```

查看：

```bash
findmnt /mnt/erofs-test
mount | grep erofs
ls -l /mnt/erofs-test
cat /mnt/erofs-test/etc/hello.txt
```

尝试写入：

```bash
echo "new" > /mnt/erofs-test/etc/new.txt
```

预期失败，因为 EROFS 是只读文件系统。

---

### 5.5 观察 VFS / inode 信息

```bash
stat /mnt/erofs-test/etc/hello.txt
ls -li /mnt/erofs-test/etc/
```

可以观察：

```text
inode number
文件权限
文件大小
mtime
```

---

### 5.6 观察 page cache

可以用一些工具辅助观察：

```bash
vmtouch /mnt/erofs-test/etc/hello.txt
```

或者通过重复读取观察 IO 变化：

```bash
time cat /mnt/erofs-test/etc/hello.txt
time cat /mnt/erofs-test/etc/hello.txt
```

更深入可以结合：

```bash
perf
bpftrace
strace
drop_caches
```

例如：

```bash
echo 3 > /proc/sys/vm/drop_caches
cat /mnt/erofs-test/etc/hello.txt
cat /mnt/erofs-test/etc/hello.txt
```

---

### 5.7 对比 SquashFS

```bash
mksquashfs rootfs app.squashfs
mount -t squashfs -o loop app.squashfs /mnt/squashfs-test
```

对比：

```text
镜像大小
挂载方式
读取性能
小文件表现
压缩率
工具链体验
```

---

### 5.8 阶段 3 检查问题

```text
1. EROFS image 是否可以直接 mount？
2. mount 之后 VFS 看到的是什么？
3. 为什么写入失败？
4. stat 看到的 inode 信息来自哪里？
5. 多次读取同一个文件，page cache 行为如何变化？
6. EROFS 和 SquashFS 的实验体验有什么不同？
```

---

## 6. 阶段 4：Nydus 基础架构

### 6.1 学习目标

这一阶段开始进入 Nydus。

重点理解：

```text
Nydus 为什么需要自己的镜像格式？
bootstrap 和 blob 分别是什么？
nydus-snapshotter 在 containerd 里扮演什么角色？
nydusd 负责什么？
RAFS v5 / v6 的区别是什么？
```

---

### 6.2 Nydus 的核心目标

Nydus 要解决的问题：

```text
传统 OCI 镜像需要完整下载 layer
传统 OCI 镜像需要 unpack
大镜像冷启动慢
大量小文件解包慢
多个节点重复下载镜像
```

Nydus 的思路：

```text
启动前只准备 metadata
真正的数据按需读取
缓存已经读取过的数据
减少完整 pull / unpack 成本
```

---

### 6.3 bootstrap / blob

Nydus 镜像通常可以拆成：

```text
bootstrap:
  文件树 metadata
  inode/dentry/chunk mapping
  较小
  启动前需要准备好

blob:
  文件真实数据
  可以远程按需读取
```

关键理解：

```text
container 启动时，不一定需要完整 blob
只要 bootstrap 可用，就知道文件树长什么样
当应用读取某个文件时，再去读取对应 blob chunk
```

路径：

```text
container read /usr/bin/python
  ↓
根据 bootstrap 找到文件 metadata
  ↓
定位 chunk
  ↓
从 cache 或 remote blob 获取数据
  ↓
返回给容器
```

---

### 6.4 nydus-snapshotter

nydus-snapshotter 是 containerd 的 external snapshotter。

它负责：

```text
接收 containerd snapshotter API 调用
管理 snapshot metadata
准备 mount
启动或连接 nydusd
返回 mount 信息给 containerd
```

链路：

```text
kubelet
  ↓
CRI
  ↓
containerd
  ↓
snapshot service
  ↓
nydus-snapshotter
  ↓
nydusd / EROFS mount / FUSE mount
  ↓
container rootfs
```

---

### 6.5 nydusd

nydusd 是用户态 daemon。

在经典模式下，它可能负责：

```text
处理 FUSE 请求
解析 bootstrap
管理 blob cache
读取远端 registry / object storage / Dragonfly
校验 chunk digest
按需下载数据
```

FUSE 读路径：

```text
container read()
  ↓
VFS
  ↓
FUSE kernel module
  ↓
nydusd
  ↓
cache / remote
  ↓
返回数据
```

---

### 6.6 RAFS v5 / RAFS v6

需要区分：

```text
RAFS v5:
  Nydus 早期/经典格式
  更多依赖 nydusd/FUSE 路径

RAFS v6:
  更接近/兼容 EROFS
  面向 in-kernel EROFS + fscache 方向
```

理解重点：

```text
为什么 Nydus 要从纯用户态 FUSE 路径演进到 EROFS/fscache？
减少上下文切换
减少 FUSE 数据路径开销
利用内核文件系统和 page cache 能力
更好地和 Linux 原生机制结合
```

---

### 6.7 阶段 4 检查问题

```text
1. Nydus 为什么要把镜像拆成 bootstrap 和 blob？
2. bootstrap 里保存的是文件内容还是 metadata？
3. blob 是否必须在容器启动前完整下载？
4. nydus-snapshotter 和 nydusd 的分工是什么？
5. RAFS v6 为什么要靠近 EROFS？
```

---

## 7. 阶段 5：EROFS over fscache

### 7.1 学习目标

这一阶段是 EROFS 和 Nydus 结合的重点。

需要理解：

```text
page cache 和 fscache 的区别
EROFS 如何通过 fscache 支持远程按需读取
cache miss 如何触发数据获取
为什么这能减少 FUSE 数据路径开销
```

---

### 7.2 page cache vs fscache

### page cache

```text
page cache:
  内存缓存
  缓存文件内容页
  read/mmap/page fault 直接相关
  由 VFS 和具体文件系统使用
```

### fscache

```text
fscache:
  本地持久缓存框架
  常用于网络文件系统 / 远程文件系统
  可以把远端数据缓存到本地磁盘
  page cache 被回收后，仍可从 fscache 找回数据
```

区别：

```text
page cache:
  内存层

fscache:
  本地磁盘缓存层 / 远程数据缓存层
```

---

### 7.3 lazy pulling 中的缓存层次

第一次读取：

```text
container read()
  ↓
page cache miss
  ↓
fscache miss
  ↓
从远端 blob 拉取 chunk
  ↓
写入 fscache
  ↓
解压 / 填充 page cache
  ↓
返回应用
```

第二次读取：

```text
container read()
  ↓
page cache hit
  ↓
直接返回
```

page cache 被回收后再次读取：

```text
container read()
  ↓
page cache miss
  ↓
fscache hit
  ↓
从本地缓存恢复
  ↓
填充 page cache
  ↓
返回应用
```

---

### 7.4 EROFS over fscache 读路径

可以这样理解：

```text
container read /usr/bin/python
  ↓
VFS
  ↓
EROFS
  ↓
page cache
  ↓
fscache
  ↓
cache miss
  ↓
用户态 daemon / backend 拉取远端 blob chunk
  ↓
填充本地缓存
  ↓
EROFS 返回数据
```

目标：

```text
文件系统语义走内核 EROFS
远程数据缓存走 fscache
缺失数据拉取由用户态 daemon/backend 配合
减少 FUSE 在热路径中的开销
```

---

### 7.5 阶段 5 检查问题

```text
1. page cache 和 fscache 分别缓存什么？
2. page cache miss 之后一定会访问远端吗？
3. fscache hit 时是否还需要远端拉取？
4. EROFS over fscache 为什么适合 lazy loading？
5. 它和 FUSE 模式相比，可能减少哪些开销？
```

---

## 8. 阶段 6：containerd snapshotter 集成与横向对比

### 8.1 学习目标

这一阶段要把 EROFS/Nydus 放回 containerd 和容器运行时链路中。

要搞清楚：

```text
containerd 如何调用 snapshotter？
nydus-snapshotter 如何返回 mount？
runc 最后看到的 rootfs 是什么？
OverlayFS upperdir 如何参与？
Nydus 和 stargz / overlaybd / overlayfs snapshotter 有什么差异？
```

---

### 8.2 containerd snapshotter 基本接口

重点关注：

```text
Prepare
View
Commit
Remove
Mounts
```

其中：

```text
Prepare:
  创建可写 snapshot

View:
  创建只读 snapshot

Mounts:
  返回需要挂载的信息
```

你需要理解：

```text
snapshotter 不是直接启动容器
snapshotter 负责准备 rootfs 视图
containerd / runtime 根据 snapshotter 返回的 mounts 继续创建容器
```

---

### 8.3 传统 overlayfs snapshotter

传统路径：

```text
pull OCI image
  ↓
content store
  ↓
unpack layer
  ↓
snapshotter 生成 lowerdir
  ↓
OverlayFS lowerdir + upperdir + workdir
  ↓
merged rootfs
  ↓
runc 使用 merged rootfs
```

特点：

```text
完整下载
完整解包
本地目录层
overlayfs 组合 rootfs
```

---

### 8.4 nydus snapshotter

Nydus 路径：

```text
pull / resolve nydus image metadata
  ↓
准备 bootstrap
  ↓
blob 可以远程按需读取
  ↓
nydus-snapshotter 返回 mount
  ↓
nydusd / EROFS / fscache 提供只读文件树
  ↓
OverlayFS 或 runtime 组合可写层
  ↓
container rootfs
```

特点：

```text
不必完整下载所有数据
不必传统 unpack
文件数据可按需读取
缓存可复用
```

---

### 8.5 Nydus/EROFS 是否还需要 OverlayFS？

很多情况下仍然需要。

原因：

```text
Nydus / EROFS:
  提供只读镜像层

容器运行时:
  需要可写 rootfs 视图
```

所以通常仍然是：

```text
readonly lower
  +
writable upper
  ↓
merged rootfs
```

不同实现可能不同：

```text
方式一：
  Nydus/EROFS 提供 lowerdir
  OverlayFS 提供 upperdir

方式二：
  snapshotter 返回多个 mount
  runtime 组合挂载

方式三：
  某些 sandbox/runtime 内部实现 union 语义
```

---

### 8.6 和其他 lazy pulling 方案对比

| 方案 | 核心思路 | 优点 | 代价 |
| --- | --- | --- | --- |
| overlayfs snapshotter | tar layer 解包成本地目录 | 成熟、默认、稳定 | 冷启动慢、解包成本高 |
| stargz snapshotter | tar/gzip + TOC | 兼容 OCI 思路 | 仍受 tar/gzip 格式影响 |
| Nydus | bootstrap + blob + chunk | lazy pulling 强、缓存友好 | 需要转换镜像和额外组件 |
| EROFS over fscache | 内核只读 FS + 本地缓存 | 内核路径、减少 FUSE 开销 | 依赖内核能力和生态 |
| OverlayBD | 块设备按需读取 | 适合块层抽象 | 文件级语义不如 Nydus 直观 |

### eStargz / stargz-snapshotter

```text
eStargz:
  更贴近 OCI tar.gz layer
  在 gzip layer 中增加 TOC
  支持按需拉取
  兼容性较好
```

### Nydus

```text
Nydus:
  更像重新设计镜像文件系统
  bootstrap + blob
  chunk-based
  更强调去重、性能、安全校验、按需加载
```

### OverlayBD

```text
OverlayBD:
  更偏 block device 思路
  把镜像表示成块设备
  按需读取 block
```

---

### 8.7 阶段 6 检查问题

```text
1. containerd 的 snapshotter 到底负责什么？
2. overlayfs snapshotter 和 nydus-snapshotter 的 Mounts 返回有什么不同？
3. runc 最终看到的是 EROFS、FUSE，还是 overlayfs merged？
4. lazy pulling 优化的是 pull time、unpack time，还是 first read latency？
5. Nydus 和 eStargz 的核心差异是什么？
6. OverlayBD 为什么是 block-device-oriented？
```

---

## 9. 后续推荐实战实验

### 9.1 EROFS 本地实验

目标：

```text
用 mkfs.erofs 创建 image
mount -t erofs 挂载
观察只读行为
观察 inode / mount 信息
对比 squashfs
```

实验命令：

```bash
mkdir -p rootfs/etc
echo "hello erofs" > rootfs/etc/hello.txt

mkfs.erofs app.erofs rootfs

mkdir -p /mnt/erofs-test
mount -t erofs -o loop app.erofs /mnt/erofs-test

findmnt /mnt/erofs-test
cat /mnt/erofs-test/etc/hello.txt
stat /mnt/erofs-test/etc/hello.txt
```

---

### 9.2 page cache 实验

目标：

```text
观察第一次读取和第二次读取的差异
理解 page cache hit / miss
```

实验命令：

```bash
echo 3 > /proc/sys/vm/drop_caches
time cat /mnt/erofs-test/etc/hello.txt
time cat /mnt/erofs-test/etc/hello.txt
```

可选工具：

```bash
vmtouch
perf
bpftrace
strace
```

---

### 9.3 containerd snapshotter 观察实验

目标：

```text
观察普通 overlayfs snapshotter 的 unpack 结果
理解 lowerdir / upperdir / workdir / merged
```

推荐观察路径：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
/var/lib/containerd/io.containerd.content.v1.content/
```

推荐命令：

```bash
ctr images pull docker.io/library/busybox:latest
ctr images mount docker.io/library/busybox:latest /mnt/busybox-rootfs
findmnt /mnt/busybox-rootfs
```

---

### 9.4 Nydus 实验方向

目标：

```text
部署 nydus-snapshotter
转换 OCI image 为 Nydus image
用 containerd 通过 nydus-snapshotter 启动容器
观察 bootstrap / blob / cache
```

需要关注：

```text
nydusify
nydus-snapshotter
nydusd
containerd config
registry mirror
image annotations
```

---

## 10. 推荐下一轮学习问题

下一轮可以直接用下面这段作为开场：

```text
请你循序渐进讲解 EROFS 的内部结构：superblock、inode、dentry、data block、compressed cluster、tail packing、compact inode / extended inode、xattr，以及 mkfs.erofs 从普通 rootfs 目录生成 EROFS image 的过程。请把这些概念和 Linux VFS、read()、mmap、page cache 的访问路径联系起来讲解。
```

学完 EROFS 内部结构后，再进入：

```text
请你循序渐进讲解 Nydus 的内部架构：nydus-snapshotter、nydusd、bootstrap、blob、RAFS v5/v6、EROFS over fscache、page cache/fscache、lazy pulling 读路径，并把它和 containerd snapshotter、OverlayFS、runc rootfs 连接起来。
```

---

## 11. 最终学习路线总结

推荐路线：

```text
1. EROFS 内部结构
   superblock / inode / dentry / data block / compressed cluster

2. EROFS 与 VFS/page cache
   read / mmap / page fault / decompression / page cache

3. EROFS 实验
   mkfs.erofs / mount / stat / page cache / squashfs 对比

4. Nydus 架构
   nydus-snapshotter / nydusd / bootstrap / blob / RAFS

5. EROFS over fscache
   page cache vs fscache / cache miss / on-demand read

6. containerd 集成
   snapshotter Prepare/View/Mounts / rootfs / OverlayFS upperdir

7. 横向对比
   overlayfs snapshotter / stargz snapshotter / nydus / overlaybd / squashfs
```

核心目标：

> 从“容器镜像是 tar layer + overlayfs”这条默认路径，扩展到“容器镜像可以被组织成面向 lazy loading 的只读文件系统，并通过 snapshotter 接入 containerd”的完整理解。
