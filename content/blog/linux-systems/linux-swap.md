---
title: 'Linux Swap：从虚拟内存、Page Cache 到 cgroup 与 OOM'
description: 理解匿名页的换入换出、Swap Cache、内存回收与 thrashing，并区分系统级和 cgroup 的 Swap 限制。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux Kernel · Memory Management Concepts'
    url: https://docs.kernel.org/6.12/admin-guide/mm/concepts.html
    revision: v6.12
  - label: 'Linux Kernel · cgroup v2 Memory Controller'
    url: https://docs.kernel.org/6.12/admin-guide/cgroup-v2.html#memory
    revision: v6.12
  - label: 'Linux Kernel · vm.swappiness'
    url: https://docs.kernel.org/6.12/admin-guide/sysctl/vm.html#swappiness
    revision: v6.12
  - label: 'Linux Kernel · zswap'
    url: https://docs.kernel.org/6.12/admin-guide/mm/zswap.html
    revision: v6.12
---

> 本文从整体模型出发，循序渐进介绍 Linux Swap 的作用、工作过程、性能影响，以及它和 Page Cache、cgroup、内存回收、OOM 之间的关系。
>
> 适合已经对 Page Cache、cgroup 和 OOM 有一定了解，希望进一步建立完整 Linux 内存管理模型的读者。

本文以常见 Linux 内核和 cgroup v2 为主要口径；具体字段、zswap 记账和控制接口可能随内核版本及配置变化。关于普通文件缓存、`memory.stat` 和 memcg OOM 的基础模型，先读 [Linux Page Cache 与 cgroup OOM](../page-cache-and-cgroup-oom/)。

---

## 1. Swap 是什么

一句话建立核心模型：

> **Swap 是 Linux 为可换出的匿名页和部分共享内存页提供的后备存储。**

Swap 可以位于：

- 磁盘分区；
- 普通文件；
- SSD；
- zram 压缩内存设备。

启用 zswap 时，内核可以先把待换出的页压缩缓存起来，必要时再写到后端 Swap。

当物理内存紧张时，Linux 可以把暂时不活跃的匿名页移出 RAM，保存到 Swap 中。

以后程序再次访问这些页面时，Linux 再把页面加载回 RAM。

但必须注意：

> Swap 不是速度较慢的“额外内存条”，而是虚拟内存体系中的一种后备存储机制。

Swap 可以增加系统处理内存压力和短时内存峰值的能力，但它的访问代价通常远高于直接访问 RAM。

---

## 2. 先建立完整的虚拟内存模型

进程通常不会直接使用物理地址，而是访问自己的虚拟地址空间。

```text
进程访问虚拟地址
        │
        ▼
      页表
        │
        ├── 页面在 RAM 中
        │       └── 直接访问物理页
        │
        ├── 文件页不在 RAM 中
        │       └── 从原文件读取
        │
        └── 匿名页不在 RAM 中
                └── 从 Swap 读取
```

一个进程的虚拟地址空间中，通常可能包含：

```text
进程虚拟地址空间
├── 程序代码段
├── 只读数据段
├── 动态库映射
├── 堆 heap
├── 线程栈 stack
├── 文件 mmap
└── 匿名 mmap
```

这些虚拟地址并不需要全部同时驻留在物理内存中。

Linux 会尽量让当前真正活跃的页面保留在 RAM 中。

这一组当前频繁使用的内存页面，经常被称为：

```text
Working Set
工作集
```

如果某些页面很久没有被访问，Linux 可以根据页面类型采用不同的处理方式：

```text
文件页
└── 有原始文件作为后备存储
    ├── 干净页：可以直接丢弃
    └── 脏页：写回原文件后再回收

匿名页
└── 没有普通文件作为后备存储
    ├── 保留在 RAM
    ├── 写入 Swap
    └── 无法继续保留时最终可能触发 OOM
```

这就是 Swap 存在的根本原因。

---

## 3. 为什么匿名页需要 Swap

理解 Swap，最关键的是理解匿名页。

Linux 中的内存页可以粗略分成三大类：

| 内存类型 | 典型内容 | 是否有原始后备存储 | 内存紧张时如何处理 |
| --- | --- | --: | --- |
| 文件页 | 可执行文件、动态库、普通文件缓存 | 有 | 干净页可直接丢弃，脏页写回文件 |
| 匿名页 | heap、stack、匿名 mmap | 默认没有 | 保留在 RAM 或写入 Swap |
| 内核内存 | 页表、内核栈、slab 等 | 通常不能普通换出 | 部分可回收，部分不可回收 |

假设程序执行：

```c
char *p = malloc(1024 * 1024);
```

程序随后往这块内存中写入数据：

```text
heap 中的数据
├── 用户对象
├── 缓存内容
├── 临时计算结果
└── 程序内部状态
```

这些数据没有对应某个普通磁盘文件。

如果内核直接丢弃这些页面，程序数据就永久丢失了。

因此，匿名页主要有三个去向：

```text
1. 继续保留在 RAM
2. 保存到 Swap 后释放 RAM
3. 杀掉拥有这些页面的进程
```

Swap 提供了第二种选择。

没有 Swap 时，匿名页一旦变成实际驻留页面，就很难在不丢失数据或杀死进程的情况下释放相应 RAM。

---

## 4. 哪些内存可以进入 Swap

