---
title: 深入 Kubernetes Agent Sandbox：从 CRD、控制器到 Agentic RL 基础设施
description: 从一次 SWE-bench 修复任务出发，沿着四种 Kubernetes 资源追踪沙箱创建、预热分配和命令执行，再看隔离、暂停与多分支恢复分别需要哪些能力。
kind: article
lang: zh-CN
publishedAt: '2026-12-17'
topics:
  - agent-infrastructure
sources:
  - label: kubernetes-sigs/agent-sandbox
    url: https://github.com/kubernetes-sigs/agent-sandbox
    revision: v1.0.14
  - label: Agent Sandbox 版本说明
    url: https://github.com/kubernetes-sigs/agent-sandbox/releases/tag/v1.0.14
    revision: v1.0.14
  - label: Agent Sandbox 官方文档
    url: https://agent-sandbox.sigs.k8s.io/docs/
---

一个 Agent 在第 20 步定位了 Django 的缺陷。接下来，它要从同一份工作区出发，分别尝试三种修复方案。预热池能让它更快拿到三个沙箱，但这三个环境里有刚才修改过的文件、仍在运行的进程和之前的工具调用记录吗？

本文沿着 [Kubernetes Agent Sandbox v1.0.14](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14) 的 Go 源码和 v1beta1 API，追踪一次申请如何变成可访问的执行环境。前 9 章解释自定义资源定义（CRD）、控制器和 SDK，第 10–17 章讨论预热、隔离与恢复，第 18–20 章把这些机制放回智能体强化学习（Agentic RL）平台。最后三章提供实验步骤、源码索引和结论。

想直接在集群里对照 Pod UID 和工作区文件，可以先读[项目参考与实验手册](../../github/kubernetes-sigs-agent-sandbox/)。本文的耗时和奖励分数均为示例，实验清单未在真实集群部署。

## 一、Agent Sandbox 是什么

### 1.1 从一个实际需求开始

假设一个 Agentic RL 训练平台需要运行 SWE-bench、Terminal-Bench 等任务。每条从接收任务到执行动作、获得评分的轨迹（rollout）都可能需要一个独立的 Linux 环境。

下面是两种任务的环境规格。

```text
Task 001
    Ubuntu
    Python 3.12
    Django Repository
    2 CPU
    4 GB Memory

Task 002
    Ubuntu
    Go 1.24
    Kubernetes Repository
    4 CPU
    8 GB Memory
```

Agent 在这些环境中不断执行操作：

- 执行 Shell 命令。
- 读取和修改文件。
- 安装依赖。
- 编译代码。
- 运行单元测试。
- 启动后台服务。
- 获取执行结果。

整个过程可能持续几分钟，甚至几个小时。

```mermaid
flowchart TD
    A[RL Training Framework]
    B[Rollout Manager]
    C[Agent Harness]
    D[LLM Inference]

    A --> B
    B --> C
    C <-->|生成动作与观察结果| D

    C --> E[Sandbox 001]
    C --> F[Sandbox 002]
    C --> G[Sandbox 003]

    E --> H[Django Repository]
    F --> I[Go Repository]
    G --> J[Terminal Task]

    H --> K[Verifier]
    I --> K
    J --> K

    K --> L[Reward]
    L --> A
```

这里就产生了一系列基础设施问题。

- 谁负责创建 Sandbox？
- 如何保证每一个 Sandbox 相互隔离？
- 如何快速启动数千个 Sandbox？
- 如何保证同一个 Agent 多次执行命令时访问同一个环境？
- 如何管理 Sandbox 的存储？
- 如何暂停和恢复 Sandbox？
- 如何自动销毁过期环境？
- 如何降低冷启动延迟？

Agent Sandbox 主要解决其中的 **Kubernetes 工作负载编排和生命周期管理问题**。

### 1.2 一句话理解

**Agent Sandbox 是 Kubernetes SIG Apps 推动的一个面向有状态、单实例、隔离工作负载的 Kubernetes 原生编排项目。**

它通过 CRD 和 Controller，为 Kubernetes 增加了一种新的工作负载抽象。

可以将其理解为与 Deployment、StatefulSet、Job 同一层次的工作负载管理机制，只是通过扩展 API 实现。

[项目说明](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/README.md)将它定位为 Sandbox Orchestrator。底层隔离由所选的运行时提供，例如 gVisor 或 Kata Containers。

```mermaid
flowchart TD
    A[Kubernetes API Server]

    A --> B[Deployment]
    A --> C[StatefulSet]
    A --> D[Job]
    A --> E[Sandbox]

    B --> F[ReplicaSet]
    F --> G[Pod Group]

    C --> H[Ordered Pods]
    D --> I[Task Pods]
    E --> J[Singleton Pod]

    J --> K[Optional PVC]
    J --> L[Optional Headless Service]

    style E fill:#dbeafe,stroke:#2563eb,stroke-width:3px,color:#182230
    style J fill:#dcfce7,stroke:#16a34a,stroke-width:2px,color:#182230
```

这也是理解整个项目最重要的第一步。

## 二、为什么 Kubernetes 已经有 Pod，还需要 Sandbox

这个问题需要先理解 Kubernetes 现有的几种工作负载。

### 2.1 Deployment

Deployment 主要解决无状态应用的多副本管理。

以三个副本的 Deployment 为例，这里只列出与副本数有关的字段。

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: nginx
spec:
  replicas: 3
```

在 Deployment 的设计中，各个副本通常可以互相替换。

```mermaid
flowchart TD
    A[Deployment]
    B[ReplicaSet]

    A --> B

    B --> C[Pod A]
    B --> D[Pod B]
    B --> E[Pod C]

    F[Service] --> C
    F --> D
    F --> E
```

但 Agent 的执行环境通常具有很强的上下文依赖。

假设 Agent 执行了以下命令：

```bash
git clone https://github.com/django/django.git

cd django

python -m pip install -e .

echo "test" > /workspace/result.txt
```

下一次请求必须访问对应的工作空间，否则之前的操作结果可能丢失。

不同 Agent 之间的环境不能被任意替换。

### 2.2 StatefulSet

StatefulSet 已经具有稳定的网络身份和持久化存储能力。

以名为 mysql 的三个副本为例。

```text
mysql-0
mysql-1
mysql-2
```

它也可以通过 `replicas: 1` 实现单实例的有状态应用。

但是，大规模 Agent 场景通常还需要：

- 每个环境独立创建和删除。
- 每个环境具有不同的生命周期。
- 每个环境可以使用不同的镜像和资源配置。
- 从预热池中快速分配环境。
- 通过声明式申请获取环境。
- 支持独立的暂停和恢复操作。

这些能力需要在 StatefulSet 之上进一步实现。

### 2.3 Job

Job 的目标是完成一个任务。

而 Agent Sandbox 的目标是提供一个可以持续交互的执行环境。

一个 Sandbox 内部可以先后执行上百条命令，期间不断与 LLM 交互。

### 2.4 四者对比

| 能力           | Deployment | StatefulSet    | Job        | Sandbox        |
| -------------- | ---------- | -------------- | ---------- | -------------- |
| 核心目标       | 无状态服务 | 有状态副本集合 | 批处理任务 | 独立执行环境   |
| 管理单位       | 副本集合   | 有序副本集合   | 任务执行   | 单个实例       |
| 稳定身份       | 弱         | 支持           | 非核心能力 | 支持           |
| 独立生命周期   | 较弱       | 集合管理       | 支持       | 支持           |
| 持久化存储模板 | 无原生模板 | 支持           | 可挂载     | 支持           |
| 预热池         | 无         | 无             | 无         | 扩展支持       |
| 按需申请       | 无专用机制 | 无专用机制     | 无专用机制 | Claim          |
| 暂停与恢复     | 缩容       | 缩容           | Suspend    | OperatingMode  |
| 典型场景       | Web 服务   | 数据库         | 离线计算   | Agent、RL、IDE |

从控制器的职责看，可以这样概括 Sandbox 的作用。

> 一个专门管理单实例 Pod、存储、网络身份以及独立生命周期的有状态工作负载控制器。

## 三、项目整体架构

### 3.1 完整架构图

从 Claim 申请和直接创建 Sandbox 两条路径出发，可以看到它们最终都由 Sandbox Controller 管理 Pod。

```mermaid
flowchart TD
    subgraph Client["调用层"]
        A[Agent Harness]
        B[Python / Go SDK]
        C[kubectl]
        A --> B
    end

    subgraph API["Kubernetes API Server"]
        D[SandboxClaim]
        E[SandboxTemplate]
        F[SandboxWarmPool]
        G[Sandbox]
    end

    subgraph Extensions["扩展控制器"]
        H[Claim Controller]
        I[Template Controller]
        J[WarmPool Controller]
    end

    subgraph Core["核心控制器"]
        K[Sandbox Controller]
    end

    subgraph Resources["Kubernetes 原生资源"]
        L[Pod]
        M[Headless Service]
        N[PVC]
        O[NetworkPolicy]
    end

    subgraph Node["节点执行层"]
        P[Kubelet]
        Q[containerd / CRI-O]
        R[runc]
        S[gVisor]
        T[Kata Containers]
    end

    B --> D
    C --> G
    C --> E
    C --> F

    D --> H
    E --> I
    F --> J

    H -->|申请或接管| G
    J -->|预创建| G

    H -.读取.-> F
    J -.读取.-> E

    I --> O

    G --> K

    K --> L
    K --> M
    K --> N

    O -.网络策略.-> L
    M -.服务发现.-> L
    N -.挂载.-> L

    L --> P
    P --> Q

    Q --> R
    Q --> S
    Q --> T

    style G fill:#dbeafe,stroke:#2563eb,stroke-width:3px,color:#182230
    style K fill:#dcfce7,stroke:#16a34a,stroke-width:3px,color:#182230
    style L fill:#fef3c7,stroke:#d97706,color:#182230
