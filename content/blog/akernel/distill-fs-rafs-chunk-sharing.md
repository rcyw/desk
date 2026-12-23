---
title: distill-fs 如何跨镜像、跨节点复用 RAFS 数据块？
description: 从一次 FUSE 读取出发，追踪 RAFS v5 和 v6 如何共享逻辑数据块，以及 Peer 查询、异步回填和垃圾回收如何影响首次读取和沙箱退出延迟。
kind: article
lang: zh-CN
publishedAt: '2026-12-23'
topics:
  - linux-systems
  - agent-infrastructure
projects:
  akernel:
    workType: architecture
    repositories: [distill-fs]
    components: [storage, images]
sources:
  - label: 'distill-fs PR #19 · RAFS v5 和 v6 共享读取与 Peer 回退'
    url: https://github.com/inclusionAI/distill-fs/pull/19
    revision: 1df7758ee06b9363d428061271a14b8ba6407579
---

一个 Sandbox 从 RAFS v5 镜像读过的数据，另一个挂载 RAFS v6 镜像的 Sandbox 能直接复用吗？启用去重后，distill-fs 让 RAFS v5 和具备可信数据块摘要的 v6 共享解压后的逻辑数据块（Chunk）。如果两个 Sandbox 分布在不同的 Worker 节点上，还可以通过 Peer 读取对方缓存的数据。