### 4.1 进程堆内存

例如：

```text
malloc
calloc
new
Go heap
Java heap
Python 对象堆
```

这些通常属于匿名内存，因此原则上可以被换出。

但不是所有堆内存都会进入 Swap。

Linux 会尽量选择长期没有访问的冷页面，而不是随机选择页面。

---

### 4.2 用户态线程栈

每个线程通常拥有自己的用户态栈。

线程栈也主要由匿名页组成。

如果部分栈页长期没有被访问，理论上也可以进入 Swap。

---

### 4.3 匿名 mmap

例如：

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

这类映射没有普通文件作为后备存储，因此属于典型的可换出匿名页。

---

### 4.4 MAP_PRIVATE 写时复制后的页面

程序可以使用私有方式映射文件：

```c
mmap(..., MAP_PRIVATE, ...);
```

最开始页面可能来自原文件。

但是，当程序修改页面时，会发生 Copy-on-Write：

```text
原始文件页
    │
    └── 写时复制 COW
            │
            ▼
      进程私有匿名页
```

修改后的页面内容已经不同于原始文件。

内核不能再通过重新读取原文件恢复该页面，因此它会按照匿名页处理，可以进入 Swap。

---

### 4.5 tmpfs 和共享内存

常见例子：

```text
/dev/shm
POSIX shared memory
System V shared memory
tmpfs 文件
```

虽然 tmpfs 是内存文件系统，但它的页面通常可以进入 Swap。

如果没有 Swap，tmpfs 数据只能持续占用 RAM。

如果有 Swap，不活跃的 tmpfs 或共享内存页面可以被换出。

---

## 5. 哪些内存通常不会进入 Swap

### 5.1 干净的 Page Cache

假设程序读取一个普通文件：

```text
磁盘文件
    │
    ▼
Page Cache
    │
    ▼
程序读取
```

如果 Page Cache 中的页面没有被修改，它的内容仍然和磁盘文件一致。

因此内核没有必要把它复制到 Swap。

内存紧张时可以直接丢弃：

```text
干净文件页
    │
    └── 从 RAM 中删除
```

下次访问时，再从原文件读取即可。

---

### 5.2 脏文件页

如果文件页已经被修改：

```text
Page Cache 内容 ≠ 磁盘文件内容
```

内核通常会将它写回原文件，而不是写入 Swap：

```text
脏文件页
    │
    ├── writeback
    ▼
原文件
```

写回完成后，该页面可以被回收。

---

### 5.3 普通内核内存

内核中的下列对象通常不会像用户匿名页那样写入 Swap：

- 内核栈；
- 页表；
- 某些 slab 对象；
- 设备驱动持有的页面；
- 其他不可换出内核数据。

其中一部分内核缓存可以通过 shrinker 或专门的回收机制释放，例如：

```text
dentry cache
inode cache
部分 slab cache
```

但这种过程不叫 swap-out。

---

### 5.4 被锁定的页面

程序可以使用 `mlock()`、`mlockall()` 等方式要求页面保留在物理内存中。

常见场景包括：

- 实时程序；
- 密钥和敏感材料；
- 高性能网络；
- 低延迟数据库；
- 对 Page Fault 极其敏感的程序。

被锁定页面通常不能被普通换出。

---

## 6. Swap-out：页面如何被换出

假设一个进程的虚拟地址当前映射到一个物理页：

```text
虚拟地址 0x7000
       │
       ▼
      页表
       │
       ▼
物理页 PFN 12345
       │
       ▼
RAM 中的数据
```

当系统需要回收这个页面时，简化过程如下。

### 6.1 判断页面是否足够冷

Linux 会追踪页面访问情况。

传统模型中经常使用：

```text
active anonymous
inactive anonymous
active file
inactive file
```

现代 Linux 也可能启用 Multi-Gen LRU，通过多个代际判断页面的新旧程度。

两者的目标相同：

> 尽量回收长时间没有被访问的页面，而不是回收当前正在使用的热页面。

---

### 6.2 分配 Swap Slot

Swap 空间可以理解为由许多页面大小的槽位组成：

```text
Swap Area
├── slot 0
├── slot 1
├── slot 2
├── slot 3
└── ...
```

内核为待换出的页面找到一个空闲 Swap Slot。

---

### 6.3 把页面内容写入 Swap

```text
RAM 中的匿名页
       │
       │ 写入
       ▼
Swap Slot
```

如果使用磁盘 Swap，这里可能产生块设备写 I/O。

如果使用 zram，则通常是压缩后写入压缩内存设备。

---

### 6.4 修改页表项

页面在 RAM 中时，页表项大致表达：

```text
PTE
├── present = 1
└── PFN = 12345
```

换出后，页表项不再指向物理页，而是保存一个 Swap Entry：

```text
PTE
├── present = 0
└── swap entry
    ├── swap type
    └── swap offset
```

它表达的含义是：

> 这个虚拟页面当前不在 RAM 中，但内容保存在某个 Swap 区域的某个位置。

---

### 6.5 释放物理页

完成必要的写入和映射修改后，原物理页可以被释放：

```text
RAM 物理页
    │
    └── 回到空闲页分配器
```

这样 RAM 就可以提供给其他更活跃的页面使用。

---

## 7. Swap-in：页面如何被换入

后来，程序再次访问这个虚拟地址：

