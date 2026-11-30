---
title: 'Linux mmap：虚拟地址、VMA 与缺页处理'
description: 从 mmap 创建的虚拟地址范围出发，理解 VMA、缺页、文件和匿名内存后端，以及 COW、Swap 和 gVisor 如何接入这条路径。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux man-pages · mmap(2)'
    url: https://man7.org/linux/man-pages/man2/mmap.2.html
  - label: 'Linux Kernel · Memory Management Concepts'
    url: https://docs.kernel.org/6.12/admin-guide/mm/concepts.html
    revision: v6.12
  - label: 'Linux Kernel · Page Tables'
    url: https://docs.kernel.org/6.12/mm/page_tables.html
    revision: v6.12
  - label: 'gVisor · Architecture Guide'
    url: https://gvisor.dev/docs/architecture_guide/intro/
---

> 目标：从“`mmap` 是什么”开始，逐步建立一套完整的 Linux 内存映射模型，并把它和虚拟地址空间、VMA、页表、Page Fault、Page Cache、`fork`/COW、`malloc`、Swap、OOM、cgroup、ELF/`execve` 以及 gVisor 串起来。

Linux 内存管理阅读顺序：**mmap 与 VMA** → [页表与 PTE](../linux-page-tables/) → [Page Cache 与 cgroup OOM](../page-cache-and-cgroup-oom/) → [Swap 与内存回收](../linux-swap/)。

---

## 1. 先记住一句话

理解 `mmap` 最重要的一句话是：

> **`mmap` 的本质不是“把文件读进内存”，而是在进程的虚拟地址空间中建立一段“虚拟地址范围 → 某个后端对象”的映射关系。**

这个“后端对象”可能是：

- 普通文件；
- 匿名内存；
- 共享内存；
- 设备内存；
- 特殊内核对象。

真正的物理页面往往不会在 `mmap()` 系统调用返回时一次性全部准备好，而是在程序后续真正访问这些虚拟地址时，通过 **Page Fault（缺页异常）** 按需建立。

所以可以先记住这个公式：

```text
mmap
≈
创建一段虚拟地址范围
+
定义这段地址背后的来源与权限
```

而不是：

```text
mmap
≠
立即把整个文件复制到一块 RAM
```

---

## 2. 为什么需要 mmap

先从普通文件读取开始。

假设有一个文件：

```text
data.bin

offset 0 --------------------------------------> offset 1 MiB
```

传统方式：

```c
char buf[4096];

read(fd, buf, sizeof(buf));
```

简化后的数据路径可以理解成：

```text
File
 │
 ▼
Linux Kernel
 │
 │ 将数据复制到用户缓冲区
 ▼
buf[]
```

之后程序访问：

```c
buf[0];
buf[100];
```

这里的 `buf` 是一块普通用户态内存。

---

而 `mmap` 提供了另一种模型：

```c
char *p = mmap(
    NULL,
    1024 * 1024,
    PROT_READ,
    MAP_PRIVATE,
    fd,
    0
);
```

之后可以直接：

```c
printf("%c\n", p[0]);
printf("%c\n", p[4096]);
```

从程序视角看，文件好像变成了内存：

```text
Process Virtual Address Space

0x7f1000000000
        │
        │ mmap
        ▼
+---------------------------+
| file offset 0             |
|                           |
| file offset 4096          |
|                           |
| ...                       |
+---------------------------+
```

于是：

```text
p + 0
```

对应：

```text
file offset 0
```

而：

```text
p + 4096
```

对应：

```text
file offset 4096
```

这就是 **Memory Mapping，内存映射**。

---

## 3. 理解 mmap 之前：先建立虚拟内存模型

`mmap` 操作的是：

> **进程的虚拟地址空间。**

不是直接操作物理内存地址。

一个典型 64 位 Linux 进程的地址空间，可以先粗略理解成：

```text
低地址

+------------------------------+
| ELF / program text           |
| .text                        |
+------------------------------+
| data / bss                   |
+------------------------------+
| heap                         |
|       ↓                      |
+------------------------------+
|                              |
| mmap area                    |
|                              |
| shared libraries             |
| mapped files                 |
| anonymous mmap               |
|                              |
+------------------------------+
|       ↑                      |
| stack                        |
+------------------------------+

高地址
```

程序看到的地址，例如：

```text
0x7f83ab120000
```

通常是：

```text
Virtual Address
```

也就是虚拟地址。

CPU 真正访问物理内存时，需要进行地址翻译：

```text
Virtual Address
      │
      ▼
   MMU / TLB
      │
      ▼
  Page Table
      │
      ▼
Physical Address
```

因此：

```text
mmap
```

首先做的是：

```text
安排 Virtual Address Space
```

而不是：

```text
直接指定 Physical Address
```

---

## 4. mmap() 到底做了什么

POSIX/Linux 中最常见的接口：

```c
void *mmap(
    void *addr,
    size_t length,
    int prot,
    int flags,
    int fd,
    off_t offset
);
```

例如：

```c
void *p = mmap(
    NULL,
    1024 * 1024,
    PROT_READ,
    MAP_PRIVATE,
    fd,
    0
);
```

从概念上看，这个调用告诉内核：

> 请在当前进程的虚拟地址空间中找到一段长度为 1 MiB 的区域。
>
> 这段区域允许读取。
>
> 这段区域背后对应 `fd` 指向文件的 `offset=0` 开始的内容。
>
> 采用 `MAP_PRIVATE` 语义。

内核可能返回：

```text
0x7f5500000000
```

于是形成：

```text
Virtual Address Range
0x7f5500000000
~
0x7f5500100000

        │
        ▼

File
offset 0
~
offset 1 MiB
```

最关键的是：

> **此时通常只是“映射关系已经存在”，不意味着所有文件数据都已经读进 RAM。**

---

## 5. mmap() 的参数

### 5.1 `addr`

```c
mmap(NULL, ...)
```

表示：

> 让内核帮我选择合适的虚拟地址。

这是最常见的使用方式。

返回值可能是：

```text
0x7f4d9a000000
```

