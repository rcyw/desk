---
title: 'Linux 页表与 PTE：从地址转换到缺页、COW 与 Swap'
description: 从虚拟地址和页表项出发，串起 MMU、TLB、缺页处理、写时复制、巨页和 Swap。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux Kernel · Page Tables'
    url: https://docs.kernel.org/6.12/mm/page_tables.html
    revision: v6.12
  - label: 'Linux Kernel · Memory Management Concepts'
    url: https://docs.kernel.org/6.12/admin-guide/mm/concepts.html
    revision: v6.12
  - label: 'Linux man-pages · mmap(2)'
    url: https://man7.org/linux/man-pages/man2/mmap.2.html
  - label: 'gVisor · Architecture Guide'
    url: https://gvisor.dev/docs/architecture_guide/intro/
---

前一篇 [Linux mmap 与 VMA](../linux-mmap/) 从映射接口展开。本文沿着页表深入，后续可读 [Linux Page Cache 与 cgroup OOM](../page-cache-and-cgroup-oom/)，把文件页和内存回收串起来。

## 1. 前言

PTE 是理解 Linux 虚拟内存体系时非常核心的一个概念。

很多看起来彼此独立的主题：

- 虚拟地址
- 物理地址
- Page
- Page Table
- MMU
- TLB
- VMA
- `mmap`
- Page Fault
- Anonymous Memory
- Page Cache
- Copy-on-Write
- Swap
- `struct page`
- Huge Page
- 进程地址空间
- 容器内存
- gVisor 内存管理

最终都会和 PTE 产生联系。

可以先记住一句最重要的话：

> **PTE（Page Table Entry，页表项）是页表中的一条记录，它描述某个虚拟页面如何映射到物理页面，以及这个页面允许怎样被访问。**

更完整地说：

```text
PTE
=
Physical Page Frame 信息
+
访问权限
+
页面状态
+
CPU/MMU 地址翻译所需的信息
```

例如：

```text
Virtual Page
0x00007f1234567000
        │
        ▼
       PTE
        │
        ├── PFN = 0x12345
        ├── Present = 1
        ├── Writable = 1
        ├── User = 1
        ├── NX = 1
        ├── Accessed = 1
        └── Dirty = 0
        │
        ▼
Physical Page
```

理解 PTE 后，Linux 内存管理很多机制会逐渐串成一条完整主线。

---

## 2. 从最基本的问题开始：CPU 访问的地址是什么？

考虑一个简单程序：

```c
int x = 10;

printf("%d\n", x);
```

CPU 最终一定需要读取保存 `x` 的内存。

假设程序看到的地址是：

```text
0x00007f1234567000
```

但这个地址通常并不是 RAM 上真正的物理地址。

它是：

```text
Virtual Address
虚拟地址
```

真正的物理内存位置可能是：

```text
0x0000000123456000
```

也就是：

```text
Physical Address
物理地址
```

于是出现一个最基础的问题：

```text
Virtual Address
       │
       ▼
       ???
       │
       ▼
Physical Address
```

这个 `???` 对应的核心机制就是：

```text
Page Table
页表
```

而页表里面真正保存一条映射关系的记录就是：

```text
PTE
Page Table Entry
页表项
```

---

## 3. 为什么程序不直接使用物理地址？

假设完全没有虚拟内存。

机器有一段 RAM：

```text
Physical Memory
```

进程 A：

```text
访问 0x10000000
```

进程 B：

```text
也访问 0x10000000
```

那么：

```text
Process A
     \
      \
       ---> Physical RAM 0x10000000
      /
     /
Process B
```

两个程序可能直接修改同一块内存。

这会产生严重问题。

例如程序 A 可能：

- 覆盖程序 B 的代码
- 修改程序 B 的变量
- 读取程序 B 的密码
- 修改内核内存
- 修改设备映射内存

因此现代操作系统一般不会直接把裸物理内存交给普通进程。

而是给每个进程提供：

```text
Virtual Address Space
虚拟地址空间
```

例如：

```text
Process A

Virtual 0x400000
        │
        ▼
Physical 0x12345000
```

而另一个进程：

```text
Process B

Virtual 0x400000
        │
        ▼
Physical 0x87654000
```

注意：

```text
Process A VA 0x400000
Process B VA 0x400000
```

虽然虚拟地址相同，但实际可以映射到完全不同的物理内存。

因此：

> 虚拟地址空间为进程提供了独立的地址视图，而 Page Table / PTE 是这种地址转换和隔离机制的重要基础。

---

## 4. 为什么还需要 Page？

如果直接记录：

```text
每一个虚拟字节
→
对应哪个物理字节
```

需要保存的映射数量会极其庞大。

因此 CPU 和操作系统通常把内存划分成固定大小的块。

这个块叫：

```text
Page
页
```

x86-64 Linux 中最常见的基本页大小是：

```text
4 KiB
4096 Bytes
2^12 Bytes
```

例如一片虚拟内存：

```text
Virtual Memory

0x00000000 - 0x00000fff   Virtual Page 0
0x00001000 - 0x00001fff   Virtual Page 1
0x00002000 - 0x00002fff   Virtual Page 2
0x00003000 - 0x00003fff   Virtual Page 3
```

物理内存也可以按同样大小理解成：

```text
Physical Memory

Page Frame 0
Page Frame 1
Page Frame 2
Page Frame 3
...
```

因此页表实际上不需要记录：

```text
每个字节 → 每个字节
```

而只需要记录：

```text
Virtual Page
      │
      ▼
Physical Page Frame
```

---

## 5. Page 和 Page Frame 有什么区别？

通常可以这样区分：

```text
Virtual Page
```

表示：

```text
虚拟地址空间中的一个页面
```

而：

```text
Physical Page Frame
```

表示：

```text
物理内存中的一个页面槽位
```

例如：

```text
Virtual Page #100
        │
        ▼
Physical Page Frame #927
```

PTE 就承担了记录这种关系的角色。

---

## 6. 什么是 PTE？

PTE 全称：

```text
Page Table Entry
```

中文一般称：

```text
页表项
```

可以先把它想象成：

```text
Virtual Page #100
        │
        ▼
+----------------------------------+
|              PTE                 |
+----------------------------------+
| Physical Frame = #927            |
| Present        = yes             |
| Writable       = yes             |
| User           = yes             |
| Executable     = no              |
| Accessed       = yes             |
| Dirty          = no              |
+----------------------------------+
        │
        ▼
Physical Page Frame #927
```

所以 PTE 不仅仅保存：

```text
Virtual Page
→
Physical Page
```

还保存很多和权限、状态相关的信息。

因此更准确的理解是：

> **PTE = 页面映射关系 + 访问权限 + 页面状态信息。**

---

## 7. 一个最简单的页表模型

暂时先忽略多级页表。

假设存在这样一张表：

| Virtual Page Number | PTE               |
| ------------------- | ----------------- |
| 0x01                | Physical Frame 50 |
| 0x02                | Physical Frame 23 |
| 0x03                | Not Present       |
| 0x04                | Physical Frame 88 |

CPU 要访问虚拟地址：

```text
0x00002123
```

如果 Page Size 是：

```text
0x1000
=
4096 Bytes
```

那么这个地址可以拆成：

```text
0x00002 | 0x123
```

也就是：

```text
Virtual Address

┌────────────────────┬─────────────┐
│ Virtual Page Number│ Page Offset │
└────────────────────┴─────────────┘
         0x2               0x123
```

查表得到：

```text
Virtual Page 0x2
        │
        ▼
Physical Frame 23
```

那么最终物理地址是：

```text
Physical Frame Base
+
Page Offset
```

即：

```text
Physical Address
=
PFN * PAGE_SIZE
+
offset
```

这里有一个很重要的特点：

> **地址翻译改变的是 Page Number，而 Page 内部的 Offset 不发生变化。**

也就是：

```text
Virtual Address

┌───────────────┬────────────┐
│      VPN      │   Offset   │
└───────────────┴────────────┘
        │
        ▼
      PTE
        │
        ▼
┌───────────────┬────────────┐
│      PFN      │   Offset   │
└───────────────┴────────────┘

Physical Address
```

---

## 8. VPN、PFN 和 Offset

这里有三个很重要的概念。

### 8.1 VPN

VPN：

```text
Virtual Page Number
```

也就是：

```text
虚拟页号
```

如果 Page Size = 4 KiB：

```text
VPN = Virtual Address >> 12
```

---

### 8.2 PFN

PFN：

```text
Page Frame Number
```

即：

```text
物理页帧号
```

例如物理地址：

```text
0x12345000
```

由于：

```text
PAGE_SIZE = 0x1000
```

那么：

```text
PFN
=
0x12345000 >> 12
=
0x12345
```

反过来：

```text
Physical Page Base
=
PFN << 12
```

---

### 8.3 Offset

4 KiB：

```text
4096 = 2^12
```

所以一个页面内部地址需要：

```text
12 bits
```

表示。

因此：

```text
Virtual Address

┌────────────────────────────┬────────────┐
│            VPN             │   Offset   │
└────────────────────────────┴────────────┘
                                  12 bits
```

---

## 9. PAGE_SIZE 和 PAGE_SHIFT

Linux 源码中经常会看到：

```c
PAGE_SIZE
PAGE_SHIFT
```

对于 4 KiB Page：

```text
PAGE_SIZE = 4096
```

而：

```text
4096 = 2^12
```

