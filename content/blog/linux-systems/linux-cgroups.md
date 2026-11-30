---
title: 'Linux cgroup v1 与 v2：从内核机制到容器与 gVisor'
description: 从 cgroup 层级、task 归属和控制器入手，梳理 Linux v1 与 v2 的区别，以及 systemd、容器运行时、Kubernetes 和 gVisor 如何使用它们。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux Kernel · Control Groups version 1'
    url: https://docs.kernel.org/6.12/admin-guide/cgroup-v1/index.html
    revision: v6.12
  - label: 'Linux Kernel · Control Group v2'
    url: https://docs.kernel.org/6.12/admin-guide/cgroup-v2.html
    revision: v6.12
  - label: 'Linux man-pages · cgroup_namespaces(7)'
    url: https://man7.org/linux/man-pages/man7/cgroup_namespaces.7.html
  - label: 'Kubernetes · Resource Management for Pods and Containers'
    url: https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/
  - label: 'gVisor · Architecture Guide'
    url: https://gvisor.dev/docs/architecture_guide/intro/
---

> 本文面向正在从源码角度学习 Linux 进程、线程、容器与 gVisor 的读者。
>
> 阅读本文前，建议已经理解：
>
> - process、thread
> - PID、TID、TGID
> - fork、clone、pthread
> - execve
> - 进程退出与回收
> - Linux task
> - 线程调度、阻塞、唤醒与上下文切换

进程创建与程序装载的背景可参考 [Linux 进程创建与 execve](../fork-exec-execve/)。

本文首先建立 cgroup 的完整整体模型，再逐步进入：

- cgroup v1 与 cgroup v2
- Linux task 与线程归属
- CPU、cpuset、memory、I/O、pids controller
- cgroup namespace
- systemd
- Docker、containerd、runc
- Kubernetes requests、limits 与 QoS
- pthread 与 Go goroutine
- gVisor 中的 host cgroup 与 guest task
- Linux 内核源码结构与调用链
- Ubuntu 24.04 cgroup v2 实验
- Linux 与 gVisor 源码阅读顺序

如果已经掌握 controller 基础，希望继续学习如何从嵌套 hierarchy 计算进程的有效 CPU/内存容量，以及为什么 capacity、allocated、usage 和 available 不能混用，见 [Linux cgroup 有效资源容量与调度记账](../cgroup-capacity-and-scheduler-accounting/)。

---

## 1. cgroup 的核心问题

### 1.1 Linux 内核实际调度的对象

Linux 内核调度的基本对象是 `task_struct`，也就是 Linux task。

一个单线程进程通常对应一个 task：

```text
process
└── task_struct
```

一个多线程进程对应多个 task：

```text
process / thread group
├── task_struct 1000
├── task_struct 1001
├── task_struct 1002
└── task_struct 1003
```

这些 task 可能分别对应：

- 主线程
- pthread 创建的线程
- Go runtime 创建的 OS thread
- JVM 工作线程
- 数据库后台线程

如果 Linux 只逐个管理 task，就很难表达以下资源需求：

```text
限制一个 Web 服务的所有进程和线程最多使用 2 个 CPU

限制一个容器中的所有进程总共最多使用 512 MiB 内存

限制一个 Pod 最多创建 1024 个线程和进程

让在线服务比离线批处理任务拥有更高的 CPU 权重

统计一个业务整体使用了多少 CPU、内存和块设备 I/O
```

cgroup 就是为了解决这类“按工作负载整体管理资源”的问题。

---

### 1.2 cgroup 的整体模型

cgroup 的核心能力是：

> 把一组 Linux task 组织成一棵树，再由不同 controller 对树中的 task 进行资源统计、分配、保护和限制。

整体结构如下：

```mermaid
flowchart TD
    cgroup["Linux cgroup"] --> core["cgroup core：组织 task 并维护层级"]
    cgroup --> controllers["Controller：统计、分配、保护和限制资源"]
    core --> membership["cgroup.procs、cgroup.threads、cgroup.subtree_control"]
    controllers --> resources["CPU、内存、I/O、进程数和 cpuset"]
```

最重要的一句话是：

> **cgroup core 决定“哪些 task 属于同一组”，controller 决定“这一组能使用多少资源”。**

cgroup 本身不是容器，也不负责：

- 文件系统隔离
- 网络隔离
- hostname 隔离
- PID 视图隔离
- 用户隔离

这些主要由 namespace 完成。

可以简单区分：

```text
namespace
    回答：进程能够看到什么

cgroup
    回答：进程能够使用多少资源
```

---

## 2. 为什么需要 cgroup

假设一台机器拥有：

```text
8 CPU
16 GiB memory
```

上面运行两个服务：

```text
service-a
├── process 100
│   ├── thread 100
│   ├── thread 101
│   └── thread 102
└── process 110

service-b
├── process 200
└── process 210
```

没有 cgroup 时，Linux 内核看到的是多个独立 task：

```text
task 100
task 101
task 102
task 110
task 200
task 210
```

Linux 内核本身并不知道：

```text
100、101、102、110 属于 service-a
200、210 属于 service-b
```

传统机制可以控制单个 task，例如：

- `nice`
- `setpriority`
- `sched_setaffinity`
- `setrlimit`
- `ulimit`

但它们难以自然表达：

```text
service-a 的所有进程和线程加起来最多使用 2 CPU

service-a 的所有进程共享 1 GiB memory limit

service-a 后续 fork 出来的所有子进程自动继承限制
```

cgroup 给 task 增加了一个分组维度：

```text
root
├── service-a
│   ├── task 100
│   ├── task 101
│   ├── task 102
│   └── task 110
└── service-b
    ├── task 200
    └── task 210
```

controller 就可以围绕整个组进行控制。

cgroup 主要解决以下问题：

1. **统计**

   ```text
   这组 task 使用了多少 CPU、内存和 I/O
   ```

2. **硬限制**

   ```text
   这组 task 最多可以使用多少资源
   ```

3. **权重分配**

   ```text
   资源发生竞争时，哪一组获得更多份额
   ```

4. **资源放置**

   ```text
   task 只能运行在哪些 CPU
   内存只能从哪些 NUMA node 分配
   ```

5. **资源保护**

   ```text
   内存压力下，哪些工作负载应优先保留内存
   ```

6. **层级管理**

   ```text
   子 cgroup 不能突破父 cgroup 的资源边界
   ```

---

## 3. cgroup 管理的是进程、线程还是 task

### 3.1 内核底层管理的是 task

Linux 内核中的基本对象是：

```c
struct task_struct
```

因此，cgroup 最终控制的也是 Linux task。

一个进程包含一个或多个 task：

```text
process
└── thread group
    ├── task_struct
    ├── task_struct
    └── task_struct
```

每个 pthread 通常都对应一个 Linux task，并拥有自己的 TID。

---

### 3.2 `cgroup.procs`

`cgroup.procs` 提供进程粒度的接口。

读取它时，一般看到的是进程 ID，也就是 TGID 语义。

例如：

```bash
cat cgroup.procs
```

写入一个 PID 或某个线程的 TID：

```bash
echo 1234 > cgroup.procs
```

内核会把该线程所属的整个 thread group 移动到目标 cgroup。

也就是说：

```text
向 cgroup.procs 写入某个线程的 TID
                    │
                    ▼
整个多线程进程一起移动
```

例如：

```text
process 1000
├── TID 1000
├── TID 1001
└── TID 1002
```

执行：

```bash
echo 1001 > cgroup.procs
```

结果不是只移动 TID 1001，而是：

```text
TID 1000
TID 1001
TID 1002
```

全部进入目标 cgroup。

---

### 3.3 `cgroup.threads`

`cgroup.threads` 提供线程粒度的接口。

读取：

```bash
cat cgroup.threads
```

可以看到每个 Linux task 的 TID。

在线程模式允许的情况下：

```bash
echo 1001 > cgroup.threads
```

可以只移动某个线程。

但这不意味着任意线程都可以随意移动到任意 cgroup。

线程只能在同一个 threaded domain 中移动，不能把共享同一地址空间的线程拆到互不相关的 memory domain 中。

---

### 3.4 task 如何进入 cgroup

task 进入 cgroup 主要有以下几种方式。

#### 方式一：继承父 task 的 cgroup

父进程执行：

```text
fork()
clone()
pthread_create()
```

创建新 task 时，新 task 默认继承父 task 的 cgroup 归属。

```text
parent task 位于 /service-a
            │
            ▼
fork / clone
            │
            ▼
child task 默认也位于 /service-a
```

#### 方式二：写入 `cgroup.procs`

```bash
echo PID > cgroup.procs
```

移动整个进程。

#### 方式三：写入 `cgroup.threads`

```bash
echo TID > cgroup.threads
```

在线程模式中移动单个线程。

#### 方式四：`clone3(CLONE_INTO_CGROUP)`

Linux 支持创建 task 时直接进入指定 cgroup。

概念模型：

```text
clone3()
  ├── 创建 task
  └── 直接放入目标 cgroup
```

这可以避免：

```text
先创建 task
→ task 短暂运行在父 cgroup
→ 再迁移到目标 cgroup
```

之间的竞态窗口。

---

### 3.5 task 如何离开 cgroup

task 不会处于“没有 cgroup”的状态。

所谓离开一个 cgroup，通常只有两种情况：

```text
1. task 被移动到另一个 cgroup

2. task 退出
```

