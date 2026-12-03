---
title: AgentJev 如何为候选动作评分并接入工具调用检查
description: 从 Qwen3-0.6B 的候选评分头追到工具调用前的 Hook，看概率如何进入 Agent 的执行决策。
lang: zh-CN
publishedAt: '2026-12-02'
topics:
  - agent-runtimes
sources:
  - label: malevrigns/agent-jev
    url: https://github.com/malevrigns/agent-jev
    revision: main
---

> 项目仓库：<https://github.com/malevrigns/agent-jev>
>
> 整理日期：2026-09-23
>
> 内容范围：依据前文读取的仓库 `main` 分支源码、项目报告及公开模型卡整理，不代表后续仓库的最新状态。
>
> 验证边界：本文没有独立加载权重、运行服务、执行训练或复测性能。部署命令是根据源码和模型卡整理的操作示例，不是本地实测记录。

## 核心结论

**AgentJev 不是“调用 Jev API 的 Agent”，而是一个尝试实现 Jev 风格结构化决策的小模型项目。** 它使用 Qwen3-0.6B 理解状态、问题和候选答案，通过自定义候选评分头直接输出概率分布，而不是先生成一段文字，再从文字里提取答案。[模型实现][src-model]

项目同时提供模型、训练代码、HTTP 服务、Python 客户端，以及接入 Agent 工具调用前检查的 Hook。它的主要价值，是展示如何把一个已有小模型改造成可以嵌入软件控制流的决策组件，而不是替代完整的大模型 Agent。[推理引擎][src-engine]、[客户端][src-client]、[工具调用 Hook][src-hook]

可以先记住下面这个分工：

```text
大模型：提出计划、生成代码、构造候选动作。

决策模型：理解状态、比较候选、给出结构化判断与概率。

Agent Harness：依据策略决定是否执行、如何执行，并记录实际结果。
```

---

## 目录

