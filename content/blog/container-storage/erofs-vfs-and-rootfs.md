---
title: 'EROFS 与 VFS：从镜像结构到容器 rootfs'
description: 从 EROFS 的磁盘结构出发，追踪容器 rootfs 中一次文件读取如何经过 VFS 与 Page Cache。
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
  - label: 'Linux Kernel · Virtual File System'
    url: https://www.kernel.org/doc/html/v6.18/filesystems/vfs.html
    revision: 'v6.18'
  - label: 'Linux Kernel · OverlayFS'
    url: https://docs.kernel.org/filesystems/overlayfs.html
  - label: 'Nydus · Design'
    url: https://github.com/dragonflyoss/nydus/blob/master/docs/nydus-design.md
  - label: 'containerd · Content Flow'
    url: https://containerd.io/docs/2.3/content-flow/
    revision: '2.3'
---

> 本文从 EROFS 镜像的内部对象出发，追踪容器 rootfs 中一次文件读取如何经过 VFS 和 Page Cache。EROFS 的用途见 [容器中的 EROFS：只读镜像、OverlayFS 与 Nydus](../erofs-for-containers/)，练习顺序见 [EROFS 与 Nydus 学习路线：从磁盘结构到镜像按需加载](../erofs-nydus-learning-path/)。

## 1. 学习目标

当前阶段的目标是从 EROFS 和 VFS 的基础概念开始，为后续深入 Nydus、RAFS、fscache、lazy pulling 和 containerd snapshotter 做铺垫。

重点包括：

1. 理解 EROFS 内部结构：
   - superblock
   - inode
   - dentry / directory entry
   - data block
   - compressed cluster
   - tail packing
   - `mkfs.erofs` 生成 image 的过程

2. 理解 EROFS 在容器 rootfs 中的位置：
   - EROFS 作为只读 lowerdir
   - OverlayFS 提供可写 upperdir
   - containerd snapshotter 负责准备挂载视图

3. 理解 VFS 的本质：
   - Linux 给应用暴露统一文件树
   - VFS 负责路径解析和对象抽象
   - 不同文件系统实现自己的 lookup/read/write/mmap 逻辑

4. 建立后续学习 Nydus 的基础：
   - 文件系统级 image 格式
   - 压缩数据布局
   - 按需读取
   - page cache 和缓存策略

---

## 2. 为什么容器场景会关注 EROFS

传统容器镜像 layer 常见链路是：

```text
OCI layer tar.gz
        |
containerd pull
        |
解压成普通目录
        |
overlayfs lowerdir
```

例如 overlayfs snapshotter 最终会把每一层解压成宿主机上的普通目录：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/10/fs
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/11/fs
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/12/fs
```

然后运行容器时组合成：

```text
lowerdir=layer3:layer2:layer1
upperdir=container-writable-layer
workdir=...
merged=container-rootfs
```

这个模型的问题是：

1. layer 通常需要完整下载；
2. tar.gz / zstd layer 需要先解压；
3. 解压后的文件散落在普通目录里，占用大量 inode、dentry 和磁盘空间；
4. 启动前需要等待较多 I/O；
5. 对大量小文件场景，metadata 成本明显；
6. 随机读取能力不如文件系统级 image 友好。

EROFS 的思路是：

```text
目录树
  |
mkfs.erofs
  |
一个只读 image 文件 / block device / blob
  |
mount -t erofs
  |
作为 rootfs lowerdir 使用
```

一句话：

> EROFS 是把容器 rootfs 的只读部分，从“解压后的普通目录树”变成“内核可直接挂载、可压缩、metadata 紧凑、适合按需读取的只读文件系统 image”。

---

## 3. EROFS 在容器镜像链路中的位置

先建立位置感：

```text
        image registry
             |
             | pull / lazy pull
             v
   +---------------------+
   | layer blob / EROFS  |
   | RAFS blob / bootstrap
   +---------------------+
             |
             | snapshotter prepare/mount
             v
   +---------------------+
   | read-only lowerdir  |
   | 例如 EROFS mount     |
   +---------------------+
             |
             | OverlayFS
             v
   +-----------------------------+
   | merged rootfs               |
   | lowerdir: readonly image    |
   | upperdir: container writes  |
   +-----------------------------+
             |
             | runc / runsc
             v
          container process
```

可以把几个概念分层理解：

```text
EROFS:
  解决只读 rootfs / image layer 的存储格式和读取效率问题。

OverlayFS:
  解决容器可写层与只读层叠加问题。

containerd snapshotter:
  解决如何把镜像内容准备成 runtime 可挂载 rootfs 的问题。

runc / runsc:
  负责拿到 rootfs 后启动容器进程。