`execve()` 不会创建新的 task，因此通常不会改变 task 的 cgroup 归属。

```text
fork / clone
    可能创建新 task

execve
    替换当前 task 的用户态程序映像
    不改变当前 task 的 cgroup
```

---

## 4. hierarchy、controller、subsystem 与 cgroup filesystem

### 4.1 cgroup

cgroup 是树中的一个节点。

```text
root
├── online
│   ├── api
│   └── gateway
└── offline
    └── batch
```

这里的：

- `root`
- `online`
- `api`
- `gateway`
- `offline`
- `batch`

都是 cgroup。

一个 cgroup 可以：

- 包含 task
- 包含子 cgroup
- 拥有 controller 配置
- 维护统计数据
- 产生资源事件

---

### 4.2 hierarchy

Hierarchy 是完整的 cgroup 树。

```text
                hierarchy
                    │
                   root
                  /    \
              online  offline
               /  \       \
             api gateway  batch
```

v1 允许存在多棵 hierarchy。

v2 的核心思想是 unified hierarchy，也就是统一使用一棵主要资源树。

---

### 4.3 controller

Controller 是具体的资源控制模块。

常见 controller：

```text
cpu
    CPU 调度权重和 CPU 带宽

cpuset
    CPU 与 NUMA node 放置

memory
    内存统计、保护、回收、限制和 OOM

io
    块设备 I/O 统计、权重和限速

pids
    限制 Linux task 数量
```

cgroup core 并不直接完成 CPU throttle 或内存回收。

它只负责：

- 树
- task 归属
- controller 启用
- 接口与生命周期

真正资源控制由各 controller 实现。

---

### 4.4 subsystem

`subsystem` 是 cgroup v1 文档和 Linux 内核源码中常见的旧称。

多数情况下：

```text
subsystem ≈ controller
```

Linux 源码中仍会看到：

```c
struct cgroup_subsys
struct cgroup_subsys_state
```

其中：

```text
cgroup_subsys
    表示一个 controller 的操作集合

cgroup_subsys_state
    表示某个 controller 在某个 cgroup 节点上的状态
```

---

### 4.5 cgroup filesystem

cgroup 通过伪文件系统向用户空间暴露。

v1 使用：

```bash
mount -t cgroup ...
```

v2 使用：

```bash
mount -t cgroup2 none /sys/fs/cgroup
```

在 cgroupfs 中：

```text
目录
    表示 cgroup 节点

文件
    表示成员关系、配置、统计或事件接口
```

例如：

```text
/sys/fs/cgroup/
├── cgroup.procs
├── cgroup.controllers
├── cgroup.subtree_control
├── cpu.max
├── cpu.stat
├── memory.current
├── memory.max
├── memory.events
└── demo/
```

这些不是磁盘中的普通文件。

例如：

```bash
echo "50000 100000" > cpu.max
```

最终会进入：

```text
write()
  │
  ▼
VFS
  │
  ▼
kernfs
  │
  ▼
cgroup/controller 对应的写处理函数
  │
  ▼
更新内核中的 controller 状态
```

---

## 5. cgroup v1 的多 hierarchy 模型

### 5.1 为什么 v1 允许多棵树

cgroup v1 的设计目标之一是灵活。

不同资源可能需要按照不同方式对 task 分组。

例如，CPU 按业务类型分组：

```text
CPU hierarchy

root
├── frontend
└── backend
```

memory 按租户分组：

```text
memory hierarchy

root
├── tenant-a
└── tenant-b
```

I/O 按优先级分组：

```text
blkio hierarchy

root
├── latency-sensitive
└── batch
```

同一个 task 可以同时具有多个不同路径：

```text
CPU hierarchy:
    /frontend

memory hierarchy:
    /tenant-a

blkio hierarchy:
    /latency-sensitive
```

因此在 v1 系统中，常见目录结构是：

```text
/sys/fs/cgroup/cpu/
/sys/fs/cgroup/cpuacct/
/sys/fs/cgroup/memory/
/sys/fs/cgroup/blkio/
/sys/fs/cgroup/pids/
```

每个挂载点都可能对应一棵独立 hierarchy。

---

### 5.2 v1 中 task 如何关联多个 hierarchy

概念上：

```text
task_struct
    │
    ▼
css_set
    ├── cpu controller state    -> /frontend
    ├── memory controller state -> /tenant-a
    └── blkio controller state  -> /latency-sensitive
```

一个 task 通过 `css_set` 关联一组 controller state。

在 v1 中，这些 controller state 可能来自不同 hierarchy。

这也是 `css_set` 设计复杂的重要原因之一。

---

## 6. v1 多 hierarchy 带来的问题

### 6.1 工作负载没有唯一 cgroup 身份

同一个进程可能同时属于：

```text
CPU 视角：
    /frontend

memory 视角：
    /tenant-a

I/O 视角：
    /latency-sensitive

freezer 视角：
    /job-42
```

因此，“这个进程属于哪个 cgroup”没有唯一答案。

---

### 6.2 用户空间需要维护多棵相似树

创建一个容器时，运行时可能需要分别创建：

```text
/sys/fs/cgroup/cpu/docker/<id>
/sys/fs/cgroup/memory/docker/<id>
/sys/fs/cgroup/blkio/docker/<id>
/sys/fs/cgroup/pids/docker/<id>
```

然后：

- 设置不同文件
- 写入同一批 PID
- 确保路径一致
- 确保生命周期一致
- 确保删除顺序一致

这增加了运行时和 system manager 的复杂性。

---

### 6.3 controller 难以协作

假设 memory controller 记录了某 cgroup 的 page cache。

这些脏页稍后写回块设备时，I/O controller 需要知道：

```text
这次 I/O 应归属于哪个 I/O cgroup？
```

但 memory hierarchy 和 blkio hierarchy 可能完全不同。

```text
memory:
    /tenant-a

blkio:
    /latency-sensitive
```

controller 之间无法依赖统一拓扑。

---

### 6.4 线程粒度语义不统一

CPU 资源比较容易按线程拆分：

```text
thread-a 获得更多 CPU
thread-b 获得更少 CPU
```

但 memory 往往是共享的：

```text
多个线程共享同一 mm_struct
共享地址空间
共享堆
共享 page cache
```

I/O 也可能来源于：

- 某个线程
- 内核 writeback 线程
- 共享文件映射
- 异步 I/O

因此，不同 controller 对线程拆分的语义很难一致。

---

### 6.5 delegation 难以安全实现

如果把一部分 cgroup 树交给容器或普通用户管理，v1 必须同时处理多棵 hierarchy：

```text
CPU tree
memory tree
I/O tree
pids tree
```

需要保证：

- 权限同步
- 路径同步
- controller 不越权
- task 不逃逸父级限制
- 多棵树之间状态一致

因此 v1 delegation 很复杂。

---

## 7. cgroup v2 的 unified hierarchy

### 7.1 一棵统一资源树

v2 使用统一 hierarchy：

```text
/sys/fs/cgroup
└── root
    ├── system.slice
    ├── user.slice
    └── kubepods.slice
        ├── guaranteed
        ├── burstable
        └── besteffort
```

一个工作负载具有统一路径：

```text
CPU 视角
memory 视角
I/O 视角
pids 视角
      │
      ▼
都基于同一个 cgroup 节点
```

统一的是：

- task 归属
- 层级拓扑
- delegation 边界
- 父子关系

并不是要求每个节点都启用全部 controller。

---

### 7.2 为什么统一 hierarchy 更合理

统一 hierarchy 带来以下优势：

1. 工作负载拥有唯一 cgroup 路径。
2. 不同 controller 使用相同父子拓扑。
3. 用户空间只需要维护一棵树。
4. delegation 更清晰。
5. controller 更容易协同。
6. 线程粒度和 domain 粒度的规则更明确。
7. 容器与 systemd 更容易建立稳定资源模型。

---

## 8. `/sys/fs/cgroup` 中的目录与文件

Ubuntu 24.04 默认通常使用 cgroup v2。

确认方式：

```bash
stat -fc %T /sys/fs/cgroup
```

预期输出：

```text
cgroup2fs
```

还可以查看：

```bash
mount | grep cgroup
```

典型输出：

```text
cgroup2 on /sys/fs/cgroup type cgroup2 (...)
```

目录结构可能类似：

```text
/sys/fs/cgroup/
├── cgroup.controllers
├── cgroup.events
├── cgroup.procs
├── cgroup.stat
├── cgroup.subtree_control
├── cgroup.threads
├── cgroup.type
├── cpu.max
├── cpu.stat
├── cpu.weight
├── memory.current
├── memory.events
├── memory.max
├── memory.stat
├── pids.current
├── pids.max
├── system.slice/
├── user.slice/
└── machine.slice/
```

含义：

```text
目录
    一个 cgroup 节点

cgroup.* 文件
    cgroup core 接口

cpu.* 文件
    CPU controller 接口

memory.* 文件
    memory controller 接口

io.* 文件
    I/O controller 接口

pids.* 文件
    pids controller 接口

cpuset.* 文件
    cpuset controller 接口
```

---

## 9. `cgroup.controllers` 与 `cgroup.subtree_control`

### 9.1 `cgroup.controllers`

读取：

```bash
cat cgroup.controllers
```

可能输出：

```text
cpuset cpu io memory hugetlb pids
```

它表示：

> 当前 cgroup 可以交给其子 cgroup 使用的 controller。

可以记成：