```

图中的 Controller 操作实际都经过 Kubernetes API Server，图中为了突出资源之间的管理关系，省略了重复的 API 调用。

整个架构可以分为五层。

| 层级              | 主要组件                          | 职责                 |
| ----------------- | --------------------------------- | -------------------- |
| 调用层            | SDK、kubectl、Agent Harness       | 发起申请、访问环境   |
| API 层            | 四种 CRD                          | 声明期望状态         |
| 控制层            | 四类 Controller                   | 协调资源生命周期     |
| Kubernetes 资源层 | Pod、PVC、Service、NetworkPolicy  | 提供计算、存储和网络 |
| 执行层            | kubelet、containerd、gVisor、Kata | 实际运行和隔离进程   |

## 四、四个最核心的 CRD

Agent Sandbox 的架构基本围绕四个自定义资源展开。

| CRD               | 作用               | 可以类比为       |
| ----------------- | ------------------ | ---------------- |
| `Sandbox`         | 一个实际的沙箱实例 | 一台独立的工作机 |
| `SandboxTemplate` | 定义沙箱规格       | 实例模板         |
| `SandboxWarmPool` | 管理预热实例       | 空闲资源池       |
| `SandboxClaim`    | 申请一个沙箱       | 资源申请单       |

其中 `Sandbox` 属于核心模块，其余三个属于 Extensions 模块。

四种资源分属两个 API 组。

```yaml
agents.x-k8s.io/v1beta1

extensions.agents.x-k8s.io/v1beta1
```

各资源的字段定义见对应的 Go 类型。

- [Sandbox API](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/api/v1beta1/sandbox_types.go)
- [SandboxTemplate API](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxtemplate_types.go)
- [SandboxWarmPool API](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxwarmpool_types.go)
- [SandboxClaim API](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxclaim_types.go)

### 4.1 资源之间的关系

```mermaid
flowchart TD
    A[SandboxTemplate]

    B[SandboxWarmPool]
    C[SandboxClaim]

    B -->|sandboxTemplateRef| A
    C -->|warmPoolRef| B

    B -->|提前创建| D[Sandbox A]
    B -->|提前创建| E[Sandbox B]
    B -->|提前创建| F[Sandbox C]

    C -->|接管| D

    D --> G[Pod A]
    E --> H[Pod B]
    F --> I[Pod C]

    style D fill:#dcfce7,stroke:#16a34a,color:#182230
    style C fill:#dbeafe,stroke:#2563eb,color:#182230
```

这里需要特别注意版本差异。

**在 v1.0.14 的 v1beta1 API 中，SandboxClaim 通过 `warmPoolRef` 引用 SandboxWarmPool，SandboxWarmPool 再通过 `sandboxTemplateRef` 引用 SandboxTemplate。**

一些早期教程中直接通过 Claim 引用 Template 的写法，不能直接套用到这个版本。

## 五、从创建 Sandbox 到 Pod 就绪

先直接创建一个 Sandbox，观察核心控制器负责哪些资源。

从一个最简单的 Sandbox 开始。

### 5.1 创建一个 Sandbox

```yaml
apiVersion: agents.x-k8s.io/v1beta1
kind: Sandbox
metadata:
  name: python-sandbox
spec:
  service: true
  operatingMode: Running

  podTemplate:
    spec:
      containers:
        - name: python
          image: python:3.12-slim
          command:
            - sleep
            - infinity

          resources:
            requests:
              cpu: '1'
              memory: 1Gi
            limits:
              cpu: '2'
              memory: 2Gi
```

将清单保存为 `sandbox.yaml` 并提交。

```bash
kubectl apply -f sandbox.yaml
```

检查创建的资源。

```bash
kubectl get sandbox

kubectl get pods

kubectl get services
```

预期会出现一个 Sandbox，以及对应的 Pod 和 Headless Service。

等待 Pod 就绪后进入容器。

```bash
kubectl wait --for=condition=Ready sandbox/python-sandbox --timeout=180s
kubectl exec -it python-sandbox -- bash
```

这个例子中的容器运行普通 Python 镜像，适合通过 `kubectl exec` 学习控制器行为。如果要通过 SDK 执行命令，还需要部署兼容的沙箱服务程序。

### 5.2 创建过程中发生了什么

```mermaid
sequenceDiagram
    participant U as User
    participant API as API Server
    participant SC as Sandbox Controller
    participant S as Scheduler
    participant K as Kubelet
    participant R as Container Runtime

    U->>API: Create Sandbox
    API-->>SC: Watch Event

    SC->>API: Get Sandbox
    SC->>API: 按需创建 PVC
    SC->>API: Create Pod
    SC->>API: 按需创建 Service

    API-->>S: Pending Pod
    S->>API: Bind Node

    API-->>K: Assigned Pod
    K->>R: RunPodSandbox
    K->>R: CreateContainer
    K->>R: StartContainer

    R-->>K: Container Running
    K->>API: Update Pod Status

    API-->>SC: Pod Status Changed
    SC->>API: Update Sandbox Status

    U->>API: Get Sandbox
    API-->>U: Ready=True
```

这里面有一个非常关键的设计。

**Sandbox Controller 的核心工作是创建和管理 Kubernetes 原生资源。**

实际的调度、镜像拉取、网络初始化、文件系统挂载、容器启动，都沿用 Kubernetes 已有的能力。

所以对于熟悉 Kubernetes Operator 开发的人来说，这个项目的核心实现机制非常容易理解。

## 六、深入源码：Sandbox Controller 是如何实现的

[controllers/sandbox_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/controllers/sandbox_controller.go)

阅读时可以先看 Reconcile 的入口，再追踪它何时创建或回收 Pod。

### 6.1 Controller 的基本设计

项目使用 Kubernetes Controller 模式，通过 `controller-runtime` 实现资源协调。

```mermaid
flowchart TD
    A[API Server]
    B[Informer / Cache]
    C[WorkQueue]
    D[Reconcile Worker]
    E[读取 Sandbox]
    F[计算期望状态]
    G[读取实际资源]
    H{是否一致}

    A -->|Watch| B
    B --> C
    C --> D
    D --> E
    E --> F
    F --> G
    G --> H

    H -->|否| I[创建 更新 删除资源]
    H -->|是| J[更新 Status]

    I --> A
    I --> J

    J --> K[等待事件或重新入队]
    K -.-> C
```

协调入口接收一个带命名空间和名称的请求。

```go
func (r *SandboxReconciler) Reconcile(
    ctx context.Context,
    req ctrl.Request,
) (ctrl.Result, error)
```

其基本思想是持续协调 Desired State 和 Actual State。

下表列出常见的状态差异和处理动作。

| 期望状态      | 实际状态       | Controller 操作  |
| ------------- | -------------- | ---------------- |
| Running       | Pod 不存在     | 创建 Pod         |
| Running       | Pod 正常       | 更新状态         |
| Suspended     | Pod 存在       | 删除 Pod         |
| Running       | PVC 不存在     | 从模板创建 PVC   |
| Service=true  | Service 不存在 | 创建 Service     |
| Service=false | Service 存在   | 删除受管 Service |
| 到达过期时间  | Sandbox 运行中 | 执行过期策略     |

### 6.2 核心函数调用关系

以下是根据源码整理的主要逻辑关系，省略了指标、冲突处理和部分错误分支。

```mermaid
flowchart TD
    A[Reconcile]

    A --> B[读取 Sandbox]
    B --> C[处理过期时间]
    C --> D[reconcileChildResources]

    D --> E[reconcilePVCs]
    E --> F[reconcilePod]
    F --> G[reconcileService]

    G --> H[computeConditions]

    H --> I[computeReadyCondition]
    H --> J[computeSuspendedCondition]
    H --> K[computeFinishedCondition]
    H --> L[computePodScheduledCondition]

    I --> M[updateStatus]
    J --> M
    K --> M
    L --> M

    M --> N[Requeue or Return]
```

主要函数职责如下。

| 函数                        | 作用                       |
| --------------------------- | -------------------------- |
| `Reconcile()`               | 整体协调入口               |
| `reconcileChildResources()` | 协调子资源                 |
| `reconcilePVCs()`           | 创建和管理 PVC             |
| `reconcilePod()`            | 创建、更新元数据、删除 Pod |
| `reconcileService()`        | 管理 Headless Service      |
| `handleSandboxExpiry()`     | 处理过期逻辑               |
| `computeConditions()`       | 计算 Sandbox 状态条件      |
| `updateStatus()`            | 将状态写回 API Server      |
| `SetupWithManager()`        | 注册 Watch 和 Controller   |

### 6.3 用伪代码理解实现原理

下面是经过简化的逻辑示意，方便理解，不能直接替代项目源码。

```go
func Reconcile(key NamespacedName) error {
    sandbox := getSandbox(key)

    if sandbox == nil {
        return nil
    }

    if isExpired(sandbox) {
        return handleExpiry(sandbox)
    }

    reconcilePVCs(sandbox)

    if sandbox.Spec.OperatingMode == "Suspended" {
        deleteOwnedPod(sandbox)
    } else {
        ensurePodExists(sandbox)
    }

    reconcileService(sandbox)

    status := calculateStatus(sandbox)

    return updateStatus(sandbox, status)
}
```

这是 Kubernetes 自定义控制器常见的协调模式。

实际实现还需要处理以下问题。

- 并发操作。
- Informer 缓存延迟。
- 资源所有权冲突。
- 重复事件。
- Kubernetes API 写入压力。
- Pod 异常退出。
- 删除和重新创建之间的竞态条件。

## 七、Sandbox 如何保证单实例和资源所有权

### 7.1 OwnerReference

这是整个项目非常关键的一项技术。

当 Sandbox Controller 创建 Pod、Service、PVC 时，会使用类似下面的逻辑：

```go
ctrl.SetControllerReference(
    sandbox,
    pod,
    r.Scheme,
)
```

生成的 Pod 中会包含类似以下信息：

```yaml
metadata:
  ownerReferences:
    - apiVersion: agents.x-k8s.io/v1beta1
      kind: Sandbox
      name: python-sandbox
      uid: 12345678-abcd-1234-abcd-123456789012
      controller: true
      blockOwnerDeletion: true
