---
title: 'Linux Page Cache 与 cgroup OOM：从文件缓存到容器内存回收'
description: 沿 buffered I/O、回写和回收路径理解文件缓存，结合 cgroup v2 的内存统计定位容器 OOM。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux Kernel · Memory Management Concepts'
    url: https://docs.kernel.org/6.12/admin-guide/mm/concepts.html
    revision: v6.12
  - label: 'Linux Kernel · Page Cache'
    url: https://docs.kernel.org/6.12/mm/page_cache.html
    revision: v6.12
  - label: 'Linux Kernel · cgroup v2 Memory Controller'
    url: https://docs.kernel.org/6.12/admin-guide/cgroup-v2.html#memory
    revision: v6.12
  - label: 'Linux Kernel · VFS address_space'
    url: https://docs.kernel.org/6.12/filesystems/vfs.html#the-address-space-object
    revision: v6.12
---

## 文档目标

这篇文档用于建立一套完整、通俗且能够继续深入 Linux 内核源码的认知模型，重点回答以下问题：

1. 什么是 page cache，为什么 Linux 需要它。
2. 普通文件读取、写入和 `mmap` 如何使用 page cache。
3. clean、dirty、writeback 分别表示什么。
4. page cache 与匿名内存有什么区别。
5. page cache 为什么会被 memory cgroup 统计。
6. page cache 是否会导致容器或 cgroup OOM。
7. 什么情况下 page cache 容易回收，什么情况下不容易回收。
8. 如何通过 cgroup v2 接口分析真实的 OOM 问题。

本文以普通 buffered I/O、常见文件系统和 cgroup v2 为主要口径。`O_DIRECT`、特殊文件系统、内核配置以及不同内核版本可能改变具体路径；需要做版本精确判断时，应回到 pinned source 和对应的内核文档。

虚拟地址如何经页表映射到内存，见 [Linux 页表与 PTE](../linux-page-tables/)。匿名页换出、`memory.swap.max` 和 swap thrashing 另见 [Linux Swap](../linux-swap/)。

gVisor writable overlay 的后端选择可参考 [容器的可写层](../container-runtime-overlay-storage/)，shmem 与容器内存记账见 [Linux tmpfs 与 shmem](../tmpfs-and-shmem/)。

---

## 1. 先给出核心结论

**Page cache 是 Linux 使用物理内存缓存文件内容的一套机制。**

它的核心目标是：

> 用速度更快的内存访问，替代速度更慢的磁盘访问。

启用 memory cgroup 后，page cache 会被计入对应 cgroup 的内存使用量，因此它确实可能参与触发 cgroup OOM。

但是，不能简单地认为：

```text
page cache 很大
    = 内存泄漏
    = 一定会发生 OOM
```

更准确的判断是：

```text
page cache 很大
    ≠ 一定有问题

page cache + cgroup 内存上限 + 无法及时回收
    = 可能发生 cgroup OOM
```

Linux 通常会先尝试回收较冷的文件缓存。只有当新的内存分配触碰 cgroup 硬限制，并且内核无法回收到足够内存时，才可能进入 memcg OOM。

---

## 2. 为什么需要 page cache

假设磁盘上有一个 1 GiB 文件：

```text
/data/model.bin
```

程序连续读取它两次。

如果每次都直接访问磁盘：

```text
程序
  │
  ├── 第一次读取 ──> 磁盘
  │
  └── 第二次读取 ──> 磁盘
```

性能会很差，因为磁盘、SSD 的访问延迟通常远高于内存。

Linux 会在第一次读取时，把读取到的文件数据保留在内存中：

```text
第一次读取

程序调用 read()
       │
       ▼
查询 Page Cache
       │
       ├── 没有缓存
       │
       ▼
从磁盘读取数据
       │
       ▼
把数据放入 Page Cache
       │
       ▼
复制给用户程序
```

第二次再读取同一部分文件时：

```text
第二次读取

程序调用 read()
       │
       ▼
查询 Page Cache
       │
       ├── 命中缓存
       │
       ▼
直接从内存返回
```

这就是 page cache 最基础的价值。

---

## 3. Page cache 缓存的到底是什么

Page cache 缓存的是：

> 某个文件在某个偏移范围内的数据。

假设文件大小为 16 KiB，系统页大小为 4 KiB，可以先把它理解为四段：

```text
文件 /data/a.log

0 KiB  ──  4 KiB
4 KiB  ──  8 KiB
8 KiB  ── 12 KiB
12 KiB ── 16 KiB
```

它在内核中的缓存关系可以粗略画成：

```text
Page Cache

文件 a.log
├── index 0 -> 文件偏移 0~4 KiB
├── index 1 -> 文件偏移 4~8 KiB
├── index 2 -> 文件偏移 8~12 KiB
└── index 3 -> 文件偏移 12~16 KiB
```

现代 Linux 内核越来越多地使用 `folio` 管理 page cache。

初学阶段可以先这样理解：

- page：传统的物理内存页管理单位。
- folio：内核用于统一管理一个或多个连续 page 的更高层对象。
- page cache 本质不变：仍然是在内存中缓存文件的数据。

在 VFS 和文件系统层面，一个 inode 通常通过 `address_space` 组织它所对应的 page cache。

简化关系如下：

```text
inode
  │
  ▼
address_space
  │
  ▼
文件不同偏移对应的 folio/page
```

---

## 4. Page cache 不是进程私有内存

这是理解 page cache 的关键。

Page cache 并不是简单的：

```text
进程 A 有一份文件缓存
进程 B 又有一份相同文件缓存
```

更接近下面的模型：

```text
文件 + 文件偏移
       │
       ▼
内核中的一份 Page Cache
```

如果两个进程读取同一个文件的相同区域：

```text
Process A ─┐
           ├──> 同一份文件 Page Cache
Process B ─┘
```

它们通常可以共享同一份物理缓存页。

例如：