```text
cgroup.controllers
    当前节点“有能力继续向下启用”的 controller
```

---

### 9.2 `cgroup.subtree_control`

读取：

```bash
cat cgroup.subtree_control
```

可能输出：

```text
cpu memory pids
```

写入：

```bash
echo "+cpu +memory +pids" > cgroup.subtree_control
```

它表示：

> 当前 cgroup 让哪些 controller 开始管理自己的直接子 cgroup。

注意：

```text
cgroup.subtree_control
不是用于限制当前节点本身
而是用于把 controller 向下一层启用
```

记忆方式：

```text
cgroup.controllers
    我可以向下启用什么

cgroup.subtree_control
    我实际向下启用了什么
```

---

### 9.3 top-down constraint

controller 必须由父节点向下启用。

```text
root
└── team
    └── api
```

如果 root 只启用：

```text
cpu memory
```

那么 team 的：

```text
cgroup.controllers
```

最多只会看到：

```text
cpu memory
```

team 不能凭空启用：

```text
io
```

这就是 top-down constraint。

---

## 10. no internal process constraint

对于普通 domain controller，v2 不希望一个管理节点同时：

- 直接包含进程
- 又管理带 controller 的子 cgroup

不推荐的结构：

```text
team
├── process A
├── process B
├── api
└── batch
```

如果 team 开启：

```text
+cpu +memory
```

同时又直接包含进程，就会出现：

```text
父级 task
和
子 cgroup
```

成为不同层级的资源竞争实体。

v2 推荐：

```text
team
├── api
│   └── process A
└── batch
    └── process B
```

其中：

```text
team
    只作为管理节点

api / batch
    作为叶子 cgroup，容纳进程
```

根 cgroup 是例外。

---

## 11. domain cgroup、threaded cgroup 与 threaded domain

### 11.1 domain cgroup

大多数容器、systemd service 和 Kubernetes Pod 使用 domain cgroup。

普通 domain cgroup 要求：

> 同一进程的全部线程位于同一个 cgroup。

例如：

```text
api
├── process 100
│   ├── TID 100
│   ├── TID 101
│   └── TID 102
└── process 200
```

它适合：

- memory
- io
- cpu
- pids

因为这些资源很多具有进程级或工作负载级语义。

---

### 11.2 threaded cgroup

某些应用希望同一个进程内的不同线程拥有不同 CPU 策略。

例如数据库：

```text
database process
├── request threads
├── compaction threads
└── statistics threads
```

可以建立 threaded subtree：

```text
database
├── request
├── compaction
└── statistics
```

然后把线程写入不同的：

```text
cgroup.threads
```

---

### 11.3 threaded domain

threaded subtree 的顶部节点称为 threaded domain，也常称 thread root。

```text
A: domain threaded
├── B: threaded
└── C: threaded
```

其中：

```text
A
    threaded domain

B、C
    threaded cgroup
```

无法合理归属单一线程的共享资源，仍然归属于顶部 threaded domain。

---

### 11.4 `cgroup.type`

读取：

```bash
cat cgroup.type
```

可能看到：

```text
domain
domain threaded
threaded
domain invalid
```

新建 cgroup 默认通常是：

```text
domain
```

转换为 threaded：

```bash
echo threaded > cgroup.type
```

线程模式主要适用于可以按线程控制的 controller，例如：

```text
cpu
cpuset
perf_event
pids
```

memory 和 io 属于 domain controller，不适合把共享地址空间和共享 I/O 简单拆为互相独立的线程资源域。

---

## 12. CPU controller

CPU controller 主要提供：

```text
cpu.weight
    竞争时的相对份额

cpu.max
    CPU 带宽硬上限

cpu.stat
    CPU 使用与 throttling 统计
```

---

### 12.1 `cpu.weight`

范围：

```text
1 ～ 10000
```

默认值：

```text
100
```

假设同一父 cgroup 下：

```text
api
    cpu.weight = 100

batch
    cpu.weight = 300
```

如果两者都持续需要 CPU，那么资源竞争时，目标比例大致是：

```text
api : batch
100 : 300
  1 : 3
```

但需要注意：

> `cpu.weight` 不是硬限制，也不是 CPU 预留。

如果 batch 没有任务运行，api 可以使用更多甚至全部可用 CPU。

```text
cpu.weight
只有在兄弟 cgroup 发生 CPU 竞争时才明显生效
```

---

### 12.2 `cpu.max`

格式：

```text
$QUOTA $PERIOD
```

单位通常为微秒。

例如：

```bash
echo "50000 100000" > cpu.max
```

表示：

```text
每 100 ms
最多执行 50 ms
```

约等于：

```text
0.5 CPU 的总执行带宽
```

这不是绑定到半个 CPU，也不是绑定到某个固定 CPU。

一个多线程程序可能：

```text
在 CPU 0 上运行 25 ms
同时在 CPU 1 上运行 25 ms
              │
              ▼
很快耗尽 50 ms quota
              │
              ▼
剩余周期被 throttled
```

无限制配置：

```text
max 100000
```

---

### 12.3 `cpu.stat`

常见字段：

```text
usage_usec
    总 CPU 使用时间

user_usec
    用户态 CPU 时间

system_usec
    内核态 CPU 时间

nr_periods
    经历的配额周期数量

nr_throttled
    被 throttle 的周期数量

throttled_usec
    总 throttle 时间
```

运行链路：

```text
task runnable
    │
    ▼
调度器选择 task
    │
    ▼
task 消耗 CPU runtime
    │
    ├── quota 未耗尽
    │       └── 继续运行
    │
    └── quota 耗尽
            └── cgroup 被 throttled
                    │
                    ▼
               等待下一个 period
```

---

## 13. cpuset controller

cpuset 控制 task 可以在哪些 CPU 上运行，以及内存可以从哪些 NUMA node 分配。

需要区分：

```text
cpu.max
    限制能运行多久

cpuset.cpus
    限制能在哪些 CPU 上运行
```

例如：

```bash
echo "2-3" > cpuset.cpus
```

表示该 cgroup 的 task 只能在 CPU 2 和 CPU 3 上调度。

如果没有 `cpu.max`，task 仍然可能占满 CPU 2 和 CPU 3。

---

### 13.1 `cpuset.cpus`

表示用户请求的 CPU 集合。

格式示例：

```text
0-3
2,4,6
0-3,8-11
```

---

### 13.2 `cpuset.cpus.effective`

表示真正生效的 CPU 集合。

可以近似理解为：

```text
effective CPUs
    =
cpuset.cpus 请求值
∩ 父 cgroup 允许值
∩ 当前 online CPU
```

因此：

```text
cpuset.cpus
    用户配置

cpuset.cpus.effective
    内核最终允许
```

---

### 13.3 `cpuset.mems`

限制内存优先或只能从哪些 NUMA node 分配。

例如：

```bash
echo "0" > cpuset.mems
```

表示使用 NUMA node 0。

---

### 13.4 `cpuset.mems.effective`

表示当前真正生效的 NUMA node 集合。

可以近似理解为：

```text
effective NUMA nodes
    =
cpuset.mems 请求值
∩ 父 cgroup 允许值
∩ 当前 online NUMA node
```

---

### 13.5 与 CPU affinity 的关系

task 可以调用：

```text
sched_setaffinity()
```

设置自己的 CPU affinity。

但 task 自己的 affinity 不能突破 cpuset 限制。

```text
task affinity
    ∩
cpuset.cpus.effective
    =
最终可运行 CPU
```

推荐顺序：

```text
先设置 cpuset.cpus
先设置 cpuset.mems
再启动 task
```

因为修改 NUMA node 配置后，迁移已有内存页面可能有成本，也不能保证所有页面都能立即迁移。

---

## 14. memory controller

memory controller 的常见接口可以分为：

```text
统计
    memory.current

保护
    memory.min
    memory.low

节流
    memory.high

硬限制
    memory.max

事件
    memory.events
```

关于文件读取中的 Page Cache，见 [容器如何读取文件](../container-file-read-path/)。关于 tmpfs、shmem 和容器内存记账，见 [Linux tmpfs 与 shmem](../tmpfs-and-shmem/)。

---

### 14.1 `memory.current`

表示当前 cgroup 及其子树使用的内存。

可能包括：

- 匿名内存
- page cache
- 部分内核内存
- socket buffer
- slab
- 文件映射
- 其他受 memcg 统计的资源

因此：

```text
memory.current
不等于单纯的进程 RSS 之和
```

---

### 14.2 `memory.min`

`memory.min` 提供硬保护。

例如：

```text
memory.min = 512 MiB
```

表示有效保护范围内的内存，正常情况下不会被回收。

可以理解为：

```text
尽量保证至少 512 MiB 内存不被回收
```

但它不是凭空创造内存。

如果整个系统配置了过多 `memory.min`，导致可回收内存不足，系统仍可能发生严重内存压力甚至 OOM。

---

### 14.3 `memory.low`

`memory.low` 提供软保护。

在内存压力下，内核会优先回收未受保护 cgroup 的内存。

只有其他可回收内存不足时，才会回收 `memory.low` 范围内的内存。

区别：

```text
memory.min
    硬保护

memory.low
    尽力保护
```

---

### 14.4 `memory.high`

`memory.high` 是内存节流边界。

超过后不会立即 OOM kill，而是让分配内存的 task 承担更多回收成本。

过程：

