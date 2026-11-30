---
title: 'Linux tmpfs 与 shmem：内存文件系统、共享内存与 Swap'
description: 从 tmpfs 和共享内存的关系出发，跟踪文件写入、mmap 缺页和 Swap 路径，并理解容器中的内存记账。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: Linux Kernel · Tmpfs
    url: https://docs.kernel.org/6.12/filesystems/tmpfs.html
    revision: v6.12
  - label: Linux · Shared memory implementation
    url: https://github.com/torvalds/linux/blob/v6.12/mm/shmem.c
    revision: v6.12
  - label: Linux Kernel · Control Group v2
    url: https://docs.kernel.org/6.12/admin-guide/cgroup-v2.html#memory
    revision: v6.12
  - label: Docker · tmpfs mounts
    url: https://docs.docker.com/engine/storage/tmpfs/
  - label: Kubernetes · Volumes
    url: https://kubernetes.io/docs/concepts/storage/volumes/#emptydir
---

本文从 tmpfs 的文件接口和 shmem 的内核实现讲起，接着追踪写入、mmap 缺页、Swap 和容器内存记账。挂载和容器路径视图的背景见 [Linux 挂载与容器文件系统](../linux-mount-and-container-filesystems/)。

## 1. 先给出核心结论

先记住最重要的一句话：

> `shmem` 是 Linux 内核中用于实现共享、可交换内存文件的一套底层机制。
>
> `tmpfs` 是把这套 `shmem` 机制以可挂载文件系统的形式暴露给用户。

因此：

```text
tmpfs 和 shmem 不是两个完全独立、平级的文件系统。

更准确地说：

shmem：内核底层实现
tmpfs：基于 shmem 实现的用户可见文件系统接口
```

可以先用下面这张图建立整体认识：

```text
                         用户空间
                            │
          ┌─────────────────┼──────────────────┐
          │                 │                  │
   mount -t tmpfs       shm_open()       memfd_create()
          │                 │                  │
          ▼                 ▼                  ▼
     可见路径          /dev/shm/name          匿名 fd
    /run、/tmp
          │                 │                  │
          └─────────────────┼──────────────────┘
                            │
                            ▼
                        Linux VFS
                            │
                 file / dentry / inode
                            │
                            ▼
                    shmem 内核实现
                       mm/shmem.c
                            │
              ┌─────────────┼──────────────┐
              │             │              │
          page cache       mmap           swap
              │             │              │
              ▼             ▼              ▼
          物理内存页       进程页表        swap 设备
```

除此之外，Linux 内核内部还会使用 shmem 支撑：

- System V 共享内存；
- `MAP_SHARED | MAP_ANONYMOUS`；
- POSIX 共享内存；
- `memfd_create()`；
- 某些没有用户可见路径的内存文件对象。

---

## 2. 为什么 Linux 需要 tmpfs 和 shmem

很多数据只需要在系统运行期间存在，并不需要永久写入磁盘，例如：

- `/run` 中的 PID 文件和 socket；
- 应用运行时生成的状态文件；
- 容器中的临时缓存；
- 编译过程中产生的大量中间文件；
- 多个进程共享的数据区；
- 浏览器、音视频程序和图形系统使用的共享缓冲区；
- 通过文件描述符在进程之间传递的大块数据；
- Kubernetes Secret、内存型 `emptyDir`；
- 数据库或推理服务的临时高速缓存。

如果这些数据全部写入 ext4、XFS 等磁盘文件系统，会带来：

1. 不必要的磁盘 I/O；
2. 更高的延迟；
3. SSD 写放大和寿命损耗；
4. 对底层块设备和文件系统的额外压力；
5. 重启后仍要清理无用文件；
6. 进程间共享时需要额外设计文件生命周期。

Linux 因此需要一种对象，它同时具备以下能力：

```text
像文件：
- 有 inode
- 有文件长度
- 支持 read/write
- 支持 mmap
- 支持权限
- 支持文件描述符
- 可以被多个进程引用

又像内存：
- 数据页直接位于内存管理体系
- 不依赖普通块设备
- 可以按需分配
- 可以被多个进程映射
- 内存压力下可进入 swap
```

这正是 shmem/tmpfs 所解决的问题。

---

## 3. 从普通磁盘文件系统开始理解

假设在 ext4 中写入一个文件：

```bash
echo hello > /data/a.txt
```

底层可以简化为：

```text
应用程序
   │
   │ write()
   ▼
Linux VFS
   │
   ▼
ext4
   │
   ├── 数据先写入 page cache
   │
   └── 后续通过回写进入磁盘
```

此时文件数据通常存在两个可能的位置：

```text
内存中的 page cache
        +
磁盘中的持久化副本
```

当内存不足时，如果 page cache 页面是干净的，内核可以直接丢弃它：

```text
丢弃 page cache 页面
        │
        ▼
以后再次访问时从磁盘读取
```

这是因为磁盘中仍然保存着文件内容。

但是 tmpfs 没有 ext4/XFS 那样的磁盘后端：

```text
tmpfs 文件数据
      │
      ▼
page cache 中的内存页
```

如果直接把页面丢弃，数据就永久消失了。

因此 tmpfs 页面不能像普通干净文件缓存那样随意丢弃。内存不足时，内核通常有两种选择：

1. 页面继续保留在物理内存中；
2. 在允许 swap 时，将页面写入 swap。

这也是 tmpfs 被称为 **swap-backed filesystem** 的原因之一。

---

## 4. 什么是 tmpfs

`tmpfs` 是 Linux 提供的一种内存文件系统。

用户可以显式挂载它：

```bash
sudo mkdir -p /mnt/mytmpfs

sudo mount \
  -t tmpfs \
  -o size=512M \
  tmpfs \
  /mnt/mytmpfs
```

查看：

```bash
findmnt /mnt/mytmpfs
```

可能看到：

