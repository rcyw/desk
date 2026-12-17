---
title: 两个 Claim 选中同一个沙箱，Kubernetes Agent Sandbox 如何决定归属？
description: 从 SandboxWarmPool 的候选队列追到 SandboxClaim 的接管请求，解释版本冲突、缓存滞后和控制器重启时如何避免重复分配，并用对象 UID 验证补池结果。
kind: article
lang: zh-CN
publishedAt: '2026-12-17'
topics:
  - agent-infrastructure
sources:
  - label: kubernetes-sigs/agent-sandbox
    url: https://github.com/kubernetes-sigs/agent-sandbox
    revision: v1.0.14
  - label: SandboxClaim Controller
    url: https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go
    revision: v1.0.14
  - label: SandboxWarmPool Controller
    url: https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go
    revision: v1.0.14
---

假设两个任务同时申请执行环境，两个 SandboxClaim 都把预热池里的沙箱 A 记为接管目标。一个控制器刚提交更新就断了连接，另一个还在读取旧缓存。此时谁能使用 A？重试时，控制器怎样判断要继续接管 A，还是另选一个实例？

决定归属的是 API Server 对 Sandbox 对象的条件更新。候选队列给出名称，Claim 注解记录接管意图。带原始 `resourceVersion` 的补丁提交成功后，Sandbox 的控制器所有权才完成转移。调用方还要等 Claim 就绪，并确认执行服务可用。[接管源码](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1616-L1618)