所以：

```text
PAGE_SHIFT = 12
```

通常可以理解成：

```c
PAGE_SIZE = 1UL << PAGE_SHIFT;
```

于是：

```text
VA >> PAGE_SHIFT
```

得到虚拟页号。

而：

```text
PFN << PAGE_SHIFT
```

可以得到物理页面基地址。

---

## 10. 为什么 PTE 不只是保存地址？

假设 PTE 只保存：

```text
Virtual Page → Physical Page
```

仍然无法满足操作系统需要。

例如 Linux 还必须知道：

```text
这个页面允许用户程序访问吗？
```

```text
这个页面允许写吗？
```

```text
这个页面允许执行代码吗？
```

```text
这个页面现在是否有效？
```

```text
这个页面最近访问过吗？
```

```text
这个页面有没有被修改？
```

所以 PTE 一般还包含很多 Flag。

常见概念包括：

```text
Present
Read / Write
User / Supervisor
Accessed
Dirty
NX
Global
...
```

不同 CPU 架构具体格式不同，但整体思想类似。

---

## 11. Present：页面是否有有效映射

最重要的 PTE 状态之一：

```text
Present
```

如果：

```text
Present = 1
```

通常意味着：

```text
当前 PTE 中存在一个可以用于地址翻译的物理页映射
```

CPU 可以继续：

```text
VA
 ↓
PTE
 ↓
PFN
 ↓
Physical Address
```

如果：

```text
Present = 0
```

CPU 无法按照一个普通有效 PTE 完成访问。

于是可能触发：

```text
Page Fault
```

但是必须特别注意：

> **PTE Not Present 不等于程序一定访问了非法地址。**

它可能只是：

```text
Lazy Allocation
Demand Paging
File-backed mmap 尚未装入页面
Swap
某些 COW / 特殊软件状态
```

CPU 只负责告诉内核：

```text
“这次访问不能按照当前页表直接完成。”
```

至于为什么，交给操作系统判断。

---

## 12. Writable：是否允许写

PTE 中通常还有控制写权限的信息。

例如：

```text
Writable = 1
```

允许写。

而：

```text
Writable = 0
```

表示页面不能直接被当前访问类型写入。

假设：

```text
VA
 ↓
PTE
 ├── Present = 1
 └── Writable = 0
```

CPU 执行：

```text
store [VA]
```

就可能产生：

```text
Page Fault
Protection Fault
```

操作系统再判断：

```text
这是非法写？
```

还是：

```text
这是 Copy-on-Write？
```

所以：

> **Page Fault 不仅可以因为“页面不存在”产生，也可以因为访问权限不允许而产生。**

---

## 13. User / Supervisor：用户态能否访问

现代 CPU 通常还允许页表控制：

```text
User Mode
```

是否有权限访问某个页面。

例如：

```text
User Accessible = 1
```

表示普通用户态程序可以访问。

而一些内核页面可以配置成：

```text
Supervisor Only
```

如果用户态尝试直接访问：

```text
Kernel Memory
```

MMU 会根据页表权限拒绝。

因此 Linux 的用户态 / 内核态隔离，并不只是：

```text
软件约定
```

它还有硬件页表权限参与强制执行。

---

## 14. NX：禁止执行

现代 CPU 还提供：

```text
NX
No Execute
```

也可以理解为：

```text
Execute Disable
```

例如某个 Heap Page：

```text
Read  = yes
Write = yes
Exec  = no
```

CPU 可以：

```text
load
store
```

但不能把其中数据直接作为机器指令执行。

因此：

```text
Heap
Stack
```

很多情况下可以被设置成：

```text
rw-
```

而不是：

```text
rwx
```

这也是现代内存安全机制的重要基础。

---

## 15. Accessed：页面是否被访问过

PTE 中经常还有：

```text
Accessed
```

有时 Linux 语义中会看到：

```text
young
```

之类的概念。

它大致表示：

```text
这个页面近期是否被访问
```

操作系统可以利用这些信息辅助判断：

```text
哪些页面是热页面
哪些页面长时间没访问
```

从而帮助做：

```text
Memory Reclaim
页面回收
```

---

## 16. Dirty：页面是否被修改过

另一个重要状态：

```text
Dirty
```

如果页面被 CPU 写过，就可能变成：

```text
Dirty = 1
```

这个状态对于文件页尤其重要。

例如：

```text
File
 ↓
Page Cache Page
```

页面被修改后：

```text
Dirty Page
```

Linux 后续可能需要：

```text
Writeback
```

把修改写回存储设备。

因此：

```text
PTE
```

不仅仅参与地址翻译，还会参与操作系统内存管理和状态追踪。

---

## 17. MMU 是什么？

理解 PTE 必须同时理解：

```text
MMU
Memory Management Unit
```

即：

```text
内存管理单元
```

MMU 一般是 CPU 内部负责地址转换与权限检查的硬件单元。

CPU 执行：

```asm
mov (%rax), %rbx
```

假设：

```text
rax = 0x7f1234567000
```

CPU 并不会简单认为：

```text
0x7f1234567000
```

就是 RAM 的物理地址。

而是大致经过：

```text
CPU
 │
 │ Virtual Address
 ▼
MMU
 │
 ▼
Page Table
 │
 ▼
PTE
 │
 ▼
Physical Address
 │
 ▼
Memory System
```

因此：

> **PTE 是给 CPU/MMU 使用的地址翻译数据。**

---

## 18. CPU 并不认识 Linux 的 VMA

Linux 内核中有很多软件数据结构，例如：

```c
struct vm_area_struct
```

它描述：

```text
某片虚拟地址范围
```

比如：

```text
0x70000000 - 0x70100000
```

具有：

```text
read
write
private
anonymous
```

等属性。

但是 CPU 不知道：

```c
struct vm_area_struct
```

是什么。

MMU 真正理解的是：

```text
Architecture Page Table Format
```

也就是：

```text
PGD / PUD / PMD / PTE
```

等页表结构。

因此可以这样理解：

```text
VMA
=
Linux 软件层的内存区域规则

PTE
=
CPU/MMU 真正执行的页级映射和权限
```

---

## 19. VMA 和 PTE 的关系

例如 Linux 中有一个 VMA：

```text
0x70000000 - 0x70100000

rw-
anonymous
private
```

这相当于 Linux 记录：

> 这一整片虚拟地址属于一个合法的可读写匿名映射。

但这一片内存内部有很多 4 KiB 页面：

```text
0x70000000 - 0x70000fff
0x70001000 - 0x70001fff
0x70002000 - 0x70002fff
...
```

每一个具体页面，最终可以有自己的 PTE。

因此：

```text
                    VMA
        0x70000000 - 0x70100000
                    │
        ┌───────────┼───────────┐
        ▼           ▼           ▼
      Page 0      Page 1      Page 2
        │           │           │
       PTE         PTE         PTE
        │           │           │
        ▼           ▼           ▼
      PFN A       PFN B       PFN C
```

所以：

> **VMA 是 Region 粒度的规则，PTE 是 Page 粒度的实际映射。**

---

## 20. 一个 VMA 不意味着所有 PTE 都已经存在

这是理解 Linux Demand Paging 非常关键的一点。

假设程序：

```c
p = mmap(NULL,
         1024 * 1024 * 1024,
         PROT_READ | PROT_WRITE,
         MAP_PRIVATE | MAP_ANONYMOUS,
         -1,
         0);
```

申请：

```text
1 GiB
```

虚拟地址范围。

Linux 可以先建立一个大约 1 GiB 的 VMA：

```text
VMA exists
```

但并不意味着：

```text
1 GiB 对应的所有 Physical Page
```

都已经分配。

也不意味着：

```text
所有 PTE 都是 Present
```

完全可能：

```text
VMA = 1 GiB

实际 Present Pages = 0
```

直到程序真正访问它们。

---

## 21. 为什么这样设计？

因为很多程序：

```text
申请的虚拟内存
```

不等于：

```text
实际使用的物理内存
```

例如程序申请：

```text
1 GiB
```

但是最终只访问：

```text
8 KiB
```

如果 Linux 一开始就真的分配 1 GiB RAM，会产生巨大浪费。

所以 Linux 大量使用：

```text
Demand Paging
按需分页
```

核心思想：

> 先建立虚拟地址范围，真正访问页面时再按需建立物理页映射。

---

## 22. Page Fault 是什么？

Page Fault 可以简单理解为：

> CPU 在访问某个虚拟地址时，发现当前页表状态无法直接完成这次访问，于是产生异常并进入内核处理。

例如：

```text
CPU
 │
 │ load/store VA
 ▼
MMU
 │
 ▼
Page Table
 │
 ▼
PTE
 │
 ├── not present
 │
 └── or permission violation
        │
        ▼
    Page Fault
        │
        ▼
      Kernel
```

Page Fault 并不天然意味着程序有 Bug。

实际上 Linux 虚拟内存大量依赖 Page Fault 正常工作。

---

## 23. Page Fault 为什么不是普通错误？

“Fault”这个名字容易让人认为：

```text
出错了
```

实际上很多 Page Fault 是正常的。

例如：

```text
Anonymous Memory Lazy Allocation
File mmap Demand Paging
Copy-on-Write
Swap In
Stack Growth
```

都可能依赖 Page Fault。

因此可以分成：

