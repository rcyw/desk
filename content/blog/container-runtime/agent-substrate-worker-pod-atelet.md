---
title: Agent Substrate 如何部署 Worker Pod，atelet 又如何配合它运行沙箱？
description: 从 WorkerPool 追到节点上的 Deployment 和 DaemonSet，核对 gVisor 与 MicroVM Worker 的权限、挂载和资源限制，并用上游清单说明如何检查实际部署。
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

[上一篇](../agent-substrate-snapshot-recovery/)追踪了 Actor 挂起后如何从快照恢复。现在把视角移到接手恢复任务的节点上。一个 Worker Pod 要在容器里启动沙箱、挂载文件系统、设置网络，它需要哪些权限？哪些工作由节点上的 atelet 完成？

[项目仓库](https://github.com/agent-substrate/substrate) · [源码基线 5235b24](https://github.com/agent-substrate/substrate/commit/5235b2433431e820cd4995e7c78d8d8dba67e72e) · [WorkerPool API](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/reference/api-guide.md) · [安全模型](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/security/security.md)

**结论：gVisor Worker 显式设置 `privileged: false`，atelet 的基础清单也没有开启特权模式。** 两者都以 UID/GID 0 运行。Worker 保留 10 项 Linux Capability，其中包括 `SYS_ADMIN` 和 `NET_ADMIN`，并显式放开外层 seccomp 和 AppArmor。atelet 保留 4 项文件操作能力，还能访问节点上的插件目录和 Kubernetes API。两者都属于可信基础设施。

下表按部署、运行和排查三个阶段列出阅读路径。

| 阅读路径                                           | 章节      |
| -------------------------------------------------- | --------- |
| 从 WorkerPool 到 Deployment，理解权限配置          | 1–5       |
| atelet DaemonSet、HostPath、Unix Socket 和挂载传播 | 6–9       |
| Runtime 资产、OCI 镜像、嵌套 cgroup 和容量         | 10–13     |
| CSI、KVM、Sidecar 和滚动升级                       | 14–17     |
| 安全边界、生产节点池、排查命令与源码阅读路线       | 18–22     |
| 上游原始多文档 YAML，含 RBAC                       | 附录 A、B |

> **清单使用范围**：第 2 节是 WorkerPool 示例，第 3 节是按 Go 代码还原的 Deployment 示例。镜像、UID、标签、容量和身份参数依赖实际安装。第 6 节给出便于阅读的 DaemonSet 配置，附录保留同一提交的完整 `ate-controller.yaml` 和 `atelet.yaml`。上游 `ko://` 引用需要构建工具解析。本文基于源码和清单分析，未在真实集群中执行部署。

## 一、先从整个节点的架构开始

### 1.1 Worker Pod 是一个普通 Kubernetes Pod

假设 Linux 节点使用 containerd、runc、cgroup v2、OverlayFS 和 CNI。Kubelet 通过 CRI 启动外层 Pod。Worker 中的 `ateworker-gvisor` 再启动内层沙箱。下图将 atunnel 和 runsc 按逻辑功能分开画，atunnel 由 Worker 承载，runsc CLI 也不需要作为独立常驻容器。

```mermaid
flowchart TB
    subgraph Host["Linux Host"]
        Kubelet["Kubelet"] --> Containerd["containerd"] --> Runc["runc"]
        subgraph LetPod["atelet Pod"]
            Let["atelet"] --> Plugin["objectstore-plugin"]
        end
        subgraph WorkerPod["Worker Pod"]
            Worker["ateworker-gvisor"] --> Runsc["runsc"]
            Tunnel["atunnel"]
            subgraph SandboxA["gVisor Sandbox A"]
                AgentA["Agent A"] --> SentryA["Sentry A"]
            end
            subgraph SandboxB["gVisor Sandbox B"]
                AgentB["Agent B"] --> SentryB["Sentry B"]
            end
            Runsc --> SentryA
            Runsc --> SentryB
            Tunnel --> AgentA
            Tunnel --> AgentB
        end
        FS[("/var/lib/ate")]
        Kernel["Linux Kernel"]
        Runc --> LetPod
        Runc --> WorkerPod
        Let --> FS
        Worker --> FS
        Let -->|Unix Socket| Worker
        SentryA --> Kernel
        SentryB --> Kernel
    end
```

| 层级                | 组件                 | 管理对象                       |
| ------------------- | -------------------- | ------------------------------ |
| 外层运行时          | containerd + runc    | Kubernetes Worker Pod 中的容器 |
| 内层运行时          | runsc                | Actor Sandbox                  |
| 基础设施调度        | Kubernetes Scheduler | Worker Pod 到 Node             |
| 工作负载调度        | Substrate Scheduler  | Actor 到 Worker                |
| Kubernetes 节点管理 | kubelet              | Pod 生命周期                   |
| Substrate 节点管理  | atelet               | Actor 生命周期协调             |

### 1.2 和 Kubernetes RuntimeClass 使用 gVisor 的区别

Kubernetes 直接集成 gVisor 时，可以配置一个已在 CRI 中注册的 handler。

```yaml
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: gvisor
handler: runsc
```

Pod 中引用它：

```yaml
spec:
  runtimeClassName: gvisor
```

```mermaid
flowchart TD
    A["Kubelet"] --> B["containerd CRI"] --> C["runsc shim"]
    C --> D["gVisor Sandbox"] --> E["Application Container"]
```

Substrate 的 Controller 没有在生成的 Worker Pod 上指定 `runtimeClassName: gvisor`。以集群默认使用 runc 为例，调用关系如下。

```mermaid
flowchart TD
    A["Kubelet"] --> B["containerd CRI"] --> C["runc"]
    C --> D["Worker Container"] --> E["ateworker-gvisor"]
    E --> F["runsc CLI"] --> G["gVisor Sandbox"] --> H["Actor Container"]
```

Kubernetes 启动 Worker，Worker 自己调用 runsc。这样 Substrate 能直接控制 Sandbox 创建、启动、Checkpoint、Restore、销毁、运行时版本、网络与 cgroup。实际外层 runtime 由集群默认配置和准入结果决定。

## 二、WorkerPool 是如何创建 Deployment 的

### 2.1 WorkerPool YAML

[WorkerPool API Guide](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/reference/api-guide.md) 定义了用户可配置的字段。下面使用专用节点池、10 个副本及示例镜像。集群需要先安装 CRD、Controller 和相应 SandboxConfig。

```yaml
apiVersion: ate.dev/v1
kind: WorkerPool
metadata:
  name: gvisor-worker-pool
  namespace: agent-runtime
  labels:
    workload: coding-agent
    environment: production
spec:
  replicas: 10
  workerImage: registry.example.com/substrate/ateworker-gvisor:v1
  sandboxClasses:
    - name: gvisor
      configRef:
        name: gvisor-default
  template:
    labels:
      component: sandbox-worker
    nodeSelector:
      node-role: sandbox-worker
    tolerations:
      - key: dedicated
        operator: Equal
        value: sandbox
        effect: NoSchedule
    resources:
      requests:
        cpu: '4'
        memory: 8Gi
      limits:
        cpu: '8'
        memory: 16Gi
    serviceAccountName: ateworker
```

| 字段 | 作用 |
| --- | --- |
| `replicas` | Worker Pod 数量，不等同于 Actor 数量 |
| `workerImage` | ateworker 执行程序镜像。Python、Ubuntu、SWE-bench 等业务镜像由 ActorTemplate 定义 |
| `sandboxClasses` | 当前每个池声明一种运行时类别 |
| `configRef` | 引用集群级 SandboxConfig，省略时使用该类默认配置 |
| `template.resources` | 单个 Worker 的请求量与容量上限 |
| `template.nodeSelector` | 选择符合标签条件的节点 |
| `template.tolerations` | 容忍节点污点 |
| `template.serviceAccountName` | Worker 身份，默认 ateworker |

Actor 调度选择器匹配 `WorkerPool.metadata.labels`。`spec.template.labels` 传递给 Deployment 和 Pod。两组标签分别供不同层的调度与管理使用。

### 2.2 Controller 如何处理

源码：[workerpool_controller.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_controller.go) · [workerpool_apply.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go)

```mermaid
flowchart TD
    A["WorkerPool CR"] --> B["WorkerPoolReconciler"] --> C["构建 Deployment"]
    C --> D["配置 Worker Container"] --> E["设置 SecurityContext"]
    E --> F["设置 HostPath 和证书"] --> G["应用 WorkerPool Template"]
    G --> H["应用 SandboxClass 配置"] --> I["Server-Side Apply"]
    I --> J["Deployment"] --> K["ReplicaSet"] --> L["Worker Pods"]
```

Controller 使用 Kubernetes ApplyConfiguration 构建资源。以下为关键调用摘录，省略无关链式调用。

```go
containerAC := corev1ac.Container().
    WithName("worker").
    WithImage(wp.Spec.WorkerImage).
    WithArgs(args...).
    WithSecurityContext(
        workerSecurityContext(wp.Spec.DefaultSandboxClass()),
    )

applyWorkerPoolPodTemplate(podSpecAC, containerAC, wp.Spec.Template)
applySandboxClassToleration(podSpecAC, wp.Spec.DefaultSandboxClass())
maybeApplyMicroVMPodShape(podSpecAC, containerAC, wp.Spec.DefaultSandboxClass())
```

配置有三个来源。用户通过 Template 设置调度、资源及身份等选项，Controller 固定生成安全上下文，再按 SandboxClass 加入设备与调度配置。**WorkerPool Template 没有开放任意 SecurityContext。** Deployment 与 WorkerPool 同名、同 Namespace，通过 ownerReferences 关联。生产修改应优先改变上游声明，手工修改下游对象可能在后续协调时被覆盖。

## 三、Worker Pod 对应的 Deployment YAML

### 3.1 gVisor Worker Deployment

下面按第 2 节的 WorkerPool 还原一份结构完整的示例，补齐自定义 toleration、模板标签和身份参数。Owner UID 为示例值，实际由 API Server 分配。假设系统命名空间为 ate-system、Router 使用默认身份、未开启额外监控和 pprof。不要直接提交这个示例来替代控制器。

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: gvisor-worker-pool
  namespace: agent-runtime
  labels:
    component: sandbox-worker
    ate.dev/worker-pool: gvisor-worker-pool
  ownerReferences:
    - apiVersion: ate.dev/v1
      kind: WorkerPool
      name: gvisor-worker-pool
      uid: '00000000-0000-0000-0000-000000000001'
      controller: true
      blockOwnerDeletion: true
spec:
  replicas: 10
  progressDeadlineSeconds: 4800
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 0
      maxUnavailable: 10%
  selector:
    matchLabels:
      ate.dev/worker-pool: gvisor-worker-pool
  template:
    metadata:
      labels:
        component: sandbox-worker
        ate.dev/worker-pool: gvisor-worker-pool
    spec:
      serviceAccountName: ateworker
      automountServiceAccountToken: false
      terminationGracePeriodSeconds: 3600
      securityContext:
        runAsUser: 0
        runAsGroup: 0
      nodeSelector:
        node-role: sandbox-worker
      tolerations:
        - key: dedicated
          operator: Equal
          value: sandbox
          effect: NoSchedule
        - key: ate.dev/sandboxClass
          operator: Equal
          value: gvisor
          effect: NoSchedule
      containers:
        - name: worker
          image: registry.example.com/substrate/ateworker-gvisor:v1
          args:
            - --pod-uid=$(POD_UID)
            - --pod-ips=$(POD_IPS)
            - --atunnel-listen-address=:443
            - --atunnel-connect-listen-address=:8443
            - --atunnel-credential-bundle=/run/podidentity.podcert.ate.dev/credential-bundle.pem
            - --atunnel-trust-bundle=/run/podidentity.podcert.ate.dev/trust-bundle.pem
            - --atunnel-client-identity=spiffe://cluster.local/ns/ate-system/sa/atenet-router
            - --atunnel-egress-listen-address=0.0.0.0:15001
            - --atunnel-egress-trust-bundle=/run/servicedns.podcert.ate.dev/trust-bundle.pem
            - --dns-egress-policy=enforce-in-atunnel
            - --preview=
          securityContext:
            runAsUser: 0
            runAsGroup: 0
            privileged: false
            allowPrivilegeEscalation: false
            capabilities:
              drop:
                - ALL
              add:
                - NET_ADMIN
                - SYS_ADMIN
                - SETUID
                - SETGID
                - DAC_OVERRIDE
                - FOWNER
                - CHOWN
                - NET_RAW
                - SETFCAP
                - IPC_LOCK
            seccompProfile:
              type: Unconfined
            appArmorProfile:
              type: Unconfined
          resources:
            requests:
              cpu: '4'
              memory: 8Gi
            limits:
              cpu: '8'
              memory: 16Gi
          env:
            - name: POD_UID
              valueFrom:
                fieldRef:
                  fieldPath: metadata.uid
            - name: POD_NAME
              valueFrom:
                fieldRef:
                  fieldPath: metadata.name
            - name: POD_NAMESPACE
              valueFrom:
                fieldRef:
                  fieldPath: metadata.namespace
            - name: NODE_NAME
              valueFrom:
                fieldRef:
                  fieldPath: spec.nodeName
            - name: POD_IPS
              valueFrom:
                fieldRef:
                  fieldPath: status.podIPs
            - name: WORKER_POOL_NAME
              valueFrom:
                fieldRef:
                  fieldPath: metadata.labels['ate.dev/worker-pool']
          ports:
            - name: https
              containerPort: 443
              protocol: TCP
            - name: connect
              containerPort: 8443
              protocol: TCP
            - name: readyz
              containerPort: 8080
              protocol: TCP
          readinessProbe:
            httpGet:
              path: /readyz
              port: readyz
          volumeMounts:
            - name: ate-base
              mountPath: /var/lib/ate
              mountPropagation: HostToContainer
            - name: worker-capacity
              mountPath: /run/worker-capacity
              readOnly: true
            - name: atunnel-identity
              mountPath: /run/podidentity.podcert.ate.dev
              readOnly: true
            - name: atunnel-egress-trust
              mountPath: /run/servicedns.podcert.ate.dev
              readOnly: true
      volumes:
        - name: ate-base
          hostPath:
            path: /var/lib/ate
            type: DirectoryOrCreate
        - name: worker-capacity
          downwardAPI:
            items:
              - path: cpu_millicores
                resourceFieldRef:
                  containerName: worker
                  resource: limits.cpu
                  divisor: 1m
              - path: memory_bytes
                resourceFieldRef:
                  containerName: worker
                  resource: limits.memory
                  divisor: '1'
        - name: atunnel-identity
          projected:
            sources:
              - podCertificate:
                  signerName: podidentity.podcert.ate.dev/identity
                  keyType: ECDSAP256
                  credentialBundlePath: credential-bundle.pem
              - clusterTrustBundle:
                  signerName: podidentity.podcert.ate.dev/identity
                  labelSelector:
                    matchLabels:
                      podcert.ate.dev/canarying: live
                  path: trust-bundle.pem
        - name: atunnel-egress-trust
          projected:
            sources:
              - clusterTrustBundle:
                  signerName: servicedns.podcert.ate.dev/identity
                  labelSelector:
                    matchLabels:
                      podcert.ate.dev/canarying: live
                  path: trust-bundle.pem
```

源码位置：[Container 和 Volume](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go#L134-L295) · [SecurityContext](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go#L402-L501) · [Template 映射](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go#L615-L650) · [默认身份](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/installdefaults/installdefaults.go)

### 3.2 关键配置速查

| 配置                              | 当前源码行为                    |
| --------------------------------- | ------------------------------- |
| privileged                        | false                           |
| runAsUser / runAsGroup            | 0 / 0                           |
| allowPrivilegeEscalation          | 显式设置 false，兼容性见第 5 节 |
| Capabilities                      | Drop ALL 后添加 10 项           |
| Seccomp / AppArmor                | 外层 Worker 均为 Unconfined     |
| hostPID / hostNetwork / hostIPC   | 均未开启                        |
| RuntimeClass                      | 未指定                          |
| ServiceAccount Token              | 不自动挂载                      |
| Docker Socket / containerd Socket | 均不挂载                        |
| /var/lib/ate                      | 可写 HostPath 共享目录          |
| /dev/kvm                          | 这里的 gVisor 配置不申请该设备  |
| terminationGracePeriodSeconds     | 3600 秒                         |

## 四、为什么 Worker 不需要 privileged

### 4.1 privileged 到底做了什么

容器 UID 0 的有效权限还受 Linux Capability、系统调用过滤、LSM、Namespace 和设备访问控制约束。

```mermaid
flowchart TB
    P["Container Process UID 0"]
    P --> C["Linux Capabilities"]
    P --> S["Seccomp"]
    P --> A["AppArmor / SELinux"]
    P --> N["Namespaces"]
    P --> D["Device Access Control"]
    C --> K["Linux Kernel"]
    S --> K
    A --> K
    N --> K
    D --> K
```

```yaml
securityContext:
  privileged: true
```

这个开关通常会大幅放开 Capabilities、设备、Seccomp、AppArmor 和部分文件系统限制。Substrate 选择按运行时配置所需权限。

### 4.2 gVisor Worker 需要的 10 项能力

```go
var workerGvisorCapabilities = []corev1.Capability{
    "NET_ADMIN", "SYS_ADMIN", "SETUID", "SETGID", "DAC_OVERRIDE",
    "FOWNER", "CHOWN", "NET_RAW", "SETFCAP", "IPC_LOCK",
}
```

| Capability | 用途 | 对应操作 |
| --- | --- | --- |
| SYS_ADMIN | 文件系统和运行环境管理 | mount、pivot_root、remount |
| NET_ADMIN | Actor 网络 | veth、路由、接口 |
| NET_RAW | 沙箱原始套接字 | raw socket |
| SETUID | 设置用户身份 | UID 映射与切换 |
| SETGID | 设置用户组 | GID 映射 |
| SETFCAP | Gofer 映射父命名空间 UID 0 | uid_map、文件能力 |
| DAC_OVERRIDE | 绕过普通文件权限检查 | 准备 RootFS Overlay |
| FOWNER | 文件属性 | chmod 等 |
| CHOWN | 所有者变更 | chown |
| IPC_LOCK | 支持 runsc 的 pin ring | 缓解 io_uring 受 RLIMIT_MEMLOCK 约束的问题，加速退出时资源释放 |

参考：[Worker security](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/reference/api-guide.md#worker-security)。

### 4.3 为什么需要 SYS_ADMIN

```mermaid
flowchart TD
    A["ateworker"] --> B["准备 OCI Bundle"] --> C["准备 RootFS"]
    C --> D["构建 Mount Namespace"] --> E["挂载文件系统"]
    E --> F["执行 pivot_root"] --> G["启动 runsc Sandbox"]
```

运行时涉及 `mount()`、`umount2()`、`pivot_root()` 和部分 `unshare()` 操作。多种操作需要相应 User Namespace 中的 CAP_SYS_ADMIN。Worker 对 cgroup 层级的准备也会用到它。

```yaml
securityContext:
  privileged: false
  capabilities:
    add:
      - SYS_ADMIN
```

即使关闭 privileged，SYS_ADMIN 仍然是高权限。生产环境应限制修改 Worker 镜像、WorkerPool 和 Deployment 的主体。

### 4.4 为什么需要 SETFCAP

runsc 启动 Gofer 时需要创建 User Namespace 并进行 UID/GID 映射。Linux 5.12 起，建立涉及父 User Namespace UID 0 的特定映射需要满足 CAP_SETFCAP 条件。源码注释给出的典型错误如下。

```text
cannot create gofer process:
fork/exec /proc/self/exe:
operation not permitted
```

遇到这类报错应同时检查用户命名空间、UID 映射规则和实际 Capability，不能单凭 EPERM 就断定根因。

### 4.5 为什么不需要 SYS_PTRACE 和 SYS_CHROOT

外层列表没有 SYS_PTRACE、SYS_CHROOT、SETPCAP 或 MKNOD。当前 runsc 的 DirectFS 和非 host 网络组合会创建内部 User Namespace，Gofer 和 systrap 可在其作用域内获得所需能力。Linux 5.8 起，创建 0:0 OverlayFS whiteout 的场景也不再要求 MKNOD。

```mermaid
flowchart TB
    subgraph Outer["Worker 所在的 User Namespace"]
        W["ateworker"]
        C1["SYS_ADMIN"]
        C2["NET_ADMIN"]
        C3["SETUID / SETGID"]
    end
    subgraph Inner["runsc 创建的 User Namespace"]
        G["Gofer"] --> C4["SYS_CHROOT"]
        S["Sentry / systrap"] --> C5["SYS_PTRACE"]
    end
    W --> G
    W --> S
```

内部命名空间中的能力不会自动作用于父命名空间管理的资源。关闭 DirectFS 或改为 host 网络后需要重新审查能力集合。参阅 [Controller 源码注释](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go#L402-L429) 和 [runsc 内部参数](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/kodata/internal_flags.json)。

## 五、为什么 Seccomp 和 AppArmor 设置为 Unconfined

```yaml
securityContext:
  privileged: false
  seccompProfile:
    type: Unconfined
  appArmorProfile:
    type: Unconfined
```

### 5.1 有 SYS_ADMIN 为什么还可能失败

```mermaid
flowchart TD
    A["进程发起 pivot_root"] --> B{"Seccomp 是否允许"}
    B -->|否| C["EPERM"]
    B -->|是| D{"Namespace 与 Capability 是否满足"}
    D -->|否| C
    D -->|是| E{"AppArmor 等策略是否允许"}
    E -->|否| C
    E -->|是| F["执行内核操作"]
```

上图描述检查之间的关系，具体顺序及错误码取决于系统调用和策略。runsc 的 Sandbox 子进程要执行 pivot_root，部分默认 seccomp 配置会拒绝它。部分节点的 AppArmor 默认策略还会拒绝 mount。因此生成器显式放开外层的两个 Profile。内层沙箱仍有自己的隔离机制，外层策略的进一步收紧需要回归验证。

### 5.2 allowPrivilegeEscalation 的特殊问题

```yaml
securityContext:
  allowPrivilegeEscalation: false
  capabilities:
    add:
      - SYS_ADMIN
```

上游 Controller 同时设置这两项。[Kubernetes Security Context 文档](https://kubernetes.io/docs/tasks/configure-pod-container/security-context/) 对 CAP_SYS_ADMIN 与关闭权限提升的组合有特别说明。请区分生成清单、API 准入、CRI 最终配置和进程实际状态。按目标集群的版本验证，避免只看 YAML 推断 no_new_privs。

```bash
kubectl get pod <worker-pod> -o yaml
# 在具备诊断工具的容器内
cat /proc/1/status | grep -E 'CapEff|CapBnd|NoNewPrivs|Seccomp'
```

CapEff 是生效的能力集合，CapBnd 是能力边界集，NoNewPrivs 反映进程是否禁止通过 exec 获得新权限，Seccomp 表示过滤模式。

## 六、atelet 是如何部署的

[上游完整 atelet.yaml](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/manifests/ate-install/atelet.yaml) · [Helm Chart](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/charts/substrate/templates/atelet.yaml) · [kind 环境差异](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/manifests/ate-install/kind/atelet/kustomization.yaml)

### 6.1 atelet 部署架构

atelet 以 DaemonSet 运行，在每台符合调度条件的节点管理本机多个 Worker。应确保所有可能调度 Worker 的节点均有就绪的 atelet。

```mermaid
flowchart TB
    API["ate-api-server"]
    subgraph Node1["Node 1"]
        L1["atelet"] --> P1["Object Store Plugin"]
        L1 --> W11["Worker Pod 1"]
        L1 --> W12["Worker Pod 2"]
    end
    subgraph Node2["Node 2"]
        L2["atelet"] --> P2["Object Store Plugin"]
        L2 --> W21["Worker Pod 3"]
        L2 --> W22["Worker Pod 4"]
    end
    API --> L1
    API --> L2
    P1 --> S[("S3 / GCS")]
    P2 --> S
```

### 6.2 atelet DaemonSet YAML

这里完整提取上游 DaemonSet 对象，移除注释，沿用示例镜像地址。上轮节选中省略的证书、镜像凭证插件、监控和 API 投影均已补齐。ServiceAccount Token 的有效期使用原清单默认行为。附录 B 保留原始注释、ko 引用和关联资源。

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: atelet
  namespace: ate-system
  labels:
    app: atelet
spec:
  selector:
    matchLabels:
      app: atelet
  template:
    metadata:
      labels:
        app: atelet
      annotations:
        prometheus.io/scrape: 'true'
        prometheus.io/port: '9090'
    spec:
      serviceAccountName: atelet
      automountServiceAccountToken: false
      priorityClassName: system-cluster-critical
      terminationGracePeriodSeconds: 330
      tolerations:
        - key: ate.dev/sandboxClass
          operator: Exists
          effect: NoSchedule
        - key: cloud.google.com/compute-class
          operator: Exists
          effect: NoSchedule
      initContainers:
        - name: objectstore-plugin
          image: registry.example.com/substrate/objectstore-plugin:v1
          restartPolicy: Always
          args:
            - node
            - --socket=/run/objectstore-plugin/node.sock
            - --root=/var/lib/ate
            - --asset-staging-dir=/var/lib/objectstore-plugin/asset-staging
            - --asset-staging-capacity=8Gi
          startupProbe:
            exec:
              command:
                - /ko-app/objectstore-plugin
                - healthcheck
                - --socket=/run/objectstore-plugin/node.sock
            periodSeconds: 2
            failureThreshold: 30
          securityContext:
            allowPrivilegeEscalation: false
            runAsUser: 0
            runAsGroup: 0
            capabilities:
              drop:
                - ALL
          resources:
            requests:
              cpu: 50m
              memory: 128Mi
          env:
            - name: POD_NAMESPACE
              valueFrom:
                fieldRef:
                  fieldPath: metadata.namespace
          envFrom:
            - configMapRef:
                name: ate-otel-config
            - configMapRef:
                name: ate-storage-config
            - secretRef:
                name: ate-storage-credentials
                optional: true
          volumeMounts:
            - name: ate-base
              mountPath: /var/lib/ate
              mountPropagation: HostToContainer
            - name: objectstore-plugin
              mountPath: /run/objectstore-plugin
            - name: servicedns-ca
              mountPath: /run/servicedns.podcert.ate.dev
              readOnly: true
            - name: asset-staging
              mountPath: /var/lib/objectstore-plugin/asset-staging
      containers:
        - name: atelet
          image: registry.example.com/substrate/atelet:v1
          args:
            - --image-credential-provider-config=/run/image-credential-provider/config.yaml
            - --image-credential-provider-bin-dir=/run/image-credential-provider/bin
            - --grpc-server-cred-bundle=/run/podidentity.podcert.ate.dev/credential-bundle.pem
            - --client-ca-certs=/run/podidentity.podcert.ate.dev/trust-bundle.pem
            - --ateapi-ca-file=/run/servicedns.podcert.ate.dev/trust-bundle.pem
            - --drain-delay=0s
            - --drain-timeout=5m
            - --objectstore-plugin-socket=/run/objectstore-plugin/node.sock
          securityContext:
            allowPrivilegeEscalation: false
            runAsUser: 0
            runAsGroup: 0
            capabilities:
              drop:
                - ALL
              add:
                - CHOWN
                - DAC_OVERRIDE
                - FOWNER
                - FSETID
          resources:
            requests:
              cpu: 50m
              memory: 128Mi
          env:
            - name: NODE_NAME
              valueFrom:
                fieldRef:
                  fieldPath: spec.nodeName
            - name: POD_NAME
              valueFrom:
                fieldRef:
                  fieldPath: metadata.name
            - name: POD_NAMESPACE
              valueFrom:
                fieldRef:
                  fieldPath: metadata.namespace
            - name: POD_UID
              valueFrom:
                fieldRef:
                  fieldPath: metadata.uid
            - name: OTEL_RESOURCE_ATTRIBUTES
              value: k8s.namespace.name=$(POD_NAMESPACE),k8s.pod.name=$(POD_NAME),k8s.pod.uid=$(POD_UID),k8s.node.name=$(NODE_NAME),service.instance.id=$(POD_UID)
          envFrom:
            - configMapRef:
                name: ate-otel-config
          ports:
            - name: grpc
              containerPort: 21998
            - name: prometheus
              containerPort: 9090
              protocol: TCP
            - name: health
              containerPort: 9091
              protocol: TCP
          readinessProbe:
            httpGet:
              path: /readyz
              port: health
            initialDelaySeconds: 5
            periodSeconds: 2
            failureThreshold: 3
          livenessProbe:
            httpGet:
              path: /healthz
              port: health
            initialDelaySeconds: 10
            periodSeconds: 10
          volumeMounts:
            - name: ate-base
              mountPath: /var/lib/ate
              mountPropagation: HostToContainer
            - name: atelet-base
              mountPath: /var/lib/atelet
            - name: objectstore-plugin
              mountPath: /run/objectstore-plugin
            - name: podidentity
              mountPath: /run/podidentity.podcert.ate.dev
            - name: servicedns-ca
              mountPath: /run/servicedns.podcert.ate.dev
              readOnly: true
            - name: kubelet-plugins
              mountPath: /var/lib/kubelet/plugins
            - name: device-plugins
              mountPath: /var/lib/kubelet/device-plugins
            - name: host-dev
              mountPath: /host/dev
              readOnly: true
            - name: image-credential-provider-bin
              mountPath: /run/image-credential-provider/bin
              readOnly: true
            - name: image-credential-provider-config
              mountPath: /run/image-credential-provider/config.yaml
              readOnly: true
            - name: kube-api-access
              mountPath: /var/run/secrets/kubernetes.io/serviceaccount
              readOnly: true
      volumes:
        - name: objectstore-plugin
          emptyDir: {}
        - name: asset-staging
          emptyDir: {}
        - name: ate-base
          hostPath:
            path: /var/lib/ate
            type: DirectoryOrCreate
        - name: atelet-base
          hostPath:
            path: /var/lib/atelet
            type: DirectoryOrCreate
        - name: kubelet-plugins
          hostPath:
            path: /var/lib/kubelet/plugins
            type: DirectoryOrCreate
        - name: device-plugins
          hostPath:
            path: /var/lib/kubelet/device-plugins
            type: DirectoryOrCreate
        - name: host-dev
          hostPath:
            path: /dev
            type: Directory
        - name: image-credential-provider-bin
          hostPath:
            path: /home/kubernetes/bin
            type: DirectoryOrCreate
        - name: image-credential-provider-config
          hostPath:
            path: /etc/srv/kubernetes/cri_auth_config.yaml
            type: FileOrCreate
        - name: podidentity
          projected:
            sources:
              - podCertificate:
                  signerName: podidentity.podcert.ate.dev/identity
                  keyType: ECDSAP256
                  credentialBundlePath: credential-bundle.pem
              - clusterTrustBundle:
                  signerName: podidentity.podcert.ate.dev/identity
                  labelSelector:
                    matchLabels:
                      podcert.ate.dev/canarying: live
                  path: trust-bundle.pem
        - name: servicedns-ca
          projected:
            sources:
              - clusterTrustBundle:
                  signerName: servicedns.podcert.ate.dev/identity
                  labelSelector:
                    matchLabels:
                      podcert.ate.dev/canarying: live
                  path: trust-bundle.pem
        - name: kube-api-access
          projected:
            sources:
              - serviceAccountToken:
                  path: token
              - configMap:
                  name: kube-root-ca.crt
                  items:
                    - key: ca.crt
                      path: ca.crt
              - downwardAPI:
                  items:
                    - path: namespace
                      fieldRef:
                        fieldPath: metadata.namespace
```

镜像地址、镜像凭证插件路径、证书签发器和 ConfigMap 必须与安装环境一致。基础清单的 GKE 相关路径不一定适用于 ACK 或自建节点，kind overlay 就明确移除了对应挂载。`system-cluster-critical` 提高了节点压力下 atelet 的可用性，因为它还承担本地数据清理工作。上游为部分集群的高优先级 Pod 准入准备了 ResourceQuota。

## 七、为什么 atelet 的 Linux Capability 比 Worker 少

| Capability   | atelet | gVisor Worker |
| ------------ | -----: | ------------: |
| CHOWN        |      ✓ |             ✓ |
| DAC_OVERRIDE |      ✓ |             ✓ |
| FOWNER       |      ✓ |             ✓ |
| FSETID       |      ✓ |             — |
| SYS_ADMIN    |      — |             ✓ |
| NET_ADMIN    |      — |             ✓ |
| NET_RAW      |      — |             ✓ |
| SETUID       |      — |             ✓ |
| SETGID       |      — |             ✓ |
| SETFCAP      |      — |             ✓ |
| IPC_LOCK     |      — |             ✓ |
| privileged   | 未开启 |         false |

### 7.1 atelet 负责准备环境

atelet 准备 Actor 目录和 OCI 镜像数据，管理 Snapshot、本地缓存和运行时文件，调用 CSI Plugin、注册 Device Plugin，协调 Worker 和存储传输。对象存储的上传、下载由插件执行。

### 7.2 Worker 负责执行运行时操作

Worker 负责构建挂载环境与 Actor 网络、管理嵌套 cgroup、调用 runsc 创建沙箱，以及 Checkpoint 和 Restore。

```mermaid
flowchart TB
    API["Control Plane"]
    subgraph Prepare["环境准备"]
        Let["atelet"] --> Image["OCI Image"]
        Let --> Snapshot["Snapshot"]
        Let --> Asset["Runtime Assets"]
        Let --> Volume["Volume"]
    end
    subgraph Execute["运行环境构建"]
        Worker["ateworker"] --> Mount["Mount"]
        Worker --> Network["Network Namespace"]
        Worker --> CG["Cgroup"]
        Worker --> Runtime["runsc"]
    end
    API --> Let
    Let -->|gRPC over UDS| Worker
```

atelet 还可访问多个敏感宿主机目录并持有 Kubernetes API 权限。判断节点风险时应同时审查文件挂载、套接字访问、RBAC 和凭证，单纯统计 Capability 数量会遗漏这些能力。

## 八、atelet 和 Worker 到底如何通信

Worker 声明的主要端口是 443、8443、8080。RunWorkload、CheckpointWorkload 和 RestoreWorkload 走另一条控制通道，即 **共享 HostPath 上的 Unix Domain Socket 承载 gRPC**。

### 8.1 两个 Pod 共享同一个目录

以下挂载同时出现在 Worker 和 atelet 中。

```yaml
volumeMounts:
  - name: ate-base
    mountPath: /var/lib/ate
    mountPropagation: HostToContainer
```

对应的卷使用节点本地目录。

```yaml
volumes:
  - name: ate-base
    hostPath:
      path: /var/lib/ate
      type: DirectoryOrCreate
```

```mermaid
flowchart TB
    subgraph Node["Linux Node"]
        subgraph LP["atelet Pod"]
            Let["atelet gRPC Client"] --> LM["/var/lib/ate"]
        end
        subgraph WP["Worker Pod"]
            Worker["ateworker gRPC Server"] --> WM["/var/lib/ate"]
        end
        subgraph FS["Host Filesystem"]
            Base["/var/lib/ate"] --> Dir["workers / Pod UID"] --> Sock["worker.sock"]
        end
        LM --> Base
        WM --> Base
    end
```

### 8.2 Socket 的真实路径

[internal/nodepath/nodepath.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/nodepath/nodepath.go#L27-L117) 中定义了共享根目录及路径拼接函数。

```go
const BasePath = "/var/lib/ate"

func WorkersDir() string {
    return filepath.Join(BasePath, "workers")
}

func WorkerPath(podUID string) string {
    return filepath.Join(WorkersDir(), podUID)
}

func WorkerSocketPath(podUID string) string {
    return filepath.Join(WorkerPath(podUID), "worker.sock")
}
```

路径格式与示例：

```text
/var/lib/ate/workers/<pod-uid>/worker.sock
/var/lib/ate/workers/25ac927e-0212-4e81-a2c7-a050512b013a/worker.sock
```

Pod UID 区分同名 Pod 的不同生命周期。同一 Pod 内容器重启则仍可能遇到旧 Socket。目录也可能先由 atelet 准备好，目录存在不能证明服务已就绪。

### 8.3 Worker 如何启动 gRPC Server

[ateworker-gvisor/main.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L245-L273) 在初始化 cgroup 后执行以下逻辑，省略错误包装。

```go
sockPath := nodepath.WorkerSocketPath(*podUID)
if err := os.RemoveAll(sockPath); err != nil {
    return err
}

lis, err := net.Listen("unix", sockPath)
if err != nil {
    return err
}
```

```mermaid
sequenceDiagram
    participant K as Kubernetes
    participant W as ateworker
    participant F as HostPath
    participant L as atelet
    K->>W: 启动 Worker Pod
    W->>F: 创建 UID 目录
    W->>F: 清理旧 worker.sock
    W->>F: Listen Unix Socket
    K-->>L: Worker Pod Watch Event
    L->>L: 获取 Pod UID
    L->>F: 计算 Socket Path
    L->>W: 建立 gRPC 连接
    L->>W: RunWorkload
    W-->>L: Success
```

这是正常路径的示意顺序。Watch 和监听的先后可能变化。该控制通道不需要额外的 Kubernetes Service、NodePort、TCP 端口或跨节点服务发现。

### 8.4 系统中的通信通道

| 调用方 | 被调用方 | 通信方式 | 地址 |
| --- | --- | --- | --- |
| Control Plane | atelet | gRPC / mTLS | TCP 21998 |
| atelet | ateworker | gRPC / UDS | `/var/lib/ate/workers/<uid>/worker.sock` |
| atelet | Object Store Plugin | gRPC / UDS | `/run/objectstore-plugin/node.sock` |
| Router | atunnel | mTLS CONNECT | TCP 8443 |
| Router | atunnel | HTTPS 备用路径 | TCP 443 |
| Actor 出网 | atunnel | Egress Listener | TCP 15001 |
| Prometheus | atelet | HTTP | TCP 9090 |
| Kubelet | atelet | HTTP | TCP 9091 |
| Kubelet | Worker | HTTP | TCP 8080 |

另有节点级的 `/var/lib/ate/worker-support.sock`，由 atelet 为 atunnel 提供支持功能。它与每个 Pod 独立的 worker.sock 用途和监听端不同。对象存储插件的 node.sock 位于同一 Pod 的 emptyDir 中，生命周期也不同。

## 九、为什么需要 MountPropagation

```yaml
mountPropagation: HostToContainer
```

### 9.1 共享文件与共享挂载是两个问题

两个 Pod 都把同一个 HostPath 挂到 `/var/lib/ate`。atelet 写入 `/var/lib/ate/actors/actor-001/config.json` 后，Worker 在权限允许时可以读取它。普通文件、目录和 Unix Socket 的这种共享依赖共同的底层文件系统。

如果宿主机稍后在 `/var/lib/ate/actors/actor-001/volumes/data` 创建新挂载点，Worker 的 Mount Namespace 是否看得到这个挂载，还取决于传播设置。

### 9.2 三种 Mount Propagation

| Kubernetes 字段 | Linux 典型语义 | 作用                    |
| --------------- | -------------- | ----------------------- |
| None            | rprivate       | 通常不传播新增挂载      |
| HostToContainer | rslave         | Host 新挂载可传播到容器 |
| Bidirectional   | rshared        | 双向传播                |

```mermaid
flowchart TB
    subgraph Host["Host Mount Namespace"]
        H1["/var/lib/ate"] --> H2["新增 CSI Volume Mount"]
    end
    subgraph Let["atelet Mount Namespace"]
        L1["/var/lib/ate"] --> L2["Volume 可见"]
    end
    subgraph Worker["Worker Mount Namespace"]
        W1["/var/lib/ate"] --> W2["Volume 可见"]
    end
    H2 -->|HostToContainer| L2
    H2 -->|HostToContainer| W2
```

前提是宿主机和 CRI 的传播关系正确。Worker 自己创建的内部挂载不会因 HostToContainer 反向传播给 Host。实际 CSI 挂载可以由具备相应权限的 CSI Node Plugin 执行，atelet 负责协调。

## 十、Worker 镜像中是否包含 runsc

一种直观的打包方式如下，仅作对照。

```dockerfile
FROM ubuntu:24.04
COPY ateworker-gvisor /usr/bin/ateworker
COPY runsc /usr/bin/runsc
ENTRYPOINT ["/usr/bin/ateworker"]
```

当前 Substrate 将 Worker 管理程序、配置和运行依赖与 Sandbox Runtime 二进制分开管理。

### 10.1 Runtime Asset 独立管理

WorkerPool 解析 SandboxConfig，atelet 按需通过 AssetProvider 准备 runsc 等文件。下载先在暂存区做哈希验证，通过后才进入可用缓存，atelet 还会再次验证。节点以内容寻址缓存资产并通过 Hard Link 复用。

```mermaid
flowchart TB
    Pool["WorkerPool CRD"] --> Config["SandboxConfig CRD"] --> Let["atelet"]
    Let --> Plugin["AssetProvider"] --> Remote["Runtime Asset Storage"]
    Remote --> Stage["下载暂存区"] --> Verify["SHA256 校验"]
    Verify --> Cache["Node Asset Cache"] --> Link["Hard Link"]
    Link --> WorkerDir["Worker Runtime Directory"]
    Link --> ActorDir["Actor Runtime Directory"]
    Worker["ateworker-gvisor"] --> WorkerDir
    Worker --> ActorDir
    ActorDir --> Runsc["runsc"]
```

参考：[Sandbox Asset Cache](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/concepts/sandbox-asset-cache.md) · [sandbox_assets.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/sandbox_assets.go) · [worker_sandbox_syncer.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/worker_sandbox_syncer.go)

### 10.2 每个 Worker 有独立的 Runtime 配置文件

```go
const SandboxRuntimesFileName = "sandbox-runtimes.json"
```

```text
/var/lib/ate/workers/<pod-uid>/sandbox-runtimes.json
```

atelet 在这里维护该池可用的运行时列表。列出的某个版本未必已下载到节点，恢复前还需要检查实际资产。

```mermaid
flowchart TB
    Asset["Node Runtime Asset Cache"]
    Asset --> R1["runsc Version A"]
    Asset --> R2["runsc Version B"]
    Asset --> R3["runsc Version C"]
    R1 --> A["Actor A / Old Snapshot"]
    R2 --> B["Actor B / New Snapshot"]
    R2 --> C["Actor C"]
    R3 --> D["Actor D / Testing"]
```

### 10.3 为什么这样设计

Actor A 使用 runsc v1 生成 Memory Snapshot 后，升级 ateworker v1 到 v2 时仍可能需要 runsc v1。解耦后可以分别管理 Worker 升级、运行时兼容版本、哈希校验、硬链接复用和缓存回收。旧快照能否恢复仍取决于兼容运行时和硬件是否可用。长期保存时应一并保留资产版本与摘要。

## 十一、Actor 的业务镜像如何进入 Worker

Worker 镜像运行 ateworker-gvisor。业务镜像可能是 `python:3.12` 或 `swebench/sweb.eval.x86_64.django_1776_django-11099`。两条拉取链路需要分别配置和诊断。

### 11.1 Kubernetes 镜像和 Actor 镜像

```mermaid
flowchart TB
    Registry["OCI Registry"]
    subgraph K8S["Kubernetes Image Management"]
        Kubelet["Kubelet"] --> CRI["containerd CRI"]
        CRI --> WorkerImage["ateworker-gvisor Image"] --> Pod["Worker Pod"]
    end
    subgraph Substrate["Substrate Image Management"]
        Let["atelet"] --> Cache["Image Cache"] --> Root["OCI RootFS"]
        Root --> Bundle["OCI Bundle"] --> Runsc["runsc"]
    end
    Registry --> CRI
    Registry --> Cache
    Pod --> Runsc
```

源码：[internal/imagecache](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache) · [imagecache.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache/imagecache.go) · [unpack.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache/unpack.go) · [bundle_linux.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache/bundle_linux.go) · [atelet/oci.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/oci.go)

### 11.2 为什么不直接使用 containerd.sock

以下典型挂载没有出现在前述两个组件的基础配置中，也没有 Docker Socket。

```yaml
hostPath:
  path: /run/containerd/containerd.sock
```

Actor 创建逻辑包括：

1. 解析 ActorTemplate 的 OCI Image。
2. 获取 Registry 凭证。
3. 获取 Manifest 及 Layer 信息。
4. 下载并缓存镜像数据。
5. 准备 RootFS。
6. 生成 OCI 运行配置。
7. Worker 调用运行时构建实际沙箱。

可对照 containerd 中的 Resolver、Fetcher、Content Store、Snapshotter 和 OCI Runtime 来理解分工。这里没有要求将宿主机的 containerd 管理套接字交给 Worker 来创建 Actor。

### 11.3 为什么 atelet 挂载镜像凭证插件

```yaml
args:
  - --image-credential-provider-config=/run/image-credential-provider/config.yaml
  - --image-credential-provider-bin-dir=/run/image-credential-provider/bin
volumeMounts:
  - name: image-credential-provider-bin
    mountPath: /run/image-credential-provider/bin
    readOnly: true
  - name: image-credential-provider-config
    mountPath: /run/image-credential-provider/config.yaml
    readOnly: true
```

部署在阿里云 ACK、业务镜像存储于 ACR 时，应单独验证 atelet 的认证来源、插件兼容性、私有镜像访问权限、缓存失败和错误回传。Kubernetes 的 imagePullSecrets 能拉取 Worker 镜像，不能据此推断 atelet 可以拉取 Actor 镜像。

## 十二、嵌套 Cgroup 的底层实现

Worker 的配置为：

```yaml
resources:
  limits:
    cpu: '8'
    memory: 16Gi
```

假设同时承载三个 Actor：

| Actor   | CPU | Memory |
| ------- | --: | -----: |
| Actor A |   2 |  4 GiB |
| Actor B |   1 |  2 GiB |
| Actor C |   2 |  4 GiB |

外层上限约束整个 Worker。要分别限制与统计 Actor，还需要内部层级。

### 12.1 Worker 启动时主动配置 Cgroup

[internal/ateworker/cgroup/cgroup.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/cgroup/cgroup.go) · [启动入口](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L245-L273)

```go
if err := cgroup.Delegate(ctx); err != nil {
    return fmt.Errorf("while setting up cgroup delegation: %w", err)
}
```

初始化发生在 Unix Socket 开始监听之前。碰到 worker.sock 不存在时，优先查 Worker 日志中的 cgroup 错误。

### 12.2 初始 Cgroup 结构

```mermaid
flowchart TB
    Root["Host Cgroup Root"] --> K["kubepods.slice"]
    K --> Q["kubepods-burstable.slice"] --> P["Worker Pod Cgroup"]
    P --> C["Worker Container Cgroup"] --> W["ateworker Process"]
```

路径随 systemd 或 cgroupfs driver、containerd 配置、Pod QoS 和 CRI 实现变化。Worker 从自己的 Cgroup Namespace 中看到 `/sys/fs/cgroup` 为可见根。这个范围和宿主机全局根应区分。

### 12.3 为什么创建 worker 子 Cgroup

cgroup v2 的 No Internal Process Constraint 要求，非根的 domain cgroup 在向下委托 CPU、Memory 等域控制器时，通常不能直接保留进程。下面的结构会影响控制器委托。

```mermaid
flowchart TB
    P["Worker Cgroup"] --> W["ateworker Process"]
    P --> A["Actor A Cgroup"]
    P --> B["Actor B Cgroup"]
```

Substrate 先创建 worker 叶节点，移动自身进程。

```mermaid
flowchart TB
    P["Worker Cgroup Root"] --> W["worker"]
    P --> A["Actor A Cgroup"]
    P --> B["Actor B Cgroup"]
    P --> C["Actor C Cgroup"]
    W --> WP["ateworker Process"]
    A --> AP["runsc / Actor A"]
    B --> BP["runsc / Actor B"]
    C --> CP["runsc / Actor C"]
```

父级承担整体限制和控制器委托，worker 叶节点容纳管理进程。图中简化了 Actor 的层级，运行时还可能建立 Sandbox、Container 级叶节点。

### 12.4 普通容器如何修改 Cgroup 文件系统

普通容器执行 `mkdir /sys/fs/cgroup/test` 时常见 `Read-only file system`，因为 CRI 往往将这个目录以只读方式挂载。Worker 首先尝试创建自己的叶目录。

```go
leaf := root + "/worker"
err := os.Mkdir(leaf, 0755)
```

若创建失败且并非目录已存在，项目会尝试在自己的挂载命名空间内重新挂载该作用域，再次创建目录。

```go
unix.Mount(
    "none",
    root,
    "",
    unix.MS_BIND|unix.MS_REMOUNT,
    "",
)
```

这依赖当前 Worker 的 mount 标志、User Namespace、SYS_ADMIN，以及允许相关 mount 操作的 AppArmor 策略。

```yaml
securityContext:
  capabilities:
    add:
      - SYS_ADMIN
  appArmorProfile:
    type: Unconfined
```

### 12.5 Cgroup 初始化完整流程

```mermaid
flowchart TD
    A["ateworker 启动"] --> B["读取 /proc/self/cgroup"]
    B --> C{"处于预期的 Cgroup Namespace 根？"}
    C -->|否| D["返回错误并退出"]
    C -->|是| E["创建 worker 子目录"] --> F{"成功或已存在？"}
    F -->|否| G["Bind Remount 为可写"] --> H["再次创建 worker 目录"]
    H --> I["移动 Worker 进程"]
    F -->|是| I
    I --> J["读取 cgroup.controllers"]
    J --> K["逐个配置 cgroup.subtree_control"]
    K --> L["允许创建 Actor Cgroup"]
```

通过 cgroup.procs 把进程迁入 worker 叶节点后，再逐项开启父级已委托的控制器。父级没有授权的控制器无法在子层凭空启用。

### 12.6 为什么直接改为 privileged 反而可能错误

程序读取 `/proc/self/cgroup`，预期在私有 cgroup namespace 的根看到：

```text
0::/
```

如果解析到的路径不是 `/`，初始化直接返回错误。部分 CRI 的特权模式会改变 cgroup namespace 的可见范围，Worker 不应在宿主机全局根上迁移进程或划分层级。排查时依次检查 cgroup v2、私有命名空间、挂载标志、实际 SYS_ADMIN、AppArmor 和 seccomp。避免把开启 privileged 作为通用修复手段。

## 十三、Worker 如何知道自己还有多少可用资源

[internal/workercapacity/workercapacity.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/workercapacity/workercapacity.go) · [Worker Capacity](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/reference/api-guide.md#worker-capacity-spectemplateresources)

Kubernetes Downward API 将容器资源上限投影为文件。以下分别是 volumes 和 volumeMounts 中的条目。

```yaml
- name: worker-capacity
  downwardAPI:
    items:
      - path: cpu_millicores
        resourceFieldRef:
          containerName: worker
          resource: limits.cpu
          divisor: 1m
      - path: memory_bytes
        resourceFieldRef:
          containerName: worker
          resource: limits.memory
          divisor: '1'
```

```yaml
volumeMounts:
  - name: worker-capacity
    mountPath: /run/worker-capacity
    readOnly: true
```

### 13.1 一个具体例子

```yaml
limits:
  cpu: '8'
  memory: 16Gi
```

| 文件                                  |        内容 | 单位 |
| ------------------------------------- | ----------: | ---- |
| `/run/worker-capacity/cpu_millicores` |        8000 | 毫核 |
| `/run/worker-capacity/memory_bytes`   | 17179869184 | 字节 |

Worker 读取文件即可了解资源上限，无需为此调用 Kubernetes API。

### 13.2 两级资源管理

```mermaid
flowchart TB
    K["Kubernetes Scheduler"] --> P["Worker Pod / 8 CPU / 16 GiB"]
    P --> D["Downward API"] --> W["ateworker"]
    W -->|Report Capacity| S["Substrate Scheduler"]
    S --> A["Actor A / 2 CPU / 4 GiB"]
    S --> B["Actor B / 1 CPU / 2 GiB"]
    S --> C["Actor C / 2 CPU / 4 GiB"]
    A --> P
    B --> P
    C --> P
```

忽略运行时开销，按第 12 节的声明值计算：

| 资源   | 总容量 | 已分配 |  剩余 |
| ------ | -----: | -----: | ----: |
| CPU    |      8 |      5 |     3 |
| Memory | 16 GiB | 10 GiB | 6 GiB |

实际上还要扣除 Worker 自身内存预留、每个 Sandbox 的管理开销以及 MicroVM 的 VMM 开销，并受 Actor 数量上限限制。API 文档给出的 `--max-actors` 默认值为 1000。这是数量上限，单个 Worker 能承载的真实 Coding Agent 数量仍由工作负载决定。

### 13.3 生产中容易忽略的问题

上游说明某维度无显式限制、容量上报为零时，调度器会将其视为无约束。需要区分调度器的容量账本和内核的实际资源限制。建议显式设置 CPU 和内存。希望稳定预留时，可评估：

```yaml
resources:
  requests:
    cpu: '8'
    memory: 16Gi
  limits:
    cpu: '8'
    memory: 16Gi
```

请求量等于上限只是一个选项。最终选择应结合 CPU 超卖、Pod QoS、节点余量和真实峰值。

## 十四、为什么 atelet 需要挂载 kubelet 的目录

```yaml
- name: kubelet-plugins
  hostPath:
    path: /var/lib/kubelet/plugins
- name: device-plugins
  hostPath:
    path: /var/lib/kubelet/device-plugins
- name: host-dev
  hostPath:
    path: /dev
```

### 14.1 /var/lib/kubelet/plugins

用于访问 CSI Driver 的 Unix Domain Socket，协调 Actor 外部卷的挂载。

```mermaid
flowchart TB
    Actor["Actor Volume Request"] --> API["ate-api-server"] --> Let["atelet"]
    Let -->|CSI RPC| Socket["CSI Driver Socket"]
    Socket --> CSI["CSI Node Plugin"] --> Storage["Remote Storage"]
```

参考：[CSI Deployment](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/guides/csi-deployment.md)。

### 14.2 /var/lib/kubelet/device-plugins

用于向 kubelet 注册 Device Plugin。MicroVM Worker 通过这条机制获得 KVM 设备访问权限。

源码：[atelet/deviceplugin.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/deviceplugin.go) · [internal/deviceplugin/deviceplugin.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/deviceplugin/deviceplugin.go)

### 14.3 /host/dev

宿主机 `/dev` 在 atelet 中只读挂载为 `/host/dev`。atelet 检查本机是否存在 KVM 等设备并通过 Device Plugin 报告能力。只读挂载和将设备授权给具体 Worker 是两步不同操作。

## 十五、MicroVM Worker 是否需要 privileged

当前 MicroVM Worker 同样没有开启特权模式，但设备和 Capability 配置与 gVisor 不同。

### 15.1 为什么不能只挂载 /dev/kvm

下面是常见的简单方案，仅用来说明局限。

```yaml
volumes:
  - name: kvm
    hostPath:
      path: /dev/kvm
      type: CharDevice
```

```yaml
volumeMounts:
  - name: kvm
    mountPath: /dev/kvm
```

设备文件出现在容器内只解决路径可见性。设备访问控制仍可能让 open 返回 `operation not permitted`。

### 15.2 Substrate 的 Device Plugin 方案

```mermaid
sequenceDiagram
    participant A as atelet
    participant K as Kubelet
    participant S as Scheduler
    participant C as containerd
    participant W as MicroVM Worker
    A->>A: 检测 /host/dev/kvm
    A->>K: Register Device Plugin
    A->>K: Report KVM Resource
    S->>K: 调度结果经 API 到达节点
    K->>A: Allocate Device
    A-->>K: 返回设备配置
    K->>C: Create Container + Devices
    C->>W: 注入 /dev/kvm
    W->>W: Cloud Hypervisor 启动 VM
```

Scheduler 根据节点扩展资源决定放置位置。kubelet 在分配后将设备信息交给 CRI，使容器运行时配置对应设备访问权限，无需把节点的全部设备交给 Worker。上图简化了 API Server 中转。

`/dev/net/tun` 走字符设备 HostPath，配合 NET_ADMIN 创建 TAP。该实现依赖运行时默认允许访问 tun 的行为，需在目标节点核对。

源码：[maybeApplyMicroVMPodShape](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go#L503-L565)。

### 15.3 两种 Worker 对比

| 配置         | gVisor Worker       | MicroVM Worker     |
| ------------ | ------------------- | ------------------ |
| privileged   | false               | false              |
| UID          | 0                   | 0                  |
| SYS_ADMIN    | ✓                   | ✓                  |
| NET_ADMIN    | ✓                   | ✓                  |
| NET_RAW      | ✓                   | —                  |
| IPC_LOCK     | ✓                   | —                  |
| SETPCAP      | —                   | ✓                  |
| FSETID       | —                   | ✓                  |
| /dev/kvm     | 本配置不申请        | Device Plugin 分配 |
| /dev/net/tun | 默认无需额外挂载    | HostPath           |
| Seccomp      | Unconfined          | Unconfined         |
| AppArmor     | Unconfined          | Unconfined         |
| Runtime      | runsc               | Cloud Hypervisor   |
| 文件系统     | gVisor 文件系统机制 | virtio-fs          |

## 十六、为什么 Object Store Plugin 使用 InitContainer

```yaml
initContainers:
  - name: objectstore-plugin
    restartPolicy: Always
```

传统 InitContainer 完成后退出。这里通过容器级 `restartPolicy: Always` 使用 Kubernetes Native Sidecar。

### 16.1 为什么采用这种方式

atelet 启动时可能要下载 Snapshot 和 Runtime Asset，退出时也可能仍在上传快照。需要让插件先就绪、后退出。

```mermaid
sequenceDiagram
    participant K as Kubelet
    participant P as Object Store Plugin
    participant L as atelet
    K->>P: Start
    P->>P: 创建 node.sock
    K->>P: Startup Probe
    P-->>K: Ready
    K->>L: Start
    L->>P: Download / Upload
    Note over K,L: Pod Termination
    K->>L: SIGTERM
    L->>P: 完成剩余 Snapshot Upload
    L-->>K: Exit
    K->>P: SIGTERM
    P-->>K: Exit
```

### 16.2 为什么不用普通 Sidecar

普通并列容器缺少这里依赖的启动和终止顺序。Native Sidecar 配合 Startup Probe，让 kubelet 等待插件监听 node.sock 后再启动 atelet。由于 gRPC 探针无法直接使用该 Unix Socket，清单通过插件二进制的 healthcheck 子命令检查服务。

```yaml
terminationGracePeriodSeconds: 330
```

atelet 同时使用 `--drain-delay=0s` 和 `--drain-timeout=5m`。330 秒给 300 秒排空流程及退出、监控刷新留出余量。节点故障或耗尽宽限时间仍可能打断传输。

## 十七、为什么 Worker 的 terminationGracePeriodSeconds 是 3600

[Controller 常量](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go#L41-L58) 中定义：

```go
const workerTerminationGracePeriodSeconds int64 = 3600
```

```yaml
strategy:
  type: RollingUpdate
  rollingUpdate:
    maxSurge: 0
    maxUnavailable: 10%
progressDeadlineSeconds: 4800
```

一个 Worker 下可能有多个有状态 Actor。以每个 Actor 都需要保留状态的情形为例：

```mermaid
flowchart TB
    W["Worker Pod"]
    W --> A["Actor A / Running"] --> S1["Checkpoint A"]
    W --> B["Actor B / Running"] --> S2["Checkpoint B"]
    W --> C["Actor C / Running"] --> S3["Checkpoint C"]
    W --> D["Actor D / Running"] --> S4["Checkpoint D"]
    S1 --> Storage[("Snapshot Storage")]
    S2 --> Storage
    S3 --> Storage
    S4 --> Storage
```

常见的 30 秒终止窗口可能不足以执行退出、状态保存和清理。maxSurge 为 0 时，更新前需要考虑剩余 Worker 的可用容量。progressDeadlineSeconds 是判断 Deployment 滚动进度的时间阈值，与单 Pod 终止宽限期用途不同。

生产升级应跟踪：

- Worker 何时进入 Draining，何时停止接收新 Actor。
- 现有 Actor 是否退出或挂起，快照是否已完成远程持久化。
- 节点是否即将被强制回收，kubelet 是否会提前结束 Pod。
- 更新期间是否仍有足够的兼容 Worker 能承接恢复请求。

图示是需要保存状态时的运维目标。3600 秒只提供退出预算，无法保证所有 Actor 都完成同步持久化。Spot 回收、宿主机宕机和强制重启尤其需要独立的恢复方案。

## 十八、Worker 和 atelet 在生产中的安全边界

### 18.1 Worker 共享 HostPath 带来的问题

```yaml
hostPath:
  path: /var/lib/ate
```

Worker 挂载了节点共享根目录，所见范围超过 `/var/lib/ate/workers/<自己的UID>`。下面展示逻辑分类，缓存具体子目录以版本源码为准。

```mermaid
flowchart TB
    subgraph Node["Node"]
        W1["Worker Pod A"] --> Base["/var/lib/ate"]
        W2["Worker Pod B"] --> Base
        L["atelet"] --> Base
        Base --> A["actors"]
        Base --> S["snapshots"]
        Base --> W["workers"]
        Base --> R["Runtime Cache"]
    end
```

Actor 执行不可信代码，ateworker 属于可信运行时。Actor 位于 gVisor 或 MicroVM 中，不会天然得到外层 HostPath。若 Worker 自身出现严重漏洞或沙箱边界被突破，共享可写目录会扩大影响范围。节点上的 `/var/lib/atelet` 另存 atelet 专用状态，Worker 不挂载它。

参考：[Security Guide](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/security/security.md) · [Threat Model，重点 T-21](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/security/threat-model.md)。

### 18.2 为什么 Worker 禁止自动挂载 Kubernetes Token

```yaml
automountServiceAccountToken: false
```

Worker 通过 Downward API、PodCertificate、Unix Socket、atelet 和 Substrate 控制面获得身份与执行信息。Controller 即使允许自定义 ServiceAccount，也仍然显式关闭 Token 自动挂载。此设计减少 Kubernetes API 凭证暴露。PodCertificate 的 mTLS 身份仍需要保护。

### 18.3 为什么 atelet 也关闭 Automount

```yaml
volumeMounts:
  - name: kube-api-access
    mountPath: /var/run/secrets/kubernetes.io/serviceaccount
    readOnly: true
```

atelet 显式将投影 Token、CA、Namespace 挂载给主容器。Object Store Plugin 使用存储配置及可选存储凭证，不需要共享 Kubernetes 管理凭证。

```mermaid
flowchart TB
    subgraph Pod["atelet Pod"]
        Token["Kubernetes Token"] --> Let["atelet"]
        Credential["Storage Credentials"] --> Plugin["Object Store Plugin"]
    end
    Let --> API["Kubernetes API"]
    Plugin --> S3["S3 / GCS"]
```

附录 B 的 ClusterRole 包括读取 Pods、WorkerPools、SandboxConfigs、ClusterTrustBundles 等权限，以及创建和更新 Warning Events 的权限。系统命名空间内另有 EndpointSlice 的 Role 与 RoleBinding。审计时还应留意升级兼容保留的 CSI 配置读取权限。

## 十九、实际生产环境应该如何部署

### 19.1 推荐架构

以下为部署建议，可按负载规模调整。

```mermaid
flowchart TB
    subgraph System["System NodePool"]
        API["ate-api-server"]
        Controller["atecontroller"]
        Router["atenet-router"]
        Egress["atenet-egress"]
    end
    subgraph Gvisor["gVisor NodePool"]
        L1["atelet"] --> W1["gVisor Worker"]
        L1 --> W2["gVisor Worker"]
        L1 --> D1[("Local NVMe")]
    end
    subgraph VM["MicroVM NodePool"]
        L2["atelet"] --> M1["MicroVM Worker"]
        L2 --> M2["MicroVM Worker"]
        L2 --> D2[("Local NVMe")]
    end
    API --> PG[("PostgreSQL")]
    API --> L1
    API --> L2
    Router --> W1
    Router --> M1
    L1 --> Storage[("Object Storage")]
    L2 --> Storage
```

### 19.2 节点池划分

| 节点池       | 用途             | 重点配置            |
| ------------ | ---------------- | ------------------- |
| System Pool  | 控制面           | 高可用、可信节点    |
| gVisor Pool  | CPU Sandbox      | Cgroup v2、本地 SSD |
| MicroVM Pool | 高隔离 Sandbox   | KVM、硬件虚拟化     |
| Storage Pool | 数据库或存储服务 | IO、延迟、容量      |
| GPU Pool     | SGLang、Training | GPU、RDMA、推理吞吐 |

Agentic RL 场景建议分开规划 Sandbox 和 GPU 推理资源，减少 Page Cache、Snapshot IO 和 OOM 对推理与训练的干扰。

### 19.3 节点污点

下面是改变节点调度行为的配置示例，仅适用于已规划的专用节点。

```bash
kubectl taint nodes worker-01 ate.dev/sandboxClass=gvisor:NoSchedule
kubectl taint nodes worker-02 ate.dev/sandboxClass=microvm:NoSchedule
```

Controller 按类为 Worker 添加 Toleration。atelet 则容忍相应键的所有取值。

```yaml
tolerations:
  - key: ate.dev/sandboxClass
    operator: Exists
    effect: NoSchedule
```

Toleration 只允许 Pod 进入有相应污点的节点。需要约束目标池时还要配置 nodeSelector 或 NodeAffinity。如果使用第 2 节的自定义 `dedicated=sandbox:NoSchedule` 污点，还要为 atelet 添加相应容忍，否则可能出现 Worker 可调度而 atelet 缺席的情况。

### 19.4 Pod Security Admission

Worker 关闭 privileged 后仍然使用 SYS_ADMIN、NET_ADMIN、HostPath、Unconfined seccomp 和 AppArmor。默认 [Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/) 的 Baseline 和 Restricted 会限制这类配置。为基础设施规划独立命名空间和准入策略，限制普通业务用户在该作用域创建或修改工作负载。避免全局放开安全限制。

### 19.5 部署前检查

| 检查项                   | 原因                         |
| ------------------------ | ---------------------------- |
| Cgroup v2                | Actor 嵌套资源管理           |
| Private Cgroup Namespace | Worker Delegate 初始化       |
| AppArmor                 | mount 和 remount             |
| Seccomp                  | pivot_root                   |
| HostPath                 | UDS 与快照共享               |
| Mount Propagation        | 动态 Volume 可见性           |
| PodCertificate           | 工作负载身份                 |
| ClusterTrustBundle       | mTLS 信任链                  |
| Native Sidecar           | Object Store Plugin 生命周期 |
| CSI Plugin               | Actor 外部卷                 |
| KVM                      | MicroVM 后端                 |
| Local NVMe               | 镜像与快照缓存               |
| Registry Credential      | Actor 镜像拉取               |
| 对象存储                 | 快照持久化                   |

重点核对 Kubernetes 版本、发行版、Feature Gate、签发器及信任包。即使 API 接受了 PodCertificate 和 ClusterTrustBundle 字段，仍需验证证书是否已实际投影。

## 二十、部署之后如何验证

以下命令是排查示例。请将尖括号占位符替换为实际 Pod 名或进程 PID。

### 20.1 查看生成的 Deployment

```bash
kubectl get workerpool -A
kubectl get deployment -n agent-runtime gvisor-worker-pool -o yaml
```

对照 WorkerPool 的 template、ownerReferences、生成的 labels、容忍、容器参数与真实镜像。需要保存集群实际清单时可执行：

```bash
kubectl get deployment -n agent-runtime gvisor-worker-pool -o yaml > worker-live.yaml
kubectl get daemonset -n ate-system atelet -o yaml > atelet-live.yaml
```

### 20.2 查看实际 Worker SecurityContext

```bash
kubectl get pod \
  -n agent-runtime \
  -l ate.dev/worker-pool=gvisor-worker-pool \
  -o json |
jq '.items[] | {
  name: .metadata.name,
  securityContext: (.spec.containers[] | select(.name == "worker") | .securityContext),
  runtimeClass: .spec.runtimeClassName,
  hostPID: .spec.hostPID,
  hostNetwork: .spec.hostNetwork
}'
```

按名称选择 worker，避免注入的 sidecar 改变容器顺序。

### 20.3 检查 atelet

```bash
kubectl get daemonset atelet -n ate-system -o yaml
kubectl get pods -n ate-system -l app=atelet -o wide
kubectl get pods -n agent-runtime -l ate.dev/worker-pool=gvisor-worker-pool -o wide
```

对照 NODE 列，确认所有 Worker 所在节点均有就绪的 atelet。

### 20.4 查看 Worker 和 atelet 的日志

```bash
kubectl logs -n agent-runtime <worker-pod> -c worker
kubectl logs -n ate-system <atelet-pod> -c atelet
kubectl logs -n ate-system <atelet-pod> -c objectstore-plugin
```

### 20.5 在节点上检查 Unix Socket

在具备授权的目标节点执行：

```bash
sudo find /var/lib/ate/workers -name worker.sock -type s
sudo find /var/lib/ate/workers -name sandbox-runtimes.json
sudo du -sh /var/lib/ate/*
findmnt -T /var/lib/ate
```

先对照 Pod UID，再确认 Socket 监听和 Runtime 列表。本地磁盘有压力时，区分 Actor 文件、镜像缓存和仍未持久化的快照，避免手工删除正在使用的目录。

### 20.6 检查实际 Cgroup

在节点上通过 CRI 确定 Worker 容器的宿主机 PID 后：

```bash
sudo cat /proc/<worker-pid>/cgroup
sudo cat /proc/<worker-pid>/status |
  grep -E 'CapEff|CapBnd|NoNewPrivs|Seccomp'
sudo readlink /proc/1/ns/cgroup
sudo readlink /proc/<worker-pid>/ns/cgroup
sudo cat /proc/<worker-pid>/mountinfo |
  grep -E 'cgroup|/var/lib/ate'
```

宿主机读 `/proc/<pid>/cgroup` 与 Worker 在自己的命名空间读 `/proc/self/cgroup` 时，路径可能不同。精简 Go 镜像未必包含 Bash、cat 或 findmnt，不要假定一定可以通过 kubectl exec 启动 Shell。

## 二十一、总结整个节点上的底层实现

```mermaid
flowchart TB
    Pool["WorkerPool CRD"] --> Controller["atecontroller"] --> Deployment["Deployment"]
    subgraph Node["Linux Worker Node"]
        Kubelet["Kubelet"] --> CRI["containerd / runc"]
        subgraph LetPod["atelet DaemonSet Pod"]
            Let["atelet"] --> Plugin["Object Store Plugin"]
        end
        subgraph HostFS["Host Storage"]
            Socket["worker.sock"]
            Assets["runsc Assets"]
            Images["OCI RootFS"]
            Snap["Snapshot Cache"]
        end
        subgraph WP["Worker Pod"]
            Worker["ateworker-gvisor"] --> CG["Cgroup Delegation"]
            Worker --> Network["Actor Network"]
            Worker --> Runtime["runsc"]
            Runtime --> A1["gVisor Actor A"]
            Runtime --> A2["gVisor Actor B"]
        end
        CRI --> LetPod
        CRI --> WP
        Let --> Socket --> Worker
        Let --> Assets
        Let --> Images
        Let --> Snap
        Assets --> Runtime
        Images --> Runtime
        Snap --> Runtime
    end
    Deployment --> Kubelet
    API["ate-api-server"] --> Let
    Plugin --> Store[("S3 / GCS")]
```

1. atecontroller 根据 WorkerPool 创建 Deployment。
2. Kubernetes 通过 ReplicaSet 创建 Pod，使用集群的容器运行时启动 Worker。
3. ateworker 初始化自己的 cgroup 环境并监听 Unix Socket。
4. atelet 发现本节点 Worker，准备 Runtime Asset 和执行环境。
5. 控制面将 Actor 分配给某个 Worker。
6. atelet 通过共享 HostPath 上的 Unix Socket 调用 Worker。
7. ateworker 调用 runsc 创建或恢复独立的 gVisor Sandbox。
8. Actor 在自己的 Sandbox 中运行，挂起时由运行时生成快照，atelet 协调持久化。

## 二十二、对自研 Agentic RL Sandbox Infra 的借鉴

### 22.1 将 Kubernetes 和 Sandbox Runtime 解耦

让 Kubernetes 提供可信的 Worker 执行环境，在 Worker 内部管理沙箱。下面是自研接口示意，实际项目通过 Worker RPC 调用后端。

```go
type SandboxRuntime interface {
    Create(ctx context.Context, spec Spec) error
    Start(ctx context.Context, id string) error
    Checkpoint(ctx context.Context, id string) error
    Restore(ctx context.Context, snapshot Snapshot) error
    Destroy(ctx context.Context, id string) error
}
```

这样可以把运行时操作细化到单个 Actor，无需把每次状态切换都转换为 Pod 生命周期操作。

### 22.2 将环境准备与环境执行解耦

| Node Agent         | Worker               |
| ------------------ | -------------------- |
| 镜像下载           | 创建 Namespace       |
| 镜像缓存           | 创建 Sandbox         |
| Runtime Asset 管理 | 调用 runsc           |
| Snapshot 上传下载  | Checkpoint / Restore |
| Volume 协调        | 执行资源管理         |

这种拆分便于缓存复用，也有利于收敛各组件的权限。

### 22.3 将逻辑实例与 Kubernetes Pod 解耦

一个 Worker 可以并发承载多个 Actor，也可在不同时间复用容量。大规模 Rollout 中，应使用 Worker 的可分配容量、Actor 上限和运行时开销评估并发，不能简单按 Pod 数量计算。

### 22.4 将 Runtime 本身作为版本化资产管理

长期保存快照时，应将 OCI Image Digest、Runtime Binary Version、Runtime Configuration、Snapshot Format、RootFS State、Memory State、Volume State 和 Hardware Requirements 纳入 Snapshot Metadata，以便恢复前判断兼容性。

### 22.5 下一步阅读 RunWorkload

接下来可以追踪容器中的 ateworker 如何准备 OCI Bundle、创建 Network Namespace、建立 veth、配置 cgroup，最后调用 runsc create 和 runsc start。

| 顺序 | 源码 | 目标 |
| --- | --- | --- |
| 1 | [atelet/oci.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/oci.go) | OCI 环境准备 |
| 2 | [internal/imagecache](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache) | 镜像拉取和缓存 |
| 3 | [internal/ocispec](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ocispec) | 生成 OCI Runtime Spec |
| 4 | [ateworker-gvisor/main.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go) | RunWorkload 执行链路 |
| 5 | [ateworker-gvisor/runsc.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go) | 构造 runsc 命令 |
| 6 | [internal/ateworker/cgroup](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/cgroup) | 嵌套 Cgroup |
| 7 | [internal/atunnel](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/atunnel) | Sandbox 网络通信 |

这条路径把外层 Pod 权限、节点资源准备和内层沙箱隔离串在一起，解释了 Worker 在关闭 privileged 的条件下仍能启动 runsc 的原因。

---

## 附录 A · atecontroller 完整上游清单

[manifests/ate-install/ate-controller.yaml](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/manifests/ate-install/ate-controller.yaml) 是 Controller 自身的安装清单。由它管理的 Worker Deployment 见第 3 节。以下内容直接取自固定提交，保留版权、注释和所有 YAML 文档。引用的其他 RBAC、配置及证书资源需随项目安装。

<!-- prettier-ignore -->
```yaml
# Copyright 2026 The Agent Substrate Authors
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

kind: Namespace
apiVersion: v1
metadata:
  name: ate-system

---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: ate-client
  namespace: ate-system
  labels:
    apps: ate-client

---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: ate-controller
  namespace: ate-system
  labels:
    apps: ate-controller

---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: ate-controller
subjects:
- kind: ServiceAccount
  name: ate-controller
  namespace: ate-system
roleRef:
  kind: ClusterRole
  name: ate-controller
  apiGroup: rbac.authorization.k8s.io
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: ate-controller
  namespace: ate-system
subjects:
- kind: ServiceAccount
  name: ate-controller
  namespace: ate-system
roleRef:
  kind: Role
  name: ate-controller
  apiGroup: rbac.authorization.k8s.io

---

kind: Service
apiVersion: v1
metadata:
  name: ate-controller
  namespace: ate-system
  labels:
    app: ate-controller
spec:
  selector:
    app: ate-controller
  ports:
  - name: metrics
    port: 8080
    targetPort: metrics
    protocol: TCP

---

kind: Deployment
apiVersion: apps/v1
metadata:
  name: ate-controller
  namespace: ate-system
spec:
  replicas: 1
  selector:
    matchLabels:
      app: ate-controller
  template:
    metadata:
      labels:
        app: ate-controller
    spec:
      serviceAccountName: ate-controller
      containers:
      - name: ate-controller
        image: ko://go.ate.dev/substrate/cmd/atecontroller
        args:
        - --ateapi-ca-file=/run/servicedns-ca/trust-bundle.pem
        - --ateapi-client-cert=/run/podidentity.podcert.ate.dev/credential-bundle.pem
        - --dns-egress-policy=enforce-in-atunnel
        securityContext:
          allowPrivilegeEscalation: false
          readOnlyRootFilesystem: true
          runAsNonRoot: true
          capabilities:
            drop:
            - ALL
        env:
        - name: POD_NAME
          valueFrom:
            fieldRef:
              fieldPath: metadata.name
        - name: POD_NAMESPACE
          valueFrom:
            fieldRef:
              fieldPath: metadata.namespace
        - name: POD_UID
          valueFrom:
            fieldRef:
              fieldPath: metadata.uid
        - name: OTEL_RESOURCE_ATTRIBUTES
          value: k8s.namespace.name=$(POD_NAMESPACE),k8s.pod.name=$(POD_NAME),k8s.pod.uid=$(POD_UID),service.instance.id=$(POD_UID)
        # OTLP exporter settings are shared by every control plane component;
        # see manifests/ate-install/ate-otel-config.yaml. The controller also
        # propagates these to the worker pods it creates, except the exporter
        # selection, which it takes from the ATE_WORKER_OTEL_*_EXPORTER keys.
        envFrom:
        - configMapRef:
            name: ate-otel-config
        ports:
        - name: metrics
          containerPort: 8080
          protocol: TCP
        - name: healthz
          containerPort: 8081
          protocol: TCP
        volumeMounts:
        # Controller's own client identity presented to ateapi.
        - name: "podidentity"
          mountPath: "/run/podidentity.podcert.ate.dev"
        # Trust bundle used to verify ateapi's servicedns serving cert.
        - name: "servicedns-ca"
          mountPath: "/run/servicedns-ca"
      volumes:
      - name: "podidentity"
        projected:
          sources:
          - podCertificate:
              signerName: podidentity.podcert.ate.dev/identity
              keyType: ECDSAP256
              credentialBundlePath: credential-bundle.pem
      - name: "servicedns-ca"
        projected:
          sources:
          - clusterTrustBundle:
              signerName: servicedns.podcert.ate.dev/identity
              labelSelector:
                matchLabels:
                  podcert.ate.dev/canarying: live
              path: trust-bundle.pem
```

## 附录 B · atelet 完整上游清单

[manifests/ate-install/atelet.yaml](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/manifests/ate-install/atelet.yaml) 包含 ServiceAccount、ClusterRole、ClusterRoleBinding、Role、RoleBinding、ResourceQuota 和 DaemonSet。此处保留原始镜像引用和全部注释。可结合 [基础安装资源列表](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/manifests/ate-install/base/kustomization.yaml) 核对其他安装依赖。

<!-- prettier-ignore -->
```yaml
# Copyright 2026 The Agent Substrate Authors
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# 1. Create Service Account
apiVersion: v1
kind: ServiceAccount
metadata:
  name: atelet
  namespace: ate-system
---
# 2. Define Permissions
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: atelet
rules:
- apiGroups: [""]
  resources: ["pods"]
  verbs: ["get", "watch", "list"]
# TODO(v1.2): Remove after v1.1; kept so v1.0 atelet pods retain RBAC
# for per-mount CSIDriverConfig CRD reads while DaemonSet/atelet rolls.
- apiGroups: ["ate.dev"]
  resources: ["csidriverconfigs"]
  verbs: ["get", "list", "watch"]
# SandboxConfigs are watched to write the runtimes of the configs local
# workers use to each worker's sandbox runtimes file, with the default
# runtime's assets fetched into the node's cache and linked under the
# worker's directory (see cmd/atelet/worker_sandbox_syncer.go).
- apiGroups: ["ate.dev"]
  resources: ["sandboxconfigs"]
  verbs: ["get", "list", "watch"]
# WorkerPools are watched to find the SandboxConfig each local worker's pool
# uses, whose versions atelet writes to the worker's sandbox runtimes file
# (see cmd/atelet/worker_sandbox_syncer.go).
- apiGroups: ["ate.dev"]
  resources: ["workerpools"]
  verbs: ["get", "list", "watch"]
# Sync failures are reported as Warning Events on the worker pod
# (see cmd/atelet/worker_sandbox_syncer.go).
- apiGroups: ["events.k8s.io"]
  resources: ["events"]
  verbs: ["create", "patch"]
# ClusterTrustBundles referenced by SystemInfo trustBundle data sources are
# resolved on the node: atelet reads them through an informer and projects
# the sanitized PEM into actors (see cmd/atelet/trustbundle.go).
- apiGroups: ["certificates.k8s.io"]
  resources: ["clustertrustbundles"]
  verbs: ["get", "watch", "list"]
---
# 3. Bind Identity to Permissions
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: atelet
subjects:
- kind: ServiceAccount
  name: atelet
  namespace: ate-system
roleRef:
  kind: ClusterRole
  name: atelet
  apiGroup: rbac.authorization.k8s.io
---
# 4. Namespaced Role for EndpointSlices
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: atelet-endpointslices
  namespace: ate-system
rules:
- apiGroups: ["discovery.k8s.io"]
  resources: ["endpointslices"]
  verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: atelet-endpointslices
  namespace: ate-system
subjects:
- kind: ServiceAccount
  name: atelet
  namespace: ate-system
roleRef:
  kind: Role
  name: atelet-endpointslices
  apiGroup: rbac.authorization.k8s.io
---
# 5. Allow critical pods in ate-system
# atelet runs at system-cluster-critical so the kubelet neither evicts it
# under node pressure nor rejects its replacement. Only atelet frees what
# substrate writes under /var/lib/ate, so a node can't recover from
# DiskPressure without it. system-node-critical also shields atelet from the
# kernel OOM killer, so switch to it only once atelet and objectstore-plugin
# have memory limits.
# Clusters whose ResourceQuota admission config sets limitedResources for the
# critical classes, like GKE, admit those pods only in a namespace with a
# quota scoped to their class. This quota allows both classes, and its limit
# never blocks atelet.
# https://kubernetes.io/docs/concepts/policy/resource-quotas/#limiting-priorityclass-consumption-by-default
apiVersion: v1
kind: ResourceQuota
metadata:
  name: atelet-critical-pods
  namespace: ate-system
spec:
  hard:
    pods: 1G
  scopeSelector:
    matchExpressions:
    - scopeName: PriorityClass
      operator: In
      values: ["system-node-critical", "system-cluster-critical"]

---
# 6. Create DaemonSet
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: atelet
  namespace: ate-system
  labels:
    app: atelet
spec:
  selector:
    matchLabels:
      app: atelet
  template:
    metadata:
      labels:
        app: atelet
      annotations:
        prometheus.io/scrape: "true"
        prometheus.io/port: "9090"
    spec:
      serviceAccountName: atelet
      # Only atelet calls the Kubernetes API, so only it mounts the token
      # (kube-api-access below).
      automountServiceAccountToken: false
      priorityClassName: system-cluster-critical
      # Budget for the full shutdown sequence: --drain-delay (0 for atelet) +
      # --drain-timeout (5m). Sized long because Checkpoint/Restore stream
      # multi-GiB snapshots and must not be force-cancelled mid-upload. The sum
      # must fit within terminationGracePeriodSeconds, plus slack for the force
      # Stop() and the tracer/meter flush on exit.
      terminationGracePeriodSeconds: 330
      # atelet must run on every node a WorkerPool actor may schedule to.
      # Node pools reserved for one sandbox class are tainted
      # ate.dev/sandboxClass=<class>:NoSchedule per the convention in
      # cmd/atecontroller/internal/controllers/workerpool_apply.go, which adds
      # the matching toleration to every pool's worker pods. Tolerating the key
      # with operator: Exists covers any current or future sandbox class value
      # without needing another manifest edit.
      tolerations:
      - key: ate.dev/sandboxClass
        operator: Exists
        effect: NoSchedule
      # GKE taints the nodes it creates for a ComputeClass with
      # cloud.google.com/compute-class=<class>:NoSchedule and adds the matching
      # toleration to pods that select the class, so a WorkerPool whose
      # template.nodeSelector selects a ComputeClass runs its workers on those
      # nodes.
      # TODO(roycaihw): move this GKE-specific toleration into the GKE install
      # overlay once the new installer lands (#2760).
      - key: cloud.google.com/compute-class
        operator: Exists
        effect: NoSchedule
      # The node object-store plugin moves external snapshots between this
      # node and object storage and fetches sandbox assets for atelet, over a
      # Unix socket in a pod-local emptyDir.
      # A native sidecar (restartPolicy: Always) starts before atelet and stops
      # after it, so uploads still in flight during atelet's drain finish.
      # atelet starts only once the startup probe sees the plugin serving.
      initContainers:
      - name: objectstore-plugin
        image: ko://go.ate.dev/substrate/cmd/objectstore-plugin
        restartPolicy: Always
        args:
        - node
        - --socket=/run/objectstore-plugin/node.sock
        - --root=/var/lib/ate
        - --asset-staging-dir=/var/lib/objectstore-plugin/asset-staging
        # atelet's 8 GiB per-asset cap, so any asset fits. Each download
        # reserves its object's size; ones past the capacity wait their turn.
        # This bounds the asset-staging volume below.
        - --asset-staging-capacity=8Gi
        # The plugin listens on a Unix socket, which a gRPC probe cannot
        # reach, and the image has no shell, so the binary checks itself.
        startupProbe:
          exec:
            command:
            - /ko-app/objectstore-plugin
            - healthcheck
            - --socket=/run/objectstore-plugin/node.sock
          periodSeconds: 2
          failureThreshold: 30
        # Reads and writes snapshot and asset files under the /var/lib/ate
        # hostPath as root, like atelet; needs no capabilities.
        securityContext:
          allowPrivilegeEscalation: false
          runAsUser: 0
          runAsGroup: 0
          capabilities:
            drop:
            - ALL
        # Same reservation as atelet and no limits: the plugin now does the
        # zstd work atelet used to, and must not get less CPU for it.
        resources:
          requests:
            cpu: 50m
            memory: 128Mi
        env:
        # On GCS each transfer runs on a token scoped to its actor, from the
        # credential exchange the control sidecar serves on the ate-api-server
        # Service. The plugin derives the exchange's address and certificate
        # name from the pod's namespace, and verifies the certificate with the
        # service DNS trust bundle mounted below. S3 never calls it.
        - name: POD_NAMESPACE
          valueFrom:
            fieldRef:
              fieldPath: metadata.namespace
        # Object storage settings for snapshot transfers and sandbox assets;
        # see manifests/ate-install/ate-storage-config.yaml. atelet exits if
        # ATE_STORAGE_BACKEND is set on it.
        envFrom:
        - configMapRef:
            name: ate-otel-config
        - configMapRef:
            name: ate-storage-config
        - secretRef:
            name: ate-storage-credentials
            optional: true
        volumeMounts:
        # HostToContainer so we also see mounts made under /var/lib/ate after
        # the pod starts, e.g. a snapshots disk or CSI volumes.
        - name: ate-base
          mountPath: /var/lib/ate
          mountPropagation: HostToContainer
        - name: objectstore-plugin
          mountPath: /run/objectstore-plugin
        - name: servicedns-ca
          mountPath: /run/servicedns.podcert.ate.dev
          readOnly: true
        # Sandbox assets are downloaded here and verified against their sha256
        # before the plugin copies them below /var/lib/ate. Only this container
        # mounts it, so atelet never sees bytes it did not pin.
        - name: asset-staging
          mountPath: /var/lib/objectstore-plugin/asset-staging
      containers:
      - name: atelet
        image: ko://go.ate.dev/substrate/cmd/atelet
        args:
        # Pull credentials come from the node's own kubelet credential provider
        # plugin (mounted read-only below) rather than a cloud SDK compiled into
        # atelet, so the same atelet authenticates to Artifact Registry on GKE
        # and to ECR on EKS.
        - --image-credential-provider-config=/run/image-credential-provider/config.yaml
        - --image-credential-provider-bin-dir=/run/image-credential-provider/bin
        - --grpc-server-cred-bundle=/run/podidentity.podcert.ate.dev/credential-bundle.pem
        - --client-ca-certs=/run/podidentity.podcert.ate.dev/trust-bundle.pem
        - --ateapi-ca-file=/run/servicedns.podcert.ate.dev/trust-bundle.pem
        # Graceful shutdown knobs. The sum must fit within
        # terminationGracePeriodSeconds above.
        - --drain-delay=0s
        - --drain-timeout=5m
        - --objectstore-plugin-socket=/run/objectstore-plugin/node.sock
        # atelet does no mounts, netlink, device, or namespace operations (those
        # live in the worker pod) — it only reads/writes the /var/lib/ate and
        # /var/lib/atelet hostPaths as root. These capabilities exist because
        # atelet handles files that belong to other uids:
        # - CHOWN: unpacking image layers into the image cache gives each entry
        #   the owner its layer tar records, so image content owned by a
        #   non-root user (a home directory, say) is theirs inside the actor.
        # - DAC_OVERRIDE: emptying a directory a non-root actor created in its
        #   0777 durable dir (owned by the actor's uid, typically 0755, so root
        #   has no write access to it and resetActorDirs would fail after every
        #   checkpoint), and removing, sizing, or hardlinking cached image
        #   content that belongs to such a user.
        # - FOWNER and FSETID: the unpack sets each file's mode and mtime after
        #   its owner, because chown clears setuid and setgid. Doing that on a
        #   file another user owns takes FOWNER, and keeping setgid for a group
        #   root is not in takes FSETID (Debian's unix_chkpwd and chage are
        #   setgid to shadow). Unpacking a hardlink to another user's symlink,
        #   setuid file or setgid executable, and removing cached image content
        #   from another user's directories, also take FOWNER. Without either,
        #   unpacking such a layer fails.
        # runAsUser is pinned explicitly rather than relying on the base image's
        # default user.
        securityContext:
          allowPrivilegeEscalation: false
          runAsUser: 0
          runAsGroup: 0
          capabilities:
            drop:
            - ALL
            add:
            - CHOWN
            - DAC_OVERRIDE
            - FOWNER
            - FSETID
        # Keep per-node reservations small; omit limits to allow usage to grow
        # with the number of hosted actors.
        resources:
          requests:
            cpu: 50m
            memory: 128Mi
        env:
        - name: NODE_NAME
          valueFrom:
            fieldRef:
              fieldPath: spec.nodeName
        - name: POD_NAME
          valueFrom:
            fieldRef:
              fieldPath: metadata.name
        - name: POD_NAMESPACE
          valueFrom:
            fieldRef:
              fieldPath: metadata.namespace
        - name: POD_UID
          valueFrom:
            fieldRef:
              fieldPath: metadata.uid
        - name: OTEL_RESOURCE_ATTRIBUTES
          value: k8s.namespace.name=$(POD_NAMESPACE),k8s.pod.name=$(POD_NAME),k8s.pod.uid=$(POD_UID),k8s.node.name=$(NODE_NAME),service.instance.id=$(POD_UID)
        # OTLP exporter settings are shared by every control plane component;
        # see manifests/ate-install/ate-otel-config.yaml.
        envFrom:
        - configMapRef:
            name: ate-otel-config
        ports:
        - name: grpc
          containerPort: 21998
        - name: prometheus
          containerPort: 9090
          protocol: TCP
        - name: health
          containerPort: 9091
          protocol: TCP
        readinessProbe:
          httpGet:
            path: /readyz
            port: health
          initialDelaySeconds: 5
          periodSeconds: 2
          failureThreshold: 3
        # /healthz stays 200 while a terminating pod drains; /readyz turns 503,
        # so liveness and readiness diverge correctly during shutdown.
        livenessProbe:
          httpGet:
            path: /healthz
            port: health
          initialDelaySeconds: 10
          periodSeconds: 10
        volumeMounts:
        # HostToContainer so we also see mounts made under /var/lib/ate after
        # the pod starts, e.g. a snapshots disk or CSI volumes.
        - name: ate-base
          mountPath: /var/lib/ate
          mountPropagation: HostToContainer
        - name: atelet-base
          mountPath: /var/lib/atelet
        - name: objectstore-plugin
          mountPath: /run/objectstore-plugin
        - name: podidentity
          mountPath: /run/podidentity.podcert.ate.dev
        - name: servicedns-ca
          mountPath: /run/servicedns.podcert.ate.dev
          readOnly: true
        - name: kubelet-plugins
          mountPath: /var/lib/kubelet/plugins
        - name: device-plugins
          mountPath: /var/lib/kubelet/device-plugins
        - name: host-dev
          mountPath: /host/dev
          readOnly: true
        - name: image-credential-provider-bin
          mountPath: /run/image-credential-provider/bin
          readOnly: true
        - name: image-credential-provider-config
          mountPath: /run/image-credential-provider/config.yaml
          readOnly: true
        - name: kube-api-access
          mountPath: /var/run/secrets/kubernetes.io/serviceaccount
          readOnly: true
      volumes:
      - name: objectstore-plugin
        emptyDir: {}
      # Holds asset downloads until they are verified.
      # --asset-staging-capacity bounds its size.
      - name: asset-staging
        emptyDir: {}
      - name: ate-base
        hostPath:
          path: /var/lib/ate
          type: DirectoryOrCreate
      # atelet-only state on the node; worker pods do not mount it.
      - name: atelet-base
        hostPath:
          path: /var/lib/atelet
          type: DirectoryOrCreate
      # Mount Kubelet plugins directory to access CSI driver Unix domain sockets.
      - name: kubelet-plugins
        hostPath:
          path: /var/lib/kubelet/plugins
          type: DirectoryOrCreate
      # atelet advertises host devices (e.g. /dev/kvm) to kubelet as extended
      # resources so worker pods can be granted just those devices instead of
      # running privileged. Registering requires talking to kubelet's socket in
      # this directory and creating a plugin socket beside it.
      - name: device-plugins
        hostPath:
          path: /var/lib/kubelet/device-plugins
          type: DirectoryOrCreate
      # Read-only view of the node's device nodes, used only to detect which
      # ones exist (atelet's own /dev is the container's, and does not show
      # /dev/kvm). Detection is all this grants: atelet's own cgroup device
      # filter denies opening these.
      - name: host-dev
        hostPath:
          path: /dev
          type: Directory
      # The kubelet's own credential provider bin dir and config; these paths
      # are GKE's, other node distributions differ. The bin dir also holds the
      # node's other kubelet-installed binaries -- the plugin contract is
      # directory-scoped, so a narrower mount would have to hard-code the
      # provider name and give up being cloud-agnostic.
      - name: image-credential-provider-bin
        hostPath:
          path: /home/kubernetes/bin
          type: DirectoryOrCreate
      - name: image-credential-provider-config
        hostPath:
          path: /etc/srv/kubernetes/cri_auth_config.yaml
          type: FileOrCreate
      # Identity for mutual TLS with the ate-apiserver. atelet is not behind a
      # Service, so it uses a podidentity (SPIFFE) cert rather than a servicedns
      # serving cert (which requires DNS SANs it would not have); the
      # clusterTrustBundle verifies the apiserver's client certificate.
      - name: podidentity
        projected:
          sources:
          - podCertificate:
              signerName: podidentity.podcert.ate.dev/identity
              keyType: ECDSAP256
              credentialBundlePath: credential-bundle.pem
          - clusterTrustBundle:
              signerName: podidentity.podcert.ate.dev/identity
              labelSelector:
                matchLabels:
                  podcert.ate.dev/canarying: live
              path: trust-bundle.pem
      - name: servicedns-ca
        projected:
          sources:
          - clusterTrustBundle:
              signerName: servicedns.podcert.ate.dev/identity
              labelSelector:
                matchLabels:
                  podcert.ate.dev/canarying: live
              path: trust-bundle.pem
      - name: kube-api-access
        projected:
          sources:
          - serviceAccountToken:
              path: token
          - configMap:
              name: kube-root-ca.crt
              items:
              - key: ca.crt
                path: ca.crt
          - downwardAPI:
              items:
              - path: namespace
                fieldRef:
                  fieldPath: metadata.namespace
```
