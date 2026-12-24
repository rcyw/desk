---
title: distill-fs 的 ChunkDB 写满后，如何回收空间并恢复写入？
description: 'distill-fs #20 为 ChunkDB 预留维护空间，并在写满后分批回收、修复索引。配套的 sandboxd #157 让未完成的回收在使用率低于 80% 时也能继续。'
kind: article
lang: zh-CN
publishedAt: '2026-12-24'
topics:
  - linux-systems
  - agent-infrastructure
projects:
  akernel:
    workType: architecture
    repositories: [distill-fs, sandboxd]
    components: [storage, images]
sources:
  - label: 'distill-fs PR #20 · ChunkDB 容量保护与写满恢复'
    url: https://github.com/inclusionAI/distill-fs/commit/8f932ef0aa4f4264d61c8ed9a629b2b59b18a462
    revision: 8f932ef0aa4f4264d61c8ed9a629b2b59b18a462
  - label: 'sandboxd PR #157 · 定期维护、超时与重试'
    url: https://github.com/inclusionAI/sandboxd/pull/157
    revision: 1a6b084340eed04a8f0be686e5a64bb612cd9e09
  - label: 'distill-fs PR #20 · 6656 KiB 缓存的早期复测记录'
    url: https://github.com/inclusionAI/distill-fs/pull/20
    revision: b02c18c9087d72c8490f0179a51a1cd998bf1809
---

一句话概括：**解决了节点上的共享 ChunkDB 在持续写入后，可能进入空间耗尽、无法回收、无法继续缓存的恶性循环。**

这个 PR 涉及缓存管理、数据库事务、垃圾回收和故障恢复。我们从最基础的架构开始理解。

## 一、ChunkDB 在整个架构中的作用

在 AKernel 中，同一个节点可能运行大量 Sandbox，多个 Sandbox 使用的镜像中存在大量相同的数据。

distill-fs 通过 ChunkDB 实现节点级的数据块共享和去重。

```mermaid
flowchart TB
    subgraph Node["AKernel Node"]
        S1["Sandbox A"]
        S2["Sandbox B"]
        S3["Sandbox C"]

        F1["distill-fs A"]
        F2["distill-fs B"]
        F3["distill-fs C"]

        S1 --> F1
        S2 --> F2
        S3 --> F3

        F1 --> DB
        F2 --> DB
        F3 --> DB

        DB[("共享 ChunkDB<br/>LMDB 默认 100 GiB")]
    end

    F1 -. 缓存未命中 .-> Origin
    F2 -. 缓存未命中 .-> Origin
    F3 -. 缓存未命中 .-> Origin

    Origin["镜像数据源<br/>OSS / Registry / Peer"]

    style DB fill:#dbeafe,stroke:#2563eb,stroke-width:2px,color:#333
    style Origin fill:#f1f5f9,stroke:#64748b,color:#333
```

假设三个 Sandbox 都使用了相同的 Python 基础镜像。

| 数据块        | Sandbox A | Sandbox B | Sandbox C |
| ------------- | --------- | --------- | --------- |
| Python 运行时 | A         | A         | A         |
| 系统依赖      | B         | B         | B         |
| 业务代码      | C         | D         | E         |

经过 ChunkDB 去重，9 个数据块只需要实际存储 5 个。

随着节点上不断创建新的 Sandbox、加载不同的镜像，ChunkDB 的使用量也会持续增长。

---

## 二、ChunkDB 内部是如何工作的？

ChunkDB 使用 LMDB 作为底层存储引擎，维护三棵主要的数据树。

```mermaid
flowchart TB
    W["写入一个 Chunk"]

    subgraph LMDB["ChunkDB · LMDB"]
        D[("data<br/>实际数据")]
        A[("chunk_access<br/>访问时间")]
        I[("chunk_access_index<br/>LRU 时间索引")]

        D -.- A
        A -.- I
    end

    W --> D
    W --> A
    W --> I

    GC["GC 回收器"] -->|"查找最久未访问的数据"| I
    GC -->|"删除冷数据"| D

    style D fill:#dbeafe,stroke:#2563eb,color:#333
    style A fill:#dcfce7,stroke:#16a34a,color:#333
    style I fill:#fef3c7,stroke:#d97706,color:#333
```