```

所以 EROFS、OverlayFS、snapshotter 不是同一层概念，而是协作关系。

---

## 4. EROFS image 的核心内部对象

一个 EROFS image 内部大致可以理解为：

```text
+------------------------------------------------+
| superblock                                     |
+------------------------------------------------+
| inode metadata                                 |
|  - root inode                                  |
|  - regular file inode                          |
|  - directory inode                             |
|  - symlink inode                               |
+------------------------------------------------+
| directory entries / dentry                     |
+------------------------------------------------+
| xattr / extended metadata                      |
+------------------------------------------------+
| file data blocks                               |
|  - uncompressed data                           |
|  - compressed physical cluster / pcluster      |
|  - inline data / tail packing                  |
+------------------------------------------------+
```

与 VFS 对象的对应关系：

```text
EROFS on-disk object          Linux VFS object
------------------------------------------------
superblock                   struct super_block
inode metadata               struct inode
directory entry data          struct dentry
file data block               page cache / folio backed data
compressed cluster            decompression source data
```

注意：

```text
VFS struct inode / struct dentry:
  是内核内存对象。

EROFS image 里的 inode / directory entry:
  是磁盘或 image 上的持久化格式。
```

mount 后，内核 EROFS 驱动会把 on-disk metadata 解析成 VFS 能理解的对象。

---

## 5. superblock：EROFS image 的入口

superblock 是文件系统的“总说明书”。

它通常描述：

```text
- 这是一个 EROFS 文件系统
- block size 是多少
- root inode 在哪里
- inode 数量
- feature flags
- checksum / uuid / volume name
- metadata 起始位置
- 压缩相关 feature 是否启用
```

mount 一个 EROFS image 时，可以抽象成：

```text
mount image
  |
读取 superblock
  |
确认 filesystem type = EROFS
  |
找到 root inode
  |
构建 VFS super_block
```

示意：

```text
mount -t erofs image.erofs /mnt/rootfs
        |
        v
+-------------------+
| read superblock   |
+-------------------+
        |
        v
+-------------------+
| locate root inode |
+-------------------+
        |
        v
+-------------------+
| VFS mount ready   |
+-------------------+
```

在容器场景中，snapshotter 或系统组件准备好 EROFS image 后，本质上就是让内核通过 `mount -t erofs` 把它挂出来。

---

## 6. inode：文件、目录、符号链接的元数据

EROFS 的 inode 和其他 Linux 文件系统类似，描述一个文件系统对象。

一个 inode 里会保存：

```text
- 文件类型：regular file / directory / symlink
- 权限：mode
- owner：uid / gid
- 文件大小
- link count
- 时间戳
- 数据布局信息
- xattr 信息
```

对于普通文件，inode 还需要说明：

```text
这个文件的数据在哪里？
是否压缩？
如果压缩，逻辑 offset 如何映射到物理 compressed cluster？
是否有 tail packing / inline data？
```

重要结论：

```text
filename 不是 inode 的一部分。

目录项 dentry 负责：
  name -> inode

inode 负责：
  inode -> metadata + data location
```

示意：

```text
/app/bin/server
        |
路径解析
        v
dentry: "server" -> inode #12345
        |
        v
inode #12345:
  type = regular file
  size = 32MB
  layout = compressed
  data mapping = ...
```

这和 VFS 中的访问路径一致：

```text
fd -> file -> dentry -> inode
```

只是此时 inode 的底层实现来自 EROFS。

---

## 7. dentry / directory entry：name 到 inode 的映射

目录本质上也是一种文件，它的内容是目录项。

例如：

```text
/usr/bin/
  bash
  sh
  python
```

在 EROFS image 中，`/usr/bin` 是一个 directory inode，它的数据区记录：

```text
name      inode
----------------
bash      inode A
sh        inode B
python    inode C
```

当应用访问：

```bash
cat /usr/bin/python
```

VFS 路径解析大致是：

```text
/
 |
 lookup "usr"
 |
 lookup "bin"
 |
 lookup "python"
 |
 get inode
```

对应图：

```text
root inode
   |
   | dentry "usr"
   v
usr inode
   |
   | dentry "bin"
   v
bin inode
   |
   | dentry "python"
   v
python inode
```

对于容器 rootfs，这件事会非常频繁。容器启动时会访问大量路径，例如：

```text
/etc/ld.so.cache
/lib/x86_64-linux-gnu/libc.so.6
/app/config.yaml
/usr/bin/sh
/proc
/dev
```

所以 EROFS 的 metadata 布局、目录查找效率、小文件处理方式，对容器启动性能有实际影响。

---

## 8. data block：文件内容在哪里

普通文件最终要读数据。EROFS 支持多种数据布局。

对于未压缩文件，可以先理解为：

```text
文件逻辑视图：
+---------+---------+---------+---------+
| 0-4KB   | 4-8KB   | 8-12KB  | 12-16KB |
+---------+---------+---------+---------+

EROFS image 物理视图：
+---------+---------+---------+---------+
| block A | block B | block C | block D |
+---------+---------+---------+---------+
```

应用读：

```c
read(fd, buf, 4096);
```

内核可能做：

```text
file offset 0
  |
EROFS address mapping
  |
physical block A
  |
read block A into page cache
  |