```text
TARGET        SOURCE FSTYPE OPTIONS
/mnt/mytmpfs  tmpfs  tmpfs  rw,size=524288k
```

现在可以像普通文件系统一样使用：

```bash
echo hello > /mnt/mytmpfs/a.txt

mkdir /mnt/mytmpfs/cache

cp some-file /mnt/mytmpfs/cache/
```

### 4.1 tmpfs 仍然是完整文件系统

虽然数据主要位于内存中，但 tmpfs 并不是简单的一块裸内存。

它仍然具有文件系统中的核心对象：

```text
super_block
inode
dentry
struct file
file descriptor
directory
permission
link
mmap
truncate
fallocate
xattr
```

例如：

```text
路径 /mnt/mytmpfs/a.txt
          │
          ▼
        dentry
          │
          ▼
         inode
          │
          ▼
   inode->i_mapping
          │
          ▼
       page cache
```

### 4.2 tmpfs 不依赖普通块设备

普通文件系统：

```text
page cache
    │
    ▼
ext4 / XFS
    │
    ▼
block layer
    │
    ▼
SSD / HDD
```

tmpfs：

```text
page cache
    │
    ├── 当前在 RAM
    │
    └── 必要时在 swap
```

因此 tmpfs 不需要：

- 磁盘分区；
- 块设备；
- ext4/XFS 日志；
- block layer 数据回写路径。

### 4.3 tmpfs 的数据是临时的

以下情况会导致数据消失：

- 卸载 tmpfs；
- 系统重启；
- 所有相关对象被删除；
- 内核销毁内部 shmem 对象。

所以 tmpfs 不适合保存需要长期持久化的数据。

---

## 5. 什么是 shmem

`shmem` 一词在 Linux 中有多个语境，需要区分。

### 5.1 泛指 shared memory

最宽泛的含义是“共享内存”：

```text
进程 A 页表 ──┐
              ├──> 同一个物理页面
进程 B 页表 ──┘
```

共享的不是虚拟地址本身，而是：

> 不同进程中的虚拟地址最终指向同一批物理页。

例如：

```text
进程 A 虚拟地址：0x7f001000
进程 B 虚拟地址：0x7a003000
```

两个地址不同，但它们的页表项可以映射到同一个物理页。

### 5.2 Linux 内核中的 shmem 子系统

在更具体的内核语境中，shmem 指：

> Linux 用于实现 tmpfs、共享匿名映射、System V 共享内存、memfd 等对象的内存文件实现。

核心代码主要位于：

```text
mm/shmem.c
include/linux/shmem_fs.h
```

它提供的能力包括：

- 创建 shmem inode；
- 创建匿名 shmem 文件；
- 管理文件大小；
- 管理 page cache；
- 支持 mmap；
- 支持缺页处理；
- 支持 swap in / swap out；
- 支持稀疏文件；
- 支持容量限制；
- 支持 inode 数量限制；
- 支持 NUMA 内存策略；
- 支持 Transparent Huge Page；
- 支持 memory cgroup 记账；
- 支持 memfd sealing。

### 5.3 `/proc/meminfo` 中的 Shmem

执行：

```bash
grep -E '^Shmem:|^Cached:|^SwapCached:' /proc/meminfo
```

可能看到：

```text
Shmem:            324832 kB
```

这里的 `Shmem` 并不是仅统计某个 tmpfs 挂载点，而是可能包括：

- tmpfs 文件页面；
- POSIX 共享内存；
- System V 共享内存；
- shared anonymous mmap；
- memfd；
- 其他使用 shmem 文件对象的内核功能。

因此：

```text
/proc/meminfo 中的 Shmem
          ≠
某一个 /dev/shm 或 tmpfs 挂载点的大小
```

---

## 6. tmpfs 与 shmem 的关系

最准确的关系是：

```text
shmem：内核底层机制
tmpfs：shmem 的可挂载文件系统表现形式
```

二者区别如下：

| 对比项         | tmpfs             | shmem                               |
| -------------- | ----------------- | ----------------------------------- |
| 所处层次       | 用户可见文件系统  | 内核实现机制                        |
| 是否可挂载     | 可以              | 通常不作为独立用户接口挂载          |
| 是否一定有路径 | 通常有            | 不一定                              |
| 是否有目录结构 | 有                | 内部对象未必有用户可见目录          |
| 是否经过 VFS   | 是                | 是                                  |
| 是否有 inode   | 是                | 是                                  |
| 数据管理       | page cache / swap | page cache / swap                   |
| 常见入口       | `mount -t tmpfs`  | `mmap`、`shmget`、`memfd_create` 等 |
| 典型源码       | `mm/shmem.c`      | `mm/shmem.c`                        |

可以把关系画成：

```text
                    shmem 内核实现
                          │
       ┌──────────────────┼────────────────────┐
       │                  │                    │
  用户挂载的 tmpfs   内核内部 shmem mount    匿名 shmem 文件
       │                  │                    │
 /run、/tmp、/dev/shm  SysV SHM、共享匿名映射  memfd
```

所以不要说：

```text
tmpfs 和 shmem 哪个更快？
```

这类似于在问：

```text
“一个用户可见接口”和“它的底层实现”哪个更快？
```

二者不是这种竞争关系。

---

## 7. Linux 中哪些功能底层使用 shmem

### 7.1 用户显式挂载 tmpfs

例如：

```bash
mount -t tmpfs -o size=1G tmpfs /cache
```

此时会创建一个用户可见的 tmpfs 实例：

```text
mount()
   │
   ▼
VFS 创建 mount / super_block
   │
   ▼
shmem/tmpfs 初始化超级块
   │
   ├── max_blocks
   ├── max_inodes
   ├── uid / gid / mode
   ├── swap 策略
   ├── NUMA 策略
   └── THP 策略
```

用户随后在 `/cache` 中创建的文件，会使用 shmem inode 和 page cache。

---

### 7.2 POSIX 共享内存：`shm_open`

程序可以调用：