```c
value = *p;
```

CPU 查询页表，发现：

```text
present = 0
```

于是触发 Page Fault。

内核继续检查页表项，发现这不是非法地址，而是 Swap Entry：

```text
虚拟地址
    │
    ▼
非 present 页表项
    │
    ▼
Swap Entry
```

随后执行：

```text
1. 分配新的物理页
2. 检查 Swap Cache
3. 必要时从 Swap 设备读取数据
4. 把数据放入物理页
5. 更新页表
6. 恢复线程执行
```

最终：

```text
虚拟地址 0x7000
       │
       ▼
新的物理页 PFN 67890
```

如果确实需要从磁盘读取，通常会产生 Major Page Fault。

如果页面仍然存在于内存中的 Swap Cache 等结构中，可能不需要实际磁盘 I/O，代价会低一些。

---

## 8. 什么是 Swap Cache

Swap Cache 很容易和普通 Page Cache 混淆。

Swap Cache 用来管理已经和 Swap Slot 建立关系、但当前可能仍在 RAM 中的页面。

例如：

```text
匿名页仍在 RAM
    │
    ├── 已经分配 Swap Slot
    └── Swap 中已有副本
```

此时页面可能同时存在于：

```text
RAM + Swap
```

这样做的价值包括：

- 避免同一个共享页面被重复写入 Swap；
- 页面再次被回收时，如果内容没有变化，可以避免再次写入；
- 页面刚换出又立即被访问时，可能避免额外 I/O；
- 管理 RAM 页面与 Swap Slot 之间的对应关系。

可以通过 `/proc/meminfo` 查看：

```text
SwapCached
```

它表示当前仍在 RAM 中、同时又和 Swap 副本关联的页面量。

---

## 9. Linux 什么时候会使用 Swap

常见误解是：

> RAM 完全用满后，Linux 才开始使用 Swap。

实际并不是这样。

Linux 会主动把空闲 RAM 用于 Page Cache，所以：

```text
MemFree 很低
```

并不一定代表系统真的缺内存。

更应该关注：

- `MemAvailable`；
- 页面是否可以回收；
- 内存水位线；
- 工作集大小；
- Page Fault；
- Swap-in / Swap-out；
- Memory PSI；
- cgroup 内存限制。

一个简化的内存分配和回收流程如下：

```text
新的内存分配请求
        │
        ▼
空闲页是否充足
        │
        ├── 是：直接分配
        │
        └── 否
             │
             ▼
        尝试内存回收
             │
             ├── 丢弃冷的干净文件页
             ├── 写回脏文件页
             ├── 换出冷匿名页
             ├── 回收部分 slab
             └── 回收失败
                    │
                    ▼
                   OOM
```

Swap 不是一个独立于内存回收之外的系统。

它是整个回收体系中的一个选项。

---

## 10. kswapd 与 Direct Reclaim

Linux 的内存回收主要有两种典型触发方式。

### 10.1 后台回收：kswapd

每个 NUMA Node 通常会有对应的 `kswapd` 内核线程。

当空闲内存下降到某些水位线附近时，内核会唤醒 `kswapd`：

```text
空闲内存下降
      │
      ▼
唤醒 kswapd
      │
      ▼
后台扫描和回收页面
```

`kswapd` 并不是专门负责 Swap 的线程。

它会参与：

- 文件页回收；
- 匿名页回收；
- 页面换出；
- 内存水位恢复。

---

### 10.2 直接回收：Direct Reclaim

如果应用线程申请内存时无法立即获得页面，它自己可能进入回收路径：

```text
应用线程申请内存
        │
        ▼
无法立即分配
        │
        ▼
线程执行 Direct Reclaim
```

此时应用线程不仅没有继续处理业务，反而在帮助内核扫描和回收页面。

这可能导致明显的延迟抖动。

所以，系统即使尚未触发 OOM，也可能因为 Direct Reclaim 和 Swap I/O 变得很慢。

---

## 11. vm.swappiness 的真正含义

查看当前值：

```bash
sysctl vm.swappiness
```

或者：

```bash
cat /proc/sys/vm/swappiness
```

常见默认值可能是：

```text
60
```

但必须注意：

> `swappiness=60` 不代表内存使用达到 60% 后开始使用 Swap。

它也不是 Swap 使用百分比。

`vm.swappiness` 更接近于：

> 在内存回收时，内核如何权衡回收文件页和换出匿名页的相对代价。

简化理解：

```text
较低 swappiness
    │
    └── 更不愿意换出匿名页
        更倾向先回收文件页

较高 swappiness
    │
    └── 更愿意换出冷匿名页
        更愿意保留文件缓存
```

现代 Linux 内核中，该值通常可以位于：

```text
0 ～ 200
```

可以粗略理解为：

```text
100
└── 认为 Swap I/O 和文件页重新读取的成本大致相当

低于 100
└── 认为 Swap 相对更昂贵

高于 100
└── 认为 Swap 相对更便宜
```

如果使用 zram，一些系统可能使用较高的 swappiness，因为从 zram 解压匿名页可能比从慢速存储重新读取文件页更便宜。

### 11.1 swappiness=0 是否等于禁用 Swap

不等于。

它表示内核在空闲页和 file-backed 页都低于 zone 的 high watermark 之前，不主动启动 swap；这仍不等于全局禁用 Swap，具体行为还受回收路径和内核版本影响。

