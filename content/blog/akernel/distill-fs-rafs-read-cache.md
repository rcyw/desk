---
title: distill-fs 读取 RAFS 镜像时，为什么多个挂载会重复下载同一块数据？
description: 从一次 4 KiB 读取出发，追踪 RAFS v5 和 v6 的 4 MiB 对齐读取与 ChunkDB 回填，再用并发冷启动实验说明哪些缓存能跨挂载复用。
kind: article
lang: zh-CN
publishedAt: '2026-12-26'
topics:
  - linux-systems
  - agent-infrastructure
projects:
  akernel:
    workType: architecture
    repositories: [distill-fs]
    components: [storage, images]
    related: [blog/distill-fs-rafs-chunk-sharing]
sources:
  - label: 'distill-fs PR #24 · RAFS v5 和 v6 的 4 MiB 对齐读取'
    url: https://github.com/inclusionAI/distill-fs/pull/24
    revision: 2b3009a741246dd1e1ce31a504159027950d3490
  - label: 'distill-fs Issue #27 · v0.1.8 跨挂载重复下载实验'
    url: https://github.com/inclusionAI/distill-fs/issues/27
    revision: c0849ac282ec0be602ca84c28dbf2feecab3fec1
---

<style>
  [data-reading-theme='dark'] .mermaid-diagram .node > .label-container[style*='fill:'] {
    fill-opacity: 0.14;
  }
</style>

<!-- prettier-ignore-start -->

## 第 1 章 RAFS v5 与 v6 的 4 MiB 对齐读取架构

### 1.1 先理解 distill-fs 的整体架构

假设容器中的应用需要读取一个尚未下载的镜像文件中的 4 KiB 数据。

在开启 ChunkDB 去重的情况下，整个读取过程如下。

```mermaid
flowchart TD
    A["应用经 FUSE 读取 4 KiB"] --> V5["RAFS v5 · 从 inode 找 chunk"]
    A --> V6["RAFS v6 · 用 BlobDevice 定位"]
    V5 --> L["共享读取入口 read_logical_chunk"]
    V6 -->|具备可信摘要| L
    V6 -->|无可信摘要| F["Nydus 原生 filecache"]
    L -->|按内容复用| C["已解码的逻辑 chunk"]
    L -->|需要从 Blob 取数| B["ReadAhead · 按 4 MiB 块读取"]
    B -->|提取并解码| C
    C --> R["只返回请求的 4 KiB"]
    F --> R

    style L fill:#143955,color:#fff
    style B fill:#e3effe,stroke:#5483bd
    style C fill:#e1f6ef,stroke:#289078
```

这里先记住三个概念。

| 概念 | 含义 | 举例 |
|---|---|---|
| File Range | 应用请求的文件范围 | 4 KiB |
| Logical Chunk | 镜像中按内容划分的逻辑数据块 | 1 MiB |
| Physical Block | Blob 上按位置划分的物理读取块 | 4 MiB |

**ChunkDB 解决内容复用问题，ReadAhead 解决物理读取复用问题。**

这也是理解整个 PR 的关键。

#### 1.1.1 这次 [PR](https://github.com/inclusionAI/distill-fs/pull/24) 改了什么？

| 读取路径 | 合并前 | 合并后 |
|---|---|---|
| RAFS v5 | 配置缓存目录时使用 4 MiB 对齐读取 | 统一 4 MiB 对齐读取 |
| RAFS v6 | 使用 Nydus 的 512 KiB 目标范围规划 | 统一 4 MiB 对齐读取 |
| 并发读取 | 两套读取策略 | 共享同一套 ReadAhead 实现 |
| ChunkDB 回填 | 原有批量写入策略 | 每批最多 64 个 chunk、4 MiB 数据 |

以上针对启用去重的共享读取路径。没有可信摘要的 v6 Blob 仍然使用原生 filecache。

---

### 1.2 一次读取如何命中多级缓存

现在深入 `read_logical_chunk()`，看看 distill-fs 如何尽量避免访问后端。

