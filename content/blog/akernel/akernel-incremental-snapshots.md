---
title: AKernel 增量保存沙箱时，为什么每一代检查点都能独立恢复？
description: 从一次暂停与恢复出发，看 gVisor 如何跟踪内存脏页和文件变化，合成无需逐代回放的镜像，以及 Agent DX 与 sandboxd 如何保护仍在使用的检查点。
kind: article
lang: zh-CN
publishedAt: '2026-12-31'
topics:
  - agent-infrastructure
  - linux-systems
projects:
  akernel:
    workType: architecture
    repositories: [akernel, agent-dx, sandboxd, gvisor]
    components: [lifecycle, runtime, storage, control-plane]
    related: [blog/akernel-dind-architecture]
sources:
  - label: 'AKernel PR #168 · 增量检查点的 SDK 与部署配置（评审版本）'
    url: https://github.com/inclusionAI/AKernel/pull/168
    revision: 1c9d32cc622d0101fd7dd192336f81728a94f1f2
  - label: Agent DX · 快照生命周期、引用保护与回收
    url: https://github.com/openJiuwen-ai/agent-dx/commit/abb3fdbee56ee6d60c40085b6076c62144f5c3f2
    revision: abb3fdbee56ee6d60c40085b6076c62144f5c3f2
  - label: 'sandboxd PR #134 · 检查点发布与双挂载恢复'
    url: https://github.com/inclusionAI/sandboxd/pull/134
    revision: e25994af97c99c229af71cc4460a96a36b9ad709
  - label: 'gVisor PR #24 · 脏页跟踪与独立镜像合成'
    url: https://github.com/akernel-dev/gvisor/pull/24
    revision: eecdd612721172d0198e1bbf6a4a81bd9f3af4d5
---

<style>
  [data-reading-theme='dark'] .mermaid-diagram .cluster > rect[style*='fill:'],
  [data-reading-theme='dark'] .mermaid-diagram .node:not(:has(.label[style*='color:'])) > .label-container[style*='fill:'] {
    fill-opacity: 0.14;
  }
</style>

<!-- prettier-ignore-start -->

