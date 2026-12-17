---
title: Kubernetes Agent Sandbox 如何预热、分配和恢复执行环境？
description: 跟随一次 Django 修复任务，追踪 SandboxClaim 如何接管预热实例、控制器如何补池，以及怎样用 Pod UID 和工作区文件验证分配与恢复结果。
lang: zh-CN
publishedAt: '2026-12-17'
topics:
  - execution-environments
  - state-recovery
sources:
  - label: kubernetes-sigs/agent-sandbox
    url: https://github.com/kubernetes-sigs/agent-sandbox
    revision: v1.0.14
  - label: Agent Sandbox · 版本说明
    url: https://github.com/kubernetes-sigs/agent-sandbox/releases/tag/v1.0.14
    revision: v1.0.14
  - label: Agent Sandbox · 官方文档
    url: https://agent-sandbox.sigs.k8s.io/docs/
---

一次沙箱申请完成后，集群里多了一个 Pod。这个新 Pod 是交给 Agent 的执行环境，还是控制器为补足预热池创建的备用实例？沿着 Sandbox 的所有者记录和 Pod UID，就能查清这次分配走了哪条路径。

本文依据 [v1.0.14 源码](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14) 和 v1beta1 API 整理。实验清单经过静态检查，未在真实集群部署。文中的耗时均为计算示例。

**阅读路线**　先读第 1–4 节理解控制器如何创建一个环境，再读第 5–8 节理解访问、预热和并发分配。第 9–11 节解释隔离、存储与恢复边界。第 12 节可单独作为实验手册，第 13–16 节讨论平台选型、RL 扩展和源码阅读。

## 1. 从一次 SWE-bench 任务开始

假设同一台训练集群要同时运行 Django 修复任务、Go 编译任务和 Terminal-Bench 任务。一个 Django rollout 可能先检查仓库，再修改文件、启动后台服务、执行测试，最后交给 Verifier。模型思考期间，环境仍要保留前面操作的结果。

```mermaid
flowchart TD
    T[RL 训练框架] --> R[Rollout Manager]
    R --> H[Agent Harness]
    H <-->|动作与观察| M[模型推理]
    H --> A[Django Sandbox]
    H --> B[Go Sandbox]
    H --> C[Terminal Sandbox]
    A --> V[Verifier]
    B --> V
    C --> V
    V -->|Reward 与轨迹| T
```

例如同一个 Agent 在几轮对话中依次执行以下操作。

```bash
git clone https://github.com/django/django.git /workspace/django
cd /workspace/django
python -m pip install -e .
echo test > /workspace/result.txt
```

下一步工具调用要能读到文件。若每轮都新开 Shell，即便 Pod 没变，工作目录和 Shell 局部变量也未必保留。Harness 应显式传入 cwd，或使用能维护会话的执行服务。**环境身份、进程会话和持久化数据是三个不同的问题。**

Kubernetes SIG Apps 下的 Agent Sandbox 提供声明式 API，管理具有独立身份的单实例工作负载。运行中的一个 Sandbox 通常对应一个 Pod，Pod 可以有多个容器。运行时隔离由节点提供，模型调用、轨迹采集和奖励计算由上层负责。

### 为什么不直接用现有负载

| 对象 | 管理目标 | 在 Agent 场景中还要处理什么 |
| --- | --- | --- |
| Pod | 一个调度与运行单元 | 外部负责重建、申请、回收、稳定寻址 |
| Deployment | 一组通常可替换的副本 | 同一任务需定向访问特定实例，普通负载均衡不满足 |
| StatefulSet | 有序且有稳定身份的副本 | 单副本可用，但独立租期、模板申请和池化仍需开发 |
| Job | 运行到任务完成 | 适合一次性验证，交互式环境通常会跨多次命令持续存在 |
| Sandbox | 一个有独立生命周期的执行环境 | 可选接入模板、预热、申请与执行接口 |

```mermaid
flowchart TD
    API[Kubernetes API] --> D[Deployment]
    API --> S[StatefulSet]
    API --> J[Job]
    API --> X[Sandbox CR]
    D --> RS[ReplicaSet]
    RS --> DP[可替换副本]
    S --> SP[带序号的 Pod]
    J --> JP[任务 Pod]
    X --> P[单实例 Pod]
    X --> V[可选 PVC]
    X --> N[可选 Headless Service]
```

## 2. 核心架构与四类 API

图中的控制器均通过 API Server 观察和修改对象。箭头表示逻辑依赖，省略重复的 API 请求。各 Controller 是协调职责的划分，不意味着必须部署四个独立进程。

```mermaid
flowchart TD
    U[Agent Harness / SDK / kubectl] --> API[Kubernetes API Server]
    subgraph EXT[扩展资源与控制器]
        C[SandboxClaim] --> CC[Claim Controller]
        W[SandboxWarmPool] --> WC[WarmPool Controller]
        T[SandboxTemplate] --> TC[Template Controller]
        C -. warmPoolRef .-> W
        W -. sandboxTemplateRef .-> T
    end
    API --> C
    API --> W
    API --> T
    API -->|直接创建| S[Sandbox]
    CC -->|接管或冷创建| S
    WC -->|预创建与补池| S
    TC --> NP[NetworkPolicy]
    subgraph CORE[核心工作负载]
        S --> SC[Sandbox Controller]
        SC --> P[Pod]
        SC --> PVC[PVC]
        SC --> SV[Headless Service]
    end
    NP -. 选择 Pod .-> P
    PVC -. 挂载 .-> P
    SV -. 选择后端 .-> P
    P --> K[Scheduler 与 Kubelet]
    K --> CRI[containerd / CRI-O]
    CRI --> R[runc]
    CRI --> G[gVisor]
    CRI --> KA[Kata Containers]
```

| 资源 | API Group | 关键字段 | 使用者 |
| --- | --- | --- | --- |
| Sandbox | `agents.x-k8s.io/v1beta1` | `podTemplate`、`operatingMode`、`volumeClaimTemplates`、`service` | 直接使用者或扩展控制器 |
| SandboxTemplate | `extensions.agents.x-k8s.io/v1beta1` | Pod 模板、网络及参数注入策略 | 平台管理员 |
| SandboxWarmPool | 同上 | `replicas`、`sandboxTemplateRef.name`、`updateStrategy` | 容量管理方 |
| SandboxClaim | 同上 | `warmPoolRef.name`、`lifecycle`、`status.sandbox.name` | SDK 或任务调度器 |

**两种入口。** 学习 Pod 生命周期可以直接创建 Sandbox。平台化时由管理员定义 Template 和 WarmPool，任务只提交 Claim。v1.0.14 中 WarmPool 的 Go 字段名为 `TemplateRef`，序列化为 YAML 时必须使用 `spec.sandboxTemplateRef`。Claim 指向同命名空间中的池。池允许设置零个预热副本，适合需要统一申请接口但暂时不想预留空闲计算资源的场景。

```mermaid
flowchart TD
    C[Claim rollout-001] -->|warmPoolRef| W[python-pool]
    W -->|sandboxTemplateRef| T[python-template]
    W -->|预创建| A[Sandbox A]
    W -->|预创建| B[Sandbox B]
    C -. 接管 A 后成为其控制器所有者 .-> A
    A --> PA[Pod A]
    B --> PB[Pod B]
```