```text
task 分配内存
      │
      ▼
memory.current 超过 memory.high
      │
      ▼
task 进入 direct reclaim
      │
      ▼
尝试回收本 cgroup 的内存
      │
      ▼
分配速度变慢
task 被间接 throttle
```

关键点：

> 超过 `memory.high` 本身不会直接触发 cgroup OOM kill。

而且 `memory.high` 不是绝对不可突破的硬边界。

并发分配、回收困难或统计延迟可能使使用量暂时超过该值。

---

### 14.5 `memory.max`

`memory.max` 是内存硬上限。

当新的内存 charge 即将突破 `memory.max`：

```text
内存分配
    │
    ▼
memcg charge
    │
    ▼
即将超过 memory.max
    │
    ▼
在该 cgroup 内尝试 reclaim
    │
    ├── reclaim 成功
    │       └── 分配继续
    │
    └── reclaim 失败
            └── 进入 memcg OOM
                    │
                    ▼
               OOM killer 选择并杀死进程
```

因此，`memory.max` 不是：

```text
一超过数字就立即 kill
```

而是：

```text
达到或试图突破上限
→ 尝试回收
→ 回收失败
→ memcg OOM
→ OOM kill
```

---

### 14.6 `memory.events`

常见字段：

```text
low
    memory.low 保护被突破的次数

high
    超过 memory.high 并进入节流或回收的次数

max
    分配触及 memory.max 的次数

oom
    进入 cgroup OOM 状态的次数

oom_kill
    被 OOM killer 杀死的进程数量

oom_group_kill
    发生整组 OOM kill 的次数
```

可以使用：

```text
memory.oom.group
```

控制发生 OOM 时是否把整个 cgroup 当作一个不可分割的工作负载处理。

---

### 14.7 推荐的 memory 模型

可以把 memory controller 记成：

```text
memory.min / memory.low
    提供保护

memory.high
    提供性能退化、节流和提前反馈

memory.max
    提供最终硬边界
```

---

## 15. `memory.high`、`memory.max`、回收与 OOM 的关系

完整关系如下：

```text
memory.current 上升
        │
        ▼
是否超过 memory.high？
        │
        ├── 否
        │    └── 正常运行
        │
        └── 是
             └── task 承担 direct reclaim
                    │
                    ▼
               性能下降、分配变慢
                    │
                    ▼
是否尝试突破 memory.max？
        │
        ├── 否
        │    └── 继续运行
        │
        └── 是
             └── memcg reclaim
                    │
                    ├── 回收成功
                    │    └── 分配继续
                    │
                    └── 回收失败
                         └── memcg OOM
                                │
                                ▼
                           OOM kill
```

可以简化记忆：

```text
memory.high
    让程序慢下来

memory.max
    不允许继续突破

OOM kill
    是达到 memory.max 后回收失败的最终结果
```

---

## 16. 内存 charge 与 task 迁移

假设进程最初位于 cgroup A：

```text
cgroup A
└── process 1000
```

它分配了 500 MiB 内存。

然后将它移动到 cgroup B：

```bash
echo 1000 > /sys/fs/cgroup/B/cgroup.procs
```

此时：

```text
进程的新 task 归属
    变为 cgroup B

过去已经分配的部分内存
    不一定立即迁移到 cgroup B
```

已有页面可能继续 charge 在 A，直到释放。

后续新分配的内存通常 charge 到 B。

因此：

```text
移动 PID
≠
过去所有内存统计立即搬迁
```

这也是 memory controller 比 CPU controller 更复杂的原因之一。

---

## 17. I/O controller

I/O controller 主要面向块设备 I/O。

常见接口：

```text
io.stat
    统计

io.max
    硬限速

io.weight
    竞争时的相对权重
```

---

### 17.1 `io.stat`

按设备的 major:minor 显示统计。

例如：

```text
8:0 rbytes=1048576 wbytes=2097152 rios=100 wios=50
```

常见字段：

```text
rbytes
    读取字节数

wbytes
    写入字节数

rios
    读 I/O 次数

wios
    写 I/O 次数

dbytes
    discard 字节数

dios
    discard 次数
```

---

### 17.2 `io.max`

可以设置设备带宽上限。

例如：

```bash
echo "8:0 rbps=10485760 wbps=5242880" > io.max
```

表示：

```text
设备 8:0

读取上限：
    10 MiB/s

写入上限：
    5 MiB/s
```

也可以限制 IOPS：

```bash
echo "8:0 riops=100 wiops=50" > io.max
```

表示：

```text
读 IOPS 上限 100
写 IOPS 上限 50
```

---

### 17.3 `io.weight`

设置兄弟 cgroup 在竞争同一设备时的相对权重。

例如：

```text
api
    io.weight = 200

batch
    io.weight = 100
```

发生竞争时，api 目标上获得更高 I/O 份额。

和 `cpu.weight` 一样：

```text
io.weight
是竞争时的相对分配
不是固定带宽保证
```

---

### 17.4 buffered I/O 的特殊性

普通写操作经常先进入 page cache：

```text
write()
   │
   ▼
page cache
   │
   ▼
稍后由内核 writeback
   │
   ▼
形成真正块设备 I/O
```

因此：

- 用户调用 `write()` 返回不等于数据已经写入磁盘
- 真正 I/O 可能由内核 writeback 线程执行
- controller 需要维护 page 与 cgroup 的归属
- 不同文件系统、设备 mapper、I/O scheduler 会影响实际行为

这也是 v2 统一 topology 对 writeback accounting 很重要的原因。

---

## 18. pids controller

pids controller 限制的是 Linux task 数量，而不是只统计传统进程数量。

例如：

```text
1 个进程
+ 100 个 pthread
≈ 101 个 task
```

这些都会消耗 `pids.current`。

---

### 18.1 `pids.max`

设置最大 task 数量：

```bash
echo 100 > pids.max
```

表示该 cgroup 及其子树最多拥有大约 100 个 task。

无限制：

```text
max
```

---

### 18.2 `pids.current`

表示当前 cgroup 及其子树中的 task 数量：

```bash
cat pids.current
```

---

### 18.3 达到限制后的行为

达到 `pids.max` 后，以下操作可能失败：

```text
fork()
clone()
pthread_create()
```

内核通常返回：

```text
-EAGAIN
Resource temporarily unavailable
```

迁移已有 task 不一定被 pids controller 阻止，因此可能出现：

```text
pids.current > pids.max
```

但此时无法继续通过新 `fork()` 或 `clone()` 突破。

---

## 19. cgroup namespace

cgroup namespace 与 cgroup 本身不是一回事。

```text
cgroup
    组织并限制资源

cgroup namespace
    虚拟化 task 看到的 cgroup 路径和根
```

假设宿主机真实路径：

```text
/sys/fs/cgroup/kubepods.slice/pod-123/container-456
```

容器内部可能只看到：

```text
/
```

或者：

```text
/container-456
```

cgroup namespace 主要影响：

```text
/proc/<pid>/cgroup
/proc/<pid>/mountinfo
cgroup filesystem 的可见根
```

它不会自动创建新的资源限制，也不会让容器逃脱宿主机父 cgroup。

```text
宿主机真实 cgroup 限制
          │
          └── 继续生效

容器内看到的路径
          │
          └── 经过 namespace 重映射
```

创建 cgroup namespace 使用：

```text
CLONE_NEWCGROUP
```

cgroup namespace 的主要作用：

- 隐藏宿主机完整 cgroup 路径
- 为容器提供更自然的根视图
- 降低信息泄露
- 改善容器迁移
- 支持更安全的 cgroup delegation

---

## 20. systemd slice、scope 和 service

现代 Linux 系统中，systemd 通常是 cgroup 主树的管理者。

---

### 20.1 slice

slice 是层级资源容器。

典型结构：

```text
-.slice
├── system.slice
├── user.slice
└── machine.slice
```

作用：

- 组织 service 与 scope
- 为整个子树设置资源策略
- 建立系统服务、用户会话和容器的资源层级

---

### 20.2 service

`xxx.service` 表示由 systemd 启动和管理的服务。

例如：

```text
system.slice
└── ssh.service
    └── sshd process
```

service 通常有：

- 主进程
- 子进程
- 资源限制
- 生命周期管理
- 自动重启
- 日志与状态

---

### 20.3 scope

scope 用于管理不是 systemd 直接启动，但需要纳入 systemd cgroup 管理的进程。

例如容器运行时可能创建：

```text
system.slice
└── cri-containerd-xxxx.scope
```

scope 中的进程可能由：

- containerd
- runc
- runsc
- 用户 shell
- 外部程序

启动，但由 systemd 负责 cgroup 生命周期与资源属性。

---

### 20.4 systemd 属性与 cgroup v2 文件

常见映射：

| systemd 属性          | cgroup v2 文件 |
| --------------------- | -------------- |
| `CPUWeight=`          | `cpu.weight`   |
| `CPUQuota=`           | `cpu.max`      |
| `MemoryHigh=`         | `memory.high`  |
| `MemoryMax=`          | `memory.max`   |
| `MemoryLow=`          | `memory.low`   |
| `MemoryMin=`          | `memory.min`   |
| `TasksMax=`           | `pids.max`     |
| `AllowedCPUs=`        | `cpuset.cpus`  |
| `AllowedMemoryNodes=` | `cpuset.mems`  |

现代 systemd 环境推荐遵循：

```text
systemd 管理主 cgroup 树

容器运行时通过 systemd transient unit
或明确 delegate 的子树管理自己的 cgroup
```