它是：

```text
Virtual Address
```

不是物理地址。

---

### 5.2 `length`

表示映射多大的地址范围。

例如：

```c
length = 1024 * 1024;
```

表示：

```text
1 MiB
```

虽然用户传入的长度不一定正好是页大小的整数倍，但内核在底层管理时会围绕 page 边界处理。

常见系统：

```text
PAGE_SIZE = 4096 bytes = 4 KiB
```

---

### 5.3 `prot`

描述访问权限。

常见值：

```c
PROT_READ
PROT_WRITE
PROT_EXEC
PROT_NONE
```

例如：

```c
PROT_READ | PROT_WRITE
```

表示：

```text
read  : yes
write : yes
exec  : no
```

这和 `/proc/<pid>/maps` 中看到的权限密切相关：

```text
r--
rw-
r-x
```

---

### 5.4 `flags`

最重要的几个：

```c
MAP_SHARED
MAP_PRIVATE
MAP_ANONYMOUS
MAP_FIXED
```

其中初学阶段最关键的是：

```text
MAP_SHARED
MAP_PRIVATE
MAP_ANONYMOUS
```

---

### 5.5 `fd`

如果是 file-backed mapping：

```text
fd
```

指定映射哪个已经打开的文件。

例如：

```c
int fd = open("data.bin", O_RDONLY);
```

随后：

```c
mmap(..., fd, ...);
```

---

### 5.6 `offset`

表示从文件哪个偏移开始建立映射。

例如：

```c
mmap(
    NULL,
    4096,
    PROT_READ,
    MAP_PRIVATE,
    fd,
    8192
);
```

意味着：

```text
mapping start + 0
        ↓
file offset 8192
```

以及：

```text
mapping start + 100
        ↓
file offset 8292
```

文件 offset 通常需要满足页大小对齐要求。

---

## 6. VMA：mmap 在内核中首先建立的东西

Linux 中描述一段虚拟地址区域的重要概念是：

```text
VMA
Virtual Memory Area
```

传统源码中核心结构叫：

```c
struct vm_area_struct
```

可以粗略理解成：

> 一段连续虚拟地址范围，并且这段范围拥有相同或相近的内存语义。

例如：

```text
0x400000 - 0x480000
r-x
/program

0x600000 - 0x620000
rw-
/program

0x7f100000 - 0x7f200000
r--
data.bin

0x7f300000 - 0x7f400000
rw-
anonymous

0x7fff0000 - 0x80000000
rw-
[stack]
```

可以把一个进程的内存空间想成：

```text
task_struct
     │
     ▼
 mm_struct
     │
     ├── VMA A
     ├── VMA B
     ├── VMA C
     └── VMA D
```

现代 Linux 内核使用 **Maple Tree** 等结构来高效组织 VMA，但概念模型仍然是：

```text
一个进程
   │
   ▼
一套虚拟地址空间
   │
   ▼
由很多 VMA 组成
```

---

### 6.1 VMA 与 Page Table 不是一回事

这是理解 mmap 非常关键的一点。

#### VMA 描述

```text
这段虚拟地址是否合法？
允许读还是写？
是匿名内存还是文件映射？
对应哪个文件？
offset 是什么？
是 shared 还是 private？
```

---

#### Page Table 描述

```text
某个 virtual page
        ↓
当前映射到了哪个 physical page
```

因此完全可能：

```text
VMA 已经存在
```

但是：

```text
PTE 还没有
```

例如：

```c
mmap(NULL, 1UL << 30, ...); // 1 GiB
```

可能得到：

```text
VMA:
+------------------------------------------+
|                 1 GiB                    |
+------------------------------------------+
```

但几乎没有物理页。

等真正访问后，页表项才逐渐出现。

---

## 7. mmap 不等于马上分配物理内存

例如：

```c
void *p = mmap(
    NULL,
    1024UL * 1024 * 1024,
    PROT_READ | PROT_WRITE,
    MAP_PRIVATE | MAP_ANONYMOUS,
    -1,
    0
);
```

这表示创建：

```text
1 GiB virtual mapping
```

但通常不等于：

```text
马上消耗 1 GiB RAM
```

开始时可能只是：

```text
VMA: 有

Page Table:
只有少量必要结构

Physical Pages:
大部分没有
```

当你执行：

```c
((char *)p)[0] = 1;
```

才真正访问第一个 page。

继续：

```c
((char *)p)[4096] = 1;
```

又访问下一页。

这时才可能逐页发生：

```text
Page Fault
   ↓
Allocate Page
   ↓
Install PTE
```

所以：

```text
Virtual Memory
≠
Physical Memory
```

---

## 8. Page Fault：真正让页面落地的关键机制

假设：

```c
char x = p[0];
```

CPU 想访问：

```text
VA = 0x7f1000000000
```

首先通过 MMU/TLB/Page Table 做地址翻译。

如果当前没有可用映射：

```text
PTE missing / not present / permission fault
```

CPU 无法直接完成这次访问，于是触发：

```text
Page Fault
```

简化流程：

```text
CPU
 │
 │ access virtual address
 ▼
MMU
 │
 │ cannot complete translation
 ▼
Page Fault
 │
 ▼
Linux Kernel
 │
 ▼
find VMA
 │
 ├── no valid VMA
 │      ↓
 │   SIGSEGV
 │
 └── valid VMA
        │
        ▼
   resolve fault
        │
        ├── anonymous page
        ├── file-backed page
        ├── COW
        └── permission handling
        │
        ▼
   install/update PTE
        │
        ▼
return to user mode
        │
        ▼
retry instruction
```

从应用程序角度：

```text
p[0]
```

就是一次普通内存访问。

Page Fault 的处理通常对应用代码是透明的。

---

## 9. 匿名 mmap：没有文件也能 mmap

最常见形式：

```c
void *p = mmap(
    NULL,
    size,
    PROT_READ | PROT_WRITE,
    MAP_PRIVATE | MAP_ANONYMOUS,
    -1,
    0
);
```

这里：

```text
fd = -1
```

因为：

