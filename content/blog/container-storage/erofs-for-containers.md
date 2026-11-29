---
title: '容器中的 EROFS：只读镜像、OverlayFS 与 Nydus'
description: 了解 EROFS 在容器镜像中的用途，以及它与 Linux VFS、OverlayFS 和 Nydus 按需加载的关系。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: 'Linux Kernel · EROFS'
    url: https://docs.kernel.org/filesystems/erofs.html
  - label: 'Linux Kernel · OverlayFS'
    url: https://docs.kernel.org/filesystems/overlayfs.html
  - label: 'Nydus · Design'
    url: https://github.com/dragonflyoss/nydus/blob/master/docs/nydus-design.md
---

> 本文介绍 EROFS 作为只读文件系统在容器镜像中的用途，并梳理它与 OverlayFS、Nydus 的关系。镜像内部结构可继续读 [EROFS 与 VFS：从镜像结构到容器 rootfs](../erofs-vfs-and-rootfs/)。

## 1. EROFS 是什么？

EROFS，全称 **Enhanced Read-Only File System**，可以理解为：

> 一种 Linux 内核原生支持的高性能只读文件系统，适合把不可变的 rootfs、系统分区、容器镜像层打包成可直接挂载的镜像。

它的核心特点是：

- 只读：镜像创建后，运行时不能直接修改。
- 面向 immutable 场景：适合系统镜像、容器镜像层、嵌入式 rootfs。
- 支持压缩：可以减少镜像体积。
- 读取性能较好：尤其强调随机读取、page cache 友好性。
- 内核原生支持：不是单纯的用户态镜像格式。

可以用一句话理解：

```text
普通目录
  ↓ 打包
erofs image
  ↓ mount
只读文件系统
```

示例：

```bash
mkfs.erofs app.erofs ./rootfs
mount -t erofs -o loop app.erofs /mnt
```

挂载后，`/mnt` 下的内容可以读取，但不能直接修改。

---

## 2. EROFS 解决什么问题？

很多场景中的文件系统天然不需要运行时写入，例如：

```text
Android 系统分区
嵌入式设备系统镜像
容器镜像 layer
Serverless / sandbox rootfs
只读软件包
```

这些场景的共同特点是：

```text
构建阶段：文件内容确定
运行阶段：主要读取
```

因此，没有必要使用 ext4/xfs 这种完整读写文件系统。

EROFS 的目标是：

```text
更小的镜像体积
更快的随机读取
更好的 page cache 命中
更低的运行时开销
适合作为 immutable rootfs
```

---

## 3. EROFS 和 ext4 的区别

ext4 是通用读写文件系统：

```text
ext4:
  支持读
  支持写
  支持删除
  支持修改 metadata
  支持 journal
```

EROFS 是 create-once read-only 文件系统：

```text
EROFS:
  支持读
  不支持运行时写入
  不需要 journal
  可以压缩
  可以去重
  结构更适合只读镜像
```

所以可以这样区分：

```text
宿主机根文件系统：ext4 / xfs / btrfs
容器只读镜像层：EROFS / SquashFS / RAFS / tar layer
```

---

## 4. EROFS 和 SquashFS 的关系

EROFS 和 SquashFS 都是只读压缩文件系统。

粗略对比：

| 维度         | SquashFS       | EROFS                 |
| ------------ | -------------- | --------------------- |
| 是否只读     | 是             | 是                    |
| 是否压缩     | 是             | 是                    |
| 典型场景     | LiveCD、嵌入式 | Android、容器、嵌入式 |
| 主要目标     | 节省空间       | 空间 + 读取性能       |
| 容器镜像场景 | 可用           | 更受关注              |
| 内核支持     | 成熟           | 新一些，但已进入主线  |

可以简单理解：

```text
SquashFS:
  老牌只读压缩文件系统
  常用于 LiveCD、嵌入式镜像、只读 rootfs

EROFS:
  较新的只读文件系统
  更强调运行时性能、随机读取、page cache 友好、容器场景
```

---

## 5. EROFS 在 VFS 视角是什么？

