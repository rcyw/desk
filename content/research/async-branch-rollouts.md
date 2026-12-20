---
title: 异步训练时，沙箱恢复了，采样策略还是同一个吗？
description: 跟踪一组 CRR 和 BPO 分支从快照到参数更新的过程，核对 SGLang 的权重版本，并比较 AReaL 与 OpenRL 如何把动作优势转成梯度。
lang: zh-CN
archiveDate: '2026-12-20'
publishedAt: '2026-12-20'
sources:
  - label: openrl-dev/openrl
    url: https://github.com/openrl-dev/openrl
    revision: 2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d
  - label: thinking-machines-lab/tinker-cookbook
    url: https://github.com/thinking-machines-lab/tinker-cookbook
    revision: b5432cbdc486b0e5615905331cdb80f0fabdb369
  - label: areal-project/AReaL
    url: https://github.com/areal-project/AReaL
    revision: 8e1f26a1c94cec16552d9fd8cbcba776a99da1c2
  - label: sgl-project/sglang
    url: https://github.com/sgl-project/sglang
    revision: 8ab5cee51a846b66bf58ab1b380265f729d095ae
  - label: agent-substrate/substrate
    url: https://github.com/agent-substrate/substrate
    revision: 6a1ae7c539e9280124dd001422422a39f1132a7a
  - label: agent-substrate/env
    url: https://github.com/agent-substrate/env
    revision: 4014d5816f9cfb389256fd8cc25ae020d40162e2
  - label: thinking-machines-lab/tinker
    url: https://github.com/thinking-machines-lab/tinker
    revision: 6343d5309d7ef3f74d65b65c04cb06f8eda0b9bb
---

> 一条主干用 v42 生成，环境保存成功。等待测试期间，Trainer 已经发布 v43。调度器恢复了原来的文件和进程，又向同一个推理地址发了一次请求。此时得到的反事实分支，究竟在评价哪一个策略？

| 研究信息 | 内容 |
| --- | --- |
| 整理日期 | 2026-12-20 · Research |
| 研究对象 | Google 发起的 OpenRL、Tinker SDK 与 Cookbook、AReaL、SGLang、Agent Substrate 和自研 Sandbox |
| 承接 | [上一篇](../crr-bpo-policy-gradients/)讨论了 CRR 与 BPO 如何生成过程信号。这篇追踪一组样本从保存现场、并行采样、故障重试，一直到模型参数更新的全过程 |
| 本地验证 | 真实 asyncio 调度、HTTP 请求、临时目录隔离、PyTorch CPU 参数更新。直接执行 OpenRL 损失函数、SGLang 版本区间函数与 AReaL 的 turn 工具函数 |
| 范围 | 推理服务为本地两 token 策略模拟器，Sandbox 为目录副本。未部署 vLLM、SGLang GPU Server、Kubernetes、gVisor、OpenRL 服务端或多卡 AReaL。文中标出新增接口与未验证环节 |
| 快速阅读 | 架构与源码看 1–3，调度与版本看 4–5，聚合、Loss 和接入看 6–8，实验与上线验收看 9–10。附录包含完整实验脚本和固定版本依赖获取命令 |

## 1. 先决定谁拥有训练状态