本文依据 [v1.0.14 源码](https://github.com/kubernetes-sigs/agent-sandbox/tree/v1.0.14) 和 `extensions.agents.x-k8s.io/v1beta1` API。并发时序用于推演，性能数字用于估算，未运行集群压测或上游 Go 测试。初次接触这几个控制器的读者，可以先看[站内项目总览](../../github/kubernetes-sigs-agent-sandbox/)。

| 想弄清的问题                             | 阅读位置    |
| ---------------------------------------- | ----------- |
| 一个空闲 Pod 从哪里来，如何被发现        | 第 1–4 节   |
| 两个 Goroutine 同时选中同一实例怎么办    | 第 5–7 节   |
| 到底改了哪些对象，哪个写入决定归属       | 第 8–10 节  |
| 409、请求超时、进程崩溃后如何恢复        | 第 11–14 节 |
| 补池、缩容、模板滚动更新如何避免竞态     | 第 15–18 节 |
| 如何从测试、运行中对象和性能指标验证     | 第 19–21 节 |
| 如何用于 Agentic RL 与自研 Sandbox Infra | 第 22–23 节 |

## 1. 从一次 Rollout 申请开始

假设每个 SWE-bench 任务需要一个独立 Python 环境。一次冷创建需要经过控制器、调度器、镜像和运行时初始化。控制面创建完对象后，任务仍要等待执行服务可用。

**图 1　冷创建的关键路径**

```mermaid
sequenceDiagram
    participant H as Agent Harness
    participant C as Claim Controller
    participant S as Sandbox Controller
    participant K as Kubernetes
    participant R as Runtime
    H->>C: 经 API 提交 Claim
    C->>S: 创建 Sandbox CR
    S->>K: 创建 Pod
    K->>K: 选择并绑定节点
    K->>R: 准备镜像与运行环境
    R->>R: 启动执行服务
    R-->>K: Pod Ready
    K-->>S: 观察 Pod 状态
    S-->>C: Sandbox Ready
    C-->>H: Claim Ready
```

WarmPool 将大部分初始化移到请求到达之前。下图中池内有 100 个环境，任务接管其中一个，随后原池独立补货。命中预热池仍需要候选选择、API 写入和状态传播。

**图 2　预热命中时复用已经运行的环境**

```mermaid
flowchart TD
    A[Agent Harness] --> B[SandboxClaim]
    B --> C[Claim Controller]
    subgraph Pool[预热池中的 100 个实例]
        D[Sandbox 001]
        E[Sandbox 002]
        F[Sandbox 003]
        G[其他实例]
    end
    C -->|选择并接管| D
    D --> H[原 Pod 继续运行]
    H --> I[执行服务]
    E --> J[Pod 002]
    F --> K[Pod 003]
    style D fill:#dcfce7,stroke:#16a34a,color:#182230
```

全文追踪同一个例子。命名空间为 `default`，池名为 `python-pool`，实例 A 的完整名称为 `python-pool-a7x9k`，申请方为 `rollout-001`。竞争示例增加第二个 Claim。示例中的 UID 与 RV 是演示值。

## 2. 三个 Controller 和两个不同的队列

**图 3　控制器、API 对象与候选队列**

```mermaid
flowchart TD
    U[Agent 或 SDK] -->|Create| D[SandboxClaim]
    subgraph API[Kubernetes 持久化对象]
        B[SandboxTemplate]
        C[SandboxWarmPool]
        D
        E[Sandbox]
        F[Pod]
    end
    subgraph Manager[Controller Manager]
        G[WarmPool Controller]
        H[Claim Controller]
        I[Sandbox Controller]
        J[WarmSandboxQueue]
        K[Informer Cache]
    end
    C -->|Watch| G
    B -. 提供蓝图 .-> G
    G -->|创建与补池| E
    E -->|Watch| K
    K -->|候选事件| J
    D -->|协调请求| H
    H -->|选择候选| J
    H -->|修改控制器所有者| E
    E -->|Watch| I
    I -->|管理| F
    style J fill:#fef3c7,stroke:#d97706,color:#182230
```

图中控制器之间通过 Kubernetes 资源协作。除非另有说明，后续时序图省略中间 API Server 与 Watch 转发。

| 组件 | 输入 | 输出与责任 |
| --- | --- | --- |
| [WarmPool Controller](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go) | 池与模板、已有成员 | 生成空闲 Sandbox，调整容量与版本 |
| [Claim Controller](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go) | Claim、候选队列、Sandbox | 建立归属，更新 Claim 状态，处理冲突 |
| [Sandbox Controller](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/controllers/sandbox_controller.go) | Sandbox 的期望与实际状态 | 管理 Pod、可选 Service、PVC 与 Conditions |
| [WarmSandboxQueue](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go) | Sandbox 事件 | 进程内的候选索引，支持按池选择与去重 |

**两个队列不要混淆。** controller-runtime 的工作队列装的是需要重新协调的对象键，例如 `default/rollout-001`。自定义 WarmSandboxQueue 存的是可参与分配的 SandboxKey。不同 Claim 可以并行进入不同 Worker，争用同一池内的候选。即使同一个协调键在单个工作队列内串行处理，也无法独自解决不同 Claim 对同一 Sandbox 的竞争。

## 3. WarmPool 如何创建第一批 Sandbox

### 3.1 最小清单

把以下两个对象保存为 `pool.yaml`。实验用 `sleep infinity` 保持容器运行，只验证资源归属和 Pod 身份。要运行 SDK 命令，还需兼容的执行服务与探针。

```yaml
apiVersion: extensions.agents.x-k8s.io/v1beta1
kind: SandboxTemplate
metadata:
  name: python-template
  namespace: default
spec:
  podTemplate:
    spec:
      containers:
        - name: python
          image: python:3.12-slim
          command: ['sleep', 'infinity']
          resources:
            requests: { cpu: '1', memory: 1Gi }
            limits: { cpu: '2', memory: 2Gi }
---
apiVersion: extensions.agents.x-k8s.io/v1beta1
kind: SandboxWarmPool
metadata:
  name: python-pool
  namespace: default
spec:
  replicas: 3
  sandboxTemplateRef:
    name: python-template
```

[WarmPool 类型定义](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxwarmpool_types.go) 中 Go 字段 `TemplateRef` 序列化为 `sandboxTemplateRef`。Claim 引用池时用 `warmPoolRef`。[模板定义](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxtemplate_types.go) 包含工作负载蓝图以及对 Claim 定制的限制。三个空闲实例本身就请求 3 CPU、3 GiB 内存。分配后补池还会消耗额外容量。

### 3.2 从期望副本数计算出创建计划

**图 4　reconcilePool 主路径**

```mermaid
flowchart TD
    A[Reconcile] --> B[reconcilePool]
    B --> C[记录 List 前 Expectations 状态]
    C --> D[读取模板与计算哈希]
    D --> E[列出池成员]
    E --> F[filterActiveSandboxes]
    F --> G[计算活跃与占用容量的成员]
    G --> H{需要扩缩容吗}
    H -->|不足| I[补池等待与令牌限制]
    I --> J[TryExpectCreations]
    J --> K[slowStartBatch]
    K --> L[buildSandboxCR]
    L --> M[createPoolSandbox]
    H -->|过多| N[deletePoolSandbox]
    H -->|一致| O[更新状态]
    M --> O
    N --> O
```

阅读 [reconcilePool](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L497-L535)、[副本计数和补池](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L611-L750) 时，可以先用下面的伪代码抓住主要关系。实际实现还处理模板读取失败、长期未就绪、观察延迟及批量上限。

```go
active, inactive := filterActiveSandboxes(members)
current := len(active)
total := current + inactive
if total < desired && templateAvailable {
    tryRefill(desired - total)
}
if current > desired {
    tryDelete(current - desired)
}
```

### 3.3 从模板生成 Sandbox

[buildSandboxCR](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L1266-L1311) 复制共享 SandboxBlueprint，使用池名称加连字符作为 GenerateName 前缀，把模板引用、池标识、配置哈希及启动类型写入元数据，应用安全默认值并设置控制器引用。

[源码摘录 · sandboxwarmpool_controller.go L1287–1308](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L1287-L1308)

```go
sandbox := &sandboxv1beta1.Sandbox{
	ObjectMeta: metav1.ObjectMeta{
		GenerateName: fmt.Sprintf("%s-", warmPool.Name),
		Namespace:    warmPool.Namespace,
		Labels:       sandboxLabels,
		Annotations:  sandboxAnnotations,
	},
	// Deep-copy the entire shared blueprint
	Spec: sandboxv1beta1.SandboxSpec{
		SandboxBlueprint: *template.Spec.SandboxBlueprint.DeepCopy(),
	},
}

r.applyPoolPodMetadata(&sandbox.Spec.PodTemplate.ObjectMeta, warmPool, poolNameHash, currentPodTemplateHash, currentSandboxBlueprintHash)

// Apply secure defaults to the sandbox pod spec
ApplySandboxSecureDefaults(template, &sandbox.Spec.PodTemplate.Spec)

// Set controller reference so the Sandbox is owned by the SandboxWarmPool
if err := ctrl.SetControllerReference(warmPool, sandbox, r.Scheme); err != nil {
	return nil, fmt.Errorf("SetControllerReference for Sandbox failed: %w", err)
}
```

生成名称可能为 `python-pool-a7x9k`、`python-pool-b2m8p` 和 `python-pool-c6z3q`。这里创建的是 Sandbox CR，底层 Pod 由 [reconcilePod](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/controllers/sandbox_controller.go#L1743) 负责。

**图 5　从创建 WarmPool 到三台环境就绪**

```mermaid
sequenceDiagram
    participant U as User
    participant A as API Server
    participant W as WarmPool Controller
    participant S as Sandbox Controller
    participant K as 节点与调度器
    U->>A: Create WarmPool replicas=3
    A-->>W: 触发协调
    W->>A: 读取模板与成员
    A-->>W: 当前为 0
    W->>A: 分批创建 Sandbox A B C
    A-->>S: Sandbox 事件
    S->>A: 创建三个 Pod
    A-->>K: 调度并启动
    K->>A: 更新 Pod 状态
    A-->>S: Pod 事件
    S->>A: 更新 Sandbox Ready
    A-->>W: 成员变化
    W->>A: 更新 readyReplicas
```

**图 6　预热完成后的所有权树**

```mermaid
flowchart TD
    W[WarmPool python-pool] -->|拥有| A[Sandbox A]
    W -->|拥有| B[Sandbox B]
    W -->|拥有| C[Sandbox C]
    A --> PA[Pod A]
    B --> PB[Pod B]
    C --> PC[Pod C]
    PA --> RA[Ready]
    PB --> RB[Ready]
    PC --> RC[Ready]
```

所有权树的箭头表示父控制器拥有子对象。实际的 `metadata.ownerReferences` 字段存储在子对象上。模板引用表示配置来源，与控制器所有权分开。

## 4. Sandbox 如何进入候选队列

### 4.1 一个池一个队列

假设 100 个池各有 1,000 个 Sandbox。为每个 Claim 扫描十万个对象代价很高。项目按命名空间与池名维护一个较小的候选集合。[队列接口与实现](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go#L22-L71) 定义 `Add`、`Get`、`GetWithStrategy`、`RemoveItem` 和 `RemoveQueue`。

[源码摘录 · simple_sandbox_queue.go L22–26](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go#L22-L26)

```go
type SandboxKey struct {
	Namespace string
	Name      string
	NodeName  string
}
```

[源码摘录 · simple_sandbox_queue.go L108–112](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go#L108-L112)

```go
type synchronizedQueue struct {
	mu    sync.Mutex
	items []SandboxKey
	set   map[string]struct{} // Used for O(1) deduplication by namespace/name
}
```

**图 7　SimpleSandboxQueue 的两级索引**

```mermaid
flowchart TD
    A[SimpleSandboxQueue] --> B[sync.Map]
    B --> C[default/python-pool]
    B --> D[default/golang-pool]
    B --> E[team-a/python-pool]
    C --> F[synchronizedQueue]
    F --> G[sync.Mutex]
    F --> H[items 顺序切片]
    F --> I[set 去重索引]
    H --> J[含 NodeName 的候选条目]
    I --> K[namespace/name 键]
```

外层 `sync.Map` 用 [namespace/poolName](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go#L217-L220) 隔离各池。内部 `set` 用 `namespace/sandboxName` 去重。NodeName 更新不会产生第二个候选。Key 没有 UID 和 resourceVersion，因此仅凭队列条目无法判断同名对象是否已被重建。

### 4.2 事件处理

[Create](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L3086-L3088) 将创建事件转换成旧对象为空的 Update。多次 Watch 更新不必每次都入队。实际条件见 [sandboxEventHandler.Update](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L3090-L3123)。

[源码摘录 · sandboxclaim_controller.go L3105–3117](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L3105-L3117)

```go
oldWarmPoolName := getWarmPoolName(oldSandbox)
newWarmPoolName := getWarmPoolName(newSandbox)

poolChanged := oldWarmPoolName != newWarmPoolName
nodeScheduled := oldSandbox.Status.NodeName != newSandbox.Status.NodeName

if (!oldAdoptable && newAdoptable) || (newAdoptable && poolChanged) || (newAdoptable && nodeScheduled) {
	// Add/update sandbox in the queue
	key := queue.SandboxKey{
		Namespace: newSandbox.Namespace,
		Name:      newSandbox.Name,
		NodeName:  newSandbox.Status.NodeName,
	}
```

**图 8　候选新增、更新与移除**

```mermaid
flowchart TD
    A[Sandbox 事件] --> B{事件类型}
    B -->|Create 或 Update| C[比较新旧对象 isAdoptable]
    C --> D{新对象具备静态资格吗}
    D -->|否| X[不新增候选]
    D -->|是| E{首次具备资格或池和节点变化}
    E -->|是| F[构造 SandboxKey 并 Push]
    E -->|否| G[不重复添加]
    B -->|Delete| H[尝试移除对应条目]
    I[WarmPool 删除] --> J[移除整个池队列]
```

[删除处理](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L3174-L3220) 会移除相应条目或整个池队列。Update 路径没有承诺每次失去资格都立即从内存消失。旧 Key 可能残留，取出后必须读取实际资源重新校验。

### 4.3 静态资格和瞬时状态分开

**图 9　verifySandboxCandidate 与 isAdoptable**

```mermaid
flowchart TD
    A[候选对象] --> B{Namespace 相同}
    B -->|否| X[拒绝本候选]
    B -->|是| C{正在删除}
    C -->|是| X
    C -->|否| D{池标签和模板引用哈希齐全}
    D -->|否| X
    D -->|是| E{控制器属于 WarmPool 类型}
    E -->|否| X
    E -->|是| F{Pool 名称与 Claim 一致}
    F -->|否| X
    F -->|是| G[继续检查模板与运行状态]
```

[isAdoptable 与 verifySandboxCandidate](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L3129-L3172) 检查删除时间、标签、控制器 Group/Kind、命名空间以及引用的池名。按 Group/Kind 识别旧版 OwnerReference 可以兼容存量版本。这段校验没有逐项比较当前 WarmPool UID，不能夸大为完整的池 UID 校验。确认某个 Sandbox 已属于指定 Claim 时另用 `metav1.IsControlledBy` 检查控制器 UID。

镜像仍在拉取、尚无 IP、未 Ready 都可能是暂时状态。将它们当成永久失效会导致环境在初始化完成前被过早丢弃。

## 5. 进程内的并发安全

### 5.1 Push 的去重

[Push 源码](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go#L122-L138) 在同一把锁下修改 items 与 set。

[源码摘录 · simple_sandbox_queue.go L122–138](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go#L122-L138)

```go
func (q *synchronizedQueue) Push(key SandboxKey) {
	q.mu.Lock()
	defer q.mu.Unlock()
	uniqueID := key.Namespace + "/" + key.Name
	if _, exists := q.set[uniqueID]; !exists {
		q.set[uniqueID] = struct{}{}
		q.items = append(q.items, key)
	} else {
		// Key already exists. Always update the NodeName to reflect latest placement state.
		for i := range q.items {
			if q.items[i].Namespace == key.Namespace && q.items[i].Name == key.Name {
				q.items[i].NodeName = key.NodeName
				break
			}
		}
	}
}
```

**图 10　重复事件只更新已有候选的节点信息**

```mermaid
flowchart TD
    A[Push A] --> B[Lock]
    B --> C{set 已有 namespace/name}
    C -->|否| D[加入 set]
    D --> E[追加 items]
    C -->|是| F[定位已有条目并更新 NodeName]
    E --> G[Unlock]
    F --> G
```

同一个 Sandbox 先创建、再调度到 node-001 时，队列只需要一条记录。set 的存在检查平均为 O(1)，定位原条目修改节点信息仍需扫描切片。

### 5.2 普通 Pop

[Pop](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go#L141-L161) 在锁内取队首、清空原位置、缩短切片并删除 set 中的键。若起始队列为 A、B、C，两名 Worker 在同一队列里不能同时移除当前的 A。

**图 11　普通 Pop 的临界区**

```mermaid
sequenceDiagram
    participant W1 as Worker 1
    participant Q as synchronizedQueue
    participant W2 as Worker 2
    W1->>Q: 获得锁
    W2->>Q: 等待锁
    W1->>Q: 移除 A 并删除 set 中的 A
    Q-->>W1: 解锁并返回 A
    Q-->>W2: 获得锁
    W2->>Q: 移除 B 并删除 set 中的 B
    Q-->>W2: 解锁并返回 B
```

实际 Claim 分配用的是 `GetWithStrategy`，因为还要考虑候选的节点分布。

## 6. PopWithStrategy 如何缩短持锁时间

### 6.1 pickSmart 的节点策略

[pickSmart](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1274-L1324) 把已调度和未调度候选分开。若有已调度实例，它按 NodeName 统计候选数，从数量最多的节点集合中取切片顺序靠前的候选。若只有未调度条目，则取第一个。只有一个条目时直接选择。

**图 12　从剩余候选最多的节点取出一个候选**

```mermaid
flowchart TD
    A[队列快照] --> B[按 NodeName 统计]
    B --> C[Node A 剩余 8]
    B --> D[Node B 剩余 3]
    B --> E[Node C 剩余 1]
    C --> F[找出最大值 8]
    D --> F
    E --> F
    F --> G[选中 Node A 中的条目]
    G --> H[重新加锁确认仍存在]
```

该策略倾向于均衡各节点剩余候选数。它不会读取实时 CPU 使用率，也未将所有候选限定为 Ready。它选择的是已存在的环境，不负责重新调度 Pod。

### 6.2 锁内快照，锁外计算，锁内确认

[PopWithStrategy 完整实现](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go#L165-L209)。下面保留实现中的锁边界，以便对照时序。

[源码摘录 · simple_sandbox_queue.go L165–209](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go#L165-L209)

```go
func (q *synchronizedQueue) PopWithStrategy(pick func([]SandboxKey) (SandboxKey, bool)) (SandboxKey, bool) {
	for {
		q.mu.Lock()
		if len(q.items) == 0 {
			q.mu.Unlock()
			return SandboxKey{}, false
		}

		// Snapshot the queue items
		snapshot := make([]SandboxKey, len(q.items))
		copy(snapshot, q.items)
		q.mu.Unlock()

		key, ok := pick(snapshot)
		if !ok {
			return SandboxKey{}, false
		}

		q.mu.Lock()
		uniqueID := key.Namespace + "/" + key.Name
		// Verify the key is still present in the queue
		if _, exists := q.set[uniqueID]; !exists {
			// The picked key was concurrently popped by another goroutine.
			// Unlock and retry snapshot and pick.
			q.mu.Unlock()
			continue
		}

		// Find the picked key in q.items and remove it
		for i, k := range q.items {
			if k.Namespace == key.Namespace && k.Name == key.Name {
				// Shift left and clear the tail slot
				last := len(q.items) - 1
				copy(q.items[i:], q.items[i+1:])
				q.items[last] = SandboxKey{}
				q.items = q.items[:last]
				break
			}
		}
		delete(q.set, uniqueID)
		q.mu.Unlock()

		return key, true
	}
}
```

**图 13　两段临界区与重试**

```mermaid
flowchart TD
    subgraph First[第一段临界区]
        A[加锁] --> B{队列为空}
        B -->|是| Z[解锁并返回空]
        B -->|否| C[复制候选切片]
        C --> D[解锁]
    end
    D --> E[锁外调用 pickSmart]
    E -->|未选到| Y[返回空]
    E -->|选中| F
    subgraph Second[第二段临界区]
        F[重新加锁] --> G{目标仍在 set 中}
        G -->|是| H[移除切片元素与集合键]
        H --> I[解锁并返回]
        G -->|否| J[解锁]
    end
    J --> A
```

### 6.3 两个 Worker 都挑中 A

**图 14　同一进程的快照竞争**

```mermaid
sequenceDiagram
    participant X as Worker 1
    participant Q as Queue
    participant Y as Worker 2
    X->>Q: 加锁复制并解锁
    Q-->>X: A B C
    Y->>Q: 加锁复制并解锁
    Q-->>Y: A B C
    X->>X: 选中 A
    Y->>Y: 同样选中 A
    X->>Q: 锁内确认并移除 A
    Q-->>X: 返回 A
    Y->>Q: 锁内检查 A
    Q-->>Y: A 已不在 set
    Y->>Q: 重新复制快照
    Q-->>Y: B C
    Y->>Y: 改选 B
```

快照本身允许重复看到 A。只有锁内确认并删除当前队列条目的 Worker 才能返回它。若之后又有事件把 A 加回去，或者另一进程也缓存 A，本地锁无法覆盖这些情况。第二次检查只验证名称键存在，也无法识别同名重建。持久化所有权仍须在 API 层确认。

## 7. 从 Claim 到实际可分配的候选

将以下对象保存为 `claim.yaml`。

```yaml
apiVersion: extensions.agents.x-k8s.io/v1beta1
kind: SandboxClaim
metadata:
  name: rollout-001
  namespace: default
spec:
  warmPoolRef:
    name: python-pool
```

**图 15　Claim 的主调用链**

```mermaid
flowchart TD
    A[Reconcile] --> B[reconcileActive]
    B --> C[getOrCreateSandbox]
    C --> D{已有分配记录}
    D -->|有| E[验证或恢复已有归属]
    D -->|无| F{强制冷创建}
    F -->|是| G[冷创建前检查]
    F -->|否| H[adoptSandboxFromCandidates]
    H --> I[getCandidate]
    I --> J[GetWithStrategy 与资格校验]
    J --> K{检查结果}
    K -->|有候选| L[记录意图并 completeAdoption]
    K -->|无候选| G
    K -->|等待 IP| M[有限时间后重新协调]
    G --> N[createSandbox]
    E -->|已有有效实例| O[计算并写回 Claim 状态]
    L -->|成功| O
    N --> O
```

主线依次阅读 [reconcileActive](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L588-L733)、[getOrCreateSandbox](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L2292-L2508)、[adoptSandboxFromCandidates](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1423-L1522) 和 [getCandidate](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1212-L1422)。先查旧绑定，再决定是否要找新实例。若 Claim 提供了额外的启动环境变量或 PVC 模板，且策略允许，`claimForcesColdStart` 会跳过池候选。已运行的 Pod 无法直接按新请求替换启动时的普通环境变量或卷布局。

[源码摘录 · sandboxclaim_controller.go L2286–2290](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L2286-L2290)

```go
// claimForcesColdStart reports whether the claim asks for configuration a
// warm Sandbox cannot have, so it never adopts from the warm pool.
func claimForcesColdStart(claim *extensionsv1beta1.SandboxClaim) bool {
	return len(claim.Spec.Env) > 0 || len(claim.Spec.VolumeClaimTemplates) > 0
}
```

### 7.1 从 Key 读取对象

`GetWithStrategy` 返回名字和节点提示。随后 `r.Get` 按 Namespace/Name 获取 Sandbox，常规路径通常经过 controller-runtime 的缓存。若旧 Key 对应对象已删除，跳过该候选。其他读取错误会按错误路径重新入队或重试。候选必须通过前述静态校验，Recreate 策略下还要考虑模板版本。

| 候选 | 控制器     | Pod IP | Ready | 处理方式                         |
| ---- | ---------- | ------ | ----- | -------------------------------- |
| A    | 当前池     | 有     | True  | 命中并返回                       |
| B    | 当前池     | 有     | False | 暂存首个后备，继续寻找已就绪实例 |
| C    | 当前池     | 无     | False | 临时跳过，并计入等待网络的候选   |
| D    | 其他 Claim | 有     | True  | 拒绝，不能通过静态资格校验       |

**图 16　Ready 优先、后备与暂时跳过**

```mermaid
flowchart TD
    A[取候选 Key] -->|成功| B[读取 Sandbox]
    B --> C{静态资格与模板有效}
    C -->|否| D[跳过失效条目]
    D --> A
    C -->|是| E{已获得 Pod IP}
    E -->|否| F[记录 skipped 与等待数量]
    F --> A
    E -->|是| G{Ready}
    G -->|是| H[返回 Ready 候选]
    G -->|否| I[保留首个 fallback 并继续查找]
    I --> A
    A -->|队列已空| J{有 fallback}
    J -->|有| K[接管后继续等 Ready]
    J -->|无| L[按等待网络的数量决定重试或冷创建]
```

[defer 清理](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1262-L1272) 把暂时跳过的 Key 以及没有用到的后备候选重新放回队列。这样本轮不会一直选中同一个无 IP 的实例，也不会让暂时不可用的实例永久消失。

### 7.2 为什么不会一直等 IP

[默认常量](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L62-L68) 与 [warmCandidateRetryAfter](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L2266-L2284) 给出的默认宽限期是 **2 秒**，重试间隔是 **100 毫秒**。配置可覆盖宽限期。计算从 Claim 的创建时间开始，本次延迟取剩余宽限期与重试间隔的较小值。

[源码摘录 · sandboxclaim_controller.go L2275–2284](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L2275-L2284)

```go
func (r *SandboxClaimReconciler) warmCandidateRetryAfter(claim *extensionsv1beta1.SandboxClaim, now time.Time) (time.Duration, bool) {
	if claim.CreationTimestamp.IsZero() {
		return 0, false
	}
	remaining := claim.CreationTimestamp.Add(r.warmCandidateGracePeriod()).Sub(now)
	if remaining <= 0 {
		return 0, false
	}
	return min(warmCandidateRetryInterval, remaining), true
}
```

若 Claim 已创建 1.95 秒，默认最多再等约 50 毫秒。若池内没有任何候选，就没有这类等待的必要。该宽限期专指等待网络信息的路径，与整个 Pod 的 Readiness 超时、池内实例的健康宽限期不同。

## 8. 接管前后究竟改变了什么

**图 17　接管前，A 的控制器所有者是 WarmPool**

```mermaid
flowchart TD
    W[WarmPool python-pool] --> A[Sandbox A]
    W --> B[Sandbox B]
    W --> C[Sandbox C]
    A --> P[Pod A]
    B --> Q[Pod B]
    C --> R[Pod C]
    H[Claim rollout-001] -. 候选意图 .-> A
    style A fill:#fef3c7,stroke:#d97706,color:#182230
```

**图 18　接管后，Claim 拥有 A，池补充 D**

```mermaid
flowchart TD
    W[WarmPool python-pool] --> B[Sandbox B]
    W --> C[Sandbox C]
    W -->|异步补充| D[新 Sandbox D]
    H[Claim rollout-001] -->|控制器所有者| A[原 Sandbox A]
    A --> P[原 Pod A]
    B --> Q[Pod B]
    C --> R[Pod C]
    D --> N[新 Pod D]
    style A fill:#dcfce7,stroke:#16a34a,color:#182230
    style P fill:#dcfce7,stroke:#16a34a,color:#182230
```

| 属性 | 接管前 | 正常接管后 |
| --- | --- | --- |
| Sandbox 名称与 UID | python-pool-a7x9k，sb-001 | 相同 |
| Sandbox 的控制器 Owner | SandboxWarmPool，pool-001 | SandboxClaim，claim-001 |
| Pod 的控制器 Owner | Sandbox，sb-001 | 仍为同一 Sandbox |
| Pod UID、IP、Node | pod-001、10.244.1.20、node-001 | 无额外故障或重建时保持不变 |
| 容器进程 | 运行中 | 可继续运行 |
| 池成员标签 | 存在 | 移除 |
| Claim 身份 | 尚未分配 | 增加与 Claim 相关的元数据 |
| Sandbox resourceVersion | 100 | 新版本，示意为 101 |

下面是两个时间点的对象片段，省略其他字段。比较关键是 `ownerReferences[0].uid` 与 Sandbox 自身 `metadata.uid`。前者改变，后者不变。

```yaml
# 接管前
metadata:
  name: python-pool-a7x9k
  uid: sb-001
  resourceVersion: '100'
  ownerReferences:
    - apiVersion: extensions.agents.x-k8s.io/v1beta1
      kind: SandboxWarmPool
      name: python-pool
      uid: pool-001
      controller: true
---
# 接管后
metadata:
  name: python-pool-a7x9k
  uid: sb-001
  resourceVersion: '101'
  ownerReferences:
    - apiVersion: extensions.agents.x-k8s.io/v1beta1
      kind: SandboxClaim
      name: rollout-001
      uid: claim-001
      controller: true
```

这次操作没有迁移容器或复制进程内存。若需要证明执行上下文也延续了，应同时观察容器 ID、restartCount 和执行服务的状态。只看 Pod UID 不能排除容器在相同 Pod 内重启。

## 9. 一次分配涉及三个持久化动作

**图 19　Claim 意图、Sandbox 所有权和 Claim 状态**

```mermaid
sequenceDiagram
    participant C as Claim Controller
    participant Q as Queue
    participant H as Claim 对象
    participant S as Sandbox 对象
    C->>Q: Pop Candidate
    Q-->>C: Sandbox A
    C->>H: Update 分配意图 Annotation
    H-->>C: 成功
    C->>S: 带原始 RV 的条件 Patch
    S-->>C: 控制器所有权已转移
    C->>H: 写入实际实例与 Conditions
    Note over H,S: 接管完成与 Ready 可能分属不同轮协调
```

### 9.1 先把目标写入 Claim

[AssignedSandboxNameAnnotation 的定义](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxclaim_types.go#L30-L35) 给出了实际注解名。准备接管时的 [写入路径](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1443-L1475) 是先修改 Claim，再提交 Sandbox。

[源码摘录 · sandboxclaim_controller.go L1449–1453](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1449-L1453)

```go
if claim.Annotations == nil {
	claim.Annotations = make(map[string]string)
}
claim.Annotations[extensionsv1beta1.AssignedSandboxNameAnnotation] = adopted.Name
if err := r.Update(ctx, claim); err != nil {
```

```yaml
metadata:
  name: rollout-001
  annotations:
    agents.x-k8s.io/sandbox-name: python-pool-a7x9k
```

Annotation 提供可恢复的目标名称。两个不同 Claim 都能成功修改自己的 Annotation，记录同一个候选名。此时没有任何一个 Claim 可以凭该字段认定独占成功。若 Claim 自己的 Update 冲突，`retryAdoptionAnnotation` 会重读 Claim，检查 UID 及已有引用，避免覆盖另一轮已经选定的目标。

### 9.2 在内存中准备 completeAdoption

核心函数 [completeAdoption](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1524-L1621) 可以按六个动作读。

1. `originalAdopted := adopted.DeepCopy()` 保存原始资源，包括本次读取的 RV。之后的差异与条件都基于这份副本。
2. 删除池成员标签、旧版 Pod 模板哈希和池用蓝图哈希，记录 warm 启动类型。模板引用哈希仍可保留，用来关联配置来源。
3. 当 Pod 模板中的 autoscaler safe-to-evict 标志为 true 时，移除这项预热标记。移除标记不保证工作负载永不被驱逐。
4. 在本地清空 OwnerReferences，把 Claim 设为新控制器 Owner。
5. 更新追踪上下文、Claim 身份、模板关联和允许追加的 Pod 元数据。原 Pod 的受管元数据由 [Sandbox Controller](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/controllers/sandbox_controller.go#L2147) 后续同步。
6. 根据原始对象与本地新对象生成包含 RV 条件的 Merge Patch，一次提交 Sandbox 变更。

[源码摘录 · sandboxclaim_controller.go L1545–1549](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1545-L1549)

```go
// Transfer ownership from SandboxWarmPool to SandboxClaim
adopted.OwnerReferences = nil
if err := controllerutil.SetControllerReference(claim, adopted, r.Scheme); err != nil {
	return fmt.Errorf("failed to set controller reference on adopted sandbox: %w", err)
}
```

**图 20　同一个 Sandbox Patch 如何形成**

```mermaid
flowchart TD
    A[读取 Sandbox A] --> B[DeepCopy 原始对象及 RV]
    A --> C[移除池标识与相关哈希]
    C --> D[在本地清空 OwnerReferences]
    D --> E[设置 Claim 控制器引用]
    E --> F[合并身份和模板元数据]
    B --> G[生成包含原 RV 的 Merge Patch]
    F --> G
    G --> H[一次提交给 API Server]
```

`adopted.OwnerReferences = nil` 只作用于本地 Go 对象。API Server 不会先收到一次清空归属的写入，随后再收到第二次设置新所有者的写入。对这个 Sandbox 而言，相关字段随同一次 Patch 提交。

### 9.3 条件提交是归属变化的关键

[源码摘录 · sandboxclaim_controller.go L1616–1618](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1616-L1618)

```go
if err := r.Patch(ctx, adopted, client.MergeFromWithOptions(originalAdopted, client.MergeFromWithOptimisticLock{})); err != nil {
	return err
}
```

`client.MergeFromWithOptimisticLock{}` 要求服务器检查原版本。如果服务器上的 Sandbox 已经变化，陈旧写入不能直接覆盖新状态。可对照 [controller-runtime 的锁选项](https://pkg.go.dev/sigs.k8s.io/controller-runtime/pkg/client#MergeFromWithOptimisticLock) 和 [Kubernetes API 并发控制](https://kubernetes.io/docs/reference/using-api/api-concepts/#resource-versions)。

### 9.4 最后公布状态

[computeReadyCondition 和 computeAndSetStatus](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1094-L1158) 将实际 Sandbox 名称、网络信息与状态传播给 Claim。已获得后备候选但 Pod 尚未 Ready 时，Claim 仍可能未就绪。调用方应等待 Claim Ready，再读 `.status.sandbox.name`。不要把 Annotation、队列出队或一个成功的 Claim Create 响应当成可执行命令的证明。

## 10. 两个 Claim 同时争用 Sandbox A

### 10.1 为什么不能只依赖进程内锁

**图 21　两份不共享内存的候选视图**

```mermaid
flowchart TD
    A[Claim A] --> X
    B[Claim B] --> Y
    subgraph P1[进程一]
        X[Worker A] --> Q1[Queue 1 与 Mutex 1]
        Q1 --> S1[候选 A]
    end
    subgraph P2[进程二]
        Y[Worker B] --> Q2[Queue 2 与 Mutex 2]
        Q2 --> S2[候选 A]
    end
    S1 --> API[API Server]
    S2 --> API
    API --> S[唯一的 Sandbox A 对象]
```

这里用两个进程说明锁的作用域，不假定默认部署会同时运行两个活跃 Leader。即便只有一个活动进程，本地重复入队、缓存延迟和旧请求也会产生相似的竞争。

### 10.2 两个意图都写成功，只有一个所有权提交成功

**图 22　两个独立 Claim 竞争同一版本**

```mermaid
sequenceDiagram
    participant A as Worker A
    participant API as API Server
    participant B as Worker B
    A->>API: 读取 Sandbox A
    API-->>A: Owner Pool RV 100
    B->>API: 读取 Sandbox A
    API-->>B: Owner Pool RV 100
    A->>API: Claim A 写候选名
    API-->>A: 成功
    B->>API: Claim B 写同一候选名
    API-->>B: 成功
    A->>API: Patch Sandbox 设 Owner A 条件 RV 100
    API-->>A: 成功 新 RV 101
    B->>API: Patch Sandbox 设 Owner B 条件 RV 100
    API-->>B: 409 Conflict
    B->>API: 读取权威状态
    API-->>B: 当前归 Claim A 所有
    B->>API: 条件清理 Claim B 的旧引用
    B->>B: 后续重新协调
```

条件写入可类比 Compare-And-Swap。版本比较与提交在服务器存储路径上具有原子条件更新语义。客户端自己先 GET、判断，再做无条件 PATCH 无法提供这个保证。RV 是不透明字符串，图中 100 与 101 只是两个不同的版本值。

**图 23　CAS 视角下的提交点**

```mermaid
flowchart TD
    A[带原 RV 的 Patch] --> B{服务器上版本匹配}
    B -->|是| C[原子提交控制器所有者与标签]
    C --> D[返回新版本]
    B -->|否| E[409 Conflict]
    E --> F[读取最新 Sandbox]
    F --> G[按实际 Owner 决定是否重试]
```

**为什么这能保护同一实例？** 假设两个 Worker 都从同一旧版本出发。先成功的提交会改变版本，另一份旧 Patch 必须失败。失败者读取新版本后，还必须检查 Owner。如果已经归其他 Claim，它不能拿着新 RV 再强行覆盖。互斥依赖版本条件和所有权重验共同成立。

成功 Patch 是这次 Sandbox 归属转移的线性化点。Annotation、Sandbox 和 Claim Status 三者依然是独立写入。该结论只适用于遵循控制器协议的参与方，不能限制另有授权的管理员直接改写对象，也不提供外部命令恰好执行一次的保证。

## 11. 409 之后必须先区分冲突原因

假设 Sandbox Controller 恰好更新了 Ready，RV 从 100 变化到 101，Owner 仍是 WarmPool。Claim 的旧 Patch 也会得到 409。因此冲突并不能直接推出竞争失败。

**图 24　resolveAdoptionCompletion 的分支**

```mermaid
flowchart TD
    A[completeAdoption] --> B{Patch 结果}
    B -->|成功| C[确认归属]
    B -->|409 或 NotFound| D[resolveAdoptionCompletion]
    D --> E[APIReader 读取新对象]
    E --> F{实际状态}
    F -->|当前 Claim 已拥有| C
    F -->|仍归池所有| G[重新验证候选]
    G -->|有效| H[在相同候选的新版本上重试]
    H -->|成功| C
    H -->|冲突且有重试预算| E
    H -->|持续冲突| I[保留引用 等待新一轮协调]
    F -->|归其他 Claim 或已删除| J[尝试清理匹配的旧引用]
    G -->|无效| J
    J --> K[后续重新协调]
```

[resolveAdoptionCompletion](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1717-L1782) 将冲突处理限定在原候选上。源码中的关键分支如下。

[源码摘录 · sandboxclaim_controller.go L1727–1744](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1727-L1744)

```go
if metav1.IsControlledBy(fresh, claim) {
	// Already complete on the server; nothing left to write.
	resolved = fresh
	return nil
}
if !utils.MatchesGroupKind(metav1.GetControllerOf(fresh), extensionsv1beta1.GroupVersion.Group, extensionsv1beta1.SandboxWarmPoolKind) {
	return fmt.Errorf("%w: sandbox %s is no longer pool-owned and not controlled by claim %s", errAdoptionConflict, sandboxName, claim.Name)
}
if err := verifySandboxCandidate(fresh, claim); err != nil {
	return fmt.Errorf("%w: sandbox %s is no longer adoptable by claim %s: %s", errAdoptionConflict, sandboxName, claim.Name, err.Error())
}
// Still pool-owned and adoptable: re-patch on the fresh base; a
// further 409 re-runs this closure with another fresh read.
if err := r.completeAdoption(ctx, claim, fresh); err != nil {
	return err
}
resolved = fresh
return nil
```

| 权威读取结果                  | 如何处理                                   |
| ----------------------------- | ------------------------------------------ |
| 当前 Claim 已经是控制器所有者 | 幂等返回成功，不重复改写                   |
| 仍是匹配的池成员              | 再验证，以新 RV 重试相同候选               |
| 其他所有者、候选失效或已删除  | 只清理仍指向该名称的旧引用，后续重新协调   |
| 持续写冲突，所有权尚不确定    | 保留引用，暴露 AdoptionConflict 并等待重试 |
| 读取超时、取消或其他错误      | 按错误返回处理，不据此推断归属已转移       |

### 为什么需要 APIReader

**图 25　缓存视图和直接读取路径**

```mermaid
flowchart TD
    C[Claim Controller] -->|常规 Get| I[Informer Cache]
    C -->|冲突恢复 APIReader.Get| A[API Server]
    A --> E[持久化存储]
    A -. Watch 异步传播 .-> I
    I --> O[可能仍显示 Pool 与旧版本]
    A --> N[读取服务器上的实际归属]
```

[authoritativeReader](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1623-L1631) 优先使用 APIReader。没有配置时回退到 Client，例如部分测试场景。若本地缓存一直返回 RV 100，而服务器已为 RV 101，重复使用旧对象会不断冲突。直接读解决缓存落后的问题，读取后到写入前仍有竞争窗口，所以新 Patch 依然必须带版本。

[源码摘录 · sandboxclaim_controller.go L1626–1631](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1626-L1631)

```go
func (r *SandboxClaimReconciler) authoritativeReader() client.Reader {
	if r.APIReader != nil {
		return r.APIReader
	}
	return r.Client
}
```

## 12. 为什么不能遇到冲突就切换候选

[不切换候选的回归测试](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L8400-L8483) 的注释记录过高负载下的异常现象，某个 Claim 曾因为过期视图在 8 个候选之间切换。这是历史案例，不代表当前版本的日常表现。

**图 26　错误策略，遇到不确定结果就换实例**

```mermaid
flowchart TD
    C[Claim 001] --> A[选择 A]
    A --> E[出现冲突或结果不确定]
    E --> B[未经确认就选 B]
    B --> F[再次出现错误]
    F --> D[继续选 C]
    D --> G[旧分配可能未被正确收尾]
```

**图 27　当前策略，优先确认同一候选**

```mermaid
flowchart TD
    C[Claim 001] --> I[持久化候选 A]
    I --> A[尝试接管 A]
    A --> D{结果}
    D -->|成功| S[完成此次分配]
    D -->|冲突| F[重新读取 A]
    F -->|仍可接管| A
    F -->|已属于当前 Claim| S
    F -->|明确不可接管| X[清理仍指向 A 的引用]
    X --> Y[后续再选其他实例]
```

[adoptSandboxFromCandidates](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1423-L1522) 虽然可见外层 `for range 3`，但错误分支可能直接返回。不能将它解释为「遇到 409 就连续抢三个不同的实例」。[同候选重试辅助函数](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1674-L1691) 使用 `retry.RetryOnConflict` 与 `retry.DefaultRetry`。持续冲突后可看到 [Ready=False，Reason=AdoptionConflict](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L999-L1015)。清理引用若失败，也必须保留可供后续恢复的信息。

## 13. Controller 在接管中间崩溃怎么办

**图 28　接管过程的概念状态机**

```mermaid
stateDiagram-v2
    [*] --> Unassigned
    Unassigned --> CandidateSelected: 从队列取出
    CandidateSelected --> IntentRecorded: 写入 Claim 注解
    IntentRecorded --> OwnershipTransferred: Sandbox 条件提交
    OwnershipTransferred --> Bound: 写回实际分配
    Bound --> Ready: 环境就绪
    IntentRecorded --> Unassigned: 确认目标失效并清理
    OwnershipTransferred --> OwnershipTransferred: 幂等确认
    Ready --> [*]
```

这是分析故障窗口的概念模型，项目没有逐项定义这些 phase。可以在每个箭头后暂停思考，假设此时内存完全丢失，API Server 里还剩下哪些证据？

### 13.1 已出队，尚未写 Claim

**图 29　从持久化对象重建进程内候选**

```mermaid
sequenceDiagram
    participant C as Controller
    participant Q as Queue
    participant A as API Server
    C->>Q: 取出 Sandbox A
    Note over C,Q: 进程崩溃 内存状态丢失
    C->>A: 重启后初始 List 和 Watch
    A-->>C: A 仍归 WarmPool
    C->>Q: 通过创建事件重新建立候选
    Note over C,Q: A 再次具备分配机会
```

Kubernetes 中的池归属没有变化。本地 Pop 不会永久消费一个 Sandbox。进程恢复后通过 Informer 初始同步重新观察候选。如果此前仅出队、进程未重启，却在处理中遇到错误，也要看相应错误分支是否归还候选。

### 13.2 注解已写入，Sandbox 仍归池所有

[getOrCreateSandbox 的引用恢复分支](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L2337-L2404) 先查注解，兼容旧版本引用标签。若 A 已属于当前 Claim，直接恢复。若 A 仍属于正确的池且通过资格校验，在同一对象上继续完成接管。A 也可能已经被其他 Claim 抢先获得，需确认后清理过期引用。

### 13.3 Sandbox 已接管，Claim Status 尚未写回

**图 30　从注解和实际 Owner 恢复状态**

```mermaid
sequenceDiagram
    participant C as Claim Controller
    participant A as API Server
    C->>A: 重读 Claim 001
    A-->>C: 注解指向 A
    C->>A: 读取 Sandbox A
    A-->>C: 控制器 UID 为 Claim 001
    C->>C: IsControlledBy 为真
    C->>A: 补写 Claim Status
    A-->>C: 完成
```

此处关键是检查 Claim UID。即使同名 Claim 已被删除并重新创建，新对象也没有资格继承旧 UID 的控制器归属。

### 13.4 API Server 已提交，但请求响应丢失

超时只说明调用方没有得到结果。通用超时和 409 的即时处理路径不同，不能假定任何超时都会直接进入 `resolveAdoptionCompletion`。后续 Reconcile 可通过目标名称与实际 Owner 判断之前操作是否已成功。

| 中断位置 | Claim 注解 | A 的控制器 Owner | 恢复策略 |
| --- | --- | --- | --- |
| 出队之前 | 无 | WarmPool | 正常分配 |
| 出队之后 | 无 | WarmPool | 重建候选或按错误分支重新入队 |
| 记录意图之后 | A | WarmPool | 继续原目标 |
| 所有权写入之后 | A | 当前 Claim | 幂等恢复，补状态 |
| 状态已写回 | A | 当前 Claim | 验证已有分配 |
| 原目标竞争失败 | A | 其他 Claim | 条件清理旧引用 |
| 原目标删除 | A | 对象不存在 | 确认删除后清理，重新协调 |

## 14. 反方向的竞态，一个 Claim 意外获得多个 Sandbox

**图 31　两个方向的重复分配风险**

```mermaid
flowchart TD
    subgraph First[多个申请指向同一环境]
        A[Claim A] --> X[Sandbox X]
        B[Claim B] --> X
    end
    subgraph Second[同一申请额外分配环境]
        C[Claim C] --> Y[Sandbox Y]
        C --> Z[Sandbox Z]
    end
    style X fill:#fee2e2,stroke:#dc2626,color:#182230
    style C fill:#fee2e2,stroke:#dc2626,color:#182230
```

第一个问题的竞争对象是同一 Sandbox，服务器可以针对同一 RV 裁决。第二个问题可能涉及两个不同名称的 Sandbox。每个对象都能单独写成功，因此还需要在 Claim 侧防止目标漂移。

### 14.1 写注解时保护已有目标

[retryAdoptionAnnotation](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1692-L1709) 在最新 Claim 上检查 UID 和已记录的候选。如果 Worker A 已把目标写为 X，持旧版本的 Worker B 再试图写 Y 时，重新读取可发现已有不同目标并退出。

[源码摘录 · sandboxclaim_controller.go L1692–1708](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1692-L1708)

```go
func (r *SandboxClaimReconciler) retryAdoptionAnnotation(ctx context.Context, claim *extensionsv1beta1.SandboxClaim, sandboxName string) error {
	return r.updateClaimOnFreshBase(ctx, claim, func(fresh *extensionsv1beta1.SandboxClaim) (bool, error) {
		if fresh.UID != claim.UID {
			return false, fmt.Errorf("%w: claim %s was deleted and recreated during adoption", errAdoptionConflict, claim.Name)
		}
		if assigned := fresh.Annotations[extensionsv1beta1.AssignedSandboxNameAnnotation]; assigned != "" && assigned != sandboxName {
			// A different sandbox is already recorded on the authoritative
			// object; do not overwrite it. The annotation-recovery path of the
			// next pass completes that adoption instead.
			return false, fmt.Errorf("%w: claim %s already assigned sandbox %s", errAdoptionConflict, claim.Name, assigned)
		}
		if fresh.Annotations == nil {
			fresh.Annotations = make(map[string]string)
		}
		fresh.Annotations[extensionsv1beta1.AssignedSandboxNameAnnotation] = sandboxName
		return true, nil
	})
```

[removeAssignedSandboxReference](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1785-L1818) 的清理同样需要确认引用仍然匹配，避免迟到的错误处理删除之后建立的新绑定。

### 14.2 先恢复，再分配

**图 32　getOrCreateSandbox 的恢复优先顺序**

```mermaid
flowchart TD
    A[getOrCreateSandbox] --> B{Status 记录了名称吗}
    B -->|有| C[读取并检查 Owner]
    C -->|有效| Z[使用已有实例]
    C -->|确认失效| D{有注解或旧标签吗}
    B -->|无| D
    D -->|有| E[按引用恢复接管]
    E -->|有效| Z
    E -->|明确失效| F[清理过期引用]
    F --> G[检查同名 Sandbox]
    D -->|无| G
    G -->|属于当前 Claim| Z
    G -->|归属冲突| X[报错并停止]
    G -->|不存在| H[再考虑预热分配与冷创建]
```

[状态优先路径](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L2292-L2336) 对部分缓存 NotFound 做权威确认。若状态里记载的是热分配的随机名实例，仅凭旧缓存中名称缺失就冷创建，可能把原来的环境遗留在集群里。

### 14.3 冷创建前再读一次

[reconcileActive 的最后检查](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L677-L733) 在可能走热分配的路径上，冷创建前尝试直接获取 Claim。若发现 Claim 已删除、UID 改变、已有分配注解或 Status 仍指向有效实例，就停止或恢复相应流程。[createSandbox](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1998-L2017) 用 Claim 名称创建冷实例，重复创建同名对象时由 API Server 返回 AlreadyExists，再通过 [权威读取和所有权核验](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L2135-L2165) 判断能否复用。

**保证边界。** 强制冷创建的 Claim 可以跳过该次额外读取。源码也保留了权威读取失败后继续尝试冷创建的分支。名称唯一性能挡住两个同名冷实例，却不能单独排除随机名热实例和同名冷实例并存。不能把这些防护推导为 Kubernetes 跨对象事务或任意故障下恰好一次分配。平台宜按 Claim UID 定期核对其实际拥有的 Sandbox 数量。

## 15. 接管后由谁补池

**图 33　交付和替代实例的创建可并行**

```mermaid
sequenceDiagram
    participant C as Claim Controller
    participant A as API Server
    participant W as WarmPool Controller
    participant S as Sandbox Controller
    C->>A: 接管 Sandbox A
    A-->>C: Patch 成功
    par 已分配实例
        C->>A: 更新 Claim 状态
    and 补充空闲实例
        A-->>W: 池成员发生变化
        W->>A: 重新列出池成员
        A-->>W: 剩余 B C
        W->>W: 目标 3 当前 2
        W->>A: Create Sandbox D
        A-->>S: 新对象事件
        S->>A: 创建 Pod D
    end
```

[filterActiveSandboxes](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L1026-L1138) 检查实际所有者、删除进度、更新策略与模板。A 已由 Claim 接管，池不再把它当作空闲库存。B、C 保留，D 的启动不应该阻塞已就绪 A 的交付。

池的 replicas=100 意味着希望保留 100 个池成员。若另有 1,000 个在用实例，补池完成后可有约 1,100 个 Sandbox。池空时仍允许按条件冷创建。因此并发上限应通过业务排队、配额和准入独立管理。正常释放会回收用过的实例，不把用户修改过的工作区直接塞回干净候选集合。

## 16. 高并发补池如何防止创建过量

### 16.1 过期列表导致的重复创建

**图 34　未使用 Expectations 时的反例**

```mermaid
sequenceDiagram
    participant W as WarmPool Controller
    participant C as Informer Cache
    participant A as API Server
    W->>C: List
    C-->>W: 当前 0
    W->>A: 提交 100 次创建
    A-->>W: 已接受
    Note over C,A: Watch 事件尚未全部到达
    W->>C: 再次 List
    C-->>W: 仍看到 0
    W->>A: 错误地再次提交 100 次
    Note over W,A: 可能放大到 200 个实例
```

这是忽略批次限制的机制示例。每次创建使用不同的生成名，API Server 不会将后 100 个对象视为同名冲突。

### 16.2 Expectations 记录已发出但未观察到的操作

**图 35　创建前登记预期，事件到达后逐步确认**

```mermaid
sequenceDiagram
    participant W as WarmPool Controller
    participant E as Expectations
    participant A as API Server
    participant I as Informer
    W->>E: TryExpectCreations
    E-->>W: 允许并登记本轮数量
    W->>A: 分批创建 Sandbox
    W->>E: 下一轮检查未确认操作
    E-->>W: 仍有未确认项
    Note over W: 暂缓重复扩张
    A-->>I: 新成员事件
    I->>E: 观察并确认创建
    W->>E: 再次检查
    E-->>W: 已满足
    W->>W: 用新列表重算缺口
```

[列举前的检查](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L497-L515) 与 [创建前的原子登记](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L704-L750) 要结合起来看。若读取列表时之前的创建仍未观察到，而确认事件刚好在列表读取后到达，仅在最后检查一次可能误用旧列表。保留 List 前的检查结果，可以拒绝使用这轮过时视图。

[源码摘录 · sandboxwarmpool_controller.go L715–730](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L715-L730)

```go
// TryExpectCreations atomically checks that every create and delete
// this controller previously issued for the pool has been observed by
// the informer cache, and records the new in-flight creates. If prior
// writes are still unobserved the cached list above is stale and
// creating against it would overshoot the target (the #1215 runaway),
// so we skip and let the watch (or a fallback requeue) retrigger us.
// The granted tokens are refunded: no POST was issued for them.
case !expectationsSatisfiedBeforeList || !r.exp().TryExpectCreations(poolKey, int(sandboxesToCreate)):
	logger.Info("Skipping sandbox creation: waiting for in-flight creates/deletes to be observed",
		"poolName", warmPool.Name)
	r.refundRefillTokens(poolKey, sandboxesToCreate)
	requeueAfter = minNonZeroDuration(requeueAfter, expectationsPendingRequeueDelay)
default:
	logger.Info("Creating new pool sandboxes", "count", sandboxesToCreate)
	// Parallel sandbox creation with adaptive slow-start batching (starts with 1 and doubles on success)
	successes, createErr := slowStartBatch(ctx, int(sandboxesToCreate), 1, func(_ int) error {
```

Expectations 约束控制器何时能根据本地观察再次扩缩容。它解决的是库存观察延迟，不提供跨进程独占分配或持久化事务。

### 16.3 哪些实例没有就绪却还占着容量

[副本统计](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L611-L640) 区分几种容易混淆的计数。

[源码摘录 · sandboxwarmpool_controller.go L615–619](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L615-L619)

```go
currentReplicas := int32(len(activeSandboxes))
// totalReplicas is the pool's whole live population: active plus
// capacity-only members. Creates are gated on this so the population can
// never balloon past spec.replicas while deletes lag (#1215).
totalReplicas := currentReplicas + inactiveReplicas
```

| 计数             | 含义                                     | 例子 |
| ---------------- | ---------------------------------------- | ---: |
| desiredReplicas  | 池的期望数量                             |  100 |
| currentReplicas  | 筛选后的活跃池成员，写入 status.replicas |   80 |
| readyReplicas    | 活跃成员中的 Ready 数量                  |   65 |
| inactiveReplicas | 仍占容量但暂不活跃的成员，如待删除实例   |   20 |
| totalReplicas    | 当前活跃数加占容量的非活跃数             |  100 |

该例尚有 35 个目标实例未就绪，但不能由此推出应该再建 35 个。创建决策还要顾及未完成删除和现有总体规模。若只看就绪差额就创建，可能放大节点内存和 Pod IP 压力。

### 16.4 补池限速和慢启动批次

**图 36　slowStartBatch 的示例批次**

```mermaid
flowchart TD
    A[本轮允许补充的数量] --> B[第一批 1 个]
    B -->|成功| C[第二批 2 个]
    C -->|成功| D[第三批 4 个]
    D -->|成功| E[第四批 8 个]
    E -->|成功| F[继续扩大并限制在剩余量内]
    B -->|失败| X[停止扩大本轮批次]
    C -->|失败| X
    D -->|失败| X
    E -->|失败| X
    X --> Y[记录错误并在后续协调中处理]
```

[slowStartBatch](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L1605-L1638) 从小批量开始，前一批没有错误才扩大下一批。配额不足、准入服务异常或调用权限出错时，可以尽早停止。它限制的是提交创建请求的并发扩张，不逐批等待新 Pod 达到 Ready。

[补池调用路径](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L652-L750) 还包括 `observeMembersForReplenish`、`noteReplenishCreates`、`takeRefillTokens` 和 `refundRefillTokens`，分别跟踪成员变化和创建进度、限制补充速率，以及退回未使用额度。不要将令牌、批次、Expectations 和对象 RV 混为一把锁。

## 17. 缩容删除与接管同时发生

若池从 100 缩至 50，恰好把 A 选为删除目标，而 Claim 正准备接管 A，就需要约束迟到的删除。[deletePoolSandbox](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L1331-L1333) 同时携带 UID 和 RV 作为删除前提。

[源码摘录 · sandboxwarmpool_controller.go L1331–1333](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L1331-L1333)

```go
func (r *SandboxWarmPoolReconciler) deletePoolSandbox(ctx context.Context, sb *sandboxv1beta1.Sandbox) error {
	return r.Delete(ctx, sb, client.Preconditions{UID: &sb.UID, ResourceVersion: &sb.ResourceVersion})
}
```

UID 限定同名对象的具体生命周期。即便 UID 未变，RV 也能检测接管刚刚带来的所有权变化。

**图 37　接管先成功，旧的删除前提失效**

```mermaid
sequenceDiagram
    participant W as WarmPool Controller
    participant A as API Server
    participant C as Claim Controller
    W->>A: 读取 A 的 UID 和 RV 100
    C->>A: 读取 A 的 RV 100
    C->>A: 条件接管 A
    A-->>C: 成功 RV 101
    W->>A: 按原 UID 和 RV 100 删除
    A-->>W: 前提不成立
    W->>W: 重新协调剩余池成员
```

**图 38　删除先成功，旧的接管不能覆盖删除状态**

```mermaid
sequenceDiagram
    participant W as WarmPool Controller
    participant A as API Server
    participant C as Claim Controller
    W->>A: 读取 A 的 UID 和 RV 100
    C->>A: 读取 A 的 RV 100
    W->>A: 条件删除 A
    A-->>W: 已接受删除
    C->>A: 按 RV 100 尝试接管
    A-->>C: Conflict 或 NotFound
    C->>A: 直接读取最新状态
    A-->>C: 删除中或已不存在
    C->>C: 清理引用并重新协调
```

两个顺序都要验证。只保护接管写入，却允许 WarmPool 用陈旧名称无条件删除，会使刚交付的环境被误删。

## 18. 模板版本更新与接管资格

模板镜像从 Python 3.11 切到 3.12 时，WarmPool 通过模板哈希和必要的配置语义比较识别旧实例。参见 [模板更新与失效筛选](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go#L1034-L1138)、[候选侧版本复查](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1221-L1260) 和 [候选筛选主循环](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go#L1350-L1419)。

**图 39　两种更新策略与已分配实例的边界**

```mermaid
flowchart TD
    A[模板 V2] --> W[WarmPool Controller]
    W --> C[对比蓝图哈希和实际配置]
    C --> D{匹配当前模板吗}
    D -->|匹配| E[保留池成员]
    D -->|不匹配| F{更新策略}
    F -->|OnReplenish| G[旧成员可继续分配 新补池采用 V2]
    F -->|Recreate| H[清理过期空闲成员]
    H --> I[补充 V2 实例]
    J[已归 Claim 的实例] --> K[不参加空闲池替换]
```

- **OnReplenish** 是默认值。新旧环境可能同时出现在同一轮实验。
- **Recreate** 清理过期池成员，Claim 选候选时也会检查模板，降低旧环境尚未删完就被分配的风险。旧标签缺失或哈希不同但配置语义等价时，还要考虑兼容比较。
- 已分配对象脱离池内替换流程，不过模板级共享 NetworkPolicy 等独立机制仍可能影响在用环境。严格评测可使用不可变镜像 digest 和新版本池，待新池就绪后再切换申请入口。

## 19. 从测试和实际资源验证分配

### 19.1 上游回归测试

下表直接定位到 [Claim Controller 测试文件](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go) 中的函数。阅读时关注测试如何构造缓存和权威视图之间的差异，以及最终断言涉及哪个对象。队列层另见 [GetWithStrategy 测试](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue_test.go#L136)。

| 测试函数 | 关注点 |
| --- | --- |
| [TestSandboxClaimSandboxAdoption](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L2212) | 正常接管和状态变化 |
| [TestSandboxClaimWarmCandidateGrace](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L3078) | 等待网络的宽限期 |
| [TestSandboxClaimNoReAdoption](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L3329) | 已分配后不重复接管 |
| [TestSandboxClaimPreventsDuplicateAdoptionDuringCacheLag](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L4930) | 缓存滞后时的重复接管防护 |
| [TestSandboxClaimAdoptionCacheLagRepatchesIdempotently](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L5165) | 对过时视图的幂等重试 |
| [TestSandboxClaimStaleClaimAfterAdoptionCreatesNoColdSandbox](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L5604) | 陈旧 Claim 不应导致多出一个冷实例 |
| [TestSandboxClaimPreventsAdoptionFromWrongWarmPool](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L5790) | 拒绝错误的预热池 |
| [TestSandboxClaimAdoptionStrategy](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L6364) | 选择策略 |
| [TestSandboxClaimAdoptionConflictRetriedInPass](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L7749) | 在同轮协调处理冲突 |
| [TestSandboxClaimAdoptionCompletionConflictDoesNotSwitchCandidates](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L8404) | 接管 Patch 冲突后不切换候选 |
| [TestSandboxClaimAdoptionCompletionExhaustedContentionKeepsReference](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L8683) | 冲突耗尽重试时保留原引用 |
| [TestSandboxClaimAdoptionCleanupFailureKeepsReferenceAndRetries](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L8761) | 清理失败时保留后续恢复机会 |
| [TestSandboxClaimAdoptionAnnotationAndCompletionConflictsResolvedSamePass](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go#L8847) | 连续处理注解与所有权两处冲突 |

```bash
git clone https://github.com/kubernetes-sigs/agent-sandbox.git
cd agent-sandbox
git checkout v1.0.14

go test -race -v ./extensions/controllers/queue/...
go test -race -v ./extensions/controllers -run 'TestSandboxClaim.*Adoption'
go test -race -v ./extensions/controllers -run 'TestSandboxClaim.*CacheLag'
go test -race -v ./extensions/controllers -run 'TestSandboxClaim.*Conflict'
```

这些命令假定已安装仓库要求的 Go 工具链及测试依赖。`-race` 主要检测 Go 进程内的数据竞争。跨 Kubernetes 对象的逻辑竞态要看冲突注入、断言和真实集群行为。单元测试的存在不意味着已经完成生产负载验证。

### 19.2 在实验集群观察一次热分配

前提是已安装 v1.0.14 的核心和扩展控制器，使用独立测试集群，确认 default 中没有同名对象。创建资源的命令只用于实验。先提交第 3 节的清单，等池内三台环境 Ready，再提交第 7 节的 Claim。

```bash
kubectl config current-context
kubectl explain sandboxwarmpool.spec.sandboxTemplateRef
kubectl apply -f pool.yaml
kubectl -n default wait --for=jsonpath='{.status.readyReplicas}'=3 sandboxwarmpool/python-pool --timeout=300s

show_pool_state() {
  kubectl -n default get sandboxes -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,RV:.metadata.resourceVersion,OWNER:.metadata.ownerReferences[*].kind,OWNER_UID:.metadata.ownerReferences[*].uid'
  kubectl -n default get pods -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,OWNER_UID:.metadata.ownerReferences[*].uid,IP:.status.podIP,RESTARTS:.status.containerStatuses[*].restartCount'
}
show_pool_state | tee pool-before.txt
kubectl apply -f claim.yaml
kubectl -n default wait --for=condition=Ready sandboxclaim/rollout-001 --timeout=300s
show_pool_state | tee pool-after.txt
diff -u pool-before.txt pool-after.txt || true
```

接下来仅执行读取。以下脚本依赖 jq，按 `controller=true` 精确选出控制器 Owner，避免简单地假设第一个引用就是控制器。

```bash
claim=$(kubectl -n default get sandboxclaim rollout-001 -o json)
sb=$(printf '%s' "$claim" | jq -er '.status.sandbox.name | select(length > 0)')
claim_uid=$(printf '%s' "$claim" | jq -er '.metadata.uid')
printf '%s' "$claim" | jq '{
  intent: .metadata.annotations["agents.x-k8s.io/sandbox-name"],
  assigned: .status.sandbox.name,
  ready: [.status.conditions[]? | select(.type == "Ready")]
}'
kubectl -n default get sandbox "$sb" -o json |
  jq --arg uid "$claim_uid" '{
    sandboxUID: .metadata.uid,
    ownedByClaim: any(.metadata.ownerReferences[]?;
      .controller == true and .kind == "SandboxClaim" and .uid == $uid)
  }'
kubectl -n default get sandboxwarmpool python-pool -o json | jq '.status'
```

验证热分配时，先在申请前的快照找到该 Sandbox UID，检查接管后的控制器 UID 是否等于 Claim UID，再沿 Pod 的控制器 UID 找到原 Pod。若原 Pod UID 不变，同时池中多出一个新的 Sandbox UID，符合「接管 A、补充 D」的预期。仅看到有一个新 Pod 不能证明发生了冷启动。

### 19.3 并发核对的两个方向

以下只读检查适用于同一实验命名空间。第一条找出多个 Ready Claim 同时报告相同 Sandbox 名称的情况。第二条从另一侧找出一个 Claim UID 同时拥有多个未删除 Sandbox 的情况。

```bash
kubectl -n default get sandboxclaims -o json | jq '
  [.items[] | select(.metadata.deletionTimestamp == null)
   | select(any(.status.conditions[]?; .type == "Ready" and .status == "True"))
   | select((.status.sandbox.name // "") != "")
   | {claim: .metadata.name, sandbox: .status.sandbox.name}]
  | group_by(.sandbox) | map(select(length > 1))'

kubectl -n default get sandboxes -o json | jq '
  [.items[] | select(.metadata.deletionTimestamp == null)
   | .metadata.name as $name | .metadata.ownerReferences[]?
   | select(.controller == true and .kind == "SandboxClaim")
   | {claimUID: .uid, sandbox: $name}]
  | group_by(.claimUID) | map(select(length > 1))'
```

两条查询都返回空数组，说明该观察时点没有发现相应异常。跨资源读取没有统一事务快照；若结果非空，进一步核对 UID、删除时间和事件。短暂状态滞后与真实的错误归属需要分开判断。若要验证整个压测时段，应连续采集 Watch 事件与审计记录，并记录每次任务实际访问的实例 UID。

实验结束后，仅在确认对象为本次实验创建且无需保留其中数据时执行以下清理。

```bash
kubectl -n default delete sandboxclaim rollout-001
kubectl -n default delete sandboxwarmpool python-pool
kubectl -n default delete sandboxtemplate python-template
```

## 20. 高并发下的成本与瓶颈

### 20.1 队列并非所有操作都为常数时间

设 N 为单池候选数，M 为池中节点数。下表从实现推导常见时间复杂度，不包含 API 调用延迟。

| 操作                         | 典型复杂度 | 原因                        |
| ---------------------------- | ---------- | --------------------------- |
| set 存在性查询               | 平均 O(1)  | 哈希查找                    |
| 新候选追加                   | 均摊 O(1)  | 切片尾部追加                |
| 更新已有候选的 NodeName      | O(N)       | 查找切片位置                |
| 普通 Pop                     | O(1)       | 移除首项和集合键            |
| Snapshot Copy                | O(N)       | 持锁复制全部候选            |
| pickSmart                    | O(N)       | 分组、计数和筛选            |
| 按名称移除任意元素           | O(N)       | 查找、移动和清尾            |
| 一轮无竞争的 PopWithStrategy | O(N)       | 上述操作叠加，快照空间 O(N) |

若单池 100,000 个候选，每秒 1,000 次选择，光一次遍历就约每秒访问一亿个元素。实际还要计算多轮扫描、临时内存分配、切片移动和冲突重试。当大量候选尚未 Ready 或没有 IP 时，`getCandidate` 可能多次调用 `PopWithStrategy`。若依次检查 N 个逐渐缩短的队列，累计扫描量可达 O(N²)。这是极端输入的推导，需要用真实候选分布验证。

### 20.2 备选优化，分节点索引和最大堆

**图 40　自研候选索引示意**

```mermaid
flowchart TD
    A[Pool Manager] --> B[命名空间与池索引]
    B --> C[Python Pool]
    C --> H[按剩余容量维护节点最大堆]
    H --> N1[Node A 队列]
    H --> N2[Node B 队列]
    H --> N3[Node C 队列]
    N1 --> X[Ready 候选]
    N1 --> Y[等待网络或就绪]
    N2 --> Z[Ready 候选]
    N3 --> T[Ready 候选]
```

```go
// 自研数据结构草案
type PoolQueue struct {
    Nodes map[string]*NodeQueue
    Heap  NodeCapacityHeap
}
type NodeQueue struct {
    NodeName string
    Ready    []SandboxKey
    Pending  []SandboxKey
}
```

若有节点到堆位置的索引，更新节点容量及恢复堆序可为 O(log M)。单节点候选的删除成本还取决于其索引组织。需要处理节点变化、Ready 翻转、重复事件与索引一致性。建议先测量锁等待、分配字节、GC、每次成功的候选扫描数和冲突率，再决定是否增加复杂度。更换队列实现后仍保留最终的条件 Patch。

### 20.3 分配延迟和补池吞吐分开测

一次热分配仍会产生 Claim 创建、意图写入、Sandbox Patch、Claim Status、Pod 元数据传播等操作。随后要补充 Sandbox、Pod、状态和可能的 Service、PVC。空闲池主要减少用户等待初始化的时间，控制面需要完成的写入依然存在。

假设初始有 10,000 个 Ready 环境，每秒申请 1,000 个，每秒仅有 300 个新环境 Ready。忽略其他因素，库存每秒减少 700 个，耗尽时间约为 **10,000 ÷ (1,000 − 300) ≈ 14.3 秒**。这是稳态速率估算，不含补池启动延迟和突发负载。

| 测量项 | 推荐口径 |
| --- | --- |
| 分配延迟 | Claim 创建到所有权确认，再单独测到 Ready 和首条命令成功的 P50、P95、P99 |
| 热命中率 | 热接管成功数除以成功申请数，强制冷启动单独分桶 |
| 持续供给 | 每秒新 Ready 数、库存最低点、缺口恢复时长 |
| 竞争成本 | Claim 更新冲突、Sandbox Patch 冲突、权威重读次数与重试次数 |
| 控制面成本 | API 请求量、写入延迟、429、Watch 延迟和工作队列深度 |
| RL 结果 | 每条有效轨迹成本、环境失败率、任务可复现率 |

## 21. 并发正确性总图

**图 41　从工作队列到权威提交的完整链路**

```mermaid
flowchart TD
    A[并发 Claims] --> B[Controller 工作队列]
    B --> C[Reconcile Workers]
    subgraph L1[进程内候选管理]
        D[sync.Map 分池] --> E[Mutex 与 set 去重]
        E --> F[快照选择并再次确认]
    end
    C --> D
    subgraph L2[候选校验]
        G[命名空间与池名] --> H[所有者与删除状态]
        H --> I[模板版本 Pod IP 与 Ready]
    end
    F --> G
    subgraph L3[持久化分配]
        J[Claim Annotation] --> K[带原 RV 的 Sandbox Patch]
        K --> L{服务器提交结果}
    end
    I --> J
    L -->|成功| M[更新 Claim Status]
    L -->|冲突| N[权威重读]
    N -->|已经属于当前 Claim| M
    N -->|仍属于池且验证通过| K
    N -->|已被其他 Claim 获得| O[清理匹配引用]
    O --> B
    M --> P[Ready 后交付]
    style K fill:#fef3c7,stroke:#d97706,color:#182230
```

| 机制 | 解决的问题 | 保证范围 |
| --- | --- | --- |
| sync.Map | 隔离与并发管理不同池的队列 | 单进程 |
| Mutex、set、快照复查 | 避免同时移除同一现有条目 | 单队列 |
| isAdoptable、verifySandboxCandidate | 判断归属和资格 | 读取到的对象版本 |
| Claim Annotation 与 UID 检查 | 持久记录目标并保护同名重建 | 单个 Claim |
| resourceVersion 条件 Patch | 拒绝基于陈旧版本改写所有权 | 单个 Sandbox |
| APIReader、IsControlledBy | 在冲突与缓存延迟之后恢复真实归属 | 重读时点，下一次写仍需条件 |
| UID 与 RV 删除前提 | 阻止缩容误删刚被接管的环境 | 单次删除 |
| Expectations、补池令牌、慢启动 | 抑制重复创建和突发扩张 | 控制器库存管理 |

## 22. 对自研 Agentic RL 基础设施的启发

以下为扩展建议，未将其作为 v1.0.14 已提供的接口。

### 22.1 保留资源申请与执行实例的分离

**图 42　任务、申请与执行实例的映射**

```mermaid
flowchart TD
    T[Task 或 Rollout] --> C[SandboxClaim]
    C --> S[Sandbox Instance]
    S --> P[Pod 后端]
    S --> V[自研 MicroVM 后端]
    S --> W[独立 Workspace]
```

上层按业务身份申请环境。底层可以先用内存队列、分片索引或其他存储筛选候选，最终由支持条件写入的权威存储确认归属。对于独立的 MicroVM Manager，要额外实现自己的资源适配和恢复协议。

### 22.2 把不确定结果作为可恢复状态

```go
// 自研持久化记录示意
type SandboxAllocation struct {
    ClaimID         string
    SandboxID       string
    SandboxUID      string
    AllocationID    string
    State           string
    ResourceVersion string
    CreatedAt       time.Time
    UpdatedAt       time.Time
}
```

**图 43　自研分配状态机与中断恢复**

```mermaid
stateDiagram-v2
    [*] --> Available
    Available --> Reserving
    Reserving --> Allocated: 条件提交或恢复已提交结果
    Reserving --> Available: 确认尚未提交并取消
    Allocated --> Running
    Running --> Checkpointing
    Checkpointing --> Running
    Running --> Releasing
    Releasing --> Destroyed
    Destroyed --> [*]
```

处于 Reserving 时要能够区分已经提交、确定未提交、提交结果仍未知。写入超时后先确认状态，避免同时启动另一个有副作用的分配。

### 22.3 控制面归属与数据面授权分开

旧 Agent 可能持有长连接、缓存 IP、尚未结束的执行请求或旧访问凭证。尤其当平台支持重置复用时，OwnerReference 更新不会主动终止它们。建议为每次分配生成独立的 Allocation ID 和递增的 fencing token，由执行服务校验当前分配代次，结合租约、短期凭证、连接撤销和工作区清理。Kubernetes resourceVersion 应作为不透明并发版本使用，不直接当作业务代次计数器。

### 22.4 组合预热环境和快照

**图 44　按环境准备成本逐级回退**

```mermaid
flowchart TD
    A[新 Sandbox 请求] --> B{有匹配的运行中环境}
    B -->|有| C[直接接管]
    B -->|无| D{有兼容且干净的快照}
    D -->|有| E[恢复 MicroVM 与独立工作区]
    D -->|无| F{本地镜像可用}
    F -->|有| G[使用缓存冷启动]
    F -->|无| H[拉取镜像并启动]
    C --> I[检查身份与执行服务 Ready]
    E --> I
    G --> I
    H --> I
```

| 层级 | 可用资产               | 主要成本                   |
| ---- | ---------------------- | -------------------------- |
| L1   | 已运行且干净的预热实例 | 常驻内存、资源请求、Pod IP |
| L2   | 可恢复的 VM 与磁盘基线 | 存储读取、兼容性和身份重建 |
| L3   | 本地镜像及依赖缓存     | 容器和应用初始化           |
| L4   | 远程镜像和完整构建输入 | 拉取、准备、启动和校验     |

要从 rollout 中间分叉，还要保存 Harness 消息历史、工具调用边界、执行状态与文件系统一致性。通用预热基线和含用户数据的任务检查点要分开授权，不能把一个任务的快照直接当作公共库存。

## 23. 总结与源码索引

**图 45　一次申请从空闲库存走到交付**

```mermaid
flowchart TD
    A[WarmPool 预创建 Sandbox] --> B[事件加入候选队列]
    B --> C[Claim 选择并验证候选]
    C --> D[写入 Claim 目标名称]
    D --> E[带原 RV 修改 Sandbox Owner]
    E --> F{提交成功}
    F -->|是| G[确认 Claim 获得该实例]
    F -->|冲突| H[重新确认最新归属]
    H -->|属于当前 Claim| G
    H -->|仍可接管| E
    H -->|目标失效| I[清理旧引用并重新协调]
    I --> C
    G --> J[Ready 后交付]
    G --> K[池异步补充库存]
    style E fill:#fef3c7,stroke:#d97706,color:#182230
    style G fill:#dcfce7,stroke:#16a34a,color:#182230
```

复盘一次分配，可以按三个问题查证。**谁在尝试接管？** 读 Claim 的目标注解。**谁真正拥有实例？** 读 Sandbox 的控制器 Owner UID，并核对条件更新是否成功。**现在能否开始工作？** 检查 Claim Ready 和执行服务可用性。三者短时不一致时，应先确认实际归属，再决定恢复、清理或重试。

| 阅读顺序 | 固定版本源码 |
| --- | --- |
| 1. API 契约 | [SandboxTemplate](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxtemplate_types.go) · [SandboxWarmPool](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxwarmpool_types.go) · [SandboxClaim](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/api/v1beta1/sandboxclaim_types.go) |
| 2. 库存形成 | [WarmPool Controller](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxwarmpool_controller.go) · [Sandbox Controller](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/controllers/sandbox_controller.go) |
| 3. 候选与并发 | [SimpleSandboxQueue](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue.go) · [队列测试](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/queue/simple_sandbox_queue_test.go) |
| 4. 接管与恢复 | [Claim Controller](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller.go) · [Claim 回归测试](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/extensions/controllers/sandboxclaim_controller_test.go) |
| 5. 运行参数 | [控制器配置](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.14/docs/configuration.md) |
| 6. Kubernetes 基础 | [对象所有权](https://kubernetes.io/docs/concepts/overview/working-with-objects/owners-dependents/) · [API 版本控制](https://kubernetes.io/docs/reference/using-api/api-concepts/#resource-versions) · [乐观锁选项](https://pkg.go.dev/sigs.k8s.io/controller-runtime/pkg/client#MergeFromWithOptimisticLock) |
