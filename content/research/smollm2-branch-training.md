---
title: 从沙箱分支到参数更新，如何用 SmolLM2 验证异步 CRR 和 BPO？
description: 用代码修复任务追踪两个生成 token 如何影响 576 个权重，复核动作概率、梯度与模型重载，并说明接入 AReaL 和 SGLang 时还要验证什么。
lang: zh-CN
archiveDate: '2026-12-20'
publishedAt: '2026-12-21'
sources:
  - label: HuggingFaceTB/SmolLM2-135M
    url: https://huggingface.co/HuggingFaceTB/SmolLM2-135M/tree/93efa2f097d58c2a74874c7e644dbc9b0cee75a2
    revision: 93efa2f097d58c2a74874c7e644dbc9b0cee75a2
  - label: areal-project/AReaL
    url: https://github.com/areal-project/AReaL/tree/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2
    revision: 8e1f26a1c94cec16552d9fd8cbcba776a99da1c2
  - label: sgl-project/sglang
    url: https://github.com/sgl-project/sglang/tree/8ab5cee51a846b66bf58ab1b380265f729d095ae
    revision: 8ab5cee51a846b66bf58ab1b380265f729d095ae
---

> 一次真实的参数更新应该经得起反查。模型生成了哪两个 token？它们写出了哪段代码？另一个分支的测试结果是什么？这次比较给了模型多大的梯度？把更新后的权重交给另一个推理进程，它还会给出相同的动作概率吗？