从 Linux VFS 视角看，EROFS 和 ext4、xfs、overlayfs 一样，都是一个具体文件系统实现。

挂载 EROFS 后，内核仍然会创建对应的：

```text
super_block
inode
dentry
file
address_space
page cache
```

应用访问路径仍然是：

```text
应用 read()
  ↓
fd
  ↓
struct file
  ↓
dentry
  ↓
inode
  ↓
EROFS filesystem operations
  ↓
page cache
  ↓
block device / image file / fscache / remote backend
```

也就是说：

> EROFS 并不会绕过 VFS，它是接入 VFS 的一个具体只读文件系统。

---

## 6. EROFS 和 page cache 的关系

EROFS 是只读文件系统，因此和 page cache 的关系比较简单。

读取文件时：

```text
应用 read()
  ↓
VFS 查找 inode
  ↓
EROFS 定位文件数据块
  ↓
如果 page cache 命中：直接返回
  ↓
如果未命中：从底层设备读取，必要时解压，然后放入 page cache
```

因为文件内容不会变，所以缓存一致性问题比读写文件系统简单很多。

这也是 EROFS 适合容器镜像、系统镜像的原因之一：

```text
镜像内容 immutable
page cache 可以被多个进程/容器共享
相同文件内容不需要重复缓存
```

---

## 7. EROFS 和 OverlayFS 的关系

EROFS 和 OverlayFS 不是同一个东西。

```text
EROFS:
  一个只读文件系统
  负责表示一份 immutable image

OverlayFS:
  一个联合挂载文件系统
  负责把 lowerdir + upperdir 合成一个 merged rootfs
```

在容器场景中，它们可以配合使用：

```text
lowerdir: EROFS 只读镜像层
upperdir: ext4/xfs 上的可写目录
workdir: OverlayFS 工作目录
merged: 容器看到的 rootfs
```

示意图：

```text
container rootfs /merged
        ↑
    OverlayFS
        ↑
 ┌───────────────┬───────────────┐
 │ lowerdir      │ upperdir      │
 │ EROFS image   │ writable dir  │
 └───────────────┴───────────────┘
```

容器内读文件：

```text
先查 upperdir
没有则查 lowerdir 的 EROFS
```

容器内写文件：

```text
如果文件来自 lowerdir
  ↓
copy-up 到 upperdir
  ↓
修改 upperdir 中的副本
```

因此：

> EROFS 可以作为容器镜像的只读层，OverlayFS 负责提供容器运行时的可写视图。

---

## 8. EROFS 和 Nydus 的关系

需要准确区分：

```text
EROFS 是文件系统格式 / 内核文件系统实现
Nydus 是镜像加速 / lazy pulling 系统
```

Nydus 不等于 EROFS。

Nydus 的目标是：

```text
不用完整拉取镜像
容器启动时按需读取文件数据
```

Nydus 里历史上有自己的镜像格式 RAFS：

```text
Nydus
  ├── RAFS v5 / v6 image format
  ├── nydusd
  ├── nydus-snapshotter
  ├── blobcache
  ├── lazy pulling
  └── 可结合 EROFS / fscache
```

可以这样理解：

```text
早期 / 常见 Nydus：
  RAFS + nydusd + FUSE / userspace daemon + cache

新方向：
  RAFS v6 兼容 EROFS
  EROFS in-kernel filesystem
  fscache 负责按需缓存
  尽量减少 FUSE 数据路径开销
```

---

## 9. EROFS over fscache 的大致链路

在 EROFS over fscache 场景中，可以理解为：

```text
EROFS 负责文件系统语义
fscache 负责本地缓存远端数据
用户态 daemon 负责缺失数据的拉取
```

读路径大致是：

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
本地缓存命中：返回
  ↓
未命中：从远端 blob / registry / cache system 拉取数据
```

目标是：

```text
让镜像文件系统格式更接近 Linux 内核原生文件系统
减少 FUSE 开销
提升 page cache / fscache 利用效率
适合 lazy loading
```

---

## 10. EROFS 和传统 OCI layer tar.gz 的区别

传统 OCI 镜像 layer 本质上是 tar 包：

```text
layer.tar.gz
  ↓ 解压