copy_to_user
```

如果是未压缩文件，逻辑 offset 到物理 block 的映射比较直接。

但是 EROFS 的重点能力之一是压缩，因此还需要理解 compressed cluster。

---

## 9. compressed cluster：压缩簇

EROFS 的压缩不是简单地“每个文件整体 gzip 一下”。

它会把文件数据组织成压缩单元。可以先把它理解成：

```text
logical file data
+------+------+------+------+------+------+------+
| 4KB  | 4KB  | 4KB  | 4KB  | 4KB  | 4KB  | ...  |
+------+------+------+------+------+------+------+

compressed physical cluster / pcluster
+----------------+----------------+----------------+
| compressed A   | compressed B   | compressed C   |
+----------------+----------------+----------------+
```

当应用读取某个逻辑 offset 时：

```text
read file offset 12KB
        |
        v
找到它属于哪个 compressed cluster
        |
        v
读取 compressed cluster
        |
        v
解压出目标 page / folio
        |
        v
放入 page cache
        |
        v
返回给应用
```

简化后的差异：

```text
普通文件系统：
read offset -> read block -> page cache

压缩 EROFS：
read offset -> locate compressed cluster -> read compressed data -> decompress -> page cache
```

压缩 EROFS 读路径可以简单画成：

```text
read("/app/server", offset=128KB)
        |
        v
VFS lookup inode
        |
        v
EROFS mapping:
  offset 128KB belongs to pcluster #32
        |
        v
read compressed pcluster #32
        |
        v
decompress
        |
        v
page cache contains file page
        |
        v
return data to app
```

---

## 10. tail packing：小文件和文件尾部优化

很多文件不是刚好 4KB、8KB、16KB 对齐。

例如：

```text
文件大小 = 10KB

前 8KB:
+--------+--------+
| block0 | block1 |
+--------+--------+

剩余 2KB:
+----+
|tail|
+----+
```

如果不用优化，剩余 2KB 也可能占一个完整 block，造成浪费。

tail packing 的思路是：

```text
把文件尾部不足一个 block 的小数据，
尽量塞进 inode 或 metadata 附近，
减少额外 data block 浪费，
也减少小文件读取成本。
```

示意：

```text
without tail packing:

inode metadata
    |
    v
data block 0: 4KB
data block 1: 4KB
data block 2: only 2KB used, 2KB wasted


with tail packing:

inode metadata + tail data
    |
    v
data block 0: 4KB
data block 1: 4KB
```

在容器镜像里，这很有价值。因为 rootfs 里有大量小文件：

```text
/etc/passwd
/etc/group
/etc/hosts
/etc/resolv.conf
*.json
*.yaml
*.conf
Python / Node / Java 依赖里的小 metadata 文件
```

如果每个小文件都占一个独立 block，会造成明显空间浪费和 I/O 放大。

---

## 11. mkfs.erofs 如何生成 image

`mkfs.erofs` 可以理解成：

```text
把一个普通目录树编译成一个 EROFS 文件系统镜像。
```

最简单命令：

```bash
mkfs.erofs image.erofs ./rootfs
```

生成过程可以理解为：

```text
./rootfs
  |
  | 1. 扫描目录树
  v
收集文件 / 目录 / symlink / xattr / uid / gid / mode
  |
  | 2. 分配 inode
  v
生成 inode metadata
  |
  | 3. 生成目录项
  v
生成 dentry: name -> inode
  |
  | 4. 处理普通文件数据
  v
决定 inline / tail packing / compressed / uncompressed
  |
  | 5. 写入 superblock + metadata + data blocks
  v
image.erofs
```

示意：

```text
rootfs/
├── bin/
│   └── app
├── etc/
│   └── config.yaml
└── lib/
    └── libc.so

        |
        | mkfs.erofs
        v

image.erofs
+------------------+
| superblock       |
+------------------+
| inode table      |
+------------------+
| dentries         |
+------------------+
| compressed data  |
+------------------+
| tail packed data |
+------------------+
```

### 实验命令

```bash
mkdir -p rootfs/{bin,etc,lib}

echo '#!/bin/sh' > rootfs/bin/app
echo 'echo hello from erofs' >> rootfs/bin/app
chmod +x rootfs/bin/app

echo 'name: demo' > rootfs/etc/config.yaml

mkfs.erofs image.erofs rootfs
```

挂载：

```bash
sudo mkdir -p /mnt/erofs-demo
sudo mount -t erofs -o loop image.erofs /mnt/erofs-demo