```text
Page Fault
│
├── 可以由内核修复
│   ├── Anonymous Page Allocation
│   ├── File-backed mmap
│   ├── COW
│   ├── Swap In
│   └── ...
│
└── 无法合法修复
    ├── 非法地址
    ├── 权限违规
    ├── NX 页面执行
    └── ...
            │
            ▼
          SIGSEGV
```

---

## 24. Anonymous mmap + PTE 的完整过程

考虑：

```c
char *p = mmap(
    NULL,
    4096,
    PROT_READ | PROT_WRITE,
    MAP_PRIVATE | MAP_ANONYMOUS,
    -1,
    0
);
```

---

### 24.1 第一步：调用 `mmap()`

用户程序执行：

```text
mmap(...)
```

进入 Linux：

```text
userspace
    │
    ▼
mmap syscall
    │
    ▼
Linux Memory Manager
```

---

### 24.2 第二步：建立 VMA

Linux 可能找到一片虚拟地址：

```text
0x7f0000000000
-
0x7f0000001000
```

并记录：

```text
readable
writable
anonymous
private
```

大致成为：

```text
VMA
```

但这时完全可能：

```text
Physical Page 尚未分配

PTE Not Present
```

---

### 24.3 第三步：程序第一次写

程序：

```c
p[0] = 'A';
```

CPU 执行：

```text
store 0x7f0000000000
```

然后：

```text
Virtual Address
      │
      ▼
     MMU
      │
      ▼
Page Table Walk
      │
      ▼
PTE Not Present
      │
      ▼
Page Fault
```

---

### 24.4 第四步：Linux 检查 VMA

Linux 首先判断：

```text
0x7f0000000000
```

是否属于某个合法 VMA。

找到：

```text
VMA:
rw-
anonymous
```

那么 Linux 知道：

```text
这个地址是合法的
而且允许写
```

因此它不是：

```text
非法内存访问
```

而是：

```text
尚未真正分配物理页面
```

---

### 24.5 第五步：分配 Physical Page

Linux 可以：

```text
allocate physical page
```

例如得到：

```text
PFN = 0x12345
```

并将匿名内存初始化为零。

---

### 24.6 第六步：建立 PTE

创建类似：

```text
PTE
├── PFN = 0x12345
├── Present = 1
├── Writable = 1
├── User = 1
└── NX = 1
```

于是：

```text
VA 0x7f0000000000
        │
        ▼
       PTE
        │
        ▼
PFN 0x12345
        │
        ▼
Physical RAM
```

---

### 24.7 第七步：返回用户态

Page Fault handler 结束后，CPU 可以重新执行之前失败的指令：

```c
p[0] = 'A';
```

这一次：

```text
PTE Present
```

因此访问成功。

整个过程就是：

```text
mmap
 │
 ▼
VMA
 │
 ▼
第一次访问
 │
 ▼
Page Fault
 │
 ▼
Allocate Page
 │
 ▼
Install PTE
 │
 ▼
Retry Instruction
 │
 ▼
Success
```

这就是 Demand Paging 最经典的例子。

---

## 25. malloc 也可能出现类似行为

例如：

```c
char *p = malloc(1024 * 1024 * 1024);
```

也就是：

```text
malloc(1 GiB)
```

这不一定意味着：

```text
立即占用 1 GiB Physical RAM
```

很多情况下更接近：

```text
建立 / 扩展 Virtual Address Range
```

真正访问：

```c
p[0] = 1;
```

时：

```text
Page Fault
→
Physical Page Allocation
→
PTE
```

继续访问：

```c
p[4096] = 1;
```

可能再触发下一个页面的：

```text
Page Fault
```

所以一定要区分：

```text
Virtual Memory Size
```

和：

```text
Resident Physical Memory
```

它们不是同一个概念。

---

## 26. File-backed mmap 和 PTE

考虑：

```c
int fd = open("data.bin", O_RDONLY);

char *p = mmap(
    NULL,
    size,
    PROT_READ,
    MAP_PRIVATE,
    fd,
    0
);
```

Linux 首先可以建立：

```text
VMA
├── file = data.bin
├── offset = 0
├── read = yes
└── private = yes
```

但不需要立刻读取整个文件。

---

## 27. 第一次访问 mmap 文件

程序：

```c
char x = p[0];
```

CPU：

```text
VA
 ↓
PTE
 ↓
Not Present
 ↓
Page Fault
```

Linux 查看对应 VMA：

```text
这个 VMA 对应 data.bin
```

然后查询：

```text
Page Cache
```

---

## 28. 如果页面已经在 Page Cache

例如：

```text
data.bin page #0
```

已经在：

```text
Page Cache
```

那么 Linux 可以直接：

```text
找到 Page Cache Page
       │
       ▼
建立 PTE
       │
       ▼
VA → Page Cache Physical Page
```

不需要真正读取磁盘。

---

## 29. 如果页面不在 Page Cache

那么可能：

```text
Page Fault
    │
    ▼
Page Cache Miss
    │
    ▼
Storage I/O
    │
    ▼
读取 data.bin
    │
    ▼
Page Cache Page
    │
    ▼
建立 PTE
```

最后：

```text
Process Virtual Address
          │
          ▼
         PTE
          │
          ▼
Page Cache Physical Page
```

所以：

```text
File mmap
   │
   ▼
VMA
   │
   ▼
Page Fault
   │
   ▼
Page Cache
   │
   ▼
PTE
```

是一条非常重要的 Linux 内存路径。

---

## 30. Page Cache 和 PTE 不是一个东西

这是非常容易混淆的一点。

### Page Cache

Page Cache 解决的是：

> 文件内容在内存中的缓存问题。

例如：

```text
data.bin
    │
    ▼
Page Cache Page
```

---

### PTE

PTE 解决的是：

> 某个进程的某个虚拟页面应该映射到哪个物理页面。

例如：

```text
Process A VA
      │
     PTE
      │
      ▼
Page Cache Page
```

甚至：

```text
Process A VA
      │
     PTE A
      │
      ├───────────────┐
                      ▼
               Page Cache Page
                      ▲
      ┌───────────────┘
      │
     PTE B
      │
Process B VA
```

两个不同进程：

```text
不同 Virtual Address
不同 PTE
```

可以最终映射：

```text
同一个 Physical Page
```

---

## 31. 一个 Physical Page 可以被多个 PTE 映射

PTE 和 Physical Page 并不是一对一关系。

例如：

```text
Process A

VA 0x70000000
      │
     PTE A
      │
      └───────────┐
                  ▼
             Physical Page
                  ▲
      ┌───────────┘
      │
     PTE B
      │
VA 0x90000000

Process B
```

这种机制是很多功能的基础：

```text
Shared Library
MAP_SHARED
Shared Memory
fork 后共享页面
Page Cache
```

---

## 32. Copy-on-Write 为什么离不开 PTE？

`fork()` 是理解 PTE 最经典的案例之一。

假设父进程原来：

```text
Parent VA
    │
    ▼
 Parent PTE
    │
    ▼
Physical Page A
```

调用：

```c
fork();
```

如果 Linux 真正复制父进程全部内存：

```text
100 MB
1 GB
10 GB
```

成本会非常高。

实际上通常使用：

```text
Copy-on-Write
COW
```

---

## 33. fork 后先共享页面

fork 后可以形成：

```text
Parent PTE
     │
     ├──────────────┐
                    ▼
              Physical Page
                    ▲
     ┌──────────────┘
     │
Child PTE
```

父子进程先共享相同的物理页。

为了防止任意一方直接修改共享页面，可以把相关映射配置成只读。

---

## 34. 第一次写触发 Page Fault

父进程执行：

```c
x = 20;
```

CPU：

```text
Store
 ↓
PTE Writable = 0
 ↓
Page Fault
```

Linux 检查后发现：

```text
这不是非法写
```

而是：

```text
Copy-on-Write
```

于是：

```text
Allocate New Page
       │
       ▼
Copy Old Page
       │
       ▼
Modify PTE
```

最终：

```text
Parent PTE
     │
     ▼
Physical Page A

Child PTE
     │
     ▼
Physical Page B
```

或者根据是谁发生写入，更新对应一方。

所以 COW 的核心组合是：

```text
共享 Physical Page
+
Read-only PTE
+
Page Fault
+
Copy Page
+
Update PTE
```

因此：

> **没有 PTE 权限控制和 Page Fault，传统 COW 机制就无法这样工作。**

---

## 35. Swap 和 PTE 的关系

假设匿名内存目前：

```text
Virtual Page
      │
      ▼
     PTE
      │
      ▼
Physical Page
```

当系统内存压力很高时，Linux 可能希望回收这个 Physical Page。

对于可以 Swap 的匿名页面，可以大致经历：

```text
Physical Page
     │
     ▼
Write to Swap
     │
     ▼
Physical Page Reclaimed
```

但是程序的：

```text
Virtual Address
```

仍然存在。

---

## 36. Swap Out 后 PTE 怎么办？

原本：

```text
PTE
├── Present = 1
└── PFN = 0x12345
```

Physical Page 被回收后：

```text
这个 PFN 已经不能继续使用
```

Linux 可以把相关信息编码进一种：

```text
Non-present PTE
```

的软件状态中。

概念上类似：

```text
PTE
├── Present = 0
└── Swap Entry = xxx
```

CPU 不理解：

```text
Swap Entry
```

CPU只知道：

```text
Present = 0
→ Page Fault
```

Linux Page Fault Handler 则可以解释：

```text
这是一个 swapped-out 页面
```