彻底关闭全局 Swap：

```bash
sudo swapoff -a
```

禁止某个 cgroup 使用 Swap：

```text
memory.swap.max = 0
```

---

## 12. Swap 与 Page Cache 的关系

物理内存中通常同时存在：

```text
RAM
├── 匿名内存
├── Page Cache
├── 内核内存
├── 页表
├── slab
└── 空闲页
```

当内存紧张时，内核经常需要在两个方向之间做选择：

```text
A. 回收文件页
B. 换出匿名页
```

Page Cache 和匿名页都会占用 RAM。

Swap 的价值之一，就是让长期不活跃的匿名页可以离开 RAM，从而给更活跃的文件缓存留下空间。

### 12.1 一个实际例子

假设机器有 16 GiB RAM。

某个服务曾经申请了 10 GiB 匿名内存：

```text
6 GiB：当前经常访问
4 GiB：已经几个小时没有访问
```

同时，该服务频繁读取一组 8 GiB 的文件。

#### 没有 Swap

冷匿名页无法换出：

```text
16 GiB RAM
├── 10 GiB 匿名内存
├── 较少 Page Cache
└── 内核和其他内存
```

文件缓存空间较少，可能出现：

```text
读取文件
→ 加入 Page Cache
→ 很快被淘汰
→ 再次访问
→ 再次从存储读取
```

#### 有 Swap

Linux 可以把一部分冷匿名页移入 Swap：

```text
RAM
├── 6 GiB 热匿名页
├── 更多 Page Cache
└── 其他内存

Swap
└── 4 GiB 冷匿名页
```

如果这 4 GiB 页面确实很少访问，系统总体性能可能反而更好。

因此：

> 系统使用了 Swap，并不一定表示性能有问题。

真正需要关注的是：

> 系统是否在持续把活跃页面换出，又马上换入。

---

## 13. 什么是 Swap Thrashing

Thrashing 可以理解为：

> 应用的活跃工作集大于可用 RAM，系统不断在 RAM 和 Swap 之间搬运当前仍然需要的页面。

例如：

```text
程序访问页面 A
    │
    ├── A 从 Swap 读回
    └── 为腾出空间，把 B 写入 Swap

程序马上访问页面 B
    │
    ├── B 从 Swap 读回
    └── 为腾出空间，把 A 写入 Swap
```

不断循环：

```text
A swap-in
B swap-out
B swap-in
A swap-out
...
```

此时系统大量时间花在页面搬运，而不是执行真正业务。

常见现象：

- `vmstat` 中 `si`、`so` 持续较高；
- Major Page Fault 大量增加；
- 磁盘 I/O 很高；
- CPU iowait 增长；
- Memory PSI 持续升高；
- 应用延迟剧烈波动；
- 交互终端和 SSH 变得卡顿；
- 实际吞吐下降。

虽然 SSD 比机械硬盘快，但仍然无法接近 RAM 延迟。

```text
RAM：通常是纳秒级访问
SSD：通常是微秒到毫秒级访问
```

因此，SSD Swap 依然不能替代足够的物理内存。

---

## 14. Swap 与 OOM 的关系

### 14.1 没有 Swap

如果匿名内存持续增长：

```text
匿名内存增长
      │
      ▼
回收 Page Cache
      │
      ▼
回收其他可回收对象
      │
      ▼
匿名页仍不能释放
      │
      ▼
OOM
```

没有 Swap 时，冷匿名页无法通过写入后备存储来释放 RAM。

因此匿名内存较多的工作负载可能更早触发 OOM。

---

### 14.2 有 Swap

有 Swap 时：

```text
匿名内存增长
      │
      ▼
换出部分冷匿名页
      │
      ▼
释放 RAM
      │
      ▼
新的内存分配继续进行
```

因此 Swap 可以：

- 延迟 OOM；
- 吸收短时间内存峰值；
- 给管理员留下诊断和处理时间；
- 允许冷匿名页暂时离开 RAM；
- 为 Page Cache 释放空间。

但 Swap 不能修复内存泄漏。

如果程序持续申请内存：

```text
RAM 逐渐用满
    │
    ▼
Swap 逐渐用满
    │
    ▼
无法继续回收
    │
    ▼
最终仍然 OOM
```

而且故障过程可能从：

```text
快速 OOM
```

变成：

```text
长时间 Thrashing
→ 系统越来越慢
→ 最后 OOM
```

对于低延迟业务，这种“慢性故障”有时比快速失败更难处理。

---

## 15. Swap 与内存 Overcommit

程序调用：

```c
malloc(100ULL * 1024 * 1024 * 1024);
```

成功并不意味着 Linux 立即分配了 100 GiB 物理内存。

通常发生的是：

```text
malloc 成功
    │
    ▼
获得一段虚拟地址范围
    │
    ▼
真正访问页面时才分配物理页
```

Linux 的 Overcommit 策略决定是否允许系统承诺超过当前物理资源的虚拟内存。

在启用严格 overcommit 记账（例如 `vm.overcommit_memory=2`）时，Swap 会参与系统可承诺的匿名内存容量计算，因为它为匿名页提供了额外后备空间；在其他 overcommit 模式下，具体承诺和实际分配行为不同。

但必须注意：

> Swap 增加的是可承诺容量和可换出空间，不是高性能 RAM。

