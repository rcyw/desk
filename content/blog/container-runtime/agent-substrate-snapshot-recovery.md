---
title: Agent Substrate 如何恢复沙箱状态，让多条训练轨迹从同一步出发？
description: 从 Kubernetes 上的 Actor 调度追到 gVisor 和 MicroVM 的快照恢复，分析跨节点迁移能保留哪些状态，以及用快照创建训练分支时还要保存什么。
kind: article
lang: zh-CN
publishedAt: '2026-12-18'
topics:
  - agent-infrastructure
sources:
  - label: agent-substrate/substrate
    url: https://github.com/agent-substrate/substrate
    revision: 5235b2433431e820cd4995e7c78d8d8dba67e72e
---

一个编程智能体刚复现了错误。要比较三种修复方案，能否只搭一次环境，让三个智能体从这一步分别继续？如果恢复时换了节点，原来的文件、进程和内存变量还能找回多少？

[Agent Substrate 项目总览](../../github/substrate-agent-workspaces/)介绍了长期存在的 Actor 如何共享一池 Worker。本文沿着 [源码版本 5235b243](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e) 追踪一次挂起与恢复，比较 gVisor 和 MicroVM 两种后端，再讨论如何用快照为智能体强化学习（Agentic RL）创建训练分支。训练平台的接口和数据模型是设计示例，实际恢复效果需要结合工作负载验证。

---

## 一、Agent Substrate 是什么

官方对自己的定位是：

> Zero-trust sandboxing for millions of agents on Kubernetes.

可以理解为一个构建在 Kubernetes 之上的、面向大规模 Agent 的零信任沙箱运行时。

它最核心的设计思想是：

**将 Agent 的逻辑生命周期与底层计算资源的物理生命周期解耦，通过 Checkpoint、Restore 和预热 Worker 池，让大量有状态的 Agent 共享少量计算资源。**

[官方 README](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/README.md) 提出了以下性能指标。

| 指标            | 官方描述                         |
| --------------- | -------------------------------- |
| 支持规模        | 百万级 Agent                     |
| 资源密度        | 相比标准容器提高 10 倍           |
| Resume 延迟     | 低于 500ms                       |
| Activation 吞吐 | 每秒超过 500 次                  |
| 底层基础设施    | Kubernetes                       |
| 沙箱运行时      | gVisor、Cloud Hypervisor microVM |
| 控制面存储      | PostgreSQL                       |
| 快照存储        | GCS、S3                          |
| 主要开发语言    | Go                               |
| 开源协议        | Apache 2.0                       |

这些属于项目方公布的能力描述，实际性能还取决于工作负载、快照大小、硬件和缓存命中率。本文基于源码与文档分析，没有实际部署压测。

### 1.1 它处于 Agent 技术体系的哪一层

首先从整个 Agent 技术栈来看。

```mermaid
flowchart TB
    subgraph APP["应用层"]
        A1["Claude Code"]
        A2["OpenHands"]
        A3["Coding Agent"]
        A4["Agentic RL"]
    end
    subgraph HARNESS["Agent Harness"]
        B1["Agent Loop"]
        B2["Tool Execution"]
        B3["Trajectory"]
        B4["Reward / Verifier"]
    end
    subgraph SUB["Agent Substrate"]
        C1["Actor 生命周期"]
        C2["Worker 调度"]
        C3["Checkpoint / Restore"]
        C4["网络与身份管理"]
    end
    subgraph RUNTIME["Sandbox Runtime"]
        D1["gVisor / runsc"]
        D2["Kata + Cloud Hypervisor"]
    end
    subgraph INFRA["基础设施"]
        E1["Kubernetes"]
        E2["Linux / KVM"]
        E3["Object Storage"]
    end
    APP --> HARNESS
    HARNESS --> SUB
    SUB --> RUNTIME
    RUNTIME --> E1
    E1 --> E2
    SUB --> E3
```

Agent Substrate 主要解决的是 **Agent Execution Infrastructure**。

它不会负责模型推理、Prompt 编排、Agent 决策、Reward 计算等业务逻辑。

它负责让这些逻辑拥有一个可以安全运行、暂停、恢复、迁移和复用计算资源的执行环境。

---

## 二、为什么需要 Agent Substrate

理解这个项目之前，我们先从传统 Sandbox 的设计开始。

### 2.1 第一阶段：一个 Agent 对应一个 Pod

假设我们使用 Kubernetes 构建一个 Agent Sandbox 平台。

每当用户创建一个 Agent，就创建一个独立的 Pod。

```mermaid
flowchart TB
    API["Sandbox API Server"]
    API --> P1
    API --> P2
    API --> P3
    API --> P4
    subgraph N1["Kubernetes Node 1"]
        P1["Pod 1 / Agent A"]
        P2["Pod 2 / Agent B"]
    end
    subgraph N2["Kubernetes Node 2"]
        P3["Pod 3 / Agent C"]
        P4["Pod 4 / Agent D"]
    end
```

这种设计非常自然。比如：

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: agent-001
spec:
  runtimeClassName: gvisor
  containers:
    - name: agent
      image: python:3.12
      command:
        - sleep
        - infinity
      resources:
        requests:
          cpu: '1'
          memory: 2Gi
```

每个 Agent 都拥有独立的：

- 文件系统。
- 进程空间。
- 网络环境。
- CPU 和内存资源。
- Sandbox 隔离环境。

但是会出现一个非常严重的问题。

**Agent 在整个生命周期中可能大部分时间都处于空闲状态。**

### 2.2 Agent 和普通服务的资源使用模式不同

假设一个 Coding Agent 正在解决 SWE-bench 的问题。

它的执行流程可能如下。

```mermaid
sequenceDiagram
    participant A as Agent
    participant L as LLM
    participant S as Sandbox
    A->>L: 请求分析代码
    Note over S: 空闲 15s
    L-->>A: 返回工具调用
    A->>S: grep / read file
    S-->>A: 执行 0.2s
    A->>L: 请求修改方案
    Note over S: 空闲 20s
    L-->>A: 返回代码修改
    A->>S: 修改文件
    S-->>A: 执行 0.1s
    A->>L: 请求下一步
    Note over S: 空闲 12s
    L-->>A: 返回测试命令
    A->>S: pytest
    S-->>A: 执行 5s
```

在这个示例中：

| 阶段                 |  耗时 |
| -------------------- | ----: |
| 等待模型推理         |   47s |
| 实际执行命令         |  5.3s |
| 总耗时               | 52.3s |
| Sandbox 执行时间占比 | 10.1% |

即使 Sandbox 没有执行命令，它仍然可能占用：

- 内存。
- Pod 调度配额。
- IP 地址。
- Guest Kernel 内存。
- 沙箱运行时资源。
- 文件描述符和其他内核对象。

当 Agent 的规模扩大时，这个问题非常明显。

### 2.3 假设我们有 100 万个 Agent

假设每个 Agent 常驻需要 512 MiB 内存，并且平均只有 5% 的 Agent 处于活跃状态。

| 项目             |  常驻模式 | 按需运行模式 |
| ---------------- | --------: | -----------: |
| Agent 总数       | 1,000,000 |    1,000,000 |
| 活跃 Agent       |    50,000 |       50,000 |
| 常驻运行实例     | 1,000,000 |    约 50,000 |
| 理论内存需求     |   488 TiB |     24.4 TiB |
| 理论资源密度提升 |      1 倍 |        20 倍 |

这是简化模型，没有计算 Worker 预留容量、系统开销、快照缓存以及峰值并发。

但它说明了 Agent Substrate 想要解决的问题。

我们能否让这 100 万个 Agent 保持逻辑上的存在，同时只为当前活跃的 Agent 提供计算资源？

---

## 三、核心设计思想：Actor 和 Worker 解耦

这是整个项目最重要的概念。

Agent Substrate 引入了两个核心对象：

- **Actor：逻辑上的有状态工作负载。**
- **Worker：实际提供计算资源的执行单元。**

### 3.1 什么是 Actor

Actor 可以理解为一个具有独立身份和持久状态的 Agent 执行实例。

例如：

```text
Actor ID: swe-agent-001
Template: python-swe
State: SUSPENDED
Snapshot: snapshot-v12
```

即使没有运行中的 Linux 进程，没有独占的 Pod，这个 Actor 依然存在。

它可以拥有：

- 唯一标识。
- 运行模板。
- 文件系统状态。
- 进程与内存快照。
- 网络策略。
- 身份信息。
- 当前 Worker 分配信息。

可以将它类比为一个能够休眠和恢复的逻辑计算实例。

### 3.2 什么是 Worker

Worker 是提前启动的物理执行环境，在 Kubernetes 中对应 Worker Pod。

Worker Pod 内部运行 `ateworker`，负责实际沙箱的启动、Checkpoint 和 Restore。

```mermaid
flowchart TB
    subgraph Actors["逻辑 Actor"]
        A1["Actor A / Running"]
        A2["Actor B / Suspended"]
        A3["Actor C / Running"]
        A4["Actor D / Suspended"]
        A5["Actor E / Suspended"]
    end
    subgraph Workers["预热 WorkerPool"]
        W1["Worker Pod 1"]
        W2["Worker Pod 2"]
    end
    subgraph Storage["持久化状态"]
        S1["Snapshot B"]
        S2["Snapshot D"]
        S3["Snapshot E"]
    end
    A1 --> W1
    A3 --> W2
    A2 -.-> S1
    A4 -.-> S2
    A5 -.-> S3
