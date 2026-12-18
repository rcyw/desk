---
title: Agent Substrate 的 RunWorkload 如何启动两个应用容器，为什么要调用三次 runsc create？
description: 沿着 ateworker-gvisor 的冷启动流程，追踪两个应用怎样加入同一个沙箱、共享网络，以及探针、入口和控制面如何决定首条请求何时能进入。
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

[项目仓库](https://github.com/agent-substrate/substrate) · [固定提交 5235b24](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e) · [RunWorkload 完整实现](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L680-L819)

[上一篇](../agent-substrate-worker-pod-atelet/)介绍了 Kubernetes 如何部署 Worker Pod，以及节点上的 atelet 如何准备运行环境。现在假设 Pod 里的 `ateworker-gvisor` 已经就绪。现在用户给一个新建的 Coding Agent 发送第一条请求。它要启动 Python 服务，还要启动一个辅助进程。**同一个 Pod 内部如何再创建两个应用容器？它们共享什么？第一个 HTTP 请求什么时候可以发进去？**

跟踪 `RunWorkload()` 最直接的方法，是数清楚这个例子里到底发生了多少次创建。

| 对象或动作 | 数量 | 原因 |
| --- | --: | --- |
| 因本次调用新建的 Kubernetes Pod | 0 | 已经选好了有容量的 Worker |
| gVisor Sandbox | 1 | 两个应用容器加入同一个 Actor 的沙箱 |
| OCI Bundle | 3 | `_sandbox`、`api`、`helper` 各一份 |
| `runsc create` / `runsc start` | 各 3 次 | 先创建并启动沙箱，再对每个应用执行一组命令 |
| Actor 专用的 Linux Network Namespace | 2 | 运行时一侧和网关一侧用 veth 连接 |
| 上层得到的成功响应 | 1 | 配置的唤醒探针全部通过、Ingress 激活并完成收尾后返回 WorkerEpoch |

以上是该提交无快照、两个应用均成功启动的代码路径推演。文中的命令、路径和日志示例用于读源码，没有在实际节点运行。可以直接点击各节的行号查看固定版本。Go 代码块以源码摘录为主，省略细节的示意会明确标注。

---

## 一、先把三层执行环境分开

### 1.1 外层 Worker、内层沙箱和应用容器

```mermaid
flowchart TB
    subgraph Node["Linux 节点"]
        K["kubelet / CRI"] --> W["已运行的 Worker Pod"]
        L["atelet DaemonSet"] -->|gRPC over Unix Socket| W
        subgraph Pod["Worker 容器内"]
            A["ateworker-gvisor"] -->|启动短命 CLI| R["runsc create / start"]
            A --> T["atunnel"]
            R --> S["gVisor Sentry"]
            R --> G["Gofer 等文件服务进程"]
            S --> P["api 应用进程"]
            S --> H["helper 应用进程"]
            T -->|Actor 专用网关| S
        end
        W --> A
        L --> F[("/var/lib/ate")]
        A --> F
        G --> F
    end
```

Kubernetes 看到的是 Worker Pod。以集群默认 containerd + runc 为例，CRI 已经完成了外层容器的创建。后面每次 Actor 启动，Worker 都通过 Go 的 `exec.CommandContext` 直接调用选定的 runsc 二进制。这里没有再向 apiserver 提交两个 Pod，也没有再次调用 kubelet 的 RunPodSandbox。

runsc 命令进程结束后，沙箱可以继续运行。Sentry 承担用户态内核职责，Gofer 等组件协助处理文件访问。具体文件操作走哪条路径与 DirectFS 等运行时配置有关。本文重点跟踪 Substrate 侧一直到 runsc 的调用边界。

### 1.2 从哪里开始读

| 关注的问题 | 源码入口 |
| --- | --- |
| 有快照时是否进入这个函数 | [workflow_resume.go L798–920](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L798-L920) |
| 谁准备镜像、卷和 RPC | [main.go L849–973](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L849-L973) |
| 本篇主函数 | [main.go L680–819](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L680-L819) |
| 谁创建网络，谁限制 Actor 数量 | [hosted.go L67–131](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/hosted.go#L67-L131) |
| 谁生成最终 OCI 配置与命令 | [runsc.go L57–181](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L57-L181) |
| 谁决定可以对外接收流量 | [wakeupprobe.go L75–107](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/wakeupprobe/wakeupprobe.go#L75-L107)、[main.go L805–818](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L805-L818) |

## 二、一次 ResumeActor 为什么会调用 RunWorkload

### 2.1 先确定是否有可恢复的快照

`ResumeActor` 是控制面的激活入口。它先检查运行状态、获取 Actor Lease、准备卷并分配 Worker。进入 `ensureAteletRestored` 后才选择节点 RPC。函数名里有 Restored，但它同时处理首次冷启动。

```mermaid
flowchart TD
    A["ResumeActor"] --> B{"已经 RUNNING？"}
    B -->|是| C["返回现有 Assignment"]
    B -->|否| D["获取 Lease 并复查状态"]
    D --> E["准备卷并确定 Worker"]
    E --> F{"snapshotToResume 有结果？"}
    F -->|无| G["atelet.Run"]
    F -->|有| H["atelet.Restore"]
    G --> I["Worker.RunWorkload"]
    H --> J["Worker.RestoreWorkload"]
    I --> K["finalizeRunning"]
    J --> K
```

这里有两个容易影响压测的细节。

- 一个首次访问的 Actor 也可能已经引用模板的 Golden Snapshot 或 Source Tag。此时应跟踪 RestoreWorkload。
- 文件级恢复会重新启动应用进程，仍然从 RestoreWorkload 进入。仅在日志看到 `runsc start` 无法断定走了 RunWorkload。

源码：[workflow_resume.go L85–145](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L85-L145)、[workflow_resume.go L825–858](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L825-L858)、[main.go L1221–1286](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1221-L1286)。

### 2.2 示例贯穿全文

假定 Actor 名为 `training/swe-001`，下文用 `A` 代指实际 Actor UID，`W` 代指 Worker Pod UID。两个容器的声明顺序是 api、helper。示例只展示输入语义，不作为可直接提交的 CRD。

```yaml
resources:
  limits:
    cpu: '1500m'
    memory: 2Gi
containers:
  - name: api
    image: registry.example.com/training/api:v1
    command: ['python', '-m', 'http.server']
    args: ['8000', '--bind', '0.0.0.0']
    wakeupProbe:
      httpGet:
        port: 8000
        path: /
      timeoutSeconds: 10
  - name: helper
    image: registry.example.com/training/helper:v1
    command: ['sleep', 'infinity']
```

这里只对 api 做探针。假设镜像包含对应可执行文件，HTTP 根路径会返回 200。8000 是示例探针端口，和默认外部 HTTP 入口端口是两个配置问题，不会因探针成功自动建立 80 到 8000 的映射。

### 2.3 这几个标识为什么不能混用

| 标识 | 示例 | 用在什么地方 |
| --- | --- | --- |
| Atespace / ActorName | training / swe-001 | 逻辑寻址、日志归属 |
| ActorUid | A | 节点目录、Actor 锁、网络命名空间、cgroup 名 |
| WorkerPodUid | W | atelet 选择本机 Worker UDS |
| ActivationUid | 每次调用生成的新 UUID | 区分同一 Actor 的多次激活 |
| WorkerEpoch | 注册后的 Worker 代次 | 控制面判断执行结果是否来自当前的 Worker 进程 |
| ContainerName | api、helper | Bundle、PID 文件、日志和 runsc ID |

同一 Pod 内进程重启时 Pod UID 可以不变。Actor 也可以跨 Worker 多次激活。因此 WorkerPodUid 无法替代 WorkerEpoch，ActorUid 也无法替代 ActivationUid。控制面重入时会重新生成激活 ID，尤其要防止把响应丢失等同于启动从未发生。

## 三、RunWorkload 之前，atelet 已经做了什么

### 3.1 Worker 是如何开始接收 RPC 的

Worker 进程启动阶段先做 `cgroup.Delegate`，清理旧 Socket，在 `/var/lib/ate/workers/W/worker.sock` 监听，再注册 Worker gRPC 服务。atelet 按 Worker Pod UID 缓存 ClientConn，使用 `unix://` 连接本机 Socket。此处用的是本机 UDS 和 insecure transport credentials。跨组件的其他 mTLS 通道需要分开看。

源码：[main.go L245–273](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L245-L273)、[main.go L280–312](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L280-L312)、[nodepath.go L87–115](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/nodepath/nodepath.go#L87-L115)、[main.go L2477–2497](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L2477-L2497)。

```mermaid
sequenceDiagram
    participant C as ate-api-server
    participant L as atelet
    participant D as 节点目录
    participant W as ateworker-gvisor
    participant R as runsc
    C->>L: Run，携带 WorkerPodUid 和 ActivationUid
    L->>L: 校验 Runtime，锁定 Actor，BeginStart
    L->>D: 暂存并提交 Runtime 资产
    L->>D: 并发准备 api 和 helper 的 Bundle
    L->>L: 根据解析后的用户挂载外部卷
    L->>W: RunWorkload，经 worker.sock
    W->>W: 校验、入驻、准备网络和出口
    W->>R: create / start _sandbox
    loop 按 Spec 中的顺序
        W->>D: 组装 RootFS，写 config.json
        W->>R: create / start 应用
    end
    W->>W: WaitAll，ActivateIngress，登记会话
    W-->>L: WorkerEpoch
    L-->>C: WorkerEpoch
    C->>C: 校验代次并提交 RUNNING
```

### 3.2 为什么先暂存 runsc，再重置目录

在 [main.go L849–918](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L849-L918) 中，atelet 先解析已通告的运行时版本，进入节点侧 Actor 锁和快照启动协调，再把资产下载到 staging。拿到资产后才调用 `ResetActorDirsKeepingVolumes`，提交资产并记录版本。

假设之前一次激活还有本地状态，新版本 runsc 下载失败。先下载再重置，可以让失败发生在破坏性目录重置之前。写入 sandbox record 还让后续 Checkpoint 可以找回同一个版本，并把它记录在快照清单中。

失败清理也有边界。Worker 尚未被调用时，atelet 可以清掉已提交但未使用的资产。一旦调用过 Worker，错误返回时仍可能存在依赖这些文件的进程，资产要留给后续 Terminate、Run 或 Restore 处理。

### 3.3 镜像配置如何变成进程参数

`prepareOCIBundles` 先准备 DurableDir，再用 errgroup 并发处理每个应用容器。结果按原始索引写回 `containerSpecs[i]`。即使 helper 的镜像先命中缓存，返回顺序仍可保持 api 在前。

| 步骤 | 输出 | 源码 |
| --- | --- | --- |
| prepareOCIDirectory | 镜像、工作目录和 OverlaySpec | [oci.go L87–159](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/oci.go#L87-L159) |
| resolveProcessArgs | 最终 argv | [oci.go L251–272](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/oci.go#L251-L272) |
| resolveActorEnv | 按变量名合并后的 env | [oci.go L219–244](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/oci.go#L219-L244) |
| resolveImageUser | UID、GID 等进程身份 | [oci.go L274–316](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/oci.go#L274-L316) |
| resolveCapabilities | 应用进程的能力列表 | [oci.go L60–85](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/oci.go#L60-L85) |
| externalVolumeGroups / mountExternalVolumes | 按容器用户确定卷的组，再挂载 | [main.go L925–947](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L925-L947) |

以镜像 `ENTRYPOINT=["python"]`、`CMD=["app.py"]` 为例，按这个版本的实际函数推导：

| 模板 command | 模板 args             | 最终 argv                    |
| ------------ | --------------------- | ---------------------------- |
| 未设         | 未设                  | `["python","app.py"]`        |
| 未设         | `["worker.py"]`       | `["python","worker.py"]`     |
| `["bash"]`   | 未设                  | `["bash"]`                   |
| `["bash"]`   | `["-lc","pytest -q"]` | `["bash","-lc","pytest -q"]` |

非空 command 会清掉原镜像 CMD。拼接后长度为 0 就报错。环境变量依次加入模板、镜像和默认 PATH，同名变量第一次出现的值生效。参数按数组传递，管道、重定向、变量展开需要由显式启动的 Shell 处理。

### 3.4 一个 Bundle 实际分两次准备

atelet 清理旧 Bundle、预建 rootfs、upper、work 目录，写入下列内容。

```go
if err := imagecache.WriteSpec(bundlePath, &imagecache.OverlaySpec{
	ImageDigest:  img.Digest.String(),
	Layers:       img.LayerDirs,
	ExtraDirs:    extraDirs,
	ImageVolumes: imageVolumes,
}); err != nil {
	return nil, "", fmt.Errorf("while writing overlay spec: %w", err)
}
```

这份 OverlaySpec 描述镜像摘要、只读层、工作目录和挂载目标等。最终交给 runsc 的 OCI `config.json` 由 Worker 生成。两份文件用途不同。读到主函数注释中 “bundles 已经准备” 时，不要推断 RootFS 已在 Worker 的 mount namespace 中挂载。

### 3.5 RunWorkloadRequest 的真实字段

[main.go L952–973](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L952-L973) 对应的客户端调用如下。

```go
workerResp, err := client.RunWorkload(ctx, &ateworkerpb.RunWorkloadRequest{
	ActivationUid:         req.GetActivationUid(),
	Atespace:              actorRef.Atespace,
	ActorName:             actorRef.Name,
	ActorTemplateAtespace: req.GetActorTemplateAtespace(),
	ActorTemplateName:     req.GetActorTemplateName(),
	RunscPath:             runscPathFor(assetPaths),
	RuntimeAssetPaths:     assetPaths,
	Spec:                  spec,
	ActorUid:              actorUID,
	ActorDirs:             ateletpath.ActorDirs(actorUID),
	EgressGateway:         toWorkerEgressGateway(req.GetEgressGateway()),
	Resources:             toAteworkerResources(req.GetResources()),
})
```

`RunscPath` 选择具体可执行文件，`Spec` 携带已解析的应用信息，`ActorDirs` 传递目录位置，`Resources` 是 Actor 级资源，`EgressGateway` 用来准备出口。WorkerPodUid 已在选取 Socket 时使用，所以这里无需再通过应用容器名来寻找 Worker。

## 四、先把 140 行 RunWorkload 拆成八段

这一节建议对照 [main.go L680–819](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L680-L819) 阅读。

| 行号 | 关键函数 | 完成后可以确定什么 |
| --- | --- | --- |
| 680–699 | Validate、Require、Lock、beginRPC | 请求有效，Worker 有注册代次，已获得 Actor 锁并通过排空检查 |
| 700–714 | removeStaleSandboxLeaf、reset、Deactivate | 已处理旧沙箱叶节点，清理旧状态和路由 |
| 716–739 | PrepareEgress、hostActor、构造 runsc | Actor 已占位、网络已建立，尚未运行应用 |
| 740–766 | defer、borrow.Wait、ActivateEgress | 后续失败有清理路径，应用启动时可以使用受控出口 |
| 767–780 | cmdCreate、pinSandbox、throttleSandboxMemory、cmdStart | 建立并启动共享沙箱 |
| 782–803 | setupAppRootfs、cmdCreate、cmdStart | 按序启动所有应用 |
| 805–811 | WaitAll、ActivateIngress | 配置的探针通过，允许入口访问 |
| 813–818 | setSession、recordInitial、watchSandbox | 登记会话并尝试启动监控，返回 WorkerEpoch |

```mermaid
flowchart TD
    A["校验与 Actor UID 锁"] --> B["清残留并关闭旧路由"]
    B --> C["准备出口与 Actor 网络"]
    C --> D["注册失败清理，等待借用内存归还"]
    D --> E["启用 Egress"]
    E --> F["创建并启动 _sandbox"]
    F --> G{"还有应用容器？"}
    G -->|有| H["日志管道、RootFS、create、start"]
    H --> G
    G -->|无| I["并发等待所有已配置探针"]
    I --> J["启用 Ingress"]
    J --> K["登记会话，返回 WorkerEpoch"]
    H -.->|错误| X["撤销路由、删除容器、释放网络"]
    I -.->|错误| X
```

## 五、为什么第一步不直接执行 runsc

### 5.1 请求校验、注册代次和路径验证

```go
if err := ateworkervalidation.ValidateRunWorkloadRequest(ctx, req); err != nil {
	return nil, err
}
epoch, err := s.epoch.Require()
if err != nil {
	return nil, err
}
if err := validateRunscPath(req.GetActorUid(), req.GetActorDirs(), req.GetRunscPath()); err != nil {
	return nil, err
}
if !s.locks.Lock(ctx, req.GetActorUid()) {
	return nil, fmt.Errorf("gave up waiting for the actor's lock: %w", ctx.Err())
}
defer s.locks.Unlock(req.GetActorUid())
release, err := s.beginRPC(req.GetActorUid(), rpcRunWorkload)
if err != nil {
	return nil, err
}
defer release()
```

生成的校验器负责结构与字段约束。`epoch.Require()` 要求 Worker 已获得注册代次。`validateRunscPath` 先按 Actor UID 校验其资产根目录，再校验 runsc 路径位于允许的资产范围。这样请求不能自己指定任意根目录来证明某个程序“合法”。这一步是路径检查，资产内容校验由上游准备链路负责。

源码：[validate.go L31–37](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworkervalidation/validate.go#L31-L37)、[main.go L652–664](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L652-L664)、[sandbox_assets.go L130–172](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/sandbox_assets.go#L130-L172)。

### 5.2 同一 Actor 的两个请求同时进来怎么办

```mermaid
sequenceDiagram
    participant A as Run A1
    participant L as Actor UID 锁
    participant B as Run A2
    participant C as Run B1
    A->>L: Lock A
    L-->>A: 已持有
    B->>L: Lock A
    Note over B,L: 等待，或因调用上下文取消而退出
    C->>L: Lock B
    L-->>C: 不与 A 共用同一把锁
    A->>A: 启动、探针、收尾，失败时先清理
    A->>L: Unlock A
    L-->>B: 如果仍在等待，可以进入
```

这把锁保证同 UID 的相关操作串行，不能单独保证重复请求只执行一次。第二次 Run 取得锁后仍会走清理旧实例的逻辑。上层 Lease、atelet 本机锁、Worker UID 锁和 actorsMu 各有不同作用域。

| 机制                           | 保护对象                               |
| ------------------------------ | -------------------------------------- |
| 控制面 Actor Lease             | 控制面跨步骤生命周期操作               |
| atelet.lockActor 与 BeginStart | 节点上的目录、资产和快照启动协调       |
| Worker s.locks                 | 同一 Actor 的执行、清理和生命周期操作  |
| actorsMu                       | Worker 共享的 hostedActor 表和容量检查 |

`beginRPC` 先登记 in-flight，再检查是否进入关机流程。正在 drain 时撤销登记并返回 Unavailable。Checkpoint 在关闭过程中仍可进入，便于保存状态。参阅 [main.go L484–501](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L484-L501)、[main.go L821–827](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L821-L827)。

### 5.3 先清旧进程，为什么要晚一点删 PID 文件

```go
// Kill a leftover sentry before resetting its records, so a failed kill
// leaves them for TerminateWorkload to delete the sandbox.
if err := s.removeStaleSandboxLeaf(ctx, req.GetActorUid()); err != nil {
	return nil, err
}
if err := resetRunscStateAndPidFileDirs(req.GetActorDirs()); err != nil {
	return nil, err
}

if err := s.tunnel.Deactivate(ctx, workerstats.ActorAttributionFromRequest(req)); err != nil {
	return nil, err
}

attribution := workerstats.ActorAttributionFromRequest(req)
s.actorLogger.EmitLifecycleLog(ctx, "Actor starting", attribution)
```

若上次强制中断后留下 Sentry，先删状态目录会损失定位旧沙箱所需的记录。源码要求先清理旧 sandbox leaf，再清 runsc-state 和 pidfiles。另一个原因是 runsc 可能直接加入已有 cgroup，沿用旧限制。若上一轮从 memory.max 切到 memory.high，复用旧叶节点就可能使新 Sentry 读到错误容量。

`Actor starting` 在这几步成功后才出现，因此完全没有这条日志时，要向前查校验、锁、残留和路由清理。

---

## 六、hostActor 到底把什么放进了 Worker

### 6.1 先占位，再创建网络

`PrepareEgress` 准备出口配置。随后 `hostActor` 调用 `admitActor`，在 actorsMu 保护下修改进程内的 actors 表。此时 runsc 还没有开始执行。提前发布 attribution 的原因是启动消耗也要计入这个 Actor。

```go
var stale *actornet.SandboxSession
if old, ok := s.actors[attribution.UID]; ok {
	stale = old.network
	old.cancel()
	// the old activation's sandbox exiting from here on is not a crash
	old.stopping.Store(true)
	if old.sandbox != nil {
		old.sandbox.Close()
		old.sandbox = nil
	}
} else if len(s.actors)+s.draining >= s.maxActors {
	return nil, nil, apierror.ResourceExhausted("worker is full: %d actors", s.maxActors)
}
```

1. 如果已有相同 UID，先保留旧网络引用，取消旧生命周期上下文，标记 stopping 并关闭旧进程句柄。接下来会关闭旧网络。
2. 如果是新 UID，检查 `len(s.actors) + s.draining >= s.maxActors`，容量满时返回 ResourceExhausted。排空中的实例也占名额。
3. 新 hostedActor 有独立生命周期上下文和 activationUID。RPC 成功返回后，仍需要记账、监控和处理后续操作。
4. 关闭旧网络或创建新网络失败时，hostActor 自己撤销占位。主函数的大段 defer 此时还没注册。

源码：[hosted.go L67–131](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/hosted.go#L67-L131)。这里的本地数量检查与控制面按 CPU、内存选择 Worker 是两道不同检查。

### 6.2 第一个容易看漏的等待点：borrow.Wait

```go
if err := s.borrow.Wait(ctx); err != nil {
	return nil, err
}
// Egress is activated before the sandbox starts, ingress is activated after
// the wakeup probe (see tunnel.Tunnel.ActivateEgress).
if err := s.tunnel.ActivateEgress(attribution, egress); err != nil {
	return nil, err
}
```

为什么已经有容量还能卡在这里？设想同一个 Worker 内 Actor B 正在写大快照。快照的脏页占用了部分尚未被 Actor 预订的空闲内存。调度器看到的可分配额度和此刻真正能立即使用的内存之间会有差额。

`memborrow.Ledger` 记录这部分借用。新 Actor 已经登记自己的预算，若需要使用被借走的部分，就等待写回释放。这个等待发生在 `cmdCreate` **之前**。只记录 runsc 的耗时会漏掉它。

参考：[memborrow.go L17–39](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/memborrow/memborrow.go#L17-L39)、[main.go L725–765](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L725-L765)。

## 七、每个 Actor 为什么需要两个网络命名空间

### 7.1 先看 hostActor 传给网络层的配置

```go
session, err := actornet.ServeSandbox(ctx, actornet.SandboxNetworkConfig{
	ActorUID:   uid,
	Veth:       true,
	EgressPort: s.tunnel.EgressPort,
	DNSPolicy:  s.tunnel.ActorEgressPolicy(attribution),
	Families:   s.families,
}, s.tunnel.Egress, s.tunnel.DNSRelay)
```

`Veth: true` 决定了 gVisor 走 veth 分支。gVisor 会接管它所在网络命名空间中的接口。atunnel 需要在另一侧保留 Linux 网络栈、DNS 监听、出口接管和主动拨号能力。于是每个 Actor 建立一个 RuntimeNetNS 和一个 GatewayNetNS。

```mermaid
flowchart TB
    subgraph WP["同一个 Worker Pod"]
        T["atunnel / sandboxDialer"]
        subgraph GA["Gateway A · worker-actor:A-at"]
            A1["atside 169.254.17.1/30"]
        end
        subgraph RA["Runtime A · worker-actor:A"]
            A2["eth0 169.254.17.2/30"] --> SA["Sentry A"]
        end
        subgraph GB["Gateway B · worker-actor:B-at"]
            B1["atside 169.254.17.1/30"]
        end
        subgraph RB["Runtime B · worker-actor:B"]
            B2["eth0 169.254.17.2/30"] --> SB["Sentry B"]
        end
        T -->|按 UID 选择 A 的网关| A1
        T -->|按 UID 选择 B 的网关| B1
        A1 <-->|veth A| A2
        B1 <-->|veth B| B2
    end
```

| 对象 | Actor A 的值 | 定义 |
| --- | --- | --- |
| Runtime NetNS | `/run/netns/worker-actor:A` | [nodepath.go L123–131](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/nodepath/nodepath.go#L123-L131) |
| Gateway NetNS 名 | `worker-actor:A-at` | [sandbox.go L390–397](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/sandbox.go#L390-L397) |
| IPv4 网关与 Actor | `169.254.17.1/30`、`169.254.17.2/30` | [net.go L30–43](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/net.go#L30-L43) |
| 双栈可选地址 | `fd00:169:254::1`、`fd00:169:254::2` | [net.go L31–38](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/net.go#L31-L38) |
| 默认 HTTP 上游 | `http://169.254.17.2:80` | [net.go L37–38](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/net.go#L37-L38) |

A 和 B 可以同时监听各自的 8000，因为它们有独立的网络上下文。**同一个 Actor 的 api 和 helper 共用该沙箱网络**，如果都试图在同一地址族的相同地址和端口独占监听，仍会遇到通常的端口冲突。看到相同 IP 时，调试记录还应包含 Worker UID、Actor UID、激活 ID 和命名空间。

### 7.2 从 Go 到 netlink，veth 是怎样创建的

```mermaid
sequenceDiagram
    participant W as hostActor
    participant N as actornet
    participant G as Gateway NetNS
    participant R as Runtime NetNS
    W->>N: ServeSandbox，Veth=true
    N->>R: CreateNamed，准备 sysctl 和 lo
    N->>G: CreateNamed，准备 sysctl 和 lo
    G->>R: LinkAdd，PeerNamespace 指向 Runtime FD
    N->>G: atside 配置 .1 并设为 UP
    N->>R: eth0 配置 .2，UP，默认路由经 .1
    N->>G: 安装 nftables 规则
    N->>G: 启动 DNS Relay 和出口监听
    N-->>W: 返回带两个命名空间句柄的 Session
```

核心实现只需看这几行：

```go
veth := &netlink.Veth{
	LinkAttrs: netlink.LinkAttrs{Name: gatewayVethName, NumTxQueues: 1, NumRxQueues: 1},
	PeerName:  ActorVethName,
	// Create the peer directly in the actor's namespace. Moving a
	// netdev across namespaces afterwards costs several times the
	// whole setup, all of it under the global RTNL lock, and this
	// runs on the resume path.
	PeerNamespace: netlink.NsFd(int(actorNS)),
}
if err := netlink.LinkAdd(veth); err != nil {
	return fmt.Errorf("while creating the veth pair: %w", err)
}
```

`PeerNamespace` 让内核创建 veth 时直接把对端放进 Actor 的命名空间。先创建再跨 Namespace 搬动设备会增加全局 RTNL 锁下的工作，高频激活时影响并发。其后通过 AddrReplace、LinkSetUp、RouteReplace 完成地址和路由，gVisor 启动时导入这些设置。

直观理解是，在 Actor 的网络视图中，发往外部的流量从 eth0 去往 .1，而 .1 是此 Actor 私有的网关。此处没有为每个 Actor 从 Kubernetes CNI 再分配一个 Pod IP。

源码：[sandbox.go L79–139](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/sandbox.go#L79-L139)、[sandbox.go L195–275](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/sandbox.go#L195-L275)、[sandbox.go L478–515](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/sandbox.go#L478-L515)。

### 7.3 为什么 Go 代码必须 LockOSThread

Linux 的 network namespace 切换针对线程。若 goroutine 切换命名空间后迁移到另一条 OS 线程，后续的 LinkAdd 可能落在错误的网络环境，原线程也可能留在错误的 Namespace。

`netns.Do` 的实际顺序如下。

```go
func Do(ctx context.Context, targetNS Handle, do func(context.Context) error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	// We need to create the new NS, then switch back to the current netns.
	curNetNS, err := vishnetns.Get()
	if err != nil {
		return fmt.Errorf("while getting current netns: %w", err)
	}
	// Registered before the restoring defer below since deferred calls are LIFO.
	defer curNetNS.Close()
	defer func() {
		if err := vishnetns.Set(curNetNS); err != nil {
			// Better to blow up the program than continue execution with
			// one OS thread randomly in a different netns.
			panic(fmt.Sprintf("Failed to restore original netns: %v", err))
		}
	}()

	if err := vishnetns.Set(targetNS); err != nil {
		return fmt.Errorf("setting target netns: %w", err)
	}
	if err := do(ctx); err != nil {
		return fmt.Errorf("while executing function in target netns: %w", err)
	}
	return nil
}
```

defer 逆序执行，先切回原命名空间，再关闭旧句柄，最后解锁 OS 线程。恢复失败时实现选择 panic，避免把处于错误命名空间的线程送回调度器。已在目标 Namespace 创建的 Socket 保留其网络归属，后续服务循环无需让所有 goroutine 长时间占用专门线程。

源码：[netns.go L114–149](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/netns/netns.go#L114-L149)。

### 7.4 两个相同的 169.254.17.2，探针如何选对

`sandboxDialer(A)` 每次按 UID 在 actors 表取出当前网络 Session。`SandboxSession.Dialer()` 在互斥锁保护下检查网络是否已关闭，并复制 GatewayNetNS 的 FD。随后释放锁，以这个副本完成拨号，返回后关闭副本。这样即使清理流程同时关闭原句柄，本次拨号也持有自己的引用。

```mermaid
flowchart TD
    Q["探针或 Ingress 要访问 169.254.17.2:8000"] --> U["sandboxDialer 读取 Actor UID"]
    U --> S{"当前 Session 存在？"}
    S -->|否| E["返回 Actor 未托管或网络已关闭"]
    S -->|是| D["复制对应 GatewayNetNS FD"]
    D --> N["netns.Dialer 在该网关中建立连接"]
    N --> V["本实例 veth 的对端"]
    V --> A["api 容器进程"]
```

源码：[hosted.go L224–237](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/hosted.go#L224-L237)、[sandbox.go L608–623](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/sandbox.go#L608-L623)。由此可知，在 Worker 初始网络空间直接 curl 这个 IP，不能复现应用探针所走的路径。

### 7.5 出站 TCP 和 DNS 为什么走两条路径

网关侧使用 Go nftables 库把规则写进目标 Namespace。代码关闭常规转发，并对 forward 链设置默认丢弃。它将允许代理的流量送往本地服务。

```mermaid
flowchart TD
    A["Actor 发包"] --> B["eth0 → atside"]
    B --> C{"网关侧分类"}
    C -->|访问网关 DNS| D["本地 UDP / TCP 53 Relay"]
    C -->|其他受限链路本地或非 TCP 流量| E["按过滤规则拒绝"]
    C -->|可代理的外部 TCP| F["PREROUTING REDIRECT"]
    F --> G["atunnel 读取原始目的地址"]
    G --> H["经受控出口处理"]
    D --> I["按 DNS 策略解析"]
```

更具体地看，过滤链先处理本地 Actor 子网和必要的 IPv6 邻居发现例外，再拒绝其他受限链路本地地址、非 TCP 流量。NAT 链对符合条件的子网外 TCP 执行 REDIRECT，目标为配置的 EgressPort。`SO_ORIGINAL_DST` 可用于取得重定向前的目的地。访问网关上的 DNS 端口不走这条外部 TCP 重定向路径。

**网络存在、监听 Socket 存在、该 Actor 的出口已激活是三个时点。** ServeSandbox 建立网络和监听，ActivateEgress 才在沙箱启动前激活该 Actor 的出口。设计允许应用初始化时发起必要的出站调用，同时让外部请求等待应用完成初始化。

源码：[sandbox.go L142–174](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/sandbox.go#L142-L174)、[sandbox.go L290–383](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/sandbox.go#L290-L383)、[main.go L759–766](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L759-L766)。

---

## 八、目录、Bundle 和三个不同的“根”

### 8.1 实际文件放在哪里

定义 `D=/var/lib/ate/actors/A`，下列 A 是 UID 占位符。目录基于 [nodepath.go L27–36](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/nodepath/nodepath.go#L27-L36)、[ateletpath.go L105–110](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/internal/ateletpath/ateletpath.go#L105-L110)、[ateletpath.go L179–190](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/internal/ateletpath/ateletpath.go#L179-L190)、[actorpath.go L31–48](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/actorpath.go#L31-L48) 拼接。

| 位置 | 写入方 / 读取方 | 作用 |
| --- | --- | --- |
| `/var/lib/ate/workers/W/worker.sock` | Worker 监听，atelet 连接 | 本机管理 RPC |
| `D/sandbox-assets/` | atelet 准备，Worker 读取 | 选定版本的运行时资产 |
| `D/runsc-state/` | runsc | 本 Actor 的运行时状态根 |
| `D/pidfiles/_sandbox.pid` | runsc 写，Worker 读 | 定位沙箱进程 |
| `D/bundles/_sandbox/config.json` | Worker | 沙箱配置 |
| `D/bundles/api/config.json` | Worker | api 应用进程配置 |
| `D/bundles/api/rootfs/` | Worker 挂载，Gofer 等访问 | 应用可见根目录的来源 |
| `D/bundles/api/upper/`、`work/` | Worker | 当前 Bundle 私有可写层及 OverlayFS 工作区 |
| `D/bundles/helper/` | atelet 与 Worker 分阶段准备 | 与 api 分开的应用 Bundle |

```mermaid
flowchart TB
    D["Actor A 的根目录"] --> R["runsc-state"]
    D --> P["pidfiles"]
    D --> B["bundles"]
    D --> V["sandbox-assets"]
    B --> S["_sandbox"]
    B --> A["api"]
    B --> H["helper"]
    A --> C["config.json"]
    A --> M["rootfs 挂载点"]
    A --> U["upper / work"]
    V --> X["runsc 可执行文件"]
    X -->|运行状态| R
    X -->|读取配置| C
```

### 8.2 为什么每个 Actor 都能使用 _sandbox 这个名字

- `runsc -root D/runsc-state` 选择 runsc 管理状态的目录，同一 Actor 的各条命令都要保持一致。
- `create -bundle D/bundles/api` 告诉 runsc 从哪个目录读取 OCI 配置。
- `config.json` 中的 `root.path = "rootfs"` 指向当前应用 Bundle 下的文件系统。

两个 Actor 可以分别使用相同的 `_sandbox` 和 `api` 容器 ID，因为 runsc 看到的是不同的状态根。反过来，同一 Actor 的应用和沙箱即便有正确的 annotations，如果指向不同的状态根，也无法按预期关联。

## 九、为什么要先 create 和 start 一个 _sandbox

### 9.1 第一次 create 没有启动 Python

```go
// Attribute the sandbox's runsc CLI output to the actor.
pw, err := s.actorLogger.StartJSONLogPipe(attribution, ocispec.SandboxID)
if err != nil {
	return nil, fmt.Errorf("while starting sandbox log pipe: %w", err)
}
defer pw.Close()
if err := rcmd.cmdCreate(ctx, pw, ocispec.SandboxID, nil); err != nil {
	return nil, fmt.Errorf("while creating the sandbox: %w", err)
}
s.pinSandbox(ctx, hosted, req.GetActorDirs())
s.throttleSandboxMemory(ctx, hosted)
if err := rcmd.cmdStart(ctx, pw, ocispec.SandboxID); err != nil {
	return nil, fmt.Errorf("while starting the sandbox: %w", err)
}
```

`ocispec.SandboxID` 的值为 `"_sandbox"`。它是 runsc 用来管理共享沙箱的对象标识。该版本使用 `-no-root-container`，没有在这一步启动一个额外的业务容器或假想的 pause 镜像。

```mermaid
sequenceDiagram
    participant W as Worker
    participant R as runsc CLI
    participant S as 共享 Sandbox
    participant A as api
    participant H as helper
    W->>R: create -no-root-container _sandbox
    R->>S: 创建沙箱执行环境
    W->>W: 获取 pidfd，按需切换内存限制
    W->>R: start _sandbox
    W->>R: create api
    R->>S: 按 sandbox-id 加入
    W->>R: start api
    S->>A: 运行 Python
    W->>R: create helper
    R->>S: 复用同一沙箱
    W->>R: start helper
    S->>H: 运行 sleep
```

### 9.2 配置怎样声明“加入同一个沙箱”

`cmdCreate` 在每次运行 CLI 前调用 `writeSpec`。如果名字是 _sandbox，Worker 自己创建 Bundle 目录并调用 BuildSandbox。否则在 r.containers 中按名字找到应用配置，调用 Build。最后统一执行 ShapeGVisor 和 Save。

```go
func (r *runsc) writeSpec(containerName string) error {
	bundlePath := ociBundlePath(r.actorDirs, containerName)
	var spec *specs.Spec
	if containerName == ocispec.SandboxID {
		// atelet makes only the application containers' bundles.
		if err := os.MkdirAll(bundlePath, 0o700); err != nil {
			return fmt.Errorf("while creating bundle %q: %w", bundlePath, err)
		}
		spec = ocispec.BuildSandbox(r.actorUID)
	} else {
		i := slices.IndexFunc(r.containers, func(c *ateworkerpb.Container) bool { return c.GetName() == containerName })
		if i < 0 {
			return fmt.Errorf("container %q is not in the workload spec", containerName)
		}
		spec = ocispec.Build(ocispec.Options{ActorUID: r.actorUID, ActorDirs: r.actorDirs, Container: r.containers[i]})
	}
	ocispec.ShapeGVisor(spec, ocispec.GVisorOptions{
		ActorUID:       r.actorUID,
		ActorDirs:      r.actorDirs,
		ContainerName:  containerName,
		DurableVolumes: r.durableVolumes,
		Size:           r.size,
	})
	return ocispec.Save(bundlePath, spec)
}
```

`BuildSandbox` 初始只提供 hostname 和 namespaces。应用的 `Build` 则包含 process、可写 rootfs、挂载、资源及命名空间。两条分支都用 `nodepath.ActorNetNSPath(actorUID)`。真正关联沙箱的关键信息是下面这组 annotations。

| annotation                         | _sandbox | api       | helper    |
| ---------------------------------- | -------- | --------- | --------- |
| `io.kubernetes.cri.container-name` | _sandbox | api       | helper    |
| `io.kubernetes.cri.container-type` | sandbox  | container | container |
| `io.kubernetes.cri.sandbox-id`     | 不填     | _sandbox  | _sandbox  |

这些键沿用 CRI 约定，写入者是 Worker 自己的 OCI 构造函数。此处没有额外创建 Kubernetes Pod 的 API 请求。

### 9.3 以 api 为例，实际配置的重点字段

下面是按上述输入推导的字段节选。省略 env、身份、完整 mount 和其他 namespace，仅用于比对，不能当成完整 OCI 配置运行。

```json
{
  "hostname": "actor",
  "process": {
    "args": ["python", "-m", "http.server", "8000", "--bind", "0.0.0.0"],
    "cwd": "/",
    "rlimits": [{ "type": "RLIMIT_NOFILE", "hard": 1048576, "soft": 1048576 }]
  },
  "root": { "path": "rootfs", "readonly": false },
  "annotations": {
    "io.kubernetes.cri.container-name": "api",
    "io.kubernetes.cri.container-type": "container",
    "io.kubernetes.cri.sandbox-id": "_sandbox"
  },
  "linux": {
    "namespaces": [{ "type": "network", "path": "/run/netns/worker-actor:A" }],
    "cgroupsPath": "/A-api",
    "resources": {
      "cpu": { "quota": 150000, "period": 100000 },
      "memory": { "limit": 2147483648 }
    }
  }
}
```

该示例假定镜像未设置其他工作目录。Build 将解析后的应用能力填入 Bounding、Effective 和 Permitted，Inheritable 与 Ambient 留空。Worker 的外层 SYS_ADMIN 不会因为调用 runsc 就自动写进应用的 process.capabilities。

### 9.4 ShapeGVisor 还改了什么

1. 对 DurableDir 在沙箱 spec 上写入 `dev.gvisor.spec.mount.<name>.*` 提示，包括 tmpfs、share、source 和权限。卷名先排序去重。
2. 去掉 runsc 自行管理的 /dev、/dev/pts、mqueue 和忽略的 strictatime，避免重复配置。
3. 如果 /tmp 仍是 tmpfs 且声明了内存预算，将其 size 设为预算的一半。2 GiB 对应 1 GiB。使用外部卷替换 /tmp 时不套用这条规则。
4. 缺省 cgroupsPath 时填入由 Actor UID 和容器名组成的路径，再应用 Actor 资源。Save 将最终 JSON 以 0600 权限写入 Bundle。

源码：[ocispec.go L84–103](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ocispec/ocispec.go#L84-L103)、[ocispec.go L124–180](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ocispec/ocispec.go#L124-L180)、[gvisor.go L47–104](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ocispec/gvisor.go#L47-L104)、[ocispec.go L199–209](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ocispec/ocispec.go#L199-L209)。

---

## 十、把 cmdCreate 和 cmdStart 展开成实际命令

### 10.1 参数顺序是怎样拼出来的

源码：[runsc.go L57–86](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L57-L86)、[runsc.go L101–108](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L101-L108)、[runsc.go L138–181](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L138-L181)、[flags.go L54–67](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/flags.go#L54-L67)。

```go
func (r *runsc) buildArgs(command, containerName string, extraArgs ...string) []string {
	cfg := r.flags.get()
	globalFlags := cfg.globalFlags(command)
	subcommandFlags := cfg.subcommandFlags(command)

	args := make([]string, 0,
		len(globalFlags)+1+2+1+len(subcommandFlags)+len(extraArgs)+1)
	args = append(args, globalFlags...)
	if r.enableCoreTags {
		args = append(args, "--enable-core-tags")
	}
	args = append(args, "-root", runscStateDir(r.actorDirs))
	args = append(args, command)
	args = append(args, subcommandFlags...)
	args = append(args, extraArgs...)
	if containerName != "" {
		args = append(args, containerName)
	}
	return args
}
```

依次拼接公共全局参数、当前命令专属的全局参数、可选 core tags、状态目录、命令名、子命令选项、额外参数和最后的容器 ID。`-root` 位于 create 前，`-bundle` 位于 create 后。`-no-root-container` 只对 _sandbox 添加。

Worker 从 `KO_DATA_PATH` 或本地配置路径加载 [internal_flags.json](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/kodata/internal_flags.json)。固定提交中内容如下。

```json
{
  "globalFlags": [
    "-log-format",
    "json",
    "--alsologtostderr",
    "--allow-suid",
    "--host-settings=ignore"
  ],
  "commands": {
    "create": {
      "globalFlags": ["--cpu-num-from-quota"]
    },
    "start": {
      "globalFlags": ["-allow-connected-on-save"]
    },
    "restore": {
      "globalFlags": ["--cpu-num-from-quota"],
      "subcommandFlags": ["-background", "-detach"]
    },
    "delete": {
      "subcommandFlags": ["-force"]
    }
  }
}
```

### 10.2 双容器示例对应的六次命令

这里用 Bash 数组展示每次 argv 的边界，假定使用上述 flags、没有额外 core tags、没有文件恢复参数。A 是示意 UID。实际 Worker 直接使用 exec.CommandContext，不经过 Bash。下列命令依赖已建立的网络、挂载、Bundle 和日志管道，**不要在运行中的 Worker 上重复执行**。

```bash
D=/var/lib/ate/actors/A
RUNSC="$D/sandbox-assets/gvisor/runsc"
COMMON=(-log-format json --alsologtostderr --allow-suid --host-settings=ignore)
CREATE=("$RUNSC" "${COMMON[@]}" --cpu-num-from-quota -root "$D/runsc-state" create)
START=("$RUNSC" "${COMMON[@]}" -allow-connected-on-save -root "$D/runsc-state" start)

# 1、2：共享沙箱
GOMAXPROCS=2 "${CREATE[@]}" -no-root-container \
  -bundle "$D/bundles/_sandbox" -pid-file "$D/pidfiles/_sandbox.pid" _sandbox
# Worker 在两次命令之间 pinSandbox 和 throttleSandboxMemory
GOMAXPROCS=2 "${START[@]}" _sandbox

# 3、4：api
GOMAXPROCS=2 "${CREATE[@]}" \
  -bundle "$D/bundles/api" -pid-file "$D/pidfiles/api.pid" api
GOMAXPROCS=2 "${START[@]}" api

# 5、6：helper
GOMAXPROCS=2 "${CREATE[@]}" \
  -bundle "$D/bundles/helper" -pid-file "$D/pidfiles/helper.pid" helper
GOMAXPROCS=2 "${START[@]}" helper
```

路径依据：[nodepath.go L54–58](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/nodepath/nodepath.go#L54-L58)、[sandbox_assets.go L130–154](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/sandbox_assets.go#L130-L154)、[sandbox_assets.go L248–255](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/sandbox_assets.go#L248-L255)、[actorpath.go L31–48](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/actorpath.go#L31-L48)。实际程序始终以请求中的 RunscPath 为准。`GOMAXPROCS=2` 是 Worker 给 runsc 命令进程设置的 Go 运行时参数，和业务容器的 1500m CPU 限额、Python 进程的环境变量是三件事。

### 10.3 create 成功与 start 成功有什么差别

`cmdCreate` 先写 OCI Spec，再为命令绑定 stdout 和 stderr，调用 `cmd.Run()` 等待 CLI 结束。create 成功表明 runsc 完成了创建阶段。`cmdStart` 则推进对应对象的启动。应用启动命令返回时，Python 可能尚未完成模块导入或端口监听。因此还有后面的 WakeupProbe。

如果有 N 个应用容器，正常冷启动的 create/start 共 `2 × (N + 1)` 次。这里只计主路径中的两种子命令，没有包含退出检测、清理或后台查询。

## 十一、create 与 start 中间为什么要插入两个调用

### 11.1 pinSandbox 拿到的是进程句柄

```go
if err := rcmd.cmdCreate(ctx, pw, ocispec.SandboxID, nil); err != nil {
	return nil, fmt.Errorf("while creating the sandbox: %w", err)
}
s.pinSandbox(ctx, hosted, req.GetActorDirs())
s.throttleSandboxMemory(ctx, hosted)
if err := rcmd.cmdStart(ctx, pw, ocispec.SandboxID); err != nil {
	return nil, fmt.Errorf("while starting the sandbox: %w", err)
}
```

`pinSandbox` 调用 openSandboxProcess，通过沙箱 PID 打开 pidfd 并保存到 hostedActor。数字 PID 可能被复用，pidfd 给后续监控提供了指向特定进程的句柄。这里的 pin 与 CPU 绑核、锁定内存无关。

打开失败时函数记录 Warning 并返回，RunWorkload 仍可能成功；随后 watchSandbox 会提示无法可靠报告崩溃。因此要求实例可观测的场景，还应监控这类告警。

源码：[hosted.go L171–181](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/hosted.go#L171-L181)、[sandboxexit.go L40–58](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/sandboxexit.go#L40-L58)、[crash.go L42–54](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/crash.go#L42-L54)。

### 11.2 Worker cgroup 和 Actor cgroup 的对应关系

Worker 启动阶段先把自身进程移到 worker 叶节点，再启用可委托的控制器。ShapeGVisor 默认把各对象放入 `"/" + actorUID + "-" + containerName`。把 `A`、连接符 `-` 和 `_sandbox` 直接拼接，结果就是 `A-_sandbox`。

```mermaid
flowchart TB
    R["Worker 私有 cgroup 可见根"] --> W["worker"]
    R --> S["A-_sandbox"]
    R --> A["A-api"]
    R --> H["A-helper"]
    R --> B["B-_sandbox"]
    W --> P["ateworker 管理进程"]
    S --> G["Actor A 的 Sentry"]
```

这是 OCI 配置中的目标层级。`A-api` 和 `A-helper` 与 `A-_sandbox` 是同一可见根下的路径。不要把应用容器的配置路径直接当成全部沙箱内进程各自的宿主机内存归属，更不能把三个文件中的 limit 相加当作 Actor 的资源预订量。

`Build` 先读容器级 resources，`ShapeGVisor` 最后调用 `Size.ApplyToOCISpec`。该版本会把已设置的 Actor CPU、内存值写到对应的 OCI 字段；未设置的维度保留原值。想确认最终生效的约束，应依次看输入、生成的 config.json、进程实际所在的 cgroup。

| 示例输入          | 计算                 | OCI 输出                          |
| ----------------- | -------------------- | --------------------------------- |
| CPU 1500m         | 1500 × 100000 / 1000 | period 100000 µs，quota 150000 µs |
| Memory 2 GiB      | 2 × 1024³            | 2147483648 bytes                  |
| /tmp 为默认 tmpfs | 2 GiB / 2            | size=1073741824                   |

源码：[cgroup.go L35–103](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/cgroup/cgroup.go#L35-L103)、[gvisor.go L96–104](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ocispec/gvisor.go#L96-L104)、[sizing.go L67–98](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/sizing/sizing.go#L67-L98)。

### 11.3 为什么设置了 memory.max，运行后又可能看到 memory.high

runsc 在 create 时会读取 memory.max，影响 Sentry 对可用总内存的判断。Worker 需要等 create 完成后，才根据 PSI 支持情况决定是否切换内存控制方式。

```mermaid
flowchart TD
    A["create 读取初始 memory.max"] --> B{"Worker 检测到 cgroup PSI？"}
    B -->|否| C["保留 memory.max"]
    B -->|是| D["尝试把限制移到 memory.high"]
    D -->|失败| C
    D -->|成功| E["启动该实例的 MemoryGuard"]
    E --> F{"持续停滞或严重超额？"}
    F -->|否| E
    F -->|是| G["针对目标 cgroup 执行清理"]
```

项目注释记录了特定 runc 与 systemd 组合的风险：若外层 scope 的 OOMPolicy 为 kill，一个 Actor 遭遇内核 OOM 可能导致整个 Worker 被停止。项目在具备条件时使用 memory.high 节流，并以用户态监控决定是否终止目标 cgroup。memory.high 不是硬上限，仍需给父级预留余量。

| 判断条件   | 该版本实现                                                  |
| ---------- | ----------------------------------------------------------- |
| 启用条件   | Worker 启动时检查 PSI，切换失败保留 memory.max              |
| 检查间隔   | MemoryGuardInterval 为 250 ms                               |
| 快速排除   | memory.current 低于限制的 15/16 时清空采样                  |
| 明显超额   | 排除文件页缓存后的 used 大于 limit + min(limit/16, 16 MiB)  |
| 接近上限时 | 观察自己的 high 事件及 memory.pressure 的 some total 增量   |
| 时间窗口   | 目标 2 秒，至少观察 1 秒，停滞比例达到 25% 且 high 事件增加 |

在 2 GiB 的例子里，明显超额分支使用的增量是 16 MiB。单次读取 memory.current 高于 2 GiB 不能直接断言会被杀，尤其当 Worker 刚完成快照写入时。**快照借用账本控制启动时机，MemoryGuard 处理沙箱运行时的内存压力。**

源码：[main.go L289–305](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L289-L305)、[memlimit.go L36–75](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/memlimit.go#L36-L75)、[memguard.go L28–58](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/cgroup/memguard.go#L28-L58)、[memwatch.go L31–113](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/cgroup/memwatch.go#L31-L113)。

## 十二、应用 RootFS 如何真正挂载

### 12.1 先启动共享沙箱，再逐个处理应用

```go
for _, ac := range req.GetSpec().GetContainers() {
	pw, err := s.startContainerLogs(hosted, rcmd, ac.GetName())
	if err != nil {
		return nil, fmt.Errorf("while starting json log pipe for %q: %w", ac.GetName(), err)
	}
	defer pw.Close()
	if err := setupAppRootfs(req.GetActorDirs(), ac.GetName()); err != nil {
		return nil, fmt.Errorf("while composing %q rootfs: %w", ac.GetName(), err)
	}
	if err := rcmd.cmdCreate(ctx, pw, ac.GetName(), nil); err != nil {
		return nil, fmt.Errorf("while creating %q application container: %w", ac.GetName(), err)
	}
	if err := rcmd.cmdStart(ctx, pw, ac.GetName()); err != nil {
		return nil, fmt.Errorf("while starting %q application container: %w", ac.GetName(), err)
	}
}
```

这一段是普通 for 循环，顺序为 api 的日志、RootFS、create、start，随后才处理 helper。没有在每次 start 后立即等待对应探针。如果 api 启动后需要连接 helper，它可以在自己的初始化重试逻辑中等待后者，但不能依赖 Worker 在启动 api 前先让 helper 就绪。

### 12.2 从镜像层到 rootfs

```go
func setupAppRootfs(actorDirs *ateworkerpb.ActorDirs, containerName string) error {
	bundle := ociBundlePath(actorDirs, containerName)
	if err := imagecache.SetupBundleRootfs(bundle); err != nil {
		return err
	}
	return actornet.WriteRootfsEtcFiles(filepath.Join(bundle, "rootfs"), ocispec.Hostname)
}
```

```mermaid
flowchart TB
    subgraph Node["节点可复用的镜像数据"]
        L1["只读基础层"]
        L2["只读应用层"]
    end
    subgraph Bundle["bundles/api"]
        U["私有 upper"]
        W["私有 work"]
        M["rootfs 挂载点"]
    end
    L1 --> O["Worker 中的 OverlayFS mount"]
    L2 --> O
    U --> O
    W --> O
    O --> M
    M --> E["补目录和权限，写入 hosts 与 resolv.conf"]
    E --> G["runsc / Gofer 解析应用根"]
```

atelet 和 Worker 共享目录中的文件，但只有 Worker 在自己的 Mount Namespace 里执行本次挂载。宿主机上能看到 rootfs 目录，并不保证能从宿主机的挂载视图看到同一份合并结果。排查镜像文件缺失时，先确认观察的是谁的 mountinfo。

### 12.3 SetupBundleRootfs 的实际分支

| 步骤 | 代码行为 | 设计原因 |
| --- | --- | --- |
| 读取描述 | ReadSpec 出错则返回，spec 为 nil 时直接成功 | 区分缺省路径和组装失败 |
| 准备层 | 对每层执行 FinalizeLayer | 处理镜像删除标记和 opaque 目录语义 |
| 清残留 | 对旧 rootfs 尝试 MNT_DETACH | 处理上次挂载后中断的情况 |
| 权限 | 将 rootfs 和 upper 调整到 0755 | 非 root 应用需要穿越根目录 |
| 零层镜像 | 在空目录上创建 ExtraDirs | 不调用普通 Overlay 挂载 |
| 常规镜像 | 以 layers、upper、work 组合 OverlayFS | 复用只读层，隔离本次写入 |
| 补齐目录 | 创建卷目标与工作目录，修正隐式父目录元数据 | copy-up 写入私有 upper，避免修改共享层 |
| 收尾 | 设置 Image Volume，再写应用的 /etc 文件 | 保证运行时能解析挂载和网络配置 |

源码：[rootfs.go L28–36](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/rootfs.go#L28-L36)、[bundle_linux.go L45–113](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache/bundle_linux.go#L45-L113)、[bundle_linux.go L272–349](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache/bundle_linux.go#L272-L349)、[etcfiles.go L24–39](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/actornet/etcfiles.go#L24-L39)。

### 12.4 为什么节点支持容器 OverlayFS 仍可能启动失败

这段代码使用 Linux 新挂载 API。大致顺序如下。

```mermaid
flowchart TD
    F["fsopen overlay"] --> L["逐层 fsconfig lowerdir+"]
    L --> U["设置 upperdir 和 workdir"]
    U --> V["设置 volatile"]
    V --> C["fsconfig create"]
    C --> M["fsmount 创建挂载对象"]
    M --> T["move_mount 接到 rootfs"]
```

`lowerdir+` 允许逐层追加 lowerdir。仓库的诊断提示给出 Linux 6.7+ 或带回移的 6.6.23+。发行版可能有额外 backport，实际能力比单独比较版本号更可靠。如果日志包含 lowerdir+ 或 EINVAL，应核对运行内核、OverlayFS 支持、挂载参数和目标文件系统，而不是先去检查镜像入口命令。

`volatile` 允许减少该临时 upper 的同步成本。项目将它视作一次激活期间的临时层。它与 Checkpoint 时由 runsc 保存的文件系统状态有不同生命周期。**直接备份这个 upper 目录不能替代 Actor Snapshot**，更不包含进程内存、已打开的文件描述符或 Sentry 状态。

源码：[bundle_linux.go L168–240](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache/bundle_linux.go#L168-L240)、[main.go L977–996](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L977-L996)。

---

## 十三、什么时候才算真正启动成功

### 13.1 启动容器串行，等待探针并行

```go
// Block until every wakeup-probe-enabled container reports 200.
if err := wakeupprobe.WaitAll(ctx, req.GetSpec().GetContainers(), actornet.ActorVethIP, wakeupprobe.DialFunc(s.sandboxDialer(req.GetActorUid()))); err != nil {
	return nil, fmt.Errorf("while waiting for container wakeup probe: %w", err)
}
if err := s.tunnel.ActivateIngress(attribution, s.sandboxDialer(req.GetActorUid())); err != nil {
	return nil, err
}

s.actorLogger.EmitLifecycleLog(ctx, "Actor started", attribution)
s.setSession(req.GetActorUid(), &workloadSession{rcmd: rcmd, containers: containerNames(req.GetSpec().GetContainers())})
s.recordInitial(ctx, hosted)
s.watchSandbox(ctx, hosted, req.GetRunscPath(), req.GetActorDirs(), req.GetSpec().GetContainers())

return &ateworkerpb.RunWorkloadResponse{WorkerEpoch: epoch}, nil
```

`WaitAll` 遍历应用，只为有 wakeupProbe 的容器启动 goroutine，使用 `errgroup.WithContext` 合并结果。一个探针失败会触发同组其他探针的取消。全部未配置时，这一关直接通过。

```mermaid
sequenceDiagram
    participant W as Worker
    participant N as Actor 网关
    participant A as api
    participant T as atunnel
    W->>T: ActivateEgress
    W->>A: 启动 api 后继续启动 helper
    W->>N: 使用 A 的专用 Dialer
    N->>A: GET / 端口 8000
    A-->>N: 503，初始化中
    N-->>W: 本轮未就绪
    W->>N: 再次探测
    N->>A: GET /
    A-->>N: 200
    N-->>W: 所有已配置探针通过
    W->>T: ActivateIngress
    W->>W: 登记 Session，启动监控
```

| 项目 | 该版本行为 |
| --- | --- |
| 请求方法 | HTTP GET，按 httpGet 的端口和路径构造 URL |
| 成功条件 | 最终响应必须为 200，204 也不成功 |
| 单次请求 | 客户端超时 250 ms |
| 失败后的等待 | 1 ms 再尝试，实际间隔还要加上请求和调度耗时 |
| 总体超时 | timeoutSeconds 必须大于 0，在尝试前检查 deadline，同时受父 context 影响 |
| 没配置探针的容器 | 跳过，不判断应用层是否已经可以工作 |

这里有一个实用的诊断方法。假设 api 配置了探针，helper 没有。如果 api 的 200 只说明 HTTP 服务已经监听，helper 初始化失败仍不一定阻止入口打开。对存在强依赖的服务，可以在 api 的就绪端点检查依赖，或为确实需要就绪的 helper 配置独立探针。

源码：[wakeupprobe.go L42–45](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/wakeupprobe/wakeupprobe.go#L42-L45)、[wakeupprobe.go L59–87](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/wakeupprobe/wakeupprobe.go#L59-L87)、[wakeupprobe.go L107–169](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/wakeupprobe/wakeupprobe.go#L107-L169)。Worker Pod 自己的 /readyz 由 kubelet 观察，不能替代这里的 Actor 唤醒探针。

### 13.2 Actor started 与控制面 RUNNING 的时间差

应用探针全部通过后，Worker 激活 Ingress，写 `Actor started`，保存 runsc 包装对象和容器名，记录初始统计，启动监控，最终返回 WorkerEpoch。atelet 把这个代次返回给控制面。

`finalizeRunning` 再读 Actor 和 Worker，比较本次结果和已注册代次：

| 条件 | 行为 |
| --- | --- |
| Worker 记录不存在 | 返回 Aborted |
| 返回的 epoch 小于已注册 epoch | 旧进程结果，返回 Unavailable，要求重试 |
| 返回的 epoch 大于已注册 epoch | 代次不符合预期，返回 Internal |
| 二者相等 | 带读到的 Actor 前置条件更新 RUNNING、WorkerEpoch、ActorActivationUid、WorkerPodIps |

如果刚看到 Actor started，随后 Worker 重启，控制面仍可能拒绝这次结果。成功的节点 RPC 和数据库状态提交之间存在窗口。调用方超时时，先检查当前 assignment 和 activation，再决定是否重试。

源码：[workflow_resume.go L950–995](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L950-L995)。

## 十四、如果第二个容器失败，谁负责回滚

### 14.1 用 helper 的 RootFS 挂载失败走一遍

假设 api 已经启动，helper 的 mountOverlay 失败。Worker 会返回带容器名的错误。由于命名返回值 retErr 非空，触发 hostActor 成功后注册的 defer。

```go
defer func() {
	if retErr != nil {
		if hosted.memory.Killed() {
			retErr = fmt.Errorf("killed for exceeding its memory limit: %w", retErr)
		}
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		if err := s.tunnel.Deactivate(cleanupCtx, workerstats.ActorAttributionFromRequest(req)); err != nil {
			slog.WarnContext(cleanupCtx, "Failed to deactivate actor networking after Run failure", slog.Any("err", err))
		}
		if err := s.teardownContainers(cleanupCtx, rcmd, req.GetActorUid(), req.GetActorDirs(), req.GetSpec().GetContainers()); err != nil {
			slog.WarnContext(cleanupCtx, "Failed to clean up runsc containers after Run failure",
				"actorUID", req.GetActorUid(), "err", err)
		}
		if err := s.unhostActor(cleanupCtx, req.GetActorUid()); err != nil {
			slog.WarnContext(cleanupCtx, "Failed to clean up actor network after Run failure", slog.Any("err", err))
		}
	}
}()
```

```mermaid
flowchart TD
    A["helper RootFS 组装失败"] --> B["retErr 非空"]
    B --> C["保留上下文值，另设 30 秒清理预算"]
    C --> D["Deactivate 关闭该 Actor 路由"]
    D --> E["删除 api、helper、_sandbox"]
    E --> F{"runsc delete 成功？"}
    F -->|是| G["重置状态并卸载 Bundle"]
    F -->|否| H["killSandbox 清理相关 cgroup"]
    H -->|成功| G
    H -->|失败| I["记录清理错误"]
    G --> J["unhostActor"]
    I --> J
    J --> K["释放登记和 Actor 锁"]
```

几个容易被忽略的实现细节：

- **cleanupCtx 的来源。** 调用方可能已经超时，WithoutCancel 保留上下文值并移除原请求取消信号，随后重新设定超时，避免一进清理就收到取消。
- **删除目标来自完整 Spec。** 包含可能还没成功 create 的 helper。`cmdDelete` 会把应用容器名和 _sandbox 放在同一次 delete 调用中，默认配置含 `-force`。
- **兜底清理有自己的时间策略。** killSandbox 会再使用 WithoutCancel，并给 checkpoint 和各容器叶节点清理独立超时。30 秒并不是所有失败情况下 RPC 返回的绝对上限。
- **保留原始错误。** 主 defer 对清理错误记录 Warning，继续尝试后续步骤。如果 MemoryGuard 已触发，会给原错误补充超限原因。
- **资源回收有先后。** unhostActor 从 actors 表删除实例时先增加 draining，关闭进程句柄和网络后再减回，避免旧网络尚在释放时过早复用容量。

源码：[runsc.go L263–272](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L263-L272)、[main.go L1386–1433](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1386-L1433)、[memlimit.go L63–76](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/memlimit.go#L63-L76)、[hosted.go L135–168](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/hosted.go#L135-L168)。

### 14.2 所有失败都会走这一段 defer 吗

| 失败位置 | 现场 | 对应清理责任 |
| --- | --- | --- |
| 请求校验、epoch、路径 | 尚未入驻 | 直接返回 |
| 旧 leaf 或状态目录清理 | 可能保留上次激活残留 | 返回错误，保留后续清理机会 |
| 准备出口或 hostActor | 主 defer 尚未安装 | 按失败点由各函数撤销自己的资源，不能假设执行过完整 teardown |
| ServeSandbox 中途出错 | 可能已建网关或监听 | 网络层关闭部分 Session，hostActor 撤销占位 |
| borrow.Wait、create/start、探针或 Ingress 出错 | hostedActor 已存在 | 触发上面的主 defer |
| Worker 已成功返回，控制面提交失败 | 本地进程可能仍在运行 | 控制面重查状态和代次，不能依赖已结束的 RunWorkload defer |

观察 defer 注册位置，往往比只读错误返回更能解释现场还有哪些目录、进程和 Socket。

## 十五、RunWorkload 返回以后，谁知道进程退出了

### 15.1 应用容器的 stdout 关闭不等于进程退出

`startContainerLogs` 创建 os.Pipe，日志 goroutine 读取并按 Actor、容器名归属。读端遇到 EOF 只能说明写端都关闭了。应用主动关闭 stdout 和 stderr 后仍可能继续运行。

`containerOutputEnded` 会检查当前实例、stopping 状态及退出检查并发限制，再获取 Actor 锁复查。沙箱还活着时调用 `runsc state`，只有返回 stopped 才尝试读取退出码并写应用退出记录。

### 15.2 Sentry 退出走另一条路径

```mermaid
flowchart TD
    E["观察到退出相关事件"] --> A["应用日志管道 EOF"]
    E --> B["沙箱 pidfd 通知"]
    A --> C{"沙箱还在且容器已 stopped？"}
    C -->|是| D["记录容器退出码"]
    C -->|否| F["忽略或交给沙箱监控"]
    B --> G{"仍是当前实例且未主动停止？"}
    G -->|否| H["不报为本次崩溃"]
    G -->|是| I["锁内结束激活与清理"]
    I --> J["释放锁后 ReportCrashed"]
```

`watchSandbox` 检查 `lookupActor(uid) == hosted`，防止旧进程的退出通知误伤新实例。主动 Checkpoint 会设置 stopping；若 Checkpoint 失败，代码会恢复该标志，让本应上报的退出事件仍有机会被处理。

上报动作安排在释放 Actor 锁后。原因是控制面可能正持有 Actor Lease 等待 Worker 的 Checkpoint 获取同一把锁。如果 Worker 持锁等待上报，而上报又需要 Lease，就可能出现循环等待。

源码：[containerexit.go L53–125](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/containerexit.go#L53-L125)、[crash.go L42–94](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/crash.go#L42-L94)、[main.go L978–995](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L978-L995)。

## 十六、把冷启动与恢复放到一起看

| 对比项 | 无可恢复快照 | VOLUMES / ROOTFS 恢复 | MEMORY 恢复 |
| --- | --- | --- | --- |
| Worker RPC | RunWorkload | RestoreWorkload | RestoreWorkload |
| 沙箱创建 | create，附加恢复参数为 nil | create 带文件恢复参数 | create 使用恢复准备参数 |
| 沙箱下一步 | start | start | restore |
| 各应用 | 组装 RootFS，create + start | 组装 RootFS，create + start | 组装 RootFS，create + restore |
| 进程内的 Python 变量 | 重新初始化 | 重新初始化 | 依快照恢复 |
| 对外放流 | WaitAll 后 ActivateIngress | 同左 | 同左 |

参考：[main.go L1210–1297](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1210-L1297)。对 Agentic RL 而言，从黄金快照拉起、从任务中间点分支、全新初始化要分开统计。若对照实验声称复用了 Python 解释器内存，需要核实最终恢复层级，单看业务目录还在不足以证明 MEMORY 恢复。

## 十七、如何在自己的环境验证

### 17.1 先做不依赖真实沙箱的源码测试

在 Linux 开发环境准备与项目 go.mod 匹配的 Go 工具链和依赖。以下针对固定提交已有测试函数，未在本文编写环境中运行。

```bash
git clone https://github.com/agent-substrate/substrate.git
cd substrate
git checkout --detach 5235b2433431e820cd4995e7c78d8d8dba67e72e

go test ./cmd/atelet -count=1 -v \
  -run '^Test(ResolveProcessArgs|ResolveActorEnv|ResolveUser|ResolveCwd)$'

go test ./cmd/ateworker-gvisor -count=1 -v \
  -run '^Test(StartupRPCsRejectedBeforeRegistration|RPCsRejectUntrustedRunscPath|WriteSpec|CreateArgs|CommandCapsGOMAXPROCS)$'

go test ./internal/ocispec -count=1 -v \
  -run '^Test(ShapeGVisorGivesEachActorItsOwnCgroupLeaf|GVisorCgroupLeafMatchesTheShapedPath|ShapeGVisor_SystemMounts)$'

go test ./internal/wakeupprobe -count=1 -v \
  -run '^Test(Wait_ReturnsOnFirst200|Wait_ContextCancellation|Wait_GivesUpAtProbeTimeout|WaitAll_SkipsContainersWithoutProbe)$'
```

| 先看哪些测试 | 最值得读的断言 |
| --- | --- |
| [oci_test.go L31–100](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/oci_test.go#L31-L100) | 模板和镜像的 env、command、args 如何覆盖 |
| [main_test.go L77–108](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main_test.go#L77-L108) | 未注册的 Worker 及不可信路径如何被拒绝 |
| [runsc_test.go L314–349](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc_test.go#L314-L349) | _sandbox 与普通 app 的 argv 差异 |
| [gvisor_test.go L27–68](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ocispec/gvisor_test.go#L27-L68) | Actor 之间如何区分 cgroup 路径 |
| [wakeupprobe_test.go L205–244](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/wakeupprobe/wakeupprobe_test.go#L205-L244) | 探针超时与无探针容器跳过行为 |

测试中的自定义 flags 和模拟路径是 fixture，不是线上默认参数。运行命令时应检查实际输出的 RUN 测试名，避免把没有匹配任何测试的退出码当成验证成功。

### 17.2 从一条日志定位启动阶段

在有权限的测试集群，选择一个已分配的 Worker，替换下列前两项：

```bash
NS=agent-runtime
POD=replace-with-worker-pod
kubectl get pod "$POD" -n "$NS" -o wide
kubectl get pod "$POD" -n "$NS" -o jsonpath='{.metadata.uid}{"\n"}'
kubectl logs -n "$NS" "$POD" -c worker --since=15m --timestamps |
  grep -E 'Actor starting|Actor started|Actor restoring|About to run runsc|Wakeup probe|Sandbox died|Cannot pin|memory.max'
kubectl get pods -n ate-system -l app=atelet -o wide
```

根据 Pod 所在节点去看对应的 atelet。并发 Worker 的多条日志会交织，结合 Actor UID、容器名、时间窗口和可用的 Trace 字段核对。不是每条 runsc CLI 日志都有完整的激活 ID。

| 现象 | 第一处应该排查的位置 |
| --- | --- |
| 看到 Actor restoring | 本次走 RestoreWorkload，先确认是否有 Golden Tag |
| Worker 就绪但没有 Actor starting | 控制面分配、镜像和卷准备、UDS、注册、锁和旧实例清理 |
| Actor starting 后没有 create | PrepareEgress、hostActor、网络、borrow.Wait、日志管道 |
| About to run runsc create 后报错 | 该日志早于 writeSpec，先区别写配置失败与子进程失败 |
| _sandbox 成功而 api 无 create 日志 | startContainerLogs、setupAppRootfs、OverlayFS 和 /etc 文件写入 |
| 有 start 但探针从未 200 | 检查地址、应用监听端口、路径、响应码和网关拨号 |
| Worker 有 Actor started，控制面依然未运行 | WorkerEpoch、Worker 重启与状态提交前置条件 |
| 只有某个容器日志结束 | 核对 runsc state 和沙箱退出事件，不凭 EOF 推断崩溃 |

### 17.3 在节点上只读核对 Bundle 和挂载

在有授权的 Worker 所在节点，把 A、W 和 PID 换成实际值。PID 是外层 ateworker 的宿主机 PID。生产环境避免完整导出 config.json，因为 process.env 可能含应用私有信息。

```bash
A=replace-with-actor-uid
W=replace-with-worker-pod-uid
PID=12345
D="/var/lib/ate/actors/$A"

sudo stat "/var/lib/ate/workers/$W/worker.sock"
sudo ls -l "$D/pidfiles" "$D/bundles"
for name in _sandbox api helper; do
  sudo jq '{
    type: .annotations["io.kubernetes.cri.container-type"],
    sandbox: .annotations["io.kubernetes.cri.sandbox-id"],
    root: .root.path,
    net: [.linux.namespaces[] | select(.type == "network")],
    cgroup: .linux.cgroupsPath,
    cpu: .linux.resources.cpu,
    memory: .linux.resources.memory
  }' "$D/bundles/$name/config.json"
done

sudo grep -F "$D/bundles/" "/proc/$PID/mountinfo"
sudo ls -l "/proc/$PID/root/run/netns"
sudo cat "/proc/$PID/cgroup"
```

预期可以在配置中看见一个 sandbox 和两个 container。应用指向 _sandbox，三个网络路径相同，cgroupsPath 各自不同。若 Actor 已被挂起或重新分配，原 Worker 的挂载和 PID 文件可能已经清理。先确认实例仍为同一次激活。

### 17.4 诊断一次冷启动慢在哪里

把用户看到的延迟分成控制面与节点执行两层。Worker 内部再按代码顺序计时。以下数字是教学假设，非压测结果。

| 阶段                                           |   示例耗时 |
| ---------------------------------------------- | ---------: |
| 控制面分配和 RPC                               |      12 ms |
| atelet 并行准备两个 Bundle，分别耗时 80、50 ms |   约 80 ms |
| Worker 校验、网络、等待内存、激活出口          |      28 ms |
| 共享沙箱 create + start                        |      45 ms |
| api RootFS + create + start                    |      40 ms |
| helper RootFS + create + start                 |      30 ms |
| 最后一个 start 返回后仍需等待探针              |      60 ms |
| Ingress 激活和控制面提交                       |       5 ms |
| 简化总计                                       | **300 ms** |

两个 Bundle 在 atelet 并发准备，理想情况下按较长者计算。Worker 的两个应用启动在同一个循环里，耗时相加。api 已经可以在 helper 启动期间初始化，所以探针列只计进入 WaitAll 后的剩余时间。若把 api 的完整初始化时长再加一次，就重复计算了重叠部分。

建议分别记录镜像冷缓存、镜像热缓存、同节点快照、跨节点快照四类数据，再看不同阶段的 P50、P95 和 P99。单看一条 runsc create 的平均耗时，无法解释借用内存等待、卷挂载或探针重试造成的长尾。

## 十八、总结：回到第一次 HTTP 请求

```mermaid
flowchart TB
    C["控制面分配 Worker，生成 Activation UID"] --> L["atelet 准备版本、镜像、卷和应用参数"]
    L --> W["Worker 校验并登记本次激活"]
    W --> N["创建两侧 NetNS，先开出口"]
    N --> S["创建 _sandbox，取得 pidfd，调整内存策略"]
    S --> A["依次为每个应用挂载 RootFS、写 OCI、启动进程"]
    A --> P["所有已配置探针返回 200"]
    P --> I["打开入口并登记会话"]
    I --> E["返回 WorkerEpoch"]
    E --> F["控制面复查代次，提交 RUNNING"]
```

现在可以回答开头的三个问题。

1. **为什么一个 Worker Pod 能启动多个 Actor？** Worker 自己调用 runsc。不同 Actor 使用独立状态根、网络上下文及资源路径。启动新 Actor 时不必重新走一遍 Kubernetes Pod 创建流程。
2. **为什么两个应用需要三组 create/start？** 第一组先准备共享的 `_sandbox`，后两组按各自的 OCI Bundle 加入同一沙箱。它们共用网络，每个应用有自己的镜像和 RootFS。
3. **第一条请求何时能进去？** Worker 先允许受控出站，等待所有已配置探针通过后启用入口。控制面还要核验 WorkerEpoch 并提交运行状态，上层路由才能基于这次分配继续处理请求。

对于自研 Sandbox，最有用的设计细节是把**准备资源、启动进程、允许访问、提交状态**分开观测，并为每个阶段定义失败后的清理责任。若下一步继续跟踪持久化，可以从同文件的 [CheckpointWorkload](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L823) 开始，重点看哪些状态交给 runsc 保存、哪些由节点层上传，以及为什么正常挂起不能被误报为崩溃。