即使 `malloc()` 成功，程序真正触碰大量页面时仍然可能发生内存分配失败或 OOM。

---

## 16. Swap 与 cgroup v2

在 cgroup v2 中，内存和 Swap 可以分别控制。

常见文件包括：

```text
memory.current
memory.min
memory.low
memory.high
memory.max
memory.swap.current
memory.swap.max
memory.swap.high
memory.swap.peak
memory.swap.events
memory.zswap.current
memory.zswap.max
memory.events
memory.pressure
```

其中 `memory.swap.high`、`memory.swap.peak`、`memory.swap.events` 和 `memory.zswap.*` 取决于内核版本、配置及 zswap 是否启用；排查时应以目标系统实际暴露的接口为准。

### 16.1 memory.current

表示 cgroup 及其 descendants 当前计入 memory controller 的内存使用量。

通常可能包括：

- 匿名页；
- Page Cache；
- tmpfs / shmem；
- 部分内核内存；
- 页表；
- socket memory 等。

---

### 16.2 memory.max

`memory.max` 是 cgroup 的内存硬限制。

例如：

```text
memory.max = 1 GiB
```

当 cgroup 接近或达到限制时，内核会在该 cgroup 范围内进行回收：

```text
回收该 cgroup 的 Page Cache
换出该 cgroup 的冷匿名页
回收该 cgroup 的部分内核对象
```

如果仍然无法满足新的内存 charge，就可能发生 memcg OOM。

---

### 16.3 memory.swap.current

表示 cgroup 及其 descendants 当前已经使用的 Swap：

```bash
cat memory.swap.current
```

---

### 16.4 memory.swap.max

表示该 cgroup 的 Swap 使用硬上限；达到后，该 cgroup 的匿名内存不会继续被换出。

例如：

```text
memory.swap.max = 512 MiB
```

表示该 cgroup 的 Swap 使用上限约为 512 MiB；它不是 `memory.max` 之外可以简单相加的“额外内存配额”。

设置为：

```text
0
```

表示该 cgroup 不允许继续使用 Swap。

设置为：

```text
max
```

表示不通过该文件设置明确上限，但仍然受到宿主机实际 Swap、父 cgroup 限制和系统内存压力影响。

---

### 16.5 memory.high

`memory.high` 是柔性压力边界。

当 cgroup 超过该值时：

```text
业务进程
    │
    ▼
被施加回收和节流压力
    │
    ▼
尝试把内存压回 high 附近
```

它通常不像 `memory.max` 那样直接成为最终 OOM 硬边界。

常见设计思路：

```text
memory.high
└── 提前施加压力和节流

memory.max
└── 最终硬限制
```

这样可以在真正 OOM 前观察到问题。

---

### 16.6 一个 cgroup 配置示例

假设：

```text
memory.high     = 800 MiB
memory.max      = 1 GiB
memory.swap.max = 512 MiB
```

可以粗略理解为：

```text
驻留内存硬上限约 1 GiB
Swap 使用上限约 512 MiB
```

这不是一个简单、绝对的“总共 1.5 GiB 可用内存”公式。

实际行为还会受到以下因素影响：

- Page Cache 是否可回收；
- tmpfs 和共享内存；
- 页面共享；
- 内核内存；
- cgroup 层级关系；
- 父 cgroup 限制；
- 宿主机实际 Swap 空间；
- 页面是否可换出；
- 系统全局内存压力。

---

### 16.7 为什么宿主机还有内存，容器仍然会 OOM

假设：

```text
宿主机：64 GiB RAM
容器 memory.max：2 GiB
```

即使宿主机还有 30 GiB 可用，容器一旦达到自己的 2 GiB 限制，内核仍然只会在该 cgroup 中回收：

```text
容器达到 memory.max
        │
        ▼
在容器 cgroup 中回收
        │
        ▼
无法回收
        │
        ▼
memcg OOM
```

因为 `memory.max` 定义的是该 cgroup 的资源边界。

如果同时：

```text
memory.swap.max = 0
```

而该容器主要使用匿名内存，那么匿名页不能通过 Swap 释放驻留内存，容器可能更早触发 memcg OOM。

---

## 17. cgroup v1 与 v2 的 Swap 限制区别

### 17.1 cgroup v1

cgroup v1 中常见：

```text
memory.limit_in_bytes
memory.memsw.limit_in_bytes
```

其中：

```text
memory.memsw.limit_in_bytes
```

表示：

```text
内存 + Swap 的组合限制
```

例如：

```text
memory.limit_in_bytes       = 1 GiB
memory.memsw.limit_in_bytes = 1.5 GiB
```

可以近似理解为该 cgroup 在 1 GiB 内存限制之外，最多再使用约 512 MiB Swap。

---

### 17.2 cgroup v2

cgroup v2 使用：

```text
memory.max
memory.swap.max
```

其中：

- `memory.max`：驻留内存硬限制；
- `memory.swap.max`：Swap 使用限制；
- 两者是分开表达的。

必须特别注意：

> cgroup v2 的 `memory.swap.max` 只表示 Swap 上限，不是“内存加 Swap 的总上限”。

---

## 18. 全局 OOM 与 cgroup OOM

### 18.1 全局 OOM

宿主机整体无法满足内存分配：

```text
整个系统内存不足
        │
        ▼
全局回收失败
        │
        ▼
Global OOM
        │
        ▼
选择一个或多个进程终止
```

