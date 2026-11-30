---
title: 'gVisor 如何读取 EROFS rootfs：从镜像到 Sentry VFS'
description: 从 EROFS 镜像的磁盘布局出发，跟踪 runsc 如何把镜像交给 Sentry，以及只读 rootfs 如何与可写层组合。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux Kernel · EROFS'
    url: https://docs.kernel.org/6.12/filesystems/erofs.html
    revision: v6.12
  - label: 'gVisor · Filesystem Guide'
    url: https://gvisor.dev/docs/user_guide/filesystem/
  - label: 'gVisor · EROFS filesystem implementation'
    url: https://github.com/gvisor/gvisor/tree/master/pkg/sentry/fsimpl/erofs
---

本文先解释 EROFS 如何组织只读文件，再沿镜像文件、runsc、Sentry VFS 和宿主 Page Cache 追踪 gVisor 的读取路径。通用容器存储背景见 [容器中的 EROFS](../erofs-for-containers/)，可写层另见 [gVisor Writable Overlay](../gvisor-writable-overlay/)。

## 1. 先建立整体认识

先用一句话理解 EROFS：

> **EROFS 是一种专门面向不可变数据设计的只读文件系统，它可以把完整目录树制作成一个文件系统镜像，并支持按 inode、目录项和数据块进行随机访问。**

再用一句话理解它和 gVisor 的关系：

> **gVisor 不需要让宿主 Linux 挂载 EROFS，而是由 Sentry 自己实现 EROFS 文件系统驱动，直接解析 EROFS 镜像。**

整体模型：

```text
Container rootfs
      │
      │ mkfs.erofs
      ▼
rootfs.erofs
      │
      │ runsc 打开镜像
      ▼
Host File Descriptor
      │
      │ 传给 Sentry
      ▼
gVisor VFS
      │
      ▼
gVisor EROFS filesystem implementation
      │
      │ mmap + 解析 superblock/inode/dirent
      ▼
EROFS image bytes
      │
      ▼
Host Linux page cache
```

如果容器需要写：

```text
                   merged rootfs
                        │
                gVisor overlay
                 /             \
                /               \
      writable upper         EROFS lower
        tmpfs 等             read-only
```

EROFS 负责不可变基础镜像，upper layer 负责容器运行时修改。

---

## 2. 从普通容器 rootfs 开始

假设有一个容器 rootfs：

```text
rootfs/
├── bin/
│   ├── sh
│   └── ls
├── etc/
│   ├── passwd
│   └── hosts
├── lib/
├── usr/
│   └── bin/
└── var/
```

从应用角度看，它只是访问：

```bash
/bin/sh
/etc/passwd
/usr/bin/python
```

但从宿主机角度看，这可能是 containerd、Docker 解包后的大量目录、inode、dentry、小文件和 OverlayFS lowerdir。

传统模式可以粗略理解为：

```text
OCI image layers
      │
      ▼
unpack
      │
      ▼
host directories
      │
      ▼
OverlayFS
      │
      ▼
container rootfs
```

但镜像基础层中的 `/bin`、`/usr`、`/lib` 等大多数内容，在容器运行期间天然应该是 immutable 的。

这正是 EROFS 的典型使用场景。

---

## 3. 什么是 EROFS

EROFS 全称：

```text
Enhanced Read-Only File System
```

即：

```text
增强型只读文件系统
```

它首先是一个**文件系统格式**，而不是简单的压缩包格式。

EROFS 镜像中可以包含：

- superblock；
- inode；
- directory entry；
- regular file data；
- symlink；
- 权限；
- UID / GID；
- 时间戳；
- block layout；
- 可选的 compression metadata。

因此：

```text
rootfs.erofs
```

本质上是一个完整文件系统的磁盘镜像。

可以通过：

```bash
mkfs.erofs rootfs.erofs rootfs/
```

把普通目录转换成 EROFS 镜像。

---

## 4. 为什么需要 EROFS

如果数据永远不需要原地修改，那么传统通用可写文件系统中的很多能力都是多余的。

ext4 / XFS 需要处理：

- block 分配；
- inode 分配；
- free space；
- journal；
- crash consistency；
- metadata writeback；
- dirty page；
- truncate；
- rename transaction；
- fsync；
- orphan inode；
- block reclaim；
- directory 修改；
- 并发写同步。