```text
没有普通文件 backing
```

这类映射叫：

```text
anonymous mapping
```

模型：

```text
Virtual Address Range
        │
        ▼
Anonymous Memory
        │
        ▼
Physical Pages
```

常见用途包括：

- 用户态内存分配器向内核申请大块地址空间；
- 线程栈；
- JIT 内存；
- 运行时管理的 arena；
- 共享匿名内存；
- 各类 runtime 的内存池。

---

### 9.1 第一次读取匿名页时一定马上分配独立 page 吗？

在真实 Linux 中，匿名内存第一次读取时可能通过共享 zero page 等优化完成。

真正发生写入时，才通常需要专属的匿名物理页。

因此不要把所有细节机械地简化成：

```text
第一次 read
一定 allocate one physical page
```

更加稳妥的理解是：

> **第一次实际访问会触发 fault 处理，内核根据访问类型和映射语义决定如何提供页面。**

---

## 10. 文件 mmap：文件如何变成“像内存一样访问”

例如：

```c
int fd = open("hello.txt", O_RDONLY);

char *p = mmap(
    NULL,
    4096,
    PROT_READ,
    MAP_PRIVATE,
    fd,
    0
);
```

内核首先建立：

```text
Process VA
0x7f100000
     │
     ▼
file: hello.txt
offset: 0
```

这时候文件数据可能还没进入 RAM。

然后程序执行：

```c
printf("%c\n", p[0]);
```

第一次真正访问时：

```text
CPU
 │
 ▼
Page Fault
 │
 ▼
Kernel
 │
 ▼
find corresponding VMA
 │
 ▼
VMA is file-backed
 │
 ▼
find file / inode
 │
 ▼
locate corresponding file page
 │
 ▼
Page Cache
```

于是 mmap 开始和 Page Cache 联系起来。

---

## 11. mmap 与 Page Cache

对于普通文件系统上的普通文件，file-backed mmap 通常和：

```text
Page Cache
```

紧密结合。

可以先建立这个模型：

```text
Process Virtual Address
         │
         ▼
        PTE
         │
         ▼
Physical Page
         ▲
         │
     Page Cache
         ▲
         │
       inode
         ▲
         │
        file
```

如果需要的文件页已经在 Page Cache：

```text
Page Cache Hit
```

内核可能只需要：

```text
把现有 page 映射进当前进程页表
```

如果不在：

```text
Page Cache Miss
```

则可能：

```text
Storage
   │
   ▼
Page Cache
   │
   ▼
PTE
   │
   ▼
Process
```

---

### 11.1 为什么多个进程可以共享同一份文件页面

例如三个进程都映射：

```text
libc.so
```

它们的虚拟地址可以不同，但底层可以大量共享同一批 page cache pages：

```text
Process A VA ──────┐
                   │
Process B VA ──────┼──> Page Cache Page
                   │
Process C VA ──────┘
```

这对于：

- ELF 文件；
- 动态链接库；
- 大量共享只读文件；

非常节省内存。

---

## 12. read() 和 mmap() 的区别

普通 `read()`：

```c
read(fd, buf, 4096);
```

简化模型：

```text
Storage
   │
   ▼
Page Cache
   │
   │ copy to user buffer
   ▼
User Buffer
```

而 file-backed `mmap()`：

```text
Storage
   │
   ▼
Page Cache
   │
   │ map page into address space
   ▼
Process VA
```

因此可以粗略理解：

```text
read()
=
Page Cache
→
copy into userspace buffer
```

而：

```text
mmap()
=
Page Cache Page
→
directly exposed through virtual mapping
```

---

### 12.1 mmap 是否一定更快？

不是。

`mmap` 也有自己的成本：

- Page Fault；
- VMA 管理；
- 页表项；
- TLB 压力；
- 随机 fault 延迟；
- `munmap` / `mprotect` 带来的页表修改；
- 大量小映射的管理成本。

而 Linux 的 `read()` / `pread()` 路径经过几十年的优化：

- readahead；
- Page Cache；
- I/O 聚合；
- 高效 copy；
- 异步 I/O 等。

因此：

> **`mmap` 是另一种访问模型，而不是“天然比 `read()` 高级或更快”。**

---

## 13. MAP_SHARED：共享映射

例如：

```c
char *p = mmap(
    NULL,
    size,
    PROT_READ | PROT_WRITE,
    MAP_SHARED,
    fd,
    0
);
```

两个进程都映射同一个文件同一部分：

```text
Process A
   │
   ▼
Page Cache Page
   ▲
   │
Process B
```

它们可以最终看到同一底层文件 page。

如果 A：

```c
p[0] = 'X';
```

那么 B 可能很快就能看到这个变化。

对于文件映射，页面会变成：

```text
dirty
```

以后可能被内核 writeback 到存储设备。

---

### 13.1 MAP_SHARED 写入文件的模型

原文件：

```text
hello
```

映射后：

```text
File
 │
 ▼
Page Cache
 │
 ▼
Process Mapping
```

程序：

```c
p[0] = 'H';
```

可能变成：

```text
Page Cache:
Hello
```

页面：

```text
clean
 ↓
dirty
```

之后：

```text
dirty page
   │
   ▼
writeback
   │
   ▼
filesystem / storage
```

最后文件内容可能变成：

```text
Hello
```

---

## 14. MAP_PRIVATE 与 Copy-on-Write

例如：

```c
char *p = mmap(
    NULL,
    size,
    PROT_READ | PROT_WRITE,
    MAP_PRIVATE,
    fd,
    0
);
```

这里有个非常重要的语义：

> **对映射区域的修改不会直接写回原文件。**

最开始读取时，可以共享文件 page：

```text
Process
   │
   ▼
File Page Cache
```

当程序真正写：

```c
p[0] = 'X';
```

由于映射是：

```text
MAP_PRIVATE
```

不能直接把文件 page 修改成当前进程的私有内容。

因此会走：

```text
Copy-on-Write
```

简称：

```text
COW
```

模型：

```text
Original File Page
       │
       │ copy
       ▼
Private Anonymous Page
```