```

所有权关系如下：

```mermaid
flowchart TD
    A[SandboxClaim]
    B[Sandbox]
    C[Pod]
    D[Headless Service]
    E[PersistentVolumeClaim]
    F[PersistentVolume]

    A -->|OwnerReference| B
    B -->|OwnerReference| C
    B -->|OwnerReference| D
    B -->|OwnerReference| E

    E -->|Bind| F

    style B fill:#dbeafe,stroke:#2563eb,color:#182230
```

如果用户删除 Sandbox，Kubernetes Garbage Collector 可以根据 OwnerReference 清理对应的子资源。

PVC 删除后，实际底层存储是否保留，还取决于 PV 的回收策略和存储系统配置。

### 7.2 如何避免错误接管其他 Pod

假设前后两次创建的 Sandbox 使用同一个名字。

```text
python-sandbox
```

用户删除之后，又创建了同名 Sandbox。

虽然名字相同，但是 UID 不同。

```text
第一次 Sandbox UID = aaa
第二次 Sandbox UID = bbb
```

如果仅仅通过名字匹配 Pod，新的 Sandbox 就可能错误地关联旧资源。

因此源码中存在多层所有权检查，包括：

- OwnerReference。
- Sandbox UID。
- Sandbox 名称哈希。
- Pod 标签。
- 多 Pod 冲突检测。
- 资源接管前的状态检查。

[v1.0.14 的版本说明](https://github.com/kubernetes-sigs/agent-sandbox/releases/tag/v1.0.14)还记录了受管 Service 改用 Sandbox UID 选择后端的变化，降低同名资源重建时路由到旧 Pod 的风险。

对于没有控制器所有者的 Pod，[控制器还会检查接管标签或名称哈希](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/controllers/sandbox_controller.go#L1880-L1908)，再向 API Server 确认 Sandbox 的 UID 未变且没有进入删除流程。

## 八、Sandbox 的网络是如何实现的

Agent Sandbox 的网络可以拆成三个问题：

1. Pod 如何获得 IP。
2. 如何提供稳定的访问地址。
3. 如何从集群外访问 Sandbox。

### 8.1 Pod 网络

Sandbox 最终运行在 Kubernetes Pod 中。

因此整个网络初始化依旧由 Kubernetes CRI 和 CNI 体系负责。

以传统的 Bridge CNI 为例，网络配置过程如下。

```mermaid
flowchart TD
    A[Sandbox Pod]

    subgraph NS["Pod Network Namespace"]
        B[Agent Process]
        C[eth0]
        B --> C
    end

    A --> B

    C -->|veth pair| D[Host veth]

    subgraph Host["Host Network Namespace"]
        D --> E[cni0 Bridge]
        E --> F[Host Routing]
        F --> G[Host eth0]
    end

    G --> H[Other Nodes]
    G --> I[Internet]
```

如果底层使用 Cilium、Calico、Terway 等，实际转发路径会不同。

Agent Sandbox 复用了集群已有的网络体系。

### 8.2 为什么需要 Headless Service

假设 Pod 第一次获得这个 IP。

```text
10.244.1.23
```

重建后的 Pod 可能获得另一个 IP。

```text
10.244.3.15
```

如果 Agent Harness 直接保存这个 IP，那么重建后原有连接将失效。

可以在 Sandbox 上显式启用 Service。

```yaml
spec:
  service: true
```

Controller 会创建类似下面的 Service：

```yaml
apiVersion: v1
kind: Service
metadata:
  name: python-sandbox
spec:
  clusterIP: None
  selector:
    # Controller 管理的 Sandbox UID 标签
```

在 default 命名空间和默认集群域下，可以使用下面的 DNS 名称。

```text
python-sandbox.default.svc.cluster.local
```

```mermaid
sequenceDiagram
    participant A as Agent Harness
    participant D as CoreDNS
    participant E as EndpointSlice
    participant P as Sandbox Pod

    A->>D: Resolve Sandbox FQDN
    D->>E: 查询目标地址
    E-->>D: 10.244.1.23
    D-->>A: 10.244.1.23

    A->>P: HTTP Request
    P-->>A: Execution Result
```

Headless Service 的关键特点是没有普通 ClusterIP，客户端通过 DNS 获得后端 Pod 地址并发起连接。

在通常的 Headless Service 访问路径中，不需要通过 kube-proxy 的 ClusterIP DNAT 完成请求转发。

#### 当前版本的一个重要细节

[Sandbox API 定义](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/api/v1beta1/sandbox_types.go)区分了三种配置。

| `spec.service` | 行为                                     |
| -------------- | ---------------------------------------- |
| `true`         | 创建并维护 Headless Service              |
| `false`        | 禁用并移除受管 Service                   |
| 未设置         | 保留已有 Service，新建实例时不会自动创建 |

因此，稳定的 Service DNS 需要根据实际需求显式配置。

此外，稳定 DNS 只能解决地址发现问题，无法保证 Pod 重建后原有 TCP 连接继续存在。

## 九、Sandbox Router 和 SDK 如何工作

这是从 Kubernetes 工作负载进一步走向 E2B 风格 Sandbox 服务的关键部分。

- [Sandbox Router](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14/sandbox-router)
- [Python SDK](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14/clients/python/agentic-sandbox-client)
- [Go SDK](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14/clients/go)

### 9.1 首先区分控制面和数据面

这是整个架构中非常值得借鉴的地方。

```mermaid
flowchart TD
    A[Agent Harness]
    B[Sandbox SDK]

    A --> B

    subgraph Control["控制面 Control Plane"]
        C[Kubernetes API Server]
        D[SandboxClaim Controller]
        E[Sandbox Controller]

        C --> D
        D --> E
    end

    subgraph Data["数据面 Data Plane"]
        F[Sandbox Router]
        G[Sandbox Runtime Server]
        H[Shell / File API]

        F --> G
        G --> H
    end

    B -->|创建 查询 删除| C
    B -->|命令 文件 HTTP| F
    B -.集群内直连.-> G

    E -->|管理 Pod| G

```

控制面和数据面分别承担不同类型的请求。

| 操作                   | 所属平面 |
| ---------------------- | -------- |
| 创建 SandboxClaim      | 控制面   |
| 等待 Ready             | 控制面   |
| 删除 Sandbox           | 控制面   |
| 暂停 Sandbox           | 控制面   |
| 执行 Shell             | 数据面   |
| 上传文件               | 数据面   |
| 下载文件               | 数据面   |
| 访问运行中的 HTTP 服务 | 数据面   |

对于大规模 Agentic RL，这是非常重要的架构划分。

因为一个 Sandbox 可能只创建一次、删除一次，但会执行数百甚至数千次工具调用。

将高频操作从 Kubernetes API Server 分离出来，可以避免所有命令执行都依赖 Kubernetes `pods/exec`。

### 9.2 Sandbox Router 的实现原理

Sandbox Router 是一个可选的 HTTP 反向代理组件。

当前版本使用 Go 实现。

SDK 可以通过下面的请求头标识目标 Sandbox。

```http
X-Sandbox-ID: python-sandbox
X-Sandbox-Namespace: default
X-Sandbox-Port: 8888
```

Router 根据 Sandbox 信息，通过缓存查找目标 Pod IP，或者使用 DNS 路径访问目标环境。

```mermaid
flowchart TD
    A[Python SDK]
    B[Gateway / Port Forward]
    C[Sandbox Router]

    A --> B
    B --> C

    C --> D[解析 Sandbox 请求头]
    D --> E{目标缓存命中}

    E -->|是| F[获取 Pod IP]
    E -->|未命中| D2{允许回退且有可解析的 Service}
    D2 -->|是| G[DNS 地址解析]
    D2 -->|否| X[返回路由错误]

    F --> H[HTTP Reverse Proxy]
    G --> H

    H --> I[Sandbox Runtime Server]
    I --> J[执行命令]
    I --> K[文件操作]
    I --> L[其他 HTTP 服务]
```

Router 还提供 TLS、mTLS、指标和链路追踪等相关能力。

具体路由协议可以阅读 [Sandbox Router README](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/sandbox-router/README.md)。

需要注意，Sandbox ID 是路由信息。生产环境仍需要认证、授权及租户级访问控制，不能仅凭客户端提供的 ID 判断访问权限。

### 9.3 Sandbox 内部需要有什么

以一条 Python SDK 命令为例。

```python
result = sandbox.commands.run("python --version")
```

那么 Sandbox 内部需要有一个能够处理命令执行请求的服务。

例如，[sandboxd](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/packages/sandboxd/pkg/server/server.go#L128-L139) 提供进程、文件监听等服务。下图按职责划分执行服务，具体接口取决于镜像和 SDK。

```mermaid
flowchart TD
    A[SDK Request]

    subgraph Pod["Sandbox Pod"]
        B[Runtime Server / sandboxd]

        B --> C[Command Handler]
        B --> D[File Handler]
        B --> E[Session Handler]

        C --> F[Child Process]
        F --> G[Shell]
        G --> H[Python / Git / GCC]

        D --> I[Workspace]
        H --> I
    end

    A --> B
    B --> J[stdout stderr exit code]