但容器基础镜像理论上应该 immutable。

EROFS 的设计思路是：

```text
如果不需要写，就不要为了“可能写”承担额外复杂度。
```

于是可以把重点放在：

- 紧凑 metadata；
- 快速 lookup；
- random read；
- mmap；
- page cache；
- 压缩；
- tail packing；
- 只读共享。

---

## 5. EROFS 与 tar 的区别

### 5.1 tar 是归档格式

tar 更接近：

```text
[file A header][file A data]
[file B header][file B data]
[file C header][file C data]
```

其核心目标是打包、传输和备份。

要随机访问 tar 内部某个文件，通常需要顺序扫描、额外索引或提前解包。

### 5.2 EROFS 是文件系统

EROFS 保存：

```text
superblock
inode metadata
directory entries
file data blocks
```

因此可以直接表达：

```text
lookup()
open()
read()
stat()
readdir()
readlink()
mmap()
```

所以：

```text
tar   = 把很多文件装进一个归档箱
EROFS = 把一个完整文件系统装进一个镜像文件
```

---

## 6. EROFS 与 ext4 / XFS 的区别

| 能力              | ext4 / XFS   | EROFS        |
| ----------------- | ------------ | ------------ |
| 读取文件          | 支持         | 支持         |
| 创建文件          | 支持         | 不支持       |
| 删除文件          | 支持         | 不支持       |
| 修改文件          | 支持         | 不支持       |
| journal           | 通常存在     | 不需要       |
| block allocator   | 需要         | 运行时不需要 |
| inode allocator   | 需要         | 运行时不需要 |
| crash consistency | 复杂         | 简化很多     |
| immutable image   | 不是核心目标 | 核心目标     |
| 容器基础层        | 可以使用     | 非常适合     |

---

## 7. EROFS 内部的基本结构

简化后的 EROFS image：

```text
+----------------------------------+
| Superblock                       |
+----------------------------------+
| Inode Metadata Area              |
+----------------------------------+
| Directory Entries                |
+----------------------------------+
| Inline / Tail Data               |
+----------------------------------+
| Regular File Data Blocks         |
+----------------------------------+
```

学习阶段先抓住四个核心对象：

```text
superblock
inode
dirent
data block
```

注意：on-disk inode 与 VFS 中内存态 inode 是两个层次的对象，只是概念上对应。

---

## 8. Superblock、inode、dirent 与 data block

### 8.1 Superblock

Superblock 描述整个文件系统，例如：

- magic；
- block size；
- root inode；
- inode 数量；
- block 数量；
- metadata 起点；
- feature flags；
- UUID。

在 gVisor `pkg/erofs/erofs.go` 中也定义了 EROFS 的 `SuperBlock`。

打开镜像时会先：

```text
找到 superblock
    │
    ▼
验证 magic
    │
    ▼
检查 checksum / feature
    │
    ▼
确定 block size
    │
    ▼
得到 RootNid
```

### 8.2 inode

inode 保存文件 metadata，而不是文件名，例如：

```text
inode
├── file type
├── mode
├── uid
├── gid
├── size
├── nlink
├── mtime
└── data location
```

目录项负责把名字映射到 inode：

```text
"python" -> inode 12345
```

EROFS 中主要存在 compact inode 与 extended inode 两种格式。

gVisor 源码中可以看到：

```go
type InodeCompact struct { ... }
type InodeExtended struct { ... }
```

### 8.3 Directory Entry

目录项负责：

```text
name -> inode
```

例如：

```text
/bin
├── sh   -> inode 100
├── ls   -> inode 101
└── cat  -> inode 102
```

应用执行：

```c
open("/bin/sh", O_RDONLY);
```

时，gVisor 可以自己从 EROFS dirent 中逐级查找。

### 8.4 Data Block

找到 inode 后，可以得到文件数据所在的 block address。

若 block size 为 4096 bytes：

```text
data_offset = block_address × 4096
```

于是文件可以被随机定位，而无需顺序扫描整个 image。

---

## 9. Inline Data / Tail Packing

小文件或文件尾部数据如果单独占用一个 4 KiB block，会产生浪费。

因此 EROFS 可以把部分数据放到 metadata 附近：

```text
inode metadata
+-----------------------+
| mode / uid / size     |
| data location         |
| inline tail data      |
+-----------------------+
```