随后：

```text
Process VA
    │
    ▼
Private Page
```

文件仍然保持：

```text
hello
```

进程看到：

```text
Xello
```

---

## 15. fork() 为什么也和 COW 密切相关

`fork()` 创建子进程时，如果立即复制父进程所有物理内存，会非常昂贵。

更常见的策略是：

```text
Parent
   │
   ▼
Shared Physical Page
   ▲
   │
Child
```

父子暂时共享。

当 Child 或 Parent 某一方写时：

```text
write access
   │
   ▼
COW Fault
   │
   ▼
allocate/copy private page
```

例如：

```text
Before write:

Parent ─┐
        ├──> Page A
Child  ─┘
```

Child 写：

```text
After write:

Parent ─────> Page A
Child  ─────> Page B
```

所以：

```text
MAP_PRIVATE
```

和：

```text
fork()
```

背后都大量依赖：

```text
Page Fault
+
Copy-on-Write
```

---

## 16. 匿名共享映射与进程间通信

匿名映射也可以使用：

```c
MAP_SHARED | MAP_ANONYMOUS
```

例如：

```c
void *p = mmap(
    NULL,
    4096,
    PROT_READ | PROT_WRITE,
    MAP_SHARED | MAP_ANONYMOUS,
    -1,
    0
);
```

随后：

```c
fork();
```

父子进程可以共享这块底层内存：

```text
Parent VA ─────┐
               ▼
        Shared Physical Page
               ▲
Child VA ──────┘
```

Parent：

```c
((int *)p)[0] = 123;
```

Child 可以读到：

```text
123
```

所以 `mmap` 也是实现 IPC 共享内存的一种重要手段。

---

### 16.1 两个进程必须用相同虚拟地址吗？

不需要。

例如：

```text
Process A:
VA 0x7f100000
      │
      ▼

   Physical Page

      ▲
      │
Process B:
VA 0x7fa00000
```

两个 virtual address 完全不同，但：

```text
PTE
```

最终可以指向同一个：

```text
Physical Page
```

所以共享内存的本质是：

> **多个地址空间映射到同一个底层内存对象。**

不是：

> 两个进程必须看到相同的虚拟地址数字。

---

## 17. mmap 与 VFS

对于 file-backed mapping：

```c
mmap(fd, ...)
```

`fd` 背后首先是：

```text
fd
 │
 ▼
struct file
 │
 ▼
dentry
 │
 ▼
inode
 │
 ▼
filesystem
```

而文件页面又和 Page Cache 联系起来。

因此完整模型可以画成：

```text
Process
  │
  │ fd
  ▼
struct file
  │
  ▼
dentry
  │
  ▼
inode
  │
  ├───────────────┐
  │               │
  ▼               ▼
filesystem     Page Cache
                    ▲
                    │
                  mmap
                    │
                    ▼
                  VMA
                    │
                    ▼
                   PTE
                    │
                    ▼
              Process VA
```

所以这些概念其实是一条链：

```text
VFS
→
file / inode
→
Page Cache
→
mmap
→
VMA
→
Page Fault
→
PTE
```

---

## 18. execve、ELF、动态库为什么离不开映射

执行：

```c
execve(...)
```

之后，进程原本的用户态地址空间会被新的程序映像替换。

新的地址空间中通常会出现：

```text
program text
program data
shared libraries
dynamic linker
heap
stack
```

其中很多区域本质上都是：

```text
file-backed VMAs
```

例如：

```bash
cat /proc/self/maps
```

可能看到：

```text
55ab... r--p /usr/bin/cat
55ab... r-xp /usr/bin/cat
55ab... rw-p /usr/bin/cat

7f1a... r--p libc.so.6
7f1a... r-xp libc.so.6
7f1a... rw-p libc.so.6
```

这体现的是：

```text
ELF segment
   ↓
Virtual Memory Mapping
```

---

### 18.1 为什么启动程序时不把整个 ELF 一次性读进 RAM

因为 Linux 可以使用：

```text
Demand Paging
```

也就是：

> 用到哪一页，再真正准备哪一页。

例如一个程序 ELF 文件很大，但实际只执行其中一部分：

```text
execve
  │
  ▼
build VMAs
  │
  ▼
start executing
  │
  ▼
touch code page
  │
  ▼
page fault
  │
  ▼
load/map needed file page
```

因此：

```text
execve
ELF
mmap-like VM model
Page Fault
Page Cache
```

彼此密切相关。

---

## 19. malloc、brk 和 mmap 的关系

`malloc()` 不是 Linux 系统调用。

它通常是：

```text
userspace allocator API
```

例如 glibc 的 allocator 自己维护：

- arena；
- chunk；
- bins；
- free list；
- metadata。

但 allocator 最终需要向内核要虚拟地址空间。

常见来源：

```text
brk()
mmap()
```

可以理解成：

```text
Application
    │
    ▼
 malloc()
    │
    ├── allocator existing memory
    │
    ├── brk()
    │
    └── mmap()
          │
          ▼
      Linux VM
```

---

### 19.1 brk 是什么

传统进程 heap 可以粗略画成：

```text
data
bss
heap
 ↓↓↓↓↓↓↓↓↓
+------------------+
|                  |
+------------------+
                   ↑
             program break
```

`brk()` / `sbrk()` 的经典思路是调整：

```text
program break
```

从而扩展或收缩 heap 范围。

---

### 19.2 mmap 与 brk 的区别

`brk`：

```text
通常围绕传统 heap 尾部增长
```

`mmap`：

```text
可以在地址空间中建立独立 mapping
```

例如：

```text
heap

----------------------

anonymous mapping A

----------------------

file mapping B

----------------------

shared library
```

现代 allocator 往往综合使用多种机制。

不要机械记成：

```text
小对象一定 brk
大对象一定 mmap
```

实际阈值和策略会随着 allocator、运行环境和历史行为变化。

---

## 20. munmap、mprotect、msync、madvise

理解 `mmap` 时，这几个系统调用也非常重要。

---

### 20.1 `munmap()`