这里按 Google 与 Agent Substrate 同时介绍的 [OpenRL](https://cloud.google.com/blog/products/containers-kubernetes/open-infrastructure-for-autonomous-agents-comes-to-cncf) 展开。仓库是 [openrl-dev/openrl](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/README.md)，采用 Tinker 兼容 API。Google 另有不同定位的 RL 库。选择这个项目的直接理由是仓库里的 [Harvey Labs 示例](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/examples/harvey_labs/README.md#L265-L293) 已经把基于 Agent Substrate 的环境服务接到了训练配方里。

**建议先保留现有 AReaL 作为唯一 Learner。** 把 OpenRL 的训练请求、模型发布和采样解耦思路用于自研控制面，先将一次分叉变成可验收的训练样本。若确实需要对外提供 Tinker 兼容训练服务，再用第 8 节的 OpenRL 路线替换 Learner。不能让两个 Trainer 各自维护一份 Adam 状态、分别更新相同的模型。

| 选择 | 训练状态归属 | SGLang 权重从哪里来 | 首要工程工作 |
| --- | --- | --- | --- |
| A · 现有平台先落地 | AReaL Actor | 复用 AReaL 的 disk 或分布式权重更新链路 | 修改采样响应、版本发布、分组聚合和损失插件 |
| B · OpenRL 作为服务 | OpenRL TrainingClient 对应的模型 | 自建导出与发布桥，或在 OpenRL 侧实现 SGLang 采样适配 | 验证导出格式、权重可见性、SDK 兼容性和自定义梯度 |
| 两条路径共用 | 分支协调器持有组状态 | 版本路由器只读已发布版本 | 隔离环境、精确记录动作、按组封账、追溯失败 |

```mermaid
flowchart TD
    Q["任务队列与根组预算"] --> C["Branch Coordinator"]
    C --> V["模型版本租约"]
    C --> S["Sandbox 快照目录"]
    S --> W["主干与分支 Worker"]
    V --> R["按版本路由"]
    W --> R
    R --> G["SGLang 副本或指定 LoRA"]
    G --> W
    W --> E["Verifier 与事件日志"]
    E --> J["组装完整分支组"]
    J --> T["带动作边界的训练视图"]
    T --> A["AReaL 或 OpenRL 单一 Learner"]
    A --> P["发布新版本并验证"]
    P --> V
```

图中 Branch Coordinator、版本租约、训练视图和发布验收是本文的新增设计。Sandbox 的 Actor 是运行环境的实例，RL 的 Actor 是输出动作的策略。下文分别称为环境实例和策略模型。

### 1.1 对照源码，哪些部分已经有了

| 项目 | 直接阅读的实现 | 已有行为 | 还需增加 |
| --- | --- | --- | --- |
| OpenRL | [API Server](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/src/server/api_server.py#L1462-L1532)、[架构](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/docs/architecture.md#L85-L132) | forward、forward_backward、optim_step、保存采样权重经请求与队列协调 | 将业务分叉、版本证明、组 ID 放在训练请求上游 |
| OpenRL 示例 | [train.py](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/examples/harvey_labs/train.py#L25-L55)、[sandbox.py](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/examples/harvey_labs/sandbox.py#L119-L130)、[substrate_sandbox.py](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/examples/harvey_labs/substrate_sandbox.py#L89-L117) | 配置环境工厂，委托 Cookbook 训练，空闲时挂起沙箱 | 为同一决策创建多份互相隔离的可写环境 |
| Tinker Cookbook | [异步循环](https://github.com/thinking-machines-lab/tinker-cookbook/blob/b5432cbdc486b0e5615905331cdb80f0fabdb369/tinker_cookbook/rl/train.py#L1441-L1473)、[样本处理](https://github.com/thinking-machines-lab/tinker-cookbook/blob/b5432cbdc486b0e5615905331cdb80f0fabdb369/tinker_cookbook/rl/data_processing.py#L24-L43) | 调度轨迹组，按组中心化奖励 | 替换为节点级聚合，保留合法的零分和组内完整性 |
| AReaL | [权重发布](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/rl_trainer.py#L700-L712)、[SGLang 后端](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/engine/sglang_remote.py#L348-L422) | 更新权重、切换逻辑版本，LoRA 可按版本命名并保留历史版本 | 让实际请求、所有后缀与逻辑版本一致，补充可验证的回执 |
| SGLang | [版本事件与区间](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/utils/weight_versions.py#L40-L110)、[响应组装](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/managers/tokenizer_manager.py#L4117-L4131) | 在具备相应元数据时记录生成过程中的版本变化 | 校验完整覆盖、处理缺失、隔离旧版推理 |
| Agent Substrate | [Tag 与新 Actor](https://github.com/agent-substrate/substrate/blob/6a1ae7c539e9280124dd001422422a39f1132a7a/docs/reference/kubectl-ate.md#L332-L352)、[gVisor Worker](https://github.com/agent-substrate/substrate/blob/6a1ae7c539e9280124dd001422422a39f1132a7a/cmd/ateworker-gvisor/main.go#L947-L987) | 对已挂起实例的快照建立 Tag，再由 Tag 创建实例 | 将模型上下文、环境状态与外部读写边界绑定到同一决策 |

## 2. 从 Google 的示例追到异步训练主循环

### 2.1 训练 API 不负责替你定义分支

在 [OpenRL README](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/README.md#L84-L116) 中，采样、评估、计算优势、反向传播和更新是独立步骤。沿着 [API Server](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/src/server/api_server.py#L1462-L1532) 往下看，有三个对移植很重要的事实。

1. `enqueue_forward_backward` 从请求中取出 data、loss_fn、loss_config，构造 `commands.ForwardBackward`。`forward_only` 决定是否累计梯度。返回的 request_id 表示命令已进入处理流程，不能用它证明一次更新已经完成。
2. `optim_step` 单独入队。若多次 forward_backward 对应一次优化，需要记录这一批的梯度累计边界。网络超时后盲目重发可能造成重复梯度。
3. `save_weights_for_sampler` 也走训练队列，先确保内置采样服务已启动。这提供了在先前训练请求之后保存采样权重的顺序。若要完全移除默认采样后端，必须处理这个耦合点。不能假设拿到 SDK 路径后就能直接把它作为 SGLang 的 `model_path`。

[OpenRL 源码的采样选项](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/src/server/api_server.py#L344-L365) 和 [依赖](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/pyproject.toml#L55-L69) 可见 vLLM 路径。下文通过外部版本路由器接 SGLang。没有假定存在一个 `sampler_backend=sglang` 的即用配置。

### 2.2 Harvey Labs 真正复用了哪部分

[示例的训练入口](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/examples/harvey_labs/train.py#L81-L109) 把 `configured_sandbox_factory` 交给训练配置，随后进入 `rl_train.main`。配置了 Substrate 端点时，工厂创建 SubstrateSandbox。观察 [active 和 suspend_when_idle](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/examples/harvey_labs/substrate_sandbox.py#L94-L117)，执行工具期间维护忙碌计数和活动状态，空闲后重新确认再挂起。这种互斥可以避免工具仍在写文件时被空闲定时器挂起。

这里要增加一个更强的操作。执行器确认没有正在提交的工具结果，冻结下一次模型请求之前的上下文，将环境快照标识、工具日志游标和剩余预算作为一个版本提交。挂起是释放资源的生命周期事件，分叉需要取得一份可重复恢复、可被多个消费者引用的历史状态。

### 2.3 Cookbook 的异步语义决定了在哪一层改

[do_async_training](https://github.com/thinking-machines-lab/tinker-cookbook/blob/b5432cbdc486b0e5615905331cdb80f0fabdb369/tinker_cookbook/rl/train.py#L1457-L1473) 有三个并行部分。Dataloader 发送任务，Trajectory Worker 生成完整组，Training Loop 消费已完成组。常规模式优先较旧采样版本，流式微批路径按完成顺序推进。[AsyncConfig 的说明](https://github.com/thinking-machines-lab/tinker-cookbook/blob/b5432cbdc486b0e5615905331cdb80f0fabdb369/tinker_cookbook/rl/train.py#L467-L485) 给出的在途组容量约为

```text
B_groups = groups per step × (1 + sampling steps ahead)
```

这个容量限制采样可以提前多少，慢任务仍可能拖出很长的版本尾部。若每步需要 16 个组、提前 2 步，控制面可持有 48 个根组。BPO 每组 `M=4,K=4`，每组有 12 个额外后缀，最坏可产生 576 个分支意图。把 48 个根组直接当作 48 个 Sandbox 的容量规划会低估待处理工作。

真正要改的是两个边界。

- **采样侧。** 将一次逻辑根组扩展为有父子关系的任务，反事实后缀属于内部任务。最终对 Learner 只提交已完成并校验过的一组结果。
- **数据侧。** [prepare_minibatch](https://github.com/thinking-machines-lab/tinker-cookbook/blob/b5432cbdc486b0e5615905331cdb80f0fabdb369/tinker_cookbook/rl/train.py#L2158-L2166) 原先调用 `compute_advantages` 与 `assemble_training_data`。默认实现使用每条轨迹总回报减组均值。此处要换成带节点 ID 的动作级数据构造器，或在外部完全构造好 Datum 后直接调用训练接口。不能先算分支优势，随后再交给默认步骤覆盖。

还有一个隐蔽的顺序问题。[常量奖励组过滤](https://github.com/thinking-machines-lab/tinker-cookbook/blob/b5432cbdc486b0e5615905331cdb80f0fabdb369/tinker_cookbook/rl/train.py#L1014-L1030) 若开启，一组主干全失败时可能被提前移除。但其中某个替代分支成功，CRR 恰好会产生 −1 的有效信号。第一版要关闭此过滤，或推迟到分支信用计算完毕后再决定是否跳过。

## 3. 怎么把 Agent Substrate 用作可分叉的 Sandbox

### 3.1 同一实例恢复与多实例分叉

[agent-substrate/env 的 EnvironmentService](https://github.com/agent-substrate/env/blob/4014d5816f9cfb389256fd8cc25ae020d40162e2/proto/ateenv/v1alpha/env.proto#L31-L46) 暴露 Create、Get、Suspend、Delete。该接口没有通用的 `ForkEnvironment`。继续向下看 [Substrate CLI](https://github.com/agent-substrate/substrate/blob/6a1ae7c539e9280124dd001422422a39f1132a7a/docs/reference/kubectl-ate.md#L301-L306) 与 [Tag 文档](https://github.com/agent-substrate/substrate/blob/6a1ae7c539e9280124dd001422422a39f1132a7a/docs/reference/kubectl-ate.md#L332-L352)，可以用下面这条控制面路径实现分叉。命令要求已有对应 Atespace、模板与运行中的父实例，并确保控制器有一致的所有权。本例是部署命令示意，未在集群执行。

```bash
kubectl ate suspend actor root-42 -a rl --mode=sync
kubectl ate create tag root-42-t3 -a rl --actor root-42
kubectl ate create actor root-42-t3-k1 -a rl --template swe --tag root-42-t3
kubectl ate create actor root-42-t3-k2 -a rl --template swe --tag root-42-t3
```

Tag 保有自己的快照副本。这样父实例继续运行或被删除后，历史现场仍然可以保留。用同一 Tag 创建的两个新实例必须分别拿到自己的写入位置和工作身份。Tag 复制、上传以及恢复耗时应单独测量，不应把它们直接等价为本地内存 CoW。若只部署了 env 服务，需由额外控制器管理底层 Actor 与 Tag，并解决 env 服务如何寻址这些新实例。避免 env 的自动唤醒与底层 Tag 创建同时发生。

[ateworker-gvisor](https://github.com/agent-substrate/substrate/blob/6a1ae7c539e9280124dd001422422a39f1132a7a/cmd/ateworker-gvisor/main.go#L962-L987) 区分文件系统与内存保真度，分别进入 `cmdFsCheckpoint` 或 `cmdCheckpoint`。恢复路径可见 [cmdRestore 与等待恢复](https://github.com/agent-substrate/substrate/blob/6a1ae7c539e9280124dd001422422a39f1132a7a/cmd/ateworker-gvisor/main.go#L1250-L1312)。只读写仓库的短命令可以先验证文件级恢复。常驻 Python REPL、内存数据库和后台服务要额外验证内存、进程与外部依赖。外接可写 DFS、队列中的消息和第三方 API 状态不会因为进程恢复就自动产生一致的分支副本。

### 3.2 自研 SDK 应该暴露的最小契约

以下是建议新增的接口，名字不代表上游已有方法。

```python
from typing import Protocol

class Sandbox(Protocol):
    async def checkpoint(self, instance: str, event_seq: int,
                         expected_epoch: int) -> str: ...
    async def fork(self, checkpoint: str, branch_id: str,
                   attempt_epoch: int) -> str: ...
    async def execute(self, instance: str, tool: dict,
                      operation_id: str, epoch: int) -> dict: ...
    async def destroy(self, instance: str, epoch: int) -> None: ...
```

| Checkpoint 中引用的对象 | 保存点 | 恢复后验收 |
| --- | --- | --- |
| 环境快照、镜像与持久卷版本 | 上一步工具提交后 | 工作树摘要、工作目录、测试初始状态一致 |
| prompt token、消息日志、上下文压缩结果 | 下一决策开始前 | 输入 token 摘要完全相同，历史中没有未来结论 |
| 策略版本、分词器、模板、grammar 和解码参数 | 申请采样租约时 | 分支走指定权重；CRR 替代首动作温度单独记录 |
| 外部数据版本、已提交工具 ID、剩余预算 | 同一个事件序号 | 主干执行过的写操作不会被重复提交，分支没有额外时间 |
| 验证器版本、随机流方案 | 根组创建时 | 分支使用同一验收标准；兄弟采样流独立 |

状态提交建议采用 `PREPARING → READY`。冻结环境后写入不可变对象，再把 manifest 和 READY 原子提交。调度器只读 READY。若写完快照却没提交 manifest，后台按未引用对象回收。若进程被恢复时仍持有父实例的凭据、租约或未完成 RPC，应在允许执行前重新绑定分支身份，对外部写入使用独立命名空间。

### 3.3 先跑完主干才知道高熵点，如何保存历史

CRR 对实际工具调用的语义 token 取平均熵，生成完才知道是否值得保留。BPO 在动作边界看首 token 熵，但还要比较全程排名与间距。可以先在每个边界保存轻量句柄，也可以每隔若干步保存重快照，再按原始动作日志重建到目标位置。后一种方式必须能验证重放后的观察、预算、外部资源版本与 prompt 摘要。遇到不可重放副作用时，需提前保存更强的快照，或排除此任务。

第一轮建议只选一个预先指定的决策点。这样可以单独验证分叉机制，消除“选点依赖后续成功轨迹”带来的额外偏差。之后再实现熵选择和成本优化。

## 4. 分支 Rollout 怎样调度才不会互相等待

### 4.1 把一棵树拆成独立任务

假设 BPO 的主干在第 3、8 步选点，每个位置 K=4。主干只执行一次，完成后有两个节点组，每组复用主干在该位置的动作和从该点开始的回报，再提交 3 个新任务。总共 7 条终局路径。第 8 步产生的三条兄弟不能再当作第 3 步的独立样本。

```mermaid
flowchart TD
    A["主干完成并交还执行槽"] --> B["节点 t3 · 已有 k0"]
    A --> C["节点 t8 · 已有 k0"]
    B --> D["三个后缀任务"]
    C --> E["三个后缀任务"]
    D --> F["t3 四份回报齐备"]
    E --> G["t8 四份回报齐备"]
    F --> H["按节点计算 LOO"]
    G --> H
    H --> I["主干传播或仅分叉动作"]
    I --> J["根组提交一次"]
```

CRR 的依赖不同。若同一 issue 有 8 条主干，每条最多 4 处重放，最多出现 32 个额外后缀。每个替代只属于一条主干的一个动作。组均值只看 8 条原始轨迹。推理引擎可以把多个节点的请求一起做 continuous batching，统计时必须按正确的父节点拆开。

建议拆出以下四类预算。

| 预算 | 何时申请 | 何时释放 | 被限制的风险 |
| --- | --- | --- | --- |
| 根组窗口 | 取入新任务 | Learner 确认消费或整组取消 | 在途版本和待训练数据无限增长 |
| 环境执行槽 | 主干或分支开始占用活跃实例 | 挂起或销毁完成 | 全部父任务占住资源等待子任务 |
| 推理额度 | 每次向目标版本提交请求 | 收到完整响应或确认取消 | 长前缀和重试耗尽 KV 容量 |
| 快照与版本引用 | 决策点保存、策略租约建立 | 最后一个消费者退出或被隔离 | 旧权重被卸载、快照被提前回收 |

**调度原则是持有轻量引用等待，尽早交还昂贵资源。** 根组在等待子任务时只保留元数据、租约及快照引用。持有固定并发槽的 worker 不应向同一个已满队列同步提交并等待子任务。一个容易漏掉的变体是 worker 在释放信号量之前阻塞于 `await queue.put(...)`。用协调器独立派发，或事务写出任务意图再由 dispatcher 拉取。

### 4.2 实测一个能稳定复现的死锁

附录 A 用 Barrier 让 8 个父任务同时占到 8 个执行槽，每个父任务再提交 3 个子任务，子任务也要申请同一信号量。

| 调度方法 | 0.5 秒内结果 | 原因 |
| --- | --- | --- |
| 父任务在持槽区内等待 | timeout，0 个子任务获得执行槽 | 父任务等待子任务，子任务等待父任务释放 |
| 父任务退出持槽区再等待 | 24 个子任务全部完成 | 父任务仅保留协程状态 |

此处超时只用来检测循环等待，不衡量真实吞吐。生产环境还要保留主干准入与分支完成的独立配额。建议在 tenant 之间做加权轮转，tenant 内优先即将过期的版本和只差一个结果的组，同时给新根任务留最低额度。只优先短任务会让长任务更容易被删失。

### 4.3 把重试与“再抽一次”分开

一个分支至少保留 `run_id, group_id, root_id, node_id, sibling_id, policy_digest, attempt_epoch`。前六项和策略标识定义逻辑样本，epoch 只标记当前哪个执行者有权提交。普通传输重试复用该逻辑样本的随机流；CRR 拒绝相同动作时递增 proposal 序号；独立兄弟使用独立流。若失败后反复重抽直到通过，会把系统重试变成以回报筛样。

可以用一张预先建立的 slots 表解决乱序提交。下列 SQL 是事务骨架，生产环境应在同一事务内先锁定根组，并校验未取消、对应的快照和验证器版本。

```sql
UPDATE slots
   SET status='DONE', result_ref=:ref, result_digest=:digest
 WHERE group_id=:g AND root_id=:r AND node_id=:n AND sibling_id=:k
   AND attempt_epoch=:attempt AND policy_digest=:policy
   AND status='RUNNING'
RETURNING sibling_id;
```

仅当返回一行时才减少一次未完成计数。零行时读取现有记录，区分相同结果的重复提交、已被替换的 worker、内容冲突和过期组。最后一个完成者在同一事务内写入组状态和唯一 outbox 事件。消费者根据训练 batch ID 去重。**组结果只入队一次仍不能保证 optimizer 只更新一次。** 如果优化器已运行但确认丢失，应从带 batch 游标的持久训练状态核对或恢复，不能直接重发。

附录 A 还按乱序送入 8 次提交，覆盖重复、旧 epoch、错误版本和封账后迟到。只有四个不同槽位被接受，按 k 排序得到 `[1,0,1,0]`，仅一次输出 `[2/3,-2/3,2/3,-2/3]`。

## 5. 模型版本一致性要分成四个问题

### 5.1 先看一次失败时间线

```mermaid
sequenceDiagram
    participant C as 协调器
    participant G as SGLang 池
    participant S as Sandbox
    participant L as Learner
    C->>G: 租用 v42 并生成主干
    C->>S: 保存决策前现场
    L->>G: 在另一个副本发布 v43
    C->>S: 从快照创建分支
    C->>G: 仍按租约请求 v42
    alt v42 可用且回复完整
        G-->>C: 版本区间与行为概率
        C->>L: 提交同版本分支组
        L->>L: 检查更新时的版本差
    else v42 已丢失
        G-->>C: 明确拒绝
        C->>C: 同版重试或整组失效
    end
```

| 检查层次 | 例子 | 判定 |
| --- | --- | --- |
| 单次请求 | 前半调用 v41，后半 v42 | 该动作跨版本，严格模式拒绝 |
| 整条后缀 | 第一个动作 v42，测试后继续生成用了 v43 | 终局已经受到另一策略影响，重新运行完整分支 |
| 分支组 | 主干 v42，三个兄弟 v43 | BPO 的同策略 LOO 条件失效，禁止混合 |
| Learner 消费 | 整组都是 v42，更新时 Learner 已到 v43 | 组内一致，仍存在 lag=1 的 off-policy 偏差 |

最后一行是异步 RL 的核心。即使所有比较都在 v42 下进行，训练时状态分布和后续回报仍来自旧策略。动作级 PPO 只修正当前决策的概率比，无法把整个旧后缀变成新策略采样。首阶段用 lag=0 建参照，再将 lag=1 作为独立实验。版本号只在公开权重更新时增加，若发布之间有多步优化，还要额外记录 learner_step。

### 5.2 AReaL 到 SGLang 的源码断点

在 [AReaL 的发布函数](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/rl_trainer.py#L700-L712) 中，先 `actor.update_weights(meta)`，再更新 Actor、Rollout 等逻辑版本。继续追到 [sglang_remote.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/engine/sglang_remote.py#L382-L422)，该提交的全量 disk 与 distributed 请求都设置了 `abort_all_requests=True`，列出的 payload 没有传 `weight_version`。而 [解析函数](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/engine/sglang_remote.py#L254-L309) 从 output_token_logprobs 取 token 和概率，在这里构造的结果中没有保留 SGLang 的版本区间。

这给出了三个具体改动点。

1. **发布端。** 在构造全量更新请求时传递经确认唯一的权重版本。SGLang 的 [磁盘请求类型](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/managers/io_struct.py#L2385-L2406) 定义了 `model_path`、`abort_all_requests`、`weight_version` 等字段。更新已摘流且无在途任务的副本，检查实际成功字段与探针生成结果，最后原子发布路由。分布式多桶传参必须以整组传输完成作为可见边界，不能在第一桶到达时宣布新版本可用。
2. **请求端。** 将路由目标保存为租约中的 endpoint 或版本化 LoRA 名。仅在请求 JSON 中自创一个 `expected_version` 字段不会让服务自动保留旧权重。网关负责路由，适配层负责校验。
3. **响应端。** 在原始 meta_info 仍在时保存 weight_version、weight_versions、可选的 prefill_weight_versions、实际 token 和 logprob。可以扩展返回结构或用 request_id 写入旁路日志。发生 abort 时，不能把已生成的半段与新版续写直接合成一个完整工具动作。

[LoRA 请求路径](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/engine/sglang_remote.py#L245-L252) 使用版本化名字，[加载及淘汰逻辑](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/engine/sglang_remote.py#L348-L381) 有 `lora_keep_versions`。这是很好的接入基础，但固定窗口不足以保护长尾任务。卸载条件还应检查租约。基础模型的 weight_version 不一定能区分 adapter，应单独核验 adapter 名、内容摘要、基座版本以及加载结果。尤其不能把 best-effort 的重复加载当作内容一致的证据。

### 5.3 为什么只比较 weight_version 会漏检

[SGLang 的版本工具](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/utils/weight_versions.py#L67-L110) 用半开区间表达每段生成使用的版本。生成 2 个 token，第 1 个来自错误版本，第 2 个来自预期 v42，会出现如下结构。

```json
{
  "weight_version": "42",
  "weight_versions": [
    { "version": "wrong", "start": 0, "end": 1 },
    { "version": "42", "start": 1, "end": 2 }
  ]
}
```

`weight_version` 取最后一个可见区间的版本，单看它会通过。严格校验要求区间从 0 开始、相邻连续、覆盖到输出长度、每段都是预计版本。返回了前缀版本时同样检查。无区间的服务版本应走经过验收的单版本不可变副本并记录副本代次，或者直接拒绝。**附录实验采用缺失即拒绝。** 版本区间只证明服务报告了什么，权重内容仍需要由发布器验证。

不同模型部署和执行路径不保证都返回上述字段。[TokenizerManager](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/managers/tokenizer_manager.py#L4117-L4131) 对字段是否存在做了条件判断。启用前应通过真实请求核验，并在 Prefill/Decode 分离时检查两端模型、缓存版本和请求归属。在模型版本改变后，不得复用未经隔离的旧 KV Cache。

### 5.4 可替换本地模拟器的请求函数

下面的请求针对原生 [SGLang /generate](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/entrypoints/http_server.py#L1007-L1024)，使用附录 B 的 `validate`。endpoint 由租约解析。示例只覆盖单请求、完整输出、非流式、温度 1、无截断采样，生产环境还需解析完整工具调用和终止原因。

```python
async def generate_action(session, endpoint, prefix, version, seed):
    body = {
        "input_ids": prefix, "stream": False, "return_logprob": True,
        "sampling_params": {"max_new_tokens": 512, "temperature": 1.0,
                            "top_p": 1.0, "sampling_seed": seed}
    }
    async with session.post(endpoint.rstrip("/")+"/generate", json=body) as r:
        r.raise_for_status()
        reply = await r.json()
    reason = reply["meta_info"]["finish_reason"]
    if not isinstance(reason, dict) or reason.get("type") != "stop":
        raise RuntimeError(f"not a completed action: {reason}")
    return validate(reply, str(version))
```

对照 [Sampler 源码](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/layers/sampler.py#L184-L256)，原始分布、温度缩放和 RL 对齐选项会影响返回的 logprob。要同时保存采样配置及概率口径。冻结模型后用同一前缀在训练侧重算，比较每个 token 的差和整次动作的差。尤其在 grammar mask、top-p、强制 token 和不同温度下，概率分母可能变化。旧概率必须与所定义的目标策略相匹配；仅把采样温度写到元数据里不能修复概率错误。

### 5.5 到底保留几版权重

- 全量权重只有一个在线副本时，先停止准入、排空当前版本的可执行分支，再更新。可以并行运行环境与验证工作，但不能保证原地换权后仍可采到旧版。
- 双池模式下，v42 保留处理旧请求，新请求转到 v43。在 v42 租约清零前不能再用它装 v44。若发布速度超过回收速度，必须反压或按事先声明的规则取消过期组。
- LoRA 模式可以共用基座、保存多个 adapter。租约键至少包含基座摘要与 adapter 摘要。基础模型一旦变化，历史 adapter 也要重新判定是否可用。

若发布间隔约 30 秒，一组从主干开始到最后一个后缀完成的 p99 为 95 秒，按稳态估算需要约 `1+⌈95/30⌉=5` 个可访问版本才覆盖这种尾部。它是容量估计，不能保证每个任务都能完成。还要结合版本实际驻留空间、租约计数和超时策略。

## 6. Advantage 聚合从回报表开始

### 6.1 一份数据拆成三层

| 对象 | 最小字段 | 谁使用 |
| --- | --- | --- |
| 事实轨迹 | root、prompt、完整 token、行为 logprob、决策跨度、终局与终止类型 | Verifier、审计、CRR 组均值 |
| 比较节点 | checkpoint、parent、k、返回值、版本证明、选择器、proposal、采样预算 | 聚合器计算局部优势 |
| 训练视图 | token、action ID、旧概率、最终优势、有效位置、样本权重、根组 ID | AReaL Actor 或 Tinker Datum |

比较键建议采用 `(run, prompt_group, root, node, policy_digest, verifier_revision)`，同一节点下再用 k 唯一区分兄弟。CRR 的主干均值按 prompt_group 聚合，不能分到每个 root 后单独计算。分支被调度到不同节点甚至不同机器都没有关系，只要在切分到数据并行 rank 之前完成关联。可在 CPU 侧只交换很小的结果记录，完整轨迹保存在本地或对象存储。

### 6.2 CRR 用替代分支覆盖某个实际动作

[CRR 式 (2)–(4)](https://arxiv.org/html/2609.33875v4) 使用事实轨迹更新。对第 i 条主干位置 t 定义

```text
Â_{i,t} = R_i − R̃_{i,t}    若 t ∈ I_i
        = R_i − R̄          若 t ∉ I_i
```

若主干回报为 `[1,0,1,0]`，第一步分别有替代回报 `[0,1,1,0]`，第二步未选中，则发往训练端的数据是

| 主干 | 第一步 | 第二步 |
| ---- | -----: | -----: |
| 0    |     +1 |   +0.5 |
| 1    |     −1 |   −0.5 |
| 2    |      0 |   +0.5 |
| 3    |      0 |   −0.5 |

这里的 0 必须覆盖原值。实现时判断 `node.status == DONE`，不能判断 `if delta`。替代首动作采用受约束提议分布，拒绝与原动作相同的完整调用。之后回到事实采样策略。若拒绝超过上限，应记录不可采样并按设定策略处理，不能给候选编一个失败回报。

排除原动作后，基线依赖被评估的动作。若提议与原策略同温且只执行排除条件，则固定状态上期望差为 `(Q_a-V)/(1-π(a| s))`。不同提议温度或事后选点时没有这个简单关系。因此监控中应区分 CRR 对比值与普通 `Q-V`，不要仅根据优势均值大小选择算法。

### 6.3 BPO 先在节点内部计算 LOO

[BPO 式 (3)–(5)](https://arxiv.org/pdf/2607.14171v1#page=5) 对同一状态使用 K 个同策略样本，允许重复动作。给定从该节点起算的 return-to-go `G_{t,k}`，

```text
L_{t,k} = (K G_{t,k} − Σ_{j=1}^K G_{t,j}) / (K − 1)
```

例如同一节点 `[1,0,1,0]` 对应 `[2/3,-2/3,2/3,-2/3]`。即使两个调用内容重复，它们仍然可能是两个独立采样事件，不能按文本去重。聚合器应分别检查 K、预期槽位集合、快照摘要、版本和回报有效性。零和是一个必要的数值校验，不足以证明兄弟来自相同状态。

首版实现 **BPO Local-only**。每个兄弟只贡献本次分叉动作，完整前缀作为上下文，后续仅用于获得终局。后续实验可采用以下明确的主干传播约定。

```text
B_u = L_{u,0} + λ B_{u+1}
B_{T+1} = 0
```

这里 k=0 代表主干，非分叉点 `L_{u,0}=0`。主干每个动作只写入一次 `B_u`，兄弟只保留各自的局部 `L_{u,k}`。若第 3、5 步主干局部优势为 `0.5`、`1`，取 `λ=0.95`，则第 5、4、3 步依次得到 `1,0.95,1.4025`。这是对共享前缀归属的一个明确实现选择。若将同一前缀复制到所有兄弟并平权叠加，单个节点传来的信号会因 `Σ_kL_{t,k}=0` 抵消。实验应把这个选择和论文的路径传播公式分开记录。

### 6.4 从原始 token 到两个后端的坐标

设 `tokens=[BOS,a,b,OBS,c,d]`，两个动作的原始区间为 `[1,3)`、`[4,6)`，优势分别为 +1、−1。工具返回 OBS 参与后续预测，不能被模型学习为生成目标。

| 坐标                     | 0   | 1   | 2   | 3   | 4   | 5    |
| ------------------------ | --- | --- | --- | --- | --- | ---- |
| 原始输入                 | BOS | a   | b   | OBS | c   | d    |
| AReaL 原始 turn_ids      | −1  | 0   | 0   | −1  | 1   | 1    |
| AReaL 原始 token_rewards | 0   | 1   | 1   | 0   | −1  | −1   |
| 预测目标                 | a   | b   | OBS | c   | d   | 无   |
| 对齐后动作 ID            | 0   | 0   | −1  | 1   | 1   | −1   |
| Tinker 的目标优势        | 1   | 1   | 0   | −1  | −1  | 不传 |

Tinker 构造 `model_input=tokens[:-1]`、`target_tokens=tokens[1:]`，原始动作区间整体减 1。AReaL 保留原始全长数据，由内部完成 next-token 对齐。两个后端复用同一份**原始跨度**，各自在最后一层转换。若把 Tinker 位置预先移给 AReaL，首个动作就会发生二次错位。

## 7. 路线 A · AReaL 训练，SGLang 采样

### 7.1 先明确目标函数

给定动作所包含的实际采样 token 集合 `I_t`，每个 token 的条件概率都以此前生成内容为条件。定义

```text
d_t = Σ_{j ∈ I_t} (log p_{θ,j} − log p_{behavior,j})
ρ_t = exp(d_t)
ℓ_t = −min(ρ_t A_t, clip(ρ_t, 0.8, 1.2) A_t)
```

反向传播时旧概率和优势都不参与求导。两个 token 的比率均为 1.10，动作联合比率为 1.21。如果 A 为正，动作超过上界，梯度应为 0。如果 A 为负，增大该动作概率正在恶化目标，保留 1.21 这条分支的梯度。对每个 token 各自 clip 或先平均 logprob 差再 exp 都实现了不同的目标。

OpenRL [内置 ppo_loss](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/src/training/losses.py#L417-L436) 先将逐元素 logprob 差限制在 ±20，再逐元素 exp 和 clip。若输入是普通 token 张量，就不会自动跨动作求和。对于已经聚合成动作的张量可以借用该函数，但须考虑 ±20 保护、KL 与 mask 的额外语义。附录选择显式计算联合比率，遇到溢出直接报错。

### 7.2 接入训练阶段

[RLTrainer](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/rl_trainer.py#L1166-L1224) 的关键顺序是可选重算 logprob、`actor.compute_advantages`、`actor.ppo_update`。用两个扩展点可以避免大范围修改 PPO Actor。

1. 收集端把每个有效动作的最终优势复制到该动作覆盖的原始 token 位置，写入 `token_rewards`。`rewards` 单独记录终局，`loss_mask` 只覆盖应训练的模型输出。`turn_ids` 对应动作，行内从 0 递增，无效位置用 −1。
2. [Advantage 管线](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/advantage.py#L463-L505) 将局部得分移到预测位置。启用 `token_rewards_as_adv`，再用 [process hook](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/advantage.py#L553-L575) 返回已经计算好的分支优势，避免加上第二份默认优势或再跑一次 GAE。
3. [命名损失入口](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss.py#L291-L309) 在调用前合并版本掩码。附录 C 中 `by_action` 将原始 turn_ids 左移一位，使用 scatter_add 得到动作 log-ratio，经 gather 写回逐 token 形状。只接受完整动作，发现版本筛选切掉部分 token 时拒绝，实际平台应在进入分布式步骤之前预检整组并统一决策。
4. 使用 `turn_mean`。每个动作的损失被复制了动作长度次，AReaL 的 `prepare_turn_weights` 使用长度倒数消掉重复。联合概率内部仍是求和。该版本 [树训练限制](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss.py#L384-L386) 只允许 token_mean，首版关闭树训练优化，逻辑上的分支树仍保留。

```yaml
actor:
  token_rewards_as_adv: true
  reward_norm: null
  adv_norm: null
  recompute_logprob: false
  use_decoupled_loss: false
  enable_tree_training: false
  kl_ctl: 0.0
  advantage:
    process_adv_shaping:
      implementation: branch_hooks.replace_adv
  losses:
    joint_action:
      implementation: branch_hooks.by_action
      reduction: turn_mean
      kwargs: { eps: 0.2 }
```

这是诊断配置片段。每个 worker 需要能导入附录 C 的模块。保持采样行为概率，先跑无 Critic、无 KL 的策略项。`mask_no_eos_with_zero` 可能在 hook 之前清零截断样本，故需区分任务明确结束、训练视图主动截短与模型真的超长。关闭内置 KL 后若要复现论文，需要加回独立的参考策略正则，不能假定替换掉原优势之后 KL 奖励还在。上面的 hook 也不重新定义 Critic 的 returns。

### 7.3 同样的损失怎样跨 GPU 归一化

若用全局动作平均，令 rank r 的有效动作损失和为 `S_r`，动作数 `n_r`，共有 D 个 rank。目标是 `Σ_r S_r/Σ_r n_r`。若底层 DDP 会平均梯度，自定义求和路径应在本地使用 `D S_r/Σ_r n_r`，不能各自除以 `n_r` 后直接平均。已有框架完成全局归约时不要重复乘 D。梯度累积的分母也要包含整个更新窗口。

若论文目标是每个根任务内求和、再对根平均，应改用全局根数作分母。另一种等权根目标是每个根内部也先平均，这时每个动作要乘 `1/n_root`。两者在动态 K 和丢弃部分节点时有明显差异。附录统一按有效动作平均，候选为 0 分仍计入分母。

## 8. 路线 B · 让 OpenRL 执行训练

### 8.1 用 SDK 的客户端自定义损失传递联合动作梯度

[Tinker TrainingClient](https://github.com/thinking-machines-lab/tinker/blob/6343d5309d7ef3f74d65b65c04cb06f8eda0b9bb/src/tinker/lib/public_interfaces/training_client.py#L489-L514) 的 `forward_backward_custom` 支持客户端 callable。沿 [实现](https://github.com/thinking-machines-lab/tinker/blob/6343d5309d7ef3f74d65b65c04cb06f8eda0b9bb/src/tinker/lib/public_interfaces/training_client.py#L645-L719) 追下去，SDK 对服务端返回的 logprob 建立本地可微张量，调用用户函数，执行 backward，然后以负梯度构造权重。OpenRL 的 [cross_entropy_loss](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/src/training/losses.py#L295-L296) 返回 `-w_j l_j`，其中 `l_j` 为目标 token 的 logprob。

令 `C(l)` 为整个动作联合裁剪后得到的损失，构造固定权重

```text
w_j = −stopgrad(∂C / ∂l_j)
L_proxy(θ) = −Σ_j w_j l_j(θ)
```

在同一个模型参数点，两者一阶梯度相同，因为

```text
∇_θ L_proxy = Σ_j (∂C / ∂l_j) ∇_θ l_j
            = ∇_θ C
```

这里的关键是**联合动作的依赖已经包含在每个位置的导数里**。因此即使服务端只做有权重的 CE，也能表达该参数点的一阶联合梯度。两次求值的模型参数、随机状态和 token 对齐必须一致。代理损失的数值不必等于真实 PPO Loss，不能用它替代训练日志中的真实目标。

```mermaid
sequenceDiagram
    participant B as 分支聚合器
    participant T as Tinker 客户端
    participant O as OpenRL Trainer
    participant P as 外部发布器
    B->>T: Datum 与动作跨度
    T->>O: Forward 获取 token logprob
    O-->>T: 固定参数点的 logprob
    T->>T: 联合比率与裁剪求导
    T->>O: 用负导数作 CE 权重
    O->>O: 重新前向并反传
    T->>O: OptimStep
    T->>O: 保存指定版本采样权重
    O-->>P: 返回权重引用
    P->>P: 导出并验证 SGLang 副本
```

附录 D 的 `pack` 构造真实 `types.Datum`，把 action_id、旧概率和优势留在客户端。[前向数据构造](https://github.com/thinking-machines-lab/tinker/blob/6343d5309d7ef3f74d65b65c04cb06f8eda0b9bb/src/tinker/lib/public_interfaces/training_client.py#L734-L766) 只把 target_tokens 和 weights 送到后端。SDK 的 [请求预留](https://github.com/thinking-machines-lab/tinker/blob/6343d5309d7ef3f74d65b65c04cb06f8eda0b9bb/src/tinker/lib/public_interfaces/training_client.py#L572-L584) 保持同一客户端中的顺序，但无法替另一个客户端保证模型没有被修改。每个训练模型只允许一个更新拥有者。

这条路线有四项成本和限制。

- 需要额外一次前向和 logprob 往返。只传生成位置的 logprob 并不等于无需前向计算。先用小模型测端到端开销，再考虑服务端原生融合。
- 若服务端过滤负权重、按权重和归一化、重放 dropout 或改变路由，等价性可能失效。必须比较梯度及一次实际更新后的参数差。本文验证到 SDK 客户端和 OpenRL 损失函数，未覆盖服务端批处理。
- 动作不能横跨被独立求损失的切片。重算梯度时保留原始数据顺序与有效 token，动作数据在微批切分前校验。
- 这条路径得到一阶梯度。若需要高阶导或同一份代理权重重复用于多个参数点，应重新计算。不能把它作为跨 PPO epoch 的固定标签。

### 8.2 从 OpenRL 的权重引用到 SGLang

[OpenRL 路径函数](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/src/server/api_server.py#L584-L602) 会产生 `tinker://模型ID/sampler_weights/名称`，同时包含面向本地目录的解析逻辑。[保存训练状态](https://github.com/openrl-dev/openrl/blob/2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d/src/server/api_server.py#L1535-L1554) 另有独立路径。Optimizer 恢复所需的训练状态、用于采样的权重和 Sandbox 现场是三类不同的持久化对象。

建议的导出协议如下。这里的操作需要平台自己实现。

1. 等待命名的 save_weights_for_sampler 完成，取得特定模型、特定步号的引用。禁止使用“目录中最新一份”解析历史租约。
2. 由了解服务端存储布局的导出器确认权重格式。针对 LoRA 核对基座、rank、模块名和配置。针对全量模型核对分片索引、精度和 tokenizer。不能把优化器分片或仅供内置采样器使用的增量直接交给外部进程。
3. 在 SGLang 可见的共享存储准备只读目录，写入摘要、逻辑版本和完成标志。若 SGLang 没有挂载该目录，必须先传输。这一步不能靠转换 URI 字符串解决。
4. 对摘流副本执行加载，固定 prompt 进行首 token、logprob 和版本探针验证。全部副本成功后才更新路由表。失败的版本不得替换最后一个已验证版本。
5. 回收旧权重时同时检查采样租约、仍可重试的分支与已提交张量的生命周期。回收训练使用的旧 logprob 与卸载推理权重是两个不同的时间点。

如果现有集群已打通 AReaL 分布式更新，路线 A 可以少做一次导出转换。若首要需求是多个训练应用共享一个自托管 API，路线 B 更值得投入。两者的验收基线应使用同一份冻结的训练视图。

## 9. 本地实验 · 让调度、版本与梯度一起工作

### 9.1 实验究竟跑了什么

附录 B 启动一个绑定到本机随机端口的 aiohttp 服务，接受形似 SGLang 的生成请求。它从不可变的版本表读取两个 Bernoulli 概率，每次产生两个 token。服务真实调用 SGLang 的 `compute_weight_version_spans` 和 `add_weight_versions_to_meta_info`，客户端检查返回区间、token 和 logprob。版本化 URL 与故障注入请求头是本地测试设施。真实 SGLang 的请求路径见第 5 节。

环境有两个决策。第一次生成两个 token 并将其写入隔离目录中的 patch 文件，第二次生成后缀。若文件内容为 `[1, 1]` 且后缀第一个 token 为 1，判为成功。两个位置的策略概率为 x 和 y，前后两次生成共享参数但使用独立随机流，因此当前策略精确成功概率为 `x^2y`，初始值为 `0.5^3=0.125`。该任务故意让第二个决策的最后一个 token 与回报无关，展示整个动作共用得分时的噪声。

训练策略是一个 `2×2` 的可学习 logits 张量，每次更新执行一次学习率 0.8 的 SGD。没有 GPU、预训练语言模型、KL 正则、PPO 多轮复用或真实 SWE 测试。每组采用自己的临时目录，分支通过复制同一初始目录恢复。它验证隔离写入和参数更新的数据流，不测试进程内存快照、分布式文件系统或 gVisor 性能。

| 实验参数 | CRR 简化版 | BPO Local-only |
| --- | --- | --- |
| 更新次数与每步组数 | 12 × 8 | 12 × 8 |
| 每组执行 | 4 条主干，各配一个排除原动作的替代 | 1 条主干与 3 个独立同策略兄弟 |
| 选点 | 预先指定第一步，提议与行为策略同温 | 预先指定第一步，允许采到相同行为 |
| 参与策略损失 | 主干第一步对比值及第二步组中心化值 | 四个样本各自的第一步 |
| 在途限制 | 最多 8 个活跃分支，最多提前一个批次 | 相同 |
| 故障注入 | 每 8 组污染一次 k=1 的后缀版本元数据 | 相同 |

流水线在更新 step 前启动下批采样，指定使用更新前版本，随后用 `asyncio.to_thread` 执行 CPU 梯度更新。首次组使用 v0 对 v0，第二批仍用 v0 对 v1，此后保持 lag=1。版本表保留全部历史权重以排除回收干扰。这个实现验证异步边界和版本选择，没有测量推理与反向传播实际重叠了多少时间。

### 9.2 两次运行得到相同的结果

| 实测指标                              |   CRR 简化版 | BPO Local-only |
| ------------------------------------- | -----------: | -------------: |
| 已训练组                              |           96 |             96 |
| 有效终局路径                          |          768 |            384 |
| HTTP 请求总数                         |        1,718 |            792 |
| 因首动作相同而重抽                    |          158 |              0 |
| 检出版本污染并重试                    |           12 |             12 |
| lag=0 / lag=1 的组                    |       8 / 88 |         8 / 88 |
| 训练动作数                            |          768 |            384 |
| 初始成功概率                          |       12.50% |         12.50% |
| 更新 12 次后的精确成功概率            | **45.9023%** |   **52.8012%** |
| CE 代理与直接求导的最大参数梯度绝对差 |            0 |              0 |

请求数可以独立复算。CRR 为 `768×2+12×2+158=1718`；BPO 为 `384×2+12×2=792`。故障发生在后缀，因此重跑整个分支需要两次请求。在该实验中 24 个故障回复的末尾版本都正确，检查单一 weight_version 会漏掉全部 24 个。注入改变的是版本标记，目的是验证入口能否阻止污染，未模拟错误模型对生成内容的影响。

**这些数字验证了控制流和学习方向，不能用于给 CRR 与 BPO 排名。** 两者计算量、有效动作集合、目标与梯度规模不同，第二步在 CRR 中有直接策略损失，在 BPO 实验中只通过参数共享获得改变。两次运行使用相同随机种子，不是独立的显著性检验。真实比较需要多个随机种子、固定 GPU 小时和相同留出任务。

### 9.3 单独验证损失，避免用通过率代替梯度检查

| 测试 | 实测结果 |
| --- | --- |
| 同一动作两个 token 比率各为 1.10，A=+1 | OpenRL 逐 token PPO 每个位置梯度 −0.275，联合动作 PPO 为 0 |
| 同样的比率，A=−1 | 逐 token 为 +0.275，联合动作为 +0.605 |
| AReaL 两行、长度 2、3、1 的动作，优势分别为 +1、−1、+0.5 | 损失 −0.13966666，三个动作内每位置的梯度分别为 0、+0.4436667、−0.1833333，人工删掉一个动作 token 后被拒绝 |
| Tinker 0.43.0 的客户端自定义损失 | 实际生成 CE 权重 `[0,0,0,-0.605,-0.605]`，OpenRL CE 对 logprob 求导与原目标一致 |

第一、二行是在两个等长动作组成的 batch 上比较，token 目标除以 4，动作目标除以 2。第三行直接引用 AReaL 的 [align_turn_ids 与 prepare_turn_weights](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/turn_utils.py#L49-L80)。第四行使用真实 SDK 的内部静态函数，服务端前向响应由测试构造。私有函数只用于固定版本测试，线上调用公开接口。

## 10. 如何从单机验证推进到真实集群

### 10.1 最小落地顺序

| 阶段 | 实施内容 | 检查通过的条件 |
| --- | --- | --- |
| 1 · 只采集 | 固定单版 SGLang、一个真实仓库、一处分叉，不更新模型 | 事实动作原样重放能复现文件与观察；改变子分支不影响父实例 |
| 2 · 只打分 | 同一节点同时保存事实、替代和允许重复的兄弟样本 | 人工按日志能复算 A；缺失、超时、真正测试失败分开 |
| 3 · 单卡更新 | 先用相同版本计算新旧概率，再与参考实现逐项比较 | 对齐后比率接近 1；改变一个动作时裁剪和梯度符合手算；观察位置无梯度 |
| 4 · 双版本 | 旧版慢分支仍在运行时发布新版，主动制造迟到和请求中断 | 不允许误路由，单个动作无法跨版拼接，迟到事件不重复计数 |
| 5 · 多卡 | 相同 batch 分成不同 rank 和微批，测试不同动作长度和空支持 rank | 有效动作分母、梯度与单卡基线在预先设定的数值容差内一致 |
| 6 · 故障恢复 | 分别在快照提交、组封账、反向后和优化器更新后中断 | 没有重复提交、重复梯度或跨版本重试；无法证明状态时回到已知 checkpoint |
| 7 · 成本比较 | 对照无分支、CRR、BPO 局部与传播版 | 相同验证器、模型、留出集，多种子，报告固定时间和固定设备成本下的结果 |

### 10.2 需要放到同一个看板的指标

- 调度记录根组年龄、节点还缺几个结果、活跃执行槽、排队时间 p50/p95/p99、每组后缀 token 数、因重试多花的 GPU 秒。
- 版本记录采样开始和结束版本、每次生成区间、lag 分布、未知版本率、混版拒绝率、因发布被终止的请求、租约阻塞卸载时长。
- 环境记录 checkpoint、fork、restore、首次可运行、运行测试分别耗时，存储脏字节以及 A/A 重放不一致率。
- 算法记录局部优势、组零和残差、CRR 重抽次数、全零节点比例、动作长度分桶的 log-ratio 与裁剪比例、每根梯度范数。
- 产品效果记录固定 GPU 小时的任务解决率、固定墙钟的 pass@1、每个有效分叉动作的设备成本，以及取消任务与完成任务的难度分布。

最先做的告警应围绕数据正确性。一个混版组被训练、同一个 batch 被更新两次、或者某个动作只剩下半段仍参与联合比率，都值得立刻停止该批次。吞吐和显存问题可以通过并发控制调整，错误的训练样本一旦进入参数更新就更难追溯。

### 10.3 最后的设计判断

Sandbox 提供的是“还能回到哪个现场”，版本管理提供的是“能否让同一个策略继续”，聚合器定义“要与谁比较”，Loss 决定“哪些参数因这个比较而更新”。四层必须共享可追溯的 group、node、版本与 token 边界。建议第一次上线先对一处工具调用做到从梯度位置反查原始回复、快照、替代回报和发布版本，再增加选点数量、树深和异步窗口。

---

## 复现实验前的准备

在空目录中保存下面各附录对应的 Python 文件。附录 A 只需 Python 3.11 或更高版本。B–D 从固定提交读取原始源码文件，不需要克隆整个仓库。这里用 HTTP 下载便于复现，本次实验通过仓库接口读取同一提交。临时 Python 环境只用于运行实验，不能拿这里的精简目录覆盖已安装的完整 SGLang。

```bash
python3 -m venv .venv
. .venv/bin/activate
python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
python -m pip install aiohttp msgspec pydantic-core tinker==0.43.0
mkdir -p sglang/srt/utils
RAW=https://raw.githubusercontent.com
ORL=2dc4b68f3d7e6875fdc1265d591019ec9ef9b79d
SGL=8ab5cee51a846b66bf58ab1b380265f729d095ae
ARL=8e1f26a1c94cec16552d9fd8cbcba776a99da1c2
curl -fsSL "$RAW/openrl-dev/openrl/$ORL/src/training/losses.py" -o losses.py
for file in weight_versions msgspec_utils
do
  curl -fsSL "$RAW/sgl-project/sglang/$SGL/python/sglang/srt/utils/$file.py" \
    -o "sglang/srt/utils/$file.py"
done
curl -fsSL "$RAW/areal-project/AReaL/$ARL/areal/trainer/ppo/turn_utils.py" -o turn_utils.py
python queue_lab.py
python lab.py
python branch_hooks.py
python bridge.py
```

本地版本为 Python 3.12.16、PyTorch 2.16.0+cpu、aiohttp 3.14.5、msgspec 0.23.0、pydantic-core 2.46.4、Tinker 0.43.0。代码中的 assert 是实验断言，生产的准入校验应使用不可被优化选项禁用的显式错误处理。示例关闭外部工具写入，未处理跨机认证、集群配额和多副本事务。

## 附录 A · queue_lab.py

运行死锁对照和单进程乱序提交实验。生产系统的 _Join_ 需要用第 4 节的持久化事务代替。

```python
import asyncio as aio

async def test(hold):
    sem = aio.Semaphore(8)
    barrier = aio.Barrier(8)
    async def leaf():
        async with sem:
            await aio.sleep(0)
            return 1
    async def parent():
        async with sem:
            await barrier.wait()
            if hold:
                return sum(await aio.gather(*(leaf() for _ in range(3))))
        return sum(await aio.gather(*(leaf() for _ in range(3))))
    jobs = aio.gather(*(parent() for _ in range(8)))
    try:
        return sum(await aio.wait_for(jobs,timeout=.5))
    except TimeoutError:
        return "timeout"

class Join:
    def __init__(self):
        self.epochs = [0,1,0,0]
        self.rows = {}
        self.closed = False
    def put(self,k,epoch,v,y):
        if self.closed or k not in range(4) or self.epochs[k]!=epoch or v!=7:
            return "reject"
        if k in self.rows:
            if self.rows[k]!=y: raise ValueError("conflict")
            return "duplicate"
        self.rows[k]=y
        if len(self.rows)<4: return "wait"
        self.closed=True
        ys=[self.rows[i] for i in range(4)]
        return [(4*y-sum(ys))/3 for y in ys]

if __name__=="__main__":
    print(aio.run(test(True)),aio.run(test(False)))
    j=Join()
    for x in [(2,0,7,1),(2,0,7,1),(1,0,7,1),(0,0,8,1),
              (3,0,7,0),(1,1,7,0),(0,0,7,1),(0,0,7,1)]:
        print(j.put(*x))
```

## 附录 B · lab.py

这是主要实验。版本 URL、故障注入头与双 token 模型只存在于测试中。目录复制是本地文件快照近似，所有主干和兄弟都从同一个决策前状态出发。CRR 的事实轨迹与替代分支独立采样后续，BPO 的第一个样本扮演主干。真实工具链按第 3 节和第 5 节替换。

```python
import asyncio as aio, random, math, tempfile, shutil
from pathlib import Path
from collections import Counter
import torch
from aiohttp import web, ClientSession, ClientTimeout
from losses import cross_entropy_loss, ppo_loss
from sglang.srt.utils.weight_versions import (
    WeightVersionEvent, compute_weight_version_spans,
    add_weight_versions_to_meta_info)

torch.set_num_threads(1)

def validate(reply, version):
    ids, m = reply["output_ids"], reply["meta_info"]
    pairs = m["output_token_logprobs"]
    if not ids or len(ids)!=len(pairs) or m["weight_version"]!=version:
        raise ValueError("invalid generation")
    pos = 0
    for span in m.get("weight_versions", []):
        if span["version"]!=version or span["start"]!=pos or span["end"]<=pos:
            raise ValueError("mixed or incomplete")
        pos = span["end"]
    if pos!=len(ids) or any(s["version"]!=version
                            for s in m.get("prefill_weight_versions", [])):
        raise ValueError("missing coverage or stale prefill")
    if any(t!=p[1] or not math.isfinite(p[0]) for t,p in zip(ids,pairs)):
        raise ValueError("misaligned logprob")
    return ids, [p[0] for p in pairs]

def action_loss(lp, old, adv):
    ratio = (lp.float()-old.detach().float()).sum(-1).exp()
    assert torch.isfinite(ratio).all()
    return -torch.minimum(ratio*adv,ratio.clamp(.8,1.2)*adv).mean()

def logits_lp(w, ids):
    return w.log_softmax(-1).expand(len(ids),-1,-1).gather(
        2,ids.unsqueeze(-1)).squeeze(-1)

def update(w, rows):
    ids, old, a = map(torch.tensor, zip(*rows))
    leaf = logits_lp(w,ids).detach().requires_grad_()
    loss = action_loss(leaf,old,a)
    grad, = torch.autograd.grad(loss,leaf)
    surrogate = cross_entropy_loss(logits_lp(w,ids),-grad).sum()
    vjp, = torch.autograd.grad(surrogate,w)
    ref, = torch.autograd.grad(action_loss(logits_lp(w,ids),old,a),w)
    torch.testing.assert_close(vjp,ref,atol=1e-6,rtol=1e-6)
    with torch.no_grad():
        w.sub_(.8*vjp)
    return (vjp-ref).abs().max().item()

def probe():
    old = torch.full((2,2),-2.)
    lp = (old+math.log(1.1)).requires_grad_()
    a = torch.tensor([1.,-1.])
    tok = ppo_loss(lp,torch.ones_like(lp),old,a[:,None],
                   {"clip_range":.2,"kl_coeff":0.}).mean()
    print("token",torch.autograd.grad(tok,lp)[0])
    print("action",torch.autograd.grad(action_loss(lp,old,a),lp)[0])

async def run(method,port,models,stats):
    w = torch.zeros(2,2,requires_grad=True)
    slots = aio.Semaphore(8)
    def publish(v):
        models[str(v)] = w.detach().softmax(-1)[:,1].tolist()
    publish(0)
    async with ClientSession(timeout=ClientTimeout(total=10)) as client:
        async def gen(v,seed,inject=False):
            body = dict(input_ids=[7],return_logprob=True,stream=False,
                        sampling_params=dict(temperature=1.,top_p=1.,
                                             max_new_tokens=2,sampling_seed=seed))
            url = f"http://127.0.0.1:{port}/{v}/generate"
            async with client.post(url,json=body,headers={
                    "X-Lab-Inject":str(int(inject))}) as r:
                r.raise_for_status()
                reply = await r.json()
            stats["http"]+=1
            return validate(reply,str(v))

        async def branch(v,g,k,root,excluded=None):
            async with slots:
                for attempt in range(2):
                    dst = root/f"{k}-{attempt}"
                    shutil.copytree(root/"snap",dst)
                    seed = 100000*g+1000*k
                    try:
                        for j in range(128):
                            act,lp = await gen(v,seed+j)
                            if act!=excluded:
                                break
                            stats["reject"]+=1
                        else:
                            raise RuntimeError("proposal exhausted")
                        (dst/"patch").write_text(str(act))
                        tail,tlp = await gen(v,seed+500,
                            k==1 and g%8==0 and attempt==0)
                        ok = (dst/"patch").read_text()=="[1, 1]"
                        y = float(ok and tail[0]==1)
                        stats["paths"]+=1
                        return k,act,lp,tail,tlp,y
                    except ValueError:
                        stats["retry"]+=1
                        if attempt: raise
                    finally:
                        shutil.rmtree(dst)

        async def group(v,g):
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                (root/"snap").mkdir()
                (root/"snap"/"patch").write_text("base")
                async def fan(keys,exclude=None):
                    async with aio.TaskGroup() as tg:
                        jobs = [tg.create_task(branch(v,g,k,root,
                            None if exclude is None else exclude[k%4][1]))
                            for k in keys]
                    data = [j.result() for j in jobs]
                    assert [r[0] for r in data]==list(keys)
                    return data
                if method=="CRR":
                    main = await fan(range(4))
                    alt = await fan(range(4,8),main)
                    avg = sum(r[-1] for r in main)/4
                    rows = []
                    for i,act,lp,t,tlp,y in main:
                        rows.extend([(act,lp,y-alt[i][-1]),(t,tlp,y-avg)])
                else:
                    main = await fan(range(4))
                    total = sum(r[-1] for r in main)
                    rows = [(a,l,(4*y-total)/3) for _,a,l,_,_,y in main]
                    assert abs(sum(r[-1] for r in rows))<1e-6
                assert (root/"snap"/"patch").read_text()=="base"
                return v,rows

        async def collect(v,step):
            async with aio.TaskGroup() as tg:
                jobs = [tg.create_task(group(v,step*8+i)) for i in range(8)]
            return [j.result() for j in jobs]
        pending = aio.create_task(collect(0,0))
        worst = 0
        for step in range(12):
            groups = await pending
            if step<11:
                pending = aio.create_task(collect(step,step+1))
                await aio.sleep(0)
            rows = []
            for v,batch in groups:
                assert 0<=step-v<=1
                stats[f"lag{step-v}"]+=1
                rows.extend(batch)
            stats["actions"]+=len(rows)
            worst = max(worst, await aio.to_thread(update,w,rows))
            publish(step+1)
        x,y = models["12"]
        print(method,dict(stats), "pass",round(x*x*y,6),"maxerr",worst)

async def main():
    probe()
    models = {}
    async def generate(req):
        v = req.match_info["v"]
        b = await req.json()
        rng = random.Random(b["sampling_params"]["sampling_seed"])
        await aio.sleep(rng.random()*.001)
        probs = models[v]
        ids = [int(rng.random()<p) for p in probs]
        meta = {"output_token_logprobs":[[math.log(p if t else 1-p),t,None]
                                          for p,t in zip(probs,ids)]}
        events = ([WeightVersionEvent("wrong",1)]
                  if req.headers.get("X-Lab-Inject")=="1" else [])
        spans = compute_weight_version_spans(events,v,2)
        add_weight_versions_to_meta_info(meta,spans,2)
        return web.json_response({"output_ids":ids,"meta_info":meta})
    app = web.Application()
    app.router.add_post("/{v}/generate",generate)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner,"127.0.0.1",0)
    await site.start()
    try:
        for method in ["CRR","BPO"]:
            models.clear()
            await run(method,runner.addresses[0][1],models,Counter())
    finally:
        await runner.cleanup()

if __name__=="__main__":
    aio.run(main())
```

## 附录 C · branch_hooks.py

模块中的两个函数对应第 7 节的配置。测试部分直接调用 AReaL 原始 turn 工具函数。约定单行 ID 非负部分单调不减且小于行长，同一动作内 A 恒定。仅支持未打包的二维张量。对 packed 序列必须另外处理序列边界和全局 segment ID。

```python
import torch

def replace_adv(x):
    if not x.token_rewards_as_adv or x.token_local_rewards is None:
        raise ValueError("branch advantage missing")
    return x.token_local_rewards.detach().masked_fill(~x.loss_mask.bool(),0)

def by_action(*,outputs,batch,mask,eps=.2):
    new = outputs["logprobs"].float()
    old = batch["logprobs"].detach().float()
    a = batch["advantages"].detach().float()
    ids = batch["turn_ids"].long().roll(-1,-1)
    ids[..., -1] = -1
    valid = mask.bool()
    if new.ndim!=2 or not (ids.shape==new.shape==old.shape==a.shape==valid.shape):
        raise ValueError("requires padded B,T")
    if not torch.equal(ids>=0,valid):
        raise ValueError("partial action or stale mask")
    index = ids.clamp_min(0)
    diff = (new-old).masked_fill(~valid,0)
    joint = torch.zeros_like(diff).scatter_add(1,index,diff)
    r = joint.exp().gather(1,index)
    if not torch.isfinite(r).all():
        raise FloatingPointError("action ratio overflow")
    return (-torch.minimum(r*a,r.clamp(1-eps,1+eps)*a)).masked_fill(~valid,0)

if __name__=="__main__":
    from turn_utils import align_turn_ids, prepare_turn_weights
    from types import SimpleNamespace
    raw = torch.tensor([[-1,0,0,-1,1,1,1],[-1,0,-1,-1,-1,-1,-1]])
    ids = align_turn_ids(raw)
    m = ids>=0
    wt,starts = prepare_turn_weights(m,ids)
    a = torch.tensor([[1.,1.,0.,-1.,-1.,-1.,0.],[.5,0.,0.,0.,0.,0.,0.]])
    a = replace_adv(SimpleNamespace(token_rewards_as_adv=True,
                    token_local_rewards=a,loss_mask=m))
    old = torch.full_like(a,-2)
    new = (old + torch.log(torch.tensor(1.1))).requires_grad_()
    data = dict(turn_ids=raw,logprobs=old,advantages=a)
    def f(mask):
        return by_action(outputs={"logprobs":new},batch=data,mask=mask)
    actual = (f(m)*wt).sum()/starts.sum()
    d = new-old
    expected = (-1.2+d[0,3:6].sum().exp()-.5*d[1,0].exp())/3
    torch.testing.assert_close(actual,expected)
    grad, = torch.autograd.grad(actual,new)
    torch.testing.assert_close(grad,torch.autograd.grad(expected,new)[0])
    print(actual.item(),grad)
    m[0,0]=False
    try: f(m)
    except ValueError: print("partial rejected")
    else: raise AssertionError()
```

## 附录 D · bridge.py

`submit` 是真实服务接入示意，需要已初始化且拥有独占写入权的 TrainingClient。执行脚本默认只做离线 SDK 梯度测试，不向训练集群发送请求。每条 Datum 至少包含一个有效动作，每个调用作为独立的优化批次。多次累计前需重新核对全局归一化。

```python
import math, torch, tinker
from tinker import types
from types import SimpleNamespace
from losses import cross_entropy_loss

def pack(tokens, old, spans):
    # spans: [start,end) in original token coordinates
    assert len(tokens)==len(old)
    ids = [-1]*(len(tokens)-1)
    adv = [0.]*(len(tokens)-1)
    end = 1
    for k,(lo,hi,a) in enumerate(spans):
        assert end<=lo<hi<=len(tokens)
        ids[lo-1:hi-1]=[k]*(hi-lo)
        adv[lo-1:hi-1]=[float(a)]*(hi-lo)
        end=hi
    return types.Datum(model_input=types.ModelInput.from_ints(tokens[:-1]),
        loss_fn_inputs={"target_tokens":tokens[1:],"weights":[1.]*(len(tokens)-1),
                        "logprobs":old[1:],"advantages":adv,
                        "action_id":torch.tensor(ids,dtype=torch.int64)})

def objective(data, logps):
    terms=[]
    for d,new in zip(data,logps,strict=True):
        f=d.loss_fn_inputs
        index=torch.tensor(f["action_id"].data)
        old=torch.tensor(f["logprobs"].data)
        adv=torch.tensor(f["advantages"].data)
        assert index.shape==new.shape==old.shape==adv.shape
        for k in index[index>=0].unique():
            where=index==k
            a=adv[where][0]
            assert (adv[where]==a).all()
            r=(new[where].float()-old[where]).sum().exp()
            if not r.isfinite(): raise FloatingPointError()
            terms.append(-torch.minimum(r*a,r.clamp(.8,1.2)*a))
    if not terms: raise ValueError("empty")
    return torch.stack(terms).mean(), {"actions":float(len(terms))}

async def submit(client, batch, name):
    fb=await client.forward_backward_custom(batch,objective)
    step=await client.optim_step(types.AdamParams(learning_rate=2e-6))
    snapshot=await client.save_weights_for_sampler(name)
    return fb,step,snapshot.path

if __name__=="__main__":
    d=pack([7,3,4,9,2,1], [0.,-2.,-2.,0.,-2.,-2.], [(1,3,1),(4,6,-1)])
    lp=torch.full((5,),-2.+math.log(1.1),requires_grad=True)
    result=SimpleNamespace(loss_fn_outputs=[
        {"logprobs":types.TensorData.from_torch(lp.detach())}])
    out=tinker.TrainingClient._compute_custom_loss([d],objective,result)
    w=torch.tensor(out.data[0].loss_fn_inputs["weights"].data)
    ce=cross_entropy_loss(lp,w).sum()
    g,=torch.autograd.grad(ce,lp)
    ref,=torch.autograd.grad(objective([d],[lp])[0],lp)
    torch.testing.assert_close(g,ref)
    print(w,g)
```