这是整个机器范围的内存不足。

---

### 18.2 cgroup OOM

某个 cgroup 达到自己的限制：

```text
某个 cgroup 达到 memory.max
        │
        ▼
只在该 cgroup 中回收
        │
        ▼
回收失败
        │
        ▼
memcg OOM
```

因此：

```text
宿主机还有内存
≠
容器不会 OOM
```

Swap 是否允许、`memory.swap.max` 如何配置，会显著影响匿名内存较多的容器什么时候发生 memcg OOM。

---

## 19. Swap 的常见实现方式

### 19.1 Swap Partition

使用专门的磁盘分区：

```text
/dev/nvme0n1p3
```

初始化并启用：

```bash
sudo mkswap /dev/nvme0n1p3
sudo swapon /dev/nvme0n1p3
```

特点：

- 结构简单；
- 不依赖普通文件系统布局；
- 容量调整不如 Swap File 灵活；
- 某些休眠场景更容易使用。

---

### 19.2 Swap File

使用普通文件作为 Swap：

```bash
sudo fallocate -l 8G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
```

查看：

```bash
swapon --show
```

特点：

- 创建方便；
- 调整方便；
- 删除方便；
- 现代 Linux 中非常常见；
- 某些 Copy-on-Write 文件系统需要额外配置。

---

### 19.3 zram

zram 在 RAM 中创建一个压缩块设备，并把它作为 Swap 使用。

```text
匿名页
    │
    ▼
压缩
    │
    ▼
zram 设备
```

例如一个 4 KiB 页面压缩后可能只占用 1 KiB：

```text
原始页面：4 KiB
压缩后：  1 KiB
```

虽然仍然消耗 RAM，但可以提高有效内存容量。

代价是压缩和解压需要 CPU。

特点：

- 不依赖磁盘；
- 延迟通常低于磁盘 Swap；
- 适合内存较小的机器；
- 常用于桌面、嵌入式和部分云环境。

---

### 19.4 zswap

zswap 不是独立 Swap 设备，而是后端 Swap 前面的压缩缓存。

```text
匿名页
    │
    ▼
zswap 压缩缓存
    │
    ├── 能继续保留：留在压缩内存中
    │
    └── 缓存压力过大
            │
            ▼
         后端 Swap
```

它通常需要真正的后端 Swap 设备或 Swap File。

简单对比：

| 技术      | 本质                           |
| --------- | ------------------------------ |
| zram      | 压缩 RAM 块设备，直接作为 Swap |
| zswap     | 后端 Swap 前面的压缩缓存       |
| 普通 Swap | 磁盘或 SSD 上的后备空间        |

---

## 20. 如何观察 Swap

判断 Swap 是否有问题，不能只看 Swap 已使用多少。

更应该结合：

- Swap-in / Swap-out；
- Major Page Fault；
- Memory PSI；
- I/O 延迟；
- cgroup `memory.events`；
- 业务延迟和吞吐。

### 20.1 查看内存和 Swap 总量

```bash
free -h
```

例如：

```text
               total   used   free
Mem:            16Gi    12Gi   500Mi
Swap:            8Gi     2Gi     6Gi
```

注意：

> `Swap used = 2 GiB` 不代表系统当前正在频繁换页。

这些页面可能是很久以前换出的冷页。

如果当前没有内存压力，内核没有必要为了让 Swap 看起来为空而主动把它们全部读回 RAM。

---

### 20.2 查看启用的 Swap 区域

```bash
swapon --show
```

示例：

```text
NAME      TYPE SIZE USED PRIO
/swapfile file   8G 1.2G   -2
```

---

### 20.3 查看 `/proc/meminfo`

```bash
grep -E \
'MemAvailable|AnonPages|Cached|Shmem|SwapTotal|SwapFree|SwapCached' \
/proc/meminfo
```

常见字段：

```text
MemAvailable
└── 估算当前在不发生严重 Swap 的情况下还能分配多少内存

AnonPages
└── 匿名页

Cached
└── 文件缓存等

Shmem
└── tmpfs 和共享内存

SwapTotal
└── Swap 总量

SwapFree
└── 剩余 Swap

SwapCached
└── 仍在 RAM 中，同时又与 Swap 副本关联的页面
```

---

### 20.4 查看实时 Swap-in 和 Swap-out

```bash
vmstat 1
```

重点关注：

```text
si
└── 每秒从 Swap 读入的数量

so
└── 每秒写入 Swap 的数量
```

偶尔出现 `si`、`so` 不一定有问题。

如果它们持续较高，并且同时伴随应用延迟上升，则可能发生 Thrashing。

---

### 20.5 查看进程 Swap 使用

```bash
grep VmSwap /proc/<PID>/status
```

或者：

```bash
grep -E 'Rss|Pss|Swap' /proc/<PID>/smaps_rollup
```

需要注意：

- 共享页面会让进程级统计更复杂；
- 不能总是简单把所有进程的 Swap 相加，作为严格准确的全局值。

---

### 20.6 查看 Memory PSI

系统级：

```bash
cat /proc/pressure/memory
```

可能看到：

```text
some avg10=2.10 avg60=1.50 avg300=0.80 total=...
full avg10=0.30 avg60=0.20 avg300=0.10 total=...
```

含义：