图中虚线表示随后发生的所有权变化。一个 Sandbox 同一时刻只能有一个控制器所有者。模板引用表达配置来源，OwnerReference 表达资源生命周期关系，两者作用不同。

## 3. 从创建 Sandbox 到 Ready

最小示例使用普通 Python 镜像，显式开启 Service。保存为 `sandbox.yaml`，在安装 CRD 后执行 `kubectl apply -f sandbox.yaml`。

```yaml
apiVersion: agents.x-k8s.io/v1beta1
kind: Sandbox
metadata:
  name: python-sandbox
spec:
  operatingMode: Running
  service: true
  podTemplate:
    spec:
      containers:
        - name: python
          image: python:3.12-slim
          command: ['sleep', 'infinity']
          resources:
            requests: { cpu: '1', memory: 1Gi }
            limits: { cpu: '2', memory: 2Gi }
```

```mermaid
sequenceDiagram
    participant U as User
    participant A as API Server
    participant C as Sandbox Controller
    participant S as Scheduler
    participant K as Kubelet
    U->>A: 创建 Sandbox
    A-->>C: Watch 事件
    C->>A: 读取期望状态
    C->>A: 按需创建 PVC
    C->>A: 创建 Pod 和可选 Service
    A-->>S: 未调度的 Pod
    S->>A: 绑定节点
    A-->>K: Pod 已分配
    K->>K: 经 CRI 准备网络和容器并启动
    K->>A: 更新 Pod 状态
    A-->>C: Pod 事件
    C->>A: 写回 Sandbox Conditions
    U->>A: 查询 Ready
```

```bash
kubectl get sandboxes,pods,services
kubectl wait --for=condition=Ready sandbox/python-sandbox --timeout=180s
kubectl get sandbox python-sandbox -o yaml
kubectl exec -it python-sandbox -- bash
```

Pod 被调度后，kubelet 通过 CRI 发起 `RunPodSandbox`、`CreateContainer` 和 `StartContainer` 等操作。CRI 的 PodSandbox 是运行时为 Pod 准备的隔离执行环境，与本文的 Sandbox CR 分属不同层。即使没有安装本项目，kubelet 也会使用 CRI PodSandbox。

### Ready 到底保证了什么

核心控制器结合 Pod Ready、至少一个 Pod IP、所需 Service 是否存在以及暂停、过期、终止等状态计算 Ready。`PodScheduled` 反映调度，`Suspended` 反映暂停进度，`Finished` 反映终态。对 Claim 用户还要等待 Claim 的 Ready，并读取实际分配的 Sandbox 名称。

示例中 `sleep infinity` 只用于观察 Pod。它没有提供命令 API。正式镜像应启动兼容的执行服务，并配置能验证服务可用性的 readinessProbe。仅看容器 Running 无法证明依赖安装、仓库准备或工具接口已经完成。

## 4. Sandbox Controller 的内部实现

源码入口为 [sandbox_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/controllers/sandbox_controller.go)。Controller 使用 controller-runtime，`SetupWithManager` 注册主资源及受管 Pod、Service 等事件。一次事件只说明某个对象值得重新检查。Worker 根据 namespace/name 读取当前对象，重复计算差异。

```mermaid
flowchart TD
    A[API Server] -->|Watch| B[Informer Cache]
    B --> C[WorkQueue]
    C --> D[Reconcile Worker]
    D --> E[读取期望与实际状态]
    E --> F{需要修正吗}
    F -->|需要| G[创建或修改子资源]
    G --> A
    F -->|已一致| H[计算 Conditions]
    G --> H
    H --> I[按需更新 Status]
    I -. 定时或失败重试 .-> C
```

### 主调用链

```mermaid
flowchart TD
    A[Reconcile] --> B[读取 Sandbox 与检查过期]
    B -->|已过期| X[handleSandboxExpiry]
    B -->|有效| C[reconcileChildResources]
    C --> D[reconcilePVCs]
    D --> E[reconcilePod]
    E --> F[reconcileService]
    F --> G[computeConditions]
    G --> H[Ready / Scheduled]
    G --> I[Suspended / Finished]
    H --> J[updateStatus]
    I --> J
    X --> K[按策略保留或删除]
```

以下伪代码省略重试、指标、并发控制和过期重新入队等细节。

```go
func Reconcile(key NamespacedName) error {
    sb := getSandbox(key)
    if sb == nil { return nil }
    if isExpired(sb) { return handleExpiry(sb) }
    reconcilePVCs(sb)
    if sb.Spec.OperatingMode == "Suspended" {
        deleteOwnedPod(sb)
    } else {
        reconcilePod(sb)
    }
    reconcileService(sb)
    return updateStatus(sb, computeConditions(sb))
}
```

| 观察到的状态                      | 协调动作                           |
| --------------------------------- | ---------------------------------- |
| Running，目标 Pod 缺失且允许创建  | 根据模板创建 Pod                   |
| 已有 Pod 正常运行                 | 同步受管元数据并计算状态           |
| Suspended，仍有受管 Pod           | 发起删除并等待终止                 |
| 声明了尚未创建的 PVC              | 按模板创建并关联                   |
| service 为 true 或 false          | 创建维护或移除受管 Service         |
| 发现不属于当前 Sandbox 的同名对象 | 检查所有权并报告冲突，避免错误接管 |
| 到达 shutdownTime                 | 按 shutdownPolicy 执行过期处理     |

### 单实例、UID 与垃圾回收

控制器通过 `ctrl.SetControllerReference(sandbox, pod, r.Scheme)` 建立控制器所有权。直接创建的 Sandbox 没有上层 Claim。池内实例的所有者最初为 WarmPool，分配后变为 Claim。

```mermaid
flowchart TD
    C[已分配的 Claim] -->|控制器所有者| S[Sandbox]
    S -->|拥有| P[Pod]
    S -->|拥有| N[可选 Service]
    S -->|拥有| V[模板生成的 PVC]
    V -->|绑定| PV[PersistentVolume]
    PV -->|回收策略| D[存储后端]
```

资源名可以重复使用。例如同名 Sandbox 先后拥有 UID aaa 和 bbb。旧 Pod 即使标签中留有相同名称哈希，也不能被视为新实例。控制器检查 OwnerReference、UID 和已发现的 Pod 集合，对多个受管 Pod 等异常显式报告。v1.0.14 将受管 Service 路由切换到 Sandbox UID。名称哈希仍可用于筛选，UID 用于识别对象的具体生命周期。

删除 Claim 通常触发 Kubernetes 级联回收。删除 PVC 后，PV 和真实数据是否保留由回收策略及存储系统决定。对长期保留的研究结果，应先导出到独立存储。

## 5. 网络、SDK 与执行服务

### 5.1 Pod 如何获得 IP

Pod 网络由集群运行时和 CNI 准备。下面用传统 Linux Bridge 举例。Cilium、Calico、Terway 以及虚拟机运行时中的实际设备和转发方式会有差异。