```

这里有两个名字非常容易混淆。

| 组件                   | 作用                                            |
| ---------------------- | ----------------------------------------------- |
| Container Runtime      | containerd、runc、runsc、Kata 等，负责运行容器  |
| Sandbox Runtime Server | 在 Sandbox 内提供命令执行、文件操作等应用层接口 |

如果使用一个普通的 `ubuntu` 镜像，并让它执行 `sleep infinity`，那么 Sandbox 可以正常运行，但 SDK 的命令执行接口不会凭空出现。

## 十、SandboxWarmPool 如何缩短申请延迟

每条 rollout 都需要独立环境时，预热池能把哪些等待时间移到任务开始之前？

### 10.1 为什么需要预热池

从创建资源到环境可用，通常要经历以下步骤。

1. 创建 Kubernetes 资源。
2. Scheduler 调度。
3. 拉取容器镜像。
4. 创建 rootfs。
5. 创建网络。
6. 启动运行时。
7. 启动应用服务。
8. 等待 Readiness。

如果还使用 Kata 或其他虚拟化运行时，可能存在额外的启动开销。

假设一个 Sandbox 启动耗时如下。

| 阶段              | 示例耗时 |
| ----------------- | -------: |
| API 和 Controller |   100 ms |
| 调度              |   200 ms |
| 镜像拉取          | 3,000 ms |
| 容器和网络初始化  |   300 ms |
| 环境初始化        | 2,000 ms |
| Readiness         |   500 ms |
| 总计              | 6,100 ms |

以上属于说明原理的假设数据，并非项目性能测试结果。

如果每次 Agent 请求都执行一次完整初始化，那么大量时间会消耗在环境准备阶段。

WarmPool 的核心思想就是提前准备好一批可供申请的环境。

### 10.2 Cold Start 与 Warm Start

```mermaid
flowchart TD
    A[Sandbox Request]
    A --> B{存在可分配实例}

    B -->|否| C[创建 Sandbox]
    C --> D[创建 Pod]
    D --> E[Scheduler]
    E --> F[初始化 Runtime]
    F --> G[启动 Runtime Server]
    G --> H[等待 Ready]

    B -->|是| I[选择预热 Sandbox]
    I --> J[转移所有权]
    J --> K[确认 Ready]

    H --> L[返回 Sandbox]
    K --> L

    style I fill:#dcfce7,stroke:#16a34a,color:#182230
    style J fill:#dcfce7,stroke:#16a34a,color:#182230
    style C fill:#fee2e2,stroke:#dc2626,color:#182230
```

Warm Start 的性能收益来自将大部分初始化操作提前完成。

### 10.3 第一步，创建 SandboxTemplate

```yaml
apiVersion: extensions.agents.x-k8s.io/v1beta1
kind: SandboxTemplate
metadata:
  name: python-template
spec:
  service: true

  podTemplate:
    spec:
      containers:
        - name: python
          image: python:3.12-slim

          command:
            - sleep
            - infinity

          resources:
            requests:
              cpu: '500m'
              memory: 512Mi
            limits:
              cpu: '2'
              memory: 2Gi
```

它定义了一种 Sandbox 规格。

平台可以按任务维护多种模板。

| Template          | 用途             |
| ----------------- | ---------------- |
| python-template   | Python 代码执行  |
| golang-template   | Go 编译测试      |
| swe-django        | Django SWE-bench |
| terminal-template | Terminal-Bench   |
| browser-template  | 浏览器 Agent     |
| gpu-template      | GPU 计算任务     |

### 10.4 第二步，创建 SandboxWarmPool

```yaml
apiVersion: extensions.agents.x-k8s.io/v1beta1
kind: SandboxWarmPool
metadata:
  name: python-pool
spec:
  replicas: 3
  sandboxTemplateRef:
    name: python-template
```

这里的 `replicas: 3` 表示期望维护三个池内实例。

```mermaid
flowchart TD
    A[python-template]
    B[python-pool replicas=3]
    C[WarmPool Controller]

    A --> B
    B --> C

    C --> D[Sandbox A]
    C --> E[Sandbox B]
    C --> F[Sandbox C]

    D --> G[Pod A Ready]
    E --> H[Pod B Ready]
    F --> I[Pod C Ready]

    style G fill:#dcfce7,stroke:#16a34a,color:#182230
    style H fill:#dcfce7,stroke:#16a34a,color:#182230
    style I fill:#dcfce7,stroke:#16a34a,color:#182230
```

这些 Sandbox 已经占用了真实的 Kubernetes 资源。

WarmPool 相当于使用额外的空闲资源换取更低的申请延迟。

### 10.5 第三步，创建 SandboxClaim

```yaml
apiVersion: extensions.agents.x-k8s.io/v1beta1
kind: SandboxClaim
metadata:
  name: rollout-001
spec:
  warmPoolRef:
    name: python-pool
```

把这份申请保存为 `claim.yaml` 后提交。

```bash
kubectl apply -f claim.yaml
```

查看申请状态。

```bash
kubectl get sandboxclaims

kubectl get sandboxclaim rollout-001 -o yaml
```

等 Claim 就绪后，读取实际分配的 Sandbox 名称。

```bash
kubectl get sandboxclaim rollout-001 \
  -o jsonpath='{.status.sandbox.name}'
```

Claim 名称和最终 Sandbox 名称可能不同，调用方应该读取实际分配结果。

## 十一、深入源码：WarmPool 如何分配 Sandbox

这里是整个预热机制最关键的实现。

- [sandboxclaim_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go)
- [sandboxwarmpool_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go)

### 11.1 分配之前

假设目前有三个预热实例。

```mermaid
flowchart TD
    A[SandboxWarmPool]

    A -->|Owns| B[Sandbox A]
    A -->|Owns| C[Sandbox B]
    A -->|Owns| D[Sandbox C]

    B --> E[Pod A]
    C --> F[Pod B]
    D --> G[Pod C]

    H[SandboxClaim 001]
```

当前三个 Sandbox 的 Controller Owner 都是 WarmPool。

### 11.2 分配之后

当 Claim Controller 选择 Sandbox A 时，会修改资源的所有权。

```mermaid
flowchart TD
    A[SandboxWarmPool]
    H[SandboxClaim 001]

    H -->|Owns| B[Sandbox A]

    A -->|Owns| C[Sandbox B]
    A -->|Owns| D[Sandbox C]
    A -->|补充创建| I[Sandbox D]

    B --> E[Original Pod A]
    C --> F[Pod B]
    D --> G[Pod C]
    I --> J[New Pod D]

    style B fill:#dcfce7,stroke:#16a34a,color:#182230
    style E fill:#dcfce7,stroke:#16a34a,color:#182230
    style I fill:#fef3c7,stroke:#d97706,color:#182230
```

**Sandbox A 和它原来的 Pod 可以继续运行，分配过程通过修改 Sandbox 的控制器所有权完成。**

因此不需要重新创建 Pod，也不需要重新初始化 Container Runtime。

这个动作在源码中叫做 `Adoption`。

### 11.3 Adoption 的底层实现

可以沿着下面几个函数追踪 Claim 的处理过程。

```go
getOrCreateSandbox()

getCandidate()

adoptSandboxFromCandidates()

completeAdoption()

createSandbox()
```

下面的伪代码只展示所有权转移和版本检查。

```go
original := sandbox.DeepCopy()

removePreviousControllerReference(sandbox)

controllerutil.SetControllerReference(
    claim,
    sandbox,
    scheme,
)

patch := client.MergeFromWithOptions(
    original,
    client.MergeFromWithOptimisticLock{},
)

client.Patch(ctx, sandbox, patch)
```

整个过程中修改的是 Kubernetes API 对象，包括控制器所有权和必要的元数据。

```mermaid
sequenceDiagram
    participant U as Agent
    participant API as API Server
    participant CC as Claim Controller
    participant Q as Candidate Queue
    participant WC as WarmPool Controller

    U->>API: Create SandboxClaim

    API-->>CC: Claim Event
    CC->>Q: Get Candidate
    Q-->>CC: Sandbox A

    CC->>API: 检查实例和所有权
    CC->>API: Patch Controller Owner

    API-->>CC: Adoption Success

    CC->>API: Update Claim Status

    API-->>WC: Sandbox Owner Changed
    WC->>API: Create Replacement Sandbox

    API-->>U: Claim Ready
```

补池与 Claim 就绪可以异步进行，申请方通常不需要等待替代实例完成启动。

### 11.4 两个 Claim 同时申请一个 Sandbox 怎么办

这是一个典型的分布式并发问题。

假设两份申请看到了同一个候选。

```text
Claim A
Claim B

同时尝试获取 Sandbox 001。
```

项目使用候选队列配合 Kubernetes 的乐观并发控制。

```mermaid
sequenceDiagram
    participant A as Claim A
    participant B as Claim B
    participant K as API Server

    A->>K: Read Sandbox RV=100
    B->>K: Read Sandbox RV=100

    A->>K: Patch Owner RV=100
    K-->>A: Success RV=101

    B->>K: Patch Owner RV=100
    K-->>B: 409 Conflict

    B->>B: 重新选择候选实例