---

## 37. Swap In

程序再次访问：

```text
Virtual Address
```

发生：

```text
VA
 ↓
PTE Not Present
 ↓
Page Fault
 ↓
Linux
 ↓
发现 Swap Entry
 ↓
Allocate Physical Page
 ↓
Read from Swap
 ↓
Install New PTE
 ↓
Retry
```

于是：

```text
Virtual Page
      │
      ▼
New PTE
      │
      ▼
Physical Page
```

重新恢复。

这很好地说明：

> PTE 不只是普通地址映射表，它还可以承载 Linux 内存管理所需的软件状态。

---

## 38. 为什么页表不能是一张巨大的简单数组？

到这里还有一个问题。

假设：

```text
一个 Virtual Page
对应一个 PTE
```

那么一个进程有多大虚拟地址空间，就需要多少个 PTE。

在典型 x86-64 4-level paging 模型下，可以先用：

```text
48-bit Virtual Address
```

理解。

整个虚拟空间：

```text
2^48 Bytes
```

一个 Page：

```text
2^12 Bytes
```

所以页面数量：

```text
2^(48 - 12)
=
2^36 Pages
```

如果一个 PTE 是：

```text
8 Bytes
```

那么简单的一维页表需要：

```text
2^36 × 8
=
2^39 Bytes
=
512 GiB
```

也就是说：

```text
每个进程刚创建
就需要数百 GiB 页表
```

显然不可接受。

因此需要：

```text
Multi-level Page Table
多级页表
```

---

## 39. 多级页表的核心思想

不要一次性创建一张覆盖整个虚拟地址空间的大表。

而是把页表变成类似：

```text
Tree
树
```

只有真正需要的分支才分配。

例如：

```text
Root
├── Used
│   └── Used
│       └── Used
│           └── PTE Table
│
├── Empty
├── Empty
├── Empty
└── Empty
```

如果大量虚拟地址范围根本没有使用：

```text
下面的 Page Table
```

就不用创建。

这会大幅节省内存。

---

## 40. x86-64 四级页表

经典 x86-64 四级页表可以先理解成：

```text
Virtual Address
      │
      ▼
     PGD
      │
      ▼
     PUD
      │
      ▼
     PMD
      │
      ▼
     PTE
      │
      ▼
Physical Page
```

对应 x86 硬件术语常见：

```text
PML4
 ↓
PDPT
 ↓
PD
 ↓
PT
 ↓
Page
```

Linux 的抽象名称大致可以理解成：

| Linux     | x86-64 常见硬件名称 |
| --------- | ------------------- |
| PGD       | PML4                |
| PUD       | PDPT                |
| PMD       | Page Directory      |
| PTE Level | Page Table          |

Linux 为了跨体系结构统一抽象，名称不一定和某个 CPU 手册完全一致。

---

## 41. Linux 五级页表抽象

现代 Linux 中常看到：

```text
PGD
 ↓
P4D
 ↓
PUD
 ↓
PMD
 ↓
PTE
```

即使某些架构实际没有这么多硬件层级，Linux 也可以通过：

```text
folded page table levels
```

把某些层级折叠。

因此读 Linux MM 源码时，更推荐从 Linux 抽象层理解：

```text
PGD
P4D
PUD
PMD
PTE
```

---

## 42. 一个虚拟地址如何拆成多级索引？

对于经典：

```text
48-bit virtual address
4 KiB page
4-level page table
```

可以大致拆成：

```text
┌────────┬────────┬────────┬────────┬────────────┐
│ 9 bits │ 9 bits │ 9 bits │ 9 bits │  12 bits   │
└────────┴────────┴────────┴────────┴────────────┘
    │        │        │        │          │
    ▼        ▼        ▼        ▼          ▼
   PGD      PUD      PMD      PTE       Offset
```

为什么每一级通常是 9 bit？

因为：

```text
2^9 = 512
```

一个页表页面大小：

```text
4096 Bytes
```

一个 Entry：

```text
8 Bytes
```

所以一页能放：

```text
4096 / 8 = 512 entries
```

正好：

```text
2^9
```

---

## 43. Page Table Walk

CPU 需要把 Virtual Address 翻译成 Physical Address 时，大致经历：

```text
Virtual Address
      │
      ▼
Top-level Page Table
      │
      ▼
Next-level Table
      │
      ▼
Next-level Table
      │
      ▼
PTE Table
      │
      ▼
PTE
      │
      ▼
PFN
      │
      ▼
Physical Address
```

这个过程叫：

```text
Page Table Walk
```

如果每次普通内存访问都真的执行完整 Page Table Walk，成本会比较高。

所以还需要 TLB。

---

## 44. 什么是 TLB？

TLB：

```text
Translation Lookaside Buffer
```

可以把它粗略理解为：

> **CPU 内部用于缓存最近地址翻译结果的高速缓存。**

例如：

```text
TLB

VPN          PFN
------------------
0x12345  →   0x88abc
0x12346  →   0x91234
0x20000  →   0x55555
```

CPU 访问：

```text
VA
```

首先可以：

```text
Virtual Address
      │
      ▼
     TLB
```

---

## 45. TLB Hit

如果：

```text
VPN
```

已经在 TLB：

```text
TLB Hit
```

那么直接得到：

```text
PFN
```

不需要重新完整走多级页表。

大致：

```text
VA
 │
 ▼
TLB Hit
 │
 ▼
PFN
 │
 ▼
Physical Address
```

---

## 46. TLB Miss

如果没有命中：

```text
TLB Miss
```

那么需要：

```text
Page Table Walk
```

大致：

```text
VA
 │
 ▼
TLB Miss
 │
 ▼
PGD
 │
 ▼
PUD
 │
 ▼
PMD
 │
 ▼
PTE
 │
 ▼
PFN
 │
 ▼
Fill TLB
```

后续访问同一页面就可能直接命中。

---

## 47. TLB 和 PTE 的区别

不要混淆：

```text
PTE
```

和：

```text
TLB Entry
```

PTE 是：

```text
页表中真正存在于内存里的映射描述
```

TLB 是：

```text
CPU 对地址翻译结果的高速缓存
```

可以粗略理解：

```text
Page Table
    │
    │ contains
    ▼
   PTE
    │
    │ cached by
    ▼
   TLB
```

---

## 48. TLB 和 CPU Cache 也不是一个东西

CPU 中还有：

```text
L1 Cache
L2 Cache
L3 Cache
```

它们主要缓存：

```text
数据
机器指令
```

而 TLB 缓存：

```text
Virtual Address
→
Physical Address
```

的翻译。

因此可以简单理解：

```text
Virtual Address
      │
      ▼
     TLB
      │
      ▼
Physical Address
      │
      ▼
L1 / L2 / L3
      │
      ▼
RAM
```

真实 CPU 更复杂，但这个模型非常适合建立基础理解。

---

## 49. 为什么修改 PTE 后经常需要刷新 TLB？

假设：

```text
PTE:
VA → Physical Page A
```

CPU 曾经把它缓存到了：

```text
TLB:
VA → Page A
```

后来 Linux 修改 PTE：

```text
PTE:
VA → Physical Page B
```

但是 TLB 仍然保存：

```text
VA → Page A
```

如果不处理：

```text
CPU
```

可能继续使用旧翻译。

因此修改页表后经常需要：

```text
TLB Invalidate
```

或者：

```text
TLB Flush
```

于是 Linux 内核源码里经常会看到类似：

```text
flush_tlb_*
```

相关操作。

---

## 50. 为什么 TLB Flush 很重要？

假设多核系统：

```text
CPU 0
CPU 1
CPU 2
CPU 3
```

同一个进程可能曾在多个 CPU 上运行。

这些 CPU 都可能缓存过：

```text
某个 VA → PFN
```

Linux 修改页表时，需要保证：

```text
其他 CPU
```

不会继续使用旧的地址翻译。

这就引出更深入的：

```text
TLB Shootdown
```

问题。

例如：

```text
CPU 0
修改 PTE
   │
   ▼
通知 CPU 1/2/3
   │
   ▼
Invalidate corresponding TLB entries
```

所以频繁修改页表可能是有成本的。

---

## 51. 一个完整的 CPU 地址访问模型

现在可以建立：

```text
                      CPU
                       │
                       │ Virtual Address
                       ▼
                      TLB
                 ┌─────┴─────┐
                 │           │
                Hit         Miss
                 │           │
                 │           ▼
                 │     Page Table Walk
                 │           │
                 │      PGD/PUD/PMD
                 │           │
                 │           ▼
                 │          PTE
                 │           │
                 │     ┌─────┴─────┐
                 │     │           │
                 │    Valid      Invalid /
                 │     │       Permission Error
                 │     │           │
                 ▼     ▼           ▼
                  PFN           Page Fault
                   │                │
                   ▼                ▼
            Physical Address      Kernel
                   │                │
                   ▼          ┌─────┴─────┐
              Cache / RAM     │           │
                           Repair        Error
                             │            │
                             ▼            ▼
                         Update PTE     SIGSEGV
                             │
                             ▼
                           Retry
```

这张图基本上就是理解 Linux 虚拟内存硬件路径的主干。

---

## 52. Minor Page Fault 和 Major Page Fault

Linux 中经常会看到：

```text
Minor Page Fault
Major Page Fault
```

两者并不是说：

```text
小错误
大错误
```

更重要的是是否需要昂贵的 I/O。