```

这里有 5 个 Actor，但只使用了 2 个 Worker Pod。

为了便于理解，图中假设每个 Worker 同时只承载一个 Actor。实际实现具备容量和多 Actor 管理机制，需要结合 Worker 配置理解。

### 3.3 Worker 是如何复用的

假设现在有三个 Agent：

- Agent A
- Agent B
- Agent C

但只有两个 Worker。

| 时间 | Worker 1 | Worker 2 | 已挂起 Actor |
| ---- | -------- | -------- | ------------ |
| T0   | 空闲     | 空闲     | A、B、C      |
| T1   | A        | 空闲     | B、C         |
| T2   | A        | B        | C            |
| T3   | 空闲     | B        | A、C         |
| T4   | C        | B        | A            |
| T5   | C        | 空闲     | A、B         |
| T6   | C        | A        | B            |

注意 T6 时，A 从原来的 Worker 1 恢复到了 Worker 2。

这就意味着 Actor 不需要永久绑定某个 Pod。

官方实际上提供了一个与这个例子几乎完全相同的 Demo。

[Claude Code Multiplex Demo](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/demos/claude-code-multiplex)

它使用三个 Claude Code Agent：

- `luna`
- `mars`
- `orion`

共享两个 Worker Pod，由 Dashboard 在任务开始时恢复 Agent，在任务结束后挂起 Agent。

---

## 四、整体核心架构

理解了 Actor 和 Worker，接下来我们看完整的系统架构。

### 4.1 核心架构图

```mermaid
flowchart TB
    Client["Agent Harness / SDK / kubectl ate"]
    subgraph Control["Substrate Control Plane"]
        API["ate-api-server"]
        Scheduler["Actor Scheduler"]
        Workflow["Lifecycle Workflow"]
        DB[("PostgreSQL")]
        Auth["Authentication / OpenFGA"]
        API --> Auth
        API --> Scheduler
        API --> Workflow
        API --> DB
        Workflow --> DB
    end
    subgraph K8S["Kubernetes Control Plane"]
        KAPI["Kubernetes API Server"]
        Controller["atecontroller"]
        Pool["WorkerPool CRD"]
        Deploy["Deployment"]
        Pool --> Controller
        Controller --> Deploy
        Controller --> KAPI
    end
    subgraph Network["Networking"]
        Router["atenet-router / Envoy"]
        Egress["atenet-egress"]
    end
    subgraph Node["Kubernetes Worker Node"]
        Let["atelet / DaemonSet"]
        Cache["Local Snapshot Cache"]
        Plugin["Object Store Plugin"]
        subgraph Pod["Worker Pod"]
            Worker["ateworker"]
            Tunnel["atunnel"]
            Runtime["runsc / Cloud Hypervisor"]
            Actor["Sandboxed Actor"]
            Worker --> Runtime
            Runtime --> Actor
            Tunnel --> Actor
        end
        Let --> Worker
        Let --> Cache
        Let --> Plugin
    end
    Store[("S3 / GCS")]
    External["LLM / GitHub / External API"]
    Client --> API
    Client --> Router
    Router --> API
    Router --> Tunnel
    Workflow --> Let
    Deploy --> Pod
    Plugin --> Store
    Actor --> Tunnel
    Tunnel --> Egress
    Egress --> External
```

参考：[Architecture](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/concepts/architecture.md)

从架构上可以将整个系统划分为五个主要部分。

| 模块           | 核心组件            | 主要职责                    |
| -------------- | ------------------- | --------------------------- |
| 基础设施控制面 | atecontroller       | 管理 WorkerPool、Deployment |
| Actor 控制面   | ate-api-server      | 生命周期、调度、状态管理    |
| 节点执行层     | atelet、ateworker   | Sandbox 启停、快照与恢复    |
| 网络层         | atenet、atunnel     | 请求路由、唤醒、出网控制    |
| 状态存储层     | PostgreSQL、S3、GCS | 元数据和快照持久化          |

这里有一个非常值得学习的设计。

**Agent Substrate 在 Kubernetes 之上又构建了一套面向 Actor 的轻量级控制面。**

---

## 五、为什么不直接使用 Kubernetes 管理所有 Actor

这是理解整个架构设计的第二个关键问题。

既然已经使用了 Kubernetes，为什么不将每一个 Actor 都定义成 CRD，然后使用 Controller 来管理？

### 5.1 传统 Kubernetes Controller 模式

假设我们设计一个 Sandbox CRD。

```yaml
apiVersion: sandbox.example.io/v1
kind: Sandbox
metadata:
  name: agent-001
spec:
  image: python:3.12
  state: Running
```

那么一次 Sandbox 激活可能需要经过：

```mermaid
sequenceDiagram
    participant C as Client
    participant K as K8s API
    participant O as Controller
    participant S as Scheduler
    participant N as Kubelet
    C->>K: Create Sandbox CR
    K-->>O: Watch Event
    O->>K: Create Pod
    K-->>S: Pending Pod
    S->>K: Bind Node
    K-->>N: Pod Assigned
    N->>N: Create Sandbox
    N->>N: Prepare Network
    N->>N: Start Container
    N->>K: Update Pod Status
    K-->>C: Ready
```

Kubernetes 非常适合声明式资源管理和基础设施编排。

但如果需要每秒执行数百甚至数千次 Actor 激活与挂起，整个过程需要考虑：

- API Server 请求开销。
- etcd 读写。
- Informer 和 Watch 传播。
- Controller Reconcile。
- Pod Scheduling。
- CNI 网络初始化。
- 容器启动。
- 状态更新传播。

Agent Substrate 希望将高频的 Actor 生命周期操作从这些过程里分离出来。

### 5.2 Agent Substrate 的双层调度体系

```mermaid
flowchart TB
    subgraph L1["第一层 Kubernetes 调度"]
        A["WorkerPool"]
        B["atecontroller"]
        C["Deployment"]
        D["Kube Scheduler"]
        E["Worker Pods"]
        A --> B --> C --> D --> E
    end
    subgraph L2["第二层 Actor 调度"]
        F["ResumeActor"]
        G["Substrate Scheduler"]
        H["Worker Assignment"]
        I["Restore Sandbox"]
        F --> G --> H --> I
    end
    E --> G
    I --> J["Running Actor"]
```

两个调度器分别解决不同的问题。

| 对比项            | Kubernetes Scheduler  | Substrate Scheduler |
| ----------------- | --------------------- | ------------------- |
| 调度对象          | Pod                   | Actor               |
| 调度目标          | Node                  | Worker              |
| 资源供给          | 创建计算资源          | 使用已有计算资源    |
| 状态存储          | Kubernetes API / etcd | PostgreSQL          |
| 操作频率          | 相对低频              | 高频                |
| 主要关注          | 集群资源分配          | 快速激活与状态恢复  |
| 是否感知 Snapshot | 默认不感知            | 感知                |

因此可以将它理解为一种两级调度系统。

Kubernetes 负责准备执行资源，Substrate 负责将逻辑工作负载放到执行资源上。

### 5.3 资源对象如何划分

项目针对不同类型的资源使用了两套管理方式。

| 资源 | 管理方式 | 作用 |
| --- | --- | --- |
| WorkerPool | Kubernetes CRD | 定义计算资源池 |
| SandboxConfig | Kubernetes CRD | 定义 Sandbox Runtime 和相关资产 |
| Deployment | Kubernetes 原生资源 | 管理 Worker Pod |
| NetworkPolicy | Kubernetes 原生资源 | 网络隔离 |
| Atespace | Substrate API | 逻辑租户及资源作用域 |
| ActorTemplate | Substrate API | 定义 Actor 运行环境 |
| Actor | Substrate API | 逻辑实例 |
| Worker | Substrate API / 数据库状态 | 表示执行资源 |
| ActorAssignment | Substrate 内部状态 | Actor 与 Worker 的关联 |
| Tag | Substrate API | 持久化快照引用 |

特别注意，`ActorTemplate` 和 `Actor` 由 Substrate 自己的 API 管理。

虽然 CLI 的名字叫 `kubectl ate`，但不能因此认为所有对象都是 Kubernetes CRD。

---

## 六、核心资源模型

### 6.1 资源之间的关系

```mermaid
flowchart TB
    Space["Atespace"]
    Template["ActorTemplate"]
    ActorA["Actor A"]
    ActorB["Actor B"]
    Golden["Golden Snapshot"]
    Tag["Snapshot Tag"]
    Pool["WorkerPool"]
    Config["SandboxConfig"]
    Worker1["Worker 1"]
    Worker2["Worker 2"]
    Space --> Template
    Space --> ActorA
    Space --> ActorB
    Space --> Tag
    Template --> Golden
    ActorA --> Template
    ActorB --> Template
    Tag --> Golden
    Pool --> Config
    Pool --> Worker1
    Pool --> Worker2
    ActorA -.->|Assignment| Worker1
    ActorB -.->|Assignment| Worker2
```

### 6.2 Atespace

Atespace 是 Substrate 内部的逻辑资源作用域。

它在概念上类似 Kubernetes Namespace，同时承担部分租户隔离和授权职责。

例如：

```text
research-team
training-team
production-team
```

不同 Atespace 可以管理自己的：

- Actor。
- ActorTemplate。
- Snapshot Tag。
- 权限与访问策略。

Atespace 与 Kubernetes Namespace 是两个不同层面的概念，即使两者使用相同名称，也不能简单理解为同一个资源。

### 6.3 ActorTemplate

ActorTemplate 定义了一个 Actor 应该如何运行。

可以把它理解成面向 Agent 的运行环境模板。

以下为概念示意，省略了实际 API 的部分字段和枚举定义。

```yaml
metadata:
  name: python-swe-agent
  atespace: training

containers:
  - name: agent
    image: example.com/swe-python:latest
    command:
      - python
      - server.py

resources:
  limits:
    cpu: '2'
    memory: 4Gi

snapshotConfig:
  preferredFidelity: SNAPSHOT_FIDELITY_MEMORY
```

模板主要描述：

- OCI 镜像。
- 启动命令。
- 工作负载资源规格。
- Volume。
- Snapshot 策略。
- Worker 选择条件。
- 启动及就绪要求。

### 6.4 WorkerPool

WorkerPool 定义一组可供 Actor 使用的计算资源。

例如可以在一个集群中建立不同用途的 WorkerPool。

```mermaid
flowchart TB
    K["Kubernetes Cluster"]
    K --> A["gVisor Pool"]
    K --> B["MicroVM Pool"]
    K --> C["Large Memory Pool"]
    A --> A1["Worker"]
    A --> A2["Worker"]
    B --> B1["Worker"]
    B --> B2["Worker"]
    C --> C1["Worker"]
    C --> C2["Worker"]