find /mnt/erofs-demo -maxdepth 3 -type f -print
cat /mnt/erofs-demo/etc/config.yaml
```

卸载：

```bash
sudo umount /mnt/erofs-demo
```

压缩 image 示例：

```bash
mkfs.erofs -zlz4hc image-lz4hc.erofs rootfs
```

实际支持哪些压缩算法，需要看：

```text
- erofs-utils 编译选项
- 当前内核 EROFS 支持情况
- 发行版打包方式
```

---

## 12. EROFS 与 OverlayFS 的组合方式

在容器中，EROFS 通常不直接作为最终可写 rootfs。

因为 EROFS 是只读文件系统，而容器进程一般需要写：

```text
/tmp
/var/run
/app/logs
/etc/hosts
/etc/resolv.conf
```

所以常见组合是：

```text
EROFS mounted rootfs layer: read-only lowerdir
OverlayFS upperdir: writable container layer
OverlayFS merged: container sees this as /
```

示意：

```text
                 container process
                         |
                         v
                 / merged rootfs
                         |
          +--------------+--------------+
          |                             |
          v                             v
   upperdir writable              lowerdir readonly
   container diff                 EROFS image mount
          |                             |
          v                             v
   write new files              read image files
   modify copied-up files        /bin /lib /etc /app
```

更具体：

```text
lowerdir=/mnt/erofs-rootfs
upperdir=/var/lib/containerd/.../upper
workdir=/var/lib/containerd/.../work
merged=/run/containerd/.../rootfs
```

手动 mount 示例：

```bash
sudo mount -t erofs -o loop image.erofs /mnt/erofs-lower

mkdir -p upper work merged

sudo mount -t overlay overlay \
  -o lowerdir=/mnt/erofs-lower,upperdir=$PWD/upper,workdir=$PWD/work \
  $PWD/merged
```

验证：

```bash
cat merged/etc/config.yaml

echo "runtime generated" | sudo tee merged/tmp.txt

ls upper
```

结果含义：

```text
读已有文件 -> 来自 EROFS lowerdir
写新文件   -> 进入 upperdir
最终视图   -> merged
```

这和 overlayfs snapshotter 模型一致，只是 lowerdir 从“普通解压目录”变成了“EROFS mount 出来的只读目录”。

---

## 13. EROFS 与传统 OCI layer tar.gz 的差异

| 维度 | 传统 OCI layer tar.gz | EROFS image |
| --- | --- | --- |
| 形态 | tar archive + gzip/zstd 压缩 | 可挂载文件系统镜像 |
| 使用前 | 通常要下载并解压 | 可直接 mount，或配合 lazy pulling |
| 文件查找 | 解压后由宿主机文件系统管理 | EROFS 自己管理 inode/dentry |
| 压缩粒度 | layer 压缩包级别 | 文件系统内部压缩簇 |
| 随机读 | gzip tar 随机读不友好 | 文件系统级 offset 映射更友好 |
| 容器 rootfs | 解压目录作为 lowerdir | EROFS mount 作为 lowerdir |
| page cache | 解压后的文件页缓存 | EROFS 解压后数据进入 page cache |

关键区别：

```text
tar.gz 是分发格式。
EROFS 是运行时可挂载文件系统格式。
```

这也是 Nydus / lazy pulling 为什么会关注 EROFS / RAFS 这类格式：

```text
它们希望镜像不只是“下载后解压”，
而是能够被内核或用户态组件按需访问。
```

---

## 14. 从应用 read 到 EROFS 内部结构的简化路径

简化版路径：

```text
应用进程
  |
  | read(fd, buf, 4096)
  v
VFS
  |
  | fd -> file -> inode
  v
EROFS file_operations / address_space_operations
  |
  | 查 inode data layout
  v
定位 logical offset 对应的 block / compressed cluster
  |
  | 如果 page cache 命中
  |   直接返回
  |
  | 如果 page cache 未命中
  v
读取 EROFS image 对应物理数据
  |
  | 如果压缩
  |   解压 compressed cluster
  v
填充 page cache
  |
  v
copy_to_user
```

提前结论：

```text
对应用来说：
  读到的是解压后的普通文件内容。

对 page cache 来说：
  通常缓存的是文件逻辑页，也就是解压后的数据页。

对底层 EROFS image 来说：
  实际存储的可能是压缩 cluster。
```

后续深入 VFS / read / page cache 时，可以重点研究：

```text
1. VFS 如何调到 EROFS？
2. page cache 缓存的是压缩前还是压缩后？
3. compressed cluster 解压后如何进入 page cache？
4. Nydus lazy pulling 时，远端数据如何变成 EROFS / RAFS 可读 block？
```

---

## 15. Linux 文件树与 VFS 心智模型

可以把 Linux 简单理解为：

```text
Linux 给应用暴露的是一个统一的“文件树 / 文件命名空间”。
VFS 负责把路径解析成内存对象。
不同文件系统负责实现这棵树的具体节点查找和数据读写逻辑。
```

用户态看到的是：

```text
/
├── bin
├── etc
│   ├── passwd
│   └── hosts
├── proc
├── sys
├── run
├── var
└── app
    └── server