```text
进程 A 首先读取 /data/model.bin 的前 4 KiB
    ↓
内核把这部分数据装入 Page Cache

进程 B 随后读取相同区域
    ↓
直接命中已有的 Page Cache
```

因此，page cache 具有几个特点：

- 位于内核管理的物理内存中。
- 以文件及文件偏移为核心组织。
- 可被多个进程共享。
- 不属于某个进程的堆。
- `read()` 使用的文件缓存通常不计入调用进程的 RSS；文件 `mmap` 建立的映射页则可能计入进程 RSS/PSS。

---

## 5. 普通文件读取如何经过 page cache

假设程序执行：

```c
read(fd, buffer, 4096);
```

可以把整体路径简化为：

```text
用户程序调用 read()
        │
        ▼
进入 Linux 内核
        │
        ▼
VFS / 文件系统读取路径
        │
        ▼
查询文件对应的 Page Cache
        │
     ┌──┴──┐
     │     │
   命中   未命中
     │     │
     │     ▼
     │   发起磁盘 I/O
     │     │
     │     ▼
     │   数据进入 Page Cache
     │     │
     └──┬──┘
        ▼
复制到用户态 buffer
        │
        ▼
read() 返回
```

### 5.1 Cache hit

如果数据已经在 page cache 中：

```text
Page Cache -> 用户态 buffer
```

通常不需要等待块设备读取。

### 5.2 Cache miss

如果数据不在 page cache 中：

```text
磁盘 -> Page Cache -> 用户态 buffer
```

这次访问延迟通常更高。

### 5.3 Readahead

如果 Linux 观察到程序正在顺序读取文件，可能会进行预读：

```text
程序请求第 1 段
内核同时尝试预读第 2、3、4 段
```

这样程序后续读取时，可能直接命中内存。

预读可以显著提高顺序 I/O 吞吐，但它也可能短时间增加 page cache 占用。

以上是普通 buffered I/O 的模型。使用 `O_DIRECT` 等 direct I/O 路径时，数据传输可以绕过 page cache，不能直接套用上面的命中、回收和记账示意。

---

## 6. 普通文件写入如何经过 page cache

假设程序执行普通 buffered write：

```c
write(fd, buffer, 4096);
```

很多人会误以为：

```text
write() 返回
    =
数据已经持久化到磁盘
```

通常并不是这样。

普通写入路径可以简化为：

```text
用户态 buffer
      │
      ▼
复制到 Page Cache
      │
      ▼
缓存页标记为 Dirty
      │
      ▼
write() 可以返回
      │
      ▼
内核稍后执行 Writeback
      │
      ▼
数据真正写入磁盘
```

完整示意：

```text
Application
    │ write()
    ▼
Page Cache
    │ Dirty
    ▼
Writeback
    │
    ▼
Disk
```

如果应用需要更明确的持久化语义，通常还需要使用：

- `fsync()`
- `fdatasync()`
- `sync_file_range()` 等相关接口

但不同文件系统、块设备和存储缓存还可能影响“已经持久化”的精确定义。

---

## 7. Clean、Dirty 与 Writeback

Page cache 中的文件数据具有不同状态，其可回收性也不同。

### 7.1 Clean page

Clean 表示：

```text
内存中的文件内容 == 后端存储中的文件内容
```

例如程序只是读取文件，没有修改它：

```text
Disk             Page Cache
hello     ==     hello
```

这种缓存通常比较容易回收。

内核可以直接丢弃内存中的副本，因为原始数据还在磁盘中：

```text
丢弃 Clean Page Cache
        │
        ▼
释放物理内存
```

后续再次访问时，重新从文件系统读取即可。

### 7.2 Dirty page

Dirty 表示：

```text
内存中的文件内容 != 后端存储中的文件内容
```

例如：

```text
Disk             Page Cache
hello            world
                  Dirty
```

这种页面不能直接丢弃，否则新写入的数据会丢失。

必须先：

```text
Dirty Page
    │
    ▼
写回磁盘
    │
    ▼
变成 Clean
    │
    ▼
才能安全回收
```

### 7.3 Writeback page

Writeback 表示该缓存页正在被写入后端存储：

```text
Dirty
  │
  ▼
Writeback
  │
  ▼
Clean
```

在 cgroup v2 中，可以通过 `memory.stat` 观察：

```text
file_dirty
file_writeback
```

它们分别大致表示：

- `file_dirty`：已经修改但尚未写回的文件缓存。
- `file_writeback`：正在执行写回的文件缓存。

---

## 8. Page cache 会一直占满内存吗

Linux 的策略通常是：

> 与其让大量物理内存闲置，不如把它用于缓存文件。

例如一台 16 GiB 内存的机器：

```text
应用匿名内存：  4 GiB
内核内存：      1 GiB
Page Cache：    8 GiB
真正空闲：      3 GiB
```

这并不一定表示系统内存紧张。

当其他程序需要更多内存时，Linux 可以回收部分 page cache：

```text
新程序申请内存
      │
      ▼
空闲内存不足
      │
      ▼
回收较冷的 Clean Page Cache
      │
      ▼
把物理页分配给新程序
```

因此，查看 `free -h` 时：

- `free` 很小不一定有问题。
- `available` 往往更有参考意义。

但是必须注意：

> 可回收不等于零成本，也不等于任何时候都能立即回收。

不同类型 page cache 的回收成本不同：

| 类型 | 回收难度 | 主要成本 |
| --- | --: | --- |
| 冷的 clean file page | 较低 | 后续再次访问需要重新读盘 |
| 热点 clean file page | 中等 | 回收后可能快速 refault |
| dirty page | 较高 | 必须先写回存储 |
| writeback page | 较高 | 需要等待正在进行的 I/O |
| tmpfs/shmem | 不能按普通 clean cache 处理 | 有 swap 时可换出；否则通常要由应用释放 |
| pinned/unevictable page | 很高或不能回收 | 被锁页或长期引用 |

---

## 9. Page cache 与匿名内存的区别

Linux 中的用户态内存可以先粗略分为两大类：