```

从运维角度，可以按以下维度划分：

- 沙箱运行时。
- CPU、内存规格。
- 节点类型。
- 租户。
- 硬件能力。
- 工作负载用途。

它让底层基础设施的准备工作和 Actor 的创建过程分离。

---

## 七、核心组件源码分析

项目使用 Go 实现，建议首先从 `cmd` 目录了解各个组件。

| 源码目录 | 职责 |
| --- | --- |
| [cmd/ateapi](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi) | 控制面 API Server |
| [cmd/atecontroller](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller) | Kubernetes Controller |
| [cmd/atelet](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet) | Node Supervisor |
| [cmd/ateworker-gvisor](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor) | gVisor 执行后端 |
| [cmd/ateworker-microvm](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-microvm) | MicroVM 执行后端 |
| [cmd/atenet](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atenet) | 网络路由及出网管理 |
| [cmd/objectstore-plugin](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/objectstore-plugin) | 对象存储插件 |
| [cmd/kubectl-ate](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/kubectl-ate) | CLI |
| [cmd/ate-idp-server](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ate-idp-server) | Actor JWT 身份服务 |
| [cmd/benchmarking](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/benchmarking) | 性能测试工具 |

### 7.1 atecontroller

主要负责：

1. Watch WorkerPool。
2. 解析 SandboxConfig 等配置。
3. 创建和更新 Deployment。
4. 管理相关 NetworkPolicy。
5. 维护 WorkerPool 状态。
6. 处理资源变更和清理。

```mermaid
flowchart TD
    A["WorkerPool Change"]
    B["Reconcile"]
    C["读取当前资源"]
    D{"是否满足期望状态"}
    E["Create / Update Deployment"]
    F["配置 NetworkPolicy"]
    G["更新 WorkerPool Status"]
    H["等待下次事件"]
    A --> B --> C --> D
    D -->|否| E --> F --> G
    D -->|是| G
    G --> H
```

它主要负责维护 Worker 的供给。

### 7.2 ate-api-server

这是整个系统的核心控制面。

对外通过 gRPC API 提供 Actor 等资源的管理能力。

主要包含：

```mermaid
flowchart TB
    API["ate-api-server"]
    API --> Auth["Authentication / Authorization"]
    API --> Life["Actor Lifecycle"]
    API --> Schedule["Scheduler"]
    API --> Meta["State Store"]
    Life --> Create["CreateActor"]
    Life --> Resume["ResumeActor"]
    Life --> Suspend["SuspendActor"]
    Life --> Revert["RevertActor"]
    Life --> Delete["DeleteActor"]
    Schedule --> Assignment["Worker Assignment"]
    Meta --> PG[("PostgreSQL")]
```

重点源码：

- [actor.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/actor.go)
- [workflow_resume.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go)
- [workflow_suspend.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_suspend.go)
- [template_reconciler.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/template_reconciler.go)

其中最值得深入阅读的是 `workflow_resume.go`。

稍后我们单独分析。

### 7.3 atelet

`atelet` 的设计与 Kubernetes 的 kubelet 有一定相似性。

它以 DaemonSet 的形式运行在节点上，负责该节点的 Worker 和 Actor 执行环境。

```mermaid
flowchart TB
    API["ate-api-server"]
    subgraph NODE["Linux Node"]
        Let["atelet"]
        W1["Worker Pod 1"]
        W2["Worker Pod 2"]
        W3["Worker Pod 3"]
        S["Snapshot Cache"]
        R["Runtime Asset Cache"]
        V["Volume Management"]
        O["Object Store Plugin"]
        Let --> W1
        Let --> W2
        Let --> W3
        Let --> S
        Let --> R
        Let --> V
        Let --> O
    end
    API -->|gRPC| Let
    O --> Store[("S3 / GCS")]
```

它主要负责：

- 发现和管理本节点的 Worker。
- 准备 Actor 的本地执行环境。
- 协调 Sandbox 启动。
- 下载和上传 Snapshot。
- 管理节点本地 Snapshot Cache。
- 准备 Runtime 二进制资产。
- 协调 Volume。
- 将执行结果反馈给控制面。

需要注意，`atelet` 与 `ateworker` 是两个独立组件。

### 7.4 ateworker

`ateworker` 运行在 Worker Pod 内部。

它直接与底层沙箱运行时交互。

核心 RPC 包括：

```go
RunWorkload(...)
CheckpointWorkload(...)
RestoreWorkload(...)
```

这几个接口构成了不同沙箱后端之间的统一生命周期抽象。

```mermaid
flowchart TB
    Let["atelet"]
    Let -->|gRPC| Interface["ateworker Service"]
    Interface --> Run["RunWorkload"]
    Interface --> Check["CheckpointWorkload"]
    Interface --> Restore["RestoreWorkload"]
    Run --> Backend
    Check --> Backend
    Restore --> Backend
    Backend{"Sandbox Class"}
    Backend --> G["ateworker-gvisor"]
    Backend --> M["ateworker-microvm"]
    G --> Runsc["runsc"]
    M --> CH["Cloud Hypervisor"]
    M --> Kata["Kata Guest"]
```

这里的工程设计是将运行时差异封装在不同的 Worker 实现中，并通过统一的 RPC 与节点管理组件交互。

---

## 八、完整生命周期：Create、Resume、Suspend、Restore

接下来我们沿着一个 Actor 的真实生命周期分析。

### 8.1 Actor 状态机

下面是简化后的主要生命周期状态。

```mermaid
stateDiagram-v2
    [*] --> SUSPENDED: CreateActor
    SUSPENDED --> RESUMING: ResumeActor
    RESUMING --> RUNNING: Restore 成功
    RUNNING --> SUSPENDING: SuspendActor
    SUSPENDING --> SUSPENDED: Checkpoint 完成
    RUNNING --> CRASHED: 异常退出
    CRASHED --> SUSPENDED: RevertActor
    RUNNING --> SUSPENDED: RevertActor
    SUSPENDED --> [*]: DeleteActor
    RUNNING --> [*]: DeleteActor
    CRASHED --> [*]: DeleteActor
```

这里最值得注意的一点是：

**调用 CreateActor 后，Actor 初始状态是 SUSPENDED。**

创建 Actor 并不意味着立即启动 Linux 进程。

这使得大量逻辑实例可以在没有对应活跃计算资源的情况下提前创建。

### 8.2 第一阶段：CreateActor

例如通过 CLI 创建一个 Actor。

```bash
kubectl ate create actor my-counter-1 \
  -a ate-demo-counter \
  --template counter
```

内部流程如下。

```mermaid
sequenceDiagram
    participant C as Client
    participant A as ate-api-server
    participant D as PostgreSQL
    participant T as ActorTemplate
    C->>A: CreateActor
    A->>T: 读取模板
    T-->>A: Template + Golden Tag
    A->>A: 校验权限和配置
    A->>A: 初始化 Actor Status
    A->>D: 保存 Actor 元数据
    D-->>A: Success
    A-->>C: SUSPENDED
```

源码中 `CreateActor` 会处理：

- 调用方指定的 Source Tag。
- 模板生成的 Golden Tag。
- ActorTemplate 引用。
- Actor 初始状态。
- 快照引用。

如果没有可用的初始快照，首次激活可以走冷启动路径。

源码：[actor.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/actor.go)

---

## 九、Golden Snapshot 是什么

这是提升初次启动速度的一个核心技术。

### 9.1 传统冷启动

假设我们启动一个 Python Agent。

```mermaid
flowchart TD
    A["准备 OCI RootFS"]
    B["创建 Sandbox"]
    C["启动 Python"]
    D["加载依赖"]
    E["初始化 Agent"]
    F["启动 HTTP Server"]
    G["Ready"]
    A --> B --> C --> D --> E --> F --> G
```

每次创建相同环境的 Agent 都重复执行这些操作，会产生大量重复开销。

### 9.2 使用 Golden Snapshot

我们可以提前启动一次环境，等初始化完成后，将它保存为一个可复用的快照。

```mermaid
flowchart TB
    A["ActorTemplate"]
    B["启动临时 Golden Actor"]
    C["初始化应用"]
    D["等待 Ready"]
    E["Checkpoint"]
    F[("Golden Snapshot")]
    A --> B --> C --> D --> E --> F
    F --> X["Restore Actor A"]
    F --> Y["Restore Actor B"]
    F --> Z["Restore Actor C"]
```

后续创建的多个 Actor，都可以基于同一个初始化完成的环境启动。

在项目源码中，这部分由 `ActorTemplateReconciler` 协调。

它包含类似以下步骤：

1. 检查模板的 Golden Snapshot 配置。
2. 创建用于初始化的 Actor。
3. 调用 `ResumeActor`。
4. 等待环境准备完成。
5. 调用 Suspend。
6. 创建 Snapshot Tag。
7. 将 Golden Tag 写入模板状态。

源码：[template_reconciler.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/template_reconciler.go)

### 9.3 和 OCI Image 有什么区别

| 对比项             | OCI Image        | Golden Memory Snapshot |
| ------------------ | ---------------- | ---------------------- |
| 文件系统           | 支持             | 支持恢复相关文件状态   |
| 已加载 Python 模块 | 不包含进程状态   | 可以保留               |
| 已初始化进程       | 否               | 是                     |
| 内存变量           | 否               | 是                     |
| 应用初始化成本     | 通常需要重新执行 | 可以避免部分初始化     |
| Runtime 版本依赖   | 相对较低         | 较强                   |
| 可移植性           | 较高             | 受运行时和硬件约束     |

例如，一个已经加载了大量 Python 依赖的 Agent，从 Golden Memory Snapshot 恢复时，可以直接恢复相关进程状态。

当然，时钟、随机数、身份、网络连接以及外部服务状态都需要单独处理，不能假设复制内存就能够完整复制外部世界。

---

## 十、ResumeActor：最核心的调度与恢复流程

假设现在一个 HTTP 请求需要访问之前创建的 Actor。

此时 Actor 处于 `SUSPENDED` 状态。

### 10.1 完整请求时序图

```mermaid
sequenceDiagram
    participant C as Client
    participant R as atenet-router
    participant A as ate-api-server
    participant L as atelet
    participant W as ateworker
    C->>R: HTTP Request
    R->>A: ResumeActor
    A->>A: 查询 Actor 状态
    A->>A: 获取 Actor Lease
    A->>A: 选择并分配 Worker
    A->>A: 准备 Volume
    A->>L: Restore Actor
    L->>L: 查找本地快照或下载
    L->>L: 准备 Runtime 和文件系统
    L->>W: RestoreWorkload
    W->>W: 恢复 Sandbox
    W->>W: 等待 Actor Ready
    W-->>L: Restore Success
    L-->>A: Activation Result
    A->>A: 更新 RUNNING
    A-->>R: Worker Assignment
    R->>W: mTLS Tunnel + HTTP
    W-->>R: Response
    R-->>C: Response
