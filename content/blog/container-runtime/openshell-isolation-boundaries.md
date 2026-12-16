---
title: OpenShell 如何建立隔离边界？从 Agent 启动到断连恢复
description: 用 20 张图追踪 Docker、Kubernetes 和 MicroVM 中的启动准入、进程限制、网络授权和凭证使用，理解 Supervisor 断连时 Agent 为什么会被冻结，以及恢复需要哪些条件。
kind: article
lang: zh-CN
publishedAt: '2026-12-16'
topics:
  - agent-infrastructure
  - linux-systems
sources:
  - label: ai-openshell/openshell
    url: https://github.com/ai-openshell/openshell
    revision: da1427c2033f089bcbd47ffb801fd671cd458bfa
  - label: OpenShell · Architecture
    url: https://docs.nvidia.com/openshell/dev/about/architecture
  - label: OpenShell · Isolation Backends
    url: https://docs.nvidia.com/openshell/dev/extensibility/isolation-backends
---

假设一个编码 Agent 正在沙箱中运行测试，还需要查询内部 API。如果负责外部访问的 Supervisor 突然断开，Agent 会继续运行吗？谁能让它恢复工作？

OpenShell 在启动 Agent 前确认隔离边界。运行期间，一旦沙箱与 Supervisor 之间的必要通道断开，沙箱就会冻结 Agent。沿着这条执行路径，可以看清 Docker、Kubernetes 和 MicroVM 怎样落实同一套要求，以及恢复时为什么还要核对控制者身份。[架构文档](https://docs.nvidia.com/openshell/dev/about/architecture) · [隔离后端契约](https://docs.nvidia.com/openshell/dev/extensibility/isolation-backends)

本文依据 [2026 年 12 月 16 日的源码快照](https://github.com/ai-openshell/openshell/tree/da1427c2033f089bcbd47ffb801fd671cd458bfa) 和开发版文档绘制流程图，未实测部署、兼容性或性能。想先了解一次 HTTPS 请求如何经过策略检查，可以参阅[站内 OpenShell 项目参考](../../github/ai-openshell-openshell/)。

## 目录

1. [如何准确理解 OpenShell](#position)
2. [整体架构与信任边界](#architecture)
3. [Docker、Kubernetes 与 MicroVM 部署边界](#runtimes)
4. [核心流程一：启动与安全准入](#admission)
5. [核心流程二：内核中的文件与进程约束](#kernel)
6. [核心流程三：网络访问与请求级授权](#network)
7. [核心流程四：凭证的受控使用](#credentials)
8. [核心流程五：断连与恢复](#failure)
9. [六项关键技术](#technologies)
10. [与其他沙箱技术的关系](#comparison)
11. [对 Agent Infra 的启发](#agent-infra)
12. [源码阅读建议、边界与参考资料](#references)

<a id="position"></a>

## 1. 如何准确理解 OpenShell

### 1.1 有了 Sandbox，为什么还需要 OpenShell？

设想一个 Coding Agent 的任务是阅读项目代码、安装依赖、运行测试、查询内部 API 并提交修改。

仅仅把它放进容器或虚拟机，并没有回答所有权限问题。

| 问题 | 示例 |
| --- | --- |
| 执行环境如何隔离？ | Agent 是否能接触宿主机、其他沙箱或其他租户？ |
| 文件权限如何控制？ | 可以读取哪些目录、修改哪些文件？ |
| 外部网络如何控制？ | 可以访问哪些目标服务？ |
| 应用层操作如何控制？ | 能否调用写入类 API？ |
| 凭证如何控制？ | 能否使用某个 Token，真实 Token 是否会进入 Agent 环境？ |
| 策略如何变化？ | 新增权限是否超出管理员允许的边界？ |

**运行环境隔离**主要约束程序与其他环境之间的关系；**运行时权限治理**进一步约束程序在自己的执行环境里能做什么。

OpenShell 将这两类能力组织为一套系统。即使 Agent 的提示词要求它做不合规的事，系统限制也应独立于 Agent 的意愿执行。

注意：权限约束并不等于任务结果正确。如果 Agent 获准改写工作目录，仍可能写出错误代码；如果获准调用某个 API，也不代表每次业务操作都符合用户意图。

### 1.2 底层到底是否可替换？

可以替换，但应理解为**实现可扩展、契约不可随意取消**。

- Compute Driver 负责选择和准备执行资源。
- Isolation Backend 负责实现边界内的安全执行、启动及控制契约。
- Sandbox Runtime 是内置 Linux 实现。
- Supervisor 负责外部访问的策略裁决。
- Gateway 提供管理、策略和会话协调。

OpenShell 不应被理解为任选一个运行时就一定兼容。实际集成需要后端具备相应能力并满足协议语义。例如仅仅提供一个通用 Exec API，并不足以证明能够落实 OpenShell 所要求的隔离和中介机制。

```mermaid
flowchart TB
    A["Agent 受控执行需求"]
    A --> E["外层执行环境"]
    A --> P["运行时权限治理"]
    E --> D["容器 / Pod / MicroVM"]
    P --> F["文件与进程限制"]
    P --> N["受控网络访问"]
    P --> C["凭证约束"]
    P --> V["策略验证"]
```

> **OpenShell 不是第四种容器内核，也不是一个仅记录 Agent 行为的观察平台。它是建立在底层运行环境之上的受控执行系统。**

<a id="architecture"></a>

## 2. 整体架构与信任边界

### 2.1 四个角色

| 组件 | 所在位置 | 职责 |
| --- | --- | --- |
| Gateway | 管理控制面 | 管理生命周期、用户认证、策略、Provider、会话与状态 |
| Compute Driver | 基础设施适配层 | 分配资源、创建 Workload 和 Supervisor、建立受保护通道与外层网络围栏 |
| Sandbox Runtime | Workload 内 | 运行和管理 Agent 进程，施加内核约束，处理需要中介的操作 |
| Supervisor | Workload 外 | 进行网络授权、应用层检查、可信凭证使用及实际外部连接 |

这里的 Workload 指承载 Agent 的整个容器或 Guest VM；Sandbox Runtime 指其中的可信运行时程序。

**部署位置和信任属性不同。** Runtime 与 Agent 同处 Workload，并不意味着 Runtime 是不可信的 Agent 代码。系统必须保护 Runtime 的控制状态和私有材料。

### 2.2 总体架构

图中虚线主要表示管理或资源准备关系，实线表示执行与通信路径。逻辑系统边界不等于物理机器边界。

```mermaid
flowchart TB
    U["用户 / CLI / SDK"]

    subgraph OS["OpenShell 逻辑系统范围"]
        subgraph CP["可信控制面"]
            G["Gateway"]
            PC["策略 / Provider / 生命周期状态"]
            PV["Policy Prover"]
            D["Compute Driver"]
            G --> PC
            G <--> PV
            G -.-> D
        end

        subgraph W["B2：Workload 执行边界（容器或 Guest VM）"]
            subgraph AD["B1：受限 Agent 进程域（非独立容器）"]
                A["Agent"]
                T["Tools / 子进程"]
                A --> T
            end
            R["可信 Sandbox Runtime"]
            F["获准文件与工作目录"]
            T -->|"内核权限检查"| F
            T -->|"中介操作"| R
        end

        subgraph TRUST["Workload 外：可信执行侧"]
            S["Supervisor"]
            P["Policy Engine"]
            C["请求检查与凭证处理"]
            S --> P --> C
        end

        D -.->|"准备 Workload 与外层围栏"| R
        D -.->|"部署"| S
        G <-->|"管理 / 策略 / 会话"| S
        R <-->|"认证的 Sandbox Protocol"| S
    end

    E["系统外部：模型 API / 代码仓库 / 业务服务"]
    U --> G
    C -->|"获准外部访问"| E
```

### 2.3 需要区分的三个边界

| 边界 | 谁与谁分离 | 由什么落实 |
| --- | --- | --- |
| B1：Agent 进程权限域 | Agent 与 Runtime 私有资源等 | Linux 进程权限、Landlock、seccomp 等 |
| B2：Workload 执行边界 | Workload 与 Supervisor、其他工作负载及宿主环境 | 容器或虚拟机机制、驱动配置 |
| 外部访问授权边界 | Workload 与外部服务 | 外层网络围栏、受保护通道、Supervisor 策略与代理 |

这三者不一定对应三个独立容器。

**Gateway 不必位于每次业务网络访问的数据路径上。** 它管理沙箱和策略；正常的外部服务访问由 Supervisor 处理。因此可以分别分析管理面和运行数据面。

### 2.4 Compute Driver 与 Isolation Backend

```mermaid
flowchart LR
    G["Gateway"]
    D["Compute Driver"]
    S["Supervisor"]
    I["Isolation Backend 契约"]
    R["实际执行资源及 Runtime"]
    G -->|"生命周期操作"| D
    D -->|"资源准备与边界构建"| R
    D -.->|"可信启动描述"| S
    S -->|"统一运行与控制接口"| I
    I --> R
```

- Driver 决定资源怎样准备、怎样部署以及外部网络怎样限制。
- Backend 实现实际执行和控制能力。
- Supervisor 通过统一协议使用 Backend，因此上层策略模型不必随着底层部署方式完全重写。

官方文档：[Architecture](https://docs.nvidia.com/openshell/dev/about/architecture)、[Isolation Backends](https://docs.nvidia.com/openshell/dev/extensibility/isolation-backends)。

<a id="runtimes"></a>

## 3. Docker、Kubernetes 与 MicroVM 部署边界

### 3.1 后端对比

| 后端（Dev 文档所述） | Workload | Supervisor | 受保护通信方式 | 外层网络限制 |
| --- | --- | --- | --- | --- |
| Docker | 独立容器 | 独立容器 | Unix socket | Workload 不具有普通直接出网路径 |
| Podman | 独立容器 | 独立容器 | Unix socket | Workload 网络关闭 |
| Kubernetes | Workload Pod | 独立 Supervisor Pod 或受支持的 Supervisor 部署方式 | 私有 TCP 通道 | 正确执行的 NetworkPolicy |
| MicroVM | Guest VM | Host 侧进程 | vsock | Guest 不提供普通外联网卡 |

Kubernetes 是编排系统，不是独立的内核隔离技术。普通容器与 MicroVM 的宿主隔离强度也不能因为使用相同策略就被认为等价。

### 3.2 Docker：两个容器，共享内核

以下是普通 Linux 宿主机的概念图。

```mermaid
flowchart TB
    subgraph HOST["Linux Host"]
        subgraph W["Workload 容器边界"]
            subgraph P["受限 Agent 进程域"]
                A["Agent + Tools"]
            end
            R["Sandbox Runtime"]
            A -->|"中介操作"| R
        end
        subgraph SUP["独立 Supervisor 容器边界"]
            S["Supervisor"]
        end
        CH["受保护 Unix socket 通道"]

        K["共享的 Host Linux Kernel"]
        A -.->|"syscall"| K
        R -.->|"syscall"| K
        S -.->|"syscall"| K
        R <--> CH <--> S
    end
    S --> E["获准外部服务"]
```

Docker/runc 一类普通容器使用 Linux namespaces 等机制实现环境隔离，cgroups 提供资源管理。Agent、Runtime、Supervisor 最终共享宿主 Linux 内核；附加的 Landlock、seccomp 约束也由该内核执行。

因此 Docker 后端的执行边界不是硬件虚拟化边界。

### 3.3 Kubernetes：跨 Pod 的运行与治理

```mermaid
flowchart TB
    subgraph CL["Kubernetes 集群"]
        GW["Gateway"]
        DR["Kubernetes Compute Driver"]
        CP["Kubernetes API / Scheduler"]
        GW --> DR --> CP

        subgraph W["Workload Pod"]
            A["受限 Agent"]
            R["Sandbox Runtime"]
            A --> R
        end
        subgraph SP["Supervisor Pod"]
            S["Supervisor"]
        end
        N["CNI 执行的 NetworkPolicy"]
        CH["私有认证通信通道"]
        CP -.-> W
        CP -.-> SP
        DR -.-> N
        R <--> CH <--> S
        N -.->|"限制 Workload 直接出网"| W
    end
    S --> E["获准外部服务"]
```

这张图强调的是集群部署和网络权限关系，并不表示两个 Pod 必须位于同一个节点。

重要前提：NetworkPolicy 的实际安全语义依赖集群网络实现及正确配置。创建了 API 对象，不等于网络限制一定生效。

### 3.4 MicroVM：Guest 和 Host 的独立内核

```mermaid
flowchart TB
    subgraph H["Linux Host"]
        S["Supervisor（Host 用户态）"]
        V["VM Runtime / VMM"]
        HK["Host Linux Kernel / KVM"]

        subgraph VM["Guest VM 外层边界"]
            subgraph GU["Guest 用户态"]
                A["受限 Agent / Tools"]
                R["可信 Sandbox Runtime"]
                A -->|"中介操作"| R
            end
            GK["Guest Linux Kernel"]
            A -.->|"syscall"| GK
            R -.->|"syscall"| GK
        end

        GK -.->|"虚拟硬件边界"| V
        V -.-> HK
        S -.-> HK
        R <-->|"受认证的 vsock 上层协议"| S
    end
    S --> E["获准外部服务"]
```

容器模式：Agent 系统调用由共享内核处理。

MicroVM 模式：Agent 系统调用由 Guest 内核处理，Guest 与 Host 之间另有虚拟化边界；Guest 内的 Linux 进程约束仍然需要落实。

根据开发版支持矩阵，MicroVM 路径基于 libkrun，不应直接等同于 Firecracker。Linux 宿主使用 KVM，macOS 对应 Hypervisor.framework 路径。macOS 的 Linux 隔离原语运行在 Linux Guest 中，并非 macOS 内核原生提供 Landlock。

参考：[Support Matrix](https://docs.nvidia.com/openshell/dev/about/support-matrix)、[Runtimes](https://docs.nvidia.com/openshell/dev/how-it-works/sandboxes/runtimes)。

<a id="admission"></a>

## 4. 核心流程一：启动与安全准入

### 4.1 为什么先建立边界？

隔离与权限限制应在 Agent 执行前确认。否则，在启动与补装规则之间就可能出现没有落实约束的执行阶段。

逻辑流程如下：

```mermaid
sequenceDiagram
    box 可信管理侧
        participant G as Gateway
        participant D as Compute Driver
        participant S as Supervisor
    end
    box Workload 内
        participant R as Sandbox Runtime
        participant A as Agent
    end

    G->>D: 创建沙箱
    D->>R: 准备 Workload 与受保护通道
    D->>S: 准备 Supervisor
    Note over R,A: Agent 尚未执行
    R->>R: 检查必要运行能力
    S->>R: 能力协商并绑定边界
    S->>R: Attach
    R-->>S: 边界与准入信息
    alt 必要条件不满足
        S-->>G: 报告启动失败
    else 安全准入成立
        S->>R: Confirm
        S->>R: StartAgent
        R->>R: 落实启动时进程限制
        R->>A: 启动受限进程
    end
```

Isolation Backend 文档描述的准入顺序是 Attach、Confirm、StartAgent。图中省略镜像下载、存储准备、凭证签发等细节，旨在表达实际启动必须符合安全契约。

### 4.2 后端能力检查

仅凭内核版本字符串不能确认安全机制可用：底层沙箱环境可能不支持相应内核操作，或者外层安全配置不允许使用它们。

因此 Runtime 需要进行能力验证；强制基线不满足时应拒绝启动。另需区分用户附加文件策略的 best-effort 与 hard requirement 语义，不应把所有策略降级行为理解成同一回事。

### 4.3 通道和会话认证

Sandbox Protocol 基于 HTTP/2 多路复用，使用受保护传输及相应身份认证。Docker/Podman、Kubernetes、MicroVM 可以分别选择 Unix socket、TCP、vsock 等传输方式。

文档中 Supervisor 与 Sandbox 的连接使用服务端 TLS 认证及 sandbox JWT；不应把它误称为双向 TLS 证书认证。凭证与相应沙箱和运行代次绑定，避免旧会话授权被无限延续。

<a id="kernel"></a>

## 5. 核心流程二：内核中的文件与进程约束

### 5.1 三类执行路径

```mermaid
flowchart TD
    A["Agent / Tool / 子进程"]

    A -->|"文件系统访问"| L["内核：Landlock 等权限检查"]
    L -->|"允许"| F["获准文件操作"]
    L -->|"拒绝"| X["返回访问错误"]

    A -->|"系统调用"| SC["内核：seccomp"]
    SC -->|"正常获准"| K["内核正常执行"]
    SC -->|"明确禁止"| Y["拒绝操作"]
    SC -->|"需要中介"| B["Sandbox Runtime / Broker"]
    B -->|"需要外部访问裁决"| S["Supervisor（Workload 外）"]
```

该图是逻辑分类，不意味着所有文件相关系统调用都不会进入 Broker。不同的操作有不同的处理路径。

最重要的区别是：**文件限制不是每次都远程询问 Supervisor，普通系统调用也不是由 Supervisor 重新实现。**

### 5.2 文件权限：Landlock

Linux Mount Namespace 决定了进程所见的文件系统视图；Landlock 则限制进程对可见文件及目录的权限。二者应叠加使用，而不是相互替代。

```mermaid
flowchart LR
    subgraph W["Workload"]
        A["Agent"]
        L["Landlock 权限域"]
        F1["系统依赖"]
        F2["工作目录"]
        F3["运行时私有数据"]
        A --> L
        L -->|"示意：只读"| F1
        L -->|"示意：读写"| F2
        L -->|"拒绝"| F3
    end
```

图中权限是示例，不代表实际默认策略的逐路径清单。

内置 Linux Runtime 在执行前准备并落实文件权限约束。强制基线与用户附加策略叠加，用户策略只能在基线允许的范围内进一步收紧。保护运行时私有数据尤其重要，因为 Agent 与 Runtime 同处 Workload。

### 5.3 系统调用与进程权限

seccomp 对系统调用进行过滤或者中介；非 root、限制 Linux capabilities 等机制减少工作负载的特权。它们不是一个概念：

| Linux 能力                | 主要职责                               |
| ------------------------- | -------------------------------------- |
| namespaces                | 隔离资源视图                           |
| cgroups                   | 资源计量与限制                         |
| Landlock                  | 文件访问权限约束                       |
| seccomp                   | 系统调用过滤与中介                     |
| capabilities / 非特权身份 | 控制进程特权                           |
| OverlayFS                 | 组织镜像与可写文件层，不是独立安全边界 |

OpenShell 不需要为了中介网络操作而重新实现完整 Linux ABI，这一点与 gVisor 的用户态应用内核设计不同。

<a id="network"></a>

## 6. 核心流程三：网络访问与请求级授权

### 6.1 为什么不是普通代理？

普通代理配置要求应用使用相应入口，单独依赖 HTTP_PROXY 等应用配置不等于强制的网络安全边界。

OpenShell 的思路是让 Workload 的外部访问经过受控路径，同时将外部连接和授权放在可信侧。

```mermaid
flowchart LR
    subgraph A["仅配置应用代理的概念模型"]
        A1["Agent"]
        A2["应用代理"]
        A3["外部服务"]
        A1 --> A2 --> A3
    end

    subgraph B["OpenShell 的强制中介模型"]
        subgraph W["Workload"]
            B1["Agent"]
            B2["Sandbox Runtime"]
            B1 --> B2
        end
        subgraph T["可信侧"]
            B3["Supervisor"]
            B4["策略判断"]
            B3 --> B4
        end
        B2 <-->|"受保护通道"| B3
        B4 --> B5["获准外部服务"]
        F["外层网络围栏"] -.-> W
    end
```

普通容器当然也可以配置防火墙和强制网络代理。本图对比的是两种设计思路，而非宣称其他容器平台无法实施强制治理。

### 6.2 请求链路

```mermaid
sequenceDiagram
    box Workload 内
        participant A as Agent / Tool
        participant K as Linux Kernel
        participant B as Sandbox Runtime
    end
    box Workload 外
        participant S as Supervisor
        participant P as Policy Engine
    end
    participant U as 获准外部服务

    A->>K: 发起网络操作
    K->>B: 中介通知
    B->>S: 传递受控连接请求与身份信息
    S->>P: 判断连接权限
    alt 拒绝
        P-->>S: Deny
        S-->>B: 拒绝访问
        B-->>A: 返回错误
    else 允许
        P-->>S: Allow
        S-->>B: 准备受控转发
        A->>B: 请求数据
        B->>S: 受保护通道转发
        S->>P: 检查适用的应用层及凭证规则
        alt 请求获准
            S->>U: 转发获准请求
            U-->>S: 返回响应
            S-->>B: 转发响应
            B-->>A: 返回结果
        else 请求不获准
            S-->>B: 拒绝响应
            B-->>A: 请求失败
        end
    end
```

这是启用了相应请求检查和强制执行的逻辑示意，并非每种网络协议都能进行同样的内容检查。内置 Linux Broker 使用 seccomp notification 和受约束的 socket 等机制完成中介，其中普通获准的数据读写不一定需要逐次经过同样的策略求值过程。

### 6.3 连接级与应用层授权

| 层次     | 关注的问题                               |
| -------- | ---------------------------------------- |
| 程序身份 | 哪个可执行程序发起操作？                 |
| 连接级   | 允许访问哪些目的地及端口？               |
| 应用层   | 适用协议下允许哪些 API 方法与路径？      |
| 凭证     | 哪个受管理凭证允许被用于哪个目标和位置？ |

Supervisor 观察的程序身份不是单纯相信 Agent 自报的名称，但可执行程序身份并不等价于程序的业务意图，也不能自动证明正在运行的代码可信。

在检查 HTTPS 内容的路径上，Supervisor 进行业务 TLS 的终止与独立上游连接。应区分业务 HTTPS 与组件间 Sandbox Protocol TLS：前者用于受支持的请求检查，后者用于保护管理和中介通道。不透明流量不应被视为已经获得相同应用层检查能力。

请求级规则采用 audit 还是 enforce 有实际区别。审计记录不是强制阻断。

### 6.4 外层围栏与中介各负责什么？

> 外层围栏控制实际可达路径；运行时中介及 Supervisor 控制获准请求如何通过这些路径。

两者需要一起工作。Supervisor 不是仅收集日志的旁路组件，而是正常受控数据路径的一部分。

参考：[Network Rules](https://docs.nvidia.com/openshell/dev/how-it-works/policies/network-rules)、[Security Best Practices](https://docs.nvidia.com/openshell/dev/security/best-practices)。

<a id="credentials"></a>

## 7. 核心流程四：凭证的受控使用

### 7.1 使用权与持有权分离

Agent 访问真实服务时，经常需要认证能力。例如查询业务 API 时需要某种服务凭证。直接把长期凭证注入 Agent 环境，会扩大秘密材料的暴露范围。

OpenShell 的受管理 Provider 路径可以向 Agent 提供占位符，并在可信组件中完成满足策略约束的真实凭证使用。

```mermaid
flowchart LR
    subgraph W["Workload"]
        A["Agent"]
        TOKEN["凭证占位符"]
        A --> TOKEN
    end

    subgraph T["可信侧"]
        S["Supervisor"]
        P["目标与请求授权"]
        C["受管理的真实凭证"]
        I["获准凭证使用"]
        S --> P --> I
        C --> I
    end

    TOKEN -->|"受控请求"| S
    I --> E["绑定的获准服务"]
```

### 7.2 三个不能混为一谈的判断

1. Agent 能否读取真实凭证？
2. Agent 能否通过可信侧使用某个凭证？
3. 凭证能够被用于哪些服务和操作？

即使真实秘密不直接交给 Agent，获准的 API 仍可能被不当使用。因此需要最小权限的上游身份授权、请求范围控制与必要审核。

同样，手动放到 Agent 环境中的密钥不会自动变成 OpenShell 管理的占位符。凭证保护必须按实际 Provider 支持和部署配置核对。

参考：[Providers Overview](https://docs.nvidia.com/openshell/dev/how-it-works/providers/overview)。

<a id="failure"></a>

## 8. 核心流程五：断连与恢复

安全执行路径需要考虑组件故障。如果必要的 Supervisor 通道不可用，系统不应自动允许 Agent 脱离监管继续访问外部资源。

```mermaid
stateDiagram-v2
    [*] --> Admitted

    state "已准入" as Admitted
    state "正常运行" as Running
    state "冻结" as Frozen
    state "恢复验证" as Verify
    state "终止工作负载" as Stop

    Admitted --> Running: StartAgent
    Running --> Frozen: 必要中介通道断开
    Frozen --> Verify: 合格的重连或授权恢复
    Verify --> Running: 验证通过
    Verify --> Frozen: 未获准
    Frozen --> Stop: 超过恢复窗口
    Stop --> [*]
```

该图针对必要的 Sandbox–Supervisor 通道断连，不应直接推广成任何 Gateway 短暂不可用都一定触发相同状态机。

重连或受支持的接管需要合法身份和边界确认，不能仅凭“某个进程持有 Token”就把它视为合格的新控制者。

这一设计体现 fail closed：失去必要控制时停止推进受限工作负载，而不是自动放宽边界。

<a id="technologies"></a>

## 9. 六项关键技术

如果从学习价值和 Agent Infra 的工程启发出发，我会选择以下六项。P0/P1 是本文根据研究目标给出的优先级，不是项目官方评级。

| 排序 | 技术                           | 解决的问题               | 优先级 |
| ---- | ------------------------------ | ------------------------ | ------ |
| 1    | Seccomp User Notification      | 选择性系统调用中介       | P0     |
| 2    | Landlock                       | 进程级文件权限           | P0     |
| 3    | Supervisor & Network Mediation | 外部访问决策与执行分离   | P0     |
| 4    | Credential Injection           | 凭证使用权和持有权分离   | P1     |
| 5    | Isolation Backend              | 多运行环境的统一执行契约 | P1     |
| 6    | Policy Engine & Prover         | 授权执行与策略性质检查   | P1     |

### 9.1 Seccomp User Notification

**值得研究的原因：** 普通 seccomp 可过滤系统调用，user notification 则让选定操作进入用户态中介流程，从而可以将内核机制与更完整的权限管理结合。

```mermaid
flowchart TD
    A["进程发起系统调用"]
    K["Linux Kernel"]
    F{"seccomp 过滤规则"}
    A --> K --> F
    F -->|"Allow"| E["正常执行"]
    F -->|"Deny"| D["拒绝操作"]
    F -->|"Notify"| B["可信用户态 Broker"]
    B --> R["中介处理与结果"]
```

研究重点：

- 系统调用如何由内核处理。
- seccomp 过滤器与用户态通知的区别。
- 受控操作与普通操作的分工。
- 错误处理、资源限制及失去中介能力时的 fail-closed 语义。
- 为什么中介机制必须与外层隔离和最小权限设计配合。

OpenShell 的特色之一是利用这一机制而不是要求每种 Agent 自行接入专门的安全工具 SDK。

参考：[Linux Seccomp Filter](https://docs.kernel.org/userspace-api/seccomp_filter.html)。

### 9.2 Landlock

**值得研究的原因：** 内核可以强制落实进程文件访问限制，而不必依赖 Agent 是否遵守用户态约定。

研究重点是 Landlock 与 Mount Namespace 的分工、规则的继承、强制基线和用户附加权限如何组合，以及内核能力与兼容模式的实际语义。

Landlock 并不是容器文件系统或 OverlayFS 的替代品，也不是一个独立虚拟机边界。

参考：[Linux Landlock](https://docs.kernel.org/userspace-api/landlock.html)。

### 9.3 Supervisor & Network Mediation

**最值得研究的架构思想：** 可信决策组件与不可信执行环境分离。

```mermaid
flowchart TB
    subgraph W["执行域"]
        A["Agent"]
        B["Sandbox Runtime"]
        A --> B
    end
    subgraph S["可信裁决域"]
        C["Supervisor"]
        P["Policy Engine"]
        C --> P
    end
    B <-->|"受保护中介通道"| C
    P --> E["获准服务"]
```

这里不仅有机制（如何中介），还有授权（是否允许）及执行（如何代表 Agent 访问获准外部资源）的职责分工。统一中介路径同时为审计和治理提供相应事件来源。

这一思想可用于 Agent Infra 的安全数据面，但实际部署仍需验证网络围栏、认证、权限规则、可信组件隔离与资源管理。

### 9.4 Credential Injection

核心是把真实秘密材料留在适当的可信域，然后使 Agent 通过受控操作获得必要能力。

可研究的工程问题包括：Provider 的生命周期、目标绑定、凭证权限范围、撤销与轮换、上游服务最小权限以及日志中的隐私和秘密保护。

凭证注入不是通用的数据泄漏防护，也不保证获准 API 的业务语义符合任务意图。

### 9.5 Isolation Backend

支持不同后端，不只是抽象 Create/Delete/Exec，而是抽象安全执行契约。

```mermaid
flowchart TB
    S["Supervisor"]
    I["Isolation Backend Contract"]
    S --> I
    I --> D["容器实现"]
    I --> K["Kubernetes 适配"]
    I --> M["MicroVM 实现"]
    I -.-> O["其他满足协议与安全契约的后端"]
```

Dev 协议定义了能力协商、边界绑定、进程和网络控制相关能力，并提供可选的 SuspendBoundary / ResumeBoundary。

这里特别值得区分：

- 存在暂停和恢复接口，不表示所有后端都已具备完整的内存与进程状态恢复。
- 选择新后端不仅需要满足接口形状，还需要验证其安全属性。
- 协议标记为实验性时，实际集成要考虑版本兼容。

这对有 Checkpoint/Restore 需求的 Agent Infra 很有参考价值。

参考：[Isolation Backend Protocol](https://github.com/ai-openshell/openshell/blob/da1427c2033f089bcbd47ffb801fd671cd458bfa/proto/isolation_backend.proto)。

### 9.6 Policy Engine & Prover

运行时规则执行和策略验证是两个不同阶段。

```mermaid
flowchart TB
    subgraph CP["策略管理阶段"]
        C["候选策略"]
        B["最大允许边界"]
        V["Policy Prover / SMT"]
        C --> V
        B --> V
        V --> R{"验证结果"}
        R -->|"在模型覆盖范围内通过"| P["有效策略"]
        R -->|"超界 / 无法确认"| H["拒绝或人工审核"]
    end

    subgraph DP["运行时请求阶段"]
        A["具体请求"]
        E["Policy Engine"]
        A --> E
        E --> D["Allow / Deny"]
    end
    P --> E
```

**Policy Engine：** 对具体访问作出授权判断。前文核对的常规 YAML 网络策略路径使用嵌入式 Rego/Regorus；Cedar 支持需根据具体开发或发布版本核对。

**Policy Prover：** 使用 SMT 求解等形式化方法检查候选策略满足哪些性质。边界检查关注候选策略是否超出管理员允许的范围；增量风险检查关注新规则是否引入新的敏感访问。这些检查不等价。

形式化结论只适用于模型覆盖的语义，不能证明 Sandbox 实现、Linux 内核、所有外部服务或 Agent 行为绝对安全。

参考：[Policy Prover](https://docs.nvidia.com/openshell/dev/how-it-works/policies/prover)、[Policies Overview](https://docs.nvidia.com/openshell/dev/how-it-works/policies/overview)。

<a id="comparison"></a>

## 10. 与其他沙箱技术的关系

| 项目 / 技术 | 主要架构层次 | 关注点 |
| --- | --- | --- |
| Docker / runc | 容器执行 | 进程与资源隔离 |
| gVisor | 用户态应用内核 | 改变应用接触 Host 内核的方式 |
| Kata Containers | VM 支持的容器执行环境 | 容器接口与虚拟化边界结合 |
| Firecracker | MicroVM VMM | Guest 与 Host 隔离基础 |
| E2B | 可编程沙箱平台 | 环境创建、执行、状态管理 |
| OpenSandbox | 多后端沙箱服务 | 生命周期、执行接口及相关平台能力 |
| Anthropic sandbox-runtime | 本地进程沙箱机制与治理 | 文件、网络权限约束 |
| OpenShell | 受控执行及权限治理体系 | 外层隔离、内核控制、Supervisor、凭证、策略验证的组合 |

这些项目不处于同一抽象层，能力也会随版本演进。特别是 OpenSandbox 等平台本身同样可以具备出网控制与凭证治理，不能将这些能力描述为 OpenShell 独有。

```mermaid
flowchart TB
    A["Agent Harness"]
    B["权限治理与受控执行层"]
    C["Sandbox 生命周期 / 执行服务"]
    D["容器 / 用户态内核 / MicroVM"]
    E["Host OS 与硬件"]
    A --> B --> C --> D --> E
    O["OpenShell：跨越运行管理与治理层"] -.-> B
    O -.-> C
    O -.-> D
```

此图用于说明抽象层次，而不是声称这些技术具有已经验证的任意互操作性。

**关键区别：** 运行隔离回答“Agent 在哪里运行、如何与其他环境隔离”，权限治理回答“Agent 能访问什么、怎样访问、能使用什么凭证”。

<a id="agent-infra"></a>

## 11. 对 Agent Infra 的启发

### 11.1 可参考的分层设计

如果目标是建设服务 Agentic RL、数据合成和评测任务的 Sandbox Infra，我更建议把 OpenShell 的安全思想视为整体基础设施中的一个重要维度，而不是把它直接等同于完整的训练环境平台。

```mermaid
flowchart TB
    H["Agent Harness / Rollout Worker"]
    API["统一 Sandbox API / SDK"]

    subgraph CP["基础设施控制面"]
        L["Lifecycle / Scheduling"]
        ST["Snapshot / Restore / Storage 管理"]
        P["Policy / Credential 管理"]
    end

    subgraph DP["可信执行数据面"]
        S["Supervisor / 安全中介"]
        D["Compute Driver"]
    end

    subgraph W["隔离的 Workload"]
        R["Sandbox Runtime"]
        A["Agent + Tools"]
        A --> R
    end

    H --> API
    API --> L
    L --> D
    ST -.-> D
    P --> S
    D -.-> W
    R <--> S
    S --> E["获准环境服务"]
    R -.-> O["受控执行事件与审计"]
    H -.-> T["Trajectory / Reward / Verifier"]
```

这是针对 Agent Infra 的概念性建议，并非 OpenShell 已实现的训练平台架构。

### 11.2 哪些能力可以借鉴？

| 方向 | 可借鉴点 | 仍需独立解决的问题 |
| --- | --- | --- |
| 多执行后端 | 使用统一安全契约抽象运行环境 | 各后端真实能力与兼容性验证 |
| Agent 权限 | 将内核约束和外部访问策略组合 | 不同任务所需最小权限 |
| 外部服务访问 | 可信侧统一决策 | 服务语义、审计容量和访问隔离 |
| Checkpoint/Restore | 可选恢复能力和运行代次的思想 | 进程、文件系统、内存快照的实际一致性 |
| Rollout 采集 | 受控事件可补充安全观测 | 训练轨迹、模型消息、动作和奖励的独立采集 |
| Verifier | 借鉴明确的授权与验证语义 | 任务正确性验证和 Reward 设计 |

### 11.3 需要独立建设的能力

- 规模化调度、环境预热和资源回收。
- 镜像内容管理、分布式文件系统、环境状态版本治理。
- Checkpoint/Restore 的真实实现与恢复后语义一致性。
- Rollout 轨迹采集、Replay、Verifier 与 Reward。
- 资源成本、时延、吞吐及容量模型。

尤其注意，**安全事件不等于完整 Agent 轨迹；策略检查不等于任务正确性验证。**

### 11.4 推荐学习顺序

```mermaid
flowchart TD
    A["阶段 1：Linux 内核原语<br/>Landlock / seccomp / user notification"]
    B["阶段 2：Sandbox Runtime<br/>进程控制与边界准入"]
    C["阶段 3：Supervisor<br/>网络中介、凭证与权限治理"]
    D["阶段 4：Infra 抽象<br/>多后端、生命周期、恢复能力"]
    E["阶段 5：Policy Prover<br/>策略边界与形式化检查"]
    A --> B --> C --> D --> E
```

如果只选三个方向，建议优先研究：

1. Seccomp User Notification：系统调用中介的内核基础。
2. Landlock：进程级文件权限的内核基础。
3. Supervisor：将执行环境隔离和外部权限管理连接起来的系统架构。

<a id="references"></a>

## 12. 源码阅读建议、边界与参考资料

### 12.1 阅读顺序与关键目录

建议先读架构和协议，再看 Linux Sandbox 实现，最后看策略和凭证实现。

| 阅读主题 | 仓库位置 | 理解重点 |
| --- | --- | --- |
| 系统架构 | [`docs/about/architecture.mdx`](https://github.com/ai-openshell/openshell/blob/da1427c2033f089bcbd47ffb801fd671cd458bfa/docs/about/architecture.mdx) | 所有组件的部署和信任边界 |
| 后端契约 | [`proto/isolation_backend.proto`](https://github.com/ai-openshell/openshell/blob/da1427c2033f089bcbd47ffb801fd671cd458bfa/proto/isolation_backend.proto) | 能力协商、边界准入、可选状态保留 |
| 通信协议 | [`proto/sandbox_protocol.proto`](https://github.com/ai-openshell/openshell/blob/da1427c2033f089bcbd47ffb801fd671cd458bfa/proto/sandbox_protocol.proto) | 进程管理、控制及中介契约 |
| 内置 Runtime | [`crates/openshell-sandbox/`](https://github.com/ai-openshell/openshell/tree/da1427c2033f089bcbd47ffb801fd671cd458bfa/crates/openshell-sandbox) | 工作负载内的受控执行 |
| Linux 文件与系统调用限制 | [`crates/openshell-sandbox/src/sandbox/linux/`](https://github.com/ai-openshell/openshell/tree/da1427c2033f089bcbd47ffb801fd671cd458bfa/crates/openshell-sandbox/src/sandbox/linux) | 限制准备和执行的分工 |
| Supervisor 网络治理 | [`crates/openshell-supervisor-network/`](https://github.com/ai-openshell/openshell/tree/da1427c2033f089bcbd47ffb801fd671cd458bfa/crates/openshell-supervisor-network) | 授权、代理、请求规则 |
| 策略解析 | [`crates/openshell-policy/`](https://github.com/ai-openshell/openshell/tree/da1427c2033f089bcbd47ffb801fd671cd458bfa/crates/openshell-policy) | 策略模型和验证 |
| Policy Prover | [`crates/openshell-prover/`](https://github.com/ai-openshell/openshell/tree/da1427c2033f089bcbd47ffb801fd671cd458bfa/crates/openshell-prover) | 形式化策略性质检查 |

### 12.2 不能过度推导的安全性质

1. 普通容器后端不会因为部署 Supervisor 自动变成虚拟机隔离。
2. 运行时能力协商不等价于任意第三方运行时均兼容。
3. 连接目标获准不等价于任意应用层操作获准。
4. 凭证不直接可读不等价于 API 权限不可被误用。
5. 形式化检查通过不等价于整个系统经过安全证明。
6. 网络中介会涉及兼容性与性能成本；需要真实负载实验，不能从架构图定量推出性能。
7. 开发分支接口及文档可能变化，实际部署应核验目标版本与安全配置。

### 12.3 官方资料和进一步阅读

- [OpenShell 仓库](https://github.com/ai-openshell/openshell)
- [分析基准提交](https://github.com/ai-openshell/openshell/tree/da1427c2033f089bcbd47ffb801fd671cd458bfa)
- [OpenShell Architecture](https://docs.nvidia.com/openshell/dev/about/architecture)
- [Isolation Backends](https://docs.nvidia.com/openshell/dev/extensibility/isolation-backends)
- [Runtimes](https://docs.nvidia.com/openshell/dev/how-it-works/sandboxes/runtimes)
- [Support Matrix](https://docs.nvidia.com/openshell/dev/about/support-matrix)
- [Gateways Overview](https://docs.nvidia.com/openshell/dev/how-it-works/gateways/overview)
- [Security Best Practices](https://docs.nvidia.com/openshell/dev/security/best-practices)
- [Network Rules](https://docs.nvidia.com/openshell/dev/how-it-works/policies/network-rules)
- [Providers Overview](https://docs.nvidia.com/openshell/dev/how-it-works/providers/overview)
- [Policies Overview](https://docs.nvidia.com/openshell/dev/how-it-works/policies/overview)
- [Policy Prover](https://docs.nvidia.com/openshell/dev/how-it-works/policies/prover)
- [Linux Landlock](https://docs.kernel.org/userspace-api/landlock.html)
- [Linux Seccomp Filter](https://docs.kernel.org/userspace-api/seccomp_filter.html)
- [Docker Engine Security](https://docs.docker.com/engine/security/)
- [gVisor Architecture Guide](https://gvisor.dev/docs/architecture_guide/intro/)

---

## 总结

OpenShell 最值得记住的不是某个单一 Linux 特性，而是多层机制的职责组合：

- 外层运行后端负责执行环境边界和网络围栏。
- Workload 内的 Runtime 与 Linux 内核负责约束 Agent 进程以及中介相关操作。
- Workload 外的 Supervisor 负责实际外部访问裁决和受管理凭证使用。
- Gateway 管理生命周期、策略和配置。
- Policy Prover 检查策略模型内的权限性质。

**可替换的是运行实现，不可省略的是安全契约；能执行代码不等于拥有任意权限，能使用凭证也不等于需要持有真实凭证。**