### 9.1 Anonymous memory

没有普通文件作为后端的数据，例如：

- 进程堆。
- 进程栈。
- `malloc` / `new` 分配的数据。
- 匿名 `mmap`。
- Go runtime heap。

示例：

```c
char *p = malloc(100 * 1024 * 1024);
```

匿名内存不能像普通 clean 文件缓存一样直接丢弃后从磁盘恢复。

内存压力下，它通常只能：

- 被换出到 swap。
- 由应用主动释放。
- 随进程退出而释放。
- 在无法继续分配时参与 OOM 判定。

### 9.2 File-backed memory

有文件作为后端的数据，例如：

- 普通文件 page cache。
- 文件 `mmap`。
- 可执行文件代码页。
- 动态链接库代码页。

`MAP_PRIVATE` 文件映射被写入后，发生写时复制的那部分会转为匿名内存；因此“文件映射”不等于所有页面始终都是可直接丢弃的 file page。

对于 clean file-backed page，内核通常可以：

```text
删除内存副本
    │
    ▼
保留磁盘文件
    │
    ▼
后续 page fault 时重新读入
```

### 9.3 对比总结

| 特性            | Anonymous memory       | 普通 clean file-backed memory |
| --------------- | ---------------------- | ----------------------------- |
| 是否有文件后端  | 否                     | 是                            |
| 是否能直接丢弃  | 通常不能               | 通常可以                      |
| 回收方式        | swap 或应用释放        | 丢弃后按需重新读取            |
| 常见来源        | heap、stack、匿名 mmap | read、文件 mmap、共享库       |
| cgroup 是否统计 | 是                     | 是                            |

---

## 10. `mmap` 与 page cache

使用文件映射：

```c
mmap(..., fd, ...);
```

并不意味着绕过 page cache。

普通文件 `mmap` 的典型关系是：

```text
磁盘文件
   │
   ▼
Page Cache
   │
   ▼
进程页表映射
   │
   ▼
进程通过虚拟地址访问
```

当进程第一次访问某个尚未装入的文件页时，会发生 page fault：

```text
CPU 访问映射地址
       │
       ▼
Page Fault
       │
       ▼
内核查找 Page Cache
       │
   ┌───┴───┐
   │       │
 已存在   不存在
   │       │
   │       ▼
   │     从磁盘读取
   │       │
   └───┬───┘
       ▼
建立页表映射
```

普通 clean file-backed mmap 页仍可能被回收。后续进程再次访问时，再次发生 page fault 并重新装入。

但以下情况可能降低其可回收性：

- 页面被 `mlock()` 锁定。
- 页面被设备或内核长期 pin。
- 页面正在 writeback。
- 页面处于 unevictable 状态。
- 工作负载持续高频访问这些页。

---

## 11. 为什么 cgroup 必须统计 page cache

假设有两个容器：

```text
Container A：不断读取大文件
Container B：运行普通在线服务
```

如果 memory cgroup 只统计进程堆和栈，不统计 page cache，那么 Container A 可以通过文件 I/O 间接占用大量物理内存：

```text
Container A 进程堆：100 MiB
Container A 引起的 Page Cache：20 GiB
```

如果只统计前者，容器就可以轻易绕过内存限制。

因此，memory cgroup 需要统计多种内存：

```text
memory.current
    = cgroup 及其 descendants 当前被记账的内存总量
```

可以用 `memory.stat` 的 `anon`、`file`、`kernel` 等字段观察主要组成，但不能把所有字段机械相加：`shmem` 是 `file` 的子集，`slab` 是 `kernel` 的子集，而 `memory.current` 还包含后代 cgroup 的使用量。

也就是说：

> 容器消耗的物理内存不仅包括进程 heap，还包括它触发的文件缓存和部分内核资源。

---

## 12. Page cache 如何归属到 memory cgroup

Page cache 是共享的，但 cgroup 内存记账必须确定归属。

考虑两个 cgroup 读取同一个文件：

```text
cgroup A ─┐
          ├──> 同一份文件 Page Cache
cgroup B ─┘
```

不能把同一个物理页完整地同时记账两次，否则总统计会重复。

根据 cgroup v2 的 ownership 规则，内存区域由创建（instantiated）它的 cgroup 记账，并一直保持该归属直到释放；之后把进程迁移到另一个 cgroup，不会把已经创建的内存用量一起迁移。

例如：

```text
cgroup A 首先让文件页进入 page cache
    │
    ▼
创建 Page Cache
    │
    ▼
缓存页记账到 cgroup A，并保持这一归属

cgroup B 后来读取相同区域
    │
    ▼
命中相同 Page Cache
    │
    ▼
通常不会再创建一份物理缓存，也不会因为 B 命中它就把原有 charge 自动转给 B
```

因此，page cache 的 cgroup 统计不是简单的：

```text
当前谁读取，就一定算到谁
```

而与缓存页实例化、归属和生命周期有关；这也是把进程迁移到新 cgroup 后，旧的内存 charge 仍可能留在原 cgroup 的原因。

这也解释了为什么多个容器共享宿主机 page cache 时，某个容器的 `memory.stat:file` 可能比直觉中更高或更低。

---

## 13. Page cache + cgroup 会导致 OOM 吗

会。

但更准确地说：

> Page cache 会占用 cgroup 配额；当 cgroup 达到硬限制，且回收无法腾出足够内存时，才可能发生 cgroup OOM。

以 cgroup v2 为例：

```text
memory.max = 512 MiB
```

当前内存组成：

```text
anon          = 300 MiB
file          = 180 MiB
kernel        =  20 MiB
--------------------------------
memory.current≈ 500 MiB
```

这里的数值只是示意，且 `file` 已经包含 `shmem`；`kernel` 也包含其子项（例如 `slab`、`sock`）。不要把这些字段再次相加。

程序又申请 64 MiB 匿名内存。

执行路径可以简化为：