这样可以减少空间浪费和额外 block access。

gVisor 当前 EROFS parser 中可以看到对：

```text
InodeDataLayoutFlatInline
```

的处理。

---

## 10. EROFS 为什么坚持只读

只读不是缺陷，而是 EROFS 的重要设计基础。

只要彻底禁止原地修改，就不必处理：

```text
block allocator
inode allocator
journal
writeback
truncate
rename transaction
fsync
crash consistency
```

这带来几个结果：

### 10.1 不可变性

```text
rootfs.erofs
```

在运行期间不会被容器直接修改。

### 10.2 更容易做完整性校验

可以对整个 image 计算 hash：

```text
SHA256(rootfs.erofs)
```

从而方便：

- image signing；
- provenance；
- versioning；
- content-addressable storage；
- cache。

### 10.3 更容易共享

多个容器可以共享同一只读镜像和对应的 host page cache 页面。

---

## 11. 只读文件系统如何运行普通容器

容器运行时常常要写：

```text
/tmp
/var/tmp
/home
/root
应用工作目录
日志目录
```

所以典型做法不是直接把 EROFS 当成全部可见文件系统，而是：

```text
readonly lower
+
writable upper
```

即：

```text
             merged rootfs
                  │
        ┌─────────┴─────────┐
        │                   │
 writable upper         EROFS lower
      tmpfs             immutable
```

---

## 12. EROFS 与 Overlay 思想

假设 EROFS lower 中：

```text
/etc/app.conf = version=1
```

容器运行时改成：

```text
version=2
```

底层 EROFS image 不动，而是在 upper 中出现新的版本：

```text
lower:
/etc/app.conf = version=1

upper:
/etc/app.conf = version=2

merged:
/etc/app.conf = version=2
```

这就是 immutable lower + writable upper 的基本模型。

---

## 13. 先复习 gVisor 的文件系统架构

普通 Linux：

```text
Application
    │
    │ syscall
    ▼
Linux kernel
    │
    ▼
Linux VFS
    │
    ▼
ext4 / XFS / OverlayFS
```

gVisor：

```text
Sandboxed Application
        │
        │ syscall
        ▼
gVisor Sentry
        │
        ├── syscall layer
        ├── VFS
        ├── memory manager
        ├── scheduler
        └── network stack
```

Sentry 本身就是应用内核，所以 `open/read/stat/mmap` 的文件系统语义首先由 gVisor 处理。

---

## 14. 普通 rootfs 在 gVisor 中怎么访问

传统路径通常类似：

```text
Application
    │
    ▼
Sentry syscall
    │
    ▼
gVisor VFS
    │
    ▼
Gofer filesystem client
    │
    │ LISAFS
    ▼
Gofer process
    │
    │ host syscall
    ▼
Host Linux VFS
    │
    ▼
host filesystem
```

较新的 DirectFS 可以减少一部分 Gofer RPC，但本质上依然是在访问宿主目录树。

---

## 15. gVisor 为什么可以自己实现 EROFS

核心有三层原因。

### 15.1 gVisor 自己有 VFS

Sentry 自己已经拥有：

```text
filesystem
mount
inode
dentry
file description
```

所以实现一个新的 `erofs` filesystem 是自然扩展。

### 15.2 EROFS 是公开定义的 on-disk format

一个 EROFS image 本质上是一段有固定结构的 bytes：

```text
superblock offset
metadata offset
inode offset
data offset
```

只要理解格式，就可以自己写 parser。

就像用户态程序可以自己解析 ELF、ZIP、PNG 一样，也可以自己解析 EROFS。

### 15.3 只读显著降低实现复杂度

Sentry 主要需要实现：

```text
lookup
readdir
stat
read
readlink
mmap
```

而不需要完整实现 ext4 式 write path。

---

## 16. gVisor EROFS 的源码分层

当前源码大体有两层。

### 16.1 底层 image parser

路径：

```text
pkg/erofs/
```

重点文件：

```text
pkg/erofs/erofs.go
```

负责：

```text
读取 image
解析 superblock
解析 inode
解析 dirent
读取 data
```

可以把它理解为：

```text
EROFS on-disk format library
```

### 16.2 Sentry VFS filesystem implementation

路径：

```text
pkg/sentry/fsimpl/erofs/
```