```c
int fd = shm_open("/demo", O_CREAT | O_RDWR, 0600);
ftruncate(fd, 4096);

void *addr = mmap(
    NULL,
    4096,
    PROT_READ | PROT_WRITE,
    MAP_SHARED,
    fd,
    0
);
```

Linux 上，POSIX 共享内存通常使用 `/dev/shm`。

查看：

```bash
findmnt /dev/shm
```

常见结果：

```text
TARGET   SOURCE FSTYPE OPTIONS
/dev/shm tmpfs  tmpfs  rw,nosuid,nodev
```

所以：

```text
shm_open("/demo")
        │
        ▼
/dev/shm/demo
        │
        ▼
tmpfs 文件
        │
        ▼
shmem inode
```

调用过程可以理解为：

```text
shm_open()
   │
   ▼
在 /dev/shm 创建或打开文件
   │
   ▼
ftruncate() 设置对象长度
   │
   ▼
mmap(MAP_SHARED)
   │
   ▼
多个进程映射同一个 shmem inode
```

---

### 7.3 System V 共享内存

传统接口：

```c
int id = shmget(key, size, IPC_CREAT | 0600);
void *addr = shmat(id, NULL, 0);
```

System V 共享内存通常不会直接在 `/dev/shm` 中出现一个普通文件。

Linux 内核内部会使用一个不可见的 shmem/tmpfs 挂载：

```text
shmget()
   │
   ▼
System V IPC 子系统
   │
   ▼
创建内部 shmem file / inode
   │
   ▼
shmat()
   │
   ▼
映射到进程地址空间
```

因此：

```text
POSIX SHM：
通常通过 /dev/shm 中的用户可见 tmpfs 文件实现

System V SHM：
通常通过内核内部不可见的 shmem 文件实现
```

---

### 7.4 共享匿名映射

程序可以创建：

```c
void *addr = mmap(
    NULL,
    4096,
    PROT_READ | PROT_WRITE,
    MAP_SHARED | MAP_ANONYMOUS,
    -1,
    0
);
```

这里同时指定了：

```text
MAP_ANONYMOUS：没有用户提供的文件
MAP_SHARED：多个映射需要共享修改
```

Linux 仍然需要一个能够表示“共同后端”的对象。

因此底层会建立一个内部 shmem 文件：

```text
MAP_SHARED | MAP_ANONYMOUS
              │
              ▼
       内部 shmem file
              │
              ▼
         shmem inode
              │
              ▼
       共享 page cache 页面
```

典型用途是：

```text
父进程 mmap()
      │
      ▼
    fork()
      │
      ├── 父进程 VMA
      └── 子进程 VMA
              │
              ▼
         同一批物理页
```

注意对比：

```text
MAP_PRIVATE | MAP_ANONYMOUS
```

通常是普通匿名内存，由匿名页和 COW 机制管理。

而：

```text
MAP_SHARED | MAP_ANONYMOUS
```

需要共享后端，因此 Linux 使用 shmem 机制。

---

### 7.5 `memfd_create`

程序可以调用：

```c
int fd = memfd_create("buffer", MFD_ALLOW_SEALING);
ftruncate(fd, 1024 * 1024);
```

它返回一个匿名文件描述符。

这个文件：

- 有 fd；
- 支持 `read()`；
- 支持 `write()`；
- 支持 `mmap()`；
- 可以通过 Unix domain socket 传递；
- 没有必须暴露给用户的路径；
- 可以支持 sealing；
- 当所有引用消失后自动释放。

底层关系：

```text
memfd_create()
      │
      ▼
创建匿名 shmem file
      │
      ▼
返回文件描述符
```

普通 memfd 通常通过类似下面的内核接口创建：

```c
shmem_file_setup(...)
```

如果使用 `MFD_HUGETLB`，则会走 hugetlbfs 相关路径，而不是普通 shmem 页面路径。

可以把 memfd 理解为：

> 不需要自己挂载 tmpfs，也不需要创建路径，直接获得一个基于 shmem 的匿名文件描述符。

它非常适合：

- 大块共享缓冲区；
- 音视频数据；
- Wayland 图形缓冲区；
- 模型权重共享；
- 父子进程之外的 IPC；
- 通过 `SCM_RIGHTS` 传递 fd；
- 需要 sealing 的只读共享数据。

---

## 8. tmpfs 文件写入时的底层路径

假设执行：

```bash
echo hello > /mnt/mytmpfs/a.txt
```

可以分成两个阶段。

### 8.1 创建和打开文件

```text
open("/mnt/mytmpfs/a.txt", ...)
          │
          ▼
VFS 路径解析
          │
          ├── 找到 tmpfs mount
          ├── 找到父目录 dentry
          └── 找到父目录 inode
          │
          ▼
调用 tmpfs/shmem 创建 inode 的逻辑
          │
          ▼
创建 dentry 与 inode 的关联
          │
          ▼
创建 struct file
          │
          ▼
返回 fd
```

核心对象关系：

```text
fd
 │
 ▼
struct file
 │
 ▼
struct inode
 │
 ▼
struct address_space
 │
 ▼
page cache
```

### 8.2 写入数据

```text
write(fd, "hello", 5)
          │
          ▼
VFS write 路径
          │
          ▼
根据文件偏移定位 page index
          │
          ▼
在 inode->i_mapping 中查找 folio
          │
          ├── 已存在：直接使用
          ├── 已换出：从 swap 换入
          └── 不存在：分配新 folio
          │
          ▼
把用户数据复制到 folio
          │
          ▼
更新 inode 大小和记账信息
```

核心对象可以表示为：

```text
struct inode
      │
      ▼
inode->i_mapping
      │
      ▼
XArray
 ├── index 0 → folio A
 ├── index 1 → folio B
 └── index 2 → swap entry 或 folio C
```

对于 4 KiB 页面，一个 12 KiB 文件可能对应：

```text
文件 offset 0       → page index 0
文件 offset 4096    → page index 1
文件 offset 8192    → page index 2
```