普通目录
  ↓ overlayfs lowerdir
容器 rootfs
```

传统方式通常需要：

```text
下载 layer
解压 layer
落盘成目录
再由 overlayfs 使用
```

EROFS 方式更像：

```text
下载 / 准备 erofs image
  ↓
直接 mount
  ↓
作为只读 rootfs/lowerdir 使用
```

对比：

| 方式 | 运行前是否要解压成目录 | 是否可直接 mount | 是否适合 lazy loading |
| --- | --: | --: | --: |
| tar.gz layer | 通常需要 | 否 | 较弱 |
| EROFS image | 不需要传统解包 | 是 | 较强 |
| Nydus RAFS | 不需要传统解包 | 通过 nydusd/FUSE 或新路径 | 强 |
| stargz | 不完全解包 | 通过 snapshotter | 强 |

---

## 11. 容器 rootfs 视角下的几种路径

### 11.1 传统 containerd + overlayfs

```text
registry
  ↓ pull layer.tar.gz
content store
  ↓ unpack
snapshotter
  ↓
lowerdir1/lowerdir2/lowerdir3
  ↓
OverlayFS
  ↓
container rootfs
```

### 11.2 EROFS 镜像方式

```text
registry / image store
  ↓
erofs image
  ↓ mount -t erofs
readonly filesystem
  ↓
OverlayFS lowerdir
  ↓
container rootfs
```

### 11.3 Nydus / lazy pulling

```text
registry / remote backend / Dragonfly
  ↓ 按需读取 blob
Nydus / EROFS over fscache / RAFS
  ↓
VFS 可见的只读文件树
  ↓
OverlayFS 或直接作为 rootfs
  ↓
container rootfs
```

---

## 12. EROFS 在容器领域是否常见？

需要分层判断。

### 12.1 Android / 嵌入式领域

在 Android、嵌入式、只读系统分区中，EROFS 已经是比较成熟、常见的方案之一。

### 12.2 普通 Kubernetes / containerd 默认路径

普通 Kubernetes / containerd 默认主流仍然是：

```text
OCI image layer.tar.gz
  ↓
pull
  ↓
content store
  ↓
unpack
  ↓
overlayfs snapshotter
  ↓
lowerdir / upperdir / merged
  ↓
container rootfs
```

所以大多数普通 Kubernetes 集群里，默认看到的仍然是：

```text
overlayfs snapshotter + 解包后的目录层
```

而不是默认 EROFS。

### 12.3 镜像加速 / lazy pulling 场景

在以下场景中，EROFS / Nydus 这条路线非常重要：

```text
大镜像启动优化
Serverless 冷启动优化
大规模 CI sandbox 快速创建
AI Agent sandbox 快速启动
镜像 lazy pulling
remote snapshotter
Dragonfly / Nydus 镜像分发加速
```

更准确的结论是：

> 传统 Kubernetes / containerd 默认主流仍然是 OCI tar layer + overlayfs snapshotter；
>
> 但在镜像加速、lazy pulling、Serverless、CI sandbox、大规模容器启动优化场景里，Nydus / EROFS / fscache 是非常重要、真实存在且有生产实践的技术方向。

---

## 13. 为什么容器领域会关注 EROFS？

因为容器镜像天然适合 EROFS：

```text
镜像 layer 本来就是 immutable
大量容器共享相同镜像内容
启动时经常只访问少量文件
传统 tar.gz layer 解包成本高
大镜像冷启动慢
```

EROFS 可以帮助：

```text
减少解包成本
减少重复存储
提升随机读取性能
更好利用 page cache
更适合远程按需加载
```

尤其适合：

```text
大规模 Kubernetes 集群
Serverless 冷启动
CI sandbox 快速启动
AI Agent sandbox 快速创建
边缘计算 / Android / 嵌入式系统
```

这和以下技术线是连在一起的：

```text
containerd snapshotter
Nydus
Dragonfly
gVisor sandbox
rootfs lazy loading
remote snapshotter
```

---

## 14. EROFS、Nydus、Dragonfly、OverlayFS 的定位

可以这样记：

```text
tar.gz layer:
  适合分发，但运行前通常要解包