```mermaid
flowchart TD
    subgraph NS[Pod 网络命名空间]
        A[Agent Process] --> E[eth0]
    end
    subgraph Host[主机网络命名空间]
        V[Host veth] --> B[cni0 Bridge]
        B --> R[主机路由与策略]
        R --> N[主机网卡]
    end
    E -->|veth pair| V
    N --> O[其他节点]
    N --> I[出口网关或公网]
```

### 5.2 地址稳定与连接稳定

Pod 从 `10.244.1.23` 重建为 `10.244.3.15` 后，原 IP 不再可靠。`spec.service: true` 请求创建 `clusterIP: None` 的 Headless Service。默认集群域下，可使用 `python-sandbox.default.svc.cluster.local`，实际应读取 `status.serviceFQDN`。集群域可以配置。

| service 取值 | v1.0.14 行为                       |
| ------------ | ---------------------------------- |
| true         | 创建并维护 Headless Service        |
| false        | 显式禁用并移除受管 Service         |
| 省略         | 兼容已有 Service，新实例不自动创建 |

```mermaid
sequenceDiagram
    participant E as EndpointSlice Controller
    participant D as CoreDNS
    participant A as Harness
    participant P as Sandbox Pod
    E-->>D: 经 Kubernetes Watch 同步端点
    A->>D: 查询 Service FQDN
    D-->>A: 返回可用的 Pod IP
    A->>P: 直连 Pod 端口
    P-->>A: 返回结果
```

典型路径不经过普通 ClusterIP 的 DNAT。Pod 重建后客户端仍需处理 DNS 缓存、重新解析和断线重连。执行命令超时时也不要直接重放有副作用的操作，应先核实请求是否已经执行。

### 5.3 控制面与数据面

一次 rollout 可能只申请和删除各一次，却执行数百次工具调用。控制面适合管理对象与租期，数据面适合处理频繁的命令、输出流和文件操作。

```mermaid
flowchart TD
    H[Agent Harness] --> SDK[Python / Go SDK]
    subgraph CP[控制面]
        API[API Server] --> C[Claim Controller]
        C --> SC[Sandbox Controller]
    end
    subgraph DP[数据面]
        R[可选 Sandbox Router] --> D[Pod 内执行服务]
        D --> CMD[Shell 与子进程]
        D --> FS[文件 API]
        D --> SE[会话管理]
    end
    SDK -->|申请 查询 删除| API
    SDK -->|HTTP 请求| R
    SDK -. 网络策略允许时直连 .-> D
    SC -. 管理承载服务的 Pod .-> D
```

[Python SDK](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14/clients/python/agentic-sandbox-client) 和 [Go SDK](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14/clients/go) 可以对接兼容的执行服务。例如持有已连接的 Python 客户端后，可以调用以下方法。

```python
result = sandbox.commands.run("python --version")
print(result.stdout)
```

容器运行时负责启动容器，如 containerd 调用 runc、runsc 或 Kata。Pod 内的应用层服务如 sandboxd 则接收命令请求、创建进程、访问工作区并返回 stdout、stderr 和退出码。两者都可能被称为 runtime，排错时要明确是哪一层。

### 5.4 Router 如何找到目标

[Sandbox Router](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/sandbox-router/README.md) 是可选的 Go 反向代理。它适合集中管理访问，尤其是客户端不能直接连接 Pod 的场景。以下展示典型请求头，不包含完整鉴权信息。

```http
X-Sandbox-ID: python-sandbox
X-Sandbox-Namespace: default
X-Sandbox-Port: 8888
```

```mermaid
flowchart TD
    A[SDK 或 Gateway] --> B[Router 校验请求和身份]
    B --> C{启用缓存且命中}
    C -->|是| D[解析当前实例的 Pod IP]
    C -->|否| E{允许 DNS 回退}
    E -->|允许且有 Service| F[解析 DNS]
    E -->|不允许或无法解析| X[拒绝或返回路由错误]
    D --> G[反向代理]
    F --> G
    G --> H[执行服务]
    H --> I[命令或文件操作]
```

缓存可按命名空间、名称与 UID 解析目标。没有单独 Service 的池化实例不能依靠 DNS 兜底。某些绑定 UID 的令牌模式在缓存未命中时会拒绝请求。v1.0.14 还将通过 `X-Sandbox-Pod-IP` 直接拨号的路径限制到回环地址，用于相应的本地场景。具体规则以 Router 文档为准。

Router 支持 TLS、mTLS、指标和追踪等能力。部署时要把调用方身份、目标实例、租户与授权绑定起来。仅提供可猜测的 Sandbox 名称不构成授权。

## 6. 预热池如何降低申请延迟

### 6.1 冷启动与预热命中

下面假设各阶段串行，以便解释延迟来源。真实集群可能有并行操作、镜像缓存和排队。

| 阶段              | 示例耗时 |
| ----------------- | -------: |
| API 和 Controller |   100 ms |
| 调度              |   200 ms |
| 镜像拉取          | 3,000 ms |
| 网络与容器初始化  |   300 ms |
| 依赖与环境初始化  | 2,000 ms |
| Readiness         |   500 ms |
| 合计              | 6,100 ms |

```mermaid
flowchart TD
    Q[申请环境] --> D{有合适的预热实例吗}
    D -->|无| A[创建 Sandbox 与 Pod]
    A --> B[调度 拉镜像 初始化运行时]
    B --> C[启动执行服务]
    D -->|有| E[选择候选实例]
    E --> F[转移 Sandbox 所有权]
    C --> G[等待 Ready]
    F --> G
    G --> H[开始任务]
```

预热将初始化提前到请求之前。它持续消耗 CPU 请求配额、内存、Pod IP、存储和节点容量。预热命中后仍有分配、鉴权、状态传播和任务初始化开销。

### 6.2 资源分配前后

假设 `python-pool` 的目标是 3 个空闲实例，池内已有 A、B、C。任务提交 `rollout-001`。控制器接管 A 后，B、C 仍归池所有，池异步补充 D。

```mermaid
flowchart TD
    subgraph BEFORE[分配之前]
        W1[WarmPool] --> A1[Sandbox A]
        W1 --> B1[Sandbox B]
        W1 --> C1[Sandbox C]
        A1 --> P1[Pod A]
    end
    subgraph AFTER[分配之后]
        CL[Claim 001] --> A2[Sandbox A]
        A2 --> P2[原 Pod A]
        W2[WarmPool] --> B2[Sandbox B]
        W2 --> C2[Sandbox C]
        W2 --> D2[新增 Sandbox D]
    end
    A1 -. 同一 Sandbox UID .-> A2
    P1 -. 正常接管时 Pod UID 不变 .-> P2
```

**接管的关键是修改 Sandbox 的所有权。** Pod 的所有者仍然是原 Sandbox。正常的接管流程不需要重新创建 Pod、重新拉取镜像或重新启动运行时。是否确实发生了热分配，最好比较申请前后的 Sandbox UID 与 Pod UID。