现代内核大量使用 `folio` 抽象，但学习时可以先把它理解为：

> 一个或多个连续 page 的更高层内存管理单位。

---

## 9. mmap 访问 tmpfs 或 shmem 时发生什么

假设执行：

```c
int fd = open("/mnt/mytmpfs/data", O_RDWR);
ftruncate(fd, 4096);

char *p = mmap(
    NULL,
    4096,
    PROT_READ | PROT_WRITE,
    MAP_SHARED,
    fd,
    0
);
```

### 9.1 mmap 先建立 VMA

`mmap()` 成功返回时，内核首先建立的是：

```text
进程虚拟地址范围
        │
        ▼
       VMA
        │
        ▼
关联到 struct file / shmem inode
```

此时不一定已经分配物理页，也不一定已经建立完整 PTE。

这叫按需分页。

### 9.2 第一次访问触发 page fault

当程序执行：

```c
p[0] = 'A';
```

如果页表中没有对应映射，CPU 会触发 page fault：

```text
CPU 访问虚拟地址
       │
       ▼
页表项不存在或权限不满足
       │
       ▼
触发 page fault
       │
       ▼
Linux 缺页处理函数
       │
       ▼
找到对应 VMA
       │
       ▼
找到 VMA 关联的 shmem file
       │
       ▼
找到 inode->i_mapping
       │
       ▼
查找或创建对应 folio
       │
       ├── page cache 中已有
       ├── swap 中已有，需要换入
       └── 完全不存在，分配零页
       │
       ▼
建立 PTE
       │
       ▼
重新执行 p[0] = 'A'
```

### 9.3 多进程共享同一页

另一个进程映射相同文件后：

```text
进程 A：
VMA → file → inode → folio X

进程 B：
VMA → file → inode → folio X
```

因此：

```text
进程 A 页表 ──┐
              ├──> 同一个物理 folio
进程 B 页表 ──┘
```

这就是文件映射型共享内存的底层模型。

### 9.4 `MAP_SHARED` 和 `MAP_PRIVATE`

对于同一个 tmpfs 文件：

```c
mmap(..., MAP_SHARED, ...)
```

多个进程看到彼此的修改。

而：

```c
mmap(..., MAP_PRIVATE, ...)
```

通常使用写时复制语义：

```text
最初共享同一文件页
        │
        ▼
某个进程写入
        │
        ▼
创建私有匿名副本
```

此后该进程写的是自己的匿名页，不再直接修改底层文件内容。

---

## 10. 为什么 tmpfs 数据属于 page cache

普通匿名内存通常可以简化为：

```text
VMA
 │
 ▼
anonymous page
```

tmpfs/shmem 文件映射则是：

```text
VMA
 │
 ▼
struct file
 │
 ▼
struct inode
 │
 ▼
struct address_space
 │
 ▼
page cache folio
```

虽然 tmpfs 没有普通磁盘文件作为后端，但它仍然是文件。

文件内容需要按照：

```text
inode + 文件页索引
```

被组织和查找。

例如：

```text
inode->i_mapping
       │
       ▼
     XArray
       │
       ├── page index 0 → folio 0
       ├── page index 1 → folio 1
       └── page index 2 → folio 2
```

因此 tmpfs 页面属于 file-backed/shmem page cache，而不是普通匿名堆内存。

这会影响：

- `/proc/meminfo` 统计；
- cgroup `memory.stat`；
- 内存回收；
- swap；
- PSS/RSS 计算；
- 性能分析工具中的分类。

---

## 11. tmpfs 与 swap 的关系

### 11.1 tmpfs 不等于“永远只在 RAM”

错误理解：

```text
tmpfs = 永远位于物理 RAM
```

更准确的模型：

```text
tmpfs 位于 Linux 虚拟内存体系中

当前数据可能：
- 位于 RAM
- 位于 swap
```

所以 tmpfs 的语义更接近：

> 没有普通块设备文件作为持久后端，但可以使用 swap 作为内存回收后端。

### 11.2 为什么 tmpfs 页面不能直接丢弃

普通 ext4 干净文件页：

```text
RAM 中 page cache
        +
磁盘中有相同内容
```

因此内核可以直接回收 RAM 页面。

tmpfs 页面：

```text
RAM 中页面
        +
没有 ext4/XFS 磁盘副本
```

如果直接丢弃，文件内容就丢失。

所以内存压力下：

```text
tmpfs folio
    │
    ▼
写入 swap
    │
    ▼
page cache 中留下 swap entry
    │
    ▼
释放物理页
```

后续访问：

```text
page fault
    │
    ▼
发现对应页在 swap
    │
    ▼
swap in
    │
    ▼
重新建立 PTE
```

### 11.3 没有 swap 时会怎样

如果系统未启用 swap：

```text
tmpfs 页面无法换出
```

此时内存压力下，内核只能：

- 回收其他可回收缓存；
- 回收进程匿名页之外的对象；
- 触发 memcg reclaim；
- 最终可能触发 OOM。

因此大量使用 tmpfs 时，不能简单认为：

```text
它只是临时文件，不会造成内存问题
```

### 11.4 `noswap` 挂载选项

现代 Linux 可以为 tmpfs 配置禁止 swap：

```bash
mount -t tmpfs -o size=512M,noswap tmpfs /secure-tmp
```

其意义是：

```text
该 tmpfs 实例的数据页不进入 swap
```

这适合某些安全敏感场景，但代价是：

- 内存压力更高；
- 页面无法通过 swap 回收；
- 更容易触发 OOM；
- 需要严格控制大小。

---

## 12. tmpfs 与 ramfs 的区别

tmpfs 和 ramfs 都可以在内存中保存文件，但设计差异很大。