负责把 image parser 提供的数据接到 gVisor VFS：

```text
FilesystemType
filesystem
inode
dentry
regularFileFD
```

因此：

```text
pkg/erofs
```

回答“镜像里面是什么”，而：

```text
pkg/sentry/fsimpl/erofs
```

回答“怎样把这些内容表现成 Linux 文件系统”。

---

## 17. EROFS 镜像怎样进入 Sentry

假设宿主上有：

```text
/tmp/rootfs.erofs
```

`runsc` 在 sandbox 外打开它：

```text
/tmp/rootfs.erofs
      │
      ▼
open()
      │
      ▼
fd = 12
```

然后把 FD 传给 Sentry。

逻辑上更接近：

```text
runsc
   │
   │ open
   ▼
rootfs.erofs
   │
   ▼
host fd
   │
   │ donate/pass
   ▼
Sentry
```

在 EROFS mount option 中会看到类似：

```text
ifd=12
```

---

## 18. runsc 为什么传递的是 FD

如果给 Sentry 一个路径：

```text
/tmp/rootfs.erofs
```

它还需要宿主目录解析权限。

而 FD 已经是一个解析完成的对象引用。

可以把：

```text
FD 12
```

理解为：

> 你被授权访问这个已经打开的对象。

这很接近 capability-style security：

```text
拥有哪个 FD
=
拥有访问哪个对象的能力
```

相比暴露整个宿主目录树，边界更窄。

---

## 19. Sentry 如何挂载 EROFS

在 gVisor 中，EROFS filesystem 名称：

```go
const Name = "erofs"
```

它实现 `vfs.FilesystemType`。

挂载时会解析：

```text
ifd=<fd>
```

然后大致执行：

```go
f := os.NewFile(uintptr(fd), "EROFS image file")
image, err := erofs.OpenImage(f)
```

接着：

```text
image FD
   │
   ▼
erofs.OpenImage()
   │
   ▼
parse superblock
   │
   ▼
RootNid
   │
   ▼
newDentry(rootNid)
   │
   ▼
gVisor VFS root
```

这意味着 Sentry 把 EROFS image 真正转换成了一个 gVisor VFS filesystem。

---

## 20. gVisor 为什么 mmap 整个 EROFS 镜像

`pkg/erofs` 的一个重要设计是把整个 image 做只读共享映射：

```go
unix.Mmap(
    int(fd),
    0,
    int(size),
    unix.PROT_READ,
    unix.MAP_SHARED,
)
```

得到可以按 offset 访问的映射区。

于是可以直接：

```text
image.bytes[offset : offset+n]
```

访问：

- superblock；
- inode；
- dirent；
- data block。

好处包括：

- parser 简单；
- random access 简单；
- 不必每次 metadata read 都做一次 `pread()`；
- 可以利用 host page cache；
- 与 gVisor memmap 机制容易衔接。

---

## 21. mmap 大镜像是否会占用等量内存

不会。

假设：

```text
rootfs.erofs = 20 GB
```

`mmap(20 GB)` 建立的是：

```text
20 GB virtual address mapping
```

而不是立刻分配 20 GB physical RAM。

真正访问某个 page 时：

```text
memory access
    │
    ▼
host page fault
    │
    ▼
host kernel
    │
    ▼
load backing file page
    │
    ▼
host page cache
```

所以它是按需分页的。

---

## 22. open / read 的完整调用链

假设应用：

```c
int fd = open("/usr/bin/python", O_RDONLY);
read(fd, buf, 4096);
```

### 22.1 open 阶段

```text
Application
    │
    │ open("/usr/bin/python")
    ▼
gVisor syscall layer
    │
    ▼
gVisor VFS
    │
    ▼
EROFS root dentry
    │
lookup("usr")
    ▼
usr inode/dentry
    │
lookup("bin")
    ▼
bin inode/dentry
    │
lookup("python")
    ▼
python inode
```

目录查找信息来自 EROFS dirent。

### 22.2 inode 定位

简化公式：

```text
inode_offset = metadata_offset + nid × inode_slot_size
```

gVisor 当前源码中 inode slot 的基本单位是 32 bytes。

### 22.3 read 阶段

inode 中包含：

```text
size
data layout
raw block address
```

再计算文件数据在 image 中的 offset，最后从 mmap image 中读取并复制给应用。