OverlayFS:
  负责把只读层和可写层组合成容器 rootfs

EROFS:
  适合承载只读镜像层

Nydus:
  负责 lazy pulling / 按需加载镜像数据

Dragonfly:
  负责 P2P 分发加速
```

它们在完整链路中的位置：

```text
VFS / page cache
  ↓
只读文件系统实现：EROFS
  ↓
容器镜像层表示
  ↓
remote snapshotter / Nydus lazy loading
  ↓
快速启动容器 / sandbox
```

---

## 15. 后续需要继续深入的概念

下面按镜像布局、读取路径和按需加载梳理相关概念。

---

### 15.1 EROFS image layout

需要理解一个 EROFS image 内部到底如何组织：

```text
superblock
inode table
directory entry
data block
compressed cluster
metadata block
xattr
device table
```

核心问题：

```text
一个 erofs image 文件内部到底怎么组织？
文件路径如何映射到 inode？
inode 如何找到数据块？
压缩数据块如何定位？
```

---

### 15.2 compact inode / extended inode

EROFS 有不同 inode 格式：

```text
compact inode:
  更小，metadata 更省

extended inode:
  支持更完整的时间戳、uid/gid、文件大小等信息
```

这会影响：

```text
镜像体积
metadata 表达能力
文件系统功能完整性
```

---

### 15.3 tail packing / inline data

容器镜像里小文件非常多，例如：

```text
/etc/hosts
/etc/resolv.conf
Python package metadata
npm package.json
动态库 symlink
配置文件
```

如果每个小文件都占一个完整 block，会浪费空间。

EROFS 有 tail packing / inline data 这类优化：

```text
普通方式：
  小文件也占独立 block

tail packing:
  小文件尾部数据可以和 metadata 更紧密放在一起
```

这对容器镜像很重要，因为容器镜像里小文件非常多。

---

### 15.4 compression cluster / pcluster

EROFS 的压缩不是“整个文件压成一个大 blob”，而是按 cluster 组织。

需要理解：

```text
logical block
physical block
compressed cluster
pcluster
decompression
read amplification
```

关键问题：

```text
读取文件中间 4KB 数据时，需要解压多少数据？
压缩块越大，压缩率越好，但随机读取放大越严重
压缩块越小，随机读取更快，但压缩率可能下降
```

这和 lazy pulling 的关系很大。

---

### 15.5 fscache 是什么？

fscache 是 Linux 中给网络文件系统 / 远程文件系统使用的缓存框架。

大致作用：

```text
远端数据
  ↓
本地缓存
  ↓
VFS / 文件系统读取
```

在 EROFS over fscache 场景中：

```text
EROFS 负责文件系统语义
fscache 负责本地缓存远端数据
用户态 daemon 负责缺失数据的拉取
```

---

### 15.6 page cache vs fscache

这两个缓存需要区分：

```text
page cache:
  缓存“文件内容页”
  属于内存缓存
  VFS/read/mmap 直接相关

fscache:
  缓存“远程文件系统的数据”
  可以落到本地磁盘
  常用于网络/远程/按需加载场景
```

简单说：

```text
page cache:
  内存层缓存

fscache:
  本地持久缓存层
```

在 lazy pulling 中：

```text
第一次读：
  远端下载 → fscache → page cache → 应用

第二次读：
  page cache 命中，最快

page cache 被回收后再读：
  fscache 命中，不需要远端下载
```

---

### 15.7 nydus-snapshotter

nydus-snapshotter 是 containerd 侧的 external snapshotter。

它负责：

```text
接收 containerd snapshotter API 调用
准备 mount
管理 snapshot metadata
调用 / 管理 nydusd
返回 mount 信息给 containerd
```

在 containerd 链路中：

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
nydused / EROFS mount / FUSE mount
  ↓
container rootfs
```

---

### 15.8 nydusd

nydusd 是 Nydus 的用户态 daemon。

它可能承担：