| 特性            | tmpfs      | ramfs                |
| --------------- | ---------- | -------------------- |
| 数据位于内存    | 是         | 是                   |
| 支持 swap       | 默认支持   | 不支持               |
| 支持容量限制    | 支持       | 缺少可靠上限         |
| 支持 inode 限制 | 支持       | 能力有限             |
| 使用风险        | 可控       | 更容易耗尽内存       |
| 常见用途        | 广泛使用   | 很少直接用于生产     |
| 内核关系        | 基于 shmem | 更简单的内存文件系统 |

ramfs 的危险模型：

```text
持续向 ramfs 写入
       │
       ▼
不断分配不可换出的内存页
       │
       ▼
没有严格文件系统容量上限
       │
       ▼
可能耗尽整机内存
```

tmpfs 提供：

- `size=`；
- `nr_inodes=`；
- swap 支持；
- 更完善的挂载选项；
- cgroup 记账；
- NUMA/THP 等能力。

因此一般生产环境应优先使用 tmpfs。

---

## 13. tmpfs 的 size 到底限制什么

例如：

```bash
mount -t tmpfs -o size=1G tmpfs /cache
```

`size=1G` 表示：

> 这个 tmpfs 实例允许使用的文件数据容量上限。

它不表示：

```text
挂载时立刻分配 1 GiB RAM
```

也不表示：

```text
系统为它永久保留 1 GiB 物理内存
```

tmpfs 是按需分配的：

```text
刚挂载：
只消耗少量 super_block、inode、dentry 等元数据

写入 100 MiB：
逐步分配约 100 MiB 数据页

删除文件：
相关页面和元数据可被释放
```

### 13.1 size 与实际物理内存不同

如果 tmpfs 中保存 500 MiB 数据：

```text
逻辑 tmpfs 使用量：500 MiB
```

但这些数据当前可能分布为：

```text
RAM：300 MiB
swap：200 MiB
```

所以：

```text
tmpfs 已用容量
          ≠
当前驻留物理内存量
```

### 13.2 稀疏文件

执行：

```bash
truncate -s 100G /cache/sparse-file
```

文件逻辑大小变为 100 GiB，但并不会立即分配 100 GiB 内存。

只有真正写入具体文件页时，才会分配对应 folio。

例如：

```text
逻辑文件大小：100 GiB
实际写入页面：4 KiB
实际数据页占用：约 4 KiB，加少量元数据
```

### 13.3 size 与 cgroup 限制不是一回事

假设：

```text
tmpfs size = 2 GiB
容器 memory.max = 512 MiB
```

容器不可能安全地真正写满 2 GiB。

当 tmpfs 文件增长到接近容器内存限制时，可能先触发 cgroup OOM。

反过来：

```text
tmpfs size = 256 MiB
容器 memory.max = 2 GiB
```

即使容器还有大量内存，写入 tmpfs 超过 256 MiB 也会先遇到文件系统容量限制。

所以：

```text
tmpfs size：
约束这个文件系统实例

memory.max：
约束整个 cgroup 的总内存
```

---

## 14. tmpfs、shmem 与 cgroup

### 14.1 tmpfs 会计入 cgroup 内存

错误理解：

```text
tmpfs 是文件，不是堆内存，所以不计入容器内存
```

这是错误的。

tmpfs 文件页是真实的内存页，并且通常会计入 memory cgroup。

在 cgroup v2 中查看：

```bash
cat /sys/fs/cgroup/<group>/memory.current

cat /sys/fs/cgroup/<group>/memory.stat
```

可能看到：

```text
file 104857600
shmem 104857600
```

其中：

- `file` 表示 file-backed 内存；
- `shmem` 表示其中属于 tmpfs、共享内存、shared anonymous mmap 等 shmem 类型的部分。

`shmem` 往往是 `file` 的子分类，而不是额外再加一次。

### 14.2 容器向 tmpfs 写入时

假设容器执行：

```bash
dd if=/dev/zero of=/cache/data bs=1M count=500
```

其中 `/cache` 是 tmpfs。

大致过程：

```text
容器进程 write()
       │
       ▼
宿主机内核分配 shmem folio
       │
       ▼
页面记账到对应 memory cgroup
       │
       ▼
memory.current 增长
```

当达到内存限制时：

```text
memory.high
    │
    └── 触发回收和限流

memory.max
    │
    └── 无法继续满足分配时触发 memcg OOM
```

### 14.3 tmpfs 页面由哪个 cgroup 负责

从概念上讲，页面会根据实际分配和访问路径被记账到相应 memory cgroup。

复杂场景下需要注意：

- 多个进程共享同一个 shmem 对象；
- 进程位于不同 cgroup；
- 页面可能由某一个 cgroup 首次分配；
- 后续其他 cgroup 进程也可能映射和访问；
- 共享页面的 charge 迁移和归属规则比普通私有匿名页更复杂。

学习初期可以先记住：

> tmpfs/shmem 页面不会因为“它是共享文件”就逃离 memcg 管理。

### 14.4 tmpfs、swap 与 `memory.swap.max`

cgroup v2 还可以控制 swap：

```text
memory.max
memory.swap.max
```

如果：

```text
memory.swap.max = 0
```

该 cgroup 基本不能通过 swap 为匿名页和 shmem 页释放物理内存。

当 tmpfs 使用量持续增长时，更容易发生：

```text
内存回收失败
      │
      ▼
cgroup OOM
```

---

## 15. Docker 和 Kubernetes 中的 tmpfs

### 15.1 Docker tmpfs

Docker 可以直接创建 tmpfs 挂载：

```bash
docker run \
  --mount type=tmpfs,dst=/cache,tmpfs-size=268435456 \
  ubuntu
```

或者：

```bash
docker run \
  --tmpfs /cache:size=256m \
  ubuntu
```

底层模型：

```text
容器中的 /cache
       │
       ▼
mount namespace 中的 tmpfs mount
       │
       ▼
宿主机 Linux 内核 shmem
       │
       ▼
page cache / swap
```

它不会进入 OverlayFS 容器可写层：