避免多个程序随意写同一棵 cgroup 主树。

---

## 21. Docker、containerd、runc 的 cgroup 链路

典型 Docker 容器启动链路：

```text
docker run
    │
    ▼
dockerd
    │
    ▼
containerd
    │
    ▼
生成 OCI runtime spec
    │
    ▼
runc 或 runsc
    │
    ▼
创建 cgroup
设置资源限制
启动容器进程
```

OCI `config.json` 中与 cgroup 相关的部分大致是：

```json
{
  "linux": {
    "cgroupsPath": "...",
    "resources": {
      "cpu": {},
      "memory": {},
      "pids": {},
      "blockIO": {},
      "unified": {}
    }
  }
}
```

典型映射：

```text
OCI cpu.quota + cpu.period
            │
            ▼
cgroup v2 cpu.max

OCI memory.limit
            │
            ▼
cgroup v2 memory.max

OCI pids.limit
            │
            ▼
cgroup v2 pids.max
```

OCI v2 unified 字段可以直接设置 cgroup v2 文件：

```json
{
  "linux": {
    "resources": {
      "unified": {
        "memory.high": "536870912",
        "io.max": "8:0 rbps=10485760"
      }
    }
  }
}
```

---

## 22. Kubernetes 如何使用 cgroup

完整链路：

```text
Pod YAML
   │
   ▼
kube-scheduler
根据 requests 选择 Node
   │
   ▼
kubelet
计算 Pod 和 container 资源参数
   │
   ▼
CRI
   │
   ▼
containerd / CRI-O
   │
   ▼
生成 OCI spec
   │
   ▼
runc / runsc
   │
   ▼
systemd 或 cgroupfs driver
   │
   ▼
Linux cgroup v2
   │
   ▼
scheduler / memory / block layer
真正执行资源限制
```

需要注意：

> Kubernetes API Server 不会直接 throttle CPU，也不会直接执行 OOM kill。

真正执行限制的是节点 Linux 内核中的 controller。

---

## 23. Kubernetes requests、limits 与 Linux cgroup

### 23.1 CPU request

CPU request 主要用于：

1. kube-scheduler 选择 Node。
2. kubelet 计算 CPU 竞争权重。
3. QoS 分类。
4. CPU Manager 策略。

典型映射：

```text
CPU request
    │
    ▼
cpu.weight
```

它不是 CPU 硬上限，也不是绝对独占。

机器空闲时，容器可以使用超过 request 的 CPU。

---

### 23.2 CPU limit

CPU limit 典型映射：

```text
CPU limit
    │
    ▼
cpu.max
```

例如：

```yaml
resources:
  requests:
    cpu: '500m'
  limits:
    cpu: '1'
```

可以近似理解为：

```text
request 500m
    资源竞争时获得对应权重

limit 1
    最多约 1 CPU 的总执行带宽
```

---

### 23.3 memory request

memory request 主要用于：

- 调度器节点放置
- QoS 分类
- kubelet eviction 决策
- 可选 Memory QoS

默认情况下：

```text
memory request
不一定直接等于 memory.min 或 memory.low
```

是否映射到 `memory.min`、`memory.low` 或 `memory.high`，取决于：

- Kubernetes 版本
- kubelet 配置
- Memory QoS 是否启用
- 节点策略

---

### 23.4 memory limit

memory limit 典型映射：

```text
memory limit
    │
    ▼
memory.max
```

达到限制且回收失败时，可能触发 memcg OOM kill。

---

## 24. Kubernetes QoS

### 24.1 Guaranteed

满足：

```text
每个 container 都设置 CPU request
每个 container 都设置 CPU limit
每个 container 都设置 memory request
每个 container 都设置 memory limit

并且：
request == limit
```

示例：

```yaml
resources:
  requests:
    cpu: '1'
    memory: '512Mi'
  limits:
    cpu: '1'
    memory: '512Mi'
```

---

### 24.2 Burstable

不是 Guaranteed，并且至少设置了某些 request 或 limit。

例如：

```yaml
resources:
  requests:
    cpu: '500m'
    memory: '256Mi'
  limits:
    memory: '1Gi'
```

---

### 24.3 BestEffort

没有设置 CPU 和 memory request/limit：

```yaml
resources: {}
```

---

### 24.4 QoS 与 cgroup 的关系

QoS 会影响：

- cgroup 层级组织
- CPU 权重
- OOM score 调整
- kubelet eviction 优先级
- 可选 Memory QoS 参数

但 QoS 本身不是一个 Linux controller。

---

## 25. Kubernetes CPU Manager 与 cpuset

默认 CPU Manager policy 为：

```text
none
```

此时主要依靠：

```text
cpu.weight
cpu.max
```

`static` policy 可以为满足条件的工作负载分配独占 CPU。

常见条件：

```text
Guaranteed Pod
整数 CPU request
```

例如：

```yaml
resources:
  requests:
    cpu: '2'
  limits:
    cpu: '2'
```

CPU Manager 可能分配：

```text
cpuset.cpus = 4-5
```

这与：

```text
cpu.max = 200000 100000
```

不同。

前者限制执行位置：

```text
只能运行在 CPU 4 和 CPU 5
```

后者限制总执行带宽：

```text
最多约 2 CPU
但可能在多个允许 CPU 之间迁移
```

---

## 26. cgroup 对 pthread 的影响

pthread 通常通过：

```text
clone(CLONE_THREAD ...)
```

创建新的 Linux task。

因此每个 pthread：

- 拥有自己的 TID
- 出现在 `cgroup.threads`
- 消耗 `pids.current`
- 共享进程的 cgroup domain
- 消耗同一 cgroup 的 CPU quota
- 受 `cpuset.cpus` 限制
- 其内存分配受 memory controller 统计
- 默认继承创建线程的 cgroup

例如：

```text
pids.max = 50
```

即使只有一个进程，如果它创建大量 pthread，也可能达到限制。

---

## 27. cgroup 对 Go goroutine 的影响

goroutine 不是 Linux task。

Go 调度模型：

```text
goroutine G
    │
    ▼
Go runtime scheduler
    │
    ▼
OS thread M
    │
    ▼
Linux task_struct
```

可能出现：

```text
100000 个 goroutine
但只有几十个 Linux OS thread
```

因此：

```text
pids.current
    统计 Go runtime 创建的 OS thread

pids.current
    不统计 goroutine 数量
```

CPU controller 限制的是承载 goroutine 的 OS thread 的总执行时间。

memory controller 看到的是整个 Go 进程向 Linux 申请和使用的内存，而不是单个 goroutine 的独立资源。

最重要的结论：

```text
cgroup 不认识 goroutine

cgroup 只认识：
    Linux task
    内存 charge
    块设备 I/O
```

---

## 28. cgroup 在 gVisor 中的体现

### 28.1 普通 runc 容器

普通 runc 容器中，容器进程本身就是宿主机真实 Linux task：

```text
container process
    │
    ▼
host task_struct
    │
    ▼
host cgroup controller 直接控制
```

容器内部的 pthread 通常也直接对应宿主机线程。

---

### 28.2 gVisor 的两层 task 模型

gVisor 中，guest application 的进程和线程主要由 Sentry 模拟。

```text
guest process / guest thread
            │
            ▼
gVisor Sentry 中的 Task 对象
            │
            ▼
gVisor 调度逻辑与 Go runtime
            │
            ▼
Sentry 的 host OS threads
            │
            ▼
host Linux task_struct
```

宿主机 Linux 内核通常看不到每一个 guest task 对应一个独立 host task。

宿主机能看到：

- Sentry 进程
- Sentry 的 Go runtime OS thread
- gofer
- runsc 相关宿主机进程
- 其他辅助进程

---

### 28.3 host cgroup 实际限制谁

host cgroup 直接限制的是：

> 被放入该 cgroup 的宿主机 Linux task。

如果 Sentry 位于某个 cgroup：

```text
Sentry process
├── Go runtime thread 1
├── Go runtime thread 2
├── Go runtime thread 3
└── Go runtime thread 4
```

这些 host thread 都会一起受到：

- `cpu.max`
- `cpu.weight`
- `cpuset.cpus`
- `memory.max`
- `pids.max`
- `io.max`

的影响。

---

### 28.4 guest task 如何间接受限

CPU 路径：

```text
guest task 执行
    │
    ▼
由 Sentry host thread 承载
    │
    ▼
消耗 host cgroup CPU runtime
    │
    ▼
cpu.max 对 Sentry 产生 throttle
    │
    ▼
guest task 也变慢
```

内存路径：

```text
guest 内存申请
    │
    ▼
gVisor 管理 guest memory
    │
    ▼
最终由 Sentry 或相关宿主机映射持有
    │
    ▼
host memory controller 统计和限制
```

因此：

```text
host cgroup
    直接限制 Sentry 与相关 host task

guest task
    通过 Sentry 的资源消耗间接受限
```

---

### 28.5 一个 sandbox 中的多个 guest task

如果一个 gVisor sandbox 内有多个 guest process：

```text
sandbox
├── guest process A
├── guest process B
└── guest process C
```

宿主机 cgroup 通常看到的是整个 sandbox 的 Sentry 资源消耗。

因此 host cgroup 更自然地控制：

```text
整个 gVisor sandbox
```

而不是直接像普通 Linux 那样，对每个 guest task 建立一个真实 host cgroup。

gVisor 内部可以提供 cgroupfs 接口兼容和部分统计语义，但它不等价于宿主机 Linux 对每个 guest process 的完整资源隔离实现。

