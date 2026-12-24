---
title: AKernel 如何精简 Dragonfly 部署并保留 P2P 镜像分发？
description: 跟踪一次 64 MiB 镜像层的下载，看 Seed Client 如何通过 DNS 发现 Scheduler、从其他节点获取分片并复用本地缓存，再对比 ACK 和 CCE 的部署与故障恢复。
kind: article
lang: zh-CN
publishedAt: '2026-12-24'
topics:
  - agent-infrastructure
  - networking
projects:
  akernel:
    workType: architecture
    repositories: [akernel]
    components: [images, networking, storage]
sources:
  - label: 'AKernel PR #255 · Dragonfly 轻量部署与 Kind 验证'
    url: https://github.com/inclusionAI/AKernel/pull/255
    revision: 5e6f7418fbd7f3362aa95b0d7652e652deb12fe4
  - label: AKernel · CCE 缓存卷与 Worker 节点隔离调整
    url: https://github.com/inclusionAI/AKernel/commit/4b44174c9711d05e4441df27fc9021554330f9e4
    revision: 4b44174c9711d05e4441df27fc9021554330f9e4
---

这个 [AKernel PR #255](https://github.com/inclusionAI/AKernel/pull/255) 的核心目标是**简化 Dragonfly 部署架构，同时保留镜像分发加速、跨节点 P2P 和缓存能力。**

我们从最基础的镜像下载开始，逐步看它是如何工作的。

> **版本说明**　本文以 [AKernel #255 的评审版本 `5e6f7418`](https://github.com/inclusionAI/AKernel/tree/5e6f7418fbd7f3362aa95b0d7652e652deb12fe4/deploy/terraform) 为准。针对第 6、7 节提到的存储和调度问题，[后续提交 `4b44174c`](https://github.com/inclusionAI/AKernel/commit/4b44174c9711d05e4441df27fc9021554330f9e4) 改为默认给 CCE 的每个 Seed 副本分配独立的缓存 PVC，并按节点池标签让 AKernel Worker 避开 Dragonfly 专用节点。

## 1. 为什么需要 Dragonfly？

假设 AKernel 集群中有 100 台 Worker，需要同时下载一个 10 GB 的镜像层。

在没有缓存的情况下，每台机器都需要独立从镜像仓库下载。

```mermaid
flowchart TB
    R[("镜像仓库 Registry")]

    R -->|10 GB| W1[Worker 1]
    R -->|10 GB| W2[Worker 2]
    R -->|10 GB| W3[Worker 3]
    R -->|10 GB| W4[Worker ...]
    R -->|10 GB| W5[Worker 100]

    style R fill:#fee2e2,stroke:#dc2626,color:#333
```

这会带来几个问题：

- 镜像仓库需要承担约 1 TB 的出口流量。
- 大规模并发启动时容易出现带宽瓶颈。
- 镜像下载时间影响 Sandbox 启动速度。

Dragonfly 希望通过缓存和节点间共享数据来减少重复下载。

## 2. 引入 Dragonfly 后

在 Worker 和 Registry 之间增加一层集中式缓存代理。

```mermaid
flowchart TB
    R[("镜像仓库 Registry")]

    subgraph DF["Dragonfly 集中式缓存"]
        S1[Seed Client 1]
        S2[Seed Client 2]
        S3[Seed Client 3]

        S1 <-->|P2P| S2
        S2 <-->|P2P| S3
        S1 <-->|P2P| S3
    end

    P["Kubernetes Service<br/>端口 4001"]

    R -->|回源下载| S1

    S1 --> P
    S2 --> P
    S3 --> P

    P --> W1[Worker 1]
    P --> W2[Worker 2]
    P --> W3[Worker 3]
    P --> W4[Worker 100]

    style R fill:#fee2e2,stroke:#dc2626,color:#333
    style DF fill:#dcfce7,stroke:#16a34a,fill-opacity:0.14
    style P fill:#dbeafe,stroke:#2563eb,color:#333
```

理想情况下，某个 Seed 下载过镜像层后，其他 Seed 就可以通过 P2P 获取相同的数据。

Worker 只需要访问统一的代理地址：

```text
http://dragonfly-seed-client.dragonfly-system.svc.cluster.local:4001
```

这个 PR 保留了原有代理地址，因此 AKernel 上层的使用方式基本不变。

## 3. 这个 PR 精简了哪些组件？

### 改造前

原来的部署需要维护相对完整的 Dragonfly 管理系统。

```mermaid
flowchart TB
    subgraph Management["管理层"]
        M[Manager]
        DB[(MySQL)]
        RD[(Redis)]
        M --> DB
        M --> RD
    end

    subgraph Schedule["调度层"]
        SC[Scheduler]
    end

    subgraph Cache["缓存层"]
        S1[Seed Client 1]
        S2[Seed Client 2]
        S3[Seed Client 3]
    end

    M -.->|配置与管理| SC
    M -.->|动态配置| S1
    M -.-> S2
    M -.-> S3

    SC -.->|P2P 调度| S1
    SC -.-> S2
    SC -.-> S3

    P[Proxy Service :4001]
    P --> S1
    P --> S2
    P --> S3

    W[AKernel Workers] --> P

    style Management fill:#fee2e2,stroke:#dc2626,fill-opacity:0.14
    style Schedule fill:#dbeafe,stroke:#2563eb,fill-opacity:0.14
    style Cache fill:#dcfce7,stroke:#16a34a,fill-opacity:0.14
```

对于 AKernel 的镜像分发需求，完整的管理系统增加了部署和运维成本。

### 改造后

升级到 Dragonfly Helm Chart `1.11.4`，采用轻量模式。

```mermaid
flowchart TB
    subgraph Schedule["调度层"]
        DNS["Headless Service<br/>端口 8002"]
        SC[Scheduler]
        DNS -.->|DNS 解析| SC
    end

    subgraph Cache["缓存层"]
        S1[Seed Client 1]
        S2[Seed Client 2]
        S3[Seed Client 3]

        S1 <-->|P2P| S2
        S2 <-->|P2P| S3
        S1 <-->|P2P| S3
    end

    S1 -.-> DNS
    S2 -.-> DNS
    S3 -.-> DNS

    P["Proxy Service<br/>端口 4001"]
    P --> S1
    P --> S2
    P --> S3

    W[AKernel Workers] --> P

    style Schedule fill:#dbeafe,stroke:#2563eb,fill-opacity:0.14
    style Cache fill:#dcfce7,stroke:#16a34a,fill-opacity:0.14
```

Seed Client 通过 Kubernetes DNS 发现 Scheduler，直接与其通信。

| 组件                       | 改造前            | 改造后         |
| -------------------------- | ----------------- | -------------- |
| Manager                    | 部署              | 移除           |
| MySQL                      | 部署              | 移除           |
| Redis                      | 部署              | 移除           |
| Scheduler                  | 部署              | 保留           |
| Seed Client                | 部署              | 保留           |
| Worker 侧 Dragonfly Client | 已禁用            | 继续禁用       |
| Injector                   | 依赖原 Chart 配置 | 明确禁用       |
| Scheduler 发现机制         | Manager           | Kubernetes DNS |
| Helm Chart                 | 1.6.21            | 1.11.4         |

最终只需要维护两类主要工作负载。

## 4. Scheduler 和 Seed Client 分别负责什么？

理解这两个角色，就理解了这套架构的大部分逻辑。

```mermaid
flowchart TB
    SC["Scheduler<br/>决定从哪里下载"]

    W1[Worker 1]
    W2[Worker 2]

    R[("Registry")]

    subgraph Seeds["Seed Client 集群"]
        S1["Seed 1<br/>已有缓存"]
        S2["Seed 2<br/>暂无缓存"]
        D1[(本地缓存盘)]
        D2[(本地缓存盘)]

        S1 --- D1
        S2 --- D2
    end

    W1 -->|请求镜像| S1
    W2 -->|请求镜像| S2

    S1 -.->|上报信息| SC
    S2 -.->|请求调度| SC
    SC -.->|推荐 Seed 1| S2

    R -->|首次回源| S1
    S1 ==>|P2P 数据传输| S2

    style SC fill:#dbeafe,stroke:#2563eb,color:#333
    style S1 fill:#dcfce7,stroke:#16a34a,color:#333
    style S2 fill:#fef3c7,stroke:#d97706,color:#333
    style R fill:#fee2e2,stroke:#dc2626,color:#333
```

图中：

- **虚线**表示控制信息。
- **实线**表示下载请求或数据流。
- **粗线**表示跨节点 P2P 数据传输。

| 角色        | 职责                                                   |
| ----------- | ------------------------------------------------------ |
| Scheduler   | 管理 Peer 信息，选择合适的下载来源                     |
| Seed Client | 接收代理请求、下载数据、缓存数据、向其他 Peer 提供数据 |
| Registry    | 提供原始镜像数据                                       |
| Worker      | 通过 sandboxd 等组件使用代理下载镜像                   |

Scheduler 不需要转发大规模镜像数据，因此它的资源需求通常低于 Seed Client。

## 5. 一次实际的 P2P 下载过程

假设两个 Worker 先后请求同一个 64 MiB 的镜像 Blob，并且请求分别被转发到不同 Seed。

```mermaid
sequenceDiagram
    autonumber
    participant W as AKernel Worker
    participant A as Seed 1
    participant B as Seed 2
    participant S as Scheduler
    participant R as Registry

    rect rgba(220, 38, 38, 0.07)
        Note over W,R: 第一次请求，冷缓存
        W->>A: 请求 Blob
        A->>S: 查询可用 Peer
        S-->>A: 暂无可用来源
        A->>R: 回源下载
        R-->>A: 返回 64 MiB 数据
        A->>A: 写入本地缓存
        A->>S: 上报下载状态
        A-->>W: 返回数据
    end

    rect rgba(22, 163, 74, 0.07)
        Note over W,R: 第二次请求，跨节点 P2P
        W->>B: 请求相同 Blob
        B->>S: 查询可用 Peer
        S-->>B: 推荐 Seed 1
        B->>A: 请求数据分片
        A-->>B: P2P 传输 64 MiB
        B->>B: 写入本地缓存
        B-->>W: 返回数据
    end

    rect rgba(37, 99, 235, 0.07)
        Note over W,R: 第三次请求，本地缓存命中
        W->>B: 请求相同 Blob
        B->>B: 读取本地缓存
        B-->>W: 返回数据
    end
```

这是简化后的逻辑流程，实际下载可能包含源站探测、分片并发和流式返回。

根据 PR 作者提供的 Kind 验证结果：

- 第一个 Seed 从源站下载了 64 MiB。
- 第二个 Seed 通过 P2P 获取了完整的 64 MiB。
- 源站只额外收到了一个 1 字节的探测请求。

这说明去掉 Manager 和数据库后，跨节点 P2P 的核心能力仍然可以工作。

## 6. ACK 和 CCE 上如何部署？

这个 PR 还做了一项重要的工程改造，将两家云的 Dragonfly Helm Values 模板合并了。

```mermaid
flowchart TB
    subgraph TF["Terraform 配置层"]
        A[阿里云 ACK 模块]
        H[华为云 CCE 模块]
    end

    T["共享模板<br/>shared/values-dragonfly.yaml.tmpl"]

    A -->|PVC 配置| T
    H -->|hostPath 配置| T

    T --> C["Dragonfly Helm Chart<br/>1.11.4"]

    C --> ACK
    C --> CCE

    subgraph ACK["阿里云 ACK"]
        AS[Seed Client]
        AP[PVC]
        AD[(ESSD 云盘)]
        AS --> AP --> AD
    end

    subgraph CCE["华为云 CCE"]
        HS[Seed Client]
        HP["hostPath<br/>/mnt/dragonfly-seed"]
        HD[(宿主机文件系统)]
        HS --> HP --> HD
    end

    style T fill:#dbeafe,stroke:#2563eb,color:#333
    style ACK fill:#fff7ed,stroke:#ea580c,fill-opacity:0.14
    style CCE fill:#fef2f2,stroke:#dc2626,fill-opacity:0.14
```

两家云共享调度、资源、代理和缓存策略，存储方式仍然存在区别。

| 对比项              | ACK                      | CCE                    |
| ------------------- | ------------------------ | ---------------------- |
| 存储方式            | PVC                      | hostPath               |
| 默认 Seed 数量      | 3                        | 3                      |
| 默认 Scheduler 数量 | 1                        | 1                      |
| 缓存容量            | 每个 PVC 500Gi           | 取决于宿主机实际挂载   |
| Pod 同节点重建      | 可复用缓存               | 可复用缓存             |
| Pod 跨节点重建      | 满足云盘挂载条件时可复用 | 通常无法复用原节点缓存 |
| 存储生命周期        | 相对独立于节点           | 与节点绑定             |

这也是为什么这次 review 我比较关注 CCE 的磁盘挂载问题。

## 7. 默认规格的完整部署架构

默认开启 Dragonfly 后，会创建三个 Seed 节点和一个 Scheduler 节点。

```mermaid
flowchart TB
    R[("Registry / 对象存储")]

    subgraph K8S["ACK / CCE Kubernetes 集群"]

        subgraph Server["Dragonfly Server 节点池"]
            subgraph N0["Node 0"]
                SC[Scheduler]
            end
        end

        DNS["Headless Service :8002"]
        DNS -.-> SC

        subgraph SeedPool["Dragonfly Seed 节点池"]
            subgraph N1["Node 1"]
                S1[Seed 1]
                D1[(Cache)]
                S1 --- D1
            end

            subgraph N2["Node 2"]
                S2[Seed 2]
                D2[(Cache)]
                S2 --- D2
            end

            subgraph N3["Node 3"]
                S3[Seed 3]
                D3[(Cache)]
                S3 --- D3
            end

            S1 <--> S2
            S2 <--> S3
        end

        S1 -.-> DNS
        S2 -.-> DNS
        S3 -.-> DNS

        P["Seed Client Service :4001"]
        P --> S1
        P --> S2
        P --> S3

        subgraph Workers["AKernel 业务节点池"]
            W1[Worker 1]
            W2[Worker 2]
            W3[Worker N]
        end

        W1 --> P
        W2 --> P
        W3 --> P
    end

    S1 --> R
    S2 --> R
    S3 --> R

    style Server fill:#dbeafe,stroke:#2563eb,fill-opacity:0.14
    style SeedPool fill:#dcfce7,stroke:#16a34a,fill-opacity:0.14
    style Workers fill:#f3e8ff,stroke:#9333ea,fill-opacity:0.14
```

为了实现这种布局，PR 使用了三种 Kubernetes 调度机制。

| 机制                     | 作用                                   |
| ------------------------ | -------------------------------------- |
| `nodeSelector`           | 指定组件应该运行在哪类节点             |
| `taints` + `tolerations` | 限制其他工作负载进入专用节点           |
| `podAntiAffinity`        | 强制同一组件的不同副本分布在不同机器上 |

例如，三个 Seed 必须分别运行在三台不同的机器上，避免单台机器故障同时损失多个 Seed。

上图展示的是预期隔离布局。当前实现中，AKernel Worker 的通配容忍仍可能使其进入 Dragonfly 专用节点，这一点已经在 PR 中评论。

## 8. 高吞吐模式如何扩展？

PR 额外提供了一个 ACK 高吞吐配置示例。

```mermaid
flowchart TB
    subgraph SchedulerPool["Scheduler 节点池 × 3"]
        SC1[Scheduler 1]
        SC2[Scheduler 2]
        SC3[Scheduler 3]
    end

    DNS[Headless Service]
    DNS -.-> SC1
    DNS -.-> SC2
    DNS -.-> SC3

    subgraph SeedPool["Seed 节点池 × 5"]
        S1["Seed 1<br/>10 TiB PL3"]
        S2["Seed 2<br/>10 TiB PL3"]
        S3["Seed 3<br/>10 TiB PL3"]
        S4["Seed 4<br/>10 TiB PL3"]
        S5["Seed 5<br/>10 TiB PL3"]
    end

    S1 -.-> DNS
    S2 -.-> DNS
    S3 -.-> DNS
    S4 -.-> DNS
    S5 -.-> DNS

    P["统一代理入口 :4001"]

    P --> S1
    P --> S2
    P --> S3
    P --> S4
    P --> S5

    W["大规模 AKernel Worker 集群"] --> P

    style SchedulerPool fill:#dbeafe,stroke:#2563eb,fill-opacity:0.14
    style SeedPool fill:#dcfce7,stroke:#16a34a,fill-opacity:0.14
    style W fill:#f3e8ff,stroke:#9333ea,color:#333
```

### 资源规格对比

| 配置                      |  默认模式 | 高吞吐模式 |
| ------------------------- | --------: | ---------: |
| Seed 数量                 |         3 |          5 |
| Scheduler 数量            |         1 |          3 |
| Dragonfly 专用节点数      |         4 |          8 |
| 单 Seed 磁盘              |   500 GiB | 10 TiB PL3 |
| 总缓存盘容量              | 1,500 GiB |     50 TiB |
| 单 Seed CPU Request       |    0.5 核 |      16 核 |
| 单 Seed 内存 Request      |   512 MiB |    144 GiB |
| 单 Seed 内存 Limit        |     4 GiB |    320 GiB |
| 单 Scheduler CPU Request  |    0.5 核 |       4 核 |
| 单 Scheduler 内存 Request |   512 MiB |     16 GiB |
| CPU Limit                 |      2 核 |     不限制 |

高吞吐模式主要通过增加缓存节点、磁盘性能、内存和网络处理能力来提升整体分发能力。

50 TiB 是原始缓存盘总容量，考虑缓存副本和 GC 阈值后，实际可缓存的不同镜像数据量会更低。

## 9. 一个 Seed 故障后会发生什么？

```mermaid
flowchart TB
    W[AKernel Workers]
    P[Proxy Service :4001]

    W --> P

    P -->|正常转发| S1[Seed 1]
    P -.->|故障后摘除| S2[Seed 2 故障]
    P -->|正常转发| S3[Seed 3]

    S1 <-->|P2P| S3

    S1 --- D1[(PVC 1)]
    S2 --- D2[(PVC 2)]
    S3 --- D3[(PVC 3)]

    K[StatefulSet Controller]
    K -->|重新创建| NEW[Seed 2 新 Pod]
    NEW -->|重新挂载| D2

    style S2 fill:#fee2e2,stroke:#dc2626,color:#333
    style S1 fill:#dcfce7,stroke:#16a34a,color:#333
    style S3 fill:#dcfce7,stroke:#16a34a,color:#333
    style NEW fill:#dbeafe,stroke:#2563eb,color:#333
```

以 ACK 为例：

1. Seed 2 故障，Kubernetes 将其从可用 Service 后端中摘除。
2. 新的请求由 Seed 1 和 Seed 3 继续处理。
3. StatefulSet 重建 Seed 2。
4. 新 Pod 重新挂载原来的 PVC。
5. Seed 2 恢复服务并重新参与 P2P 分发。

这里有两个重要边界：

- 剩余 Seed 必须拥有所需缓存，或者能够从其他 Peer、源站重新获取数据。
- 默认只有一个 Scheduler，调度层仍存在单实例可用性风险。

作者已经通过小规模 Kind 环境验证了 Pod 重建、PVC 复用以及单 Seed 不可用时的缓存访问。完整的五 Seed、三 Scheduler 云上故障恢复仍需进一步验证。

---

## 10. 总结

可以把这个 PR 归纳为下面这张图。

```mermaid
flowchart LR
    A["AKernel<br/>镜像下载需求"]

    A --> B["统一代理入口<br/>4001"]

    B --> C["集中式 Seed 集群"]

    C --> D["本地磁盘缓存"]
    C --> E["跨节点 P2P"]
    C --> F["Registry 回源"]

    G["Scheduler 集群"] -.->|调度决策| C
    H["Kubernetes DNS"] -.->|服务发现| G

    style A fill:#f3e8ff,stroke:#9333ea,color:#333
    style B fill:#dbeafe,stroke:#2563eb,color:#333
    style C fill:#dcfce7,stroke:#16a34a,color:#333
    style G fill:#dbeafe,stroke:#2563eb,color:#333
```

**本质上，这个 PR 把 Dragonfly 简化成了一个具备 P2P 能力的分布式镜像缓存代理集群。**

它对 AKernel 的价值主要有四点：

- **降低部署复杂度**，移除 Manager、MySQL、Redis 等组件。
- **降低镜像仓库压力**，通过缓存和 P2P 减少重复回源。
- **支持横向扩展**，可以独立扩容 Seed 和 Scheduler。
- **保持接入兼容性**，AKernel 继续使用原有的 4001 代理地址。

从架构方向上看，这种方案比较符合 AKernel 大规模 Sandbox 并发启动、镜像重复使用率高的场景。
