---
title: sandboxd 如何避免重复扣减存储容量？从资源上报到 adxlet 调度准入
description: 以 100 GiB 磁盘和两倍超配为例，对比 sandboxd 的两版容量上报方案，解释 adxlet 如何计算预留额度，以及磁盘压力监控为何无法阻止已有沙箱写满磁盘。
kind: article
lang: zh-CN
publishedAt: '2026-12-26'
topics:
  - agent-infrastructure
  - linux-systems
projects:
  akernel:
    workType: architecture
    repositories: [sandboxd, agent-dx, akernel]
    components: [storage, control-plane]
sources:
  - label: 'sandboxd PR #163 · 存储超配与空间检查方案（已关闭）'
    url: https://github.com/inclusionAI/sandboxd/pull/163
    revision: 497e9e85773b8520e3a8c5cc260316eede1e5962
  - label: 'sandboxd PR #179 · 修正逻辑存储容量上报'
    url: https://github.com/inclusionAI/sandboxd/pull/179
    revision: cba55f49128fa77f4a74b5e9e2d215f4f6b802e8
  - label: 'Agent DX · adxlet 资源预留与磁盘压力监控'
    url: https://github.com/openJiuwen-ai/agent-dx/blob/f0bbe4a454cedd239a167764a22f1249be3c5ee5/platform/adxlet/src/resources.rs
    revision: f0bbe4a454cedd239a167764a22f1249be3c5ee5
  - label: 'AKernel PR #262 · 引入容量上报修正'
    url: https://github.com/inclusionAI/AKernel/pull/262
    revision: d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b
---

<style>
  [data-reading-theme='dark'] .mermaid-diagram .cluster > rect[style*='fill:'] {
    fill-opacity: 0.14;
  }
</style>

<!-- prettier-ignore-start -->

## 第 1 章 PR #163 的存储超分与三层保护机制