```text
处理 FUSE 请求
管理 blob cache
读取远端 registry / object storage / Dragonfly
校验 chunk digest
按需下载数据
```

FUSE 模式下读路径：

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

在 EROFS + fscache 模式下，目标是让更多路径走 kernel EROFS，减少 FUSE 数据路径开销。

---

### 15.9 RAFS v5 / RAFS v6

Nydus 中的 RAFS 需要区分版本：

```text
RAFS v5:
  Nydus 早期/经典格式
  更多依赖 nydusd/FUSE 路径

RAFS v6:
  更接近/兼容 EROFS
  目标是 in-kernel EROFS + fscache
```

这是理解 Nydus 演进的关键。

---

### 15.10 bootstrap / blob / metadata

Nydus 镜像通常可以拆成：

```text
bootstrap:
  文件树 metadata
  inode/dentry/chunk mapping
  较小，需要提前准备

blob:
  真实文件数据块
  可以远程按需读取
```

这个模型非常重要：

```text
启动前只需要 bootstrap
运行时按需读取 blob chunk
```

这正是 lazy pulling 的基础。

---

### 15.11 OCI layer 到 Nydus image 的转换

传统 OCI 镜像：

```text
manifest
config
layer1.tar.gz
layer2.tar.gz
layer3.tar.gz
```

Nydus 化之后：

```text
manifest
config
nydus bootstrap
nydus blob
annotations
```

关键问题：

```text
原始 tar layer 里的文件如何转成 chunk？
文件 metadata 如何进入 bootstrap？
chunk digest 如何计算？
多个 layer 如何合并？
whiteout 如何处理？
```

---

### 15.12 nydusify

nydusify 是把普通 OCI image 转换为 Nydus image 的工具。

它大致做这些事：

```text
pull 原始 OCI image
解析 layer
构建 RAFS/EROFS metadata
生成 bootstrap
生成 blob
push 转换后的 image
写入 annotations
```

这部分和 containerd pull/unpack 链路高度相关，值得后续重点学习。

---

### 15.13 Nydus/EROFS 是否还需要 OverlayFS？

很多情况下仍然需要。

原因是：

```text
Nydus / EROFS:
  提供只读镜像层

容器运行时:
  需要可写 rootfs 视图
```

所以通常仍然需要：

```text
readonly lower
  +
writable upper
  ↓
merged rootfs
```

不同实现方式可能不同：

```text
方式一：
  Nydus/EROFS 提供 lowerdir
  OverlayFS 提供 upperdir

方式二：
  snapshotter 返回多个 mount
  runtime 组合挂载

方式三：
  某些 sandbox/runtime 内部自己实现 union 语义
```

后续要重点观察：

```text
containerd snapshotter Prepare/View 返回了什么？
mounts 里 type/source/options 是什么？
runc 最后看到的 rootfs 是哪个 mount？
```

---

### 15.14 冷启动性能

需要区分以下指标：

```text
pull time
unpack time
mount time
first read latency
steady-state read throughput
cache hit ratio
```

传统镜像慢在：

```text
完整下载
完整解压
大量小文件落盘
```

Nydus/EROFS 优化的是：

```text
启动前只准备 metadata
数据按需读取
避免完整 unpack
缓存复用
```

---

### 15.15 read amplification

读取 4KB 文件内容，实际可能需要：

```text
下载 128KB chunk
解压 256KB cluster
读多个 metadata block
```

这叫读放大。

相关参数：

```text
chunk size
block size
compression cluster size
prefetch
cache policy
workload file access pattern
```

---

### 15.16 prefetch

完全 lazy 不一定最好。

容器启动时通常会访问固定路径：

```text
/bin/sh
/lib64/ld-linux
libc.so
Python interpreter
site-packages metadata
JVM classes
Node modules
```

所以 Nydus 这类系统通常会考虑：

```text
按需读取
+
启动路径预取
```

需要理解：

```text
trace-based prefetch
bootstrap prefetch
hot files
startup working set
```

---

### 15.17 digest 校验

容器镜像必须保证内容可信。

lazy pulling 不能因为“按需下载”就放弃校验。