```text
read()
  │
  ▼
Sentry
  │
  ▼
EROFS inode.Data()
  │
  ▼
memory mapped image
  │
  ▼
CopyOut
  │
  ▼
application memory
```

---

## 23. mmap 文件时发生什么

如果应用自己 mmap EROFS 文件：

```c
mmap(..., fd, offset);
```

gVisor 需要做：

```text
application file offset
        +
inode data offset
        =
EROFS image offset
```

然后通过 `memmap.File` 把对应 image backing 映射给应用。

```text
Application virtual page
        │
        ▼
gVisor memmap translation
        │
        ▼
EROFS imageMemmapFile
        │
        ▼
image FD
        │
        ▼
host page cache
```

因为底层 EROFS 只读，共享可写 mmap 会被拒绝。

---

## 24. Host Page Cache 在这里做什么

EROFS image 对宿主 Linux 来说仍然是一个普通文件：

```text
rootfs.erofs
```

它通过 `MAP_SHARED` 被映射以后，底层 file-backed page 的缓存仍由宿主 Linux 管理。

例如访问 image offset 32 MB：

```text
page not resident
      │
      ▼
host page fault
      │
      ▼
read backing file page
      │
      ▼
host page cache
      │
      ▼
Sentry accesses bytes
```

所以 gVisor 不需要自己再实现底层磁盘 block cache。

---

## 25. EROFS 与 Gofer 的关系

普通 rootfs：

```text
Sentry
   │
   ▼
Gofer filesystem
   │
   ▼
Gofer process
   │
   ▼
Host filesystem tree
```

EROFS rootfs：

```text
Sentry
   │
   ▼
EROFS filesystem
   │
   ▼
image bytes
```

最大区别是：

> EROFS image 内部路径由 Sentry 自己解析，不需要 Gofer 替它去宿主 Linux 做 pathname lookup。

---

## 26. 什么是 Gofer-less

如果：

```text
rootfs = EROFS
```

同时没有额外的 hostPath、bind mount 等需要宿主目录访问的 mount，那么 rootfs 本身不再需要 Gofer。

```text
Application
    │
    ▼
Sentry
    │
    ▼
EROFS
    │
    ▼
image FD
```

这就是 gofer-less rootfs 的思路。

但注意：

> EROFS 能消除 rootfs 对 Gofer 的依赖，不代表 sandbox 中所有 mount 都永远不需要 Gofer 或 DirectFS。

---

## 27. EROFS 与 gVisor Overlay

典型组合：

```text
              gVisor VFS
                  │
               overlay
             /         \
            /           \
        upper          lower
        tmpfs          EROFS
```

EROFS：

```text
immutable rootfs
```

upper：

```text
runtime changes
```

应用看到 merged rootfs。

---

## 28. 写文件时到底写到哪里

假设 lower 中有：

```text
/etc/app.conf = old
```

应用修改它。

如果没有 overlay：

```text
write -> EROFS / Read-only file system
```

如果有 writable upper：

```text
lower:
/etc/app.conf = old

upper:
/etc/app.conf = new

merged:
/etc/app.conf = new
```

lower image 始终不变。

这就是 copy-up 思想。

---

## 29. 为什么 EROFS 很适合 gVisor

### 29.1 gVisor 已经有自己的 VFS

新增 EROFS 是自然的 filesystem extension。

### 29.2 EROFS 是自描述 image

Sentry 只需拿到 image FD 就能解析 rootfs，不依赖宿主 inode/dentry 作为镜像内部对象。

### 29.3 只读显著降低实现复杂度

没有复杂 write path。

### 29.4 FD 是窄能力边界

Sentry 得到的是一个 image object，而不是整个宿主目录树。

### 29.5 与 overlay 天然互补

```text
EROFS = immutable lower
upper = runtime writable state
```

---

## 30. 性能与安全上的潜在收益

实际性能仍取决于 workload、缓存命中率、镜像大小、存储介质和配置，但从架构上存在几个潜在收益。

### 30.1 减少宿主 pathname 操作

传统目录 rootfs 可能涉及更多：

```text
openat
fstatat
readlinkat
getdents
```

EROFS 内部 pathname lookup 主要由 Sentry 完成。

### 30.2 减少 Gofer RPC