```

应用程序并不关心 `/etc/passwd` 背后是 ext4、overlayfs、erofs 还是 tmpfs。

应用只会这样：

```c
fd = open("/etc/passwd", O_RDONLY);
read(fd, buf, 4096);
close(fd);
```

从应用视角看：

```text
路径名 -> 文件 -> 读数据
```

但内核内部不是直接“读路径字符串”，而是会把路径逐步解析成 VFS 对象。

需要注意两个修正点：

### 15.1 不是每次 read/write 都重新读取整棵 tree

`open("/app/a.txt")` 时才做路径解析。

拿到 `fd` 后，后续：

```c
read(fd, buf, 4096);
```

通常直接通过：

```text
fd -> file -> inode
```

访问数据，不再重新解析完整路径。

### 15.2 Linux 的树不是单个文件系统生成的

用户看到的一棵树，是多个 mounted filesystem 拼接出来的统一 namespace。

例如：

```text
/             ext4
/proc         procfs
/sys          sysfs
/run          tmpfs
/dev          devtmpfs
/mnt/image    erofs
/var/lib/...  xfs/ext4
```

画出来是：

```text
                         Linux namespace view
                                  /
                                  |
        +-------------------------+-------------------------+
        |                         |                         |
       etc                       proc                      sys
        |                         |                         |
   ext4/xfs data             procfs virtual data       sysfs virtual data

        run                       dev                    mnt/image
        |                         |                         |
      tmpfs                    devtmpfs                    erofs
```

每一次 mount，都是把一个 filesystem 的 `super_block` 接到某个路径节点上。

例如：

```bash
mount -t proc proc /proc
mount -t tmpfs tmpfs /run
mount -t erofs -o loop image.erofs /mnt/image
```

这些 mount 操作会让原来的树变成：

```text
/
├── proc       -> procfs super_block
├── run        -> tmpfs super_block
└── mnt/image  -> erofs super_block
```

---

## 16. VFS 的四个核心对象

VFS 的核心对象包括：

```text
super_block
inode
dentry
file
```

关系图：

```text
进程 fd table
    |
    | fd = 3
    v
struct file
    |
    | file points to
    v
struct dentry
    |
    | dentry points to
    v
struct inode
    |
    | inode belongs to
    v
struct super_block
```

换成人话：

```text
fd           进程手里的文件句柄编号
file         一次 open 产生的“打开文件对象”
dentry       路径中的名字缓存，比如 "passwd" -> inode
inode        文件本体的元数据和数据访问入口
super_block  一个已挂载文件系统实例
```

### 16.1 super_block：一棵子树的根信息

`super_block` 代表一个 mounted filesystem 的整体实例。

例如：

```bash
sudo mount -t erofs -o loop image.erofs /mnt/erofs
```

内核里会有一个对应的：

```text
struct super_block
```

它代表：

```text
这个 EROFS 文件系统实例
```

它里面会关联：

```text
- 文件系统类型：erofs
- block size
- root inode
- inode 管理方式
- 文件系统私有信息
- 操作函数集合
```

示意：

```text
/mnt/erofs
    |
    v
super_block: erofs
    |
    v
root inode of this EROFS image
```

如果是 ext4：

```text
/
 |
 v
super_block: ext4
 |
 v
root inode of ext4
```

如果是 tmpfs：

```text
/run
 |
 v
super_block: tmpfs
 |
 v
root inode of tmpfs
```

所以：

```text
super_block 是一个文件系统挂载实例的总入口。
```

### 16.2 inode：文件本体的元数据

`inode` 描述一个文件系统对象。

这个对象可以是：

```text
普通文件
目录
符号链接
设备文件
socket
fifo
```

inode 中通常有：

```text
- 文件类型
- 权限 mode
- uid / gid
- 文件大小
- 时间戳
- link count
- 数据位置
- 文件系统私有信息
- inode operations
- file operations
- address_space / page cache 相关信息
```

例如：

```text
/etc/passwd
```

它的 inode 可能描述：

```text
type = regular file
mode = 0644
uid = 0
gid = 0
size = 1892 bytes
data blocks = ...
filesystem = ext4 / overlayfs / erofs
```

重要结论：

```text
inode 不保存文件名。
文件名在目录项里。
inode 代表文件本体。
```

硬链接可以说明这一点：

```bash
ln a.txt b.txt
```

可能是：

```text
a.txt -> inode #100
b.txt -> inode #100
```

两个名字指向同一个 inode。

### 16.3 dentry：路径名字到 inode 的映射

`dentry` 可以理解成 directory entry 的 VFS 内存缓存对象。

它解决的问题是：

```text
路径里的这个名字，对应哪个 inode？
```

例如路径：

```text
/etc/passwd
```

路径解析过程是：

```text
/        -> root dentry
etc      -> lookup "etc"
passwd   -> lookup "passwd"
```

画出来：

```text
dentry "/"
   |
   | name: "etc"
   v
dentry "etc"
   |
   | name: "passwd"
   v
dentry "passwd"
   |
   v