---

### 52.1 Minor Fault

通常不需要等待磁盘 I/O。

例如：

```text
Anonymous Page Allocation
COW
Page 已经存在于 Page Cache
```

仍然发生：

```text
Page Fault
```

但处理相对便宜。

---

### 52.2 Major Fault

通常意味着：

```text
需要从存储设备获取页面
```

例如：

```text
mmap file
 ↓
Page Fault
 ↓
Page 不在 Page Cache
 ↓
Disk I/O
```

这类 Page Fault 会昂贵很多。

---

## 53. PTE 和 `struct page`

Linux 中还经常会看到：

```c
struct page
```

它和 PTE 不是一个东西。

可以这样理解：

```text
PTE
=
虚拟页面到物理页面的映射描述
```

而：

```text
struct page
=
Linux 对 Physical Page 的软件管理对象
```

概念关系：

```text
Virtual Address
      │
      ▼
     PTE
      │
      ▼
     PFN
      │
      ▼
Physical Page
      │
      ▼
Linux metadata
      │
      ▼
 struct page
```

注意：

> PTE 通常并不是直接保存 `struct page *`。

硬件 PTE 更接近：

```text
PFN + Flags
```

Linux 则可以通过 PFN 等信息找到对应的页面管理结构。

---

## 54. PTE 和 `struct page` 解决的是不同问题

可以简单总结：

| 概念          | 主要解决的问题                   |
| ------------- | -------------------------------- |
| PTE           | 某个 VA 映射到哪里、允许怎么访问 |
| PFN           | 物理页面编号                     |
| Physical Page | 真正的 RAM 页面                  |
| `struct page` | Linux 如何管理这个物理页面       |

例如：

```text
Process VA
    │
    ▼
   PTE
    │
    ▼
   PFN
    │
    ▼
Physical Page
    │
    ▼
struct page
```

---

## 55. Page Table 和 `mm_struct`

每个普通用户进程都有一个虚拟地址空间。

Linux 中核心数据结构之一：

```c
struct mm_struct
```

可以粗略理解为：

> 描述一个进程完整用户态虚拟地址空间的核心对象。

其中会关联：

```text
VMA 信息
Page Table Root
内存统计
各种地址空间元数据
```

因此可以先形成：

```text
Process
   │
   ▼
mm_struct
   │
   ├──────────────► VMAs
   │
   └──────────────► Page Table Root
                         │
                         ▼
                       PGD
                         │
                         ▼
                       P4D
                         │
                         ▼
                       PUD
                         │
                         ▼
                       PMD
                         │
                         ▼
                       PTE
```

---

## 56. 进程为什么可以拥有相同的虚拟地址？

例如：

```text
Process A
0x400000
```

和：

```text
Process B
0x400000
```

完全可能同时存在。

原因是：

```text
它们使用不同的页表
```

例如：

```text
Process A Page Table

VA 0x400000
    │
    ▼
Physical Page A
```

而：

```text
Process B Page Table

VA 0x400000
    │
    ▼
Physical Page B
```

因此：

```text
Virtual Address
```

只有结合：

```text
当前 Address Space / Page Table
```

才具有完整意义。

---

## 57. CR3 是什么？

在 x86 架构中，有一个很重要的寄存器：

```text
CR3
```

粗略理解：

> CR3 帮助 CPU 找到当前地址空间的顶层页表。

可以先理解成：

```text
CR3
 │
 ▼
PML4 / PGD
 │
 ▼
...
 │
 ▼
PTE
```

进程切换时：

```text
Process A
    │
    ▼
Scheduler
    │
    ▼
Process B
```

CPU 不只是要切换：

```text
General Registers
Instruction Pointer
Stack
```

还必须保证地址翻译切换到：

```text
Process B 的 Address Space
```

因此进程上下文切换和页表也密切相关。

---

## 58. Context Switch 与 TLB

如果每次：

```text
Process A → Process B
```

都完全清空 TLB，会产生较大性能损失。

现代 CPU 因此还有：

```text
ASID
PCID
```

等机制，帮助区分不同地址空间的 TLB Translation。

对于 x86，可以进一步学习：

```text
PCID
Process-context Identifier
```

其目标之一就是减少上下文切换时不必要的 TLB Flush。

---

## 59. Huge Page 是什么？

目前一直以：

```text
4 KiB
```

为例。

但 CPU 还支持更大的页面。

常见：

```text
2 MiB
1 GiB
```

等。

这类页面通常称为：

```text
Huge Page
Large Page
```

---

## 60. 为什么需要 Huge Page？

假设有：

```text
1 GiB Memory
```

如果使用 4 KiB：

```text
1 GiB / 4 KiB
=
262144 Pages
```

意味着需要大量：

```text
PTE
TLB Entries
```

如果使用：

```text
2 MiB Page
```

那么：

```text
1 GiB / 2 MiB
=
512 Pages
```

数量大幅下降。

因此 Huge Page 的一个重要价值是：

```text
减少 Page Table Size
减少 TLB Pressure
提高某些大内存工作负载的地址翻译效率
```

---

## 61. Huge Page 不一定走到普通 PTE

普通 4 KiB 页面可能：

```text
PGD
 ↓
PUD
 ↓
PMD
 ↓
PTE
 ↓
4 KiB Page
```

但 2 MiB Huge Page 可以在更高层级直接终止：

```text
PGD
 ↓
PUD
 ↓
PMD
 ↓
2 MiB Huge Page
```

不继续进入普通的 4 KiB PTE Table。

类似地，更大的页面可以在更高一级完成映射。

---

## 62. Transparent Huge Pages

Linux 还有：

```text
THP
Transparent Huge Pages
```

其目标是：

> 尽量让程序在无需显式管理 Huge Page 的情况下获得大页带来的部分性能收益。

但是 THP 也会带来：

```text
Memory Compaction
Page Allocation Latency
Memory Fragmentation
不同 workload 下的性能波动
```

等问题。

因此生产环境中经常需要根据工作负载决定 THP 策略。

---

## 63. PTE 与 mprotect

例如：

```c
mprotect(addr, len, PROT_READ);
```

Linux 的软件层会首先修改：

```text
VMA Permission
```

与此同时，为了真正让 CPU 强制执行权限变化，还需要处理相应 Page Table Permission。

例如原来：

```text
PTE Writable = 1
```

修改后：

```text
PTE Writable = 0
```

然后：

```text
invalidate stale TLB translation
```

所以可以粗略理解：

```text
mprotect
   │
   ▼
VMA Permissions
   │
   ▼
Page Table / PTE Permissions
   │
   ▼
TLB Update / Invalidate
   │
   ▼
CPU Enforces New Permission
```

---

## 64. 为什么只改 VMA 不够？

因为 CPU 并不会在每次访问内存时调用 Linux：

```text
“请问这个 VMA 能不能写？”
```

如果每次都进入内核，性能无法接受。

真正普通的内存访问必须由硬件高速完成：

```text
CPU
 ↓
TLB / MMU
 ↓
PTE Permission
```

所以：

```text
VMA
```

是 Linux 的高层语义。

而：

```text
PTE
```

是硬件能够执行的页级权限。

---

## 65. PTE 权限和 VMA 权限是不是总是完全一致？

概念上：

```text
PTE 不能突破 VMA 所允许的语义
```

但实际实现并不意味着：

```text
每个 PTE 的 bit
```

都必须在所有时刻机械地完全等于 VMA。

Linux 可能为了实现：

```text
COW
Dirty Tracking
NUMA Balancing
Memory Management
```

临时使用更加受限的 PTE 权限。

例如：

```text
VMA = Writable
```

但一个具体 PTE 可能暂时：

```text
Read-only
```

原因是：

```text
COW
```

写入时通过：

```text
Page Fault
```

再恢复真正可写的私有页面。

这是一个非常重要的理解：

> **VMA 描述“理论上这片区域允许什么”，PTE 还可能为了实现 Linux 内部机制而暂时更严格。**

---

## 66. PTE 为什么会涉及安全？

页表权限是进程内存隔离的重要硬件基础。

例如：

```text
Kernel Memory
```

不应该被 User Mode 随意访问。

例如：

```text
Code Page
r-x
```

一般不应该直接写。

例如：

```text
Stack
rw-
```

通常不应该执行。

可以形成：

```text
               PTE Permissions

Code        Read + Execute
Data        Read + Write
Heap        Read + Write
Stack       Read + Write
Kernel      Supervisor Only
```

这也是：

```text
W^X
DEP
NX
User/Supervisor Protection
```

等安全思想的基础之一。

---

## 67. 页表本身存在哪里？

这是一个经常出现的疑问：

> 页表也是内存数据，那么页表本身存在哪里？

答案是：

```text
Page Table 本身也存放在 Physical Memory 中
```

也就是说：

```text
RAM
├── Application Data Pages
├── File Cache Pages
├── Kernel Data
├── Page Table Pages
└── ...
```

Page Table 自身也是要占用内存的。

因此：

```text
大量小页面映射
```

不仅增加：

```text
TLB Pressure
```

也会增加：

```text
Page Table Memory Overhead
```

---

## 68. 页表本身也是按 Page 分配的吗？

通常页表层级的数据结构，本身也可以按页面组织。

例如：

```text
4 KiB Page Table Page
```

如果一个 Entry：

```text
8 Bytes
```

则：

```text
4096 / 8
=
512 Entries
```