```text
新的内存申请
      │
      ▼
预计超过 memory.max
      │
      ▼
在该 cgroup 范围内进行回收
      │
      ├── 回收冷的 clean file cache
      ├── 推动 dirty page writeback
      ├── 回收部分 slab
      └── 在允许时换出匿名内存
      │
      ▼
是否回收到足够内存？
      │
   ┌──┴──┐
   │     │
  是     否
   │     │
继续执行 进入 memcg OOM
              │
              ▼
          OOM killer
```

重点不是 page cache 是否存在，而是：

```text
达到限制时
    │
    ▼
可回收内存是否足够
    │
    ▼
回收速度是否赶得上分配速度
```

---

## 14. 哪些 page cache 场景通常不容易 OOM

### 14.1 顺序读取远大于内存限制的文件

假设：

```text
cgroup memory.max：1 GiB
待读取文件：100 GiB
```

程序只是流式顺序读取，并不把全部数据保留在用户态：

```text
读取前面数据
    │
    ▼
形成 Page Cache
    │
    ▼
继续读取后面数据
    │
    ▼
前面的冷缓存被回收
```

page cache 可能形成一个不断向前移动的窗口：

```text
[已回收][当前缓存窗口][尚未读取]
```

因此：

- 读取了 100 GiB 文件，不等于同时占用 100 GiB 内存。
- clean、冷的 page cache 可以被持续回收。
- 可能出现较多 I/O 和回收，但不一定 OOM。

### 14.2 文件缓存绝大多数为冷的 clean page

如果 cgroup 中 file 较高，但大部分是：

```text
inactive_file + clean
```

那么在压力出现时，通常比较容易回收。

---

## 15. 哪些 page cache 场景更容易导致 OOM

### 15.1 写入速度远高于磁盘写回速度

例如：

```text
应用写入速度：2 GiB/s
磁盘写回能力：200 MiB/s
```

结果是 dirty page cache 持续增长：

```text
应用 write()
    │
    ▼
Dirty Page Cache 快速增长
    │
    ▼
磁盘 Writeback 跟不上
```

当 cgroup 达到限制时：

```text
大量文件缓存是 Dirty
    │
    ▼
不能直接丢弃
    │
    ▼
必须等待写回
    │
    ▼
回收速度赶不上内存申请
    │
    ▼
阻塞、节流，极端时 OOM
```

这类问题常同时表现为：

- `file_dirty` 高。
- `file_writeback` 高。
- 存储延迟高。
- `memory.pressure` 上升。
- 业务线程卡在 direct reclaim 或 I/O 等待。

### 15.2 匿名内存已经占据大部分配额

假设：

```text
memory.max = 1 GiB

anon        = 850 MiB
file        = 100 MiB
kernel      =  50 MiB
```

即使把全部 100 MiB file cache 回收掉，剩余空间仍然很少。

程序继续申请匿名内存时：

```text
回收 Page Cache
    │
    ▼
匿名内存仍然很高
    │
    ▼
没有足够 swap 或 swap 受限
    │
    ▼
无法满足新分配
    │
    ▼
OOM
```

这时 OOM 前可能仍然看到一些 `file`，但根本原因通常是：

> anon、file、kernel、sock 等共同竞争同一个 cgroup 限额，而整体可回收空间不足。

### 15.3 热点 page cache 不断发生 refault

例如数据库、索引服务、模型推理服务反复访问同一批文件：

```text
回收 Page Cache
    │
    ▼
应用马上重新访问
    │
    ▼
重新从磁盘装入
    │
    ▼
再次被回收
```

形成：

```text
reclaim -> refault -> reclaim -> refault
```

这叫内存抖动或 thrashing。

表现可能包括：

- I/O 增长。
- major page fault 增长。
- `workingset_refault_file` 增长。
- direct reclaim 增长。
- PSI memory `some` / `full` 增长。
- 业务延迟升高。
- 最终可能 OOM。

这说明工作集本身可能大于 cgroup 可用内存。

### 15.4 Page cache 中存在大量 dirty/writeback

文件缓存虽然属于 `file`，但不是所有 file memory 都一样容易回收。

```text
Clean cold file page
    -> 可以直接丢弃

Dirty file page
    -> 必须先写回

Writeback page
    -> 需要等待正在进行的 I/O
```

存储越慢，dirty/writeback 对 cgroup 回收的阻碍越明显。

### 15.5 `file` 中包含 tmpfs 或 shmem

cgroup v2 的 `memory.stat:file` 不只表示普通磁盘文件缓存，还包含：

- tmpfs。
- `/dev/shm`。
- POSIX/System V shared memory。
- Kubernetes `emptyDir.medium: Memory`。

例如容器大量写：

```text
/dev/shm
/tmp（挂载为 tmpfs 时）
内存型 emptyDir
```

这些数据会体现在 `file` 中，其中 `shmem` 是 `file` 的子集；它们不像普通 clean 磁盘文件缓存那样能够直接丢弃。

它们通常需要：

- 应用删除或解除映射。
- 在允许时换出到 swap。
- 持有它们的进程或共享内存对象释放。

所以不能看到 `file` 高就直接判断：

```text
都是无害缓存，内核随时能释放
```

应该继续查看：

```text
shmem
file_dirty
file_writeback
inactive_file
active_file
file_mapped
unevictable
```

### 15.6 文件页被锁定或长期 pin

以下情况会降低可回收性：

- `mlock()` 锁页。
- RDMA、GPU、设备 DMA 长期 pin page。
- 内核子系统持有长期引用。
- `unevictable` 页增加。

此时即使看起来属于文件相关内存，也未必能被正常 LRU 回收。

### 15.7 内存保护配置过高

cgroup v2 支持：

```text
memory.min
memory.low
```

它们可以保护一部分 cgroup 内存不被优先回收。

如果多个 cgroup 都配置了过高的保护：

```text
cgroup A memory.min = 4 GiB
cgroup B memory.min = 4 GiB
但宿主机没有足够可回收空间
```

那么系统能够选择回收的内存会减少，可能加剧 OOM。

---