```c
munmap(addr, length);
```

表示：

> 删除这段虚拟地址映射。

内核需要处理：

```text
VMA
Page Table
page references
```

之后再次访问这段地址：

```c
p[0]
```

可能：

```text
Page Fault
  ↓
no valid VMA
  ↓
SIGSEGV
```

---

### 20.2 `mprotect()`

修改一段 mapping 的访问权限。

例如：

```text
rw-
```

改成：

```text
r-x
```

这在 JIT 中很常见：

```text
Stage 1:
rw-
generate machine code

      ↓

mprotect

      ↓

Stage 2:
r-x
execute code
```

这也和安全原则：

```text
W^X
```

密切相关。

即尽量避免页面同时：

```text
Writable
+
Executable
```

---

### 20.3 `msync()`

对 file-backed `MAP_SHARED` 映射，程序写入后，数据通常首先存在于：

```text
dirty page cache
```

而不是保证立即落盘。

`msync()` 可以请求同步某段 mapping：

```c
msync(addr, length, MS_SYNC);
```

简化模型：

```text
Process
   │
   ▼
Dirty Page Cache
   │
   ▼
msync
   │
   ▼
Filesystem
   │
   ▼
Storage
```

但如果讨论“断电后是否一定持久化”，还要继续考虑：

- 文件系统日志语义；
- block layer；
- 设备缓存；
- `fsync()`；
- DAX / PMEM 等。

---

### 20.4 `madvise()`

`madvise()` 可以向内核提供内存访问模式提示。

例如概念上：

```text
我会顺序访问
我会随机访问
这段暂时不用
这段可以丢弃
```

常见标志包括：

```c
MADV_SEQUENTIAL
MADV_RANDOM
MADV_DONTNEED
MADV_WILLNEED
```

它并不是“强制内核必须这样做”，更多是：

```text
memory management hint
```

在数据库、runtime、大型文件处理程序中非常常见。

---

## 21. Page Fault 不等于磁盘 I/O

这是非常重要的误区。

Page Fault 只表示：

> **CPU 当前的内存翻译或权限状态无法直接完成这次访问，需要进入内核处理。**

它不意味着一定访问磁盘。

例如：

---

### 21.1 匿名内存第一次写

```text
Page Fault
   ↓
allocate anonymous page
```

不一定需要磁盘。

---

### 21.2 文件 page 已经在 Page Cache

```text
Page Fault
   ↓
install PTE for existing cached page
```

也没有磁盘 I/O。

---

### 21.3 COW

```text
write fault
   ↓
copy page
```

通常也是纯内存操作。

---

### 21.4 文件 page 不在内存

这时才可能：

```text
Page Fault
   ↓
storage I/O
   ↓
load page
```

所以：

```text
Page Fault
≠
Disk Fault
```

---

## 22. Minor Fault 与 Major Fault

Linux 中经常看到：

```text
minor page fault
major page fault
```

可以先粗略理解成：

---

### 22.1 Minor Fault

内核可以完成 fault 处理，不需要等待真正的存储设备 I/O。

例如：

- 某些匿名页建立；
- COW；
- page 已经在 Page Cache；
- 页表关系还没建立。

---

### 22.2 Major Fault

处理 fault 时需要等待：

```text
storage I/O
```

例如：

```text
file page not resident
  ↓
read from storage
```

Major Fault 通常延迟明显更高。

---

## 23. 为什么有时是 SIGSEGV，有时是 SIGBUS

### 23.1 SIGSEGV

典型情况：

```text
Virtual Address
   │
   ▼
没有合法 VMA
```

或者权限不允许。

例如：

```c
char *p = mmap(...);

munmap(p, 4096);

p[0] = 1;
```

可能：

```text
SIGSEGV
```

---

### 23.2 SIGBUS

一个经典 mmap 场景：

```text
Process A:
mmap a 1 MiB file
```

另一个进程：

```c
truncate(file, 0);
```

A 仍然访问原映射中超出新文件大小的部分：

```text
address falls inside mapping
but backing file object can no longer provide valid page
```

这类情况可能收到：

```text
SIGBUS
```

因此可以粗略区分：

```text
SIGSEGV
→ 地址/权限本身不成立

SIGBUS
→ 地址空间关系可能存在，但底层 backing 无法正确提供所需数据
```

实际信号语义还有更多细节，但这个模型足够作为入门。

---

## 24. VSZ、RSS、PSS 与 mmap

假设：

```c
mmap 10 GiB
```

但只访问：

```text
100 MiB
```

那么可能看到：

```text
VSZ 很大
RSS 远小于 VSZ
```

---

### 24.1 VSZ

```text
Virtual Memory Size
```

表示进程整个虚拟地址空间中被映射的范围规模。

匿名 mmap 一个很大的 region：

```text
VSZ
```

会明显上升。

---

### 24.2 RSS

```text
Resident Set Size
```

表示当前真正驻留在 RAM 中的物理页面规模。

因此：

```text
mmap 10 GiB
```

不代表：

```text
RSS += 10 GiB
```

只有真正 fault in / resident 的页面才主要体现在 RSS 中。

---

### 24.3 PSS

```text
Proportional Set Size
```

用于更合理地分摊共享页面。

例如某个 100 MiB 共享库页面被两个进程共享：

```text
每个进程 PSS
大约分摊 50 MiB
```

这比单独看 RSS 更适合分析共享映射的真实物理内存成本。

---

## 25. mmap、内存回收、Swap 与 OOM

这部分把 mmap 和前面的 Page Cache / Swap / OOM 串起来。

---

### 25.1 File-backed clean page

例如：

```text
mmap libc.so
```

如果对应 page cache page 是：

```text
clean
```

内存压力下，Linux 很容易把它：

```text
reclaim / discard
```

因为源数据仍然在文件系统中。

以后需要时：

```text
重新读取
```

即可。

---

### 25.2 File-backed dirty page

如果：

```text
MAP_SHARED
```

进行了修改：

```text
dirty file page
```

内核不能直接丢掉。

通常需要：

```text
writeback
   ↓
become clean
   ↓
reclaim
```

