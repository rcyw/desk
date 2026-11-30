---
title: 'Linux cgroup 有效资源容量与调度记账'
description: 只读识别进程可见的 CPU 和内存约束，区分资源容量、预留、实时用量和可调度量，并说明嵌套层级和命名空间的影响。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux Kernel · Control Group v2'
    url: https://docs.kernel.org/6.12/admin-guide/cgroup-v2.html
    revision: v6.12
  - label: 'Linux man-pages · cgroup_namespaces(7)'
    url: https://man7.org/linux/man-pages/man7/cgroup_namespaces.7.html
  - label: 'Linux man-pages · sched_setaffinity(2)'
    url: https://man7.org/linux/man-pages/man2/sched_setaffinity.2.html
  - label: 'Linux man-pages · proc_pid_mountinfo(5)'
    url: https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html
  - label: 'Kubernetes · Pod Overhead'
    url: https://kubernetes.io/docs/concepts/scheduling-eviction/pod-overhead/
---

## 文档目标

进程可能位于 systemd、容器运行时或编排系统建立的多层 cgroup 中。当前 cgroup 的配置看似无限，不代表进程真的可以使用整台主机；父 cgroup、cpuset、CPU quota 和内存上限都可能继续收紧边界。

本文建立一套通用模型，回答：

1. 如何只读估算一个进程的 CPU 和内存容量上界，以及何时只能得到可见约束下的估算。
2. 为什么必须同时理解 `/proc/self/cgroup`、mountinfo、cgroup namespace 和祖先约束。
3. capacity、allocated、usage 与 available 为什么不能混用。
4. cgroup reader 与调度器应该如何划分职责。
5. 如何设计稳定的资源接口、单位和验证实验。

本文不绑定特定容器运行时或调度系统。cgroup 的整体模型、controller 和 Linux task 归属先见 [Linux cgroup v1 与 v2：从内核机制到容器与 gVisor](../linux-cgroups/)。

---

## 1. 先区分四个资源概念

资源系统最常见的错误，是把下面四个概念都称为 available resource。

### 1.1 Capacity

capacity 是当前执行环境允许使用的容量上界：

```text
CPU capacity
    → 长时间窗口内可使用的 CPU 带宽和可运行 CPU 集合

memory capacity
    → cgroup 最多允许承载的内存
```

它来自主机硬件、cgroup 祖先限制、cpuset、进程 affinity 和其他平台约束。

### 1.2 Allocated

allocated 是调度系统已经承诺给任务的资源 request 或 reservation：

```text
Task A request 2 CPU / 4 GiB
Task B request 1 CPU / 2 GiB

allocated = 3 CPU / 6 GiB
```

任务暂时空闲时，allocated 仍然存在，因为调度承诺不能仅因当前 usage 较低而消失。

### 1.3 Usage

usage 是当前实际消耗，例如：

```text
CPU usage / throttling
memory.current
anonymous memory
page cache
kernel memory
socket buffer
```

usage 会快速波动，并不等于任务声明的 request。

### 1.4 Available

调度意义上的 available 通常是：

```text
available
    =
effective capacity
    - system reserve
    - runtime reserve
    - allocated task requests
```

其中 reserve 用于 host 服务、容器运行时、sandbox runtime、文件系统和必要的安全余量。

最重要的关系是：

```text
available ≠ capacity - current usage
```

如果根据瞬时 usage 调度，空闲任务的 reservation 会被重复出售；任务稍后同时达到峰值时，节点就会过度调度。

---

## 2. 两阶段资源模型

长期可维护的设计应分成两个阶段。

### 阶段一：发现 effective capacity

只读 Linux 和 cgroup 状态：

```text
host hardware
    +
process cgroup membership
    +
visible cgroup hierarchy
    +
ancestor controller constraints
    ↓
effective capacity ceiling
```

这一层不创建 cgroup、不启用 controller，也不需要知道有哪些任务已经被调度。

### 阶段二：计算 schedulable available

调度系统使用 reservation ledger：

```text
effective capacity ceiling
    - node/system reserve
    - runtime-class reserve
    - accepted task requests
    ↓
schedulable available
```

两层分离有几个好处：

- cgroup discovery 可以独立测试并保持只读。
- 调度记账不依赖瞬时 kernel usage。
- runtime overhead 可以按 runtime class 建模。
- capacity 动态变化时可以明确触发 reconcile，而不是静默改变 usage 语义。

---

## 3. 为什么只读当前 cgroup 文件不够

假设层级为：

```text
host                         64 GiB / 16 CPU
└── workload.slice           24 GiB / 8 CPU
    └── runtime.service      memory.max=max
                             cpu.max=max
```

只读 `runtime.service` 会看到 unlimited，但进程仍然受 `workload.slice` 约束：