```

### 10.2 从 Go 源码看 ResumeActor

源码：[workflow_resume.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go)

按照当前源码中的主要函数调用关系，可以简化为以下伪代码。

```go
func ResumeActor(ctx context.Context, ref ActorRef) error {
    actor := store.GetActor(ref)

    if actor.State == RUNNING {
        return nil
    }

    lease := acquireActorLease(ctx, ref)
    defer lease.Release()

    actor, template := loadActorForResume(ref)

    if actor.State == RUNNING {
        return nil
    }

    volumes := ensureVolumesCreated(actor, template)

    worker := ensureWorkerAssigned(actor, template)

    ensureVolumesAttached(actor, volumes, worker)

    ensureAteletRestored(actor, template, worker)

    finalizeRunning(actor)

    return nil
}
```

以上为便于理解而简化的逻辑，实际源码还包含错误处理、状态校验、重试、版本判断和监控等逻辑。

调用链如下。

```mermaid
flowchart TD
    A["ResumeActor"]
    B["GetActor"]
    C{"已经 Running?"}
    D["返回现有 Assignment"]
    E["acquireActorLease"]
    F["loadActorForResume"]
    G["ensureVolumesCreated"]
    H["ensureWorkerAssigned"]
    I["ensureVolumesAttached"]
    J["ensureAteletRestored"]
    K["finalizeRunning"]
    A --> B --> C
    C -->|是| D
    C -->|否| E --> F
    F --> G --> H --> I --> J --> K
    K --> D
```

里面有几个值得单独分析的设计。

#### 设计一：Running Fast Path

如果 Actor 已经运行，可以直接返回现有的 Worker Assignment。

不需要每次请求都进入完整的调度流程。

#### 设计二：Actor Lease

假设同一个 Actor 在挂起状态下，同时收到了 100 个 HTTP 请求。

如果没有并发控制，可能发生：

- 多个请求同时恢复同一个 Actor。
- 重复分配 Worker。
- 同一个快照启动多个非预期实例。
- Actor 状态更新冲突。

因此控制面会获取 Actor Lease，并在获取后再次检查状态。

```mermaid
sequenceDiagram
    participant R1 as Request 1
    participant R2 as Request 2
    participant DB as Actor Lease
    participant W as Worker
    R1->>DB: Acquire Lease
    DB-->>R1: Success
    R2->>DB: Acquire Lease
    Note over R2,DB: 等待或重试
    R1->>W: Restore
    W-->>R1: Ready
    R1->>DB: RUNNING + Release
    R2->>DB: Recheck State
    DB-->>R2: Already Running
```

同时，网络 Router 内部也有相同 Actor 的并发恢复请求合并机制。

这形成了两个层次的并发控制。

- Router 层减少重复请求。
- Control Plane 层保证生命周期操作的一致性。

#### 设计三：执行实例身份校验

源码在恢复过程中还会传递：

- `workerEpoch`
- `activationUID`

它们用于识别 Worker 的运行代次和具体的一次 Actor 激活。

对于分布式系统而言，这类机制非常重要，可以帮助控制面区分新的执行实例和过期的执行结果。

---

## 十一、Actor Scheduler 是如何调度的

Substrate 调度器需要考虑比普通无状态任务更多的因素。

### 11.1 调度约束

在 `workflow_resume.go` 的 `schedulingConstraints()` 中，可以看到以下关键约束。

| 字段                 | 含义                     |
| -------------------- | ------------------------ |
| SandboxClass         | 需要的沙箱类型           |
| SnapshotRuntime      | 快照依赖的运行时版本     |
| MinFidelity          | 最低允许恢复的状态层级   |
| RequiredCapabilities | 所需硬件或运行时能力     |
| ActorSelector        | Actor 指定的 Worker 条件 |
| TemplateSelector     | 模板指定的 Worker 条件   |
| PreferredNode        | 优先选择的节点           |
| Limits               | CPU、内存等资源要求      |

由此可以看出，它的调度器具备 Snapshot 感知能力。

### 11.2 为什么需要 PreferredNode

假设 Actor A 在 Node 1 上执行过一次 Suspend。

```mermaid
flowchart TB
    A["Actor A Resume"]
    subgraph N1["Node 1"]
        C1["Local Snapshot A"]
        W1["Available Worker"]
        C1 --> W1
    end
    subgraph N2["Node 2"]
        W2["Available Worker"]
    end
    S[("Object Storage")]
    A -->|优先本地恢复| W1
    A -.->|远程恢复| W2
    S -->|下载快照| W2
```

如果 Node 1 上仍然有快照缓存，就可以减少对象存储下载开销。

假设快照大小为 1 GiB。

| 有效读取带宽 | 读取完整快照的理论耗时 |
| ------------ | ---------------------: |
| 100 MiB/s    |                 10.24s |
| 500 MiB/s    |                  2.05s |
| 1 GiB/s      |                     1s |
| 5 GiB/s      |                  200ms |

因此，要实现数百毫秒的恢复，存储局部性非常重要。

如果最新快照尚未上传完成，那么节点局部性甚至可能成为恢复的必要约束。

### 11.3 为什么 Runtime 版本也会影响调度

假设一个 Actor 是使用 gVisor Runtime V1 进行 Checkpoint 的。

现在集群有两个 Worker。

| Worker   | Runtime  | 状态 |
| -------- | -------- | ---- |
| Worker A | runsc V1 | 满载 |
| Worker B | runsc V2 | 空闲 |

Worker B 是否可以直接恢复这个 Actor 的全部内存状态？

未必可以。

不同运行时版本的内部状态序列化格式可能不兼容。

因此项目通过 Runtime Requirement 和 Snapshot Fidelity 来处理这样的情况。

```mermaid
flowchart TD
    A["Resume Snapshot"]
    B{"存在兼容 Runtime 的 Worker?"}
    C["MEMORY Restore"]
    D{"允许降低恢复层级?"}
    E["ROOTFS Restore"]
    F["重新启动进程"]
    G["等待兼容资源或返回错误"]
    A --> B
    B -->|是| C
    B -->|否| D
    D -->|是| E --> F
    D -->|否| G
```

这个设计对 Agentic RL 尤其重要，因为降低恢复层级可能造成进程内变量、Shell Session、尚未保存的上下文丢失。

如果训练任务要求严格复现某个中间状态，就需要关注实际恢复层级，不能只检查 Resume API 是否成功。

---

## 十二、Checkpoint 和 Restore 的底层实现

Agent Substrate 提供了三种不同的 Snapshot Fidelity。

### 12.1 三层状态模型

```mermaid
flowchart TB
    subgraph MEMORY["MEMORY"]
        Process["进程树"]
        RAM["内存与运行时状态"]
        subgraph ROOTFS["ROOTFS"]
            Overlay["RootFS Writable Layer"]
            subgraph VOLUMES["VOLUMES"]
                Data["DurableDir 数据"]
            end
        end
    end
```

| Snapshot 类型 | DurableDir | RootFS 写入 | 进程与内存 |
| ------------- | ---------: | ----------: | ---------: |
| VOLUMES       |          ✓ |           — |          — |
| ROOTFS        |          ✓ |           ✓ |          — |
| MEMORY        |          ✓ |           ✓ |          ✓ |

默认优先使用 MEMORY。

### 12.2 用一个实际程序理解三种快照

假设一个 Python 程序每次收到请求，就更新三个计数器。

```python
memory_counter = 0

def handle_request():
    global memory_counter

    memory_counter += 1

    update_counter("/rootfs-counter.txt")

    update_counter("/home/counter/a.txt")
```

三个计数器分别保存在：

| 位置                  | 数据类型          |
| --------------------- | ----------------- |
| `memory_counter`      | 进程内存          |
| `/rootfs-counter.txt` | 容器 RootFS       |
| `/home/counter/a.txt` | DurableDir Volume |

假设挂起前，三个计数器的值都是 10。

恢复后再次访问的预期结果如下。

| 恢复模式 | Memory | RootFS | Volume |
| -------- | -----: | -----: | -----: |
| MEMORY   |     11 |     11 |     11 |
| ROOTFS   |      1 |     11 |     11 |
| VOLUMES  |      1 |      1 |     11 |

这正是项目官方 [Counter Demo](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/demos/counter) 所验证的行为。

### 12.3 如何选择快照类型

| 使用场景                   | 建议模式                   |
| -------------------------- | -------------------------- |
| 保存用户生成的文件         | VOLUMES                    |
| 保存修改后的代码仓库       | ROOTFS 或 VOLUMES          |
| 保存已安装的软件环境       | ROOTFS                     |
| 保存正在运行的 Python REPL | MEMORY                     |
| 保存 Shell 内存状态        | MEMORY                     |
| 保存 Agent 中间执行状态    | MEMORY                     |
| 需要跨运行时版本升级       | 优先考虑文件级状态         |
| 长期归档                   | 根据恢复要求选择文件级状态 |

这里还能得到一个重要结论。

**Checkpoint 并不一定需要保存整个 Sandbox 的内存。**

对于大量 Coding Agent，真正需要持久化的数据可能只有工作目录中的代码、Git 状态和少量应用数据。

---

## 十三、gVisor 后端是如何实现的

### 13.1 gVisor Worker 架构

```mermaid
flowchart TB
    subgraph Host["Linux Host"]
        Kernel["Host Linux Kernel"]
        subgraph Pod["Worker Pod"]
            Worker["ateworker-gvisor"]
            Runsc["runsc"]
            subgraph Sandbox["gVisor Sandbox"]
                Sentry["Sentry / User-space Kernel"]
                App["Agent Process"]
                FS["Sandbox Filesystem"]
                App -->|Syscall| Sentry
                Sentry --> FS
            end
            Worker --> Runsc
            Runsc --> Sentry
        end
        Sentry --> Kernel
    end