## 16. 一个完整的 memcg OOM 示例

### 16.1 能够成功回收的情况

容器限制：

```text
memory.max = 512 MiB
```

当前使用：

```text
anon              250 MiB
clean file cache  150 MiB
dirty file cache   50 MiB
kernel/sock        40 MiB
--------------------------------
总计              490 MiB
```

应用申请新的 64 MiB 匿名内存：

```text
490 + 64 = 554 MiB
```

超过上限后，内核尝试回收 clean file cache。

假设成功回收 80 MiB：

```text
490 - 80 + 64 = 474 MiB
```

新的分配成功，不发生 OOM。

### 16.2 回收失败的情况

仍然假设：

```text
memory.max = 512 MiB
```

当前内存组成变成：

```text
anon              400 MiB
hot file cache     40 MiB
dirty/writeback    40 MiB
kernel/sock        50 MiB
--------------------------------
总计              530 MiB
```

此时可能出现：

- 匿名内存没有足够 swap。
- file cache 是热点，回收后立即 refault。
- dirty page 等待慢磁盘。
- kernel/socket 内存短时间无法下降。

内核无法把使用量降到限制以内：

```text
达到 memory.max
      +
memcg reclaim 失败
      =
memcg OOM
```

即使宿主机仍然有很多空闲内存，容器仍可能 OOM，因为这是 cgroup 局部限制。

---

## 17. Cgroup OOM 与全局 OOM

### 17.1 Cgroup OOM

例如：

```text
宿主机物理内存：64 GiB
容器 memory.max：1 GiB
容器当前使用：接近 1 GiB
宿主机剩余内存：40 GiB
```

容器仍可能 OOM：

```text
Container
   │
   ▼
memory.max 硬限制
   │
   ▼
memcg reclaim 失败
   │
   ▼
memcg OOM
```

OOM victim 通常会从发生 OOM 的 cgroup 范围内选择。

### 17.2 Global OOM

全局 OOM 表示整个宿主机层面的可用内存和 swap 已经接近耗尽：

```text
Host
  ├── cgroup A
  ├── cgroup B
  ├── cgroup C
  └── 内核自身
         │
         ▼
    全局回收失败
         │
         ▼
      Global OOM
```

因此排查时必须先区分：

```text
是容器碰到 memory.max？
还是整个宿主机内存耗尽？
```

---

## 18. `memory.high` 与 `memory.max`

这是理解 cgroup v2 内存行为的关键。

### 18.1 `memory.high`

`memory.high` 是内存使用的节流边界。

超过它后，任务可能被迫直接参与内存回收：

```text
超过 memory.high
      │
      ▼
任务进入 direct reclaim
      │
      ▼
执行变慢、延迟上升
```

超过 `memory.high` 会让任务承受强回收压力，但永远不会仅因为超过该边界而调用 OOM killer；极端并发下使用量也可能暂时超过它。

可以把它理解为：

```text
memory.high = 警戒线 + 节流线
```

### 18.2 `memory.max`

`memory.max` 是硬限制。达到后，内核会尝试回收；如果使用量无法降下来，才会在该 cgroup 内调用 OOM killer。某些分配（例如部分 readahead 或调用者明确不重试的分配）可能返回错误或被忽略，而不是调用 OOM killer。

```text
达到 memory.max
      │
      ▼
尝试回收
      │
      ▼
仍无法满足分配
      │
      ▼
memcg OOM
```

可以把它理解为：

```text
memory.max = 最终硬上限
```

### 18.3 实际配置思路

一种常见思路是：

```text
memory.high < memory.max
```

这样可以在真正 OOM 前提前观察：

- 业务延迟是否上升。
- reclaim 是否增加。
- PSI 是否出现压力。
- working set 是否超过合理范围。

---

## 19. 如何判断是不是 page cache 参与导致 OOM

以下示例使用 cgroup v2。

假设目标 cgroup 路径为：

```bash
CG=/sys/fs/cgroup/my-service
```

### 19.1 查看当前使用和限制

```bash
cat "$CG/memory.current"
cat "$CG/memory.high"
cat "$CG/memory.max"
cat "$CG/memory.peak"
```

重点判断：

```text
memory.current 是否长期接近 memory.high / memory.max
```

### 19.2 查看内存组成

```bash
cat "$CG/memory.stat"
```

筛选重点字段：

```bash
grep -E \
'^(anon|file|shmem|file_mapped|file_dirty|file_writeback|inactive_file|active_file|unevictable|kernel|slab|sock|workingset_refault_file|workingset_activate_file|pgscan|pgsteal) ' \
"$CG/memory.stat"
```

常见字段含义：

| 字段                      | 含义                                           |
| ------------------------- | ---------------------------------------------- |
| `anon`                    | 堆、栈、匿名 mmap 等匿名内存                   |
| `file`                    | 文件类内存，包括普通文件缓存及部分 shmem/tmpfs |
| `shmem`                   | tmpfs、共享内存等 swap-backed 文件数据         |
| `file_mapped`             | 被进程映射的文件页                             |
| `file_dirty`              | 尚未写回的脏文件缓存                           |
| `file_writeback`          | 正在写回的文件缓存                             |
| `inactive_file`           | 位于 inactive file LRU 的文件页                |
| `active_file`             | 相对活跃的文件页                               |
| `unevictable`             | 当前不可回收的页                               |
| `kernel`                  | cgroup 记账的内核内存                          |
| `slab`                    | 内核 slab 对象占用                             |
| `sock`                    | socket buffer 占用                             |
| `workingset_refault_file` | 文件页回收后很快重新访问的事件                 |
| `pgscan`                  | 扫描过的页面数量                               |
| `pgsteal`                 | 成功回收的页面数量                             |

### 19.3 查看 OOM 与限制事件

```bash
cat "$CG/memory.events"
cat "$CG/memory.events.local"
```

可能看到：

```text
low 0
high 182
max 7
oom 1
oom_kill 1
oom_group_kill 0
```

可以先这样理解：