```text
Sentry -> Gofer RPC -> Host
```

可以缩短成：

```text
Sentry -> mmap image
```

用于 EROFS rootfs 内部访问。

### 30.3 利用 host page cache

image file pages 可以被宿主缓存和复用。

### 30.4 单个 image 替代大量宿主小文件

宿主文件系统主要看到一个 EROFS image，而镜像内部的 inode / dirent 由 gVisor 解析。

### 30.5 安全边界更窄

相比暴露一个宿主目录树，donated image FD 是一个更小的 capability surface。

---

## 31. 当前 gVisor EROFS 的能力边界

非常重要：

> Linux 内核完整 EROFS 的能力，不等于 gVisor 当前已经实现的能力。

当前 gVisor 实现的是 EROFS format 的一个子集。源码不断演进，所以应以实际查看的 gVisor commit 为准。

### 31.1 当前主要支持的数据布局

当前源码主要支持：

```text
InodeDataLayoutFlatPlain
InodeDataLayoutFlatInline
```

也就是：

```text
plain uncompressed block data
inline tail data
```

对 legacy compression、compressed layout、chunk-based layout 等当前会进入 unsupported 分支。

因此不能默认认为所有压缩 EROFS image 都能被 gVisor 当前实现读取。

### 31.2 xattr 限制

当前源码在 inode 存在 xattr 时会拒绝某些情况。

需要特别注意：

```text
security.capability
security.selinux
user.*
trusted.*
```

尤其容器中的 file capability 可能依赖 `security.capability`。

### 31.3 incompatible feature

EROFS superblock 中存在 compat / incompat feature bits。

如果 image 启用了 gVisor 不支持的 incompatible feature，正确行为就是拒绝加载。

### 31.4 Endianness

当前实现主要面向 little-endian on-disk 解析，源码也有 big-endian 尚未支持的说明。

### 31.5 block size 与 page size

gVisor 会检查 EROFS block size 与 `hostarch.PageSize` 的兼容性，这与 mmap / page-based translation 密切相关。

---

## 32. 如何创建适合 gVisor 的 EROFS 镜像

学习和实验阶段建议从最简单的 image 开始：

```bash
mkfs.erofs rootfs.erofs rootfs/
```

第一阶段尽量确保：

```text
plain data layout
no required xattr
normal block size
little endian
no advanced incompatible feature
```

先跑通：

```text
rootfs -> EROFS -> runsc -> Sentry -> open/read
```

再逐步验证 compression、fragment 等高级 feature。

---

## 33. OCI / runsc 配置思路

概念上可以通过 gVisor rootfs annotations 指定：

```json
{
  "annotations": {
    "dev.gvisor.spec.rootfs.source": "/tmp/container_image.erofs",
    "dev.gvisor.spec.rootfs.type": "erofs",
    "dev.gvisor.spec.rootfs.overlay": "memory",
    "dev.gvisor.spec.rootfs.options": "size=2g"
  }
}
```

理解为：

```text
source
  ↓
EROFS image 路径

type=erofs
  ↓
选择 gVisor EROFS filesystem

overlay=memory
  ↓
增加 writable memory upper
```

如果没有 writable overlay，rootfs 就保持纯只读。

---

## 34. 三条完整调用链

### 34.1 启动链路

```text
普通 rootfs
    │
    │ mkfs.erofs
    ▼
rootfs.erofs
    │
    │ runsc open()
    ▼
host FD
    │
    │ pass/donate
    ▼
Sentry
    │
    │ ifd=N
    ▼
erofs.FilesystemType.GetFilesystem()
    │
    ▼
erofs.OpenImage()
    │
    ▼
mmap(PROT_READ, MAP_SHARED)
    │
    ▼
parse superblock
    │
    ▼
RootNid
    │
    ▼
root inode/dentry
    │
    ▼
mount into gVisor VFS
```

### 34.2 读取链路

```text
Application
    │
    │ open/read
    ▼
Sentry syscall layer
    │
    ▼
gVisor VFS
    │
    ▼
overlay lookup
    │
    ├── upper?
    │
    └── lower EROFS
           │
           ▼
        dirent lookup
           │
           ▼
          inode
           │
           ▼
      calculate data offset
           │
           ▼
       mmap image bytes
           │
           ▼
      host page cache
           │
           ▼
      return file data
```