---

### 28.6 runsc 的 host cgroup driver

runsc 支持：

```text
cgroupfs driver
systemd cgroup driver
```

使用 systemd 模式时，可以配置：

```text
runsc --systemd-cgroup
```

runsc 会配合 systemd：

- 创建 transient scope
- 设置 CPU、memory、pids 等属性
- 把 Sentry 与相关进程加入对应 cgroup
- 对 systemd 不直接支持的参数补充写 cgroupfs

典型映射：

```text
OCI memory.limit
    -> MemoryMax
    -> memory.max

OCI memory.reservation
    -> MemoryLow
    -> memory.low

OCI cpu.shares
    -> CPUWeight
    -> cpu.weight

OCI pids.limit
    -> TasksMax
    -> pids.max

OCI cpu.cpus
    -> AllowedCPUs
    -> cpuset.cpus
```

---

### 28.7 如何确认实际限制对象

在宿主机检查：

```bash
cat /proc/<sentry-pid>/cgroup
cat /proc/<gofer-pid>/cgroup
```

查看 Sentry 线程：

```bash
ps -T -p <sentry-pid>
```

不能只依赖容器内部：

```bash
cat /proc/self/cgroup
```

因为容器内部看到的可能是：

- cgroup namespace 重映射后的视图
- gVisor 模拟的 `/proc`
- gVisor 模拟或代理的 cgroupfs 接口

---

## 29. cgroup v1 与 v2 核心区别

| 维度 | cgroup v1 | cgroup v2 |
| --- | --- | --- |
| hierarchy | 可以有多棵 | 统一 hierarchy |
| task 归属 | 每个 hierarchy 各有路径 | 默认统一路径 |
| controller 启用 | 挂载时绑定 | `cgroup.subtree_control` |
| 工作负载身份 | 不唯一 | 唯一 |
| 线程管理 | `tasks`，语义分散 | domain 与 threaded 模型明确 |
| 内部进程 | 通常允许 | domain controller 有 no-internal-process 约束 |
| CPU 权重 | `cpu.shares` | `cpu.weight` |
| CPU 配额 | `cpu.cfs_quota_us`、`cpu.cfs_period_us` | `cpu.max` |
| 内存上限 | `memory.limit_in_bytes` | `memory.max` |
| 内存节流 | 能力有限 | `memory.high` |
| 内存保护 | soft limit 语义较弱 | `memory.low`、`memory.min` |
| I/O | `blkio.*` | `io.*` |
| pids | `pids.max` | `pids.max` |
| delegation | 复杂 | 更明确 |
| controller 协作 | 多树导致困难 | 统一拓扑更容易协作 |
| systemd 与 Kubernetes | 兼容旧系统 | 现代系统推荐 |

---

## 30. 为什么现代系统更推荐 cgroup v2

cgroup v2 的主要优势不是简单改文件名，而是重构了整体资源模型。

主要原因：

1. 统一 task 归属。
2. 统一 controller 拓扑。
3. 更清晰的层级资源分配。
4. 更安全的 delegation。
5. 更明确的 domain 与 threaded 语义。
6. 更完整的内存保护和节流接口。
7. 更容易与 systemd 协作。
8. 更适合容器运行时与 Kubernetes。
9. 更容易进行跨 controller 统计与控制。
10. 避免 v1 多 hierarchy 的长期复杂性。

---

## 31. Linux 内核中的核心结构

cgroup 核心结构可以简化为：

```text
task_struct
    │
    │ task->cgroups
    ▼
css_set
    │
    ├── cpu cgroup_subsys_state
    ├── memory cgroup_subsys_state
    ├── io cgroup_subsys_state
    └── pids cgroup_subsys_state
              │
              ▼
        controller 私有结构
```

---

### 31.1 `struct cgroup`

表示 cgroup 树中的一个节点。

概念上包含或关联：

```text
父 cgroup
子 cgroup
kernfs 节点
启用的 controller
task 成员关系
生命周期状态
统计状态
```

---

### 31.2 `struct cgroup_root`

表示一棵 hierarchy 的根。

v1：

```text
可能存在多个 cgroup_root
```

v2：

```text
主要使用统一 default root
```

---

### 31.3 `struct css_set`

`css` 是：

```text
cgroup subsystem state
```

`css_set` 表示一个 task 当前关联的一组 controller state。

v1 中：

```text
CPU CSS
    可能来自 hierarchy A

memory CSS
    可能来自 hierarchy B

I/O CSS
    可能来自 hierarchy C
```

v2 中，各 controller 通常基于同一 unified hierarchy 路径。

---

### 31.4 `struct cgroup_subsys_state`

表示某个 controller 在某个 cgroup 节点上的状态对象。

例如 memory controller：

```c
struct mem_cgroup {
    struct cgroup_subsys_state css;
    /* memory controller 私有字段 */
};
```

CPU controller 会将 cgroup state 与调度器中的 `task_group` 等结构关联。

---

### 31.5 `struct cgroup_subsys`

表示一个 controller 的操作集合。

概念上可能包含：

```text
css_alloc
css_online
css_offline
css_free

can_attach
attach

can_fork
fork
exit
```

controller 还会注册对应的 cgroupfs 文件：

```text
cpu.max
memory.max
pids.max
io.stat
```

---

## 32. Linux cgroup 主要源码文件

### 32.1 cgroup core

```text
include/linux/cgroup-defs.h
include/linux/cgroup.h

kernel/cgroup/cgroup.c
kernel/cgroup/cgroup-v1.c
kernel/cgroup/namespace.c
kernel/cgroup/rstat.c
```

大致分工：

```text
include/linux/cgroup-defs.h
    核心结构定义

include/linux/cgroup.h
    cgroup 对其他内核模块暴露的接口

kernel/cgroup/cgroup.c
    通用 cgroup core
    v2 主要逻辑
    创建、删除、迁移
    controller 启用
    cgroupfs 文件接口

kernel/cgroup/cgroup-v1.c
    v1 hierarchy
    v1 挂载和兼容逻辑

kernel/cgroup/namespace.c
    cgroup namespace

kernel/cgroup/rstat.c
    层级统计传播
```

cgroupfs 底层依赖 kernfs：

```text
fs/kernfs/
```

---

### 32.2 CPU controller

```text
kernel/sched/core.c
kernel/sched/fair.c
kernel/sched/sched.h
```

重点关注：

- `task_group`
- CFS bandwidth
- `cfs_rq`
- throttle
- 调度层级

---

### 32.3 cpuset controller

```text
kernel/cgroup/cpuset.c
```

重点关注：

- CPU mask
- memory node mask
- effective mask
- task affinity 更新
- CPU hotplug
- NUMA node 约束

---

### 32.4 memory controller

```text
mm/memcontrol.c
mm/page_counter.c
include/linux/memcontrol.h
```

重点关注：

- memcg charge
- page counter
- `memory.high`
- `memory.max`
- reclaim
- memcg OOM
- memory events

---

### 32.5 pids controller

```text
kernel/cgroup/pids.c
```

它是最适合最先阅读的 controller。

核心逻辑较直观：

```text
fork / clone
    │
    ▼
尝试增加 task 计数
    │
    ├── 未超过 pids.max
    │       └── 成功
    │
    └── 超过 pids.max
            └── 返回 -EAGAIN
```

---

### 32.6 I/O controller

```text
block/blk-cgroup.c
block/blk-throttle.c
block/blk-iocost.c
block/bfq-cgroup.c
```

重点关注：

- blkcg
- blkg
- I/O throttle
- I/O cost
- scheduler weight
- writeback 归属

---

## 33. 典型内核调用链

### 33.1 创建 cgroup

用户执行：

```bash
mkdir /sys/fs/cgroup/demo
```

概念调用链：

```text
mkdir()
  │
  ▼
VFS
  │
  ▼
kernfs mkdir operation
  │
  ▼
cgroup_mkdir / cgroup_create
  │
  ▼
创建 struct cgroup
  │
  ▼
为已启用 controller 分配 CSS
  │
  ├── css_alloc
  ├── css_online
  └── 创建 controller 文件
```

---

### 33.2 启用 controller

用户执行：

```bash
echo "+cpu +memory" > cgroup.subtree_control
```

概念调用链：

```text
write cgroup.subtree_control
       │
       ▼
解析 controller 名称
       │
       ▼
检查 top-down constraint
       │
       ▼
检查 no-internal-process constraint
       │
       ▼
启用 controller state
       │
       ▼
在子 cgroup 中暴露 cpu.* / memory.* 文件
```

---

### 33.3 移动进程

用户执行：

```bash
echo PID > cgroup.procs
```

概念调用链：

```text
write cgroup.procs
       │
       ▼
解析 PID
       │
       ▼
找到 task_struct
       │
       ▼
准备新的 css_set
       │
       ▼
controller can_attach
       │
       ▼
切换 task->cgroups
       │
       ▼
controller attach callback
```

---

### 33.4 fork / clone

```text
parent task
    │
    ▼
fork / clone
    │
    ▼
cgroup fork hooks
    │
    ├── 继承 css_set
    ├── pids controller charge
    └── controller fork callback
```

如果 pids charge 失败：

```text
fork / clone
    返回 -EAGAIN
```

---

### 33.5 CPU 限制调用链