需要理解：

```text
chunk digest
blob digest
bootstrap digest
manifest digest
TOC digest
content addressable storage
```

传统 OCI：

```text
layer digest 校验整个 layer
```

lazy pulling：

```text
需要能对 chunk 级别做校验
```

---

### 15.18 mutable remote backend 问题

如果远端 blob 变化了怎么办？

镜像系统必须依赖：

```text
content digest
immutable blob
metadata 描述
按 digest 拉取
```

这和 OCI content-addressable model 是一脉相承的。

---

### 15.19 eStargz / stargz-snapshotter

eStargz 也是 lazy pulling 方案。

特点：

```text
兼容 OCI tar.gz 思路
在 gzip layer 中增加 TOC
支持按需拉取
常和 containerd stargz-snapshotter 配合
```

和 Nydus 的区别：

```text
eStargz:
  更贴近 OCI tar.gz layer
  兼容性较好

Nydus:
  更像重新设计镜像文件系统
  chunk-based
  更强调去重、性能、安全校验、按需加载
```

---

### 15.20 OverlayBD

OverlayBD 是另一类镜像加速方案。

它更偏 block device 思路：

```text
把镜像表示成块设备
按需读取 block
可结合远端存储
```

可以对比：

```text
Nydus / EROFS:
  file/chunk/filesystem-oriented

OverlayBD:
  block-device-oriented

eStargz:
  tar/gzip-oriented
```

---

### 15.21 SquashFS 深入对比

后续可以进一步对比 SquashFS 和 EROFS：

```text
metadata layout
compression model
random read
page cache behavior
容器镜像适配
内核支持
工具链成熟度
```

---

## 16. 推荐下一阶段学习顺序

建议按下面顺序继续：

```text
阶段 1：EROFS 基础实验
  mkfs.erofs
  mount -t erofs
  查看 superblock / inode / 文件读取
  对比 ext4 / squashfs

阶段 2：EROFS 与 VFS/page cache
  read 路径
  mmap 路径
  page cache 命中
  压缩块解压路径

阶段 3：Nydus 基础架构
  nydus-snapshotter
  nydusd
  bootstrap
  blob
  RAFS v5/v6
  lazy pulling

阶段 4：EROFS over fscache
  page cache vs fscache
  on-demand read
  cache miss 拉取远端数据
  in-kernel EROFS 路径

阶段 5：containerd snapshotter 集成
  Pull
  Prepare
  Mounts
  rootfs
  OverlayFS upperdir
  runc spec mounts

阶段 6：横向对比
  overlayfs snapshotter
  stargz snapshotter
  nydus snapshotter
  overlaybd
  squashfs
```

---

## 17. 推荐下一轮学习主题

下一轮最适合学习：

> 请你循序渐进讲解 EROFS 的内部结构：superblock、inode、dentry、data block、compressed cluster、tail packing、mkfs.erofs 生成 image 的过程，并把它和 VFS/read/page cache 联系起来。

学完这个之后，再进入：

```text
Nydus bootstrap/blob/RAFS/EROFS over fscache
```

这样路线会比较顺。

---

## 18. 最终总结

一句话总结 EROFS：

> EROFS 是 Linux 内核原生支持的高性能只读文件系统，适合把不可变的 rootfs / 系统分区 / 容器镜像层打包成可直接挂载的镜像。

在容器领域的准确定位是：

```text
普通 Kubernetes 默认路径：
  OCI tar layer + overlayfs snapshotter 仍然是主流

镜像加速 / lazy pulling / Serverless / CI sandbox 场景：
  Nydus / EROFS / fscache 是非常重要的技术路线

Android / 嵌入式 / 只读系统分区：
  EROFS 已经比较成熟和常见
```

和其他组件的关系：

```text
OverlayFS:
  提供容器可写 rootfs 视图

EROFS:
  承载只读镜像层

Nydus:
  提供 lazy pulling / 按需加载能力

Dragonfly:
  提供 P2P 分发加速

fscache:
  提供远程数据的本地持久缓存

page cache:
  提供内存中的文件页缓存
```