```text
some
└── 至少有部分任务因为内存压力受到阻塞

full
└── 所有非空闲任务都因为内存压力而停滞
```

`full` 是更严重的信号。

cgroup v2 中也可以查看：

```bash
cat /sys/fs/cgroup/<group>/memory.pressure
```

---

### 20.7 查看 cgroup 内存事件

```bash
cat /sys/fs/cgroup/<group>/memory.events
cat /sys/fs/cgroup/<group>/memory.swap.events
```

常见字段可能包括：

```text
low
high
max
oom
oom_kill
```

如果内核提供 `memory.swap.events`，还应关注：

```text
high
max
fail
```

它们分别帮助判断 Swap 是否超过 `memory.swap.high`、触碰 `memory.swap.max`，以及系统或 cgroup 的 Swap 分配是否失败。

这些信息有助于判断：

- 是否频繁超过 `memory.high`；
- 是否碰到 `memory.max`；
- 是否发生 memcg OOM；
- 是否真的有进程被 OOM Killer 杀死。

---

## 21. 一个完整的 cgroup、Swap 与 OOM 流程

假设某个容器配置：

```text
memory.high     = 800 MiB
memory.max      = 1 GiB
memory.swap.max = 512 MiB
```

进程不断申请匿名内存。

第一阶段：超过 `memory.high`。

```text
进程申请内存
      │
      ▼
memory.current 增长
      │
      ▼
超过 memory.high
      │
      ├── 进程受到节流
      ├── 回收 Page Cache
      ├── 回收部分内核缓存
      └── 换出冷匿名页
              │
              ▼
      memory.swap.current 增长
```

第二阶段：接近 `memory.max`。

```text
memory.current 接近 memory.max
        │
        ▼
更强烈的 cgroup 回收
        │
        ├── 丢弃文件页
        ├── 写回脏文件页
        ├── 换出匿名页
        └── 回收部分 slab
```

第三阶段：Swap 也到达上限。

```text
memory.swap.current
        │
        ▼
达到 memory.swap.max
```

如果此时没有足够可回收页面：

```text
新的内存 charge 失败
        │
        ▼
memcg OOM
        │
        ▼
在 cgroup 中选择进程终止
```

整体流程：

```text
                      ┌────────────────┐
                      │ memory.high    │
                      │ 柔性压力边界    │
                      └────────┬───────┘
                               │
                               ▼
程序分配匿名页 ─────► RAM ───► 内存回收
                               │
               ┌───────────────┴────────────────┐
               │                                │
               ▼                                ▼
         回收 Page Cache                   换出匿名页
                                                │
                                                ▼
                                              Swap
                                                │
                                      memory.swap.max
                                                │
                                                ▼
                              无法继续换出且达到 memory.max
                                                │
                                                ▼
                                             memcg OOM
```

---

## 22. 常见误解

### 22.1 Swap 就是额外 RAM

不准确。

Swap 提供的是后备容量，不提供和 RAM 相同的性能。

---

### 22.2 只要使用了 Swap，系统就有问题

不准确。

冷匿名页长期留在 Swap 中可能完全正常。

真正需要关注的是：

- 持续 Swap-in；
- 持续 Swap-out；
- Major Page Fault；
- Memory PSI；
- I/O 延迟；
- 业务延迟。

---

### 22.3 Swap 满了就一定马上 OOM

不一定。

系统可能仍然拥有：

- 可回收 Page Cache；
- 可回收 slab；
- 可写回脏文件页；
- 充足的 RAM；
- 可释放的其他缓存。

Swap 满只表示无法继续通过换出匿名页获得更多 RAM。

---

### 22.4 内存中还有 Page Cache，就不应该使用 Swap

不一定。

如果一部分匿名页很冷，而文件缓存很热，把冷匿名页换出、保留热 Page Cache 可能更高效。

---

### 22.5 swappiness=0 就等于关闭 Swap

不等于。

关闭全局 Swap 使用：

```bash
swapoff -a
```

禁止某个 cgroup 使用 Swap：

```text
memory.swap.max = 0
```

---

### 22.6 关闭 Swap 一定能提高性能

不一定。

关闭 Swap 的确可以避免磁盘换页延迟，但也意味着：

- 冷匿名页不能换出；
- 短时内存峰值更容易触发 OOM；
- 冷匿名页可能挤压热 Page Cache；
- 匿名内存较多的容器更容易发生 memcg OOM。

是否关闭 Swap，需要结合工作负载、延迟目标和故障策略判断。

---

### 22.7 Kubernetes 必须关闭 Swap

这是一个和 Kubernetes 版本、节点配置及 kubelet 参数有关的问题，不能简单归纳为所有场景都必须永久关闭。

从 Linux 内存管理角度看，需要分清：

```text
宿主机是否启用 Swap

容器 cgroup 是否允许使用 Swap

kubelet 是否接受节点存在 Swap

Pod 和 QoS 策略如何约束内存
```

这些是不同层次的问题。

---

## 23. 一个可选的实验

> 建议只在测试机、虚拟机或实验 cgroup 中执行，不要在生产环境直接制造内存压力。

### 23.1 查看当前 Swap

```bash
free -h
swapon --show
sysctl vm.swappiness
```

### 23.2 创建一个 Swap File

