---
title: Google 如何在 28 秒内启动 100 万个沙箱？拆解 GKE 上的 Agent Substrate 压测
description: 对照 Google Cloud 的两组实验和 env-rl 复现指南，追踪一次代码修复任务从镜像读取到同节点恢复的过程，核对百万并发、每个 vCPU 的沙箱密度和五分钟吞吐量。
lang: zh-CN
archiveDate: '2026-12-17'
sourceDate: '2026-12-17'
publishedAt: '2026-12-19'
sources:
  - label: Google Cloud · Tomer Glottmann 与 Tinsley Shi 的 GKE 沙箱压测报告
    url: https://cloud.google.com/blog/topics/ai-infrastructure/scaling-agent-substrate-on-gke-1m-rl-sandboxes-in-28s
    revision: '2026-12-17'
  - label: env-rl · 百万级多轮强化学习基准复现指南
    url: https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md
    revision: 235ebc036fac4c3f4e7e2fed13e36296e663f142
  - label: env-rl · 压测工具与事件定义
    url: https://github.com/gke-labs/env-rl/blob/12c50c2f3b419291ee3a409df16825dc189f0a76/benchmarking/swebench/README.md
    revision: 12c50c2f3b419291ee3a409df16825dc189f0a76
  - label: env-rl · 三轮调度、计时与任务判定
    url: https://github.com/gke-labs/env-rl/blob/12c50c2f3b419291ee3a409df16825dc189f0a76/internal/benchmarking/swebench/run.go
    revision: 12c50c2f3b419291ee3a409df16825dc189f0a76
  - label: env-rl · 模拟推理的命令与等待时间
    url: https://github.com/gke-labs/env-rl/blob/12c50c2f3b419291ee3a409df16825dc189f0a76/internal/benchmarking/swebench/trajectories/workload-rl-think.yaml
    revision: 12c50c2f3b419291ee3a409df16825dc189f0a76
  - label: gke-labs/substrate-rl · 复现指南指定的运行时
    url: https://github.com/gke-labs/substrate-rl/tree/4093d80e67f357434394dfff039ef98fd12dc15f
    revision: 4093d80e67f357434394dfff039ef98fd12dc15f
  - label: Agent Substrate · 站内源码分析使用的上游版本
    url: https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e
    revision: 5235b2433431e820cd4995e7c78d8d8dba67e72e
---

假设我们给编程模型一道修复题，让它独立尝试 60 次。第一轮，每个副本都要读同一份代码、运行测试。模型看到报错后要想一会儿，第二轮才会发来补丁。等待期间，平台能否把计算资源借给别的任务？补丁回来时，怎样把它送回刚才那个工作目录？

把这样一次从尝试到获得奖励的过程称为一条轨迹（rollout）。在强化学习（RL）中，训练器可以用测试结果给轨迹打分。同步训练要等一批轨迹收齐，慢启动会拖住整批。异步训练也有时效要求，同一题的一组答案迟迟凑不齐，生成答案的策略可能已经落后于当前模型，超时的样本甚至要丢弃。两条路径都会消耗宝贵的 GPU 或 TPU 时间。