```text
普通容器文件：
容器路径 → OverlayFS upperdir → 宿主机磁盘文件系统

tmpfs 文件：
容器路径 → tmpfs → shmem folio
```

优点：

- 避免 OverlayFS copy-up；
- 避免写宿主机磁盘；
- 适合高频临时数据；
- 延迟低；
- 容器删除后自动消失。

注意：

- 仍然消耗宿主机内存；
- 仍会计入容器 cgroup；
- 可能进入 swap；
- size 设置过大仍可能触发 OOM。

### 15.2 Kubernetes `emptyDir.medium: Memory`

示例：

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: tmpfs-demo
spec:
  containers:
    - name: app
      image: ubuntu:24.04
      command: ['sleep', 'infinity']
      resources:
        limits:
          memory: 512Mi
      volumeMounts:
        - name: cache
          mountPath: /cache

  volumes:
    - name: cache
      emptyDir:
        medium: Memory
        sizeLimit: 256Mi
```

底层大致为：

```text
Pod Spec
   │
   ▼
kubelet 解析 emptyDir
   │
   ▼
在节点上建立 tmpfs mount
   │
   ▼
通过容器 mount namespace 暴露到 /cache
   │
   ▼
容器写入 /cache
   │
   ▼
宿主机 shmem 页面
   │
   ▼
计入 Pod/Container memory cgroup
```

这里存在两个约束：

```text
emptyDir.sizeLimit = 256 MiB
容器 memory limit = 512 MiB
```

容器的总内存还包括：

- Go/Java/C/C++ 堆；
- 线程栈；
- 普通匿名页；
- page cache；
- tmpfs/shmem；
- 某些内核记账内存。

因此不能认为容器有 512 MiB limit，就可以安全写 256 MiB tmpfs，再使用 512 MiB 堆。

更合理的估算是：

```text
进程匿名内存
+ tmpfs/shmem
+ 其他 file cache
+ 内核记账
< memory.max
```

### 15.3 Kubernetes Secret

Secret volume 通常会以基于内存的方式暴露给 Pod。

需要注意：

```text
tmpfs 页面默认可能进入 swap
```

如果节点启用了 swap，而 tmpfs 没有使用 `noswap`，敏感内容理论上可能落入 swap 设备。

因此安全敏感场景需要同时考虑：

- 节点是否启用 swap；
- swap 是否加密；
- 内核是否支持 tmpfs `noswap`；
- Kubernetes 和发行版的挂载实现；
- Secret 生命周期；
- 节点访问权限。

---

## 16. 如何选择 tmpfs、shm_open、memfd 和匿名共享映射

### 16.1 需要普通目录和路径：tmpfs

适用：

- `/run`；
- 临时编译目录；
- 缓存目录；
- 容器临时卷；
- PID 文件；
- Unix socket；
- 临时下载和解压目录。

示例：

```bash
mount -t tmpfs -o size=1G tmpfs /cache
```

特点：

- 有路径；
- 有目录结构；
- shell 和普通文件工具可直接操作；
- 可配置 mount option；
- 生命周期通常与挂载实例一致。

### 16.2 需要有名字的 POSIX 共享内存：`shm_open`

示例：

```c
int fd = shm_open("/demo", O_CREAT | O_RDWR, 0600);
```

适用：

- 无父子关系的两个进程；
- 双方约定共享内存名称；
- 需要重新打开共享对象；
- 需要 POSIX API。

特点：

```text
有名称
通常位于 /dev/shm
底层是 tmpfs/shmem 文件
```

### 16.3 父子进程共享缓冲区：共享匿名 mmap

示例：

```c
void *p = mmap(
    NULL,
    size,
    PROT_READ | PROT_WRITE,
    MAP_SHARED | MAP_ANONYMOUS,
    -1,
    0
);
```

适用：

- `fork()` 前创建；
- 父子进程共享；
- 不需要文件名；
- 生命周期简单。

特点：

- 没有用户可见路径；
- 通常依赖继承的 VMA；
- 底层由内部 shmem 对象支撑。

### 16.4 需要 fd 传递：`memfd_create`

示例：

```c
int fd = memfd_create("weights", MFD_ALLOW_SEALING);
```

适用：

- Unix socket 传递 fd；
- 图形、音视频共享缓冲区；
- 跨进程传递大块只读数据；
- 模型权重共享；
- 需要 sealing；
- 不希望暴露路径。

特点：

- 匿名文件；
- 有 fd；
- 支持 `mmap/read/write`；
- 可通过 `SCM_RIGHTS` 发送给其他进程；
- 所有引用消失后自动释放。

### 16.5 旧式 IPC：System V SHM

接口：

```c
shmget()
shmat()
shmdt()
shmctl()
```

适用：

- 遗留系统；
- 数据库或老软件；
- 已经使用 System V IPC key 的程序。

新程序通常更倾向：

```text
shm_open + mmap
```

或：

```text
memfd_create + mmap + SCM_RIGHTS
```

---

## 17. 常见误区

### 17.1 误区：tmpfs 就是 malloc

错误。

`malloc()` 主要给进程提供私有虚拟内存，通常最终对应匿名页。

tmpfs 文件则有：

```text
file
inode
address_space
page cache
文件偏移
文件权限
mmap 语义
```

二者不是一个抽象层。

---

### 17.2 误区：tmpfs 永远只用物理内存

错误。

更准确地说：

```text
tmpfs 页面当前可能在 RAM，也可能在 swap
```

除非：

- 系统没有 swap；
- 该 tmpfs 使用 `noswap`；
- cgroup 禁止 swap；
- 页面尚未被换出。

---

### 17.3 误区：tmpfs 的 `size=1G` 会立刻占用 1 GiB

错误。

`size=` 是容量上限，不是预分配。

实际内存按写入和缺页按需分配。

---

### 17.4 误区：tmpfs 不会触发 OOM

错误。

tmpfs 会消耗真实内存，并计入 memcg。

容器向 tmpfs 写入大量数据，完全可能触发 cgroup OOM。

---

### 17.5 误区：删除进程就一定释放 tmpfs 文件

不一定。

如果文件仍存在于挂载点：

```text
进程退出
    │
    ▼