[PR #163](https://github.com/inclusionAI/sandboxd/pull/163) 核心解决的是一个**存储资源被重复扣减，导致节点提前停止接收新沙箱**的问题。

> **历史方案**　PR #163 已关闭，未合并。本章以关闭前的最后一次提交 [`497e9e8`](https://github.com/inclusionAI/sandboxd/commit/497e9e85773b8520e3a8c5cc260316eede1e5962) 为准。第 3 章介绍实际合并的 [PR #179](https://github.com/inclusionAI/sandboxd/pull/179)，其中只保留了容量上报的修正和相应的回归测试。

---

### 1.1 存储资源与超分模型

假设一个节点有 100 GiB 的物理磁盘，配置了 2 倍超配（Overcommit，也称超分）。

那么它可以对外提供 200 GiB 的逻辑存储容量。

```mermaid
flowchart TB
    A[物理磁盘 100 GiB]
    B[超配比例 2x]
    C[逻辑存储容量 200 GiB]

    A --> B --> C

    C --> D[Sandbox A<br/>预留 40 GiB]
    C --> E[Sandbox B<br/>预留 40 GiB]
    C --> F[Sandbox C<br/>预留 40 GiB]
    C --> G[剩余可预留<br/>80 GiB]

    D --> H[实际写入 10 GiB]
    E --> I[实际写入 20 GiB]
    F --> J[实际写入 25 GiB]

    H --> K[实际占用 55 GiB]
    I --> K
    J --> K

    K --> L[物理剩余 45 GiB]

    style C fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style G fill:#dcfce7,stroke:#16a34a,color:#14532d
    style L fill:#fef3c7,stroke:#d97706,color:#78350f
```

这里需要区分四个概念。

| 概念 | 数值 | 含义 |
|---|---:|---|
| Capacity | 200 GiB | 节点允许承诺的逻辑总容量 |
| Reservation | 120 GiB | 已经承诺给沙箱的额度 |
| Remaining Budget | 80 GiB | 剩余调度预算，逻辑总容量减去已预留额度 |
| Physical Available | 45 GiB | 文件系统当前真实可用空间 |

**为什么允许预留 120 GiB，超过物理磁盘的 100 GiB？**

因为沙箱的可写层可以采用稀疏文件（Sparse File）等按需分配机制。申请 40 GiB 的可写层，并不意味着立刻消耗 40 GiB 的物理磁盘。

这也是存储超配能够成立的基础。

---

### 1.2 原有架构与重复扣减问题

#### 1.2.1 sandboxd 和 adxlet 的职责分工

- **sandboxd** 负责管理沙箱、采集节点资源、提供运行时能力。
- **adxlet** 负责根据节点容量和已经预留的资源，判断能否继续接收新的沙箱。

```mermaid
flowchart TB
    subgraph Node["Worker Node"]
        subgraph Sandboxd["sandboxd"]
            FS[(Filestore<br/>ext4 / XFS)]
            VM[VolumeManager]
            RM[ResourceManager]
            API["HTTP /resource"]

            FS -->|statfs| VM
            VM --> RM
            RM --> API
        end

        subgraph Adxlet["adxlet"]
            RC[资源采集]
            LEDGER[资源预留账本]
            ADMISSION[Admission<br/>调度准入判断]

            RC --> ADMISSION
            LEDGER --> ADMISSION
        end

        API -->|Unix Socket| RC
    end

    NEW[新沙箱申请] --> ADMISSION
    ADMISSION -->|通过| START[sandboxd Start]
    ADMISSION -->|拒绝| REJECT[停止接收新请求]

    style API fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style LEDGER fill:#fef3c7,stroke:#d97706,color:#78350f
```

adxlet 的磁盘预算判断可以简化为：

```text
已预留容量 + 新申请容量 <= 节点上报容量
```

#### 1.2.2 重复扣减是如何产生的？

**问题出在 sandboxd 原来上报的 `storage` 字段。**

```text
storage = 物理空闲空间 × 超分比例
        = 45 × 2
        = 90 GiB
```

而 adxlet 已经记录了 120 GiB 的资源预留。

```text
剩余可分配额度 = max(storage - reserved, 0)
              = max(90 - 120, 0)
              = 0 GiB
```

```mermaid
flowchart TB
    A[沙箱申请存储资源]

    A --> B[adxlet 记录预留额度<br/>120 GiB]
    A --> C[沙箱实际运行并写入磁盘]

    C --> D[物理剩余空间下降<br/>45 GiB]
    D --> E[sandboxd 上报 storage<br/>45 × 2 = 90 GiB]

    B --> F{adxlet 判断资源}
    E --> F

    F --> G["已预留 120 GiB<br/>大于上报容量 90 GiB"]

    G --> H[DiskOvercommit]
    H --> I[节点停止接收新沙箱]

    style E fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style G fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style I fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

同一批沙箱产生了两次影响。

1. 申请资源时，adxlet 已经扣减了预留额度。
2. 实际写入时，sandboxd 上报的容量又随之减少。

更严重的是，超配比例还会放大第二次扣减。在 2 倍超配下，每写入 1 GiB，调度器看到的容量就会减少 2 GiB。

最终出现一个反直觉的现象。

**节点明明还有 45 GiB 物理空间，却连一个新的 4 GiB 沙箱都无法接收。**

---

### 1.3 VolumeManager 的三个存储指标

作者将磁盘资源拆分成三个独立的指标。

[对应源码 · pkg/volumemanager/module.go](https://github.com/inclusionAI/sandboxd/blob/497e9e85773b8520e3a8c5cc260316eede1e5962/pkg/volumemanager/module.go#L39-L59)

```go
type EphemeralStorageStats struct {
    LogicalCapacityBytes   uint64
    LogicalAvailableBytes  uint64
    PhysicalAvailableBytes uint64
}
```

| 字段 | 计算方式 | 示例值 | 用途 |
|---|---|---:|---|
| `LogicalCapacityBytes` | `Blocks × Bsize × ratio` | 200 GiB | 调度容量 |
| `LogicalAvailableBytes` | `Bavail × Bsize × ratio` | 90 GiB | 可用空间观测 |
| `PhysicalAvailableBytes` | `Bavail × Bsize` | 45 GiB | 磁盘不足保护 |

其中 `Blocks`、`Bavail` 和 `Bsize` 来自 Linux `statfs`。

---

### 1.4 ResourceManager 的容量上报逻辑

核心改动是将**逻辑总容量**和**实时可用容量**拆分成两个独立的字段。

```mermaid
flowchart TB
    FS[(Filestore<br/>总量 100 GiB · 剩余 45 GiB)]

    FS --> VM[VolumeManager<br/>EphemeralStorageStats]

    VM -->|总量 × 2| C[LogicalCapacityBytes<br/>200 GiB]
    VM -->|剩余 × 2| A[LogicalAvailableBytes<br/>90 GiB]
    VM -->|保留原始值| P[PhysicalAvailableBytes<br/>45 GiB]

    C --> RM[ResourceManager]
    A --> RM
    P -->|物理空间下限检查| RM

    RM --> API["/resource"]

    API --> S["storage<br/>200 GiB"]
    API --> SA["storage_available<br/>90 GiB"]

    S --> ADX[adxlet 调度预算]
    SA --> OBS[实时资源观测]

    P --> GUARD[sandboxd 启动准入检查]

    style C fill:#dcfce7,stroke:#16a34a,color:#14532d
    style S fill:#dcfce7,stroke:#16a34a,color:#14532d
    style A fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style SA fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style P fill:#fef3c7,stroke:#d97706,color:#78350f
```

[对应源码 · pkg/resourcemanager/module.go](https://github.com/inclusionAI/sandboxd/blob/497e9e85773b8520e3a8c5cc260316eede1e5962/pkg/resourcemanager/module.go#L325-L344)

- `storage` 提供给调度器，表示正常情况下的逻辑总容量。
- `storage_available` 提供最近一次采样的逻辑余量，供资源观测使用。

这里还有一个重要细节，**整个 PR 不需要修改 adxlet 的预算计算逻辑**。修改 sandboxd 的上报语义即可修复重复扣减。

---

### 1.5 修改前后的调度结果对比

假设现在申请一个新的 4 GiB 沙箱。

```mermaid
flowchart TB
    W["已有沙箱继续写入<br/>物理可用从 90 降到 45 GiB"]

    W --> OLD["旧版按空闲量上报<br/>storage = 45 × 2 = 90 GiB"]
    W --> NEW["新版按总容量上报<br/>storage = 100 × 2 = 200 GiB"]

    OLD --> P["已预留 120 GiB<br/>超出上报值 30 GiB"]
    NEW --> Q["已预留 120 GiB<br/>还能预留 80 GiB"]

    P --> DENY["拒绝新增 4 GiB"]
    Q --> OK["磁盘预算通过<br/>预留后还剩 76 GiB"]

    style OLD fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style P fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style DENY fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style NEW fill:#dcfce7,stroke:#16a34a,color:#14532d
    style Q fill:#dcfce7,stroke:#16a34a,color:#14532d
    style OK fill:#dcfce7,stroke:#16a34a,color:#14532d
```

下表只比较磁盘预算，假设其他准入条件均满足。

**新增 4 GiB 的磁盘预算检查**

物理总量 100 GiB · 超配 2 倍 · 已预留 120 GiB · 需 124 GiB

| 物理可用 | 修改前 | #163 更新版 | #163 的 `storage_available` |
|---|---|---|---:|
| 写入前 90 GiB<br>物理可用 ≥ 64 MiB | `storage` 180 GiB<br>可再预留 60 GiB<br>✓ 通过 | `storage` 200 GiB<br>可再预留 80 GiB<br>✓ 通过 | 180 GiB |
| 写入后 45 GiB<br>物理可用 ≥ 64 MiB | `storage` 90 GiB<br>可再预留 0 GiB<br>× 拒绝 | `storage` 200 GiB<br>可再预留 80 GiB<br>✓ 通过 | 90 GiB |
| 恰好 64 MiB<br>物理可用 ≥ 64 MiB | `storage` 128 MiB<br>可再预留 0 GiB<br>× 拒绝 | `storage` 200 GiB<br>可再预留 80 GiB<br>✓ 通过 | 128 MiB |
| 仅剩 32 MiB<br>物理可用 &lt; 64 MiB | `storage` 64 MiB<br>可再预留 0 GiB<br>× 拒绝 | `storage` 0 GiB<br>可再预留 0 GiB<br>× 拒绝 | 64 MiB |

即使已有的 Sandbox 继续写入数据，只要物理空间还满足最低要求，逻辑总容量就保持稳定。

**如果一直上报 200 GiB，而物理磁盘真的快满了怎么办？**

---

### 1.6 第一层保护 · 资源上报时检查物理空间

PR 增加了一个统一的[最小物理可用空间阈值](https://github.com/inclusionAI/sandboxd/blob/497e9e85773b8520e3a8c5cc260316eede1e5962/pkg/volumemanager/module.go#L28-L37)。

```go
const MinEphemeralStoragePhysicalFreeBytes = uint64(64 << 20)
```

即 **64 MiB**。

之所以设置这个阈值，是因为即使创建稀疏文件，文件系统初始化、元数据和 journal 仍然需要实际磁盘空间。

```mermaid
flowchart TB
    A[ResourceManager 定期采样]
    A --> B{存储样本是否有效}

    B -->|有效| C{物理可用空间<br/>至少 64 MiB}

    C -->|是| D["storage = 逻辑总容量<br/>storage_available = 逻辑余量"]
    C -->|否| E["storage = 0<br/>storage_available = 逻辑余量"]

    B -->|从未成功采样| F[省略两个存储字段]
    B -->|曾成功但已过期| G["storage = 0<br/>省略 storage_available"]

    D --> H[正常调度]
    E --> I[阻止新增正数磁盘预留]
    G --> I

    style D fill:#dcfce7,stroke:#16a34a,color:#14532d
    style E fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style G fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

**阈值以物理可用空间为准**

假设物理剩余 32 MiB，超配比例为 2。

虽然逻辑剩余有 64 MiB，但物理空间仍然低于阈值，因此 `storage` 会被置为 0。

**磁盘空间恢复后自动恢复容量**

当物理可用空间重新达到 64 MiB 时，重新上报完整逻辑容量。

---

### 1.7 第二层保护 · 启动时重新检查物理余量

仅仅在 `/resource` 上报时检查还不够。

因为调度决策和真正启动沙箱之间存在时间差，尤其是 runsc 的 checkpoint restore 可能需要排队。

```mermaid
sequenceDiagram
    participant A as adxlet
    participant R as ResourceManager
    participant S as sandboxd Start
    participant V as VolumeManager
    participant RT as Runtime

    A->>R: 查询 /resource
    R-->>A: storage = 200 GiB
    A->>A: 预留预算检查通过

    A->>S: Start 请求

    S->>S: 校验静态参数
    S->>S: 等待 Restore 并发名额

    Note over S,V: 等待期间其他沙箱持续写入
    Note over S,V: 物理空间从 512 MiB 降至 1 MiB

    S->>S: 等待 Runtime 就绪
    S->>V: 重新读取物理可用空间
    V-->>S: PhysicalAvailableBytes

    alt 物理空间低于 64 MiB
        S-->>A: ResourceExhausted
    else 物理空间充足
        S->>S: ValidateStartRequest
        S->>S: ReserveID
        S->>RT: 启动或恢复沙箱
        RT-->>S: 返回结果
        S-->>A: StartResponse
    end
```

[对应源码 · internal/server/server.go](https://github.com/inclusionAI/sandboxd/blob/497e9e85773b8520e3a8c5cc260316eede1e5962/internal/server/server.go#L1647-L1688)

磁盘空间检查的执行顺序如下。

- 获得恢复并发名额之后。
- Runtime 就绪之后。
- 请求运行时校验和预留 Sandbox ID 之前。

并且配置了 filestore 的以下运行时，即使没有显式指定可写层大小，也会执行检查。

| Runtime | 默认可写层也检查物理空间 |
|---|---|
| runsc | ✅ |
| runc | ✅ |
| Firecracker | ✅ |
| Firecracker PVM | ✅ |
| Kata | 无此项检查 |

这保证了即使调度器使用了旧的资源快照，sandboxd 也能在实际启动时进行保护。

---

### 1.8 第三层保护 · Firecracker 恢复时检查目标空间

**64 MiB 是最低启动水位，无法保证每次启动所需的实际磁盘空间都能得到满足。**

以 Firecracker v2 checkpoint 恢复为例。

- 物理剩余空间为 96 MiB。
- Firecracker checkpoint 的可写层镜像为 256 MiB。
- 调度预算充足。
- 96 MiB 大于 64 MiB，启动检查通过。

此时是否能够恢复成功，取决于底层文件系统是否支持 Reflink。

#### 1.8.1 v2 镜像的 Reflink 恢复

```mermaid
flowchart TB
    subgraph XFS["XFS · 支持 Reflink"]
        A[Checkpoint Overlay<br/>256 MiB]
        B[Restored Overlay<br/>256 MiB]

        A --> C[(共享物理数据块)]
        B --> C

        B -->|后续发生写入| D[(新增独立数据块)]
    end

    style C fill:#dcfce7,stroke:#16a34a,color:#14532d
    style D fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
```

通过 `FICLONE` 创建写时复制副本，初始阶段可以共享已有数据块。

因此，即使只剩 96 MiB 空间，也有可能成功恢复一个 256 MiB 的镜像。

#### 1.8.2 v2 镜像完整复制前的空间检查

如果文件系统不支持 Reflink，或源文件和目标文件跨设备，恢复流程会退回 `io.Copy`。完整复制可能将稀疏文件中的空洞也写入磁盘，需要按源文件的完整大小评估空间。

```mermaid
flowchart TB
    A[Firecracker v2 Restore]
    A --> B[创建目标 Overlay]
    B --> C{尝试 FICLONE}

    C -->|成功| D[共享数据块]
    C -->|不支持或跨设备| E[Fstatfs 获取目标物理余量]
    C -->|其他错误| ERR[返回对应错误]

    E --> F{物理余量是否足以<br/>复制完整源文件}

    F -->|否| G[删除目标文件]
    G --> H[ResourceExhausted]

    F -->|是| I[io.Copy 完整复制]

    I -->|成功| J[继续恢复]
    I -->|ENOSPC 或 EDQUOT| G
    D --> J

    style D fill:#dcfce7,stroke:#16a34a,color:#14532d
    style E fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style H fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style J fill:#dcfce7,stroke:#16a34a,color:#14532d
```

[对应源码 · pkg/runtime/firecracker/reflink.go](https://github.com/inclusionAI/sandboxd/blob/497e9e85773b8520e3a8c5cc260316eede1e5962/pkg/runtime/firecracker/reflink.go#L73-L192)

这个设计保留了 Reflink 的性能优势，同时处理完整复制时的空间风险。

以下是 v2 恢复路径在真实文件系统上的验证结果。

| 测试场景 | 结果 |
|---|---|
| XFS，剩余 96 MiB，恢复 256 MiB 镜像 | Reflink 成功 |
| ext4，剩余 96 MiB，恢复 256 MiB 镜像 | 复制前拒绝 |
| 检查通过后磁盘被其他写入占满 | 返回 ResourceExhausted，清理副本 |
| 释放空间后重新恢复 | 成功 |

#### 1.8.3 v1 归档解包前的空间检查

#163 的最后一次更新处理了[评审中提出的 v1 归档恢复问题](https://github.com/inclusionAI/sandboxd/pull/163#discussion_r5053388644)。解包可写层时，普通镜像按完整逻辑大小检查，稀疏镜像按归档中实际存储的数据区段总长度检查。

[归档解包逻辑](https://github.com/inclusionAI/sandboxd/blob/497e9e85773b8520e3a8c5cc260316eede1e5962/pkg/runtime/firecracker/checkpoint.go#L327-L395)与 v2 完整复制共用[目标文件系统空间检查](https://github.com/inclusionAI/sandboxd/blob/497e9e85773b8520e3a8c5cc260316eede1e5962/pkg/runtime/firecracker/reflink.go#L153-L192)。如果可用空间不足，或写入时遇到 `ENOSPC`、`EDQUOT`，恢复会返回 `ResourceExhausted`。

---

### 1.9 存储采样失败与过期处理

ResourceManager [首次同步采集](https://github.com/inclusionAI/sandboxd/blob/497e9e85773b8520e3a8c5cc260316eede1e5962/pkg/resourcemanager/module.go#L215-L233)，之后默认每 5 秒刷新一次。最近一次成功的存储采样在 30 秒内有效。CPU 和内存采样成功不会延长存储数据的有效期。

```mermaid
stateDiagram-v2
    state "尚无有效采样" as Init
    state "正常上报容量" as Healthy
    state "使用最近一次成功采样" as Cached
    state "采样过期，容量置零" as Stale
    state "物理空间不足，容量置零" as LowDisk

    [*] --> Init
    Init --> Healthy: 采集成功且空间充足
    Init --> LowDisk: 采集成功但空间不足

    Healthy --> Cached: 采集失败
    Cached --> Healthy: 采集恢复且空间充足
    Cached --> LowDisk: 采集恢复但空间不足
    Cached --> Stale: 采样年龄达到 30 秒
    LowDisk --> Stale: 采样年龄达到 30 秒

    Healthy --> LowDisk: 空闲低于 64 MiB
    LowDisk --> Healthy: 空间恢复
    Stale --> Healthy: 采集恢复且空间充足
    Stale --> LowDisk: 采集恢复但空间不足
```

[存储采样失败时](https://github.com/inclusionAI/sandboxd/blob/497e9e85773b8520e3a8c5cc260316eede1e5962/pkg/resourcemanager/module.go#L635-L659)，[`/resource` 返回的字段](https://github.com/inclusionAI/sandboxd/blob/497e9e85773b8520e3a8c5cc260316eede1e5962/pkg/resourcemanager/module.go#L328-L344)取决于上一次成功采样的时间和物理余量。

| 状态 | storage | storage_available |
|---|---|---|
| 从未成功采集 | 省略 | 省略 |
| 正常采集，物理余量至少 64 MiB | 逻辑总容量 | 逻辑空闲量 |
| 短暂采集失败，样本仍有效 | 保留上次有效值 | 保留上次有效值 |
| 采样过期 | 0 | 省略 |
| 样本有效，物理余量低于 64 MiB | 0 | 逻辑空闲量 |

这样既可以容忍短暂的采集异常，也能避免调度器长期使用过期的容量数据。

---

### 1.10 整体架构与保护边界

下图汇总了 #163 更新版在资源上报、启动和恢复三个阶段的检查。

```mermaid
flowchart TB
    subgraph Physical["物理存储层"]
        FS[(Filestore<br/>ext4 / XFS)]
        STAT[statfs 文件系统统计]
        FS --> STAT
    end

    subgraph Volume["VolumeManager · 容量计算"]
        VM[EphemeralStorageStats]
        LC[逻辑总容量]
        LA[逻辑可用容量]
        PA[物理可用容量]

        VM --> LC
        VM --> LA
        VM --> PA
    end

    STAT --> VM

    subgraph Reporting["第一层 · 资源上报保护"]
        RM[ResourceManager]
        FRESH[采样有效期检查]
        FLOOR[64 MiB 物理下限]
        API["/resource"]

        RM --> FRESH --> FLOOR --> API
    end

    LC --> RM
    LA --> RM
    PA --> FLOOR

    subgraph Scheduling["adxlet · 调度层"]
        LEDGER[已预留资源账本]
        ADMISSION{磁盘预算充足}

        LEDGER --> ADMISSION
    end

    API -->|storage| ADMISSION
    API -->|storage_available| OBS[资源观测]

    subgraph Admission["第二层 · sandboxd 启动保护"]
        START[Start 请求]
        WAIT[等待恢复名额和运行时就绪]
        CHECK{重新检查物理空间}
        RESERVE[预留 Sandbox ID]

        START --> WAIT --> CHECK
        CHECK -->|充足| RESERVE
    end

    ADMISSION -->|通过| START
    ADMISSION -->|拒绝| BLOCK[拒绝调度]
    PA -.->|重新采样| CHECK
    CHECK -->|不足| FAIL[ResourceExhausted]

    subgraph Runtime["第三层 · Runtime 存储操作保护"]
        RT{运行时操作}
        NORMAL[普通可写层创建]
        V1[Firecracker v1 归档恢复]
        ARCHIVE{按归档数据量检查目标空间}
        FC[Firecracker v2 Restore]
        CLONE{Reflink}
        COPY{完整复制空间检查}
        RUN[继续运行沙箱]

        RT --> NORMAL --> RUN
        RT --> V1 --> ARCHIVE
        ARCHIVE -->|充足并解包成功| RUN
        RT --> FC --> CLONE
        CLONE -->|成功| RUN
        CLONE -->|不支持| COPY
        COPY -->|充足并复制成功| RUN
    end

    RESERVE --> RT
    COPY -->|不足或复制耗尽空间| FAIL
    ARCHIVE -->|不足或解包耗尽空间| FAIL

    style LC fill:#dcfce7,stroke:#16a34a,color:#14532d
    style LA fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style PA fill:#fef3c7,stroke:#d97706,color:#78350f
    style FAIL fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style RUN fill:#dcfce7,stroke:#16a34a,color:#14532d
```

| 层次 | 负责回答的问题 | 判断依据 |
|---|---|---|
| 调度层 | 节点还能承诺多少资源？ | 逻辑总容量 − 已预留额度 |
| 启动层 | 当前磁盘是否允许创建新的可写层？ | 实时物理可用空间 |
| 运行时层 | 当前具体存储操作能否完成？ | 操作实际需要的空间 |

**整个 PR 的目标是在提高节点存储利用率的同时，保留对物理磁盘耗尽风险的控制。**

它仍然不能保证超配情况下所有沙箱同时写满，也没有实现全局物理空间预留。生产环境仍需要配合磁盘压力监控和合理的超配比例。

## 第 2 章 多个 Sandbox 并发写入与 adxlet 磁盘压力监控

**多个 Sandbox 同时写入，确实可能把物理磁盘打满。即使开启了 adxlet 的磁盘压力监控，这种风险依然存在。**

原因在于，adxlet 的磁盘压力机制主要控制新 Sandbox 的调度准入，已经运行的 Sandbox 仍然可以继续写入。

我结合 [sandboxd PR #163](https://github.com/inclusionAI/sandboxd/pull/163)、adxlet 源码以及 AKernel 的部署配置，分几个阶段说明。

---

### 2.1 多个 Sandbox 同时写入会发生什么？

沿用第 1 章的例子，三个 Sandbox 各预留 40 GiB，合计 120 GiB。节点还有 80 GiB 逻辑预算，物理磁盘总容量为 100 GiB。

假设三个 Sandbox 都在持续写入数据，且 adxlet 已开启磁盘压力监控。

```mermaid
flowchart TB
    A["Sandbox A<br/>额度 40 GiB<br/>已写 30 GiB"]
    B["Sandbox B<br/>额度 40 GiB<br/>已写 30 GiB"]
    C["Sandbox C<br/>额度 40 GiB<br/>已写 30 GiB"]

    A --> FS
    B --> FS
    C --> FS

    FS[("共享 Filestore<br/>100 GiB 已使用 90 GiB")]

    FS --> P["adxlet 检测到 90% 使用率"]
    P --> STOP["停止接收新 Sandbox"]

    FS --> W["已有 Sandbox 继续写入"]

    W --> A1["A 再写 4 GiB"]
    W --> B1["B 再写 4 GiB"]
    W --> C1["C 再写 4 GiB"]

    A1 --> FULL
    B1 --> FULL
    C1 --> FULL

    FULL["合计需要 102 GiB<br/>物理容量只有 100 GiB"]

    FULL --> ERR["磁盘耗尽<br/>部分写入失败"]

    style FS fill:#fef3c7,stroke:#d97706,color:#78350f
    style STOP fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style FULL fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style ERR fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

注意这个场景：

**每个 Sandbox 都没有超过自己的 40 GiB 限额，但整个节点已经没有足够的物理空间。**

这就是存储超配需要承担的核心风险。

---

### 2.2 adxlet 的磁盘压力监控是如何工作的？

adxlet 实际上有两套相互独立的资源判断机制。

- **Resource Ledger**，管理已经承诺给 Sandbox 的资源额度。
- **PressureGate**，监控节点真实的物理资源使用情况。

```mermaid
flowchart TB
    FS[(物理文件系统)]

    subgraph Sandboxd["sandboxd"]
        VM[VolumeManager]
        RM[ResourceManager]
        API["/resource<br/>storage = 200 GiB"]

        VM --> RM --> API
    end

    subgraph Adxlet["adxlet"]
        subgraph Ledger["逻辑容量检查"]
            CAP[节点逻辑容量]
            USED[已预留资源]
            FIT{预算是否充足}

            CAP --> FIT
            USED --> FIT
        end

        subgraph Pressure["物理压力检查"]
            SAMPLE["statvfs<br/>直接采样磁盘"]
            USAGE[计算物理使用率]
            GATE{PressureGate}

            SAMPLE --> USAGE --> GATE
        end

        FIT --> ADMISSION{允许新分配}
        GATE --> ADMISSION

        ADMISSION -->|允许| ACCEPT[接受新 Sandbox]
        ADMISSION -->|拒绝| BLOCK[停止接单]
    end

    FS -->|statfs| VM
    FS -->|独立采样| SAMPLE
    API --> CAP

    BLOCK --> REPORT["accepting_allocations = false"]
    REPORT --> CO[Coordinator]

    style Ledger fill:#eff6ff,stroke:#3b82f6,color:#1e3a8a
    style Pressure fill:#fff7ed,stroke:#f97316,color:#7c2d12
    style ACCEPT fill:#dcfce7,stroke:#16a34a,color:#14532d
    style BLOCK fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

这里有一个非常关键的设计。

**adxlet 的磁盘压力监控不会依赖 sandboxd 上报的 `storage_available`，它会直接调用 `statvfs` 查询配置路径所在的文件系统。**

其使用率计算方式可以简化为：

```text
物理使用率 = (总容量 - 实际可用容量) / 总容量 × 100%
```

这个计算不会乘以超配比例。

因此，即使 sandboxd 仍然对外发布 200 GiB 逻辑容量，adxlet 也可以因为物理磁盘使用率过高而停止接单。

对应源码：

- [磁盘 statvfs 采样](https://github.com/openJiuwen-ai/agent-dx/blob/f0bbe4a454cedd239a167764a22f1249be3c5ee5/platform/adxlet/src/resources.rs#L295-L319)
- [PressureGate 判断逻辑](https://github.com/openJiuwen-ai/agent-dx/blob/f0bbe4a454cedd239a167764a22f1249be3c5ee5/platform/adxlet/src/resources.rs#L570-L590)
- [adxlet 准入检查](https://github.com/openJiuwen-ai/agent-dx/blob/f0bbe4a454cedd239a167764a22f1249be3c5ee5/platform/adxlet/src/lib.rs#L603-L652)

---

### 2.3 磁盘达到多少会停止调度？

adxlet 启用磁盘压力监控后，默认使用高低水位机制（Hysteresis）。

| 配置 | 默认值 | 作用 |
|---|---:|---|
| `disk_high_percent` | 90% | 达到高水位停止接单 |
| `disk_low_percent` | 80% | 降至低水位允许恢复 |
| `memory_high_percent` | 90% | 内存压力高水位 |
| `memory_low_percent` | 80% | 内存压力低水位 |

[对应配置源码](https://github.com/openJiuwen-ai/agent-dx/blob/f0bbe4a454cedd239a167764a22f1249be3c5ee5/platform/adxlet/src/resources.rs#L404-L420)

#### 2.3.1 压力状态机

下面假设只有磁盘压力参与判断，采样持续成功。

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Normal

    state "Normal<br/>正常接单" as Normal
    state "High<br/>停止新分配" as High

    Normal --> High : 使用率 ≥ 90%
    High --> Normal : 使用率 ≤ 80%

    Normal --> Normal : 使用率低于 90%
    High --> High : 使用率仍高于 80%
```

为什么需要两个阈值？

假设磁盘使用率一直在 89% 和 91% 之间波动。如果只设置一个阈值，节点就会频繁地停止和恢复接单。

使用高低水位后，必须释放足够的空间，节点才重新参与调度。

#### 2.3.2 完整变化过程

| 时间 | 磁盘使用率 | adxlet 状态 | 新 Sandbox |
|---|---:|---|---|
| T0 | 55% | Normal | ✅ 允许 |
| T1 | 85% | Normal | ✅ 允许 |
| T2 | 90% | High | ❌ 拒绝 |
| T3 | 95% | High | ❌ 拒绝 |
| T4 | 100% | High | ❌ 拒绝 |
| T5 | 85% | High | ❌ 仍然拒绝 |
| T6 | 80% | Normal | ✅ 恢复 |

注意 T1 和 T5，虽然磁盘使用率都是 85%，但节点准入状态不同。

如果同时启用了内存压力监控，还需要内存也回到其低水位，才能解除压力限制。

---

### 2.4 达到 90% 后，已有 Sandbox 会被暂停吗？

**默认不会。**

adxlet 检测到磁盘压力后，首先执行以下操作。

```mermaid
sequenceDiagram
    participant SB as 已有 Sandbox
    participant FS as Filestore
    participant ADX as adxlet
    participant CO as Coordinator
    participant New as 新 Sandbox 请求

    SB->>FS: 持续写入
    ADX->>FS: 周期性 statvfs
    FS-->>ADX: 使用率 91%

    ADX->>ADX: PressureGate 关闭
    ADX->>ADX: 设置 DiskPressure

    ADX->>CO: 心跳上报 accepting_allocations=false

    New->>CO: 创建新 Sandbox
    CO->>CO: 跳过该节点，寻找其他节点

    Note over SB,FS: 已有 Sandbox 仍然可以继续写入

    SB->>FS: 写入更多数据
    FS-->>SB: 写入成功，使用率 98%

    SB->>FS: 再次写入
    FS-->>SB: 空间耗尽，写入失败

    ADX->>FS: 下一轮压力采样
    FS-->>ADX: 使用率 100%
    ADX->>CO: 维持停止接单状态
```

并且存在两道调度保护。

1. adxlet 本地拒绝新的资源预留，返回 `NoCapacity`。
2. 通过心跳向 Coordinator 上报 `accepting_allocations=false`，让调度器跳过该节点。

即使 Coordinator 尚未收到最新心跳，本地准入检查仍可以拒绝新的分配。

但是，这两道保护都没有限制已有 Sandbox 的磁盘写入速率。

---

### 2.5 adxlet 还有一个可选的 Pressure Pause 机制

这里值得特别关注。adxlet 已经实现了压力触发的自动暂停能力。

[对应源码 · pressure_pause.rs](https://github.com/openJiuwen-ai/agent-dx/blob/f0bbe4a454cedd239a167764a22f1249be3c5ee5/platform/adxlet/src/pressure_pause.rs#L6-L46)

默认配置如下。

```yaml
pressure:
  pause:
    enabled: false
    min_idle_seconds: 300
    freshness_seconds: 90
    budget: 1
    in_flight_cap: 1
```

如果启用，处理流程如下。

```mermaid
flowchart TB
    HIGH[检测到节点资源高压]

    HIGH --> STOP[停止新 Sandbox 分配]
    HIGH --> ENABLE{启用了 Pressure Pause}

    ENABLE -->|否| KEEP[已有 Sandbox 继续运行]

    ENABLE -->|是| FRESH{压力样本有效且新鲜}
    FRESH -->|否| KEEP
    FRESH -->|是| RUNNING{Sandbox 正在运行}

    RUNNING -->|是| IDLE{满足空闲条件}
    RUNNING -->|否| SKIP[跳过]

    IDLE -->|否| KEEP
    IDLE -->|是| POLICY{配置了 IdleAction Pause}

    POLICY -->|否| SKIP
    POLICY -->|是| BUDGET{暂停预算和并发名额充足}

    BUDGET -->|否| SKIP
    BUDGET -->|是| PAUSE[尝试自动 Pause]

    PAUSE --> CHECKPOINT[生成 Checkpoint]
    CHECKPOINT --> RELEASE[成功后释放运行时资源]

    style STOP fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style PAUSE fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style RELEASE fill:#dcfce7,stroke:#16a34a,color:#14532d
```

[自动暂停的具体判断逻辑](https://github.com/openJiuwen-ai/agent-dx/blob/f0bbe4a454cedd239a167764a22f1249be3c5ee5/platform/adxlet/src/controller/events.rs#L585-L656)

这个机制有几个限制。

- 默认关闭。
- 默认要求至少空闲 300 秒。
- 只处理符合暂停生命周期策略的环境。
- 默认每个观测窗口只允许发起一次压力暂停。
- 默认最多同时执行一个压力暂停。

还有一个容易忽略的问题，**Checkpoint 本身也可能需要额外磁盘空间。**

如果 Checkpoint 保存在当前压力过高的本地磁盘，即使暂停成功，也不一定能释放足够的物理磁盘空间，甚至可能在生成 Checkpoint 时就因为磁盘不足而失败。

因此，Pressure Pause 无法保证解决多个活跃 Sandbox 同时大量写入的问题。

---

### 2.6 如果最终真的把磁盘写满了呢？

此时需要区分新请求和已有 Sandbox。下图以 #163 更新版为例，假设 adxlet 已开启磁盘压力监控并覆盖 filestore。#179 在磁盘写满时的上报行为见第 3.4 节，关闭压力监控时的启动路径见第 3.6 节。

```mermaid
flowchart TB
    FULL[(物理磁盘使用率 100%)]

    FULL --> ADX[adxlet 已开启磁盘压力监控]
    FULL --> SD["sandboxd · #163 方案"]
    FULL --> EXIST[已有 Sandbox]

    ADX --> PRESS[DiskPressure]
    PRESS --> BLOCK[停止接收新分配]

    SD --> RESOURCE["/resource<br/>storage = 0"]
    SD --> START[依赖 filestore 的 Start 物理空间检查]
    START --> RPC[ResourceExhausted]

    EXIST --> READ[读取已有文件]
    EXIST --> WRITE[写入或扩展文件]
    EXIST --> CP[生成 Checkpoint]

    READ --> ROK[通常仍可读取]
    WRITE --> WERR[可能出现 ENOSPC<br/>短写或 I/O 错误]
    CP --> CPERR[可能因空间不足失败]

    WERR --> APP[应用异常、任务失败<br/>部分进程可能退出]

    style FULL fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style WERR fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style RPC fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style APP fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style ROK fill:#dcfce7,stroke:#16a34a,color:#14532d
```

具体影响如下。

| 操作 | 可能出现的结果 |
|---|---|
| 创建新 Sandbox | 调度拒绝或 `ResourceExhausted` |
| 已有 Sandbox 创建文件 | 空间不足，可能失败 |
| 已有 Sandbox 扩展文件 | `ENOSPC`、短写或运行时 I/O 错误 |
| 已有 Sandbox 读取文件 | 通常仍能读取 |
| Checkpoint | 可能失败 |
| Restore | 可能被空间检查拒绝 |
| 其他共享该文件系统的 Sandbox | 同样可能受到影响 |

不同 Runtime 都可能受到影响。Firecracker 的 Guest 文件系统和宿主机之间还有虚拟块设备层，Guest 内部观察到的错误不一定直接是 `ENOSPC`。

#### 2.6.1 实际验证

我在本地创建了一个隔离的 1 GiB ext4 文件系统，让三个独立进程向不同文件并发写入。

| 测试阶段 | 物理使用率 | 测试结果 |
|---|---:|---|
| 开始并发写入 | 90% | 剩余约 90 MiB |
| 三个进程持续写入 | 100% | 三个进程均遇到 `ENOSPC` |
| 释放 140 MiB | 85% | 物理空间已经恢复一部分 |
| 累计释放 200 MiB | 79% | 重新写入 1 MiB 成功 |

这是文件系统层面的真实实验，没有启动完整的 adxlet 和 Sandbox 集群。

---

### 2.7 为什么有压力监控仍然可能打满磁盘？

除了已有 Sandbox 可以继续写入，还有一个原因是**压力监控存在采样时间窗口**。

AKernel Helm 模板默认的节点报告周期为 5 秒，adxlet 使用这个周期采集压力数据。

假设三个 Sandbox 合计写入速度为 4 GiB/s。

```mermaid
sequenceDiagram
    participant A as adxlet
    participant F as Filestore
    participant S as 多个 Sandbox

    A->>F: T0 采样
    F-->>A: 使用率 88%，剩余 12 GiB

    Note over A: 尚未达到 90% 高水位

    S->>F: T1 写入 4 GiB
    Note over F: 使用率 92%

    S->>F: T2 写入 4 GiB
    Note over F: 使用率 96%

    S->>F: T3 写入 4 GiB
    Note over F: 使用率 100%

    S->>F: T4 继续写入
    F-->>S: ENOSPC

    A->>F: T5 下一轮采样
    F-->>A: 使用率 100%

    A->>A: 关闭新分配
```

整个磁盘在下一轮采样之前就可能被写满。

因此，水位设置时还需要考虑写入峰值。

```text
建议安全余量 ≥ 峰值净写入速度 × 检测及干预时间
              + 运行时必要空间
```

例如峰值为 4 GiB/s，检测及干预需要 10 秒，就至少需要考虑 40 GiB 的写入余量。

即便留出了这部分空间，如果没有措施停止持续写入或回收数据，也只能延缓磁盘耗尽。

---

### 2.8 AKernel 的默认配置与监控路径

AKernel `develop` 的部署模板（`bd8f944`）有两个需要关注的点。

#### 2.8.1 默认关闭了磁盘压力监控

Helm 模板默认关闭了内存和磁盘压力监控。

```yaml
adx:
  node:
    reportIntervalSeconds: 5
    pressure:
      memory_enabled: false
      disk_enabled: false
```

Standalone 默认配置也关闭了磁盘压力监控。

参考 [AKernel Helm values.yaml](https://github.com/inclusionAI/AKernel/blob/bd8f94443c76ba3250e46afb4dc590abb1b3b418/deploy/akernel/charts/core/values.yaml#L169-L180) 和 [部署说明](https://github.com/inclusionAI/AKernel/blob/bd8f94443c76ba3250e46afb4dc590abb1b3b418/deploy/README.md#L324-L348)。

也就是说，如果直接沿用部署模板默认值，前面介绍的 90% 磁盘压力保护不会生效。

#### 2.8.2 监控路径必须覆盖真正的 Filestore

AKernel 默认 sandboxd 配置中还有：

```toml
[plugin.runtime]
filestore_dir="/home/akernel/filestore"
filestore_dir_size="200G"
filestore_xfs_enabled=false
```

[对应部署配置](https://github.com/inclusionAI/AKernel/blob/bd8f94443c76ba3250e46afb4dc590abb1b3b418/deploy/akernel/charts/core/values.yaml#L611-L618)

配置 `filestore_dir_size` 后，sandboxd 会创建独立的 loop-backed 文件系统。

这意味着下面两个目录看到的磁盘使用率可能完全不同。

```mermaid
flowchart TB
    HOST["宿主机数据盘<br/>/home/akernel<br/>使用率 58%"]

    HOST --> IMG["稀疏磁盘镜像<br/>ext4.img"]
    IMG --> LOOP[Loop Device]
    LOOP --> FS["独立 Filestore<br/>/home/akernel/filestore<br/>使用率 100%"]

    FS --> A[Sandbox A]
    FS --> B[Sandbox B]
    FS --> C[Sandbox C]

    ADX1["adxlet 只监控父目录"] -.-> HOST
    ADX2["adxlet 同时监控 Filestore"] -.-> FS

    ADX1 --> WRONG["看到 58%<br/>未触发磁盘压力"]
    ADX2 --> RIGHT["看到 100%<br/>触发磁盘压力"]

    style HOST fill:#dcfce7,stroke:#16a34a,color:#14532d
    style FS fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style WRONG fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style RIGHT fill:#dcfce7,stroke:#16a34a,color:#14532d
```

这个场景在刚才的本地实验中也实际出现了。独立 ext4 测试卷达到 100% 时，父文件系统使用率仍然只有 58%。

所以，即使开启了磁盘压力监控，**监控错了文件系统依然无法发挥作用。**

---

### 2.9 磁盘压力监控的配置与告警建议

#### 2.9.1 开启多磁盘压力监控

adxlet 已经支持 `disk_paths`，可以在同一轮采样中检查多个文件系统，并使用最高使用率决定是否停止接单。

建议在使用独立 loop-backed filestore 的部署中考虑以下配置。

```yaml
adx:
  node:
    reportIntervalSeconds: 5

    pressure:
      memory_enabled: true
      disk_enabled: true

      disk_paths:
        - /home/akernel
        - /home/akernel/filestore

      thresholds:
        memory_high_percent: 90
        memory_low_percent: 80

        disk_high_percent: 85
        disk_low_percent: 75

      pause:
        enabled: false
```

其中磁盘的 85% / 75% 是我建议用于压测的初始值，最终应结合实际磁盘容量和峰值写入速度确定。

部署时还需要确认 adxlet 所在挂载命名空间可以看到对应的文件系统。

```mermaid
flowchart TB
    A["宿主机数据盘<br/>使用率 65%"]
    B["Filestore<br/>使用率 87%"]
    C["其他独立数据盘<br/>使用率 40%"]

    A --> MAX
    B --> MAX
    C --> MAX

    MAX["取最高使用率<br/>87%"]

    MAX --> GATE{达到 85% 高水位}

    GATE -->|是| STOP[停止新分配]
    GATE -->|否| ACCEPT[继续检查其他准入条件]

    STOP --> RECOVER{所有启用资源<br/>均降至各自低水位}

    RECOVER -->|否| STOP
    RECOVER -->|是| ACCEPT

    style MAX fill:#fef3c7,stroke:#d97706,color:#78350f
    style STOP fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style ACCEPT fill:#dcfce7,stroke:#16a34a,color:#14532d
```

另外，我更推荐使用 `disk_paths` 列表模式。旧版单路径 `disk_path` 模式在采样失败时会重新放开压力准入，而列表模式能够保留已关闭的状态，并在检测到部分磁盘高压时继续阻止分配。

#### 2.9.2 建立分层保护

| 保护机制 | 适用方案或启用条件 | 能解决的问题 |
|---|---|---|
| 逻辑容量与资源预留 | #163 和 #179 | 避免重复扣减 |
| Sandbox 可写层额度 | ✅ 部分 Runtime 支持 | 限制单个 Sandbox 的最大用量 |
| adxlet 磁盘压力监控 | ✅ 已实现，需配置开启 | 提前阻止新分配 |
| sandboxd 64 MiB 检查 | 仅 #163 方案 | 防止低空间下继续启动 |
| Firecracker Restore 空间预检 | 仅 #163 方案 | 在复制或解包前识别目标空间不足 |
| Pressure Pause | ✅ 可选，默认关闭 | 尝试释放符合条件的空闲环境 |
| 活跃 Sandbox 写入限速 | ⚠️ 上述机制未提供 | 控制突发写入 |
| 全局物理空间预留 | ⚠️ 上述机制未提供 | 防止并发写入耗尽共享磁盘 |

#### 2.9.3 增加关键监控告警

建议重点观察 adxlet 已有的这些指标。

| 指标 | 含义 |
|---|---|
| `adx_node_accepting_allocations` | 节点是否接收新分配 |
| `adx_node_pressure_percent{resource="disk"}` | 磁盘压力百分比 |
| `adx_node_pressure_level{resource="disk"}` | 磁盘是否处于高压状态 |
| `adx_node_disk_usage_percent` | 列表模式下各盘使用率 |
| `adx_node_disk_available_bytes` | 各盘实际可用字节 |
| `adx_node_disk_sample_success` | 各盘采样是否成功 |
| `adx_node_pressure_consecutive_failures` | 连续采样失败次数 |

---

### 2.10 启用存储超配前的检查

**如果 AKernel 要开启 2 倍存储超配，我会优先落实以下三件事。**

1. **P0**：确认 adxlet 开启磁盘压力监控，并且覆盖真实的 filestore 文件系统。
2. **P1**：进行多个 Sandbox 并发写满磁盘的集群压力测试，确定合理的高低水位及告警阈值。
3. **P2**：考虑进一步引入活跃 Sandbox 写入控制、物理空间保障以及高压回收策略。

尤其是第一点，我建议在启用存储超配的生产部署中作为前置条件。

以上配置结论来自 AKernel `develop` 部署模板及其固定版本的 adxlet 源码，尚未核实线上集群的实际生效配置。

## 第 3 章 PR #179 的最终实现与架构取舍

[PR #179](https://github.com/inclusionAI/sandboxd/pull/179) 已经合并到 `sandboxd/main`，对应提交为 [`cba55f4`](https://github.com/inclusionAI/sandboxd/commit/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8)。AKernel 也通过 [PR #262](https://github.com/inclusionAI/AKernel/pull/262) 引入了这个版本。

**#179 的设计更加精简，只解决存储资源的重复计费问题，将物理磁盘压力管理继续交给 adxlet。**

---

### 3.1 #163 与 #179 的实现范围

两者解决的核心问题相同，但实现范围有明显区别。

| 功能 | #163 更新版（已关闭） | #179 已合并方案 |
|---|---|---|
| 上报逻辑总容量 `storage` | ✅ | ✅ |
| 新增 `storage_available` | ✅ | ✅ |
| 解决重复扣减 | ✅ | ✅ |
| 64 MiB 物理空间保护 | ✅ | ❌ |
| Start 时检查物理余量 | ✅ | ❌ |
| Restore 排队后重新检查 | ✅ | ❌ |
| Firecracker v1/v2 恢复空间预检 | ✅ | ❌ |
| 存储采样独立过期机制 | ✅ | ❌ |
| 修改文件数量 | 11 | 2 |
| 代码变更量 | +1629 / -74 | +22 / -10 |

#163 的维护者在[关闭说明](https://github.com/inclusionAI/sandboxd/pull/163#issuecomment-8061762639)中明确表示，只保留两个资源上报字段的修复和相应的回归测试，维持现有启动和恢复流程。

两个方案的职责划分可以概括为：

```mermaid
flowchart TB
    subgraph P163["PR #163 · 已关闭"]
        A1[存储资源采集]
        A2[逻辑容量与余量分离]
        A3[64 MiB 物理空间检查]
        A4[Start 准入保护]
        A5[Restore 空间保护]

        A1 --> A2 --> A3 --> A4 --> A5
    end

    subgraph P179["PR #179 · 已合并"]
        B1[现有存储资源采集]
        B2[逻辑容量与余量分离]
        B3[adxlet 资源预留管理]
        B4[adxlet 独立磁盘压力监控]

        B1 --> B2 --> B3
        B4 --> B3
    end

    style A3 fill:#fef3c7,stroke:#d97706,color:#78350f
    style A4 fill:#fef3c7,stroke:#d97706,color:#78350f
    style A5 fill:#fef3c7,stroke:#d97706,color:#78350f
    style B2 fill:#dcfce7,stroke:#16a34a,color:#14532d
    style B3 fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style B4 fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
```

绿色部分就是 #179 实际修改的核心逻辑。蓝色部分是 adxlet 已有的能力。

---

### 3.2 #179 如何修改容量上报

沿用第 1 章的例子，物理磁盘总容量为 100 GiB，剩余 45 GiB，超配比例为 2 倍。

#### 3.2.1 VolumeManager 保持原有逻辑

[对应源码 · pkg/volumemanager/module.go](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/pkg/volumemanager/module.go#L123-L149)

VolumeManager 通过 Linux `statfs` 获取文件系统信息。

```go
physicalCapacity := stat.Blocks * blockSize
physicalAvailable := stat.Bavail * blockSize
```

然后分别应用超配比例。

```go
capacity    = physicalCapacity * overcommitRatio
allocatable = physicalAvailable * overcommitRatio
```

```mermaid
flowchart TB
    FS[(Filestore 文件系统)]

    FS --> STAT[Linux statfs]

    STAT --> T["Blocks × Bsize<br/>物理总量 100 GiB"]
    STAT --> F["Bavail × Bsize<br/>物理可用 45 GiB"]

    T --> R1[乘以超配比例 2]
    F --> R2[乘以超配比例 2]

    R1 --> CAP["capacity<br/>200 GiB"]
    R2 --> AVAIL["allocatable<br/>90 GiB"]

    style CAP fill:#dcfce7,stroke:#16a34a,color:#14532d
    style AVAIL fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
```

这部分在 #179 中完全没有修改。

#### 3.2.2 ResourceManager 修改上报字段

[对应源码 · pkg/resourcemanager/module.go](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/pkg/resourcemanager/module.go#L281-L308)

修改前，ResourceManager 将逻辑余量写入 `storage`。

```go
if m.ephemeralStorageReady {
    storageBytes := m.ephemeralStorageAvailable
    info.Storage = &storageBytes
}
```

修改后，ResourceManager 分别上报逻辑总容量和逻辑余量。

```go
if m.ephemeralStorageReady {
    capacity := m.ephemeralStorageCapacity
    available := m.ephemeralStorageAvailable

    info.Storage = &capacity
    info.StorageAvailable = &available
}
```

为了突出核心变化，上面省略了未修改的 feature 标记代码。

对应的架构变化如下。

```mermaid
flowchart TB
    VM[VolumeManager]

    VM --> CAP["ephemeralStorageCapacity<br/>200 GiB"]
    VM --> AVAIL["ephemeralStorageAvailable<br/>90 GiB"]

    subgraph BEFORE["修改前"]
        OLD["storage = 90 GiB"]
    end

    subgraph AFTER["修改后 · PR #179"]
        NEW1["storage = 200 GiB"]
        NEW2["storage_available = 90 GiB"]
    end

    AVAIL -.-> OLD
    CAP --> NEW1
    AVAIL --> NEW2

    NEW1 --> ADX[adxlet 调度容量]
    NEW2 --> OBS[逻辑余量观测]

    style OLD fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style NEW1 fill:#dcfce7,stroke:#16a34a,color:#14532d
    style NEW2 fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
```

#### 3.2.3 对外 API 的变化

**修改前的 `/resource` 响应**

```json
{
  "cpu": 32,
  "mem": 68719476736,
  "storage": 96636764160
}
```

**修改后的 `/resource` 响应**

```json
{
  "cpu": 32,
  "mem": 68719476736,
  "storage": 214748364800,
  "storage_available": 96636764160
}
```

以上是示例响应，实际接口使用字节作为单位。

| 字段 | 含义 | 示例 |
|---|---|---:|
| `storage` | 逻辑总容量 | 200 GiB |
| `storage_available` | 最近一次采样到的逻辑可用容量 | 90 GiB |

两个字段都已经包含超配比例，调用方无需再次乘以超配倍数。

---

### 3.3 修改后 adxlet 如何进行调度？

目前 adxlet 解析 sandboxd 返回的资源时，代码如下。

[对应源码 · platform/adxlet/src/resources.rs](https://github.com/openJiuwen-ai/agent-dx/blob/f0bbe4a454cedd239a167764a22f1249be3c5ee5/platform/adxlet/src/resources.rs#L120-L143)

```rust
let capacity = Resources {
    cpu_millis: ...,
    memory_bytes: source.mem,
    disk_bytes: source.storage.unwrap_or(0),
};
```

可以看到，**当前 adxlet 只读取 `storage`，并没有读取 `storage_available` 参与调度。**

完整流程如下。

```mermaid
flowchart TB
    subgraph SD["sandboxd"]
        VM[VolumeManager]
        RM[ResourceManager]
        API["/resource"]

        VM --> RM --> API
    end

    API --> CAP["storage<br/>200 GiB"]
    API --> AVAIL["storage_available<br/>90 GiB"]

    subgraph ADX["adxlet"]
        PARSE[parse_external]
        TOTAL["capacity.disk_bytes<br/>200 GiB"]

        LEDGER["ResourceLedger<br/>已预留 120 GiB"]

        LEFT["剩余调度预算<br/>200 − 120 = 80 GiB"]

        REQUEST[新 Sandbox 申请 4 GiB]
        CHECK{"4 GiB ≤ 80 GiB"}

        PARSE --> TOTAL
        TOTAL --> LEFT
        LEDGER --> LEFT
        LEFT --> CHECK
        REQUEST --> CHECK

        CHECK -->|通过| ACCEPT[通过磁盘预算检查]
        CHECK -->|失败| REJECT[拒绝分配]
    end

    CAP --> PARSE
    AVAIL -.-> OBS[供余量观测使用]

    style CAP fill:#dcfce7,stroke:#16a34a,color:#14532d
    style AVAIL fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style ACCEPT fill:#dcfce7,stroke:#16a34a,color:#14532d
```

因此，当前 adxlet 的逻辑可以简化为：

```text
可预留容量 = storage - 已预留容量

允许分配 = 新请求容量 <= 可预留容量
```

整个过程中，已有 Sandbox 实际写入了多少数据，不再影响这份逻辑容量账本。

---

### 3.4 如果物理磁盘被写满了，#179 会怎么样？

这是 #179 和 #163 最值得关注的区别。

**在 #179 中，即使物理磁盘已经完全写满，`storage` 依然会保持 200 GiB。**

我使用模拟存储数据，对合并前后的代码进行了真实 Unix socket 接口验证，得到如下结果。

| 物理剩余 | 旧版 `storage` | 新版 `storage` | 新版 `storage_available` |
|---|---:|---:|---:|
| 75 GiB | 150 GiB | 200 GiB | 150 GiB |
| 45 GiB | 90 GiB | 200 GiB | 90 GiB |
| 10 GiB | 20 GiB | 200 GiB | 20 GiB |
| 32 MiB | 64 MiB | 200 GiB | 64 MiB |
| **0** | **0** | **200 GiB** | **0** |

这也是 [PR #179 的回归测试](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/pkg/resourcemanager/module_test.go#L284-L287) 明确要求的行为。

#### 3.4.1 磁盘逐渐写满时的变化

```mermaid
sequenceDiagram
    participant SB as Sandbox
    participant FS as Filestore
    participant RM as ResourceManager
    participant ADX as adxlet

    Note over FS,ADX: 物理总量 100 GiB，超配 2 倍

    RM->>FS: 定期采样
    FS-->>RM: 可用 75 GiB
    ADX->>RM: GET /resource
    RM-->>ADX: storage=200, storage_available=150

    SB->>FS: 写入 30 GiB

    RM->>FS: 定期采样
    FS-->>RM: 可用 45 GiB
    ADX->>RM: GET /resource
    RM-->>ADX: storage=200, storage_available=90

    SB->>FS: 继续写入 45 GiB

    RM->>FS: 定期采样
    FS-->>RM: 可用 0 GiB
    ADX->>RM: GET /resource
    RM-->>ADX: storage=200, storage_available=0

    Note over ADX: 逻辑容量仍然为 200 GiB
```

那么，既然 adxlet 又不读取 `storage_available`，谁来阻止新的 Sandbox 创建？

第 2 章介绍的 **adxlet 磁盘压力监控机制**可以阻止新分配，前提是已启用监控并覆盖目标文件系统。

---

### 3.5 #179 与 adxlet 磁盘压力监控如何配合？

最终架构中，调度器需要同时考虑两个独立维度。

- 逻辑上还有没有足够的预留额度。
- 物理上磁盘是否已经处于高压状态。

```mermaid
flowchart TB
    FS[("物理磁盘<br/>总量 100 GiB · 已用 95 GiB")]

    subgraph SD["sandboxd · 容量上报"]
        VM[VolumeManager]
        RM[ResourceManager]
        API["/resource<br/>storage = 200 GiB<br/>storage_available = 10 GiB"]

        VM --> RM --> API
    end

    subgraph ADX["adxlet"]
        subgraph LOGICAL["逻辑资源检查"]
            CAP[逻辑容量 200 GiB]
            LEDGER[已预留 120 GiB]
            FIT["剩余预算 80 GiB<br/>允许申请 4 GiB"]

            CAP --> FIT
            LEDGER --> FIT
        end

        subgraph PHYSICAL["物理压力检查"]
            STAT[statvfs 独立采样]
            USAGE[磁盘使用率 95%]
            HIGH["超过高水位 90%<br/>DiskPressure"]

            STAT --> USAGE --> HIGH
        end

        FIT --> GATE{综合准入判断}
        HIGH --> GATE

        GATE --> REJECT[拒绝新分配]
    end

    FS --> VM
    FS --> STAT
    API -->|读取 storage| CAP

    REJECT --> CO["Coordinator<br/>accepting_allocations = false"]

    style FIT fill:#dcfce7,stroke:#16a34a,color:#14532d
    style HIGH fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style REJECT fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

在这个例子中：

| 检查项目 | 结果 |
|---|---|
| 逻辑容量是否充足 | ✅ 200 GiB |
| 剩余预留预算是否充足 | ✅ 80 GiB |
| 新申请 4 GiB 是否满足预算 | ✅ |
| 物理磁盘使用率是否低于高水位 | ❌ 95% |
| 最终能否分配 | ❌ 拒绝 |

这种设计允许 sandboxd 和 adxlet 各自独立维护自己的资源信息和判断逻辑。

具体可以看 [adxlet 的 allocation_blockers 实现](https://github.com/openJiuwen-ai/agent-dx/blob/f0bbe4a454cedd239a167764a22f1249be3c5ee5/platform/adxlet/src/lib.rs#L603-L625)，其中 `pressure_blockers` 和 `DiskOvercommit` 是独立的检查项。

---

### 3.6 如果没有开启磁盘压力监控呢？

这一点对于 AKernel 尤其重要。

我核对了已经集成 #179 的 AKernel `develop` 版本 [`d4065aa`](https://github.com/inclusionAI/AKernel/commit/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b)。

该版本的 [Helm 默认配置](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/deploy/akernel/charts/core/values.yaml#L169-L180) 仍为 `disk_enabled: false`。

如果直接使用这个默认配置，可能出现以下情况。

```mermaid
flowchart TB
    FULL[(物理磁盘已满<br/>剩余 0 GiB)]

    FULL --> SD["sandboxd #179<br/>storage = 200 GiB<br/>storage_available = 0"]

    SD --> ADX["adxlet 读取 storage<br/>200 GiB"]

    ADX --> LEDGER["已预留 120 GiB<br/>剩余预算 80 GiB"]

    LEDGER --> PRESSURE{磁盘压力监控已开启<br/>并覆盖目标文件系统}

    PRESSURE -->|是| HIGH[检测到使用率 100%]
    HIGH --> BLOCK[拒绝新 Sandbox]

    PRESSURE -->|否| PASS[磁盘预算检查通过]
    PASS --> START[sandboxd Start]
    START --> CREATE[创建可写层或恢复镜像]
    CREATE --> ERROR[可能因 ENOSPC 失败]

    style HIGH fill:#fef3c7,stroke:#d97706,color:#78350f
    style BLOCK fill:#dcfce7,stroke:#16a34a,color:#14532d
    style PASS fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style ERROR fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

这里假设其他准入检查均通过。

由于 #179 没有引入 #163 的 Start 空间保护，新的请求可能继续进入运行时，直到实际申请磁盘空间时才失败。

这也是为什么我认为，**#179 合并后，开启并正确配置 adxlet 的磁盘压力监控变得更加重要。**

---

### 3.7 #179 合并后的整体架构

```mermaid
flowchart TB

    subgraph STORAGE["物理存储层"]
        FS[(Filestore<br/>ext4 / XFS)]
    end

    subgraph SANDBOXD["sandboxd · 资源提供方"]
        VM["VolumeManager<br/>EphemeralStorageCapacity"]

        CAP[逻辑总容量]
        AVAIL[逻辑剩余容量]

        RM[ResourceManager]

        API["HTTP over Unix Socket<br/>GET /resource"]

        VM --> CAP
        VM --> AVAIL

        CAP --> RM
        AVAIL --> RM

        RM --> API
    end

    subgraph ADXLET["adxlet · 节点调度与准入"]
        subgraph BUDGET["资源预算管理"]
            PARSE[parse_external]
            LEDGER[ResourceLedger]
            RESERVE[已有 Sandbox 资源预留]

            PARSE --> LEDGER
            RESERVE --> LEDGER
        end

        subgraph PRESSURE["物理压力管理 · 可选"]
            SAMPLE[statvfs 周期采样]
            POLICY["PressureGate<br/>默认高水位 90%<br/>默认低水位 80%"]

            SAMPLE --> POLICY
        end

        LEDGER --> ADMISSION{Admission}
        POLICY --> ADMISSION

        ADMISSION -->|允许| ACCEPT[接受新分配]
        ADMISSION -->|拒绝| REJECT[停止新分配]
    end

    subgraph CONTROL["控制平面"]
        CO[ADX Coordinator]
    end

    subgraph RUNTIME["Sandbox Runtime"]
        START[sandboxd Start / Restore]
        SB[Running Sandboxes]
        START --> SB
    end

    FS -->|statfs| VM
    FS -->|独立物理采样| SAMPLE

    API -->|storage| PARSE
    API -.->|storage_available| OBS[逻辑余量观测]

    CO -->|新分配请求| ADMISSION

    ACCEPT --> START
    REJECT -->|心跳上报停止接单| CO

    SB -->|实际读写| FS

    style RM fill:#dcfce7,stroke:#16a34a,color:#14532d
    style API fill:#dcfce7,stroke:#16a34a,color:#14532d
    style LEDGER fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    style POLICY fill:#fef3c7,stroke:#d97706,color:#78350f
    style REJECT fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
```

绿色部分为 #179 涉及的资源上报逻辑，蓝色部分负责逻辑资源预留，黄色部分负责物理压力判断。

---

### 3.8 组件职责与运行条件

我认为 #179 的优势是职责边界更加明确，改动也更加容易验证。

| 组件 | 核心职责 |
|---|---|
| VolumeManager | 计算文件系统的逻辑容量与逻辑余量 |
| ResourceManager | 准确地对外发布资源信息 |
| adxlet ResourceLedger | 管理 Sandbox 资源预留 |
| adxlet PressureGate | 判断节点物理资源压力 |
| Coordinator | 根据节点准入状态进行调度 |
| Runtime | 实际执行 Sandbox 创建、恢复和磁盘读写 |

不过，#179 仍然存在三个需要关注的运行条件。

1. **磁盘压力监控默认关闭。** 需要在部署层面显式启用。
2. **存储采样失败后可能继续返回旧值。** #179 没有引入独立的存储样本过期机制。
3. **多个活跃 Sandbox 仍然可能同时写满物理磁盘。** PressureGate 能停止新的资源分配，无法保证已有 Sandbox 的并发写入安全。

我本地复跑了合并版本的 Unix socket 回归测试，连续 10 次通过，也验证了合并前后不同磁盘余量下的接口响应。上述 AKernel 配置结论来自源码模板，尚未核实线上实际生效配置。

**一句话总结，#179 解决了“资源账算错了”的问题，adxlet PressureGate 负责决定“磁盘压力过高时是否继续接单”，而超配情况下的物理磁盘耗尽仍需要独立的治理机制。**

<!-- prettier-ignore-end -->