```

gVisor 的核心能力是通过用户态内核 Sentry 实现大量 Linux 系统调用语义。

许多应用进程所依赖的状态由 gVisor 自身管理。

例如：

- 任务和线程。
- 虚拟地址空间。
- 内存映射。
- 文件描述符。
- 定时器。
- 部分网络协议栈状态。
- 文件系统对象。

这使得 gVisor 可以实现自己的 Checkpoint/Restore 机制。

### 13.2 Agent Substrate 如何调用 runsc

关键源码：

- [ateworker-gvisor/main.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go)
- [ateworker-gvisor/runsc.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go)

通过源码可以确认，Worker 确实会构造并调用 `runsc` 的命令。

其中包含：

```go
rcmd.cmdCreate(...)
rcmd.cmdStart(...)
rcmd.cmdCheckpoint(...)
rcmd.cmdFsCheckpoint(...)
rcmd.cmdRestore(...)
rcmd.cmdKill(...)
```

对应的操作可以概念化为：

```bash
runsc create ...
runsc start ...
runsc checkpoint ...
runsc fscheckpoint ...
runsc restore ...
```

这里省略具体参数，实际执行时还需要由项目准备 OCI Bundle、路径、日志管道、资源参数和运行时配置。

### 13.3 gVisor Checkpoint 流程

```mermaid
sequenceDiagram
    participant A as ate-api-server
    participant L as atelet
    participant W as ateworker-gvisor
    participant R as runsc
    participant S as Local Storage
    A->>L: Suspend Actor
    L->>W: CheckpointWorkload
    alt MEMORY
        W->>R: cmdCheckpoint
        R->>R: 冻结并序列化运行状态
        R->>S: Process + Memory + FS
    else ROOTFS / VOLUMES
        W->>R: cmdFsCheckpoint
        R->>S: Filesystem Bundles
    end
    R-->>W: Checkpoint Success
    W->>W: 清理运行实例
    W-->>L: Checkpoint Result
    L-->>A: Suspend Result
```

对于文件系统状态，项目将 DurableDir 和容器 RootFS 的状态分离管理。

对于 MEMORY，使用 gVisor 原生 Checkpoint 能力保存完整进程状态。

对于 ROOTFS 和 VOLUMES，可以使用 `runsc fscheckpoint` 保存对应文件系统状态，恢复时重新启动进程。

### 13.4 为什么不用 CRIU

传统 Linux 容器通常可以研究 CRIU 来实现 Checkpoint/Restore。

而这里采用 gVisor 自身的 Checkpoint 机制。

两者存在明显区别。

| 维度           | CRIU                | gVisor Checkpoint        |
| -------------- | ------------------- | ------------------------ |
| 状态管理者     | Host Linux Kernel   | gVisor Sentry            |
| 主要对象       | Linux 进程          | gVisor Sandbox           |
| 恢复方式       | 重建 Linux 进程资源 | 重建用户态内核及应用状态 |
| 系统调用兼容性 | 原生 Linux          | 取决于 gVisor 实现       |
| 运行时依赖     | Linux Kernel 特性   | runsc 版本和能力         |

Agent Substrate 利用了运行时自身对 Sandbox 状态的管理能力。

---

## 十四、MicroVM 后端是如何实现的

项目另一个核心执行后端是：

**Kata Containers Guest + Cloud Hypervisor。**

这里需要区分 Cloud Hypervisor 和 Firecracker。

它们属于类似的虚拟化技术方向，但当前仓库实现的 MicroVM 后端使用的是 Cloud Hypervisor。

### 14.1 MicroVM 整体架构

```mermaid
flowchart TB
    subgraph Host["Linux Host"]
        Let["atelet"]
        subgraph WorkerPod["Worker Pod"]
            Worker["ateworker-microvm"]
            CH["Cloud Hypervisor"]
            Virtiofs["virtiofsd"]
            subgraph VM["MicroVM"]
                GuestKernel["Guest Linux Kernel"]
                Kata["Kata Guest Agent"]
                App["Agent Container"]
                VFS["Guest VFS"]
                App --> GuestKernel
                App --> VFS
                Kata --> App
            end
            Worker --> CH
            CH --> VM
            VFS -->|virtio-fs| Virtiofs
        end
        KVM["KVM"]
        Overlay["Host OverlayFS"]
        Disk["Host Filesystem"]
        Let --> Worker
        CH --> KVM
        Virtiofs --> Overlay
        Overlay --> Disk
    end
```

涉及的关键技术包括：

- Linux KVM。
- Cloud Hypervisor。
- Kata Guest。
- virtio-fs。
- OverlayFS。
- VM Snapshot。
- userfaultfd。

### 14.2 为什么使用 virtio-fs

假设我们有一个运行在 MicroVM 中的 Coding Agent。

它需要修改：

```text
/workspace/project/main.go
/workspace/project/go.mod
/tmp/test-result.log
```

如果所有文件都保存在 Guest 内部的内存文件系统中，文件内容可能直接增加 Guest RAM 和 Snapshot 大小。

Agent Substrate 的 MicroVM 实现将容器 RootFS 的可写层放在 Host 侧，并通过 virtio-fs 提供给 Guest。

```mermaid
flowchart TB
    subgraph Guest["Guest VM"]
        App["Agent Process"]
        VFS["Guest VFS"]
        Driver["virtio-fs Driver"]
        App --> VFS --> Driver
    end
    subgraph Host["Host"]
        Daemon["virtiofsd"]
        Merged["OverlayFS Merged"]
        Lower["OCI Image LowerDir"]
        Upper["Actor Writable UpperDir"]
        Durable["DurableDir"]
        Daemon --> Merged
        Daemon --> Durable
        Merged --> Lower
        Merged --> Upper
    end
    Driver -->|Virtqueue| Daemon
```

这样设计有几个好处：

- OCI Image 可以作为只读基础层。
- Actor 的修改保存在独立可写层。
- 文件缓存可以利用 Host Page Cache。
- 文件状态可以独立于 VM 内存保存。
- ROOTFS 恢复时可以重新启动 Guest 和应用。
- 多个 DurableDir 可以共享一个 virtio-fs 设备。

这也是为什么从 Sandbox 基础设施的角度，理解 OverlayFS、virtio-fs 和 Page Cache 非常重要。

### 14.3 MicroVM 的 Checkpoint

MicroVM 模式需要处理多个不同层面的状态。

```mermaid
flowchart TB
    VM["Running MicroVM"]
    VM --> Mem["Guest RAM"]
    VM --> CPU["vCPU State"]
    VM --> Dev["Virtual Device State"]
    VM --> Root["Host RootFS UpperDir"]
    VM --> Vol["DurableDir"]
    Mem --> Snap["VM Snapshot"]
    CPU --> Snap
    Dev --> Snap
    Root --> Files["RootFS Archive"]
    Vol --> Volume["Volume Archive"]
    Snap --> Storage[("Snapshot Storage")]
    Files --> Storage
    Volume --> Storage
```

Cloud Hypervisor 负责 VM 执行状态的 Snapshot。

Host 侧文件系统状态可以独立打包保存。

关键源码：

- [microvm/checkpoint.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-microvm/checkpoint.go)
- [microvm/restore.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-microvm/restore.go)
- [microvm/run.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-microvm/run.go)

---

## 十五、为什么 MicroVM 能快速恢复：userfaultfd

### 15.1 直接恢复所有内存的问题

假设一个 MicroVM 分配了 4 GiB 内存，需要恢复其中 3 GiB 有效内存。

如果有效读取带宽为 1 GiB/s，单纯读取就需要约 3 秒。

```mermaid
flowchart TD
    A["VM Snapshot"]
    B["读取全部有效内存"]
    C["填充 Guest RAM"]
    D["恢复 vCPU 与设备"]
    E["启动 Guest"]
    A --> B --> C --> D --> E
```

但实际应用在恢复后的第一秒，可能只需要访问其中几十 MiB 的数据。

所以可以考虑 Demand Paging。

### 15.2 按需恢复

```mermaid
sequenceDiagram
    participant V as Guest vCPU
    participant K as KVM / Linux
    participant U as userfaultfd Handler
    participant S as Snapshot File
    V->>K: 访问尚未填充的内存页
    K->>U: Page Fault Event
    U->>S: 读取对应 Snapshot Page
    S-->>U: Page Data
    U->>K: UFFDIO_COPY
    K-->>V: 恢复执行
    V->>K: 再次访问同一内存页
    K-->>V: 直接访问
```

基本思想是：

1. 创建对应的 Guest Memory 地址空间。
2. 注册需要按需填充的内存区域。
3. 启动 Guest。
4. 当访问尚未恢复的内存页时触发缺页处理。
5. 从 Snapshot 中读取相应页面。
6. 将页面填充到目标内存。
7. 继续执行。

这个机制可以降低恢复启动阶段的内存读取量。

注意，这里的示意图描述内存按需加载机制。它不意味着项目对每一次缺页都直接从 S3 实时读取单个页面，Snapshot 的节点本地准备和 Guest RAM 的按需恢复属于不同阶段。

### 15.3 项目源码中的实际选择

在 [microvm/restore.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-microvm/restore.go) 中存在 `restoreMemMode()`。

其核心判断可以简化为：

```go
func restoreMemMode(info VMMInfo) string {
    if !info.PrefaultsUnconditionally() {
        return MemRestoreOnDemand
    }

    return MemRestoreEager
}
```

两种模式：

| 模式     | 行为                     |
| -------- | ------------------------ |
| OnDemand | Guest 访问时按需加载内存 |
| Eager    | 提前加载有效内存区域     |

源码注释还给出了 Counter Demo 的一个观察结果，在特定环境下，按需恢复的内存占用约为 16 MiB，而对照情况约为 158 MiB。

这个数字属于源码中记录的特定案例，不能直接外推到所有 Agent。

项目还针对部分会主动预触发大量内存页的 VMM 采用 Eager 恢复，以避免按需恢复引发集中缺页，影响 Guest 启动及探测。

这说明在实际工程中，Lazy Restore 并不总是最优选择。

---

## 十六、SuspendActor 与快照存储架构

### 16.1 挂起的过程

当 Actor 完成了一阶段任务，上层系统可以调用：

```bash
kubectl ate suspend actor my-counter-1 \
  -a ate-demo-counter
```

底层流程如下。

```mermaid
sequenceDiagram
    participant H as Harness
    participant A as ate-api-server
    participant L as atelet
    participant W as ateworker
    participant S as Object Storage
    H->>A: SuspendActor
    A->>A: SUSPENDING
    A->>L: Checkpoint
    L->>W: CheckpointWorkload
    W->>W: 保存 Sandbox 状态
    W-->>L: Local Snapshot
    L->>L: 保留节点缓存
    L->>W: 释放执行资源
    alt Asynchronous
        L-->>A: Local Checkpoint Ready
        A-->>H: SUSPENDED
        L->>S: Background Upload
    else Synchronous
        L->>S: Upload Snapshot
        S-->>L: Durable
        L-->>A: Completed
        A-->>H: SUSPENDED
    end