### 34.3 写入链路

```text
Application write
      │
      ▼
gVisor overlay
      │
      ▼
object only in lower?
      │
      ▼
copy-up / upper object
      │
      ▼
write into upper
      │
      ▼
merged view shows new data
```

EROFS image 始终不变。

---

## 35. EROFS、Overlay、tmpfs、Gofer 的角色对比

| 组件 | 主要作用 | 是否可写 | 数据位置 |
| --- | --- | --: | --- |
| EROFS | 不可变基础镜像 | 否 | EROFS image |
| tmpfs | 临时运行时数据 | 是 | 内存 / shmem 体系 |
| overlay | 合并 upper + lower | 取决于 upper | 逻辑组合 |
| Gofer | 代理访问宿主目录 | 取决于 mount | host filesystem |
| DirectFS | Sentry 更直接访问宿主文件系统 | 取决于 mount | host filesystem |
| host page cache | 缓存 backing file page | 内核管理 | RAM |

典型组合：

```text
overlay
├── upper = tmpfs
└── lower = EROFS
```

而某个 `/data` host volume 仍可能由 Gofer / DirectFS 负责。

---

## 36. 最容易混淆的几个问题

### 36.1 EROFS 是压缩格式吗？

不是。EROFS 是文件系统格式，它可以支持压缩，但压缩不是它的定义本身。

### 36.2 EROFS 是 tar 的替代品吗？

不是完全同一层。tar 是 archive，EROFS 是 filesystem image。

### 36.3 gVisor 使用 EROFS 是否要求宿主 Linux mount EROFS？

不要求。关键路径是：

```text
image file -> FD -> Sentry -> gVisor EROFS parser
```

而不是：

```text
host mount -t erofs
```

### 36.4 gVisor 是否完全绕过宿主 Linux？

不是。Sentry 仍是宿主 Linux 上的进程，image backing、mmap、page fault、storage I/O 仍依赖宿主。

准确说法是：

> EROFS 的文件系统语义由 gVisor 实现，但 image backing 与分页仍由宿主 Linux 提供。

### 36.5 mmap 整个镜像是不是全部加载进 RAM？

不是。mmap 建立 virtual mapping，实际 page 按需 fault in。

### 36.6 EROFS 是只读，容器还能写吗？

可以，通过 writable upper + EROFS lower。

### 36.7 EROFS 能完全替代 Gofer 吗？

不能绝对这么说。它可以让 EROFS rootfs 不依赖 Gofer，但 bind mount、hostPath 等仍可能需要 Gofer / DirectFS。

### 36.8 gVisor 支持 Linux EROFS 的所有 feature 吗？

不是。当前 gVisor 实现的是其中一个子集。

---

## 37. 从源码角度如何继续阅读

建议按下面顺序继续。

### 第一阶段：Image Parser

看：

```text
pkg/erofs/erofs.go
```

重点：

```text
SuperBlock
InodeCompact
InodeExtended
Dirent
Image
OpenImage()
initSuperBlock()
Inode()
BytesAt()
```

目标：

> 理解 gVisor 怎样从一段 bytes 中找出 EROFS 文件系统结构。

### 第二阶段：VFS 接入

看：

```text
pkg/sentry/fsimpl/erofs/erofs.go
```

重点：

```text
FilesystemType
GetFilesystem()
filesystem
inode
dentry
newDentry()
```

目标：

> 理解 on-disk inode 怎样变成 gVisor VFS inode / dentry。

### 第三阶段：目录 lookup

看：

```text
pkg/sentry/fsimpl/erofs/directory.go
```

跟踪：

```text
open("/bin/sh")
```

如何逐级查找。

### 第四阶段：普通文件读取和 mmap

看：

```text
pkg/sentry/fsimpl/erofs/regular_file.go
```

重点：

```text
Read
PRead
Write
PWrite
ConfigureMMap
Translate
imageMemmapFile
```

这里可以把 VFS、mmap、page cache、memmap 串起来。

### 第五阶段：runsc 如何传 FD

继续看：

```text
runsc/boot/vfs.go
runsc/specutils/
runsc/container/
```

重点搜索：

```text
erofs
ifd
rootfs.source
rootfs.type
```

目标：

> 从 OCI spec 一路跟踪到 `erofs.OpenImage()`。