这也是为什么经典 x86-64 地址拆分经常看到：

```text
9 bits per level
```

因为：

```text
2^9 = 512
```

---

## 69. Page Table Memory 为什么值得关注？

假设一个进程拥有非常大量的离散映射：

```text
很多 4 KiB Pages
```

即便 Physical Memory 使用量看起来合理，页表本身也可能消耗不少内存。

所以 Linux 中会统计：

```text
PageTables
```

相关内存消耗。

在：

```text
/proc/meminfo
```

等地方可以看到相关指标。

这在：

```text
大内存服务
大量进程
虚拟机
数据库
AI workload
```

中可能非常值得关注。

---

## 70. 多级页表为什么能节省页表内存？

假设进程虚拟地址空间看起来非常大：

```text
128 TiB
```

但实际上只用：

```text
几百 MiB
```

多级页表允许：

```text
未使用地址空间
```

不继续分配下级 Page Table。

例如：

```text
PGD
├── Code
│   └── ...
├── Heap
│   └── ...
├── Shared Libraries
│   └── ...
├── Stack
│   └── ...
└── Vast Empty Regions
```

大部分：

```text
Vast Empty Regions
```

根本没有对应下级页表。

---

## 71. 一个典型进程虚拟地址空间

简单理解：

```text
High Address
+------------------------------+
|           Stack              |
|              ↓               |
|                              |
|           mmap area          |
| shared libraries / mappings  |
|                              |
|              ↑               |
|            Heap              |
+------------------------------+
|            .bss              |
|            .data             |
|            .rodata           |
|            .text             |
+------------------------------+
Low Address
```

每个实际使用的页面，最终都需要通过页表机制让 CPU 完成地址翻译。

---

## 72. PTE 与 munmap

假设：

```c
munmap(addr, len);
```

Linux 需要：

```text
删除 / 调整 VMA
```

同时还需要处理：

```text
对应 Page Table Entries
```

例如：

```text
Before:

VA
 ↓
PTE
 ↓
Physical Page
```

`munmap()` 后：

```text
VA
 ↓
No Valid Mapping
```

相应 PTE 被清除后，还要考虑：

```text
Physical Page Reference
Page Cache / Anonymous Page Lifetime
TLB Invalidation
```

所以 `munmap()` 远不只是：

```text
删除一个软件范围
```

它还会真正影响 Page Table。

---

## 73. PTE 与 Page Reclaim

Linux 内存不足时，需要：

```text
Memory Reclaim
```

候选页面可能包括：

```text
File-backed Page
Anonymous Page
```

Linux 需要知道：

```text
Page 最近是否被访问
Page 是否 Dirty
Page 能否丢弃
Page 是否需要写回
Page 是否可以 Swap
```

PTE 中的：

```text
Accessed
Dirty
```

等信息可以成为整个回收体系的一部分。

因此：

```text
PTE
```

不仅和 CPU 地址翻译有关，也和：

```text
Linux Page Reclaim
```

密切相关。

---

## 74. File-backed Page 如何回收？

如果一个：

```text
Clean File-backed Page
```

来自某个文件：

```text
File
 ↓
Page Cache
```

并且没有未写回的修改。

Linux 可以：

```text
直接丢弃 Physical Page
```

因为以后需要时还能：

```text
重新从 File 读取
```

对应 PTE 则需要被取消或调整。

以后访问：

```text
Page Fault
```

再重新建立映射。

---

## 75. Anonymous Page 如何回收？

Anonymous Memory：

```text
Heap
Stack
MAP_ANONYMOUS
```

没有天然对应：

```text
Filesystem File
```

因此不能简单：

```text
丢掉，之后再从原文件读取
```

如果需要回收，常见选择是：

```text
Swap Out
```

于是：

```text
Present PTE
```

可能转化为表示 Swap 状态的：

```text
Non-present PTE
```

---

## 76. PTE 与 cgroup Memory

cgroup Memory Controller 控制的是：

```text
某个 cgroup 能使用多少内存资源
```

但它并不会替代：

```text
Virtual Memory
Page Table
PTE
```

容器里的普通 Linux 进程仍然拥有正常的：

```text
mm_struct
VMA
Page Tables
PTEs
```

可以理解：

```text
Container Process
       │
       ├── Namespaces
       │
       ├── cgroup limits
       │
       └── Normal Linux MM
               │
               ▼
             VMAs
               │
               ▼
          Page Tables
               │
               ▼
              PTE
```

cgroup 负责：

```text
资源控制和计费
```

PTE 负责：

```text
地址翻译和页面权限
```

二者属于不同层次。

---

## 77. 一个容器 OOM 和 PTE 有什么关系？

假设容器 cgroup 设置：

```text
memory.max = 1 GiB
```

进程申请：

```text
10 GiB Virtual Memory
```

不一定马上 OOM。

因为：

```text
Virtual Address Reservation
```

和：

```text
Physical Memory Commitment / Usage
```

不同。

随着进程真正访问页面：

```text
Page Fault
 ↓
Allocate Physical Page
 ↓
Install PTE
 ↓
Memory Charged to cgroup
```

实际内存不断增加。

当达到：

```text
memory.max
```

并且无法继续回收时，才可能进入：

```text
cgroup OOM
```

所以：

```text
VMA / mmap Size
```

并不能直接代表：

```text
Resident Memory
```

---

## 78. PTE 与 gVisor 为什么相关？

gVisor 给 Sandbox 内应用提供类似 Linux 的用户空间语义。

Sandbox Application 仍然会执行：

```text
mmap
munmap
mprotect
brk
fork-like operation
shared memory
page fault related behavior
```

gVisor 需要维护：

```text
Sandbox Virtual Memory Semantics
```

但 gVisor 自己又运行在：

```text
Host Linux
```

因此可以粗略理解成：

```text
Sandbox Application
        │
        │ Guest-like Virtual Memory Semantics
        ▼
gVisor Memory Manager
        │
        │ Host Memory Mapping
        ▼
Host Linux Process Address Space
        │
        ▼
Host Linux Page Tables
        │
        ▼
Host PTEs
        │
        ▼
Hardware MMU
```

也就是说，学习 PTE 能帮助理解：

```text
gVisor 中一层软件内存模型
```

最终如何借助：

```text
Host Linux + Hardware MMU
```

落地。

---

## 79. PTE 在不同 CPU 架构上是否一样？

不一样。

例如：

```text
x86-64
ARM64
RISC-V
```

都有虚拟内存和页表，但：

```text
PTE Bit Layout
Page Table Levels
Permission Bits
Architecture-specific Semantics
```

都可能不同。

所以 Linux 内核不能简单在通用代码里写：

```c
if (pte & (1ULL << 1)) {
    ...
}
```

然后认为所有架构都一样。

---

## 80. Linux 为什么要抽象 pte_t？

Linux 会定义架构相关抽象类型：

```c
pte_t
pmd_t
pud_t
p4d_t
pgd_t
```

并提供大量辅助函数，例如概念上的：

```c
pte_present()
pte_write()
pte_dirty()
pte_young()
pte_pfn()
```

以及修改页表相关接口。

这样：

```text
Linux Generic MM Code
         │
         ▼
Page Table Abstraction
         │
    ┌────┼─────┐
    ▼    ▼     ▼
   x86  ARM64 RISC-V
```

Linux 可以实现大量通用 MM 逻辑，而架构层负责具体硬件格式。

---

## 81. PTE 的硬件结构大概是什么样？

以 x86-64 为例，一条页表 Entry 常见是：

```text
64 bits
```

概念上可以理解成：

```text
63                                               0
+------------------------------------------------+
| Flags | Physical Frame Information | Flags ... |
+------------------------------------------------+
```

其中通常包含：

```text
Present
Read/Write
User/Supervisor
Accessed
Dirty
NX
Global
Physical Address Bits
...
```

现在不建议优先背每个 bit 的具体位置。

更重要的是先理解：

```text
哪些 bit 控制什么语义
```

等真正读：

```text
Intel SDM
AMD Manual
Linux arch/x86
```

时再研究具体 Bit Layout。

---

## 82. Page Fault 发生后 CPU 做什么？

非常粗略地说：

```text
用户程序执行内存指令
        │
        ▼
      MMU
        │
        ▼
发现 PTE 问题
        │
        ▼
CPU 产生 Page Fault Exception
        │
        ▼
切换进入 Kernel
        │
        ▼
Linux Page Fault Handler
```

CPU 还会向内核提供与 Fault 有关的信息，例如概念上的：

```text
Fault Address
Fault Reason
Read / Write
User / Kernel
Present / Protection
```

然后 Linux 决定如何处理。

---

## 83. Linux Page Fault Handler 要判断什么？

Page Fault 进入 Linux 后，大致需要回答：

```text
1. Fault Address 属于某个合法 VMA 吗？
2. 访问类型合法吗？
3. PTE 当前是什么状态？
4. 是 Anonymous Fault 吗？
5. 是 File-backed Fault 吗？
6. 是 COW 吗？
7. 是 Swap 吗？
8. 是否可以建立新的 PTE？
9. 是否应该发送 SIGSEGV？
```

可以抽象成：

```text
Page Fault
    │
    ▼
Find VMA
    │
    ├── Not Found ──────► SIGSEGV
    │
    ▼
Check Permission
    │
    ├── Invalid ────────► SIGSEGV
    │
    ▼
Inspect Mapping State
    │
    ├── Anonymous
    ├── File-backed
    ├── COW
    ├── Swap
    └── ...
    │
    ▼
Resolve Fault
    │
    ▼
Install / Update PTE
    │
    ▼
Retry Instruction
```