文件还在 tmpfs 中
    │
    ▼
页面仍然占用容量
```

只有当：

- 文件被 unlink；
- 没有剩余 fd；
- 没有剩余 mmap；
- inode 引用消失；

相关对象才可以最终释放。

---

### 17.6 误区：unlink 后页面立即消失

也不一定。

例如：

```text
进程 A 打开文件
进程 B unlink 文件
```

如果进程 A 仍持有 fd 或 mmap：

```text
目录项消失
但 inode 和页面仍被引用
```

只有最后一个引用释放后，内核才销毁对象。

这和普通文件的 unlink 语义相同。

---

### 17.7 误区：`/dev/shm` 等于所有 shmem

错误。

`/dev/shm` 只是一个用户可见的 tmpfs 挂载点，主要服务 POSIX 共享内存等对象。

系统中还可能存在：

- 其他 tmpfs 挂载点；
- System V SHM；
- shared anonymous mmap；
- memfd；
- 内核内部 shmem 对象。

所以：

```text
/dev/shm 已用量
      ≠
系统总 Shmem
```

---

### 17.8 误区：tmpfs 一定比磁盘文件快

通常延迟更低，但不能绝对化。

影响因素包括：

- 普通文件是否已在 page cache；
- 是否发生 swap；
- cgroup 内存压力；
- NUMA 跨节点访问；
- THP；
- 是否频繁 page fault；
- 是否有大量 inode/dentry 操作；
- CPU copy 成本；
- 写入模式和同步方式。

如果普通 ext4 文件已完全命中 page cache，那么读取时同样不会立即访问磁盘。

tmpfs 的主要优势不是“魔法般零成本”，而是：

- 没有普通持久化后端；
- 不需要磁盘回写；
- 不经过 OverlayFS upperdir；
- 更适合临时和共享数据。

---

## 18. 动手实验

以下实验建议在 Linux 虚拟机中执行。

### 18.1 查看系统中的 tmpfs

```bash
findmnt -t tmpfs
```

或者：

```bash
mount | grep tmpfs
```

常见挂载点：

```text
/run
/dev/shm
/tmp
```

具体结果取决于发行版。

---

### 18.2 创建一个 tmpfs

```bash
sudo mkdir -p /mnt/demo-tmpfs

sudo mount \
  -t tmpfs \
  -o size=256M \
  tmpfs \
  /mnt/demo-tmpfs
```

查看：

```bash
findmnt /mnt/demo-tmpfs

df -h /mnt/demo-tmpfs
```

---

### 18.3 观察挂载时不会预分配全部容量

挂载前后分别执行：

```bash
free -h
```

即使设置：

```text
size=256M
```

系统也不会立刻减少 256 MiB 可用内存。

因为 tmpfs 是按需分配。

---

### 18.4 写入 100 MiB 并观察 Shmem

写入前：

```bash
grep -E '^Shmem:|^MemAvailable:' /proc/meminfo
```

写入：

```bash
dd \
  if=/dev/zero \
  of=/mnt/demo-tmpfs/data \
  bs=1M \
  count=100 \
  status=progress
```

再次查看：

```bash
grep -E '^Shmem:|^MemAvailable:' /proc/meminfo
```

通常会看到：

- `Shmem` 增长；
- `MemAvailable` 减少；
- tmpfs 已用容量增长。

查看文件系统：

```bash
df -h /mnt/demo-tmpfs
```

---

### 18.5 验证文件类型

```bash
stat -f /mnt/demo-tmpfs/data
```

或者：

```bash
findmnt -T /mnt/demo-tmpfs/data
```

可以确认目标文件位于 tmpfs。

---

### 18.6 删除文件并观察释放

```bash
rm /mnt/demo-tmpfs/data
```

然后查看：

```bash
grep '^Shmem:' /proc/meminfo

df -h /mnt/demo-tmpfs
```

如果没有残留 fd 或 mmap，相关页面会释放。

---

### 18.7 验证 unlink 后 fd 仍然有效

终端一：

```bash
echo hello > /mnt/demo-tmpfs/a.txt

exec 3<>/mnt/demo-tmpfs/a.txt

rm /mnt/demo-tmpfs/a.txt
```

此时目录中已经看不到文件：

```bash
ls -l /mnt/demo-tmpfs
```

但 fd 3 仍然引用原 inode。

查看：

```bash
readlink /proc/$$/fd/3
```

可能看到：

```text
/mnt/demo-tmpfs/a.txt (deleted)
```

只要 fd 未关闭，相关对象仍然存在。

关闭：

```bash
exec 3>&-
```

最后一个引用消失后，inode 和页面才可以释放。

---

### 18.8 观察 `/dev/shm`

查看：

```bash
findmnt /dev/shm

df -h /dev/shm
```

创建一个普通文件：

```bash
dd if=/dev/zero of=/dev/shm/demo bs=1M count=32
```

观察：

```bash
grep '^Shmem:' /proc/meminfo
```

删除：

```bash
rm /dev/shm/demo
```

---

### 18.9 观察 cgroup v2 中的 shmem

先确认：

```bash
stat -fc %T /sys/fs/cgroup
```

如果输出：

```text
cgroup2fs
```

说明使用 cgroup v2。

在容器或单独 cgroup 中写 tmpfs，然后观察：

```bash
cat /sys/fs/cgroup/<group>/memory.current

grep -E '^(file|shmem|anon|swap) ' \
  /sys/fs/cgroup/<group>/memory.stat
```

预期：

```text
shmem 增长
file 也可能增长
memory.current 增长
```

---

### 18.10 Docker 实验

运行：

```bash
docker run --rm -it \
  --memory=256m \
  --tmpfs /cache:size=200m \
  ubuntu:24.04 \
  bash
