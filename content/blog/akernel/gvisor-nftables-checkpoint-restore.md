---
title: gVisor 如何在快照恢复后保留 Docker 的网络规则与连接？
description: '以 gVisor PR #35 为例，追踪 nftables 与 legacy iptables 如何共存、连接跟踪状态如何恢复，再以 2026 年 12 月 26 日的版本为基线，讨论 sandboxd 与 AKernel 的接入、验证和回滚方案。'
kind: article
lang: zh-CN
publishedAt: '2026-12-31'
topics:
  - agent-infrastructure
  - networking
projects:
  akernel:
    workType: architecture
    repositories: [gvisor, sandboxd, akernel]
    components: [networking, runtime, lifecycle]
    related: [blog/akernel-dind-architecture]
sources:
  - label: 'gVisor PR #35 · nftables 与 legacy iptables 共存及快照恢复'
    url: https://github.com/akernel-dev/gvisor/pull/35
    revision: fd967057dd3229046756f77b629127e2b6fba749
  - label: sandboxd · 接入前的 gVisor 发行版本清单
    url: https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/third_party/runtime-versions.env#L15-L24
    revision: cba55f49128fa77f4a74b5e9e2d215f4f6b802e8
  - label: AKernel · 节点镜像与原生 DinD 的接入基线
    url: https://github.com/inclusionAI/AKernel/commit/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b
    revision: d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b
---

<style>
  [data-reading-theme='dark'] .mermaid-diagram .cluster > rect[style*='fill:'],
  [data-reading-theme='dark'] .mermaid-diagram .node:not(:has(.label[style*='color:'])) > .label-container[style*='fill:'] {
    fill-opacity: 0.14;
  }
</style>

<!-- prettier-ignore-start -->

## 第 1 章 nftables 与 legacy iptables 共存及 Docker 网络恢复