```bash
sudo fallocate -l 2G /swapfile-test
sudo chmod 600 /swapfile-test
sudo mkswap /swapfile-test
sudo swapon /swapfile-test
```

确认：

```bash
swapon --show
```

### 23.3 观察内存指标

打开一个终端：

```bash
vmstat 1
```

另一个终端：

```bash
watch -n 1 'grep -E "MemAvailable|AnonPages|SwapTotal|SwapFree|SwapCached" /proc/meminfo'
```

再观察 PSI：

```bash
watch -n 1 cat /proc/pressure/memory
```

### 23.4 使用受控工具制造匿名内存压力

如果安装了 `stress-ng`，可以在测试环境中运行：

```bash
stress-ng --vm 1 --vm-bytes 70% --vm-keep --timeout 60s
```

观察：

- `MemAvailable`；
- `AnonPages`；
- `SwapFree`；
- `vmstat si/so`；
- Memory PSI；
- 系统响应延迟。

### 23.5 关闭测试 Swap

```bash
sudo swapoff /swapfile-test
sudo rm -f /swapfile-test
```

如果关闭时页面仍在 Swap 中，内核需要先把它们重新移回 RAM，因此必须保证有足够可用内存。

---

## 24. Linux 内核源码学习路径

如果下一步从源码角度理解 Swap，可以按照以下顺序学习。

### 24.1 `mm/vmscan.c`

重点理解：

- `kswapd`；
- Direct Reclaim；
- 页面扫描；
- 匿名页和文件页回收；
- LRU；
- Multi-Gen LRU；
- folio 回收。

可以把它理解为：

```text
决定“回收谁”
```

---

### 24.2 `mm/swapfile.c`

重点理解：

- Swap Area 管理；
- Swap Slot 分配；
- Swap Entry；
- `swapon`；
- `swapoff`。

可以把它理解为：

```text
决定“Swap 空间如何管理”
```

---

### 24.3 `mm/swap_state.c`

重点理解：

- Swap Cache；
- RAM 页面和 Swap 副本的关系；
- 页面查找和状态管理。

可以把它理解为：

```text
管理“内存页和 Swap Slot 的关系”
```

---

### 24.4 `mm/page_io.c`

重点理解：

- Swap 页面 I/O；
- 页面如何写入 Swap；
- 页面如何从 Swap 读取。

可以把它理解为：

```text
负责“Swap 数据怎么读写”
```

---

### 24.5 `mm/memory.c`

重点关注 Swap Fault 路径，例如：

```c
do_swap_page()
```

它处理：

```text
进程访问 Swap Entry
        │
        ▼
触发缺页异常
        │
        ▼
把页面重新换入 RAM
```

---

### 24.6 `mm/memcontrol.c`

重点理解：

- cgroup 内存记账；
- cgroup reclaim；
- `memory.high`；
- `memory.max`；
- Swap 记账；
- memcg OOM。

可以把它理解为：

```text
决定“哪个 cgroup 使用了多少内存和 Swap”
```

现代 Linux 内存管理源码中会大量看到 `folio`。

`folio` 可以看作是内核为改善传统 `struct page` 使用方式而引入的一层更高层抽象。

---

## 25. 最终整体模型

Swap 的核心对象不是整个进程，而是：

```text
内存页
```

更准确地说，Swap 主要面向：

```text
可换出的匿名页
以及
shmem / tmpfs 页面
```

完整流程：

```text
进程访问虚拟地址
        │
        ▼
匿名页驻留在 RAM
        │
        ▼
系统或 cgroup 出现内存压力
        │
        ▼
内核判断页面长期不活跃
        │
        ▼
页面内容写入 Swap
        │
        ▼
页表项改为 Swap Entry
        │
        ▼
释放物理页
        │
        ▼
程序以后再次访问
        │
        ▼
Page Fault
        │
        ▼
从 Swap 读取页面
        │
        ▼
重新映射到物理内存
```

Swap、Page Cache、cgroup 和 OOM 的关系可以浓缩为：

```text
Page Cache
└── 文件页有原始文件作为后备存储
    干净页可以直接丢弃

Swap
└── 为匿名页提供后备存储
    使冷匿名页能够离开 RAM

cgroup
└── 限制一组进程可以使用多少 RAM 和 Swap
    cgroup v2 使用 memory.max 和 memory.swap.max 分开控制

OOM
└── 当分配无法满足，并且回收、写回、换出都无法解决时发生
```

最后记住四句话：

1. **Swap 主要解决匿名页没有普通文件后备存储的问题。**
2. **Swap 可以延迟或避免部分 OOM，但不能修复持续内存泄漏。**
3. **Page Cache 和匿名内存会竞争 RAM，适度 Swap 有时反而能提高整体效率。**
4. **判断 Swap 是否有问题，不能只看 Swap Used，要结合 `si/so`、Page Fault、Memory PSI、I/O 和业务延迟。**

---

## 26. 参考资料方向

- [Linux cgroup v2：Memory Controller 与 Swap 接口](https://docs.kernel.org/admin-guide/cgroup-v2.html)
- [`vm.swappiness` 与虚拟内存 sysctl](https://docs.kernel.org/admin-guide/sysctl/vm.html#swappiness)
- [Linux Memory Management Concepts](https://docs.kernel.org/admin-guide/mm/concepts.html)
- [Linux Page Cache](https://docs.kernel.org/mm/page_cache.html)