```text
task runnable
    │
    ▼
进入调度器
    │
    ▼
根据 task_group 进入层级调度实体
    │
    ▼
消耗 cfs_bandwidth runtime
    │
    ├── runtime 充足
    │       └── 继续运行
    │
    └── runtime 耗尽
            └── throttle cfs_rq
```

---

### 33.6 memory 限制调用链

```text
page fault / memory allocation
    │
    ▼
memcg charge
    │
    ▼
page_counter 检查
    │
    ├── 未超过限制
    │       └── charge 成功
    │
    └── 超过限制
            └── reclaim
                   │
                   ├── reclaim 成功
                   │       └── 分配继续
                   │
                   └── reclaim 失败
                           └── memcg OOM
```

---

### 33.7 I/O 限制调用链

```text
bio / request
    │
    ▼
关联 blkcg / blkg
    │
    ▼
读取 io.max / io.weight
    │
    ├── 允许立即提交
    │       └── 提交设备
    │
    └── 超过限制
            └── throttle 或降低调度份额
```

---

## 34. 完整生命周期链路

把整个 cgroup 使用过程串起来：

```text
1. 创建父 cgroup
       │
       ▼
2. 在父节点启用 controller
       │
       ▼
3. 创建子 cgroup
       │
       ▼
4. 设置资源限制
       │
       ├── cpu.max
       ├── cpu.weight
       ├── memory.high
       ├── memory.max
       ├── io.max
       └── pids.max
       │
       ▼
5. 将 task 写入 cgroup.procs
       │
       ▼
6. task fork / clone 的后代继承 cgroup
       │
       ▼
7. task 运行并消耗资源
       │
       ├── CPU quota 耗尽
       │       └── throttling
       │
       ├── 超过 memory.high
       │       └── reclaim + throttle
       │
       ├── 达到 memory.max 且回收失败
       │       └── memcg OOM kill
       │
       ├── 超过 io.max
       │       └── I/O throttle
       │
       └── 达到 pids.max
               └── fork / clone 返回 EAGAIN
       │
       ▼
8. task 退出或迁移到其他 cgroup
       │
       ▼
9. cgroup 中无 task、无子节点
       │
       ▼
10. rmdir 删除 cgroup
```

---

## 35. Ubuntu 24.04 cgroup v2 实验

> 建议在可以回滚的 Ubuntu 24.04 虚拟机中执行。
>
> systemd 通常管理 `/sys/fs/cgroup` 主树，直接修改根节点只适合学习环境。

---

### 35.1 实验一：确认 cgroup 版本

```bash
stat -fc %T /sys/fs/cgroup
```

预期：

```text
cgroup2fs
```

继续：

```bash
mount | grep cgroup
cat /proc/self/cgroup
cat /sys/fs/cgroup/cgroup.controllers
cat /sys/fs/cgroup/cgroup.subtree_control
```

典型 `/proc/self/cgroup`：

```text
0::/user.slice/user-1000.slice/session-3.scope
```

v2 中通常只有：

```text
0::/统一路径
```

观察 systemd cgroup 树：

```bash
systemd-cgls
systemd-cgtop
```

---

### 35.2 实验二：观察 systemd service

查看 ssh service 的 cgroup：

```bash
systemctl show ssh.service -p ControlGroup
```

可能输出：

```text
ControlGroup=/system.slice/ssh.service
```

查看对应文件：

```bash
CG=/sys/fs/cgroup/system.slice/ssh.service

sudo cat "$CG/cgroup.procs"
sudo cat "$CG/cgroup.threads"
sudo cat "$CG/cpu.stat"
sudo cat "$CG/memory.current"
sudo cat "$CG/pids.current"
```

获取主进程 PID：

```bash
PID=$(systemctl show ssh.service -p MainPID --value)
cat /proc/$PID/cgroup
```

建立对应关系：

```text
systemd service
    │
    ▼
cgroup path
    │
    ▼
cgroup.procs
    │
    ▼
真实 Linux task
```

---

### 35.3 实验三：创建实验 cgroup

定义路径：

```bash
ROOT=/sys/fs/cgroup
LAB=$ROOT/cg-lab
WORK=$LAB/workload
```

创建父节点：

```bash
sudo mkdir "$LAB"
```

在根向下启用 controller：

```bash
echo "+cpu +memory +pids" |
  sudo tee "$ROOT/cgroup.subtree_control"
```

创建工作负载 cgroup：

```bash
sudo mkdir "$WORK"
```

在 LAB 向下启用：

```bash
echo "+cpu +memory +pids" |
  sudo tee "$LAB/cgroup.subtree_control"
```

检查：

```bash
cat "$LAB/cgroup.controllers"
cat "$LAB/cgroup.subtree_control"
ls "$WORK"
```

---

### 35.4 实验四：设置 CPU、内存和 pids 限制

CPU 限制为约 0.5 CPU：

```bash
echo "50000 100000" |
  sudo tee "$WORK/cpu.max"
```

内存节流边界 256 MiB：

```bash
echo 268435456 |
  sudo tee "$WORK/memory.high"
```

内存硬限制 384 MiB：

```bash
echo 402653184 |
  sudo tee "$WORK/memory.max"
```

task 数量限制 64：

```bash
echo 64 |
  sudo tee "$WORK/pids.max"
```

检查：

```bash
cat "$WORK/cpu.max"
cat "$WORK/memory.high"
cat "$WORK/memory.max"
cat "$WORK/pids.max"
```

---

### 35.5 实验五：运行压力程序

安装：

```bash
sudo apt-get update
sudo apt-get install -y stress-ng
```

让 shell 先进入 cgroup，再用 `exec` 替换：

```bash
sudo sh -c "
  echo \$\$ > '$WORK/cgroup.procs'
  exec stress-ng \
    --cpu 4 \
    --vm 1 \
    --vm-bytes 300M \
    --vm-keep \
    --timeout 60s
" &
```

另一个终端观察：

```bash
watch -n 0.5 "
  echo CPU;
  cat $WORK/cpu.stat;
  echo;
  echo MEMORY;
  cat $WORK/memory.current;
  cat $WORK/memory.events;
  echo;
  echo PIDS;
  cat $WORK/pids.current
"
```

重点观察：

```text
nr_throttled
throttled_usec
memory.events high
memory.current
pids.current
```

---

### 35.6 实验六：触发 memory.high

将：

```text
memory.high = 256 MiB
memory.max  = 384 MiB
```

运行约 300 MiB 内存压力。

预期：

```text
memory.current 可能超过 memory.high
memory.events 中 high 增长
进程运行速度变慢
但不一定被 OOM kill
```

这可以验证：

```text
memory.high
    是节流与回收边界

不是立即 kill 边界
```

---

### 35.7 实验七：触发 cgroup OOM

降低上限：

```bash
echo 209715200 |
  sudo tee "$WORK/memory.max"
```

运行：

```bash
sudo sh -c "
  echo \$\$ > '$WORK/cgroup.procs'
  exec stress-ng \
    --vm 1 \
    --vm-bytes 500M \
    --vm-keep \
    --timeout 60s
"
```

检查：

```bash
cat "$WORK/memory.events"
journalctl -k --since "5 minutes ago" |
  grep -i -E "oom|killed"
```

预期：

```text
max 增长
oom 增长
oom_kill 增长
stress-ng 被 kill
```

---

### 35.8 实验八：验证 pids 限制会统计线程

设置：

```bash
echo 20 |
  sudo tee "$WORK/pids.max"
```

创建 `/tmp/thread-test.py`：

```python
import threading
import time

threads = []

while True:
    t = threading.Thread(
        target=time.sleep,
        args=(3600,),
    )
    t.start()
    threads.append(t)
    print("threads:", len(threads))
```

运行：

```bash
sudo sh -c "
  echo \$\$ > '$WORK/cgroup.procs'
  exec python3 /tmp/thread-test.py
"
```

观察：

```bash
watch -n 0.2 "cat $WORK/pids.current"
```

达到限制后，Python 通常会报告：

```text
can't start new thread
```

这证明：

```text
pids controller
统计的是 Linux task
pthread 也会消耗额度
```

---

### 35.9 实验九：验证 cpuset

查看有效 CPU 和 NUMA node：

```bash
cat /sys/fs/cgroup/cpuset.cpus.effective
cat /sys/fs/cgroup/cpuset.mems.effective

lscpu
numactl --hardware
```

启用 cpuset：

```bash
echo "+cpuset" |
  sudo tee /sys/fs/cgroup/cgroup.subtree_control

echo "+cpuset" |
  sudo tee "$LAB/cgroup.subtree_control"
```

选择机器上真实存在的 CPU 和 NUMA node，例如：

```bash
echo 0 |
  sudo tee "$WORK/cpuset.mems"

echo 0 |
  sudo tee "$WORK/cpuset.cpus"
```

检查：

```bash
cat "$WORK/cpuset.cpus"
cat "$WORK/cpuset.cpus.effective"

cat "$WORK/cpuset.mems"
cat "$WORK/cpuset.mems.effective"
```

运行：

```bash
sudo sh -c "
  echo \$\$ > '$WORK/cgroup.procs'
  exec stress-ng --cpu 4 --timeout 30s
"
```

观察 task 实际运行 CPU：

```bash
ps -eLo pid,tid,psr,comm |
  grep stress-ng
```

`PSR` 应主要显示允许的 CPU。

---

### 35.10 实验十：观察 Kubernetes cgroup