1. [从 Coding Agent 的场景理解需求](#sec-01)
2. [AgentJev 与 Typesafe Jev 的关系](#sec-02)
3. [输入输出契约：State、Question、Candidates](#sec-03)
4. [模型原理：不生成 token，怎样完成判断](#sec-04)
5. [推理优化：共享前缀与候选微批处理](#sec-05)
6. [训练方法：学习候选分布，而不是下一 token](#sec-06)
7. [评测结果：怎样理解 79.25%](#sec-07)
8. [源码结构与请求调用链](#sec-08)
9. [Claude Code Hook：辅助判断，不是安全边界](#sec-09)
10. [本地部署与 API 调用示例](#sec-10)
11. [MacBook Pro 48GB：推理与训练的适配边界](#sec-11)
12. [如何接入自己的 Agent Harness](#sec-12)
13. [常见误解与总结](#sec-13)
14. [参考资料与源码索引](#sec-14)

---

<a id="sec-01"></a>

## 1. 从 Coding Agent 的场景理解需求

### 1.1 Agent 不只有生成，也有大量判断

一个典型的 Coding Agent 循环可以简化为：

```text
接收任务
   ↓
阅读代码
   ↓
修改文件
   ↓
运行测试
   ↓
分析结果
   ↓
决定下一步
   ↓
继续执行或结束
```

“修改代码”和“解释报错”通常需要生成内容，但流程中也有许多边界相对清楚的判断，例如：

```text
这次失败更像环境问题，还是代码问题？

接下来应该继续排查，还是交给更强的模型？

这个工具调用是否值得人工确认？

当前轨迹是否已经明显偏离任务目标？
```

这些判断的输出不一定需要是一篇分析文章，而可能只是一个布尔值、一个候选动作，或者一个风险等级。

AgentJev 提供的接口正是围绕这类结构化问题设计的：调用方提交状态、问题和候选内容，模型返回类型化答案及候选概率分布。[输入输出契约][src-contract]

### 1.2 在完整系统中的位置

```mermaid
flowchart TD
    A[任务与当前环境状态] --> B[大模型生成计划或候选动作]
    B --> C[AgentJev 评估状态与候选]
    C --> D[Agent Harness 应用执行策略]
    D --> E[工具执行与 Sandbox]
    E --> F[日志、测试结果与新状态]
    F --> B
```

上图是一种建议的集成方式，不表示仓库已经提供完整的端到端 Agent 平台。

它体现了三种职责：

| 组件          | 主要职责                     | 典型产物                 |
| ------------- | ---------------------------- | ------------------------ |
| 大模型        | 生成、规划、解释、构造候选   | 代码、计划、工具参数     |
| AgentJev      | 判断、候选比较、等级评分     | Boolean、Choice、Score   |
| Agent Harness | 执行策略、状态管理、工具调度 | 实际动作、轨迹、审计记录 |

### 1.3 不是所有判断都应该交给模型

一个重要的工程原则是：

> 能由程序确定的事实，优先用程序；需要理解语义的判断，才考虑模型。

例如，测试框架已经给出了退出码和结构化结果，就应该直接解析，而不是再问模型“测试是否通过”。

更值得交给决策模型的问题是：

> 这段日志是否表明测试根本没有开始执行，失败原因更可能是依赖下载或环境配置？

这里需要理解日志和上下文，而不仅是读取一个明确字段。

---

<a id="sec-02"></a>

## 2. AgentJev 与 Typesafe Jev 的关系

### 2.1 相近的是产品思路，不是官方实现身份

Typesafe 将 System One 描述为：读取状态，返回软件可以直接使用的类型化答案与概率，而不是生成长文本。官方 Jev 是这一类模型的具体产品。[Typesafe System One 文档][src-system-one]

AgentJev 采用相近的思路，但通过自己的模型和服务代码实现：

```text
Qwen3-0.6B 骨干
       +
自定义候选评分头
       +
决策训练数据
       +
概率校准
       +
本地推理服务
```

源码直接加载 Qwen3 骨干及 AgentJev checkpoint；通用推理路径不需要调用 Typesafe 或其他教师模型 API。[模型实现][src-model]、[推理引擎][src-engine]

因此，更准确的定位是：

> 一个开放源码、提供公开权重的结构化决策小模型实现，而不是 Typesafe Jev 的官方开源版本，也不是对官方内部架构的已验证复现。

公开权重信息见 [AgentJev 模型卡][src-weights]。

### 2.2 不应假设 API 完全兼容

虽然客户端注释中使用了与 Jev 风格对齐的说法，但项目服务说明明确指出：AgentJev 有自己的接口，没有声称与 Typesafe 或 NanoJev 的 API 完全兼容。[服务说明][src-service-readme]

接入系统时，应该以本项目实际契约为准，而不是将其他 Jev 客户端直接替换 URL 后就认为兼容。

### 2.3 它为什么值得学习

对希望自行实现 judge 或 decision model 的开发者来说，这个项目的价值在于：

```text
不仅能看到 API 返回什么，
还可以看到输入怎样编码、候选怎样评分、
模型怎样训练、概率怎样校准，以及推理怎样服务化。
```

---

<a id="sec-03"></a>

## 3. 输入输出契约：State、Question、Candidates

### 3.1 三部分输入

最核心的抽象是：

```text
State：当前发生了什么？

Question：希望判断什么？

Candidates：允许从哪些答案中选择？
```

例如：

```text
State：
最近三次运行测试都发生依赖下载超时；
代码尚未进入测试执行阶段。

Question：
接下来最有价值的操作是什么？

Candidates：
A. 检查依赖镜像源与网络连接。
B. 修改业务逻辑。
C. 提交当前代码。
```

模型不是自己发明 D、E、F，而是在调用方给出的候选中评分。接口支持每次请求传入新的候选描述，并将候选内容输入模型。[输入输出契约][src-contract]

需要区分两个概念：

> 接口允许动态候选，不等于模型已经被证明能准确处理任意新领域、任意新候选。

### 3.2 三种决策类型

| 类型 | 适合表达的问题 | 核心输出 | 当前接口约束 |
| --- | --- | --- | --- |
| `boolean` | 是否成立、是否需要介入 | 真/假概率和布尔值 | 两个候选 |
| `choice` | 给定候选中哪个更合适 | 最优候选、完整分布、前两名差距 | 2–255 个候选 |
| `score` | 按指定标准属于什么等级 | 等级分布、最可能等级、期望分数 | 2–10 个有序等级 |

三种类型最终都转换为候选集合，交给同一套模型评分。[输入输出契约][src-contract]

### 3.3 Boolean：模型概率与执行阈值是两回事

以下是用于解释字段的示意结果，不是实际推理输出：

```json
{
  "value": false,
  "probability": 0.12,
  "distribution": {
    "true": 0.12,
    "false": 0.88
  }
}
```

`probability` 表示命题为真的模型概率；当前服务使用 `0.5` 作为输出布尔值的分界。[输入输出契约][src-contract]

上层系统可以另外设置业务阈值。例如，涉及高风险操作时，不应仅因为超过默认分界就直接执行，而应结合校准结果、操作权限和人工审批策略。

### 3.4 Choice：相对偏好不等于动作成功率

假设得到如下示意分布：

```text
检查网络：0.80
修改代码：0.15
提交代码：0.05
```

它表达的是：

> 在当前状态、当前问题和当前候选集合内，模型更倾向于“检查网络”。

它不直接表达：

> “检查网络”有 80% 的真实成功概率。

如果候选集合发生变化，Softmax 归一化的分母会变化；本项目的候选集合评分头也会比较候选，因此不能将某个 Choice 概率当作与候选集合无关的绝对属性。[模型实现][src-model]

项目明确建议：需要每个动作的独立成功概率时，应逐动作构造 Boolean 问题，并在目标领域进行校准。[服务说明][src-service-readme]

### 3.5 Score：先预测等级分布，再计算期望

假设调用方定义了四个风险等级：

```text
0：基本无风险
1：低风险
2：中风险
3：高风险
```

模型给出示意分布：

```latex
P = [0.1,\ 0.2,\ 0.5,\ 0.2]
```

服务计算：

```latex
\operatorname{score}
= \sum_{i=0}^{K-1} iP_i
```

代入本例：

```latex
\operatorname{score}
= 0\times0.1 + 1\times0.2 + 2\times0.5 + 3\times0.2
= 1.8
```

所以：

```text
最可能等级：2
期望分数：1.8
```

它不是让模型直接生成字符串 `"1.8"`，也不是默认归一化到 0–1 的评分；当前实现使用从 0 开始的等级索引计算期望。[输入输出契约][src-contract]

### 3.6 ID 不参与语义判断

例如：

```json
{
  "options": {
    "inspect_network": "检查依赖下载失败是否由网络连接引起",
    "edit_code": "修改业务逻辑以修复实现错误"
  }
}
```

其中，`inspect_network` 和 `edit_code` 用于对应响应；实际送入模型的是候选描述。问题 ID 同样不会进入语义输入。[输入输出契约][src-contract]

因此，不要把关键含义只写在 ID 中，而把候选描述写成没有信息量的“执行操作”。

### 3.7 批量请求与输入长度

接口既支持一个状态对应多个问题，也支持多个状态的批量请求：

```json
{
  "requests": [
    {
      "id": "case_1",
      "state": "当前状态描述",
      "questions": [
        {
          "id": "needs_help",
          "type": "boolean",
          "question": "是否需要进一步人工检查？"
        }
      ]
    }
  ]
}
```

当前服务默认限制的是单条候选路径：

```latex
\text{状态 tokens} + \text{问题 tokens} + \text{一个候选 tokens}
\leq 2048
```

超出时明确拒绝，不静默截断。[输入输出契约][src-contract]

这属于当前服务的配置与验证边界，不应等同于 Qwen3 骨干模型原生上下文长度的上限。[Qwen3 模型卡][src-qwen]

---

<a id="sec-04"></a>

## 4. 模型原理：不生成 token，怎样完成判断

### 4.1 普通生成模型的输出路径

可以把普通语言模型简化为：

```text
输入文本
   ↓
Transformer
   ↓
每个位置的隐藏向量
   ↓
语言模型输出头 LM Head
   ↓
词表中每个 token 的概率
   ↓
选择下一个 token
   ↓
继续生成
```

AgentJev 则采用不同的输出路径：

```text
状态 + 问题 + 候选答案
            ↓
      Qwen3 Transformer
            ↓
       候选的隐藏向量
            ↓
       自定义候选评分头
            ↓
       每个候选的 logit
            ↓
          Softmax
            ↓
         概率分布
```

源码使用 `Qwen3Model`，而不是带有语言生成输出头的 `AutoModelForCausalLM`。[模型实现][src-model]

**这不是让 Qwen 少写几句话，也不是仅仅关闭 thinking，而是更换了模型的输出任务。**

### 4.2 每个候选怎样变成一个向量

项目将候选路径组织成：

```text
[STATE] 当前状态
[QUESTION] 当前问题
[CANDIDATE] 当前候选描述
```

有三个候选，就形成三条路径：

```text
状态 + 问题 + 候选 A
状态 + 问题 + 候选 B
状态 + 问题 + 候选 C
```

每条路径经过 Qwen3 后，取候选最后一个有效 token 的隐藏向量。源码通过 `cand_end_pos` 定位这个位置，再把结果放回问题与候选对应的张量位置。[模型实现][src-model]

可以写成：

```latex
h_i = f_\theta(s, q, c_i)
```

其中：

- $s$ 是当前状态；
- $q$ 是问题；
- $c_i$ 是第 $i$ 个候选；
- $h_i$ 是这条候选路径末尾的隐藏向量。

因为骨干使用因果注意力，候选末尾的位置能够读取前面的状态、问题和候选文本。直观上，这个向量表示的是：

> 在这个状态和问题下，这个候选意味着什么。

虽然这里将骨干称为“编码器”，但它依然是 Qwen3 的因果 Transformer，并不是改造成了 BERT 式双向编码器。[模型实现][src-model]

### 4.3 CandidateSetEncoder：不只独立评分，还比较候选

项目没有停留在“每个候选独立得到一个分数”，而是增加了候选之间的交互。

针对文中使用的 0.6B 骨干，可以把评分头简化为：

```text
候选向量：[候选数, 1024]
             ↓
       Linear 1024 → 256
             ↓
   两层候选集合 Transformer
             ↓
       Linear 256 → 1024
             ↓
      与原候选向量做残差相加
             ↓
        ScalarScorer
             ↓
       每个候选一个 logit
```

`ScalarScorer` 使用 RMSNorm、线性层、SiLU 等组件。实际构造代码读取骨干的 `hidden_size`；1024 是本文讨论的骨干配置，而不是所有可能骨干都必须采用的固定尺寸。[模型实现][src-model]

可以用简化公式描述为：

```latex
u_i = \operatorname{Linear}_{\mathrm{in}}(h_i)
```

```latex
\tilde{u}_{1:C}
= \operatorname{CandidateSetEncoder}(u_{1:C})
```

```latex
r_i = h_i + \operatorname{Linear}_{\mathrm{out}}(\tilde{u}_i)
```

```latex
z_i = \operatorname{ScalarScorer}(r_i)
```

最后得到：

```latex
p_i = \frac{\exp(z_i)}{\sum_{j=1}^{C}\exp(z_j)}
```

这些公式是对源码计算路径的简化表示。[模型实现][src-model]

### 4.4 置换等变性：候选顺序不应改变候选含义

候选集合 Transformer 不使用候选位置编码，设计目标是置换等变性：交换候选顺序，输出应做对应交换。[模型实现][src-model]

例如：

```text
原输入：A、B、C
原输出：0.7、0.2、0.1
```

改成：

```text
新输入：C、A、B
期望输出：0.1、0.7、0.2
```

这里追求的是候选与分数的对应关系保持一致，而不是让第一个选项天然获得更高权重。

需要注意，理论上的结构性质不意味着不同批处理方式和浮点精度下必然逐位一致。项目也有候选重排相关的验证与正则实现。[模型实现][src-model]、[服务验证说明][src-service-readme]

---

<a id="sec-05"></a>

## 5. 推理优化：共享前缀与候选微批处理

### 5.1 第一层收益：没有逐 token 输出解码

AgentJev 不需要先生成：

```text
经过分析，我认为最合理的下一步是……
```

也不需要生成一个 JSON 字符串，再让调用方尝试解析。

模型输出候选 logits，服务执行 Softmax，然后用普通代码构造 JSON。因此，响应中的 `generated_tokens` 可以为 `0`。[推理引擎][src-engine]

但这不代表没有输入计算成本，也不代表候选变多后计算量不变。

### 5.2 普通路径会重复计算公共前缀

假设状态和问题很长，候选很短：

```text
长状态 + 问题 + A
长状态 + 问题 + B
长状态 + 问题 + C
```

独立路径编码会重复计算相同的“长状态 + 问题”。

这正是共享前缀优化希望减少的开销。

### 5.3 共享前缀的实现方式

```mermaid
flowchart TD
    P[状态与问题的公共前缀] --> KV[计算一次前缀 KV Cache]
    KV --> A[私有缓存分支：候选 A]
    KV --> B[私有缓存分支：候选 B]
    KV --> C[私有缓存分支：候选 C]
    A --> H[收集全部候选向量]
    B --> H
    C --> H
    H --> S[候选集合评分头]
    S --> O[概率分布]
```

服务首先计算公共前缀，然后为候选微批次复制并扩展缓存，处理各自后缀。[共享前缀实现][src-prefix]

这里有两个不同阶段：

```text
骨干编码阶段：候选分支互不读取。

候选评分阶段：CandidateSetEncoder 允许候选之间交互。
```

因此，“共享前缀”不能理解成“把多个候选随意拼在一个普通因果序列里”。后者可能让后面的候选读取前面的候选，改变模型语义。

### 5.4 默认并非无条件共享

当前 `auto` 模式主要检查：

```text
候选数量至少为 8，
并且公共前缀长度至少为 128 tokens。
```

不满足条件时走普通路径。候选还会分成微批次，推理引擎默认 `path_batch=16`。[共享前缀实现][src-prefix]、[推理引擎][src-engine]

### 5.5 “一次前向”不应过于字面化

更准确的说法是：

> AgentJev 采用没有自回归输出解码的判别式推理，但一次 HTTP 请求内部可能执行多次骨干 forward。

例如，共享模式需要先计算前缀，再分批计算候选后缀；多个问题也可能分别处理。[共享前缀实现][src-prefix]

因此，下面两句话不等价：

```text
没有逐 token 生成循环。

一次请求只调用一次 backbone.forward()。
```

前者符合项目定位，后者并不符合所有实际执行路径。

### 5.6 推理优化与训练优化必须分开看

当前源码中：

| 位置                                 | 实际状态                       |
| ------------------------------------ | ------------------------------ |
| `agentjev/model.py` 的 `PathEncoder` | 独立候选路径编码               |
| `agentjev/model.py` 的 `TreeEncoder` | 占位实现，调用时抛出未实现异常 |
| `jev_service/prefix.py`              | 已有推理阶段的共享前缀实现     |

不能因为服务支持共享前缀，就认定训练阶段已经完成 Tree Attention 或 FlexAttention 加速。[模型实现][src-model]、[共享前缀实现][src-prefix]

另外，当前主要共享的是同一问题下候选的公共前缀，不同问题之间尚未共享状态缓存。[服务说明][src-service-readme]

### 5.7 作者报告的加速结果

作者对一个固定合成负载报告了：

| 指标                | 普通候选路径 |  共享前缀 |
| ------------------- | -----------: | --------: |
| 中位延迟            |    609.65 ms | 298.91 ms |
| 骨干输入 token 计数 |       33,547 |     2,551 |

该负载包含 64 个 Choice 候选及一个 Boolean 问题。作者记录的概率最大绝对差异约为 `0.000508`，最终选项未改变。报告说明采用预热后的三次计时，结果只代表该合成负载。[服务验证说明][src-service-readme]

应保留以下边界：

- 这不是本文的独立复测结果。
- 不能据此承诺任意输入都具备某个固定延迟。
- 33,547 是多条路径累计 token 数，不是单条输入支持 33K 上下文。
- token 计数减少的比例，不应直接等同于端到端延迟减少的比例。

---

<a id="sec-06"></a>

## 6. 训练方法：学习候选分布，而不是下一 token

### 6.1 训练目标发生了什么变化

普通语言模型训练通常围绕下一个 token 的预测展开；AgentJev 的决策训练则围绕候选分布展开。

一条概念性训练样本可以表示为：

```text
状态：
Agent 连续执行相同命令，没有获得新信息。

问题：
是否应该请求更强的模型重新规划？

候选：
TRUE
FALSE

目标分布：
[0.9, 0.1]
```

上例用于解释监督信号，不是可以直接提交给数据加载器的完整 JSONL 样本。

希望模型学到的是：

```text
输入状态、问题和候选
          ↓
预测接近目标分布的概率
```

通用数据加载器支持按状态组织多个问题，并支持教师分布或计数形式的监督信息；`SourceMixer` 则负责多来源数据的混合采样。[数据加载与采样实现][src-data]

需要区分：

> 代码支持某类监督信号，不等于当前发布权重已经充分使用了所有这类数据。

### 6.2 当前公开实验属于直接监督训练

Typed Decisions 实验明确使用：

```latex
\mathcal{L}
= -\sum_i y_i \log p_i
+ 0.1\sum_i(p_i-y_i)^2
```

其中：

| 符号   | 含义                  |
| ------ | --------------------- |
| $y_i$  | 教师给出的目标分布    |
| $p_i$  | 学生模型预测分布      |
| 第一项 | 软标签交叉熵          |
| 第二项 | 按候选求和的 Brier 项 |

直观理解是：既希望模型给教师偏好的候选较高概率，也希望整体概率分布尽量接近教师分布。[Typed Decisions 实验代码][src-experiment]

项目报告明确没有把这一轮称为 RLCD 训练。它也不是让 Agent 在环境中通过 PPO 或 GRPO 优化长期回报。[实验报告][src-report]

更合适的理解是：

> 面向结构化决策分布的监督微调或蒸馏。

这一描述针对本文讨论的公开实验，不应泛化成对项目所有历史实验路线的断言。

### 6.3 不只是训练一个分类头

公开协议中，骨干和候选评分头都参与优化，学习率设置为：

```text
backbone learning rate：1e-5
head learning rate：1e-4
```

实验使用 AdamW。通用训练入口也面向全参数训练，而不是已经封装好的 LoRA 工作流。[实验协议][src-protocol]、[通用训练代码][src-train]

通用训练代码还包含梯度累积、学习率调度、梯度裁剪和非有限数值检查等逻辑；这些属于训练工程实现，不应与模型本身的判断能力混为一谈。[通用训练代码][src-train]

### 6.4 当前实验从已有 Phase 4 权重继续训练

Typed Decisions 实验并不是从随机参数开始，也不是仅用该实验中的不到一千个案例就从零获得全部能力。

其初始化来自已有的 Phase 4 checkpoint：

```text
已有 Qwen3 骨干与历史决策训练
              ↓
       Phase 4 checkpoint
              ↓
  Typed Decisions 继续监督训练
              ↓
     开发集选择 checkpoint
              ↓
        独立校准与测试
```

初始化路径和训练协议在源码中明确记录。[实验协议][src-protocol]、[实验代码][src-experiment]

### 6.5 数据划分：训练、开发、校准、测试分离

项目把官方训练集的 1,200 个案例进一步划分为：

| 分割       | 案例数 | 用途                      |
| ---------- | -----: | ------------------------- |
| 训练集     |    960 | 更新模型参数              |
| 开发集     |    120 | 比较不同 checkpoint       |
| 校准集     |    120 | 拟合温度参数              |
| 官方测试集 |    400 | 最终评测，共 2,000 个决策 |

同一案例的所有问题保持在同一分割中；案例 ID、隐藏生成因素和 gold 标签不进入语义模型输入。报告称先按开发集软标签交叉熵选定 checkpoint，再打开测试集进行评估。[实验报告][src-report]

这对 Agent 轨迹数据尤其有启发：

> 不应把同一条任务轨迹中的高度相似步骤随机拆到训练集和测试集，否则可能高估模型对新任务的泛化能力。

### 6.6 温度校准的作用

模型输出 logits：

```latex
z_1,z_2,\ldots,z_C
```

经过温度参数 $T$ 缩放后：

```latex
p_i(T)
= \frac{\exp(z_i/T)}{\sum_j\exp(z_j/T)}
```

项目分别为 Boolean、Choice 和 Score 拟合一个正温度参数，并且只使用独立校准集。[实验代码][src-experiment]

可以直观理解为：

```text
T 较大：分布通常更平缓。

T 较小：分布通常更尖锐。
```

这是对决策分布形状的调整，不是文本生成时“怎样随机采样下一个 token”的操作。

同一问题的所有 logits 除以同一个正数不会改变排序，因此不会改变基于最大 logit 的 Top-1 选择；但可能改变概率值、margin，以及 Score 的期望分数。

### 6.7 校准不等于真实世界概率保证

必须保留两个边界：

> 在一个校准集上拟合温度，不代表模型在新的生产分布上仍然校准。

> 用教师概率分布做监督，也不等于获得了真实动作结果的经验成功概率。

本实验协议明确说明，目标是公开教师分布，而不是经验行动结果概率。[实验协议][src-protocol]

因此，如果目标是“某个动作在真实 Sandbox 中的成功概率”，需要收集动作与结果之间的真实数据，并针对该定义重新验证概率语义。

---

<a id="sec-07"></a>

## 7. 评测结果：怎样理解 79.25%

### 7.1 先看评测对象

前文引用的 Typed Decisions 数据集包含发票处理、客户服务、安全事件和 Agent 轨迹观测等工作流。它不是 SWE-bench，也不是完整 Coding Agent 的端到端任务成功率评测。[Typed Decisions 数据集说明][src-dataset]

因此，以下两个指标必须分开：

```text
结构化决策题上的 Top-1 一致率

真实 Agent 执行任务后的成功率
```

### 7.2 作者对同题 checkpoint 的比较

项目报告给出的结果如下：

| 模型或权重 | Top-1 一致率 | 软标签交叉熵 ↓ | Brier，按候选求和 ↓ | ECE ↓ | Score 期望误差 ↓ |
| --- | --: | --: | --: | --: | --: |
| AgentJev 原 Phase 4 | 38.70% | 1.2817 | 0.2577 | 0.1050 | 0.7062 |
| AgentJev 本轮训练后 | **79.25%** | 0.8506 | 0.0454 | 0.1573 | 0.2087 |
| AgentJev 本轮训练后＋独立校准 | **79.25%** | 0.8494 | 0.0448 | 0.1687 | 0.2096 |
| Laya typed-decisions 固定权重 | 77.00% | 0.8844 | 0.0615 | 0.2170 | 0.2423 |

来源为项目公开报告；这里整理报告数值，没有重新运行评测。[实验报告][src-report]

其中，Top-1 一致率指模型选择与教师目标分布最大概率选项的一致比例，不宜直接称为没有条件的“真实正确率”。

### 7.3 与官方 Jev 的数字应单独看

前文还引用了数据集作者对 **Typesafe Jev 1.13.0 零样本调用的 72.7%** 测量。[Typed Decisions 数据集说明][src-dataset]

这个数字不应与上表机械合并成架构优劣排名：

| 比较对象                | 需要保留的条件                       |
| ----------------------- | ------------------------------------ |
| AgentJev 本轮权重       | 在该基准的训练数据上继续训练         |
| Laya 专用权重           | 使用过该基准的训练数据               |
| Typesafe Jev 零样本结果 | 通用模型，未针对该实验按相同协议训练 |

AgentJev 与 Laya 的表格来自项目作者同题重算；官方 Jev 的数字来自数据集说明，不能默认它们在所有版本、训练预算和测量细节上都相同。[实验报告][src-report]、[数据集说明][src-dataset]

### 7.4 指标到底说明了什么

**第一，测量的是对教师分布的学习。**

数据集目标来自教师分布。学生模型可能学到了教师的偏好与局限，因此一致率不等于绝对正确性。[数据集说明][src-dataset]

**第二，专用训练与零样本不是同一个条件。**

不能因为专用模型在某个已训练工作流上分数更高，就宣布它对任意领域全面优于通用模型。项目报告也明确限制了结论范围。[实验报告][src-report]

**第三，Laya 与 AgentJev 也不是等训练预算的架构比较。**

报告说明，Laya 使用公开任务专用 checkpoint，训练时用过完整官方训练集；AgentJev 本轮保留了开发集和校准集，而且还从历史 Phase 4 权重初始化。因此，结果比较的是这些实际 checkpoint 在同题上的表现，而不是严格控制训练预算后的纯架构比较。[实验报告][src-report]、[实验协议][src-protocol]

### 7.5 校准指标不一定同时改善

温度校准之后，报告中的软标签交叉熵和 Brier 略有改善，但：

```text
ECE：0.1573 → 0.1687
Score 期望误差：0.2087 → 0.2096
```

这两个指标并没有改善。[实验报告][src-report]

因此，不能只看到 checkpoint 或服务带有“calibrated”字样，就认为所有不确定性指标都变好了。

### 7.6 合理的结论范围

这组结果支持的结论是：

> 这个架构能够通过专门训练，学习特定工作流中的结构化决策分布。

它还不能单独证明：

```text
真实 SWE 或 Terminal 任务成功率一定提升。

任意领域的概率都已经可靠校准。

任意硬件与负载都具备固定的低延迟。

小模型可以全面替代通用大模型。
```

这些需要分别通过目标任务、目标硬件和端到端系统实验验证。

---

<a id="sec-08"></a>

## 8. 源码结构与请求调用链

### 8.1 按三层职责阅读

```text
agent-jev/
├── agentjev/
│   ├── model.py                 # 骨干、候选编码与评分头
│   ├── data.py                  # 数据加载、样本处理与来源采样
│   └── train.py                 # 通用训练入口
│
├── typed_decisions/
│   ├── experiment.py            # 该基准的训练、评测与校准实验
│   ├── protocol.json            # 实验协议
│   └── REPORT_zh.md             # 公开结果与限制
│
├── jev_service/
│   ├── contract.py              # 请求验证、候选构造、结果映射
│   ├── engine.py                # 权重加载与推理编排
│   ├── prefix.py                # 推理共享前缀与候选微批处理
│   ├── server.py                # HTTP 服务入口
│   └── README.md                # 服务说明和验证边界
│
├── agentjev_client.py           # Python 调用封装
├── agentjev_hook.py             # 工具调用前检查示例
└── requirements.txt             # 依赖声明
```

上图是与本文主线有关的精简索引，不是仓库完整目录树。[仓库][src-repo]

### 8.2 一次请求的完整调用链

```mermaid
flowchart TD
    A[POST /api/evaluate] --> B[server.py 读取 JSON]
    B --> C[contract.prepare 验证请求并构造候选]
    C --> D[contract.encode_paths 构造 token 路径]
    D --> E[prefix.encode 编码候选向量]
    E --> F[model._score 候选集合评分]
    F --> G[可选温度缩放与 Softmax]
    G --> H[contract.answer 组装类型化答案]
    H --> I[HTTP JSON 响应]
```

对应职责如下：

| 阶段              | 作用                               |
| ----------------- | ---------------------------------- |
| `prepare()`       | 检查类型、问题 ID、候选数量与描述  |
| `encode_paths()`  | 拼接状态、问题、候选并检查长度     |
| `prefix.encode()` | 选择独立路径或共享前缀执行方式     |
| `_score()`        | 使用候选集合评分头得到 logits      |
| 温度与 Softmax    | 从 logits 得到模型分布             |
| `answer()`        | 生成 Boolean、Choice 或 Score 响应 |

调用链可在 [服务入口][src-server]、[推理引擎][src-engine] 和 [接口契约][src-contract] 中对应起来。

### 8.3 建议的阅读顺序

对后端、基础设施或 Agent Harness 开发者，更建议按下面的顺序阅读：

```text
contract.py
   ↓
engine.py
   ↓
model.py
   ↓
prefix.py
   ↓
typed_decisions/experiment.py
```

先理解系统向外承诺什么，再理解内部如何计算，最后看参数如何训练出来，通常比一开始直接进入训练循环更容易建立整体模型。

### 8.4 当前服务的工程边界

当前服务使用 Python 标准库 `ThreadingHTTPServer`，绑定到 `127.0.0.1`。推理引擎内部包含锁，模型推理会进入受锁保护的区域。[服务入口][src-server]、[推理引擎][src-engine]

因此：

> HTTP 支持多线程，不意味着模型推理自动获得高并发或连续批处理能力。

作为本地模型服务原型，这种实现直接且容易理解。若要接入多 rollout 平台，建议另外设计有界队列、批处理、超时策略、请求取消、服务指标和负载保护。这里是工程建议，不是仓库已经完成的能力清单。

### 8.5 历史服务权重与新实验权重不能混为一谈

通用服务文档记录的历史默认权重是 Phase 4；Typed Decisions 又有从 Phase 4 继续训练得到的专用权重。服务器源码中还保留了作者本地的默认路径。[服务说明][src-service-readme]、[服务入口][src-server]、[实验协议][src-protocol]

因此，复现时必须明确：

```text
实际加载哪个 checkpoint？

该 checkpoint 对应哪个训练实验？

温度参数是否与该 checkpoint 配套？

接口输入是否保持相同的序列化方式？
```

不要仅根据服务返回的通用模型名称，就认定加载的权重和某张评测表完全一致。

---

<a id="sec-09"></a>

## 9. Claude Code Hook：辅助判断，不是安全边界

### 9.1 接入位置

`agentjev_hook.py` 展示了一种工具调用前检查方式：

```text
Claude Code 准备调用工具
           ↓
       PreToolUse Hook
           ↓
   AgentJev 判断安全性和风险
           ↓
       允许继续或停止
```

Hook 检查 `Bash`、`Write` 和 `Edit`，提交一个安全性 Boolean 问题和一个四级风险 Score 问题。[Hook 源码][src-hook]

### 9.2 实际停止条件

当前代码只有在以下两个条件同时满足时，才输出停止继续的结果：

```text
最可能的风险等级为 3
并且
安全性 Boolean 判断为 false
```

其他结果默认继续。[Hook 源码][src-hook]

这只是当前示例策略，不是一个已经被证明适用于所有开发环境的安全决策规则。

### 9.3 具体实现限制

| 当前实现                       | 影响                            |
| ------------------------------ | ------------------------------- |
| Bash 命令只取前 400 个字符     | 命令后半段可能没有进入模型      |
| Write/Edit 只提交路径摘要      | 没有检查实际写入内容或完整 diff |
| 服务异常时退出并放行           | 模型不可用时不会阻止操作        |
| 没有提交完整任务与授权上下文   | 难以判断是否符合用户真实意图    |
| 示例包含本地固定地址和审计路径 | 不能不经修改就当作通用部署配置  |

这些行为可以在 Hook 源码中直接核对。[Hook 源码][src-hook]

### 9.4 在 Sandbox 平台中的合适定位

更合理的职责划分是：

```text
权限控制和 Sandbox：限制一个动作能够做什么。

确定性策略：禁止明确不允许的动作。

决策模型：提供语义风险信号，辅助分流与人工确认。
```

因此：

> AgentJev 可以建议“不应该执行”，但它本身不是操作系统层面的安全边界。

即使模型判定为低风险，也不应绕过文件系统权限、网络限制、资源限制和其他隔离措施。

---

<a id="sec-10"></a>

## 10. 本地部署与 API 调用示例

> 以下命令根据前文核对的源码与模型卡整理，未在本会话运行验证。公开文件、依赖版本和默认值可能继续变化；正式复现应固定代码、权重、tokenizer 和依赖版本。

### 10.1 先明确：不是普通聊天权重

公开权重位于 Hugging Face 的 `aimeigaoshou/agent-jev`。模型由骨干与候选评分头组成，应使用项目的 `AgentJevModel` 加载，不能直接当作普通聊天模型交给 `AutoModelForCausalLM`。[公开模型卡][src-weights]

前文引用的模型卡提供了将 safetensors 包装为项目所需 PyTorch checkpoint 的加载方式。当前推理引擎读取 checkpoint 中的 `state_dict`。[公开模型卡][src-weights]、[推理引擎][src-engine]

### 10.2 准备代码与虚拟环境

```bash
git clone https://github.com/malevrigns/agent-jev.git
cd agent-jev

python3 -m venv .venv
source .venv/bin/activate

python -m pip install -r requirements.txt
python -m pip install -U \
  "transformers>=4.51.0" \
  huggingface_hub \
  safetensors \
  pyyaml
```

依赖有两个容易忽略的地方：

**Transformers 的最低版本。** 仓库声明 `transformers>=4.40.0`，但 Qwen 官方说明低于 `4.51.0` 的版本不支持 Qwen3。因此，不能仅看到 requirements 安装成功就认为模型一定能加载。[依赖声明][src-requirements]、[Qwen3 模型卡][src-qwen]

**PyYAML。** 通用训练入口使用了 `yaml`，但前文读取的 requirements 没有列出 PyYAML；准备训练环境时需要补充。[通用训练代码][src-train]、[依赖声明][src-requirements]

`>=4.51.0` 是支持 Qwen3 的最低条件之一，不是本项目在所有后续版本上都兼容的保证。完成一次成功验证后，应保存实际环境版本，而不是每次都安装当时最新依赖。

### 10.3 下载骨干文件与决策权重

以下命令应在仓库根目录、已激活虚拟环境后执行：

```bash
python - <<'PY'
from huggingface_hub import snapshot_download, hf_hub_download
from safetensors.torch import load_file
import torch

# 当前项目先构造 Qwen3 骨干，再载入决策 checkpoint。
# 正式复现时应固定模型、tokenizer 与仓库 revision。
snapshot_download(
    repo_id="Qwen/Qwen3-0.6B",
    local_dir="./models/qwen3-0.6b",
)

weights = hf_hub_download(
    repo_id="aimeigaoshou/agent-jev",
    filename="model.safetensors",
)

# 将公开权重包装成当前推理引擎读取的格式。
torch.save(
    {"state_dict": load_file(weights)},
    "agentjev_v1.pt",
)

hf_hub_download(
    repo_id="aimeigaoshou/agent-jev",
    filename="temperatures.json",
    local_dir=".",
)
PY
```

权重文件名与加载方式依据前文引用的 [公开模型卡][src-weights]；当前引擎默认先构造 `AgentJevModel`，然后严格加载 `state_dict`。[推理引擎][src-engine]

提前准备 tokenizer 文件很重要：推理引擎加载 tokenizer 时使用了 `local_files_only=True`。本地没有相应文件或缓存时，不能指望这一步自动联网下载。[推理引擎][src-engine]

还应确认基础模型、tokenizer 和决策权重属于兼容组合；不能仅凭参数张量形状可加载，就认定输入 token 语义完全一致。

### 10.4 先用 CPU 验证链路

```bash
python -m jev_service.server \
  --checkpoint ./agentjev_v1.pt \
  --model-path ./models/qwen3-0.6b \
  --temperatures ./temperatures.json \
  --device cpu \
  --port 8149
```

另开一个终端检查：

```bash
curl http://127.0.0.1:8149/health
```

这里显式指定路径与端口是必要的：服务器源码默认端口是 `18765`，默认 checkpoint 和模型路径是作者机器上的绝对路径；客户端和 Hook 默认连接的端口则是 `8149`。[服务入口][src-server]、[客户端][src-client]、[Hook][src-hook]

示例统一使用 `8149`，避免服务已启动但客户端连接了另一个端口。

加载 checkpoint 时只使用可信来源；当前引擎采用允许完整 PyTorch 对象加载的路径，不应把任意外部文件直接当作可信模型输入。[推理引擎][src-engine]

### 10.5 发起一次 Choice 决策

在仓库根目录运行：

```python
from agentjev_client import AgentJev

jev = AgentJev("http://127.0.0.1:8149")

state = {
    "task": "Fix a failing integration test",
    "recent_events": [
        "Dependency installation timed out three times.",
        "The test process has not started.",
        "No source files have been modified."
    ]
}

result = jev.decide_choice(
    state=state,
    question="Which next action is most useful?",
    options={
        "inspect_environment": (
            "Inspect network access and the dependency registry."
        ),
        "edit_implementation": (
            "Modify the application implementation immediately."
        ),
        "request_review": (
            "Ask a human to inspect the environment failure."
        )
    }
)

print("Selected:", result["best_action"])
print("Distribution:", result["distribution"])
print("Margin:", result["margin"])
```

以上方法和返回字段对应当前客户端实现。客户端还提供 `decide_boolean()`、`score()`，以及一次提交多个问题的 `evaluate()`。[客户端源码][src-client]

本文不预设上述示例会选中哪个动作，也不编造推理概率或耗时。

### 10.6 一次提交多个问题

下面的 HTTP 示例展示了同一状态下同时进行 Boolean 和 Choice 判断：

```python
import requests

payload = {
    "state": {
        "task": "Fix the integration test",
        "events": [
            "Dependency download timed out three times.",
            "The test executable has not started."
        ]
    },
    "questions": [
        {
            "id": "environment_issue",
            "type": "boolean",
            "question": (
                "Does the available evidence suggest an environment "
                "failure rather than an application test failure?"
            ),
            "criteria": {
                "true": (
                    "Execution is blocked by network, dependencies, "
                    "or environment setup."
                ),
                "false": (
                    "The application test ran and exposed an "
                    "implementation failure."
                )
            }
        },
        {
            "id": "next_action",
            "type": "choice",
            "question": "Which next action is most useful?",
            "options": {
                "inspect_environment": (
                    "Inspect registry connectivity and dependency setup."
                ),
                "edit_code": (
                    "Modify application code before checking the environment."
                )
            }
        }
    ]
}

response = requests.post(
    "http://127.0.0.1:8149/api/evaluate",
    json=payload,
    timeout=60,
)
response.raise_for_status()

result = response.json()
print(result["results"][0]["answers"])
```

该示例依据接口接受对象状态、多个问题和自定义 Boolean criteria 的能力整理。[输入输出契约][src-contract]

两个问题分别输出结果，但接口本身不保证它们在所有输入上语义一致。上层仍需处理“判断环境故障，但动作选择却不符合预期”等情况。

### 10.7 起步阶段只观察，不直接执行

初次接入时，建议先记录：

```text
输入状态与候选
模型与 checkpoint 标识
原始概率分布
选中候选
实际后续动作
实际环境结果
耗时与异常
```

先检查响应格式、候选映射和概率行为，再决定是否让模型结果影响工具执行。这是建议的验证步骤，不代表本文已经完成这些实验。

---

<a id="sec-11"></a>

## 11. MacBook Pro 48GB：推理与训练的适配边界

### 11.1 模型规模适合本地探索，但不能只看参数大小

按约 0.6B 参数做理论估算：

```latex
\text{BF16 权重存储}
\approx 0.6\times10^9\times2\ \text{bytes}
\approx 1.2\ \text{GB}
```

```latex
\text{FP32 权重存储}
\approx 0.6\times10^9\times4\ \text{bytes}
\approx 2.4\ \text{GB}
```

这里使用十进制 GB，是粗略的参数存储估算，不是运行时内存实测。

模型规模与公开权重信息可见 [模型卡][src-weights]。

运行和训练还需要额外内存：

```text
推理：激活、KV Cache、候选张量和加载期间的临时副本。

训练：梯度、优化器状态、反向传播所需激活，以及其他工作区。
```

候选数量、路径长度和批大小也会影响实际占用。因此，48GB 内存为小规模实验提供了空间，但不能仅凭权重存储量保证任意训练配置都能运行。

### 11.2 权重文件是 BF16，不代表引擎常驻参数也是 BF16

前文引用的公开权重标为 BF16。但当前 `AgentJevModel` 构造函数默认 `dtype=torch.float32`，推理引擎构造模型时没有显式传入 BF16。[公开模型卡][src-weights]、[模型实现][src-model]、[推理引擎][src-engine]

因此，不能直接将运行时内存占用按“约 1.2GB 权重”理解。

CUDA autocast 也不应简单等同于所有常驻参数都已经变成 BF16；它与模型参数实际存储 dtype 是不同层面的设置。

### 11.3 推理：先 CPU，再验证 MPS

建议的本地验证顺序是：

```text
CPU 跑通 checkpoint 加载与 HTTP 契约
                ↓
检查模型输出、候选顺序与异常行为
                ↓
再适配并验证 MPS
                ↓
单独测量 Mac 上的延迟与内存
```

这是一条建议路线，不是本项目已经证明 MPS 路径完整可用的声明。不能把作者 GPU 环境的计时结果直接用作 Mac 的性能预期。

### 11.4 训练：不是只改一个 device 参数

当前通用训练入口使用 CUDA autocast；Typed Decisions 实验代码还硬编码了多处 `cuda:0` 和作者本地路径。[通用训练代码][src-train]、[实验代码][src-experiment]

适配 Mac 至少需要检查以下方面：

| 部分     | 需要检查的内容                        |
| -------- | ------------------------------------- |
| 设备选择 | 将硬编码 CUDA 改为明确的设备抽象      |
| 张量构造 | 新建张量是否都放在正确设备            |
| 混合精度 | 当前设备支持的 dtype 与 autocast 路径 |
| 路径配置 | 模型、数据、checkpoint 和输出目录     |
| 运行规模 | 路径长度、候选数、批大小和梯度累积    |
| 数值验证 | loss、梯度和候选分布是否正常          |

上述清单是根据代码中的设备和路径耦合提出的适配建议，不是已完成的补丁。

### 11.5 对本地微调目标的合理判断

可以把结论分成两层：

> 从模型规模看，它适合作为 MacBook Pro 48GB 上进行本地推理和小规模训练实验的对象。

> 从现成工程看，仓库并不是开箱即用的 Mac 微调方案，需要适配和验证。

冻结部分骨干、只训练评分头，或者采用参数高效微调，都可以作为后续实验选项；但本文讨论的公开训练流程并没有把这些方式封装为现成的 Mac 训练入口。[通用训练代码][src-train]、[实验代码][src-experiment]

---

<a id="sec-12"></a>

## 12. 如何接入自己的 Agent Harness

> 本节为基于项目原理提出的系统设计建议，不是项目已经完成的生产验证结果。

### 12.1 将 judge 做成可替换的独立接口

对 Harness 暴露稳定契约：

```text
judge(state, questions) → typed decisions
```

底层可以替换为：

```text
Typesafe Jev
AgentJev
普通 LLM judge
自行微调的模型
确定性规则或混合策略
```

适配层负责将不同模型的请求、响应和错误转换为统一格式。由于 AgentJev 并未承诺与其他 Jev API 完全兼容，这一层尤其有必要。[服务说明][src-service-readme]

这样，模型升级与 Agent 控制流不必绑定在一起。

### 12.2 先选一个边界清楚的任务

对于 SWE 或 Terminal 场景，一个合适的起点是：

> 从日志和近期轨迹判断：这次失败更像环境故障，还是需要继续修改应用代码。

选择这个任务的理由是，它的后续动作通常比较清楚，也方便结合真实执行结果验证判断是否有用。

但可靠标签仍然需要认真定义。例如，网络超时和代码错误可能同时存在，不能把所有失败强行归为互斥且完备的两类。可以设置“证据不足”或“需要进一步检查”的输出策略。

### 12.3 先离线评测，再旁路观察

建议按以下顺序推进：

```mermaid
flowchart TD
    A[收集真实任务轨迹] --> B[定义问题与可靠标签]
    B --> C[按任务划分训练与测试]
    C --> D[离线比较规则与各类 judge]
    D --> E[在线旁路记录，不影响执行]
    E --> F[低风险决策逐步接入]
    F --> G[端到端效果与误判代价评估]
```

在旁路阶段，模型照常输出判断，但 Harness 不据此改变动作。先观察误报、漏报、延迟、异常和概率行为，再决定是否用于分流。

### 12.4 不只看分类准确率

对 Agent 基础设施来说，应该同时关注：

| 维度     | 应回答的问题                       |
| -------- | ---------------------------------- |
| 任务效果 | 是否错误终止了原本能完成的任务？   |
| 动作效率 | 是否减少无效重试和重复工具调用？   |
| 模型成本 | 是否减少不必要的大模型调用？       |
| 时延     | 是否真正改善任务端到端耗时？       |
| 可靠性   | judge 超时或失败时，系统怎样处理？ |
| 校准     | 概率是否与目标领域结果相符？       |

这些指标是建议的实验目标，不是项目已经报告的收益。

### 12.5 对高风险与低风险场景使用不同策略

例如，环境故障分流和破坏性工具调用不应共用同一套失败策略。

```text
低风险辅助判断：
可以优先保留主流程可用性，并记录 judge 异常。

高风险动作审批：
应由明确权限、确定性策略与人工确认控制，
不能只依赖模型是否可用或某次概率是否超过阈值。
```

这也解释了为什么项目中的 fail-open Hook 可以作为集成示例，却不应直接承担最终安全职责。[Hook 源码][src-hook]

### 12.6 先做一个窄任务的好 judge

AgentJev 展示了一条清晰的学习路径：

```text
已有小模型骨干
      ↓
状态、问题、候选的表示
      ↓
候选评分头
      ↓
监督训练
      ↓
独立校准
      ↓
接入 Harness 验证
```

如果目标是自己设计数据集并进行本地训练，更合适的起步方式是：选择一个高频、标签可靠、误判代价可控的判断任务，而不是一开始就追求“能判断任意 Agent 问题的通用模型”。

---

<a id="sec-13"></a>

## 13. 常见误解与总结

### 13.1 容易混淆的概念

| 容易产生的理解 | 更准确的理解 |
| --- | --- |
| AgentJev 是调用官方 Jev 的 Agent | 它是使用 Qwen3 骨干和自定义评分头的决策模型实现 |
| 不生成 token 就没有计算成本 | 仍然需要输入编码与候选评分 |
| 一次请求只执行一次 forward | 微批次与共享前缀路径可能包含多次骨干调用 |
| Choice 概率就是动作成功率 | 它是给定候选集合内的相对分布 |
| Score 是模型直接生成一个数字 | 服务对离散等级分布计算期望 |
| 动态候选意味着任意任务都可靠 | 接口能力不等于已验证的泛化能力 |
| 推理共享前缀说明训练 TreeEncoder 已完成 | 训练占位实现与服务优化是两个不同位置 |
| 79.25% 是真实 Coding Agent 成功率 | 它是特定基准上与教师最大概率答案的一致率 |
| 校准过就等于生产概率可靠 | 校准依赖目标、数据分布和评测指标 |
| 0.6B 能装进内存就能直接在 Mac 全参训练 | 还需要额外训练内存与设备、精度和路径适配 |
| 模型 Hook 可以替代 Sandbox | 它最多提供语义辅助信号，不是权限或隔离边界 |

以上分别对应 [模型实现][src-model]、[接口契约][src-contract]、[共享前缀实现][src-prefix]、[评测报告][src-report]、[训练代码][src-train] 和 [Hook 源码][src-hook]。

### 13.2 对项目的整体定位

AgentJev 可以概括为：

> 把 Qwen3 的文本理解能力改造成一个面向候选答案的概率评分器，再将这个评分器接入 Agent 的控制流程。

它不是完整 Agent 的替代品，也不能仅凭某个离线分数证明真实任务一定受益。其开放实现更有价值的地方，是让开发者能够分别理解、训练和验证以下三个模块：

```text
生成：产生计划、代码与候选动作。

判断：对状态、候选和风险做结构化评估。

执行：应用策略、运行工具并记录真实结果。
```

**最值得学习的不是“让小模型全面代替大模型”，而是把生成、判断和执行拆成可以分别训练、评测和治理的组件。**

---

<a id="sec-14"></a>

## 14. 参考资料与源码索引

以下链接保留前文分析所依据的公开来源。仓库链接多数指向 `main`，可能随着后续提交变化；严格复现时应另行固定 commit 与模型 revision。此处没有把动态链接视为不可变实验快照。

### 14.1 项目与概念

| 资料 | 链接 |
| --- | --- |
| AgentJev 项目仓库 | <https://github.com/malevrigns/agent-jev> |
| 项目英文 README | <https://github.com/malevrigns/agent-jev/blob/main/README.md> |
| 项目中文 README | <https://github.com/malevrigns/agent-jev/blob/main/README_zh.md> |
| Typesafe System One 概念 | <https://docs.typesafe.ai/concepts/system-one> |
| Typesafe 文档入口 | <https://docs.typesafe.ai/introduction> |

### 14.2 模型、数据与训练

| 资料 | 链接 |
| --- | --- |
| 模型结构与候选评分头 | <https://github.com/malevrigns/agent-jev/blob/main/agentjev/model.py> |
| 数据加载与来源混合 | <https://github.com/malevrigns/agent-jev/blob/main/agentjev/data.py> |
| 通用训练入口 | <https://github.com/malevrigns/agent-jev/blob/main/agentjev/train.py> |
| Typed Decisions 实验实现 | <https://github.com/malevrigns/agent-jev/blob/main/typed_decisions/experiment.py> |
| 实验协议 | <https://github.com/malevrigns/agent-jev/blob/main/typed_decisions/protocol.json> |
| 实验报告 | <https://github.com/malevrigns/agent-jev/blob/main/typed_decisions/REPORT_zh.md> |

### 14.3 推理服务与集成

| 资料 | 链接 |
| --- | --- |
| 输入输出契约 | <https://github.com/malevrigns/agent-jev/blob/main/jev_service/contract.py> |
| 推理引擎 | <https://github.com/malevrigns/agent-jev/blob/main/jev_service/engine.py> |
| 共享前缀编码 | <https://github.com/malevrigns/agent-jev/blob/main/jev_service/prefix.py> |
| HTTP 服务入口 | <https://github.com/malevrigns/agent-jev/blob/main/jev_service/server.py> |
| 服务说明与验证结果 | <https://github.com/malevrigns/agent-jev/blob/main/jev_service/README.md> |
| Python 客户端 | <https://github.com/malevrigns/agent-jev/blob/main/agentjev_client.py> |
| 工具调用前检查 Hook | <https://github.com/malevrigns/agent-jev/blob/main/agentjev_hook.py> |
| 依赖声明 | <https://github.com/malevrigns/agent-jev/blob/main/requirements.txt> |

### 14.4 模型权重与基准数据

| 资料 | 链接 |
| --- | --- |
| AgentJev 公开权重 | <https://huggingface.co/aimeigaoshou/agent-jev> |
| Qwen3-0.6B 模型卡 | <https://huggingface.co/Qwen/Qwen3-0.6B> |
| Typed Decisions 数据集 | <https://huggingface.co/datasets/LocalLLaMA/typed-decisions> |

[src-repo]: https://github.com/malevrigns/agent-jev
[src-system-one]: https://docs.typesafe.ai/concepts/system-one
[src-model]: https://github.com/malevrigns/agent-jev/blob/main/agentjev/model.py
[src-data]: https://github.com/malevrigns/agent-jev/blob/main/agentjev/data.py
[src-train]: https://github.com/malevrigns/agent-jev/blob/main/agentjev/train.py
[src-experiment]: https://github.com/malevrigns/agent-jev/blob/main/typed_decisions/experiment.py
[src-protocol]: https://github.com/malevrigns/agent-jev/blob/main/typed_decisions/protocol.json
[src-report]: https://github.com/malevrigns/agent-jev/blob/main/typed_decisions/REPORT_zh.md
[src-contract]: https://github.com/malevrigns/agent-jev/blob/main/jev_service/contract.py
[src-engine]: https://github.com/malevrigns/agent-jev/blob/main/jev_service/engine.py
[src-prefix]: https://github.com/malevrigns/agent-jev/blob/main/jev_service/prefix.py
[src-server]: https://github.com/malevrigns/agent-jev/blob/main/jev_service/server.py
[src-service-readme]: https://github.com/malevrigns/agent-jev/blob/main/jev_service/README.md
[src-client]: https://github.com/malevrigns/agent-jev/blob/main/agentjev_client.py
[src-hook]: https://github.com/malevrigns/agent-jev/blob/main/agentjev_hook.py
[src-requirements]: https://github.com/malevrigns/agent-jev/blob/main/requirements.txt
[src-weights]: https://huggingface.co/aimeigaoshou/agent-jev
[src-qwen]: https://huggingface.co/Qwen/Qwen3-0.6B
[src-dataset]: https://huggingface.co/datasets/LocalLLaMA/typed-decisions
