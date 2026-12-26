---
title: Nemotron-Cascade 如何分阶段训练？从级联强化学习到 GRPO 参数更新
description: 对照 8B 统一模型五个训练阶段的评测结果，再用一道编程题和一个可训练参数，逐步计算奖励、组内优势与梯度，解释为什么损失为零时参数仍会更新。
lang: zh-CN
publishedAt: '2026-12-26'
topics:
  - agent-infrastructure
paper:
  title: 'Nemotron-Cascade: Scaling Cascaded Reinforcement Learning for General-Purpose Reasoning Models'
  source: arXiv
  url: https://arxiv.org/abs/2512.13607v2
  version: v2
sources:
  - label: Nemotron-Cascade · 训练配置与分阶段评测
    url: https://arxiv.org/html/2512.13607v2
    revision: v2
  - label: DeepSeekMath · GRPO 原始目标
    url: https://arxiv.org/html/2402.03300#S4.SS1
  - label: OpenAI Spinning Up · 策略梯度
    url: https://spinningup.openai.com/en/latest/spinningup/rl_intro3.html
---

同一个模型先学数学，再学编程和软件工程，数学能力会退步多少？第一章对照 Nemotron-Cascade 的分阶段评测，第二章用一个独立的 PyTorch 教学实验，追踪一次奖励如何改变模型参数。

## 第 1 章 Nemotron-Cascade 的级联强化学习架构