### 第六阶段：overlay

看：

```text
pkg/sentry/fsimpl/overlay/
```

重点理解：

```text
upper
lower
copy-up
whiteout
merged lookup
```

最终把：

```text
EROFS lower + tmpfs upper
```

彻底串起来。

---

## 38. 最终核心模型

### 38.1 普通 gVisor host filesystem

```text
Application
    │
    │ syscall
    ▼
Sentry
    │
    ▼
gVisor VFS
    │
    ▼
Gofer / DirectFS
    │
    ▼
Host Linux VFS
    │
    ▼
Host filesystem
```

### 38.2 EROFS rootfs

```text
Application
    │
    │ syscall
    ▼
Sentry
    │
    ▼
gVisor VFS
    │
    ▼
gVisor EROFS filesystem
    │
    ▼
gVisor EROFS image parser
    │
    ▼
mmap'ed EROFS image
    │
    ▼
Host Linux page cache
    │
    ▼
Host filesystem / storage
```

### 38.3 可写 EROFS rootfs

```text
                        Application
                            │
                            ▼
                         Sentry
                            │
                            ▼
                         gVisor VFS
                            │
                            ▼
                          overlay
                     /                 \
                    /                   \
           writable upper          EROFS lower
               tmpfs               immutable image
                    \                   /
                     \                 /
                         merged view
```

最终可以用一句话总结：

> **EROFS 把不可变 rootfs 变成一个可以随机访问的文件系统镜像；gVisor 的 Sentry 自己实现 EROFS on-disk format 解析和 VFS 接入，通过只读 image FD + mmap 直接读取镜像，并利用 host page cache 完成按需分页。如果容器需要写，则由 gVisor overlay 在 EROFS lower 之上叠加 writable upper。**

因此，gVisor 能使用 EROFS 的根本原因不是：

```text
宿主 Linux 支持 mount EROFS
```

而是：

```text
gVisor 自己有 VFS
        +
gVisor 自己实现 EROFS parser
        +
runsc 把 image FD 交给 Sentry
        +
Sentry mmap image
        +
EROFS 只读、实现复杂度相对低
        +
overlay 补充 writable layer
```

这也是 EROFS 与 gVisor 在架构上非常契合的根本原因。

---

## 39. Reference

### Linux EROFS

- [Linux Kernel EROFS documentation](https://docs.kernel.org/filesystems/erofs.html)

- [EROFS project documentation](https://erofs.docs.kernel.org/)

- [EROFS design documentation](https://erofs.docs.kernel.org/en/latest/design.html)

- [mkfs.erofs documentation](https://erofs.docs.kernel.org/en/latest/mkfs.html)

### gVisor

- [gVisor repository](https://github.com/google/gvisor)

- [gVisor filesystem documentation](https://gvisor.dev/docs/user_guide/filesystem/)

- [gVisor architecture guide](https://gvisor.dev/docs/architecture_guide/)

### 重点源码路径

```text
pkg/erofs/erofs.go

pkg/sentry/fsimpl/erofs/
├── erofs.go
├── filesystem.go
├── directory.go
├── regular_file.go
└── save_restore.go

runsc/boot/vfs.go
```

推荐源码阅读顺序：

```text
pkg/erofs
    ↓
pkg/sentry/fsimpl/erofs
    ↓
runsc/boot/vfs.go
    ↓
pkg/sentry/fsimpl/overlay
    ↓
Gofer / DirectFS 对比
```

---

## 后续推荐学习方向

完成 EROFS 后，很适合继续学习：

```text
EROFS
  │
  ├── VFS inode / dentry / file
  ├── mmap / page fault / page cache
  ├── OverlayFS / gVisor overlay
  ├── tmpfs / shmem
  ├── Gofer / LISAFS / DirectFS
  ├── container image rootfs
  └── Nydus / RAFS / lazy pulling
```

尤其适合继续对比：

```text
EROFS vs Nydus
```

可以先建立：

```text
EROFS
    更接近“高效不可变文件系统镜像”

Nydus
    更强调“远程镜像、按需拉取、lazy loading、RAFS”
```

再继续进入：

```text
containerd snapshotter
remote snapshotter
lazy pulling
fscache
image distribution
```

这样就可以把 gVisor、容器 runtime、镜像文件系统和启动性能串成一条完整的学习链路。