---

### 25.3 Anonymous page

例如：

```text
heap
stack
anonymous mmap
private COW page
```

这些页面没有普通文件可以重新读取。

如果要把它们从 RAM 中移走，常见方式是：

```text
swap out
```

如果：

- 没有 swap；
- swap 不够；
- reclaim 效率很低；
- 内存继续增长；

最终可能：

```text
OOM
```

---

### 25.4 完整模型

```text
                  Physical Memory
                       │
        ┌──────────────┴──────────────┐
        │                             │
        ▼                             ▼
 Anonymous Pages               File-backed Pages
        │                             │
        │                      ┌──────┴──────┐
        │                      │             │
        ▼                      ▼             ▼
  memory pressure            clean         dirty
        │                      │             │
        ▼                      ▼             ▼
      swap                 discard       writeback
        │                      │             │
        │                      └──────┬──────┘
        │                             │
        ▼                             ▼
insufficient reclaim             reclaim
        │
        ▼
       OOM
```

---

## 26. cgroup 下的 mmap

假设容器：

```text
memory.max = 1 GiB
```

程序执行：

```c
mmap(... 10 GiB ...);
```

这个调用可能仍然成功，因为：

```text
10 GiB virtual mapping
```

不等于：

```text
立即消耗 10 GiB physical memory
```

但是如果程序开始：

```c
for (size_t i = 0; i < size; i += 4096) {
    p[i] = 1;
}
```

就会不断 fault in 匿名页面。

于是：

```text
memory.current
```

不断增加。

达到 cgroup 限制后，可能经历：

```text
memory pressure
   ↓
reclaim
   ↓
swap if available/configured
   ↓
memcg OOM
```

所以容器中看到：

```text
VSZ = 20 GiB
```

不能直接推出：

```text
这个容器实际占用了 20 GiB RAM
```

---

## 27. 页表、MMU、TLB 与 mmap

CPU 每次内存访问都要把：

```text
Virtual Address
```

翻译成：

```text
Physical Address
```

如果每次都遍历多级页表，会太慢。

所以 CPU 有：

```text
TLB
Translation Lookaside Buffer
```

缓存：

```text
Virtual Page
    ↓
Physical Page
```

完整路径：

```text
CPU Virtual Address
        │
        ▼
       TLB
        │
   ┌────┴────┐
   │         │
  HIT      MISS
   │         │
   ▼         ▼
physical   page-table walk
address        │
               ▼
              PTE
               │
       ┌───────┴────────┐
       │                │
    usable          not usable
       │                │
       ▼                ▼
physical addr      Page Fault
```

因此 mmap 的性能和：

- page size；
- working set；
- TLB capacity；
- VMA 数量；
- page table 规模；

都有关系。

---

## 28. Huge Page 与 mmap

普通页常见：

```text
4 KiB
```

如果映射：

```text
1 GiB
```

那么理论上涉及：

```text
1 GiB / 4 KiB
=
262144 pages
```

页太多会增加：

- PTE 数量；
- TLB 压力；
- page fault 次数；
- 页表内存开销。

Linux 提供：

```text
HugeTLB
Transparent Huge Pages
```

例如：

```text
2 MiB page
```

相同 1 GiB 内存：

```text
1 GiB / 2 MiB
=
512 pages
```

所以 huge page 可以显著减少某些场景的地址翻译开销。

匿名 mmap 是 THP 常见的适用对象之一。

---

## 29. Linux 内核中的 mmap 大致源码路径

不同 Linux 版本的具体函数名字、组织方式可能有变化，但概念主线非常稳定。

---

### 29.1 建立 mapping 阶段

用户态：

```c
mmap(...)
```

进入：

```text
syscall entry
   │
   ▼
mmap syscall implementation
   │
   ▼
vm_mmap / do_mmap 等核心逻辑
   │
   ▼
find suitable virtual range
   │
   ▼
create / merge / adjust VMA
```

这个阶段重点是：

```text
Virtual Address Space
VMA
permissions
flags
backing object
```

---

### 29.2 第一次真正访问阶段

用户：

```c
x = p[0];
```

CPU：

```text
translation cannot complete
```

进入：

```text
architecture page fault entry
   │
   ▼
find VMA
   │
   ▼
handle_mm_fault()
   │
   ├── anonymous fault
   ├── file fault
   ├── COW fault
   └── other fault paths
   │
   ▼
install/update page table
```

因此一定要把两个阶段分开：

```text
mmap()
   ↓
建立虚拟映射规则
```

和：

```text
Page Fault
   ↓
让具体 page 真正可访问
```

---

### 29.3 一个简化伪代码

可以把 `mmap()` 想象成：

```c
void *mmap_like(...) {
    addr = find_virtual_range();

    create_vma(
        addr,
        addr + length,
        permissions,
        flags,
        backing_object
    );

    return addr;
}
```

而 fault：

```c
void page_fault_like(unsigned long addr) {
    vma = find_vma(addr);

    if (!vma)
        send_sigsegv();

    page = resolve_backing_page(vma, addr);

    install_pte(addr, page);

    retry_instruction();
}
```

真实内核远比这复杂，但这两段伪代码很好地表达了核心思想。

---

## 30. gVisor 中为什么必须实现 mmap

gVisor 的 sandbox 应用认为自己运行在一个 Linux 环境中。

应用可能调用：

```c
mmap()
munmap()
mprotect()
brk()
```

gVisor 必须提供与 Linux 足够兼容的内存语义。

---

### 30.1 普通 Linux

```text
Application
    │
    │ mmap syscall
    ▼
Linux Kernel
    │
    ▼
Linux VM subsystem
    │
    ├── VMA
    ├── page tables
    ├── page faults
    ├── anonymous memory
    └── file-backed mappings
```

---

### 30.2 gVisor

简化模型：

```text
Sandbox Application
        │
        │ mmap
        ▼
      Sentry
        │
        ▼
gVisor Memory Manager
        │
        ├── guest virtual mappings
        ├── permissions
        ├── anonymous mappings
        ├── file-backed mappings
        └── COW/shared semantics
```