```mermaid
sequenceDiagram
    participant H as Harness
    participant A as API Server
    participant C as Claim Controller
    participant Q as Candidate Queue
    participant W as WarmPool Controller
    H->>A: 创建 Claim
    A-->>C: Claim 事件
    C->>Q: 根据命名空间和池选择候选
    Q-->>C: 返回 Sandbox A
    C->>A: 校验归属并带版本修改所有权
    A-->>C: 更新成功
    par 返回分配状态
        C->>A: 写入实际 Sandbox 名称与就绪条件
        H->>A: 等待 Claim Ready
    and 恢复库存
        A-->>W: 池成员变化
        W->>A: 补建 Sandbox D
    end
```

## 7. Claim Controller 的分配算法

阅读 [sandboxclaim_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go) 时，从 `getOrCreateSandbox` 进入，依次追踪 `getCandidate`、`adoptSandboxFromCandidates`、`completeAdoption` 和 `createSandbox`。

```mermaid
flowchart TD
    A[协调 Claim] --> B{已记录有效分配吗}
    B -->|是| C[校验归属与状态]
    B -->|否| D{需要启动时定制吗}
    D -->|是且策略允许| E[按模板冷创建]
    D -->|否| F[读取池候选队列]
    F --> G{候选状态}
    G -->|Ready| H[尝试接管]
    G -->|有 IP 尚未就绪| I[保留为后备候选]
    I --> H
    G -->|仍在等待 IP| J[宽限期内重试]
    J -->|重新检查| F
    J -->|超出宽限期| E
    G -->|池确实为空| E
    H -->|成功| C
    H -->|资源竞争| F
    E --> C
    C --> K[按实际状态更新 Claim Ready]
```

### 7.1 为什么先查已有分配

控制器可能在 Patch 成功后、Claim 状态写回前发生重启。重复协调必须尽可能识别已有归属，否则一次申请可能浪费多个环境。源码会检查状态和关联信息，并在缓存可能落后时执行权威读取。状态写回和所有权变更跨多个资源对象完成，需要处理部分成功。

### 7.2 并发竞争与 resourceVersion

以下是接管的概念伪代码。实际实现在修改前还要确认原所有者、候选有效性、模板和相关元数据。

```go
original := sandbox.DeepCopy()
removePreviousControllerReference(sandbox)
if err := controllerutil.SetControllerReference(claim, sandbox, scheme); err != nil {
    return err
}
patch := client.MergeFromWithOptions(original,
    client.MergeFromWithOptimisticLock{})
return client.Patch(ctx, sandbox, patch)
```

```mermaid
sequenceDiagram
    participant A as Claim A
    participant K as API Server
    participant B as Claim B
    A->>K: 读取候选 RV 100
    B->>K: 读取同一候选 RV 100
    A->>K: 带 RV 100 修改所有权
    K-->>A: 成功 返回新版本
    B->>K: 带旧 RV 100 修改所有权
    K-->>B: 409 Conflict
    B->>B: 重新读取或改选候选
```

RV 数字仅为示意，客户端应把 resourceVersion 视为不透明值。内存队列提升选择效率，API Server 的版本检查阻止旧读取覆盖新所有权。遇到冲突后要重新判断对象是否仍属于原池。

### 7.3 哪些请求会绕过预热池

源码中的关键判断如下。

```go
func claimForcesColdStart(claim *extensionsv1beta1.SandboxClaim) bool {
    return len(claim.Spec.Env) > 0 ||
        len(claim.Spec.VolumeClaimTemplates) > 0
}
```

Template 默认禁止这些 Claim 级定制。即便管理员允许，追加启动环境变量或 PVC 模板也会走冷创建。已运行容器的启动环境和常规卷挂载不能靠改标签原地重配。

对于 `TASK_ID`、`REPO_URL`、`BASE_COMMIT` 等任务输入，可在通用环境就绪后通过受控接口写入任务配置，或在单次命令执行时传入受支持的参数。对必须在进程启动前生效的配置，选择独立模板或接受冷启动。

```mermaid
flowchart TD
    T[模板内预装通用依赖] --> P[预热池]
    P --> C[Claim 分配]
    C --> S[执行服务接收任务配置]
    S --> W[准备独立工作区]
    W --> V{版本与依赖校验}
    V -->|通过| R[执行 Rollout]
    V -->|失败| X[记录环境错误并回收]
```

短期凭证应限定到任务和最小权限，避免预热镜像内出现每个任务的秘密。需要严格隔离的任务还应限制可写路径、外部访问和任务输入来源。

## 8. WarmPool Controller 如何补池和更新

[WarmPool Controller](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go) 的主要入口是 `reconcilePool`。它读取模板，筛选有效成员并根据差额决定创建或删除。`status.replicas` 与 `status.readyReplicas` 应分别观察，已经创建的实例可能仍在启动。

```mermaid
flowchart TD
    A[读取模板与池成员] --> B[过滤失效 已分配或需替换的实例]
    B --> C[结合未观察到的创建删除操作]
    C --> D{有效数量与期望比较}
    D -->|少| E[限速并分批创建]
    D -->|多| F[删除多余池成员]
    D -->|相等| G[继续观察就绪情况]
    E --> H[更新池状态]
    F --> H
    G --> H
```

目标 100、有效成员 80 且没有进行中的补池操作时，缺口为 20。若池目标 10 而瞬间有 100 个 Claim，剩余请求可能走冷创建。**replicas 表示池内目标库存，不是业务并发上限。** 应用并发、队列、ResourceQuota 和调度容量需要独立设计。

| 技术                      | 工程作用                                 |
| ------------------------- | ---------------------------------------- |
| Candidate Queue、字段索引 | 降低按池检索候选的成本                   |
| Informer Cache            | 减少频繁读 API Server                    |
| Expectations              | 记录操作已发出但 Watch 尚未确认的数量    |
| Slow Start Batch          | 从小批量创建开始，降低故障时的请求放大   |
| Refill Tokens             | 限制短时间内的补池速度                   |
| 模板哈希与语义比较        | 判断池内环境是否符合当前模板             |
| Readiness Grace Period    | 给启动过程留出时间，并识别长期未就绪实例 |
| Retry / Backoff           | 控制重试节奏，避免失败时不断放大负载     |

例如已提交 100 个创建请求，但 Cache 仍显示 0。只看缓存可能又创建 100 个。Expectations 让控制器在下一轮计算缺口时把尚未观察到的操作考虑进去。

### 模板更新策略

- **OnReplenish** 为默认策略。新补充实例使用新模板，旧池成员仍可能被分配。
- **Recreate** 清理与新模板不符的池内实例。Claim 选择候选时也会检查新旧配置，降低切换期间分配过期环境的风险。

严格评测建议固定镜像 digest、模板版本、仓库 commit 和测试版本。新池预热完成后再迁移申请流量。模板共享 NetworkPolicy 的修改可能影响已有实例，应与镜像的更新策略分开评估。

## 9. RuntimeClass、gVisor、Kata 与安全边界

### 9.1 谁真正启动了运行时

管理员在节点上安装运行时并配置 CRI handler，在集群注册 RuntimeClass。模板中的 `runtimeClassName` 引用 RuntimeClass 的名称，kubelet 使用其 handler 调用 CRI。Sandbox Controller 只需生成带相应字段的 Pod，无需直接执行 `runsc run` 或调用 Firecracker REST API。