[Tomer Glottmann 和 Tinsley Shi 在 Google Cloud 发布的报告](https://cloud.google.com/blog/topics/ai-infrastructure/scaling-agent-substrate-on-gke-1m-rl-sandboxes-in-28s)给出了一个醒目的答案，单个 Google Kubernetes Engine（GKE）集群用不到 28 秒启动了 100 万个并发沙箱。要判断上面那道修复题要等多久，更有用的是他们同时公布的另一组多轮实验。

**先看多轮压测实际执行的命令。** 上面的修复题是用来解释需求的例子。公开的复现程序没有连接模型，也没有让模型改代码。它在各类任务镜像中反复执行下面这段[轨迹定义](https://github.com/gke-labs/env-rl/blob/12c50c2f3b419291ee3a409df16825dc189f0a76/internal/benchmarking/swebench/trajectories/workload-rl-think.yaml#L20-L28)。

```yaml
name: workload-rl-think
steps:
  - name: probe
    run: 'true'
  - name: act
    think: '{{var "THINK" "10s"}}'
    run: pwd >/dev/null
    timeout: 2m
    reward: true
```

`true` 用来确认环境能接收并执行命令。压测程序随后等待一段时间，保持沙箱活跃，再运行 `pwd` 并丢弃输出。等待默认是 10 秒，大规模方案用 `-set THINK=180s` 覆盖。`timeout: 2m` 只限制后面的命令，模拟推理的三分钟发生在执行命令之前。

这里的 `reward: true` 指定由哪一步产生奖励。压测工具[分别记录任务是否执行完成和奖励值](https://github.com/gke-labs/env-rl/blob/12c50c2f3b419291ee3a409df16825dc189f0a76/internal/benchmarking/swebench/run.go#L2088-L2146)。即使奖励为 0，任务也可能成功执行。因此，657 万次任务零失败描述的是这次基础设施测试的可靠性，不能解读成完成了 657 万次代码修复。

## 两组实验分别回答什么问题

| 观察项 | 突发启动 | 模拟多轮训练 |
| --- | --- | --- |
| 计时问题 | 多快能启动 100 万个并发沙箱 | 大量不同环境反复启动、挂起、恢复时，单次要等多久 |
| 数据库 | 临时配置，测编排路径上限 | 启用持久化状态提交 |
| 规模 | 单集群，低于 28 秒，报告零失败 | 628 台虚拟机，11,800 个工作节点 vCPU，约 101 万活跃、219 万驻留 |
| 镜像 | 报告未列出这一轮的镜像组合 | 36,840 种镜像，目录总量 55 TB，按需读取 |
| 吞吐与可靠性 | 对照基线为 54 秒 | 五分钟内平均每秒启动或恢复 5,271 次，657 万次任务中报告零失败 |

<figure class="source-figure">
  <a href="https://storage.googleapis.com/gweb-cloudblog-publish/images/2_WQXTzwA.max-1500x1500.png" aria-label="查看 Google Cloud 百万沙箱突发测试原图">
    <img src="https://storage.googleapis.com/gweb-cloudblog-publish/images/2_WQXTzwA.max-1500x1500.png" loading="lazy" decoding="async" alt="启动一百万个并发沙箱，Google 报告用时低于 28 秒，所列公开基线为 54 秒。" />
  </a>
  <figcaption><a href="https://cloud.google.com/blog/topics/ai-infrastructure/scaling-agent-substrate-on-gke-1m-rl-sandboxes-in-28s">Google Cloud，2026 年 12 月 17 日，图 1</a>。两边比较的都是整批启动用时。图中的 54 秒是作者选取的公开基线。</figcaption>
</figure>

按 28 秒保守估算，整批平均每秒启动超过 `1,000,000 ÷ 28 ≈ 35,714` 个沙箱。作者给出的约 1.9 倍来自 `54 ÷ 28`。原文没有列出基线的镜像缓存、隔离配置和计时终点，无法将差距归因于某个组件。两组实验还同时改变了数据库和工作负载，用 35,714 除以 5,271 也算不出持久化的代价。

[多轮实验的复现指南](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L10-L25)提供了更多线索。下文用 12 月 19 日查到的指南解释如何搭建和计数，实测值沿用博客。指南指定 `env-rl@12c50c2` 和面向 RL 的 `substrate-rl@4093d80`。站内三篇源码分析读的是上游 `substrate@5235b24`，适合解释执行过程。要复现压测，还需核对分支中的流式镜像插件、调度和缓存改动。

## 一道题的 60 个副本会变成多少个 Pod

在[按 SandboxClaim 领取预热沙箱的架构](../../blog/sandbox-warm-pool-allocation/)里，控制器可以提前准备好一批环境。请求到来后，控制器挑出候选、确认归属，再补齐库存。如果每个环境对应一个 Pod，预热可以把创建成本移到请求之前，后续补池、调度和回收仍然要经过 Kubernetes。再乘上几万种题目镜像，下一次命中的概率就很重要了。

Agent Substrate 把稳定的计算资源和频繁变化的会话分开管理。Kubernetes 管节点、Worker Pod、网络和权限。Substrate 用 Actor 表示有身份和状态的会话，一个 Worker 可以接手多个 Actor。训练器通过 [env-rl 的接口](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/README.md)创建环境、执行命令、传文件，不必为每次尝试直接操作 Kubernetes。

```mermaid
flowchart TD
    T["训练器或压测程序"] --> E["ate-env-api"]
    E -->|创建、分配、挂起| A["ate-api-server"]
    A --> D[("PostgreSQL 记录状态与分配")]
    E -->|执行命令| R["atenet-router"]
    R --> G["Actor 内的 ate-env-guest"]
    K["Kubernetes 管理 Worker Pod"] --> W["gVisor Worker"]
    L["节点上的 atelet"] -->|准备挂载与恢复| W
    W -->|承载| G
```

以第一条轨迹为例，调用方用镜像摘要锁定代码和测试环境。`ate-env-api` 据此派生 ActorTemplate，把执行命令的 `ate-env-guest` 挂入环境，原始任务镜像可以保持不变。模板可以复用初始化完成的黄金快照，各个副本独立保留后续修改。执行命令时，路由器把请求送给目标 Actor 中的 guest，调用方据此取得退出码和输出。

假设集群里已有足够的 Worker，**这道题的 60 次尝试会创建 60 个环境，可以不新增任何 Worker Pod**。它们能否放在一起，取决于镜像可以去哪些节点、Worker 还有多少容量，以及这些尝试是否同时活跃。

[复现拓扑](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L29-L49)给出了一组具体数字。16 个压测 Job 对接 14 个环境 API Pod，后面有 10 个 Substrate API 实例、12 个路由实例和分布在 64 个调度域的 10,240 个 gVisor Worker Pod。这些数字来自统一机型的复现方案。用这套方案自身的并发上限估算，`1,056,000 ÷ (64 × 160) ≈ 103`，满载时平均每个 Worker Pod 约有 103 个活跃名额。实际分配还取决于各域的负载。

[Worker Pod 与 atelet 的源码分析](../../blog/agent-substrate-worker-pod-atelet/)解释了这条分界线。WorkerPool 控制器管理 Deployment，节点上的 atelet 和 Worker 通过共享目录里的套接字通信。新增一条轨迹可以在已有 Worker 内启动沙箱。只有底层容量不足时，才需要另外考虑扩充 Worker 和节点的时间。

大量 Actor 仍会给新的控制面带来压力。复现分支按作用域缓存授权检查，用选主让一个副本负责协调模板，避免所有 API 实例重复扫描数万个模板。扩容 API 还要看连接分布，长期存在的 HTTP/2 连接可能继续打到老副本上。[指南建议在调整后端副本数后重启环境 API 以重分配连接](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L55-L64)。

## 55 TB 的镜像，第一条命令需要读多少

SWE-bench、R2E-Gym 等软件工程任务通常要固定代码提交和测试工具。单个镜像从几百 MB 到数 GB。55 TB 描述整套镜像目录的体量，不能据此推算启动阶段传输了多少字节。

假设第一条命令只是检查解释器能否运行。传统路径可能先拉取和解包完整镜像，连稍后跑测试才会用到的依赖也一起准备。按需读取允许先提供文件系统视图，等进程访问某个文件时再取需要的数据块。若下一步测试遍历整个依赖树，省下的等待可能在那一步重新出现。

[站内的 Dragonfly 与 Nydus 分析](../../blog/dragonfly-nydus-image-acceleration/)区分了两个优化目标。多个节点需要相同内容时，分发系统可以减少对源站的重复请求。一个任务只访问镜像的一小部分时，按需加载可以缩短启动前必须完成的读取。Google 博客提到插件支持 GKE Image Streaming 和 Nydus，并注明当时还在预览和推进上游合入。此次[复现方案](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L55-L63)具体选择了前者。

- **先把镜像放近。** 将镜像同步到同区域的 Artifact Registry，清单固定摘要。这里提前准备的是区域仓库，各工作节点无需提前拉完整个目录。
- **确认节点实际走了流式路径。** 使用带有 `gcfsd-v2` 和 `containerd-gcfs-grpc` 的 COS 节点，启用 `ImageProviderPlugin` 预览开关。缺少这个开关，atelet 会忽略插件套接字，回到完整拉取。
- **控制缓存占用和请求分布。** 指南关闭完整解压层的磁盘缓存，避免大量独特镜像填满节点。这里仍允许内存缓存，第二次运行可能受益于第一次的读取。

**16 个压测分片和 64 个调度域分别控制请求何时发出、环境可以放在哪里。** 下面用等价的 Python 示例还原[指南的分片循环](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L737-L770)。假设每行对应一个镜像，行号和分片编号都从 0 开始。

```python
for rollout in range(60):
    for index, image in enumerate(images):
        shard = (index + rollout) % 16
        shards[shard].append((image, rollout))
```

对第 0 个镜像，前 16 次尝试依次进入分片 0 到 15，接着从 0 重新开始。60 次分完，12 个分片各有 4 次，其余 4 个各有 3 次。每个分片还会穿插其他镜像的请求。这样能减少同一镜像的集中启动，但[镜像放置计划](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L725-L732)设置了 `-replication 1`，每种镜像只选一个调度域。多个分片仍可能争用同一组 Worker。

因此验证镜像加速时，可以先运行一条几乎不读文件的命令，再读取测试所需文件，最后执行完整测试。三次都记录耗时和节点读流量，才能知道工作目录究竟在哪一步变得可用。

## 冷启动 P95 为 680 毫秒，计时停在哪里

[Google 报告的多轮实验](https://cloud.google.com/blog/topics/ai-infrastructure/scaling-agent-substrate-on-gke-1m-rl-sandboxes-in-28s)中，冷启动的 P50、P95、P99 分别为 370、680、1,470 毫秒，同节点恢复的 P99 为 590 毫秒。P95 表示约 95% 的观察值落在这个时间以内。冷启动到了第 99 百分位已经超过一秒。同步训练还要等同组里最慢的轨迹，评估训练器空等时间时，应直接统计每组收齐结果的时间。

先沿[站内 RunWorkload 源码分析](../../blog/agent-substrate-run-workload/)走一遍 gVisor 路径。atelet 准备挂载和容器运行配置，Worker 建立隔离环境。假设一个环境有主应用和辅助服务，Worker 会先创建 `_sandbox`，再让两个应用容器加入它，这就是两份应用配置对应三次 `runsc create` 的原因。应用进程启动后，Worker 等待已配置的唤醒探针，打开入口，返回本次分配的代次 WorkerEpoch。控制面还要核对代次并提交状态。

### 把一次请求放到时间轴上

假设一个分片的创建名额已满。某条轨迹先等了 120 毫秒才拿到名额，之后用 200 毫秒创建环境并发出 `true`，又过 480 毫秒才收到返回。按[压测程序的计时实现](https://github.com/gke-labs/env-rl/blob/12c50c2f3b419291ee3a409df16825dc189f0a76/internal/benchmarking/swebench/run.go#L1967-L2045)，同一次请求可以得到三个不同的读数。下面都是示例值。

| 事件或字段 | 计算 | 停表位置 |
| --- | --- | --- |
| `ttfi` | 200 ms | 发出第一条命令，尚未等到结果 |
| `ttfic` | 200 + 480 = 680 ms | 收到第一条命令的结果，包含服务端在执行前等待环境就绪的时间 |
| `ttfic_with_create_sem_ms` | 120 + 680 = 800 ms | 把等待创建名额的时间也算进去 |

在这里的 `steps` 模式下，压测器[先获取创建名额](https://github.com/gke-labs/env-rl/blob/12c50c2f3b419291ee3a409df16825dc189f0a76/internal/benchmarking/swebench/run.go#L1324-L1352)，再在 [`createFresh` 内启动计时](https://github.com/gke-labs/env-rl/blob/12c50c2f3b419291ee3a409df16825dc189f0a76/internal/benchmarking/swebench/run.go#L1840-L1855)。下一轮恢复时同样先取得唤醒名额，`wake` 记录第一条命令从发出到返回的整个过程，`wake_with_wake_sem_ms` 额外计入等待唤醒名额的时间。两类扩展字段在启用相应并发限制且首命令成功时写入事件的 `metrics`。

上面的 680 毫秒只是为了演示两个计时终点的差别。**博客称冷启动指标为 Time-To-First-Instruction，复现指南却选择 `ttfic` 打印冷启动中位数。** [验证脚本](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L995-L1013)默认只输出延迟 P50。没有原始事件和博客采用的汇总脚本，无法确认博客里的 680 毫秒对应哪个字段。也不能把两个分项各自的 P95 相加来估计总耗时的 P95，应先逐条算总耗时，再对总耗时取分位数。

对修复题，最好再记一个时刻，即首次成功复现目标报错。假设启动探针只检查 HTTP 端口，辅助服务没有配置探针，即使端口已经开放，第一条测试仍可能在加载依赖时失败。把这个失败单独记下来，才能分清是环境没准备好，还是模型交了错误的补丁。

## 一个 vCPU 怎么容纳 85 个活跃沙箱

每个压测分片负责一批环境。下面是[大规模运行命令](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L844-L855)中决定并发和生命周期的参数，省略了集群、模板、镜像清单和输出路径。60 次尝试已经展开到分片文件，所以这里填 `-rollouts 1`。

```text
-mode steps -steps 3 -rollouts 1
-park suspend-async -park-each
-width 66000 -create-width 250 -wake-width 150
-connections 64 -delete-rate 6000 -wake-budget 4m
-trajectory workload-rl-think -set THINK=180s
```

每个分片最多同时处理 66,000 个环境，其中最多 250 个占用创建名额，150 个占用唤醒名额。首条命令返回后，对应的创建或唤醒名额就能让给下一个环境。接下来的 180 秒里，刚才的环境仍占用总并发名额，等待压测客户端发来 `pwd`。这段时间节点可以把 CPU 分给其他任务。

```mermaid
sequenceDiagram
    participant L as 压测分片
    participant A as 沙箱
    participant S as 节点快照
    L->>A: 第一轮创建，执行 true
    L->>L: 等待 180 秒
    L->>A: 执行 pwd
    A->>S: 本地挂起
    Note over L,S: 分片内所有环境完成本轮后再进入下一轮
    loop 第二轮和第三轮
        L->>A: 执行 true，触发唤醒
        S-->>A: 同节点恢复
        L->>L: 等待 180 秒
        L->>A: 执行 pwd
        alt 第二轮
            A->>S: 本地挂起
        else 第三轮
            L->>A: 删除环境
        end
    end
```

`-park-each` 让每个环境一跑完当轮就挂起或删除，释放总并发名额。同一分片还没跑到的环境可以补进来。等分片内所有环境都完成本轮处理，压测器才进入下一轮，各分片独立推进。

这里以[指定版本的 `stepParkEach`](https://github.com/gke-labs/env-rl/blob/12c50c2f3b419291ee3a409df16825dc189f0a76/internal/benchmarking/swebench/run.go#L1441-L1498)为准。指南概述把后两轮都写成恢复后再挂起，实际命令没有打开 `-keep`，最后一轮会直接删除，省下一次马上就要丢弃的快照。执行失败的环境也会退出后续轮次并尝试删除。按全部成功且无重试计算，一条轨迹有 **1 次创建、2 次恢复、2 次挂起、1 次删除**，对应 3 条 `task` 记录。

| 要复算的量 | 计算方式 | 读数含义 |
| --- | --- | --- |
| 活跃名额上限 | 16 个分片 × 66,000 = 1,056,000 | 配置允许的同时活跃数，博客报告约 101 万个活跃环境 |
| 在途操作上限 | 创建 16 × 250 = 4,000，唤醒 16 × 150 = 2,400 | 限制正在处理的操作数，不能直接换算成每秒完成数 |
| 环境和任务 | 约 36,500 × 60 ≈ 219 万个环境，再乘 3 轮 ≈ 657 万次任务 | 一个环境在三轮中重复使用 |
| 每个工作节点 vCPU 的密度 | 101 万 ÷ 11,800 ≈ 85.6 个活跃，219 万 ÷ 11,800 ≈ 185.6 个驻留 | 按博客取整值估算，作者给出的驻留密度为 185.5 |

这里有两处容易混用的数字。[复现指南的分片示例](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L737)使用约 36,500 种镜像，博客列出 36,840 种。直接拿后者乘 60 再乘 3 会得到 6,631,200，公开汇总不足以还原逐镜像任务数。[指南的统一机型方案](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L126-L134)用 536 台工作节点提供 11,792 个 vCPU，另配控制面和数据库节点。博客对应的是混合机型集群的 11,800 个工作节点 vCPU。估算整个平台成本时还须加上其他节点。

### 五分钟内每秒 5,271 次是怎样统计的

[验证脚本](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L910-L948)对同一批事件做两套统计。计算活跃数时，先将每条事件换成一次加减，再按时间排序累加。计算吞吐时，只把 `create` 和 `wake` 按秒放进同一组计数器。

| 事件      | 活跃数的变化时刻                      | 计入五分钟吞吐 |
| --------- | ------------------------------------- | -------------- |
| `create`  | 创建调用结束时 +1                     | 是             |
| `wake`    | 恢复后的首条命令返回时 +1             | 是             |
| `suspend` | 事件时间减去操作耗时，即挂起开始时 −1 | 否             |
| `delete`  | 事件时间减去操作耗时，即删除开始时 −1 | 否             |

因此，创建和恢复的计数终点也有差别。创建调用返回后，第一条命令可能还没执行完。活跃数还包括等待推理的环境，用它推算同时在 CPU 上运行的进程数会高估计算需求。

对每个连续 300 秒窗口，脚本将创建数和恢复数相加再除以 300，最后取最高值。按博客公布的速率反推，`5,271 × 300 ≈ 1,581,300` 次操作。这个数包含旧环境的恢复。创建和恢复各自最忙的五分钟可能错开，不能把两个峰值相加。脚本也没有在计数前过滤 `ok=false`，遇到失败时应另外统计成功吞吐。没有完整事件流，就无法独立复算 Google 的窗口值或判断其余时段的表现。

### 用每轮 CPU 时间估算容量

做一个容量估算。假设每个活跃环境每 180 秒要独占一个 vCPU 做 3 秒计算，85 个环境平均就需要 `85 × 3 ÷ 180 ≈ 1.42` 个 vCPU，尚未计入运行时开销。即使请求均匀到达，一个核也来不及处理。换成并行编译任务之前，先测每轮消耗的 CPU 秒数，比直接采用 85 这个密度更有用。

[复现配置](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L652)默认没有给 WorkerPool 声明 CPU 和内存上限，调度器在这两个维度上不设配额约束。压测并发、每个 Worker 的 Actor 上限和主机实际资源共同限制密度。如果设置了 Worker 上限，可以用较低的资源请求做调度记账，再用较高的限制允许短时突发。结合[嵌套 cgroup 的实现](../../blog/agent-substrate-worker-pod-atelet/)，还要检查父级内存压力、CPU 限流和内存耗尽导致的进程终止。大量沙箱同时开始编译时，平均值很容易低估峰值。

## 数据库已经提交，补丁能跨节点找回来吗

假设第二轮把补丁写进了工作目录。第三轮开始前，原节点突然不可用。此时要查两份记录，一份说明哪个 Actor 持有这条轨迹，另一份说明补丁所在的检查点存在哪里。

1. **控制面的记录。** [复现指南的 PostgreSQL 配置](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L390-L395)开启 `synchronous_commit`，保存 Actor 和分配等状态。博客明确说明突发测试采用临时数据库配置，没有逐项公布这组配置的开关。
2. **节点上的检查点。** 多轮方案采用 `suspend-async`，先将状态放在节点的内存文件系统 `tmpfs`，并配置 30 分钟上传延迟。同节点恢复可以就近读取。节点内存也要容纳这些快照，达到高水位时 atelet 会提前分离较老的快照。
3. **对象存储里的副本。** [env-rl 的挂起接口](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/docs/architecture.md#L290-L305)提供等待对象存储完成的持久模式。如果必须在另一台机器继续，应检查目标版本的上传结果，再从新节点恢复并比对文件。仅凭数据库提交成功，无法确认尚在本机的最新修改也有远端副本。

这解释了为什么同节点恢复 P99 为 590 毫秒不能直接用作节点故障后的恢复目标。若下一步要比较三个补丁，还需要固定分叉点。[快照恢复与训练轨迹分支](../../blog/agent-substrate-snapshot-recovery/)介绍了用 Tag 保留特定快照，再从该版本创建多个 Actor 的流程。模板的黄金快照解决共同起点，任务中途的检查点才包含这次尝试的修改。训练器还应保存题目、模型版本、采样参数、工具输出和奖励记录，才能解释分支为什么得到不同分数。

<figure class="source-figure">
  <a href="https://storage.googleapis.com/gweb-cloudblog-publish/images/3_OuWTVPs.max-1800x1800.png" aria-label="查看 Google Cloud 的五项生产指标示意原图">
    <img src="https://storage.googleapis.com/gweb-cloudblog-publish/images/3_OuWTVPs.max-1800x1800.png" loading="lazy" decoding="async" alt="Google 将镜像多样性、持续周转、尾延迟、计算密度与轨迹分支、持久性与隔离列为五项评估维度。" />
  </a>
  <figcaption><a href="https://cloud.google.com/blog/topics/ai-infrastructure/scaling-agent-substrate-on-gke-1m-rl-sandboxes-in-28s">Google Cloud，2026 年 12 月 17 日，图 2</a>。作者用这张示意图对照综合目标和单独优化突发启动的取舍。图形只说明比较维度，各项实测值应回到正文核对。</figcaption>
</figure>

隔离也会影响奖励的可信度。一个能访问邻居工作目录或从公网取得答案的智能体，即使测试通过，也可能污染训练数据。博客列出 gVisor、微型虚拟机和轻量出站控制，复现拓扑具体采用 gVisor。任务成功计数无法说明网络规则是否符合某道题的要求。试点可以给两个工作目录放入不同标记，检查各自只看得到预期文件，并用受控测试服务确认出站策略与题目约定一致。

## 怎样验证自己的修复任务适不适合这套架构

先从[指南的小规模配置](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L126-L149)和 [100 个镜像的冒烟测试](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L778-L805)开始。小规模配置有 4 台工作节点，另有控制面与数据库各 1 台。冒烟测试把模拟等待缩到 5 秒，跑三轮共 300 次任务。先确认镜像读取、路由、挂起和恢复都能走通，再用真实任务改变负载。以下是建议的对照实验，本文没有在云上执行这些测试。

| 一次改变一个条件 | 记录什么 | 结果如何影响选择 |
| --- | --- | --- |
| 固定镜像摘要，分别用首次启动、新节点恢复、原节点热缓存恢复 | `ttfi`、`ttfic`、首次完整测试耗时、节点读取字节 | 若首命令变快但测试没变快，找出延后的文件读取，评估预取热点依赖 |
| 固定任务，逐步把 180 秒等待替换成真实推理间隔和编译 | 每轮 CPU 秒、内存峰值、限流、按题分组的最后完成时间 | 若组内尾延迟持续上升，降低并发并重新设置资源请求 |
| 同一补丁分别用本地挂起、同步上传，再在新节点恢复 | 上传确认时间、恢复耗时、补丁摘要和测试结果 | 如果业务不能重跑丢失的一轮，把远端确认纳入完成条件 |
| 保持镜像、隔离、任务和并发一致，仅改变数据库提交模式 | 事务提交延迟、每秒完成数、失败与重试、重启后状态 | 用同负载对照估算持久化成本，避免跨实验相除 |

### 从事件日志核对尾延迟和失败

假设已经拿到各分片的 JSONL 文件，每行是一条事件。下面的 Python 示例适合小规模冒烟测试，保存为 `check_latency.py` 后运行 `python3 check_latency.py repro-smoke.jsonl`，也可以传入多份文件。它按[指南的分位数下标规则](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L950-L955)计算毫秒值，额外区分成功与失败，只对成功事件统计延迟。每类都要看样本数，以免失败的慢请求消失在分位数之外。

```python
import json
import sys
from collections import Counter, defaultdict

times = defaultdict(list)
failed, retried = Counter(), Counter()
tasks = 0
for filename in sys.argv[1:]:
    with open(filename, encoding="utf-8") as events:
        for line in events:
            row = json.loads(line)
            kind = row["event"]
            if kind == "task":
                tasks += 1
            if row.get("attempts", 1) > 1:
                retried[kind] += 1
            if not row["ok"]:
                failed[kind] += 1
            elif kind in ("ttfi", "ttfic", "wake"):
                times[kind].append(row["dur_ms"])

print("tasks", tasks, "failed", dict(failed), "retried", dict(retried))
for kind, samples in times.items():
    samples.sort()
    n = len(samples)
    print(kind, n, {p: samples[int(n * p / 100)] for p in (50, 95, 99)})
```

100 个环境顺利跑完三轮，预期有 300 条 `task`、100 条 `ttfi`、100 条 `ttfic` 和 200 条 `wake`。样本仅有 100 条时，按这套下标规则，P99 就是最大值。冒烟测试适合查流程，估计稳定的尾延迟还需要更多样本。

[首命令和挂起操作会重试部分暂时性错误](https://github.com/gke-labs/env-rl/blob/12c50c2f3b419291ee3a409df16825dc189f0a76/internal/benchmarking/swebench/run.go#L2199-L2256)，大规模命令给了四分钟重试预算。`retried` 统计各类事件中经历过重试的记录数。一次首命令重试可以同时出现在 `ttfi` 和 `ttfic` 两条记录里，不能将各类记录数相加当成重试次数。检查失败时也要单独看 `suspend` 和 `delete`，因为任务记录写出后，挂起或删除仍可能失败。

专用测试集群结束运行后，可以用下面的查询检查是否残留会话和分配。两列预期都为 0。共享集群应先限定测试范围，其他作业也可能持有 Actor。

```sql
SELECT (SELECT count(*) FROM substrate.actors) AS actors,
       (SELECT count(*) FROM substrate.worker_assignments) AS assignments;
```

保存日志并核对完[清理结果](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#L1023-L1036)后，按[拆除步骤](https://github.com/gke-labs/env-rl/blob/235ebc036fac4c3f4e7e2fed13e36296e663f142/benchmarking/swebench/REPRODUCING_1M.md#step-9-teardown)释放资源。

要把模拟等待换成真实负载，可以从 [Harbor 的 Terminal-Bench 2.0 评测示例](https://github.com/gke-labs/env-rl/tree/235ebc036fac4c3f4e7e2fed13e36296e663f142/examples/harbor)或 [Qwen3.5 与 verl 的 GRPO 训练示例](https://github.com/gke-labs/env-rl/tree/235ebc036fac4c3f4e7e2fed13e36296e663f142/examples/Qwen3.5-397B-A17B-verl)入手。推理端可接托管服务，也可用 [llm-d](https://cloud.google.com/blog/topics/ai-infrastructure/llm-d-1-0-an-open-source-stack-for-distributed-inference) 在 GPU 或 TPU 上自托管。Google 在发文时把 Agent Compute Engine 列为后续计划，本次数据来自 GKE。

回到那道有 60 次尝试的修复题。若大部分时间在等模型，且下一轮能回到原节点，复用 Worker、按需读镜像和本地挂起都有明确的用处。若每轮都要全量编译，或每一步都必须经得住节点丢失，优先测完一组 60 条有效轨迹要多久、每组消耗多少计算资源、能恢复到哪一步。这三个结果才决定训练器能以什么速度拿到下一批可信的奖励。