```

RV 指 Kubernetes 的 `resourceVersion`，图中的数字仅作示意。遇到 409 后要重新检查所有者，其他状态更新也可能造成版本冲突。完整的重试和恢复路径见[两个 Claim 选中同一个沙箱，Kubernetes Agent Sandbox 如何决定归属？](../sandbox-warm-pool-allocation/)。

控制器为合并补丁启用乐观锁。

```go
client.MergeFromWithOptimisticLock{}
```

这使得两个携带相同旧版本的竞争请求无法先后覆盖所有权。

这意味着，内存队列负责高效筛选候选资源，最终所有权转移由 Kubernetes API Server 的并发控制保证。

### 11.5 如果预热池没有空闲实例怎么办

控制器会按候选实例的状态决定下一步。

- 优先获取 Ready 的候选实例。
- 必要时接管已有 Pod IP、尚未 Ready 的可用候选实例，继续等待就绪。
- 对正在初始化网络的实例给予有限等待时间。
- 当池确实为空或等待条件不再满足时，回退到冷创建。

```mermaid
flowchart TD
    A[New Claim]
    B{已经分配 Sandbox}

    A --> B

    B -->|是| C[检查已有实例]
    B -->|否| D{需要定制启动配置}

    D -->|是| E[按模板冷创建]
    D -->|否| F[选择候选实例]

    F --> G{存在 Ready 实例}

    G -->|是| H[Adopt Sandbox]
    G -->|否| I{存在可等待实例}

    I -->|是| J[接管或短暂等待]
    I -->|否| E

    J -->|等待超时且未分配| E
    J -->|分配成功| K[等待 Ready]
    H --> K
    E --> K

    C --> K
    K --> L[Claim Ready]
```

所以 WarmPool 的 `replicas` 表示空闲池目标容量，不能直接等同于最大并发 Sandbox 数量。

以一个只有十个预热实例的池为例。

```text
WarmPool replicas = 10

100 个并发 Claim
```

在集群资源允许的情况下，项目可以继续冷创建额外 Sandbox。

实际的并发上限需要通过资源配额、准入控制和平台侧调度进一步约束。

### 11.6 一个很容易踩坑的地方：动态注入环境变量

当前源码中存在以下判断：

```go
func claimForcesColdStart(
    claim *extensionsv1beta1.SandboxClaim,
) bool {
    return len(claim.Spec.Env) > 0 ||
        len(claim.Spec.VolumeClaimTemplates) > 0
}
```

这意味着，当 Claim 请求额外的环境变量或 PVC 模板时，在相关策略允许的前提下，会走冷创建路径。

原因很容易理解。

已经启动的容器无法直接通过修改 PodSpec，重新设置其启动环境变量或挂载新的常规 PVC。

这对 Agentic RL 的设计有直接影响。

假设每条 rollout 都要设置以下任务参数。

```text
TASK_ID
INSTANCE_ID
MODEL_NAME
REPO_URL
BASE_COMMIT
```

如果全部通过 Claim 的启动环境变量传入，就可能失去预热池带来的收益。

可以把任务参数推迟到分配后传入。

```mermaid
flowchart TD
    A[提前启动的通用 Sandbox]
    B[Claim 分配]
    C[Runtime Server]
    D[上传 Task Configuration]
    E[准备 Workspace]
    F[执行 Rollout]

    A --> B
    B --> C
    C --> D
    D --> E
    E --> F
```

将通用运行环境提前准备好，任务级参数在分配后通过受控的应用层接口传入。

涉及凭证时，应使用短期、最小权限凭证，并避免将敏感数据留在共享模板或预热环境里。

## 十二、WarmPool Controller 如何维持预热容量

WarmPool Controller 的实现思路与 ReplicaSet Controller 有一定相似性。

下面几个函数负责协调池内库存。

```go
reconcilePool()

filterActiveSandboxes()

buildSandboxCR()

createPoolSandbox()

deletePoolSandbox()

isSandboxStale()

updateStatus()
```

### 12.1 协调过程

```mermaid
flowchart TD
    A[WarmPool Reconcile]
    B[读取 Template]
    C[读取池内 Sandboxes]
    D[过滤失效和已分配实例]
    E[计算有效实例数量]

    A --> B
    B --> C
    C --> D
    D --> E

    E --> F{Current vs Desired}

    F -->|Current 小于 Desired| G[补充 Sandbox]
    F -->|Current 大于 Desired| H[删除多余 Sandbox]
    F -->|相等| I[维持现状]

    G --> J[Update Status]
    H --> J
    I --> J
```

用一组具体数字来计算库存缺口。

```text
Desired = 100
Current = 80

需要创建 20 个 Sandbox。
```

### 12.2 大规模情况下的关键优化

从源码中可以看到一些很有价值的工程设计。

| 技术                   | 解决的问题                 |
| ---------------------- | -------------------------- |
| Candidate Queue        | 避免每次申请都全量扫描实例 |
| Informer Cache         | 降低 API Server 读取压力   |
| Field Index            | 快速定位关联资源           |
| Optimistic Lock        | 避免并发重复分配           |
| Expectations           | 缓存尚未同步时避免重复创建 |
| Slow Start Batch       | 避免瞬间批量创建过多资源   |
| Refill Tokens          | 控制补池速度               |
| Template Hash          | 判断预热实例是否过期       |
| Readiness Grace Period | 处理长时间无法就绪的实例   |
| Retry / Backoff        | 降低异常情况下的重试压力   |

尤其是 `Expectations`，非常值得研究。

假设 Controller 刚刚创建了 100 个 Sandbox，但 Informer Cache 还没有同步。

此时再执行一轮协调，控制器可能看到这样的差异。

```text
API Server 实际数量 = 100
Informer Cache 数量 = 0
```

如果直接根据缓存计算差值，可能再次创建 100 个实例。

Expectations 会记录已经发出、尚未通过事件观察到的资源操作，从而减少这种重复创建。

这是典型的 Kubernetes 大规模 Controller 设计问题。

### 12.3 Template 更新如何处理

WarmPool 当前支持两种主要更新策略：

| 策略          | 行为                                                   |
| ------------- | ------------------------------------------------------ |
| `OnReplenish` | 默认策略，后续补池使用新模板，已有旧实例可以继续被分配 |
| `Recreate`    | 清理不符合新模板的池内实例，创建符合新模板的实例       |

Controller 会计算模板相关的 Hash，并结合实际配置比较来识别过期实例。

对于 SWE-bench 这类要求环境版本严格一致的评测任务，可以使用不可变模板版本，或者配合 `Recreate` 策略，避免一个实验混入不同版本的运行环境。

## 十三、Sandbox 的底层隔离是如何实现的

提交 Sandbox 的 YAML 后，哪个组件决定进程运行在普通容器、用户态内核还是轻量虚拟机里？

### 13.1 Agent Sandbox 与 gVisor、Kata 的关系

```mermaid
flowchart TD
    A[Agent Sandbox]

    A --> B[Sandbox Controller]

    B --> C[PodSpec]

    C --> D[RuntimeClassName]

    D --> E[Kubelet]

    E --> F[CRI]

    F --> G[containerd]

    G --> H[runc]
    G --> I[runsc]
    G --> J[Kata Runtime]

    H --> K[Linux Namespace / Cgroup]
    I --> L[gVisor Sentry]
    J --> M[Guest Linux Kernel]

    M --> N[KVM / Hypervisor]

    style A fill:#dbeafe,stroke:#2563eb,color:#182230
    style I fill:#dcfce7,stroke:#16a34a,color:#182230
    style J fill:#dcfce7,stroke:#16a34a,color:#182230
```

项目通过 Kubernetes `RuntimeClass` 机制选择底层运行时。

Kubernetes 的 [RuntimeClass](https://kubernetes.io/docs/concepts/containers/runtime-class/) 将 Pod 中声明的运行时类别映射到节点 CRI 的 runtime handler。

### 13.2 使用 gVisor

首先，集群节点需要提前安装和配置 gVisor。

下面把 gvisor 类映射到 runsc 处理程序。

```yaml
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: gvisor
handler: runsc
```

在 Sandbox 的 Pod 模板中引用该类。

```yaml
apiVersion: agents.x-k8s.io/v1beta1
kind: Sandbox
metadata:
  name: gvisor-sandbox
spec:
  podTemplate:
    spec:
      runtimeClassName: gvisor

      containers:
        - name: agent
          image: ubuntu:24.04
          command:
            - sleep
            - infinity
```

节点按下面的顺序启动容器。

```mermaid
sequenceDiagram
    participant SC as Sandbox Controller
    participant API as API Server
    participant K as Kubelet
    participant C as containerd
    participant S as runsc Shim
    participant G as gVisor Sentry

    SC->>API: Create Pod with RuntimeClass
    API-->>K: Scheduled Pod
    K->>K: Resolve Runtime Handler
    K->>C: CRI RunPodSandbox runsc
    C->>S: Start Runtime Shim
    S->>G: Initialize Sandbox
    K->>C: Create and Start Container
    C->>S: Start Workload
    S->>G: Run Application
```

以下运行时命令无需由 Sandbox Controller 直接执行。

```bash
runsc run ...
```

这些操作由节点的运行时体系负责。

### 13.3 使用 Kata Containers

使用 Kata 时，先注册对应的 RuntimeClass。

```yaml
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: kata
handler: kata
```

再在 Pod 模板中选择 kata 类。

```yaml
spec:
  podTemplate:
    spec:
      runtimeClassName: kata