```mermaid
flowchart TD
    A[Sandbox 或模板] --> B[PodSpec.runtimeClassName]
    B --> C[RuntimeClass.handler]
    C --> K[Kubelet]
    K -->|CRI RunPodSandbox| D[containerd / CRI-O]
    D --> R[runc]
    D --> G[runsc]
    D --> T[Kata Shim]
    R --> L[Linux namespaces 与 cgroups]
    G --> S[gVisor Sentry]
    T --> V[Hypervisor 与 Guest Kernel]
    V --> M[KVM]
```

以下仅用于说明映射。handler 名称要与节点配置一致，若集群已有 RuntimeClass，应优先使用已注册名称。

```yaml
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: gvisor
handler: runsc
---
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: kata
handler: kata
```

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
          command: ['sleep', 'infinity']
```

Kata 模板把 `runtimeClassName` 改为已注册的 Kata 类名。若只有部分节点支持该运行时，应通过 RuntimeClass scheduling、节点标签及容忍配置将 Pod 调度到兼容节点，并考虑运行时开销。

### 9.2 gVisor 与 Kata 的执行路径

```mermaid
sequenceDiagram
    participant K as Kubelet
    participant C as containerd
    participant S as Runtime Shim
    participant G as gVisor Sentry
    K->>C: RunPodSandbox 指定 runsc handler
    C->>S: 启动对应 shim
    S->>G: 初始化用户态内核环境
    K->>C: CreateContainer 与 StartContainer
    C->>S: 启动应用
    S->>G: 在沙箱内运行进程
```

gVisor 通过 Sentry 实现大量 Linux 系统调用语义，减少工作负载直接接触宿主内核的接口。需要用真实编译、测试、文件系统与网络负载验证兼容性和性能。

```mermaid
flowchart TD
    C[containerd] --> S[Kata Shim]
    S --> H[Hypervisor]
    H --> K[KVM 与宿主 Linux]
    subgraph VM[轻量虚拟机]
        G[Guest Linux Kernel] --> A[Kata Agent]
        A --> P[容器进程]
    end
    H --> G
    S -->|控制通道| A
```

Kata 使用虚拟化边界和 Guest Kernel，通常要考虑虚拟化支持、启动开销、内存和文件共享。Firecracker 是 VMM，只有在选定版本与节点环境提供相应 CRI 或 Kata 后端集成时，才能经该路径间接使用。独立的 MicroVM Manager 需要额外适配。

可以为普通任务、gVisor 任务和 Kata 任务分别维护模板与池。用户在申请时选择授权的池，从而间接选择运行时。已经运行的 Pod 不能原地切换 RuntimeClass。

### 9.3 网络策略与多租户权限

[Template Controller](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxtemplate_controller.go) 管理模板级共享 NetworkPolicy。默认 Managed 且未提供自定义规则时，策略设计为限制入站到 Router，出站允许公共互联网并限制内网、云元数据等目标。实际效果取决于 CNI、地址族、规则和其他适用策略。直接创建的核心 Sandbox 不自动继承扩展模板策略。

```mermaid
flowchart TD
    X[不可信 Agent 代码] --> A[进程与内核隔离]
    X --> B[网络隔离]
    X --> C[资源隔离]
    X --> D[身份隔离]
    A --> E[gVisor / Kata / seccomp]
    B --> F[NetworkPolicy 与出口控制]
    C --> G[cgroups 与 ResourceQuota]
    D --> H[RBAC 与服务身份]
```

建议把下面的配置片段合并到受管模板中。镜像名为占位示例，镜像须支持非 root 用户，集群须提供所选运行时。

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
            drop: ['ALL']
        resources:
          limits: { cpu: '2', memory: 4Gi }
```

平台维护者应限制任意 PodSpec、hostPath、hostNetwork、特权容器和 ServiceAccount 选择。结合 Namespace、Pod Security Admission、LimitRange、ResourceQuota、出口代理和短期凭证。若租户只需申请环境，可只授予必要的 Claim 权限，再通过准入策略限制可引用的池。集群内直连前应显式确认策略允许调用方，且不要为了连通性随意放宽整个命名空间的入站规则。

## 10. 存储、暂停和恢复

### 10.1 哪些数据能跨 Pod 重建

```mermaid
flowchart TD
    A[Sandbox 进程] --> R[容器根文件系统]
    A --> W[挂载的工作空间]
    R --> M[OverlayFS merged 示例]
    M --> U[可写 UpperDir]
    M --> L[镜像只读 LowerDirs]
    W --> P[PVC]
    P --> V[PV 与 CSI]
    V --> D[云盘或分布式存储]
```

以 OverlayFS 为例，`/tmp/result.txt` 若位于容器可写层，容器重新创建后不能依赖其内容。emptyDir 可跨同一 Pod 内的容器重启保留，但 Pod 被删除后通常随之消失。`/workspace` 只有明确挂载持久卷后才有跨 Pod 保存语义。

以下示例保存为 `persistent.yaml`，需要可用的默认 StorageClass 或满足请求的 PV。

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
          command: ['sleep', 'infinity']
          volumeMounts:
            - name: workspace
              mountPath: /workspace
  volumeClaimTemplates:
    - metadata:
        name: workspace
      spec:
        accessModes: ['ReadWriteOnce']
        resources:
          requests:
            storage: 10Gi
```

PVC 名称由模板名和 Sandbox 名拼接，这里是 `workspace-persistent-sandbox`。Sandbox 创建后该模板列表不可变。由 Sandbox 拥有的 PVC 在暂停时保留，删除 Sandbox 则通常触发垃圾回收。

### 10.2 Suspended 的底层语义

```mermaid
sequenceDiagram
    participant U as 调用者
    participant C as Sandbox Controller
    participant P as Pod
    participant V as PVC
    U->>C: 经 API 设置 Suspended
    C->>P: 删除受管 Pod
    P->>V: 终止与卸载
    P-->>C: Pod 已消失
    Note over C,V: 保留 Sandbox 和 PVC
    U->>C: 经 API 设置 Running
    C->>P: 创建新 Pod
    P->>V: 挂载原 PVC
    P-->>C: Ready
```

如果 Python 在内存中将计数器增加到 100，暂停后恢复，新的 Python 进程会从程序初始化位置运行。若程序在 PVC 保存并读取检查点，则可以由应用自行恢复计数。真正的运行时快照还需要保存执行上下文。

```mermaid
flowchart TD
    A[内存计数器为 100] --> B[Sandbox 暂停]
    A --> C[一致性执行快照]
    B --> D[终止 Pod 并释放内存]
    D --> E[新 Pod 重启程序]
    E --> F[未自行持久化则从初值开始]
    C --> G[保存 CPU 内存与配套文件状态]
    G --> H[恢复原执行上下文]
    H --> I[下一次递增到 101]