- `high`：任务因超过 `memory.high` 而被节流并执行 direct reclaim 的次数。
- `max`：内存使用即将超过 `memory.max` 的次数；如果 direct reclaim 仍无法降下来，cgroup 会进入 OOM 状态。
- `oom`：达到限制且分配即将失败的次数；不等于每次都已经杀进程。
- `oom_kill`：属于该 cgroup 的进程被任意 OOM killer 杀死的数量。
- `oom_group_kill`：发生 group OOM 的次数。

`memory.events.local` 只统计当前 cgroup 本地事件，不合并子 cgroup，更适合定位层级问题。

### 19.4 查看内存压力 PSI

```bash
cat "$CG/memory.pressure"
```

可能输出：

```text
some avg10=12.50 avg60=5.21 avg300=1.30 total=...
full avg10=3.00 avg60=1.20 avg300=0.40 total=...
```

可以粗略理解：

- `some`：至少有部分任务因内存压力而停顿。
- `full`：所有可运行任务都因内存压力而停顿。

如果同时看到：

```text
memory.current 接近上限
memory.events:high 持续增长
memory.pressure:some/full 上升
workingset_refault_file 快速增长
```

通常说明 cgroup 正在发生强烈回收或缓存抖动。

### 19.5 查看内核 OOM 日志

```bash
dmesg -T | grep -i -E 'oom|out of memory|memory cgroup'
```

或者在 systemd 系统中：

```bash
journalctl -k | grep -i -E 'oom|out of memory|memory cgroup'
```

内核日志常能帮助确认：

- 是 memcg OOM 还是 global OOM。
- 哪个进程被杀。
- OOM 时各类内存大致状态。

---

## 20. 不要简单使用“总使用量减去 cache”

过去常见一种过度简化的算法：

```text
真实内存 = usage - cache
```

这个模型容易误导。

因为 `file` 或所谓 cache 中可能包含：

- clean file cache。
- dirty page。
- writeback page。
- mmap 文件页。
- tmpfs。
- shmem。
- 活跃文件工作集。
- 暂时不可回收的页面。

它们的可回收性完全不同。

更合理的分析模型是：

```text
总内存使用
├── anon
├── file
│   ├── clean / dirty / writeback
│   ├── active / inactive
│   ├── mmap
│   └── shmem / tmpfs
├── kernel
│   ├── slab
│   └── sock
```

这里的树表示统计层级，不表示应把每一行相加；`shmem` 属于 `file`，`slab` 和 `sock` 属于 `kernel`。

然后结合以下信息共同判断：

```text
memory.events
memory.pressure
磁盘 I/O 延迟
swap 使用情况
应用访问模式
workingset refault
```

---

## 21. 为什么容器监控值和 OOM 判定可能不一致

实际环境中经常出现：

```text
监控显示容器只用了 700 MiB
容器限制为 1 GiB
但容器仍然 OOM
```

原因之一是监控系统展示的可能是近似工作集，例如：

```text
working_set ≈ usage - inactive_file
```

而内核 OOM 判定基于实际 memory cgroup 记账和分配时的可回收结果。

因此：

```text
Dashboard 中的 working set
    ≠ memory.current
    ≠ OOM 时参与判定的全部 charge
```

常见监控指标可能进行了：

- 扣除 `inactive_file`。
- 指标采样和延迟。
- 聚合与平滑。
- Kubernetes/cAdvisor 自定义口径转换。

排查真实 OOM 时，应优先查看：

```text
memory.current
memory.max
memory.stat
memory.events
memory.pressure
内核 OOM 日志
```

---

## 22. Page cache 的 LRU 与回收模型

Linux 会维护不同类型页面的活跃程度。

初步可以理解为：

```text
File Pages
├── active_file
└── inactive_file

Anonymous Pages
├── active_anon
└── inactive_anon
```

其基本思想是：

```text
频繁访问
    │
    ▼
更可能保持 Active

长时间未访问
    │
    ▼
逐渐变为 Inactive

出现内存压力
    │
    ▼
优先扫描更冷的页面
```

对于文件页：

```text
inactive + clean
    -> 较容易回收

inactive + dirty
    -> 需要先写回

active + hot
    -> 回收后可能立即 refault
```

如果页面刚被回收，很快又被访问：

```text
evict
  │
  ▼
refault
```

内核会利用 workingset 相关统计判断这些页面是否实际上属于活跃工作集。

### 回收效率

可以粗略观察：

```text
pgscan 很高
pgsteal 较低
```

这可能说明扫描很多页但成功回收很少，回收效率较差。

而：

```text
workingset_refault_file 很高
```

通常说明大量文件页被回收后又快速重新加载。

---

## 23. Direct reclaim 与后台回收

Linux 内存回收可以粗略分为：

### 23.1 后台回收

系统中的后台回收线程尝试提前回收内存，避免前台分配被阻塞。

```text
后台线程扫描 LRU
      │
      ▼
提前释放冷页
```

### 23.2 Direct reclaim

当进程申请内存而当前可用内存不足时，申请内存的线程可能自己进入回收路径：

```text
业务线程申请内存
      │
      ▼
内存不足
      │
      ▼
业务线程执行 Direct Reclaim
      │
      ▼
业务延迟明显增加
```

在 cgroup 超过 `memory.high` 或接近 `memory.max` 时，direct reclaim 更容易成为性能问题。

即使最终没有 OOM，服务也可能已经出现：

- 延迟抖动。
- 吞吐下降。
- CPU 消耗增加。
- I/O 等待增加。

因此不能只观察 `oom_kill`，还要观察 `high`、PSI 和 reclaim 行为。

---

## 24. Page cache 是否应该手动清理

Linux 提供：

```bash
echo 3 > /proc/sys/vm/drop_caches
```

它可以清理 clean page cache，以及可回收的 dentry 和 inode 缓存，但不应该作为生产环境常规解决方案；它不会把 dirty page 当作普通 clean cache 直接丢弃。

因为：