---

## 84. Page Fault 和 SIGSEGV 的区别

这两个概念不要直接画等号。

错误理解：

```text
Page Fault = SIGSEGV
```

正确关系：

```text
Page Fault
    │
    ▼
Linux 判断
    │
    ├── 可以修复
    │      │
    │      ▼
    │   Resume
    │
    └── 无法合法修复
           │
           ▼
        SIGSEGV
```

所以：

```text
Page Fault
```

是：

```text
CPU / MMU 异常机制
```

而：

```text
SIGSEGV
```

是：

```text
Linux 最终可能向进程发送的信号
```

两者层次不同。

---

## 85. PTE、Page Table、VMA、Page、struct page 一次区分

这是学习 Linux MM 时最容易混淆的一组概念。

| 概念            | 含义                             |
| --------------- | -------------------------------- |
| Virtual Address | 程序看到的地址                   |
| Virtual Page    | 虚拟地址空间中的一个页面         |
| VMA             | Linux 描述一片虚拟地址区间的对象 |
| Page Table      | CPU 地址翻译所使用的分级数据结构 |
| PTE             | 页表中的一条具体页级映射         |
| PFN             | Physical Page Frame Number       |
| Physical Page   | RAM 中实际的页面                 |
| `struct page`   | Linux 对物理页面的软件管理结构   |
| TLB             | CPU 对地址翻译结果的缓存         |

可以画成：

```text
Process Virtual Address Space
            │
            ├────────────► VMA
            │
            ▼
      Virtual Address
            │
            ▼
           TLB
            │ miss
            ▼
       Page Table
            │
            ▼
           PTE
            │
            ▼
           PFN
            │
            ▼
     Physical Page
            │
            ▼
       struct page
```

---

## 86. PTE 和 Page Table 的关系

Page Table 是整体。

PTE 是其中一条 Entry。

类比：

```text
Page Table
=
一本电话号码簿
```

而：

```text
PTE
=
电话号码簿里的某一条记录
```

比如：

```text
张三 → 138xxxx
李四 → 139xxxx
王五 → 136xxxx
```

每一条记录类似一个 Entry。

因此：

```text
Page Table
contains many Page Table Entries
```

---

## 87. 一个容易混淆的命名问题

“PTE”有时会被不同上下文以不同粒度使用。

严格硬件角度：

```text
Page Table Entry
```

就是某一级 Page Table 中的 Entry。

Linux 语境又经常把：

```text
pte_t
```

用于最底层普通页映射。

因此看文档时要判断上下文：

```text
PTE
```

是在泛指：

```text
页表 Entry
```

还是特指：

```text
最低一级 4 KiB Page Table Entry
```

---

## 88. 一个完整 mmap + Page Fault + PTE 模型

把目前内容全部串起来：

```text
Userspace
   │
   │ mmap()
   ▼
Linux Kernel
   │
   ▼
Create / Update VMA
   │
   ▼
Return to Userspace
   │
   │ first memory access
   ▼
CPU
   │
   ▼
TLB
   │ miss
   ▼
Page Table Walk
   │
   ▼
PTE Missing / Invalid
   │
   ▼
Page Fault Exception
   │
   ▼
Linux Kernel
   │
   ▼
Find VMA
   │
   ▼
Check Permission
   │
   ▼
Determine Fault Type
   │
   ├── Anonymous
   ├── File-backed
   ├── COW
   └── Swap
   │
   ▼
Obtain Physical Page
   │
   ▼
Install / Update PTE
   │
   ▼
Update / Invalidate TLB if needed
   │
   ▼
Return
   │
   ▼
Retry Faulting Instruction
   │
   ▼
Success
```

这就是 Linux 虚拟内存最核心的一条执行链。

---

## 89. Anonymous Memory、File-backed Memory 与 PTE

Linux 用户态内存可以先粗略分：

```text
Virtual Memory
│
├── Anonymous Memory
│   ├── Heap
│   ├── Stack
│   └── MAP_ANONYMOUS
│
└── File-backed Memory
    ├── Executable
    ├── Shared Library
    └── File mmap
```

最终都需要：

```text
Virtual Address
      │
      ▼
     PTE
      │
      ▼
Physical Page
```

但 Physical Page 的来源不同。

---

### Anonymous

```text
VA
 ↓
PTE
 ↓
Anonymous Physical Page
```

内存压力下：

```text
可能 Swap
```

---

### File-backed

```text
VA
 ↓
PTE
 ↓
Page Cache Page
 ↓
File
```

内存压力下，Clean Page 往往可以直接丢弃，以后重新读取。

---

## 90. PTE 与共享库

例如两个进程都加载：

```text
libc.so
```

文件中的只读代码页可以通过 Page Cache 共享。

例如：

```text
Process A
   │
   ▼
 PTE A
   │
   └───────────┐
               ▼
         libc Code Page
               ▲
   ┌───────────┘
   │
 PTE B
   │
Process B
```

于是虽然：

```text
两个进程拥有独立虚拟地址空间
```

但完全可以：

```text
共享某些 Physical Pages
```

这就是：

```text
Virtual Memory Isolation
```

和：

```text
Physical Memory Sharing
```

可以同时成立的原因。

---

## 91. PTE 与 MAP_SHARED

如果：

```c
mmap(..., MAP_SHARED, ...)
```

多个进程可以让不同的虚拟地址：

```text
Process A VA
Process B VA
```

通过：

```text
不同 PTE
```

映射到相同物理页。

于是：

```text
A 修改页面
```

B 可以看到对应共享内容变化。

概念：

```text
VA A ──► PTE A ──┐
                 │
                 ▼
            Shared Page
                 ▲
                 │
VA B ──► PTE B ──┘
```

---

## 92. PTE 与 MAP_PRIVATE

`MAP_PRIVATE` 的典型语义则常结合：

```text
Copy-on-Write
```

最开始：

```text
多个映射
```

可以共享同一个 File-backed Page。

当某个映射发生写：

```text
Write Fault
```

Linux 可以创建一个：

```text
Private Anonymous Copy
```

并修改该进程 PTE：

```text
Before:

PTE
 ↓
Shared File Page
```

变成：

```text
After Write Fault:

PTE
 ↓
Private Anonymous Page
```

这再次说明：

```text
VMA + PTE + Page Fault + Page Cache
```

共同实现了 `mmap()` 的高级语义。

---

## 93. 为什么说 PTE 是“连接虚拟世界和物理世界的桥梁”？

用户程序工作在：

```text
Virtual Address Space
```

而真实 RAM 工作在：

```text
Physical Address Space
```

PTE 位于：

```text
Virtual
   │
   ▼
  PTE
   │
   ▼
Physical
```

它同时决定：

```text
映射到哪里
```

和：

```text
允许怎样访问
```

所以 PTE 可以看成：

> 虚拟地址空间与真实物理内存之间最核心的页级连接点之一。

---

## 94. 一个“酒店房间”类比

可以把整个系统想成一间大型酒店。

### Virtual Address

房客看到：

```text
房间号 1208
```

这就是：

```text
Virtual Address
```

---

### Virtual Page

房间所在的一组固定编号空间：

```text
Virtual Page
```

---

### Physical Page

酒店后台真正使用的：

```text
物理房间 #9287
```

---

### PTE

酒店管理系统记录：

```text
虚拟房间 1208
→
物理房间 9287
```

并且：

```text
是否允许入住
是否允许修改
是否允许执行
```

---

### Page Table

整套：

```text
虚拟房间号 → 物理房间
```

的登记系统。

---

### MMU

前台自动查房系统。

---

### TLB

前台最近查询过的：

```text
快速缓存
```

---

### Page Fault

前台查询：

```text
虚拟房间 1208
```

发现当前登记不能直接完成。

于是通知：

```text
酒店管理者
=
Linux Kernel
```

管理者检查：

```text
这个房间预订是否合法？
```

如果合法：

```text
分配物理房间
更新登记
```

如果非法：

```text
拒绝
```

对应程序世界里可能最终：

```text
SIGSEGV
```

---

## 95. 一个更完整的 Linux 内存知识地图

```text
                         Process
                            │
                            ▼
                       mm_struct
                            │
              ┌─────────────┴─────────────┐
              │                           │
              ▼                           ▼
             VMA                      Page Tables
              │                           │
              │                     PGD / P4D
              │                           │
              │                          PUD
              │                           │
              │                          PMD
              │                           │
              │                          PTE
              │                           │
              │                           ▼
              │                          PFN
              │                           │
              │                           ▼
              │                     Physical Page
              │                           │
        ┌─────┴──────┐             ┌─────┴───────┐
        │            │             │             │
    Anonymous     File-backed    struct page   ...
        │            │
        ▼            ▼
       Swap       Page Cache
                       │
                       ▼
                     File
```

CPU 一侧：

```text
CPU
 │
 │ Virtual Address
 ▼
TLB
 │
 │ Miss
 ▼
Page Table Walk
 │
 ▼
PTE
 │
 ├── Valid ────────► Physical Address
 │
 └── Invalid
       │
       ▼
   Page Fault
       │
       ▼
 Linux Kernel
```

---

## 96. PTE 在整个内存生命周期中的位置

可以从页面完整生命周期看：