```text
effective memory = 24 GiB
effective CPU    = 8 CPU
```

cgroup v2 的 top-down constraint 决定了：

> 子 cgroup 不能获得父 cgroup 没有的资源。

所以计算 effective capacity 必须检查当前 cgroup 到可见 hierarchy root 的祖先，而不是只读当前目录。

---

## 4. 找到进程所在的 cgroup

### 4.1 `/proc/self/cgroup`

程序可以读取自身 membership。

cgroup v2 常见形式：

```text
0::/workload.slice/runtime.service
```

cgroup v1 可能有多行：

```text
4:cpu,cpuacct:/workload/runtime
3:memory:/workload/runtime
2:cpuset:/workload/runtime
```

v1 中 CPU、memory 和 cpuset 可能属于不同 hierarchy，不能假设它们共享同一路径。

### 4.2 `/proc/self/mountinfo`

membership path 不是可以直接拼到 `/sys/fs/cgroup` 的普通路径。进程可能位于 mount namespace 或 cgroup namespace 中，cgroup filesystem 也可能只挂载某个 subtree。

需要从 mountinfo 识别：

```text
filesystem type    cgroup 或 cgroup2
mount root         此 mount 暴露 hierarchy 的哪个 subtree
mountpoint         当前 namespace 中的访问入口
controller         v1 mount 提供哪些 controller
```

概念映射为：

```text
membership path
    - mount root
    = relative path

visible filesystem path
    = mountpoint + relative path
```

实现时必须做路径边界检查，拒绝 membership 位于 mount root 外部的情况，不能依赖字符串前缀或未经清理的 `..`。

### 4.3 cgroup namespace 的影响

cgroup namespace 可以把某个 descendant 显示为 namespace root：

```text
host hierarchy                  namespace 中看到

/workload.slice/runtime     →   /
```

它改变进程看到的路径和祖先范围。namespace root 仍代表宿主机层级中的一个 cgroup，其 controller 文件可以显示该层的配置。更上方的祖先限制仍然生效，却可能在当前视图中不可见。

发现算法应使用同一 namespace 中一致的 `/proc/self/cgroup` 与 mountinfo 视图。层级不完整时，公式只给出可见约束下的容量上界，可能高于实际容量。用于容量承诺之前，需要宿主机或编排层提供外部约束。

---

## 5. 计算有效 CPU capacity

CPU capacity 至少受到三类独立约束。

### 5.1 Online CPU

主机 online CPU 集合可以从：

```text
/sys/devices/system/cpu/online
```

读取，例如：

```text
0-7
```

表示 8 个 online CPU。它只是物理或虚拟主机上界，不代表当前 cgroup 可以使用全部 CPU。

### 5.2 Effective cpuset

cgroup v2 优先读取：

```text
cpuset.cpus.effective
```

它已经反映父子 cpuset 约束。`cpuset.cpus` 为空时，不能立即解释为没有 CPU；它可能继承祖先设置，应继续查看 effective 值或祖先配置。

cgroup v1 需要根据当前 cpuset hierarchy 和继承关系判断有效集合。

CPU list 解析还要处理：

```text
0-3,2-5,8,10-11
```

重叠范围不能重复计数。这个例子包含 9 个不同 CPU，而不是简单累加每段长度。

### 5.3 CPU quota

cgroup v2：

```text
cpu.max = <quota> <period>
cpu.max = max <period>
```

cgroup v1：

```text
cpu.cfs_quota_us
cpu.cfs_period_us
```

换算为 millicores：

```text
cpu_millicores = quota / period × 1000
```

例如：

```text
cpu.max = 250000 100000

capacity = 250000 / 100000
         = 2.5 CPU
         = 2500 millicores
```

需要对当前 cgroup 和每个可见祖先计算比例，并选择最严格的有限 quota。

### 5.4 CPU 的整体公式

用于调度的保守容量可以表示为：

```text
effective CPU
    = min(
        online CPU count,
        effective cpuset count,
        minimum ancestor quota ratio,
        optional process affinity bound
      )
```

例如：

```text
online CPU               16
effective cpuset          6
parent quota              4
current quota             2.5

effective capacity        2.5 CPU
```

### 5.5 不应把 `cpu.weight` 当成 capacity

`cpu.weight` 控制竞争时的相对份额，不是独占硬上限。同一 weight 在空闲节点上可能使用更多 CPU，在竞争节点上可能使用更少 CPU。

因此：

```text
cpu.max / quota       → capacity ceiling
cpuset                → placement ceiling
cpu.weight            → contention policy
cpu.stat              → usage / throttling observation
```

它们不能互相替代。

---

## 6. 计算有效 memory capacity

### 6.1 Host memory 上界