gVisor [PR #35](https://github.com/akernel-dev/gvisor/pull/35) 于 2026 年 12 月 25 日合入 `develop`，对应提交 [fd967057d](https://github.com/akernel-dev/gvisor/commit/fd967057dd3229046756f77b629127e2b6fba749)。

**运行在 gVisor 沙箱内的 Docker 可以在快照恢复后继续使用原有的网络规则和连接状态。** 同一个网络命名空间中，nftables 与 legacy iptables 可以同时工作。

合并版本在 netstack 中**默认开启 nftables**。显式传入 `--TESTONLY-nftables=false` 可以关闭该功能。[源码定义](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/runsc/config/flags.go#L164)

### 1.1 Docker in gVisor 的网络架构

以 Docker 在同一个 gVisor 沙箱内启动的两个容器为例。

- `client` 容器，需要访问其他服务。
- `web` 容器，提供 HTTP 服务，通过 `-p 8080:80` 发布端口。

两个容器连接到同一个自定义 Docker 网络。本例采用 DNAT 发布端口。第 3.4.2 节介绍 AKernel 使用 `docker-proxy` 发布端口的路径。

```mermaid
flowchart TB
    subgraph Sandbox["gVisor Sandbox"]
        subgraph Root["根网络命名空间 · Root NetNS"]
            Docker["Docker Daemon"]
            Port["沙箱 IP:8080"]
            NAT["端口映射规则<br/>DNAT"]
            Bridge["Docker Bridge"]
            Docker -.->|配置| NAT
            Port --> NAT --> Bridge
        end

        subgraph A["子网络命名空间 A"]
            Client["client 容器"]
            DNS["Docker 内置 DNS<br/>127.0.0.11:53"]
            RulesA["DNS 转换规则"]
            Client -->|查询 web| DNS
            DNS --> RulesA
        end

        subgraph B["子网络命名空间 B"]
            Web["web 容器<br/>监听 80 端口"]
            RulesB["独立网络规则"]
        end

        Client <-->|veth| Bridge
        Bridge <-->|veth| Web
    end

    style Root fill:#e8f1fc,stroke:#5285bf,color:#173452
    style A fill:#e3f5ee,stroke:#359578,color:#173452
    style B fill:#e3f5ee,stroke:#359578,color:#173452
```

**网络命名空间（Network Namespace，简称 NetNS）** 决定了网络规则和连接状态的隔离范围。

图中的根网络命名空间和两个容器网络命名空间各自维护独立的网络状态。

| 网络命名空间 | 主要职责 |
|---|---|
| Root NetNS | Docker 网桥、端口映射、转发、出口 NAT |
| client NetNS | client 网卡、DNS 转换规则、独立连接状态 |
| web NetNS | web 网卡、服务监听、独立网络规则和连接状态 |

这也解释了为什么 PR 要分别验证两个功能。

- **容器名解析**，例如 `curl http://web`，依赖子命名空间内的 Docker DNS 规则。
- **端口映射**，例如访问沙箱的 `8080` 端口，依赖根命名空间里的转发和 NAT 规则。

即使网卡、IP、路由全部恢复正常，丢失其中一部分防火墙规则，Docker 网络仍然可能不可用。

参考 [Docker DNS 机制](https://docs.docker.com/engine/network/#dns-services) 和 [端口映射机制](https://docs.docker.com/engine/network/port-publishing/)。

### 1.2 为什么需要 nftables 和 iptables 共存？

Linux 生态中存在多种配置防火墙规则的方式。

| 用户态命令 | 实际使用的后端 |
|---|---|
| `iptables-legacy` | 传统 iptables |
| `iptables-nft` | nftables |
| `nft` | nftables |

例如 Docker 可能使用 iptables，而容器内的网络代理使用 nftables。两者可能同时在一个网络命名空间中工作。

#### 1.2.1 PR 合并之前

```mermaid
flowchart TB
    subgraph NS["同一个 Network Namespace"]
        A["iptables-legacy"] --> IPT["IPTables"]
        B["iptables-nft"] --> NFT["NFTables"]
        C["nft"] --> NFT

        IPT --> CT1[("ConnTrack A")]
        NFT --> CT2[("ConnTrack B")]

        CT1 --> R1["独立超时清理"]
        CT2 --> R2["独立超时清理"]

        CT1 -.->|连接状态不一致| CT2
    end

    style CT1 fill:#fce4e4,stroke:#cc5555,color:#762828
    style CT2 fill:#fce4e4,stroke:#cc5555,color:#762828
```

两个后端各自维护连接跟踪状态，可能对同一条连接产生不同的判断。

#### 1.2.2 PR 合并之后

```mermaid
flowchart TB
    subgraph NS["同一个 Network Namespace"]
        A["iptables-legacy"] --> IPT["IPTables<br/>独立规则集"]
        B["iptables-nft"] --> NFT["NFTables<br/>独立规则集"]
        C["nft"] --> NFT

        IPT --> CT[("共享 ConnTrack<br/>连接状态与 NAT 映射")]
        NFT --> CT

        CT --> R["统一超时清理 Reaper"]
    end

    style CT fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style R fill:#d8f3e8,stroke:#23866b,color:#164c3e
```

**一个 NetNS，两套规则集，一张连接跟踪表，一个超时清理任务。**

不同 NetNS 之间仍然保持隔离。

对应源码 [NFTables.InitConnTrackOnce](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/pkg/tcpip/nftables/nftables.go#L877-L889)。

### 1.3 透明代理的回包为什么依赖 ConnTrack？

在透明代理场景中，客户端希望访问 `192.0.2.2:80`，nftables 的 REDIRECT 规则将请求转交给本地代理 `127.0.0.1:12345`。

```mermaid
sequenceDiagram
    participant C as 客户端
    participant S as gVisor Netstack
    participant P as 本地代理

    C->>S: 连接 192.0.2.2:80
    S->>S: nftables REDIRECT
    S->>S: ConnTrack 记录 NAT 映射
    S->>P: 转交 127.0.0.1:12345

    P->>S: 查询 SO_ORIGINAL_DST
    S-->>P: 原始目标 192.0.2.2:80

    Note over C,P: 此时新增一条只匹配 UDP 的 legacy iptables 规则

    P->>S: 代理先发送 TCP 数据
    S->>S: 查询共享 ConnTrack
    S->>S: 恢复原始地址映射
    S-->>C: 收到来自 192.0.2.2:80 的数据
```

ConnTrack 记录了这条连接的关键信息。

| 信息 | 示例 |
|---|---|
| 原始目的地址 | `192.0.2.2:80` |
| 重定向后的地址 | `127.0.0.1:12345` |
| 协议 | TCP |
| 回包处理方式 | 按原有 NAT 映射进行反向转换 |

#### 1.3.1 合并前的回包超时

PR 中有一个很有代表性的复现场景。

1. nftables 成功建立一条重定向 TCP 连接。
2. 代理已经接受连接。
3. 新增一条只匹配 UDP 的 legacy iptables 规则。
4. 代理主动发送第一段 TCP 数据。
5. 客户端等待五秒后超时。

为什么 UDP 规则会影响 TCP？

因为新增规则使 legacy iptables 开始参与数据包处理，但它原来的连接跟踪表中没有 nftables 创建的连接记录，导致回包处理出现问题。

#### 1.3.2 连接确认后固定回包映射

两个后端查询同一张 ConnTrack 表，同时在连接确认时固定回包方向的地址、端口及协议组合。

因此，后续新增的 NAT 规则不会重新映射已经确认的连接。

这也是为什么恢复后需要保留 ConnTrack。只恢复防火墙规则，无法完整还原已经建立的连接。

### 1.4 两套 NAT 规则同时命中怎么办？

共享连接表之后，还需要解决规则执行顺序的问题。

假设两套后端都为同一个数据包配置了地址转换，gVisor 必须避免重复转换。

PR #35 在每个 NAT 处理阶段按以下顺序选择映射。

```mermaid
flowchart TB
    A["数据包进入 NAT 处理阶段"]
    A --> B{"属于回包或已确认连接？"}

    B -->|是| C["沿用原有映射"]
    B -->|否| D{"legacy iptables<br/>是否命中 NAT？"}

    D -->|是| E["采用 legacy NAT"]
    D -->|否| F{"nftables<br/>是否命中 NAT？"}

    F -->|是| G["采用 nftables NAT"]
    F -->|否| H["记录本阶段无需转换"]

    C --> I["继续后续网络处理"]
    E --> I
    G --> I
    H --> I

    style C fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style E fill:#e1edff,stroke:#5285bf,color:#173452
    style G fill:#e1edff,stroke:#5285bf,color:#173452
```

有三个关键原则。

| 场景 | 处理结果 |
|---|---|
| legacy 和 nftables 都命中 NAT | legacy 映射生效 |
| legacy 没命中，nftables 命中 | nftables 映射生效 |
| 已经确认的连接 | 沿用已有映射 |

一个容易忽略的实现细节是 **No-op NAT**。

合并前，legacy iptables 没有匹配到 NAT 规则时，可能直接记录这条连接无需转换，导致后面的 nftables 失去执行 NAT 的机会。

合并后，只有两个后端都未匹配到 NAT 规则，才会记录本阶段无需转换。

另外，NAT 去重不会跳过正常的防火墙过滤。两套后端仍然可以执行各自的过滤策略。

对应源码 [iptables NAT 处理](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/pkg/tcpip/stack/iptables.go#L630-L666) 和 [nftables NAT 处理](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/pkg/tcpip/nftables/nftables.go#L101-L173)。

### 1.5 Docker 网络如何随快照恢复？

C/R（Checkpoint / Restore）指检查点保存与恢复。AKernel 的沙箱快照依赖这一机制保留 Docker 网络状态。

#### 1.5.1 快照究竟要保存什么？

```mermaid
flowchart TB
    subgraph Sandbox["运行中的 gVisor Sandbox"]
        subgraph Root["Root NetNS"]
            R1["网卡、网桥、路由"]
            R2["iptables / nftables 规则"]
            R3[("ConnTrack<br/>端口映射与连接")]
        end

        subgraph Child["Docker Child NetNS"]
            C1["veth、IP、路由"]
            C2["DNS 与代理规则"]
            C3[("ConnTrack<br/>子命名空间连接")]
        end
    end

    Root --> Save["Checkpoint"]
    Child --> Save

    Save --> Snapshot[("Sandbox Snapshot<br/>网络拓扑<br/>防火墙规则<br/>规则计数器<br/>连接跟踪与 NAT 映射")]

    style Snapshot fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style R2 fill:#fff1d6,stroke:#c5983d,color:#674a12
    style R3 fill:#fff1d6,stroke:#c5983d,color:#674a12
    style C2 fill:#fff1d6,stroke:#c5983d,color:#674a12
    style C3 fill:#fff1d6,stroke:#c5983d,color:#674a12
```

此前 gVisor 已有部分网络拓扑和 legacy iptables 的恢复能力。

PR #35 进一步补齐了 nftables 规则、表达式、计数器以及共享连接状态的序列化，并修复恢复过程中可能覆盖原有防火墙状态的问题。

#### 1.5.2 合并前的恢复流程为何会覆盖防火墙规则？

恢复沙箱时，gVisor 可能需要根据当前运行环境重新配置网络接口和路由。

合并前，`ReplaceConfig()` 在替换网络配置时还会替换防火墙状态。

```mermaid
flowchart TB
    A[("快照中的网络栈<br/>包含原有防火墙状态")]
    B["临时网络栈<br/>新网卡、新路由、空规则"]

    A --> C["ReplaceConfig"]
    B --> C

    C --> D["替换网卡和路由"]
    C --> E["同时替换防火墙状态"]

    E --> F["原有规则和连接状态丢失"]

    F --> G["Docker DNS 可能失效"]
    F --> H["端口映射可能失效"]
    F --> I["已有连接可能中断"]

    style E fill:#fce4e4,stroke:#cc5555,color:#762828
    style F fill:#fce4e4,stroke:#cc5555,color:#762828
```

也就是说，即使快照里已经保存了防火墙状态，恢复阶段仍然可能将它覆盖掉。

#### 1.5.3 PR 合并后的恢复过程

```mermaid
flowchart TB
    Snapshot[("Sandbox Snapshot")]
    Snapshot --> Load["反序列化网络状态"]

    Load --> Root["恢复 Root NetNS"]
    Load --> Child["恢复 Docker Child NetNS"]

    Temp["临时网络配置<br/>网卡与路由"] --> Root

    Root --> R["重新配置接口和路由<br/>保留原有规则及 ConnTrack"]
    Child --> C["取回各自网络栈<br/>保留独立规则及 ConnTrack"]

    R --> Prepare["PrepareRestore<br/>恢复所有网络栈的拓扑"]
    C --> Prepare

    Prepare --> Endpoints["RestoreEndpoints<br/>恢复网络端点"]

    Endpoints --> Complete["CompleteRestore<br/>恢复协议处理与连接清理任务"]

    Complete --> DNS["容器名解析正常"]
    Complete --> Port["端口映射正常"]
    Complete --> TCP["已有连接继续通信"]

    style R fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style C fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style Complete fill:#e1edff,stroke:#5285bf,color:#173452
```

##### 1.5.3.1 保留快照中的防火墙状态

`ReplaceConfig()` 替换接口和路由时，保留已经恢复的 iptables、nftables 和 ConnTrack。

##### 1.5.3.2 子网络命名空间独立恢复

Docker 子命名空间不会经过根网络命名空间的 `ConfigureNetwork()`。

因此 PR 在 `PrepareRestore()` 中增加了 nftables 初始化检查，仅在功能开启且没有恢复出规则集时创建空规则集。

##### 1.5.3.3 恢复连接的生命周期管理

保存前暂停连接超时清理任务，锁住连接表。恢复后等时钟可用，再重新启动清理任务。

这样已经建立的连接可以继续被正确跟踪，过期连接也能正常回收。

对应源码 [ReplaceConfig](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/pkg/tcpip/stack/stack.go#L2203-L2222)、[子命名空间初始化](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/pkg/sentry/socket/netstack/stack.go#L1196-L1208)、[完整网络恢复顺序](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/pkg/sentry/kernel/kernel.go#L1201-L1236)。

### 1.6 gVisor 网络恢复在 AKernel 中的位置

在 AKernel 的接入方案中，sandboxd 通过 runsc 发起快照与恢复，gVisor 负责保存和恢复各网络命名空间的状态。

```mermaid
flowchart TB
    User["用户 / Agent"]
    User --> AK["AKernel"]
    AK --> SD["sandboxd"]
    SD --> Runsc["runsc"]

    subgraph GV["gVisor Sandbox"]
        Runsc --> Sentry["Sentry 用户态内核"]
        Sentry --> NS["Netstack"]

        NS --> Root["Root NetNS"]
        NS --> Child["Docker Child NetNS"]

        Root --> FW["iptables + nftables"]
        Child --> CFW["iptables + nftables"]

        FW --> CT[("Root ConnTrack")]
        CFW --> CCT[("Child ConnTrack")]
    end

    SD -.->|发起快照与恢复| CR["Checkpoint / Restore"]

    CT <--> CR
    CCT <--> CR
    CR <--> Snapshot[("Sandbox Snapshot")]

    style GV fill:#f1f6fc,stroke:#5285bf,color:#173452
    style FW fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style CFW fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style CT fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style CCT fill:#d8f3e8,stroke:#23866b,color:#164c3e
```

PR #35 的改动仅涉及 gVisor，图中用绿色标出主要改动。sandboxd 与 AKernel 的接入方案见第 3 章。

对于需要在沙箱内运行 Docker、Docker Compose、网络代理的 Agent 工作负载，这使得保存和恢复一个已经配置好的开发环境更加可靠。

### 1.7 PR #35 的同机恢复验证范围

[PR #35 的验证记录](https://github.com/akernel-dev/gvisor/pull/35)涵盖 systrap 和 KVM 上的同机恢复测试，其中 Docker 29.10.2 搭配 `iptables-nft` 验证了容器名解析和端口映射。

| 验证项目 | systrap | KVM |
|---|:---:|:---:|
| 同机 Checkpoint / Restore | ✅ | ✅ |
| Docker 容器名解析 | ✅ | ✅ |
| Docker 端口映射 | ✅ | ✅ |
| 子网络命名空间独立规则恢复 | ✅ | ✅ |
| 已有重定向 TCP 连接恢复 | ✅ | ✅ |
| 恢复后启动新容器 | ✅ | ✅ |

表中结果来自 PR 作者的测试记录，未独立复测。跨主机迁移、旧版本快照兼容性以及 sandboxd、AKernel 的端到端集成仍需分别验证。

---

**同机快照恢复时，gVisor 会保留 Docker 网络中每个命名空间的防火墙规则、地址转换关系和已有连接状态。** 恢复后的容器可以继续按快照前的网络配置工作。

## 第 2 章 代码评审中的防火墙策略、连接跟踪与兼容性问题

[gVisor PR #35](https://github.com/akernel-dev/gvisor/pull/35) 的代码评审涉及防火墙策略、连接跟踪、快照恢复和 Linux 网络兼容性。本章按问题梳理故障原因、修复方式和批准合并的依据。

分析依据包括 GitHub 上的全部评审记录、14 条行内讨论、各次修订代码和最终 CI 结果。

---

### 2.1 两轮代码评审与修订过程

PR #35 经历两轮主要修订后获得批准。

| 项目 | 结果 |
|---|---|
| PR 作者 | `tianyuzhou95` |
| 评审者 | `iamWHTWD`、`hky1999` |
| 正式 Review | 4 次 |
| 行内讨论 | 14 条，全部已标记解决 |
| P0 | 3 条 |
| P1 | 3 条 |
| P2 | 7 条 |
| Nit | 1 条 |
| 最终状态 | APPROVED、MERGED |

优先级沿用评审者的原始标记，其中部分讨论涉及同一问题。

#### 2.1.1 Review 时间线

以下均为 2026 年 12 月 25 日北京时间。

```mermaid
flowchart TB
    A["13:05 提交 PR<br/>ba06d6060<br/>nftables 默认关闭"]

    A --> B["14:12 iamWHTWD<br/>发现 3 个 P2"]
    A --> C["14:49 hky1999<br/>发现 2 个 P0、2 个 P1<br/>2 个 P2、1 个 Nit"]

    B --> D["15:52 第一轮修复<br/>766dae0fd"]
    C --> D

    D --> E["修复连接跟踪与规则执行<br/>同时改为默认开启 nftables"]

    E --> F["16:26 补充修复<br/>69e3e9f34<br/>veth 恢复加锁"]

    F --> G["16:48 第二轮 Review<br/>发现 1 个 P0、1 个 P1、2 个 P2"]

    G --> H["17:31 最终修复<br/>fe4004628"]

    H --> I["17:53 APPROVED"]
    I --> J["18:02 合并 develop<br/>fd967057d"]

    style B fill:#fff0cc,stroke:#cc9900,color:#664400
    style C fill:#fce4e4,stroke:#cc5555,color:#762828
    style G fill:#fce4e4,stroke:#cc5555,color:#762828
    style H fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style I fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style J fill:#d8f3e8,stroke:#23866b,color:#164c3e
```

**初稿默认关闭 nftables。** 第一轮修订改为默认开启后，第二轮评审发现了旧版 `iptables-nft` 的兼容性问题，详见第 2.5 节。

原始记录：[首次 Review](https://github.com/akernel-dev/gvisor/pull/35#pullrequestreview-6504898495) · [第一轮详细 Review](https://github.com/akernel-dev/gvisor/pull/35#pullrequestreview-6505193241) · [第二轮 Review](https://github.com/akernel-dev/gvisor/pull/35#pullrequestreview-6506067516) · [最终批准](https://github.com/akernel-dev/gvisor/pull/35#pullrequestreview-6506464904)

### 2.2 评审问题在 gVisor 网络栈中的位置

```mermaid
flowchart TB
    subgraph UserSpace["沙箱内用户态"]
        Docker["Docker"]
        Proxy["Sidecar / GOST"]
        Tool["iptables-nft / nft"]
    end

    subgraph GV["gVisor Sentry"]
        subgraph Control["规则配置"]
            NL["Netlink<br/>P2 空链未激活"]
            Match["xtables 兼容层<br/>P0 端口匹配失效"]
            Validate["规则校验<br/>P2 跳转检查不完整"]
        end

        subgraph Data["数据包处理"]
            Filter["Filter<br/>P0 DROP 策略被覆盖"]
            NAT["NAT / REDIRECT"]
            CT[("ConnTrack<br/>P0 已确认连接被修改")]
            Reject["REJECT<br/>P1 ICMP 路由问题"]
        end

        Socket["TCP Socket<br/>P1 双栈原始地址查询"]
        Restore["Checkpoint / Restore<br/>P1、P2 开关与初始化问题"]
    end

    Docker --> NL
    Proxy --> Tool --> NL
    NL --> Match --> Validate
    Validate --> Filter
    Filter --> NAT
    Filter --> Reject
    NAT <--> CT
    Socket <--> CT
    Restore -.-> CT
    Restore -.-> Control

    style Match fill:#fce4e4,stroke:#cc5555,color:#762828
    style Filter fill:#fce4e4,stroke:#cc5555,color:#762828
    style CT fill:#fce4e4,stroke:#cc5555,color:#762828
    style Restore fill:#fff0cc,stroke:#cc9900,color:#664400
    style Reject fill:#fff0cc,stroke:#cc9900,color:#664400
    style Socket fill:#fff0cc,stroke:#cc9900,color:#664400
```

可以将这些问题归纳为五类。

| 类别 | 评审关注的问题 |
|---|---|
| 防火墙策略 | 应该丢弃的数据包能否被正确丢弃 |
| 连接跟踪 | 已建立的连接会不会被新规则破坏 |
| 快照恢复 | 快照配置和运行时配置不同怎么办 |
| Linux 网络兼容性 | REDIRECT、REJECT、双栈行为是否正确 |
| 默认开启风险 | 旧版 iptables-nft 是否能够正确工作 |

第 2.3 至 2.5 节分别讨论三个 P0 问题。

---

### 2.3 第一个 P0，DROP 策略可能被 NAT 覆盖

[原始 Review 意见](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053265802)

#### 2.3.1 正常情况下应该怎么工作？

假设一个容器配置了默认拒绝策略。

```mermaid
flowchart TB
    Packet["收到数据包"]
    Packet --> Filter["执行 Filter 规则"]

    Filter --> Match{"是否明确允许？"}

    Match -->|允许| Accept["继续处理"]
    Match -->|未匹配| Policy["执行默认策略"]

    Policy --> Drop["DROP 丢弃数据包"]

    style Accept fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style Drop fill:#fce4e4,stroke:#cc5555,color:#762828
```

默认策略设置为 DROP 时，没有匹配允许规则的数据包应该被丢弃。

#### 2.3.2 初稿的问题

初稿将默认策略的判断推迟到了整个处理流程的最后。

```mermaid
flowchart TB
    A["收到新连接的首包"]
    A --> B["执行 Filter 基本链"]
    B --> C["没有匹配规则<br/>返回 CONTINUE"]

    C --> D["暂未执行默认 DROP"]

    D --> E["继续执行 NAT"]
    E --> F["NAT 将裁决改为 ACCEPT"]

    F --> G["ConnTrack 确认连接"]
    G --> H["数据包被错误放行"]

    style D fill:#fff0cc,stroke:#cc9900,color:#664400
    style F fill:#fce4e4,stroke:#cc5555,color:#762828
    style H fill:#fce4e4,stroke:#cc5555,color:#762828
```

评审者指出，在特定混合处理场景下，甚至可能出现第一个包通过、第二个包被丢弃的异常行为。

问题出在两个模块的职责发生了冲突。

- Filter 负责决定是否允许数据包。
- NAT 负责进行地址和端口转换。
- NAT 的执行结果意外覆盖了 Filter 应当执行的默认策略。

#### 2.3.3 修复后的架构

```mermaid
flowchart TB
    A["数据包进入"]
    A --> B["执行基本链"]
    B --> C{"立即确定该链的裁决"}

    C -->|DROP| D["终止处理"]
    C -->|允许继续| E["执行 NAT"]

    E --> F["保留原有过滤裁决"]
    F --> G["确认 ConnTrack"]
    G --> H["继续网络处理"]

    style D fill:#fce4e4,stroke:#cc5555,color:#762828
    style C fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style F fill:#d8f3e8,stroke:#23866b,color:#164c3e
```

最终实现了两个约束。

1. 每条基本链执行结束时，立即处理自己的默认策略。
2. NAT 完成地址转换后，保留原来的过滤裁决。

对应回归测试 [TestFilterPolicyBeforeNAT](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/pkg/tcpip/nftables/nftables_test.go#L6477-L6508)。

#### 2.3.4 第二轮评审为何发现空基本链未生效？

[第二轮 Review 意见](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053887910)

第二轮评审将空基本链未生效的问题标为 P2。

第一轮修复后，单元测试已经通过。但评审者继续检查真实用户配置规则的路径。

```mermaid
flowchart TB
    subgraph Test["单元测试路径"]
        T1["创建默认 DROP 基本链"]
        T2["手动设置<br/>NFTablesConfigured = true"]
        T3["执行过滤策略"]
        T4["测试通过"]

        T1 --> T2 --> T3 --> T4
    end

    subgraph Real["真实 Docker / nft 路径"]
        R1["通过 Netlink 创建基本链"]
        R2["默认 DROP<br/>但没有任何具体规则"]
        R3["未触发 newRule"]
        R4["NFTablesConfigured 仍为 false"]
        R5["过滤链被跳过"]

        R1 --> R2 --> R3 --> R4 --> R5
    end

    style T4 fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style R4 fill:#fce4e4,stroke:#cc5555,color:#762828
    style R5 fill:#fce4e4,stroke:#cc5555,color:#762828
```

原来的实现只有在添加具体规则时，才认为 nftables 已经配置。

但一条没有具体规则的基本链，也可以具有默认 DROP 策略。

最终改为成功提交基本链时，就将其标记为已配置。

**第一轮修复了规则执行逻辑，第二轮修复了规则进入执行路径的条件。**

这是一次典型的单元测试与真实系统调用路径存在差异的案例。

---

### 2.4 第二个 P0，已确认连接可能被重新修改

[原始 Review 意见](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053265825)

问题的关键在于，连接确认后，回复方向的地址和端口已经构成哈希表查找键的一部分。

#### 2.4.1 ConnTrack 的内部结构

ConnTrack 通过哈希表管理网络连接。

一条连接通常包含原始方向和回复方向两个查找记录。

```mermaid
flowchart TB
    Conn["Connection"]

    Conn --> Original["Original Tuple<br/>原始方向"]
    Conn --> Reply["Reply Tuple<br/>回复方向"]

    Original --> Hash1["Hash 计算"]
    Reply --> Hash2["Hash 计算"]

    subgraph CT["ConnTrack Hash Table"]
        B1["Bucket 1"]
        B2["Bucket 2"]
        B3["Bucket 3"]
        B4["Bucket 4"]
    end

    Hash1 --> B1
    Hash2 --> B3

    style Reply fill:#e1edff,stroke:#5285bf,color:#173452
    style B3 fill:#e1edff,stroke:#5285bf,color:#173452
```

Tuple 可以理解为由以下信息组成的连接标识。

- 源 IP
- 源端口
- 目标 IP
- 目标端口
- 传输层协议

连接确认之后，回复方向的 Tuple 已经成为哈希表的查找键。

#### 2.4.2 共享 ConnTrack 后出现的新问题

考虑这样一个过程。

```mermaid
sequenceDiagram
    participant N as nftables
    participant C as ConnTrack
    participant I as legacy iptables

    N->>C: 创建仅跟踪的连接
    N->>C: 确认连接并登记 Reply Tuple

    Note over C: 连接已经存在于哈希表中

    I->>I: 后续安装新的网络规则
    I->>C: 处理已有连接的数据包

    Note over I,C: 初稿仍可能尝试配置 NAT

    C->>C: 修改已确认的 Reply Tuple

    Note over C: 查找键发生变化<br/>原有存储位置没有变化
```

评审者发现，初稿允许某些已经确认的连接再次进入 NAT 配置逻辑。

这会破坏哈希表的重要约束。

```mermaid
flowchart TB
    A["已确认的 Reply Tuple"]
    A --> B["原始查找键"]
    B --> C["Bucket 3"]

    A --> D["后续 NAT 修改查找键"]
    D --> E["新键对应 Bucket 7"]

    C --> F["记录仍保存在原位置"]
    E --> G["查找与清理使用新位置"]

    F --> H["连接表状态不一致"]
    G --> H

    style H fill:#fce4e4,stroke:#cc5555,color:#762828
```

可能产生的后果包括已有连接中断、超时清理异常，以及连接表内部结构损坏。

#### 2.4.3 最终修复

```mermaid
stateDiagram-v2
    [*] --> New

    state "新建连接" as New
    state "允许配置 NAT" as Configurable
    state "连接已确认" as Confirmed
    state "连接过期" as Expired

    New --> Configurable
    Configurable --> Confirmed: finalize
    Confirmed --> Confirmed: 沿用已有映射
    Confirmed --> Expired: 超时或关闭
    Expired --> [*]
```

合并版本增加了两层保护。

| 层级 | 修复方式 |
|---|---|
| 数据包处理层 | `CanConfigureNAT()` 判断当前是否允许创建新映射 |
| 连接数据结构层 | `ConfigureNAT()` 与 `finalize()` 使用同一把连接锁 |

核心约束是，**连接确认后，不能再改变它的回包查找键。**

作者还验证了先建立 TCP 连接，再分别添加 legacy filter、legacy NAT、nftables NAT 规则，原连接在三种情况下均能继续双向通信。

对应源码：[CanConfigureNAT](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/pkg/tcpip/stack/packet_buffer.go#L518-L526) · [连接确认加锁](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/pkg/tcpip/stack/conntrack.go#L821-L828)。

---

### 2.5 第三个 P0，默认开启 nftables 带来的兼容性问题

[第二轮 P0 Review 意见](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053887893)

旧版 `iptables-nft` 的端口匹配行为会直接影响 Docker、Harbor Sidecar 和 GOST 的网络策略。

#### 2.5.1 不同版本的 iptables-nft 有不同实现路径

```mermaid
flowchart TB
    A["Docker / Sidecar / GOST"]
    A --> B["iptables 命令"]

    B --> C["iptables-legacy"]
    B --> D["iptables-nft"]

    C --> E["Legacy IPTables"]

    D --> F["较新版本<br/>原生 nft 表达式"]
    D --> G["部分旧版本<br/>xt_tcp / xt_udp"]

    F --> H["原生匹配逻辑"]
    G --> I["xtables 兼容匹配逻辑"]

    I --> J["compatNoopMatch<br/>初稿未实际判断端口"]

    style J fill:#fce4e4,stroke:#cc5555,color:#762828
```

评审者发现，旧版 `iptables-nft 1.8.7` 使用的某些 TCP、UDP 匹配表达式，在 gVisor 中仍然是占位实现。

这意味着规则虽然能够成功安装，但端口、TCP 标志等条件可能被忽略。

#### 2.5.2 为什么默认开启会放大这个问题？

```mermaid
flowchart TB
    A["runsc 启动"]

    A --> B["原始默认配置<br/>nftables = false"]
    A --> C["第一轮修订<br/>nftables = true"]

    B --> D["部分工具回退到 legacy"]
    C --> E["工具选择 nftables"]

    E --> F["进入旧版 xtables 兼容路径"]
    F --> G["端口条件未被正确执行"]

    G --> H["无关流量也可能被重定向"]
    G --> I["代理和应用通信异常"]

    style C fill:#fff0cc,stroke:#cc9900,color:#664400
    style G fill:#fce4e4,stroke:#cc5555,color:#762828
```

评审者给出了两个选择。

| 方案 | 内容 |
|---|---|
| 方案 A | 保持默认关闭，后续单独评审默认开启 |
| 方案 B | 保留默认开启，先完成 TCP、UDP 兼容匹配 |

**最终作者选择了方案 B。**

#### 2.5.3 最终修复与实测结果

```mermaid
flowchart TB
    A["iptables-nft 1.8.7<br/>相同测试流量"]

    A --> B["修复前<br/>compatNoopMatch"]
    A --> C["修复后<br/>compatTCPUDPMatch"]

    B --> D["无关端口<br/>TCP 5 包 / UDP 1 包"]

    C --> E["无关端口<br/>TCP 0 包 / UDP 0 包"]
    C --> F["应匹配端口<br/>TCP 5 包 / UDP 1 包"]

    style D fill:#fce4e4,stroke:#cc5555,color:#762828
    style E fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style F fill:#d8f3e8,stroke:#23866b,color:#164c3e
```

最终补齐了以下能力。

- TCP、UDP 源端口与目的端口范围。
- 条件取反。
- TCP Flags 匹配。
- 协议和报文长度检查。
- 明确拒绝不支持的 TCP 选项。

作者报告恢复后计数器结果仍然符合预期，`iptables-nft 1.8.11` 也得到了相同结果。

对应源码 [compatTCPUDPMatch](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/pkg/tcpip/nftables/nft_xt_match.go#L66-L151)。

---

### 2.6 快照恢复方面发现的四条 Review 问题

两位评审者分别关注了配置开关、连接确认和 Docker 子命名空间初始化。

#### 2.6.1 保存和恢复时的配置可能不同

```mermaid
flowchart TB
    A[("Sandbox Snapshot")]

    A --> B["保存时开启<br/>恢复时开启"]
    A --> C["保存时开启<br/>恢复时关闭"]
    A --> D["保存时关闭<br/>恢复时开启"]
    A --> E["保存时关闭<br/>恢复时关闭"]

    B --> F["恢复原有规则<br/>保留连接状态"]
    C --> G["明确拒绝恢复"]
    D --> H["初始化缺失的<br/>nftables 规则集"]
    E --> I["继续 legacy 路径"]

    style F fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style G fill:#fce4e4,stroke:#cc5555,color:#762828
    style H fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style I fill:#d8f3e8,stroke:#23866b,color:#164c3e
```

上图描述合并版本的处理逻辑。

需要注意，拒绝恢复的判断依据是快照中是否已经存在 nftables 对象，即使其中没有实际规则，也可能触发。

#### 2.6.2 为什么开启后再关闭会有问题？

原本两个后端存在明确的分工。

```mermaid
sequenceDiagram
    participant I as legacy iptables
    participant N as nftables
    participant C as ConnTrack

    I->>I: 发现快照中存在 nftables 状态
    I->>N: 将连接确认交给 nftables

    N->>N: 当前运行时开关已关闭
    N-->>I: 直接返回

    Note over I,C: 两个后端都没有完成连接确认

    C->>C: 缺少正确的回包记录
```

修复后的实现同时做了两件事。

- 恢复阶段检查配置是否兼容。
- 处理每个数据包时检查 nftables 是否实际启用。

第二轮 Review 又发现，无外部网络参数时可能提前返回，跳过上述检查，因此最终将开关校验提前。

#### 2.6.3 为什么子命名空间需要额外处理？

```mermaid
flowchart TB
    Load["Kernel.LoadFrom"]

    Load --> Root["Root NetNS"]
    Load --> Child["Docker Child NetNS"]

    Root --> Configure["ConfigureNetwork"]
    Configure --> Init1["InitNFTables"]

    Child --> Skip["跳过根网络配置流程"]
    Skip --> Prepare["PrepareRestore"]
    Prepare --> Init2["InitNFTables"]

    Init1 --> Check{"已有规则集？"}
    Init2 --> Check

    Check -->|有| Keep["保留恢复出的规则"]
    Check -->|无且已启用| Create["创建空规则集"]

    style Init2 fill:#fff0cc,stroke:#cc9900,color:#664400
    style Keep fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style Create fill:#d8f3e8,stroke:#23866b,color:#164c3e
```

根命名空间会经过 `ConfigureNetwork()`，Docker 子命名空间直接使用快照恢复出的网络栈。

因此，必须保证子命名空间也完成必要的 nftables 初始化，否则恢复后访问 Netlink 接口时可能遇到空对象。

相关讨论：[开关不一致](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053062323) · [逐包启用判断](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053265830) · [子命名空间初始化](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053265845) · [提前返回问题](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053887904)。

---

### 2.7 其他 Linux 网络兼容性问题

#### 2.7.1 REDIRECT 间接跳转校验

[原始 Review](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053062329)

普通规则链可以被不同入口通过 `jump` 或 `goto` 调用。

```mermaid
flowchart TB
    A["NAT OUTPUT"]
    B["NAT PREROUTING"]
    C["Filter INPUT"]

    A -->|jump| D["普通规则链"]
    B -->|goto| D
    C -->|jump| D

    D --> E["REDIRECT"]

    E --> F["递归检查所有来源"]

    F --> G["NAT OUTPUT 合法"]
    F --> H["NAT PREROUTING 合法"]
    F --> I["Filter INPUT 不合法"]

    style G fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style H fill:#d8f3e8,stroke:#23866b,color:#164c3e
    style I fill:#fce4e4,stroke:#cc5555,color:#762828
```

最终在规则批次提交前递归检查显式跳转路径，存在不合法入口时拒绝提交。

#### 2.7.2 IPv4 / IPv6 双栈代理获取错误的原始地址

[原始 Review](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053265837)

双栈代理可以通过同一个 IPv6 监听套接字接受 IPv4 和 IPv6 连接。

评审发现，原始目的地址查询可能发生地址族不匹配。

| 实际连接 | 查询方式 | 修复后 |
|---|---|---|
| IPv4 | `SO_ORIGINAL_DST` | 返回 IPv4 原目标 |
| IPv4 | `IP6T_ORIGINAL_DST` | 返回错误 |
| IPv6 | `SO_ORIGINAL_DST` | 返回错误 |
| IPv6 | `IP6T_ORIGINAL_DST` | 返回 IPv6 原目标 |

这样可以避免代理取得一个被错误转换或截断的目的地址。

#### 2.7.3 REJECT 回包路由问题

[第一轮 Review](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053062334) · [第二轮 Review](https://github.com/akernel-dev/gvisor/pull/35#discussion_r5053887898)

```mermaid
flowchart TB
    A["数据包到达 PREROUTING"]
    A --> B["命中 REJECT"]

    B --> C{"是否为 IPv4 广播？"}

    C -->|是| D["禁止发送 ICMP 回包"]
    C -->|否| E["确定入接口 InputNICID"]

    E --> F["确定正确的本地源地址"]
    F --> G["查找返回路由"]
    G --> H["发送 ICMP / ICMPv6<br/>Port Unreachable"]

    style D fill:#fff0cc,stroke:#cc9900,color:#664400
    style H fill:#d8f3e8,stroke:#23866b,color:#164c3e
```

第一轮解决了 PREROUTING 是否支持 REJECT 的问题。

第二轮进一步解决了 IPv6 链路本地地址、多网卡路由、IPv4 广播，以及辅助 IP 地址的回包行为。

---

### 2.8 为什么最终可以批准合并？

最终版本 `fe4004628` 获得了 `hky1999` 的 APPROVED，并且后续 CI 构建成功。

#### 2.8.1 验证范围

下表汇总了作者在 [PR 中记录的测试结果](https://github.com/akernel-dev/gvisor/pull/35)。

| 验证项目 | 结果 |
|---|---|
| Bazel 测试目标 | 89 个通过 |
| nogo 静态检查目标 | 9 个通过 |
| Race 测试目标 | 4 个通过 |
| Docker nftables 集成测试 | 20 个通过 |
| 最终修订 Docker C/R | 3 轮通过 |
| IPv4 / IPv6 REDIRECT 恢复 | 通过 |
| 空基本链策略 | 通过 |
| 恢复开关不兼容检查 | 通过 |
| GitHub CI amd64 构建 | ✅ |
| GitHub CI arm64 构建 | ✅ |

#### 2.8.2 与 Harbor、TB4.1 相关的验证

Harbor Sidecar 和 GOST 的网络策略探针覆盖了以下六种组合，可供 AKernel Agent 工作负载验证时参考。

| Docker 版本 | legacy iptables | iptables-nft 1.8.7 | iptables-nft 1.8.11 |
|---|:---:|:---:|:---:|
| 28.3.3 | ✅ | ✅ | ✅ |
| 29.1.3 | ✅ | ✅ | ✅ |

六种组合都通过了 Harbor Sidecar 和 GOST 网络策略探针测试。

需要区分验证范围：

- systrap、KVM 两个平台各 10 轮同机恢复是评审前的验证记录。
- 最终修订的专项复测主要在 systrap 上完成。
- Harbor 测试覆盖网络策略，完整 Oracle 没有重新执行。
- 基线已有的两项 comment 匹配失败和一项 nogo 问题仍然存在。

评审记录、各次代码修订和 [GitHub Actions 构建结果](https://github.com/akernel-dev/gvisor/actions/runs/51763836602) 已交叉核对。上述运行时测试结果来自 PR 作者的记录，未独立复测。

### 2.9 AKernel 接入时的评审重点

AKernel 沙箱网络的可靠性涉及运行时正确性、状态恢复正确性和生态兼容性。

```mermaid
flowchart TB
    A["AKernel 沙箱网络可靠性"]

    A --> B["运行时正确性"]
    A --> C["状态恢复正确性"]
    A --> D["生态兼容性"]

    B --> B1["过滤策略不能被覆盖"]
    B --> B2["已确认连接不能被改写"]

    C --> C1["每个 NetNS 独立恢复"]
    C --> C2["快照与运行时配置兼容"]
    C --> C3["后台任务正确恢复"]

    D --> D1["不同 Docker 版本"]
    D --> D2["不同 iptables 后端"]
    D --> D3["Sidecar 与透明代理"]

    B1 --> Goal["可预测的沙箱网络行为"]
    B2 --> Goal
    C1 --> Goal
    C2 --> Goal
    C3 --> Goal
    D1 --> Goal
    D2 --> Goal
    D3 --> Goal

    style Goal fill:#d8f3e8,stroke:#23866b,color:#164c3e
```

sandboxd 和 AKernel 接入时，建议重点检查以下四项。

| 关注点 | 原因 |
|---|---|
| 运行时版本与配置记录 | 默认开启后，需要明确快照恢复和版本回滚的兼容关系 |
| 多 NetNS 恢复测试 | Docker 根网络正常，并不能保证每个子容器网络正常 |
| 存量连接测试 | 新连接能建立，并不能证明快照前的连接仍然可用 |
| 真实工作负载测试 | 单元测试无法覆盖所有 Docker、iptables 和代理组合 |

**PR #35 已通过 Docker C/R 测试，评审者仍进一步检查了防火墙策略、连接数据结构、配置生命周期和真实用户态工具兼容性。**

三个 P0 恰好分别对应策略是否正确、状态是否可靠、默认开启是否具备足够的兼容性。这也是后续评审类似 gVisor 底层能力时，可以复用的一套思路。

## 第 3 章 sandboxd 与 AKernel 的接入方案、验证与回滚

基于第 3.1 节列出的 sandboxd 和 AKernel 版本，建议分两个阶段接入 [gVisor PR #35](https://github.com/akernel-dev/gvisor/pull/35)。

- **第一阶段，升级运行时。** 让 AKernel 具备 nftables 与 legacy iptables 共存、Docker 子网络命名空间规则恢复、连接跟踪恢复的能力，保持现有 Docker 网络行为。
- **第二阶段，升级 Docker 网络方案。** 在第一阶段验证通过后，再考虑让 Docker 29 使用 iptables-nft 管理网络规则，逐步减少 AKernel 手工配置的网络规则。

第一阶段的代码改动比较集中，主要工作量在跨仓库的制品升级和真实网络 C/R 验证。

---

### 3.1 三个仓库的版本基线与依赖关系

本章以 2026 年 12 月 26 日核对的三个上游提交为基线。图表中的“当前”指该日期对应的版本和配置。

| 仓库 | 当前分析版本 | 状态 |
|---|---|---|
| gVisor | [`fd967057d`](https://github.com/akernel-dev/gvisor/commit/fd967057dd3229046756f77b629127e2b6fba749) | PR #35 已合并 |
| sandboxd | [`cba55f49`](https://github.com/inclusionAI/sandboxd/commit/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8) | main，仍使用 gVisor `.12` |
| AKernel | [`d4065aa8`](https://github.com/inclusionAI/AKernel/commit/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b) | develop，固定上述 sandboxd |

分析节点镜像的构建依赖时，以 AKernel 固定的 sandboxd 子模块提交为准。

#### 3.1.1 从 AKernel 节点镜像追溯 gVisor 版本

```mermaid
flowchart TB
    A["AKernel develop<br/>d4065aa8"]
    B["src/sandboxd<br/>cba55f49"]
    C["third_party/runtime-versions.env"]
    D["gVisor release<br/>20261012.0-akernel.12"]
    E["gVisor 源码<br/>d6f28d5a7"]
    F["AKernel Node 镜像"]
    G["PR #35 已合并<br/>fd967057d"]
    H["待构建和验证的新发行包"]

    A --> B
    B --> C
    C --> D
    D --> E
    D --> F

    E -.->|后续提交| G
    G --> H
    H -.->|待更新版本| C

    style D fill:#fff0d5,stroke:#d97706
    style E fill:#fff0d5,stroke:#d97706
    style G fill:#dcfce7,stroke:#16a34a
    style H fill:#dbeafe,stroke:#2563eb
```

`.12` 发行包对应的源码 `d6f28d5a7` 是 **PR #35 合并前的基线**。

截至 2026 年 12 月 26 日，公开可见的最新发行包为 [.12](https://github.com/akernel-dev/gvisor/releases/tag/release-20261012.0-akernel.12)。

#### 3.1.2 nftables 默认开关的版本差异

`.12` 和 PR #35 初稿都默认关闭 nftables。第一轮修订将默认值改为开启，合并版本保留了这一设置。

| 版本 | `TESTONLY-nftables` 默认值 |
|---|---|
| 当前 `.12` | `false` |
| PR #35 合并版本 | `true` |
| 新版本显式传入 `--TESTONLY-nftables=false` | `false` |

源码对照：[合并前 flags.go](https://github.com/akernel-dev/gvisor/blob/d6f28d5a7b398b9666859447914f1abc98a5e5c8/runsc/config/flags.go#L164) · [合并后 flags.go](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/runsc/config/flags.go#L164)

因此，新版 runsc 接入后，sandboxd 默认就能使用这个能力，无需额外设计一个 SDK 开关。

---

### 3.2 AKernel 的三层网络架构

AKernel 运行 Docker in Docker 时，至少有三层网络，每层都有自己的职责。

```mermaid
flowchart TB
    Client["外部客户端 / SDK"]

    subgraph Host["第一层 · AKernel 节点"]
        SD["sandboxd"]
        ACL["Network ACL"]
        NAT["iptables / bpfnat"]
        TAP["Host TAP"]
        SD --> ACL
        ACL --> NAT
        NAT --> TAP
    end

    subgraph Outer["第二层 · runsc 外层沙箱"]
        ETH["eth0"]
        FW["legacy iptables<br/>FORWARD / MASQUERADE"]
        Proxy["docker-proxy"]
        Bridge["Docker Bridge"]
        ETH --> FW
        FW --> Bridge
        ETH --> Proxy
    end

    subgraph Inner["第三层 · Docker 容器网络命名空间"]
        A["容器 A<br/>DNS / nftables / Conntrack"]
        B["容器 B<br/>DNS / nftables / Conntrack"]
    end

    Client --> ACL
    TAP --> ETH
    Bridge --> A
    Bridge --> B
    Proxy --> B
    A -.->|服务名解析与通信| B

    style FW fill:#fef3c7,stroke:#d97706
    style A fill:#dcfce7,stroke:#16a34a
    style B fill:#dcfce7,stroke:#16a34a
```

| 网络层 | 当前负责人 | PR #35 的影响 |
|---|---|---|
| 节点网络 | sandboxd | 保持现有实现，验证兼容性 |
| 外层沙箱网络 | gVisor netstack | 支持 legacy 与 nftables 共存及恢复 |
| Docker 容器网络 | Docker + gVisor | 恢复各自的规则、计数器和连接跟踪 |

sandboxd 的 `nat_backend` 配置控制节点网络。

```toml
[plugin.network]
nat_backend = "iptables"
```

接入 #35 无需将它改成 nftables，也无需修改现有 bpfnat 实现。

源码：[AKernel sandboxd_config.toml](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/deploy/standalone/config/sandboxd_config.toml#L10-L20)

---

### 3.3 sandboxd 的接入改动

#### 3.3.1 复用沙箱创建、保存与恢复流程

sandboxd 在新建沙箱和从快照恢复时都会调用 `Create`，再通过 `SetNetworkArgs` 传入对应的网络配置。

```mermaid
sequenceDiagram
    participant AK as AKernel
    participant SD as sandboxd
    participant R as runsc
    participant N as netstack

    AK->>SD: 创建沙箱
    SD->>R: Create，network=sandbox
    SD->>R: SetNetworkArgs，传入 TAP 和 IP
    SD->>R: StartRoot
    R->>N: 初始化网络栈

    Note over R,N: Docker 创建网桥及子网络命名空间

    AK->>SD: 创建快照
    SD->>R: runsc checkpoint
    R->>N: 保存规则、计数器和 Conntrack

    Note over AK,N: 开始恢复

    AK->>SD: 从快照恢复
    SD->>SD: 准备镜像、存储和目标网络
    SD->>R: Create
    SD->>R: SetNetworkArgs，传入目标 TAP
    SD->>R: containerManager.Restore
    R->>N: 更新接口和路由，保留原规则
    N-->>R: 恢复根网络及子网络连接
    R-->>SD: 恢复完成
    SD-->>AK: Sandbox Ready
```

对应的代码入口如下。

| 文件 | 作用 | 建议 |
|---|---|---|
| [handler.go](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/pkg/runtime/runsc/handler.go#L360-L385) | 创建和恢复 runsc | 保留 |
| [client.go](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/pkg/runtime/runsc/client.go#L153-L159) | 拼装运行时参数 | 保留，补测试 |
| [client.go Restore](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/pkg/runtime/runsc/client.go#L525-L599) | 传递目标网络并调用恢复 RPC | 保留 |
| [network.go](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/pkg/runtime/runsc/network.go#L25-L40) | 保持沙箱网卡名 `eth0` | 保留 |

sandboxd 已经允许恢复后的宿主机 TAP、沙箱 IP 发生变化，同时维持沙箱内部 `eth0` 名称稳定。

PR #35 正好补齐了新网络配置替换旧配置时，保存原有防火墙及连接状态的能力。

#### 3.3.2 sandboxd 真正需要修改的文件

##### 3.3.2.1 P0：升级 gVisor 制品

核心文件为 [third_party/runtime-versions.env](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/third_party/runtime-versions.env#L15-L24)。

需要更新五项配置以及候选构建的来源注释。

```bash
GVISOR_RELEASE=<包含PR35的新发行版本>

GVISOR_AMD64_URL=<新版本amd64归档地址>
GVISOR_AMD64_SHA512=<实际归档摘要>

GVISOR_ARM64_URL=<新版本arm64归档地址>
GVISOR_ARM64_SHA512=<实际归档摘要>
```

版本号和 SHA-512 等新候选包发布后确定。

同时继续使用现有的 [install-gvisor.sh](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/third_party/install-gvisor.sh) 安装完整运行时。

```mermaid
flowchart TB
    A["gvisor-amd64.tar.bz2<br/>gvisor-arm64.tar.bz2"]
    B["SHA-512 校验"]
    C["install-gvisor.sh"]
    D["runsc"]
    E["containerd-shim-runsc-v1"]
    F["gvisor-bin"]
    G["checkpointgofer"]
    H["gvisor_sentry"]
    I["runsc-fd-parking"]
    J["其他辅助程序"]

    A --> B --> C
    C --> D
    C --> E
    C --> F
    F --> G
    F --> H
    F --> I
    F --> J

    style C fill:#dbeafe,stroke:#2563eb
    style D fill:#dcfce7,stroke:#16a34a
    style F fill:#dcfce7,stroke:#16a34a
```

runsc、shim 以及五个辅助程序必须来自同一套发行包。

##### 3.3.2.2 P1：补充运行时回归测试

| 文件或目录 | 建议新增的验证 |
|---|---|
| `pkg/runtime/runsc/client_test.go` | nftables 参数透传及默认参数回归 |
| `test/e2e/` | legacy 与 nftables 共存 |
| `test/e2e/` | 多个子网络命名空间 C/R |
| `test/e2e/` | 已建立 NAT 连接恢复 |
| `doc/checkpoint-restore.md` | nftables 快照兼容性和恢复限制 |

##### 3.3.2.3 P2：配置和文档

现有 sandboxd 已经支持运行时扩展参数。

```toml
[plugin.runtime.runsc]
platform = "systrap"
background_restore = true

extra_args = [
    "--net-raw=true",
    "--allow-packet-socket-write=true"
]
```

这是 Docker 28+ bridge 网络所需的节点配置，应仅在可信的 DinD 节点上启用对应权限。

如果要验证 KVM，则将节点配置调整为 `platform = "kvm"`，并确认节点具备可用的 `/dev/kvm`。

注意两个细节。

- 显式设置 `extra_args` 会替换默认参数列表，需要保留原有必要参数。
- SDK 的 `extra_config.enableKVM` 只适用于 runc。runsc 的 KVM 平台由节点配置选择。

参考 [sandboxd 配置定义](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/config/config.go#L244-L250) 和 [enableKVM 校验](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/internal/server/server.go#L1684-L1687)。

---

### 3.4 AKernel 的接入改动

#### 3.4.1 首先升级依赖和节点镜像

AKernel 的节点镜像构建流程复用了 sandboxd 的运行时版本清单。

```mermaid
flowchart TB
    A["sandboxd main<br/>合入新版 gVisor"]
    B["AKernel<br/>src/sandboxd gitlink"]
    C["builder/qualification-sources.json"]
    D["third_party/runtime-versions.env"]
    E["deploy/scripts/build-image.sh"]
    F["builder/node.Dockerfile"]
    G["下载并校验 gVisor 归档"]
    H["AKernel Node Image"]
    I["Standalone"]
    J["Kubernetes Worker"]

    A --> B
    B --> C
    B --> D
    D --> E
    E --> F
    F --> G
    G --> H
    H --> I
    H --> J

    style B fill:#fef3c7,stroke:#d97706
    style C fill:#fef3c7,stroke:#d97706
    style H fill:#dcfce7,stroke:#16a34a
```

AKernel 第一阶段建议修改以下内容。

| 文件 | 修改内容 | 优先级 |
|---|---|---|
| `src/sandboxd` | 更新至含新 gVisor 清单的 sandboxd 提交 | P0 |
| [builder/qualification-sources.json](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/builder/qualification-sources.json#L1-L29) | 同步 sandboxd 提交、gVisor release 和 source | P0 |
| `builder/scripts/test_runtime_contract.py` | 补充运行时清单与来源记录一致性检查 | P1 |
| `deploy/tests/checkpoint_conntrack/` | 扩展 nftables 专项验证 | P1 |
| `sdk/python/tests/integration/test_dind_network.py` | 建议新增原生 DinD 网络 C/R 测试 | P1 |

现有 [build-image.sh](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/deploy/scripts/build-image.sh#L171-L181) 和 [node.Dockerfile](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/builder/node.Dockerfile#L70-L106) 已经支持完整运行时归档下载和校验，预计可以直接复用。

#### 3.4.2 DinD 的两条启动路径与端口发布方式

第 1.1 节用 DNAT 说明 Docker 的端口映射。AKernel `d4065aa8` 的两条 DinD 启动路径在 bridge 模式下都关闭了 dockerd 的自动防火墙配置，并启用了 `docker-proxy`。

```mermaid
flowchart TB
    A["DockerRuntime.start"]

    A -->|按需拉取镜像| B["原生 DinD"]
    A -->|预注册镜像| C["SDK 预注册路径"]

    B --> D["/__dind/start-docker"]
    D --> E["优先使用 legacy iptables"]
    E --> F["手工配置 FORWARD<br/>MASQUERADE"]

    C --> G["_docker_network_guest.py"]
    G --> H["要求 iptables-legacy"]
    H --> I["AKERNEL_DIND_FWD<br/>AKERNEL_DIND_NAT"]

    F --> J["dockerd"]
    I --> J

    J --> K["iptables=false"]
    J --> L["ip6tables=false"]
    J --> M["userland-proxy=true"]

    J --> N["Docker Bridge / DNS / IPAM"]

    style E fill:#fef3c7,stroke:#d97706
    style H fill:#fef3c7,stroke:#d97706
    style K fill:#fee2e2,stroke:#dc2626
    style M fill:#dbeafe,stroke:#2563eb
```

##### 3.4.2.1 路径一：原生 DinD

相关文件：

- [builder/dind/start-docker](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/builder/dind/start-docker#L26-L33)
- [builder/dind/daemon.json](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/builder/dind/daemon.json#L1-L15)

`daemon.json` 中与端口发布相关的配置如下。

```json
{
  "iptables": false,
  "ip6tables": false,
  "userland-proxy": true
}
```

启动器优先使用 legacy 工具，并手动设置转发和 MASQUERADE。

##### 3.4.2.2 路径二：SDK 预注册镜像

相关文件：

- [_docker_runtime.py](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/sdk/python/akernel_sdk/_docker_runtime.py#L317-L338)
- [_docker_network_guest.py](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/sdk/python/akernel_sdk/_docker_network_guest.py#L18-L53)

这条路径显式依赖 `iptables-legacy`，并在沙箱内建立自己的转发和 NAT 链。

**因此，仅升级 runsc 后访问 Docker 发布端口成功，还不能证明 nftables 的 DNAT 能力已经得到验证。**

流量可能全部经过 docker-proxy。

因此，第一阶段需要分别验证端口代理和 DNAT 路径。

---

### 3.5 第二阶段如何简化 Docker 网络配置？

PR #35 为后续简化网络实现创造了条件。

#### 3.5.1 AKernel 基线架构与可选的目标架构

```mermaid
flowchart TB
    subgraph Current["当前架构"]
        A["AKernel 启动脚本"]
        B["手工维护 legacy 规则"]
        C["Docker 管理网桥和 DNS"]
        D["docker-proxy 发布端口"]

        A --> B
        A --> C
        C --> D
    end

    subgraph Future["后续可选架构"]
        E["Docker 29"]
        F["iptables-nft"]
        G["gVisor nftables"]
        H["Docker 管理 NAT 与转发"]
        I["业务侧 nftables 规则"]
        J["同一命名空间共享 Conntrack"]

        E --> F --> G
        G --> H
        G --> I
        H --> J
        I --> J
    end

    Current -.->|专项验证通过后迁移| Future

    style B fill:#fef3c7,stroke:#d97706
    style G fill:#dcfce7,stroke:#16a34a
    style J fill:#dcfce7,stroke:#16a34a
```

如果要实现这个目标，建议另开一个 AKernel PR，集中修改以下文件。

| 文件 | 后续调整方向 |
|---|---|
| `builder/dind/start-docker` | 调整 legacy 工具优先级，减少手工规则 |
| `builder/dind/daemon.json` | 验证 Docker 自动管理 iptables |
| `builder/dind/Dockerfile` | 确认 Docker 和 iptables-nft 工具版本 |
| `_docker_network_guest.py` | 调整强制 legacy 的逻辑 |
| `_docker_runtime.py` | 调整 dockerd 参数和 PATH |

验证 Docker 29 时，需要区分两种防火墙配置方式。

- Docker 通过 `iptables-nft` 操作 nftables。
- Docker 使用原生 nftables firewall backend。

PR #35 已记录 Docker 29.10.2 配合 `iptables-nft` 的验证结果。Docker 原生 nftables 后端仍需独立验收。

AKernel `d4065aa8` 的默认测试版本是 Docker 28.3.3。升级到 Docker 29 时，还要同步验证 containerd、镜像按需加载和 `lazy-pull`，避免网络验证通过却引入存储回退。

参考 [AKernel Docker 版本及升级要求](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/builder/image-bridge/README.md#L59-L74)。

---

### 3.6 跨仓库的验证与发布顺序

可沿用 gVisor `.12` 的接入流程。

参考 [sandboxd PR #178](https://github.com/inclusionAI/sandboxd/pull/178) 和 [AKernel PR #261](https://github.com/inclusionAI/AKernel/pull/261)。

```mermaid
flowchart TB
    A["gVisor PR #35 已合并"]

    B["构建 Candidate<br/>amd64 + arm64"]
    C["记录源码 SHA<br/>归档 SHA-512"]
    D["sandboxd 完整运行时测试"]
    E["AKernel Standalone E2E"]
    F["DinD 网络专项 C/R"]

    G{"全部通过？"}

    H["修复问题并重新构建候选包"]
    I["发布已验证的原始归档"]

    J["sandboxd PR<br/>更新 runtime-versions.env"]
    K["合入 sandboxd main"]
    L["AKernel PR<br/>更新子模块和来源记录"]
    M["重新构建 Node 镜像"]
    N["灰度部署"]

    A --> B --> C
    C --> D
    C --> E
    C --> F

    D --> G
    E --> G
    F --> G

    G -->|失败| H
    H --> B
    G -->|通过| I
    I --> J --> K --> L --> M --> N

    style A fill:#dcfce7,stroke:#16a34a
    style I fill:#dbeafe,stroke:#2563eb
    style N fill:#dcfce7,stroke:#16a34a
```

有三个具体实施细节。

**第一，gVisor 使用现有候选包工作流。**

- [akernel-candidate.yml](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/.github/workflows/akernel-candidate.yml)
- [akernel-promote.yml](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/.github/workflows/akernel-promote.yml)

通过验证之后，直接发布候选包的原始字节，避免重新编译导致验证版本与发布版本发生差异。

**第二，sandboxd 已支持临时版本清单。**

```bash
RUNTIME_VERSIONS_FILE=/tmp/runtime-versions.env \
    make e2e-runtime-suite
```

临时清单需要包含全部运行时制品信息。

**第三，AKernel 的候选包验证需要隔离的测试提交。**

AKernel 构建脚本会清除外部传入的 `GVISOR_*` 变量，重新读取子模块版本清单。`make standalone` 还会检查 sandboxd 子模块是否干净且与父仓库提交记录一致。

因此建议在隔离的测试仓库中准备临时 sandboxd 提交和对应的 AKernel gitlink，确保真正测试到候选制品。

参考 [standalone 源码检查逻辑](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/deploy/standalone/manage.py#L101-L116)。

---

### 3.7 分层验证接入结果

建议分为四层验证，逐层排除问题。

```mermaid
flowchart TB
    A["第一层 · 制品验证<br/>确认运行的是新 runsc"]
    B["第二层 · sandboxd<br/>生命周期与网络恢复"]
    C["第三层 · AKernel<br/>Docker / Compose 业务恢复"]
    D["第四层 · nftables 专项<br/>规则、计数器、已有连接"]
    E["同机 systrap / KVM 验收"]
    F["灰度发布"]

    A --> B --> C --> D --> E --> F

    style A fill:#e0f2fe,stroke:#0284c7
    style B fill:#dbeafe,stroke:#2563eb
    style C fill:#ede9fe,stroke:#7c3aed
    style D fill:#fef3c7,stroke:#d97706
    style E fill:#dcfce7,stroke:#16a34a
    style F fill:#dcfce7,stroke:#16a34a
```

#### 3.7.1 第一层：制品验证

需要确认：

- amd64、arm64 两个归档 SHA-512 正确。
- 七个 ELF 文件架构正确。
- runsc 和所有辅助程序版本匹配。
- 实际部署节点使用目标运行时。

AKernel 已经提供两个用于追踪 gVisor 制品的镜像标签。

```text
org.akernel.gvisor.release
org.akernel.gvisor.archive.sha512
```

可以与节点内的 `runsc --version`、候选包 manifest 交叉核对。

源码：[node.Dockerfile 镜像标签](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/builder/node.Dockerfile#L610-L616)。

#### 3.7.2 第二层：sandboxd 完整运行时测试

```bash
make check-fmt vet test

make e2e-runtime-suite
```

sandboxd `cba55f49` 的完整测试套件包含八个运行时任务。

| 测试任务 | 验证目的 |
|---|---|
| runsc-systrap | 默认平台功能与 C/R |
| runsc-kvm | KVM 平台功能与 C/R |
| runsc-reflink | 文件存储克隆及独立恢复 |
| kata | 兼容性回归 |
| firecracker | 全量快照回归 |
| firecracker-incremental | 增量快照回归 |
| firecracker-virtiofs | 文件系统回归 |
| runc | 原有运行时兼容性 |

完整套件要求具备 KVM 和相应文件系统能力的测试环境。

参考 [sandboxd E2E 测试说明](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/test/e2e/README.md#L73-L92)。

#### 3.7.3 第三层：复用 AKernel 已有测试

AKernel 有三个可复用的测试入口。

| 测试入口 | 已有能力 |
|---|---|
| [checkpoint_conntrack](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/deploy/tests/checkpoint_conntrack/README.md) | 网络命名空间、veth、DNAT、MASQUERADE、C/R |
| [test_dind_storage.py](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/sdk/python/tests/integration/test_dind_storage.py) | 原生 DinD 容器身份、存储及恢复 |
| [test_compose_network.py](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/sdk/python/tests/integration/test_compose_network.py) | Compose 服务网络、TCP/UDP、ACL、原进程恢复 |

尤其建议复用 `checkpoint_conntrack`。

该工具在 `d4065aa8` 中提供三种测试模式。

| 模式 | 验证能力 |
|---|---|
| `baseline` | 基础快照与文件回滚 |
| `netns` | 子网络命名空间和真实 DNAT |
| `dind` | legacy Docker 网络以及关闭 docker-proxy 后的 DNAT |

建议增加 `nft`、`mixed` 两类专项场景，继续复用其现有的沙箱生命周期和证据采集逻辑。

现有 `dind` 诊断使用 vfs 和独立启动的 dockerd，与 AKernel 原生 DinD 的存储及端口代理模式有区别，两类测试都需要执行。

---

### 3.8 如何确认恢复后仍在使用原 TCP 连接？

第四层验证关注快照前建立的连接。以下流程只能验证恢复后的端口可达性。

```text
创建容器 → 保存快照 → 恢复 → curl 成功
```

仅凭 `curl` 成功，无法排除重新建立连接或 Docker 自动重建规则的可能。

以下测试利用快照前后的连接标记和代理主动发送的第一段数据，验证原 TCP 连接是否保留。

```mermaid
sequenceDiagram
    participant T as 测试程序
    participant A as Docker 容器 A
    participant P as 容器内代理
    participant B as Docker 容器 B
    participant S as sandboxd

    T->>A: 安装 nftables REDIRECT
    T->>B: 安装独立的网络规则
    A->>P: 建立 TCP 连接
    P->>P: 读取 SO_ORIGINAL_DST

    T->>A: 追加无关的 legacy UDP 规则
    T->>T: 记录容器 ID、规则、计数器、连接标记

    T->>S: 创建快照
    S-->>T: 快照完成
    T->>S: 删除源沙箱
    T->>S: 从快照恢复

    Note over T,S: 不重启 Docker，不重新安装规则

    T->>A: 检查原有规则和计数器
    T->>B: 检查独立的网络状态
    P-->>A: 原 TCP 连接由代理先发送数据
    A->>P: 原连接继续通信

    T->>A: 验证 DNS 与新连接
    T->>B: 验证端口映射和出站网络
```

#### 3.8.1 具体断言

| 测试项 | 恢复后的预期结果 |
|---|---|
| Docker 容器 ID | 与快照前一致 |
| Docker 服务进程 | 原进程继续运行 |
| nftables 规则 | 原有规则存在 |
| nftables 计数器 | 原数值保留，匹配流量继续增加 |
| legacy iptables | 原有规则继续生效 |
| 子网络命名空间 | A、B 规则互不干扰 |
| TCP REDIRECT | 原 TCP 连接可继续通信 |
| `SO_ORIGINAL_DST` | 原始目标地址正确 |
| Docker DNS | 容器名、服务名及别名可解析 |
| 端口映射 | TCP、UDP 发布端口均可访问 |
| 出站 NAT | 使用当前有效出口地址 |
| 新建容器 | 恢复后可以继续创建和通信 |
| ACL | 原有允许及拒绝策略正常 |

其中，已有 TCP 连接验证建议将通信双方都放在被保存的沙箱内。对于外部连接，宿主机 TAP 或沙箱 IP 发生变化时仍可能需要重连。

#### 3.8.2 SDK 恢复流程

建议沿用已有原生 DinD 测试的生命周期。

```python
extra = {
    "dind": True,
    "dockerStorageMB": 512,
}

snapshot = source.create_snapshot()

source.kill(
    delete_remote=True,
    require_confirmation=True,
)

restored = Sandbox.from_snapshot(
    snapshot,
    extra_config=extra,
)

attached = ComposeProject.attach(
    restored,
    descriptor,
)
```

恢复后直接检查原容器、原服务和原连接。

**不要再次执行 `DockerRuntime.start()`、`docker compose up` 或网络初始化脚本。** 这些操作可能重新建立本应由快照恢复的状态。

---

### 3.9 原生 DinD 恢复的环境前提

在第 3.1 节的版本组合下，原生 DinD 恢复还有几项独立于 nftables 的前置条件。

```mermaid
flowchart TB
    A["专用 AKernel 测试节点"]

    A --> B["运行时"]
    A --> C["DinD 配置"]
    A --> D["文件存储"]
    A --> E["网络条件"]

    B --> B1["新版完整 runsc<br/>systrap / KVM"]
    C --> C1["可信租户<br/>tools_dir<br/>dockerStorageMB"]
    D --> D1["同一文件系统<br/>支持 reflink / FICLONE"]
    E --> E1["eth0 / Bridge<br/>私有服务 TCP 15272"]

    B1 --> F["执行真实 DinD C/R"]
    C1 --> F
    D1 --> F
    E1 --> F

    style F fill:#dcfce7,stroke:#16a34a
```

主要有四个容易影响验证结果的地方。

1. **DinD 默认没有对所有租户开放。** 需要配置 `[plugin.dind]` 的可信租户和工具目录。
2. **存储必须支持 reflink。** 即使节点默认配置 `checkpoint_mode = "full"`，Docker filestore 仍需要满足克隆要求。
3. **恢复必须使用一致的工具包。** `start-docker`、`daemon.json`、`containerd.toml`、`akernel-image-bridge` 的路径和摘要需要匹配。
4. **镜像服务需要可达。** 保持 `sandboxd.akernel.internal` 地址映射和节点桥接地址 TCP 15272 的内部访问能力。

这些要求在 [sandboxd C/R 文档](https://github.com/inclusionAI/sandboxd/blob/cba55f49128fa77f4a74b5e9e2d215f4f6b802e8/doc/checkpoint-restore.md#L578-L620) 和 [AKernel DinD 文档](https://github.com/inclusionAI/AKernel/blob/d4065aa87108d4ed6a6f2a6d39d6c1cc2a52d28b/builder/dind/README.md#L102-L138) 中都有对应说明。

---

### 3.10 最终建议的验收矩阵

第一轮以 Linux/amd64 同机 C/R 为范围。

| Docker | 网络模式 | systrap | KVM |
|---|---|---|---|
| 28.3.3 | 当前 AKernel legacy + proxy | 必测 | 必测 |
| 28.3.3 | legacy + 业务 nftables | 必测 | 必测 |
| 29.10.2 | legacy + 业务 nftables | 必测 | 必测 |
| 29.10.2 | iptables-nft 适配验证 | 必测 | 必测 |
| 29.10.2 | Docker 原生 nftables 后端 | 后续专项 | 后续专项 |

建议每个必测组合至少连续执行三轮保存和恢复，并增加以下负向验证。

- 同版本 runsc 保存 nftables 快照后，显式关闭 nftables 进行恢复，应明确失败。
- 两个子网络命名空间安装不同策略，恢复后仍然相互独立。
- 非匹配 TCP、UDP 端口的 nftables 计数不应增加。
- 已建立连接追加无关 legacy 规则后，原连接仍可正常回复。
- 同一 NAT 阶段已经建立映射时，不发生二次 NAT。

---

### 3.11 上线与回滚时的快照兼容性

gVisor 恢复时会检查保存快照的 runsc 版本是否与当前运行时一致。

PR #35 还增加了 nftables 已启用的快照不能在禁用 nftables 的运行时恢复的检查。

源码：[runsc 版本检查](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/runsc/boot/controller.go#L707-L711) · [nftables 恢复检查](https://github.com/akernel-dev/gvisor/blob/fd967057dd3229046756f77b629127e2b6fba749/runsc/boot/loader.go#L1064-L1077)

建议采用新旧节点池并存的升级方式。

```mermaid
flowchart TB
    A["AKernel 请求"]
    B{"新建还是恢复？"}

    A --> B

    B -->|新建| C["新版节点池"]
    B -->|恢复| D{"快照运行时版本"}

    D -->|旧版 .12| E["旧版节点池"]
    D -->|新版| C

    E --> F["恢复旧版快照"]
    C --> G["恢复新版快照或创建沙箱"]

    G --> H{"业务及网络验证"}

    H -->|通过| I["扩大新版节点比例"]
    H -->|失败| J["新建请求切回旧池"]

    J --> K["新版快照继续保留匹配节点"]

    style E fill:#fef3c7,stroke:#d97706
    style C fill:#dcfce7,stroke:#16a34a
    style J fill:#fee2e2,stroke:#dc2626
```

分池和按版本路由是建议的运维方案。如果调度系统无法按快照版本选择节点，应先隔离测试部署，或者排空旧快照。

不能直接假定 `.12` 与新版快照双向兼容，也不能通过关闭 nftables 开关完成运行时版本回滚。

---

### 3.12 建议的跨仓库变更拆分

| 顺序 | 仓库 | PR 内容 | 必要性 |
|---|---|---|---|
| 1 | gVisor | 构建并验证含 #35 的完整候选制品，验证通过后发布 | 必须 |
| 2 | sandboxd | 升级运行时清单，补混合规则与 C/R 回归测试 | 必须 |
| 3 | AKernel | 更新 sandboxd 子模块、来源记录、节点镜像和 DinD 网络测试 | 必须 |
| 4 | AKernel | Docker 29 网络适配，减少 legacy 手工规则 | 后续优化 |

#### 3.12.1 2026 年 12 月 26 日的基线验证记录

基线验证使用第 3.1 节列出的 AKernel 和 sandboxd 提交，在隔离的工作目录中执行。

| 验证项 | 结果 |
|---|---|
| AKernel 运行时契约测试 | 25 项通过 |
| AKernel 镜像构建脚本测试 | 52 项通过 |
| AKernel standalone 单元测试 | 96 项通过 |
| sandboxd runsc 参数、平台与网络单测 | 5 项通过 |
| `.12` 发行清单与两个仓库版本引用 | 一致 |
| amd64、arm64 发行 SHA-512 记录 | 一致 |

共 **178 项基线测试通过**。验证范围包括发行元数据与摘要文件的一致性，未重新计算归档本体摘要。截至 2026 年 12 月 26 日，这轮验证尚未执行含 #35 的候选包构建、实际节点部署及双平台 DinD C/R。验证期间未修改产品仓库或发布制品。

**建议先升级运行时，优先验证业务侧 nftables 与 Docker 使用的 legacy iptables 能否共存，以及快照恢复后能否保留原有网络状态。** 基线版本的 AKernel 已具备所需的运行时调用链和大部分验证基础设施。第一阶段稳定后，再单独评估 Docker 29 网络方案的升级，便于定位回归和控制上线风险。

<!-- prettier-ignore-end -->