```

| 状态 | Suspend + PVC | CRIU | MicroVM Snapshot |
| --- | --- | --- | --- |
| 已落盘工作区 | 持久卷可保留 | 需协调底层文件系统 | 需配套磁盘状态 |
| 内存、寄存器、线程 | 不保留 | 支持范围内可保存 | 通过 VM 状态和内存快照保存 |
| 后台进程、Python 变量 | 需应用自行恢复 | 视进程和资源类型而定 | 可恢复 Guest 内状态 |
| 文件描述符 | 进程结束后丢失 | 取决于对象支持情况 | 依赖设备、磁盘和外部对象一致性 |
| TCP 和外部会话 | 需重连 | 有额外条件 | 外部对端不会随 VM 回滚 |
| 从原指令继续执行 | 不支持 | 有条件支持 | 有条件支持 |

运行时快照也不会自动撤回已经发送的外部请求。恢复多个分支前应隔离可写数据，控制外部副作用并重新签发必要凭证。

## 11. 生命周期、失败与回收

下面是概念性状态图。实际 API 同时发布多种 Conditions，不能把它当成唯一的 phase 枚举。

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Provisioning
    Provisioning --> Ready
    Ready --> Suspending
    Suspending --> Suspended
    Suspended --> Provisioning
    Ready --> Failed
    Failed --> Provisioning: Recreate
    Failed --> Finished: Retain
    Ready --> Finished: Pod succeeded
    Ready --> Expired
    Suspended --> Expired
    Expired --> Retained: Retain
    Expired --> Deleted: Delete
    Finished --> Deleted: cleanup
    Deleted --> [*]
```

核心 Sandbox 的定时回收配置片段如下。示例为绝对 UTC 时间，使用前替换成未来时间。

```yaml
spec:
  shutdownTime: '2027-01-01T12:00:00Z'
  shutdownPolicy: Delete
  failedPodPolicy: Retain
```

Claim 使用独立的 lifecycle 字段。

```yaml
apiVersion: extensions.agents.x-k8s.io/v1beta1
kind: SandboxClaim
metadata:
  name: timed-rollout
spec:
  warmPoolRef:
    name: python-pool
  lifecycle:
    shutdownTime: '2027-01-01T12:00:00Z'
    shutdownPolicy: Delete
```

| 控制项 | 语义 |
| --- | --- |
| Sandbox shutdownPolicy | 默认 Retain 保留对象并终止运行资源，保留模板 PVC。Delete 删除 Sandbox |
| Claim shutdownPolicy | Retain 保留 Claim 并标记未就绪。Delete 删除 Claim。DeleteForeground 使用前台级联删除 |
| Claim ttlSecondsAfterFinished | 相对完成事件的清理时间，与绝对 shutdownTime 区分 |
| Sandbox failedPodPolicy | 默认 Retain 保留 Failed Pod 并报告 Finished。Recreate 按退避策略重建受管失败 Pod |

容器在原 Pod 内的 restartPolicy、Pod 进入 Failed 后控制器的策略，以及任务级重试属于三层机制。对 RL 采集应记录 Pod UID、容器重启次数和任务 attempt。若环境被替换，应判断轨迹是否还有效，避免把基础设施失败直接计为模型答错。

```mermaid
flowchart TD
    A[干净预热实例] --> B[Claim 接管]
    B --> C[Agent 执行任务]
    C --> D[导出结果与轨迹]
    D --> E[删除 Claim]
    E --> F[级联回收已使用环境]
    B --> G[池检测到缺口]
    G --> H[创建新的干净实例]
    H --> I[恢复空闲库存]
```

正常路径不会把带有用户代码、凭证、后台进程与已修改依赖的旧环境直接放回空闲池。若要做复用，应先建立可验证的干净基线及状态清除机制，尤其要检查独立挂载和外部存储。

## 12. 可复现实验手册

### 12.1 安装与环境检查

建议在独立测试集群进行。安装清单涉及集群级 CRD 和权限，先确认当前 context。项目要求 Kubernetes 1.25 及以上且支持 CRD CEL 校验，推荐 1.29 及以上。Gateway 等附加组件可能要求更高版本。以下实验使用 Bash 和默认运行时，无需先安装 gVisor 或 Kata。

```bash
kubectl config current-context
kubectl version
export VERSION=v1.0.14
kubectl apply -f "https://github.com/kubernetes-sigs/agent-sandbox/releases/download/${VERSION}/sandbox-with-extensions.yaml"
kubectl get crd | grep sandbox
kubectl get deployments -A | grep sandbox
kubectl get pods -A | grep sandbox
kubectl explain sandbox.spec
kubectl explain sandboxclaim.spec.warmPoolRef
kubectl explain sandboxwarmpool.spec.sandboxTemplateRef
kubectl explain sandboxtemplate.spec
kubectl create namespace agent-sandbox-lab
export NS=agent-sandbox-lab
```

应看到 sandboxes、sandboxclaims、sandboxtemplates、sandboxwarmpools 四种 CRD。确认控制器就绪后继续。下文所有操作都显式指定实验命名空间。若换终端，请重新设置 NS。

### 12.2 验证模板、池和 Claim

将下面两个对象保存为 `pool.yaml`。模板请求每实例 500m CPU、512Mi 内存，三个空闲实例合计至少请求 1.5 CPU、1.5Gi 内存，分配后补池还需要额外容量。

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
          command: ['sleep', 'infinity']
          resources:
            requests: { cpu: '500m', memory: 512Mi }
            limits: { cpu: '2', memory: 2Gi }
---
apiVersion: extensions.agents.x-k8s.io/v1beta1
kind: SandboxWarmPool
metadata:
  name: python-pool
spec:
  replicas: 3
  sandboxTemplateRef:
    name: python-template
```

将以下对象另存为 `claim.yaml`，等待池就绪后再提交。

```yaml
apiVersion: extensions.agents.x-k8s.io/v1beta1
kind: SandboxClaim
metadata:
  name: rollout-001
spec:
  warmPoolRef:
    name: python-pool
```

```bash
kubectl -n "$NS" apply --dry-run=server -f pool.yaml
kubectl -n "$NS" apply -f pool.yaml
kubectl -n "$NS" wait --for=jsonpath='{.status.readyReplicas}'=3 sandboxwarmpool/python-pool --timeout=300s