```text
清理 Page Cache
      │
      ▼
内存数字暂时下降
      │
      ▼
业务再次访问文件
      │
      ▼
磁盘 I/O 暴增
      │
      ▼
Page Cache 重新建立
```

它通常没有解决根因，例如：

- cgroup limit 太小。
- 应用匿名内存泄漏。
- 工作集本身大于限制。
- tmpfs 数据过多。
- 写入速度大于存储写回能力。
- 热点缓存不断 refault。
- socket buffer 或 slab 太高。

cgroup v2 还提供主动回收接口：

```bash
echo 1G > "$CG/memory.reclaim"
```

它表示请求内核尝试从这个 cgroup 回收约 1 GiB 内存。

但需要注意：

- 实际回收量可能多于或少于请求值。
- 回收缓存可能造成后续 I/O 增加。
- 它适合实验、控制器或特定运维场景。
- 不应替代容量规划和应用内存治理。

---

## 25. 一个实用排查流程

当容器发生 OOM 时，可以按下面顺序分析。

### 第一步：确认是否真的是 memcg OOM

```bash
cat "$CG/memory.events"
journalctl -k | grep -i -E 'oom|out of memory|memory cgroup'
```

判断：

```text
memcg OOM 还是 global OOM？
```

### 第二步：确认使用量和限制

```bash
cat "$CG/memory.current"
cat "$CG/memory.high"
cat "$CG/memory.max"
cat "$CG/memory.peak"
```

### 第三步：拆分内存类型

```bash
grep -E \
'^(anon|file|shmem|file_mapped|file_dirty|file_writeback|inactive_file|active_file|unevictable|kernel|slab|sock) ' \
"$CG/memory.stat"
```

先判断主要矛盾：

```text
anon 高？
file 高？
shmem 高？
dirty/writeback 高？
kernel/slab/sock 高？
```

### 第四步：观察是否发生强回收

```bash
cat "$CG/memory.pressure"
grep -E '^(workingset_|pgscan|pgsteal)' "$CG/memory.stat"
```

判断是否存在：

- reclaim 风暴。
- file refault。
- 扫描效率低。
- 内存抖动。

### 第五步：检查磁盘和 swap

```bash
vmstat 1
iostat -xz 1
cat /proc/swaps
```

重点观察：

- 磁盘写回是否很慢。
- swap 是否存在。
- 匿名内存是否能够换出。
- I/O 等待是否过高。

### 第六步：检查应用行为

需要结合工作负载判断：

- 是否大量顺序读取。
- 是否反复随机读取大文件。
- 是否大量 buffered write。
- 是否使用 tmpfs 或 `/dev/shm`。
- 是否存在内存泄漏。
- 是否使用 `mmap` 加载大模型、索引或数据库文件。
- 是否存在大量网络连接和 socket buffer。

### 第七步：决定修复方向

可能的修复方式包括：

- 增大 `memory.max`。
- 设置合理的 `memory.high` 提前节流。
- 减少应用匿名内存。
- 限制 tmpfs/`emptyDir` 大小。
- 调整 I/O 写入节奏。
- 提升后端存储性能。
- 避免读取工作集远大于内存限制。
- 调整应用缓存策略。
- 排查 `mlock`、pin page 和内核内存异常。

---

## 26. 一个可操作的 cgroup v2 实验思路

下面是一个学习用实验模型，目标是观察 page cache 和 cgroup 内存统计，而不是用于生产环境。

### 26.1 创建测试 cgroup

```bash
sudo mkdir -p /sys/fs/cgroup/page-cache-demo
```

设置硬限制：

```bash
echo $((512 * 1024 * 1024)) | sudo tee /sys/fs/cgroup/page-cache-demo/memory.max
```

可选设置节流线：

```bash
echo $((400 * 1024 * 1024)) | sudo tee /sys/fs/cgroup/page-cache-demo/memory.high
```

### 26.2 准备测试文件

```bash
TEST_FILE=/var/tmp/page-cache-demo.bin
dd if=/dev/zero of="$TEST_FILE" bs=1M count=2048 \
  oflag=direct status=progress
```

应选择真实磁盘文件系统路径；如果目标路径位于 tmpfs（例如某些系统的 `/tmp`），测试会变成 shmem/tmpfs 测试。使用 `oflag=direct` 创建文件，是为了尽量避免准备阶段已经把文件内容留在 page cache 中，从而让后续读取更容易观察到目标 cgroup 的 page-cache charge。

### 26.3 在 cgroup 中启动读取进程

可以用一个只迁移子 shell 的命令，避免把当前管理终端迁入受限 cgroup：

```bash
sudo sh -c \
  'echo $$ > "$1/cgroup.procs"; exec cat "$2" >/dev/null' \
  sh /sys/fs/cgroup/page-cache-demo "$TEST_FILE"
```

如果使用 `systemd-run`，应以 systemd 实际创建的 cgroup 路径为准，不要继续观察上面的示例路径。

### 26.4 观察内存变化

```bash
watch -n 0.5 '
  echo memory.current:;
  cat /sys/fs/cgroup/page-cache-demo/memory.current;
  echo;
  grep -E "^(anon|file|shmem|file_dirty|file_writeback|inactive_file|active_file) " \
    /sys/fs/cgroup/page-cache-demo/memory.stat;
  echo;
  cat /sys/fs/cgroup/page-cache-demo/memory.events
'
```

上述观察命令应在另一个仍位于受限 cgroup 之外的终端执行。

可能观察到：

- `file` 增长。
- 达到限制后旧缓存被回收。
- 顺序读取文件时 page cache 不会无限增长。
- `high` 或 `max` 事件可能增长。

### 26.5 再进行匿名内存实验

运行一个持续申请匿名内存的程序，观察：

```text
anon 增长
file 被回收
最终 anon 主导并触发 OOM
```

这个对比实验可以帮助理解：

```text
可回收的文件缓存
    与
难以回收的匿名工作集
```

在同一个 cgroup 限额下是如何竞争的。

---