| 研究信息 | 内容 |
| --- | --- |
| 整理日期 | 2026-12-20 · Research |
| 模型 | [HuggingFaceTB/SmolLM2-135M](https://huggingface.co/HuggingFaceTB/SmolLM2-135M/tree/93efa2f097d58c2a74874c7e644dbc9b0cee75a2) 预训练基座，实际 134,515,008 个参数，更新最后一层 RMSNorm 的 576 个权重 |
| 框架版本 | [AReaL 8e1f26a1](https://github.com/areal-project/AReaL/tree/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2) · [SGLang 8ab5cee5](https://github.com/sgl-project/sglang/tree/8ab5cee51a846b66bf58ab1b380265f729d095ae) |
| 已实测 | CPU 完整模型前向、临时目录分叉、Python 子进程测试、异步采样与 SGD、独立梯度检查、权重保存和新模型重载。三种子主实验合计 1,800 条终局路径 |
| 源码验证 | AReaL 原始 turn 工具函数和 Workflow 基类、提取执行的轨迹格式检查与修改后的 FSDP 概率方法、SGLang 原始版本区间函数。三文件补丁通过应用和语法检查 |
| 未覆盖 | 没有 GPU。未启动完整 AReaL Trainer、SGLang 推理进程或生产 Sandbox 集群。HTTP 桥接、分布式发布、真实服务热更新列为待验收路径 |
| 如何使用 | 先看 1–3 理解实验，4–6 对照源码移植，7–8 核对结果，9 一次提取代码。所有自定义脚本、补丁和下载命令都在本文内 |

## 1. 从上一次实验继续往前走

[上一篇](../async-branch-rollouts/)用一个可学习的小概率表验证了异步调度和 PPO 梯度。换成预训练模型之后，最容易出错的是两件事情。

第一，训练端是否真的重新计算了**采样时那个分布**的概率？第二，分叉之后重复出现的同一段上下文，究竟应该被反传几次？这两个错误都可能让 loss 下降，甚至让少量任务的通过率上升。

本次把自由生成缩小为一个可以穷举的工具协议。策略仍来自 30 层 SmolLM2 的真实输出。约束动作空间之后，所有可能终局只有 8 个，可以精确求成功概率，也可以独立核对每一次更新。

### 1.1 三层实验边界

| 层次 | 用了什么 | 能证明什么 |
| --- | --- | --- |
| 本地闭环 | Transformers + PyTorch、真实预训练权重、异步 Sandbox、AReaL 的动作对齐与加权工具 | 验证奖励能到达预期参数，能保存、重载，能消费旧一版采样 |
| 源码移植测试 | AReaL 三处文件的 unified diff、Workflow、Loss 插件、SGLang 版本检查 | 验证补丁可应用、关键函数的数学结果和数据形状 |
| 实际部署路径 | AReaL FSDP + SGLang 服务 + 独立 Sandbox 控制面 | 已提供接线代码与验收方法。需在目标版本上跑真实 RPC、排队、热更新和多卡同步 |

**如果目标是尽快定位错误，先把 CPU 的一批样本当作参考答案。** 在相同权重、相同 token、相同优势下，先比较每个预测位置的 logprob，再比较损失、576 维梯度和 SGD 后参数。最后才比较多步训练分数。

### 1.2 整个闭环

```mermaid
flowchart TD
    M["SmolLM2 权重 v"] --> P["计算 7 个决策前缀的概率"]
    P --> S["冻结 v 版行为概率"]
    S --> C["分支调度器"]
    C --> A["复制初始目录并写入 f"]
    A --> B["保存修改后的工作目录"]
    B --> D["复制目录并写入 g"]
    D --> E["独立 Python 验证进程"]
    E --> F["CRR 或 BPO 组内归因"]
    F --> G["原始 token 与动作掩码"]
    G --> H["当前模型重算联合概率"]
    H --> I["PPO 裁剪和梯度核对"]
    I --> J["SGD 与版本发布"]
    J --> M
    S --> H
```

这里的七行表由模型在每个版本重新前向得到。采样只读这份快照。更新时另做带梯度的模型前向。表本身没有可训练参数，也不会覆盖模型的判断。

## 2. 让一个真实小模型修两个函数

### 2.1 为什么只开放三个生成位置

给定任务 `f(x) = (x <= 0)`、`g(x) = x + 1`。模型在下列上下文中作两次工具决策。A 和 B 都带前导空格，当前 tokenizer 的 ID 分别是 330、389。

| 动作           | 生成位置      | 解释                           |
| -------------- | ------------- | ------------------------------ |
| 第一次，修改 f | 第 1 个 token | A 选择大于方向，B 选择小于方向 |
| 同一次修改     | 第 2 个 token | A 表示严格比较，B 加入等号     |
| 第二次，修改 g | 第 3 个 token | A 选择加一，B 选择减一         |

`A A` 写入 `>`，`A B` 写入 `>=`，`B A` 写入 `<`，`B B` 写入 `<=`。工具观察为换行后的 `Patch saved. Sign:`。模型还看得到第一步的两个 token。正确路径是 **B B → A**。

这个映射是宿主程序规定的，提示词没有把整套映射显式教给模型。它考验的是在固定任务上能否通过环境反馈提高目标动作概率。它不能证明模型获得了通用 Python 修复能力。选择封闭协议还有一个好处，模型只能选择模板，执行进程不接收任意模型代码。

### 2.2 为什么 7 次条件分布就覆盖了 8 条路径

| 表行       | 已生成上下文                    | 下一次选择   |
| ---------- | ------------------------------- | ------------ |
| 0          | 原始 prompt                     | 方向         |
| 1、2       | prompt 后分别接 A 或 B          | 是否包含等号 |
| 3、4、5、6 | 原始 prompt、两位补丁、工具观察 | 加一还是减一 |

二叉决策树三层，共 `1+2+4=7` 个非叶节点和 `2^3=8` 个叶子。`dist()` 将七个前缀左填充为同一批，送入模型，只取最后位置的两个候选 logits。记模型原始 logits 为 `z`，采样温度为 T。

```text
log π_T(i | h) = z_i / T − log Σ_{j ∈ {330,389}} exp(z_j / T)
```

因此精确成功概率为

```text
P_pass = exp(L[0,1] + L[2,1] + L[6,0])
```

其中 L 是上述 7×2 条件 logprob 表，列 0、1 分别对应 A、B。分数来自模型定义的分布，无需从几十个有噪声的样本反推。实际训练仍然执行了每一条采样路径和子进程测试。脚本把程序验收和解析真值做一致性断言，PPO 使用程序返回的结果。

**一个特别重要的边界。** 如果 SGLang 在全词表给出 `l_A,l_B`，温度为 1 且未经过 top-p 等截断，那么共同的全词表归一化常数会在第二次 log-softmax 时消去，可以计算 `log_softmax([l_A,l_B]/2.5)`。直接沿用全词表的单个 logprob 会改变优化目标。这个差异发生在 PPO Loss 之前，仅替换 Loss 插件修不了。

### 2.3 训练哪些参数

模型的最后一层 RMSNorm 将隐藏状态归一化后乘以逐通道权重 `γ`。冻结所有其他参数，只解冻 `model.model.norm.weight`。它在原始模型中就存在，长度为 576，约占全部参数的 0.000428%。

```text
h′ = γ ⊙ h / √(mean(h²) + ε)
z = W_lm h′
```

更新某个通道会影响多个前缀、多个候选 token。这个设置让 CPU 实验保留预训练模型的参数共享，又可以用完整的 576 维向量逐元素比较。将模型置为 eval 消除 dropout 等训练噪声，`requires_grad_(True)` 仍允许求导。优化器直接接收该权重，采用 FP32、SGD、无动量、零权重衰减。本文学习率只适用于这个极小的可训练子集。

### 2.4 自研 Sandbox 的最小实现

`Box` 是一个本地参考实现，控制流对应 checkpoint、fork、execute、verify、destroy。

1. `base/` 保存原始 `fix.py` 和固定 `check.py`。初始化后主进程只读。
2. `patch(k,a,b)` 将 base 复制成 `cp{k}/`，按白名单写入 f。这个目录也是第二个决策之前的快照。
3. `finish(p,k,c)` 将 p 复制到 `run{k}/`，写入 g。对同一份 cp0 可以做多次独立追加，互不影响。
4. 新建 `python -I -S -B check.py` 子进程，检查 −2、0、3 三个输入。退出 0 为成功，10 为合法的测试失败，其他退出码与超时均为基础设施错误。
5. 所有子任务结束后检查 base 没被覆盖，cp0 没被追加 g。临时目录退出时释放。取消任务时也回收子进程。

这里用 `runpy.run_path("fix.py")` 加载文件。实测中直接 `from fix import f,g` 会在 Python 隔离模式下因脚本目录未进入导入路径而失败。若把非零退出码全部标为 0 分，整个训练会悄悄变成全失败。

目录复制与 `-I` 都不提供不可信代码的安全边界。真实平台要把执行换成自研隔离运行时。需要额外保存的状态包括完整输入 token、工具观察、共享文件版本、进程或解释器状态、剩余预算、验证器版本、策略版本。对于已经用 Agent Substrate 管理的环境，可沿用历史快照创建独立实例的路径，保留这里的分支 ID 与验收约定。

## 3. 两种算法如何进入异步调度器

### 3.1 CRR 的一组任务

参考 [Counterfactual Rollout Replay §4](https://arxiv.org/html/2609.33875v4)。一次组内生成 4 条事实轨迹。每条轨迹都在第一次动作前恢复，重新采样两个 token，拒绝与原动作完全相同的组合。第二步独立重新采样。每组 8 次终局测试，只有 4 条事实轨迹参与训练。

```text
A_i^patch = R_i − R̃_i
A_i^sign = R_i − (Σ_{j=1}^4 R_j) / 4
```

若四条事实回报为 `[1,0,0,0]`，第一条替代也成功，则第一条 patch 的优势恰好是 0，sign 的优势是 0.75。0 是有效值，不能触发默认优势回填。这里的对比值直接用作策略优势，无须再把它作为即时奖励重复累加。

简化之处是固定选择第一步，替代提议与事实策略同温。原论文有熵和工具类型选择器、单独的提议温度。排除原动作会使基线依赖事实动作，所以此差值不应被解释成无偏的普通 `Q-V`。

### 3.2 BPO 的一组任务

参考 [Branching Policy Optimization §4](https://arxiv.org/pdf/2607.14171v1#page=5)。在两个决策点都分叉，每个节点 K=4，主干记为 k=0。第一组从 base 出发。第二组恢复主干写完 f 后的 cp0。主干终局同时属于两个节点，实际终局数 `1+2(4-1)=7`。

```mermaid
flowchart TD
    S["base · 第一动作前"] --> A["主干写 f"]
    S --> B["三个独立补丁及后缀"]
    A --> C["cp0 · 第二动作前"]
    C --> D["主干写 g 并验收"]
    C --> E["三个独立符号选择"]
    D --> F["第一节点的四个回报"]
    B --> F
    D --> G["第二节点的四个回报"]
    E --> G
    F --> H["四个 patch 优势"]
    G --> I["四个 sign 优势"]
```

同节点兄弟独立采样，允许碰巧相同。采用 leave-one-out 公式

```text
L_k = (4R_k − Σ_j R_j) / 3
```

| 训练行             | 行数 | 第一步     | 第二步         |
| ------------------ | ---: | ---------- | -------------- |
| 主干               |    1 | 根节点 LOO | cp0 节点 LOO   |
| 从 base 新出的兄弟 |    3 | 根节点 LOO | 只用于获得回报 |
| 从 cp0 新出的兄弟  |    3 | 只作上下文 | cp0 节点 LOO   |

这是 **BPO Local-only**，没有额外的前缀传播。主干只保留一行，不能将第一步的 credit 复制给第二节点的全部兄弟。每个节点都核对 LOO 零和。分支身份由任务槽位决定，不能用调用内容去重。

### 3.3 一批到底训练多少个动作

每批有 4 个内部组。CRR 每批执行 32 条路径，向训练端提交 16 行。BPO 每批执行 28 条路径，提交 28 行。两者都有 16 个两 token 的 patch 和 16 个单 token 的 sign，共 32 个有效动作、48 个训练 token。每一行的完整长度为 38。**对齐动作数不会自动对齐推理成本。** CRR 的拒绝采样还需要多次尝试首动作，在本地通过只读表抽样节省了实际解码成本。

### 3.4 如何维持一版滞后

```mermaid
sequenceDiagram
    participant P as 策略快照
    participant W as 分支执行器
    participant L as Learner
    P->>W: 用 v0 采 batch 0
    W-->>L: 第 0 批完成
    par 旧策略继续采样
        P->>W: 用 v0 采 batch 1
    and 参数更新
        L->>L: 用 batch 0 更新至 v1
    end
    W-->>L: 第 1 批携带 v0 梯度分母
    L->>P: 发布 v1
    par 采下一批
        P->>W: 用 v1 采 batch 2
    and 消费上一批
        L->>L: 用 v1 重算 batch 1 并更新至 v2
    end
```

实际代码在当前更新前用 `create_task` 派发下一批，用 `asyncio.to_thread` 运行模型更新，事件循环可以继续调度验证子进程。每批至多 8 个活跃执行槽，等待兄弟时父任务不占槽。第 0、1、2、…、9 次更新消费采样版本 0、0、1、…、8。每个独立训练有 1 批 lag=0，9 批 lag=1。试验验证了控制流与版本关系，未测量 GPU 流水线吞吐加速比。

`old` 是已经 detach 的不可变快照。每次调用只使用自己的版本表和确定的随机流。训练线程中的参数变化不能改变已派发任务的后缀概率。这个技巧要求所有前缀可枚举。真实长链 Agent 不能预计算整棵树，应使用按版本保留的副本、版本化 LoRA 或排空后再换权。

lag=1 仍有分布偏差。联合概率比只修正当前动作，无法把历史状态访问分布与整条旧后缀完全改成新策略。上线前应另跑 lag=0 的同步对照。

## 4. 具体需要修改哪些 AReaL 和 SGLang 源码

### 4.1 最小修改清单

以下行号对应固定提交、应用补丁之前的位置。附录的 `port.diff` 可直接交给 git apply。补丁只覆盖这一个受约束的小模型实验。

| 源码位置 | 改动或复用 | 为什么 |
| --- | --- | --- |
| [areal/engine/fsdp_engine.py 1305–1322](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/engine/fsdp_engine.py#L1305-L1322) | **改**。模型构建后、包装前冻结，只开放末层 norm | 与 CPU 可训练参数集合相同 |
| [同文件 2357–2386](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/engine/fsdp_engine.py#L2357-L2386) | **改**。在全词表 gather 前，按 330、389 计算条件概率及熵 | 普通 token 概率归一化集合不一致，导致初始化比率异常 |
| [areal/engine/sglang_remote.py 382–394](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/engine/sglang_remote.py#L382-L394) | **改**。disk 全量更新带上非空 `meta.version` | 让远端生成元数据可以与 Trainer 的版本关联 |
| [areal/infra/remote_inf_engine.py 1328–1504](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/infra/remote_inf_engine.py#L1328-L1504) | **改**。有路由租约和直接 HTTP 两条路径都检查原始响应 | 避免只看请求时的版本，拒绝跨版本续写 |
| [areal/api/io_struct.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/api/io_struct.py#L35-L59) | 复用 `ModelRequest.metadata`，普通生成时用 `branch_version` 标明预期版本 | 无需全局改变请求序列化格式 |
| [areal/workflow/rlvr.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/workflow/rlvr.py#L144-L192) | 参考原有结果结构，新增本文 `branch_workflow.py` | 每次 arun_episode 直接收齐内部分支并构造张量 |
| [areal/infra/workflow_executor.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/infra/workflow_executor.py#L1466-L1481) | 保留原有逻辑组与行数校验 | 不把 28 行当成 28 个独立 prompt |
| [areal/trainer/ppo/advantage.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/advantage.py#L463-L505) | 通过配置绑定 `replace_adv` | 直接消费分支优势，避免第二份默认优势 |
| [areal/trainer/ppo/loss.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss.py#L291-L310) | 通过命名损失绑定 `by_action` | 把 clip 的对象从 token 改为完整动作 |
| [areal/trainer/rl_trainer.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/rl_trainer.py#L1197-L1224) | 沿用 compute_advantages → ppo_update | 不需要重新实现训练器 |
| [SGLang HTTP 服务](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/entrypoints/http_server.py#L1387-L1412) | 复用更新接口与原生 /generate | 这个特例不改 SGLang Server 源码 |

补丁包含两条可分别使用的路径。**七前缀实验**通过 `sg_bridge.read_table` 直接发原生 HTTP 请求，在这个函数中校验版本。**后续开放式工具任务**改回 `engine.agenerate` 时，才会经过 `remote_inf_engine.py` 中新增的检查。后者不负责把普通生成自动限制为 A/B 动作。不要指望贴上三文件补丁就能得到完整分支调度系统。

### 4.2 从一次 episode 到一次 optimizer step

1. [示例入口](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/examples/math/gsm8k_rl.py) 通过 PPOTrainer.train 指定工作流。[训练循环](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/rl_trainer.py#L1007-L1031) 将 `config.gconfig.n_samples` 作为外部组大小。我们的一个 workflow 请求已包含一整个训练窗口，外部 `n_samples=1`。若沿用示例值 4，会再扩一层。
2. [WorkflowExecutor](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/infra/workflow_executor.py#L1392-L1442) 接收 workflow 返回值，检查格式。训练张量均按原始 token 对齐。本文的 `BranchWorkflow` 在 worker 读入 tokenizer 和构造前缀，避免再加载一个完整模型。
3. 一次 `arun_episode` 默认代表一个逻辑 rollout，虽可含多行，不能用返回行数代替任务数。`rollout_reward` 在示例内只是该窗口返回行的回报平均数，供框架记录。BPO 的重复前缀令其不能代替独立主干成功率。线上要再记录主干结果和真实根数。
4. [Advantage 管线](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/advantage.py#L388-L433) 左移 loss_mask 和旧概率。`recompute_logprob=true` 且未用 decoupled 时可能把推理端的旧概率换为 prox_logp。要验证 lag=1 的定义，保留采样时的概率，关掉该覆盖。
5. [Actor](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/actor.py#L743-L771) 在命名损失已启用时使用绑定的 loss_step。它给函数的是预测位置的概率、掩码和已处理优势，以及未左移的原始 `turn_ids`。
6. [FSDP 优化器](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/engine/fsdp_engine.py#L783-L812) 会先处理梯度范数，遇到非有限值可能跳过更新。因此核对应读取真实 LR、梯度范数、update_successful 和参数摘要。只看 global_step 会把跳步算成一次学习。
7. [发布逻辑](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/rl_trainer.py#L1298-L1303) 使用 `global_step+1` 构造 versioned_meta，[实际更新函数](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/rl_trainer.py#L700-L712) 先传权重再设置逻辑版本。生产发布需要补上各副本的探针验收，再向旧租约开放回收。

### 4.3 一个可直接对照的训练入口

在单独的 AReaL 环境中，从 [gsm8k_grpo.yaml](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/examples/math/gsm8k_grpo.yaml) 复制一份配置，再按下节替换冲突字段。以下是入口示意，使用固定任务数据，不下载 GSM8K。它依赖目标集群的部署与调度配置，未在本次 CPU 环境运行。

```python
import sys
from areal import PPOTrainer
from areal.api.cli_args import GRPOConfig, load_expr_config
from torch.utils.data import Dataset

class Jobs(Dataset):
    def __len__(self):
        return 10
    def __getitem__(self, i):
        return {"batch_index": i, "seed": 7}

config, _ = load_expr_config(sys.argv[1:], GRPOConfig)
with PPOTrainer(config, train_dataset=Jobs(), valid_dataset=None) as trainer:
    trainer.train(
        workflow="branch_workflow.BranchWorkflow",
        workflow_kwargs={"mode":"BPO","endpoint":"http://sglang-demo:30000"})
```

必须把 endpoint 配成这次 Trainer 真实更新的同一副本或只路由到该副本的网关。默认负载均衡器不能保证连续七个请求命中相同模型。部署脚本负责在第一个任务前让 SGLang 对初始权重报告版本 `"0"`，并让采样 worker 能访问模型目录、应用模块和验证器。`BRANCH_WORKER_ONLY=1`、`SMOL_PATH` 在工作流进程设置，`SMOL_BRANCH=1` 在本实验专用 FSDP Actor 上设置。

```yaml
total_train_epochs: 1
total_train_steps: 10
tokenizer_path: /shared/smol
train_dataset:
  batch_size: 1
  shuffle: false
valid_dataset: null
gconfig:
  n_samples: 1
  temperature: 1.0
  reward_normalization: false
rollout:
  max_concurrent_rollouts: 2
  max_head_offpolicyness: 1
actor:
  path: /shared/smol
  disable_dropout: true
  gradient_checkpointing: false
  weight_update_mode: disk
  enable_tree_training: false
  ppo_n_minibatches: 1
  recompute_logprob: false
  use_decoupled_loss: false
  token_rewards_as_adv: true
  reward_norm: null
  adv_norm: null
  reward_scaling: 1.0
  reward_bias: 0.0
  kl_ctl: 0.0
  rejection_sampling: null
  advantage:
    process_adv_shaping:
      implementation: branch_hooks.replace_adv
  losses:
    joint_action:
      implementation: branch_hooks.by_action
      kwargs: { eps: 0.2 }
      reduction: turn_mean
  optimizer:
    type: sgd
    lr: 3.0
    weight_decay: 0.0
    gradient_clipping: 1000000.0
    lr_scheduler_type: constant
    warmup_steps_proportion: 0.0
```

这是**覆盖片段**。保留集群已有的资源、日志和调度字段，按实际配置选择一个训练 rank 和一个推理副本，TP=SP=1。裁掉原示例的额外评估设置、奖励归一化和过滤器。若仍保留原例的四路数据并行，单个外部组可能无法满足最小消费批量。先从 FP32 对齐开始，确认启动后的参数名、dtype 和可训练元素数。温度 2.5 已写入候选归一化，配置里的 1.0 防止再次缩放。

两个专用限制很重要。补丁仅修改 FSDP 的 `_compute_logprobs_entropy`，见 [训练调用](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/engine/fsdp_engine.py#L2532-L2555)。重算概率、参考策略、树训练、其他后端等路径必须关闭，或另外实现一致的候选归一化。对非 A/B 的目标位置，补丁返回占位 0，必须由 loss_mask 排除。真实工具任务取消二选一协议时，应撤销这个专用补丁，改用全词表一致的定义或完全相同的动态 grammar mask。

### 4.4 生产版本还需解决两个竞态

第一，当前固定版 [AReaL](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/infra/remote_inf_engine.py#L1499-L1504) 在收集结果时会把 request_version 复制到该段全部输出。若远端在段内切换过权重，版本数组看起来仍然一致。[SGLang 的版本函数](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/utils/weight_versions.py#L67-L110) 以半开区间记录发生变化的位置，而 weight_version 只代表最后可见的版本。因此需检查区间连续、完整、每段匹配，并检查可用的 prefill 版本。附录故障用例让第一个 token 版本错误、最后一个正确，严格检查会拒绝。

第二，磁盘更新请求原本设置 `abort_all_requests=True`。补丁保留原行为，无法确保长任务不会中断。它能拒绝混版，无法自动让旧版复活。七前缀版本在一次查询后就能脱离服务继续执行。若这七次查询本身被中断，应从预定版本整体重取。本文适配器遇到协议错误会抛异常并停止该组，未实现持久化重试队列。线上应把可恢复中断映射到组级重试，不应将其转换成测试失败。

## 5. 如何把 Sandbox 的分支变成正确的训练张量

### 5.1 先处理位置，再处理归因

令输入简写为 `[P,A,B,O,A]`，P 是提示，O 是工具观察。第一个动作有两个 token，第二个动作只有一个。设局部优势分别是 +1、−0.25。

| 坐标               |   0 |   1 |   2 |     3 |     4 |
| ------------------ | --: | --: | --: | ----: | ----: |
| 输入               |   P |   A |   B |     O |     A |
| 原始 turn_ids      |  −1 |   0 |   0 |    −1 |     1 |
| 原始 token_rewards |   0 |   1 |   1 |     0 | −0.25 |
| 原始 loss_mask     |   0 |   1 |   1 |     0 |     1 |
| 预测位置 mask      |   1 |   1 |   0 |     1 |     0 |
| 预测位置 Advantage |   1 |   1 |   0 | −0.25 |     0 |

位置 3 上的模型输出预测末尾的 A，工具观察本身不是训练目标。`pack` 记录的是原始位置，CPU 测试中的 `losses` 模拟 AReaL 已经做的左移。移植时只将 `pack` 的结果交给框架，不能将 `losses` 内的对齐再执行一次。

`None` 和 `0.0` 有不同语义。None 代表不应训练，mask 关闭。0.0 代表合法观测，保留 mask，计入有效动作分母。若只看 token_rewards 的非零位置构造 mask，会使一批样本的梯度大小随偶然成功数变化。

### 5.2 PPO 为什么一定要在动作层面算

CRR 对一个工具调用的概率采用各生成 token 条件概率的乘积。对于属于同一动作的预测位置集合 `I_t`，

```text
ρ_t = exp(Σ_{j ∈ I_t} (log p_{θ,j} − log p_{old,j}))
```

上式求和范围包含每一项的新旧对数概率之差，即代码中的 `sum(new_j - old_j)`。动作级目标为

```text
ℒ = −(1 / N_action) × Σ_t min(ρ_t A_t, clip(ρ_t, 0.8, 1.2) A_t)
```

`by_action` 先按连续的动作起点生成 segment 编号，再用 scatter_add 聚合 log-ratio，用 gather 把动作损失写回每个有效预测位置。AReaL [turn_utils.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/turn_utils.py#L49-L80) 和 [loss_reduction.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss_reduction.py#L158-L165) 给每个 token 乘动作长度倒数。这样长为 2 的第一次调用只计一次，和长为 1 的第二次调用具有相同动作权重。

实现约束是动作内 A 相同、每段连续、一个动作不能横跨微批，每行必须有至少一个前导的非训练 token。packed 模式不能直接按全局 turn_id 聚合，两条样本通常都从 turn 0 开始。附录针对两个 ID 同为 0 的相邻序列测试了平铺与二维梯度。对变长打包，仍需在实际后端验证填充、跨 rank 切分、掩码与位置恢复。

### 5.3 为什么不能只看训练曲线

两个 token 的比率各为 1.10，联合比率为 1.21。若优势 +1，正向更新超过上界，梯度为 0。若优势 −1，应保留使概率下降的梯度。按两个动作平均，第二个动作每位置对 logprob 的导数是 `1.21/2=0.605`。附录在两种布局中验证对应向量 `[0,0,0,0.605,0.605,0]`。若把比率直接 clamp 再乘负优势，这个测试会失败。

## 6. SGLang 怎么接进这条闭环

### 6.1 两种部署方式不要同时启用

| 运行方式 | 谁发布权重 | 如何取旧概率 | 适用场景 |
| --- | --- | --- | --- |
| CPU 默认模式 | demo.py 本地模型 | dist 计算并复制 | 无 GPU 复现数值结果 |
| 独立 SGLang 对照 | sg_bridge.publish 导出 HF 并调用更新接口 | 从远端取七个前缀的候选概率，再与本地对齐 | 先隔离检验服务端权重和概率 |
| AReaL 集群 | AReaL 的权重更新链路 | BranchWorkflow 调 read_table | 单副本、同版本的最小联调 |

独立 SGLang 对照与 AReaL 集群只能选一个发布者。不能一边让 Trainer 自动更新，一边让脚本往同一副本写入另一套模型。

### 6.2 原生请求和概率核验

[SGLang 请求结构](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/managers/io_struct.py#L314-L326) 允许 `token_ids_logprob`，返回格式见 [TokenizerManager](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/managers/tokenizer_manager.py#L4570-L4587) 和 [逐 token 转换](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/managers/tokenizer_manager.py#L4688-L4726)。每次让服务计算一个位置，读取 A、B 两个候选的概率。返回的自由生成 token 不参与本实验的选项决定。实际采样由客户端按重新归一化的分布完成。

```json
{
  "input_ids": [7, 330],
  "return_logprob": true,
  "token_ids_logprob": [330, 389],
  "stream": false,
  "sampling_params": { "temperature": 1.0, "top_p": 1.0, "max_new_tokens": 1 }
}
```

这里的 input_ids 仅演示字段，实际发送 `P` 中每个完整前缀。温度设为 1 是为了拿到同一口径的全词表对数概率，再在客户端应用 T=2.5。参看 [SGLang sampler](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/layers/sampler.py#L184-L256) 的原始概率和温度处理。服务端若有额外截断、惩罚、grammar 或不同 tokenizer，先关闭这些变量再比较。

### 6.3 实际服务试跑前的准备

[SGLang 的磁盘更新结构](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/managers/io_struct.py#L2385-L2405) 和 [HTTP 实现](https://github.com/sgl-project/sglang/blob/8ab5cee51a846b66bf58ab1b380265f729d095ae/python/sglang/srt/entrypoints/http_server.py#L1387-L1412) 支持指定版本、同步加载和缓存刷新。附录的 `publish` 导出只读用途的 HF 目录，检查 HTTP 状态与 success，再查询七个前缀。该路径要求**专用、空闲、仅用于实验的服务**，会替换实例当前权重。以下是未在本机运行的启动示意，服务环境与 CPU 实验 Python 环境分开，启动时不要让实验目录下的精简 sglang 源码遮蔽真实包。

```bash
# 在已安装对应版本 SGLang 的专用服务环境运行
python -m sglang.launch_server --model-path /shared/smol \
  --host 127.0.0.1 --port 30000 --tp-size 1 --dtype float32

# 在独立实验目录的客户端运行，两个进程使用相同的绝对路径
mkdir -p /shared/smol-rl-exports
SG_URL=http://127.0.0.1:30000 SHARED_ROOT=/shared/smol-rl-exports \
  DEDICATED_DEMO_SERVER=yes python demo.py 7
```

服务进程必须能读取临时目录，跨 UID 部署应通过受控共享卷和服务账号处理可见性。脚本为避免延迟加载与目录回收冲突会保留导出目录。单个 FP32 导出约 514 MiB，单种子两种算法合计 20 次导出，预留约 11 GiB 外加模型和缓存。版本 9 在本例不再为下一批提供数据，最后另导出版本 10 作终点核对。只有确认副本不再使用历史版本后才能回收。

默认校验要求每个区间都存在，且七行条件 logprob 与本地相差不超过 `3 × 10^{-6}`。这是为了及早发现差异所设的严格实验门槛。不同执行内核、权重精度或缺少版本区间都会使检查失败。先固定单版模型收集本机重算误差和服务端误差，再决定可接受的容差，不能靠放宽阈值掩盖错误版本。

## 7. 实验数据

### 7.1 完整训练结果

环境为 Python 3.12.16、PyTorch 2.16.0+cpu、Transformers 4.57.3、FP32 eager attention。主实验固定 T=2.5，学习率 3.0，PPO clip=0.2，每次训练从同一预训练权重开始，10 次 SGD 更新。每个种子每种算法各自独立重置优化器。表内百分比均为**这个固定任务按约束策略采样的精确成功概率**，没有使用外部留出集。

| 方法      | 种子 |    初始 | 第 1 步 | 第 4 步 | 第 10 步 | 参数变化 L2 |
| --------- | ---: | ------: | ------: | ------: | -------: | ----------: |
| CRR       |    7 | 4.5658% | 4.6937% | 4.8912% |  5.2938% |     0.45970 |
| CRR       |   17 | 4.5658% | 4.6484% | 4.9961% |  5.4105% |     0.49190 |
| CRR       |   27 | 4.5658% | 4.6294% | 4.6943% |  4.8297% |     0.17866 |
| BPO Local |    7 | 4.5658% | 4.7214% | 4.9238% |  5.1939% |     0.35600 |
| BPO Local |   17 | 4.5658% | 4.5658% | 4.7851% |  5.1115% |     0.32324 |
| BPO Local |   27 | 4.5658% | 4.6099% | 4.6889% |  4.7963% |     0.17020 |

| 主实验汇总 | CRR | BPO Local |
| --- | --: | --: |
| 三种子最终均值 ± 样本标准差 | 5.1780% ± 0.3072 个百分点 | 5.0339% ± 0.2099 个百分点 |
| 相对初始的绝对变化 | +0.6122 个百分点 | +0.4681 个百分点 |
| 终局验证次数 | 960 | 840 |
| 优化动作数 | 960 | 960 |
| 参与损失的 token 数 | 1,440 | 1,440 |
| 与原 patch 相同而重抽的次数 | 484 | 不排除重复动作 |
| 比率在 [0.8,1.2] 外的动作占比 | 0% | 0% |

结论只应到此为止。两条路径在这三个种子上都能推动目标概率提高。两者均值相差约 0.144 个百分点，小于各自的跨种子标准差，采样成本也不相同。没有充分依据判定某个算法优于另一个。最终成功概率仍然很低，说明“更新已生效”与“问题解决得好”是不同的验收维度。

**复跑记录（2026-12-21）。** 在 Linux、Python 3.13.5 上使用相同的 PyTorch 和 Transformers 版本，复跑三个种子的主实验和低温对照。主实验六组第 10 步的成功概率和参数变化 L2 均与原表显示精度一致。BPO 种子 27 的第 4 步为 4.6679%，原表为 4.6889%，第 10 步均为 4.7963%。另有个别中间值相差 0.0001 个百分点。现有记录不足以定位差异来源。

### 7.2 一次没有得到多少信号的对照

先运行 T=1、学习率 0.3，保留其余主要设置。原始模型更偏好某些字母组合，正确路径极少出现。

| 采样与优化设置 | 初始 | CRR 三种子终点 | BPO Local 三种子终点 | CRR 首动作拒绝总次数 |
| --- | --: | --: | --: | --: |
| T=1，LR=0.3 | 0.4849% | 0.4907% | 0.4909% | 4,516 |
| T=2.5，LR=3.0 | 4.5658% | 5.1780% | 5.0339% | 484 |

两个设置的初始权重完全相同。初始概率的不同来自温度对受约束策略的改变，不能算成训练增益。训练阶段同时调整了温度和学习率，无法用这个对照分离二者的独立贡献。低温实验中 CRR 遇到了大量相同动作重抽。若换成真实长工具调用，这项成本会直接落到推理解码上。

复现低温实验时单独复制实验目录，在 `demo.py` 里将 `dist` 中的除数 2.5 改为 1.0，同时将 `lr=3.0` 与 `before-3.0*rg` 一起改为 0.3。只运行本地模式。其余脚本默认验证主实验口径，不应混用不同实验的输出权重。

## 8. 如何确认参数真的更新对了

### 8.1 五条互相独立程度不同的证据

| 校验 | 实测结果 | 能捕获的错误 |
| --- | --: | --- |
| 穷举 8 条完整序列，逐预测位置对比七行前缀表 | 最大 logprob 绝对差 `1.073 × 10^{-6}` | 前缀构错、下一 token 错位、工具观察漏入或缺失 |
| 批量 scatter 目标和逐动作概率乘积的 576 维参数梯度 | 主实验最大绝对差 `5.6631 × 10^{-9}` | 切错动作、重复加权、传错掩码或分母 |
| 用参考梯度直接预测 SGD 之后的参数 | 主实验逐元素最大绝对差 `2.3842 × 10^{-7}` | 更新符号、学习率、梯度累计、额外缩放 |
| 冻结一批样本，方向有限差分与自动微分 | 0.11301823 对 0.11299352，相对差约 0.022% | 共享的错误求导、意外 detach、错误梯度链 |
| 用完整 HF 目录重新创建 BPO seed 7 的模型 | 七行概率表最大绝对差 0，成功概率 5.19394% | 保存了错误权重、导出不全、重载后参数不一致 |

复跑时，前缀表与整段计算的最大 logprob 绝对差为 `1.848 × 10⁻⁶`，两种损失的最大参数梯度绝对差为 `1.592 × 10⁻⁸`。方向有限差分和自动微分分别为 0.11299644 和 0.11299355。模型重载后七行概率表的最大绝对差仍为 0。

第一行在试验模型上重新做整段 teacher forcing，检查的是完整 8×3 个有效预测位置。第二行用了两种构造损失的方式，但共享模型 logits，不能独立排除前缀错误。第三行逐步核对

```text
θ_predicted = θ_before − η g_reference
```

只有纯 SGD、无动量、无衰减、没有梯度裁剪触发时才能用这个公式。切回 AdamW 需要额外对齐一二阶矩、偏差修正、epsilon、权重衰减、学习率调度和 optimizer step。混合精度时还要检查 FP32 master 参数。

第四行用八条枚举序列和人工构造的有符号优势，故意不依赖偶然的成功样本。方向 `d=g/‖g‖`，差分步长 0.01，保持旧概率与整批样本不变。

```text
[L(θ + 0.01d) − L(θ − 0.01d)] / 0.02 ≈ ∇L(θ)ᵀ d
```

第五行是在同一 CPU 进程中创建新模型对象并从磁盘加载。完成了序列化与反序列化验证。远端 SGLang 是否真的装载这份权重，还需要第 6 节的 HTTP 端检查。

### 8.2 如果在真实集群上不一致，从哪里查

| 表现 | 第一个检查点 |
| --- | --- |
| 每条路径都失败 | 先看进程退出码和 stderr，区分工具异常、导入错误与真正的测试失败 |
| 初始比率远离 1 | 对齐 tokenizer、logits 候选集合、温度、左移次数、权重摘要与服务版本 |
| lag=1 时比率也永远等于 1 | 核对旧概率是否被 recompute 覆盖，或错误地拿当前策略同时做分子分母 |
| 正优势从来没有被裁剪 | 查看实际比率分布，运行 1.10×1.10 的强制边界测试 |
| 动作越长梯度越大 | 核对是否重复累计广播损失，检查 turn_mean、packed 边界和 DP 全局分母 |
| 梯度非零但参数未变 | 检查实际 optimizer 参数引用、LR、跳步、精度舍入和 FSDP 分片 |
| 参数已变但服务概率不变 | 核对导出目录、热更新结果、版本标签、缓存与实际路由到的副本 |

### 8.3 从本实验切到真实代码仓库

建议先保留相同的两个决策点，只将固定模板换成在某个已知 issue 上可以执行的两个合法 patch。然后把 Python 目录副本替换成自研 Snapshot SDK。每一步都保留固定轨迹回放以及同状态 A/A 验证。再引入自由工具调用、多个节点、异步权重保留和动态熵选择。不要同时修改奖励、基座、动作协议和资源调度，否则分数变化很难定位。

真实场景建议有三道准入条件。第一，输入前缀与环境快照可查。第二，整个后缀可证实由同一策略执行。第三，同一条动作的旧概率、优势、目标 token 与损失权重可逐位置复算。无法通过任一项时隔离整组，单独统计超时与删失偏差。

## 9. 最小可运行 Demo

### 9.1 从这份 Markdown 一次提取所有文件

下载本文，放进一个空目录，保留原文件名。以下提取器只写入明确列出的文件，已存在时停止。推荐 Linux、Python 3.12，至少给模型下载、FP32 导出、Python 环境和中间文件留出几 GB 空间。首次运行需要访问 Hugging Face、PyPI 与 GitHub。模型权重和上游依赖不内嵌在文档中。

```bash
python3 - <<'PY'
from pathlib import Path
import re
doc=Path("smollm2-branch-training.md").read_text()
names={"demo.py","audit.py","branch_hooks.py","branch_workflow.py",
       "sg_bridge.py","verify_port.py","fetch.sh","port.diff"}
fence=chr(96)*3
pattern=r"^### File · ([a-z_.]+)\n\n"+fence+r"[a-z]+\n(.*?)^"+fence+r"$"
found=dict(re.findall(pattern,doc,re.M|re.S))
assert set(found)==names, set(found)
if any(Path(k).exists() for k in names):
    raise SystemExit("Use an empty directory")
for k,v in found.items():
    Path(k).write_text(v)
    print(k,len(v))
PY
```

### 9.2 运行 CPU 参考闭环

```bash
python3 -m venv .venv
. .venv/bin/activate
python -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.16.0
python -m pip install transformers==4.57.3 safetensors msgspec==0.23.0 pydantic-core==2.46.4
bash fetch.sh
export OMP_NUM_THREADS=4 MKL_NUM_THREADS=4
unset SG_URL BRANCH_WORKER_ONLY
python -u demo.py 7
python audit.py
```

`demo.py 7` 自动先跑 CRR 再从同一初始模型跑 BPO。重点看两行 END 中的 P、L2、max_err 和 outside。`audit.py` 依赖 `main-BPO-7.pt`，会生成完整的 `published/` 和 `oracle.json`。三种子复现用 `python -u demo.py 7 17 27`。重复运行会刷新同名实验输出，请在单独目录保存不同配置。

### 9.3 在上游源码副本验证补丁

```bash
bash fetch.sh port
(cd upstream && git apply --check ../port.diff && git apply ../port.diff)
python -m py_compile upstream/areal/engine/*.py upstream/areal/infra/*.py
python verify_port.py upstream
```

上述操作只修改新建的源码副本。不要对已打过补丁的目录重复 git apply。`verify_port.py` 使用 AST 从固定文件提取两段实际方法执行，注入它们所需的最小上下文。它用已重载模型生成的 `oracle.json` 代替远端请求，在真实 Workflow 基类上运行 CRR、BPO，并校验原始张量格式。本次得到以下输出。

```text
CRR torch.Size([16, 38]) 48
BPO torch.Size([28, 38]) 48
```

这一步并未启动 FSDP 进程组。正式集群应使用完整 AReaL 和 SGLang 包，在独立检出的对应提交上审阅补丁。不要把 `upstream/` 里的五个文件当成完整 Python 包安装。CPU 目录里的 `sglang/srt/utils` 也只是运行原始版本辅助函数所需的最小源码。

## 10. 脚本与补丁

下方各段是提取器的输入。为了便于排查，核心训练与独立审计分别放置，实际 HTTP 桥接单独封装，默认关闭。

### File · fetch.sh

```bash
#!/usr/bin/env bash
set -eu
mkdir -p smol sglang/srt/utils
A=8e1f26a1c94cec16552d9fd8cbcba776a99da1c2
S=8ab5cee51a846b66bf58ab1b380265f729d095ae
H=93efa2f097d58c2a74874c7e644dbc9b0cee75a2
raw=https://raw.githubusercontent.com
get() {
    if [ ! -s "$2" ]; then
        curl --retry 3 -fsSL "$1" -o "$2.part"
        mv "$2.part" "$2"
    fi
}
for name in config.json tokenizer.json tokenizer_config.json model.safetensors; do
    get "https://huggingface.co/HuggingFaceTB/SmolLM2-135M/resolve/$H/$name" "smol/$name"
done
python - <<'PY'
import hashlib
with open("smol/model.safetensors","rb") as f:
    if hashlib.file_digest(f,"sha256").hexdigest()!="80521b40281d6ce74e35c9282c22539e75aa0ac8578892b2a59955ef78d55da1":
        raise ValueError("model file checksum mismatch")
PY
get "$raw/areal-project/AReaL/$A/areal/trainer/ppo/turn_utils.py" turn_utils.py
for name in msgspec_utils weight_versions; do
    get "$raw/sgl-project/sglang/$S/python/sglang/srt/utils/$name.py" "sglang/srt/utils/$name.py"
done
if [ "${1:-}" = port ]; then
    for name in engine/fsdp_engine engine/sglang_remote infra/remote_inf_engine infra/workflow_executor api/workflow_api; do
        mkdir -p "upstream/areal/$(dirname "$name")"
        get "$raw/areal-project/AReaL/$A/areal/$name.py" "upstream/areal/$name.py"
    done
fi
```

### File · branch_hooks.py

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
    if new.ndim not in (1,2) or not (ids.shape==new.shape==old.shape==a.shape==valid.shape):
        raise ValueError("incompatible layout")
    if not torch.equal(ids>=0,valid):
        raise ValueError("partial action or stale mask")
    start = valid & (ids != ids.roll(1,-1))
    index = (start.long().cumsum(-1)-1).clamp_min(0)
    diff = (new-old).masked_fill(~valid,0)
    joint = torch.zeros_like(diff).scatter_add(-1,index,diff)
    r = joint.exp().gather(-1,index)
    if not torch.isfinite(r).all():
        raise FloatingPointError("action ratio overflow")
    return (-torch.minimum(r*a,r.clamp(1-eps,1+eps)*a)).masked_fill(~valid,0)


def validate(meta,v,n):
    end=0
    if meta.get("weight_version")!=str(v):raise ValueError("last")
    for s in meta.get("weight_versions",[]):
        if s["start"]!=end or s["end"]<=end or s["version"]!=str(v):
            raise ValueError("mixed")
        end=s["end"]
    if end!=n or any(s["version"]!=str(v)
                     for s in meta.get("prefill_weight_versions",[])):
        raise ValueError("missing or prefill")
```

### File · sg_bridge.py

```python
import os, json, torch, urllib.request, uuid
from pathlib import Path

def post(url, body):
    req=urllib.request.Request(url,data=json.dumps(body).encode(),
            headers={"Content-Type":"application/json"},method="POST")
    with urllib.request.urlopen(req,timeout=180) as reply:
        return json.load(reply)

def decode(meta,tag,validate):
    validate(meta,tag,1)
    if meta["finish_reason"]["type"] not in ("length","stop"):
        raise ValueError("aborted generation")
    entries=meta["output_token_ids_logprobs"]
    if len(entries)!=1:raise ValueError("expected one token")
    d={int(i):float(s) for s,i,*_ in entries[0]}
    z=torch.tensor([d[330],d[389]])
    if not torch.isfinite(z).all():raise ValueError("missing logp")
    return (z/2.5).log_softmax(-1)

def publish(model,tok,prefixes,expected,version,validate):
    base=os.getenv("SG_URL")
    if not base:return expected.clone()
    if os.getenv("DEDICATED_DEMO_SERVER")!="yes":
        raise RuntimeError("use a dedicated, idle test server only")
    base=base.rstrip("/")
    tag=f"smol-{uuid.uuid4().hex}-{version}"
    # Shared absolute path, no in-flight remote requests when replaced.
    import tempfile
    tmp=tempfile.mkdtemp(dir=os.environ["SHARED_ROOT"],prefix=tag)
    root=Path(tmp).resolve()
    model.save_pretrained(root,safe_serialization=True)
    tok.save_pretrained(root)
    status=post(base+"/update_weights_from_disk",dict(
        model_path=str(root),weight_version=tag,flush_cache=True,
        is_async=False,abort_all_requests=False))
    if status.get("success") is not True:raise RuntimeError(status)
    old=read_table(base,prefixes,tag,validate)
    torch.testing.assert_close(old,expected,atol=3e-6,rtol=0.)
    return old

def read_table(base,prefixes,tag,validate):
    rows=[]
    for p in prefixes:
        response=post(base+"/generate",dict(input_ids=p,stream=False,
            return_logprob=True,token_ids_logprob=[330,389],
            sampling_params=dict(temperature=1.,top_p=1.,max_new_tokens=1)))
        rows.append(decode(response["meta_info"],tag,validate))
    old=torch.stack(rows)
    return old
```

### File · demo.py

```python
from sg_bridge import publish
import asyncio as aio, random, torch, sys, tempfile, shutil, math, os
from pathlib import Path
from collections import Counter
from types import SimpleNamespace
from transformers import AutoTokenizer, AutoModelForCausalLM
from turn_utils import align_turn_ids, prepare_turn_weights
from branch_hooks import replace_adv, by_action, validate
from sglang.srt.utils.weight_versions import (compute_weight_version_spans,
    add_weight_versions_to_meta_info, WeightVersionEvent)

if not os.getenv("BRANCH_WORKER_ONLY"):
    torch.set_num_threads(4)
    torch.manual_seed(0)
base = Path(os.getenv("SMOL_PATH","smol"))
tok = AutoTokenizer.from_pretrained(base, local_files_only=True)
if not os.getenv("BRANCH_WORKER_ONLY"):
    model = AutoModelForCausalLM.from_pretrained(base,local_files_only=True,
        dtype=torch.float32,attn_implementation="eager").eval().requires_grad_(False)
    w = model.model.norm.weight.requires_grad_(True)
    initial = w.detach().clone()
    print("params",sum(p.numel() for p in model.parameters()),w.numel())
encode=lambda s:tok.encode(s,add_special_tokens=False)
ab=encode(" A B")
assert ab==[330,389]
prompt=encode("Fix f(x) = (x <= 0) and g(x) = x + 1.\nPatch:")
obs=encode("\nPatch saved. Sign:")
def prefix(i):
    if i==0:return prompt
    if i<3:return prompt+[ab[i-1]]
    a,b=divmod(i-3,2)
    return prompt+[ab[a],ab[b]]+obs
P=[prefix(i) for i in range(7)]
X=torch.tensor([[0]*(len(P[-1])-len(p))+p for p in P])
M=torch.tensor([[0]*(len(P[-1])-len(p))+[1]*len(p) for p in P])
def dist():
    out=model(input_ids=X,attention_mask=M,use_cache=False,logits_to_keep=1)
    return (out.logits[:,0,ab].float()/2.5).log_softmax(-1)
def metric(lp):
    return (lp[0,1]+lp[2,1]+lp[6,0]).exp().item()

def check_versions():
    for events,ok in [([],True),([WeightVersionEvent("old",1)],False)]:
        meta={}
        spans=compute_weight_version_spans(events,"3",2)
        add_weight_versions_to_meta_info(meta,spans,2)
        try: validate(meta,3,2)
        except ValueError: assert not ok
        else: assert ok

# A row = (first bit, second bit, sign bit, reward, A_patch, A_sign).
# None means outside support; zero still counts.
def pack(rows,v):
    tokens=[]; turns=[]; scores=[]; lookup=[]; outcomes=[]
    for a,b,c,y,u,z in rows:
        seq=prompt+[ab[a],ab[b]]+obs+[ab[c]]
        ids=[-1]*len(seq); av=[0.]*len(seq); idx=[0]*len(seq)
        if u is not None:
            j=len(prompt)
            ids[j:j+2]=[0,0]; av[j:j+2]=[u,u]
            idx[j:j+2]=[a,2*(1+a)+b]
        if z is not None:
            ids[-1]=int(u is not None); av[-1]=z
            idx[-1]=2*(3+2*a+b)+c
        tokens.append(seq); turns.append(ids); scores.append(av)
        lookup.append(idx); outcomes.append(y)
    ids=torch.tensor(turns); valid=ids>=0
    return dict(input_ids=torch.tensor(tokens),turn_ids=ids,loss_mask=valid,
        token_rewards=torch.tensor(scores,dtype=torch.float32),
        attention_mask=torch.ones_like(valid),versions=torch.where(valid,v,-1),
        rewards=torch.tensor(outcomes,dtype=torch.float32),
        is_truncated=torch.zeros(len(rows),dtype=torch.bool)),torch.tensor(lookup)

def losses(lp,old,rows,v):
    data,idx=pack(rows,v)
    raw=data["loss_mask"]
    data["logprobs"]=old.flatten()[idx].masked_fill(~raw,0.)
    mask=raw.roll(-1,1)
    a=replace_adv(SimpleNamespace(token_rewards_as_adv=True,
        token_local_rewards=data["token_rewards"].roll(-1,1),loss_mask=mask))
    batch=dict(turn_ids=data["turn_ids"],advantages=a,
               logprobs=data["logprobs"].roll(-1,1))
    new=lp.flatten()[idx].roll(-1,1)
    vals=by_action(outputs={"logprobs":new},batch=batch,mask=mask)
    wt,start=prepare_turn_weights(mask,align_turn_ids(data["turn_ids"]))
    loss=(wt*vals).sum()/start.sum()
    # independent action loop, without scatter, masking or next-token roll
    ref=[]; ratios=[]
    for a,b,c,y,u,z in rows:
        for adv,path in [(u,[(0,a),(1+a,b)]),(z,[(3+2*a+b,c)])]:
            if adv is None:continue
            ratio=torch.prod(torch.stack([lp[i,j].exp()/old[i,j].exp()
                                          for i,j in path]))
            ratios.append(ratio.detach())
            ref.append(-torch.minimum(adv*ratio,adv*ratio.clamp(.8,1.2)))
    assert len(ref)==int(start.sum())
    return loss,torch.stack(ref).mean(),torch.stack(ratios)

def step(rows,old,v,cur,opt):
    torch.set_num_threads(4)
    lp=dist()
    loss,ref,r=losses(lp,old,rows,v)
    torch.testing.assert_close(loss,ref,atol=2e-6,rtol=1e-5)
    if v==cur: assert (r-1).abs().max()<1e-5
    opt.zero_grad(set_to_none=True)
    rg,=torch.autograd.grad(ref,w,retain_graph=True)
    loss.backward()
    err=float((w.grad-rg).abs().max())
    torch.testing.assert_close(w.grad,rg,atol=2e-6,rtol=1e-4)
    before=w.detach().clone()
    assert torch.isfinite(w.grad).all()
    opt.step()
    delta=float((w.detach()-(before-3.0*rg)).abs().max())
    assert delta<2e-6
    with torch.no_grad():new=dist()
    return new,err,delta,float((r-1).abs().gt(.2).float().mean())

# fixed trusted templates, no generated shell command
TEST="""import runpy
ns=runpy.run_path("fix.py")
f,g=ns["f"],ns["g"]
import sys
sys.exit(0 if all(f(x)==(x<=0) and g(x)==x+1 for x in (-2,0,3)) else 10)
"""
class Box:
    def __init__(self,d):
        self.root=Path(d)
        p=self.root/"base";p.mkdir()
        (p/"fix.py").write_text("def f(x): return x > 0\n")
        (p/"check.py").write_text(TEST)
    def patch(self,k,a,b):
        p=self.root/f"cp{k}"
        shutil.copytree(self.root/"base",p)
        op=(">",">=","<","<=")[2*a+b]
        (p/"fix.py").write_text(f"def f(x): return x {op} 0\n")
        return p
    async def finish(self,p,k,c):
        dst=self.root/f"run{k}"
        shutil.copytree(p,dst)
        with (dst/"fix.py").open("a") as f:
            f.write("def g(x): return x "+("-" if c else "+")+" 1\n")
        proc=await aio.create_subprocess_exec(sys.executable,"-I","-S","-B",
                                             "check.py",cwd=dst)
        try: code=await aio.wait_for(proc.wait(),10)
        finally:
            if proc.returncode is None:
                proc.kill();await proc.wait()
        if code not in (0,10):raise RuntimeError(code)
        return int(code==0)

async def collect(mode,v,old,batch,seed,stats):
    probs=old.exp()[:,1].tolist()
    slots=aio.Semaphore(8)
    async def group(i):
        with tempfile.TemporaryDirectory() as d:
            box=Box(d)
            async def play(k,exclude=None,restore=None):
                rng=random.Random(seed*100000+batch*1000+i*100+k)
                bit=lambda j:int(rng.random()<probs[j])
                async with slots:
                    if restore is None:
                        for _ in range(10000):
                            a=bit(0);b=bit(1+a)
                            if (a,b)!=exclude:break
                            stats["reject"]+=1
                        else:raise RuntimeError("proposal exhausted")
                        p=box.patch(k,a,b)
                    else:a,b,p=restore
                    c=bit(3+2*a+b)
                    y=await box.finish(p,k,c)
                    assert y==int((a,b,c)==(1,1,0))
                    stats["paths"]+=1
                    return a,b,c,y
            async def fan(args):
                async with aio.TaskGroup() as tg:
                    jobs=[tg.create_task(play(*arg)) for arg in args]
                return [j.result() for j in jobs]
            if mode=="CRR":
                main=await fan([(k,) for k in range(4)])
                alt=await fan([(4+k,r[:2]) for k,r in enumerate(main)])
                mean=sum(t[3] for t in main)/4
                rows=[(*t,t[3]-h[3],t[3]-mean) for t,h in zip(main,alt)]
            else:
                first=await play(0)
                restore=(*first[:2],box.root/"cp0")
                sib=await fan([(k,) for k in (1,2,3)]+
                              [(k,None,restore) for k in (4,5,6)])
                def loo(rs):
                    total=sum(t[3] for t in rs)
                    out=[(4*t[3]-total)/3 for t in rs]
                    assert abs(sum(out))<1e-6
                    return out
                u=loo([first]+sib[:3]);z=loo([first]+sib[3:])
                rows=[(*first,u[0],z[0])]
                rows.extend((*t,u[k],None) for k,t in enumerate(sib[:3],1))
                rows.extend((*t,None,z[k]) for k,t in enumerate(sib[3:],1))
            assert (box.root/"base"/"fix.py").read_text()=="def f(x): return x > 0\n"
            assert "def g" not in (box.root/"cp0"/"fix.py").read_text()
            return rows
    async with aio.TaskGroup() as tg:
        gs=[tg.create_task(group(i)) for i in range(4)]
    return v,old,[r for j in gs for r in j.result()]

async def train(mode,seed,steps):
    with torch.no_grad():w.copy_(initial); current=dist()
    opt=torch.optim.SGD([w],lr=3.0)
    start=metric(current);stats=Counter();errs=[];clips=[]
    frozen=publish(model,tok,P,current,0,validate)
    pending=aio.create_task(collect(mode,0,frozen,0,seed,stats))
    for t in range(steps):
        v,old,rows=await pending
        assert t-v in (0,1)
        if t+1<steps:
            if t: frozen=publish(model,tok,P,current,t,validate)
            pending=aio.create_task(collect(mode,t,frozen,t+1,seed,stats))
        current,e,d,c=await aio.to_thread(step,rows,old,v,t,opt)
        errs.append((e,d));clips.append(c)
        if t in (0,3,steps-1):print(mode,seed,t+1,v,round(metric(current),6),flush=True)
    terminal=publish(model,tok,P,current,steps,validate)
    path=f"main-{mode}-{seed}.pt"
    torch.save(w.detach().clone(),path)
    norm=float((w.detach()-initial).norm())
    assert norm>0
    with torch.no_grad():
        w.copy_(initial)
        w.copy_(torch.load(path,weights_only=True))
        torch.testing.assert_close(current,dist(),rtol=1e-5,atol=1e-6)
    print("END",mode,seed,dict(stats),"P",start,metric(current),"L2",norm,
          "max_err",list(map(max,zip(*errs))),"outside",sum(clips)/steps,flush=True)

async def main():
    check_versions()
    for seed in map(int,sys.argv[1:] or [7]):
        for mode in ("CRR","BPO"):await train(mode,seed,10)
if __name__=="__main__":aio.run(main())
```

### File · audit.py

```python
from demo import *
from itertools import product
import json
# Exhaust all 8 possible branches, with starts & ends taken from full sequences.
rows=[(a,b,c,int(a==b==1 and c==0),float(a+b-1),float(1-2*c))
      for a,b,c in product([0,1],repeat=3)]
data,idx=pack(rows,0)
with torch.no_grad(): old=dist()
cut=[len(prompt)-1,len(prompt),data["input_ids"].size(1)-2]
def direct():
    logits=model(input_ids=data["input_ids"],use_cache=False,
                 logits_to_keep=torch.tensor(cut)).logits[:,:,ab].float()
    logp=(logits/2.5).log_softmax(-1)
    target=data["input_ids"][:,[i+1 for i in cut]]
    assert ((target==330)|(target==389)).all()
    return logp.gather(-1,(target==389).long().unsqueeze(-1)).squeeze(-1)
out=direct()
table=old.flatten()[idx[:,[i+1 for i in cut]]]
print("sequence/table max",float((out.detach()-table).abs().max()))
torch.testing.assert_close(out,table,atol=2e-5,rtol=1e-5)
# Check derivatives of a frozen batch at unit ratios.
l=losses(dist(),old,rows,0)[0]
g,=torch.autograd.grad(l,w)
d=g/g.norm()
with torch.no_grad():
    vals=[]
    for sign in (1,-1):
        w.copy_(initial+sign*.01*d)
        vals.append(losses(dist(),old,rows,0)[0].item())
    w.copy_(initial)
    fd=(vals[0]-vals[1])/.02
    print("directional",fd,float(g@d))
    assert math.isclose(fd,float(g@d),rel_tol=.003,abs_tol=2e-5)
    # reload from a full HF directory, not just the 576 values
    w.copy_(torch.load("main-BPO-7.pt",weights_only=True))
    before=dist()
    model.save_pretrained("published",safe_serialization=True)
    tok.save_pretrained("published")
    fresh=AutoModelForCausalLM.from_pretrained("published",dtype=torch.float32,
                 attn_implementation="eager",local_files_only=True).eval()
    after=(fresh(input_ids=X,attention_mask=M,use_cache=False,
                 logits_to_keep=1).logits[:,0,ab].float()/2.5).log_softmax(-1)
    print("HF reload",float((before-after).abs().max()),metric(after))
    torch.testing.assert_close(before,after)
    json.dump({"prefixes":P,"expected":after.tolist()},open("oracle.json","w"))
from sg_bridge import decode
meta=dict(finish_reason={"type":"length"},weight_version="7",
          weight_versions=[dict(version="7",start=0,end=1)],
          output_token_ids_logprobs=[[[-4.,389,None],[-6.,330,None]]])
torch.testing.assert_close(decode(meta,"7",validate),
                           torch.tensor([-2.4,-1.6]).log_softmax(-1))
# packed vs padded gradients, including a clipped positive/negative pair
ids=torch.tensor([[-1,0,0],[-1,0,0]])
for flat in (False,True):
    raw=ids.flatten() if flat else ids
    valid=(raw>=0).roll(-1,-1)
    old=torch.full(raw.shape,-2.)
    new=(old+math.log(1.1)).requires_grad_()
    av=torch.tensor([[1.,1.,0.],[-1.,-1.,0.]]).reshape(raw.shape)
    loss=by_action(outputs={"logprobs":new},batch=dict(
        logprobs=old,turn_ids=raw,advantages=av),mask=valid).sum()/4
    grad,=torch.autograd.grad(loss,new)
    torch.testing.assert_close(grad.flatten(),torch.tensor([0.,0.,0.,.605,.605,0.]))
print("bridge parser, padded and packed: OK")
```

### File · branch_workflow.py

```python
import os, asyncio as aio
from collections import Counter
from areal.api.workflow_api import RolloutWorkflow
from sg_bridge import read_table
from branch_hooks import validate

class BranchWorkflow(RolloutWorkflow):
    def __init__(self,mode,endpoint):
        if mode not in ("CRR","BPO"):raise ValueError(mode)
        self.mode,self.endpoint=mode,endpoint.rstrip("/")
    async def arun_episode(self,engine,data):
        if os.getenv("BRANCH_WORKER_ONLY")!="1":raise RuntimeError("worker flag")
        from demo import collect,pack,P
        v=engine.get_version()
        table=await aio.to_thread(read_table,self.endpoint,P,str(v),validate)
        if engine.get_version()!=v:return None
        v,old,rows=await collect(self.mode,v,table,int(data["batch_index"]),
                                 int(data["seed"]),Counter())
        if not 0<=engine.get_version()-v<=1:return None
        d,idx=pack(rows,v)
        d["logprobs"]=old.flatten()[idx].masked_fill(~d["loss_mask"],0.)
        d["rollout_reward"]=float(d["rewards"].mean())
        return d
```

### File · port.diff

```diff
--- a/areal/engine/fsdp_engine.py
+++ b/areal/engine/fsdp_engine.py
@@ -1319,6 +1319,11 @@
         self.logger.info(
             f"Model creation and loading time: {time.perf_counter() - tik:.2f}s"
         )
+        if os.getenv("SMOL_BRANCH") == "1":
+            model.requires_grad_(False)
+            model.model.norm.weight.requires_grad_(True)
+            if model.model.norm.weight.numel() != 576:
+                raise ValueError("expected SmolLM2-135M")
         self.model = model

     def _apply_peft_wrapper(self):
@@ -2368,6 +2373,14 @@
         # inputs (padded_mbs) has batch dim (1, seq_len), squeeze to match logits (seq_len,)
         if labels.ndim == 2 and labels.shape[0] == 1:
             labels = labels.squeeze(0)
+        if os.getenv("SMOL_BRANCH") == "1":
+            if self.parallel_helper.tp_size != 1 or self.parallel_helper.sp_size != 1:
+                raise ValueError("single TP and SP only")
+            z = logits[..., [330, 389]].float() / 2.5
+            lp = z.log_softmax(-1)
+            keep = (labels == 330) | (labels == 389)
+            chosen = torch.where(labels == 389, lp[..., 1], lp[..., 0])
+            return chosen.masked_fill(~keep, 0.), -(lp.exp()*lp).sum(-1)
         logprobs, entropy = gather_logprobs_entropy(
             logits,
             labels,
--- a/areal/engine/sglang_remote.py
+++ b/areal/engine/sglang_remote.py
@@ -387,6 +387,8 @@
                         endpoint="/update_weights_from_disk",
                         payload={
                             "model_path": str(meta.path),
+                            **({"weight_version": str(meta.version)}
+                               if meta.version is not None else {}),
                             "abort_all_requests": True,
                         },
                     )
--- a/areal/infra/remote_inf_engine.py
+++ b/areal/infra/remote_inf_engine.py
@@ -1411,6 +1411,10 @@
                     record_server_timing(result)
                     try:
                         parsed = self.backend.parse_generation_response(result)
+                        if "branch_version" in req.metadata:
+                            from branch_hooks import validate
+                            validate(result["meta_info"], req.metadata["branch_version"],
+                                     len(parsed.output_tokens))
                     except ModelExecutionTimeoutError as exc:
                         return exc, "aborted"
                     if parsed.stop_reason not in (
@@ -1465,12 +1469,20 @@
                         )
                     record_server_timing(result)
                     gen_result = self.backend.parse_generation_response(result)
+                    if "branch_version" in req.metadata:
+                        from branch_hooks import validate
+                        validate(result["meta_info"], req.metadata["branch_version"],
+                                 len(gen_result.output_tokens))
                 except ModelExecutionTimeoutError as exc:
                     if generation_errors:
                         raise RuntimeError(
                             "Model timeout followed an uncertain generation HTTP attempt"
                         ) from exc
                     raise
+            if "branch_version" in req.metadata:
+                expected = req.metadata["branch_version"]
+                if str(request_version) != str(expected) or gen_result.stop_reason == "abort":
+                    raise RuntimeError("discard branch and restart from checkpoint")
             stop_reason = gen_result.stop_reason

             if (
```

### File · verify_port.py

```python
import ast, os, logging, torch, asyncio as aio, json, sys
from pathlib import Path
from types import SimpleNamespace as NS
root=Path(sys.argv[1])
sys.path.insert(0,str(root))
os.environ["SMOL_BRANCH"]="1"
os.environ["BRANCH_WORKER_ONLY"]="1"
import branch_workflow as bw
from demo import P,check_versions
def extract(path,name,ns):
    t=ast.parse((root/path).read_text())
    f,=[n for n in ast.walk(t) if isinstance(n,ast.FunctionDef) and n.name==name]
    exec("from __future__ import annotations\n"+ast.unparse(f),ns)
    return ns[name]
f=extract("areal/engine/fsdp_engine.py","_compute_logprobs_entropy",
          dict(os=os,torch=torch))
obj=NS(parallel_helper=NS(tp_size=1,sp_size=1))
torch.manual_seed(3)
x=torch.randn(4,400,requires_grad=True)
xlp,ent=f(obj,x,dict(input_ids=torch.tensor([[7,330,389,6]])))
z=x[:,[330,389]].div(2.5).log_softmax(-1)
torch.testing.assert_close(xlp[:2],torch.stack([z[0,0],z[1,1]]))
torch.testing.assert_close(torch.autograd.grad(xlp.sum(),x)[0],
                    torch.autograd.grad(z[0,0]+z[1,1],x)[0])
check=extract("areal/infra/workflow_executor.py","check_trajectory_format",
              dict(torch=torch,logging=logging,InteractionWithTokenLogpReward=type(None)))
oracle=json.loads(Path("oracle.json").read_text())
assert P==oracle["prefixes"]
bw.read_table=lambda *a:torch.tensor(oracle["expected"])
for name in ("CRR","BPO"):
    w=bw.BranchWorkflow(name,"http://offline")
    d=aio.run(w.arun_episode(NS(get_version=lambda:10),dict(batch_index=0,seed=7)))
    d.pop("rollout_reward")
    assert check(d)
    print(name,d["input_ids"].shape,d["loss_mask"].sum().item())
```