但是 Sentry 自己又是宿主 Linux 上的用户态程序。

因此最终还会依赖：

```text
Host Linux
```

提供真正的进程虚拟内存与物理资源。

可以理解成双层模型：

```text
Sandbox Application
        │
        │ guest virtual address
        ▼
gVisor Memory Manager
        │
        │ guest mapping semantics
        ▼
gVisor backing memory
        │
        ▼
Host Linux virtual memory
        │
        ▼
Physical Memory
```

---

### 30.3 为什么这对学习 gVisor 很重要

当你在 gVisor 源码里看到：

- MemoryManager；
- mapping；
- address space；
- fault；
- file-backed memory；
- COW；
- permissions；
- `mmap` syscall implementation；

不要只把它理解成“实现一个 syscall”。

它其实是在实现：

> **sandbox 进程眼中的 Linux 虚拟内存世界。**

这也是 gVisor 与普通 runc 容器的巨大区别之一。

普通 runc 容器里的应用：

```text
mmap
  ↓
host Linux kernel VM
```

而 gVisor：

```text
sandbox app mmap
      ↓
gVisor Sentry
      ↓
gVisor VM semantics
      ↓
host Linux resources
```

---

## 31. 三个推荐实验

真正理解 mmap，最好自己做实验。

---

### 31.1 实验一：1 GiB anonymous mmap

代码：

```c
#include <stdio.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <unistd.h>

int main(void) {
    size_t size = 1024UL * 1024 * 1024;

    char *p = mmap(
        NULL,
        size,
        PROT_READ | PROT_WRITE,
        MAP_PRIVATE | MAP_ANONYMOUS,
        -1,
        0
    );

    if (p == MAP_FAILED) {
        perror("mmap");
        return 1;
    }

    printf("pid  = %d\n", getpid());
    printf("addr = %p\n", p);

    puts("after mmap, press Enter");
    getchar();

    p[0] = 1;

    puts("after touching one page, press Enter");
    getchar();

    for (size_t i = 0; i < size; i += 4096) {
        p[i] = 1;
    }

    puts("after touching all pages, press Enter");
    getchar();

    munmap(p, size);
    return 0;
}
```

编译：

```bash
gcc -O0 -g mmap-anon.c -o mmap-anon
./mmap-anon
```

另一个终端：

```bash
cat /proc/<PID>/maps
grep -E 'VmSize|VmRSS' /proc/<PID>/status
```

观察：

#### 刚 mmap

```text
VmSize 明显增加
VmRSS 增长有限
```

#### touch 一页

```text
VmRSS 只增加少量
```

#### touch 全部页面

```text
VmRSS 大幅增加
```

这个实验可以直接证明：

```text
mmap virtual size
≠
physical resident size
```

---

### 31.2 实验二：MAP_SHARED 修改文件

先创建一个 page 大小的文件：

```bash
python3 - <<'PY'
with open("hello.txt", "wb") as f:
    f.write(b"hello\n")
    f.truncate(4096)
PY
```

程序：

```c
#include <fcntl.h>
#include <stdio.h>
#include <sys/mman.h>
#include <unistd.h>

int main(void) {
    int fd = open("hello.txt", O_RDWR);
    if (fd < 0) {
        perror("open");
        return 1;
    }

    char *p = mmap(
        NULL,
        4096,
        PROT_READ | PROT_WRITE,
        MAP_SHARED,
        fd,
        0
    );

    if (p == MAP_FAILED) {
        perror("mmap");
        return 1;
    }

    printf("before: %c\n", p[0]);

    p[0] = 'H';

    if (msync(p, 4096, MS_SYNC) != 0) {
        perror("msync");
    }

    munmap(p, 4096);
    close(fd);
    return 0;
}
```

运行后：

```bash
head -c 6 hello.txt
```

应该看到：

```text
Hello
```

---

### 31.3 实验三：MAP_PRIVATE 验证 COW

把上一个程序中的：

```c
MAP_SHARED
```

改成：

```c
MAP_PRIVATE
```

然后：

```c
p[0] = 'X';
```

在进程自己的 mapping 中：

```text
p[0] == 'X'
```

但文件仍然：

```text
Hello
```

这就是 `MAP_PRIVATE` 的 COW 语义。

---

## 32. 常用排查工具

---

### 32.1 `/proc/<pid>/maps`

查看一个进程有哪些 VMA：

```bash
cat /proc/<pid>/maps
```

可能看到：

```text
55c72b582000-55c72b5b1000 r--p /usr/bin/bash
55c72b5b1000-55c72b672000 r-xp /usr/bin/bash
7f5321000000-7f5321100000 rw-p 00000000 00:00 0
7f5325000000-7f5325200000 r--p libc.so.6
7f5325200000-7f5325380000 r-xp libc.so.6
7ffd13200000-7ffd13221000 rw-p [stack]
```

权限：

```text
r = read
w = write
x = execute
```

最后一位：

```text
p = private
s = shared
```

---

### 32.2 `/proc/<pid>/smaps`

更详细：

```bash
cat /proc/<pid>/smaps
```

可以看到每个 mapping 的：

- Size；
- RSS；
- PSS；
- Shared_Clean；
- Shared_Dirty；
- Private_Clean；
- Private_Dirty；
- Anonymous；
- Swap；
- THP 等信息。

这是分析 mmap、Page Cache、COW、Swap 非常有价值的工具。

---

### 32.3 `/proc/<pid>/status`

快速看：

```bash
grep -E 'VmSize|VmRSS|VmSwap' /proc/<pid>/status
```

---

### 32.4 `pmap`

```bash
pmap -x <pid>
```

方便查看 mapping 的：

- 地址；
- 大小；
- RSS；
- dirty；
- backing file。

---

### 32.5 `strace`

观察系统调用：

```bash
strace -e trace=mmap,munmap,mprotect,brk ./program
```

你会发现很多程序即使自己没有直接写 `mmap()`，运行时仍会产生大量：

```text
mmap
mprotect
munmap
brk
```