```

实际的 handler 名称需要与集群中的 containerd 配置保持一致。

下图展示 Kata 的虚拟机边界。

```mermaid
flowchart TD
    A[Kubernetes Pod]
    B[containerd]
    C[Kata Shim]

    A --> B
    B --> C

    subgraph VM["Lightweight VM"]
        D[Guest Linux Kernel]
        E[Kata Agent]
        F[Container Process]

        D --> E
        E --> F
    end

    C -->|控制通道| E
    C --> G[Hypervisor]
    G --> D
    G --> H[KVM]
    H --> I[Host Linux Kernel]
```

### 13.4 是否可以使用 Firecracker

可以通过符合 Kubernetes CRI/RuntimeClass 集成方式的运行时方案间接使用 Firecracker，具体取决于节点运行时和虚拟化环境。

例如在相应版本及配置支持的情况下，使用基于 Firecracker 的 Kata 后端。

但 Agent Sandbox 本身没有要求 Controller 实现一套独立的 Firecracker API 管理逻辑。

如果已有一套直接操作 Firecracker REST API 的自研 MicroVM Manager，那么需要额外提供 Kubernetes 运行时集成，或者扩展编排层。

### 13.5 能否动态选择不同的运行时

可以在同一个集群中定义多个不同的 SandboxTemplate。

```mermaid
flowchart TD
    A[Agent Platform]

    A --> B[普通任务]
    A --> C[不可信代码]
    A --> D[强隔离任务]

    B --> E[Default Template]
    C --> F[gVisor Template]
    D --> G[Kata Template]

    E --> H[Default WarmPool]
    F --> I[gVisor WarmPool]
    G --> J[Kata WarmPool]

    H --> K[runc Nodes]
    I --> L[runsc Nodes]
    J --> M[Kata Nodes]
```

例如：

| Template         | RuntimeClass | 使用场景     |
| ---------------- | ------------ | ------------ |
| trusted-python   | 默认运行时   | 可信内部任务 |
| untrusted-python | gvisor       | 外部生成代码 |
| isolated-linux   | kata         | 强隔离环境   |

**底层运行时的安装和能力由集群运维决定，运行时的选择可以在创建 Sandbox 时通过 PodSpec 或预先定义好的模板完成。**

已经运行的 Pod 无法原地切换 RuntimeClass。

## 十四、NetworkPolicy 与安全隔离

仅仅使用 Sandbox CRD 并不能保证不可信代码的安全。

实际隔离需要多个层次共同完成。

```mermaid
flowchart TD
    A[Untrusted Agent Code]

    A --> B[Runtime Isolation]
    A --> C[Network Isolation]
    A --> D[Resource Isolation]
    A --> E[Identity Isolation]

    B --> F[gVisor / Kata]
    B --> G[Seccomp / Capabilities]

    C --> H[NetworkPolicy]
    C --> I[Egress Control]

    D --> J[Cgroups]
    D --> K[ResourceQuota]

    E --> L[ServiceAccount]
    E --> M[RBAC]
```

### 14.1 Template Controller 的作用

[sandboxtemplate_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxtemplate_controller.go)

SandboxTemplate Controller 的一个重要职责是管理模板级别的 NetworkPolicy。

在当前版本中，Template 的网络策略管理默认使用 `Managed`。

省略自定义网络规则时，默认策略的设计目标如下。

- 入站流量限制到 Sandbox Router。
- 出站允许访问公共互联网。
- 限制内部私有地址和云平台元数据服务等目标。

这些行为需要支持并正确执行 NetworkPolicy 的 CNI 才能生效。

另外，独立创建的核心 Sandbox 并不会自动获得所有 Template 扩展层的网络策略，需要单独设计。

### 14.2 推荐的安全配置

下面是受管模板的配置片段。示例镜像名为占位符，实际镜像须支持非 root 用户，集群须提供对应的 RuntimeClass。

```yaml
podTemplate:
  spec:
    runtimeClassName: gvisor

    automountServiceAccountToken: false

    securityContext:
      runAsNonRoot: true
      seccompProfile:
        type: RuntimeDefault

    containers:
      - name: agent
        image: my-nonroot-agent-runtime:v1

        securityContext:
          allowPrivilegeEscalation: false
          capabilities:
            drop:
              - ALL

        resources:
          limits:
            cpu: '2'
            memory: 4Gi
```

平台还要配合以下措施。

- Namespace 隔离。
- ResourceQuota。
- LimitRange。
- Pod Security Admission。
- 限制 HostPath、HostNetwork、特权容器。
- 网络出口代理和域名访问控制。
- Router 身份验证和授权。
- 短期凭证管理。

一个特别值得注意的问题是，允许普通租户任意创建带有完整 PodSpec 的 Sandbox，可能授予其非常宽泛的工作负载创建能力。

在多租户平台中，建议由平台管理员维护 Template 和 WarmPool，普通用户仅获得受限制的 Claim 申请权限。

## 十五、Sandbox 的存储是如何实现的

### 15.1 默认容器存储

下图以使用 OverlayFS Snapshotter 的普通容器为例。

```mermaid
flowchart TD
    A[Sandbox Process]
    B[Container RootFS]

    A --> B

    B --> C[OverlayFS Merged]

    C --> D[Writable UpperDir]
    C --> E[Read-only LowerDirs]

    E --> F[OCI Image Layers]

    D --> G[Container Changes]
```

假设 Agent 向容器可写层写入一个文件。

```bash
echo hello > /tmp/result.txt
```

这个文件通常进入容器可写层。

当对应容器被重新创建时，不能依赖原有可写层继续存在。

### 15.2 使用 PVC

Sandbox 支持 `volumeClaimTemplates`。

```yaml
apiVersion: agents.x-k8s.io/v1beta1
kind: Sandbox
metadata:
  name: persistent-sandbox
spec:
  podTemplate:
    spec:
      containers:
        - name: python
          image: python:3.12-slim
          command:
            - sleep
            - infinity

          volumeMounts:
            - name: workspace
              mountPath: /workspace

  volumeClaimTemplates:
    - metadata:
        name: workspace
      spec:
        accessModes:
          - ReadWriteOnce
        resources:
          requests:
            storage: 10Gi
```

Controller 会创建一个名称类似下面的 PVC：

```text
workspace-persistent-sandbox
```

下图展示容器写入工作区时的存储路径。

```mermaid
flowchart TD
    A[Sandbox]

    A --> B[Pod]
    A --> C[PVC]

    B --> D[Container RootFS]
    B --> E[Workspace Mount]

    D --> F[Temporary Writable Layer]

    E --> C
    C --> G[PersistentVolume]
    G --> H[CSI Driver]

    H --> I[Cloud Disk]
    H --> J[Ceph]
    H --> K[Distributed File System]
```

在这个例子中，数据能否保留取决于写入位置。

```bash
echo hello > /workspace/result.txt
```

文件写入持久化存储。

Pod 重建后，只要对应的 PVC 和底层数据仍然存在，新 Pod 就可以重新挂载并访问之前的数据。

## 十六、暂停、恢复与 Checkpoint 的区别

把正在运行的测试暂停后再恢复，文件和进程会回到哪一步？

### 16.1 如何暂停 Sandbox

将 Sandbox 的运行模式改为 Suspended。

```yaml
spec:
  operatingMode: Suspended
```

对上一章的持久化示例执行以下命令。

```bash
kubectl patch sandbox persistent-sandbox \
  --type=merge \
  -p '{"spec":{"operatingMode":"Suspended"}}'
```

确认暂停完成后再恢复。

```bash
kubectl wait --for=condition=Suspended sandbox/persistent-sandbox --timeout=180s
kubectl patch sandbox persistent-sandbox \
  --type=merge \
  -p '{"spec":{"operatingMode":"Running"}}'
```

### 16.2 底层发生了什么

```mermaid
sequenceDiagram
    participant U as User
    participant SC as Sandbox Controller
    participant P as Pod
    participant V as PVC

    U->>SC: OperatingMode Suspended
    SC->>P: Delete Pod
    P->>V: Unmount Volume
    P-->>SC: Terminated

    Note over SC,V: Sandbox CR 和 PVC 继续保留

    U->>SC: OperatingMode Running
    SC->>P: Create New Pod
    P->>V: Mount Existing PVC
    P-->>SC: Ready
```

这里一定要注意。

**Agent Sandbox 当前核心的 Suspend/Resume 是终止并重新创建 Pod，配合持久化存储恢复文件数据。**

它没有自动保存进程内存、寄存器、线程栈和整个虚拟机运行状态。

### 16.3 与真正的 Checkpoint/Restore 对比

| 状态 | Agent Sandbox Suspend + PVC | CRIU | MicroVM Snapshot |
| --- | --- | --- | --- |
| 工作空间文件 | 支持 | 需要配合文件系统 | 需要配合磁盘快照 |
| 进程内存 | 不保留 | 支持 | 支持 |
| CPU 寄存器 | 不保留 | 支持 | 支持 |
| Python 变量 | 不保留 | 可恢复 | 可恢复 |
| 后台进程 | 不保留 | 可恢复 | 可恢复 |
| 打开的文件描述符 | 不保留 | 部分支持 | 可恢复虚拟机内部状态 |
| 网络连接 | 不保留 | 有条件支持 | 需要额外处理 |
| 恢复后继续执行原指令 | 不支持 | 支持 | 支持 |

下面的计数器把状态保存在进程内存中。

```python
import time

counter = 0

while True:
    counter += 1
    print(counter)
    time.sleep(1)
```

假设计数器已经到达 100。

```text
counter = 100
```

此时暂停。

#### Agent Sandbox Suspend

```mermaid
flowchart TD
    A[Counter = 100]
    B[Delete Pod]
    C[Release Memory]
    D[Create New Pod]
    E[Restart Python]
    F[Counter = 0]

    A --> B --> C --> D --> E --> F