```

这里需要特别注意：

**Actor 的自动唤醒由网络请求支持，但何时挂起通常需要上层 Harness 或管理程序决定，并显式调用 SuspendActor。**

例如 Claude Code Multiplex Demo 就由 Dashboard 在任务结束时触发挂起。

不能简单理解成部署 Substrate 后，它就会自动识别所有 Agent 的空闲时间并安全挂起。

### 16.2 两级 Snapshot Storage

```mermaid
flowchart TB
    subgraph N1["Node 1"]
        W1["Worker"]
        L1["atelet"]
        C1[("Local Snapshot Cache")]
        P1["Object Store Plugin"]
        W1 --> L1
        L1 --> C1
        L1 --> P1
    end
    subgraph N2["Node 2"]
        W2["Worker"]
        L2["atelet"]
        C2[("Local Snapshot Cache")]
        P2["Object Store Plugin"]
        W2 --> L2
        L2 --> C2
        L2 --> P2
    end
    Remote[("S3 / GCS")]
    P1 <-->|Upload / Download| Remote
    P2 <-->|Upload / Download| Remote
```

系统使用两级存储：

| 存储位置              | 主要用途                     |
| --------------------- | ---------------------------- |
| Node Local Storage    | 快速恢复、降低远程存储访问   |
| Remote Object Storage | 持久化、跨节点恢复、故障恢复 |

本地快照具有保留期限，可以通过 `--snapshot-detach-delay` 等配置控制。

### 16.3 同步和异步持久化

项目提供两种持久化模式。

| 对比项       | Asynchronous         | Synchronous            |
| ------------ | -------------------- | ---------------------- |
| 默认模式     | 是                   | 否                     |
| API 返回条件 | 本地 Checkpoint 完成 | 远程持久化完成         |
| 挂起延迟     | 相对较低             | 相对较高               |
| 节点故障风险 | 最新状态可能丢失     | 已完成的远程快照可恢复 |
| 适用场景     | 高频、可重试的任务   | 关键训练状态、重要任务 |

同步挂起命令：

```bash
kubectl ate suspend actor my-counter-1 \
  -a ate-demo-counter \
  --mode=sync
```

对于 Agentic RL，我建议根据数据价值选择。

- 普通可重新采样的 Rollout，可以评估异步模式。
- 准备用于多个分支的关键 Checkpoint，应优先同步持久化。
- 需要长期保存的实验基线，应进一步创建 Snapshot Tag。

### 16.4 为什么使用 Object Store Plugin

项目没有让所有组件直接持有 S3 或 GCS 的访问凭证。

它抽象了 `objectstore.v1` gRPC 接口，并通过 Sidecar 和 Unix Socket 进行通信。

```mermaid
flowchart TB
    subgraph CP["Control Plane Pod"]
        API["ate-api-server"]
        Control["ControlProvider"]
        API -->|Unix Socket| Control
    end
    subgraph NP["Node Supervisor Pod"]
        Let["atelet"]
        Node["NodeProvider"]
        Asset["AssetProvider"]
        Let -->|Unix Socket| Node
        Let -->|Unix Socket| Asset
    end
    Storage[("S3 / GCS")]
    Control -->|Copy / Delete| Storage
    Node -->|Upload / Download| Storage
    Asset -->|Fetch Runtime Assets| Storage
```

这样做的工程价值包括：

- 存储后端可以独立扩展。
- 控制存储凭证的暴露范围。
- 统一快照操作接口。
- 将存储逻辑和生命周期逻辑解耦。
- 对 Runtime Asset 做哈希校验。

对于自研 Sandbox 平台，如果未来希望同时支持 OSS、S3、GCS，这是一种值得参考的设计。

---

## 十七、Snapshot Tag、Revert 和分支恢复

### 17.1 什么是 Snapshot Tag

普通 Actor 的 Snapshot 会随着下一次 Suspend 更新。

但有时候我们希望固定一个历史状态，并长期保留。

例如：

```text
Actor A
  Snapshot V1
  Snapshot V2
  Snapshot V3
```

希望将 V2 保存为实验基线。

可以使用 Tag。

```mermaid
flowchart TB
    A["Actor A"]
    S1["Snapshot V1"]
    S2["Snapshot V2"]
    S3["Snapshot V3"]
    T["Tag: baseline-v2"]
    B["Actor B"]
    C["Actor C"]
    D["Actor D"]
    A --> S1 --> S2 --> S3
    S2 --> T
    T --> B
    T --> C
    T --> D
```

在当前架构中，Tag 是不可变的快照别名和保留机制，它在创建时持有自己的外部快照副本。

因此即使原始 Actor 被删除，Tag 仍然可以存在。

项目还提供跨 Atespace 发布和复用 Tag 的机制。

需要留意当前源码中的限制，例如基于 Tag 的克隆不支持带有 external volumes 的 ActorTemplate。

### 17.2 RevertActor

如果一个 Actor 执行过程中发生异常，可以调用 `RevertActor` 回到已完成的持久化快照。

```mermaid
flowchart TD
    A["Durable Snapshot V1"]
    B["Resume"]
    C["修改工作环境"]
    D["异常退出 / 状态损坏"]
    E["RevertActor"]
    F["丢弃未持久化变更"]
    G["SUSPENDED"]
    H["从 V1 恢复"]
    A --> B --> C --> D --> E --> F --> G --> H
```

它类似于将执行环境回退到最后一个可用的持久化恢复点。

如果希望任意选择多个历史版本，则应显式保留不同的 Tag。

### 17.3 对 Agentic RL 的意义

假设一个 Agent 已经执行了五个步骤。

```mermaid
flowchart TD
    A["Task"]
    B["Step 1 / 阅读代码"]
    C["Step 2 / 分析问题"]
    D["Step 3 / 定位文件"]
    E["Step 4 / 构建环境"]
    F["Step 5 / 复现错误"]
    S[("Checkpoint + Tag")]
    A --> B --> C --> D --> E --> F --> S
    S --> R1["Rollout 1 / Prompt A"]
    S --> R2["Rollout 2 / Prompt B"]
    S --> R3["Rollout 3 / Model B"]
    R1 --> V1["Reward 1"]
    R2 --> V2["Reward 2"]
    R3 --> V3["Reward 3"]
```

这样多个 Rollout 可以共享前五步产生的执行环境。

可能带来的收益包括：

- 减少重复依赖安装。
- 减少重复环境初始化。
- 减少重复执行测试。
- 支持中间状态探索。
- 支持失败轨迹修正。
- 支持不同模型从相同环境状态继续执行。

不过这里存在一个非常重要的边界。

Sandbox Snapshot 主要保存执行环境状态。

如果 Agent Harness 和模型推理服务运行在 Sandbox 外部，那么还需要独立保存：

- Conversation History。
- Tool Call History。
- Prompt。
- Sampling Parameters。
- 模型版本。
- Token 和 Logprob。
- Reward 上下文。
- 外部服务状态。

只有将这些信息与 Sandbox Snapshot 对齐，才能形成完整的 Rollout Checkpoint。

---

## 十八、网络架构：为什么一个已经挂起的 Agent 还能收到请求

这是 Agent Substrate 另一个非常有意思的设计。

如果一个 Actor 已经挂起：

- 它没有正在运行的应用进程。
- 它可能没有当前 Worker Assignment。
- 原来的 Worker 已经运行其他 Actor。
- 原来的网络地址可能已经失效。

那么如何访问这个 Actor？

答案是通过 Actor-aware Networking。

### 18.1 Ingress 整体架构

```mermaid
flowchart TB
    Client["Client / Agent Harness"]
    subgraph Router["atenet-router"]
        Envoy["Envoy"]
        Proc["ext_proc"]
        Resolver["Actor Resumer"]
        Envoy --> Proc
        Proc --> Resolver
    end
    API["ate-api-server"]
    subgraph Pod["Worker Pod"]
        Tunnel["atunnel"]
        Veth["Private veth"]
        Actor["Actor HTTP Server"]
        Tunnel --> Veth --> Actor
    end
    Client --> Envoy
    Resolver -->|ResumeActor| API
    API -->|Worker Assignment| Resolver
    Envoy -->|mTLS CONNECT| Tunnel
```

请求通过一个特殊的 HTTP Header 指定目标 Actor。

```http
POST /execute HTTP/1.1
Host: agent.internal
ate-target-actor: training/swe-agent-001
Content-Type: application/json
```

这里的目标格式是：

```text
<atespace>/<actor>
```

而 `Host` 仍然保留应用层原本的含义。

### 18.2 Envoy ext_proc 的作用

Envoy 提供 External Processing Filter，可以把请求处理过程中的部分决策交给外部服务。

在这个场景中：

1. Envoy 接收请求。
2. ext_proc 解析目标 Actor。
3. 调用 `ResumeActor`。
4. 获取目标 Worker Assignment。
5. 建立到相应 Worker 的认证隧道。
6. 转发原始请求。

默认架构下，Router 使用 mTLS CONNECT 连接 Worker 的 `atunnel`，监听端口为 8443。

`atunnel` 再通过 Actor 的私有网络接口将请求转交给工作负载。

这意味着客户端只需要知道 Actor 的逻辑标识，无须维护动态 Pod IP。

### 18.3 Request Parking

假设 WorkerPool 已经满了，但又来了一个新的 Actor 请求。

最简单的方式是直接返回 HTTP 503。

Agent Substrate 提供了 Request Parking 机制。

```mermaid
flowchart TD
    A["HTTP Request"]
    B["ResumeActor"]
    C{"Worker 可用?"}
    D["Restore and Forward"]
    E{"Parking 有剩余容量?"}
    F["暂时持有请求"]
    G{"超过等待预算?"}
    H["503 Service Unavailable"]
    I["Backoff + Retry"]
    A --> B --> C
    C -->|是| D
    C -->|否| E
    E -->|否| H
    E -->|是| F --> G
    G -->|是| H
    G -->|否| I --> B