本文以我们审阅和联测过的 [distill-fs PR #19](https://github.com/inclusionAI/distill-fs/pull/19) 的 [`1df7758` 版本](https://github.com/inclusionAI/distill-fs/commit/1df7758ee06b9363d428061271a14b8ba6407579) 为准，从一次镜像读取讲到缓存的异步回填和垃圾回收（GC）。

---

## 一、distill-fs 到底解决什么问题？

先从 AKernel 创建沙箱的场景来看。

假设有一个 10 GB 的 Python 镜像，创建沙箱时，传统方式可能需要先下载镜像、解压，再启动容器。但实际上，Python 启动时可能只需要其中几十 MB 的文件。

distill-fs 通过 FUSE 实现镜像的按需读取。

```mermaid
flowchart TB
    A["用户创建 Sandbox"] --> B["AKernel"]
    B --> C["sandboxd"]
    C --> D["distill-fs 挂载镜像"]

    D --> E["FUSE 文件系统"]

    subgraph Sandbox["Sandbox 运行环境"]
        F["Python / Node.js / Bash"]
        G["访问文件"]
        F --> G
    end

    G --> E

    E --> H{"本地是否有数据？"}
    H -->|有| I["直接返回"]
    H -->|没有| J["按需读取远端镜像"]
    J --> K["本地缓存"]
    K --> I

    L[("Registry / OSS")] --> J

    style D fill:#dbeafe,stroke:#2563eb
    style E fill:#dbeafe,stroke:#2563eb
    style K fill:#dcfce7,stroke:#16a34a
    style L fill:#ffedd5,stroke:#ea580c
```

这样就可以实现：

- 镜像无需完整下载即可挂载。
- 访问哪些文件，就加载哪些数据。
- 已经读取过的数据可以缓存起来。
- 后续创建沙箱时可以复用缓存。

但这里还有一个问题。

**如果多个沙箱使用不同版本的镜像，它们之间能否共享相同的数据？**

这就是这次 PR 的核心出发点。

---

## 二、为什么需要 Chunk 级别的去重？

假设我们有两个镜像。

- 镜像 A：Python 3.11
- 镜像 B：Python 3.12

虽然版本不同，但其中大量基础系统文件可能完全相同。

### 2.1 按镜像缓存

```mermaid
flowchart TB
    subgraph A["镜像 A · Python 3.11"]
        A1["基础系统 A"]
        A2["glibc B"]
        A3["Python 3.11 C"]
        A4["证书 D"]
    end

    subgraph B["镜像 B · Python 3.12"]
        B1["基础系统 A"]
        B2["glibc B"]
        B3["Python 3.12 E"]
        B4["证书 D"]
    end

    subgraph CA["镜像 A 的独立缓存"]
        C1["A"] --- C2["B"] --- C3["C"] --- C4["D"]
    end

    subgraph CB["镜像 B 的独立缓存"]
        D1["A"] --- D2["B"] --- D3["E"] --- D4["D"]
    end

    A --> CA
    B --> CB

    style C1 fill:#fee2e2,stroke:#dc2626
    style C2 fill:#fee2e2,stroke:#dc2626
    style C4 fill:#fee2e2,stroke:#dc2626
    style D1 fill:#fee2e2,stroke:#dc2626
    style D2 fill:#fee2e2,stroke:#dc2626
    style D4 fill:#fee2e2,stroke:#dc2626
```

这里 A、B、D 三份内容是重复的，但是分别被缓存了两次。

如果是几百个镜像，重复的数据量就会非常可观。

### 2.2 按 Chunk 内容去重

distill-fs 引入了共享的 ChunkDB，底层使用 LMDB。

它根据数据块的内容摘要来标识数据。

```mermaid
flowchart TB
    subgraph A["镜像 A · Python 3.11"]
        A1["A"] --- A2["B"] --- A3["C"] --- A4["D"]
    end

    subgraph B["镜像 B · Python 3.12"]
        B1["A"] --- B2["B"] --- B3["E"] --- B4["D"]
    end

    subgraph DB["共享 ChunkDB · LMDB"]
        C1["Hash A → 数据 A"]
        C2["Hash B → 数据 B"]
        C3["Hash C → 数据 C"]
        C4["Hash D → 数据 D"]
        C5["Hash E → 数据 E"]
    end

    A1 --> C1
    B1 --> C1

    A2 --> C2
    B2 --> C2

    A3 --> C3
    B3 --> C5

    A4 --> C4
    B4 --> C4

    style C1 fill:#dcfce7,stroke:#16a34a
    style C2 fill:#dcfce7,stroke:#16a34a
    style C4 fill:#dcfce7,stroke:#16a34a
    style C3 fill:#dbeafe,stroke:#2563eb
    style C5 fill:#dbeafe,stroke:#2563eb
```

在这个简化示例中，原本需要存储 8 个数据块，现在只需要存储 5 个。

| 对比项           | 独立缓存       | ChunkDB        |
| ---------------- | -------------- | -------------- |
| 缓存依据         | 镜像及数据位置 | 数据内容摘要   |
| 跨镜像共享       | 有限           | 支持           |
| 跨版本共享       | 有限           | 支持相同逻辑块 |
| 重复存储         | 较多           | 可以减少       |
| 存储数量（示例） | 8 块           | 5 块           |

这就是内容寻址存储（Content-Addressable Storage）的基本思想。

---

## 三、这次 PR #19 最重要的变化是什么？

### 3.1 之前的 v5 和 v6 读取架构

在这次 PR 之前，RAFS v5 和 v6 已经具备部分去重能力，但读取链路存在明显差异。

```mermaid
flowchart TB
    F["FUSE 读取请求"] --> V{"RAFS 格式"}

    V -->|v5| V5["v5 Reader"]
    V -->|v6| V6["v6 Reader"]

    subgraph OLD5["原有 v5 读取路径"]
        V5 --> A1["解析 Chunk 元数据"]
        A1 --> A2["查询 ChunkDB"]
        A2 -->|未命中| A3["Blob Range 缓存"]
        A3 -->|未命中| A4["Backend 读取"]
        A4 --> A5["解压数据"]
    end

    subgraph OLD6["原有 v6 读取路径"]
        V6 --> B1["Nydus BlobDevice"]
        B1 --> B2["符合条件时查询 ChunkDB"]
        B2 -->|未命中| B3["Nydus Filecache"]
        B3 -->|未命中| B4["Backend 读取"]
        B4 --> B5["解压及校验"]
    end

    A4 --> O[("Registry / OSS")]
    B4 --> O

    A2 -.-> DB[("ChunkDB")]
    B2 -.-> DB

    style OLD5 fill:#eff6ff,stroke:#2563eb
    style OLD6 fill:#fff7ed,stroke:#ea580c
    style DB fill:#dcfce7,stroke:#16a34a
```

两套读取路径分别维护自己的加载、缓存、解压和部分去重逻辑。

主要问题包括：

- v5 和 v6 的读取优化需要分别实现。
- 同一 Chunk 被拆成多个 FUSE 请求时，可能重复处理。
- 不同镜像格式和 Blob 布局下，缓存共享不够充分。
- Peer 获取逻辑数据块的能力没有统一。
- 持久 filecache 和 ChunkDB 可能同时保存数据。

### 3.2 PR #19 优化后的架构

这次 PR 将 v5 和具备可信 Chunk Digest 的 v6 接入统一的逻辑 Chunk 读取路径。

```mermaid
flowchart TB
    F["FUSE 读取请求"] --> V{"RAFS 格式"}

    V -->|v5| A["v5 Reader"]
    V -->|v6| B["v6 Reader"]

    A --> A1["解析 v5 Chunk Digest"]
    B --> B1{"具有可信 Chunk Digest？"}

    B1 -->|是| B2["认证 ToC 和 Digest Table"]
    B1 -->|否| N["原生 Nydus Filecache"]

    A1 --> S
    B2 --> S

    subgraph Shared["统一逻辑 Chunk 读取层"]
        S["read_logical_chunk"]
        S --> R["RecentChunks"]
        R --> D["ChunkDB"]
        D --> P["本地预读窗口 / Peer"]
        P --> O["Origin 加载"]
    end

    O --> V5L["v5 Blob Reader"]
    O --> V6L["v6 Nydus Reader"]

    V5L --> Backend[("Registry / OSS")]
    V6L --> Backend
    N --> Backend

    style Shared fill:#ecfdf5,stroke:#16a34a
    style S fill:#bbf7d0,stroke:#16a34a
    style Backend fill:#ffedd5,stroke:#ea580c
    style N fill:#f1f5f9,stroke:#64748b
```

这里有一个很重要的设计思想。

**v5 和 v6 负责解决如何找到、读取和解码数据的问题，共享读取层负责解决这份数据能否复用的问题。**

共享的是解压后的逻辑 Chunk。

例如：

```mermaid
flowchart LR
    A["RAFS v5<br/>Blob A<br/>未压缩"] --> D1["读取数据"]

    B["RAFS v6<br/>Blob B<br/>Zstd 压缩"] --> D2["解压数据"]

    D1 --> C["相同的 1 MiB 明文数据"]
    D2 --> C

    C --> H["SHA-256 摘要相同"]

    H --> DB[("共享 ChunkDB<br/>只保存一份")]

    style C fill:#dbeafe,stroke:#2563eb
    style H fill:#dcfce7,stroke:#16a34a
    style DB fill:#dcfce7,stroke:#16a34a
```

只要解压后的逻辑块内容一致、摘要算法一致、长度符合预期，就可以跨格式共享。

| 场景                          | 是否可以直接共享 |
| ----------------------------- | ---------------- |
| v5 → v5，相同 Chunk           | ✅               |
| v5 → v6，相同 Chunk           | ✅               |
| v6 → v5，相同 Chunk           | ✅               |
| 不同镜像版本，相同 Chunk      | ✅               |
| 压缩方式不同，明文 Chunk 相同 | ✅               |
| SHA-256 和 BLAKE3 混用        | ❌ 无法直接匹配  |
| Chunk 切分边界不同            | 通常不能         |
| v6 没有可信 Chunk Digest      | ❌ 走原生路径    |

核心代码：[src/image/nydus/chunk.rs](https://github.com/inclusionAI/distill-fs/blob/1df7758ee06b9363d428061271a14b8ba6407579/src/image/nydus/chunk.rs#L22-L82)

---

## 四、完整的单次读取链路

这是整个 PR 最核心的一张图。

假设 Sandbox 中的 Python 进程需要读取 4 KiB 数据，而这 4 KiB 位于某个 1 MiB Chunk 中。

```mermaid
flowchart TB
    A["应用读取 4 KiB"] --> B["Linux FUSE"]
    B --> C["解析文件偏移和 Chunk 信息"]

    C --> D{"启用 ChunkDB<br/>且有可用摘要？"}

    D -->|否| Native["原生读取路径"]
    D -->|是| R{"RecentChunks 命中？"}

    R -->|是| Return["返回所需的 4 KiB"]
    R -->|否| DB{"ChunkDB 命中？"}

    DB -->|是且长度正确| Return
    DB -->|未命中| Merge["合并同一 Chunk 的并发加载"]

    Merge --> Local{"本地预读窗口<br/>已有所需数据？"}

    Local -->|是| Decode["读取并解码本地数据"]
    Local -->|否| Peer{"允许查询 Peer？"}

    Peer -->|否| Origin["请求 Origin"]
    Peer -->|是| Query["查询本地 serve-chunk"]

    Query --> Hit{"Peer 命中？"}

    Hit -->|是| Data["获得完整明文 Chunk"]
    Hit -->|未命中或超时| Origin

    Origin --> Decode

    Decode --> Verify{"开启 Origin 校验？"}
    Verify -->|否| Data
    Verify -->|是| Check{"摘要匹配？"}

    Check -->|是| Data
    Check -->|否| Error["丢弃相关预读窗口<br/>返回 EIO"]

    Data --> Recent["发布到 RecentChunks"]
    Data -.-> Async["异步回填 ChunkDB"]

    Recent --> Return
    Native --> Return

    style R fill:#dcfce7,stroke:#16a34a
    style DB fill:#dcfce7,stroke:#16a34a
    style Local fill:#dbeafe,stroke:#2563eb
    style Query fill:#ede9fe,stroke:#7c3aed
    style Origin fill:#ffedd5,stroke:#ea580c
    style Error fill:#fee2e2,stroke:#dc2626
    style Return fill:#bbf7d0,stroke:#16a34a
```

整体读取优先级可以简单理解为：

| 优先级 | 数据来源     | 存储位置                 | 作用                     |
| ------ | ------------ | ------------------------ | ------------------------ |
| L1     | RecentChunks | 当前挂载进程内存         | 避免同一 Chunk 重复加载  |
| L2     | ChunkDB      | 节点共享 LMDB            | 跨进程、跨镜像复用       |
| L3     | ReadAhead    | 当前挂载进程内存         | 复用已经读取的 Blob 数据 |
| L4     | Peer         | 其他节点                 | 跨节点复用               |
| L5     | Origin       | Registry、OSS 或本地后端 | 最终数据来源             |

这里的 L1～L5 是为了方便理解所做的分层。

需要注意，最新共享读路径已经不再将持久 filecache 作为第二份完整数据缓存。没有启用 dedup 或不具备可信摘要的 v6，仍然有自己的原生 filecache 路径。

---

## 五、为什么还需要 RecentChunks？

既然已经有 ChunkDB 了，为什么还要再加一层内存缓存？

主要是因为 **FUSE 的读取粒度和镜像的 Chunk 粒度并不一致**。

假设镜像的 Chunk 大小是 1 MiB，而内核每次发送 128 KiB 的 FUSE 请求。

那么一个完整 Chunk 可能被拆成 8 次请求。

### 5.1 没有合并机制时

```mermaid
flowchart LR
    C["1 MiB Chunk"]

    C --> R1["请求 1 · 128 KiB"]
    C --> R2["请求 2 · 128 KiB"]
    C --> R3["请求 3 · 128 KiB"]
    C --> R4["请求 4 · 128 KiB"]
    C --> R5["其他 4 次请求"]

    R1 --> D1["加载 / 解压 / 校验"]
    R2 --> D2["加载 / 解压 / 校验"]
    R3 --> D3["加载 / 解压 / 校验"]
    R4 --> D4["加载 / 解压 / 校验"]
    R5 --> D5["重复处理"]

    style D1 fill:#fee2e2,stroke:#dc2626
    style D2 fill:#fee2e2,stroke:#dc2626
    style D3 fill:#fee2e2,stroke:#dc2626
    style D4 fill:#fee2e2,stroke:#dc2626
    style D5 fill:#fee2e2,stroke:#dc2626
```

特别是在冷缓存、ChunkDB 还没有完成异步回填时，同一块数据存在重复加载和计算的可能。

### 5.2 引入 RecentChunks 后

```mermaid
sequenceDiagram
    participant A as FUSE 请求 A
    participant B as FUSE 请求 B
    participant C as FUSE 请求 C
    participant R as RecentChunks
    participant O as Origin / Peer
    participant DB as ChunkDB

    A->>R: 请求 Chunk X
    R->>O: 首次加载完整 Chunk

    B->>R: 请求相同 Chunk X
    Note over B,R: 等待正在执行的加载

    C->>R: 请求相同 Chunk X
    Note over C,R: 复用同一次加载

    O-->>R: 返回完整 1 MiB 数据

    R->>R: 解码及按需校验
    R--)DB: 提交异步回填

    R-->>A: 返回第一个 128 KiB
    R-->>B: 返回第二个 128 KiB
    R-->>C: 返回第三个 128 KiB

    Note over DB: 后台完成持久化
```

代码中使用了 `Arc + OnceCell` 来实现同一逻辑 Chunk 的并发加载合并。

只要请求仍然共享同一个 RecentChunks 条目，首次成功加载的数据就可以被后续请求复用。加载失败后也允许重试。

#### 当前容量限制

| 参数                    |   限制 |
| ----------------------- | -----: |
| RecentChunks 最大条目数 |     16 |
| RecentChunks 总容量     |  8 MiB |
| v5 物理预读窗口         | 48 MiB |
| v6 物理预读窗口         | 16 MiB |

例如：

| Chunk 大小 | RecentChunks 最多保留 |
| ---------- | --------------------: |
| 128 KiB    |                 16 个 |
| 512 KiB    |                 16 个 |
| 1 MiB      |                  8 个 |
| 4 MiB      |                  2 个 |
| 8 MiB      |                  1 个 |
| 16 MiB     |                不保留 |

条目被淘汰后，正在进行的读取仍可通过 `Arc` 继续使用数据。因此 8 MiB 是保留容量限制，并不代表进程的实际内存峰值只有 8 MiB。

---

## 六、Peer 如何实现跨节点共享？

前面介绍的 ChunkDB 主要解决同一台机器上的数据共享。

如果 AKernel 部署了多个 Worker 节点，还可以进一步利用 Peer 减少重复回源。

### 6.1 集群整体架构

```mermaid
flowchart TB
    K["AKernel 集群"]

    K --> WA
    K --> WB
    K --> WC

    subgraph WA["Worker A"]
        SA["sandboxd"]
        MA["多个 distill-fs 挂载进程"]
        PA["serve-chunk"]
        DA[("ChunkDB A")]

        SA --> MA
        MA --> DA
        MA <-->|Unix Socket| PA
        PA --> DA
    end

    subgraph WB["Worker B"]
        SB["sandboxd"]
        MB["多个 distill-fs 挂载进程"]
        PB["serve-chunk"]
        DB[("ChunkDB B")]

        SB --> MB
        MB --> DB
        MB <-->|Unix Socket| PB
        PB --> DB
    end

    subgraph WC["Worker C"]
        SC["sandboxd"]
        MC["多个 distill-fs 挂载进程"]
        PC["serve-chunk"]
        DC[("ChunkDB C")]

        SC --> MC
        MC --> DC
        MC <-->|Unix Socket| PC
        PC --> DC
    end

    PA <-->|TCP| PB
    PB <-->|TCP| PC
    PA <-->|TCP| PC

    PA -.-> R
    PB -.-> R
    PC -.-> R

    R[("Redis<br/>Chunk Ownership Index")]

    MA --> O
    MB --> O
    MC --> O

    O[("Registry / OSS")]

    style R fill:#fef3c7,stroke:#d97706
    style O fill:#ffedd5,stroke:#ea580c
    style DA fill:#dcfce7,stroke:#16a34a
    style DB fill:#dcfce7,stroke:#16a34a
    style DC fill:#dcfce7,stroke:#16a34a
```

这是启用 Peer 和 Redis 索引后的可选部署方式，实际 AKernel 环境是否具备这套能力取决于部署配置。

各组件职责如下。

| 组件             | 职责                            |
| ---------------- | ------------------------------- |
| sandboxd         | 管理镜像挂载及卸载              |
| distill-fs mount | 响应 FUSE 请求                  |
| ChunkDB          | 保存本机实际 Chunk 数据         |
| serve-chunk      | 提供本机和跨节点的数据查询服务  |
| Redis            | 保存 Chunk 与节点之间的归属关系 |
| Registry / OSS   | 提供原始镜像数据                |

**Redis 只存索引，真正的 Chunk 数据保存在各 Worker 的 ChunkDB 中。**

例如：

```text
Hash-A → Worker-1、Worker-3
Hash-B → Worker-2
Hash-C → Worker-1、Worker-2、Worker-3
```

### 6.2 Peer 命中的完整时序

假设 Worker A 已经启动过某个 Python 镜像，Worker B 第一次启动另一个包含相同基础数据的镜像。

```mermaid
sequenceDiagram
    participant App as Sandbox B
    participant M as distill-fs B
    participant DB as ChunkDB B
    participant PB as serve-chunk B
    participant Redis as Redis Index
    participant PA as serve-chunk A
    participant DA as ChunkDB A

    App->>M: 读取 4 KiB 文件数据
    M->>DB: 查询 Chunk X
    DB-->>M: Miss

    M->>PB: Unix GetChunk X
    PB->>Redis: 查询谁拥有 Chunk X
    Redis-->>PB: Worker A

    PB->>PA: TCP GetChunk X
    PA->>DA: 查询本地数据
    DA-->>PA: 返回完整 Chunk
    PA-->>PB: 返回 1 MiB 数据

    PB->>PB: 校验 Chunk Digest
    PB-->>M: 返回验证后的数据

    M--)DB: 异步回填完整 Chunk
    M-->>App: 返回所需的 4 KiB

    Note over DB: 后台完成本地持久化
    DB--)PB: 异步注册数据归属
    PB->>Redis: Worker B 也拥有 Chunk X
```

整个过程中，Worker B 不需要从 Registry 下载这份 Chunk 的 payload。

下一次再有相同的访问请求，Worker B 就可以直接查询本地缓存。

---

## 七、Peer 不可用时会发生什么？

Peer 是一个可选的加速能力。如果 Peer 自身较慢，反而可能增加 Sandbox 的创建和首次读取延迟。

因此这次 PR 引入了超时、回退和熔断机制。

```mermaid
flowchart TB
    A["本地缓存未命中"] --> B{"Peer 已启用？"}

    B -->|否| Origin["直接读取 Origin"]
    B -->|是| C{"Chunk ≤ 4 MiB？"}

    C -->|否| Origin
    C -->|是| D{"熔断器允许请求？"}

    D -->|否| Origin
    D -->|是| E["发送 Unix GetChunk"]

    E --> F{"查询结果"}

    F -->|命中且有效| G["使用 Peer 数据"]
    F -->|未命中| Origin
    F -->|连接失败| Origin
    F -->|数据无效| Origin
    F -->|超时| H["打开读请求熔断器"]

    H --> Origin

    Origin --> I["读取并解码数据"]
    I --> J["按配置执行 Origin 校验"]

    G --> K["返回数据"]
    J --> K

    style G fill:#dcfce7,stroke:#16a34a
    style H fill:#fee2e2,stroke:#dc2626
    style Origin fill:#ffedd5,stroke:#ea580c
```

关键参数：

| 参数                       | 当前实现                 |
| -------------------------- | ------------------------ |
| Peer 默认超时              | 25 ms                    |
| `--rafs-peer-timeout-ms 0` | 跳过逻辑 Chunk Peer 查询 |
| Peer 最大传输 Chunk        | 4 MiB                    |
| Unix GetChunk              | 允许向其他节点查询       |
| TCP GetChunk               | 只查询当前节点           |
| 注册和读取                 | 使用独立的熔断状态       |

TCP 查询限定在本地，可以避免节点之间形成递归转发。

### 为什么 25 ms 也可能造成明显退化？

因为 25 ms 是单次逻辑 Chunk 查询的限制。

例如，一个 1 MiB 请求拆成 8 个 128 KiB Chunk，每次 Peer 都花费 12 ms 返回 Miss。

```mermaid
flowchart LR
    A["读取 1 MiB"] --> B["Chunk 1<br/>12 ms"]
    B --> C["Chunk 2<br/>12 ms"]
    C --> D["Chunk 3<br/>12 ms"]
    D --> E["……"]
    E --> F["Chunk 8<br/>12 ms"]
    F --> G["累计约 96 ms<br/>额外 Peer 等待"]

    style G fill:#fee2e2,stroke:#dc2626
```

每一次查询都没有超时，因此可能持续产生额外等待。

我们这次实际测试过这个场景。

| Peer 场景            |   v5 首读 P50 | v6 首读 P50 |
| -------------------- | ------------: | ----------: |
| Peer 命中            |       3.25 ms |    13.97 ms |
| 立即 Miss            |      32.31 ms |    20.34 ms |
| 延迟 12 ms Miss      | **128.77 ms** |    44.29 ms |
| 延迟 60 ms，触发超时 |      57.64 ms |    46.23 ms |

测试使用 1 MiB 读取、128 KiB Chunk、模拟 3 ms 延迟的 Registry。

这里还有一个比较有意思的现象，Peer 延迟 12 ms 的 v5 场景，实际比延迟 60 ms 更慢，因为后者触发了超时和熔断。

---

## 八、为什么需要异步回填？

假设从 Peer 获取一个 Chunk 只花了 2 ms，但此时 ChunkDB 的 LMDB 写锁正在被其他进程占用。

### 8.1 同步写入的代价

```mermaid
sequenceDiagram
    participant F as FUSE
    participant M as distill-fs
    participant P as Peer
    participant DB as LMDB
    participant R as Redis

    F->>M: 请求数据
    M->>P: 获取 Chunk
    P-->>M: 2 ms 返回

    M->>DB: 请求写入
    Note over M,DB: 等待 LMDB 写锁

    DB->>R: 注册 Chunk 归属
    Note over DB,R: 等待网络响应
    R-->>DB: 注册完成

    DB-->>M: 写入完成
    M-->>F: 返回数据
```

在这种设计下，明明已经拿到了可用数据，却仍然需要等待缓存写入和注册。

### 8.2 最新的异步回填架构

```mermaid
flowchart TB
    A["Peer / Origin 获得数据"] --> B["完成必要校验"]

    B --> C["共享明文 Chunk"]

    C --> D["RecentChunks"]
    D --> E["返回 FUSE 请求"]

    C -.-> F{"回填预算充足？"}

    F -->|否| G["跳过本次持久化"]
    F -->|是| H["异步回填队列"]

    H --> I["ChunkStoreWorker"]
    I --> J["ChunkDB Writer"]
    J --> K[("LMDB 本地提交")]

    K -.-> L["异步注册队列"]
    L --> M["serve-chunk"]
    M --> N[("Redis 更新索引")]

    style E fill:#bbf7d0,stroke:#16a34a
    style H fill:#dbeafe,stroke:#2563eb
    style L fill:#ede9fe,stroke:#7c3aed
    style K fill:#dcfce7,stroke:#16a34a
    style G fill:#fef3c7,stroke:#d97706
```

这里实际上有两次异步解耦。

1. **读取与缓存写入解耦**：FUSE 返回数据不需要等待 LMDB 持久化完成。
2. **LMDB 写入与 Peer 注册解耦**：本地缓存写入不需要等待 Redis 注册完成。

第二项正是我们在前几轮 Review 中重点推动的优化。

实测人为给注册回复增加 250 ms 延迟：

| 版本             | 进程退出 P50 |
| ---------------- | -----------: |
| 优化前 `9adf880` |    251.80 ms |
| 上版 `b8504d0`   |      1.23 ms |
| 最新 `1df7758`   |  **1.25 ms** |

这项优化的收益非常明确。

---

## 九、LMDB 写锁为什么会影响 Sandbox 退出？

这部分也是 #18 和 #19 关联最紧密的地方。

LMDB 有一个重要特性，允许多个读事务并发，但同一个数据库同时只有一个写事务。

```mermaid
flowchart TB
    subgraph Mounts["多个 Sandbox 挂载进程"]
        A["distill-fs A"]
        B["distill-fs B"]
        C["distill-fs C"]
        D["distill-fs D"]
    end

    A --> R["并发读取"]
    B --> R
    C --> R

    R --> DB[("共享 LMDB")]

    A --> W["申请写锁"]
    B --> W
    C --> W
    D --> W

    W --> L{"唯一写事务"}

    L -->|获得锁| DB
    L -->|其他进程等待| Q["写请求排队"]

    style R fill:#dcfce7,stroke:#16a34a
    style L fill:#fee2e2,stroke:#dc2626
    style Q fill:#ffedd5,stroke:#ea580c
```

问题在于，读取缓存命中后，distill-fs 还需要更新 Chunk 的最近访问时间，供 GC 判断哪些数据可以淘汰。

这也需要写入 LMDB。

### 9.1 之前的实现

```mermaid
flowchart TB
    A["ChunkDB 读取命中"] --> B["提交访问时间更新"]
    B --> C["申请 LMDB 写锁"]

    C --> D{"写锁是否可用？"}

    D -->|否| E["等待其他进程释放"]
    E --> C

    D -->|是| F{"距离上次更新<br/>是否超过 60 秒？"}

    F -->|否| G["跳过更新"]
    F -->|是| H["更新访问时间"]

    G --> I["完成"]
    H --> I

    style C fill:#fee2e2,stroke:#dc2626
    style E fill:#fee2e2,stroke:#dc2626
```

即使最后判断不需要更新访问时间，仍然已经等待了写锁。

当 Sandbox 关闭时，distill-fs 又要等待后台线程处理完毕，最终导致卸载被阻塞。

### 9.2 最新版本的优化

这次作者采纳了我们之前提出的只读事务预检查建议。

```mermaid
flowchart TB
    A["ChunkDB 读取命中"] --> B["提交访问时间更新"]
    B --> C["先开启只读事务"]

    C --> D{"整批访问记录都存在<br/>且更新时间不足 60 秒？"}

    D -->|是| E["直接跳过写入"]
    D -->|否| F["申请 LMDB 写锁"]

    F --> G["写事务内再次检查"]
    G --> H["更新必要的访问记录"]

    E --> I["后台任务完成"]
    H --> I

    I --> J["允许挂载进程退出"]

    style C fill:#dbeafe,stroke:#2563eb
    style E fill:#bbf7d0,stroke:#16a34a
    style F fill:#ffedd5,stroke:#ea580c
```

搭配最新 AKernel 和 sandboxd 的联测结果：

| 场景                           |    优化前 |       优化后 |
| ------------------------------ | --------: | -----------: |
| AKernel 热缓存命中，持锁       | 355.16 ms | **10.80 ms** |
| sandboxd main 热缓存命中，持锁 | 355.02 ms | **10.77 ms** |
| 冷缓存首次回填，持锁           | 355.16 ms |    355.23 ms |
| 超过 60 秒再次访问，持锁       |         — |    约 355 ms |

以上使用了人为持有写锁约 350 ms 的测试条件。

目前的取舍是：

- 近期热数据避免不必要的写锁竞争。
- 新数据仍然保留首次访问记录。
- 过期访问记录仍然正常更新。
- 保留已经接收的回填任务，尽量提高缓存留存率。

核心代码：[chunkdb.rs L633–653](https://github.com/inclusionAI/distill-fs/blob/1df7758ee06b9363d428061271a14b8ba6407579/src/backend/chunkdb.rs#L633-L653)

---

## 十、GC 和 Redis 索引是如何保持一致的？

这是我们最后两轮 Review 发现的问题。

### 10.1 正常的缓存生命周期

```mermaid
flowchart LR
    A["读取新 Chunk"] --> B["写入 ChunkDB"]
    B --> C["Redis 注册 Owner"]
    C --> D["其他节点可查询"]
    D --> E["定期刷新 TTL"]

    E --> F{"触发 GC？"}

    F -->|否| D
    F -->|是| G["删除本地 Chunk"]
    G --> H["Redis 注销 Owner"]
    H --> I["停止刷新该索引"]

    style B fill:#dcfce7,stroke:#16a34a
    style C fill:#dbeafe,stroke:#2563eb
    style G fill:#ffedd5,stroke:#ea580c
    style H fill:#ffedd5,stroke:#ea580c
```

GC 删除本地数据后，需要同步更新 Redis。

否则其他机器可能以为这个节点仍然拥有对应的数据。

### 10.2 上轮发现的问题：异步注册晚于 GC

引入异步注册以后，可能出现下面的时序。

```mermaid
sequenceDiagram
    participant M as distill-fs
    participant DB as ChunkDB
    participant Q as 注册队列
    participant GC as gc-chunk
    participant R as Redis

    M->>DB: 写入 Chunk X
    DB--)Q: 提交注册请求

    Note over Q: 注册请求暂时积压

    GC->>DB: 删除 Chunk X
    GC->>R: 注销 Chunk X

    Q->>R: 迟到的注册请求

    Note over DB,R: 本地已经没有 X<br/>Redis 却重新登记了 X
```

这样就形成了失效索引。

我们之前在真实 Redis + FUSE 环境下稳定复现过这个问题。

### 10.3 最新版本的修复

```mermaid
flowchart TB
    A["收到异步注册请求"] --> B["只读查询 ChunkDB"]

    B --> C{"本地 Chunk 存在？"}

    C -->|否| D["清除 Redis 和刷新跟踪记录"]

    C -->|是| E["向 Redis 注册"]

    E --> F["再次查询 ChunkDB"]

    F --> G{"注册期间发生 GC？"}

    G -->|是| D
    G -->|否| H["注册成功"]

    I["定期刷新任务"] --> B

    style B fill:#dbeafe,stroke:#2563eb
    style F fill:#dbeafe,stroke:#2563eb
    style D fill:#ffedd5,stroke:#ea580c
    style H fill:#dcfce7,stroke:#16a34a
```

增加了三层保障：

- 注册前检查本地数据是否存在。
- Redis 注册完成后再次检查。
- 定期刷新时重新检查本地数据。

并且 LMDB 只读事务不会跨越 Redis 网络请求。

我们的独立复测结果：

| 检查项                   |    修复前 |    修复后 |
| ------------------------ | --------: | --------: |
| GC 后失效 Owner          |         9 |     **0** |
| TTL 刷新后失效 Owner     |         9 |     **0** |
| 健康 Peer 可用时额外回源 |     1 MiB |     **0** |
| 注册请求 P50             | 195.78 μs | 196.57 μs |

这就是为什么最后我们认可了这次修复。

---

## 十一、为什么还建议长期关注 GC 反向注销？

正向的注册问题解决了，但反方向还有一种时序。

```mermaid
sequenceDiagram
    participant GC as gc-chunk
    participant DB as ChunkDB
    participant M as 新的挂载进程
    participant R as Redis

    GC->>DB: 删除 Chunk X

    Note over GC: 注销通知暂时延迟

    M->>DB: 重新写入 Chunk X
    M->>R: 注册 Chunk X 成功

    GC->>R: 旧的注销通知到达

    Note over DB,R: 本地已经重新拥有 X<br/>Redis 中的登记却被删除

    Note over R: 等待后台修复

    DB-->>R: 维护任务重新注册 X
```

这两个问题正好相反。

| 场景               | 本地 ChunkDB | Redis 索引 | 影响                       |
| ------------------ | ------------ | ---------- | -------------------------- |
| 正常存在           | 有           | 有         | 正常命中                   |
| 正常删除           | 无           | 无         | 正常回退                   |
| 之前的异步注册问题 | 无           | 有         | 查询不存在的数据           |
| GC 反向注销问题    | 有           | 无         | 错过已有数据，可能额外回源 |

反向注销在 main 上同样存在，而且后台维护任务能够修复，因此我们将它作为非阻断的长期建议。

后续可以考虑在注销完成后再次确认本地数据是否已经重新生成，必要时重新注册。

---

## 十二、数据校验机制

这部分对生产环境的数据正确性尤其重要。

多个镜像共享一份数据后，一旦共享数据出现错误，影响范围就可能从一个镜像扩展到多个镜像。

```mermaid
flowchart TB
    A["读取 Chunk"] --> B{"数据来源"}

    B -->|RecentChunks| C["信任进程内已加载数据"]

    B -->|ChunkDB| D["检查完整数据长度"]

    B -->|远端 Peer| E["本地 serve-chunk 校验摘要"]

    B -->|Origin| F{"开启 verify-rafs-origin？"}

    F -->|开启| G["计算明文摘要"]
    F -->|关闭| H["信任数据来源"]

    G --> I{"摘要匹配？"}

    I -->|否| J["拒绝数据<br/>返回 EIO"]
    I -->|是| K["允许使用"]

    C --> K
    D -->|长度正确| K
    E -->|校验通过| K
    H --> K

    K --> L["返回读取结果"]
    K -.-> M["需要时异步回填"]

    style E fill:#dcfce7,stroke:#16a34a
    style G fill:#dcfce7,stroke:#16a34a
    style H fill:#fef3c7,stroke:#d97706
    style J fill:#fee2e2,stroke:#dc2626
```

当前的默认配置为：

```bash
--verify-rafs-origin
```

需要显式添加这个参数才能开启 Origin 校验。

| 数据来源               | 当前校验策略                 |
| ---------------------- | ---------------------------- |
| v6 Chunk Digest 元数据 | 符合条件时认证摘要表         |
| RecentChunks           | 信任已有数据                 |
| ChunkDB                | 检查完整长度，不重新计算摘要 |
| 远端 TCP Peer          | 校验完整 Chunk 摘要          |
| 本地 Unix 返回         | 信任本地服务的等长数据       |
| Origin                 | 可选摘要校验，默认关闭       |
| 无 dedup 的原生 v6     | 使用 Nydus 原生校验机制      |

这里需要区分两个概念：

- **元数据可信**，意味着知道正确数据应该对应哪个摘要。
- **实际数据校验**，意味着重新计算收到的数据摘要，确认内容正确。

这也是我们一直建议生产环境统一共享缓存写入校验策略的原因。

---

## 十三、最终完整架构图

现在把前面所有部分组合起来。

```mermaid
flowchart TB
    User["用户 / SDK"] --> AK["AKernel"]

    AK --> SD["sandboxd<br/>镜像生命周期管理"]

    subgraph Node["Worker Node"]

        SD --> M1["distill-fs Mount A"]
        SD --> M2["distill-fs Mount B"]

        App["Sandbox 应用"] --> FUSE["Linux FUSE"]

        FUSE --> M1
        FUSE --> M2

        M1 --> FMT
        M2 --> FMT

        FMT{"镜像格式"}

        FMT -->|RAFS v5| V5["v5 Reader"]
        FMT -->|RAFS v6| V6["v6 Reader"]
        FMT -->|Raw| RAW["Raw Reader"]

        V6 --> Trust{"可信摘要？"}
        Trust -->|否| Native["原生 Nydus Filecache"]

        subgraph Shared["共享逻辑 Chunk 读取机制"]
            V5 --> Read["read_logical_chunk"]
            Trust -->|是| Read

            Read --> Recent["RecentChunks<br/>每个挂载独立"]

            Recent -->|Miss| DB[("节点共享 ChunkDB<br/>LMDB")]

            DB -->|Miss| Range["本地物理预读窗口"]

            Range -->|Miss| PC["Peer Client<br/>超时和熔断"]

            PC -->|Miss / Timeout| Origin["Origin Reader"]

            Origin --> Decode["解压及可选校验"]

            Decode --> Buffer["共享明文数据"]

            PC -->|Hit| Buffer

            Buffer --> Recent

            Buffer -.-> Budget["回填预算控制"]

            Budget --> Worker["异步回填线程"]

            Worker --> Writer["ChunkDB Writer"]

            Writer --> DB
        end

        RAW --> DB

        PC <-->|Unix Socket| Server["serve-chunk"]

        Server --> DB

        Writer -.-> Queue["异步注册队列"]
        Queue --> Server

        GC["gc-chunk"] --> DB
        GC --> Server

        Recent --> Result["返回应用请求的数据范围"]
        DB -->|Hit| Result
        Native --> Result
    end

    Server <-->|TCP| Peers["其他 Worker 节点"]

    Server <-->|查询 / 注册 / 刷新| Redis[("Redis<br/>Chunk Owner Index")]

    Origin --> Remote[("Registry / OSS")]
    Native --> Remote

    style AK fill:#dbeafe,stroke:#2563eb
    style SD fill:#dbeafe,stroke:#2563eb
    style Shared fill:#f0fdf4,stroke:#16a34a
    style Recent fill:#bbf7d0,stroke:#16a34a
    style DB fill:#bbf7d0,stroke:#16a34a
    style Server fill:#ede9fe,stroke:#7c3aed
    style Redis fill:#fef3c7,stroke:#d97706
    style Remote fill:#ffedd5,stroke:#ea580c
    style GC fill:#fee2e2,stroke:#dc2626
```

这张图主要展示启用 dedup 和 Peer 的场景。共享读取机制由各挂载进程分别执行，节点上的多个进程通过同一个 ChunkDB 和 serve-chunk 实现数据共享。

---

## 十四、从 AKernel 的角度理解这次优化的价值

最后站在 AKernel 的业务场景来看，可以把 distill-fs 的优化分成五个层次。

```mermaid
flowchart TB
    L1["第一层 · 按需加载<br/>减少 Sandbox 启动前的镜像下载"]

    L2["第二层 · 本地缓存<br/>减少重复读取和解压"]

    L3["第三层 · 跨镜像 Chunk 去重<br/>减少同一节点的重复存储和回源"]

    L4["第四层 · 跨节点 Peer 共享<br/>减少集群整体的 Registry / OSS 流量"]

    L5["第五层 · 异步回填与索引管理<br/>降低缓存维护对请求和退出的影响"]

    L1 --> L2 --> L3 --> L4 --> L5

    style L1 fill:#eff6ff,stroke:#2563eb
    style L2 fill:#dbeafe,stroke:#2563eb
    style L3 fill:#dcfce7,stroke:#16a34a
    style L4 fill:#ede9fe,stroke:#7c3aed
    style L5 fill:#fef3c7,stroke:#d97706
```

| 优化能力        | 对 AKernel 的实际价值              |
| --------------- | ---------------------------------- |
| FUSE 按需加载   | 降低冷启动需要下载的数据量         |
| RecentChunks    | 减少短时间内重复解压和加载         |
| ChunkDB         | 多个 Sandbox 共享基础镜像数据      |
| v5/v6 统一读取  | 降低镜像格式升级后的缓存损失       |
| 跨节点 Peer     | 降低大规模并发创建时的集中回源压力 |
| 异步回填        | 降低缓存持久化对首次读取的影响     |
| 异步注册        | 减少网络等待对缓存线程的影响       |
| LMDB 只读预检查 | 降低近期热缓存命中时的退出延迟     |
| GC 索引维护     | 保持磁盘容量和节点归属信息的一致性 |

**我认为这次 PR #19 最大的价值，是让 distill-fs 进一步具备了统一的、基于内容摘要的分布式镜像缓存能力。**

原来更多是围绕单个镜像、单个 Blob 的读取进行优化。现在已经可以在同一个 Sandbox、不同 Sandbox、不同镜像版本、不同 RAFS 格式，甚至不同 Worker 节点之间复用相同的数据。

对于 AKernel 这种大量创建和销毁短生命周期沙箱的系统，这个架构方向非常有价值。后续需要重点平衡的就是三个指标，**数据正确性、缓存命中收益和 Sandbox 生命周期延迟**。