```

#### 真正的 Checkpoint / Restore

```mermaid
flowchart TD
    A[Counter = 100]
    B[Freeze Process or VM]
    C[Save Memory and CPU State]
    D[Snapshot Storage]
    E[Restore Execution State]
    F[Counter = 101]

    A --> B --> C --> D --> E --> F
```

例如，训练平台可能希望完成下面这组操作。

- Rollout 执行到第 30 步。
- 保存当前完整执行环境。
- 从第 30 步恢复多个分支。
- 修改 Prompt。
- 继续执行不同的策略。
- 比较最终 Reward。

那么仍需要在 Agent Sandbox 基础之上增加 Checkpoint/Restore、文件系统快照以及 Agent Harness 状态管理能力。

## 十七、Sandbox 生命周期与自动回收

对于大规模 Sandbox 服务，自动回收非常重要。

否则异常退出的 Agent 可能持续占用大量资源。

### 17.1 定时回收

用绝对时间设置回收期限，操作前请换成未来的 UTC 时间。

```yaml
spec:
  shutdownTime: '2027-01-01T12:00:00Z'
  shutdownPolicy: Delete
```

核心 Sandbox 的策略包括：

| 策略     | 行为                                                  |
| -------- | ----------------------------------------------------- |
| `Delete` | 到期后删除 Sandbox                                    |
| `Retain` | 到期后保留 Sandbox 对象，终止其运行资源，保留相应 PVC |

Claim 在 lifecycle 中独立配置期限和回收策略。

```yaml
spec:
  warmPoolRef:
    name: python-pool

  lifecycle:
    shutdownTime: '2027-01-01T12:00:00Z'
    shutdownPolicy: Delete
```

Claim 还具有 `ttlSecondsAfterFinished` 等生命周期能力。

### 17.2 生命周期状态

以下为概念性状态图。源码实际使用 Kubernetes Conditions 表达多个状态维度。

```mermaid
stateDiagram-v2
    [*] --> Pending

    Pending --> Provisioning
    Provisioning --> Ready

    Ready --> Suspending
    Suspending --> Suspended

    Suspended --> Provisioning

    Ready --> Finished
    Ready --> Expired
    Suspended --> Expired

    Provisioning --> Failed

    Failed --> Provisioning: Recreate
    Failed --> Finished: Retain

    Finished --> Deleted
    Expired --> Deleted
    Expired --> Retained

    Deleted --> [*]
```

还可以指定 Pod 失败后的处理策略。

```yaml
spec:
  failedPodPolicy: Recreate
```

| 策略       | Pod 进入 Failed 后的行为                |
| ---------- | --------------------------------------- |
| `Retain`   | 默认，保留失败 Pod 并暴露 Finished 条件 |
| `Recreate` | 删除受管失败 Pod，并按退避机制重新创建  |

对 Agentic RL 任务，启用自动重建前要先定义轨迹失效的条件。

失败的环境可能意味着本轮轨迹已经失效。自动重建环境后继续原有 rollout，可能把基础设施故障混入模型的训练数据。

### 17.3 Sandbox 使用完成会返回预热池吗

通常不会直接将已经使用过的 Sandbox 放回原池。

下图展示分配和补池的完整过程。

```mermaid
flowchart TD
    A[WarmPool]
    B[Clean Sandbox]
    C[Claim Adoption]
    D[Agent Execution]
    E[Delete Claim]
    F[Delete Used Sandbox]

    A --> B
    B --> C
    C --> D
    D --> E
    E --> F

    C --> G[WarmPool Detects Deficit]
    G --> H[Create New Clean Sandbox]
    H --> A

    style F fill:#fee2e2,stroke:#dc2626,color:#182230
    style H fill:#dcfce7,stroke:#16a34a,color:#182230
```

这是一个非常值得借鉴的设计。

用过的环境可能残留多种任务状态。

- 用户代码。
- API Token。
- 临时文件。
- 后台进程。
- 安装过的软件。
- 修改过的系统配置。

直接复用未经彻底清理的执行环境，容易导致任务之间相互污染。

后续如果使用可信的快照恢复机制，则可以考虑将环境恢复到已验证的干净初始状态后再复用。

## 十八、与 OpenSandbox、E2B、Firecracker 的关系

同一个平台可以从开发者接口、工作负载编排和底层虚拟化三个层次比较这些项目。

### 18.1 技术分层

```mermaid
flowchart TD
    subgraph L1["Agent 应用层"]
        A[Claude Code]
        B[Codex CLI]
        C[OpenHands]
        D[RL Rollout]
    end

    subgraph L2["Sandbox 产品与服务层"]
        E[E2B 风格 API]
        F[OpenSandbox]
        G[自研 Sandbox Service]
    end

    subgraph L3["工作负载编排层"]
        H[Kubernetes Agent Sandbox]
        I[其他 Pod Controller]
        J[自研 MicroVM Manager]
    end

    subgraph L4["容器与虚拟化层"]
        K[containerd]
        L[gVisor]
        M[Kata Containers]
        N[Firecracker]
    end

    subgraph L5["操作系统与硬件层"]
        O[Linux Kernel]
        P[KVM]
    end

    A --> E
    B --> F
    C --> G
    D --> G

    E -.可选集成.-> H
    F -.可选集成.-> I
    G --> H
    G --> J

    H --> K
    I --> K

    K --> L
    K --> M
    J --> N

    L --> O
    M --> P
    N --> P
    P --> O
```

这是技术分层和可选集成关系图，并不表示这些项目之间全部存在现成的官方集成。

### 18.2 项目定位对比

| 维度 | Kubernetes Agent Sandbox | OpenSandbox | Firecracker |
| --- | --- | --- | --- |
| 核心定位 | K8s 原生工作负载编排 | Sandbox 服务平台 | MicroVM 虚拟化 |
| 核心抽象 | CRD | Sandbox API | MicroVM |
| Kubernetes 依赖 | 必须 | 取决于后端 | 不必须 |
| 调度 | Kubernetes Scheduler | 取决于部署方案 | 需要上层实现 |
| 运行时隔离 | 委托 RuntimeClass | 委托底层运行时 | KVM 虚拟化 |
| 预热管理 | WarmPool | 取决于后端和版本 | 需要上层实现 |
| SDK | 有 | 有 | 提供底层接口和 SDK |
| 持久化 | PVC | 取决于后端 | 虚拟磁盘 |
| 内存快照 | 核心 API 未提供完整能力 | 取决于底层实现 | 原生快照能力 |

设计平台时，各层可以分别借鉴下面的机制。

- **Agent Sandbox** 的 Kubernetes 资源模型和 Controller 设计。
- **OpenSandbox** 的服务 API、SDK 和运行环境接入设计。
- **E2B** 的开发者使用体验。
- **Firecracker** 的虚拟化和快照设计。
- **gVisor** 的轻量级系统调用隔离能力。

## 十九、从 Agentic RL 的角度重新设计基础设施

下文给出一个自研方案。Kubernetes Agent Sandbox 承担工作负载编排，平台负责租户配额、会话、轨迹和检查点。

### 19.1 训练平台的整体架构

```mermaid
flowchart TD
    subgraph Training["训练层"]
        A[AReaL / RL Framework]
        B[SGLang]
        C[Rollout Manager]

        A --> C
        C <--> B
    end

    subgraph Harness["Agent Harness"]
        D[OpenHands]
        E[mini-SWE-agent]
        F[Codex CLI]
        G[Custom Agent]
    end

    subgraph Platform["自研 Sandbox Platform"]
        H[Sandbox SDK]
        I[Sandbox API Server]
        J[Quota / Scheduler]
        K[Session Manager]
        L[Checkpoint Manager]
    end

    subgraph Orchestration["Kubernetes Agent Sandbox"]
        M[SandboxClaim]
        N[SandboxWarmPool]
        O[Sandbox]
        P[Sandbox Controller]
    end

    subgraph Runtime["执行环境"]
        Q[gVisor Pod]
        R[Kata Pod]
        S[Runtime Server]
    end

    subgraph Storage["存储与数据"]
        T[Distributed FS]
        U[Snapshot Store]
        V[Trajectory Store]
    end

    C --> D
    C --> E
    C --> F
    C --> G

    D --> H
    E --> H
    F --> H
    G --> H

    H --> I
    I --> J
    I --> K
    I --> L

    J --> M
    M --> N
    M --> O
    N --> O

    O --> P

    P --> Q
    P --> R

    Q --> S
    R --> S

    K --> S
    S --> T

    L --> U
    C --> V
```

其中 Checkpoint Manager 和快照操作属于建议增加的自研能力。

### 19.2 对上层提供统一 SDK

例如希望最终能够提供如下使用体验。

以下是建议设计的自研 SDK 接口，并非 Agent Sandbox 官方现有 API。

```python
sandbox = await Sandbox.create(
    template="swe-django-v1",
    cpu=2,
    memory="4Gi",
    timeout=3600,
)

result = await sandbox.commands.run(
    "pytest tests/"
)

await sandbox.files.write(
    "/workspace/config.json",
    content,
)

checkpoint = await sandbox.checkpoint()

branch_a = await checkpoint.restore()
branch_b = await checkpoint.restore()

