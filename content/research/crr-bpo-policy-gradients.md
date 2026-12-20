---
title: 沙箱分支的得分差能直接用来训练智能体吗？从 CRR、BPO 到 AReaL 的策略梯度
description: 在同一决策点重跑代码修复任务，比较排除原动作和独立重采样对优势估计的影响，再用 PyTorch 检查动作边界和裁剪如何改变梯度。
lang: zh-CN
archiveDate: '2026-12-20'
publishedAt: '2026-12-20'
sources:
  - label: Counterfactual Rollout Replay
    url: https://arxiv.org/abs/2609.33875v4
    revision: v4
  - label: Branching Policy Optimization
    url: https://arxiv.org/abs/2607.14171v1
    revision: v1
  - label: areal-project/AReaL
    url: https://github.com/areal-project/AReaL
    revision: 8e1f26a1c94cec16552d9fd8cbcba776a99da1c2
---

> Agent 改了一行代码，后面又执行了 17 次工具调用，最终测试通过。我们能否回到改代码之前，换一种做法，让 Agent 自己把任务做完，再用两次结果的差异训练当时那一次决策？

| 研究信息 | 内容 |
| --- | --- |
| 整理日期 | 2026-12-20 · Research |
| 原始论文 | Li 等，[Counterfactual Rollout Replay](https://arxiv.org/abs/2609.33875v4)，简称 CRR。He 等，[Branching Policy Optimization](https://arxiv.org/abs/2607.14171v1)，简称 BPO |
| 承接问题 | [上一篇](../multi-agent-credit-assignment/)用 Fork 衡量消息、工具调用和中间发现的贡献。这一篇继续追问，同一个差值能否直接乘到模型的 logprob 上？ |
| 本地实测 | 16,384 组两步程序修复，比较四种估计量。另用 PyTorch CPU 验证动作边界、正负 Advantage 和裁剪梯度。完整代码内嵌附录 |
| 证据边界 | 第 5 节为作者报告。第 6、9 节为本地实验。Agent Infra 与 AReaL 接法是基于源码的移植设计，未运行真实模型、多机训练或 SWE-bench 复现 |
| 阅读路径 | 理解算法先看 1–4，判断投入看 5–6，实现 Rollout 和 Trainer 看 7–10 |

## 1. 先把同一条轨迹算两遍

假设一个缓存过期问题有两个缺陷。`age == ttl` 时应该失效，另一个缺陷在时间单位换算。Agent 先读代码、跑测试，再修改比较符，随后尝试修复换算。只有全部隐藏测试通过才得 1，否则得 0。

设在第三步生成动作前保存了 `C3`。表中每行从这个状态出发，后面的 Agent 都可以重新观察、思考、执行工具。

| 路径   | 第三步动作    | 后续行为         | 终局 |
| ------ | ------------- | ---------------- | ---: |
| 主干   | 改成 `>=`     | 修好换算         |    1 |
| 分支 2 | 只改换算      | 没有再检查边界   |    0 |
| 分支 3 | 先加边界测试  | 据此修好两个缺陷 |    1 |
| 分支 4 | 同样改成 `>=` | 漏修换算         |    0 |

**CRR** 如果只抽到分支 2 作为替代，第三步得 `1-0=+1`。如果抽到分支 3，第三步得 0。原动作相同的分支 4 不满足 CRR 的替代动作条件。

**BPO** 如果四行正好是同策略的四次独立采样，主干第三步得 `1-(0+1+0)/3=2/3`。分支 4 同样执行了正确的比较符修改，却得 `-2/3`。两个观测并不矛盾，后续策略还会犯错。若两个动作在同一状态下具有完全相同的 token 序列，它们在旧策略处的局部梯度正好可以抵消。

这就是过程监督的局限。一次分叉得到的是带噪声的决策评价。要回答“改成 `>=` 究竟有多好”，必须对后续的随机性取期望。

### 1.1 从终局 Reward 到 Advantage

令 `s_t` 为决策前完整状态，`a_t` 为一整个工具调用，`π` 为固定的采样策略。定义

```text
G_t = Σ_{j=t}^T γ^(j−t) r_j
Q^π(s,a) = E[G_t | s_t = s, a_t = a]
V^π(s) = E_{b ∼ π}[Q^π(s,b)]
```

只在终局打分且 `γ=1` 时，任意位置观察到的 `G_t` 都是最终分数。我们想估计 `A^π(s,a)=Q^π(s,a)-V^π(s)`，即选这个动作比按当前策略正常选一次，预期好多少。

| 层次 | 谁产生它 | 需要保存什么 |
| --- | --- | --- |
| 环境反馈 `r_t` | 测试框架、模拟器或 Verifier | 测试版本、输出、退出原因 |
| 后缀回报 `G_t` | Rollout Worker | 从哪个状态开始、如何继续、终止条件 |
| 局部对比 `Â_t` | 分支聚合器 | 事实回报、基线样本、选择规则、权重 |
| 更新项 | Actor | 动作 token 区间、旧策略 logprob、当前 logprob、掩码 |

论文标题中的过程奖励容易造成一个实现错误。若第三步已经算出 `G_3-G'_3`，再把它塞进环境奖励序列并计算一次 return-to-go，前两步也会收到这个差值。CRR 式 (3) 只替换第三步。BPO 则单独定义了向前传播的方式。**是否传播、传播给谁，属于算法定义。**

## 2. Sandbox 到底为算法提供了什么

沿用 Agent Infra 里的两层接口。Sandbox SDK 负责恢复一个可执行环境，Rollout SDK 负责恢复一次决策。这里的 Checkpoint 与定期保存模型权重的训练 Checkpoint 分开管理。

```mermaid
flowchart TD
    A["收到上一步工具结果"] --> B["提交事件并冻结决策前状态"]
    B --> C["主干采样并执行动作"]
    B --> D["保留状态句柄和前缀"]
    C --> E["主干结束并选择分叉点"]
    E --> F["按句柄创建隔离分支"]
    D --> F
    F --> G["替代动作或同策略重采样"]
    G --> H["根据新观察独立执行后缀"]
    H --> I["同版本 Verifier"]
    E --> J["主干回报与动作跨度"]
    I --> K["按决策聚合 Advantage"]
    J --> K
    K --> L["生成训练张量"]
```

### 2.1 Checkpoint 必须位于正确的一侧

先提交上一个工具的返回值，再保存 `s_t`，然后生成 `a_t`。如果已经生成了整段分析，只在执行工具前做快照，那么还要把对话游标回退到目标动作开始之前。保留“我决定把它改成 >=”再强制换工具调用，测到的是给定这段分析时的条件变化。要评价分析与调用的联合决策，快照必须更早。

| 状态 | 一个可恢复的实现 | 漏掉后的典型现象 |
| --- | --- | --- |
| Agent | 原始 token、消息游标、工具 schema、上下文压缩版本、剩余步数 | 分支读到主干后来的结论或获得额外预算 |
| Environment | 镜像摘要、可写层快照、工作目录、未提交文件、必要的运行进程 | 仓库相同，后台服务或 shell 变量却不同 |
| External | 数据库版本、共享文件版本、模拟时钟、按请求匹配的外部响应 | 主干写入的缓存给了某个分支提示 |
| Log | 有序事件、在途调用、消费位点、执行 epoch | 恢复后旧 worker 的迟到结果混入新分支 |
| Metadata | 策略版本、解码参数、采样流、评测器版本、父节点 ID | 算到的是模型更新或测试变化带来的差异 |

文件级 CoW 可以让子分支共享只读底层，写入独立 upper。已经打开的文件描述符、内存、TCP 会话和外接卷需要另行处理。对仅依赖仓库内容、每次从新进程运行测试的任务，文件快照加显式状态通常足够。对常驻解释器，可以序列化模拟器，或采用具备进程恢复能力的运行时。共享 DFS 要固定版本并隔离写路径，挂回同一个可写目录会破坏实验。

### 2.2 主干结束后才知道 Top-M，如何回到历史现场

论文伪代码中的 `snap(s_t)` 隐含了随机访问历史状态的能力。工程上有三条路线。

1. 每个决策边界保存轻量句柄，轨迹结束再释放没入选的版本。先用它验证正确性，按实际脏页和变更文件统计存储量。
2. 周期性做重快照，中间记录事件。恢复最近祖先后按原动作重放至目标点，比对文件、观察、历史和预算摘要。只在这段前缀强制重放，分叉后的动作必须重新采样。
3. 对不带间隔约束的 Top-k，保留候选堆和当前决策的临时快照。CRR 的语义 token 平均熵要等动作生成后才知道。BPO 的最小间距会导致候选互相排斥，在线只留 M 个可能漏掉最终入选点。

验收时先做 A/A。相同快照、固定动作流、固定环境随机数，检查观察、文件和终局。再做 A/B，分配独立的策略随机流。如果让所有子进程继承完全相同的采样器状态，BPO 的兄弟样本可能全部相同。对本来就随机的环境，应验证恢复后的条件分布，并记录是否采用配对随机数。

## 3. CRR 逐步拆解

原文见 [§3–4 和附录](https://arxiv.org/html/2609.33875v4)。CRR 保留原始 on-policy 轨迹，替代路径负责估计基线。Replay 在这里是从过去的环境状态重新执行。它不要求把旧版本模型的历史样本反复拿来训练。

### 3.1 先采主干，再决定把额外计算花在哪里

同一个 issue 采 `G=8` 条原始轨迹。记第 `i` 条的二值结果为 `R_i`，组均值为 `R̄=G^{-1}Σ_iR_i`。每条主干最多 50 次动作。对各个非终止工具调用，在 JSON grammar 约束下，求实际生成路径上语义 token 的平均分布熵 `H_t`。只保留 `H_t>0.4` 的步骤，再按下式取最多 4 个。

```text
S_t = H_t (1 + 0.6 w_t)
```

被动读取、定向测试、shell 含搜索、文件编辑对应 `w_t=0,0.25,0.75,1`，提交动作排除。一次平均熵 0.50 的编辑得 0.80，一次熵 0.70 的读取得 0.70。编辑优先的偏好是显式加入的。不能把采到的那个 token 的 `-log p` 当作完整分布熵。若推理引擎只能返回 top-k，需要记录近似方式和截断质量。

### 3.2 为什么第一步要换动作，后面又要放手

从 `s_t` 恢复，第一步用 `T_cf=0.7` 的受约束采样，整次调用与原动作相同就拒绝并重抽。之后回到原训练策略的温度 0.6，读取新工具结果并独立继续到终局。用 `q` 表示替代温度下完整动作的分布。

```text
q_{¬a}(b | s) = q(b | s) 𝟙[b ≠ a] / (1 − q(a | s))
```

若 `q(a)=0.99`，理想拒绝采样平均要生成 100 个完整候选。生产实现应记录重试上限及失败状态。没有合法候选、执行基础设施失败、正常执行后测试失败是三种不同结果。前两者不能直接写成 0 分。对 JSON 做语义去重也会改变分布，需要单列实验。

### 3.3 用覆盖操作实现论文式 (3)

```text
Â_{i,t}^CRR = R_i − R̃_{i,t}    若 t ∈ I_i
            = R_i − R̄          若 t ∉ I_i
```

假设八条主干中有三条成功，`R̄=0.375`。某条成功主干选中了第 2、3 步，替代回报分别为 1 和 0。

| 步骤               | 读文件 | 运行测试 |  编辑 |  提交 |
| ------------------ | -----: | -------: | ----: | ----: |
| 原始中心化得分     |  0.625 |    0.625 | 0.625 | 0.625 |
| 当前步骤的替代回报 |   未选 |        1 |     0 |  未选 |
| 最终 Advantage     |  0.625 |    **0** | **1** | 0.625 |

实现时先填满组中心化值，再按已完成的分叉索引覆盖。`if delta` 会把合法的 0 当成缺失。原文这里没有除以组标准差。失败主干遇到成功替代时得到 `-1`，两个都失败时得到 0。替代动作没有直接的策略梯度，不能仅凭这一次比较就把它作为正样本训练。

### 3.4 这到底是不是无偏的 Advantage

在事先指定的状态与动作下，独立后缀给出

```text
E[Â | s,a] = Q^π(s,a) − E_{b ∼ q_{¬a}}[Q^π(s,b)]
```

它准确对应“换成提议分布下另一个动作”的对比。即使先忽略温度差，令 `q=π`，仍有

```text
Σ_{b ≠ a} [π(b) Q_b / (1 − π(a))] = (V − π(a) Q_a) / (1 − π(a))
E[Â | s,a] = (Q_a − V) / (1 − π(a))
```

普通策略梯度中，可以减掉只依赖状态的基线，因为 `Σ_aπ(a)∇log π(a)=0`。这里基线依赖被排除的动作，高概率动作受到更大的缩放。只在上述同温、完整动作分布一致、固定点条件下，乘回 `1-π(a)` 才有这个简单修正。它不解决温度变化、轨迹筛选或后续裁剪的影响。第 6 节直接测量这个区别。

## 4. BPO 把同一状态下的决策组成一组

原文见 [§4、Algorithm 1、定理 1–2](https://arxiv.org/pdf/2607.14171v1#page=5)。先生成一条主干，在每个决策边界计算第一个 token 的分布熵，选出相隔至少 64 tokens 的高熵点。CRR 观察整次调用中的语义 token，BPO 只观察起始分布。如果每个工具都以同一个 JSON 起始符开头，后者可能缺少区分度。接入新模板前应先画熵的直方图，检查实际选中了哪里。

### 4.1 一棵树到底要跑多少次

```mermaid
flowchart TD
    P["共享前缀"] --> S["第 2 步状态"]
    S --> A["原动作与主干后缀"]
    S --> B["兄弟 2 · 回报 0"]
    S --> C["兄弟 3 · 回报 1"]
    A --> T["第 5 步状态"]
    T --> D["主干结束 · 回报 1"]
    T --> E["兄弟 2 · 回报 0"]
    T --> F["兄弟 3 · 回报 0"]
```

这里只在主干上选点。`M=2,K=3`，每个点包括一个已执行的主干样本，再新跑两个。共 `N=1+M(K-1)=5` 个叶子。第 2 步使用 `[1,0,1]`，第 5 步使用 `[1,0,0]`。两个 1 来自同一个主干终局。不能把两组视作六个独立任务，也不能把第 5 步的两个额外叶子再次算成第 2 步的独立兄弟。

### 4.2 局部 Advantage 如何计算

对固定的 `s_t`，兄弟们独立地从相同策略采样并执行到结束。重复动作有效。式 (3) 的 leave-one-out 基线把自己排除在均值之外。

```text
L_{t,k} = G_{t,k} − (Σ_{j ≠ k} G_{t,j}) / (K − 1)
        = K / (K − 1) × (G_{t,k} − Ḡ_t)
```

| 分叉点  | 回报    | 各自的其他分支均值 | 局部 Advantage |
| ------- | ------- | ------------------ | -------------- |
| 第 2 步 | 1, 0, 1 | 0.5, 1, 0.5        | +0.5, −1, +0.5 |
| 第 5 步 | 1, 0, 0 | 0, 0.5, 0.5        | +1, −0.5, −0.5 |

两个强校验条件是 `K≥2`，以及每个完整组 `Σ_kL_{t,k}=0`。全成功或全失败出零很正常。若某个兄弟因机器故障丢失，先原版本重试。直接删除慢分支可能系统性偏向短动作。

**为什么固定点上成立？** 给定本分支的动作，其他兄弟的期望仍是 `V^π(s_t)`。因此 `E[L_{t,k}| s_t,a_{t,k}]=Q^π(s_t,a_{t,k})-V^π(s_t)`。如果强制每个兄弟都选不同的调用，就丢掉了这个条件。

**方差降低来自哪里？** 令 `σ_s^2=Var(G| s)`。在同状态独立采样下，单个 `L_k` 对动作和后缀共同取方差，得到 `σ_s^2 K/(K-1)`。从任务起点分别采样，还会混入不同前缀到达不同状态的差异。用全方差公式，`Var(G)=E_s[σ_s^2]+Var_s[V(s)]`。在相同深度、终局回报、相同状态分布、同宽 LOO 的比较中，共享前缀消掉第二项造成的组内差异。固定某个特别困难的状态则未必更稳定。把 `K` 从 2 增至 4，系数从 2 降至 1.333，增到 8 只再降至 1.143。扩大宽度仍消不掉当前样本自身的后缀噪声。

### 4.3 向前传播为什么比局部估计难

按式 (4)，沿一条指定路径 `τ`，更早动作 `u` 收到

```text
A_u(τ) = Σ_{t ∈ B(τ), t ≥ u} λ^(t−u) L_{t,k(τ)}
λ = 0.95
```

沿图中的主干，第 5 步为 1，第 4 步为 0.95，第 2 步为 `0.5+0.95^3=1.357375`，第 1 步为 `0.95 × 0.5+0.95^4=1.28950625`。指数按决策步计算。这个 `λ` 衰减的是未来分叉点的比较信号，与从价值函数构造 TD 残差再求 GAE 的过程不同。

**原文有一处影响实现的歧义。** 式 (4) 文字使用包含某个动作的唯一路径，式 (5) 又描述树中每个状态动作贡献一次，并讨论后代叶数的权重。共享前缀通常属于多条根到叶路径。若只有一个分叉点，前缀在所有兄弟上复制，等权相加得到 `λ^{t-u}Σ_kL_{t,k}=0`。如果只取主干路径，通常非零。裁剪后分别算损失再合并，甚至不等于先合并 Advantage 再裁剪。最后一次分叉之后，若无后续分叉，按空和处理则没有该项策略信号。

建议把实现明确拆成三个可独立对照的版本。

| 版本 | 贡献给 Actor 的位置 | 要验证的问题 |
| --- | --- | --- |
| Local-only | 只训练每个分叉点的 K 次动作，其他 token 作上下文 | 先验证式 (3)，对应 `λ=0` 的局部极限 |
| Backbone propagation | 主干每个位置按上述主干路径求和，兄弟只训分叉动作，尾部空和为零 | 显式选定前缀所有者，避免重复，属于本文提出的实现约定 |
| Leaf-path | 每个叶子保留一条路径，标明前缀权重和聚合时机 | 观察前缀信号抵消、叶数改变权重的影响 |

对第二种实现，主干可用反向递推 `A_u=L_{u,1}+λ A_{u+1}`，未选点令 `L_{u,1}=0`，末尾初始化为 0。不能把三种实现都标成原论文完整复现。定理 1 的条件是固定点上的独立采样。事后按整条主干熵排名会依赖未来状态，保留的主干样本可能经过选择。若要单独验证定理，可预先指定步号，或在已选状态重新采 K 个全新样本并单列额外成本。

### 4.4 两种算法的最小实现契约

| 维度 | CRR | BPO |
| --- | --- | --- |
| 比较对象 | 实际动作与另一个动作 | 同状态下 K 次策略采样 |
| 允许相同动作 | 替代提议排除原动作 | 允许，强制去重会改变基线 |
| 哪些动作参与更新 | 原始轨迹 | 各兄弟的分叉动作，以及按传播规则处理的前缀 |
| 训练数据的分组键 | 主干按任务组，替代按主干与步骤关联 | 按具体的决策前快照与策略版本 |
| 最易犯错 | 用差值叠加默认组优势 | 把同一 prompt 的所有叶子一起求均值 |
| 主要工程成本 | 执行替代后缀，替代样本无需进 Actor 反传 | 除了后缀采样，还要组织树、处理共享前缀和梯度权重 |

## 5. 原论文的实验能告诉我们什么

### 5.1 CRR 的结果要按三种预算分别读

[原文表 1–3、表 7、表 15–16](https://arxiv.org/html/2609.33875v4)。Qwen3-14B 非思考模式，SkyRL-Agent 与 SWE-MiniSandbox，LoRA rank 128，学习率 `5 × 10^{-6}`，clip 0.2，KL 系数 0.04。主比较每次 24,000 条事实轨迹、4,000 次更新。下表为三种子 greedy pass@1，单位为百分比。

| 方法         | SWE-bench Verified | SWE-bench Live |    SWE-rebench |
| ------------ | -----------------: | -------------: | -------------: |
| Vanilla GRPO |         36.4 ± 0.8 |     31.1 ± 1.1 |     27.9 ± 1.2 |
| SWE-Trace    |         39.1 ± 0.7 |     33.7 ± 1.0 |     30.2 ± 1.1 |
| CRR          |     **41.7 ± 0.6** | **35.9 ± 0.9** | **32.6 ± 1.0** |

1. **相同主干数量。** Verified 提高 5.3 个百分点。GRPO 用 188 H100·h，CRR 用 321，其中主干 164、反事实池 133、Learner 24。额外开销约 70.7%。标题里的 free 可以理解为省去单独标注过程或训练 PRM 的需求，生成、测试和等待仍有成本。
2. **相同运行时间。** 同一 8×H100 节点跑到 40.125 小时，延长训练的 GRPO 已完成 37,824 条、6,304 次更新，Verified 为 36.7%，CRR 为 41.7%。
3. **相同短预算。** 各 48 H100·h、三种子，GRPO 为 33.3 ± 0.7，使用更优分支替换轨迹的 Search-Select 为 34.4 ± 0.8，CRR 为 36.2 ± 0.6。这个对照更直接地检验了“把 Fork 用在信用分配上”的价值。

另一个单种子成本敏感性实验很值得 Infra 团队重视。相同 48 H100·h 下，快照、恢复与重放成本依次乘 1、2、4，CRR 为 36.2%、34.8%、33.2%，该对照中的 GRPO 为 33.4%。最后一档已经没有观察到收益。这是该实验的成本交叉点，不能外推为所有沙箱的阈值。

作者还对候选任务的标准补丁换随机种子与测试顺序运行三次，因结果不一致过滤掉 SWE-Gym 的 6.8% 和 SWE-rebench 的 9.4%。这只能过滤一部分不稳定性，无法保证任意生成补丁都稳定。

### 5.2 BPO 的收益由哪些因素组成

[原文 §5，表 1–4](https://arxiv.org/pdf/2607.14171v1#page=9)。下表取 Qwen2.5-7B、三种子。WebShop 使用属性匹配的连续奖励，ALFWorld 通过序列化模拟器保存状态，SWE-bench Verified 采用按仓库的 Docker 环境和 overlayfs、最多 25 次工具调用。不同模型、脚手架和预算下，不宜用这里的 29.8 与 CRR 的 41.7 给算法排名。

| 方法    |        WebShop |       ALFWorld | SWE-bench Verified |
| ------- | -------------: | -------------: | -----------------: |
| GRPO    |     62.1 ± 1.4 |     60.5 ± 2.0 |         24.0 ± 1.1 |
| VinePPO |     63.5 ± 1.6 |     61.2 ± 2.3 |         25.1 ± 1.2 |
| BPO     | **67.8 ± 1.3** | **66.4 ± 1.9** |     **29.8 ± 1.0** |

- WebShop 的 `K=2,4,8,16` 分别为 64.8、67.8、67.9、66.5。4 和 8 的均值只差 0.1，证据不足以认定 8 更优。
- 选择最低熵、随机、等距、最高熵位置分别为 60.8、64.5、65.2、67.8。高熵有用，但高熵也可能来自无关的自然语言措辞，需要检查实际动作多样性。
- 作者报告将传播关掉会掉 1.8–2.4 个百分点。SWE-bench 上满足 `max|A|>0.1` 的训练步占比从 71% 增至 94%。该指标应与梯度和留出集分数共同观察。

| 环境 | 每点快照 | 平均 Rollout | 达到 GRPO 最终成绩的小时数，BPO / GRPO |
| --- | --: | --: | --: |
| WebShop | 42 ms | 11.4 s | 8.2 / 13.5 |
| ALFWorld | 138 ms | 9.1 s | 11.4 / 17.0 |
| SWE-bench Verified | 1,920 ms | 182 s | 47.6 / 74.1 |

表 4 的硬件是 8×A100。以 SWE 为例，`4 × 1.92/182≈4.22%` 只计算四次快照，没计入十二条额外后缀生成。另两行若也代入 `M=4` 会得到约 1.47% 和 6.07%，与表中 0.6% 和 2.4% 不同。缺少每环境实际有效分叉点分布时，不宜从表中反推统一开销。

**预算核查。** §5.1 一处写基线 `N=8`，另一处说明 `M=4,K=4` 得 13 后再下采样，另举 `M=2,K=4` 得 7。7 与 8 不相同，13 如何下采样也直接影响组完整性。表 2 的 `K=1` 无法使用式 (3)。复现实验应公布实际完成的组宽、每个状态的返回数和丢弃规则。若希望精确配平 8，可以使用一个宽 5 和一个宽 4 的点，共 `1+4+3=8`，分别计算 LOO。这是新的实验设计。

## 6. 本地实验 A · 把期望值、分支得分和真实梯度对齐

### 6.1 为什么先做一个可以精确求解的环境

如果直接跑大模型，测得 +0.8 时很难知道它估对了什么。这里把第 1 节的两个缺陷缩成两个 Python 函数。每条后缀从同一份序列化状态恢复，动态生成受控的两个函数，执行六个逻辑检查，任一不通过则失败。四个 Linux fork 工作进程批量执行，每条路径用独立反序列化的对象隔离。没有为每条路径创建容器。

1. 第一步给 `f(x)` 选比较符，按 `>、>=、==、<` 排列的策略概率为 `[0.1,0.6,0.2,0.1]`，目标是 `x >= 1`。
2. 第二步以 0.8 概率修复 `g(x) = 2*x + 1` 的偏移。第二步不再改第一步。这是带随机性的简化后续策略。
3. 因此 `Q=[0,0.8,0,0]`，`V=0.48`。正确动作的真实优势为 `0.32`，任何错误动作均为 `-0.48`。
4. 设正确动作的 softmax logit 为 `z`。此时 `∂ J/∂ z=0.8 × 0.6 × 0.4=0.192`。单个样本对这个坐标的梯度估计为 `g=(𝟙[a=正确]-0.6)Â`，方向取最大化期望回报。

用同一主样本配一个排除原动作的替代样本、七个普通同策略样本。不同算法复用对应子集以减少比较噪声。CRR 仅测试被选点且两种温度相同，BPO 只取第一个兄弟作为观测对象。这里没有 Top-k、KL、PPO 多轮更新或大模型。每组实际执行 9 条路径，共 147,456 次终局评测，主路径通过率 47.8516%。

### 6.2 实测数据

| 第一动作的估计方式 | 正确动作平均 A | 选 `>` 平均 A | A 非零 | 平均梯度 | 单样本梯度标准差 | 均值标准误 |
| --- | --: | --: | --: | --: | --: | --: |
| 排除原动作，CRR 简化版 | 0.79449 | −0.54081 | 70.30% | 0.32610 | 0.22592 | 0.00177 |
| 同状态 BPO，K=4 | 0.31560 | −0.48162 | 87.30% | 0.19079 | 0.20503 | 0.00160 |
| 含自身的组中心化，G=8 | 0.27509 | −0.42453 | 99.26% | 0.16704 | 0.15306 | 0.00120 |
| 同状态 BPO，K=2 | 0.31171 | −0.46729 | 49.69% | 0.18866 | 0.28595 | 0.00223 |

**第一行为什么偏大？** 正确动作被排除后，替代一定错，期望差为 `0.32/(1-0.6)=0.8`。选 `>` 时是 `-0.48/(1-0.1)=-0.5333`。把四个动作的条件均值分别乘以概率与得分函数，理论梯度为

```text
0.6(0.4)(0.8) + 2(0.1)(−0.6)(−0.48/0.9)
  + 0.2(−0.6)(−0.48/0.8) = 0.328
```

0.32610 接近自己的估计目标 0.328。若拿 0.192 作为唯一标准，就误读了这次对照。多个动作分别被不同倍数缩放，一般也不能只靠调学习率消除差异。

**第三行为什么几乎步步有信号，却低于目标？** 包含本样本的组均值带来 `(G-1)/G` 缩放，理论值是 `0.192 × 7/8=0.168`。这里所有样本共享同一个决策状态，因而有简单的缩放关系。实际 CRR 未选步骤的基线来自任务起点，不能据此把它解释成每个中间状态的价值。

**第二行与第四行怎么选？** K 从 2 变 4，单个主样本的梯度标准差降低约 28%，额外后缀数从 1 增至 3。这项测量没有利用其他兄弟的全部梯度，也未固定总计算量。实际训练要按任务或整棵树做聚类统计，不能把共用基线的兄弟视为独立样本来缩窄误差条。

## 7. 在 Agent Infra 中落地一次完整的分叉

### 7.1 分清三条数据路径

```mermaid
flowchart TD
    W["Workflow 与主干执行器"] --> S["Sandbox 快照与版本化存储"]
    W --> R["原始事件和 token 轨迹"]
    R --> C["选择器和分支调度器"]
    S --> F["恢复后的独立 Worker"]
    C --> F
    F --> I["固定版本的 SGLang 推理"]
    I --> F
    F --> V["独立 Verifier"]
    W --> V
    V --> J["按组等待并聚合"]
    R --> J
    J --> D["Train Batch 与审计记录"]
    D --> A["AReaL Actor"]
    A --> P["发布新版本"]
    P --> I
```

**状态路径**负责快照和恢复。**评估路径**负责跑出可审计的回报。**训练路径**只消费已经完整关联的动作和分数。梯度计算期间不向 Sandbox 发送 RPC，否则一个慢测试就可能阻塞整个数据并行组。

推荐用下列字段在对象存储和元数据服务中保存事实。字段名是本文的接口建议。

| 记录 | 主要字段 | 必要约束 |
| --- | --- | --- |
| Root | `prompt_id, group_id, rollout_id, policy_version, verifier_rev` | CRR 的 G 条事实轨迹只能按同一采样组聚合 |
| Decision | `node_id, parent_id, checkpoint_ref, prefix_hash, action_start, action_end, entropy` | 区间为原始 token 的左闭右开区间，不能重分词猜位置 |
| Branch | `node_id, sibling_id, proposal_id, rng_stream, attempt, epoch, status, G` | 重试幂等，迟到结果不得覆盖新一轮 |
| Credit | `node_id, sibling_id, method, baseline, A_local, A_final, support, weight` | 允许有效 0，区分未入选、缺失、失败 |
| TrainingView | `input_ids, attention_mask, loss_mask, logprobs, turn_ids, token_rewards, rewards` | 与原始轨迹分离，保存构造版本，支持离线重算 |

### 7.2 聚合器如何写

以下是纯 Python 核心。输入前必须检查所有终局有效、策略与评测器版本一致、分叉快照一致。`completed` 只含已成功完成评测的选中位置。机器故障应先执行事先约定的失败策略，不能在这里静默丢掉。

```python
def crr(group_returns, i, n_actions, completed):
    y = group_returns[i]
    out = [y - sum(group_returns) / len(group_returns)] * n_actions
    for t, alt in completed.items():
        assert 0 <= t < n_actions
        out[t] = y - alt
    return out

def bpo_local(returns):
    k = len(returns)
    assert k > 1
    total = sum(returns)
    a = [(k*g-total)/(k-1) for g in returns]
    assert abs(sum(a)) < 1e-6
    return a

def backbone_only(n_actions, local_main, decay=.95):
    out, carry = [0.] * n_actions, 0.
    for u in reversed(range(n_actions)):
        carry = local_main.get(u, 0.) + decay*carry
        out[u] = carry
    return out

assert crr([1,1,1,0,0,0,0,0], 0, 4, {1:1,2:0}) == [.625,0,1,.625]
assert bpo_local([1,0,1]) == [.5,-1,.5]
assert abs(backbone_only(5, {1:.5,4:1})[0] - 1.28950625) < 1e-8
```

对 CRR，父组先收齐 G 条终局，再把替代结果按 `(rollout_id, node_id)` 关联。每条事实轨迹只发一次。对 BPO Local-only，每个节点生成 K 条“前缀上下文 + 本次动作”的训练视图，后缀只用来评估。若同一个主干承载多个训练动作，也可合到一行，必须保留原始行为概率和动作边界。不要额外训练一次完整主干。

### 7.3 如何在异步训练中维持同策略

一次训练版本 v 在 SGLang 采完主干，等 Sandbox 恢复时服务可能已经切到 v+1。若此时再采兄弟，BPO 基线近似的是另一策略下的回报，CRR 也同时改变了后续策略。只在当前动作上做一次重要性修正无法纠正整个后缀。

首版建议一个采样窗口内冻结权重，等所有组完成后更新。异步版可对版本设租约、由独立推理副本保留旧权重，或在超时后丢弃整组并记录删失率。不要让正在等待组内其他成员的 Rollout 占满全部并发槽。可以先收集根任务，再用独立队列跑分支，最后由收集端做 join。优先监控最慢分支、队列等待和过期组占比。

如果把上篇的多 Agent 消息作为动作，快照还要包括所有接收者的邮箱、未投递消息、共享知识库和已排队工具调用。替换消息后，接收者要重新决策。用静默替代一条消息可以衡量发信价值，但只有静默确实来自目标基线分布时，才可直接套用对应的策略梯度解释。

## 8. 从 AReaL 源码走到 Actor

以下固定 [AReaL 代码版本 8e1f26a1](https://github.com/areal-project/AReaL/tree/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2)。接入点按该版本的调用顺序描述，两篇论文均不提供这里的 AReaL 配置。

### 8.1 哪一层负责什么

| 顺序 | 源码入口 | 对接动作 |
| --- | --- | --- |
| 1 | [workflow_api.py 第 14–41 行](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/api/workflow_api.py#L14-L41) | 核对逻辑 rollout 与 tensor 行的关系。一次旧版 `arun_episode` 可产生多行，但仍算一个逻辑 rollout |
| 2 | [rl_trainer.py 第 1166–1224 行](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/rl_trainer.py#L1166-L1224) | 可选重算 logprob，再执行 `actor.compute_advantages`、`actor.ppo_update`。建议在分发至 Actor 前完成跨轨迹聚合 |
| 3 | [actor.py 第 445–474 行](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/actor.py#L445-L474) | 构造 AdvantageInputs，调用计算管线，校验并写回结果 |
| 4 | [advantage.py 第 388–505 行](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/advantage.py#L388-L505) | 将原 token 坐标转成 next-token 预测坐标，处理旧概率、截断和局部得分 |
| 5 | [advantage.py 第 542–576 行](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/advantage.py#L542-L576) | 得到默认优势后调用 `process_adv_shaping`，可在此返回最终分支优势 |
| 6 | [loss.py 第 263–316 行](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss.py#L263-L316) 与 [注册逻辑](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss.py#L354-L397) | 自定义命名损失收到 `outputs, batch, mask`，必须返回同形状、可反传的逐位置张量 |
| 7 | [turn_utils.py 第 49–80 行](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/turn_utils.py#L49-L80) 与 [loss_reduction.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss_reduction.py#L159-L170) | 按 turn 对齐，使用有效长度倒数加权，避免同一个动作的损失重复累计 |

**关键接缝是分组。** 不要默认同一任务的八行会一起到达某个 GPU。先在 Workflow 外围的收集端按原始 ID 完成组聚合，再切分 batch。如果接入现有 Trainer，可在已经拿到完整 rollout 数据、尚未执行分片或微批调度的协调端加适配层。若数据已经分片，需先交换节点 ID 和回报等小元数据，再把对应结果发回原行。保持完整 trace 在存储端，避免跨卡搬运所有环境快照。

### 8.2 一次移位就够了

令一行原始 token 为 `[BOS,a,b,OBS,c,d,EOS]`。`a,b` 属于第一个工具调用，`c,d` 属于第二个，假设 EOS 由框架补入。这里用简化符号表示 token。

| 字段               |   0 |   1 |   2 |   3 |   4 |   5 |   6 |
| ------------------ | --: | --: | --: | --: | --: | --: | --: |
| input_ids 对应内容 | BOS |   a |   b | OBS |   c |   d | EOS |
| 原始 loss_mask     |   0 |   1 |   1 |   0 |   1 |   1 |   0 |
| 原始 turn_ids      |  −1 |   0 |   0 |  −1 |   1 |   1 |  −1 |
| 原始 token_rewards |   0 |   1 |   1 |   0 |  −1 |  −1 |   0 |
| 对齐后 loss_mask   |   1 |   1 |   0 |   1 |   1 |   0 |   0 |
| 对齐后 advantages  |   1 |   1 |   0 |  −1 |  −1 |   0 |   0 |

位置 0 的 logits 预测 a，位置 3 的 logits 预测 c。OBS 作为输入可以参与后续预测，模型不需要学习生成 OBS。采样端按原 token 坐标填充 `logprobs`、`loss_mask`、`token_rewards` 和 `turn_ids`，第一个 token 必须屏蔽。管线会将前面三项按预测位置处理，损失函数中的原始 `turn_ids` 还需对齐一次。开启 `recompute_logprob` 时，重算的 `prox_logp` 已对齐，不能再移。

### 8.3 通过 process hook 做替换

这是调试用的 Actor 配置片段，前提是先把 G 组中心化或 BPO 传播等全部算完，按动作广播至每个有效 token。`rewards` 依然保存每行终局分数，单独做监控。附录 B 的 `fork_hooks.py` 需要在所有 Actor Worker 上可导入。

```yaml
actor:
  token_rewards_as_adv: true
  reward_norm: null
  adv_norm: null
  kl_ctl: 0.0
  recompute_logprob: false
  use_decoupled_loss: false
  enable_tree_training: false
  advantage:
    process_adv_shaping:
      implementation: fork_hooks.replace_adv
  losses:
    branch_policy:
      implementation: fork_hooks.action_loss
      kwargs: { eps: 0.2 }
      reduction: turn_mean
```

- `token_rewards_as_adv=true` 让已对齐的局部分数直接进入 process 阶段。设为 false 会走另一条将过程奖励折入估计器的路径。仅打开这个开关仍不能保证覆盖默认优势，附录函数明确返回 `token_local_rewards`。
- 保持 `mask_no_eos_with_zero` 的行为与任务终止协议匹配。若此开关打开，标为截断的行在 hook 之前就可能被清零。用真实的 `is_truncated` 区分超长、正常停止和基础设施中断。尤其不要把人为切到分叉动作末尾的训练视图误判为模型超长。
- 本方案仅替换 Actor 的 `advantages`，不改 `returns` 和 `total_rewards`。首版采用无 Critic 设置。若还需训练价值网络或彻底改写回报，走 [完整 compute 接口](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/advantage.py#L192-L237)，返回符合契约的 AdvantageResult，不能同时配置完整计算和分阶段覆盖。
- 命名损失替代隐式旧目标。先关闭 KL 验证策略项，之后应独立加回参考策略正则并检查其梯度。仅打开 `kl_ctl` 后又覆盖默认优势可能丢掉 KL 信号。完整分布 KL 需要相应的分布信息，单个采样 token 的 logprob 差不能直接充当可微的精确 KL。论文 CRR 的系数为 0.04，BPO 为 0.05，损失归一化不同会改变相对权重。
- 这里的树是采样关系。[该版本命名损失](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss.py#L384-L386) 在 `enable_tree_training` 下只支持 `token_mean`。先平铺上下文，关闭树训练优化。让一个可训练 turn 精确对应一个动作，未参与训练的位置 ID 设为 −1。若一次回复包含多次调用，必须拆分动作 ID。

## 9. 本地实验 B · 同一份 Advantage 为什么能产生不同梯度

### 9.1 两种裁剪不等价

CRR 式 (4) 明确写出整次调用概率是生成 token 条件概率的乘积。设动作 `t` 的可训练 token 集合为 `I_t`，旧概率来自生成动作的策略，分母和 Advantage 都停梯度。

```text
d_t = Σ_{j ∈ I_t} (log p_{θ,j} − log p_{old,j})
ρ_t = exp(d_t)
```

```text
ℓ_t = −min(ρ_t Â_t, clip(ρ_t, 1−ε, 1+ε) Â_t)
```

BPO 式 (5) 也写成动作比率。用于语言动作时，本文按联合概率实现。对照 [AReaL 默认 policy loss 参数](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss_functions.py#L21-L78)，token 级比率是常见默认项。把相同 A 写到所有 token 只对齐了优势，没对齐比率。用动作内平均 logprob 差再取指数得到几何平均，也改变了目标。

假设两个动作都长 2 个 token，每个 token 的新旧比都为 1.10，`ε=0.2`。动作比为 1.21。下表是附录 B 对新 logprob 的实际求导结果，动作目标对两个动作取均值，token 目标对四个 token 取均值。

| 动作 | A | 整动作损失，未约简 | 整动作模式每个 token 的梯度 | token 模式每个 token 的梯度 |
| --- | --: | --: | --: | --: |
| 第一个 | +1 | −1.20 | **0** | −0.275 |
| 第二个 | −1 | +1.21 | **+0.605** | +0.275 |

正优势已经超过上限，整动作不再推动概率增大。负优势时，概率变大是坏方向，仍保留梯度让梯度下降把概率推回去。大小差异还包含两个目标的分母区别。把真实比率先直接 clamp 再乘 A 会把第二行也错误地截断。

### 9.2 返回 token 形状，为什么没有把动作乘上长度

附录 B 对每个动作用 `scatter_add` 聚合 logprob 差，再用 `gather` 把同一动作损失放回所有有效位置。`turn_mean` 对每个位置乘 `1/|I_t|`，加总得到一份动作损失。这里权重用来抵消损失广播的次数，动作内部的 logprob 仍然求和。

额外检查直接加载固定提交的 [turn_utils.py](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/turn_utils.py)。把长度 1、3、2 的三个动作放在两行，动作优势分别为 +1、−1、+1，令新旧概率一致。实测权重分别为 `[1]`、`[1/3,1/3,1/3]`、`[1/2,1/2]`，共检测到三个 turn，所有有效位置满足 `∂ℓ/∂log p_j=-A_t/3`。这一步使用了真实的两个工具函数和本文的损失函数，没有启动完整 AReaL。

注意论文写的是轨迹或树内求和，再对轨迹或树取期望。这里对有效动作取均值。同批内二者相差“动作数 / 根任务数”的整体尺度。要精确复现按根平均的求和目标，需按全局统计恢复该系数，或实现以根数为分母的 reduction。不同树大小、批次、数据并行分片和 KL 权重都会使这个差别变得重要。

### 9.3 接入真实推理服务前的四个检查

1. **概率口径。** 是否对 grammar mask、温度、top-p 和截断做了同一套归一化？用冻结权重对同一前缀计算新旧概率。若第一次更新前大量比率远离 1，先排查推理与训练概率。仅记录采样 token 的 logprob 一般不足以恢复任意约束下的归一化常数。
2. **动作完整性。** 不允许 context packing、版本掩码或微批拆分切掉半个动作后计算联合比率。附录只覆盖二维、未打包、完整动作，遇到不匹配会报错。对于一维 packed 后端，先按序列边界复原或构造全局唯一 segment ID，避免两行的 turn 0 被合并。
3. **长动作数值。** 在 FP32 累积 logprob 差，按动作长度分桶记录 log-ratio 分位数、非有限值和 clip fraction。不要静默把溢出改成 0。对优势为负的大比率，PPO 的 min 仍可能选到未截断项。
4. **学习支持集。** `A=0` 仍是已评价样本。不能用 `A!=0` 生成 loss_mask，否则会改变分母。本文示例不含熵奖励、异步拒绝采样、MoE 路由重放或独立 KL 项。实际引入时逐项对照，避免同时更换采样和损失。

## 10. 建议怎样做第一轮训练实验

如果已有自研 Sandbox、SGLang 和 AReaL，建议先在一小批可重复执行的代码任务上跑通 CRR 的单点覆盖，再做 BPO 局部估计。两条路线共用快照、验证器和动作比率代码，可以把差异限制在采样与聚合上。

| 阶段 | 固定内容 | 改变内容 | 首要验收项 |
| --- | --- | --- | --- |
| 0 · 一致性 | 镜像、策略、输入与动作流 | 原环境 / 恢复环境 | 前缀摘要、观察和终局差异逐条可解释 |
| 1 · 离线算分 | 同一状态与后缀样本池 | 排除原动作 / 同策略 LOO / 含自身均值 | 条件均值、梯度偏差、兄弟和为零 |
| 2 · Actor 单步 | 同一序列与旧概率 | 默认 token clip / 联合动作 clip | 初始比率、mask、手算梯度、损失分母 |
| 3 · 小规模训练 | 同模型和测试集，匹配 GPU 小时 | GRPO / Search-Select / CRR / BPO Local | 留出集 pass@1、达到目标的用时、失败类型 |
| 4 · 传播与扩容 | 相同主干选择器与版本策略 | 前缀传播规则、K、M、Worker 数量 | 根任务梯度、队列 p95、吞吐、分叉收益饱和点 |

### 10.1 先做一次容量估算

假设 8 条主干，每条 25 步，每条选 4 个位置，分叉后平均剩 10 步，忽略拒绝重采样和验证。常规采样为 200 步。CRR 多出 `8 × 4 × 10=320` 步，共 520 步。BPO 若也跑 8 条主干、每点 K=4，则多出 960 步，共 1,160 步。这个例子固定主干数，**不是**论文的同预算对照。共享前缀能省去重走前半程，却不能省掉新分支里的工具执行和解码。

建议把总工作量拆成主干生成、替代首动作重试、分叉后续生成、环境恢复、Verifier 和 Learner。分别记录 GPU 秒、CPU 秒、脏数据字节和端到端时间。并行能缩短关键路径，不能从设备总量中扣掉重叠的部分。跨方案同时报告单位 GPU 小时完成的根任务数，以及固定时间下的留出集表现。

### 10.2 如果只能先做一个接口

优先提供 `fork_and_continue(checkpoint_ref, intervention, policy_version, rng_stream, budget)`。调用方必须明确本次是排除原动作、从原策略重采样，还是强制干预。返回结构至少包含 `first_action, trace_ref, return_to_go, terminal_status, verifier_rev, cost`。把比较规则留给聚合器，未来可以在同一套基础设施上分别做归因、数据筛选和策略训练。

最终验收问题是，能否从一个发生了参数更新的 token 反查到它所属的动作、决策前状态、对照分支、最终测试结果、优势公式和实际损失权重。只有这样，遇到收益下降时，才能分清是快照污染、比较对象变化，还是训练目标写错了。

---

## 附录 A · 完整的两步修复实验

保存为 `forklab.py`，在 Linux 上使用 `python3 forklab.py`。实测 Python 3.12.16，标准库即可。固定 256 个任务块种子，每块 64 组。输出各列依次是列编号、正确动作与第一种错误动作的条件平均优势、非零率、梯度均值、标准差、标准误。代码仅执行脚本内部写死的操作符和函数模板。

```python
import os, random, pickle, statistics as st
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import get_context

p = [.1, .6, .2, .1]
ops = ['>', '>=', '==', '<']
snap = pickle.dumps(dict(op='>', offset=1, history=['test failed'], left=2))
def block(seed):
    rng = random.Random(seed)
    def draw():
        return rng.choices(range(4), p)[0]
    def run(a):
        s = pickle.loads(snap)
        assert s['left'] == 2 and len(s['history']) == 1
        s['op'] = ops[a]
        s['history'].append(ops[a])
        s['left'] -= 1
        if rng.random() < .8:
            s['offset'] = 0
        s['left'] -= 1
        ns = {}
        exec(f"def f(x): return x {s['op']} 1\n"
             f"def g(x): return 2*x + {s['offset']}", ns)
        return int(all(ns['f'](x) == (x >= 1) and ns['g'](x) == 2*x
                       for x in range(3)))
    rows = []
    for _ in range(64):
        a = draw()
        y = run(a)
        b = draw()
        while b == a:
            b = draw()
        cf = run(b)
        other = [run(draw()) for _ in range(7)]
        rows.append((a,y,y-cf,y-st.mean(other[:3]),
                     y-st.mean([y]+other),y-other[0]))
    return rows

if __name__ == '__main__':
    with ProcessPoolExecutor(4, mp_context=get_context('fork')) as pool:
        rows = sum(pool.map(block, range(256)), [])
    print(len(rows), st.mean(r[1] for r in rows))
    for j in range(2,6):
        z = [r[j]*(int(r[0]==1)-.6) for r in rows]
        print(j, *(round(x,5) for x in (
            st.mean(r[j] for r in rows if r[0]==1),
            st.mean(r[j] for r in rows if r[0]==0),
            st.mean(r[j]!=0 for r in rows), st.mean(z),
            st.stdev(z), st.stdev(z)/len(z)**.5)))
```

## 附录 B · Advantage Hook、动作级损失与梯度断言

保存为 `fork_hooks.py`，安装 PyTorch 后运行 `python3 fork_hooks.py`。本地使用 2.16.0+cpu。脚本模拟管线传给 hook 的输入，直接调用函数验证反向传播。附录 B 单独可跑。作为插件时需要遵守第 8 节的字段约定，每行动作 ID 从 0 开始、单调不减且小于序列长度，非活动位置用 −1，动作内 Advantage 必须恒定。

```python
import torch
from types import SimpleNamespace

def replace_adv(x):
    if not x.token_rewards_as_adv or x.token_local_rewards is None:
        raise ValueError("missing final advantages")
    return x.token_local_rewards.detach().masked_fill(~x.loss_mask.bool(), 0)

def action_loss(*, outputs, batch, mask, eps=.2):
    new = outputs["logprobs"].float()
    old = batch["logprobs"].detach().float()
    ids = batch["turn_ids"].long().roll(-1, -1)
    ids[..., -1] = -1
    assert new.ndim == 2 and ids.shape == new.shape == mask.shape
    valid = mask.bool()
    assert torch.equal(valid, ids >= 0)  # require complete, active actions
    idx = ids.clamp_min(0)
    delta = (new-old).masked_fill(~valid, 0)
    sums = torch.zeros_like(delta).scatter_add(1, idx, delta)
    ratio = sums.gather(1, idx).exp()
    assert torch.isfinite(ratio).all()
    a = batch["advantages"].detach().float()
    return -torch.minimum(ratio*a, ratio.clamp(1-eps,1+eps)*a).masked_fill(~valid,0)

if __name__ == "__main__":
    ids = torch.tensor([[-1,0,0,-1,1,1,-1]])
    mask = (ids>=0).roll(-1,-1)
    raw = torch.tensor([[0.,1,1,0,-1,-1,0]])
    a = replace_adv(SimpleNamespace(token_rewards_as_adv=True,
        token_local_rewards=raw.roll(-1,-1)*mask, loss_mask=mask))
    old = torch.full_like(a,-2.)
    new = (old + torch.log(torch.tensor(1.1))).requires_grad_()
    loss = action_loss(outputs=dict(logprobs=new), mask=mask,
        batch=dict(turn_ids=ids,logprobs=old,advantages=a))
    # two actions of two tokens each
    g, = torch.autograd.grad(loss.sum()/4, new)
    r = (new-old).exp()
    tok = -torch.minimum(r*a,r.clamp(.8,1.2)*a)
    h, = torch.autograd.grad(tok.sum()/4, new)
    print(a, g, h)
    assert torch.allclose(g,torch.tensor([[0.,0,0,.605,.605,0,0]]))
    assert torch.allclose(h,torch.tensor([[-.275,-.275,0,.275,.275,0,0]]))
```

### 可选的源码对照

下列脚本把同一测试扩展到长度不同的动作。将上述固定提交的 `areal/trainer/ppo/turn_utils.py` 放在同目录以直接调用原函数。如果只想独立验证数学结果，可以将导入行替换成下面两个等价于本例输入的简化函数。实测使用原函数。

```python
def align_turn_ids(x):
    y = x.roll(-1, -1)
    y[..., -1] = -1
    return y

def prepare_turn_weights(m, ids):
    w = torch.zeros_like(m, dtype=torch.float)
    starts = torch.zeros_like(m)
    for b in range(m.size(0)):
        for k in ids[b, m[b]].unique():
            valid = m[b] & (ids[b] == k)
            w[b, valid] = 1. / valid.sum()
            starts[b, valid.nonzero()[0, 0]] = True
    return w, starts
```

```python
import torch
from turn_utils import align_turn_ids, prepare_turn_weights
from fork_hooks import action_loss
raw = torch.tensor([[-1,0,-1,1,1,1,-1],[-1,0,0,-1,-1,-1,-1]])
ids = align_turn_ids(raw)
m = ids >= 0
w,starts = prepare_turn_weights(m,ids)
a = torch.tensor([[1.,0.,-1.,-1.,-1.,0.,0.],[1.,1.,0.,0.,0.,0.,0.]])
old = torch.full_like(a,-2.)
new = old.clone().requires_grad_()
out = action_loss(outputs=dict(logprobs=new),mask=m,
                  batch=dict(turn_ids=raw,logprobs=old,advantages=a))
g, = torch.autograd.grad((out*w).sum()/starts.sum(),new)
torch.testing.assert_close(g,-a/3)
print(w,starts.sum(),g)
```

## 原始资料索引

1. Li et al. [Counterfactual Rollout Replay: Forkable Environments as Free Process Rewards for Software Engineering Agents](https://arxiv.org/abs/2609.33875v4) · [全文](https://arxiv.org/html/2609.33875v4)。重点读式 (2)–(5)、表 2–3、附录的确定性筛选与设备时间核算。
2. He et al. [Branching Policy Optimization: Sandbox-Native Language Agent Reinforcement Learning](https://arxiv.org/abs/2607.14171v1) · [PDF](https://arxiv.org/pdf/2607.14171v1)。重点读式 (3)–(6)、Algorithm 1、Theorem 1–2 与表 1–4。
3. [AReaL 固定提交](https://github.com/areal-project/AReaL/tree/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2) · [配置定义](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/api/cli_args.py#L1955-L2055) · [Advantage 管线](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/advantage.py) · [命名损失](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss.py) · [损失归约](https://github.com/areal-project/AReaL/blob/8e1f26a1c94cec16552d9fd8cbcba776a99da1c2/areal/trainer/ppo/loss_reduction.py)。第 8 节给出逐段跳转链接。