```mermaid
flowchart TD
    A["查 RecentChunks"] -->|命中| R["返回请求的切片"]
    A -->|未命中| D["查 ChunkDB"]
    D -->|命中| R
    D -->|未命中| M["检查所需的物理块"]
    M -->|全部就绪| X["提取字节并解码"]
    M -->|缺块| P["尝试从 Peer 取 chunk"]
    P -->|命中并校验通过| C["获得完整的逻辑 chunk"]
    P -->|未启用或未命中| B["ReadAhead 只补齐缺块"]
    B --> X
    X --> C
    C --> R
    C -.-> Q["尝试异步回填 ChunkDB"]

    style A fill:#e1f6ef,stroke:#289078
    style D fill:#e1f6ef,stroke:#289078
    style B fill:#e3effe,stroke:#5483bd
    style Q fill:#fff3da,stroke:#cc9132
    style R fill:#e1f6ef,stroke:#289078
```

这里实际上存在几种不同的复用机制。

| 组件 | 查找依据 | 作用范围 | 缓存内容 |
|---|---|---|---|
| RecentChunks | Digest + Length | 单次挂载 | 已解码数据 |
| ChunkDB | Digest | 跨挂载、跨镜像 | 已解码数据 |
| Peer | Digest | 对等节点之间 | 已解码数据 |
| ReadAhead | Blob Index + Block Index | 单次挂载 | Blob 原始字节 |

其中两个内存缓存的限制分别为：

- **RecentChunks** 最多 16 个 chunk，合计 8 MiB。
- **ReadAhead** 最多保留 12 个已完成的 block，合计 48 MiB。

有一个比较巧妙的设计。

即使 ChunkDB 没有命中，只要 ReadAhead 已经拥有完整的物理数据，就可以直接解码，连 Peer 请求也省掉。