举个例子。

| Checksum | 数据  | 最后访问时间 |
| -------- | ----- | ------------ |
| AAA      | 1 MiB | 10:00        |
| BBB      | 1 MiB | 10:30        |
| CCC      | 1 MiB | 11:00        |

当空间不足时，GC 可以通过时间索引找到最久未使用的 AAA，优先将它淘汰。

这就是 LRU（Least Recently Used）回收机制。

理论上，只要能够持续淘汰冷数据，缓存就可以循环使用。

但是旧实现存在几个问题。

---

## 三、原来的问题：为什么写满后无法回收？

### 问题 1：GC 启动太晚，停止太早

原来的设计使用两个水位。

- 高水位 90%，触发回收。
- 低水位 80%，期望回收到这里停止。

但实际代码每删除一批数据，都会重新检查高水位。

```mermaid
flowchart TD
    A["ChunkDB 使用率 95%"] --> B{"使用率超过 90%？"}
    B -->|是| C["删除一批冷数据"]
    C --> D["使用率下降至 89%"]
    D --> B
    B -->|否| E["停止 GC"]
    E --> F["仍占用 89%<br/>未达到预期的 80%"]
    F --> G["新一轮大量写入"]
    G --> H["ChunkDB 写满"]

    style E fill:#fef3c7,stroke:#d97706,color:#333
    style F fill:#fee2e2,stroke:#dc2626,color:#333
    style H fill:#fecaca,stroke:#dc2626,stroke-width:2px,color:#333
```

这意味着 GC 虽然执行了，但没有释放足够的空间。

如果节点上同时创建大量 Sandbox，就可能在下一轮 GC 到来之前写满数据库。

### 问题 2：数据库写满了，连删除数据都做不到

这是整个问题中最关键的一点。

LMDB 采用 **Copy-on-Write（写时复制）** 机制。删除数据时，也可能需要申请新的页面，用于更新树结构、索引和空闲页信息。

```mermaid
flowchart TD
    A["ChunkDB 持续写入"] --> B["LMDB 空间耗尽"]
    B --> C["写入失败<br/>MDB_MAP_FULL"]
    C --> D["尝试执行 GC"]
    D --> E["删除数据需要申请新页面"]
    E --> F["没有足够的可用页面"]
    F --> G["GC 事务失败"]
    G --> H["空间无法释放"]
    H --> B

    G -.-> I["继续使用失败的事务"]
    I --> J["MDB_BAD_TXN"]

    style B fill:#fecaca,stroke:#dc2626,color:#333
    style G fill:#fecaca,stroke:#dc2626,color:#333
    style H fill:#fecaca,stroke:#dc2626,color:#333
    style J fill:#fef3c7,stroke:#d97706,color:#333
```

最终形成恶性循环。

即使宿主机磁盘还有几百 GiB 的剩余空间，也可能出现这个问题，因为耗尽的是 LMDB 配置的映射容量。

### 问题 3：部分数据无法被 GC 找到

原来的写入流程中，数据写入和访问时间更新是异步分开的。

```mermaid
sequenceDiagram
    participant F as distill-fs
    participant D as 数据库
    participant Q as 异步更新队列
    participant I as LRU 索引
    participant G as GC

    F->>D: 写入 Chunk A
    D-->>F: 提交成功
    F->>Q: 提交访问时间更新

    Note over Q,I: 进程退出或事务失败
    Q--xI: 索引更新失败

    G->>I: 查询可回收的数据
    I-->>G: 找不到 Chunk A

    Note over D,G: 数据仍然占用空间，但正常 LRU 无法发现
```

长期运行后，数据库可能存在大量没有访问记录的数据。