论文：[Nemotron-Cascade: Scaling Cascaded Reinforcement Learning for General-Purpose Reasoning Models](https://arxiv.org/abs/2512.13607v2)

这篇论文最核心的思想是，**让同一个大模型按照特定顺序，依次进行不同领域的强化学习，最终获得多种能力。**

它主要创新的是模型的后训练架构（Post-training）。

我们以论文中的 8B 模型为例，从整体架构逐渐深入到算法细节。

---

### 1.1 后训练的整体架构

暂时忽略所有算法细节，整篇论文可以浓缩成下面这张图。

```mermaid
flowchart LR
    A["预训练模型<br/>Qwen3-8B-Base"]
    B["监督微调<br/>SFT"]
    C["级联强化学习<br/>Cascade RL"]
    D["通用推理模型<br/>Nemotron-Cascade"]

    A --> B --> C --> D

    style C fill:#fef3c7,stroke:#d97706,color:#78350f
    style D fill:#dcfce7,stroke:#16a34a,color:#14532d
```

三个阶段分别解决不同的问题。

| 阶段         | 作用               | 学习方式               |
| ------------ | ------------------ | ---------------------- |
| Pre-training | 掌握基础知识       | 阅读海量文本           |
| SFT          | 掌握回答和推理方式 | 模仿优秀答案           |
| Cascade RL   | 提高解决问题的能力 | 自己尝试，根据反馈改进 |

**论文的重点就是第三个阶段。**

#### 1.1.1 训练与使用的区别

以 [Wang 等人的 Nemotron-Cascade 论文（v2）](https://arxiv.org/abs/2512.13607v2) 中的 **8B 统一模型** 为例。读图时先分清两种箭头。训练阶段之间传递的是模型权重，用户提问时传入的是文本。

```mermaid
flowchart LR
    A["Qwen3-8B-Base"] --> B["监督微调 SFT<br/>跟着示范学"]
    B --> C["五阶段强化学习<br/>自己作答，再按得分改进"]
    C --> D["训练好的 8B 模型"]
    Q["用户提问"] --> D
    D --> R["回答"]
```

每次训练都在已有权重上继续。用户提问时，直接使用最后得到的模型。比如问一道编程题，系统无需依次调用数学模型、编程模型和软件工程模型。[论文图 2](https://arxiv.org/html/2512.13607v2#S1.F2)

---

### 1.2 为什么需要 Cascade RL？

#### 1.2.1 传统的混合强化学习

假设我们希望一个模型同时具备数学、编程、写作和软件工程能力。

一种常见的训练方式是把这些任务混合起来。

```mermaid
flowchart TB
    A["数学题"] --> M
    B["编程题"] --> M
    C["通用问答"] --> M
    D["软件工程"] --> M

    M["混合训练数据"] --> L["LLM 生成答案"]

    L --> R1["数学验证器"]
    L --> R2["代码执行器"]
    L --> R3["奖励模型"]
    L --> R4["软件测试环境"]

    R1 --> U["汇总奖励并更新模型"]
    R2 --> U
    R3 --> U
    R4 --> U

    U --> L

    style M fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style U fill:#fef3c7,stroke:#d97706,color:#78350f
```

问题在于，不同任务的计算特征差异非常大。

| 任务     | 回答长度       | 评分方式     | 评分成本 |
| -------- | -------------- | ------------ | -------- |
| 通用问答 | 通常较短       | 奖励模型     | 中等     |
| 数学推理 | 较长           | 数学规则验证 | 低       |
| 竞赛编程 | 很长           | 执行测试用例 | 高       |
| 软件工程 | 需要大量上下文 | 补丁验证     | 通常很高 |

在同步训练中，即使数学题已经全部验证完毕，也可能需要等待代码执行结束。

此外，不同任务需要不同的学习率、采样温度和生成长度。

#### 1.2.2 论文提出的解决方案

把不同领域的强化学习拆开，依次训练。

```mermaid
flowchart LR
    A["初始模型"] --> B["通用能力 RL"]
    B --> C["数学 RL"]
    C --> D["编程 RL"]
    D --> E["软件工程 RL"]
    E --> F["最终模型"]

    style A fill:#e0e7ff,stroke:#6366f1,color:#312e81
    style F fill:#dcfce7,stroke:#16a34a,color:#14532d
```

这里最重要的是理解箭头的含义。

**箭头传递的是模型权重（Checkpoint）。**

每个阶段都在前一个阶段训练好的模型上继续学习。这样，每个领域都可以独立配置自己的训练策略和奖励机制。[论文第 1 节](https://arxiv.org/html/2512.13607v2#S1)

#### 1.2.3 同一批训练题的验证与等待

假设同一批里既有数学题，又有编程题，并且要等这一批全部判完才更新模型。

```mermaid
flowchart LR
    A["同一批训练题"] --> B["数学题"]
    A --> C["编程题"]
    B --> D["符号验算<br/>通常较快"]
    C --> E["运行测试用例<br/>通常较慢"]
    D --> F["等本批评分齐全"]
    E --> F
    F --> G["更新权重"]
```

即使数学答案已经判完，更新仍要等程序跑完。按领域分阶段，数学训练可以在验算之后立即继续，编程训练则可以专门优化并行测试。各阶段也能单独决定给模型多少作答空间。[论文第 1 节](https://arxiv.org/html/2512.13607v2#S1)

---

### 1.3 完整的 Cascade RL 架构

现在展开论文真正使用的训练流程。

```mermaid
flowchart TB
    BASE["Qwen3 Base"]

    subgraph SFT["第一阶段 · 监督微调"]
        S1["SFT Stage 1<br/>16K 序列长度"]
        S2["SFT Stage 2<br/>32K 序列长度"]
        S1 --> S2
    end

    subgraph RL["第二阶段 · Cascade RL"]
        R1["① RLHF<br/>人类偏好对齐"]
        R2["② IF-RL<br/>指令遵循"]
        R3["③ Math RL<br/>数学推理"]
        R4["④ Code RL<br/>竞赛编程"]
        R5["⑤ SWE RL<br/>软件工程"]

        R1 --> R2 --> R3 --> R4 --> R5
    end

    BASE --> S1
    S2 --> R1

    V1["72B 奖励模型"] -.-> R1
    V2["指令规则验证器"] -.-> R2
    V3["数学答案验证器"] -.-> R3
    V4["代码测试执行器"] -.-> R4
    V5["补丁相似度验证器"] -.-> R5

    R5 --> FINAL["Nemotron-Cascade"]

    style R1 fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style R2 fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style R3 fill:#fef3c7,stroke:#d97706,color:#78350f
    style R4 fill:#fef3c7,stroke:#d97706,color:#78350f
    style R5 fill:#fef3c7,stroke:#d97706,color:#78350f
    style FINAL fill:#dcfce7,stroke:#16a34a,color:#14532d
```

实线表示模型权重的传递，虚线表示各阶段的奖励来源。

整个过程遵循一个设计原则，**先训练通用能力，再训练专业能力。**

#### 1.3.1 五个 RL 阶段分别学什么？

| 阶段      | 训练目标       | 奖励依据               |
| --------- | -------------- | ---------------------- |
| ① RLHF    | 回答得好       | 人类偏好奖励模型       |
| ② IF-RL   | 严格遵守要求   | 是否满足指令约束       |
| ③ Math RL | 推理得对       | 数学答案是否正确       |
| ④ Code RL | 程序能运行     | 是否通过全部测试       |
| ⑤ SWE RL  | 能修复实际项目 | 补丁与参考修复的相似度 |

可以通过下面的例子理解这些能力的区别。

假设用户提出要求：

> 请使用 Python 实现二分查找，只返回代码，不要解释。

- **RLHF** 让模型倾向于生成高质量、清晰的回答。
- **IF-RL** 让模型遵守“只返回代码”的要求。
- **Math RL** 增强处理边界条件和逻辑关系的能力。
- **Code RL** 让生成的程序能够通过测试。
- **SWE RL** 进一步训练模型在已有项目中定位和修复相关问题。

这是对各阶段能力的示意，实际训练使用各自的题库。[论文第 4 节](https://arxiv.org/html/2512.13607v2#S4)

#### 1.3.2 五个阶段的评分依据

在强化学习之前，监督微调先用最长 16K token 的示范建立基础，再用最长 32K token 的示范加入更长推理、工具调用和软件工程任务。下图实线是权重的传递方向，虚线是每个阶段的主要评分依据。[第 3.1 节](https://arxiv.org/html/2512.13607v2#S3.SS1) · [第 4 节](https://arxiv.org/html/2512.13607v2#S4)

```mermaid
flowchart TB
    S["监督微调后的 8B 模型"] --> A["① RLHF · 偏好对齐"]
    A --> B["② IF-RL · 指令遵循"]
    B --> C["③ Math RL · 数学推理"]
    C --> D["④ Code RL · 竞赛编程"]
    D --> E["⑤ SWE RL · 修复项目代码"]
    E --> F["最终的 8B 统一模型"]
    P["奖励模型评价回答质量"] -.-> A
    I["规则检查格式和约束"] -.-> B
    M["验算最终答案"] -.-> C
    T["运行全部测试用例"] -.-> D
    V["比较生成补丁和参考补丁"] -.-> E
```

拿“只输出 Python 代码”这个要求举例。一段带讲解的答案可能很有帮助，却违反了格式要求。偏好评分和规则检查各自能发现一类问题，这也是前两个阶段分开的原因。论文在偏好对齐时还专门排除了数学和竞赛编程题，留到后面用更可靠的办法评分。[第 4.3 节](https://arxiv.org/html/2512.13607v2#S4.SS3) · [第 4.4 节](https://arxiv.org/html/2512.13607v2#S4.SS4)

#### 1.3.3 编程和软件工程为什么还要分开？

竞赛题通常带现成的测试用例。修复真实项目则可能需要为每道题重建运行环境。为降低训练成本，论文在软件工程阶段用补丁相似度作为奖励。下图展示的是**训练时**的评分规则。[第 4.6 节](https://arxiv.org/html/2512.13607v2#S4.SS6) · [第 4.7 节公式 2](https://arxiv.org/html/2512.13607v2#S4.E2)

```mermaid
flowchart TB
    A["模型生成修复补丁"] --> B{"能否解析？"}
    B -->|否| C["得 −1 分"]
    B -->|是| D{"是否改动了原代码？"}
    D -->|否| E["得 0 分"]
    D -->|是| F{"与参考补丁文本匹配？"}
    F -->|完全匹配| G["得 1 分"]
    F -->|有差异| H["Kimi-Dev-72B 判断语义是否相同<br/>用回答 YES 的概率计分"]
```

补丁相似度只是一个近似信号。两种实现可能都修好了问题，判分模型也可能看错。实际能否修好，还要看独立评测。

---

### 1.4 每个 RL 阶段内部是怎么训练的？

虽然五个阶段的任务各不相同，但它们共用同一个核心算法。

**GRPO（Group Relative Policy Optimization，组相对策略优化）。**

#### 1.4.1 一次完整的训练循环

```mermaid
flowchart TB
    Q["从当前领域抽取一道题"]
    M["当前策略模型"]

    Q --> M

    M --> A1["答案 1"]
    M --> A2["答案 2"]
    M --> A3["答案 3"]
    M --> AN["答案 N"]

    A1 --> V["当前领域的奖励函数"]
    A2 --> V
    A3 --> V
    AN --> V

    V --> R["获得一组奖励分数"]
    R --> G["GRPO<br/>计算组内相对优势"]
    G --> U["更新一次模型参数"]
    U --> M

    style M fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style V fill:#fef3c7,stroke:#d97706,color:#78350f
    style G fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    style U fill:#dcfce7,stroke:#16a34a,color:#14532d
```

#### 1.4.2 用一道编程题举例

假设同一道题让模型生成 8 份程序，其中 3 份通过测试。

```mermaid
flowchart LR
    Q["一道编程题"] --> M["当前模型<br/>生成 8 份程序"]

    M --> A["3 份全部通过"]
    M --> B["5 份未通过"]

    A --> R1["Reward = 1"]
    B --> R2["Reward = 0"]

    R1 --> G["GRPO 组内比较"]
    R2 --> G

    G --> P["提高高分做法的生成概率"]
    G --> N["降低低分做法的生成概率"]

    style R1 fill:#dcfce7,stroke:#16a34a,color:#14532d
    style R2 fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

GRPO 的核心可以用一个简单公式理解：

`Aᵢ = (rᵢ − mean(r)) / std(r)`

其中：

- `rᵢ` 是当前答案的奖励。
- `Aᵢ` 是当前答案相对于这一组答案的优势。
- 高于平均水平的答案获得正优势。
- 低于平均水平的答案获得负优势。

论文采用严格的 On-policy 训练，每批生成的数据只进行一次梯度更新，同时去掉 KL 正则项。[论文第 4.1.2 节](https://arxiv.org/html/2512.13607v2#S4.SS1.SSS2)

#### 1.4.3 组内答案全部正确或全部错误时会怎样？

如果 8 个答案全部正确，或者全部错误，会怎么样？

所有答案得分相同，组内就没有可以比较的差异。

因此，论文在数学训练中引入了**动态过滤（Dynamic Filtering）**，优先保留模型有时能答对、有时会答错的问题，提高有效训练样本的比例。

#### 1.4.4 一次训练更新的时序

论文的五个强化学习阶段都采用 GRPO（组相对策略优化）。以竞赛编程为例，同一道题让当前模型独立作答 8 次。下面的通过数量是教学示例，忽略额外的语言混用惩罚。[第 4.1.2 节](https://arxiv.org/html/2512.13607v2#S4.SS1.SSS2) · [第 4.6.2 节](https://arxiv.org/html/2512.13607v2#S4.SS6.SSS2)

```mermaid
sequenceDiagram
    participant M as 当前模型
    participant T as 测试程序
    participant G as GRPO 训练器
    loop 每一批训练题
        M->>T: 同一道题生成 8 份程序
        T->>G: 3 份通过全部测试，各得 1 分
        T->>G: 5 份未通过，各得 0 分
        G->>G: 同题组内比较，汇总整批信号
        G->>M: 更新一次权重
    end
```

例如，要求写一个函数，找到有序数组里第一个不小于目标值的位置。有些程序能处理重复元素，有些会错过最左边的解。只要测试覆盖了这个差异，两类程序就会得到不同奖励。训练会提高模型生成高分做法的倾向。下一批用更新后的模型重新采样。

**如果 8 份答案都得同样的分数呢？** 组内就没有优劣可比。数学阶段会在每轮结束后筛掉大部分全对或全错的题，留出更多机会给当前模型有时能做对、有时会做错的题。[第 4.5.2 节](https://arxiv.org/html/2512.13607v2#S4.SS5.SSS2)

---

### 1.5 为什么要按照这个顺序训练？

这是我认为论文最有价值的部分。

#### 1.5.1 为什么先做 RLHF？

一个刚完成 SFT 的推理模型，可能存在以下问题：

- 思考过程过长。
- 重复尝试相同的解法。
- 在输出长度耗尽之前没能完成解答。

作者发现，先做偏好对齐能够缓解这些问题。

```mermaid
flowchart TB
    A["SFT 模型"]

    A --> B["RLHF 偏好对齐"]
    B --> C["减少重复和冗长输出"]
    C --> D["提高 Token 使用效率"]

    D --> E["数学推理受益"]
    D --> F["代码生成受益"]
    D --> G["后续强化学习更稳定"]

    style B fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style D fill:#dcfce7,stroke:#16a34a,color:#14532d
```

特别有意思的是，作者在 RLHF 阶段专门排除了数学和竞赛编程题，但模型的数学、编程成绩依然得到提升。

与此同时，人类偏好与严格的指令约束有时会发生冲突。因此，作者紧接着安排了 IF-RL。[论文第 4.3 节](https://arxiv.org/html/2512.13607v2#S4.SS3)

#### 1.5.2 为什么数学训练还要分阶段？

论文给 8B 模型设计了逐步增加生成长度的训练课程。

```mermaid
flowchart LR
    A["24K Tokens<br/>压缩冗长推理"]
    B["32K Tokens<br/>稳定推理长度"]
    C["40K Tokens<br/>增强长程推理"]
    D["64K Tokens<br/>推理评测"]

    A --> B --> C
    C -.-> D

    style A fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style B fill:#e0e7ff,stroke:#6366f1,color:#312e81
    style C fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    style D fill:#dcfce7,stroke:#16a34a,color:#14532d
```

先训练模型在有限空间内有效思考，再逐渐给予更多思考空间来解决困难问题。

这里也体现了分领域训练的优势。不同任务可以拥有自己的长度策略。

| 训练阶段          |    最大生成长度 |
| ----------------- | --------------: |
| RLHF              |             12K |
| IF-RL（统一模型） |              8K |
| Math RL（8B）     | 24K → 32K → 40K |
| Code RL           |        44K～48K |
| SWE RL            |             16K |

软件工程阶段则重点增加输入上下文长度，从 16K 增加到 24K，让模型能够阅读更多项目文件。[论文第 4.5～4.7 节](https://arxiv.org/html/2512.13607v2#S4.SS5)

#### 1.5.3 不同任务怎样调整长度？

8B 模型做数学题时，重点是给推理留出足够的**输出**空间。修复项目时，重点是让模型在**输入**里读到更多相关文件。K 表示约一千个 token，图中均为训练上限。[数学训练](https://arxiv.org/html/2512.13607v2#S4.SS5.SSS2) · [修复训练](https://arxiv.org/html/2512.13607v2#S4.SS7.SSS2)

```mermaid
flowchart LR
    A["数学 · 输出上限"] --> B["24K<br/>压缩冗长推理"]
    B --> C["32K<br/>稳定作答长度"]
    C --> D["40K<br/>给难题更多空间"]
    E["修复 · 输入上限"] --> F["16K<br/>学习阅读项目文件"]
    F --> G["24K<br/>结合更多文件"]
    G --- H["两步的输出上限均为 16K"]
```

---

### 1.6 模型会不会学了后面，忘了前面？

这就是连续学习中的经典问题，**灾难性遗忘（Catastrophic Forgetting）**。

例如，模型刚学完数学，就开始大量训练代码，数学能力会不会下降？

作者对每一个阶段的模型都进行了评测。对照下表各训练阶段，可以观察同一个 8B 模型在不同任务上的成绩变化。

**8B 统一模型的单次成功率（论文表 2、4–8）**

以下均取自同一个 8B 统一模型的各阶段结果，单位为 %。看一列可以追踪同一能力，看相邻两行可以观察一次训练后有哪些变化。加粗表示该阶段直接训练的领域。

| 训练结束位置 | 指令遵循 IFEval | 数学 AIME 2025 | 编程 LiveCodeBench v6 | 修复 SWE-bench Verified |
| --- | --: | --: | --: | --: |
| [监督微调](https://arxiv.org/html/2512.13607v2#S3.T2) | 70.8 | 72.8 | 56.7 | 26.1 |
| [偏好对齐](https://arxiv.org/html/2512.13607v2#S4.T4) | 50.1 | 75.0 | 67.2 | 28.2 |
| [指令遵循](https://arxiv.org/html/2512.13607v2#S4.T5) | **90.4** | 75.2 | 66.7 | 28.3 |
| [数学推理](https://arxiv.org/html/2512.13607v2#S4.T6) | 92.1 | **81.9** | 67.4 | 30.6 |
| [竞赛编程](https://arxiv.org/html/2512.13607v2#S4.T7) | 90.7 | 80.5 | **71.5** | 31.6 |
| [项目修复](https://arxiv.org/html/2512.13607v2#S4.T8) | 90.2 | 80.1 | 71.1 | **37.2** |

IFEval 使用直接回答模式，其他三项使用思考模式。表中是多次采样估计的单次成功率。各项分别取 8、64、8、4 次采样的平均值。

**训练前后变化（百分点）**

| 阶段 | 训练前 → 训练后 | 评分依据 | IFEval | AIME 2025 | LiveCodeBench v6 | SWE-bench Verified |
| --- | --- | --- | --: | --: | --: | --: |
| 偏好对齐 | SFT → RLHF | 奖励模型评价回答质量 | −20.7 | +2.2 | +10.5 | +2.1 |
| 指令遵循 | RLHF → IF-RL | 逐条检查格式与约束 | +40.3 | +0.2 | −0.5 | +0.1 |
| 数学推理 | IF-RL → Math RL | 核对最终答案 | +1.7 | +6.7 | +0.7 | +2.3 |
| 竞赛编程 | Math RL → Code RL | 运行全部测试用例 | −1.4 | −1.4 | +4.1 | +1.0 |
| 项目修复 | Code RL → SWE RL | 比较生成补丁和参考补丁 | −0.5 | −0.4 | −0.4 | +5.6 |
| 全程 | SFT → SWE RL | 五个阶段合计 | +19.4 | +7.3 | +14.4 | +11.1 |

可以重点观察两个现象。

- **跨领域迁移**。偏好对齐阶段已经带来了显著的编程能力提升。
- **能力保留**。完成数学训练后，再经过编程和软件工程训练，数学成绩总体只出现小幅回落。

作者认为，强化学习能够保留此前学到的、对新任务仍然有帮助的行为。同时，各领域的奖励目标也存在一定共性。

不过，实验中依然存在能力冲突和局部退步，不能据此认为 Cascade RL 可以彻底消除灾难性遗忘。[论文第 4.1.1 节及表 8](https://arxiv.org/html/2512.13607v2#S4.SS1.SSS1)

#### 1.6.1 跨领域收益、目标冲突与能力保留

- **跨领域收益**。偏好对齐后，编程从 56.7% 升至 67.2%。作者观察到模型更少重复，在有限的输出长度内更容易完成解答。[第 5.3 节](https://arxiv.org/html/2512.13607v2#S5.SS3)
- **目标冲突**。同一阶段，指令遵循从 70.8% 降至 50.1%。专门用规则训练后回升至 90.4%。[第 4.4 节](https://arxiv.org/html/2512.13607v2#S4.SS4)
- **能力保留**。项目修复从 31.6% 提升到 37.2% 的同时，编程从 71.5% 变为 71.1%。这说明此处的回落很小，无法保证任意训练顺序都能避免遗忘。小幅波动也可能来自评测噪声。[第 4.1.1 节](https://arxiv.org/html/2512.13607v2#S4.SS1.SSS1) · [第 4.7.3 节](https://arxiv.org/html/2512.13607v2#S4.SS7.SSS3)

---

### 1.7 最终模型如何支持两种思考模式？

这篇论文还有一个重要贡献，即统一推理模型（Unified Reasoning Model）。

```mermaid
flowchart TB
    U["用户输入"]

    U --> A["/no_think<br/>直接回答模式"]
    U --> B["/think<br/>深度思考模式"]

    A --> M["Nemotron-Cascade-8B<br/>共享同一套模型权重"]
    B --> M

    M --> C["快速响应"]
    M --> D["复杂推理后回答"]

    style M fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    style C fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style D fill:#dcfce7,stroke:#16a34a,color:#14532d
```

它是如何训练出来的？

```mermaid
flowchart TB
    Q["同一个通用问题"]

    Q --> T1["DeepSeek-V3<br/>生成直接回答"]
    Q --> T2["DeepSeek-R1<br/>生成思考型回答"]

    T1 --> S["统一 SFT 训练"]
    T2 --> S

    S --> R["RLHF"]

    R --> A["50% 直接回答模式"]
    R --> B["50% 思考模式"]

    A --> M["统一模型"]
    B --> M

    style M fill:#dcfce7,stroke:#16a34a,color:#14532d
```

在通用领域的 SFT 数据中，同一个问题具有两种回答示范。随后在 RLHF 的每个训练批次中，两种模式各占一半。

这样，一个模型就能根据用户每轮输入切换回答模式。

论文中的 **8B 是统一模型，14B-Thinking 是专用思考模型**。[论文第 6.1 节](https://arxiv.org/html/2512.13607v2#S6.SS1)

#### 1.7.1 统一模型的逐轮模式切换

```mermaid
flowchart LR
    A["解释二分查找<br/>/no_think"] --> M["同一套 8B 权重"]
    B["分析重复值引起的边界错误<br/>/think"] --> M
    M -->|/no_think| C["直接作答"]
    M -->|/think| D["先推理再作答"]
```

统一模型在监督微调时看过同一通用问题的两种回答示范。偏好对齐时，每批一半问题用思考模式，一半用直接回答模式。用户可以逐轮切换。文中的 14B-Thinking 是专用思考版。[第 3.1.2 节](https://arxiv.org/html/2512.13607v2#S3.SS1.SSS2) · [第 6.1 节](https://arxiv.org/html/2512.13607v2#S6.SS1)

---

### 1.8 级联强化学习的整体流程

如果只记住一张图，我建议记住这张。

```mermaid
flowchart TB
    A["基础模型<br/>拥有知识"]
    B["SFT<br/>学会模仿"]
    C["RLHF<br/>提高回答质量"]
    D["IF-RL<br/>学会遵守要求"]
    E["Math RL<br/>增强逻辑推理"]
    F["Code RL<br/>增强可执行问题求解"]
    G["SWE RL<br/>增强真实项目修复能力"]
    H["通用推理模型"]

    A --> B --> C --> D --> E --> F --> G --> H

    style A fill:#e2e8f0,stroke:#64748b,color:#1e293b
    style B fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style C fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style D fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style E fill:#fef3c7,stroke:#d97706,color:#78350f
    style F fill:#fef3c7,stroke:#d97706,color:#78350f
    style G fill:#fef3c7,stroke:#d97706,color:#78350f
    style H fill:#dcfce7,stroke:#16a34a,color:#14532d
```

这篇论文最值得借鉴的三个设计思想：

1. **训练任务解耦**。每个领域独立设计数据、奖励函数和训练参数。
2. **能力逐步积累**。通过合理安排训练顺序，利用不同能力之间的正向迁移。
3. **统一模型交付**。训练过程中可以使用多个验证器和奖励模型，最终将能力集中到一套模型权重中。

从工程角度看，Cascade RL 提供了一套很有参考价值的、大规模多领域强化学习训练架构。

---

## 第 2 章 GRPO 的训练流程与参数更新

我们继续沿用上一篇论文中的例子。

假设一个模型针对同一道编程题，生成了 8 份答案，其中 3 份正确，5 份错误。

**GRPO 到底是怎么利用这 8 份答案，让模型下一次更容易生成正确答案的？**

这次我们把整个过程拆开，连梯度和参数更新也实际计算一遍。

我用 PyTorch 验证了下面的计算，最终模型生成正确答案的概率从 **50% 提升到了 52.42%**。

为了方便手算，这里使用一个参数、两个候选答案和 SGD 优化器来模拟大模型训练。

---

### 2.1 GRPO 的整体架构

GRPO 全称是 **Group Relative Policy Optimization（组相对策略优化）**。

先把它理解成一个不断尝试、评分、比较和改进的系统。

```mermaid
flowchart TB
    Q["① 输入一道题目 Prompt"]
    M["② 当前模型 Policy Model"]
    G["③ 生成一组答案 Rollouts"]
    R["④ 计算奖励 Reward"]
    A["⑤ 计算相对优势 Advantage"]
    L["⑥ 计算损失 Loss"]
    B["⑦ 反向传播 Backward"]
    U["⑧ 更新模型参数"]

    Q --> M
    M --> G
    G --> R
    R --> A
    A --> L
    M -.->|"答案的对数概率"| L
    L --> B
    B --> U
    U -->|"下一轮训练"| M

    style M fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style R fill:#fef3c7,stroke:#d97706,color:#78350f
    style A fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    style L fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style U fill:#dcfce7,stroke:#16a34a,color:#14532d
```

整个过程中有五个核心变量。

| 变量  | 名称       | 含义                         |
| ----- | ---------- | ---------------------------- |
| `θ`   | Parameters | 模型当前的可训练参数         |
| `π_θ` | Policy     | 模型生成不同答案的概率分布   |
| `rᵢ`  | Reward     | 第 i 份答案获得的奖励        |
| `Âᵢ`  | Advantage  | 这份答案相对于其他答案的表现 |
| `L`   | Loss       | 用于计算参数梯度的损失函数   |

接下来，我们逐个展开。

#### 2.1.1 一轮训练中的模型、测试程序、训练器与优化器

**同一道题，模型为什么能从答错的样本中学习？** 跟着下面这个例子，可以看见一次采样中的每个答案如何影响同一个参数。

示例采用 [Nemotron-Cascade 第 4.1.2 节](https://arxiv.org/html/2512.13607v2#S4.SS1.SSS2) 的严格同策略训练。为了能手算，把模型缩成一个参数，每份答案只有一个 token，用普通随机梯度下降（SGD）更新。所有数值都来自配套的 PyTorch 实验，与论文中真实模型的评测成绩无关。

```mermaid
sequenceDiagram
    participant M as 当前模型
    participant V as 测试程序
    participant G as GRPO 训练器
    participant O as 优化器
    M->>V: 同一道题采样 8 份答案
    V->>G: 每份答案得到一个奖励
    G->>G: 同题比较，算出 8 个优势值
    G->>M: 重新输入题目和已采样的答案
    M->>G: 返回带梯度的 token 对数概率
    G->>G: 计算损失并反向传播
    G->>O: 传入参数梯度
    O->>M: 更新一次参数
    Note over M,O: 下一轮用更新后的模型重新采样
```

模型作答时需要随机采样。训练时还要把采到的答案交给同一模型再算一遍概率，这一步保留了从概率到权重的求导路径。测试程序只负责打分。

---

### 2.2 模型生成一组答案

#### 2.2.1 设计一道具体的编程题

假设我们给模型输入以下问题。

> 请补全下面的 Python 函数。考试成绩达到 60 分就算及格。

```python
def passed(score):
    return score ___ 60
```

为了简化计算，我们限制模型只能生成两个候选答案。

**答案 A**

```python
return score >= 60
```

**答案 B**

```python
return score > 60
```

显然 A 是正确答案，B 在恰好 60 分时会出错。

#### 2.2.2 模型是如何选择答案的？

模型内部首先计算每个候选答案的分数，即 Logits，然后通过 Softmax 转换为概率。

```mermaid
flowchart TB
    Q["输入编程题"]
    M["神经网络<br/>当前参数 θ = 0"]

    Q --> M

    M --> LA["答案 A<br/>Logit = 0"]
    M --> LB["答案 B<br/>Logit = 0"]

    LA --> S["Softmax"]
    LB --> S

    S --> PA["P(A) = 50%"]
    S --> PB["P(B) = 50%"]

    style M fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style PA fill:#dcfce7,stroke:#16a34a,color:#14532d
    style PB fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

假设我们用一个参数 `θ` 控制模型的选择倾向。

两个答案的 Logits 分别为：

`z_A = θ，z_B = 0`

经过 Softmax：

`P(A) = exp(θ) / (exp(θ) + 1)`

`P(B) = 1 / (exp(θ) + 1)`

初始状态下，`θ=0`，因此：

`P(A) = P(B) = 0.5`

此时模型对于正确和错误答案没有偏好。

#### 2.2.3 对同一道题采样 8 次

GRPO 会让模型针对同一个问题生成多份答案。

这个过程称为 **Rollout**。

```mermaid
flowchart TB
    Q["同一道 Prompt"]
    M["当前模型<br/>P(A)=50%　P(B)=50%"]

    Q --> M

    M --> A1["1 · A"]
    M --> A2["2 · B"]
    M --> A3["3 · A"]
    M --> A4["4 · B"]
    M --> A5["5 · B"]
    M --> A6["6 · B"]
    M --> A7["7 · A"]
    M --> A8["8 · B"]

    classDef good fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef bad fill:#fee2e2,stroke:#dc2626,color:#7f1d1d

    class A1,A3,A7 good
    class A2,A4,A5,A6,A8 bad
```

这次实际采样得到：

```text
答案编号    1  2  3  4  5  6  7  8
生成答案    A  B  A  B  B  B  A  B
```

- A 出现了 3 次。
- B 出现了 5 次。

这里虽然 A 的生成概率是 50%，但随机采样 8 次并不保证正好出现 4 次。

**这 8 份答案就构成了 GRPO 中的一个 Group。**

#### 2.2.4 采样概率与实际频率

任务是补全一行 Python。考试分数达到 60 分就及格。

```python
def passed(score):
    return score ___ 60
```

生成 A 代表填 `>=`，生成 B 代表填 `>`。设模型给两个选项的原始分数（logits）为 `[θ, 0]`。经过 softmax，选 A 的概率为

`p = P_θ(A) = exp(θ) / (exp(θ) + 1)；P_θ(B) = 1 − p`

起点 `θ=0`，两个选项各有 50% 的机会。用相同权重独立抽取 8 次，这里固定 CPU 采样种子为 4。

```mermaid
flowchart LR
    Q["60 分也及格，应该填哪个运算符？"] --> M["模型参数 θ = 0"]
    M --> P["A 与 B 各占 50%"]
    P --> S["独立采样 8 次"]
    S --> G["A　B　A　B　B　B　A　B"]
```

**50% 是抽样前的概率，3/8 是这一次抽到 A 的频率。** 两者可以不同。GRPO 里的 Group 就是同一道题的这 8 份答案。

---

### 2.3 计算奖励 Reward

模型生成了答案，接下来需要判断答案的质量。

对于编程任务，我们可以直接执行测试用例。

#### 2.3.1 准备测试用例

```python
assert passed(59) == False
assert passed(60) == True
assert passed(61) == True
```

执行后的结果如下。

| 测试输入     | 预期结果 | 答案 A `>=` | 答案 B `>` |
| ------------ | -------- | ----------- | ---------- |
| 59           | False    | ✅          | ✅         |
| 60           | True     | ✅          | ❌         |
| 61           | True     | ✅          | ✅         |
| **全部通过** |          | **是**      | **否**     |

按照 Nemotron-Cascade 的 Code RL 主要奖励规则，全部通过测试才能获得 1 分。[论文第 4.6.2 节](https://arxiv.org/html/2512.13607v2#S4.SS6.SSS2)

```mermaid
flowchart TB
    A["候选程序"] --> T["执行测试用例"]

    T --> D{"是否全部通过？"}

    D -->|"是"| R1["Reward = 1"]
    D -->|"否"| R0["Reward = 0"]

    R1 --> G["汇总同一组的奖励"]
    R0 --> G

    style R1 fill:#dcfce7,stroke:#16a34a,color:#14532d
    style R0 fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

#### 2.3.2 得到奖励向量

```text
答案编号    1  2  3  4  5  6  7  8
生成答案    A  B  A  B  B  B  A  B
Reward      1  0  1  0  0  0  1  0
```

于是得到：

`R = [1, 0, 1, 0, 0, 0, 1, 0]`

到这里，模型参数还没有发生任何变化。

我们只是知道了哪些答案好，哪些答案差。

#### 2.3.3 整份答案的测试结果

| 输入分数 | 应有结果 | A 用 `>=` | B 用 `>` |
| -------- | -------- | --------- | -------- |
| 59       | 不及格   | 不及格 ✓  | 不及格 ✓ |
| 60       | 及格     | 及格 ✓    | 不及格 ✗ |
| 61       | 及格     | 及格 ✓    | 及格 ✓   |

```mermaid
flowchart TB
    S["8 份答案"] --> A["3 份选 A"]
    S --> B["5 份选 B"]
    A --> TA["3 个测试全部通过"]
    B --> TB1["在 60 分处出错"]
    TA --> RA["每份奖励 1"]
    TB1 --> RB["每份奖励 0"]
    RA --> R["按采样顺序排列<br/>1　0　1　0　0　0　1　0"]
    RB --> R
```

这里采用[论文 Code RL 的全通过规则](https://arxiv.org/html/2512.13607v2#S4.SS6.SSS2)。B 通过了三项中的两项，仍得 0 分。只生成 A 或 B 的设定也排除了论文另行处理的语言混用问题。

---

### 2.4 计算相对优势 Advantage

这是 GRPO 最核心的设计之一。

它通过比较**同一道题的多份答案**，判断每个答案相对于组内平均水平的表现。

#### 2.4.1 计算平均奖励

`μ = (1 + 0 + 1 + 0 + 0 + 0 + 1 + 0) / 8`

`μ = 0.375`

#### 2.4.2 计算标准差

这里使用总体标准差。

`σ = √(Σᵢ (rᵢ − μ)² / 8)`

代入数据：

`σ = √((3 × (1 − 0.375)² + 5 × (0 − 0.375)²) / 8)`

`σ ≈ 0.4841`

#### 2.4.3 计算每份答案的优势

GRPO 的组内标准化公式为：

`Âᵢ = (rᵢ − μ) / σ`

对于正确答案：

`Â正确 = (1 − 0.375) / 0.4841 ≈ +1.2910`

对于错误答案：

`Â错误 = (0 − 0.375) / 0.4841 ≈ −0.7746`

```mermaid
flowchart TB
    R["奖励向量<br/>1　0　1　0　0　0　1　0"]

    R --> MEAN["平均值<br/>0.375"]
    R --> STD["标准差<br/>0.4841"]

    MEAN --> N["组内标准化"]
    STD --> N

    N --> A["正确答案<br/>Reward = 1"]
    N --> B["错误答案<br/>Reward = 0"]

    A --> PA["Advantage<br/>+1.2910"]
    B --> PB["Advantage<br/>−0.7746"]

    PA --> UP["倾向于提高生成概率"]
    PB --> DOWN["倾向于降低生成概率"]

    style PA fill:#dcfce7,stroke:#16a34a,color:#14532d
    style PB fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

#### 2.4.4 汇总目前所有的数据

| 编号 | 模型答案 | 生成概率 | Reward | Advantage |
| ---- | -------- | -------: | -----: | --------: |
| 1    | A        |      0.5 |      1 |   +1.2910 |
| 2    | B        |      0.5 |      0 |   −0.7746 |
| 3    | A        |      0.5 |      1 |   +1.2910 |
| 4    | B        |      0.5 |      0 |   −0.7746 |
| 5    | B        |      0.5 |      0 |   −0.7746 |
| 6    | B        |      0.5 |      0 |   −0.7746 |
| 7    | A        |      0.5 |      1 |   +1.2910 |
| 8    | B        |      0.5 |      0 |   −0.7746 |

这里有一个非常重要的变化。

**原本 Reward 为 0 的错误答案，现在拥有了负优势，也能够向模型提供明确的学习信号。**

#### 2.4.5 组内比较基准与同分样本

GRPO 的全称是 Group Relative Policy Optimization，中文常称为组相对策略优化。它用同题其他回答的表现建立比较基准，省去了单独训练价值模型的步骤。此处用总体标准差，即方差计算时除以 8。

`μ = 3/8 = 0.375，s = √((3(1 − μ)² + 5(0 − μ)²) / 8) = √15 / 8 ≈ 0.4841`

`Âᵢ = (rᵢ − μ) / s`

```mermaid
flowchart TB
    G["同题 8 份奖励<br/>均值 0.375，标准差 0.4841"]
    G --> A["通过测试<br/>1 − 0.375 = 0.625"]
    G --> B["未通过测试<br/>0 − 0.375 = −0.375"]
    A --> PA["除以标准差<br/>优势 +1.2910"]
    B --> PB["除以标准差<br/>优势 −0.7746"]
    PA --> U["倾向于提高 A 的概率"]
    PB --> D["倾向于降低 B 的概率"]
```

原始奖励 0 也有训练价值，因为它比组内平均水平低。若全对或全错，组内没有差异，示例程序把优势全部置零。实际训练还可以过滤这样的组。

---

### 2.5 如何把 Advantage 转换成 Loss？

到这里，我们遇到了一个关键问题。

测试程序只能告诉我们程序是否正确，而神经网络需要通过梯度更新参数。

两者之间如何建立联系？

答案就是模型生成这些答案时的**对数概率（Log Probability）**。

#### 2.5.1 建立可求导的计算路径

```mermaid
flowchart TB
    Q["Prompt"]
    M["当前策略模型 πθ"]
    O["已生成的答案"]

    Q --> M
    M --> O

    O --> V["测试程序"]
    V --> R["Reward"]
    R --> A["Advantage<br/>固定数值，不参与求导"]

    O --> P["取出对应答案的概率"]
    M --> P
    P --> LP["log πθ<br/>保留梯度"]

    A --> L["计算 Loss"]
    LP --> L

    L --> B["反向传播"]
    B --> U["更新模型参数 θ"]

    style A fill:#fef3c7,stroke:#d97706,color:#78350f
    style LP fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style L fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    style U fill:#dcfce7,stroke:#16a34a,color:#14532d
```

这张图有两条路径。

- **奖励路径**告诉模型哪些答案值得鼓励。
- **概率路径**告诉模型怎样改变参数才能影响这些答案的生成概率。

实际训练中，通常会把已经采样出来的答案重新输入模型，计算带有梯度的 Log Probability。

#### 2.5.2 计算损失函数

为了方便理解，我们先使用 Nemotron-Cascade 严格 On-policy、每批只更新一次的简化设定。

可以使用下面的代理损失得到本轮的策略梯度：

`L(θ) = −(1/G) Σ(i=1…G) Âᵢ log π_θ(oᵢ | q)`

其中：

- `G=8`，表示当前组有 8 份答案。
- `oᵢ` 是第 i 份答案。
- `Âᵢ` 是该答案的优势。
- `π_θ(oᵢ | q)` 是模型生成该答案的概率。

这个损失函数可以拆成两种情况。

```mermaid
flowchart TB
    A["单份答案的损失<br/>L = −Advantage × log P"]

    A --> B["Advantage > 0<br/>正确答案"]
    A --> C["Advantage < 0<br/>错误答案"]

    B --> D["提高 P 可以降低 Loss"]
    C --> E["降低 P 可以降低 Loss"]

    D --> F["模型更容易生成正确答案"]
    E --> G["模型更少生成错误答案"]

    style F fill:#dcfce7,stroke:#16a34a,color:#14532d
    style G fill:#dcfce7,stroke:#16a34a,color:#14532d
```

这就是奖励能够影响神经网络参数的原因。[策略梯度实现原理](https://spinningup.openai.com/en/latest/spinningup/rl_intro3.html)

#### 2.5.3 从优势到模型参数的求导路径

测试用例能说明选择好不好，却不提供权重该如何改变的导数。现在引入模型给已选答案的对数概率 `log P_θ(oᵢ)`。固定这 8 份答案与优势，本轮用下面的代理损失求梯度。

`L(θ) = −(1/8) Σ(i=1…8) Âᵢ log P_θ(oᵢ)`

```mermaid
flowchart TB
    O["固定本轮采样到的答案"] --> T["运行测试"]
    T --> A["奖励转优势<br/>求导时视为常数"]
    O --> F["取出所选答案的对数概率"]
    W["可训练参数 θ"] --> F
    A --> L["逐项相乘、取平均、加负号"]
    F --> L
    L --> B["反向传播"]
    B --> G["得到关于 θ 的梯度"]
```

正优势使优化器倾向于增大对应回答的对数概率。负优势方向相反。梯度沿着模型计算概率的路径往回传，测试程序不需要可导。[策略梯度的实现说明](https://spinningup.openai.com/en/latest/spinningup/rl_intro3.html)

#### 2.5.4 为什么直接把优势相加学不到？

同一组里的优势之和为 0。如果只给自动微分框架一串固定的优势值，计算图里就没有可训练参数。乘上各自的对数概率，才知道哪个参数怎样影响每个答案。

---

### 2.6 实际计算梯度 Gradient

现在到了最关键的一步。

我们已经知道：

`P(A) = 0.5，P(B) = 0.5`

`Â_A ≈ 1.2910，Â_B ≈ −0.7746`

同时有 3 个正确答案，5 个错误答案。

因此损失函数为：

`L(θ) ≈ −[3 × 1.2910 log P(A) + 5 × (−0.7746) log P(B)] / 8`

#### 2.6.1 计算正确答案产生的梯度

前面定义了：

`P(A) = exp(θ) / (exp(θ) + 1)`

对 Log Probability 求导：

`∂ log P(A) / ∂θ = 1 − P(A) = 0.5`

因此，每份正确答案在取平均之前贡献的梯度为：

`g_A ≈ −1.2910 × 0.5`

`g_A ≈ −0.6455`

#### 2.6.2 计算错误答案产生的梯度

同理：

`∂ log P(B) / ∂θ = −P(A) = −0.5`

每份错误答案贡献的梯度为：

`g_B ≈ −(−0.7746) × (−0.5)`

`g_B ≈ −0.3873`

#### 2.6.3 汇总所有答案的梯度

```mermaid
flowchart TB
    A["3 份正确答案"]
    B["5 份错误答案"]

    A --> A1["Advantage = +1.2910"]
    B --> B1["Advantage = −0.7746"]

    A1 --> A2["每份梯度<br/>−0.6455"]
    B1 --> B2["每份梯度<br/>−0.3873"]

    A2 --> A3["3 × −0.6455<br/>= −1.9365"]
    B2 --> B3["5 × −0.3873<br/>= −1.9365"]

    A3 --> SUM["梯度求和<br/>−3.8730"]
    B3 --> SUM

    SUM --> AVG["除以 8"]
    AVG --> GRAD["最终梯度<br/>−0.4841"]

    style A fill:#dcfce7,stroke:#16a34a,color:#14532d
    style B fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style GRAD fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
```

最终得到：

`∂L / ∂θ ≈ −0.484123`

注意这里一个十分有意思的现象。

虽然正确答案与错误答案的 Advantage 符号相反，但它们对这个参数产生的梯度方向相同。

因为在这个二选一模型中，提高 A 的概率和降低 B 的概率，都会推动 `θ` 增大。

**所以，正确答案和错误答案都参与了学习。**

---

### 2.7 更新模型参数

现在优化器终于可以工作了。

假设我们使用最简单的 SGD 优化器，设置学习率：

`η = 0.2`

梯度下降的更新公式为：

`θ_new = θ_old − η × ∂L/∂θ`

代入前面的结果：

`θ_new ≈ 0 − 0.2 × (−0.484123)`

`θ_new ≈ 0.096825`

模型参数发生了变化！

```mermaid
flowchart LR
    A["旧参数<br/>θ = 0"]
    B["梯度<br/>−0.484123"]
    C["学习率<br/>0.2"]

    A --> U["SGD 参数更新"]
    B --> U
    C --> U

    U --> N["新参数<br/>θ = 0.096825"]

    N --> S["Softmax"]

    S --> PA["P(A)<br/>52.42%"]
    S --> PB["P(B)<br/>47.58%"]

    style N fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    style PA fill:#dcfce7,stroke:#16a34a,color:#14532d
    style PB fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

再次计算正确答案的概率：

`P_new(A) ≈ exp(0.096825) / (exp(0.096825) + 1)`

`P_new(A) ≈ 52.42%`

#### 2.7.1 一轮训练前后的变化

| 指标              | 更新前 |     更新后 |
| ----------------- | -----: | ---------: |
| 模型参数 θ        |      0 |   0.096825 |
| 正确答案 A 的概率 | 50.00% | **52.42%** |
| 错误答案 B 的概率 | 50.00% | **47.58%** |

至此，一次完整的 GRPO 参数更新就结束了。

#### 2.7.2 反向传播与参数更新的数值核对

`p=P_θ(A)`，所以 `∂_θ log p=1-p`，`∂_θ log (1-p)=-p`。在 `p=0.5` 处，求导结果分别为 `+0.5`、`-0.5`。

| 答案 | 份数 | 优势 `Â` | `∂_θ log P` | 每份对梯度的贡献，未除以 8 |
| ---- | ---: | -------: | ----------: | -------------------------: |
| A    |    3 |  +1.2910 |        +0.5 | `-(+1.2910)(+0.5)=-0.6455` |
| B    |    5 |  −0.7746 |        −0.5 | `-(-0.7746)(-0.5)=-0.3873` |

```mermaid
flowchart TB
    A["3 份 A<br/>每份梯度 −0.6455"] --> S["合计 −3.8730"]
    B["5 份 B<br/>每份梯度 −0.3873"] --> S
    S --> G["除以 8<br/>平均梯度 −0.4841"]
    G --> U["SGD 沿梯度反方向更新<br/>学习率 0.2"]
    U --> T["θ 从 0 变为 0.096825"]
    T --> P["选 A 的概率<br/>50.00% → 52.42%"]
```

`θ_new ≈ 0 − 0.2 × (−0.484123) ≈ 0.096825，P_new(A) ≈ 1 / (1 + exp(−0.096825)) ≈ 52.42%`

这道二选一题里，提高 A 的概率和降低 B 的概率会把同一个参数推向同一方向。因此两类答案的优势正负相反，梯度却同号。

**核对一个看似矛盾的结果。** 初始两个选项的对数概率完全相同，所以本轮损失值为 0。把这批固定数据代入公式可得 `L(θ)=-(√15/8)θ`。这条直线经过原点，在原点的斜率仍为 `-0.484123`。优化器用的是斜率。

---

### 2.8 用 PyTorch 看整个过程

前面的数学推导，对应到实际代码其实非常简洁。

```python
import torch

# 1. 初始化一个可训练参数
theta = torch.nn.Parameter(
    torch.tensor(0.0, dtype=torch.float64)
)

optimizer = torch.optim.SGD([theta], lr=0.2)

# 2. 当前模型生成8份答案
with torch.no_grad():
    rng = torch.Generator().manual_seed(4)

    p = torch.sigmoid(theta)

    samples = torch.rand(
        8, generator=rng, dtype=theta.dtype
    )

    # 0代表A，1代表B
    answers = (samples >= p).long()

    # 3. 奖励函数，A通过全部测试
    rewards = (answers == 0).double()

    # 4. 计算组内相对优势
    advantages = (
        rewards - rewards.mean()
    ) / rewards.std(correction=0).clamp_min(1e-12)

# 5. 重新计算带梯度的对数概率
logits = torch.stack([
    theta,
    torch.zeros_like(theta)
])

log_probs = torch.log_softmax(logits, dim=0)
selected_log_probs = log_probs[answers]

# 6. 计算策略损失
loss = -(advantages * selected_log_probs).mean()

# 7. 反向传播
optimizer.zero_grad()
loss.backward()

print(theta.grad)

# 8. 更新参数
optimizer.step()

print(theta)
print(torch.sigmoid(theta))
```

实际运行结果：

```text
初始参数          0.000000
初始正确概率      50.0000%

生成答案          A B A B B B A B
奖励              1 0 1 0 0 0 1 0

奖励均值          0.375000
奖励标准差        0.484123

Loss              0.000000
Gradient         -0.484123

更新后的参数      0.096825
更新后正确概率    52.4187%
```

#### 2.8.1 为什么 Loss 是 0，模型还能更新？

这是理解策略梯度非常关键的地方。

对于这批固定的采样数据，上面的损失函数可以化简为：

`L(θ) ≈ −0.484123 θ`

所以当 `θ=0` 时，损失值为 0，但它的导数依然是 −0.484123。

```mermaid
flowchart TB
    L["当前 Loss 函数"]

    L --> V["函数值<br/>Loss = 0"]
    L --> G["函数斜率<br/>Gradient = −0.484123"]

    G --> O["优化器沿梯度反方向更新"]
    O --> U["参数增大"]

    style V fill:#f1f5f9,stroke:#64748b,color:#334155
    style G fill:#fef3c7,stroke:#d97706,color:#78350f
    style U fill:#dcfce7,stroke:#16a34a,color:#14532d
```

优化器根据梯度决定参数如何变化。这也是为什么强化学习中的 Loss 数值本身未必能够直接反映模型能力。

#### 2.8.2 复现实验

<details>
<summary>查看完整 Python 实验源码（73 行） · <code>grpo_step.py</code></summary>

```python
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["torch==2.11.0", "numpy>=1.26"]
# ///
"""一轮可复现的 GRPO 教学实验。运行 uv run grpo_step.py 或在 PyTorch 环境运行 python grpo_step.py。"""

import argparse
import operator

import torch


# 模型生成一个 token。A 和 B 分别选择模板中的 >= 和 >。
OPTIONS = (operator.ge, operator.gt)
TESTS = ((59, False), (60, True), (61, True))


def reward(choice: int) -> int:
    compare = OPTIONS[choice]
    return int(all(compare(score, 60) == expected for score, expected in TESTS))


def normalize(rewards: torch.Tensor) -> torch.Tensor:
    # 用总体标准差。全组同分时分子均为 0，分母设下限以免除零。
    return (rewards - rewards.mean()) / rewards.std(correction=0).clamp_min(1e-12)


def train(steps: int = 1, seed: int = 4) -> None:
    rng = torch.Generator(device="cpu").manual_seed(seed)
    theta = torch.nn.Parameter(torch.tensor(0.0, dtype=torch.float64))
    optimizer = torch.optim.SGD([theta], lr=0.2)

    for step in range(1, steps + 1):
        # 1. 用当前参数采样。logits 为 [θ, 0]，所以 P(A) = sigmoid(θ)。
        with torch.no_grad():
            before = theta.item()
            prob_a = theta.sigmoid().item()
            draws = torch.rand(8, generator=rng, dtype=theta.dtype)
            choices = (draws >= prob_a).long()  # 0 代表 A，1 代表 B

            # 2. 逐份运行测试，然后只在同一道题的 8 份答案之间比较。
            rewards = theta.new_tensor([reward(i) for i in choices.tolist()])
            advantages = normalize(rewards)

        # 3. 对已采样的答案重新计算可求导的对数概率。每个答案只有一个 token。
        logits = torch.stack((theta, torch.zeros_like(theta)))
        logp = logits.log_softmax(dim=0)[choices]
        loss = -(advantages * logp).mean()

        # 4. 每批只更新一次。下一轮使用新策略重新采样。
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        gradient = theta.grad.item()
        optimizer.step()

        print(f"第 {step} 轮    θ = {before:.6f}    P(A) = {prob_a:.4%}")
        print("采样    " + "  ".join("AB"[i] for i in choices.tolist()))
        print("奖励    " + "  ".join(str(int(r)) for r in rewards))
        print(f"均值 = {rewards.mean():.6f}    总体标准差 = {rewards.std(correction=0):.6f}")
        print("优势    " + "  ".join(f"{a:+.4f}" for a in advantages))
        print(f"代理损失 = {loss.item():z.6f}    梯度 = {gradient:+.6f}")
        print(f"更新后  θ = {theta.item():.6f}    P(A) = {theta.detach().sigmoid().item():.4%}")
        print()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="观察 GRPO 如何更新一个二选一模型。")
    parser.add_argument("--steps", type=int, default=1, help="训练轮数，每轮重新采样")
    parser.add_argument("--seed", type=int, default=4, help="CPU 采样随机种子")
    args = parser.parse_args()
    if args.steps < 1:
        parser.error("--steps 至少为 1")
    train(args.steps, args.seed)
```

</details>

```bash
uv run --python 3.12 grpo_step.py
uv run --python 3.12 grpo_step.py --steps 17
```

已有 PyTorch 环境时也可以用 `python grpo_step.py`。固定种子结果在 PyTorch 2.11.0 的 CPU 环境验证过。

---

### 2.9 连续训练多轮会发生什么？

我使用同一个 PyTorch 程序连续训练了 17 轮，每轮都重新生成 8 个答案。

对照下面两张表，可以观察每一轮的采样结果、Advantage、梯度和参数变化。

**同一道题连续训练 17 轮**

下一轮重新采样，上一轮的 8 份回答已经完成了作用。用配套程序连续跑 17 轮，能看到三个现象。

**8 次采样及各自的优势**　A 通过 · B 未通过

| 轮次 | 8 次采样 | A 的优势 | B 的优势 | 平均奖励 | 奖励标准差 | 参数 θ（更新前 → 更新后） |
| --: | --- | --: | --: | --: | --: | --: |
| 1 | `A B A B B B A B` | +1.291 | −0.775 | 0.375 | 0.4841 | 0.00000 → 0.09682 |
| 2 | `A A A B A A B A` | +0.577 | −1.732 | 0.750 | 0.4330 | 0.09682 → 0.18343 |
| 3 | `A B A A A A A A` | +0.378 | −2.646 | 0.875 | 0.3307 | 0.18343 → 0.24957 |
| 4 | `B A A A B A A A` | +0.577 | −1.732 | 0.750 | 0.4330 | 0.24957 → 0.33617 |
| 5 | `A A A A B B A B` | +0.775 | −1.291 | 0.625 | 0.4841 | 0.33617 → 0.43300 |
| 6 | `B B B A A A A A` | +0.775 | −1.291 | 0.625 | 0.4841 | 0.43300 → 0.52982 |
| 7 | `A B B A B A A B` | +1.000 | −1.000 | 0.500 | 0.5000 | 0.52982 → 0.62982 |
| 8 | `B A A A B A A B` | +0.775 | −1.291 | 0.625 | 0.4841 | 0.62982 → 0.72665 |
| 9 | `A A B A A B A A` | +0.577 | −1.732 | 0.750 | 0.4330 | 0.72665 → 0.81325 |
| 10 | `A A A A A A B A` | +0.378 | −2.646 | 0.875 | 0.3307 | 0.81325 → 0.87939 |
| 11 | `A B B A B B B A` | +1.291 | −0.775 | 0.375 | 0.4841 | 0.87939 → 0.97622 |
| 12 | `B B B A A A A A` | +0.775 | −1.291 | 0.625 | 0.4841 | 0.97622 → 1.07304 |
| 13 | `B A A A A A A A` | +0.378 | −2.646 | 0.875 | 0.3307 | 1.07304 → 1.13919 |
| 14 | `A A A A B A A A` | +0.378 | −2.646 | 0.875 | 0.3307 | 1.13919 → 1.20533 |
| 15 | `A B A B B B B A` | +1.291 | −0.775 | 0.375 | 0.4841 | 1.20533 → 1.30215 |
| 16 | `A A A A A A A A` | 0.000 | — | 1.000 | 0.0000 | 1.30215 → 1.30215 |
| 17 | `A A A A B A B A` | +0.577 | −1.732 | 0.750 | 0.4330 | 1.30215 → 1.38876 |

| 轮次 | 抽样前选 A 的概率 | 本组答对 | 参数梯度 | 更新后选 A 的概率 |
| ---- | ----------------: | -------: | -------: | ----------------: |
| 1    |            50.00% |      3/8 |  −0.4841 |            52.42% |
| 2    |            52.42% |      6/8 |  −0.4330 |            54.57% |
| 3    |            54.57% |      7/8 |  −0.3307 |            56.21% |
| 4    |            56.21% |      6/8 |  −0.4330 |            58.33% |
| 5    |            58.33% |      5/8 |  −0.4841 |            60.66% |
| 6    |            60.66% |      5/8 |  −0.4841 |            62.94% |
| 7    |            62.94% |      4/8 |  −0.5000 |            65.24% |
| 8    |            65.24% |      5/8 |  −0.4841 |            67.41% |
| 9    |            67.41% |      6/8 |  −0.4330 |            69.28% |
| 10   |            69.28% |      7/8 |  −0.3307 |            70.67% |
| 11   |            70.67% |      3/8 |  −0.4841 |            72.64% |
| 12   |            72.64% |      5/8 |  −0.4841 |            74.52% |
| 13   |            74.52% |      7/8 |  −0.3307 |            75.75% |
| 14   |            75.75% |      7/8 |  −0.3307 |            76.95% |
| 15   |            76.95% |      3/8 |  −0.4841 |            78.62% |
| 16   |            78.62% |      8/8 |        0 |            78.62% |
| 17   |            78.62% |      6/8 |  −0.4330 |            80.04% |

第 15 轮的样本正确率仍可能只有 3/8。第 16 轮全对，组内缺少对比信号。第 17 轮重新采样，模型又能继续学习。这是单题、无动量的 SGD 实验，真实批次中的其他题也会影响参数。

建议特别观察**第 16 轮**。

这一轮模型生成的答案全部正确，于是所有 Reward 都相同，组内没有相对优劣，所有 Advantage 都变成了 0。

在这个单题 SGD 实验中，参数也就保持不变。

```mermaid
flowchart TB
    G["生成一组答案"]

    G --> A["全部正确"]
    G --> B["有对有错"]
    G --> C["全部错误"]

    A --> A1["奖励全部为 1"]
    B --> B1["奖励存在差异"]
    C --> C1["奖励全部为 0"]

    A1 --> Z["组内标准差为 0"]
    C1 --> Z

    Z --> N["没有有效的组内学习信号"]
    B1 --> Y["能够计算有效的相对优势"]
    Y --> U["更新模型参数"]

    style N fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style Y fill:#dcfce7,stroke:#16a34a,color:#14532d
    style U fill:#dcfce7,stroke:#16a34a,color:#14532d
```

这也解释了 Nemotron-Cascade 为什么在数学 RL 中使用 Dynamic Filtering，动态过滤大部分全对和全错的题目。[论文第 4.5.2 节](https://arxiv.org/html/2512.13607v2#S4.SS5.SSS2)

---

### 2.10 回到真实的大语言模型

前面的例子为了方便手算，每个答案只有一个 Token，模型也只有一个参数。

真实大语言模型拥有数十亿个参数，一份回答可能包含数万个 Token。

那么 GRPO 怎么处理？

#### 2.10.1 一份回答包含多个 Token

假设模型生成了一段完整的程序。

```python
def passed(score):
    return score >= 60
```

为了方便观察，将它简化拆成几个 Token。

```mermaid
flowchart TB
    Q["Prompt"] --> M["LLM"]

    M --> T1["Token 1<br/>def"]
    T1 --> T2["Token 2<br/>passed"]
    T2 --> T3["Token 3<br/>score"]
    T3 --> T4["Token 4<br/>return"]
    T4 --> T5["Token 5<br/>score"]
    T5 --> T6["Token 6<br/>大于等于"]
    T6 --> T7["Token 7<br/>60"]

    T7 --> V["运行完整程序"]
    V --> R["Reward = 1"]
    R --> A["Advantage = +1.2910"]

    style A fill:#dcfce7,stroke:#16a34a,color:#14532d
```

在结果监督（Outcome Supervision）模式下，同一份回答中的所有生成 Token 共享该回答的 Advantage。

#### 2.10.2 将 Advantage 分配到每个 Token

```mermaid
flowchart TB
    A["整份答案的 Advantage<br/>+1.2910"]

    A --> T1["Token 1"]
    A --> T2["Token 2"]
    A --> T3["Token 3"]
    A --> TN["Token N"]

    T1 --> L1["−1.291 × log P₁"]
    T2 --> L2["−1.291 × log P₂"]
    T3 --> L3["−1.291 × log P₃"]
    TN --> LN["−1.291 × log Pₙ"]

    L1 --> L["汇总有效 Token Loss"]
    L2 --> L
    L3 --> L
    LN --> L

    L --> B["反向传播"]

    B --> W1["输出层权重"]
    B --> W2["Attention 权重"]
    B --> W3["FFN 权重"]
    B --> W4["其他可训练参数"]

    style A fill:#dcfce7,stroke:#16a34a,color:#14532d
    style L fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    style B fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
```

对应的单步代理损失可以写成：

`L(θ) = −(1 / Σᵢ |oᵢ|) Σ(i=1…G) Σ(t=1…|oᵢ|) Âᵢ log π_θ(o[i,t] | q, o[i,<t])`

它表达了三个设计：

1. 每份回答先获得一个整体的优势值。
2. 每个 Token 有自己的条件生成概率。
3. 将所有有效生成 Token 的损失汇总，再进行反向传播。

这里也能看出结果监督的局限。即使一段程序只有一个运算符写错了，整份程序仍然可能获得负优势。训练系统无法单凭最终奖励直接定位出错的 Token。

#### 2.10.3 按有效输出 Token 汇总策略梯度

真实模型每次生成一连串 token。结果监督下，一份回答里的各个生成位置共用该回答的优势，每个位置则有自己的条件概率。对同一段代码而言，某个 token 的影响取决于它之前的上下文。

```mermaid
flowchart TB
    P["题目和当前模型"] --> O["生成整份程序"]
    O --> V["运行全部测试"]
    V --> A["同题比较<br/>得到这份程序的优势"]
    O --> L["计算各生成位置的 log 概率"]
    A --> M["按位置加权"]
    L --> M
    M --> F["汇总有效输出 token<br/>排除提示词和填充位置"]
    F --> B["反向传播到输出层和 Transformer 各层"]
    B --> U["AdamW 更新可训练权重"]
    U --> N["新一批题，重新生成"]
```

在这篇论文的单步同策略设定下，令 `T` 为整批有效回答 token 的总数，可用下式得到本轮的策略梯度。

`L_step = −(1/T) Σᵢ Σ(t=1…|oᵢ|) Âᵢ log π_θ(o[i,t] | qᵢ, o[i,<t])`

这里的优势先按每道题分别归一化。因为权重在不同位置和不同题目间共享，真实模型的一次更新不保证每个高分回答的概率都上升。单凭整份程序的分数，也无法直接定位代码里究竟哪个 token 出错。

---

### 2.11 原始 GRPO 与 Nemotron-Cascade 使用的 GRPO 有什么区别？

如果你去阅读 DeepSeek 最初提出 GRPO 的论文，会发现公式更复杂。

原始 GRPO 还包含概率比、裁剪机制和 KL 正则项。

```mermaid
flowchart TB
    subgraph ORI["原始 GRPO"]
        A["当前策略模型"]
        B["旧策略概率"]
        C["参考模型"]

        A --> R["计算新旧概率比"]
        B --> R
        R --> CL["Clip 裁剪"]

        A --> K["KL 散度"]
        C --> K

        CL --> L["最终训练目标"]
        K --> L
    end

    subgraph NC["Nemotron-Cascade"]
        M["当前策略生成答案"]
        M --> G["组内奖励标准化"]
        G --> P["Token 级策略梯度"]
        P --> U["仅更新一次"]
        U --> M
    end
```

| 机制             | 原始 GRPO          | Nemotron-Cascade         |
| ---------------- | ------------------ | ------------------------ |
| 组内奖励标准化   | 使用               | 使用                     |
| 独立 Critic 模型 | 不需要             | 不需要                   |
| 概率比           | 使用               | 更新前为 1               |
| Clip             | 使用               | 单次同策略更新时不起作用 |
| KL 正则项        | 使用               | 移除                     |
| 每批数据更新次数 | 可多次             | 严格一次                 |
| 损失聚合         | 按回答归一化后平均 | 按有效 Token 汇总        |

一个容易忽略的数学细节是，新旧策略的概率比虽然在更新前等于 1，但其对当前参数的导数仍然存在。前面我们使用的 Log Probability 代理损失保留了这条梯度路径。

因此，前面的手算过程与 Nemotron-Cascade 的单步策略梯度设定是一致的。论文实际 Code RL 使用 AdamW、`4×10⁻⁶` 的学习率，每批 128 道题，每道题生成 8 份答案。

参考 [DeepSeekMath 原始 GRPO 论文](https://arxiv.org/html/2402.03300#S4.SS1) 和 [Nemotron-Cascade 第 4.1.2 节](https://arxiv.org/html/2512.13607v2#S4.SS1.SSS2)。

#### 2.11.1 概率比与单步策略梯度的关系

[DeepSeekMath 第 4.1 节](https://arxiv.org/html/2402.03300#S4.SS1) 给出了带概率比、裁剪和参考策略 KL 项的原始目标。Nemotron-Cascade 每批只更新一次，并移除了 KL 项。在更新前，当前策略和采样策略一致，概率比 `ρ=π_θ/π_old` 的数值为 1，裁剪在此处不起作用。

分母的旧概率是常数，因此 `∇_θ ρ=ρ∇_θ log π_θ`。在 `ρ=1` 的位置，保留概率比求导与使用上面的对数概率代理损失给出同一个策略梯度。直接把概率比替换成常数 1 再求导会丢失这条梯度路径。若重复使用同一批数据更新多次，就不能继续套用这个单步简化。

[论文 Code RL](https://arxiv.org/html/2512.13607v2#S4.SS6.SSS2) 每批使用 128 道题，每道采样 8 次，优化器为 AdamW，学习率为 `4× 10⁻⁶`。本例的一个参数、一个 token 和 0.2 的学习率只用于展示数字如何变化。

---

### 2.12 从生成答案到参数更新的完整流程

```mermaid
flowchart TB
    Q["输入一道编程题"]
    M["初始模型 θ = 0<br/>正确答案概率 50%"]

    Q --> M

    subgraph S1["① Rollout 生成"]
        G["生成 8 份答案"]
        O["3 份正确，5 份错误"]
        G --> O
    end

    subgraph S2["② Reward 评分"]
        R["执行测试用例"]
        RV["奖励向量<br/>1 0 1 0 0 0 1 0"]
        R --> RV
    end

    subgraph S3["③ Advantage 组内比较"]
        ST["均值 0.375<br/>标准差 0.4841"]
        AD["正确 +1.2910<br/>错误 −0.7746"]
        ST --> AD
    end

    subgraph S4["④ Loss 与梯度"]
        LP["计算答案的 Log Probability"]
        LOSS["负优势加权对数概率损失"]
        BP["Backward<br/>梯度 −0.4841"]

        LP --> LOSS --> BP
    end

    subgraph S5["⑤ 参数更新"]
        OPT["SGD 更新<br/>学习率 0.2"]
        NEW["新参数 θ = 0.096825"]
        RESULT["正确答案概率 52.42%"]

        OPT --> NEW --> RESULT
    end

    M --> G
    O --> R
    RV --> ST
    AD --> LOSS
    M -.-> LP
    BP --> OPT

    RESULT -->|"重新采样，进入下一轮"| G

    style M fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style RV fill:#fef3c7,stroke:#d97706,color:#78350f
    style AD fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    style BP fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style RESULT fill:#dcfce7,stroke:#16a34a,color:#14532d
```

理解 GRPO，最重要的是掌握下面这五个环节之间的关系。

> **Reward 判断答案好不好。**
>
> **Advantage 判断答案比其他答案好多少。**
>
> **Log Probability 将答案与模型参数联系起来。**
>
> **Gradient 决定模型参数应该往哪个方向改变。**
>
> **Optimizer 真正执行参数更新。**

不断重复这个过程，模型就能够通过自己生成的答案和外部反馈，逐步提高解决问题的能力。