本文围绕 [AKernel PR #168](https://github.com/inclusionAI/AKernel/pull/168)
展开，从 AI Agent 沙箱的持久化执行需求出发，逐层分析增量检查点与恢复的整体架构、
跨仓库协作机制及 gVisor 底层实现，重点探讨如何在减少重复数据保存开销的同时，
保证每一代检查点镜像都能独立恢复。

## 第 1 章 跨仓库架构、保存与恢复流程及镜像回收

这个 PR 实现的是 **AKernel 沙箱的增量 Checkpoint / Restore（增量保存与恢复）能力**，涉及 AKernel、Agent DX、sandboxd、gVisor 四个仓库。

我整理了完整的架构讲解，共 8 张 Mermaid 图，每一部分都附了对应版本的源码链接。

下面我们从使用场景开始，逐层深入到底层实现。

### 1.1 这个功能解决了什么问题？

假设一个 AI Agent 在沙箱中执行长时间任务，已经运行了 30 分钟，安装了一些软件，启动了多个进程，内存中还有大量计算结果。

现在希望暂停它，释放计算资源，稍后从原位置继续运行。

```mermaid
flowchart TB
    A["运行中的 Sandbox A"] --> B["执行 Checkpoint"]

    B --> C["进程与内核状态"]
    B --> D["内存数据"]
    B --> E["文件系统可写层"]

    C --> F[("Checkpoint 镜像")]
    D --> F
    E --> F

    F --> G["Restore"]
    G --> H["从保存时刻继续执行"]
```

AKernel 已经提供了两类主要操作。

| SDK 接口 | 作用 |
|---|---|
| `sandbox.pause()` | 保存当前状态并暂停沙箱 |
| `Sandbox.connect(id)` | 恢复原来的沙箱，保留逻辑 ID |
| `sandbox.create_snapshot()` | 创建可复用快照，源沙箱继续运行 |
| `Sandbox.create(snapshot_id)` | 从快照创建一个新沙箱 |

本次 PR 主要改变这些接口背后的保存和恢复机制，SDK 接口保持兼容。

### 1.2 为什么需要增量 Checkpoint？

假设沙箱有 16 GiB 内存，每隔一段时间保存一次，每次只有少量页面发生变化。

#### 1.2.1 传统 Full 模式

```mermaid
flowchart LR
    A["第一次保存"] --> A1[("完整镜像 G0")]
    B["第二次保存"] --> B1[("完整镜像 G1")]
    C["第三次保存"] --> C1[("完整镜像 G2")]

    A --> B --> C
```

每次保存都需要重新处理完整的运行状态，存在大量重复数据处理。

#### 1.2.2 本次引入的 Incremental 模式

```mermaid
flowchart TB
    G0["G0 完整基线"]
    D1["第一轮变化的数据"]
    D2["第二轮变化的数据"]

    G0 -->|复用未变化的数据| M1["组装新镜像"]
    D1 --> M1
    M1 --> G1["G1 完整镜像"]

    G1 -->|复用未变化的数据| M2["组装新镜像"]
    D2 --> M2
    M2 --> G2["G2 完整镜像"]

    G2 --> R["独立恢复"]
```

这里有一个非常重要的设计。

**增量发生在镜像的生成过程中，每个成功发布的镜像都具备独立恢复能力。**

举个简单的例子。

| 内存页 | Page 0 | Page 1 | Page 2 | Page 3 |
|---|---|---|---|---|
| G0 | 10 | 20 | 30 | 40 |
| 本轮修改 | — | **21** | — | — |
| G1 | 10 | **21** | 30 | 40 |
| 下一轮修改 | — | — | **31** | — |
| G2 | 10 | 21 | **31** | 40 |

恢复 G2 时，直接打开 G2 即可，无须逐代回放 G0、G1。

底层会根据文件系统能力使用克隆、范围复制或缓冲复制，因此实际节省的磁盘空间和 I/O 取决于存储实现。

### 1.3 四个仓库是怎么分工的？

这是理解整个功能最重要的一张架构图。

```mermaid
flowchart TB
    SDK["AKernel SDK"]

    subgraph ADX["Agent DX 控制与生命周期管理"]
        API["API Server"]
        CO["Coordinator"]
        NODE["adxlet"]
        EX["Execd"]
        
        API -->|Pause / Snapshot| NODE
        API -->|Resume| CO
        CO <-->|调度与状态同步| NODE
        NODE <-->|运行时协作| EX
    end

    subgraph SD["sandboxd 节点运行时管理"]
        RPC["Checkpoint / Start RPC"]
        HANDLER["runsc Handler"]
        RPC --> HANDLER
    end

    subgraph GV["gVisor"]
        RUNSC["runsc"]
        SENTRY["Sentry"]
        MM["内存与脏页跟踪"]
        FS["Filestore 可写层"]
        
        RUNSC <--> SENTRY
        SENTRY --> MM
        SENTRY --> FS
    end

    STORE[("Checkpoint Storage")]

    SDK --> API
    NODE --> RPC
    HANDLER --> RUNSC
    RUNSC <-->|保存与恢复| STORE
    CO -->|共享产物回收| STORE
```

| 仓库 | 核心职责 | 本次版本 |
|---|---|---|
| AKernel | 产品集成、SDK、部署、配置 | [#168](https://github.com/inclusionAI/AKernel/pull/168) |
| Agent DX | 生命周期、快照管理、引用保护、GC | [abb3fdb](https://github.com/openJiuwen-ai/agent-dx/commit/abb3fdbee56ee6d60c40085b6076c62144f5c3f2) |
| sandboxd | 节点运行时、存储路径、保存与恢复协调 | [#134](https://github.com/inclusionAI/sandboxd/pull/134) |
| gVisor | 脏页跟踪、增量计算、镜像组装、按需恢复 | [#24](https://github.com/akernel-dev/gvisor/pull/24) |

可以这样理解这四层。

- **AKernel** 决定整个产品如何部署和启用该能力。
- **Agent DX** 决定哪个沙箱要保存、哪个快照可以使用、什么时候可以删除。
- **sandboxd** 负责在节点上组织运行时操作，并保护保存过程中的数据。
- **gVisor** 真正理解沙箱内存、进程状态和文件系统变化，完成增量保存。

### 1.4 深入 gVisor，增量保存是怎么实现的？

gVisor 是这次功能的技术核心。

```mermaid
flowchart TB
    subgraph S["Sentry 运行期间"]
        APP["沙箱内应用"]
        MEM["MemoryFile 与内存管理"]
        FILE["可写 Filestore"]
        DIRTY["Dirty Page Tracking"]

        APP --> MEM
        APP --> FILE
        MEM --> DIRTY
    end

    subgraph CAP["Checkpoint 捕获阶段"]
        STATE["进程及内核状态"]
        DELTA["变化的内存页"]
        FROZEN["冻结的可写层数据"]
    end

    DIRTY --> DELTA
    FILE --> FROZEN
    S --> STATE

    OLD[("上一代完整镜像")]

    subgraph PUB["runsc 镜像组装"]
        COMPOSE["assembleImage"]
        SYNC["同步文件与目录"]
        RENAME["原子重命名发布"]
        COMPOSE --> SYNC --> RENAME
    end

    OLD -->|复用已有数据| COMPOSE
    STATE --> COMPOSE
    DELTA --> COMPOSE
    FROZEN --> COMPOSE

    RENAME --> NEW[("新一代完整镜像")]
    NEW -->|在线保存成功后更新| HEAD["Checkpoint Head"]
```

整个过程可以分成四步。

#### 1.4.1 跟踪变化

Sentry 通过内存写保护等机制记录哪些内存页被修改。

#### 1.4.2 捕获一致的运行状态

保存进程状态、内存变化，同时冻结文件系统可写层，保证它们对应同一个捕获时间点。

#### 1.4.3 组装完整镜像

runsc 从上一代镜像复用未变化的数据，结合本次新增和修改的数据，生成新的完整镜像。

产物大致如下。

```text
checkpoint/
├── checkpoint-dependencies.json    # 双挂载模式依赖声明
├── managed-hosts.json              # 按需生成
└── runsc/
    ├── manifest.json               # 镜像清单
    ├── checkpoint.img              # 进程及内核状态
    ├── pages_meta.img              # 内存页元数据
    ├── pages.img                   # 内存页数据
    ├── filestore-0                 # 根文件系统可写层
    └── filestore-1                 # 可选附加可写层
```

#### 1.4.4 发布并切换基线

文件同步完成后，runsc 原子发布镜像。对于继续运行的沙箱，随后提交新的增量基线。

这一步保证了保存失败时，旧基线仍有机会继续使用。

核心源码：

- [automatic.go — 增量保存主流程](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L101-L268)
- [compose.go — 内存与文件数据组装](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go)
- [checkpoint_head.go — 基线提交](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/checkpoint_head.go#L154-L201)

### 1.5 一次完整的 Pause 调用链

接下来把上面的模块串起来。

```mermaid
sequenceDiagram
    participant U as SDK
    participant A as API Server
    participant N as adxlet
    participant C as Coordinator
    participant D as sandboxd
    participant G as gVisor
    participant S as Storage

    U->>A: sandbox.pause()
    A->>N: PauseEnvironment
    N->>N: Execd 准备及分配输出目录
    N->>C: 登记保存操作和预留引用
    C-->>N: 确认

    N->>D: Checkpoint leave_running=false
    D->>G: runsc checkpoint

    G->>G: 捕获进程、内存与可写层
    G->>G: 停止源执行
    G->>S: 组装并发布完整镜像
    G-->>D: 镜像发布成功

    D->>S: 同步完整输出目录
    D-->>N: Checkpoint 成功

    N->>D: Delete 确认旧运行时退出
    D-->>N: 删除成功

    N->>N: 释放计算资源
    N->>C: 提交恢复点与 Paused 状态

    N-->>A: Pause 成功
    A-->>U: True
```

这里需要注意三个不同的成功条件。

1. **gVisor 保存成功**，运行时镜像已经生成。
2. **sandboxd 保存成功**，整个输出目录完成持久化同步。
3. **Agent DX 暂停成功**，旧执行已停止、资源已释放、恢复点已登记。

三者之间存在故障窗口，这也是上一次 Review 发现 P1 问题的原因。

### 1.6 为什么引入 JuiceFS 双挂载？

本次 PR 支持两种主要的增量存储架构。

#### 1.6.1 本地 XFS 模式

```mermaid
flowchart TB
    subgraph NODE["Worker Node"]
        A["Sandbox"]
        B["sandboxd / runsc"]
        C[("本地 XFS")]

        A --> B
        B --> C

        C --> D["运行时私有数据"]
        C --> E["Checkpoint 镜像"]
        C --> F["失败恢复工作目录"]
    end
```

适用于 Standalone 和同节点恢复，部署简单，但依赖本地持久化磁盘。

#### 1.6.2 JuiceFS 双挂载模式

```mermaid
flowchart TB
    subgraph W1["Worker A"]
        A["sandboxd / runsc"]
        AR["JuiceFS RO"]
        AW["JuiceFS RW"]
        AL[("本地私有盘")]

        A -->|按需读取| AR
        A -->|发布镜像| AW
        A -->|运行时写入| AL
    end

    subgraph W2["Worker B"]
        B["sandboxd / runsc"]
        BR["JuiceFS RO"]
        BW["JuiceFS RW"]
        BL[("本地私有盘")]

        B -->|按需读取| BR
        B -->|发布镜像| BW
        B -->|运行时写入| BL
    end

    AR --> J
    AW --> J
    BR --> J
    BW --> J

    J[("同一个 JuiceFS 文件系统")]

    CO["Coordinator"] -->|RW 回收管理| J

    J --> PG[("PostgreSQL 元数据")]
    J --> CEPH[("Ceph RGW 数据块")]
```

两个挂载分别承担不同职责。

| 存储 | 用途 |
|---|---|
| JuiceFS RO | 恢复、缺页加载、不可变镜像读取与验证 |
| JuiceFS RW | 增量数据组装、范围复制、新镜像发布 |
| 本地磁盘 | 沙箱运行时写入、私有可写层、失败恢复材料 |

为什么需要两个独立客户端？

因为恢复时可能长期持有旧镜像并进行随机读取。真正的只读 JuiceFS 客户端能够避免读操作触发后台整理、上传等写入行为。

与此同时，RW 客户端可以在同一个文件系统内完成数据范围复制和新镜像发布。

**两个挂载访问的是同一份数据。**

### 1.7 Restore 为什么可以更快？

这次还引入了按需恢复机制。

```mermaid
flowchart TB
    CP[("完整 Checkpoint")]

    CP --> STATE["恢复进程与内核状态"]
    CP --> META["加载内存页元数据"]

    STATE --> RUN["沙箱恢复运行"]
    META --> RUN

    RUN --> ACCESS{"应用访问内存"}

    ACCESS -->|页面已加载| HIT["直接使用"]
    ACCESS -->|页面尚未加载| FAULT["触发缺页处理"]

    FAULT --> READ["从不可变镜像读取对应数据"]
    READ --> HIT

    HIT --> WRITE{"是否写入"}
    WRITE -->|读| SHARE["继续使用只读数据"]
    WRITE -->|写| COW["写时复制到私有内存"]
```

本次部署配置中有几个关键参数。

```toml
checkpoint_mode = "incremental"
background_restore = true
lazy_demand_only = true
restore_map_unit = 65536
```

以及：

```bash
--restore-parent-pages=immutable
```

运行时可以先恢复进程和地址空间，再根据实际访问情况加载数据。

这个设计对于大型沙箱、模型服务、多实例从同一个快照启动等场景尤其有价值。实际启动收益取决于工作集大小、存储延迟和缓存命中率。

### 1.8 为什么有了完整镜像，还需要复杂的引用管理？

这是我认为整个 PR 中最容易被误解的部分。

假设沙箱 B 从 G0 恢复，之后连续创建 G1、G2 两个在线快照。

运行时需要管理两个概念。

- **Origin**，最初恢复时的镜像，仍可能承担后续缺页读取。
- **Head**，最近一次成功提交的增量基线，用于下一次保存。

可以依次切换下面四个阶段，观察引用如何变化。

#### 1.8.1 沙箱 B 还在使用哪一代？

**1　恢复 G0**

```mermaid
flowchart TB
    B["沙箱 B · 从 G0 恢复"]
    B --> O["按需读取 · Origin"]
    B --> H["保存基线 · Head"]
    O --> X["G0 · 持有"]
    H --> X
```

刚恢复时，按需读取和下次保存都使用 G0。

**2　保存 G1**

```mermaid
flowchart TB
    B["沙箱 B · 已保存 G1"]
    B --> O["按需读取 · Origin"]
    B --> H["保存基线 · Head"]
    O --> X["G0 · 持有"]
    H --> Y["G1 · 持有"]
```

G1 成为新基线。B 仍会从 G0 读取尚未加载的页。

**3　保存 G2**

```mermaid
flowchart TB
    B["沙箱 B · 已保存 G2"]
    B --> O["按需读取 · Origin"]
    B --> H["保存基线 · Head"]
    O --> X["G0 · 持有"]
    H -.-> Z["G1 · 已释放"]
    H --> Y["G2 · 持有"]
```

B 释放了对 G1 的引用。其他沙箱或快照目录仍可能需要它。

**4　暂停到 G3**

```mermaid
flowchart TB
    B["沙箱 B · 已暂停"]
    B --> O["旧执行已停止"]
    B --> H["暂停恢复点"]
    O -.-> Z["G0、G2 · 已释放"]
    H --> Y["G3 · 持有"]
```

旧执行确认停止后，B 解除对 G0、G2 的执行引用，用 G3 恢复。

因此，**镜像能够独立恢复，并不意味着运行中的实例已经解除对旧镜像的依赖。**

这也是 Agent DX 必须参与垃圾回收的原因。

```mermaid
flowchart TB
    A["gVisor 确认运行时依赖"]
    B["sandboxd 生成依赖声明"]
    C["checkpoint-dependencies.json"]
    D["adxlet 校验并更新执行引用"]
    E["Coordinator 检查全部引用"]

    A --> B --> C --> D --> E

    E --> F{"仍存在引用？"}
    F -->|是| G["继续保留数据"]
    F -->|否| H["锁定删除并复核"]
    H --> I["回收共享镜像"]
```

核心源码：

- [sandboxd 依赖声明生成](https://github.com/inclusionAI/sandboxd/blob/e25994af97c99c229af71cc4460a96a36b9ad709/pkg/runtime/runsc/checkpoint_image.go#L138-L185)
- [Agent DX 引用校验](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/adxlet/src/controller/capture_inputs.rs)
- [Coordinator 物理回收](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/coordinator/src/rpc/artifacts.rs)

### 1.9 回到上次 Review 的 P1 问题

理解完整架构后，就很容易理解为什么发布失败后的恢复如此重要。

```mermaid
flowchart TB
    A["执行 Pause"] --> B["捕获成功"]
    B --> C["源执行已经停止"]
    C --> D{"镜像发布是否成功"}

    D -->|成功| E["正常进入 Paused"]
    D -->|磁盘满等异常| F["保留私有恢复材料"]

    F --> G{"存储模式"}

    G -->|双挂载| H["RETRY_RESERVED"]
    H --> I["原目录重试发布"]

    G -->|本地单视图| J["PUBLISH_PENDING"]
    J --> K["当前 adxlet 进入失败清理"]
    K --> L["sandboxd 拒绝删除待发布数据"]
    L --> M["Failed 且资源可能持续占用"]

    J -.-> N["确认可恢复后使用空目录继续发布"]
    N -.-> E

    style M fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style E fill:#dcfce7,stroke:#16a34a,color:#166534
    style N fill:#fef3c7,stroke:#d97706,color:#92400e
```

虚线表示建议补齐的恢复路径。底层已经具备继续发布的能力，上层需要识别可安全重试的明确状态，并正确完成生命周期协调。

---

### 1.10 总结

整个 PR 可以归纳为四个核心技术点。

| 技术 | 解决的问题 |
|---|---|
| Incremental Checkpoint | 减少重复处理未变化的数据 |
| Self-contained Image | 避免恢复时依赖多代增量链 |
| Lazy Restore + COW | 降低恢复时需要立即加载的数据量 |
| Execution Retention + GC | 保护正在使用的镜像，安全回收旧数据 |

从架构上看，这个功能最终希望实现的是：

**让 Sandbox 能够像一个可持久化的执行环境一样，被暂停、恢复、复制和跨节点重新调度，同时尽量降低保存与恢复成本。**

其中，gVisor 决定增量保存与恢复的性能潜力，sandboxd 和 Agent DX 共同决定整个功能在异常情况下的可靠性。

### 1.11 附图　AKernel #168 · runsc 增量检查点

#### 1.11.1 恢复原沙箱和从快照新建有什么区别？

假设沙箱 A 正在跑一段 Python 计算。内存里有进度，根文件系统的可写层里有中间结果。要让计算稍后继续，需要在同一个时间点保存这两部分状态。

```mermaid
flowchart TB
    A["沙箱 A 正在运行"] -->|s.pause| P["保存检查点并停止执行"]
    A -->|s.create_snapshot| S["保存可复用快照 G0"]
    P --> L["A 处于 Paused"]
    L -->|Sandbox.connect| R["恢复 A，逻辑 ID 不变"]
    S --> K["A 继续运行"]
    S -->|Sandbox.create| B["从 G0 创建 B，获得新 ID"]
```

**暂停路径**　`s.pause()` 保存跟随 A 的匿名恢复点。`Sandbox.connect(sandbox_id)` 会在 A 已暂停时恢复它，底层分配新的运行时 ID。已经运行的 A 则直接连接。

**快照路径**　`snap = s.create_snapshot()` 生成可复用快照，源执行继续运行。`Sandbox.create(snap.snapshot_id)` 从保存时刻创建 B。后面用 B 演示连续保存。

**边界**　检查点涵盖沙箱内进程和受运行时管理的文件状态。外部数据库、宿主目录内容、客户端连接和宿主侧 Agent 会话需要应用自行处理。工作负载通过 Execd 发起的 `POST /checkpoint` 还可生成用于 `reload()` 的匿名恢复点。

[PR #168](https://github.com/inclusionAI/AKernel/pull/168) · [SDK 的 Pause 与 Connect](https://github.com/inclusionAI/AKernel/blob/1c9d32cc622d0101fd7dd192336f81728a94f1f2/sdk/python/README.md#L729-L768) · [可复用快照](https://github.com/inclusionAI/AKernel/blob/1c9d32cc622d0101fd7dd192336f81728a94f1f2/sdk/python/README.md#L871-L887) · [本地恢复点](https://github.com/inclusionAI/AKernel/blob/1c9d32cc622d0101fd7dd192336f81728a94f1f2/sdk/python/README.md#L1127-L1148)

#### 1.11.2 从一次 SDK 调用找到负责的仓库

**Agent DX 决定保存谁、何时可恢复、何时能删除。sandboxd 管理节点上的运行时。gVisor 负责具体保存哪些字节。** AKernel 把匹配的版本和存储策略部署到节点。

```mermaid
flowchart TB
    U["AKernel Python SDK"] --> API["Agent DX · API Server"]
    API -->|暂停或创建快照| N["adxlet · 节点生命周期"]
    API -->|EnsureRunning| C["Coordinator · 调度与引用管理"]
    C <-->|调度与状态同步| N
    N <-->|准备与就绪确认| E["Execd · 沙箱内协作"]
    N -->|Checkpoint 或 Start| D["sandboxd · 目录与运行时管理"]
    D --> G["gVisor · runsc 与 Sentry"]
    G -->|组装和读取| F[("检查点存储")]
    C -->|回收无引用的共享文件| F
```

**控制请求**　API Server 找到当前归属节点后，向 adxlet 发送 Pause 或 Snapshot。恢复已暂停的沙箱时，API Server 先请求 Coordinator 确保该环境运行。图中省略鉴权、代理和重试。

**大文件**　内存页和可写层由节点上的运行时直接读写存储。Coordinator 保存环境、快照和引用信息，负责共享存储的回收。Execd 协调保存前的准备和恢复后的就绪状态。

**对应版本**　AKernel `1c9d32c`，Agent DX `abb3fdb`，sandboxd `e25994a`，gVisor `eecdd61`（akernel.14）。默认仍为 `full`，以下各图讲解显式开启的 `incremental`。

[AKernel 版本清单](https://github.com/inclusionAI/AKernel/blob/1c9d32cc622d0101fd7dd192336f81728a94f1f2/builder/qualification-sources.json#L10-L46) · [API 分发](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/gateway/apiserver/src/operations.rs#L414-L474) · [恢复入口](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/gateway/apiserver/src/operations.rs#L79-L114) · [Execd 协作](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/adxlet/src/checkpoint.rs#L115-L196)

#### 1.11.3 只变了一个内存页，为什么能单独恢复 G1？

假设首次保存已得到完整的 G0。为了方便说明，给四个内存页分别标记 10、20、30、40。B 从 G0 启动后，只把第二页的值改成 21，同时修改了一个文件。

```mermaid
flowchart TB
    H["G0 · 10 20 30 40"] -->|复用第 1、3、4 页| M["新内存镜像 · 10 21 30 40"]
    D["第 2 页变为 21"] -->|写入第 2 页| M
    M -->|pages.img| G["G1 · 独立可恢复的一代"]
    F["合并可写层的新旧数据范围"] -->|filestore-0| G
    S["本轮进程状态与页元数据"] --> G
    G -->|只打开 G1| R["恢复到 G1 的计算状态"]
```

**增量发生在生成过程中**　Sentry 是 gVisor 中管理沙箱进程和内存的内核。它跟踪被写过的页。runsc 在同一次捕获中保存进程状态并冻结受管可写层，再按逻辑偏移组装新一代。

**每个已发布的镜像都可独立恢复**　`runsc/` 内有 `manifest.json`、`checkpoint.img`、`pages_meta.img`、`pages.img` 和按实际挂载生成的 `filestore-N`。恢复 G1 无须按顺序回放 G0 和差异文件，仍需兼容的运行时与基础镜像。

**成本取决于存储**　文件系统支持时可用克隆或范围复制，否则可能回退到缓冲复制。只改一页并不保证物理 I/O 只有一页。图中的四页是教学示例。

[gVisor 存储约定](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/tools/incremental-memory-test/README.md#L29-L55) · [内存页组装](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L129-L191) · [可写层组装](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L393-L445) · [镜像成员](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L359-L408)

#### 1.11.4 一次保存，哪一步才算成功？

以双挂载环境里 B 的一次在线快照为例。下面的顺序区分了运行时发布、节点落盘确认和用户可见的快照登记。这三步各自都可能失败。

```mermaid
sequenceDiagram
    participant A as adxlet
    participant C as Coordinator
    participant D as sandboxd
    participant G as runsc 与 Sentry
    A->>C: 登记输出目录预留
    C-->>A: 确认登记
    A->>A: 与 Execd 协调准备
    A->>D: Checkpoint，leave_running=true
    D->>G: 准备输入和输出
    G->>G: 捕获后继续运行
    G->>G: 组装、同步、重命名
    G->>G: 同步父目录，提交新基线
    G-->>D: 运行时镜像已发布
    D->>D: 写依赖声明，同步目录
    D-->>A: Checkpoint 成功
    A->>A: 确认继续运行并封存
    A->>C: 更新引用并发布快照
```

**在线保存**　adxlet 通过 `x-checkpoint-retention: execution-v2` 告知 sandboxd，自己会保护执行所需的输入。运行时完成持久化发布后，才把新一代设为下轮基线。应用在捕获后继续运行，即便发布还在进行，这段时间的新写入也会记入下一轮。目录出现时，外层的持久化与登记流程可能仍在进行。

**切换到 Pause**　adxlet 使用 `leave_running=false`。捕获成功后源执行停止，节点保留继续发布所需的材料。Checkpoint 成功后，adxlet 再用 Delete 确认旧运行时已退出，释放资源，发布匿名恢复点并提交 Paused。

[在线快照入口](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/adxlet/src/controller/snapshots.rs#L158-L216) · [runsc 发布顺序](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L240-L268) · [外层同步](https://github.com/inclusionAI/sandboxd/blob/e25994af97c99c229af71cc4460a96a36b9ad709/internal/server/checkpoint.go#L244-L294) · [Pause 停机确认](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/adxlet/src/controller/lifecycle.rs#L787-L887)

#### 1.11.5 同一份检查点，为什么要挂两次 JuiceFS？

单机模式把检查点放在持久化本地 XFS 上。要让另一台 Worker 也能打开它，可以让各节点用两个独立的 JuiceFS 客户端访问同一个卷、同一个前缀。

```mermaid
flowchart TB
    B["Worker · sandboxd 与 runsc"]
    B -->|按需读取与验证| RO["只读客户端 RO"]
    B -->|私有写入与重试| L[("本地磁盘")]
    B -->|发布与范围复制| RW["读写客户端 RW"]
    RO --> J[("同一 JuiceFS 卷与前缀")]
    RW --> J
    C["Coordinator · 仅挂 RW"] -->|初始化与回收| J
    J --- M["PostgreSQL · 元数据"]
    J --- O["Ceph RGW · 数据块"]
```

**只读视图**　sandboxd 在恢复时把路径映射到 RO，运行时可持续按需读旧页，也可通过 RO 验证新生成的 filestore。读客户端本身以只读方式挂载，避免读操作触发后台整理和上传。只给同一个可写客户端增加只读绑定无法提供这一行为。

**读写视图**　运行时向新目录发布，还能用 RW 挂载上经校验的同一份源文件执行范围复制。两边用 `store-id` 和 `store-scope` 核对存储身份。写客户端必须关闭 writeback，节点还检查两个挂载与私有盘的设备身份。

**部署选择**　增量模式使用 Systrap 和原生 filestore。Standalone 与本地 Worker 使用持久化 XFS，跨节点使用 bind 启动方式和双挂载 JuiceFS。图中底部是托管 JuiceFS 示例。直接使用 S3 检查点后端、runsc GPU 或 KVM 时选择 `full`。

[AKernel 存储部署](https://github.com/inclusionAI/AKernel/blob/1c9d32cc622d0101fd7dd192336f81728a94f1f2/deploy/shared-storage/README.md#L73-L133) · [挂载预检](https://github.com/inclusionAI/AKernel/blob/1c9d32cc622d0101fd7dd192336f81728a94f1f2/deploy/akernel/charts/core/scripts/prepare_checkpoint_storage.py#L116-L165) · [sandboxd 复制源](https://github.com/inclusionAI/sandboxd/blob/e25994af97c99c229af71cc4460a96a36b9ad709/pkg/runtime/runsc/checkpoint_publish.go#L30-L103) · [gVisor 只读验证](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/tools/incremental-memory-test/README.md#L188-L196)

#### 1.11.6 为什么恢复后可以先运行，再读取剩余内存？

现在回到 A 的暂停路径。客户端连接已经暂停的 A，Coordinator 协调恢复。adxlet 会为这次执行分配新的运行时 ID，沙箱的逻辑 ID 保持不变。

```mermaid
sequenceDiagram
    participant A as adxlet
    participant D as sandboxd
    participant G as gVisor
    participant S as 存储
    A->>A: 验证兼容性，保护输入
    A->>D: Start 携带恢复点
    D->>S: 从 RO 打开镜像文件
    S-->>D: 文件描述符
    D->>G: Restore 传递描述符
    G->>G: 恢复进程和地址映射
    G-->>D: 执行已恢复
    D-->>A: Start 返回
    A->>A: 检查就绪，激活路由
    A->>A: 提交 Running
    G->>S: 缺页时读原始输入
    G->>G: 写时复制
```

**恢复时**　sandboxd 先根据清单打开同一代的状态、内存页和 filestore 文件，再将文件描述符交给运行时。图中选用双挂载。单机模式在本地打开对应文件。

**运行时**　可信的不可变输入允许只读映射，写入时生成私有副本。按需读取在恢复过程中就可能发生，也可能持续到用户已经能发命令之后。就绪检查通过时，仍有部分内存页留在存储上。

**直接后果**　恢复后新产生的文件修改归本地可写层所有。共享镜像必须保持不可变，仍被使用的输入需要保护。后面区分两个经常被混淆的引用。

[恢复协调](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/adxlet/src/controller/lifecycle.rs#L910-L986) · [Start 请求](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/adxlet/src/sandboxd.rs#L555-L590) · [打开镜像与传递描述符](https://github.com/inclusionAI/sandboxd/blob/e25994af97c99c229af71cc4460a96a36b9ad709/pkg/runtime/runsc/client.go#L622-L665) · [按需加载](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/tools/incremental-memory-test/README.md#L149-L163)

#### 1.11.7 B 已保存 G2，为什么 G0 比 G1 更晚释放？

设 B 从 G0 恢复，先后成功创建在线快照 G1 和 G2。B 的**恢复来源 Origin** 仍为 G0，缺页时可能继续读取它。**当前基线 Head** 已推进到 G2，下次保存可复用其中的数据。

```mermaid
flowchart TB
    B["B 从 G0 恢复，现已提交 G2"]
    B -->|Origin · 按需读取| O["G0 · 仍需保护"]
    B -->|Head · 下次保存的基线| H["G2 · 仍需保护"]
    B -.->|明确释放旧基线| P["G1 · B 已不再使用"]
    P --> Q{"G1 还有其他引用吗？"}
    Q -->|有| Y["继续保留"]
    Q -->|没有| N["Coordinator 锁定后复核"]
    N -->|复核通过| X["回收 G1 的共享文件"]
```

**每次发布后**　sandboxd 在 `checkpoint-dependencies.json` 中声明本次执行持有和释放的代。G0、G1、G2 是讲解用的代号。实际的共享引用由存储别名、命名空间和产物 UUID 标识。

**连续两次保存**　G1 发布时，B 仍持有 G0 和 G1。G2 发布后，声明保留 G0、G2，释放 G1。adxlet 核验执行身份、目录、已有引用和封存结果，随后更新引用。声明中没有提到的旧引用不能推定为已释放。

**谁决定物理删除**　如果快照目录仍引用 G1，或还有沙箱从它恢复，Coordinator 会保留它。即使快照名已撤销，仍要等最后一个引用释放。B 以后成功暂停到 G3 并确认旧执行停止时，它对 G0、G2 的执行引用才可一并解除。

[运行时基线切换](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/checkpoint_head.go#L154-L201) · [sandboxd 依赖声明](https://github.com/inclusionAI/sandboxd/blob/e25994af97c99c229af71cc4460a96a36b9ad709/pkg/runtime/runsc/checkpoint_image.go#L138-L185) · [ADX 校验与释放](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/adxlet/src/controller/capture_inputs.rs#L93-L146) · [Coordinator 回收](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/coordinator/src/rpc/artifacts.rs#L68-L112)

#### 1.11.8 暂停到一半磁盘满了，能否接着发布？

要先区分捕获和发布。这里讨论运行时已捕获数据、源执行已经退出，随后发布失败的情况。此时可能只剩私有恢复材料，贸然删除会破坏后续恢复的机会。

```mermaid
flowchart TB
    F["Pause 未收到发布成功确认"] --> Q{"收到哪类结果？"}
    Q -->|双挂载| D["明确允许原路径重试"]
    Q -->|单视图| L["待发布或查询异常"]
    Q -->|丢失响应| U["结果未知"]
    D --> R["原 ID、原预留目录重试"]
    L --> V{"确认可继续发布？"}
    V -->|是，运行时支持| T["原实例，空输出目录"]
    V -->|否| K["保留现场并核对状态"]
    U --> K
    L -.->|本版 adxlet| E["尝试清理，可能受阻"]
```

**双挂载**　收到 `CHECKPOINT_RETRY_RESERVED` 时，重试原目录可以补齐发布或目录同步。原调用有截止时间。若最后仍未成功，必须保留现场，等可确认的状态再决定后续操作。

**本地单视图**　确认可重试时，保留原实例的运行时状态，改用空目录。gVisor 可以利用私有材料继续组装。`CHECKPOINT_PUBLISH_PENDING` 也可能来自状态查询失败，单靠匹配字符串不足以确认重试安全。

**评审发现的 P1**　固定版 adxlet 只对双挂载的明确重试信号自动重发。模拟本地待发布和删除保护后，复现了实例停在 `Failed`、仍占用资源、再次暂停返回 `pause outcome unconfirmed`。这是组件级复现，真实磁盘写满和跨节点故障演练仍待验证。

[停止恢复材料](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L198-L226) · [sandboxd 错误区分](https://github.com/inclusionAI/sandboxd/blob/e25994af97c99c229af71cc4460a96a36b9ad709/internal/server/checkpoint.go#L209-L220) · [单视图重试约定](https://github.com/inclusionAI/sandboxd/blob/e25994af97c99c229af71cc4460a96a36b9ad709/doc/checkpoint-restore.md#L135-L139) · [adxlet 重试条件](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/adxlet/src/sandboxd.rs#L2370-L2393) · [失败清理](https://github.com/openJiuwen-ai/agent-dx/blob/abb3fdbee56ee6d60c40085b6076c62144f5c3f2/platform/adxlet/src/controller/lifecycle.rs#L768-L785)

## 第 2 章 gVisor 脏页跟踪、filestore 增量合成与独立恢复

这次我们再往下深入一层，进入 **gVisor 的 Sentry 内核、内存管理器、tmpfs 和 runsc 镜像合成代码**，看看增量检查点究竟是怎么实现的。

我基于 [AKernel PR #168](https://github.com/inclusionAI/AKernel/pull/168) 固定的 [gVisor 源码版本](https://github.com/inclusionAI/AKernel/blob/1c9d32cc622d0101fd7dd192336f81728a94f1f2/builder/qualification-sources.json#L23-L27) 进行分析，版本为 `release-20261012.0-akernel.14`，对应 commit `eecdd6127211`。

另外整理了一份独立的源码导读，共 9 张 Mermaid 图，包含 46 个源码定位链接。

---

### 2.1 先理解整体设计

整个实现最核心的设计思想可以概括为一句话。

> **运行时跟踪变化，保存时增量捕获，发布时合成完整镜像，恢复时直接读取当前代。**

先假设一个沙箱连续生成了三代镜像。

- G0 是第一次完整保存。
- G1 是运行一段时间后的增量保存。
- G2 是继续运行后的第二次增量保存。

```mermaid
flowchart TB
    subgraph Runtime["gVisor Sentry 运行时"]
        APP["用户进程"]
        MM["MemoryManager"]
        FS["tmpfs 文件系统"]
        DT["DirtyTracker<br/>记录内存脏页"]
        LF["lazyFilestore<br/>记录本地接管范围"]

        APP --> MM
        APP --> FS
        MM --> DT
        FS --> LF
    end

    subgraph Capture["暂停期间的捕获"]
        RAM["新增和修改的内存页"]
        ROOT["冻结的本地文件层"]
        STATE["完整内核状态和页元数据"]
    end

    DT --> RAM
    LF --> ROOT
    APP --> STATE

    subgraph Host["宿主机 runsc"]
        CP["imageCopier<br/>合成镜像"]
    end

    G0["G0 完整镜像"] --> CP
    RAM --> CP
    ROOT --> CP
    STATE --> CP

    CP --> G1["G1 完整镜像"]
    G1 --> RESTORE["独立恢复新沙箱"]

    style DT fill:#fff1d6,stroke:#ca8820
    style LF fill:#fff1d6,stroke:#ca8820
    style CP fill:#dceaff,stroke:#3976bd
    style G1 fill:#d6f5e4,stroke:#269462
```

这里要先区分三种状态。

| 状态 | 主要负责模块 | 保存策略 |
|---|---|---|
| 进程、线程、文件描述符、内核对象 | Sentry Kernel | 每代重新序列化 |
| 用户进程内存 | MemoryManager、pgalloc | 跟踪脏页，继承未变化页 |
| 可写文件系统数据 | tmpfs、lazyFilestore | 冻结本地层，按范围判等和复用 |

内存和文件系统各有一套增量机制，最终由宿主侧的 `imageCopier` 汇合。

主要源码入口有 [kernel.go](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/kernel/kernel.go#L896-L947)、[automatic.go](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L238-L268) 和 [compose.go](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L129-L187)。

---

### 2.2 内存脏页是怎么跟踪的？

#### 2.2.1 先理解 gVisor 的内存管理模型

gVisor 使用用户态内核 Sentry 管理沙箱进程的虚拟地址空间。

用户进程使用的匿名内存，最终由 Sentry 管理的 `MemoryFile` 提供底层存储。

```mermaid
flowchart TB
    subgraph Guest["沙箱进程虚拟地址空间"]
        V0["虚拟页 V0"]
        V1["虚拟页 V1"]
        V2["虚拟页 V2"]
        V3["虚拟页 V3"]
    end

    subgraph Sentry["Sentry 内存管理"]
        VMA["VMA<br/>虚拟地址范围和权限"]
        PMA["PMA<br/>关联实际后端及偏移"]
        MM["MemoryManager"]
    end

    subgraph MF["主 MemoryFile"]
        P0["P0<br/>offset 0"]
        P1["P1<br/>offset 4096"]
        P2["P2<br/>offset 8192"]
        P3["P3<br/>offset 12288"]
    end

    V0 --> VMA
    V1 --> VMA
    V2 --> VMA
    V3 --> VMA

    VMA --> PMA
    MM --> PMA

    PMA --> P0
    PMA --> P1
    PMA --> P2
    PMA --> P3

    MF --> DT["DirtyTracker<br/>记录后端页偏移"]

    style P1 fill:#ffdfb8,stroke:#c67b20
    style DT fill:#d6f5e4,stroke:#269462
```

其中有几个关键概念。

| 概念 | 含义 |
|---|---|
| VMA | 描述虚拟地址范围、权限及映射关系 |
| PMA | 描述已经建立的实际后端映射 |
| MemoryFile | Sentry 管理的底层内存存储 |
| DirtyTracker | 跟踪哪些 MemoryFile 页面可能发生变化 |

**DirtyTracker 的记录单位是 MemoryFile 中页对齐的字节偏移。**

这样即使多个虚拟地址映射到了同一个后端页，也可以用同一条记录表示。

对应源码 [dirty_track.go#L40-L84](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L40-L84)。

核心数据结构摘录如下，省略部分字段。

```go
type DirtyTracker struct {
    armed      atomicbitops.Bool
    enabled    atomicbitops.Bool

    generation string
    layout     []dirtyPageRun
    zeroLayout []dirtyPageRun

    mu         sync.Mutex
    pages      map[uint64]struct{}
    retained   map[uint64]struct{}
    pending    *pendingMemoryDelta
}
```

几个字段后面会反复用到。

- `pages` 记录相对已提交基线发生变化的页面。
- `retained` 记录需要跨代保守重存的页面。
- `layout` 记录上一代匿名内存页与镜像页流之间的映射。
- `zeroLayout` 记录隐式零页范围。
- `pending` 保存正在发布的新一代跟踪状态。

#### 2.2.2 如何知道进程写了某一页？

这个版本在 Systrap 平台上实现了**软件写保护和写缺页跟踪**。

核心流程是先撤销已有的可写映射，等用户进程再次访问时，根据读写类型决定是否记录脏页。

```mermaid
sequenceDiagram
    participant APP as 用户进程
    participant MM as MemoryManager
    participant AS as AddressSpace
    participant DT as DirtyTracker

    Note over APP,DT: G0 保存完成，进程仍处于暂停状态

    MM->>AS: Unmap 可写内存映射
    Note over AS: 保留底层内存内容

    Note over APP,DT: 进程恢复运行

    APP->>AS: 读取 P1
    AS->>MM: Read Fault
    MM->>AS: 建立只读映射
    AS-->>APP: 返回数据

    APP->>AS: 第一次写入 P1
    AS->>MM: Write Fault
    MM->>DT: MarkDirty(P1)
    MM->>AS: 建立 P1 可写映射
    AS-->>APP: 继续执行写指令

    APP->>AS: 再次写入 P1
    AS-->>APP: 通常直接完成
```

##### 2.2.2.1 撤销已有可写映射

源码 [mm/save_restore.go#L101-L131](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/mm/save_restore.go#L101-L131)。

```go
func (mm *MemoryManager) WriteProtectForDirtyTracking() error {
    // ...

    for seg := mm.pmas.FirstSegment(); seg.Ok(); seg = seg.NextSegment() {
        p := seg.ValuePtr()

        if !p.effectivePerms.Write || p.file != mm.mf {
            continue
        }

        // 合并相邻的映射范围
        // ...

        mm.as.Unmap(
            pending.Start,
            uint64(pending.Length()),
        )
    }

    // ...
}
```

这里的关键操作是 `Unmap`。

它撤销沙箱进程地址空间中的映射，底层 MemoryFile 中的数据继续保留。

因此，下一次访问会重新经过 gVisor 的缺页处理路径。

源码还会合并相邻的 PMA 区间，减少 Systrap 下需要执行的系统调用次数。

##### 2.2.2.2 读缺页保持只读，写缺页记录脏页

这是整个内存增量机制最值得仔细看的几行代码。

源码 [mm/address_space.go#L107-L121](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/mm/address_space.go#L107-L121)。

```go
if perms.Write &&
    pma.file == mm.mf &&
    mm.mf.DirtyWriteProtectionActive() {

    perms.Write = access.Write

    if perms.Write {
        pmaMapAR = pmaAR.Intersect(ar)

        mm.mf.MarkDirty(
            pseg.fileRangeOf(pmaMapAR),
        )
    }
}
```

这里有两个非常重要的细节。

**第一个细节是 `perms.Write = access.Write`。**

即使 VMA 本身允许读写，只要当前访问是读取，也只建立只读映射。这样后续第一次写入仍然会触发缺页处理。

**第二个细节是 `pmaAR.Intersect(ar)`。**

即使当前 PMA 覆盖了很大的地址范围，也只对实际请求的范围开放写权限。

否则写入一个页面时，可能顺便让相邻的几十个页面都获得写权限，导致后续写入绕过脏页跟踪。

普通的缺页处理会把请求范围限制到一个 `hostarch.PageSize`，具体见 [mm/syscalls.go#L39-L74](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/mm/syscalls.go#L39-L74)。

##### 2.2.2.3 写入 DirtyTracker

源码 [pgalloc/dirty_track.go#L91-L109](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L91-L109)。

```go
for off := start; off < end; off += hostarch.PageSize {
    d.pages[off] = struct{}{}

    if d.pending != nil {
        d.pending.pages[off] = struct{}{}
    }
}
```

假设页面大小是 4 KiB。

进程修改 P1 后，脏页集合就包含偏移 `4096`。

```text
MemoryFile

Offset       0       4096     8192    12288
          ┌────────┬────────┬────────┬────────┐
内容       │   A    │   B1   │   C    │   D    │
          └────────┴────────┴────────┴────────┘
                       ↑
                     Dirty

DirtyTracker.pages = {4096}
```

可以看到，实现使用的是 Go 的集合结构。即便用户把一个字节修改之后又改回原值，这个页面仍然可能被重新保存。

#### 2.2.3 仅仅通过写缺页跟踪够吗？

还需要覆盖其他可能改变内存内容的路径。

例如用户进程执行 `read(fd, buf, size)`，Sentry 可能直接通过已有内部映射把数据写入用户缓冲区。

这种写入未必触发刚才的用户态写缺页。

因此源码还补充了多条路径。

```mermaid
flowchart LR
    A["用户进程写指令"] --> B["写缺页处理"]
    C["内核向用户缓冲区写入"] --> D["markIOWriteLocked"]
    E["页面释放和重新分配"] --> F["Reallocated / MarkDirty"]
    G["导出可写映射或固定页"] --> H["MarkUntrackedWritable"]

    B --> T["DirtyTracker"]
    D --> T
    F --> T
    H --> T

    T --> P["pages<br/>本轮修改"]
    T --> R["retained<br/>跨代保守重存"]

    style T fill:#d6f5e4,stroke:#269462
    style R fill:#fff1d6,stroke:#ca8820
```

| 写入来源 | 处理策略 | 源码 |
|---|---|---|
| 用户进程直接写内存 | 写缺页时记录 | [address_space.go](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/mm/address_space.go#L107-L121) |
| 内核内部映射写入 | 显式调用记脏逻辑 | [io.go](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/mm/io.go#L607-L618) |
| 内存清零、回收 | 使旧内容失效 | [pgalloc.go](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/pgalloc.go#L1159-L1166) |
| 无法持续监控的可写映射 | 加入 `retained`，跨代重存 | [dirty_track.go](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L134-L156) |

此外，当前实现仅将符合条件的 `usage.Anonymous` 内存纳入可继承布局。平台、设备和内核缓冲区采取保守重存策略。

配置层也明确限制增量模式使用 Systrap，并拒绝可能存在未跟踪 DMA 写入的 NVProxy、TPUProxy 和 RDMAProxy。

见 [save_restore.go#L870-L890](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/save_restore.go#L870-L890) 和 [config.go#L631-L645](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/config/config.go#L631-L645)。

---

### 2.3 有了脏页，如何生成增量内存镜像？

知道哪些页被写过之后，还需要解决一个问题。

**怎样让没有变化的页面跳过捕获，同时又能在最终镜像中完整出现？**

#### 2.3.1 MemoryDelta 描述哪些内容可以继承

源码 [dirty_track.go#L40-L50](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L40-L50)。

```go
type MemoryDelta struct {
    Generation   string
    Parent       string
    LogicalBytes uint64
    Inherited    []ColdPassthroughRange

    layout       []dirtyPageRun
    zeroLayout   []dirtyPageRun
}
```

这里的设计非常巧妙。

它会记录哪些范围可以直接继承父代，并将其余需要捕获的页面连续写入临时页文件。

继续使用刚才的四页示例。

```mermaid
flowchart TB
    subgraph Old["G0 完整 pages.img"]
        A["P0 · A"]
        B["P1 · B"]
        C["P2 · C"]
        D["P3 · D"]
    end

    subgraph Current["当前运行内存"]
        A1["P0 · A"]
        B1["P1 · B1"]
        C1["P2 · C"]
        D1["P3 · D"]
    end

    A --> A1
    B -->|发生写入| B1
    C --> C1
    D --> D1

    A1 --> R["继承区间"]
    C1 --> R
    D1 --> R
    B1 --> W["捕获新页面"]

    R --> META["memory-delta.json"]
    W --> PACK["临时 pages.img<br/>仅 4 KiB"]

    style B1 fill:#ffdfb8,stroke:#c67b20
    style PACK fill:#ffdfb8,stroke:#c67b20
    style META fill:#dbeafe,stroke:#3976bd
```

假设页面布局没有变化，生成的 `memory-delta.json` 可以简化为下面这样。

```json
{
  "generation": "G1",
  "parent": "G0",
  "main_logical_bytes": 16384,
  "inherited": [
    {
      "out_logical_off": 0,
      "parent_pages_off": 0,
      "length": 4096
    },
    {
      "out_logical_off": 8192,
      "parent_pages_off": 8192,
      "length": 8192
    }
  ]
}
```

它表达的含义如下。

| 内容 | 数据来源 | 长度 |
|---|---|---:|
| P0 | G0 | 4 KiB |
| P1 | 本次捕获 | 4 KiB |
| P2、P3 | G0 | 8 KiB |

为什么需要分别记录 `out_logical_off` 和 `parent_pages_off`？

因为进程运行期间可能释放、分配内存，导致页面在新旧镜像的逻辑页流中发生位置变化。

因此，即使某一页的数据没有变化，它在两代 `pages.img` 中的偏移也可能不同。

对应实现见 [inheritedRuns](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L316-L358) 和 [emitInherited](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/save_restore.go#L529-L589)。

这里还有一个对懒恢复特别重要的优化。

如果某一页从上次恢复后始终没有被访问，而且它可以从上一代继承，那么这次 checkpoint 可以直接记录继承范围，无需为了保存专门把这页重新加载进 Sentry。

#### 2.3.2 runsc 如何把增量重新合成完整页文件？

宿主机侧的核心函数是 [imageCopier.pages()](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L129-L187)。

```mermaid
flowchart TB
    subgraph G0["上一代完整镜像"]
        A["A"]
        B["B"]
        C["C"]
        D["D"]
    end

    subgraph Delta["本轮捕获"]
        B1["B1"]
        MAP["继承区间说明"]
    end

    MAP --> CP["imageCopier.pages"]

    A --> CP
    C --> CP
    D --> CP
    B1 --> CP

    subgraph G1["新一代完整 pages.img"]
        NA["A"]
        NB["B1"]
        NC["C"]
        ND["D"]
    end

    CP --> NA
    CP --> NB
    CP --> NC
    CP --> ND

    style B fill:#eeeeee,stroke:#aaaaaa
    style B1 fill:#ffdfb8,stroke:#c67b20
    style NB fill:#ffdfb8,stroke:#c67b20
    style G1 fill:#e8f7ef,stroke:#269462
```

源码中最关键的几行是下面这些。

```go
im.PagesBytes = st.Size() + c.stats.Inherited

// 创建完整逻辑长度的文件
dst.Truncate(im.PagesBytes)

// 先复制继承的页面
for _, r := range d.Runs {
    c.copyAt(
        dst,
        head.Files[0],
        r.Out,
        r.Old,
        r.Size,
    )
}
```

随后再从本次捕获的紧凑页流中读取数据，填入剩余缺口。

最终得到的结果如下。

| 指标 | 示例数值 |
|---|---:|
| 内存逻辑大小 | 16 KiB |
| 本次捕获 `ram_captured` | 4 KiB |
| 继承 `ram_inherited` | 12 KiB |
| 最终 `pages.img` 大小 | 16 KiB |

这里已经可以回答第一个关于独立恢复的问题。

**G1 发布完成时，P0、P2、P3 的内容已经合成到了 G1 自己的 `pages.img` 中。**

恢复 G1 不需要再解析 G0 的页映射。

---

### 2.4 在线保存期间继续写内存，会不会漏页？

我认为这是整个实现中最值得关注的一个细节。

在线保存使用 `--leave-running`。为了缩短沙箱暂停时间，宿主机执行镜像合成和发布时，沙箱可以已经继续运行。

于是产生了一个时间窗口。

```text
时间 ──────────────────────────────────────────────▶

沙箱运行      暂停捕获        恢复运行，继续写内存
─────────────┤      ├─────────────────────────────

                     └──── 宿主合成镜像 ──── 发布 G1
```

如果捕获 G1 后立即清空脏页集合，那么 G1 发布失败时，之前的修改就可能丢失。

gVisor 通过 **两份脏页集合同时跟踪** 解决这个问题。

#### 2.4.1 已提交基线和候选基线

假设当前已提交的是 G0。

- 保存 G1 之前修改了 P1。
- G1 捕获完成，沙箱继续运行。
- G1 尚未发布时，又修改了 P3。

```mermaid
flowchart TB
    A["G0 已提交<br/>dirty = 空"] --> B["修改 P1"]
    B --> C["dirty = P1"]

    C --> D["暂停捕获 G1"]
    D --> E["StageMemoryDelta"]

    E --> F["G0 已提交集合<br/>P1"]
    E --> G["G1 候选集合<br/>空"]

    F --> H["恢复运行后修改 P3"]
    G --> H

    H --> I["相对 G0<br/>P1、P3"]
    H --> J["相对 G1<br/>P3"]

    I -->|G1 发布前失败| K["DiscardPendingMemoryDelta"]
    J -->|G1 发布成功| L["CommitPendingMemoryDelta"]

    K --> M["下一次基于 G0<br/>捕获 P1、P3"]
    L --> N["下一次基于 G1<br/>捕获 P3"]

    style I fill:#fff1d6,stroke:#ca8820
    style J fill:#dbeafe,stroke:#3976bd
    style M fill:#fff1d6,stroke:#ca8820
    style N fill:#d6f5e4,stroke:#269462
```

前面 `MarkDirty()` 中那段代码现在就能理解了。

```go
d.pages[off] = struct{}{}

if d.pending != nil {
    d.pending.pages[off] = struct{}{}
}
```

在发布期间，新发生的写入会同时记入两份集合。

#### 2.4.2 发布成功和失败分别怎么处理？

**发布成功**

```go
d.generation = d.pending.generation
d.layout = d.pending.layout
d.zeroLayout = d.pending.zeroLayout
d.pages = d.pending.pages
d.pending = nil
```

G1 成为新的跟踪基线。

下一轮只需要保存相对 G1 修改的 P3，以及其他需要保守重存的页面。

**发布失败**

```go
d.pending = nil
d.armed.Store(d.generation != "")
```

旧的 `d.pages` 继续保留，因此下一轮仍然知道 P1 和 P3 都发生过修改。

对应源码如下。

- [StageMemoryDelta](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L241-L261)
- [CommitPendingMemoryDelta](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L263-L295)
- [DiscardPendingMemoryDelta](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L297-L314)

宿主侧还有一层保护。镜像已经发布、但提交 Head 的 RPC 回复丢失时，代码不会直接丢弃候选代。后续 checkpoint 会重新查询 Sentry 实际提交的基线。

见 [automatic.go#L256-L266](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L256-L266)。

---

### 2.5 filestore 是什么？为什么需要单独做增量？

接下来进入文件系统部分。

假设用户在沙箱中执行以下操作。

```bash
pip install numpy
echo hello > /workspace/result.txt
python train.py
```

这些操作除了修改进程内存，还可能产生大量文件系统数据。

在这套配置下，gVisor 可以将私有可写文件系统的数据放入磁盘支持的 tmpfs 后端，也就是这里讨论的 filestore。

```mermaid
flowchart TB
    subgraph Sandbox["沙箱内部"]
        APP["用户进程"]
        VFS["gVisor VFS"]
        OVERLAY["Overlay 文件系统"]

        APP --> VFS
        VFS --> OVERLAY
    end

    OVERLAY --> LOWER["只读 Lower<br/>基础容器文件系统"]
    OVERLAY --> UPPER["可写 Upper<br/>tmpfs"]

    UPPER --> MF["私有 MemoryFile"]
    MF --> FILE["宿主机 filestore-0"]

    MOUNT["独立可写数据挂载"] --> MF2["另一个私有 MemoryFile"]
    MF2 --> FILE2["宿主机 filestore-1"]

    style LOWER fill:#eeeeee,stroke:#999999
    style UPPER fill:#dbeafe,stroke:#3976bd
    style FILE fill:#d6f5e4,stroke:#269462
    style FILE2 fill:#d6f5e4,stroke:#269462
```

这里要注意，filestore 的处理粒度是底层后端文件中的数据范围。

它不需要遍历 `/workspace`，逐个检查文件名、修改时间和文件内容。

根文件系统对应 `filestore-0`，独立的私有数据挂载可以对应 `filestore-1`、`filestore-2` 等。当前 v2 格式支持根可写层和最多 16 个额外私有 filestore。

见 [增量检查点格式说明](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/tools/incremental-memory-test/README.md#L20-L45)。

---

### 2.6 filestore 如何实现增量？

它分为两个阶段。

1. **运行期间**，记录哪些范围已经由本地可写层接管。
2. **保存期间**，判断这些范围中有哪些内容可以复用上一代镜像。

这两步是理解 filestore 实现的关键。

#### 2.6.1 从 G0 恢复后，建立只读基线和本地可写层

假设沙箱 B 从 G0 恢复。

```mermaid
flowchart TB
    subgraph Origin["G0 不可变 filestore"]
        A["A"]
        B["B"]
        C["C"]
        D["D"]
    end

    subgraph Runtime["恢复后的沙箱 B"]
        LF["lazyFilestore"]
        OWN["pages<br/>本地接管范围"]
        LOCAL["实例自己的稀疏可写文件"]
    end

    APP["用户进程"] --> LF

    LF -->|未接管范围读取| Origin
    LF -->|读取或修改本地页| LOCAL
    LF --> OWN

    style Origin fill:#e5efff,stroke:#3976bd
    style LOCAL fill:#fff1d6,stroke:#ca8820
    style OWN fill:#d6f5e4,stroke:#269462
```

核心结构位于 [pgalloc/lazy_filestore.go#L33-L77](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/lazy_filestore.go#L33-L77)。

```go
type lazyFilestore struct {
    baseline *os.File
    mapping  []byte
    source   baselineFile
    size     int64

    mu       sync.Mutex
    pages    map[uint64]struct{}

    baseReadBytes uint64
    baseHash      string
}
```

`baseline` 指向恢复时打开的不可变 filestore。创建时还会检查文件描述符是否为只读，并以 `PROT_READ` 建立映射。

而 `pages` 记录本地已经接管的页面偏移。

它和前面的内存 `DirtyTracker.pages` 虽然长得很像，语义却不同。

| | 内存 DirtyTracker | lazyFilestore |
|---|---|---|
| 记录内容 | 相对基线可能被修改的页 | 当前由本地层提供内容的页 |
| 生命周期 | 随 checkpoint 提交推进 | 可以跨越多次 checkpoint |
| 判断目标 | 是否需要重新捕获 | 应该从哪里读取 |
| 保存时是否还需要判等 | 通常按记脏结果处理 | 可以继续比较内容 |

#### 2.6.2 第一次写入文件时会发生什么？

假设原始页面 B 有 4096 字节。

用户可能只修改其中 1 个字节，也可能一次覆盖完整页面。

```mermaid
flowchart TD
    A["tmpfs.writeToMF"] --> B["ReadBacking 查询数据来源"]

    B -->|已由本地接管| C["直接写本地文件"]
    B -->|仍然继承 Origin| D{"是否完整覆盖对齐页"}

    D -->|是| E["OverwriteInheritedPage"]
    E --> F["直接写入完整新页"]
    F --> G["写入成功后登记本地接管"]

    D -->|否| H["ensureLazyRangeLocked"]
    H --> I["读取 Origin 原始整页"]
    I --> J["复制原页到本地层"]
    J --> K["修改指定字节"]
    K --> G

    G --> L["后续访问使用本地数据"]

    style E fill:#d6f5e4,stroke:#269462
    style H fill:#fff1d6,stroke:#ca8820
```

##### 2.6.2.1 局部写入

例如只写入页面 B 中的一个字节。

gVisor 需要先读取旧的完整页面，复制到本地层，再修改指定字节，以保留其余内容。

核心逻辑如下。

```go
n, err := l.baseline.ReadAt(buf[:], int64(offset))

// 检查读取结果

_, err = f.file.WriteAt(buf[:], int64(offset))

// 完整复制成功后登记
l.pages[offset] = struct{}{}
```

源码见 [ensureLazyRangeLocked](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/lazy_filestore.go#L112-L135)。

##### 2.6.2.2 完整页面覆盖

如果用户正好提供一个完整、对齐的页面，就可以跳过读取旧数据。

```go
n, err := hostfd.Pwritev2(
    int32(f.file.Fd()),
    src,
    int64(offset),
    0,
)

if n != hostarch.PageSize {
    return unix.EIO
}

l.pages[offset] = struct{}{}
```

相关源码 [OverwriteInheritedPage](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/lazy_filestore.go#L189-L207) 和 [tmpfs.writeToMF](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/fsimpl/tmpfs/regular_file.go#L1076-L1113)。

这一点对远程存储尤其有价值，完整覆盖可以省掉一次原始数据读取。

---

### 2.7 checkpoint 时如何判断哪些文件块真的发生了变化？

现在假设已经经历了以下过程。

```text
从 G0 恢复沙箱 B
        ↓
修改文件，保存 G1
        ↓
继续修改文件，准备保存 G2
```

此时必须区分三个概念。

| 名称 | 当前示例 | 用途 |
|---|---|---|
| Origin | G0 | 沙箱恢复时绑定的只读原始数据 |
| Head | G1 | 最近一次成功提交的完整镜像 |
| Frozen | G1、G2 各自的冻结本地层 | 比较本地数据是否发生变化 |

**Origin 和 Head 可以是不同的镜像。**

即使 B 已经成功保存了 G1，它运行期间的部分文件读取仍然可能来自 G0。

#### 2.7.1 先冻结当前可写层

Sentry 在沙箱暂停期间调用 `snapshotFilestores()`，冻结可写后端。

```mermaid
flowchart LR
    U["正在使用的本地可写层"] --> P["暂停沙箱"]
    P --> C{"支持 FICLONE"}

    C -->|支持| F["克隆文件"]
    C -->|不支持| S["按稀疏数据范围复制"]

    F --> R["不可变 Frozen 文件"]
    S --> R

    R --> M["记录 LocalRanges<br/>基线身份和采样指纹"]
    M --> X["恢复沙箱运行"]

    style R fill:#d6f5e4,stroke:#269462
```

优先使用 `FICLONE`，底层文件系统支持时可以通过文件系统的写时复制能力降低冻结成本。

不支持时，则使用 `SEEK_DATA` 和 `SEEK_HOLE` 遍历有效数据范围进行复制。若底层也不支持稀疏范围查询，则按数据范围保守处理。

相关源码如下。

- [FreezeToFD](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/save_restore.go#L254-L305)
- [FreezePrivate](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/checkpoint/filestore_snapshot.go#L542-L572)
- [freezeLayer](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/lazy_filestore.go#L217-L254)

冻结后，本次 checkpoint 使用冻结副本进行后续合成，沙箱则继续修改自己的运行时本地层。

#### 2.7.2 比较两代冻结副本

核心函数是 [composeRoot()](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L393-L534)。

```mermaid
flowchart TD
    A["遍历 G2 filestore 范围"] --> B{"当前是否由本地接管"}

    B -->|否| C["继承 Origin 的逻辑内容"]
    C --> D["若 Head 对应范围等价<br/>优先从 Head 复制"]

    B -->|是| E{"本地是否存在数据"}

    E -->|空洞| Z["保持为零"]
    E -->|有数据| F{"G1 是否也接管了该范围"}

    F -->|否| N["复制 G2 Frozen 数据"]
    F -->|是| G{"FIEMAP 能否证明共享"}

    G -->|是| H["复用 G1 已发布数据"]
    G -->|否| I["分批比较冻结文件内容"]

    I -->|内容相同| H
    I -->|内容不同| J["进一步按 4 KiB 比较"]
    J -->|相同页| H
    J -->|不同页| N

    D --> OUT["完整 G2 filestore"]
    H --> OUT
    N --> OUT
    Z --> OUT

    style H fill:#d6f5e4,stroke:#269462
    style N fill:#ffdfb8,stroke:#c67b20
    style Z fill:#fce4e4,stroke:#c65252
    style OUT fill:#dbeafe,stroke:#3976bd
```

这里有两层判等优化。

##### 2.7.2.1 通过 FIEMAP 判断物理区间是否共享

如果两份冻结副本位于同一设备，并且 FIEMAP 可以确认对应逻辑位置使用相同的、已写入的共享物理区间，就可以直接认定内容一致。

省去读取两份文件再逐字节比较的成本。

实现非常保守，未知标志、延迟分配、未写入区间等情况都不会作为判等依据。

见 [frozen_extents.go#L65-L102](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/frozen_extents.go#L65-L102)。

##### 2.7.2.2 批量比较，遇到差异再细分

如果无法通过物理区间证明内容相同，代码会分配两份最多 256 KiB 的缓冲区。

```go
cur, old = make([]byte, 256<<10),
           make([]byte, 256<<10)
```

先比较整批数据。

```go
if bytes.Equal(cur[:n], old[:n]) {
    // 复用上一代已发布的文件范围
    emit(base.published, off, off+n)
}
```

整批不同，再按 4 KiB 细分。

```go
for i := int64(0); i < n; i += checkpointPageSize {
    next := min(i+checkpointPageSize, n)

    src := local

    if bytes.Equal(cur[i:next], old[i:next]) {
        src = base.published
    }

    emit(src, off+i, off+next)
}
```

见 [compose.go#L504-L531](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L504-L531)。

所以文件系统的增量具有两层含义。

- 本地接管范围缩小了需要考虑的可写数据范围。
- 冻结副本判等进一步识别真正需要重新写入的数据。

首次创建的沙箱没有懒恢复 Origin 时，代码将整个 filestore 视作本地范围，后续仍然可以通过前后两次冻结文件比较来实现增量复用。

---

### 2.8 一个特别容易出错的问题，删除文件或者清零怎么办？

这个问题值得单独讲一遍。

假设 G0 中有四个文件数据块。

```text
G0         A    B    C    D
```

恢复后，修改 B 得到 B1，保存 G1。

```text
G1         A    B1   C    D
```

接下来把 C 对应的底层区间清零，再把 D 修改为 D2。

期望得到下面的 G2。

```text
G2         A    B1   0    D2
```

此时本地稀疏文件里可能出现两个空洞。

- A 所在位置是空洞，因为一直从 Origin 继承。
- C 所在位置也是空洞，因为已经主动清零。

两个空洞在物理布局上可能看起来一样，但语义完全不同。

```mermaid
flowchart TB
    S["G0 原始内容<br/>A · B · C · D"] --> H["G1 已发布内容<br/>A · B1 · C · D"]

    H --> A["块 0<br/>没有本地数据"]
    H --> B["块 1<br/>本地 B1"]
    H --> C["块 2<br/>已清零"]
    H --> D["块 3<br/>本地 D2"]

    A --> AA["未接管<br/>允许继承"]
    B --> BB["已接管<br/>与 G1 相同"]
    C --> CC["已接管<br/>本地空洞"]
    D --> DD["已接管<br/>内容变化"]

    AA --> OA["取 A"]
    BB --> OB["复用 B1"]
    CC --> OC["保持为 0"]
    DD --> OD["写入 D2"]

    OA --> G2["G2 完整内容<br/>A · B1 · 0 · D2"]
    OB --> G2
    OC --> G2
    OD --> G2

    style CC fill:#fce4e4,stroke:#c65252
    style OC fill:#fce4e4,stroke:#c65252
    style G2 fill:#d6f5e4,stroke:#269462
```

解决这个问题的关键函数是 `markCleared()`。

源码 [lazy_filestore.go#L209-L215](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/lazy_filestore.go#L209-L215)。

```go
func (l *lazyFilestore) markCleared(fr memmap.FileRange) {
    for offset := fr.Start; offset < fr.End;
        offset += hostarch.PageSize {

        l.pages[offset] = struct{}{}
    }
}
```

清零时依然把对应范围登记为本地接管。

在最终合成阶段，`composeRoot()` 首先创建一个新的稀疏文件，然后只复制确定存在的数据范围。

本地已经接管的空洞会保持为零，旧镜像里的 C 不会被重新复制回来。

这个设计也有专门的单元测试 [TestRootOwnedHole](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose_test.go#L70-L109)。

对于这个例子，假设后端可以准确识别稀疏空洞，每块 4 KiB，那么统计结果如下。

| 指标 | 数值 |
|---|---:|
| `root_inherited` | 8 KiB |
| `root_written` | 4 KiB |
| 零洞 | 4 KiB |
| 最终文件逻辑大小 | 16 KiB |

---

### 2.9 如何保证每一代镜像都能独立恢复？

到这里，内存和 filestore 的机制已经讲清楚了。

现在把两条路径重新汇合。

#### 2.9.1 发布前，将所有增量依赖合成为完整文件

```mermaid
flowchart TB
    subgraph Prev["已有完整镜像"]
        OP["旧 pages.img"]
        OF["旧 filestore"]
    end

    subgraph Private["本次私有捕获材料"]
        P["紧凑内存页流"]
        M["memory-delta.json"]
        F["冻结 filestore"]
        FM["本地接管范围"]
        S["完整内核状态"]
        PM["完整页元数据"]
    end

    OP --> RAM["imageCopier.pages"]
    P --> RAM
    M --> RAM

    OF --> FS["imageCopier.composeRoot"]
    F --> FS
    FM --> FS

    subgraph New["G2/runsc 独立镜像"]
        N1["checkpoint.img"]
        N2["pages_meta.img"]
        N3["pages.img"]
        N4["filestore-0"]
        N5["filestore-1"]
        N6["manifest.json"]
    end

    S --> N1
    PM --> N2
    RAM --> N3
    FS --> N4
    FS --> N5

    N1 --> N6
    N2 --> N6
    N3 --> N6
    N4 --> N6
    N5 --> N6

    N6 --> R["直接恢复 G2"]

    style New fill:#e8f7ef,stroke:#269462
    style R fill:#d6f5e4,stroke:#269462
```

最终发布目录大致如下。

```text
G2/
└── runsc/
    ├── manifest.json
    ├── checkpoint.img
    ├── pages_meta.img
    ├── pages.img
    ├── filestore-0
    └── filestore-1
```

每种文件有自己的职责。

| 文件 | 内容 |
|---|---|
| `checkpoint.img` | 当前代完整的 Sentry 内核及进程状态 |
| `pages_meta.img` | 内存页布局和恢复所需元数据 |
| `pages.img` | 已经合成的完整页数据流 |
| `filestore-0` | 当前代完整根文件系统可写层数据 |
| `filestore-N` | 额外私有挂载的数据 |
| `manifest.json` | 当前代身份、文件长度、资源信息和统计 |

注意，`memory-delta.json` 和冻结层的内部依赖说明只用于捕获及合成过程。

它们没有成为恢复时需要遍历的祖先链。

#### 2.9.2 从源码看，发布时会主动清理增量依赖

filestore 合成成功后，有一行非常关键的代码。

源码 [verifyComposedRoot()](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L548-L582)。

```go
fp, err := checkpoint.FingerprintFile(dst)

if fp != e.Fingerprint {
    return fmt.Errorf("composed root fingerprint mismatch")
}

e.Delta = nil

return nil
```

其中的 `e.Delta = nil` 明确移除了本次合成所需的增量描述。

再看最终发布的 Manifest。

源码 [checkpoint_head.go#L209-L232](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/checkpoint_head.go#L209-L232)。

```go
type ImageManifest struct {
    Version    int
    Generation string

    MainBytes  int64
    PagesBytes int64
    StateBytes int64
    MetaBytes  int64

    Filestores []ImageFilestore
    Stats      CopyStats
}
```

这个结构中没有 `Parent` 字段，也没有上一代镜像的路径。

恢复侧甚至会显式检查 filestore 是否仍然包含 Delta。

```go
if e.File != fmt.Sprintf("filestore-%d", i) ||
    e.Delta != nil ||
    e.SizeBytes > math.MaxInt64 ||
    e.Data == nil {
    return fmt.Errorf("invalid published filestore %d", i)
}
```

见 [unpackImage()](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/checkpoint_head.go#L316-L368)。

这意味着**独立恢复已经成为发布镜像格式的一项约束**。

#### 2.9.3 如何防止读到只写了一半的镜像？

完整性还需要发布流程来保障。

```mermaid
sequenceDiagram
    participant S as Sentry
    participant H as 宿主 runsc
    participant T as 私有暂存目录
    participant G as 正式镜像目录

    S->>S: 暂停并捕获一致状态
    S->>S: StageMemoryDelta
    S-->>H: 返回捕获结果
    S->>S: 继续运行，双重记脏

    H->>T: 写完整 checkpoint.img
    H->>T: 写完整 pages_meta.img
    H->>T: 合成完整 pages.img
    H->>T: 合成各个 filestore

    H->>T: 同步各文件
    H->>T: 写入并同步 manifest.json
    H->>T: 同步暂存目录

    T->>G: 原子 Rename 整个目录
    H->>G: 同步父目录

    H->>S: CommitCheckpointHead
    S->>S: 切换 Head 和脏页基线
```

源码 [publishImage()](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L298-L316)。

核心顺序如下。

```go
writeImageFile(out, "manifest.json", ...)

syncImageDir(out)

os.Rename(out, final)

syncImageDir(filepath.Dir(final))
```

这些操作分别保证文件写入完成、目录内容同步、完整目录一次可见，以及父目录持久化。

最后才调用 [CommitCheckpointHead()](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/checkpoint_head.go#L153-L201)，在锁内切换 Sentry 保留的文件引用和内存跟踪基线。

---

### 2.10 从 G2 恢复时，为什么不需要 G0 和 G1？

可以直接从恢复入口验证。

源码 [restoreImage()](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L63-L97)。

```go
names := []string{
    "manifest.json",
    "checkpoint.img",
    "pages_meta.img",
    "pages.img",
}
```

之后按序打开 `filestore-0`、`filestore-1` 等文件。

整个过程只在用户指定的镜像目录中打开文件。

```mermaid
flowchart TB
    G0["G0 镜像<br/>已删除"]
    G1["G1 镜像<br/>已删除"]

    subgraph G2["保留的 G2 镜像"]
        M["manifest.json"]
        S["checkpoint.img"]
        P["pages_meta.img + pages.img"]
        F["filestore-N"]
    end

    M --> V["校验格式、身份和文件大小"]
    V --> K["恢复 Sentry 内核对象"]

    S --> K
    P --> MM["重建 MemoryFile<br/>按需加载页面"]
    F --> LF["建立只读 Origin<br/>新建本地可写层"]

    K --> APP["新沙箱继续执行"]
    MM --> APP
    LF --> APP

    APP --> G3["后续可以继续生成 G3"]

    style G0 fill:#eeeeee,stroke:#aaaaaa,stroke-dasharray:5 5
    style G1 fill:#eeeeee,stroke:#aaaaaa,stroke-dasharray:5 5
    style G2 fill:#e8f7ef,stroke:#269462
    style APP fill:#dbeafe,stroke:#3976bd
```

恢复过程中，主 MemoryFile 会重新启用 DirtyTracker，并绑定当前镜像的 Generation。

```go
cm.restorer.mainMF.EnableDirtyTracking()

cm.restorer.mainMF.SetRestoreGeneration(
    o.memoryGeneration,
)
```

源码 [controller.go#L777-L799](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/controller.go#L777-L799)。

加载页元数据时，还会重新建立匿名内存的 `layout` 和 `zeroLayout`。

源码 [pgalloc/save_restore.go#L1564-L1597](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/save_restore.go#L1564-L1597)。

因此，新沙箱既能够独立恢复，也能够以 G2 为起点继续产生新的增量检查点。

#### 2.10.1 仓库有没有专门验证这一点？

有，而且测试场景设计得比较完整。

[tools/incremental-memory-test/automatic.py#L175-L218](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/tools/incremental-memory-test/automatic.py#L175-L218) 中包含以下流程。

```mermaid
flowchart TD
    A["创建沙箱 A"] --> G0["保存 G0"]
    G0 --> G1["修改数据并保存 G1"]
    G1 --> D0["删除沙箱 A 和 G0"]

    D0 --> B["从 G1 恢复沙箱 B"]
    D0 --> C["从 G1 恢复沙箱 C"]

    B --> D1["删除 G1 目录"]
    C --> D1

    D1 --> W["B 和 C 分别修改数据<br/>验证写入隔离"]
    W --> G2["B 保存 G2"]
    G2 --> D2["删除 G2 目录"]

    D2 --> G3["B 停止并保存 G3"]
    G3 --> DB["删除沙箱 B"]

    DB --> D["仅从 G3 恢复沙箱 D"]
    D --> PASS["校验内存与文件内容"]

    style D0 fill:#fce4e4,stroke:#c65252
    style D1 fill:#fce4e4,stroke:#c65252
    style D2 fill:#fce4e4,stroke:#c65252
    style PASS fill:#d6f5e4,stroke:#269462
```

这同时验证了几件事情。

- 新镜像可以脱离旧镜像目录恢复。
- 同一个镜像能够恢复出多个独立沙箱。
- 已恢复实例之间的可写文件层互相隔离。
- 恢复后的实例可以继续增量保存。
- 懒加载尚未访问的页面也可以进入下一代镜像。

---

### 2.11 这种设计的性能收益和代价

理解了源码之后，就可以更准确地判断这个 PR 能够带来什么收益。

假设某个沙箱的数据规模如下。

| 数据项 | 大小 |
|---|---:|
| 可保存内存 | 16 GiB |
| filestore 有效数据 | 8 GiB |
| 本轮脏内存 | 200 MiB |
| 本轮文件变化 | 50 MiB |

在符合继承条件、忽略其他保守重存数据的理想情况下，增量机制可以大幅减少暂停期间需要重新捕获的内存数据。

但还需要区分三种成本。

| 成本 | 主要影响因素 |
|---|---|
| 沙箱暂停时间 | 脏页数量、内核状态大小、冻结文件层成本 |
| checkpoint 总耗时 | 镜像合成、数据判等、存储复制、同步及发布 |
| 实际物理存储增量 | 底层文件系统、共享区间及范围复制的实现 |

源码中的 `imageCopier.copyAt()` 会优先尝试 `copy_file_range`，无法使用时回退到缓冲区读写。

见 [compose.go#L61-L116](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L61-L116)。

因此，**每一代逻辑镜像都是完整的，实际物理存储增量取决于底层存储能力。**

不能仅凭脏页为 200 MiB，就推断最终只产生了 200 MiB 的物理 I/O。

建议后续做性能评估时分别观察这些指标。

| 指标 | 意义 |
|---|---|
| `ram_captured` | 本次实际捕获的内存字节 |
| `ram_inherited` | 从上一代继承的内存字节 |
| `root_written` | 从当前冻结层写入的文件数据 |
| `root_inherited` | 从已有镜像复用的文件数据 |
| `root_shared` | 通过共享物理区间确认可复用的数据 |
| `root_compared` | 通过读取比较的本地数据 |
| `range_copied` | 经范围复制完成的字节 |
| `buffered` | 经缓冲读写完成的字节 |

对应 [CopyStats 结构](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/checkpoint_head.go#L234-L249)。

还有两个重要边界。

- **镜像独立恢复指代际独立。** 仍需匹配版本的运行时、兼容的 OCI 配置、不可变基础文件系统和约定的外部资源。运行中的沙箱可能仍然持有旧文件引用，存储回收需要尊重这些引用。
- filestore 指纹使用首尾各最多 4 KiB 的采样校验，不能提供整个文件内容的完整性证明。实现依赖已发布镜像保持不可变。见 [FingerprintReaderAt](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/checkpoint/filestore_snapshot.go#L443-L482)。

---

### 2.12 最后总结

整个 gVisor 增量检查点实现可以归纳成下面这张图。

```mermaid
flowchart TB
    subgraph Track["第一阶段 · 运行时跟踪"]
        A["内存写保护和写缺页"]
        B["filestore 本地接管"]
        A --> C["DirtyTracker"]
        B --> D["lazyFilestore.pages"]
    end

    subgraph Save["第二阶段 · 一致性捕获"]
        E["暂停沙箱"]
        F["捕获脏内存和继承区间"]
        G["冻结文件可写层"]
        H["序列化内核状态"]
        E --> F
        E --> G
        E --> H
    end

    C --> F
    D --> G

    subgraph Compose["第三阶段 · 宿主合成"]
        I["继承未修改内存页"]
        J["比较和复用文件数据块"]
        K["合成完整镜像"]
        I --> K
        J --> K
    end

    F --> I
    G --> J
    H --> K

    subgraph Publish["第四阶段 · 可靠发布"]
        L["同步文件和目录"]
        M["原子发布"]
        N["提交新 Head 和跟踪基线"]
        L --> M --> N
    end

    K --> L
    M --> R["独立恢复当前代"]
    N --> Track

    style Track fill:#eef5ff,stroke:#3976bd
    style Save fill:#fff4de,stroke:#ca8820
    style Compose fill:#eef5ff,stroke:#3976bd
    style Publish fill:#e8f7ef,stroke:#269462
    style R fill:#d6f5e4,stroke:#269462
```

如果只记住四个核心机制，我建议记住以下几点。

1. **内存增量**靠软件写保护、写缺页和显式记脏，记录主 MemoryFile 中可能变化的页面。
2. **文件增量**靠本地接管范围、冻结副本、共享区间判断和内容比较，找出能够复用的数据。
3. **在线保存一致性**靠已提交集合和候选集合同时跟踪，以及发布成功后的基线切换。
4. **每代独立恢复**靠发布前完成所有数据合成，最终镜像拥有自己的完整页文件和 filestore，恢复端无需解析祖先链。

从架构设计上看，这套实现最大的价值在于把**增量保存的效率、完整镜像的恢复便利性，以及历史镜像的独立生命周期**结合了起来。

本次完成了固定版本源码审阅、9 张 Mermaid 图渲染、源码链接核对，以及四页合成和清零示例的临时文件演算。当前环境缺少 Bazel 和对应的 runsc 构建产物，因此上述仓库端到端测试是依据测试源码分析的，尚未实际运行。

#### 2.12.1 四页合成和清零示例的临时文件演算

`python3 -`

<details>
<summary>查看完整 Python 实验源码（37 行）</summary>

```python
import tempfile, os
from pathlib import Path
P=4096
def buf(*vs):
    return b''.join(bytes([v])*P for v in vs)
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    (root/'g0').write_bytes(buf(1,2,3,4))
    (root/'packed').write_bytes(buf(21))
    runs=[(0,0,4096),(8192,8192,8192)]
    with open(root/'g1','w+b') as dst,open(root/'g0','rb') as parent,open(root/'packed','rb') as packed:
        dst.truncate(sum(r[-1] for r in runs)+os.stat(packed.fileno()).st_size)
        for out,old,size in runs:
            dst.seek(out);parent.seek(old);dst.write(parent.read(size))
        pos=0
        for out,old,size in runs:
            dst.seek(pos);dst.write(packed.read(out-pos));pos=out+size
        dst.seek(pos);dst.write(packed.read())
    (root/'g0').unlink()
    (root/'packed').unlink()
    assert (root/'g1').read_bytes()==buf(1,21,3,4)
    for committed in [False,True]:
        old=[1,21,3,4] if committed else [1,2,3,4]
        for ix in ([3] if committed else [1,3]):
            old[ix]={1:21,3:41}[ix]
        assert old==[1,21,3,41]
    (root/'upper').touch()
    with open(root/'upper','r+b') as u:
        u.seek(P);u.write(buf(21));u.seek(3*P);u.write(buf(42))
    with open(root/'g2','w+b') as dst,open(root/'g1','rb') as prev,open(root/'upper','rb') as upper:
        dst.truncate(4*P)
        dst.write(prev.read(2*P))
        dst.seek(3*P);upper.seek(3*P)
        dst.write(upper.read(P))
    (root/'g1').unlink();(root/'upper').unlink()
    assert (root/'g2').read_bytes()==buf(1,21,0,42)
    print('Numerical walkthrough verified with 4096-byte test files (illustration only). Retry and commit converge. Output files are readable after removal of inputs.')
```

</details>

```text
Numerical walkthrough verified with 4096-byte test files (illustration only). Retry and commit converge. Output files are readable after removal of inputs.
```

### 2.13 附图　gVisor 增量检查点源码导读 · AKernel PR #168

#### 2.13.1 一次暂停，留下三份互相吻合的状态

沿着 AKernel #168 固定的 gVisor `eecdd6127211`，看一次 Systrap 在线检查点。把首次完整保存叫 G0，下一次叫 G1。G1 的内容由暂停时刻决定，即使发布时沙箱已经继续运行。

```mermaid
sequenceDiagram
    participant H as 宿主 runsc
    participant S as Sentry 内核
    participant P as 沙箱进程
    participant I as 镜像目录
    H->>S: 取已提交的 Head 即 G0
    H->>S: 请求保存 G1
    S->>P: 暂停执行
    S->>S: 冻结各个 filestore
    S->>S: 保存内核状态、页元数据和新页
    S->>S: 撤销可写映射，暂存 G1 跟踪状态
    S->>P: 允许继续执行
    S-->>H: 交付捕获结果和范围说明
    H->>H: 合成完整页文件和各个 filestore
    H->>I: 同步文件，发布 G1 目录
    H->>S: 将跟踪基线推进到 G1
```

**谁决定基线。** 选定 `--checkpoint-mode=incremental` 后，宿主向 Sentry 查询当前已提交的 Head。首次创建时没有父代，首份镜像要把需要的内容全部保存。从完整镜像恢复后，可直接用恢复的那一代作基线。

**为什么需要一起暂停。** `saveToLocked` 在同一窗口冻结私有文件后端，保存进程、文件系统等内核对象，以及页元数据和内存内容。例如文件长度和对应的文件数据必须指向同一时刻。

**怎样缩短暂停。** 暂停期只需为可继承的内存页记下范围。宿主随后在私有目录中补全数据，发布一个能单独打开的 `runsc/`。下文以 `--leave-running` 为例，停止式保存另有重试流程。

[版本锁定](https://github.com/inclusionAI/AKernel/blob/1c9d32cc622d0101fd7dd192336f81728a94f1f2/builder/qualification-sources.json#L23-L27) · [发起捕获](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L271-L295) · [暂停窗口](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/kernel/kernel.go#L896-L947) · [恢复运行前](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/kernel/kernel.go#L1047-L1075) · [配置边界](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/config/config.go#L631-L645)

#### 2.13.2 一条写指令怎样进入脏页集合

设进程读取 P1，再往 P1 写一个字节。gVisor 在上一次保存结束时撤销了相应地址映射。第一次读和第一次写都可能触发缺页处理，只有写请求会让这一页获得写权限。

```mermaid
flowchart TD
    A["上轮保存结束，沙箱仍暂停"] --> B["遍历主 MemoryFile 的可写映射"]
    B --> C["Unmap 撤销映射，保留底层数据"]
    C --> D["恢复运行，处理下一次访问"]
    D -->|先读 P1| E["建立只读映射"]
    E -->|再写 P1| F["处理 P1 写缺页"]
    D -->|直接写 P1| F
    F --> G["把地址换算为后端文件页偏移"]
    G --> H["MarkDirty 记录 P1"]
    H --> J["只给本次请求范围开放写权限"]
    J --> K["同一映射后续写入通常直接完成"]
```

**撤销什么。** `WriteProtectForDirtyTracking` 遍历进程的物理映射区间（PMA），只处理主 MemoryFile 上有效权限可写的区间。相邻区间合并后调用 `mm.as.Unmap`，页内容仍在。

**脏页记在哪里。** `mapASForAccessLocked` 先取 `access.Write`。写入时把范围收窄至 `pmaAR.Intersect(ar)`，再做 `fileRangeOf`。`DirtyTracker.pages` 的键是页对齐的文件字节偏移。同一后端页的不同虚拟地址会记到同一项。

**其他写入路径。** 缓存映射上的内核拷贝会显式记脏。长期暴露给外部写者的页通过 `retained` 跨代保留。回收清零和重新分配也要使旧内容失效。即便写回原值，跟踪器仍可保守地重存该页。

[撤销映射](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/mm/save_restore.go#L101-L131) · [写缺页](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/mm/address_space.go#L107-L148) · [记录偏移与保留页](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L91-L156) · [内核拷贝](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/mm/io.go#L607-L618) · [清零](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/pgalloc.go#L1159-L1166)

#### 2.13.3 捕获一页，怎样得到四页完整内存

只看四个已提交的匿名页，每页 4 KiB，假定布局保持不变。G0 的四页分别用 A、B、C、D 表示。写 P1 把 B 改成 B1 后，Sentry 本轮只需输出 B1 的内容和两条继承记录。

```mermaid
flowchart TD
    A["G0 布局含 P0、P1、P2、P3"] --> B["从可继承的范围扣除脏页 P1"]
    B --> C["继承 P0 和 P2 至 P3"]
    B --> D["捕获 P1 的新内容 B1"]
    C --> E["memory-delta.json 记录两个区间"]
    D --> F["临时页流只含 B1"]
    G["G0 完整 pages.img"] --> H["按旧偏移取 A、C、D"]
    E --> H
    H --> I["写到 G1 的目标偏移"]
    F --> J["按顺序补上缺口 P1"]
    I --> K["G1 完整 pages.img"]
    J --> K
    K --> L["A　B1　C　D　共 16 KiB"]
```

**先判断谁能继承。** `inheritedRuns` 要求父代与已提交代一致。它从上一代匿名页布局中减掉脏页，另行处理隐式零页。平台、设备和内核缓冲区会保守重存。可继承的冷页即使尚未调入，也能跳过读取。

**再把页变成偏移。** 三元组按「本代输出偏移、父代页流偏移、字节数」排列。这里分别为 `(0, 0, 4096)` 和 `(8192, 8192, 8192)`。分配或释放可能让页在流中的位置改变，因此要分别记录新旧偏移。

**最后补齐缺口。** `imageCopier.pages` 先复制继承段，再用紧凑页流填空。本例为捕获 4 KiB、继承 12 KiB。16 KiB 是最终文件的逻辑长度，实际磁盘写入量取决于存储后端。

[筛掉脏页](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L316-L358) · [匿名页布局](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/save_restore.go#L870-L890) · [生成继承区间](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/save_restore.go#L529-L589) · [合成页流](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L118-L187) · [单元测试](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose_test.go#L31-L69)

#### 2.13.4 G1 还没发布，又写了 P3 怎么办

仍用四页示例。G1 捕获了 P1 的修改，暂停时 P3 仍是 D。进程恢复运行后把 P3 改成 D1。这次写入应当影响下一次保存，G1 仍须保留暂停时的 D。

```mermaid
flowchart TD
    A["已提交 G0，此后改了 P1"] --> B["暂停捕获 G1，内存为 A B1 C D"]
    B --> C["StageMemoryDelta 创建候选集合"]
    C --> D["恢复执行，P3 改为 D1"]
    D --> E["MarkDirty 在锁内写入两份集合"]
    E --> F["相对 G0 已修改 P1、P3"]
    E --> G["相对 G1 已修改 P3"]
    F -->|G1 发布前失败| H["Discard 丢弃候选集合"]
    G -->|G1 已持久化并提交| I["Commit 提升候选集合"]
    H --> J["下次基于 G0 捕获 P1、P3"]
    I --> K["下次基于 G1 捕获 P3"]
    J --> L["下次都得到 A B1 C D1"]
    K --> L
```

**为什么不能立即清空。** G1 还可能发布失败。此时假如只保留 P3，下次以 G0 为起点保存，就会错误继承旧的 B。保留 `d.pages` 可以覆盖重试所需的全部修改。

**为什么另建一份。** G1 一旦成功，P1 已经包含在新基线里。`StageMemoryDelta` 会把新布局和一份从 `retained` 初始化的集合存入 `pending`。本例忽略保留页，候选集合起初为空。

**提交边界。** 宿主完成持久化之后才发起 `CommitCheckpointHead`。Sentry 在锁内验证并复制文件描述符、提交候选集合、切换 Head。若发布成功但提交回复丢失，不能据此推断提交失败。下一次捕获会重新查询 Sentry。

[同时记入两份](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L91-L109) · [暂存、提交和丢弃](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/dirty_track.go#L241-L314) · [失败路径](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/checkpoint_capture.go#L117-L135) · [切换 Head](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/checkpoint_head.go#L153-L201) · [提交测试](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/lazy_demand_dirty_test.go#L640-L706)

#### 2.13.5 恢复后的 filestore 怎样处理第一次写入

换到文件侧，单独看一个从 G0 恢复的实例。filestore 是私有可写文件系统的数据后端。这里把恢复时打开的只读文件叫 Origin，把实例自己的稀疏可写文件叫本地层。每个挂载点独立处理。

```mermaid
flowchart TD
    O["G0 只读 Origin"] --> S["偏移仍由 Origin 提供"]
    S -->|读取| R["直接读 Origin"]
    R --> T["仍然可以继承"]
    S -->|局部覆盖| P["先复制原页"]
    P --> Q["再写入指定字节"]
    S -->|对齐整页覆盖| W["直接写本地整页"]
    S -->|清零| Z["本地清零或打洞"]
    Q --> L["该页由本地层接管"]
    W -->|完整写入成功| L
    Z --> L
    L --> B["后续读写都用本地层"]
    B --> C["冻结时生成 LocalRanges"]
```

**一个字节和一整页的区别。** `writeToMF` 先调用 `ReadBacking`。如果只改一个字节，就要先把其他字节保存下来。对齐整页覆盖则走 `OverwriteInheritedPage`，省去读取原页的开销。短写不会让一个未写完的新页取代原页。

**清零也要留记录。** `markCleared` 把清零范围记入 `lazyFilestore.pages`。本地层即使物理上只剩空洞，也拥有这些偏移。此后再读，结果必须是零。

**这张表记录数据归属。** 它的生命周期可以跨越多次 checkpoint。已经接管的页即使本轮完全没动，仍出现在 `LocalRanges` 中。所以还要再判一次内容是否变化。

[只读基线](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/lazy_filestore.go#L33-L77) · [tmpfs 写入](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/fsimpl/tmpfs/regular_file.go#L1076-L1113) · [局部写](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/lazy_filestore.go#L112-L135) · [整页写与清零](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/lazy_filestore.go#L162-L215) · [冻结范围](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/lazy_filestore.go#L217-L254)

#### 2.13.6 冻结本地层后，怎样找出能复用的内容

假设实例从 G0 恢复，已在线保存 G1，正在生成 G2。此时 Origin 仍是 G0，Head 已推进到 G1。宿主能看到 G1、G2 两份本地层的冻结副本，以及 G1 完整的已发布文件。

```mermaid
flowchart TD
    F["冻结 G2 本地层，记录接管范围"] --> C["查询 LocalRanges"]
    C -->|未接管| G["按 Origin 区间继承"]
    G --> H["等价时用 G1，否则用 G0"]
    C -->|已接管| D["检查本地数据"]
    D -->|空洞| Z["保留零洞"]
    D -->|有| E["查 G1 接管范围"]
    E -->|没接管| N["取 G2 冻结数据"]
    E -->|已接管| K["比较两份冻结副本"]
    K -->|不同| N
    K -->|相同| U["取 G1 完整文件"]
    H --> S["G2 的完整稀疏文件"]
    Z --> S
    N --> S
    U --> S
```

**冻结。** 暂停期优先用 `FICLONE` 克隆私有本地文件，文件系统不支持时按稀疏数据范围复制。新建实例尚无 Origin 时，`owned` 视整个文件为本地接管，后续仍可比较前后两份冻结文件。

**判等。** 对两代都接管的数据，若 FIEMAP 证实同一设备上对应位置共享已写入的物理区间，即可复用。否则每批比较最多 256 KiB，遇到差异再按 4 KiB 细分。

**选源。** 冻结副本用于比较，相同的字节从 G1 已发布文件取。对于未接管的范围，只有 G1 长度覆盖且当时也继承了这段时，才能拿 G1 代替 Origin。空洞保持为零。

[冻结文件](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/checkpoint/filestore_snapshot.go#L542-L572) · [认定接管范围](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L243-L274) · [选择继承来源](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L317-L342) · [共享区间](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/frozen_extents.go#L65-L102) · [比较字节](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L457-L534)

#### 2.13.7 逐块演算，为什么被清零的 C 不会回来

设一个 filestore 恰好有四个 4 KiB 区间。G0 保存了 A、B、C、D。恢复后只把 B 改成 B1 并发布 G1。再清掉 C 的区间，把 D 改成 D2。下图逐列追踪 G2 的每个区间。

```mermaid
flowchart TD
    O["G0 只读原件　A　B　C　D"] --> H["G1 完整文件　A　B1　C　D"]
    H --> F["G2 冻结本地层，已接管第 1、2、3 块"]
    F --> A["块 0　未接管"]
    F --> B["块 1　仍为 B1"]
    F --> C["块 2　已清零"]
    F --> D["块 3　改为 D2"]
    A --> AA["G1 也继承"]
    B --> BB["两份冻结块相同"]
    C --> CC["本地拥有空洞"]
    D --> DD["本次新接管"]
    AA --> U["取 G1 的 A"]
    BB --> V["取 G1 的 B1"]
    CC --> W["不复制旧 C"]
    DD --> X["取本地的 D2"]
    U --> Z["G2 完整结果　A　B1　0　D2"]
    V --> Z
    W --> Z
    X --> Z
```

**先看块 0 和块 2。** 两个区间在本地文件里都可能没有物理数据。0 没被接管，要从已知等价的 G1 取 A。2 已经被本地接管，必须保持零。只扫描本地物理数据无法区分这两种情况。

**再看块 1 和块 3。** 它们都有本地数据。1 与上轮冻结内容相同，复用 G1 的 B1。3 由本轮新接管，直接取本地的 D2。`composeRoot` 从新建的稀疏文件出发，只向确定有数据的区间写入。

**怎么看指标。** 假定后端能识别图中的稀疏空洞，且没有其他挂载，本例 `root_inherited` 为 8 KiB，`root_written` 为 4 KiB，另有 4 KiB 的零洞。两项统计都按逻辑字节计，范围复制也可能回退为缓冲读写。

[稀疏目标](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L393-L456) · [复制实现](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L61-L108) · [清零测试](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose_test.go#L70-L109) · [来源测试](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose_test.go#L143-L244) · [指标口径](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/tools/incremental-memory-test/README.md#L34-L45)

#### 2.13.8 发布前如何消除对上一代的依赖

宿主把临时捕获材料和已有完整文件合成一个全新的目录。这里有两类信息要分开看，生成 G2 用到的来源说明，以及以后仅靠 G2 就能读到的实际数据。

```mermaid
flowchart TD
    A["本次内核状态与页元数据"] --> S["checkpoint.img 与 pages_meta.img"]
    B["紧凑页流、继承区间、旧页文件"] --> M["完整 pages.img"]
    C["冻结层、Origin、Head"] --> F["各个完整 filestore-N"]
    F --> V["校验逻辑视图，清除 Delta"]
    S --> X["完成各文件写入并同步"]
    M --> X
    V --> X
    X --> Y["写入并同步 manifest.json"]
    Y --> T["同步暂存目录"]
    T --> R["原子重命名为 G2/runsc"]
    R --> P["同步父目录，确认持久化"]
    P --> Q["在线保存再提交新 Head"]
```

**哪些材料只在保存时使用。** `memory-delta.json` 的父代和偏移仅用于合成。文件侧在 `verifyComposedRoot` 中检查采样指纹，成功后执行 `e.Delta = nil`。冻结文件和范围说明可留给运行中的 Sentry 加速下次保存，无需放入发布目录。

**清单里有什么。** `ImageManifest` v2 包含本代 ID、各流的长度、挂载身份、filestore 数据区间与统计。数据区间描述本代文件中的数据位置，清单中没有指向其他代的路径或父代链。

**可见和持久之间。** 目录重命名让完整目录一次可见。若随后同步父目录失败，代码报告目录已经可见但同步未完成，也不会把运行实例的跟踪基线推进到该代。

[组装输出](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L359-L454) · [清除 Delta](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/compose.go#L548-L595) · [清单字段](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/checkpoint_head.go#L209-L249) · [目录发布](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L298-L316) · [提交确认](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L318-L335)

#### 2.13.9 只给 G2，怎样恢复并继续保存

恢复进程从 G2 自己的目录打开文件。内存可以按需读取，文件系统可以新建本地可写层。即使一直没有访问某些冷页，它们的数据来源也已经在 G2 内确定。

```mermaid
flowchart TD
    I["只打开 G2/runsc"] --> V["校验 manifest.json 和文件"]
    V --> C["checkpoint.img"]
    V --> M["pages_meta.img 和 pages.img"]
    V --> F["各个 filestore-N"]
    C --> S["恢复内核对象和进程状态"]
    M --> P["重建匿名页布局，按需调页"]
    F --> O["按挂载身份绑定只读 Origin"]
    O --> L["新实例创建自己的可写层"]
    S --> B["新沙箱从 G2 继续运行"]
    P --> B
    L --> B
    B --> H["以 G2 为新基线，可继续生成 G3"]
```

**从恢复入口核对。** `restoreImage` 只在选定的目录打开文件。`unpackImage` 核对版本、文件数量和大小、资源身份、数据区间与采样指纹，遇到还带有 `Delta` 的已发布 filestore 会直接报错。

**独立恢复的边界。** 仍需匹配的运行时、兼容的 OCI 配置、不可变底层文件系统及约定的外部资源。运行实例可能还持有旧文件用于懒读取或下次保存，回收时仍须尊重这些引用。首尾各最多 4 KiB 的指纹只用于抽样检查。

**如何验证。** 仓库的 `automatic.py` 先删除 G0，再从 G1 恢复两个实例。随后移除 G1、生成并移除 G2，最后停止源实例并单独恢复 G3。这是测试脚本描述的验证路径。本导读依据固定版本源码，图中数值为演算示例。

[打开文件](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/sandbox/automatic.go#L63-L97) · [恢复校验](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/checkpoint_head.go#L316-L368) · [建立基线](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/runsc/boot/controller.go#L767-L799) · [重建布局](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/pgalloc/save_restore.go#L1564-L1597) · [采样指纹](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/pkg/sentry/checkpoint/filestore_snapshot.go#L443-L482) · [跨代测试](https://github.com/akernel-dev/gvisor/blob/eecdd612721172d0198e1bbf6a4a81bd9f3af4d5/tools/incremental-memory-test/automatic.py#L175-L218)

<!-- prettier-ignore-end -->