即使 GC 遍历完所有时间索引，数据库仍然可能处于高使用率状态。

---

## 四、PR #20 是如何解决的？

### 方案 1：提前回收，预留维护空间

新版本引入了三个关键水位。

```mermaid
flowchart BT
    A["0% ~ 70%<br/>正常使用区"]
    B["70% ~ 80%<br/>正常写入区"]
    C["80% ~ 90%<br/>触发空间回收"]
    D["90% ~ 100%<br/>为数据库维护预留空间"]

    A --> B
    B --> C
    C --> D

    C -.->|"GC 持续回收到 70%"| A

    style A fill:#dcfce7,stroke:#16a34a,color:#333
    style B fill:#dbeafe,stroke:#2563eb,color:#333
    style C fill:#fef3c7,stroke:#d97706,color:#333
    style D fill:#fee2e2,stroke:#dc2626,color:#333
```

以默认 100 GiB 的 ChunkDB 为例：

| 策略         |         修改前 |               修改后 |
| ------------ | -------------: | -------------------: |
| 触发 GC      |         90 GiB |               80 GiB |
| GC 回收目标  |         80 GiB |               70 GiB |
| 写入容量保护 |     无主动预留 |               90 GiB |
| 维护空间预留 |             无 |            约 10 GiB |
| GC 循环判断  | 每批检查高水位 | 启动后持续检查低水位 |

这里的 10% 是基于活跃页面的写入限制，实际可分配空间仍会受到页面碎片和长时间读事务的影响。

### 方案 2：根据写入类型选择不同的处理策略

distill-fs 中存在两种不同性质的写入。

- **可选回填**。例如 Nydus 从远端读取镜像数据后，异步写入缓存。
- **显式写入**。例如 Raw 镜像去重、Peer 预取等操作。

PR 对两种写入进行了区分。

```mermaid
flowchart TD
    A["收到 Chunk 写入请求"] --> B["开启 LMDB 写事务"]
    B --> C{"能够在容量限制内写入？"}

    C -->|是| D["提交数据和访问索引"]
    D --> E["写入成功"]

    C -->|否| F["回滚本次事务"]
    F --> G{"写入类型"}

    G -->|Nydus 可选回填| H["尝试拆分过大批次"]
    H --> I["仍有空间压力时<br/>记录回收请求并退避"]

    G -->|显式写入| J{"空库理论上能否容纳？"}
    J -->|否| K["拒绝写入<br/>保护已有缓存"]
    J -->|是| L["同步淘汰冷数据"]
    L --> M["有限次数重试"]

    style E fill:#dcfce7,stroke:#16a34a,color:#333
    style I fill:#fef3c7,stroke:#d97706,color:#333
    style K fill:#fef3c7,stroke:#d97706,color:#333
    style L fill:#dbeafe,stroke:#2563eb,color:#333
```

对于 Nydus 来说，即使缓存写入失败，从镜像源读取成功的数据仍然可以正常返回给 Sandbox。

这可以避免可选缓存回填写满数据库后，引发更多同步回收操作。

### 方案 3：保证数据和索引的一致性

现在，数据和访问记录在同一个 LMDB 写事务中提交。

```mermaid
flowchart TD
    A["写入 Chunk A"] --> B["开启写事务"]

    subgraph TX["同一个 LMDB Transaction"]
        D["写入实际数据"]
        T["写入访问时间"]
        I["写入 LRU 索引"]
        D --> T --> I
    end

    B --> D
    I --> C{"全部成功？"}

    C -->|是| S["原子提交"]
    C -->|否| R["整体回滚"]

    S --> G["数据可读取、可回收"]

    style TX stroke:#2563eb
    style S fill:#dcfce7,stroke:#16a34a,color:#333
    style R fill:#fee2e2,stroke:#dc2626,color:#333
```

同时增加了历史数据修复机制。

对于旧版本遗留下来的异常数据：

- 补齐缺失的访问记录。
- 删除没有对应数据的孤儿索引。
- 修复失效的 LRU 时间索引。
- 分批执行修复，持久化进度，支持中断后继续。