```

当前官方文档中的默认配置包括：

| 参数                      | 默认值 |
| ------------------------- | -----: |
| `--parked-request-budget` |     5s |
| `--parked-request-max`    |   1024 |

它可以缓冲短时间的 WorkerPool 饱和，同时限制等待请求消耗的资源。

相关源码和文档：

- [Request Parking](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/concepts/request-parking.md)
- [resumer.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atenet/internal/router/ingress/resumer.go)

### 18.4 和 Kubernetes Service 的区别

| 维度                  | Kubernetes Service    | Substrate Router    |
| --------------------- | --------------------- | ------------------- |
| 路由目标              | Ready Endpoint        | 特定 Actor          |
| 实例是否可以不存在    | 通常需要可用 Endpoint | 可以先唤醒          |
| 是否感知进程状态      | 有限                  | 感知 Actor 生命周期 |
| 是否负责恢复快照      | 否                    | 可触发              |
| 是否按 Actor 身份路由 | 默认不支持            | 支持                |

它有点类似带有状态恢复能力的 Serverless Gateway。

需要注意的是，当前任意端口的 Ingress 支持也有协议边界，官方文档明确了 HTTP(S) 隧道路径，不能将其直接视为通用透明 TCP 代理。

---

## 十九、安全架构：Zero Trust

Agent Substrate 将 Actor 视为不可信的工作负载。

这非常符合 Coding Agent 和 Agentic RL 的特点。

因为 Agent 可能运行来自：

- 用户输入的代码。
- 开源仓库。
- 自动生成的 Shell 命令。
- 测试程序。
- 第三方依赖。
- 模型生成的程序。

### 19.1 多层隔离体系

```mermaid
flowchart TB
    A["Untrusted Agent Code"]
    B["gVisor / MicroVM"]
    C["Private Actor Network"]
    D["Worker Pod Isolation"]
    E["Kubernetes NetworkPolicy"]
    F["Egress Policy"]
    G["External Services"]
    A --> B --> C --> D --> E --> F --> G
    I["SPIFFE Identity"] --> F
    P["Authorization Policy"] --> F
    S["Credential Provider"] --> F
```

主要安全机制包括：

| 技术           | 作用                    |
| -------------- | ----------------------- |
| gVisor         | 用户态内核隔离          |
| MicroVM        | 硬件虚拟化隔离          |
| NetworkPolicy  | Kubernetes 网络访问控制 |
| SPIFFE         | 工作负载身份            |
| mTLS           | 组件之间的双向身份认证  |
| OIDC           | 调用者认证              |
| OpenFGA        | 资源级访问授权          |
| Egress Gateway | 出网策略和凭证管理      |
| JWT            | Actor 对外身份声明      |

参考：[Security Guide](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/security/security.md)

### 19.2 为什么不能直接把 API Key 放入 Sandbox

假设一个 Coding Agent 需要访问外部 LLM API。

传统方式可能是在容器中注入环境变量：

```bash
OPENAI_API_KEY=...
```

问题是 Agent 执行的任意代码都可能读取这个环境变量。

即使运行时已经实现主机隔离，Actor 内部的应用仍然可能接触到自身拥有的凭证。

Substrate 提供了一种通过 Egress Gateway 注入凭证的模式。

```mermaid
sequenceDiagram
    participant A as Actor
    participant T as atunnel
    participant E as Egress Gateway
    participant P as Credential Provider
    participant L as External API
    A->>T: API Request
    T->>E: Authenticated Request
    E->>E: 检查 Actor 身份和目标策略
    E->>P: 获取授权凭证
    P-->>E: Credential
    E->>L: 注入凭证后发送请求
    L-->>E: API Response
    E-->>T: Response
    T-->>A: Response
```

Actor 可以获得调用外部服务的能力，同时避免直接持有真实长期凭证。

对于 HTTPS 请求的 Header 注入，还需要配置相应的 TLS 拦截和信任链。

这类机制仍然需要配合严格的目标地址、请求范围、额度和审计策略，避免授权能力被滥用。

相关文档：

- [Egress Traffic](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/guides/egress-traffic.md)
- [Egress Credential Injection](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/guides/egress-credential-injection.md)
- [Egress Trust Bundle](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/guides/egress-trust-bundle.md)

---

## 二十、和 OpenSandbox、Kubernetes Agent Sandbox 的区别

下面是基于各项目主要设计方向的架构对比，没有逐个核验另外两个项目当前版本的全部新增功能。

| 维度 | OpenSandbox | Kubernetes Agent Sandbox | Agent Substrate |
| --- | --- | --- | --- |
| 主要定位 | 通用 Sandbox 平台 | Kubernetes 原生 Sandbox 管理 | 大规模有状态 Actor 运行时 |
| 核心抽象 | Sandbox | Sandbox CRD | Actor / Worker |
| 基础设施 | Docker、Kubernetes 等 | Kubernetes | Kubernetes |
| 管理方式 | Server API / SDK | Kubernetes Controller | 独立控制面 + Kubernetes |
| 快速启动方向 | 环境和实例预热 | Warm Pool | Golden Snapshot + WorkerPool |
| 生命周期重点 | 创建、执行和管理环境 | 声明式沙箱生命周期 | Suspend、Resume、Revert |
| 调度粒度 | Sandbox 实例 | Kubernetes 资源 | Actor 到 Worker |
| 状态恢复 | 依赖具体能力和后端 | 依赖具体实现 | 核心架构能力 |
| 网络关注点 | Sandbox 访问 | Kubernetes 网络体系 | Actor-aware Routing |
| 主要学习价值 | SDK 与平台接口 | CRD 和 Controller | 调度、快照、资源复用 |

### 20.1 三种设计的关注点

```mermaid
flowchart TB
    subgraph OS["OpenSandbox"]
        A1["SDK / API"]
        A2["Sandbox Management"]
        A3["Docker / Kubernetes"]
        A1 --> A2 --> A3
    end
    subgraph KS["Kubernetes Agent Sandbox"]
        B1["Sandbox CRD"]
        B2["Controller"]
        B3["Pod / Warm Pool"]
        B1 --> B2 --> B3
    end
    subgraph AS["Agent Substrate"]
        C1["Actor API"]
        C2["Actor Scheduler"]
        C3["WorkerPool"]
        C4["Checkpoint / Restore"]
        C1 --> C2 --> C3
        C2 <--> C4
    end
```

- **OpenSandbox**：学习对上层 Agent Harness 提供怎样的 Sandbox API。
- **Kubernetes Agent Sandbox**：学习如何用 Kubernetes 原生机制管理 Sandbox。
- **Agent Substrate**：学习如何在有限计算资源上高效运行大量有状态的 Sandbox。

这三种设计思路可以组合到同一个自研系统中。

---

## 二十一、如何用快照为 Agentic RL 创建轨迹分支

设想一个 Agentic RL 平台需要支持以下操作。

> 支持在 Rollout 的不同阶段进行 Checkpoint，Restore 之后调整 Prompt，继续执行并采集不同轨迹，最终用于 RL 训练。

Agent Substrate 在执行环境层面与这个目标有很高的契合度。

### 21.1 推荐的整体架构

```mermaid
flowchart TB
    subgraph Training["训练系统"]
        Trainer["AReaL / Trainer"]
        Model["SGLang"]
        Reward["Reward / Verifier"]
    end
    subgraph Rollout["Rollout Platform"]
        Manager["Rollout Manager"]
        Harness["Agent Harness"]
        Trace["Trajectory Collector"]
        Branch["Checkpoint Manager"]
    end
    subgraph Sandbox["Sandbox Infrastructure"]
        SDK["Sandbox SDK"]
        API["Substrate API"]
        Scheduler["Actor Scheduler"]
        Workers["WorkerPool"]
        Runtime["gVisor / MicroVM"]
    end
    subgraph Storage["State Storage"]
        DB[("Trajectory DB")]
        Snapshot[("Snapshot Storage")]
        Dataset[("Task Dataset")]
    end
    Trainer --> Manager
    Manager --> Harness
    Harness <--> Model
    Harness --> SDK
    Harness --> Trace
    Manager --> Branch
    SDK --> API --> Scheduler --> Workers --> Runtime
    Branch --> API
    Branch --> Snapshot
    Runtime --> Snapshot
    Trace --> DB
    Dataset --> Manager
    DB --> Reward
    Reward --> Trainer
```

在这个架构中，Substrate 作为底层执行环境，可以提供：

- Actor 创建。
- 工作环境初始化。
- Worker 分配。
- 命令执行服务的承载。
- Snapshot。
- Restore。
- Clone。
- Revert。
- 网络与凭证隔离。

上层仍需提供面向 Agentic RL 的 SDK、任务管理和轨迹治理能力。

### 21.2 设计统一的 Sandbox SDK

建议在上面再封装一层业务接口。

例如以下为自研 SDK 的接口设计示意，并非 Substrate 原生 API。

```python
sandbox = await Sandbox.create(
    template="swe-python",
    task_id="django-001",
)

result = await sandbox.exec(
    "pytest tests/test_example.py"
)

checkpoint = await sandbox.checkpoint(
    name="before-fix",
    fidelity="memory",
    durability="sync",
)

branch_a = await sandbox.clone(
    checkpoint=checkpoint,
)

branch_b = await sandbox.clone(
    checkpoint=checkpoint,
)