`/proc/meminfo` 的 `MemTotal` 可以作为主机级候选上界，但在容器或 namespace 中它不一定已经减去 cgroup limit，所以必须与 cgroup 限制取最小值。

### 6.2 当前及祖先 memory limit

cgroup v2：

```text
memory.max
```

其中 `max` 表示当前层没有额外硬限制。

cgroup v1：

```text
memory.limit_in_bytes
```

v1 常使用接近整数上限的巨大值表示 unlimited，不能把它误认为真实可调度容量。即使将它作为候选，与可靠的 host `MemTotal` 取最小值也应得到主机容量，而不是巨大 sentinel。

### 6.3 Memory 的整体公式

```text
effective memory capacity
    = min(
        host MemTotal,
        current finite hard limit,
        each visible ancestor finite hard limit
      )
```

例如：

```text
host MemTotal             64 GiB
ancestor memory.max       12 GiB
current memory.max         8 GiB

effective capacity         8 GiB
```

### 6.4 `memory.high` 不是硬 capacity

`memory.high` 主要触发回收和节流；超过它不一定禁止继续分配。它可以作为运行策略或 pressure 信号，但不应不加说明地替代 `memory.max` 成为硬容量。

类似地：

```text
memory.min / memory.low   → 保护语义
memory.high               → 回收和节流边界
memory.max                → 硬容量上限
memory.current            → 当前 usage
```

---

## 7. 为什么不能用 `limit - usage` 调度

假设 capacity 是 8 GiB：

```text
Task A request   4 GiB
Task A usage     1 GiB
```

如果调度器使用：

```text
8 GiB - memory.current 1 GiB = 7 GiB available
```

它可能再接受一个 7 GiB 任务。两个任务稍后同时使用其 reservation：

```text
Task A 4 GiB + Task B 7 GiB = 11 GiB > 8 GiB
```

正确的 reservation 模型应得到：

```text
8 GiB - allocated request 4 GiB = 4 GiB available
```

usage 仍然重要，但主要用于：

- pressure、OOM 和性能诊断；
- 发现 request 设置不合理；
- autoscaling 与容量规划；
- 在明确允许 overcommit 时驱动独立策略。

它不应静默替代 reservation ledger。

---

## 8. Runtime overhead 如何进入调度模型

隔离运行时通常不仅包含 guest application，还可能包含：

```text
runtime control process
userspace kernel
filesystem helper
network stack
page tables
page cache / shmem
日志和监控代理
```

如果任务 request 只表示应用预算，调度器还应按 runtime class 预留 overhead：

```text
schedulable cost(task)
    = application request
    + runtime-class overhead
```

overhead 可以是：

- 固定基线；
- 与 vCPU 或 memory request 成比例；
- 与 mount、网络或 accelerator 配置相关；
- 由历史测量得到的分段模型。

不能通过无条件扩大 cgroup hard limit 来代替调度记账，否则执行边界增加了，节点 capacity ledger 却没有同步增加，最终仍会过度调度。

---

## 9. Read-only discovery 与 enforcement 分离

资源发现只需要读取：

```text
/proc/self/cgroup
/proc/self/mountinfo
cgroup controller files
/proc/meminfo
/sys/devices/system/cpu/online
```

它不需要：

- 创建 child cgroup；
- 写 `cgroup.subtree_control`；
- 移动 task；
- 修改 CPU、memory 或 cpuset 限制。

因此可以把能力拆成：

```text
CapacityProvider
    → read-only resource discovery

CgroupManager
    → hierarchy ownership and enforcement

ReservationLedger
    → scheduler allocation accounting
```

三个角色可以由同一进程实现，但接口语义应保持分离。

---

## 10. 资源接口与单位设计

### 10.1 内部保持精确单位

推荐内部和 wire format 使用：

```text
CPU       millicores 或 quota/period rational
Memory    bytes
Storage   bytes
```

不要过早转换为整数 core 或 GiB：

```text
2500 millicores → 2 cores    丢失 500m
500 millicores  → 0 cores    节点可能被误判为不可用
```

向下取整可以作为明确的兼容或保守策略，但应发生在边界层，并记录单位与精度损失。

### 10.2 字段名表达语义

比起含糊的：

```json
{ "cpu": 4, "mem": 8589934592 }
```

更推荐：

```json
{
  "capacity_cpu_millicores": 4000,
  "capacity_memory_bytes": 8589934592,
  "allocated_cpu_millicores": 1500,
  "allocated_memory_bytes": 3221225472,
  "available_cpu_millicores": 2500,
  "available_memory_bytes": 5368709120
}
```

如果协议需要兼容，旧字段与新字段应有清晰的版本和迁移期，不能在同一字段中从 capacity 静默变成 available。

### 10.3 失败优于危险的猜测