对应代码见 [chunk.rs](https://github.com/inclusionAI/distill-fs/blob/2b3009a741246dd1e1ce31a504159027950d3490/src/image/nydus/chunk.rs#L23-L73)。

---

### 1.3 为什么要做 4 MiB 对齐？

这是本次 PR 最核心的优化之一。

假设后端使用 Dragonfly，且一个 Piece 大小为 4 MiB。

如果 distill-fs 从任意偏移发起 Range 请求，就可能出现下面的情况。

```mermaid
flowchart TD
    A["读取 4 MiB 数据"] --> B["非对齐读取"]
    A --> C["对齐读取"]

    B --> D["Range 1 ~ 5 MiB"]
    C --> E["Range 0 ~ 4 MiB"]

    D --> P0["Piece 0 · 0 ~ 4 MiB"]
    D --> P1["Piece 1 · 4 ~ 8 MiB"]
    E --> P2["Piece 0 · 0 ~ 4 MiB"]

    P0 --> F["冷缓存下载 8 MiB"]
    P1 --> F
    P2 --> G["冷缓存下载 4 MiB"]

    style F fill:#ffeae6,stroke:#d67769
    style G fill:#e1f6ef,stroke:#289078
```

同样读取 4 MiB 数据，在上述冷缓存场景下：

- 非对齐请求涉及两个 Piece，Dragonfly 需要获取 8 MiB。
- 对齐请求只涉及一个 Piece，Dragonfly 需要获取 4 MiB。

因此，distill-fs 使用固定边界划分 Blob。

```text
Blob Offset

0 MiB          4 MiB          8 MiB         12 MiB
  │              │              │              │
  ├── Block 0 ───┼── Block 1 ───┼── Block 2 ───┤
  │              │              │              │
```

对应的块号计算非常简单。

```rust
block_index = compressed_offset / (4 * 1024 * 1024)
```

后续所有落在同一个物理块内的读取，都有机会复用这个块。

当然，这也存在取舍。对于非常零散的随机读取，4 MiB 对齐可能带来读取放大。它的收益主要来自分片对齐、相邻读取复用和并发下载合并。

---

### 1.4 如果一个 Chunk 跨越两个 Block 呢？

现在引入一个具体例子。

假设应用读取 4 KiB 数据，对应的逻辑 chunk 有如下特征。

| 属性 | 大小 |
|---|---:|
| 应用读取长度 | 4 KiB |
| Chunk 解码后大小 | 1 MiB |
| Chunk 压缩后大小 | 512 KiB |
| Blob 中的起始位置 | 3.75 MiB |
| Blob 中的结束位置 | 4.25 MiB |

它刚好跨越了两个物理块。

```text
            Block 0                 Block 1
       ┌──────────────────┬──────────────────┐
       │                  │                  │
       │             █████│█████             │
       └──────────────────┴──────────────────┘
       0          3.75    4    4.25          8 MiB
                      └───┬───┘
                     512 KiB
```

ReadAhead 会分别获取两个块，然后截取需要的部分。

```mermaid
flowchart TD
    B0["B0 · [0, 4) MiB"] -->|取末尾 256 KiB| T["拼出 512 KiB 压缩数据"]
    B1["B1 · [4, 8) MiB"] -->|取开头 256 KiB| T
    T -->|解码| C["1 MiB 逻辑 chunk"]
    C --> R["前台返回 4 KiB"]
    C -.-> W["后台尝试缓存 1 MiB"]

    style B0 fill:#e3effe,stroke:#5483bd
    style B1 fill:#e1f6ef,stroke:#289078
    style T fill:#143955,color:#fff
    style W fill:#fff3da,stroke:#cc9132
```

假设逻辑缓存和 Peer 均未命中，实际后端读取量取决于已经缓存的物理块。

| B0 | B1 | 后端读取量 |
|---|---|---:|
| 未缓存 | 未缓存 | 8 MiB |
| 已缓存 | 未缓存 | 4 MiB |
| 未缓存 | 已缓存 | 4 MiB |
| 已缓存 | 已缓存 | 0 |

这里也涉及我们之前 review 提出的一个 corner case。最终实现会在开始 I/O 前先持有所有相关 block 的引用，避免下载 B0 时触发 LRU 淘汰，导致本次读取还需要的 B1 被释放并重新下载。

对应代码见 [readahead.rs](https://github.com/inclusionAI/distill-fs/blob/2b3009a741246dd1e1ce31a504159027950d3490/src/image/nydus/readahead.rs#L84-L130)。

---

### 1.5 多个线程同时读取怎么办？

假设有两个线程读取不同的 chunk，但这两个 chunk 恰好都需要 Block 0 中的数据。

distill-fs 可以将它们合并为一次物理下载。

```mermaid
sequenceDiagram
    participant A as 请求 A
    participant M as ReadAhead
    participant O as Blob 后端
    participant B as 请求 B

    A->>M: 需要 B0 末尾
    M->>M: 登记 B0 正在加载
    M->>O: 读取 B0 共 4 MiB

    B->>M: 需要 B0 开头

    Note over M,B: B 等待同一个 B0

    O-->>M: B0 就绪
    M-->>A: 复用 B0 末尾并拼上 B1 开头
    M-->>B: 复用 B0 开头
```

实现中主要依靠两个 Rust 数据结构。

```rust
struct ReadAhead(
    Mutex<VecDeque<Arc<Block>>>
);

struct Block {
    blob: u32,
    index: u64,
    data: OnceCell<Vec<u8>>,
}
```

- `Arc<Block>` 让多个请求共享同一个物理块。
- `OnceCell` 让多个请求共享一次成功的初始化和下载。
- `Mutex<VecDeque<...>>` 负责缓存查找及淘汰管理，网络 I/O 期间无需持有全局缓存锁。

实际上，这里有两层并发合并。

```mermaid
flowchart TD
    A["请求 A · Chunk 1"] --> C1["Chunk 1 OnceCell"]
    B["请求 B · Chunk 1"] --> C1
    C["请求 C · Chunk 2"] --> C2["Chunk 2 OnceCell"]

    C1 --> BL["Block 0 OnceCell"]
    C2 --> BL

    BL --> O["一次后端下载"]

    style C1 fill:#e1f6ef,stroke:#289078
    style C2 fill:#e1f6ef,stroke:#289078
    style BL fill:#e3effe,stroke:#5483bd
    style O fill:#143955,color:#fff
```

第一层合并相同内容的读取，第二层合并相同物理位置的读取。

在上面的缓存条目仍被保留、请求并发到达的场景里，三个请求只需要一次物理下载和两次逻辑解码。

---

### 1.6 下载完成后如何回填 ChunkDB？

这是本次 PR 的另一个重要优化。

读取成功后，distill-fs 会尝试将完整的逻辑 chunk 异步写入 ChunkDB。

```mermaid
flowchart TD
    C["新取得的 1 MiB 逻辑 chunk"] --> R["FUSE 收到 4 KiB"]
    C -.->|尝试入队| Q["ChunkStoreWorker 汇集请求"]
    Q --> W["ChunkDB 按数量和字节数分批"]
    W --> T["LMDB 同时写数据、访问时间和 LRU 索引"]
    T -->|提交成功| F["其他挂载可按摘要复用"]

    style R fill:#e1f6ef,stroke:#289078
    style Q fill:#fff3da,stroke:#cc9132
    style T fill:#143955,color:#fff
```

这里利用了 LMDB 单写者的特性，通过批量提交减少事务竞争。

| 参数 | 限制 |
|---|---:|
| 单批最大 chunk 数量 | 64 |
| 单批解码后数据大小 | 4 MiB |
| 每个活跃 writer slot 的待写预算 | 16 MiB |
| 回填请求有效期 | 2 秒 |

如果单个 chunk 超过 4 MiB，则单独提交。

如果回填队列已满或者预算不足，可以跳过本次回填，避免阻塞前台读取。

**这里有两个容易混淆的 4 MiB。**

| | ReadAhead | ChunkDB Backfill |
|---|---|---|
| 数据类型 | Blob 物理字节 | 解码后的逻辑数据 |
| 4 MiB 的含义 | 固定读取块大小 | 常规事务数据量上限 |
| 优化目标 | 网络和读取复用 | LMDB 写入效率 |

这两个限制彼此独立。

---

### 1.7 再回头看之前讨论的 v6 校验问题

理解上面的架构后，之前 reviewer 提出的两个问题就容易理解了。

RAFS v6 支持把多个逻辑 chunk 放在一个 batch 中共同压缩。

```mermaid
flowchart TD
    A["读取 Chunk B"] --> B["定位压缩 Batch"]
    B --> V{"元数据校验通过？"}

    V -->|否| E["返回 InvalidData"]
    V -->|是| R["ReadAhead 获取所需物理块"]

    R --> X["截取完整的压缩 Batch"]
    X --> D["解码整个 Batch"]

    D --> C1["Chunk A"]
    D --> C2["Chunk B"]
    D --> C3["Chunk C"]

    C2 --> F["返回请求的数据"]
    C2 -.-> DB["回填 ChunkDB"]

    style V fill:#fff3da,stroke:#cc9132
    style E fill:#ffeae6,stroke:#d67769
    style C2 fill:#e1f6ef,stroke:#289078
```

即使应用只读取 Chunk B，也可能需要解码整个 batch。但只有被请求的 Chunk B 进入回填流程。

这就要求在读取前完成两项关键检查。

#### 1.7.1 P1：物理数据区边界检查

```rust
compressed_offset + compressed_size
    <= blob.compressed_data_size()
```

合并后的代码还通过 `checked_add()` 检查整数溢出。

对齐读取可以顺带读到 Blob 尾部的元数据和 ToC，但交给解码器的数据必须严格位于有效数据区。

#### 1.7.2 另一个问题：Batch 大小检查

```rust
batch.compressed_size()
    <= batch.uncompressed_batch_size()
```

同时，还需要确保各成员的偏移和长度都落在解码后的缓冲区范围内。

这两项校验都已经在合并版本中补齐。

对应代码见 [v6.rs](https://github.com/inclusionAI/distill-fs/blob/2b3009a741246dd1e1ce31a504159027950d3490/src/image/nydus/v6.rs#L284-L365)。

---

### 1.8 最后总结

从架构上看，我认为这个 PR 最值得关注的是三个层次的复用。

```mermaid
flowchart TD
    A["多个容器和镜像的文件读取"]

    A --> L1["第一层 · 内容复用"]
    L1 --> D["RecentChunks / ChunkDB / Peer"]

    D -->|内容未命中| L2["第二层 · 物理位置复用"]
    L2 --> B["ReadAhead 对齐块缓存"]

    B -->|物理块未命中| L3["第三层 · 并发请求复用"]
    L3 --> O["OnceCell 合并在途下载"]

    O --> S["Blob Backend / Dragonfly"]

    S --> X["按需解码"]
    X --> F["返回应用数据"]
    X -.-> W["异步批量回填 ChunkDB"]
    W -.-> D

    style L1 fill:#e1f6ef,stroke:#289078
    style L2 fill:#e3effe,stroke:#5483bd
    style L3 fill:#fff3da,stroke:#cc9132
    style S fill:#143955,color:#fff
```

- **内容相同**，尽量复用已经解码的数据。
- **物理位置相邻**，尽量复用已经下载的数据。
- **请求同时发生**，尽量复用正在进行的下载。
- **需要持久化时**，尽量合并数据库写入。

这套设计对于大量容器同时启动、多个镜像共享基础层、多个挂载共享 ChunkDB 的场景尤其有价值。它把镜像内容去重、网络读取优化和本地数据库写入优化串联起来了。

## 第 2 章 多容器并发冷启动时的重复下载与跨挂载缓存复用

**会的，而且这是当前架构在多容器并发冷启动场景下的一个性能优化点。**

我重新核对了 #24 合并后的代码。目前的 `OnceCell` 并发合并机制只在**同一个挂载实例内部**生效，多个独立挂载之间没有共享正在下载的 Block。

### 2.1 当前架构的问题

假设同一台机器上同时启动三个容器，各自拥有独立的 distill-fs 挂载实例，共享同一个 ChunkDB。

```mermaid
flowchart TD
    subgraph A["Container A"]
        A1["NydusImage A"]
        A2["RecentChunks A"]
        A3["ReadAhead A"]
        A1 --> A2
        A2 --> A3
    end

    subgraph B["Container B"]
        B1["NydusImage B"]
        B2["RecentChunks B"]
        B3["ReadAhead B"]
        B1 --> B2
        B2 --> B3
    end

    subgraph C["Container C"]
        C1["NydusImage C"]
        C2["RecentChunks C"]
        C3["ReadAhead C"]
        C1 --> C2
        C2 --> C3
    end

    A2 -.->|Miss| DB
    B2 -.->|Miss| DB
    C2 -.->|Miss| DB

    DB[("共享 ChunkDB")]

    A3 -->|GET Block 0| Backend
    B3 -->|GET Block 0| Backend
    C3 -->|GET Block 0| Backend

    Backend["Blob Backend"]

    style DB fill:#e1f6ef,stroke:#289078
    style A3 fill:#fff3da,stroke:#cc9132
    style B3 fill:#fff3da,stroke:#cc9132
    style C3 fill:#fff3da,stroke:#cc9132
    style Backend fill:#ffeae6,stroke:#d67769
```

三个容器共享了持久化的 ChunkDB，但各自维护独立的内存缓存。

从代码中也可以直接看到这一点。

```rust
pub struct NydusImage {
    // ...

    chunk_db: Option<Arc<ChunkDB>>,

    recent: chunk::RecentChunks,

    ranges: readahead::ReadAhead,

    // ...
}
```

每次创建 `NydusImage` 都会初始化新的缓存实例。

```rust
recent: chunk::RecentChunks::default(),
ranges: readahead::ReadAhead::default(),
```

源码见 [nydus.rs](https://github.com/inclusionAI/distill-fs/blob/2b3009a741246dd1e1ce31a504159027950d3490/src/image/nydus.rs#L172-L182)。

### 2.2 重复下载是怎么发生的？

假设三个容器同时读取同一个 Chunk X，Peer 也没有命中。

```mermaid
sequenceDiagram
    participant A as Container A
    participant B as Container B
    participant C as Container C
    participant DB as Shared ChunkDB
    participant S as Backend

    A->>DB: 查询 Chunk X
    DB-->>A: Miss

    A->>S: GET Block 0

    B->>DB: 查询 Chunk X
    DB-->>B: Miss

    B->>S: GET Block 0

    C->>DB: 查询 Chunk X
    DB-->>C: Miss

    C->>S: GET Block 0

    Note over A,S: 同一个 Block 已产生三次下载请求

    S-->>A: 4 MiB
    S-->>B: 4 MiB
    S-->>C: 4 MiB

    A->>A: Decode
    B->>B: Decode
    C->>C: Decode

    A->>DB: 异步回填 Chunk X
    B->>DB: 异步回填 Chunk X
    C->>DB: 异步回填 Chunk X

    Note over DB: 后续读取可以命中
```

这里存在一个时间窗口。

```text
Container A

ChunkDB Miss
     │
     ├──── 下载 Block ────┤
                         ├── 解码 ──┤
                                   ├── 排队 ──┤
                                             ├── LMDB Commit
     │                                               │
     └──────────── 可能重复下载的时间窗口 ──────────────┘
```

在第一次回填事务提交之前，其他挂载实例都可能重复执行下载、解码和回填操作。

当前的读取路径也没有在回源前再次检查 ChunkDB。

### 2.3 如果同时启动 100 个容器呢？

假设极端情况下，100 个独立挂载同时冷启动，都需要读取同一个 4 MiB Block，且没有其他缓存命中。

| 指标 | 当前架构可能发生 | 理想的跨挂载 Block 复用 |
|---|---:|---:|
| Block 读取请求 | 100 次 | 1 次 |
| 后端向 distill-fs 传输的数据 | 400 MiB | 4 MiB |
| Block 内存副本 | 100 份 | 1 份 |
| 相同 Chunk 的解码次数 | 100 次 | 可进一步优化到 1 次 |
| 相同 Chunk 的回填请求 | 100 次 | 可进一步优化到 1 次 |

这是理论极端情况，实际取决于启动时间差、下载耗时及回填速度。

### 2.4 Dragonfly 能解决这个问题吗？

**可以缓解一部分。**

这也是 PR #24 做 4 MiB 对齐的重要价值。

如果多个容器使用同一个 Dragonfly 代理，且相同 Blob 的请求能够映射到相同的下载任务和 Piece，就有机会在 Dragonfly 层复用下载。

```mermaid
flowchart TD
    A["distill-fs A"] -->|GET 4 MiB| D
    B["distill-fs B"] -->|GET 4 MiB| D
    C["distill-fs C"] -->|GET 4 MiB| D

    subgraph Dragonfly["Dragonfly Proxy"]
        D["Piece 请求"]
        D --> P["共享 Piece 缓存及在途下载"]
    end

    P -->|可能只需一次下载| R["Registry / Remote Peer"]

    style P fill:#e1f6ef,stroke:#289078
    style R fill:#e3effe,stroke:#5483bd
```

需要区分两个层面的流量。

| 层面 | 是否可能重复 |
|---|---|
| distill-fs → Dragonfly 请求 | 会 |
| Dragonfly → Registry 回源下载 | 可以复用 |
| Dragonfly → distill-fs 数据传输 | 会 |
| distill-fs 内存占用 | 会 |
| distill-fs 解压缩计算 | 会 |
| ChunkDB 回填请求 | 会 |

即使 Dragonfly 完美合并了回源下载，本机的数据传输、内存占用和 CPU 开销仍然可能重复。

### 2.5 还有一个更深层的问题

**即使 ChunkDB 已经完成回填，也有可能重复下载同一个 Block。**

假设一个物理 Block 中包含三个逻辑 Chunk。

```text
                   Block 0 · 4 MiB
    ┌────────────┬────────────┬────────────┬─────────┐
    │  Chunk A   │  Chunk B   │  Chunk C   │   ...   │
    └────────────┴────────────┴────────────┴─────────┘
```

Container A 读取 Chunk A，下载了整个 Block 0。

```mermaid
flowchart TD
    A["Container A 读取 Chunk A"] --> BA["下载 Block 0"]
    BA --> DA["解码 Chunk A"]
    DA --> DB[("ChunkDB 保存 Chunk A")]

    B["Container B 读取 Chunk B"] --> Q["查询 ChunkDB"]
    Q -->|Chunk B Miss| BB["再次下载 Block 0"]
    BB --> DBB["解码 Chunk B"]

    Q -.-> DB

    style BA fill:#fff3da,stroke:#cc9132
    style BB fill:#ffeae6,stroke:#d67769
    style DB fill:#e1f6ef,stroke:#289078
```

原因是当前实现只回填实际请求的逻辑 Chunk。

虽然 Container A 的 ReadAhead 已经拥有 Chunk B 对应的物理字节，但 Container B 无法访问它。

因此这里存在两个独立的问题。

| 问题 | 产生原因 |
|---|---|
| 相同 Chunk 并发重复下载 | 缺少跨挂载的在途请求合并 |
| 不同 Chunk 重复下载相同 Block | 缺少跨挂载的物理块缓存共享 |

### 2.6 如果进一步优化，我会怎么设计？

我倾向于引入一个节点级共享的 Block Cache，统一管理物理块缓存和正在进行的下载。

```mermaid
flowchart TD
    subgraph Containers["多个容器"]
        A["distill-fs A"]
        B["distill-fs B"]
        C["distill-fs C"]
    end

    A --> DB
    B --> DB
    C --> DB

    DB[("Shared ChunkDB")]

    A -->|Chunk Miss| S
    B -->|Chunk Miss| S
    C -->|Chunk Miss| S

    subgraph Shared["节点级共享缓存服务"]
        S["Shared Block Cache"]
        S --> L["Block LRU"]
        S --> I["In-flight Singleflight"]
        I --> M["共享物理数据"]
    end

    I -->|一次 GET| D["Dragonfly Proxy"]
    D --> R["Registry"]

    style DB fill:#e1f6ef,stroke:#289078
    style S fill:#e3effe,stroke:#5483bd
    style I fill:#e3effe,stroke:#5483bd
    style M fill:#e1f6ef,stroke:#289078
```

这里有三个可选方案。

| 方案 | 能解决的问题 | 实现复杂度 |
|---|---|---|
| 依赖 Dragonfly | 重复回源下载 | 低 |
| 跨进程 Chunk Singleflight | 相同 Chunk 的并发下载和解码 | 中 |
| 节点级共享 Block Cache | 相同物理块的并发下载和跨挂载复用 | 高 |

如果实现第三种方案，缓存键也要随之变化。

当前使用的是：

```rust
(blob_index, block_index)
```

跨挂载共享需要使用稳定的 Blob 身份，例如：

```rust
(blob_digest, block_index)
```

因为 `blob_index` 只在当前镜像的上下文中有意义，不同镜像的 `blob_index = 0` 可能对应完全不同的 Blob。

---

### 2.7 我的判断

我认为这是一个**值得单独开 Issue 跟进的架构优化点**，尤其对于 AKernel 这种可能在单节点上批量启动大量容器或 Sandbox 的场景。

它属于原有架构的限制，#24 已经改善了单挂载内部的并发复用，但跨挂载的并发复用仍然有优化空间。

我会优先验证下面三项指标：

- 100 个容器并发冷启动时，同一个 `(blob_digest, block_index)` 产生多少次 GET。
- 从第一次 ChunkDB Miss 到首次回填 Commit 的时间窗口有多长。
- Dragonfly 已经开启的情况下，重复数据传输、解压缩和内存占用分别有多大。

这些数据能够帮助判断，下一步究竟应该优先做跨进程 Chunk Singleflight，还是直接引入节点级共享 Block Cache。

### 2.8 跨挂载重复下载的实测结果

两个独立挂载同时读取同一文件的前 4 KiB，后端会收到几次请求？这次用独立的 FUSE 进程模拟同一节点上不同容器的镜像挂载。RAFS v5 和 v6 各运行 3 轮，**6 轮中每轮都出现了两次针对同一 Blob、同一范围的 GET，合计 8 MiB**。

在 distill-fs v0.1.8 上，挂载 A 和 B 共享一个空的 ChunkDB。实验暂缓 A 的第一次响应，让 B 在回填前读取同一段数据。等 X 回填后，再启动共享该库的挂载 C。X 和 Y 是同一物理块 B0 内的两个不同逻辑 chunk。

| 读取阶段 | RAFS v5 的 B0 GET 次数 | RAFS v6 的 B0 GET 次数 | 每轮 B0 响应体合计 |
|---|---:|---:|---:|
| A、B 并发读 X，各读 4 KiB | 2 | 2 | 8 MiB |
| 回填后，C 读 X 的前 4 KiB | 0 | 0 | 0 B |
| C 读同块内 Y 的前 4 KiB | 1 | 1 | 4 MiB |

所有读取均通过内容校验。表中只统计本地 HTTP 后端收到的 B0 数据请求，未计入元数据请求。实验未接入 Dragonfly，无法据此推算真实回源流量。

### 2.9 Issue 跟踪

复现步骤、运行命令和完整 Python 脚本见以下 Issue 的 **Run the reproducer** 一节。

[inclusionAI/distill-fs#27 · Avoid duplicate 4 MiB RAFS block reads across mounts during cold starts](https://github.com/inclusionAI/distill-fs/issues/27)

<!-- prettier-ignore-end -->