```

容器内：

```bash
df -h /cache

dd if=/dev/zero of=/cache/data bs=1M count=180
```

继续增加写入并观察：

- tmpfs 是否达到 size；
- 容器是否接近 memory limit；
- 宿主机 `docker stats` 变化；
- 容器是否 OOM。

该实验可以直观看到：

```text
tmpfs size
和
cgroup memory limit
是两个独立限制
```

---

## 19. 内核源码阅读路径

### 19.1 建议先理解的结构

开始阅读 `mm/shmem.c` 前，建议先理解：

```text
struct file
struct inode
struct address_space
struct vm_area_struct
struct page / struct folio
XArray
page fault
swap entry
memory cgroup
```

### 19.2 重点源码文件

```text
mm/shmem.c
include/linux/shmem_fs.h
mm/memfd.c
mm/mmap.c
mm/memory.c
mm/swap_state.c
mm/swapfile.c
fs/open.c
fs/read_write.c
```

### 19.3 推荐关注的函数或方向

不同内核版本函数名和实现可能变化，但可以重点搜索：

```text
shmem_file_setup
shmem_kernel_file_setup
shmem_get_folio
shmem_fault
shmem_mmap
shmem_write_begin
shmem_write_end
shmem_truncate_range
shmem_evict_inode
shmem_unuse
shmem_swapin_folio
shmem_swapout
```

`memfd` 方向：

```text
memfd_create
do_memfd_create
shmem_file_setup
```

### 19.4 创建路径阅读思路

从用户挂载 tmpfs 开始：

```text
mount()
  │
  ▼
VFS filesystem type
  │
  ▼
tmpfs/shmem super_block 初始化
  │
  ▼
创建根 inode
  │
  ▼
挂载到 namespace
```

从创建文件开始：

```text
open(O_CREAT)
  │
  ▼
VFS path lookup
  │
  ▼
目录 inode 操作
  │
  ▼
创建 shmem inode
  │
  ▼
建立 dentry
```

### 19.5 写路径阅读思路

```text
write()
  │
  ▼
vfs_write / new_sync_write
  │
  ▼
generic file write
  │
  ▼
查找或创建 folio
  │
  ▼
写入 page cache
```

### 19.6 缺页路径阅读思路

```text
CPU page fault
  │
  ▼
handle_mm_fault
  │
  ▼
file-backed fault
  │
  ▼
shmem fault handler
  │
  ▼
shmem_get_folio
  │
  ├── resident folio
  ├── swap entry
  └── allocate new folio
```

### 19.7 swap 路径阅读思路

```text
内存回收
  │
  ▼
选择 shmem folio
  │
  ▼
分配 swap slot
  │
  ▼
写入 swap
  │
  ▼
page cache/XArray 中记录 swap entry
  │
  ▼
释放物理 folio
```

再次访问：

```text
page fault
  │
  ▼
发现 swap entry
  │
  ▼
swap cache / swap in
  │
  ▼
恢复 folio
  │
  ▼
建立 PTE
```

---

## 20. 最终完整模型

把前面的内容统一起来：

```text
                           用户程序
                              │
       ┌──────────────────────┼────────────────────────┐
       │                      │                        │
 mount tmpfs              shm_open                memfd_create
       │                      │                        │
       ▼                      ▼                        ▼
 /cache、/run、/tmp      /dev/shm/name              匿名 fd
       │                      │                        │
       └──────────────────────┼────────────────────────┘
                              │
                              ▼
                          Linux VFS
                              │
                file / dentry / inode
                              │
                              ▼
                         shmem 实现
                        mm/shmem.c
                              │
                  inode->i_mapping
                              │
                              ▼
                            XArray
                              │
                  ┌───────────┴────────────┐
                  │                        │
                folio                  swap entry
                  │                        │
                  ▼                        ▼
              物理内存页               swap 设备
                  │
                  ▼
         通过页表映射给一个或多个进程
```

还有两个常见的隐藏入口：

```text
System V SHM ───────────────┐
                            ├──> 内核内部 shmem 对象
MAP_SHARED|MAP_ANONYMOUS ───┘
```

最终可以总结为：

```text
1. tmpfs 是一个用户可挂载的内存文件系统。

2. shmem 是 Linux 内核中支撑 tmpfs、共享内存、
   共享匿名映射和 memfd 的底层文件与内存管理机制。

3. tmpfs 文件不是简单的 malloc 内存。
   它拥有 inode、address_space、page cache、文件偏移、
   mmap、权限、swap 和 cgroup 记账能力。

4. tmpfs 的数据不一定始终位于物理 RAM。
   在允许 swap 时，页面可以被换出。

5. tmpfs 的 size 是文件系统容量上限，不是预分配内存。

6. tmpfs 页面会消耗真实内存，并计入 memory cgroup。
   容器大量写 tmpfs 完全可能触发 cgroup OOM。

7. /dev/shm 只是一个 tmpfs 挂载点，不等于系统中的全部 shmem。

8. 使用哪个接口取决于需求：
   - 需要路径和目录：tmpfs
   - 需要命名 POSIX 共享对象：shm_open
   - 需要父子进程共享：MAP_SHARED | MAP_ANONYMOUS
   - 需要匿名 fd 和跨进程传递：memfd_create
   - 遗留 IPC：System V SHM
```

---

## 建议的后续学习顺序

学完 tmpfs/shmem 后，可以继续按照下面顺序深入：

```text
1. 匿名内存与文件映射内存的区别
2. mmap、VMA 与 page fault
3. page cache、address_space 与 XArray
4. folio 与 page
5. 内存回收：LRU、active/inactive
6. swap cache 与 swap in/swap out
7. cgroup v2 memory controller
8. memfd、SCM_RIGHTS 与零拷贝 IPC
9. Kubernetes emptyDir、Secret 与 tmpfs
10. gVisor 中 tmpfs/shmem 的实现和宿主机内存记账
```