以下情况应返回无数据或明确错误，而不是报告整台主机容量：

- 无法映射当前 cgroup 到可见 mount。
- 必要 controller 文件不存在或格式无效。
- 单位溢出。
- quota 小于协议能表达的最小正值。
- capacity 动态收缩后低于已分配总量。

保守降级策略必须是产品契约的一部分，而不是实现细节。

---

## 11. 动态变化与 reconcile

cgroup capacity 不是永远静态：

```text
parent quota 被修改
cpuset 热插拔或重新分配
memory.max 被收紧
主机 CPU online 集合变化
```

只在启动时读取一次会产生陈旧容量。周期刷新时需要区分：

```text
new capacity > old capacity
    → 可以增加后续调度空间

new capacity < old capacity
    → 先停止继续超额调度
    → 比较 allocated 与新 capacity
    → 触发告警、驱逐、迁移或人工 reconcile
```

健康状态还应表达最近一次成功刷新时间。读取失败时继续无限期提供旧值会掩盖容量变化；立即归零又可能导致调度震荡，应由协议定义 stale window 和降级策略。

---

## 12. 推荐验证方法

### 12.1 CPU 祖先约束

建立嵌套 cgroup：

```text
root:       cpu.max=max
parent:     cpu.max=300000 100000
child:      cpu.max=250000 100000
```

预期 effective CPU 为 2500m。再将 parent 收紧到 1500m，预期变成 1500m。

### 12.2 Cpuset 与 quota 组合

```text
online CPUs                0-7    → 8 CPU
cpuset.cpus.effective      2-3    → 2 CPU
cpu.max                    400000/100000 → 4 CPU
```

预期 effective CPU 为 2 CPU。

### 12.3 Memory 祖先约束

```text
MemTotal                   16 GiB
parent memory.max           6 GiB
child memory.max            8 GiB
```

预期 effective memory 为 6 GiB。

### 12.4 Capacity 与 usage 分离

在固定 memory.max 下逐步增加和释放 page cache、anonymous memory：

```text
memory.current 变化
effective capacity 不变
```

这能直接证明 capacity reader 不应把 current usage 当成 capacity。

### 12.5 Namespace 与 mounted subtree

在 cgroup namespace 中只暴露 delegated subtree，确认：

- membership path 与 mount root 正确映射；
- 不会越过可见 hierarchy root；
- namespace root 的 controller 限制进入可见容量估算，并验证不可见祖先收紧限制时，估算不会被当作可承诺容量；
- 没有把 host absolute path 与 namespace path 混用。

### 12.6 Read-only contract

对可读但不可写的 fixture 或 delegated hierarchy 执行 discovery，确认：

- 不需要 write permission；
- controller 文件没有变化；
- 没有创建目录或移动 task。

---

## 13. 排障检查表

```text
1. 当前是 cgroup v1、v2 还是 hybrid？
2. /proc/self/cgroup 中每个 controller 的 membership 是什么？
3. mountinfo 暴露的 cgroup mount root 和 mountpoint 是什么？
4. 当前 cgroup 到可见 root 的祖先限制分别是什么？
5. CPU 是否同时受到 online、cpuset、quota 和 affinity 限制？
6. memory.max 是 finite 还是 max？v1 是否使用 unlimited sentinel？
7. 输出代表 capacity、allocated、usage 还是 available？
8. CPU 和内存单位是什么？是否发生向下取整？
9. capacity 最近一次成功刷新是什么时间？
10. allocated 超过新 capacity 时由谁 reconcile？
11. runtime overhead 是否进入 reservation ledger？
12. discovery 是否保持只读？
```

---

## 14. 最终心智模型

```mermaid
flowchart TD
    limits["主机、cpuset 与可见的 cgroup 限制"] --> capacity["估算有效容量上界"]
    capacity --> ledger["按调度账本扣除系统预留、运行时预留和已接受的请求"]
    ledger --> available["可调度容量"]
    usage["实时用量和压力"] --> telemetry["观测、诊断、扩缩容与显式超卖策略"]
```

最重要的结论是：

> cgroup 提供当前视图里的资源约束和用量。可调度量由确认过的容量上界与调度账本共同决定，隐藏的祖先约束需要从宿主机或编排层补齐。

---

## 15. 参考资料

- [Control Group v2](https://docs.kernel.org/admin-guide/cgroup-v2.html)
- [CPU Affinity](https://man7.org/linux/man-pages/man2/sched_setaffinity.2.html)
- [proc_pid_cgroup](https://man7.org/linux/man-pages/man5/proc_pid_cgroup.5.html)
- [proc_pid_mountinfo](https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html)
- [cgroup namespaces](https://man7.org/linux/man-pages/man7/cgroup_namespaces.7.html)
