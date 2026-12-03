---
title: Bespoke Nimble 如何训练和运行结构化判定器
description: 沿着训练样本、LoRA 训练和共享前缀推理，理解 Nimble 如何按给定 Schema 为候选答案评分。
lang: zh-CN
publishedAt: '2026-12-02'
topics:
  - agent-runtimes
sources:
  - label: bespokelabsai/nimble
    url: https://github.com/bespokelabsai/nimble
    revision: f136b3f75721fda4ea961f73993cc50b08488835
---

> **从 Jev 风格结构化判定器，到数据、训练、推理与 Agent Harness 集成**

> 整理日期：2026 年 9 月 22 日。
>
> 项目：`bespokelabsai/nimble`。
>
> 源码基准：`f136b3f75721fda4ea961f73993cc50b08488835`，下文简称 `f136b3f`。
>
> 本文根据前文对 GitHub 仓库文档和核心代码的阅读整理。性能、准确率和训练结果均来自仓库报告，不是本文重新执行模型推理或训练得到的结果。本文也不构成对后续版本或线上服务状态的再次核验。

---

## 内容导航

1. [先建立整体认识：Nimble 解决什么问题](#overview)
2. [Nimble 与 Jev、Qwen、LoRA 的关系](#relationship)
3. [输入与输出：Context、Schema 和类型化决策](#interface)
4. [核心原理：不生成答案字符串，只给候选 token 打分](#candidate-scoring)
5. [为什么快：短输出、共享前缀与候选投影](#performance-mechanism)
6. [数据构造：改变一个关键事实，让答案翻转](#data-curation)
7. [训练机制：候选分类交叉熵与 LoRA](#training)
8. [如何解读效果与性能报告](#evaluation)
9. [源码阅读路线与当前版本注意事项](#source-guide)
10. [在 M4、48 GB Mac 上如何开展实验](#mac-practice)
11. [接入 Agent Harness 与 RL 数据链路](#agent-integration)
12. [总结：最值得借鉴的完整闭环](#summary)
13. [参考资料与源码链接](#references)

---

<a id="overview"></a>

## 一、先建立整体认识：Nimble 解决什么问题？

### 1.1 一句话理解

**Nimble 是一套用开放模型构建 Jev 风格结构化判定器的实验方案：它不仅提供模型，还提供数据构造方法、LoRA 训练代码、推理实现和评测工具。**

发布的 `Bespoke-Nimble-9B` 基于 `Qwen3.5-9B`，主要完成选择、布尔判断和等级评分，而不是生成解释、代码或完整的长篇回答。作者明确说明，项目借鉴了 Jev 的 System One 思路，但发布模型不是从 Jev 蒸馏出来的。[^readme]

先记住这条主线：

```text
已有语言理解能力的开放模型
              +
针对判断任务的数据与微调
              +
受约束的候选评分实现
              ↓
程序可以直接使用的类型化判定组件
```

### 1.2 很多业务不需要模型“写一段话”

假设 Agent Harness 收到下面的执行结果：

```text
Agent 尝试运行测试。

终端返回：
ModuleNotFoundError: No module named 'pytest'

测试尚未开始执行。
```

系统接下来可能只需要知道：

```text
这属于哪类失败？

code_error          代码逻辑错误
environment_error   环境依赖问题
timeout             执行超时
unknown             信息不足
```

普通 LLM 可以用自然语言解释：

```text
这看起来是环境依赖问题，因为当前环境没有安装 pytest……
```

但是，对程序而言，真正需要的可能只是下面这种结果形状：

```json
{
  "failure_type": "environment_error"
}
```

这就是 Nimble 选择的路线：

> 把模型当成一个根据上下文和判定标准，为候选答案打分的组件，而不是一个负责组织语言的聊天机器人。

Nimble 的核心输入是 `context + schema`，核心输出是类型明确的答案、每个候选答案的概率，以及候选 logits。输出对象由程序组装，不需要先让模型生成 JSON，再解析模型生成的文本。[^parallel-schema][^parallel-scorer]

### 1.3 模型判断，程序执行决策

```mermaid
flowchart TD
    A[上下文 Context] --> D[Nimble 候选评分]
    B[问题与判断标准] --> D
    C[候选答案 Schema] --> D
    D --> E[最可能的答案]
    D --> F[候选概率与 logits]
    E --> G[应用层决策逻辑]
    F --> G
    G --> H[路由或重试]
    G --> I[升级到大模型]
    G --> J[人工复核]
```

这里最重要的分工是：

**模型负责语义判断，程序负责把判断结果转换成系统行为。**

例如，模型给出“环境依赖问题”，并不意味着模型本身已经安装依赖或决定了完整修复计划。是否允许重试、采用哪个恢复流程、是否需要人工批准，仍然由应用层管理。

### 1.4 它不是 Agent Harness，也不是 Sandbox

仓库包含数据构造、训练、结构化评分、评测和服务化实现，但不负责完整的 Agent 工具循环，也不负责隔离执行代码。[^readme][^modal-serving]

放到熟悉的 Agent 系统中，可以这样定位：

```text
Agent Harness
    │
    ├── LLM
    │     规划、写代码、解释、复杂推理
    │
    ├── Tools / Sandbox
    │     执行动作，返回观测
    │
    └── Nimble
          对观测、动作或结果做局部结构化判断
```

因此，Nimble 更适合作为 Agent 系统中的判定模块，而不是替代整个 Agent。

---

<a id="relationship"></a>

## 二、Nimble 与 Jev、Qwen、LoRA 的关系

### 2.1 与 Jev 的关系：借鉴使用方式，不是官方开源或蒸馏版本

TypeSafe 对 System One 的描述，是理解自然语言输入，但返回软件可以直接使用的类型化决策和概率，而不是生成自由文本。Jev 是其对应模型，Nimble 借鉴的主要就是这种使用方式。[^typesafe-system-one][^readme]

需要分清三个概念：

| 说法                          | 当前 Nimble 的实际情况           |
| ----------------------------- | -------------------------------- |
| Jev 的官方开源版本            | 不是                             |
| 用 Jev 的输出训练出的蒸馏模型 | 当前发布模型不是                 |
| 开放实现的 Jev 风格判定方案   | 是，包含数据、训练配方和推理代码 |

当前训练使用合成数据中的硬参考标签，不使用 Jev 概率分布作为训练目标。仓库保存某些 Jev 结果用于比较或潜在后续研究，也不意味着已经用它们训练了发布模型。[^readme][^schema-train]

### 2.2 与 Qwen 的关系：复用基座的语言理解能力

Nimble 不是从零训练的新模型架构，而是在已有 Qwen3.5-9B 基座上进行针对性微调，并配合专门的推理实现。[^training-guide]

可以理解成：

```text
Qwen3.5-9B 已有的语言理解能力
                +
针对结构化判断任务的 LoRA 微调
                +
受约束的候选评分实现
                =
Bespoke-Nimble-9B 的使用体验
```

这里需要区分“模型能力”与“调用方式”：

| 层次             | 作用                               |
| ---------------- | ---------------------------------- |
| 基座模型         | 提供原有的语言理解和知识能力       |
| LoRA 微调        | 改善特定判定任务上的决策行为       |
| Schema 与 prompt | 定义本次需要判断什么、有哪些选项   |
| Scorer           | 读取候选分数，形成概率和类型化输出 |
| 应用层           | 根据结果采取动作，并处理不确定性   |

### 2.3 发布物与完整权重不是一回事

前文查阅的 Hugging Face 发布物主要是约 **165 MiB 的 LoRA adapter**，不是一份完整的 9B 基座权重。运行时仍需要对应版本的 Qwen3.5-9B。发布物大小应理解为当时所读版本的情况，而不是未来版本的固定属性。[^model-card]

因此，下载一个体积较小的 adapter，不代表整个系统只需要数百 MiB 的内存。

```text
基础权重：Qwen3.5-9B
          +
增量权重：Nimble LoRA adapter
          ↓
加载 adapter 推理，或先合并为完整模型再推理
```

后面介绍的 Mac MLX 路径，需要使用事先准备好的合并模型目录，而不是直接把 adapter 目录交给 `ParallelScorer`。[^readme]

---

<a id="interface"></a>

## 三、输入与输出：Context、Schema 和类型化决策

### 3.1 Context 是证据，Schema 是问题与规则

可以把两者分开理解：

| 输入     | 含义                   | 示例                             |
| -------- | ---------------------- | -------------------------------- |
| Context  | 本次判断能够使用的证据 | 执行日志、用户请求、工具结果     |
| 字段定义 | 要回答的问题           | 失败属于哪一类                   |
| 候选答案 | 允许返回的结果集合     | 环境错误、代码错误、超时、未知   |
| 候选描述 | 区分类别的判断标准     | 测试未启动且依赖缺失属于环境错误 |

当前本地 schema 是扁平的字段映射，每个字段必须有非空描述，只接受 `enum` 和 `boolean` 两类定义。嵌套字段和其他类型会被拒绝。[^parallel-schema]

下面是一个用于理解接口的简化例子：

```python
schema = {
    "failure_type": {
        "type": "enum",
        "description": "Classify the directly observed cause of the failure.",
        "choices": [
            "code_error",
            "environment_error",
            "timeout",
            "unknown",
        ],
        "choice_descriptions": {
            "code_error": "Tests ran and exposed incorrect program behavior.",
            "environment_error": "The environment prevented tests from starting.",
            "timeout": "Execution exceeded a time limit.",
            "unknown": "The evidence is insufficient for the other categories.",
        },
    }
}
```

这个例子是为 Agent Harness 场景设计的接口示例，不是对 Nimble 在该场景中准确率的验证。

### 3.2 Choice、Boolean 和 Score 如何对应？

从业务视角，可以有三种任务；但本地通用 schema 的直接类型只有 `enum` 与 `boolean`。[^parallel-schema]

| 业务任务 | 本地表示 | 结果处理 |
| --- | --- | --- |
| Choice：类别选择 | `enum` | 取概率最大的候选 |
| Boolean / Noul：真假判断 | `boolean` | 返回布尔值，以及 true/false 的概率 |
| Score：等级评分 | 用 `enum` 表示 `"0"`、`"1"`、`"2"` 等等级 | 返回最可能等级，或进一步计算等级期望 |

**不要直接在本地 `ParallelScorer` 的 schema 中写 `type: "score"`。** 当前校验代码会拒绝这个类型。训练评测代码能够对等级任务计算额外指标；服务化 API 则提供了对应的 Score 接口。[^parallel-schema][^schema-train][^modal-serving]

### 3.3 等级评分：最可能等级不等于等级期望

假设得到下面的概率分布。以下数值只是示意，不是模型实测结果：

| 等级 | 概率 |
| ---- | ---: |
| 0    |  0.1 |
| 1    |  0.2 |
| 2    |  0.7 |

最可能等级为：

```latex
\operatorname{argmax}_s p(s)=2
```

等级期望为：

```latex
\mathbb{E}[S]
=\sum_s s\,p(s)
=0\times0.1+1\times0.2+2\times0.7
=1.6
```

这个 `1.6` 是根据概率分布计算出来的，不需要模型生成字符串 `"1.6"`。

训练评测中的 `decision_result()` 会分别记录等级预测和 `expected_score`；服务化 Score 返回的是基于零起始等级索引的期望及其分布。[^schema-train][^modal-serving]

### 3.4 当前能力边界

当前发布方案面向文本判断；即便基座包含视觉部分，也不能据此认定 Nimble 的当前接口支持图像判断。它只能从给定答案中选择，不负责生成解释、任意文本、嵌套 JSON 或从上下文自由抽取文本片段。[^readme]

本地枚举字段支持 1–26 个不同字符串选项，布尔字段有两个候选。各字段分别评分，跨字段业务一致性需要应用层检查。[^parallel-schema][^parallel-scoring]

---

<a id="candidate-scoring"></a>

## 四、核心原理：不生成答案字符串，只给候选 token 打分

### 4.1 先把业务答案映射成 A、B、C……

对于下面的候选答案：

```text
code_error
environment_error
timeout
unknown
```

Nimble 建立如下映射：

```text
A → code_error
B → environment_error
C → timeout
D → unknown
```

问题、候选值、判定标准和映射关系会一起进入 prompt。模型被要求只选择一个字母代码，`prepare_prompts()` 负责构建这一过程。[^parallel-schema]

### 4.2 为什么不直接比较完整业务标签？

不同字符串经过 tokenizer 后，可能对应不同数量的 token：

```text
某个标签 → 1 个 token
另一个标签 → 3 个 token
再一个标签 → 5 个 token
```

如果直接比较完整字符串，就需要处理多 token 序列概率、长度差异等问题。映射成单 token 的代码后，所有候选答案都变成同一个答案位置上的竞争。

源码没有简单假设字母总是单 token，而是验证：

> 在当前完整 prompt 的答案边界上，追加代码后，是否恰好增加一个普通 token，并且没有改变前面的 token 序列。

同时还会检查不同代码是否具有不同 token ID。这让候选评分协议不只是字符串层面的约定，而是经过 tokenizer 边界验证的输入协议。[^parallel-schema]

### 4.3 读取下一位置的候选 logits

模型处理完整输入后，可以得到下一位置各 token 的原始分数。假设候选代码对应的分数如下，仍然只是示意：

```text
A：1.2
B：4.8
C：0.4
D：0.8
```

这些分数称为 logits。

本地 scorer 只在允许候选集合上做 softmax：

```latex
p_i=
\frac{\exp(z_i/T)}
{\sum_{j\in C}\exp(z_j/T)}
```

其中，$z_i$ 是候选 logit，$C$ 是当前问题的候选集合，$T$ 是 temperature，默认值为 1。随后选择分数最高的候选，并映射回业务值。[^parallel-scorer][^cuda-scorer]

```text
候选 B 分数最高
        ↓
B 对应 environment_error
        ↓
Python 组装类型化输出
```

因此：

**返回 JSON，不等于模型生成了 JSON。**

### 4.4 这不是一组固定业务类别的永久分类头

Nimble 并不是为 `environment_error`、`timeout` 等具体业务类别永久增加一组分类参数。

当前本地实现使用原模型输出层中对应 A、B、C 等候选代码的权重行；本次类别的具体含义，仍由输入 schema 和候选描述定义。[^parallel-schema][^parallel-scorer]

可以理解为：

```text
固定的是：候选代码的 token 表示

动态的是：本次 A、B、C 分别代表什么，以及判定规则是什么
```

这也是它能够通过更换 schema 来执行不同判定任务的关键。

### 4.5 概率不等于可靠性保证

这里的概率表达的是：

> 在当前给定的候选集合内，模型对各选项的归一化偏好。

它不自动表达：

> 当模型给出 0.9 时，实际就有 90% 的正确率。

当前本地 scorer 明确返回 `temperature_fitted: False`。项目没有声称默认概率已经完成可靠校准，文档也提示了位置偏好、prompt 敏感性和候选限制等问题。[^parallel-scorer][^parallel-scoring]

例如，当所有候选都不适用时，softmax 仍然会把概率分配给这些候选。只看其中最大的一个，并不能判断候选集合是否完整。

对于 Harness 集成，一个合理的应用层设计是保留 `unknown`、`other` 或 `needs_review` 这样的出口，并使用自己的验证数据评估概率阈值，而不是把一个看似很高的概率直接当成安全保证。

---

<a id="performance-mechanism"></a>

## 五、为什么快：短输出、共享前缀与候选投影

### 5.1 减少长输出的自回归生成

传统生成式判定可以概括成：

```text
读完输入
    ↓
生成解释
    ↓
继续生成解释
    ↓
生成 JSON
    ↓
解析 JSON
```

Nimble 的本地路径更接近：

```text
读完输入
    ↓
计算答案位置的候选 logits
    ↓
组装类型化输出
```

但必须区分：

**只判定一个答案 token，不代表只处理一个 token。**

长上下文仍然需要 prefill，仍然要经过模型各层计算。本地实现省掉的是长输出生成过程，而不是输入理解过程。[^parallel-scorer][^cuda-scorer]

### 5.2 多字段问题可以复用公共上下文

假设同一份执行结果，需要回答三个问题：

```text
failure_type
requires_review
is_recoverable
```

直接实现可能是：

```text
完整上下文 + 完整 schema + 问题 1 → 判定
完整上下文 + 完整 schema + 问题 2 → 判定
完整上下文 + 完整 schema + 问题 3 → 判定
```

这会重复处理相同的长输入。

MLX 的 `ParallelScorer` 把 prompt 拆为公共前缀和字段后缀：

| 部分     | 包含内容                                           |
| -------- | -------------------------------------------------- |
| 公共前缀 | 系统指令、context、全部字段的 schema、候选答案映射 |
| 字段后缀 | 指定本次要回答哪个字段，以及对应的聊天模板结尾     |

公共前缀只 prefill 一次，然后各字段从相同前缀状态分叉，处理自己的短后缀。字段后缀可以进入同一次批处理计算，而不是启动多个模型进程。[^parallel-scoring][^parallel-scorer]

```mermaid
flowchart TD
    A[公共前缀：指令、上下文、完整 Schema] --> B[Prefill 一次]
    B --> C[保存前缀模型状态]
    C --> D[字段 1 后缀]
    C --> E[字段 2 后缀]
    C --> F[字段 3 后缀]
    D --> G[字段 1 候选 logits]
    E --> H[字段 2 候选 logits]
    F --> I[字段 3 候选 logits]
    G --> J[程序组装输出]
    H --> J
    I --> J
```

### 5.3 公共前缀按 token 确认，而不是按字符串想当然切分

BPE 可能在文本边界发生合并。字符串的公共前缀，不一定能直接当成精确可复用的 token 前缀。

`prepare_prompts()` 会确认：

```text
公共 prefix tokens + 当前 suffix tokens
```

能够严格重建当前字段对应的完整 prompt tokens。[^parallel-schema]

这个检查的价值在于，避免所谓“缓存优化”实际改变了模型输入，从而把输入变化带来的结果差异误认为只是数值误差。

### 5.4 保存的状态不只有传统 attention 的 KV

`broadcast_cache()` 同时处理 `KVCache` 和 `ArraysCache`。针对这里使用的混合模型，除了普通 attention 的 KV，还需要保留并分叉线性注意力相关的卷积、递归状态。[^parallel-scorer][^parallel-scoring]

每个字段分支有自己的缓存对象，某个分支的更新不能污染公共前缀，也不能影响其他字段分支。

```text
公共前缀状态
    │
    ├── 分支 A 的缓存对象 → 处理字段 A
    ├── 分支 B 的缓存对象 → 处理字段 B
    └── 分支 C 的缓存对象 → 处理字段 C
```

需要注意：缓存广播可能共享初始存储，但分支的追加或更新仍可能分配、物化新数组。它不是“字段数量增加但内存永远不增长”的保证。[^parallel-scoring]

### 5.5 只计算候选需要的输出层

本地 MLX 和 CUDA scorer 获取最后的 hidden state 后，只取 A、B、C 等候选 token 对应的输出权重行，进行小规模投影，不计算整个词表的输出。[^parallel-scorer][^cuda-scorer]

概念上相当于：

```text
最后位置的 hidden state
            ↓
只与候选 token 的输出层权重做投影
            ↓
少量候选 logits
```

这项优化与“减少自回归输出长度”不同：前者减少答案位置的输出投影工作，后者减少连续生成多个输出 token 的工作。

### 5.6 字段独立，不代表业务结论一定一致

各字段能够看到同一份上下文和完整 schema，但看不到其他字段已经选出的答案。[^parallel-scoring]

因此，系统可能需要应用层一致性规则，例如：

```text
如果 failure_type = unknown，
是否应该同时要求 requires_review = true？
```

这种跨字段约束不会因为模型采用并行评分就自动成立。

### 5.7 当前有三条不同的推理路径

| 路径 | 公共上下文处理方式 | 主要用途 |
| --- | --- | --- |
| 本地 MLX `ParallelScorer` | 一次 prefill，再批量评分字段后缀 | Apple Silicon 本地实验 |
| 本地 PyTorch `CudaCandidateScorer` | 每个字段重新计算完整 prompt | GPU 上的直接评分与评测 |
| SGLang / Modal 服务 | 公共前缀预热，再并发调度字段分支 | HTTP 服务化 |

这些差异可以分别在本地 scorer 和服务化文档中确认。[^parallel-scorer][^cuda-scorer][^modal-serving]

**“CUDA scorer 没有共享前缀”是当前本地参考实现的限制，不是 NVIDIA GPU 无法进行前缀复用。** 仓库另一个 SGLang 服务路径已经实现了相应调度方式。

还有一个重要区别：SGLang 路径当前通过生成 token 来取得对应的 log probabilities，会产生一个丢弃的预热 token，以及每个字段一个 token。因此，$N$ 个字段对应 $N+1$ 个输出 token。它不等同于本地 scorer 那种不走文本生成接口、直接读取候选分数的实现。[^modal-serving]

### 5.8 如何理解并行评分的实际收益？

从执行结构上看，收益至少需要拆成三部分：

```text
减少长输出生成
        +
避免多字段重复 prefill
        +
字段后缀批处理与候选输出投影
```

项目提供 `parallel`、`cached_serial` 和 `independent` 三种 MLX 模式，分别用于观察批处理、共享缓存但串行处理字段、以及逐字段完整计算的差异。[^parallel-scoring]

因此，在分析速度时，不应该把所有收益都笼统归因于“字段并行”。有些场景中，最大的收益实际来自避免重复读取公共上下文。

---

<a id="data-curation"></a>

## 六、数据构造：改变一个关键事实，让答案翻转

### 6.1 为什么只有候选 logits 还不够？

一个自然问题是：

> 既然只是取候选 logits，直接拿 Qwen 来做不就可以了吗？

确实可以。仓库也对未微调的基座进行了候选评分对照。Nimble 的另一部分价值，是使用专门的数据和微调改善判断能力，而不只是提供一种推理包装。[^readme]

### 6.2 对比式构造的核心例子

仓库中的示例可以概括为下面的判定规则：

```text
只有具备该账户退款授权的人签署，
这笔退款才算获得授权。
```

原始样本的证据是：

```text
证据 A：只有 Mira 可以批准账户 42 的退款。

证据 B：这笔退款唯一的授权记录由 Mira 签署。
```

对应答案为：

```text
true
```

现在只改变证据 B 中的一个名字：

```text
证据 B：这笔退款唯一的授权记录由 Noah 签署。
```

其他上下文、问题和规则保持不变，答案变为：

```text
false
```

这种构造方法希望模型学会把“谁有权限”与“谁签署”关联起来，而不是仅仅看到“退款”“授权”“签署”等词就选择 true。[^readme]

### 6.3 小范围编辑不是唯一验收标准

项目会检查候选样本的小范围编辑、关键事实变化、上下文一致性、标签是否确实翻转，以及文本是否通过其他方式泄漏答案。

其中“最多修改八个词”只是机械的局部性检查，不代表已经证明只改变了一个事实。还需要语义检查来确认事实变化和标签变化是预期的。[^curation-guide]

整个过程可以概括为：

```text
审查判定规则
      ↓
构造需要关联证据的原始样本
      ↓
做局部反事实修改
      ↓
分别检查原始样本和修改样本
      ↓
验证关键事实变化、上下文一致性和标签翻转
      ↓
通过全部验收后，保留完整样本对
```

### 6.4 证据删除测试：缺少信息不等于 false

一个特别值得借鉴的机制是证据删除测试：

```text
完整证据 A + B → 能够判断

删除 A，只保留 B → 关键事实应变成 unknown

删除 B，只保留 A → 关键事实也应变成 unknown
```

它要检查的是：这个判断是否真的需要两条证据，而不是模型只看一句，或者从其他上下文猜出答案。

项目明确区分：

**缺少证据，不等于答案为 false。**

删除后的样本只是验证用例，不会直接作为“答案为 false”的额外训练数据。[^curation-guide]

放到 Agent trace 场景中，这个区分同样重要：

```text
日志中没有出现“测试通过”
```

不能直接等价为：

```text
测试失败
```

也可能是测试未执行、日志不完整，或者当前观测没有包含相关结果。

### 6.5 最终标签由代码推导，但仍可能有噪声

项目的数据流程不是简单让模型随意写一个答案，而是：

```text
模型构造上下文与事实变化
            ↓
模型检查事实、证据与一致性
            ↓
Python 根据规则和已检查事实推导标签
            ↓
通过全部检查才保留
```

不过，事实理解和检查仍依赖模型，当前标签没有经过人工审核。多次分别调用同一个模型，仍可能重复产生同一种错误，因此不能把“通过模型检查”当作“人工确认的真值”。[^readme][^dataset-guide]

### 6.6 发布数据规模与来源家族

当前发布数据的基本情况如下：

| 项目                      |               数量或用途 |
| ------------------------- | -----------------------: |
| `data/train.jsonl`        |         2,676 条训练记录 |
| 训练中的原始/反事实样本对 |                 1,338 对 |
| `data/eval.jsonl`         |       324 条最终评测记录 |
| 训练来源家族              |                    34 个 |
| `data/manifest.json`      | 来源、完整性和验证元数据 |

同一个样本对必须保留在同一个 split，同一个来源家族也不能横跨训练与评测。训练家族与最终评测家族互不重叠。[^dataset-guide]

来源家族，可以理解为由同一个原始训练来源衍生出来的一组相关样本。

这里的重要原则是：

> 近似样本之间的关系，比单纯随机分配每一行更重要。

对于 SWE/Terminal 数据，类似的实践建议是按任务、仓库、问题来源或轨迹家族划分，避免把同一问题的轻微变体分到训练集和测试集两边。具体划分粒度需要根据实验目标决定。

### 6.7 离线验证与可追溯性

数据文件带有 manifest、校验哈希和证据验证信息。项目提供离线验证入口，用于检查文件完整性、记录数、来源家族分离及相关证据记录，不需要执行模型推理或调用 API。[^dataset-guide]

在相应依赖环境准备好后，可以从仓库根目录运行：

```bash
python -m nimble.training.verify_dataset
```

这里验证的是数据和实现约束，不是重新证明所有语义标签都正确。

---

<a id="training"></a>

## 七、训练机制：候选分类交叉熵与 LoRA

### 7.1 不是 RL，也不是学习生成 JSON

`nimble/training/schema_train.py` 的核心训练过程是：

```text
输入 context + schema + 当前字段
                ↓
得到答案位置的 logits
                ↓
取出允许候选的 logits
                ↓
与正确候选计算 cross-entropy
```

对于正确候选 $y$，损失可以写为：

```latex
\mathcal{L}
=-\log
\frac{\exp(z_y)}
{\sum_{j\in C}\exp(z_j)}
```

分母只覆盖当前允许的候选集合。训练目标不是完整解释文本，也不是一个需要自回归生成的 JSON 对象。`CandidateTrainer.compute_loss()` 对候选 logits 调用交叉熵。[^schema-train]

更准确的名称是：

**Schema 条件下的受监督候选分类微调。**

它不是 PPO、GRPO，也不是使用 Jev 软概率进行 KL 蒸馏。[^readme][^schema-train]

### 7.2 对比式数据不等于对比式损失

需要区分：

| 概念             | 当前做法                               |
| ---------------- | -------------------------------------- |
| 数据如何构造     | 原始样本与反事实样本成对构造           |
| 训练损失如何计算 | 使用每条样本的正确候选，计算分类交叉熵 |

因此，“数据是对比式构造的”不代表训练时使用了成对排序损失、对比学习损失或偏好优化。[^schema-train][^readme]

另外，正确标签保持在输入 prompt 之外。输入提供证据、schema 和候选定义；监督目标单独用于计算损失。[^training-guide]

### 7.3 训练路径与本地推理优化也要区分

从源码看，训练的 `candidate_logits()` 会请求最后位置的 logits，再 gather 当前候选，并屏蔽填充候选；本地 MLX/CUDA scorer 则直接选取候选对应的输出权重行进行投影。[^schema-train][^parallel-scorer][^cuda-scorer]

因此，不能把本地推理中的“只计算候选输出层”直接等同于“训练实现完全没有计算最后位置的全词表输出”。两者最终都使用候选分数，但执行路径并不完全相同。

### 7.4 LoRA 控制需要更新的参数规模

源码对语言模型内部的线性层挂载 LoRA，而不是全量更新整个基座。发布配方的主要参数如下：

| 项目             | 配置             |
| ---------------- | ---------------- |
| 基座             | Qwen3.5-9B       |
| LoRA rank        | 16               |
| LoRA alpha       | 32               |
| LoRA dropout     | 0.05             |
| 学习率           | $5\times10^{-5}$ |
| 有效 batch size  | 8                |
| 随机种子         | 17               |
| 训练精度         | BF16             |
| 最大 prompt 长度 | 2,048 tokens     |
| 最终训练轮数     | 1 epoch          |

这些配置来自训练脚本和训练指南。[^schema-train][^training-guide]

“只训练答案位置的分类损失”也不等于“只有答案 token 对应的少量参数会更新”。损失仍然通过模型计算图反向传播到所挂载的可训练 LoRA 参数。

### 7.5 一个容易看错的训练命令参数

训练指南中出现：

```text
--max-steps 1005
--stop-after-epochs 1
```

这不表示最终拟合执行了 1,005 次优化器更新。

指南说明，最终训练在一个 epoch、约 **335 次优化器更新**后停止，但保留了先前选定的三 epoch 线性学习率调度。[^training-guide]

也就是说，需要同时理解最大步数对应的调度配置，以及提前停止条件，不能只看一个参数来判断实际训练时长。

### 7.6 模型、Prompt、Tokenizer 是共同契约

训练产物不仅包括 adapter，还包括 tokenizer 和 `schema_config.json`。契约中记录基座 revision、prompt 代码哈希、输入长度限制、数据审计和训练参数等信息。[^schema-train]

可以把它理解为：

```text
模型行为契约
    │
    ├── 基座与 adapter 版本
    ├── tokenizer
    ├── prompt 构造方式
    ├── 候选代码与业务值映射
    ├── 输入长度与精度设置
    └── 数据及训练配置
```

因此，不能只复制权重，然后随意换一套 prompt 和候选编码，就默认获得相同模型行为。

服务化实现同样强调匹配训练 prompt，尤其是布尔编码：

```text
A → false
B → true
```

这对于模型服务工程的启发是：**不仅版本化 weights，也要版本化输入构造和输出解释协议。**[^modal-serving]

### 7.7 最终 holdout 不用于调参

`data/eval.jsonl` 是冻结的最终评测集，不应该被反复用于选择超参数或检查点。要进行新的调参，应从训练来源家族中划分内部验证集。[^dataset-guide][^training-guide]

对于自己的实验，也应保留这个区分：

```text
训练数据：用于更新参数

内部验证数据：用于选择配置

最终测试数据：用于最终报告
```

---

<a id="evaluation"></a>

## 八、如何解读效果与性能报告

### 8.1 两组质量评测需要分开看

项目既报告了自己构造的合成 holdout，也补充了公开人工标注数据集的评测。两者回答的问题不同：

| 评测               | 更直接回答的问题                           |
| ------------------ | ------------------------------------------ |
| 324 条合成 holdout | 模型在该类构造任务上的判定能力是否改善     |
| 公开人工标注子集   | 面向其他具体任务时，与外部标注的一致性如何 |

它们都不自动构成对全部业务场景的通用能力保证。[^readme][^public-benchmarks]

### 8.2 324 条合成 holdout 的结果

仓库报告：

| 模型                         | 与参考标签匹配的数量 | 匹配率 |
| ---------------------------- | -------------------: | -----: |
| Qwen3.5-9B，未进行该任务微调 |            215 / 324 | 66.36% |
| Bespoke-Nimble-9B            |            292 / 324 | 90.12% |
| Jev 1.13.0                   |            302 / 324 | 93.21% |

这些数值来自仓库的比较结果。[^readme][^holdout-results]

在这个范围内，可以得出：

**专门的数据和微调改善了同一个 9B 基座的候选判定能力。**

但不应该直接推导成：

```text
Nimble 在所有任务上都已经接近 Jev。
```

原因是，这 324 条记录来自 162 对相关样本，只有六个来源家族，标签为合成、模型检查的结果，而非人工逐条审核。它是一个覆盖范围较窄的测试。[^readme]

此外，仓库提到推理精度会影响非常接近打平的候选。例如，未微调 9B 的一次新运行中，一个原本接近 50/50 的答案发生改变，使匹配数从 214 变为 215。因此，不宜对个位数样本差异做过度解读。[^readme]

### 8.3 公开人工标注数据：13 个子集、3,880 条记录

仓库补充的公开评测覆盖意图路由、问答判断、文本蕴含、安全分类、摘要评分等任务，共计 13 个子集、3,880 条记录，比较 Nimble 与 Jev 1.13.0。[^public-benchmarks]

报告的汇总如下：

| 指标                           | Nimble-9B | Jev 1.13.0 |
| ------------------------------ | --------: | ---------: |
| 13 个子集宏平均匹配率          |     74.8% |      76.0% |
| 全部记录合并匹配率             |     75.9% |      77.3% |
| Choice 子集宏平均              |     81.6% |      82.9% |
| Noul 子集宏平均                |     80.2% |      84.6% |
| Score 子集宏平均，精确等级匹配 |     54.6% |      50.1% |

这些数字应作为仓库报告的特定版本、特定子集结果来引用。[^public-benchmarks]

宏平均与合并匹配率的区别是：

```text
宏平均：各子集指标等权平均。

合并匹配率：将全部记录放在一起，按记录数统计。
```

因此，两者对大、小子集采用的权重不同。

### 8.4 如何理解这些公开结果？

一个合理判断是：

**Nimble 已经是值得认真进行自有数据测试的开放判定模型，但能力差异高度依赖具体任务。**

尤其不能因为 Score 的精确等级匹配率更高，就概括成“所有评分任务都更好”。仓库还比较了等级期望的绝对误差，不同评分子集各有差异。[^public-benchmarks]

需要把这些问题分开：

```text
选中的等级是否恰好等于标注等级？

概率加权后的期望等级与标注相差多远？

概率分布本身是否可靠？
```

只看其中一个指标，容易遗漏其他重要差异。

### 8.5 准确率接近，不代表概率质量接近

在该公开评测报告中，Jev 在 13 个子集中的 **11 个上有更低的 ECE**，在 **10 个上有更低的 Brier score**。[^public-benchmarks]

ECE 用于描述预测概率与实际正确频率之间的偏差；Brier score 衡量概率分布与标签之间的误差。它们与最终 argmax 是否选对有关，但并不是同一个问题。

对于 Harness 集成，下面两种用途的要求不同：

```text
用途 A：只使用 argmax 做离线分类。

用途 B：根据概率阈值自动决定继续执行、重试或升级。
```

用途 B 更依赖概率是否能在实际业务分布中可靠解释。因此，“最终类别准确率差不多”不足以证明可以直接采用相同自动化阈值。

### 8.6 公开评测仍然有局限

仓库提示，部分评分任务只来自很少的独立文章或来源家族，某些数据类别明显不均衡，而且不能排除公开数据出现在基座预训练中的可能性。[^public-benchmarks]

这意味着：同一篇文章的多个样本不一定是完全独立证据；高频类别可能主导总体准确率；公开评测也不能自动证明对全新业务分布的泛化能力。

因此，它们是有价值的外部证据，但仍需要自有数据上的验证，尤其是生产输入、长日志、中文场景和具体业务判定标准。

### 8.7 延迟数据：不是本文实测，也不是统一条件压测

README 报告了以下 Nimble 观测值：

| 运行环境      | 记录数 | 每例延迟中位数 |
| ------------- | -----: | -------------: |
| H100          |    120 |         106 ms |
| M5 Pro，64 GB |    324 |         444 ms |

这些例子每条只有一个问题，来自仓库保存的运行记录，不是受控的多并发服务压测，也不能直接换算成 M4 的性能。[^readme]

对延迟报告，应明确区分模型加载、预热、输入长度、字段数量、服务端计算、网络传输和缓存命中等条件。仅知道 GPU 型号和一个中位数，不足以估计完整系统表现。

### 8.8 “7.25 倍加速”对应什么条件？

并行评分文档中的 7.25 倍加速，来自早期 **Qwen3.5-4B** 在 **M5 Pro、64 GB** 上的八字段、较长上下文测试，不是发布的 Nimble-9B 在任意场景中的固定倍率。[^parallel-scoring]

对应场景的记录为：

| 执行方式                    |    耗时 |
| --------------------------- | ------: |
| 每个字段独立计算完整 prompt | 6.180 s |
| 共享前缀，但字段串行        | 1.100 s |
| 共享前缀，并行批处理字段    | 0.853 s |

从这些数字可以看出，大部分收益来自避免重复 prefill；相对已经复用前缀的串行路径，字段批处理带来的增益约为 1.29 倍。[^parallel-scoring]

文档也指出，在其单字段测试中，独立路径更快。因此，并行评分不是没有调度和缓存处理开销的免费优化。

---

<a id="source-guide"></a>

## 九、源码阅读路线与当前版本注意事项

### 9.1 推荐阅读顺序

建议按照“输入协议 → 推理 → 训练 → 数据与评测 → 服务”的顺序阅读，不必一开始进入所有数据生成脚本。

| 顺序 | 文件或目录 | 重点 |
| --- | --- | --- |
| 1 | `nimble/scoring/parallel_schema.py` | Schema 校验、A–Z 编码、prompt 构造、token 边界 |
| 2 | `nimble/scoring/parallel_scorer.py` | 共享 prefill、缓存分叉、字段批处理、候选投影 |
| 3 | `nimble/scoring/cuda_scorer.py` | 更直接的逐字段评分路径 |
| 4 | `nimble/training/schema_train.py` | Collator、候选分类损失、LoRA、训练产物契约 |
| 5 | `nimble/datasets/`、`nimble/evaluation/` | 数据构造、校验、结果统计 |
| 6 | `nimble/serving/` 与 `docs/MODAL_SERVING.md` | SGLang 服务和 TypeSafe 风格 API |

前四个文件可以把输入、输出、推理和训练目标串起来；后续部分负责数据闭环和服务集成。[^parallel-schema][^parallel-scorer][^cuda-scorer][^schema-train][^readme][^modal-serving]

### 9.2 一张源码职责图

```text
nimble/
├── scoring/
│   ├── parallel_schema.py    输入协议与 token 构造
│   ├── parallel_scorer.py    MLX 共享前缀评分
│   └── cuda_scorer.py        PyTorch GPU 独立评分
│
├── training/
│   └── schema_train.py       候选分类 LoRA 训练
│
├── datasets/                 数据构造与转换
├── evaluation/               质量评测与推理基准
└── serving/                  服务化推理

examples/                     Schema 和示例输出
data/                         发布训练集、holdout、manifest
docs/                         使用、训练、数据和服务文档
requirements/                 后端相关依赖
tests/                        离线和小模型检查
```

这是一张阅读用的职责摘要，不是仓库所有文件的完整清单。[^readme][^modal-serving]

### 9.3 默认 scorer 不一定是 Nimble

直接调用：

```python
scorer = ParallelScorer()
```

默认指向的是早期实验用的 Qwen3.5-4B 本地检查点，并不会自动下载和加载 Nimble-9B。需要明确传入准备好的模型路径和配置。[^parallel-scorer]

因此，验证结果前应先确认实际加载了哪个模型，而不是只看类名。

### 9.4 输入长度限制要按具体路径理解

| 路径或配置                         | 文档/源码中的长度 |
| ---------------------------------- | ----------------: |
| 发布模型训练与本地 quickstart 契约 |      2,048 tokens |
| 通用本地 scorer 构造参数默认值     |      4,096 tokens |
| SGLang 服务默认每分支 prompt 上限  |      8,192 tokens |

这些长度包含相应 prompt 的上下文、schema 和字段选择后缀，不应只计算业务文本长度。服务化文档说明，超过训练长度的输入接受范围更宽，但测试较少。[^training-guide][^parallel-schema][^parallel-scorer][^cuda-scorer][^modal-serving]

**服务接受一个长请求，不等于该长度下的判定质量已经验证。**

实际部署还需要明确模型契约、服务限制和质量验证范围之间的关系。

### 9.5 TypeSafe 风格 API 不等于行为完全一致

服务实现为了匹配训练格式，保留问题 ID、选项 key 和 schema 描述在 prompt 中。因此，字段命名可能影响预测。[^modal-serving]

服务的 Choice/Score confidence 采用基于归一化熵的计算方式，也不是对 Jev confidence 的精确复现，更不是经过校准的正确率。[^modal-serving]

因此，接口形状相似，只能说明集成方式接近，不能说明数值语义、边界行为和模型能力完全一致。

### 9.6 历史文档和发布版本要分开

当前发布训练集应以 `docs/DATASET.md` 的 **2,676 条**为准。另一个本地 v2 检查点使用过 **2,826 条**，其中额外 150 条不属于当前发布数据。[^dataset-guide][^training-guide]

部分数据构造文档保留了历史实验和已不再保存的旧目录，不能把这些路径和数字直接当作当前发布模型的配方。[^curation-guide]

复现实验时，建议同时记录：

```text
源码提交
模型与 adapter revision
tokenizer 与 prompt 契约
数据 manifest
推理后端与精度
```

这样才能避免模型、数据和实现版本混用。

---

<a id="mac-practice"></a>

## 十、在 M4、48 GB Mac 上如何开展实验

### 10.1 本地推理值得尝试，但内存预算不能只看 adapter

结合此前提到的 M4、48 GB 统一内存环境，尝试未量化本地推理具有合理条件，但这不是对实际峰值内存、并行字段数量或延迟的保证。

README 支持 Apple Silicon 原生 MLX 路径。未量化 9B 权重本身约需要 18 GB，推理还需要额外内存；LoRA 合并步骤也需要额外 CPU 内存和磁盘空间。[^readme]

可以把资源开销拆开理解：

```text
完整模型权重
      +
推理时的中间状态与缓存
      +
并行字段分支开销
      +
模型加载或 LoRA 合并时的临时开销
```

所以，不能仅根据 adapter 约 165 MiB 就估计整个运行环境很轻量。

### 10.2 当前 Mac 路径的明确限制

| 限制 | 含义 |
| --- | --- |
| 需要原生 macOS / Metal | 不是把现成 MLX runner 放进普通 Linux Docker 容器即可运行 |
| 不直接加载 LoRA adapter 目录 | 需要先按 README 准备合并模型 |
| 当前候选投影路径不支持量化权重 | 不能直接换成任意 4-bit 权重并假定兼容 |
| 默认模型不是 Nimble-9B | 需要显式使用准备好的模型配置 |

这些限制来自 README 与当前 `ParallelScorer` 实现。[^readme][^parallel-scorer]

### 10.3 环境准备的顺序

建议按照 README 的顺序操作：

```text
获取对应源码版本
        ↓
使用 Python 3.12 准备模型下载与合并环境
        ↓
下载发布物，读取模型契约
        ↓
加载固定版本的 Qwen3.5-9B 基座
        ↓
合并 LoRA，保存完整模型
        ↓
生成 .cache/nimble-model.json
        ↓
使用单独的 MLX 环境加载合并模型
```

模型准备与 MLX 推理使用不同依赖环境，避免把 PyTorch、MLX、Curator 的不同依赖要求混在一起。具体安装和完整合并脚本以本文源码基准对应的 README 为准。[^readme]

以下示例假设上述准备已经完成；它不包含下载基座和合并 adapter 的步骤。

### 10.4 模型准备好后的最小业务示例

```python
import json
from pathlib import Path

from nimble.scoring.parallel_scorer import ParallelScorer

config_path = Path(".cache/nimble-model.json")
if not config_path.is_file():
    raise FileNotFoundError(
        "请先按 README 完成模型下载和 LoRA 合并，生成 nimble-model.json。"
    )

config = json.loads(config_path.read_text(encoding="utf-8"))
scorer = ParallelScorer(**config)  # 加载一次，后续请求复用。

schema = {
    "failure_type": {
        "type": "enum",
        "description": (
            "Classify the directly observed cause of the failed test attempt."
        ),
        "choices": [
            "code_error",
            "environment_error",
            "timeout",
            "unknown",
        ],
        "choice_descriptions": {
            "code_error": "Tests ran and exposed incorrect program behavior.",
            "environment_error": (
                "Tests could not start because the execution environment "
                "or required dependencies were unavailable."
            ),
            "timeout": "Execution was terminated after exceeding a time limit.",
            "unknown": "The evidence is insufficient for the other categories.",
        },
    }
}

context = """
The agent attempted to run the test suite.
The terminal returned:
ModuleNotFoundError: No module named 'pytest'
No tests were executed.
"""

result = scorer.score(context, schema)

print(result["output"])
print(result["fields"]["failure_type"]["scores"])
```

示例的 schema 和调用方式对应当前接口。业务问题是为 Harness 场景设计的，不是仓库已经验证的生产能力；本文也没有实际执行这个模型调用。[^parallel-schema][^parallel-scorer]

验证时，应同时检查实际模型身份、所选答案和概率分布，而不是只看输出是否具有正确 JSON 形状。

### 10.5 “Mac 能推理”和“仓库可直接在 Mac 训练”是两回事

当前训练脚本围绕 CUDA 编写，包括 CUDA autocast、设备加载和 GPU 统计。官方训练指南也使用 NVIDIA GPU。[^schema-train][^training-guide]

因此，不能把现有训练命令直接当作 MLX 训练命令。

对于“在 Mac 上设计自己的数据，并微调类似 Jev 的模型”这一目标，Nimble 提供了有价值的方法参考，但迁移训练实现仍是独立工程工作。

一个更容易隔离问题的第一轮实验安排是：

| 环境          | 工作                                                 |
| ------------- | ---------------------------------------------------- |
| Mac           | 数据设计与检查、基线推理、评测工具、Harness 接入     |
| CUDA 训练环境 | 先复现官方候选分类 LoRA 目标，再替换为自己的训练数据 |

等候选分类损失、数据格式和评测闭环都清楚之后，再迁移到 Mac 训练框架，可以减少同时排查多个变量的难度。

---

<a id="agent-integration"></a>

## 十一、接入 Agent Harness 与 RL 数据链路

### 11.1 先选择局部问题，不要直接包办完整任务验收

结合 SWE、Terminal、Sandbox 和 RL 数据链路，比较值得首先实验的是范围清楚、证据有限、结果容易核验的局部判断，而不是直接询问：

```text
这个复杂任务最终做对了吗？
```

可以先设计这些问题：

| 局部判断                     | 输入证据                 | 预期用途           |
| ---------------------------- | ------------------------ | ------------------ |
| 失败更像代码错误还是环境错误 | 结构化执行状态与必要日志 | 选择不同处理流程   |
| 当前观测是否足以继续执行     | 当前子任务与最近观测     | 决定继续或补充信息 |
| 工具结果是否与当前子任务相关 | 子任务描述与工具结果     | 辅助观测筛选       |
| 轨迹是否缺少必要验证证据     | 轨迹摘要与验证记录       | 数据标记或人工复核 |

这是接入实验建议，不是 Nimble 已经在这些任务上得到验证的结论。

### 11.2 确定性检查优先，模型处理语义判断

一个适合实验的分层架构是：

```mermaid
flowchart TD
    A[Agent 执行工具] --> B[结构化结果与有限日志证据]
    B --> C[确定性检查]
    C -->|有明确规则| D[直接处理]
    C -->|需要语义判断| E[Nimble 局部判定]
    E -->|属于经过验证的可靠处理范围| F[Harness 路由]
    E -->|信息不足或不确定| G[LLM 或人工复核]
```

这个设计的第一条边界是：

**能确定性判断的事情，优先用代码。**

例如，进程退出码、明确的测试计数、文件是否存在，不必全部交给模型。Nimble 更适合日志和自然语言中的语义判断。

模型不应该替代原本准确、可审计的确定性信号。

### 11.3 不要因为有 score，就直接作为可信的 RL reward

第二条边界是：

**输出一个 score，不等于已经具备可信的奖励函数。**

是否通过测试、是否满足可以执行验证的任务约束，应尽量使用执行验证器。模型评分可以先作为辅助信号；如果要进入训练奖励链路，需要专门评估误判、分布偏移，以及策略是否会利用评分漏洞。

可以分开管理：

```text
执行验证器
    负责能实际检验的通过条件

模型判定器
    提供语义分类、辅助标签或质量信号

应用层 / 训练框架
    决定如何组合信号，以及何时拒绝自动判断
```

这是系统设计上的建议，而不是对当前 Nimble 已经具备 RL reward 可靠性的断言。

### 11.4 第一轮实验：保持评测集一致

建议使用同一份自有评测集比较：

```text
未微调 Qwen3.5-9B
        vs
Bespoke-Nimble-9B
        vs
Jev
```

这样可以尽量区分不同因素：

| 比较或观察                     | 希望回答的问题                       |
| ------------------------------ | ------------------------------------ |
| 未微调 Qwen 与 Nimble          | 专门数据和 LoRA 微调带来多少改善     |
| 相同 prompt 的不同本地执行模式 | 缓存与批处理对结果和性能有什么影响   |
| Nimble 与 Jev 的同任务结果     | 外部服务与开放模型在实际业务中的差异 |
| 接入前后的 Harness 行为        | 判定器是否真的改善系统成本和任务流程 |

这里的“保持一致”不仅指记录相同，也包括标签、判定标准和统计口径一致。不同后端的精度、prompt 和概率语义仍需要记录。

### 11.5 不只记录最终类别

建议最少把以下几个方面区分开：

| 维度         | 关注点                                 |
| ------------ | -------------------------------------- |
| 分类质量     | 最终类别是否正确，哪些类别容易混淆     |
| 概率质量     | 高概率结果是否更可靠，阈值是否需要调整 |
| 拒答与覆盖率 | 拒绝不确定样本后，还能自动处理多少输入 |
| 性能         | 输入长度、字段数、冷/热状态下的延迟    |
| 系统收益     | 是否减少了不必要的大模型调用或无效重试 |

特别要观察：低置信度样本升级后，剩余自动处理样本的准确率是否确实提高，而不是只用一个经验阈值作判断。

### 11.6 把自己的数据闭环建立起来

```text
从真实 Harness 流程找局部判断点
                ↓
定义 schema、候选与可核验标准
                ↓
收集原始观测和参考标签
                ↓
构造关键事实改变、答案翻转的样本对
                ↓
按任务或来源家族切分
                ↓
候选分类微调
                ↓
质量、概率与性能评估
                ↓
小范围接入，并保留升级路径
```

这条路线连接的是 Agent 工程、数据治理、模型训练和推理服务，而不只是调用一个新模型接口。

---

<a id="summary"></a>

## 十二、总结：最值得借鉴的完整闭环

### 12.1 关于 Nimble，应该保留的整体模型

Nimble 的价值不是单独某一个函数，而是把几层能力连起来：

```text
模型层：复用 Qwen 的语言理解能力

数据层：构造关键事实变化、答案翻转的判定样本

训练层：对允许候选计算分类交叉熵，并用 LoRA 微调

推理层：单 token 候选评分、公共前缀复用、程序组装输出

评测层：同时观察标签一致性、概率质量和性能

系统层：作为局部判定模块接入已有流程
```

其中，数据构造与训练提高判定能力；推理设计控制输出和重复计算开销；系统集成则决定这些能力是否真正转化为业务收益。[^readme][^training-guide][^parallel-scoring][^public-benchmarks]

### 12.2 需要避免的几种误解

| 误解 | 更准确的理解 |
| --- | --- |
| Nimble 是官方开源 Jev | 它是受 Jev 思路启发的独立开放方案 |
| 它从 Jev 蒸馏而来 | 当前发布训练使用非 Jev 来源的硬参考标签 |
| 返回 JSON 就是生成 JSON | 本地 scorer 读取候选分数，由代码组装结果 |
| 单 token 判定几乎不需要计算 | 长输入仍要 prefill 并经过模型计算 |
| 每个字段并行就必然一致 | 字段独立预测，业务一致性由应用层检查 |
| 概率 0.9 就意味着 90% 正确率 | 候选归一化概率未必经过校准 |
| 对比样本意味着对比损失 | 当前使用逐样本候选分类交叉熵 |
| Mac 能推理就能直接运行官方训练 | 现有训练脚本是 CUDA 路径 |
| 7.25 倍加速适用于所有场景 | 它来自特定 4B、多字段、长上下文测试 |
| 能输出 score 就能直接提供可靠 reward | 奖励用途需要额外验证和系统约束 |

表中项目行为和实现边界对应前文引用的源码及文档；奖励与系统集成部分属于本文建议。

### 12.3 最后的结论

**Nimble 展示了一条完整路径：把开放大模型已有的语言理解能力，通过专门构造的判定数据和候选分类微调，做成一个低输出开销、可本地部署、可嵌入程序流程的结构化判定组件。**

对 Agent Harness、Sandbox 和 RL 基础设施工作而言，最值得借鉴的不是“它已经完全替代 Jev”，而是这条工程闭环：

```text
定义需要的局部判断
        ↓
设计 schema 与可核验标准
        ↓
构造反事实判定数据
        ↓
进行候选分类微调
        ↓
验证准确率、概率质量与延迟
        ↓
接回 Harness，并保留确定性验证和升级路径
```

---

<a id="references"></a>

## 十三、参考资料与源码链接

以下 GitHub 文档和源码链接固定到本文基准提交，避免后续主分支变化影响阅读。Hugging Face 模型页和 TypeSafe 文档为动态页面；引用时应另外记录所用模型 revision 或文档版本。

### 13.1 项目与模型

| 资料 | 链接 |
| --- | --- |
| Nimble 项目主页 | [bespokelabsai/nimble](https://github.com/bespokelabsai/nimble) |
| 本文基准提交 | [f136b3f](https://github.com/bespokelabsai/nimble/commit/f136b3f75721fda4ea961f73993cc50b08488835) |
| 固定版本 README | [README.md](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/README.md) |
| 发布模型 | [Bespoke-Nimble-9B](https://huggingface.co/bespokelabs/Bespoke-Nimble-9B) |
| Jev / System One 概念 | [TypeSafe System One](https://docs.typesafe.ai/concepts/system-one) |

### 13.2 实现、训练与数据

| 资料 | 链接 |
| --- | --- |
| Schema 和 prompt 编译 | [parallel_schema.py](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/nimble/scoring/parallel_schema.py) |
| MLX 共享前缀评分 | [parallel_scorer.py](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/nimble/scoring/parallel_scorer.py) |
| PyTorch GPU 评分 | [cuda_scorer.py](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/nimble/scoring/cuda_scorer.py) |
| 候选分类 LoRA 训练 | [schema_train.py](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/nimble/training/schema_train.py) |
| 并行评分指南 | [PARALLEL_SCORING.md](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/PARALLEL_SCORING.md) |
| 训练指南 | [NIMBLE_TRAINING.md](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/NIMBLE_TRAINING.md) |
| 当前发布数据说明 | [DATASET.md](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/DATASET.md) |
| 数据构造与历史实验 | [TRAINING_EVAL_CURATION.md](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/TRAINING_EVAL_CURATION.md) |

### 13.3 评测与服务

| 资料 | 链接 |
| --- | --- |
| 324 条 holdout 结果 | [evidence-324-results.json](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/assets/evidence-324-results.json) |
| 公开人工标注评测 | [PUBLIC_BENCHMARKS.md](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/PUBLIC_BENCHMARKS.md) |
| SGLang / Modal 服务 | [MODAL_SERVING.md](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/MODAL_SERVING.md) |

---

[^readme]: Bespoke Labs，Nimble README，固定提交 `f136b3f`：[源码文档](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/README.md)。

[^typesafe-system-one]: TypeSafe，System One 概念文档：[官方文档](https://docs.typesafe.ai/concepts/system-one)。

[^model-card]: Bespoke Labs，Bespoke-Nimble-9B 模型发布页：[Hugging Face](https://huggingface.co/bespokelabs/Bespoke-Nimble-9B)。本文沿用前文所读版本的信息，没有重新验证动态发布页。

[^parallel-schema]: `nimble/scoring/parallel_schema.py`，固定提交 `f136b3f`：[源码](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/nimble/scoring/parallel_schema.py)。

[^parallel-scorer]: `nimble/scoring/parallel_scorer.py`，固定提交 `f136b3f`：[源码](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/nimble/scoring/parallel_scorer.py)。

[^cuda-scorer]: `nimble/scoring/cuda_scorer.py`，固定提交 `f136b3f`：[源码](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/nimble/scoring/cuda_scorer.py)。

[^parallel-scoring]: `docs/PARALLEL_SCORING.md`，固定提交 `f136b3f`：[并行评分指南](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/PARALLEL_SCORING.md)。

[^curation-guide]: `docs/TRAINING_EVAL_CURATION.md`，固定提交 `f136b3f`：[数据构造指南](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/TRAINING_EVAL_CURATION.md)。该文档包含历史实验，应结合当前 DATASET 和 NIMBLE_TRAINING 文档使用。

[^dataset-guide]: `docs/DATASET.md`，固定提交 `f136b3f`：[发布数据说明](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/DATASET.md)。

[^schema-train]: `nimble/training/schema_train.py`，固定提交 `f136b3f`：[训练源码](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/nimble/training/schema_train.py)。

[^training-guide]: `docs/NIMBLE_TRAINING.md`，固定提交 `f136b3f`：[训练指南](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/NIMBLE_TRAINING.md)。

[^holdout-results]: `assets/evidence-324-results.json`，固定提交 `f136b3f`：[合成 holdout 比较结果](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/assets/evidence-324-results.json)。

[^public-benchmarks]: `docs/PUBLIC_BENCHMARKS.md`，固定提交 `f136b3f`：[公开数据评测指南和结果](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/PUBLIC_BENCHMARKS.md)。

[^modal-serving]: `docs/MODAL_SERVING.md`，固定提交 `f136b3f`：[SGLang / Modal 部署指南](https://github.com/bespokelabsai/nimble/blob/f136b3f75721fda4ea961f73993cc50b08488835/docs/MODAL_SERVING.md)。