await sandbox.kill()
```

底层可以将不同操作映射到不同组件。

| SDK 操作         | 底层实现                |
| ---------------- | ----------------------- |
| `create()`       | 创建 SandboxClaim       |
| `get()`          | 查询 Claim 和 Sandbox   |
| `commands.run()` | Runtime Server          |
| `files.write()`  | Runtime Server          |
| `pause()`        | OperatingMode=Suspended |
| `resume()`       | OperatingMode=Running   |
| `kill()`         | 删除 Claim 或 Sandbox   |
| `checkpoint()`   | 自研 Checkpoint Manager |
| `restore()`      | 快照后端与自研控制器    |
| `fork()`         | 快照克隆与独立环境创建  |

## 二十、它能否支撑 Rollout 分支与轨迹恢复

回到开头的任务。模型已经在第 20 步定位了缺陷，现在要让三条分支从同一个起点继续执行。

```mermaid
flowchart TD
    A[初始化 Sandbox]
    B[分析 Repository]
    C[定位 Bug]
    D[Checkpoint at Step 20]

    A --> B
    B --> C
    C --> D

    D --> E[Restore Branch A]
    D --> F[Restore Branch B]
    D --> G[Restore Branch C]

    E --> H[修改方案 A]
    F --> I[修改方案 B]
    G --> J[修改方案 C]

    H --> K[Verifier]
    I --> L[Verifier]
    J --> M[Verifier]

    K --> N[Reward 1.0]
    L --> O[Reward 0.5]
    M --> P[Reward 0.0]
```

为了完成这个目标，至少需要保存四类状态。

| 状态 | 内容 | 推荐实现 |
| --- | --- | --- |
| 文件系统状态 | 源码、依赖、修改内容 | CSI Snapshot、分布式 FS、CoW |
| 运行时状态 | 进程、内存、线程 | CRIU、MicroVM Snapshot |
| Agent 状态 | Prompt、消息历史、工具调用 | Harness State Store |
| Rollout 状态 | Step、采样参数、模型版本、Reward 信息 | Trajectory Store |

Agent Sandbox 当前主要提供的是执行环境的生命周期编排，以及接入持久化存储的机制。

可以设计一个新的扩展资源来描述检查点。

```yaml
apiVersion: infra.example.io/v1alpha1
kind: SandboxCheckpoint
metadata:
  name: rollout-001-step-20
spec:
  sandboxRef:
    name: rollout-001

  includeMemory: true
  includeFilesystem: true

  trajectoryRef:
    name: trajectory-001

  step: 20
```

就可以进一步设计一个独立的 Checkpoint Controller。

这属于自研扩展方案。

```mermaid
flowchart TD
    A[SandboxCheckpoint CRD]
    B[Checkpoint Controller]

    A --> B

    B --> C[Runtime Snapshot Adapter]
    B --> D[Filesystem Snapshot Adapter]
    B --> E[Harness State Adapter]

    C --> F[MicroVM / CRIU]
    D --> G[CSI / Distributed FS]
    E --> H[Trajectory Database]

    F --> I[Checkpoint Manifest]
    G --> I
    H --> I

    I --> J[Restore Controller]
    J --> K[New Sandbox]
```

真正的技术难点还包括三个状态之间的一致性、外部服务副作用、恢复后的身份更新，以及运行时是否能在目标节点恢复快照。

## 二十一、如何在本地部署学习

建议先在独立的测试集群中使用默认运行时观察 Controller 行为，后续再接入 gVisor 和 Kata。安装清单会修改集群级资源，先检查当前上下文。

项目要求 Kubernetes 1.25 及以上，并建议使用 1.29 及以上版本，以确保 CRD CEL 校验能力稳定可用。

### 21.1 安装项目

```bash
kubectl config current-context
export VERSION=v1.0.14

kubectl apply -f \
  "https://github.com/kubernetes-sigs/agent-sandbox/releases/download/${VERSION}/sandbox-with-extensions.yaml"
```

### 21.2 查看 CRD

```bash
kubectl get crd | grep sandbox
```

检查是否包含下面四种 CRD。

```text
sandboxes.agents.x-k8s.io

sandboxclaims.extensions.agents.x-k8s.io

sandboxtemplates.extensions.agents.x-k8s.io

sandboxwarmpools.extensions.agents.x-k8s.io
```

再核对已安装版本的字段。

```bash
kubectl explain sandbox.spec

kubectl explain sandboxclaim.spec

kubectl explain sandboxwarmpool.spec

kubectl explain sandboxtemplate.spec
```

### 21.3 观察资源分配过程

把第 10 章的三个清单依次保存为 `template.yaml`、`warmpool.yaml` 和 `claim.yaml`。在同一个独立测试命名空间中执行，确保没有同名资源。

```bash
kubectl apply -f template.yaml

kubectl apply -f warmpool.yaml
kubectl wait --for=jsonpath='{.status.readyReplicas}'=3 sandboxwarmpool/python-pool --timeout=300s
```

持续观察 Sandbox 的变化。

```bash
kubectl get sandboxes -w
```

另开一个终端观察 Pod。

```bash
kubectl get pods -w
```

先按下一节记录申请前的 UID，再在另一个终端提交 Claim。

```bash
kubectl apply -f claim.yaml
kubectl wait --for=condition=Ready sandboxclaim/rollout-001 --timeout=300s
```

从 Claim 状态读取分配结果。

```bash
SANDBOX_NAME=$(kubectl get sandboxclaim rollout-001 \
  -o jsonpath='{.status.sandbox.name}')

echo "$SANDBOX_NAME"
```

核对 Sandbox 的所有权。

```bash
kubectl get sandbox "$SANDBOX_NAME" \
  -o jsonpath='{.metadata.ownerReferences}'
```

### 21.4 验证 Pod 是否发生重建

在创建 Claim 前后分别记录 Sandbox 和 Pod 的身份。

```bash
kubectl get sandboxes -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,OWNER:.metadata.ownerReferences[*].kind'
kubectl get pods \
  -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,IP:.status.podIP,NODE:.spec.nodeName'
```

对照两次输出，重点检查以下变化。

- 被分配的 Pod UID 是否保持不变。
- Pod IP 是否保持不变。
- Sandbox OwnerReference 是否从 WarmPool 变成 Claim。
- WarmPool 是否补充了新的 Sandbox。
- 删除 Claim 后，已使用实例是否被回收。

如果 Sandbox 的所有者变成 Claim，而它和原 Pod 的 UID 都没有改变，说明任务接管了原实例。新出现的 Pod 若对应仍归 WarmPool 所有的 Sandbox，就属于补池。

以上 YAML 和命令依据 v1.0.14 源码及文档整理，本次没有在实际 Kubernetes 集群中部署验证。

## 二十二、推荐的源码阅读顺序

将源码检出到本文分析的版本。

```bash
git clone https://github.com/kubernetes-sigs/agent-sandbox.git

cd agent-sandbox

git checkout v1.0.14
```

建议按下面的顺序阅读。

| 顺序 | 源码 | 重点 |
| --- | --- | --- |
| 1 | [api/v1beta1/sandbox_types.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/api/v1beta1/sandbox_types.go) | Sandbox 数据模型 |
| 2 | [controllers/sandbox_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/controllers/sandbox_controller.go) | Pod、PVC、Service 协调 |
| 3 | [sandboxtemplate_types.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxtemplate_types.go) | 模板和安全策略 |
| 4 | [sandboxwarmpool_types.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxwarmpool_types.go) | 预热池数据模型 |
| 5 | [sandboxwarmpool_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go) | 补池、批量创建、版本更新 |
| 6 | [sandboxclaim_types.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxclaim_types.go) | 资源申请模型 |
| 7 | [sandboxclaim_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go) | 接管、分配、并发控制 |
| 8 | [sandboxtemplate_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxtemplate_controller.go) | 模板级网络策略 |
| 9 | [sandbox-router](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14/sandbox-router) | 数据面路由 |
| 10 | [clients](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14/clients) | SDK 接入 |
| 11 | [configuration.md](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/docs/configuration.md) | 高并发和性能调优 |

## 二十三、总结

整个 Agent Sandbox 项目的核心，可以归纳为以下技术。

| 核心技术           | 解决的问题             |
| ------------------ | ---------------------- |
| CRD                | 定义标准化 Sandbox API |
| Controller Runtime | 声明式生命周期管理     |
| Singleton Pod      | 独立、有状态的执行环境 |
| OwnerReference     | 所有权管理和资源回收   |
| RuntimeClass       | 集成不同隔离运行时     |
| SandboxTemplate    | 标准化运行环境         |
| WarmPool           | 降低冷启动延迟         |
| Claim Adoption     | 接管已经运行的环境     |
| Optimistic Lock    | 保证并发分配的一致性   |
| Headless Service   | 稳定网络身份           |
| PVC                | 持久化工作空间         |
| NetworkPolicy      | 网络访问隔离           |
| Sandbox Router     | 高层执行接口路由       |
| Lifecycle          | 自动过期和资源释放     |

**Kubernetes Agent Sandbox 适合承担训练平台中单实例执行环境的编排与分配。**

评估它能否支撑具体的训练任务时，可以优先验证四个问题。

1. **SandboxClaim 与 WarmPool 的所有权转移机制。** 如何在大规模并发申请下快速、正确地分配环境。
2. **Controller 的大规模性能优化。** 如何减少 API Server、etcd 和 Informer 的压力。
3. **RuntimeClass 与 gVisor、Kata 的集成。** 如何根据不同任务选择隔离级别。
4. **在现有资源模型之上扩展 Checkpoint、Restore 和 Fork。** 如何支持 Rollout 分支、轨迹重放和环境恢复。

回到第 20 步的三个分支，预热池能提前准备运行环境，PVC 能保留挂载目录里的文件。若任务只依赖源码和工具历史，可以先给每个分支准备独立的可写副本，恢复 Harness 状态并重启测试进程。若训练必须从某个运行中的进程继续，再评估内存快照、文件系统一致性和跨节点恢复的成本。