## 27. 与 Kubernetes 容器的关系

Kubernetes Pod 或 Container 的内存限制最终通常会映射到 Linux memory cgroup。

例如：

```yaml
resources:
  requests:
    memory: 512Mi
  limits:
    memory: 1Gi
```

在 Linux 层面，容器可能对应某个 cgroup，限制最终体现在类似：

```text
memory.max = 1 GiB
```

容器内以下内存都可能参与限制：

```text
应用 heap/stack
Page Cache
文件 mmap
部分内核内存
socket buffer
tmpfs /dev/shm
memory-backed emptyDir
```

因此，容器被 `OOMKilled` 并不意味着一定存在 heap 泄漏。

还可能是：

- page cache 与匿名内存共同达到限制。
- `/dev/shm` 或内存型 `emptyDir` 过大。
- 大量 buffered write 产生 dirty page。
- mmap 文件工作集大于容器限制。
- socket buffer 或内核内存过高。

在 Kubernetes 中排查时，不应只看语言运行时 heap 指标，还应结合：

- 容器 cgroup 原生指标。
- cAdvisor 指标。
- Pod OOMKilled 状态。
- 节点内核日志。
- 存储和网络指标。

---

## 28. Page cache、VFS 与后续源码学习路径

理解 page cache 后，可以继续沿以下路径学习 Linux 源码。

### 28.1 VFS 对象关系

```text
进程 fd
  │
  ▼
struct file
  │
  ▼
struct path
  │
  ├── dentry
  │     │
  │     ▼
  │   inode
  │
  └── mount
```

### 28.2 inode 与 page cache

```text
struct inode
    │
    ▼
i_mapping / address_space
    │
    ▼
XArray 中的 folio/page
```

可以继续关注：

- `struct address_space`
- `struct folio`
- `filemap_read`
- `generic_file_read_iter`
- `filemap_fault`
- `writeback`
- `balance_dirty_pages`

### 28.3 内存回收路径

可以继续学习：

- LRU 与 Multi-Gen LRU。
- `kswapd`。
- direct reclaim。
- shrinker 与 slab reclaim。
- `try_to_free_mem_cgroup_pages()`。
- memcg charge。
- workingset refault。
- PSI。

### 28.4 与容器和 gVisor 的关系

后续可以继续思考：

- 容器内文件 I/O 最终如何影响宿主机 page cache。
- OverlayFS upper/lower 文件页如何进入宿主机缓存。
- gVisor 的 sentry/gofer 文件访问路径与宿主 Linux page cache 的关系。
- gVisor 内部缓存与宿主机 page cache 是否可能形成多层缓存。
- memory cgroup 最终统计的是哪一层真实物理内存。

---

## 29. 最终知识模型

### 29.1 文件读取

```text
read()
  │
  ▼
查询 Page Cache
  │
  ├── 命中 ──> 从内存返回
  │
  └── 未命中
          │
          ▼
        磁盘读取
          │
          ▼
      放入 Page Cache
          │
          ▼
        返回应用
```

### 29.2 文件写入

```text
write()
  │
  ▼
写入 Page Cache
  │
  ▼
标记 Dirty
  │
  ▼
异步 Writeback
  │
  ▼
写入磁盘
  │
  ▼
变成 Clean
```

### 29.3 Cgroup 内存限制

```text
匿名内存
文件缓存
内核内存
Socket Buffer
      │
      ▼
共同计入 memory.current（tmpfs/shmem 属于 file，socket 属于 kernel 的细分项）
      │
      ▼
接近 memory.high
      │
      ▼
节流 + 强回收
      │
      ▼
触碰 memory.max
      │
      ▼
尝试 cgroup 内回收
      │
   ┌──┴──────────────┐
   │                 │
回收成功           回收失败
   │                 │
继续运行          memcg OOM
                      │
                      ▼
                  OOM killer
```

---

## 30. 必须记住的结论

### 结论一：Page cache 不是浪费内存

```text
空闲物理内存
    │
    ▼
缓存文件数据
    │
    ▼
提高后续文件访问速度
```

### 结论二：Page cache 使用真实物理内存

它不是一个虚假的统计数字，只是其中相当一部分具有较好的可回收性。

### 结论三：Page cache 会计入 memory cgroup

```text
memory.current
    ≈
anon
+ file
+ kernel
+ sock
+ shmem
+ 其他被记账内存
```

### 结论四：Page cache 可以参与导致 OOM

```text
达到 memory.max
    +
无法及时回收足够内存
    =
memcg OOM
```

### 结论五：`file` 高不代表都是无害缓存

```text
file
├── 普通 clean page cache
├── dirty/writeback page
├── mmap 文件页
├── tmpfs
└── shmem
```

它们的可回收性并不相同。

### 结论六：OOM 不等于 heap 泄漏

容器 OOM 可能来自：

- 匿名内存。
- page cache。
- dirty/writeback。
- tmpfs/shmem。
- kernel/slab。
- socket buffer。
- 多种内存共同达到上限。

### 结论七：排查 cgroup OOM 至少要看

```text
memory.current
memory.high
memory.max
memory.stat
memory.events
memory.pressure
内核 OOM 日志
```

最重要的一句话是：

> OOM 并不是因为 Linux 看到 page cache 很大就直接杀进程，而是因为新的内存分配触碰了限制，并且内核经过回收后仍然无法腾出足够可用内存。

---

## 31. 参考资料方向

建议继续阅读 Linux 内核官方文档中的以下主题：

- [Memory Management Concepts](https://docs.kernel.org/admin-guide/mm/concepts.html)
- [Page Cache](https://docs.kernel.org/mm/page_cache.html)
- VFS [`address_space`](https://docs.kernel.org/filesystems/vfs.html#the-address-space-object)
- [cgroup v2 Memory Controller](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory)
- cgroup v2 的 `memory.stat`、`memory.events`、`memory.pressure` 和 `memory.reclaim`
- Workingset Detection、LRU reclaim 与 Writeback/Dirty Throttling