---

## 五、如果数据库已经写满了，怎么恢复？

这是 PR #20 中比较重要的容错设计。

即使节点升级前的 ChunkDB 已经写满，也会尝试通过逐步降低回收操作所需的空间来恢复。

```mermaid
flowchart TD
    A["执行 GC"] --> B["批量删除冷数据"]
    B --> C{"删除事务成功？"}

    C -->|是| D["释放空间"]
    D --> E["推进 LMDB 事务<br/>促进空闲页面复用"]

    C -->|MapFull| F["回滚失败事务"]
    F --> G{"批次大于 1？"}

    G -->|是| H["批次减半<br/>128 → 64 → 32 → ... → 1"]
    H --> B

    G -->|否| I["尝试释放可重建的 LRU 索引"]
    I --> J["根据实际数据和时间记录回收"]
    J --> K{"恢复成功？"}

    K -->|是| L["重建 LRU 索引"]
    L --> E

    K -->|否| M["保留待处理状态<br/>报告错误并等待重试"]

    E --> N["恢复正常写入"]

    style D fill:#dcfce7,stroke:#16a34a,color:#333
    style H fill:#fef3c7,stroke:#d97706,color:#333
    style I fill:#dbeafe,stroke:#2563eb,color:#333
    style M fill:#fee2e2,stroke:#dc2626,color:#333
    style N fill:#dcfce7,stroke:#16a34a,color:#333
```

这里还有一个细节，也是我们 Review 过程中发现的问题。

**LMDB 删除数据并提交事务后，刚刚释放的页面未必可以被下一次写入立即复用。**

因此新版本增加了一个小型维护事务，推进 LMDB 的事务 ID。如果空库仍然出现 `MDB_MAP_FULL`，还会执行一次额外的维护提交并重试。

如果仍然失败，则给出明确诊断，提示检查长时间读事务和空间碎片问题。

---

## 六、谁负责自动触发 GC？