```text
mmap / malloc
     │
     ▼
Virtual Address Range
     │
     ▼
VMA
     │
     ▼
First Access
     │
     ▼
Page Fault
     │
     ▼
Physical Page Allocation / Page Cache Lookup
     │
     ▼
PTE Installed
     │
     ▼
TLB Cached
     │
     ▼
Normal Access
     │
     ├── Read
     ├── Write
     └── Execute
     │
     ▼
Memory Pressure
     │
     ├── Reclaim File Page
     └── Swap Anonymous Page
     │
     ▼
PTE Removed / Changed
     │
     ▼
Future Access
     │
     ▼
Page Fault Again
```

PTE 几乎贯穿页面从：

```text
建立
→
使用
→
权限变化
→
回收
→
重新装入
```

的整个生命周期。

---

## 97. 学 Linux MM 源码时会看到什么？

继续进入 Linux 源码后，会频繁遇到：

```c
pte_t
pmd_t
pud_t
p4d_t
pgd_t
```

以及类似：

```c
pte_present()
pte_write()
pte_dirty()
pte_young()
pte_pfn()
```

还会看到：

```text
Page Fault Handler
VMA Lookup
Page Allocation
Anonymous Fault
File Fault
COW Fault
Swap Fault
TLB Flush
```

相关逻辑。

建议此时不要一开始就背所有函数。

更应该持续问：

```text
当前是在操作哪个层级？

VMA？
PTE？
Physical Page？
Page Cache？
Swap？
TLB？
```

只要分清层级，大部分 MM 源码就容易很多。

---

## 98. 阅读源码时的思维框架

看到某一段内存管理代码，可以依次问：

#### 问题 1

这是：

```text
Virtual Address Range
```

层面的操作吗？

如果是，可能涉及：

```text
VMA
```

---

#### 问题 2

这是：

```text
Page Mapping
```

层面的操作吗？

可能涉及：

```text
PTE / PMD
```

---

#### 问题 3

这是：

```text
Physical Page
```

管理吗？

可能涉及：

```text
struct page
Page Allocator
LRU
```

---

#### 问题 4

这是文件页吗？

可能涉及：

```text
Page Cache
Address Space
File Mapping
```

---

#### 问题 5

这是匿名页吗？

可能涉及：

```text
Anonymous Memory
COW
Swap
```

---

#### 问题 6

修改了 PTE 吗？

如果修改了，继续考虑：

```text
TLB 是否需要同步？
```

这个思维框架对阅读 Linux MM 源码非常有用。

---

## 99. 常见错误理解

### 99.1 “虚拟地址就是 RAM 地址”

错误。

正确：

```text
Virtual Address
 ↓
Translation
 ↓
Physical Address
```

---

### 99.2 “mmap 成功后所有物理内存都已经分配”

错误。

大量 `mmap()` 使用：

```text
Demand Paging
```

可能只是先建立 VMA。

---

### 99.3 “有 VMA 就一定有 Present PTE”

错误。

例如：

```text
1 GiB VMA
```

可能只有少量页面真正建立 Present PTE。

---

### 99.4 “Page Fault 就是程序崩溃”

错误。

大量正常内存操作都可能使用 Page Fault。

---

### 99.5 “Page Fault 就等于 SIGSEGV”

错误。

只有无法合法修复的 Fault 才可能最终导致 SIGSEGV。

---

### 99.6 “Page Cache 就是 PTE”

错误。

Page Cache 是：

```text
File Data Cache
```

PTE 是：

```text
VA → Page Mapping
```

---

### 99.7 “一个 Physical Page 只能属于一个进程”

错误。

不同 PTE 可以映射相同 Physical Page。

---

### 99.8 “PTE 直接保存 struct page 指针”

通常不是这样。

硬件 PTE 更接近：

```text
PFN + Permission / State Bits
```

---

### 99.9 “TLB 就是页表”

错误。

```text
Page Table = 内存中的映射结构
TLB        = CPU 中地址翻译缓存
```

---

### 99.10 “TLB 就是 L1 Cache”

错误。

```text
TLB      → Cache Translation
L1 Cache → Cache Data / Instructions
```

---

## 100. 最需要记住的核心结论

如果暂时不深入源码，先牢牢记住下面这些。

### 第一

> **PTE = Page Table Entry，页表中的一条页级映射记录。**

---

### 第二

PTE 最核心的功能：

```text
Virtual Page
      │
      ▼
Physical Page Frame
```

---

### 第三

PTE 不只是地址，还包含：

```text
Present
Writable
User
NX
Accessed
Dirty
...
```

---

### 第四

CPU 普通内存访问不会去读取 Linux 的：

```c
struct vm_area_struct
```

CPU 真正依靠的是：

```text
MMU + Page Table + PTE + TLB
```

---

### 第五

VMA 和 PTE 是不同层级：

```text
VMA
=
Region-level rule

PTE
=
Page-level mapping
```

---

### 第六

```text
VMA exists
```

并不意味着：

```text
Physical Page exists
```

也不意味着：

```text
Present PTE exists
```

---

### 第七

PTE 不存在或权限不允许时：

```text
CPU
→
Page Fault
```

---

### 第八

Linux 可以利用 Page Fault 实现：

```text
Demand Paging
Anonymous Allocation
File mmap
COW
Swap In
```

---

### 第九

Page Fault 不一定是错误：

```text
Fault
→ Kernel
→ Repair
→ Retry
```

是非常正常的执行路径。

---

### 第十

TLB 是：

```text
Address Translation Cache
```

用于减少完整 Page Table Walk。

---

### 第十一

修改 PTE 后，需要注意：

```text
stale TLB entries
```

因此会涉及：

```text
TLB Flush / Invalidate
```

---

### 第十二

PTE 和 Page Cache 的关系：

```text
PTE
→
Page Cache Physical Page
```

但：

```text
PTE != Page Cache
```

---

### 第十三

PTE 和 `struct page`：

```text
PTE
→
PFN
→
Physical Page
↔
struct page
```

它们解决的是不同层次的问题。

---

### 第十四

COW 的核心是：

```text
Shared Page
+
Read-only PTE
+
Write Page Fault
+
Copy Page
+
Update PTE
```

---

### 第十五

Swap 的核心路径之一：

```text
Present PTE
→
Swap Out
→
Non-present PTE / Swap Entry
→
Page Fault
→
Swap In
→
New Present PTE
```

---

## 101. 最终建立的完整心智模型

最后，可以把 PTE 放在整个 Linux 内存体系中：

```text
Application
    │
    ▼
Virtual Address
    │
    ▼
Address Space
    │
    ▼
VMA
    │
    │ describes legal region
    │
    ▼
CPU Memory Access
    │
    ▼
TLB
    │
    ├── Hit
    │
    └── Miss
          │
          ▼
   Page Table Walk
          │
          ▼
 PGD → P4D → PUD → PMD → PTE
                         │
              ┌──────────┴───────────┐
              │                      │
           Present               Fault
              │                      │
              ▼                      ▼
             PFN                Linux Kernel
              │                      │
              ▼           ┌──────────┼──────────┐
       Physical Page      │          │          │
              │       Anonymous    File       Swap
              │          Fault     Fault       Fault
              │            │         │          │
              │            ▼         ▼          ▼
              │         Allocate   Page Cache  Swap In
              │            │         │          │
              │            └─────────┼──────────┘
              │                      │
              │                      ▼
              │                  Update PTE
              │                      │
              └──────────────────────┘
```

如果把这张图理解透，很多看似分散的 Linux 内存知识就会开始连起来：

```text
malloc
mmap
VMA
Page Fault
PTE
MMU
TLB
Page Cache
Anonymous Memory
COW
Swap
Memory Reclaim
cgroup Memory
```

它们并不是互相独立的知识点，而是同一个虚拟内存系统不同层级的组成部分。

---

## 102. 推荐的下一阶段学习顺序

学完 PTE 后，非常适合继续按照下面这条路线深入：

```text
Virtual Address
      ↓
Page / PFN
      ↓
Page Table / PTE
      ↓
多级页表
      ↓
MMU
      ↓
TLB
      ↓
Page Fault
      ↓
VMA
      ↓
Demand Paging
      ↓
Anonymous Memory
      ↓
File-backed mmap
      ↓
Page Cache
      ↓
Copy-on-Write
      ↓
Swap Entry / Swap Fault
      ↓
struct page
      ↓
Page Reclaim
      ↓
Linux MM 源码
```

其中下一步尤其推荐单独深入：

```text
Linux Page Fault
```

重点研究：

1. CPU 为什么以及如何触发 Page Fault。
2. Fault Address 是如何传给 Linux 的。
3. Linux 如何找到对应 VMA。
4. 如何判断 Read / Write / Execute 权限。
5. Anonymous Page Fault 如何分配页面。
6. File-backed mmap Fault 如何进入 Page Cache。
7. COW Write Fault 如何复制页面。
8. Swap Fault 如何重新加载页面。
9. Linux 如何建立或修改 PTE。
10. 为什么修改 PTE 后需要处理 TLB。
11. Fault 无法修复时如何最终产生 SIGSEGV。
12. 这些逻辑在 Linux MM 源码中分别位于哪里。

掌握这部分之后，就可以真正把：

```text
mmap
→
VMA
→
Page Fault
→
PTE
→
Physical Page
→
Page Cache / Swap
```

这一整条 Linux 虚拟内存主线彻底串起来。