inode of /etc/passwd
```

注意：

```text
VFS dentry 是内存对象。
磁盘上的 directory entry 是文件系统内部格式。
```

比如 EROFS image 里有自己的 on-disk directory entry：

```text
name = passwd
nid  = xxx
```

mount 后，VFS 会根据 EROFS 的 lookup 结果创建或命中内存里的 dentry：

```text
VFS dentry "passwd" -> VFS inode
```

所以可以理解为：

```text
on-disk directory entry  是文件系统内部格式
VFS dentry               是内核统一路径缓存对象
```

### 16.4 file：一次 open 产生的打开文件对象

`struct file` 不是“文件本体”。

它代表：

```text
某个进程或内核组件打开了某个文件之后产生的状态对象。
```

例如：

```c
int fd1 = open("/app/log.txt", O_RDONLY);
int fd2 = open("/app/log.txt", O_RDONLY);
```

即使打开的是同一个 inode，也可能有两个不同的 `struct file`：

```text
fd1 -> file object A -> dentry -> inode #200
fd2 -> file object B -> dentry -> inode #200
```

`file` 里面保存：

```text
- 当前读写 offset
- open flags
- file operations
- credentials
- 指向 dentry / inode
```

例如：

```c
read(fd, buf, 100);
read(fd, buf, 100);
```

第二次 read 会从新的 offset 开始读，这个 offset 就在 `struct file` 里。

四者关系可以这样记：

```text
super_block  ：这个文件系统是谁
inode        ：这个文件是谁
dentry       ：这个名字指向谁
file         ：这次打开文件的状态是什么
```

---

## 17. open 路径：从字符串路径到 inode

以：

```c
fd = open("/app/server", O_RDONLY);
```

为例。

简化路径如下：

```text
用户态 open("/app/server")
        |
        v
sys_openat
        |
        v
VFS path lookup
        |
        v
从当前 root 开始解析
        |
        v
lookup "app"
        |
        v
lookup "server"
        |
        v
找到 dentry + inode
        |
        v
创建 struct file
        |
        v
返回 fd 给进程
```

ASCII 图：

```text
process
  |
  | open("/app/server")
  v
VFS
  |
  v
root dentry "/"
  |
  | lookup "app"
  v
dentry "app"
  |
  | lookup "server"
  v
dentry "server"
  |
  v
inode of server
  |
  v
create struct file
  |
  v
fd = 3
```

后续再读：

```c
read(3, buf, 4096);
```

就不是重新解析 `/app/server` 了，而是：

```text
fd 3
 |
 v
struct file
 |
 v
inode
 |
 v
filesystem read path
```

---

## 18. read 路径：从 fd 到 page cache

简化版：

```text
read(fd)
  |
  v
fd table 找到 struct file
  |
  v
file 指向 dentry/inode
  |
  v
VFS 调用对应 filesystem 的 read 逻辑
  |
  v
page cache 命中？
  |
  +-- yes -> 直接返回
  |
  +-- no  -> 调用 filesystem 读取底层数据，填充 page cache
```

图：

```text
process
  |
  | read(fd=3)
  v
fd table
  |
  v
struct file
  |
  v
struct inode
  |
  v
address_space / page cache
  |
  +-------------------+
  | cache hit         |
  | return data       |
  +-------------------+
  |
  +-------------------+
  | cache miss        |
  | filesystem reads  |
  | fill page cache   |
  +-------------------+
```

所以：

```text
open/stat/access 等路径相关操作会解析 tree；
read/write 在已经有 fd 的情况下，通常直接通过 file -> inode 访问数据。
```

---

## 19. 不同文件系统如何接入 VFS

可以这样理解：

```text
VFS 定义统一接口。
不同文件系统提供具体实现。
```

比如：

```text
lookup(name)
read(file, offset, len)
write(file, offset, len)
mkdir()
unlink()
rename()
getattr()
setxattr()
```

不同文件系统的实现完全不同。

### 19.1 用 Go 伪代码理解

可以把 VFS 想象成接口：

```go
type FileSystem interface {
    Lookup(parent Inode, name string) (Inode, error)
    Read(inode Inode, offset int64, size int) ([]byte, error)
    Write(inode Inode, offset int64, data []byte) error
    GetAttr(inode Inode) Attr
}
```

ext4 的实现：

```go
type Ext4FS struct {}

func (fs *Ext4FS) Lookup(parent Inode, name string) Inode {
    // 读取 ext4 directory block
    // 找到 name 对应的 inode number
}

func (fs *Ext4FS) Read(inode Inode, offset int64, size int) []byte {
    // 通过 extent tree 找 block device 上的数据
}
```

EROFS 的实现：

```go
type ErofsFS struct {}

func (fs *ErofsFS) Lookup(parent Inode, name string) Inode {
    // 读取 EROFS directory entry
    // 找到 name 对应的 nid/inode
}

func (fs *ErofsFS) Read(inode Inode, offset int64, size int) []byte {
    // 找到 data block 或 compressed cluster
    // 必要时解压
}
```

procfs 的实现：

```go
type ProcFS struct {}

func (fs *ProcFS) Read(inode Inode, offset int64, size int) []byte {
    // 不读磁盘
    // 根据内核当前状态动态生成内容
}
```

overlayfs 的实现：

```go
type OverlayFS struct {
    upper FS
    lowers []FS
}

func (fs *OverlayFS) Lookup(parent Inode, name string) Inode {
    // 先查 upper
    // 再查 lower
}