这里就涉及配套的 [sandboxd #157](https://github.com/inclusionAI/sandboxd/pull/157) 了。

两个 PR 分别负责不同的工作。

| 组件           | 职责                                   |
| -------------- | -------------------------------------- |
| distill-fs #20 | 判断容量、保护写入、执行回收、修复索引 |
| sandboxd #157  | 定期检查、触发 GC、控制超时、失败重试  |

修改后的完整架构如下。

```mermaid
flowchart TB
    subgraph Sandboxd["sandboxd · ImageManager"]
        Timer["定期维护任务<br/>正常间隔 30 秒"]
        Check["检查 ChunkDB 状态"]
        Decision{"需要维护？"}
        Retry["失败退避重试"]

        Timer --> Check
        Check --> Decision
        Retry --> Timer
    end

    subgraph Distill["distill-fs"]
        Stats["stats-chunk"]
        GC["gc-chunk"]
        Writer["ChunkDB Writer"]
        Repair["索引修复"]
        LRU["LRU 空间回收"]

        GC --> Repair
        GC --> LRU
    end

    subgraph Storage["节点共享存储"]
        DB[("ChunkDB / LMDB")]
        Flags["持久化维护状态<br/>trim_pending<br/>index_incomplete"]
    end

    Mount["多个 Sandbox 镜像挂载"] --> Writer

    Check -->|"查询"| Stats
    Stats --> DB
    Stats --> Flags

    Decision -->|"使用率达到 80%<br/>或存在待处理状态"| GC
    Decision -->|无需维护| Timer

    Writer --> DB
    Writer -->|"请求回收"| Flags

    LRU --> DB
    Repair --> DB

    GC -->|"更新维护状态"| Flags
    GC -.->|"失败或超时"| Retry

    style DB fill:#dbeafe,stroke:#2563eb,stroke-width:2px,color:#333
    style Flags fill:#fef3c7,stroke:#d97706,color:#333
    style Timer fill:#dcfce7,stroke:#16a34a,color:#333
```

其中新增的两个状态非常关键。

| 状态               | 含义                     |
| ------------------ | ------------------------ |
| `trim_pending`     | 存在未完成的空间回收请求 |
| `index_incomplete` | 索引不完整，需要继续修复 |

即使当前使用率已经低于 80%，只要这两个状态中任意一个为 `true`，sandboxd 仍会触发维护。

这解决了一个容易忽略的问题：**数据库可能在达到高水位之前，就因为下一次写入过大而无法继续缓存。**

---

## 七、用一个实际场景串起来

以我们之前复测的场景为例，假设 ChunkDB 容量为 6656 KiB，每个 Chunk 为 1 MiB。

```mermaid
sequenceDiagram
    participant S as Sandbox
    participant F as distill-fs
    participant DB as ChunkDB
    participant M as sandboxd

    S->>F: 读取前 5 个 Chunk
    F->>DB: 异步缓存 5 个 Chunk
    Note over DB: 使用率 77.52%

    S->>F: 读取第 6 个 Chunk
    F->>DB: 尝试缓存
    DB-->>F: 超过 90% 保护水位，拒绝写入
    F-->>S: 正常返回源数据

    F->>DB: 设置 trim_pending=true

    M->>F: 执行 stats-chunk
    F-->>M: 77.52%，trim_pending=true

    M->>F: 执行 gc-chunk
    F->>DB: 淘汰 2 个冷数据块

    Note over DB: 使用率下降至 46.63%

    F->>DB: 清除待回收状态

    S->>F: 继续读取新数据
    F->>DB: 成功缓存 2 个新 Chunk

    Note over DB: 使用率恢复至 77.52%
```

这个场景可以直观说明新机制的价值。

旧机制可能长期停留在 77.52%，无法写入新数据，也无法触发基于高水位的 GC。

新机制能够将写入失败转化为持久化的回收请求，使缓存重新具备写入能力。

---

## 八、最终总结

这两个 PR 共同建立了一套相对完整的缓存空间管理机制。

```mermaid
flowchart LR
    A["持续写入"] --> B["容量保护"]
    B --> C["触发回收"]
    C --> D["释放冷数据"]
    D --> E["修复索引"]
    E --> F["恢复写入"]
    F --> A

    style A fill:#dbeafe,stroke:#2563eb,color:#333
    style B fill:#fef3c7,stroke:#d97706,color:#333
    style C fill:#fef3c7,stroke:#d97706,color:#333
    style D fill:#dcfce7,stroke:#16a34a,color:#333
    style E fill:#dcfce7,stroke:#16a34a,color:#333
    style F fill:#dcfce7,stroke:#16a34a,color:#333
```

| 能力             | 修改前                     | 修改后                   |
| ---------------- | -------------------------- | ------------------------ |
| 定期检查         | 10 分钟                    | 正常间隔 30 秒           |
| GC 触发水位      | 90%                        | 80%                      |
| GC 目标水位      | 80%                        | 70%                      |
| 写入空间保护     | 缺失                       | 预留约 10%               |
| 数据与索引一致性 | 异步更新                   | 新增数据原子提交         |
| 写满后的恢复     | 容易陷入持续失败           | 缩小批次、释放索引、重试 |
| 异常索引修复     | 缺失                       | 支持分批修复及断点续作   |
| 本地原始镜像保护 | 存在被打洞后丢失数据的风险 | 保留不可重新获取的源数据 |
| GC 超时控制      | 缺少有效限制               | 3 分钟超时并支持重试     |

**从 AKernel 的角度来看，这个优化主要提升的是节点长期运行的稳定性。** 随着 Sandbox 不断创建和销毁，缓存可以持续淘汰旧镜像数据，为新镜像腾出空间，降低节点因缓存耗尽而出现持续性能退化的风险。

目前仍需通过生产规模的 100 GiB 并发压测，验证高负载下的回收效率以及持续读事务对页面复用的影响。