因为：

- dynamic linker；
- libc；
- allocator；
- thread runtime；

都在使用它们。

---

### 32.6 `perf stat`

可以观察 page fault：

```bash
perf stat -e page-faults,minor-faults,major-faults ./program
```

这非常适合把：

```text
mmap
→
Page Fault
```

和真实运行数据对应起来。

---

## 33. 常见误区

### 误区 1：mmap 就是把文件加载进 RAM

不准确。

更准确：

```text
mmap
=
建立虚拟地址映射关系
```

真正的数据页面通常：

```text
on demand
```

准备。

---

### 误区 2：mmap 1 GiB 就会占用 1 GiB 内存

不一定。

可能：

```text
VSZ += 1 GiB
RSS += very little
```

直到真正访问。

---

### 误区 3：Page Fault 就表示程序出错

不是。

Page Fault 是正常虚拟内存机制的一部分。

大量：

- demand paging；
- COW；
- anonymous allocation；
- file-backed mmap；

都依赖 Page Fault。

---

### 误区 4：Page Fault 一定访问磁盘

不是。

很多 fault 完全在 RAM 中解决。

---

### 误区 5：mmap 一定比 read 快

不是。

需要根据：

- 访问模式；
- 文件大小；
- 顺序还是随机；
- fault 成本；
- TLB；
- 并发；
- writeback；
- 数据生命周期；

综合判断。

---

### 误区 6：MAP_PRIVATE 代表一开始就复制文件页面

不是。

典型行为恰恰是：

```text
先共享
写时再复制
```

也就是 COW。

---

### 误区 7：VMA 就是 Page Table

不是。

```text
VMA:
定义地址范围的高级语义

Page Table:
定义具体 virtual page → physical page
```

---

### 误区 8：两个进程共享内存必须拿到相同虚拟地址

不需要。

它们只需要：

```text
最终映射到同一个底层内存对象
```

---

## 34. 完整知识模型

把所有概念串起来：

```text
                         Application
                              │
          ┌───────────────────┼──────────────────┐
          │                   │                  │
        malloc              read()             mmap()
          │                   │                  │
          │                   ▼                  ▼
          │                  VFS                VMA
          │                   │                  │
          │                   ▼                  │
          │              Page Cache              │
          │                   ▲                  │
          ├── brk()           │                  │
          │                   └──── file-backed ─┤
          │                                      │
          └── anonymous mmap                     │
                                                 ▼
                                         Virtual Address
                                                 │
                                                 ▼
                                             MMU / TLB
                                                 │
                                                 ▼
                                            Page Table
                                                 │
                                      translation missing?
                                                 │
                                                 ▼
                                            Page Fault
                                                 │
                         ┌───────────────────────┼─────────────────────┐
                         │                       │                     │
                         ▼                       ▼                     ▼
                  anonymous fault           file fault            COW fault
                         │                       │                     │
                         ▼                       ▼                     ▼
                  anonymous page           Page Cache          private page
                         │                       │                     │
                         └──────────────┬────────┴─────────────────────┘
                                        │
                                        ▼
                                  Physical Memory
                                        │
                                        ▼
                                  memory pressure
                                        │
                     ┌──────────────────┼──────────────────┐
                     │                  │                  │
                     ▼                  ▼                  ▼
              reclaim file page      swap anon          writeback
                     │                  │                  │
                     └──────────────────┴──────────┬───────┘
                                                  │
                                                  ▼
                                               OOM if
                                         reclaim insufficient
```

如果再把 cgroup 放进去：

```text
Process / Container
        │
        ▼
mmap / malloc / page cache
        │
        ▼
Physical Memory Charge
        │
        ▼
cgroup memory accounting
        │
        ▼
memory.current
        │
        ▼
memory.max
        │
        ▼
reclaim / swap / memcg OOM
```

---

## 35. 下一步学习路线

如果目标是继续深入 Linux 内存管理并最终阅读 gVisor 源码，推荐按照下面顺序学习：

```text
mmap
 │
 ▼
Virtual Address Space
 │
 ▼
mm_struct / VMA
 │
 ▼
Page Table
 │
 ├── PGD
 │ ├── P4D
 │ ├── PUD
 │ ├── PMD
 │ └── PTE
 ▼
MMU / TLB
 │
 ▼
Page Fault
 │
 ├── anonymous fault
 │
 ├── file fault
 │
 └── COW fault
 ▼
Physical Page
 │
 ├── anonymous memory
 │
 └── page cache
 ▼
Memory Reclaim
 │
 ├── LRU
 │
 ├── workingset
 │
 ├── swap
 │
 └── OOM
 ▼
cgroup memory controller
 │
 ▼
Linux mmap / fault 源码
 │
 ▼
gVisor MemoryManager
```

其中很适合下一步单独展开的主题是：

> **Linux 虚拟地址空间、`mm_struct`、VMA 与页表到底是什么，以及一次 `p[0]` 内存访问从 CPU、MMU、TLB、Page Table 到 Page Fault 的完整路径。**

这是从 `mmap` 继续深入 Linux Memory Management 最自然的一步。

---

## 最后总结

理解 `mmap` 可以始终围绕下面这条主线：

```text
mmap()
   │
   ▼
创建 Virtual Address Range
   │
   ▼
建立 VMA
   │
   ├── anonymous
   └── file-backed
   │
   ▼
program accesses address
   │
   ▼
MMU / Page Table
   │
   ▼
Page Fault if needed
   │
   ├── allocate anonymous page
   ├── find Page Cache page
   ├── read file page
   └── perform COW
   │
   ▼
install PTE
   │
   ▼
CPU continues execution
```

最终最应该记住的仍然是：

> **`mmap` 的本质是建立虚拟地址空间中的映射关系。**
>
> 它真正强大的地方，是把“文件、匿名内存、共享内存等后端对象”统一成了“进程可以通过普通内存地址访问的一段虚拟地址空间”，并和 Linux 的 Page Fault、Page Cache、COW、Swap、OOM、cgroup、ELF 加载等整个虚拟内存体系结合起来。