await branch_a.exec("python solution_a.py")
await branch_b.exec("python solution_b.py")
```

对应关系可以设计为：

| SDK 能力       | Substrate 对应机制             |
| -------------- | ------------------------------ |
| `create()`     | CreateActor                    |
| `start()`      | ResumeActor                    |
| `exec()`       | 自建 Actor 内执行服务          |
| `suspend()`    | SuspendActor                   |
| `resume()`     | ResumeActor                    |
| `checkpoint()` | Suspend + Tag，按需重新 Resume |
| `clone()`      | CreateActor + Source Tag       |
| `revert()`     | RevertActor                    |
| `destroy()`    | DeleteActor                    |

特别注意，Substrate 中的 Checkpoint 与 Suspend 生命周期紧密相关。

如果业务需要在不中断工作负载的情况下创建透明快照，就要进一步评估运行时和控制面的能力，不能直接假设现有接口提供无中断 Live Snapshot。

### 21.3 Rollout Checkpoint 数据模型

建议将 Sandbox Snapshot 作为完整训练 Checkpoint 的一个组成部分。

例如：

```json
{
  "checkpoint_id": "ckpt-001",
  "task_id": "django-001",
  "rollout_id": "rollout-123",
  "step": 12,
  "sandbox": {
    "actor": "training/actor-001",
    "snapshot_tag": "training/step-12",
    "fidelity": "MEMORY",
    "runtime": "gvisor"
  },
  "agent": {
    "history_uri": "s3://training/history/123.json",
    "tool_state_uri": "s3://training/tools/123.json"
  },
  "model": {
    "policy_version": "policy-v102",
    "temperature": 0.8
  },
  "trajectory": {
    "prefix_length": 12450,
    "logprobs_uri": "s3://training/logprobs/123"
  }
}
```

这样才能支持：

- 从同一个环境继续。
- 更换 Prompt。
- 更换模型。
- 调整采样参数。
- 替换 Agent Harness。
- 对不同结果进行奖励比较。

如果用于 PPO、GRPO 等训练，还需要关注旧策略生成的共享前缀、行为策略版本及样本权重等问题。

---

## 二十二、这个项目有哪些值得警惕的工程问题

虽然设计非常有价值，但也需要客观看待它的使用成本。

### 22.1 Snapshot 带来的存储压力

假设：

- 100 万个 Actor。
- 每个 Actor 快照平均 256 MiB。
- 每个 Actor 每小时更新一次快照。

理论上：

| 指标               |          数值 |
| ------------------ | ------------: |
| 全量快照容量       |       244 TiB |
| 每小时写入量       |       244 TiB |
| 平均写入带宽       | 约 69.4 GiB/s |
| 每日累计逻辑写入量 |   约 5.72 PiB |

这里假设完整写入，没有考虑压缩、缓存、增量存储和数据去重。

这也意味着，当计算资源消耗降低后，系统瓶颈可能转移到存储。

后续非常值得研究：

- Incremental Snapshot。
- Dirty Page Tracking。
- Content-addressable Storage。
- Chunk Deduplication。
- Copy-on-Write。
- Snapshot Prefetch。
- 分布式缓存。

这些是可进一步探索的优化方向，不能全部视为当前仓库已经实现的能力。

### 22.2 并不是所有等待都值得挂起

假设：

- Suspend 需要 300ms。
- Resume 需要 400ms。
- 本次等待模型只有 200ms。

此时挂起可能导致额外延迟，并增加 Snapshot I/O。

因此上层 Harness 需要考虑：

```mermaid
flowchart TD
    A["Agent 进入等待"]
    B{"存在未完成操作?"}
    C["保持 Running"]
    D{"预计等待足够长?"}
    E{"资源压力较高?"}
    F["Suspend"]
    G["短暂保留 Worker"]
    A --> B
    B -->|是| C
    B -->|否| D
    D -->|否| G
    D -->|是| E
    E -->|是| F
    E -->|否| G
```

建议使用任务阶段、历史等待时间、快照大小与 WorkerPool 压力来共同决定是否挂起。

### 22.3 网络连接恢复

以下状态无法仅靠恢复进程内存就保证继续有效：

- 已建立的远程 TCP 连接。
- 数据库连接。
- WebSocket。
- 外部 HTTP 请求。
- 分布式锁。
- 已过期的 Token。
- 第三方服务 Session。

因此应用和 Harness 需要具备重连以及幂等处理能力。

### 22.4 Snapshot 一致性

假设 Agent 执行到：

```text
1. 修改文件
2. 提交远程 API 请求
3. 更新 Agent History
4. 保存 Snapshot
```

如果恢复到更早的时间点，外部 API 请求可能已经生效。

所以需要区分：

- Sandbox 内部状态。
- Harness 状态。
- 外部系统副作用。
- 模型侧状态。

对训练环境而言，最好尽量提供可重置、可隔离的外部依赖。

### 22.5 官方目标与实际能力需要区分

官方架构文档还列出了更长期的 North Star Metrics。

| 指标              |  长期目标 |
| ----------------- | --------: |
| Activation P95    |     100ms |
| 单集群 Actor 总数 |     10 亿 |
| Activation 吞吐   | 1000 次/s |

这些是设计目标，不能直接视为已经验证的生产性能。

如果要用于Agentic RL 平台，建议优先测试：

- P50、P95、P99 Resume Latency。
- 本地和远程 Snapshot 恢复延迟。
- Suspend 吞吐。
- Snapshot 实际大小。
- WorkerPool 饱和表现。
- 节点故障后的恢复能力。
- 不同 Fidelity 的恢复正确性。
- 对真实 SWE-bench 任务 Pass Rate 的影响。

---

## 二十三、建议如何动手学习这个项目

建议分为五个阶段。

### 第一阶段：Counter Demo

目标是理解最基础的 Actor 生命周期和三种 Snapshot Fidelity。

源码：[Counter Demo](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/demos/counter)

完成官方安装流程并部署 Counter Demo 后：

```bash
go run ./cmd/ate-setup deploy demo counter

go install ./cmd/kubectl-ate
```

创建 Actor：

```bash
kubectl ate create actor my-counter-1 \
  -a ate-demo-counter \
  --template counter
```

启动代理：

```bash
kubectl ate proxy actor my-counter-1 \
  -a ate-demo-counter
```

另一个终端发送请求：

```bash
curl -X POST http://localhost:8000/
```

挂起：

```bash
kubectl ate suspend actor my-counter-1 \
  -a ate-demo-counter \
  --mode=sync
```

再次访问：

```bash
curl -X POST http://localhost:8000/
```

在挂起前和恢复后分别执行 `kubectl ate get actor my-counter-1 -a ate-demo-counter`，对照 `WORKER POD` 和两次请求的响应。按官方示例，完整恢复时三个计数器都应从 1 增至 2。

重点观察：

1. Pod 是否重新创建。
2. Actor 是否发生状态变化。
3. Memory Counter 是否继续增长。
4. RootFS Counter 是否保留。
5. Volume Counter 是否保留。
6. 第二次请求的延迟。

完整安装参考：[Quickstart](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/get-started/quickstart.md)

### 第二阶段：Worker Multiplexing

运行：

[Claude Code Multiplex Demo](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/demos/claude-code-multiplex)

重点观察三个 Agent 如何共享两个 Worker。

以及：

- 谁触发 Suspend。
- 谁触发 Resume。
- Worker 如何重新分配。
- Actor 的工作目录是否保留。
- Worker 不足时请求如何处理。

### 第三阶段：控制面源码

建议按照以下顺序阅读。

| 顺序 | 源码 | 学习目标 |
| --- | --- | --- |
| 1 | [actor.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/actor.go) | Actor 资源模型 |
| 2 | [workflow_resume.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go) | 调度与恢复 |
| 3 | [workflow_suspend.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_suspend.go) | 挂起与持久化 |
| 4 | [template_reconciler.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/template_reconciler.go) | Golden Snapshot |
| 5 | [atelet/main.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go) | 节点执行管理 |

### 第四阶段：深入 Sandbox Runtime

推荐先研究 gVisor，再看 MicroVM。

| 顺序 | 源码 | 学习目标 |
| --- | --- | --- |
| 1 | [gvisor/main.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go) | Worker RPC |
| 2 | [gvisor/runsc.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go) | runsc 调用 |
| 3 | [microvm/run.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-microvm/run.go) | MicroVM 启动 |
| 4 | [microvm/checkpoint.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-microvm/checkpoint.go) | VM 快照 |
| 5 | [microvm/restore.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-microvm/restore.go) | Lazy Restore |

可以先在本地阅读源码，完整的运行时实验需要准备满足项目要求的 Linux 环境。

尤其是 MicroVM 实验，需要确认 KVM、CPU 架构、嵌套虚拟化和相关 Runtime Asset 的支持情况。

### 第五阶段：接入自己的 Agent Harness

最终可以实现一个小型实验：

```mermaid
flowchart TD
    A["选择一个 SWE-bench Task"]
    B["创建 Actor"]
    C["初始化 Repository"]
    D["执行前五轮工具调用"]
    E["同步 Suspend + Tag"]
    F["创建三个分支 Actor"]
    G["使用不同 Prompt 继续执行"]
    H["运行 Verifier"]
    I["比较 Reward 和资源消耗"]
    A --> B --> C --> D --> E --> F --> G --> H --> I
```

这个实验可以真正验证 Substrate 对 Agentic RL 的工程价值。

---

## 二十四、总结

我认为 Agent Substrate 最值得学习的是以下六项关键技术。

| 核心技术                  | 解决的问题                      |
| ------------------------- | ------------------------------- |
| Actor / Worker 解耦       | 大量空闲 Agent 的资源浪费       |
| 双层调度                  | Kubernetes 高频生命周期操作开销 |
| Golden Snapshot           | 重复初始化和冷启动              |
| 多层 Snapshot Fidelity    | 持久化成本和恢复完整性          |
| Actor-aware Networking    | 已挂起实例的透明访问与唤醒      |
| Runtime Native Checkpoint | 有状态执行环境的快速恢复        |

最终可以用下面这张图概括整个项目。

```mermaid
flowchart TB
    A["百万级逻辑 Actor"]
    B["Actor Metadata / PostgreSQL"]
    C["Snapshot / Object Storage"]
    D["Actor-aware Router"]
    E["Substrate Scheduler"]
    F["Warm WorkerPool"]
    G["gVisor"]
    H["Cloud Hypervisor"]
    I["Running Actors"]
    J["Suspend + Checkpoint"]
    A --> B
    A --> C
    D --> E
    B --> E
    C --> F
    E --> F
    F --> G
    F --> H
    G --> I
    H --> I
    I --> J
    J --> C
    J --> B
    J -->|释放计算资源| F
```

尤其建议下一步重点深入下面三个问题：

1. **ateworker 如何在一个已经运行的 Kubernetes Pod 内部再次创建独立的 gVisor Sandbox？**
2. **atelet、ateworker 和 runsc 如何共同完成一次完整的 Checkpoint，快照文件究竟包含哪些内容？**
3. **一个 Actor 如何从 Node A 挂起，并在 Node B 恢复，同时重新建立文件系统、网络和进程状态？**

这三个问题如果能够从源码层面彻底搞清楚，基本就掌握了构建下一代有状态 Agent Sandbox Runtime 所需的核心技术链路。