创建 Pod：

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: cgroup-demo
spec:
  containers:
    - name: stress
      image: polinux/stress
      args:
        - --cpu
        - '2'
        - --vm
        - '1'
        - --vm-bytes
        - '400M'
      resources:
        requests:
          cpu: '250m'
          memory: '128Mi'
        limits:
          cpu: '500m'
          memory: '256Mi'
```

在 Node 上找到容器：

```bash
sudo crictl ps |
  grep cgroup-demo
```

检查：

```bash
sudo crictl inspect <container-id>
```

找到宿主机 PID 后：

```bash
cat /proc/<pid>/cgroup
```

进入对应 cgroup 目录后查看：

```bash
cat cpu.max
cat cpu.weight
cat cpu.stat

cat memory.max
cat memory.current
cat memory.events

cat pids.current
cat pids.max
```

建立完整链路：

```text
Pod YAML
→ kubelet
→ CRI
→ OCI spec
→ runtime
→ cgroup 文件
→ Linux controller
```

---

### 35.11 实验十一：观察 gVisor 的 host 与 guest 差异

创建 RuntimeClass Pod：

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: gvisor-cgroup-demo
spec:
  runtimeClassName: gvisor
  containers:
    - name: app
      image: ubuntu
      command:
        - sleep
        - infinity
      resources:
        limits:
          cpu: '1'
          memory: '256Mi'
```

容器内部检查：

```bash
kubectl exec gvisor-cgroup-demo -- \
  cat /proc/self/cgroup

kubectl exec gvisor-cgroup-demo -- \
  cat /sys/fs/cgroup/memory.max
```

宿主机寻找 runsc、Sentry 和 gofer：

```bash
ps -ef |
  grep -E "runsc|sandbox|gofer"
```

检查：

```bash
cat /proc/<sentry-pid>/cgroup
cat /proc/<gofer-pid>/cgroup
ps -T -p <sentry-pid>
```

重点比较：

```text
guest 内看到的 cgroup 视图
和
host 中 Sentry task 的真实 cgroup
```

---

### 35.12 清理实验 cgroup

确认没有 task：

```bash
cat "$WORK/cgroup.procs"
```

如果还有 shell 或 task，可以移动回根或其他安全 cgroup。

然后删除：

```bash
sudo rmdir "$WORK"
sudo rmdir "$LAB"
```

cgroup 删除要求：

```text
无子 cgroup
无 task
没有被占用的内部状态
```

---

## 36. 源码阅读推荐顺序

### 阶段一：先读接口和实验

建议先完成：

1. 阅读 cgroup v2 官方文档。
2. 查看 `/sys/fs/cgroup`。
3. 使用 `systemd-cgls`。
4. 使用 `/proc/<pid>/cgroup`。
5. 完成 CPU、memory、pids 实验。

先形成五个概念：

```text
树
成员
controller
限制
事件
```

暂时不要立即进入：

- CFS 调度数学
- 内存 LRU
- reclaim 算法
- 内核锁
- RCU
- 页表细节

---

### 阶段二：阅读 cgroup core

推荐：

```text
include/linux/cgroup-defs.h
        │
        ▼
struct cgroup
struct cgroup_root
struct css_set
struct cgroup_subsys_state
        │
        ▼
kernel/cgroup/cgroup.c
```

重点搜索：

```text
cgroup_mkdir
cgroup_procs_write
cgroup_attach_task
cgroup_migrate
cgroup_subtree_control
```

函数名可能随内核版本调整，应结合源码搜索。

---

### 阶段三：按难度阅读 controller

推荐顺序：

```text
pids
  ↓
cpuset
  ↓
CPU
  ↓
memory
  ↓
I/O
```

原因：

```text
pids
    计数与拒绝 clone，最直观

cpuset
    mask、继承、effective 和 task placement

CPU
    进入调度器层级和 bandwidth throttle

memory
    涉及 charge、page counter、reclaim、LRU 和 OOM

I/O
    涉及 page cache、writeback、bio 和 block layer
```

---

### 阶段四：对比 cgroup v1

阅读：

```text
kernel/cgroup/cgroup-v1.c
Documentation/admin-guide/cgroup-v1/
```

重点理解：

- 多 hierarchy
- controller 与 hierarchy 绑定
- `tasks`
- `cgroup.procs`
- `css_set`
- 为什么一个 task 可以组合来自不同 hierarchy 的 CSS
- 为什么 v1 用户空间需要维护多棵树

---

### 阶段五：阅读容器运行时

推荐顺序：

```text
OCI runtime-spec
    │
    ▼
config.json
    │
    ├── linux.cgroupsPath
    └── linux.resources
    │
    ▼
runc/libcontainer/cgroups
    │
    ▼
containerd CRI
    │
    ▼
kubelet cgroup manager
```

建议先追踪一个简单字段：

```text
Kubernetes limits.cpu
→ CRI LinuxContainerResources
→ OCI CPU quota / period
→ runc
→ cpu.max
```

然后追踪：

```text
Kubernetes limits.memory
→ CRI
→ OCI memory.limit
→ runc
→ memory.max
```

---

### 阶段六：阅读 gVisor

先看 runsc 的 host cgroup 管理：

```text
runsc/cgroup/
runsc/container/
runsc/sandbox/
```

重点理解：

```text
OCI resources
    │
    ▼
runsc cgroup manager
    │
    ▼
systemd 或 cgroupfs
    │
    ▼
host Sentry cgroup
```

然后看 gVisor 内部 cgroupfs：

```text
pkg/sentry/fsimpl/cgroupfs
pkg/sentry/kernel
```

最终建立两层模型：

```text
第一层：host Linux cgroup
    限制 Sentry、Go runtime host thread
    以及相关宿主机辅助进程

第二层：gVisor internal cgroup
    为 guest 提供 Linux cgroup 接口和部分语义
```

---

## 37. 最终整体模型

### 37.1 普通 Linux 进程

```text
process / pthread
        │
        ▼
Linux task_struct
        │
        ▼
cgroup membership
        │
        ▼
CPU / memory / io / pids controller
```

---

### 37.2 普通 runc 容器

```text
container process
        │
        ▼
host Linux task_struct
        │
        ▼
container cgroup
        │
        ▼
host Linux controller 直接限制
```

---

### 37.3 Kubernetes

```text
Pod resources
    │
    ▼
kubelet
    │
    ▼
CRI
    │
    ▼
containerd
    │
    ▼
runc / runsc
    │
    ▼
cgroup v2 files
    │
    ▼
Linux kernel controller
```

---

### 37.4 gVisor

```text
guest process / guest thread
            │
            ▼
gVisor Sentry Task
            │
            ▼
Sentry Go runtime
            │
            ▼
host OS threads
            │
            ▼
host Linux task_struct
            │
            ▼
host cgroup controller
```

最重要的结论：

```text
guest Task
不等于
host task_struct
```

宿主机 cgroup 直接限制的是：

```text
Sentry 的 host Linux task
以及同一 cgroup 中的相关辅助进程
```

guest workload 通过 Sentry 对 CPU、内存和 I/O 的消耗，间接受到 sandbox cgroup 限制。

---

## 38. 核心结论速查

1. cgroup core 负责分组，controller 负责具体资源。
2. Linux 底层控制对象是 `task_struct`。
3. `cgroup.procs` 按进程移动整个 thread group。
4. `cgroup.threads` 在线程模式中移动单个 Linux task。
5. fork、clone 和 pthread 默认继承父 task 的 cgroup。
6. execve 通常不会改变 cgroup。
7. v1 可以有多棵 hierarchy。
8. v2 使用 unified hierarchy。
9. `cgroup.controllers` 表示可向下启用的 controller。
10. `cgroup.subtree_control` 表示实际向下启用的 controller。
11. domain cgroup 是容器和服务最常见的模型。
12. `cpu.weight` 是竞争权重，不是硬上限。
13. `cpu.max` 是 CPU 带宽硬限制。
14. `cpuset.cpus` 限制运行位置。
15. `memory.high` 主要触发回收和节流。
16. `memory.max` 是硬上限。
17. 达到 `memory.max` 后先回收，回收失败才 memcg OOM。
18. `pids.max` 限制 Linux task，因此 pthread 也会计数。
19. goroutine 不是 Linux task，不直接计入 `pids.current`。
20. cgroup namespace 只虚拟化 cgroup 视图，不创建新的资源限制。
21. systemd 是现代 Linux cgroup 树的主要管理者。
22. Docker、containerd、runc 最终把资源配置写入 cgroupfs。
23. Kubernetes request 与 limit 最终部分映射到 Linux cgroup。
24. 普通 runc 容器进程是 host task。
25. gVisor guest task 不是 host task。
26. gVisor 的 host cgroup 主要限制 Sentry sandbox 的宿主机资源消耗。

---

## 39. 推荐下一步

完成本文实验后，下一阶段可以继续学习：

1. `struct cgroup`、`css_set` 与 task 迁移。
2. pids controller 源码。
3. cpuset 与 CPU affinity。
4. CFS task group 和 cgroup CPU 调度。
5. CFS bandwidth 与 CPU throttling。
6. memcg charge 与 page counter。
7. memory.high 的 direct reclaim。
8. memcg OOM 与 `memory.oom.group`。
9. blkcg、writeback 与 io controller。
10. runc 的 cgroup v2 manager。
11. kubelet cgroup manager 与 QoS hierarchy。
12. gVisor runsc 的 host cgroup 配置。
13. gVisor Sentry 内部的 cgroupfs 实现。