func (fs *OverlayFS) Write(inode Inode, offset int64, data []byte) error {
    // 如果来自 lower，先 copy-up
    // 然后写 upper
}
```

这不是 Linux 内核真实代码，只是帮助理解。

---

## 20. ext4、tmpfs、procfs、EROFS、OverlayFS 对比

### 20.1 ext4

ext4 是典型的磁盘文件系统。

```text
/app/server
    |
    v
VFS dentry/inode
    |
    v
ext4 inode
    |
    v
extent tree
    |
    v
block device
    |
    v
SSD/HDD
```

ext4 读数据大概是：

```text
file offset
  |
  v
ext4 extent mapping
  |
  v
logical block -> physical disk block
  |
  v
bio read
  |
  v
page cache
```

图：

```text
read(fd)
  |
  v
VFS
  |
  v
ext4 inode
  |
  v
extent mapping
  |
  v
block device
  |
  v
disk data
```

### 20.2 tmpfs

tmpfs 是内存文件系统。

例如：

```text
/run
/dev/shm
```

tmpfs 也能挂到 VFS tree 上：

```text
/run -> tmpfs super_block
```

但是 tmpfs 的数据不来自磁盘，而主要来自内存和 swap。

```text
read("/run/app.pid")
  |
  v
VFS
  |
  v
tmpfs inode
  |
  v
page cache / shmem memory
```

不同 inode 来源：

```text
ext4 inode   -> 来自磁盘元数据
erofs inode  -> 来自只读 image 元数据
tmpfs inode  -> 内存中动态创建
procfs inode -> 内核虚拟生成
```

### 20.3 procfs

`/proc` 比较特殊。

例如：

```bash
cat /proc/cpuinfo
cat /proc/1/status
```

这些“文件”并不是真的存在磁盘上。

它们是内核虚拟生成的：

```text
/proc
  |
  v
procfs super_block
  |
  v
procfs inode
  |
  v
read callback
  |
  v
内核现场生成内容
```

图：

```text
cat /proc/cpuinfo
  |
  v
VFS
  |
  v
procfs
  |
  v
call procfs read function
  |
  v
generate text from kernel state
```

在 VFS 看来：

```text
/proc/cpuinfo 是文件
```

但底层：

```text
它不是磁盘文件，而是内核状态的文本视图。
```

### 20.4 EROFS

EROFS 是只读文件系统，数据来自一个只读 image 或 block device。

```text
image.erofs
  |
  v
mount -t erofs
  |
  v
/mnt/erofs
```

在 VFS 视角：

```text
/mnt/erofs
├── bin
├── etc
└── app
```

是一棵普通目录树。

但是 EROFS 内部是：

```text
image.erofs
+------------------+
| superblock       |
+------------------+
| inode metadata   |
+------------------+
| directory entries|
+------------------+
| compressed data  |
+------------------+
| tail packed data |
+------------------+
```

访问：

```bash
cat /mnt/erofs/etc/config.yaml
```

路径解析：

```text
VFS root
  |
  v
lookup "mnt"
  |
  v
lookup "erofs"    -- mount point crossing
  |
  v
进入 EROFS super_block
  |
  v
lookup "etc"
  |
  v
lookup "config.yaml"
  |
  v
EROFS inode
```

图：

```text
/
└── mnt
    └── erofs   <--- mount point
        |
        v
    EROFS super_block
        |
        v
    root inode of EROFS image
        |
        +── dentry "etc" -> inode
        |
        +── dentry "app" -> inode
```

读数据时：

```text
read(fd)
  |
  v
VFS
  |
  v
EROFS inode
  |
  v
找到文件 offset 对应的 data block / compressed cluster
  |
  v
如果压缩：读取 compressed cluster 并解压
  |
  v
填充 page cache
  |
  v
返回给应用
```

EROFS 的特殊点：

```text
路径树是普通 VFS tree。
数据布局是 EROFS 自己的 image 格式。
读数据时可能涉及压缩簇、tail packing、inline data。
```

### 20.5 OverlayFS

OverlayFS 不是普通“存储数据”的文件系统，而是“组合多个目录树”的文件系统。

容器 rootfs 常见是：

```text
lowerdir: 只读镜像层
upperdir: 容器可写层
workdir : overlayfs 工作目录
merged  : 容器看到的根目录
```

图：

```text
                 merged /
                    |
              OverlayFS view
                    |
        +-----------+-----------+
        |                       |
     upperdir                lowerdir
   writable layer          readonly image
        |                       |
     ext4/xfs              erofs/ext4/other
```

容器进程看到：

```text
/
├── bin
├── etc
├── app
└── tmp
```

但真实来源可能是：

```text
/app/server    -> lowerdir: EROFS
/etc/hosts     -> upperdir: bind/generated
/tmp/new.log   -> upperdir
```

OverlayFS 的 lookup 逻辑大概是：

```text
lookup("/app/server")
  |
  v
