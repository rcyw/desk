---
title: OpenShell 如何隔离 Agent、网络权限和凭证？
description: 跟随沙箱中的一次 HTTPS 请求，追踪 OpenShell 的 Gateway、Sandbox 和 Supervisor 怎样创建执行环境、实施策略，以及在外部连接中使用凭证。
lang: zh-CN
publishedAt: '2026-12-14'
topics:
  - execution-environments
  - agent-runtimes
sources:
  - label: ai-openshell/openshell · 源码基准
    url: https://github.com/ai-openshell/openshell
    revision: d8707611f8b611f9af376b3cd557d0cbbe03493e
  - label: NVIDIA OpenShell · 开发版架构文档
    url: https://docs.nvidia.com/openshell/dev/about/architecture
---

给编码 Agent 一个工作目录，让它读取内部 API 时，谁来决定它能向哪个服务发送什么请求？OpenShell 把这一决定交给沙箱外的 Supervisor。沙箱内的运行时启动程序并实施内核限制，Supervisor 检查请求、按策略使用凭证并建立外部连接。[项目架构][architecture-doc]

本文用一次 HTTPS 请求追踪这些组件的分工，并对照 2026 年 12 月 12 日的[固定源码提交][commit]说明运行后端、策略更新和能力边界。验证范围为源码和文档，未部署 OpenShell 或进行性能测试。

## 目录