show_lab_state() {
  kubectl -n "$NS" get sandboxes -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,OWNER:.metadata.ownerReferences[*].kind,OWNERNAME:.metadata.ownerReferences[*].name'
  kubectl -n "$NS" get pods -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,IP:.status.podIP,NODE:.spec.nodeName,OWNER:.metadata.ownerReferences[*].name'
}
show_lab_state | tee before.txt
kubectl -n "$NS" apply -f claim.yaml
kubectl -n "$NS" wait --for=condition=Ready sandboxclaim/rollout-001 --timeout=300s
SB=$(kubectl -n "$NS" get sandboxclaim rollout-001 -o jsonpath='{.status.sandbox.name}')
echo "$SB"
kubectl -n "$NS" get sandbox "$SB" -o jsonpath='{.metadata.ownerReferences}'
echo
show_lab_state | tee after.txt
diff -u before.txt after.txt || true
kubectl -n "$NS" get sandboxwarmpools
```

判断热分配的证据是申请前已有该 Sandbox UID，申请后所有者变为 Claim，并且承载它的 Pod UID 保持不变。新增的另一组 UID 通常对应补池。若只看最终 Pod 数量，容易把补池误判成重建已分配环境。

```bash
kubectl -n "$NS" delete sandboxclaim rollout-001
kubectl -n "$NS" wait --for=delete "sandbox/$SB" --timeout=180s
kubectl -n "$NS" get sandboxes,pods
```

删除 Claim 后，原分配实例应被回收。池内目标仍为 3。为减少后续实验占用，可以先删除池与模板。

```bash
kubectl -n "$NS" delete sandboxwarmpool python-pool
kubectl -n "$NS" delete sandboxtemplate python-template
```

### 12.3 验证暂停后哪些状态仍在

保存第 10 节的 `persistent.yaml`。本例为直接创建的同名 Pod，若实际部署采用其他 Pod 名称，先检查 OwnerReference。

```bash
kubectl get storageclass
kubectl -n "$NS" apply -f persistent.yaml
kubectl -n "$NS" wait --for=condition=Ready sandbox/persistent-sandbox --timeout=300s
kubectl -n "$NS" get pvc
kubectl -n "$NS" get pod persistent-sandbox -o custom-columns='UID:.metadata.uid'
kubectl -n "$NS" exec persistent-sandbox -- sh -c 'echo saved > /workspace/probe && echo temporary > /tmp/probe'

kubectl -n "$NS" patch sandbox persistent-sandbox --type=merge -p '{"spec":{"operatingMode":"Suspended"}}'
kubectl -n "$NS" wait --for=condition=Suspended sandbox/persistent-sandbox --timeout=180s
kubectl -n "$NS" get pods,pvc

kubectl -n "$NS" patch sandbox persistent-sandbox --type=merge -p '{"spec":{"operatingMode":"Running"}}'
kubectl -n "$NS" wait --for=condition=Ready sandbox/persistent-sandbox --timeout=300s
kubectl -n "$NS" get pod persistent-sandbox -o custom-columns='UID:.metadata.uid'
kubectl -n "$NS" exec persistent-sandbox -- sh -c 'cat /workspace/probe && test ! -e /tmp/probe && echo temporary-file-gone'
```

预期能读到 `saved`，临时文件消失，两次 Pod UID 不同。若存储未绑定，先用 `kubectl describe pvc` 与事件确认 StorageClass 和供给状态。

### 12.4 排错和清理

| 现象 | 优先检查 |
| --- | --- |
| 资源字段不识别 | 已安装 CRD 的 served version、kubectl explain、服务端 dry-run |
| 池有副本但没有 Ready | Pod 事件、节点资源、镜像拉取、RuntimeClass、探针和 IP |
| Claim 冷创建比例很高 | readyReplicas、突发流量、Claim env 和 PVC 定制、模板更新 |
| Ready 但 SDK 连接失败 | 进程是否提供 API、监听端口、Router 缓存、Service、鉴权与 NetworkPolicy |
| 暂停后文件丢失 | 实际挂载路径、PVC 名称、是否删除过 Sandbox |
| 同一条轨迹出现状态跳变 | Pod UID、容器重启次数、失败策略、Harness 会话和工作目录 |

```bash
kubectl -n "$NS" get events --sort-by=.metadata.creationTimestamp
kubectl -n "$NS" get sandboxes,pods,services,pvc
kubectl -n "$NS" describe sandbox persistent-sandbox
```

确认实验数据已经导出且命名空间仅用于本次实验后再清理。下列操作会删除命名空间内所有资源，可能连带删除持久卷数据，不会卸载集群共享控制器。

```bash
kubectl delete namespace agent-sandbox-lab
```

## 13. 与 OpenSandbox、E2B 和 Firecracker 的关系

| 维度 | Kubernetes Agent Sandbox | OpenSandbox | Firecracker |
| --- | --- | --- | --- |
| 主要层级 | Kubernetes 工作负载编排 | 面向调用方的 Sandbox 服务平台 | MicroVM 虚拟机监控器 |
| 核心对象 | CRD 和原生 Kubernetes 资源 | 服务 API 与执行环境 | MicroVM、设备和快照 |
| 调度 | 复用 Kubernetes | 取决于部署后端 | 上层安排宿主与资源 |
| 隔离 | 由 RuntimeClass 和节点承担 | 由所选后端承担 | KVM 虚拟化 |
| 预热 | WarmPool 与 Claim | 依版本和部署后端 | 上层管理池 |
| 状态保存 | 可挂载 PVC，核心暂停终止 Pod | 依后端及实现 | 提供 VM 快照机制，磁盘另行协调 |

E2B 风格 SDK 侧重开发者如何创建、连接和销毁执行环境。可以借鉴它的接口体验，再选择底层编排技术。下图表达可选的技术组合，不表示所有项目间已有官方适配。

```mermaid
flowchart TD
    A[Claude Code / Codex / OpenHands] --> S[Sandbox 服务接口]
    R[RL Rollout] --> S
    S --> B[自研 E2B 风格 API]
    S --> O[OpenSandbox 及其支持的后端]
    B --> K[Agent Sandbox CRD]
    B --> M[可选自研 MicroVM Manager]
    K --> C[节点容器运行时]
    C --> G[gVisor]
    C --> T[Kata]
    M --> F[Firecracker]
    T --> V[KVM]
    F --> V
```

如果已经有 Kubernetes 集群，主要需求是单实例工作区和预热分配，可以优先验证 Agent Sandbox。若需求集中在多后端服务接口，需要比较平台 API 与运维模型。若核心指标是从任意执行点克隆多个分支，应优先验证运行时快照、磁盘一致性与恢复延迟。

## 14. Agentic RL 平台的建议设计

**本节和下一节是自研方案。** 项目可以承担工作负载编排。配额、租户会话、模型调用、可回放轨迹、分支隔离和奖励计算仍需平台明确实现。

```mermaid
flowchart TD
    subgraph Train[训练与推理]
        A[AReaL] --> R[Rollout Manager]
        R <--> L[SGLang]
    end
    R --> H[OpenHands / mini-SWE-agent / Codex / 自研 Harness]
    H --> SDK[统一 SDK]
    subgraph Platform[自研服务]
        SDK --> API[Sandbox API]
        API --> Q[授权 配额与排队]
        API --> SE[Session Manager]
        API --> CP[Checkpoint Manager]
    end
    Q --> C[SandboxClaim]
    C -->|指定池| W[WarmPool]
    W -->|预创建| S[Sandbox]
    C -->|接管或冷创建| S
    S --> P[受管 Pod 与运行时]
    P --> EX[执行服务]
    SE --> EX
    EX --> FS[独立可写工作区]
    CP --> ST[快照存储]
    CP -. 协调 .-> P
    CP -. 协调 .-> FS
    R --> TR[Trajectory Store]
    EX --> V[Verifier]
    V -->|Reward| A