先查 upperdir 有没有
  |
  +-- 有：返回 upper
  |
  +-- 没有：查 lowerdir
             |
             v
           返回 lower
```

读文件：

```text
read existing file
  |
  v
如果文件在 upperdir -> 读 upper
如果文件只在 lowerdir -> 读 lower
```

写文件：

```text
write lower-only file
  |
  v
copy-up 到 upperdir
  |
  v
修改 upperdir 里的副本
```

---

## 21. 容器 rootfs 背后的 VFS 视角

一个容器启动后，容器进程看到的是：

```text
/
├── bin
├── etc
├── lib
├── app
├── proc
├── sys
├── dev
└── tmp
```

但背后可能是：

```text
/                 overlayfs merged
/bin              overlayfs lower -> erofs
/lib              overlayfs lower -> erofs
/app              overlayfs lower -> erofs
/tmp              overlayfs upper -> ext4/xfs
/proc             procfs
/sys              sysfs
/dev              tmpfs/devtmpfs/bind mount
/etc/hosts        bind mount generated file
/etc/resolv.conf  bind mount generated file
```

画成图：

```text
container mount namespace
          /
          |
      overlayfs merged
          |
   +------+------+
   |             |
 upperdir      lowerdir
 ext4/xfs      EROFS mount
   |             |
 writes        readonly image files


additional mounts inside container:

/proc  -> procfs
/sys   -> sysfs
/dev   -> tmpfs/devtmpfs
```

所以容器里的一棵 `/` 树，本质上是：

```text
OverlayFS + EROFS + tmpfs + procfs + sysfs + bind mount
```

共同拼出来的。

这就是“Linux 是一棵大 tree”的更精确版本：

```text
Linux 给每个进程一个 mount namespace 视角下的统一文件树；
这棵树由多个 mounted filesystem 拼接；
VFS 用统一对象抽象这棵树；
各文件系统负责实现自己的 lookup、inode、read、write、mmap 等逻辑。
```

---

## 22. 最终心智模型总结

可以把 VFS 理解成三层：

```text
第一层：名字空间 namespace
  路径 /a/b/c 怎么走？

第二层：对象模型 object model
  super_block / inode / dentry / file

第三层：操作分发 operation dispatch
  lookup/read/write/mmap/stat 具体调哪个文件系统的实现？
```

图：

```text
用户态 syscall
  |
  v
+----------------------------------+
| VFS                              |
|                                  |
| 1. namespace/path lookup         |
| 2. dentry/inode/file model       |
| 3. dispatch to filesystem ops    |
+----------------------------------+
  |
  +----------+----------+----------+
  |          |          |          |
 ext4      erofs      tmpfs     procfs
```

可以把这段作为最终心智模型：

```text
Linux 给每个进程提供一个统一的文件命名空间，
这个命名空间表现为从 / 开始的一棵树。

这棵树由多个挂载的文件系统拼接而成。

VFS 负责路径解析、缓存 dentry/inode、维护 file/super_block 等统一对象，
并把 lookup/read/write/mmap/stat 等操作分发给具体文件系统。

不同文件系统的本质区别在于：
它们如何组织 inode/dentry，
如何把文件 offset 映射到底层数据，
如何和 page cache 交互，
以及是否支持写入、压缩、远程读取、copy-up 等能力。
```

回到 EROFS：

```text
EROFS 是把容器 rootfs 的只读部分，
从“解压后的普通目录树”
变成“内核可直接挂载、可压缩、metadata 紧凑、适合按需读取的只读文件系统 image”。
```

回到容器 rootfs：

```text
容器看到的 / 是 OverlayFS merged 视图；
只读部分可以来自 EROFS lowerdir；
可写部分来自 upperdir；
/proc、/sys、/dev 等又是额外挂载进去的特殊文件系统。
```

---

## 23. 下一步学习建议

下一阶段可以深入：

```text
VFS / read / page cache 路径
```

推荐从以下问题展开：

1. 应用调用 `read(fd)` 后，内核如何从 fd 找到 `struct file`？
2. `struct file` 如何关联 `dentry`、`inode` 和 `address_space`？
3. page cache 的 key 是什么？
4. page cache 缓存的是压缩前数据还是压缩后数据？
5. EROFS 读取压缩文件时，compressed cluster 如何解压并填充 page cache？
6. OverlayFS 叠加 EROFS lowerdir 时，读路径和 copy-up 路径分别如何走？
7. Nydus lazy pulling 中，远端 blob range 如何被按需拉取并转化成可读数据？
8. fscache 在 Nydus / EROFS 场景中缓存的是什么？
9. 读放大、预取策略、chunk/block 大小如何影响容器启动性能？

后续可以按这条主线继续：

```text
应用 read(fd)
  |
VFS
  |
file / dentry / inode
  |
address_space / page cache
  |
EROFS readpage / readahead
  |
compressed cluster
  |
decompress
  |
page cache
  |
copy_to_user
```

再继续扩展到：

```text
Nydus / RAFS / fscache / lazy pulling / containerd snapshotter
```