1. [从使用场景理解 OpenShell](#positioning)
2. [整体架构与信任边界](#architecture)
3. [运行后端、启动流程与认证](#runtimes)
4. [底层机制：文件、进程和系统调用](#kernel-controls)
5. [网络底层：受控 socket 与外部转发](#network-internals)
6. [一次 HTTPS 请求的完整执行链](#https-request)
7. [策略系统：解析、执行、更新与形式化验证](#policy-system)
8. [与其他沙箱项目的区别](#comparison)
9. [能力边界、兼容性与部署注意事项](#limitations)
10. [源码阅读路线](#source-guide)
11. [总结与术语速查](#summary)
12. [参考资料](#references)

---

<a id="positioning"></a>

## 1. 从使用场景理解 OpenShell

### 1.1 为什么有了容器，还需要 OpenShell？

假设你希望一个编码 Agent 完成这样的任务：

> 阅读项目代码，安装依赖，运行测试，查询内部 API，然后提交修改。

这个任务包含两类不同的问题。

| 问题 | 真正需要控制的内容 |
| --- | --- |
| **运行环境隔离** | Agent 不应随意访问宿主机文件、其他进程和其他租户 |
| **业务权限约束** | Agent 可以访问哪个 API、调用什么方法、使用哪个凭证、向哪里发送数据 |

一个程序即使被成功关在容器或虚拟机中，也可能通过**已经允许的网络和凭证**执行不符合任务意图的操作。

因此：

> **“没有逃出沙箱”和“没有造成业务损害”不是同一件事。**

OpenShell 将文件访问、进程权限、网络目的地、请求级操作和凭证使用范围纳入策略体系。网络控制还可以关联发起连接的可执行程序，而不只是识别目标 IP 或域名。[参见安全最佳实践][best-practices]

### 1.2 它的定位是什么？

与普通运行环境相比，OpenShell 的侧重点可以概括为：

> **不只是“给 Agent 一台隔离的机器”，而是“给它一台机器，同时限制它能接触的文件、服务和凭证”。**

它不是 Agent 的规划框架，也不是依靠提示词让 Agent 自觉遵守约束。最终约束由运行时、内核和沙箱外的策略执行组件落实。[参见架构说明][architecture-doc]

理解整个项目时，始终保留两个问题：

1. **程序如何与宿主及其他工作负载隔离？**
2. **程序被隔离之后，究竟被允许做什么？**

前一个问题更多涉及容器、内核和虚拟化边界；后一个问题涉及文件策略、网络授权、请求检查与凭证控制。OpenShell 将这两类问题组织在同一套运行体系中。

---

<a id="architecture"></a>

## 2. 整体架构与信任边界

### 2.1 先区分四个主要角色

当前架构中的 **Sandbox** 和 **Supervisor** 不是同一个组件。

| 组件 | 所在位置 | 主要职责 |
| --- | --- | --- |
| **Gateway** | 控制面 | 用户认证、沙箱生命周期、策略和 Provider 配置、状态记录、会话协调 |
| **Compute Driver** | 基础设施适配层 | 创建容器或虚拟机，建立通信通道，配置外层网络隔离 |
| **`openshell-sandbox`** | Workload 内，与 Agent 同处一个执行边界 | 启动和管理 Agent 进程树、观察进程身份、施加限制、转交 TCP/DNS 操作 |
| **Supervisor** | Workload 边界外 | 判断网络请求是否允许、检查应用层请求、处理真实凭证、建立实际外部连接 |

这里的 `openshell-sandbox` 是**受信任的运行时程序**，但部署在包含不受信任 Agent 的工作负载中。因此，项目尽量不让它持有真实 Provider 凭证，也不把网络策略裁决权交给它。[参见架构源码文档][architecture-source]

### 2.2 整体框架图

下图强调职责和信任边界，不表示每个组件必须部署在不同机器上。

```mermaid
flowchart TB
    U["开发者 / CLI / SDK"]

    subgraph CP["控制面"]
        G["Gateway"]
        M["策略 / Provider 配置 / 沙箱状态"]
        D["Compute Driver"]
        G --> M
        G --> D
    end

    subgraph TRUSTED["Workload 边界外：可信执行侧"]
        S["Supervisor"]
        P["网络策略引擎"]
        T["TLS 检查 / 请求解析 / 凭证注入"]
        S --> P
        P --> T
    end

    subgraph W["Workload：容器或虚拟机内"]
        R["openshell-sandbox<br/>进程管理 + syscall broker"]
        A["Agent / 工具 / 子进程"]
        R -->|"启动与控制"| A
        A -->|"受控 TCP / DNS 操作"| R
    end

    E["模型 API / 代码仓库 / 获准服务"]
    X["外层网络围栏<br/>拒绝直接出网"]

    U --> G
    D -.->|"创建 Supervisor"| S
    D -.->|"创建 Workload 并配置隔离"| R
    G <-->|"策略、会话、状态和日志"| S
    R <-->|"Sandbox Protocol<br/>HTTP/2 + TLS + sandbox JWT"| S
    T -->|"获准的外部连接"| E
    A -.->|"直接访问外部网络"| X
```

这张图中有两个关键点。

**第一，Gateway 不是每个业务请求都要穿过的出口代理。**

它主要管理“有哪些沙箱、使用什么策略、谁可以操作”。实际面向外部 API 建立连接的是 Supervisor。Gateway 可以参与管理和交互会话，但不能因此把它与业务出网代理混为一谈。

**第二，Agent 的连接不是先直接出去，再被旁路监控。**

设计要求是：操作先经过沙箱运行时的中介路径，再由 Supervisor 决定是否建立实际的上游连接。外层网络围栏负责阻断绕过这条路径的直接出网。[参见架构说明][architecture-doc]

### 2.3 Compute Driver 与 Isolation Backend 的区别

这两个抽象容易混淆，但职责不同。

| 抽象 | 核心问题 | 典型职责 |
| --- | --- | --- |
| **Compute Driver** | 放在哪里，以及外层怎么围起来？ | 创建资源、设置网络围栏、提供可信启动信息 |
| **Isolation Backend** | 边界内怎样执行和控制进程？ | 实现启动、执行命令、进程控制和网络中介接口 |
| **Supervisor** | 这次操作应不应该允许？ | 执行策略，处理凭证，建立真实外部连接 |

官方接口将这些职责分开，目的是在更换底层隔离实现时，不必同时重写 Gateway API 和整套策略模型。[参见隔离后端接口][isolation-backends]

### 2.4 用控制面与执行路径理解架构

可以将整体系统归纳为两条协作路径：

```text
管理与配置路径：
开发者 / CLI / SDK → Gateway → Compute Driver / Supervisor

受控外部访问路径：
Agent → Sandbox Broker → Supervisor → 获准外部服务
```

前者处理“创建、配置、连接、观察和清理”；后者处理“这次操作是否获准，以及如何实际完成”。这一划分有助于避免把所有功能都理解成 Gateway 的职责。

---

<a id="runtimes"></a>

## 3. 运行后端、启动流程与认证

### 3.1 不同运行后端怎样建立相同的逻辑边界？

OpenShell 不绑定某一种隔离技术。项目的架构文档描述了以下主要边界。

| 后端 | Supervisor 的位置 | 与 Workload 的通信方式 | 如何阻止 Workload 直接出网 |
| --- | --- | --- | --- |
| Docker | 独立容器 | 驱动管理的 Unix socket | Workload 容器禁用网络 |
| Podman | 独立容器 | 驱动管理的 Unix socket | Workload 容器禁用网络 |
| Kubernetes | 独立 Pod | 私有服务上的 TCP 通道 | NetworkPolicy 只允许必要的 Supervisor 通道 |
| MicroVM | 宿主机进程 | vsock | Guest 不提供网络设备 |

这些后端共享上层 Supervisor 和策略逻辑，但**底层隔离强度并不因此相同**。

普通容器通常仍共享 Linux 内核；MicroVM 则增加 Guest 与 Host 之间的虚拟化边界。统一策略语义不能直接等同于统一的宿主隔离强度。[参见架构说明][architecture-doc]、[支持矩阵][support-matrix]

### 3.2 OpenShell 的 MicroVM 后端不等于 Firecracker

这是一个需要单独澄清的点：

> **不能因为项目支持 MicroVM，就直接把它的虚拟机实现写成 Firecracker。**

项目的支持矩阵描述的是 **libkrun-based runtime**：Linux 使用 KVM，macOS 使用 Hypervisor.framework。

Linux 沙箱机制在相应 Linux 执行环境中运行，并不是把 Landlock 原生搬到了 macOS 内核。[参见支持矩阵][support-matrix]

### 3.3 启动时不是先运行 Agent，再补上限制

项目的启动设计包含明确的准入过程：

```text
准备运行环境与外层围栏
        ↓
检验运行时能力
        ↓
认证并绑定边界
        ↓
确认边界：Confirm
        ↓
启动工作负载：StartAgent
```

协议要求工作负载代码不能在 `StartAgent` 之前运行。源码还会实际测试 Landlock、seccomp notification、TCP/DNS 中介和 socket 约束等能力，而不只是判断“内核版本号看起来够新”。[参见隔离后端接口][isolation-backends]、[运行时能力结构][sandbox-lib]

可以把这个过程画成一张准入图：

```mermaid
flowchart LR
    A["准备 Workload 与 Supervisor"]
    B["配置受保护通道和外层围栏"]
    C["运行时能力检验"]
    D["认证并绑定边界"]
    E["Confirm"]
    F["StartAgent"]
    G["Agent 开始运行"]

    A --> B --> C --> D --> E --> F --> G
```

这张图是前述启动约束的概念性归纳，不是逐个 RPC 的完整调用时序。

### 3.4 通道如何认证？

Supervisor 与 Sandbox 之间通过 **Sandbox Protocol** 通信：一条基于 HTTP/2 的连接承载多个独立流，并使用 TLS 与 sandbox JWT 认证。

驱动可以选择 Unix socket、TCP 或 vsock 作为底层传输方式，但上层协议与认证语义保持一致。

需要注意：

> **这里是服务端认证 TLS 加 sandbox JWT，不能笼统写成“双向 TLS 证书认证”。**

会话凭证绑定特定沙箱及其特定运行代次。新的运行代次使用新的凭证，避免将旧运行中的授权无限延续到新的工作负载。[参见架构源码文档][architecture-source]

### 3.5 Supervisor 断连时会怎样？

设计遵循失败时收紧权限的原则：Supervisor 断连时，Sandbox 冻结 Agent，等待受控恢复；恢复失败时终止工作负载，而不是自动放宽限制继续运行。

这意味着 Supervisor 不只是旁路观察者。它是受控运行路径的一部分。[参见架构源码文档][architecture-source]

---

<a id="kernel-controls"></a>

## 4. 底层机制：文件、进程和系统调用

OpenShell 不是依靠某一种“神奇沙箱”实现全部约束，而是组合多层机制。理解底层时，最好先分清文件、系统调用和网络三条路径。

```mermaid
flowchart TB
    A["Agent 与子进程"]

    A -->|"文件访问"| F["Landlock 文件权限检查"]
    F -->|"允许"| FS["获准的文件和目录"]
    F -->|"拒绝"| FD["访问失败"]

    A -->|"系统调用"| SC["seccomp 过滤器"]
    SC -->|"普通获准操作"| K["Linux 内核执行"]
    SC -->|"禁止的操作"| SD["拒绝或终止"]
    SC -->|"需要中介的操作"| N["seccomp user notification"]

    N --> B["Sandbox Broker"]
    B --> CH["受保护的 Sandbox Protocol"]
    CH --> SUP["外部 Supervisor"]
    SUP --> POL["进程身份 + 目的地 + 请求策略"]
    POL -->|"允许"| NET["Supervisor 建立外部连接"]
    POL -->|"拒绝"| ND["错误返回给工作负载"]
```

这张图按“限制在哪里实施”划分逻辑路径，不表示每个 syscall 都需要经过用户态，也不意味着源码中所有 `openat` 都绕过 Broker。项目还包含 Provider 文件等特殊操作的中介处理。

**普通文件权限本身并不是每次都发给 Gateway 远程批准。**网络策略裁决在 Supervisor，文件访问限制则主要由已安装的内核规则落实。[参见 Linux 沙箱实现][sandbox-linux]、[Broker 实现][network-broker]

### 4.1 文件系统：Landlock 不是简单的路径字符串检查

OpenShell 在 Linux 上通过 Landlock 施加文件访问限制。源码采用两个阶段。

#### 阶段一：Prepare，在父进程侧准备

打开策略涉及的路径，持有相应路径文件描述符，并预先编译 seccomp 过滤程序。

#### 阶段二：Enforce，在执行 Agent 之前安装

在子进程中施加 Landlock ruleset，再安装进程自保护和工作负载 seccomp 过滤器，最后才进入实际程序。

关键函数链如下：

```text
prepare_capability_free()
        ↓
enforce_capability_free()
        ↓
执行 Agent 程序
```

这样，限制是执行环境的一部分，而不是 Agent 启动后再尝试附加。

源码还避免在 `fork` 后的受限子进程中再进行复杂的规则编译和路径准备：准备工作尽量在父进程侧完成，子进程侧负责安装。[参见 Linux 沙箱实现][sandbox-linux]

### 4.2 Landlock 分为强制基线和用户策略

文件系统限制不是只有一份用户 YAML，而是存在两层：

| 层次             | 作用                                     |
| ---------------- | ---------------------------------------- |
| **强制基线**     | 保护驱动私有的 `/.openshell` 层级        |
| **用户文件策略** | 在基线之上进一步限制可读、可写路径等权限 |

用户文件策略与强制基线共同生效，只能进一步收紧，不能重新开放基线已经保护的私有目录。

因此：

> **“用户文件策略允许较大范围的访问”，不等于“Agent 就能读取运行时私有目录中的启动材料和通道文件”。**

但用户附加文件策略中的 `best_effort` 与 `hard_requirement` 语义不同。不能把所有附加策略安装失败都理解为必然拒绝启动。[参见 Linux 沙箱实现][sandbox-linux]

### 4.3 seccomp 有两种不同用途

#### 用途一：直接限制操作

对于不需要或被禁止的操作，内核过滤器直接拒绝，或者采用相应终止行为。同时，工作负载采用非 root 身份，并且没有 Linux capabilities。

#### 用途二：将操作通知给用户态中介

对于需要进一步处理的操作，内核产生 **seccomp user notification**，由 Sandbox Broker 处理。

底层包装中可以看到：

```text
SECCOMP_RET_USER_NOTIF
通知接收与响应
通知 ID 检验
文件描述符注入
```

它不是让一个 LLM 审查 syscall，而是确定性的内核过滤器、Broker 和策略引擎协作。[参见 seccomp notification 封装][seccomp-notify]

### 4.4 它不等于 gVisor 的用户态内核

OpenShell 没有在这里重新实现完整的 Linux 系统调用语义。它针对需要限制或中介的操作设置控制点，其余获准操作仍由相应 Linux 内核执行。

gVisor 的 Sentry 则属于用户态应用内核：应用看到的 Linux 接口由这一层实现，从而改变应用接触宿主内核的方式。两者所在层次不同，后面的对比章节会进一步展开。[参见 gVisor 架构介绍][gvisor]

---

<a id="network-internals"></a>

## 5. 网络底层：受控 socket 与外部转发

### 5.1 不能只理解成设置了 `HTTP_PROXY`

OpenShell 的网络控制不是仅靠代理环境变量要求工具配合。当前 Linux Broker 会中介网络 socket 的创建和连接，并配合外层网络围栏控制实际出网路径。

最有特色的实现可以概括为：

> **给 Agent 一个已受约束的 socket，再把获准连接转发到沙箱外，由 Supervisor 建立真实上游连接。**

### 5.2 第一步：Agent 调用 `socket()`

Broker 创建实际的 INET socket，但在 Agent 拿到它之前，会先将其约束到 loopback，并记录 socket 身份和状态。

随后通过 seccomp 的 **ADDFD** 机制，将文件描述符注入到 Agent 进程。

也就是说，Agent 获得的是一个**已经受约束的 socket**，不是先获得任意出网能力，再由应用层约定它不要乱用。

对应源码函数：

```text
create_socket()
```

[参见 Broker 实现][network-broker]

### 5.3 第二步：Agent 调用 `connect()`

Broker 读取目标地址，观察调用进程的可执行程序身份，将连接请求封装为 `PendingTcpOpen`，等待 Supervisor 的决定。

此时不是直接放行 Agent 自己去连接外部目标；请求仍停留在中介路径中。

对应源码入口与结构：

```text
connect_socket()
PendingTcpOpen
```

[参见 Broker 实现][network-broker]

### 5.4 第三步：Supervisor 作出决定

**拒绝时：**Broker 向调用方返回相应错误。

**允许时：**Broker 建立本地 relay，让 Agent 的 socket 连接到转发路径；真正面向外部服务的连接由 Supervisor 建立。

源码中可以看到以下元素的配合：

```text
TcpOpenDecision::RelayReady
establish_relay()
seccomp notification 响应
```

因此，实际数据路径可以理解为：

```text
Agent 持有的受限 socket
        ↓
Sandbox 内的本地 relay
        ↓
受保护的 Sandbox Protocol
        ↓
Sandbox 外的 Supervisor
        ↓
实际外部服务
```

[参见 Broker 实现][network-broker]、[Supervisor 网络模块][supervisor-network]

### 5.5 这种转发不是完全不可观察的原生网络

被中介的外部 TCP 连接，其 `getpeername()` 可能显示本地 relay 地址，而不是原始上游地址。

这说明该网络实现并不是完全没有可观察差异的原生直连网络。对于依赖特殊 socket 行为的程序，应单独验证兼容性。[参见支持矩阵][support-matrix]

### 5.6 为什么还需要外层网络围栏？

中介机制和围栏承担不同职责。

| 机制                   | 解决的问题                         |
| ---------------------- | ---------------------------------- |
| **网络中介与策略检查** | 这次请求能不能通过？               |
| **外层网络围栏**       | 能不能绕过中介路径，直接访问外部？ |

可以用一句话概括：

> **中介机制决定请求能不能通过；外层围栏保证不应存在另一条直接出去的路。**

Docker/Podman 关闭 Workload 网络，虚拟机不提供网络设备，Kubernetes 使用 NetworkPolicy。安全边界因此不依赖 Agent 是否遵守代理环境变量。[参见架构说明][architecture-doc]

在 Kubernetes 上，这个保证还依赖实际使用的 CNI 确实执行 ingress/egress NetworkPolicy，不能只看到 YAML 对象存在就认为隔离已经生效。[参见安全最佳实践][best-practices]

---

<a id="https-request"></a>

## 6. 一次 HTTPS 请求的完整执行链

### 6.1 将网络中介、策略检查和凭证注入串起来

假设 Agent 要查询一个 API，环境中拿到的是 Provider 的凭证占位符，而不是真实 token。

```mermaid
sequenceDiagram
    participant A as Agent / 工具
    participant K as Linux seccomp
    participant B as Sandbox Broker
    participant S as 外部 Supervisor
    participant P as 策略引擎
    participant C as 可信凭证材料
    participant U as 上游 API

    A->>K: socket / connect
    K->>B: user notification
    B->>B: 观察进程身份与目标地址
    B->>S: 请求建立 TCP 通道
    S->>P: 检查程序身份、目标主机和端口

    alt 连接不被允许
        P-->>S: Deny
        S-->>B: 拒绝连接
        B-->>A: 返回连接错误
    else 连接被允许
        P-->>S: Allow
        S-->>B: 准备 relay
        B-->>A: connect 完成
        A->>S: 经 Broker 和受保护通道进行 TLS 握手
        A->>S: HTTPS 请求，携带凭证占位符
        S->>P: 检查 HTTP 方法、路径等请求规则
        alt 请求或凭证绑定不匹配
            S-->>A: 拒绝请求
        else 检查通过
            S->>C: 获取或解析获准凭证
            C-->>S: 真实凭证
            S->>U: 独立上游 TLS 连接，注入真实凭证
            U-->>S: API 响应
            S-->>A: 返回响应
        end
    end
```

图中的请求级拒绝，指配置了相应检查并采用强制执行模式的情况。它是概念性请求路径图，不表示每次请求都必须重新从远端凭证存储获取凭证。

Supervisor 网络模块负责出口代理、L7 检查、TLS interception、身份缓存和 credential injection。[参见 Supervisor 网络模块][supervisor-network]

### 6.2 两次授权：允许连接，不代表允许所有 API 操作

OpenShell 区分连接级与请求级检查。

**连接级检查：**

```text
哪个程序 → 哪个主机 → 哪个端口
```

**请求级检查：**

```text
哪个程序 → 哪个 API → 哪个方法、路径或协议操作
```

例如，允许连接某个 HTTPS 服务，不必然意味着允许向它发送 `POST` 或 `DELETE`。

但要获得这种约束，需要配置对应的请求协议和规则；只放行目标主机，不能自动得到 API 级最小权限。[参见网络规则][network-rules]

### 6.3 程序身份不是 Agent 自报的命令名称

网络规则的身份依据来自运行时观察，不是请求里随便填写的：

```json
{ "binary": "curl" }
```

当前实现还支持可执行程序祖先匹配，并对能够参与授权的程序路径建立首次观察到的 SHA-256 绑定；后续不一致会拒绝。命令行中的路径只是诊断信息，不直接构成授权依据。[参见安全最佳实践][best-practices]

但是：

> **程序身份不等于程序意图。**

例如，允许 Python 解释器访问某个 API，不能据此断言只允许某个特定 Python 脚本访问；同一个解释器可以运行不同代码。

首次使用哈希绑定，也不是“这个程序已经通过供应链安全审计”的证明。它只提供相应身份与一致性约束，不能代替程序内容审计。[参见网络规则][network-rules]

### 6.4 HTTPS 为什么能被检查？

在受检查的 HTTPS 路径上，Supervisor 终止来自沙箱客户端的 TLS，再与真实服务建立上游连接。

OpenShell 为沙箱生成 CA，并配置相关客户端信任环境，以支持检查和凭证替换。[参见安全最佳实践][best-practices]

这里实际上存在两种不同用途的 TLS：

| TLS 层次                    | 目的                                      |
| --------------------------- | ----------------------------------------- |
| **Sandbox Protocol 的 TLS** | 保护 Sandbox Runtime 与 Supervisor 的通信 |
| **业务 HTTPS 的 TLS**       | 让 Supervisor 能检查和代理上游 API 请求   |

两者不能混为一谈。

证书固定或特殊 TLS 客户端需要额外验证兼容性。启用 `tls: skip` 会使相应流量保持不透明，不能同时假定仍然拥有完整的请求检查和占位符凭证替换能力。[参见安全最佳实践][best-practices]

### 6.5 凭证设计：可以使用，不代表可以读取

对于符合条件的 Provider 凭证，Agent 收到的是不透明占位符。

代理只有在以下条件满足时，才会在实际转发前替换为真实值：

- 网络访问权限允许；
- 凭证绑定的目标匹配；
- 凭证放置位置符合要求。

因此：

> **“允许访问某个站点”和“允许把某个凭证发送给这个站点”，是两项不同的授权。**

这一设计减少了真实凭证直接进入 Agent 环境的必要性，但不意味着任意手动挂载的密钥文件都会自动受到保护，也不意味着 Agent 无法滥用一个已经获准的 API。

真实凭证仍然必须只发送给可信端点。[参见 Provider 概览][providers]

---

<a id="policy-system"></a>

## 7. 策略系统：解析、执行、更新与形式化验证

### 7.1 常规 YAML 路径使用嵌入式 Rego，不是外部 OPA 服务

源码中，`openshell-policy` 负责策略解析、YAML 与 protobuf 转换以及运行时相关验证；网络执行侧的 `opa.rs` 使用 **`regorus::Engine`**，加载项目内置的 Rego 规则，并结合沙箱策略数据作出判断。

它不是每次请求跨网络调用一个独立 OPA 服务，而是将策略引擎嵌入 Supervisor 的网络组件。[参见策略模块][policy-lib]、[OPA/Regorus 实现][opa-source]

```mermaid
flowchart LR
    Y["YAML 策略"]
    V["Schema / 语义验证"]
    C["结构化策略"]

    Y --> V --> C

    C --> STATIC["创建时固定的部分"]
    STATIC --> F["Landlock 文件规则"]
    STATIC --> P["进程身份与 seccomp 配置"]

    C --> DYNAMIC["可动态更新的部分"]
    DYNAMIC --> R["Supervisor 内嵌 regorus / Rego"]
    R --> L4["连接级授权"]
    R --> L7["请求级授权"]

    PR["Provider 配置与附加规则"] --> DYNAMIC
```

网络执行路径与策略状态更新之间还有版本号及重验证机制，不能把策略更新理解成完全无状态地替换一份文本。[参见 OPA/Regorus 实现][opa-source]

### 7.2 一个小型网络策略片段

下面只是**网络策略片段**，需要放进完整策略文件。域名和 API 路径是示例，不是可直接照搬到生产环境的配置。

```yaml
network_policies:
  catalog_read:
    endpoints:
      - host: api.example.com
        port: 443
        protocol: rest
        enforcement: enforce
        rules:
          - allow:
              method: GET
              path: /v1/items

    binaries:
      - path: /usr/bin/curl
```

它表达的意图是：

> 对匹配该程序身份规则的请求，允许访问指定服务的 `GET /v1/items`，而不是给这个进程完整的互联网访问权限。

这里的 `enforcement: enforce` 很重要：**审计模式会记录违规，但不等于阻止请求。**

另外，最终有效策略可能还包含 Provider 贡献的规则。不能只检查一段手写 YAML，就断言最终权限范围。[参见网络规则][network-rules]、[安全最佳实践][best-practices]

### 7.3 哪些策略可以热更新？

对于常规 YAML 策略，文档将文件系统、Landlock 和进程配置视为创建时确定的静态控制；网络策略等则可以在运行期间更新。

| 策略类别                     | 理解方式                             |
| ---------------------------- | ------------------------------------ |
| 文件系统、Landlock、进程配置 | 创建时确定的静态控制                 |
| 网络策略等动态配置           | 可以在运行期间更新，由运行时协调生效 |

因此：

> **“网络权限能热更新”，不等于“所有内核限制都可以任意在线重写”。**

[参见策略概览][policies]

### 7.4 Cedar 的支持状态

必须明确区分策略语言和发布渠道。

按照 OpenShell 开发文档：

| 策略类型 | 执行方式 | 版本提示 |
| --- | --- | --- |
| YAML | 内置 Rego 引擎 | 常规策略路径 |
| Cedar | Cedar 引擎 | 当时仅在开发构建中提供，稳定版和预发布版 Gateway、Supervisor 会拒绝 |

因此，看到 `Cargo.toml` 存在 Cedar 依赖，不能据此将整个项目描述成“已经全面切换到 Cedar”。这一支持状态具有版本敏感性，应结合实际部署版本重新确认。[参见 Cedar 文档][cedar]

### 7.5 Policy Prover 的形式化验证究竟验证什么？

它不是证明“这个 Agent 永远不会犯错”，也不是证明整个 Linux 内核或沙箱实现没有漏洞。

源码中的 `openshell-prover` 将策略、程序能力和凭证范围等转换为 **Z3 SMT 约束**，检查模型所表示的权限和风险性质。[参见 Prover 源码][prover-source]

其中一个容易理解的问题是：

> **候选策略允许的操作，是否超过管理员规定的最大边界？**

可以将其抽象为寻找一个请求：

```text
存在请求 r，使得：

候选策略允许 r
并且
边界策略不允许 r
```

找到了这样的请求，就得到一个越界反例。

```mermaid
flowchart LR
    C["候选策略"]
    B["最大权限边界"]
    M["编码为约束模型"]
    Z["Z3 / SMT 检查"]
    R{"检查结果"}

    C --> M
    B --> M
    M --> Z --> R

    R -->|"存在反例"| NO["超过边界<br/>展示越界操作"]
    R -->|"模型内无反例"| YES["在已覆盖语义内通过"]
    R -->|"不支持或无法完成"| UNKNOWN["不能视为通过"]
```

### 7.6 边界检查与增量风险检查不是一回事

项目还会对 Agent 通过 Policy Advisor 提出的网络规则做增量风险检查，例如是否增加新的凭证可达目标。

需要区分两个问题：

| 检查             | 回答的问题                                     |
| ---------------- | ---------------------------------------------- |
| **策略边界检查** | 候选策略有没有超出管理员给定的最大权限边界？   |
| **增量风险检查** | 相比之前，策略变化是否引入新的敏感访问或风险？ |

两者不能互相替代。

文档列出的边界检查覆盖文件系统、进程身份、Landlock、L4 网络和 REST 等模型。遇到尚未覆盖的规则，应返回不支持或无法确认，而不是忽略它们后宣称安全。[参见 Policy Prover 文档][prover-doc]

### 7.7 运行时执行与形式化检查的分工

可以用两句话区分：

> **运行时策略引擎负责：“这次操作能不能做？”**
>
> **Policy Prover 负责：“这份策略具有哪些可证明的性质？”**

一个负责具体请求的授权与执行，一个负责对策略模型进行分析。它们位于不同路径上，不能把“有 Prover”理解成每次网络请求都执行一次 SMT 求解。

---

<a id="comparison"></a>

## 8. 与其他沙箱项目的区别

### 8.1 先比较隔离机制，再比较平台能力

将 OpenShell、gVisor、Firecracker、E2B 放进一张“谁更安全”的排行榜，容易混淆不同层次。

先只看底层执行路径：

```mermaid
flowchart TB
    subgraph C["普通 Linux 容器：简化路径"]
        C1["应用程序"]
        C2["namespaces / capabilities / seccomp 等"]
        C3["共享的宿主 Linux 内核"]
        C1 --> C2 --> C3
    end

    subgraph G["gVisor：简化路径"]
        G1["应用程序"]
        G2["Sentry 用户态应用内核"]
        G3["受限的宿主内核接口"]
        G1 --> G2 --> G3
    end

    subgraph V["MicroVM：简化路径"]
        V1["应用程序"]
        V2["Guest 内核"]
        V3["VMM + 硬件虚拟化边界"]
        V4["Host"]
        V1 --> V2 --> V3 --> V4
    end
```

普通容器通过 Linux 内核隔离原语约束应用；gVisor 的 Sentry 实现应用可见的 Linux 接口，减少应用直接接触宿主内核的面；MicroVM 通过 Guest 内核和虚拟化边界隔离工作负载。[参见 Docker 安全文档][docker-security]、[gVisor 架构介绍][gvisor]

### 8.2 OpenShell 不是“第四种内核”

OpenShell 可以使用不同运行后端，并在其上建立：

```text
进程与文件限制
        +
强制网络中介
        +
沙箱外策略裁决
        +
受控凭证使用
        +
策略验证和管理
```

因此，对比时应同时问：

**这个环境如何与宿主隔离？隔离之后，里面的 Agent 被允许做什么？**

前者属于底层隔离机制，后者属于运行时授权和平台治理。它们相关，但不是同一个维度。

### 8.3 具体项目对比

下表比较几个项目的设计重心。各项目会持续演进，实际选型还需要核对目标版本。

| 项目 | 架构重心 | 与 OpenShell 的主要区别 |
| --- | --- | --- |
| **普通 Docker/runc 容器** | 通过 Linux 隔离原语运行进程 | Docker 本身也有内核级限制；OpenShell 的增量在于将进程身份、外部请求、凭证和策略管理串成完整执行路径，而不是“Docker 没有隔离” |
| **gVisor** | 用户态应用内核 Sentry | 主要改变应用接触宿主内核的方式；OpenShell 主要组织权限执行与外部访问控制，不是在重写 Linux ABI |
| **Firecracker** | 轻量虚拟机监控器 | 提供虚拟化隔离基础；API 方法授权、Provider 绑定和策略审核属于更上层问题 |
| **E2B** | 可编程沙箱平台、模板和快照、虚拟机调度及执行接口 | 该架构基于 Firecracker，并强调从快照恢复沙箱；OpenShell 更突出统一的运行时权限约束与外置策略执行 |
| **Anthropic sandbox-runtime** | 对本地进程提供轻量文件和网络限制 | 使用 macOS `sandbox-exec`、Linux `bubblewrap` 等原语及代理过滤；OpenShell 则包含 Gateway、运行后端、独立 Supervisor 等更完整的平台分工 |
| **OpenSandbox** | 多语言 SDK、生命周期 API、执行接口、容器与 MicroVM 后端 | 平台重心更偏环境供给和执行服务；官方架构也包含出网控制和 Credential Vault |

对比所用的公开资料包括 [Docker 安全文档][docker-security]、[gVisor 架构介绍][gvisor] 和 [OpenSandbox 架构说明][opensandbox]；Firecracker、E2B 与 Anthropic sandbox-runtime 的具体版本能力，未在本次文档整理中重新核验。

### 8.4 尤其要注意 OpenSandbox 与 OpenShell 的比较

两个名字相近，也都面向 AI 沙箱，但不能用过时的功能缺失来区分。

OpenSandbox 官方架构包含：

```text
生命周期控制面
沙箱内 execd
独立出网控制面
可选 Credential Vault 凭证注入
Docker / Kubernetes / Firecracker MicroVM 等后端
```

因此，不能将它简化为“只有容器执行环境”，也不能把凭证隔离描述成 OpenShell 独有的概念。[参见 OpenSandbox 架构说明][opensandbox]

更准确的定位归纳是：

> **OpenSandbox 更容易从“如何规模化创建和使用沙箱环境”来理解；OpenShell 更容易从“如何在不同运行环境中一致地约束 Agent 权限”来理解。**

这是基于架构重心作出的归纳，不代表功能互斥。

### 8.5 OpenShell 最值得关注的组合价值

OpenShell 的特色不只是某一个孤立功能，而是将以下机制连成一条执行链：

```text
内核观察到操作
        ↓
Broker 中介
        ↓
沙箱外 Supervisor 裁决
        ↓
请求级检查
        ↓
目标绑定的凭证使用
        ↓
策略变更验证
```

这里最后一项属于策略管理和变更路径，并非每次请求都必经的串行步骤。整个组合的价值在于：**运行时操作控制与策略生命周期管理能够围绕同一权限模型协作。**

---

<a id="limitations"></a>

## 9. 能力边界、兼容性与部署注意事项

### 9.1 隔离强度仍取决于运行后端和可信组件

使用普通容器后端，不会因为增加 Supervisor 就自动获得虚拟机的硬件隔离。

整个系统仍然依赖内核、Sandbox Runtime、Supervisor、驱动及其配置的正确性。

> **“策略在沙箱外”减少了某些信任耦合，但不等于整个系统已经被形式化证明安全。**

同时也不能把容器内核边界、用户态应用内核和虚拟化边界视为完全等价。[参见架构说明][architecture-doc]、[gVisor 架构介绍][gvisor]

### 9.2 获准服务仍可能成为数据出口

从权限模型可以推导：如果 Agent 能读取某份内容，又获准向某服务发送请求，那么只限制目的地主机，并不自动等于阻止所有敏感数据外传。

同样，HTTP“只读”通常是方法集合上的限制，不保证服务端实现的 `GET` 完全没有副作用。

网络与请求级授权不能替代数据分类、内容审查和上游权限控制。[参见安全最佳实践][best-practices]

### 9.3 凭证不可读，不等于凭证不能被滥用

凭证占位符减少了真实凭证暴露给 Agent 的必要性，但只要某个操作被授权，Agent 仍可能通过获准接口使用对应权限。

因此，需要同时审查：

```text
Agent 是否能读取秘密？
Agent 是否能通过代理使用秘密？
秘密被允许发送到哪里？
相应 API 操作本身有多大权限？
```

这些是不同问题。凭证隐藏与最小权限应共同使用，而不是互相替代。[参见 Provider 概览][providers]

### 9.4 网络透明性和兼容性有成本

当前 Broker 的外部网络路径重点是 TCP 与受控 DNS，不是给工作负载一个任意协议都能直接使用的完整外部网络。

依赖以下行为的工具需要单独验证：特殊 socket 语义、外部 UDP、证书固定或不透明协议。[参见 Broker 源码][network-broker]、[支持矩阵][support-matrix]

从执行路径还可以推知，系统会引入用户态中介、字节转发和可能的 TLS 处理开销。这是架构层面的推断，不是性能测试结论。

**没有实际工作负载基准，不能负责任地说它一定比另一种方案快或慢。**

### 9.5 配置存在，不等于约束正在执行

部署时应特别区分以下状态。

| 配置或状态 | 实际含义 |
| --- | --- |
| L7 `audit` | 主要记录，不等于阻断 |
| L7 `enforce` | 对相应违规请求执行阻断 |
| 文件策略 `best_effort` | 用户附加限制可能降级；不是最严格启动要求 |
| 文件策略 `hard_requirement` | 附加文件策略不能落实时拒绝启动 |
| Prover `unsupported` / `inconclusive` | 没有证明通过 |
| Kubernetes NetworkPolicy 对象存在 | 仍需要底层网络插件真正执行 |
| 某目标主机已获准 | 不自动意味着该主机上的所有 API 操作都符合最小权限 |
| Provider 凭证已配置 | 不应据此跳过凭证目标绑定和上游服务信任检查 |

这些差异比“项目是否宣传零信任或形式化验证”更影响实际部署的安全属性。[参见安全最佳实践][best-practices]、[Prover 文档][prover-doc]

---

<a id="source-guide"></a>

## 10. 源码阅读路线

### 10.1 先抓执行链，不要从大量 CLI 参数开始

仓库核心是 Rust workspace。阅读时，建议先沿着：

> **边界建立 → 操作中介 → 策略决定 → 凭证使用 → 真实外部连接**

这条主线理解系统，再返回 CLI、SDK 和部署配置。[参见 Cargo workspace][cargo]

### 10.2 按目标查找源码

| 阅读目标 | 关键位置 | 重点看什么 |
| --- | --- | --- |
| 建立整体心智模型 | `docs/about/architecture.mdx` | Gateway、Supervisor、Sandbox 的信任边界 |
| 理解隔离协议 | `crates/openshell-isolation-interface/`、`crates/openshell-sandbox-backend/` | 后端契约、边界绑定、控制和中介通道 |
| 理解进程启动前的限制 | `crates/openshell-sandbox/src/sandbox/linux/mod.rs` | `prepare_capability_free()`、`enforce_capability_free()` |
| 理解内核通知接口 | `crates/openshell-sandbox/src/linux/seccomp_notify.rs` | notification、ID 校验、响应和 FD 注入 |
| 理解一次网络连接 | `crates/openshell-sandbox/src/network_broker.rs` | `create_socket()`、`connect_socket()`、`PendingTcpOpen`、relay |
| 理解网络授权与代理 | `crates/openshell-supervisor-network/src/` | `opa.rs`、`proxy`、`l7`、身份和凭证相关模块 |
| 理解策略解析与组合 | `crates/openshell-policy/`、`crates/openshell-policy-schema/` | YAML、结构化模型、Provider 规则组合、语义验证 |
| 理解形式化检查 | `crates/openshell-prover/src/` | `model`、`queries`、`containment`、`credentials` |

对应的固定版本入口见文末“仓库与源码”参考表。

### 10.3 最能解释底层特点的一条阅读链

```text
create_socket()
        ↓
给 Agent 注入受限 socket
        ↓
connect_socket()
        ↓
观察进程身份，形成 PendingTcpOpen
        ↓
通过 Sandbox Protocol 交给 Supervisor
        ↓
连接级授权
        ↓
建立 relay
        ↓
TLS / L7 请求检查
        ↓
凭证绑定与注入
        ↓
真实上游连接
```

这条链适合理解网络路径，但不能用它代替所有文件操作或所有 syscall 的执行流程。文件和部分系统调用限制在内核侧直接落实；策略变更验证则属于另一条管理路径。

### 10.4 阅读时反复检查三个问题

**这个组件处于哪一侧信任边界？**

例如，Sandbox Runtime 与 Agent 同处 Workload，而 Supervisor 在 Workload 外。

**它负责机制，还是负责决定？**

例如，Broker 负责中介和转交；网络策略裁决主要由 Supervisor 承担。

**它拿到的是占位符，还是真实凭证？**

这决定了 Agent 即使获得执行能力，究竟能否直接接触秘密材料。

这三个问题比单纯记住 crate 名称更有助于理解项目设计。

---

<a id="summary"></a>

## 11. 总结与术语速查

### 11.1 用一句话记住 OpenShell

> **容器和虚拟机主要回答“程序被放在哪里、与外界如何隔离”；OpenShell 进一步回答“这个程序即使能够运行，也究竟被允许接触哪些文件、调用哪些服务、使用哪些凭证”。**

它的核心工程价值，是把这些约束组织成可管理的强制执行体系：

> **Workload 内负责执行和捕获操作，Workload 外负责网络策略裁决与真实外部访问；底层隔离机制可以变化，但权限模型和执行契约尽量保持一致。**

### 11.2 五个最重要的理解点

| 理解点 | 应记住的内容 |
| --- | --- |
| **执行与裁决分离** | Agent 在 Workload 内运行，Supervisor 在边界外执行网络授权与代理 |
| **内核控制与应用层检查协作** | Landlock、seccomp 和网络 Broker 约束底层操作，Supervisor 对请求进一步授权 |
| **中介路径不是自愿代理** | 受控 socket 配合外层围栏，避免将安全性仅建立在代理环境变量上 |
| **使用凭证与读取凭证分离** | Agent 可以使用占位符，真实凭证按目标和规则在可信侧注入 |
| **执行策略与证明策略分离** | 运行时引擎判断具体请求，Prover 分析策略模型，不证明整个系统绝对安全 |

### 11.3 术语速查

| 术语 | 本文中的含义 |
| --- | --- |
| **Agent** | 执行任务、调用工具的智能体程序及其相关子进程 |
| **Workload** | 承载 Agent 的容器或虚拟机工作负载 |
| **Gateway** | 管理沙箱、用户、策略、Provider 和会话的控制面 |
| **Compute Driver** | 将资源创建、连接和网络围栏映射到底层基础设施的适配层 |
| **Isolation Backend** | 实现边界内执行、控制和网络中介契约的后端 |
| **Sandbox Runtime** | Workload 内的 `openshell-sandbox` 运行时程序 |
| **Supervisor** | Workload 外负责网络策略、代理、凭证使用和管理连接的组件 |
| **Broker** | 处理内核通知、中介相应操作的运行时组件 |
| **Landlock** | 用于施加文件系统访问限制的 Linux 内核机制 |
| **seccomp** | 用于过滤或中介系统调用的 Linux 内核机制 |
| **seccomp user notification** | 将选定系统调用交由用户态中介处理的通知机制 |
| **ADDFD** | 将文件描述符注入被通知进程的 seccomp 通知相关机制 |
| **Relay** | 在工作负载和可信外部连接之间转发数据的路径 |
| **L4 / 连接级检查** | 对目标主机、端口等连接属性进行授权 |
| **L7 / 请求级检查** | 对 HTTP 方法、路径等应用层操作进行授权 |
| **Provider** | 将服务配置与凭证关联，并供策略约束其使用的抽象 |
| **Policy Prover** | 使用约束模型检查策略边界和相关风险性质的组件 |
| **Fail closed** | 无法确认安全条件时收紧或停止运行，而不是自动放行 |

---

<a id="references"></a>

## 12. 参考资料

本节汇总本文引用的资料。固定提交的源码链接用于对应本文分析基准；开发文档和其他项目网站可能继续更新。

### 12.1 仓库与源码：固定到分析基准

| 资料 | 链接 |
| --- | --- |
| 项目仓库 | [ai-openshell/openshell][repo] |
| 分析基准提交 | [`d8707611f8b611f9af376b3cd557d0cbbe03493e`][commit] |
| 架构源码文档 | [`docs/about/architecture.mdx`][architecture-source] |
| Rust workspace | [`Cargo.toml`][cargo] |
| Sandbox 模块入口与运行时能力结构 | [`openshell-sandbox/src/lib.rs`][sandbox-lib] |
| Linux 原语模块入口 | [`openshell-sandbox/src/linux/mod.rs`][linux-mod] |
| Linux 沙箱准备与安装 | [`openshell-sandbox/src/sandbox/linux/mod.rs`][sandbox-linux] |
| seccomp notification 包装 | [`openshell-sandbox/src/linux/seccomp_notify.rs`][seccomp-notify] |
| 网络 Broker | [`openshell-sandbox/src/network_broker.rs`][network-broker] |
| Supervisor 网络模块 | [`openshell-supervisor-network/src/lib.rs`][supervisor-network] |
| 嵌入式 OPA/Regorus 执行 | [`openshell-supervisor-network/src/opa.rs`][opa-source] |
| 策略解析与转换 | [`openshell-policy/src/lib.rs`][policy-lib] |
| 形式化检查入口 | [`openshell-prover/src/lib.rs`][prover-source] |

### 12.2 OpenShell 开发文档

| 主题               | 链接                                      |
| ------------------ | ----------------------------------------- |
| 整体架构           | [Architecture][architecture-doc]          |
| 隔离后端契约       | [Isolation Backends][isolation-backends]  |
| 运行环境与支持范围 | [Support Matrix][support-matrix]          |
| 安全部署与边界     | [Security Best Practices][best-practices] |
| 策略概览           | [Policies Overview][policies]             |
| 网络规则           | [Network Rules][network-rules]            |
| Provider 与凭证    | [Providers Overview][providers]           |
| Cedar 支持         | [Cedar Policies][cedar]                   |
| 形式化策略检查     | [Policy Prover][prover-doc]               |

### 12.3 项目对比资料

| 项目        | 链接                                       |
| ----------- | ------------------------------------------ |
| Docker      | [Docker Engine Security][docker-security]  |
| gVisor      | [Architecture Guide: Introduction][gvisor] |
| OpenSandbox | [Architecture][opensandbox]                |

---

<!-- 源码链接固定到本文分析的提交。 -->

[repo]: https://github.com/ai-openshell/openshell
[commit]: https://github.com/ai-openshell/openshell/commit/d8707611f8b611f9af376b3cd557d0cbbe03493e
[architecture-source]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/docs/about/architecture.mdx
[cargo]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/Cargo.toml
[sandbox-lib]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/crates/openshell-sandbox/src/lib.rs
[linux-mod]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/crates/openshell-sandbox/src/linux/mod.rs
[sandbox-linux]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/crates/openshell-sandbox/src/sandbox/linux/mod.rs
[seccomp-notify]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/crates/openshell-sandbox/src/linux/seccomp_notify.rs
[network-broker]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/crates/openshell-sandbox/src/network_broker.rs
[supervisor-network]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/crates/openshell-supervisor-network/src/lib.rs
[opa-source]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/crates/openshell-supervisor-network/src/opa.rs
[policy-lib]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/crates/openshell-policy/src/lib.rs
[prover-source]: https://github.com/ai-openshell/openshell/blob/d8707611f8b611f9af376b3cd557d0cbbe03493e/crates/openshell-prover/src/lib.rs
[architecture-doc]: https://docs.nvidia.com/openshell/dev/about/architecture
[isolation-backends]: https://docs.nvidia.com/openshell/dev/extensibility/isolation-backends
[support-matrix]: https://docs.nvidia.com/openshell/dev/about/support-matrix
[best-practices]: https://docs.nvidia.com/openshell/dev/security/best-practices
[policies]: https://docs.nvidia.com/openshell/dev/how-it-works/policies/overview
[network-rules]: https://docs.nvidia.com/openshell/dev/how-it-works/policies/network-rules
[providers]: https://docs.nvidia.com/openshell/dev/how-it-works/providers/overview
[cedar]: https://docs.nvidia.com/openshell/dev/how-it-works/policies/cedar
[prover-doc]: https://docs.nvidia.com/openshell/dev/how-it-works/policies/prover
[docker-security]: https://docs.docker.com/engine/security/
[gvisor]: https://gvisor.dev/docs/architecture_guide/intro/
[opensandbox]: https://open-sandbox.ai/architecture/