```

### 建议的上层接口

以下 Python 仅为接口设计示例，不能作为当前官方 SDK 代码运行。

```python
sandbox = await Sandbox.create(
    template="swe-django-v1", cpu=2, memory="4Gi", timeout=3600
)
result = await sandbox.commands.run("pytest tests/")
await sandbox.files.write("/workspace/config.json", content)
checkpoint = await sandbox.checkpoint()
branch_a = await checkpoint.restore()
branch_b = await checkpoint.restore()
# 在各分支继续执行、采集轨迹并评分，结束后分别释放。
await branch_a.kill()
await branch_b.kill()
await sandbox.kill()
```

| 上层方法 | 建议实现 |
| --- | --- |
| create、get | 将规格映射到授权池，提交 Claim，读取实际分配与 Ready |
| commands.run、files.write | 经执行服务访问指定工作空间 |
| pause、resume | 映射到 operatingMode，并明确会重启进程 |
| kill | 释放 Claim 或独立 Sandbox，追踪清理结果 |
| checkpoint、restore、fork | 自研控制器协调执行状态、文件系统与 Harness |

动态 CPU、内存等参数需要匹配预定义规格。不能假定任意规格可热修改已运行的池成员。建议把任务 ID、attempt、Claim UID、Sandbox UID、Pod UID、镜像 digest、模型版本和 verifier 版本记录到同一条轨迹索引中。

### 怎样评估平台收益

1. 对同一镜像分别测量直建 Sandbox、零预热池 Claim 和已就绪池 Claim。记录提交到分配、分配到 Ready、Ready 到首条命令成功的各段延迟。
2. 在固定并发和突发并发下分别统计 P50、P95、P99、热命中率、冷创建比例、补池时长与 API 冲突重试次数。
3. 记录空闲 CPU 请求、实际内存、IP 和卷占用。计算每条有效轨迹的资源成本，避免只优化启动时间。
4. 固定任务集、Harness、模型、镜像和 verifier，比较切换运行时前后的通过率、环境失败率与超时率。把基础设施失败与真实任务失败分开。

## 15. 在第 20 步恢复多个 Rollout 分支

假设模型已定位 Bug，希望在相同起点尝试三种修复策略。图中的奖励是示例，实际二元测试不一定提供中间分数。

```mermaid
flowchart TD
    A[准备仓库与依赖] --> B[分析代码并定位 Bug]
    B --> C[Step 20 一致性检查点]
    C --> D[分支 A 原提示]
    C --> E[分支 B 修改提示]
    C --> F[分支 C 改变采样策略]
    D --> G[独立测试 A]
    E --> H[独立测试 B]
    F --> I[独立测试 C]
    G --> J[Reward 1.0]
    H --> K[Reward 0.5]
    I --> L[Reward 0.0]
```

| 需要保存的状态 | 最小信息 | 候选实现 |
| --- | --- | --- |
| 文件系统 | 仓库基线、依赖和可写增量 | CSI 快照、分布式文件系统、写时复制 |
| 运行时 | 进程、线程、内存、设备状态 | 满足条件的 CRIU 或 MicroVM 快照 |
| Agent | 消息、提示、工具历史、工作目录、待处理调用 | Harness State Store |
| Rollout | step、父轨迹、采样参数、模型及评分版本 | Trajectory Store |

### 自定义 SandboxCheckpoint 示例

下面的资源属于设计草案。原项目未安装该 CRD，直接提交不会生效。

```yaml
apiVersion: infra.example.io/v1alpha1
kind: SandboxCheckpoint
metadata:
  name: rollout-001-step-20
spec:
  sandboxRef:
    name: example-assigned-sandbox
  includeMemory: true
  includeFilesystem: true
  trajectoryRef:
    name: trajectory-001
  step: 20
```

```mermaid
flowchart TD
    A[Checkpoint CR] --> C[Checkpoint Controller]
    C --> B[停止新工具调用并确认在途操作]
    B --> R[Runtime Adapter]
    B --> F[Filesystem Adapter]
    B --> H[Harness Adapter]
    R --> M[快照清单]
    F --> M
    H --> M
    M --> V{各部分一致且完整}
    V -->|是| S[发布可恢复检查点]
    V -->|否| X[标记失败并清理临时对象]
    S --> T[Restore Controller]
    T --> N[新身份与独立可写分支]
```

恢复时应绑定具体 UID、执行镜像与快照版本，检查目标 CPU 和运行时兼容性。等待全部部分落盘并校验后再发布快照清单。为每个分支分配独立可写层、身份和输出位置。记录外部 API 的幂等键或模拟响应，避免重复提交。

推荐分三步实现。第一步只在工具调用边界保存工作区和 Harness，重启可重建的进程。第二步对确实依赖长时间运行状态的任务验证内存快照。第三步再做多分支恢复、跨节点兼容和成本优化。这样可以先判断任务是否真的需要进程级恢复。

## 16. 源码阅读路线与结论

```bash
git clone https://github.com/kubernetes-sigs/agent-sandbox.git
cd agent-sandbox
git checkout v1.0.14
```

| 顺序 | 文件 | 阅读时要回答的问题 |
| --- | --- | --- |
| 1 | [sandbox_types.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/api/v1beta1/sandbox_types.go) | Pod 模板、暂停、失败和过期分别由哪些字段控制？ |
| 2 | [sandbox_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/controllers/sandbox_controller.go) | Pod、Service、PVC 的归属和 Ready 如何计算？ |
| 3 | [sandboxtemplate_types.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxtemplate_types.go) | 模板允许申请者修改什么？ |
| 4 | [sandboxwarmpool_types.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxwarmpool_types.go) | 目标副本、实际副本和就绪副本有什么区别？ |
| 5 | [sandboxwarmpool_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go) | 如何过滤有效成员、补池和处理旧模板？ |
| 6 | [sandboxclaim_types.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxclaim_types.go) | 如何确定实际分配的 Sandbox？ |
| 7 | [sandboxclaim_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go) | 如何避免重复分配，何时回退冷创建？ |
| 8 | [sandboxtemplate_controller.go](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxtemplate_controller.go) | 共享 NetworkPolicy 何时更新？ |
| 9 | [Router README](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/sandbox-router/README.md) | 请求头、缓存和 DNS 回退如何工作？ |
| 10 | [Python SDK](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/clients/python/agentic-sandbox-client/README.md) · [Go SDK](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/clients/go/README.md) | 客户端如何创建、连接和清理？ |
| 11 | [configuration.md](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/docs/configuration.md) | 并发、补池、API 写入、可观测性如何调优？ |

延伸阅读包括 [项目边界与分层](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/README.md)、[项目示例](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14/examples)、[RuntimeClass](https://kubernetes.io/docs/concepts/containers/runtime-class/)、[对象所有权](https://kubernetes.io/docs/concepts/overview/working-with-objects/owners-dependents/)、[Headless Service](https://kubernetes.io/docs/concepts/services-networking/service/#headless-services)、[NetworkPolicy](https://kubernetes.io/docs/concepts/services-networking/network-policies/) 和 [持久卷](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)。

**结论。** Agent Sandbox 最值得复用的机制是用 Sandbox 表达独立执行环境，用 Claim 接管已有实例，用 WarmPool 异步补充干净库存。对 Agentic RL，优先验证热分配能否保留原 Pod、工具接口是否真正就绪、暂停后哪些状态能恢复。确认这些边界后，再决定哪些任务值得为完整内存快照支付额外成本。
