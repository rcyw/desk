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

[上一篇](../agent-substrate-snapshot-recovery/)追踪了 Agent Substrate 如何从快照恢复一个挂起的 Actor。这次把视角移到接手恢复任务的 Kubernetes 节点上。Worker Pod 从哪里来？它和节点上的 atelet 如何配合，才能在容器里启动沙箱？

`atecontroller` 根据 `WorkerPool` 的配置创建 Deployment，Deployment 再通过 ReplicaSet 创建 Worker Pod。根据沙箱类型，Pod 中运行的是 `ateworker-gvisor` 或 `ateworker-microvm`。

**在本文分析的版本中，gVisor Worker 和 atelet 都没有开启 `privileged: true`。** 那么，Worker 凭什么能挂载文件系统、配置网络并启动 runsc？

关键在于 Worker 获得了哪些 Linux Capabilities、能访问哪些宿主机目录，以及它如何通过 Unix Domain Socket 与 atelet 通信。即使关闭了特权模式，Worker 仍然拥有较高的宿主机权限。

本文结合源码和部署清单，逐一分析以下问题：

1. 根据控制器源码还原的 Worker Deployment 示例。
2. 为什么运行 runsc 不需要 privileged。
3. Worker 需要哪些 Linux Capabilities。
4. atelet DaemonSet 清单节选。
5. atelet 和 Worker 之间如何通信。
6. Worker 如何获得 runsc 二进制和 OCI RootFS。
7. 如何在 Pod 内部实现嵌套 Cgroup。
8. 如何实现多 Actor 的资源隔离。
9. 实际生产部署需要注意哪些问题。

本文以仓库提交 [`5235b24`](https://github.com/agent-substrate/substrate/commit/5235b2433431e820cd4995e7c78d8d8dba67e72e) 对应的 Worker Controller 实现为主要分析依据。本文未在真实集群中部署验证。

---

## 一、先从整个节点的架构开始

首先，我们需要明确 Kubernetes Runtime 和 Substrate Runtime 之间的关系。

### 1.1 Worker Pod 是一个普通 Kubernetes Pod

假设一个 Kubernetes 节点使用：

- containerd。
- runc。
- Cgroup v2。
- OverlayFS。
- CNI。

那么一个典型的 Substrate 节点架构如下。

```mermaid
flowchart TB
    subgraph Host["Linux Host"]
        Kubelet["Kubelet"]
        Containerd["containerd"]
        Runc["runc"]

        Kubelet --> Containerd
        Containerd --> Runc

        subgraph LetPod["atelet Pod"]
            Let["atelet"]
            Plugin["objectstore-plugin"]
            Let --> Plugin
        end

        subgraph WorkerPod["Worker Pod"]
            Worker["ateworker-gvisor"]
            Runsc["runsc"]
            Tunnel["atunnel"]

            subgraph SandboxA["gVisor Sandbox A"]
                SentryA["Sentry"]
                AgentA["Agent A"]
                AgentA --> SentryA
            end

            subgraph SandboxB["gVisor Sandbox B"]
                SentryB["Sentry"]
                AgentB["Agent B"]
                AgentB --> SentryB
            end

            Worker --> Runsc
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

这里实际上存在两层运行时。

| 层级     | Runtime              | 管理对象              |
| -------- | -------------------- | --------------------- |
| 第一层   | containerd + runc    | Kubernetes Worker Pod |
| 第二层   | runsc                | Actor Sandbox         |
| 调度层   | Kubernetes Scheduler | Worker Pod            |
| 调度层   | Substrate Scheduler  | Actor                 |
| 节点管理 | kubelet              | Pod 生命周期          |
| 节点管理 | atelet               | Actor 生命周期协调    |

这个设计非常关键。

### 1.2 和 Kubernetes RuntimeClass 使用 gVisor 的区别

通常我们在 Kubernetes 集成 gVisor 时，会配置：

```yaml
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: gvisor
handler: runsc
```

然后 Pod 指定：

```yaml
spec:
  runtimeClassName: gvisor
```

运行链路如下。

```mermaid
flowchart TD
    A["Kubelet"]
    B["containerd CRI"]
    C["runsc shim"]
    D["gVisor Sandbox"]
    E["Application Container"]

    A --> B --> C --> D --> E
```

而 Agent Substrate 的 gVisor Worker 采用的是下面这种方式。

```mermaid
flowchart TD
    A["Kubelet"]
    B["containerd CRI"]
    C["runc"]
    D["Worker Container"]
    E["ateworker-gvisor"]
    F["runsc CLI"]
    G["gVisor Sandbox"]
    H["Actor Container"]

    A --> B --> C --> D --> E --> F --> G --> H
```

所以，在使用默认 runc 的集群中：

- Kubernetes 负责启动 Worker Pod。
- Worker Pod 内部运行 `ateworker-gvisor`。
- `ateworker-gvisor` 自己调用 `runsc`。
- `runsc` 创建真正运行 Actor 的 Sandbox。

**不要求通过 Kubernetes RuntimeClass 将 Worker Pod 本身运行在 gVisor 中。**

Controller 生成 Worker Pod 的代码中也没有设置 `runtimeClassName: gvisor`。

这种设计让 Substrate 可以直接掌控：

- Sandbox 创建。
- Sandbox 启动。
- Sandbox Checkpoint。
- Sandbox Restore。
- Sandbox 销毁。
- Runtime 版本。
- Sandbox 网络。
- Sandbox Cgroup。

---

## 二、WorkerPool 是如何创建 Deployment 的

先从用户实际提交的 YAML 开始。

### 2.1 WorkerPool YAML

上游 API 文档：

[WorkerPool API Guide](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/reference/api-guide.md)

下面是一份接近生产配置的示例。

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

其中镜像地址、资源规格、节点标签和 SandboxConfig 名称是示例值，需要结合实际集群配置。

这里有几个值得注意的字段。

| 字段                          | 作用                       |
| ----------------------------- | -------------------------- |
| `replicas`                    | Worker Pod 数量            |
| `workerImage`                 | Worker 自身的执行程序镜像  |
| `sandboxClasses`              | Worker 使用的 Sandbox 类型 |
| `configRef`                   | 引用 SandboxConfig         |
| `template.resources`          | 单个 Worker Pod 的资源容量 |
| `template.nodeSelector`       | Worker 所在节点            |
| `template.tolerations`        | 节点污点容忍               |
| `template.serviceAccountName` | Worker 身份                |

特别注意：

`workerImage` 是 `ateworker-gvisor` 的镜像，Actor 真正使用的 Python、Ubuntu、SWE-bench 等业务镜像由 ActorTemplate 定义。

### 2.2 Controller 如何处理

核心源码：

[workerpool_apply.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go)

对应的逻辑如下。

```mermaid
flowchart TD
    A["WorkerPool CR"]
    B["WorkerPoolReconciler"]
    C["构建 Deployment"]
    D["配置 Worker Container"]
    E["设置 SecurityContext"]
    F["设置 HostPath 和证书"]
    G["应用 WorkerPool Template"]
    H["应用 SandboxClass 配置"]
    I["Server-Side Apply"]
    J["Deployment"]
    K["ReplicaSet"]
    L["Worker Pods"]

    A --> B --> C --> D --> E
    E --> F --> G --> H --> I
    I --> J --> K --> L
```

Controller 使用 Kubernetes ApplyConfiguration 构建资源。

源码中的关键调用关系包括：

```go
containerAC := corev1ac.Container().
    WithName("worker").
    WithImage(wp.Spec.WorkerImage).
    WithArgs(args...).
    WithSecurityContext(
        workerSecurityContext(
            wp.Spec.DefaultSandboxClass(),
        ),
    )
```

然后对 Pod 进行配置：

```go
applyWorkerPoolPodTemplate(
    podSpecAC,
    containerAC,
    wp.Spec.Template,
)

applySandboxClassToleration(
    podSpecAC,
    wp.Spec.DefaultSandboxClass(),
)

maybeApplyMicroVMPodShape(
    podSpecAC,
    containerAC,
    wp.Spec.DefaultSandboxClass(),
)
```

这里可以明显看出三类配置：

- 用户可以通过 WorkerPool Template 设置的配置。
- Controller 固定生成的安全配置。
- 根据 SandboxClass 动态生成的配置。

**Worker 的 SecurityContext 由 Controller 固定生成，当前 WorkerPool Template 没有开放任意 SecurityContext 配置。**

---

## 三、Worker Pod 对应的 Deployment YAML

根据 `workerpool_apply.go`，我们可以反向还原生成的 Deployment。

以下是接近当前源码的等价 YAML，保留了核心配置。为了方便理解，省略了部分动态生成的身份参数、监控环境变量、证书选择器和 OwnerReference UID。它用于阅读和评审，不能作为完整安装清单直接 apply。

### 3.1 gVisor Worker Deployment

```yaml
apiVersion: apps/v1
kind: Deployment

metadata:
  name: gvisor-worker-pool
  namespace: agent-runtime

  labels:
    ate.dev/worker-pool: gvisor-worker-pool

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
            - --atunnel-egress-listen-address=0.0.0.0:15001
            - --atunnel-credential-bundle=/run/podidentity.podcert.ate.dev/credential-bundle.pem
            - --atunnel-trust-bundle=/run/podidentity.podcert.ate.dev/trust-bundle.pem
            - --atunnel-egress-trust-bundle=/run/servicedns.podcert.ate.dev/trust-bundle.pem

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

            - name: connect
              containerPort: 8443

            - name: readyz
              containerPort: 8080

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

源码位置：

- [Worker Container 与 Volume 构建](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go#L134-L295)
- [Worker SecurityContext](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go#L402-L501)
- [Worker Template 配置](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go#L615-L650)

### 3.2 哪些配置是特别重要的

| 配置                          | 当前源码行为               |
| ----------------------------- | -------------------------- |
| `privileged`                  | false                      |
| `runAsUser`                   | 0                          |
| `runAsGroup`                  | 0                          |
| `allowPrivilegeEscalation`    | 显式设置 false             |
| Capabilities                  | Drop ALL，添加 10 项       |
| Seccomp                       | Unconfined                 |
| AppArmor                      | Unconfined                 |
| hostPID                       | 未启用                     |
| hostNetwork                   | 未启用                     |
| hostIPC                       | 未启用                     |
| RuntimeClass                  | 未指定                     |
| ServiceAccount Token          | 不自动挂载                 |
| Docker Socket                 | 不挂载                     |
| containerd Socket             | 不挂载                     |
| `/var/lib/ate`                | HostPath 共享              |
| `/dev/kvm`                    | gVisor Worker 不需要这一项 |
| terminationGracePeriodSeconds | 3600 秒                    |

这几个配置组合起来，基本就能看出 Worker 的底层设计。

---

## 四、为什么 Worker 不需要 privileged

### 4.1 privileged 到底做了什么

正常情况下，一个普通的 Linux 容器即使是 root 用户，也不代表拥有宿主机 root 的完整权限。

Linux 会通过多种机制限制能力。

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

使用：

```yaml
securityContext:
  privileged: true
```

通常会大幅放开：

- Linux Capabilities。
- 设备访问限制。
- Seccomp 限制。
- AppArmor 等安全配置。
- 部分文件系统访问限制。

但 Agent Substrate 只需要执行特定的运行时操作，因此选择显式授予相应能力。

### 4.2 gVisor Worker 需要的 10 个 Capabilities

源码直接定义了：

```go
var workerGvisorCapabilities = []corev1.Capability{
    "NET_ADMIN",
    "SYS_ADMIN",
    "SETUID",
    "SETGID",
    "DAC_OVERRIDE",
    "FOWNER",
    "CHOWN",
    "NET_RAW",
    "SETFCAP",
    "IPC_LOCK",
}
```

下面分别分析。

| Capability   | 主要用途                   | 对应底层操作                |
| ------------ | -------------------------- | --------------------------- |
| SYS_ADMIN    | 文件系统和运行环境管理     | mount、pivot_root、remount  |
| NET_ADMIN    | 构建 Actor 网络            | veth、路由、网络接口        |
| NET_RAW      | 创建原始网络 Socket        | raw socket                  |
| SETUID       | 设置用户身份               | UID 映射、进程身份切换      |
| SETGID       | 设置用户组身份             | GID 映射                    |
| SETFCAP      | 创建 gofer 所需的 UID 映射 | uid_map、文件能力           |
| DAC_OVERRIDE | 绕过普通文件访问权限检查   | RootFS 准备                 |
| FOWNER       | 管理文件属性               | chmod 等                    |
| CHOWN        | 修改文件所有者             | chown                       |
| IPC_LOCK     | 支持 runsc 的 pin ring     | 锁定内存、io_uring 相关资源 |

参考：[Worker Security 官方说明](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/reference/api-guide.md#worker-security)

### 4.3 为什么需要 SYS_ADMIN

我认为这是最值得关注的一项。

因为 `ateworker-gvisor` 内部需要再次构建 Sandbox 的运行环境。

例如：

```mermaid
flowchart TD
    A["ateworker"]
    B["准备 OCI Bundle"]
    C["准备 RootFS"]
    D["构建 Mount Namespace"]
    E["挂载文件系统"]
    F["执行 pivot_root"]
    G["启动 runsc Sandbox"]

    A --> B --> C --> D --> E --> F --> G
```

这些行为涉及：

```c
mount(...)
umount2(...)
pivot_root(...)
unshare(...)
```

其中多种操作需要相应 User Namespace 中的 `CAP_SYS_ADMIN`。

更重要的是，Worker 还需要配置自己的 Cgroup 层级，后面会详细分析。

所以虽然：

```yaml
privileged: false
```

但：

```yaml
capabilities:
  add:
    - SYS_ADMIN
```

依然代表这个容器拥有较高权限。

**生产环境中应该将 Worker 视为可信的基础设施组件，严格限制谁能够修改 Worker 镜像、WorkerPool 和相关 Deployment。**

### 4.4 为什么需要 SETFCAP

这个细节非常值得学习。

`runsc` 启动 Gofer 时需要创建 User Namespace，并进行 UID/GID 映射。

在 Linux 5.12 之后，如果需要建立涉及父 User Namespace UID 0 的特定映射，就需要满足 `CAP_SETFCAP` 相关权限条件。

源码注释中甚至给出了缺少这个 Capability 时可能遇到的错误。

```text
cannot create gofer process:
fork/exec /proc/self/exe:
operation not permitted
```

所以添加 `SETFCAP` 与 runsc 创建 Gofer 子进程的机制直接相关。

### 4.5 为什么不需要 SYS_PTRACE 和 SYS_CHROOT

这点同样很有意思。

我们知道 gVisor 的 systrap、Gofer 等机制可能需要一些额外的内核能力。

但当前 Worker 的 Capability 列表中没有：

```text
SYS_PTRACE
SYS_CHROOT
SETPCAP
MKNOD
```

原因是当前 runsc 配置下，部分权限可以在内部新创建的 User Namespace 中获得。

```mermaid
flowchart TB
    subgraph Outer["Worker User Namespace"]
        W["ateworker"]
        C1["SYS_ADMIN"]
        C2["NET_ADMIN"]
        C3["SETUID / SETGID"]
    end

    subgraph Inner["runsc 创建的 User Namespace"]
        G["Gofer"]
        S["Sentry / systrap"]
        C4["SYS_CHROOT"]
        C5["SYS_PTRACE"]

        G --> C4
        S --> C5
    end

    W --> G
    W --> S
```

Linux Capability 是受到 User Namespace 作用域约束的。

内部 User Namespace 的 root 可以获得该 Namespace 中的能力，但这些能力并不自动赋予它对父 User Namespace 所管理资源的相同权限。

项目利用了这一点来减少外层 Worker 的权限。

源码也明确说明，这与当前 runsc 的 DirectFS 和网络模式配置有关。修改这些运行时参数后，原来的 Capability 集合不一定仍然适用。

---

## 五、为什么 Seccomp 和 AppArmor 要设置为 Unconfined

注意 Worker 的以下配置：

```yaml
securityContext:
  privileged: false

  seccompProfile:
    type: Unconfined

  appArmorProfile:
    type: Unconfined
```

这三个字段是不同维度的安全控制。

### 5.1 有了 SYS_ADMIN 为什么还可能执行失败

假设一个进程执行：

```c
pivot_root(...)
```

即使拥有 `CAP_SYS_ADMIN`，仍然可能被 Seccomp 或者 LSM 拒绝。

```mermaid
flowchart TD
    A["进程发起 pivot_root"]
    B{"Seccomp 是否允许"}
    C["EPERM"]
    D{"Namespace 与 Capability 是否满足"}
    E{"AppArmor 等策略是否允许"}
    F["执行内核操作"]

    A --> B
    B -->|否| C
    B -->|是| D
    D -->|否| C
    D -->|是| E
    E -->|否| C
    E -->|是| F
```

这是概念上的权限判断关系，实际内核检查顺序取决于具体系统调用。

Agent Substrate 当前的 Worker SecurityContext 源码明确指出：

- runsc 的 Sandbox 子进程需要执行 `pivot_root`。
- 部分集群默认的 Seccomp Profile 会拒绝相关调用。
- 部分节点默认的 AppArmor Profile 会拒绝 mount。
- 因此 Worker 显式设置两个 Unconfined。

这也是项目当前仍有进一步安全加固空间的地方。

### 5.2 allowPrivilegeEscalation 的特殊问题

上游同时设置了：

```yaml
allowPrivilegeEscalation: false
```

以及：

```yaml
capabilities:
  add:
    - SYS_ADMIN
```

这里存在一个需要在实际集群验证的兼容性问题。

Kubernetes 官方 [Security Context 文档](https://kubernetes.io/docs/tasks/configure-pod-container/security-context/)对 `allowPrivilegeEscalation: false` 与 `CAP_SYS_ADMIN` 的组合有明确限制说明。

因此，上述 YAML 反映的是 Substrate Controller 的生成逻辑，不能据此保证任意版本的 Kubernetes、CRI Runtime 和准入策略都会接受相同配置或产生完全相同的 `no_new_privs` 行为。

实际部署时建议检查：

```bash
kubectl get pod <worker-pod> -o yaml
```

并在有相应诊断工具的容器环境中查看：

```bash
cat /proc/1/status | grep -E \
  'CapEff|CapBnd|NoNewPrivs|Seccomp'
```

重点关注：

```text
CapEff
CapBnd
NoNewPrivs
Seccomp
```

---

## 六、atelet 是如何部署的

接下来分析节点上的另一个核心组件。

上游已经提供了完整的真实 YAML。

**[manifests/ate-install/atelet.yaml](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/manifests/ate-install/atelet.yaml)**

另外还有 Helm Chart：

[charts/substrate/templates/atelet.yaml](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/charts/substrate/templates/atelet.yaml)

与 Worker 不同，atelet 是一个 DaemonSet。

### 6.1 atelet 的部署架构

```mermaid
flowchart TB
    API["ate-api-server"]

    subgraph Node1["Node 1"]
        L1["atelet"]
        P1["Object Store Plugin"]
        W11["Worker Pod 1"]
        W12["Worker Pod 2"]

        L1 --> P1
        L1 --> W11
        L1 --> W12
    end

    subgraph Node2["Node 2"]
        L2["atelet"]
        P2["Object Store Plugin"]
        W21["Worker Pod 3"]
        W22["Worker Pod 4"]

        L2 --> P2
        L2 --> W21
        L2 --> W22
    end

    API --> L1
    API --> L2

    P1 --> S[("S3 / GCS")]
    P2 --> S
```

一个节点上的 atelet 管理本节点的多个 Worker Pod。

### 6.2 atelet DaemonSet YAML

下面根据官方基础清单提取主要配置，省略部分证书投影、镜像凭证插件、监控和 RBAC 细节。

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

            - name: asset-staging
              mountPath: /var/lib/objectstore-plugin/asset-staging

      containers:
        - name: atelet

          image: registry.example.com/substrate/atelet:v1

          args:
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

          ports:
            - name: grpc
              containerPort: 21998

            - name: prometheus
              containerPort: 9090

            - name: health
              containerPort: 9091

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

            - name: kubelet-plugins
              mountPath: /var/lib/kubelet/plugins

            - name: device-plugins
              mountPath: /var/lib/kubelet/device-plugins

            - name: host-dev
              mountPath: /host/dev
              readOnly: true

            - name: kube-api-access
              mountPath: /var/run/secrets/kubernetes.io/serviceaccount
              readOnly: true

            # 省略证书及镜像凭证插件挂载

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

        - name: kube-api-access
          projected:
            sources:
              - serviceAccountToken:
                  path: token
                  expirationSeconds: 3600
              - configMap:
                  name: kube-root-ca.crt
                  items:
                    - key: ca.crt
                      path: ca.crt

        # 省略 podidentity、servicedns-ca 等 Volume
```

同样，这是一份便于分析的裁剪版 YAML。完整部署需要使用上游安装清单或 Helm Chart，尤其需要补齐 TLS、Credential Provider、配置文件和 RBAC。

`ko://go.ate.dev/...` 是上游源码安装清单中的镜像构建引用，最终部署时需要解析为实际 OCI 镜像。

---

## 七、为什么 atelet 的权限反而比 Worker 更小

这个设计很有意思。

atelet 是节点级管理组件，直觉上似乎应该比一个 Worker 拥有更高的权限。

但从 Capabilities 上来看：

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

原因在于两者的实际职责不同。

### 7.1 atelet 负责准备环境

主要包括：

- 准备 Actor 目录。
- 准备 OCI 镜像数据。
- 管理 Snapshot 文件。
- 管理 Runtime Asset。
- 管理本地缓存。
- 调用 CSI Plugin。
- 注册 Device Plugin。
- 协调 Worker。
- 管理存储上传下载。

### 7.2 Worker 负责真正执行高权限操作

主要包括：

- 创建 Sandbox。
- 构建挂载环境。
- 创建 Actor 网络。
- 调用 runsc。
- 创建和管理嵌套 Cgroup。
- Checkpoint。
- Restore。

```mermaid
flowchart TB
    API["Control Plane"]

    subgraph Prepare["环境准备"]
        Let["atelet"]
        Image["OCI Image"]
        Snapshot["Snapshot"]
        Asset["Runtime Assets"]
        Volume["Volume"]

        Let --> Image
        Let --> Snapshot
        Let --> Asset
        Let --> Volume
    end

    subgraph Execute["运行环境构建"]
        Worker["ateworker"]
        Mount["Mount"]
        Network["Network Namespace"]
        CG["Cgroup"]
        Runtime["runsc"]

        Worker --> Mount
        Worker --> Network
        Worker --> CG
        Worker --> Runtime
    end

    API --> Let
    Let -->|gRPC over UDS| Worker
```

不过从整体安全权限来看，atelet 挂载了多个敏感宿主机目录，并且持有 Kubernetes API 访问权限，因此不能仅凭 Capability 数量判断它的整体风险。

它依然属于高信任等级的节点基础设施。

---

## 八、atelet 和 Worker 到底是如何通信的

这是整个架构中我认为非常值得学习的一个细节。

你会发现 Worker Pod 暴露的端口只有：

```yaml
ports:
  - containerPort: 443
  - containerPort: 8443
  - containerPort: 8080
```

那么 `atelet` 如何调用 Worker 的：

```go
RunWorkload()
CheckpointWorkload()
RestoreWorkload()
```

答案是：

**通过共享 HostPath 上的 Unix Domain Socket 进行 gRPC 通信。**

### 8.1 两个 Pod 共享同一个目录

Worker Pod：

```yaml
volumeMounts:
  - name: ate-base
    mountPath: /var/lib/ate
    mountPropagation: HostToContainer
```

atelet Pod：

```yaml
volumeMounts:
  - name: ate-base
    mountPath: /var/lib/ate
    mountPropagation: HostToContainer
```

两者对应的 HostPath 都是：

```yaml
hostPath:
  path: /var/lib/ate
  type: DirectoryOrCreate
```

于是形成了如下架构。

```mermaid
flowchart TB
    subgraph Node["Linux Node"]
        subgraph LP["atelet Pod"]
            Let["atelet gRPC Client"]
            LM["/var/lib/ate"]
            Let --> LM
        end

        subgraph WP["Worker Pod"]
            Worker["ateworker gRPC Server"]
            WM["/var/lib/ate"]
            Worker --> WM
        end

        subgraph FS["Host Filesystem"]
            Base["/var/lib/ate"]
            Dir["workers / Pod UID"]
            Sock["worker.sock"]

            Base --> Dir --> Sock
        end

        LM --> Base
        WM --> Base
    end
```

### 8.2 Socket 的真实路径

源码：

[internal/nodepath/nodepath.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/nodepath/nodepath.go)

其中定义了：

```go
const BasePath = "/var/lib/ate"
```

Worker 目录：

```go
func WorkersDir() string {
    return filepath.Join(BasePath, "workers")
}
```

每个 Worker Pod 的目录：

```go
func WorkerPath(podUID string) string {
    return filepath.Join(
        WorkersDir(),
        podUID,
    )
}
```

最终生成 Socket：

```go
func WorkerSocketPath(podUID string) string {
    return filepath.Join(
        WorkerPath(podUID),
        "worker.sock",
    )
}
```

所以真实路径为：

```text
/var/lib/ate/workers/<pod-uid>/worker.sock
```

例如：

```text
/var/lib/ate/workers/25ac927e-0212-4e81-a2c7-a050512b013a/worker.sock
```

使用 Pod UID 作为目录的一部分，可以区分不同 Worker Pod 的生命周期。

### 8.3 Worker 如何启动 gRPC Server

源码：

[ateworker-gvisor/main.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L245-L273)

核心逻辑：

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

然后在该 Listener 上提供 gRPC 服务。

对应的通信过程如下。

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

因此这条控制通道不需要额外创建：

- Kubernetes Service。
- NodePort。
- TCP 监听端口。
- 独立的跨节点服务发现。

### 8.4 整个系统中的不同通信通道

| 调用方 | 被调用方 | 通信方式 | 地址 |
| --- | --- | --- | --- |
| Control Plane | atelet | gRPC / mTLS | TCP 21998 |
| atelet | ateworker | gRPC / UDS | `workers/<uid>/worker.sock` |
| atelet | Object Store Plugin | gRPC / UDS | `/run/objectstore-plugin/node.sock` |
| Router | atunnel | mTLS CONNECT | TCP 8443 |
| Router | atunnel | HTTPS 备用路径 | TCP 443 |
| Actor 出网 | atunnel | Egress Listener | TCP 15001 |
| Prometheus | atelet | HTTP | TCP 9090 |
| Kubelet | atelet | HTTP | TCP 9091 |
| Kubelet | Worker | HTTP | TCP 8080 |

源码中还有一个节点级 Socket：

```text
/var/lib/ate/worker-support.sock
```

它用于 Worker 侧 `atunnel` 与 atelet 的相关支持功能，与每个 Worker 独立的 `worker.sock` 是不同的通道。

---

## 九、为什么需要 MountPropagation

前面 YAML 中还有一个非常重要的字段。

```yaml
mountPropagation: HostToContainer
```

要理解这个配置，需要区分不同挂载命名空间（Mount Namespace）中可见的挂载点。

### 9.1 HostPath 共享文件与共享挂载是两个问题

假设两个 Pod 都挂载了：

```text
/var/lib/ate
```

如果 atelet 写入一个文件：

```text
/var/lib/ate/actors/actor-001/config.json
```

Worker 自然可以读取这个文件。

因为它们访问的是同一个底层文件系统。

但如果宿主机稍后在下面创建了一个新的挂载点：

```text
/var/lib/ate/actors/actor-001/volumes/data
```

Worker 是否可以看到这个新的 mount？

这就取决于 Mount Propagation。

### 9.2 三种 Mount Propagation

| Kubernetes 字段 | Linux 典型语义 | 作用                      |
| --------------- | -------------- | ------------------------- |
| None            | rprivate       | 不传播新增挂载            |
| HostToContainer | rslave         | Host 新挂载可以传播到容器 |
| Bidirectional   | rshared        | 双向传播                  |

Substrate 使用的是：

```yaml
mountPropagation: HostToContainer
```

```mermaid
flowchart TB
    subgraph Host["Host Mount Namespace"]
        H1["/var/lib/ate"]
        H2["新增 CSI Volume Mount"]
        H1 --> H2
    end

    subgraph Let["atelet Mount Namespace"]
        L1["/var/lib/ate"]
        L2["Volume 可见"]
        L1 --> L2
    end

    subgraph Worker["Worker Mount Namespace"]
        W1["/var/lib/ate"]
        W2["Volume 可见"]
        W1 --> W2
    end

    H2 -->|HostToContainer| L2
    H2 -->|HostToContainer| W2
```

这允许宿主机侧出现的新 Mount 被相关容器看到，前提是宿主机和容器运行时的挂载传播配置正确。

同时，Worker 自己创建的普通内部 Mount 不会因为这项配置自动反向传播给 Host。

这也帮助我们理解为什么 atelet 不一定需要自己持有 `SYS_ADMIN`。

例如 CSI 的实际挂载操作可以交给具备相应权限的 CSI Node Plugin。

---

## 十、Worker 镜像中是否包含 runsc

这一点可能和你最开始的理解有所不同。

你可能会直觉认为 Worker 镜像是这样的。

```dockerfile
FROM ubuntu:24.04

COPY ateworker-gvisor /usr/bin/ateworker
COPY runsc /usr/bin/runsc

ENTRYPOINT ["/usr/bin/ateworker"]
```

但当前 Substrate 的架构将 Worker 程序和 Sandbox Runtime Asset 分开管理。

### 10.1 Runtime Asset 独立管理

Worker 镜像主要包含：

```text
ateworker-gvisor
相关运行配置
运行所需依赖
```

而 `runsc` 等 Sandbox Runtime 二进制由 `SandboxConfig` 管理，通过 atelet 下载和准备。

```mermaid
flowchart TB
    Config["SandboxConfig CRD"]
    Pool["WorkerPool CRD"]

    Pool --> Config

    Config --> Let["atelet"]

    Let --> Plugin["AssetProvider"]
    Plugin --> Remote["Runtime Asset Storage"]

    Remote --> Cache["Node Asset Cache"]
    Cache --> Verify["SHA256 校验"]
    Verify --> Link["Hard Link"]

    Link --> WorkerDir["Worker Runtime Directory"]
    Link --> ActorDir["Actor Runtime Directory"]

    Worker["ateworker-gvisor"]
    Worker --> WorkerDir
    Worker --> ActorDir

    ActorDir --> Runsc["runsc"]
```

官方文档：

[Sandbox Asset Cache](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/concepts/sandbox-asset-cache.md)

关键源码：

- [atelet/sandbox_assets.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/sandbox_assets.go)
- [atelet/worker_sandbox_syncer.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/worker_sandbox_syncer.go)

### 10.2 每个 Worker 有独立的 Runtime 配置文件

在 `nodepath.go` 中定义了：

```go
const SandboxRuntimesFileName = "sandbox-runtimes.json"
```

对应：

```text
/var/lib/ate/workers/<pod-uid>/sandbox-runtimes.json
```

atelet 负责维护这个文件，向 Worker 描述它所属的 WorkerPool 可以使用哪些 Runtime。

这样就能够支持不同版本的 Sandbox Runtime。

例如以下逻辑关系：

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

主要原因是 Checkpoint/Restore 对运行时版本存在依赖。

假设：

```text
Actor A 使用 runsc v1 生成 Memory Snapshot
```

之后更新 Worker Image：

```text
ateworker v1 -> ateworker v2
```

如果 runsc 与 Worker Image 强绑定，那么升级 Worker 就可能导致之前的 Snapshot 无法正常恢复。

将两者解耦后：

- Worker 可以独立升级。
- Runtime 可以独立升级。
- 不同 Actor 可以引用不同兼容版本。
- 节点上相同二进制可以通过 Hard Link 复用。
- 可以对下载的 Runtime Asset 执行内容哈希验证。
- 可以独立管理缓存和回收。

**这个设计对于需要长期保存 Snapshot 的 Sandbox 平台特别重要。**

---

## 十一、Actor 的业务镜像如何进入 Worker

现在再进一步思考。

Worker Pod 的镜像是：

```text
ateworker-gvisor
```

那么如果 Actor 使用：

```text
python:3.12
```

或者：

```text
swebench/sweb.eval.x86_64.django_1776_django-11099
```

这些镜像由谁拉取？

这其实是另外一套镜像管理链路。

### 11.1 Kubernetes 镜像和 Actor 镜像

```mermaid
flowchart TB
    Registry["OCI Registry"]

    subgraph K8S["Kubernetes Image Management"]
        Kubelet["Kubelet"]
        CRI["containerd CRI"]
        WorkerImage["ateworker-gvisor Image"]
        Pod["Worker Pod"]

        Kubelet --> CRI
        CRI --> WorkerImage --> Pod
    end

    subgraph Substrate["Substrate Image Management"]
        Let["atelet"]
        Cache["Image Cache"]
        Root["OCI RootFS"]
        Bundle["OCI Bundle"]
        Runsc["runsc"]

        Let --> Cache --> Root --> Bundle
        Bundle --> Runsc
    end

    Registry --> CRI
    Registry --> Cache

    Pod --> Runsc
```

项目中有专门的镜像缓存实现：

[internal/imagecache](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache)

建议重点阅读：

- [imagecache.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache/imagecache.go)
- [unpack.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache/unpack.go)
- [bundle_linux.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache/bundle_linux.go)
- [atelet/oci.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/oci.go)

### 11.2 为什么不直接使用 containerd.sock

从前面的 Worker 和 atelet YAML 可以看到，它们没有通过以下挂载获取 containerd 的管理权限。

```yaml
hostPath:
  path: /run/containerd/containerd.sock
```

它们也没有挂载 Docker Socket。

这意味着 Substrate 可以在自己的运行时体系中准备 OCI 镜像和 Actor Bundle。

逻辑上包括：

1. 解析 ActorTemplate 中定义的 OCI Image。
2. 获取 Registry 凭证。
3. 获取 Manifest 和相关 Layer。
4. 下载与缓存镜像数据。
5. 准备 RootFS。
6. 生成运行时所需配置。
7. 由 Worker 构建实际 Sandbox。

这与我们之前讨论的 containerd：

```text
Resolver
Fetcher
Content Store
Snapshotter
OCI Runtime
```

具有类似的问题域，但具体实现并不要求直接通过宿主机 containerd CRI 完成 Actor 创建。

### 11.3 为什么 atelet 挂载镜像凭证插件

官方 DaemonSet 中还有两个容易被忽略的配置。

```yaml
args:
  - --image-credential-provider-config=/run/image-credential-provider/config.yaml
  - --image-credential-provider-bin-dir=/run/image-credential-provider/bin
```

以及：

```yaml
volumeMounts:
  - name: image-credential-provider-bin
    mountPath: /run/image-credential-provider/bin
    readOnly: true

  - name: image-credential-provider-config
    mountPath: /run/image-credential-provider/config.yaml
    readOnly: true
```

原因就在于 atelet 需要独立处理 Actor 镜像的拉取认证。

这对于部署到阿里云 ACK 非常重要。

如果业务镜像存放在 ACR，需要单独验证：

- atelet 如何获得 ACR 的访问凭证。
- 镜像凭证插件是否支持当前环境。
- Worker 镜像的 imagePullSecrets 是否也适用于 Actor 镜像拉取。
- 镜像拉取和缓存异常如何向控制面反馈。

不能因为 Kubernetes 可以正常拉取 Worker Image，就假设 Actor Image 一定也可以正常拉取。

---

## 十二、最值得深入研究的部分：嵌套 Cgroup

这是我在源码中发现的一个非常重要的实现细节。

之前我们说过一个 Worker Pod 可以同时承载多个 Actor。

那么问题来了。

假设：

```yaml
resources:
  limits:
    cpu: '8'
    memory: 16Gi
```

Worker Pod 有 8 CPU 和 16 GiB 内存。

我们希望在 Worker 内部运行：

| Actor   | CPU | Memory |
| ------- | --: | -----: |
| Actor A |   2 |  4 GiB |
| Actor B |   1 |  2 GiB |
| Actor C |   2 |  4 GiB |

如何保证每个 Actor 的资源使用不会失控？

又如何对每个 Actor 分别进行资源统计？

答案是嵌套 Cgroup。

### 12.1 Worker 启动时主动配置 Cgroup

源码：

[internal/ateworker/cgroup/cgroup.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/cgroup/cgroup.go)

Worker 启动过程中会调用：

```go
if err := cgroup.Delegate(ctx); err != nil {
    return fmt.Errorf(
        "while setting up cgroup delegation: %w",
        err,
    )
}
```

这个调用发生在 Worker 建立 Unix Socket 之前。

也就是说，如果 Cgroup 初始化失败，Worker 甚至无法正常提供服务。

### 12.2 初始 Cgroup 结构

Kubernetes 启动 Worker Container 后，概念上的 Cgroup 层级可能如下。

```mermaid
flowchart TB
    Root["Host Cgroup Root"]
    K["kubepods.slice"]
    Q["kubepods-burstable.slice"]
    P["Worker Pod Cgroup"]
    C["Worker Container Cgroup"]
    W["ateworker Process"]

    Root --> K --> Q --> P --> C --> W
```

具体路径取决于：

- systemd 或 cgroupfs driver。
- containerd 配置。
- Pod QoS。
- CRI Runtime。

Worker 从自己的 Cgroup Namespace 中看到的根是：

```text
/sys/fs/cgroup
```

### 12.3 为什么需要创建 worker 子 Cgroup

Cgroup v2 中有一个重要限制：

**No Internal Process Constraint。**

对于非根的 domain Cgroup，如果要将 CPU、Memory 等资源控制器委托给子 Cgroup，通常不能同时在父 Cgroup 中直接保留业务进程。

不合理的层级如下：

```mermaid
flowchart TB
    P["Worker Cgroup"]

    P --> W["ateworker Process"]
    P --> A["Actor A Cgroup"]
    P --> B["Actor B Cgroup"]
```

因此 Substrate 会先创建一个独立的 worker leaf。

```mermaid
flowchart TB
    P["Worker Cgroup Root"]

    P --> W["worker"]
    P --> A["Actor A Cgroup"]
    P --> B["Actor B Cgroup"]
    P --> C["Actor C Cgroup"]

    W --> WP["ateworker Process"]
    A --> AP["runsc / Actor A"]
    B --> BP["runsc / Actor B"]
    C --> CP["runsc / Actor C"]
```

于是：

- 父 Cgroup 负责整体资源限制和控制器委托。
- worker 子 Cgroup 容纳管理进程。
- 每个 Actor 可在其下建立自己的资源层级。

图中 Actor Cgroup 是逻辑简化，实际运行时还可能进一步创建 Sandbox 和 Container 级别的叶节点。

### 12.4 为什么普通容器可以修改 Cgroup 文件系统

你可能在 Docker 中做过下面的实验。

```bash
mkdir /sys/fs/cgroup/test
```

通常会遇到：

```text
Read-only file system
```

因为普通容器中的 `/sys/fs/cgroup` 经常以只读方式挂载。

Agent Substrate 对此做了专门处理。

源码中首先尝试创建：

```go
leaf := root + "/worker"
err := os.Mkdir(leaf, 0755)
```

如果失败，则尝试执行：

```go
unix.Mount(
    "none",
    root,
    "",
    unix.MS_BIND|unix.MS_REMOUNT,
    "",
)
```

也就是尝试将当前 Cgroup 作用域的 bind mount 重新挂载为可写。

这也是前面需要以下配置的重要原因之一：

```yaml
capabilities:
  add:
    - SYS_ADMIN

appArmorProfile:
  type: Unconfined
```

该机制依赖当前 Worker 的 Namespace 和挂载条件，不能假设任意 Kubernetes 容器都可以完成相同操作。

### 12.5 Cgroup 初始化完整流程

```mermaid
flowchart TD
    A["ateworker 启动"]
    B["读取 /proc/self/cgroup"]
    C{"Private Cgroup Namespace?"}

    D["返回错误并退出"]
    E["创建 worker 子目录"]
    F{"是否成功?"}
    G["Bind Remount 为可写"]
    H["再次创建 worker 目录"]
    I["移动 Worker 进程"]
    J["读取 cgroup.controllers"]
    K["配置 cgroup.subtree_control"]
    L["允许创建 Actor Cgroup"]

    A --> B --> C
    C -->|否| D
    C -->|是| E --> F
    F -->|否| G --> H --> I
    F -->|是| I
    I --> J --> K --> L
```

### 12.6 为什么直接改为 privileged 反而可能错误

源码会检查：

```text
/proc/self/cgroup
```

期望当前进程位于独立 Cgroup Namespace 的根，例如：

```text
0::/
```

如果检测到当前进程不是位于该 Namespace 的根，就会返回错误。

原因是 Worker 不应该直接在宿主机全局 Cgroup Root 上执行上述操作。

某些 CRI Runtime 在开启特权容器后，可能给予容器宿主机的 Cgroup Namespace，从而破坏这个假设。

所以面对 Worker 启动失败时，不建议直接将：

```yaml
privileged: false
```

改成：

```yaml
privileged: true
```

应该先检查：

- Cgroup v2 是否正常启用。
- 是否具有独立 Cgroup Namespace。
- `/sys/fs/cgroup` 的挂载方式。
- `CAP_SYS_ADMIN` 是否实际生效。
- AppArmor 和 Seccomp 是否限制 remount。

---

## 十三、Worker 如何知道自己还有多少可用资源

这里还有一个非常实用的 Kubernetes 设计。

前面的 YAML 中有：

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

以及：

```yaml
volumeMounts:
  - name: worker-capacity
    mountPath: /run/worker-capacity
    readOnly: true
```

这就是 Kubernetes Downward API 的一种使用方式。

源码：

[internal/workercapacity/workercapacity.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/workercapacity/workercapacity.go)

### 13.1 一个具体例子

假设 Worker 设置：

```yaml
limits:
  cpu: '8'
  memory: 16Gi
```

那么对应的资源文件为：

```text
/run/worker-capacity/cpu_millicores
```

内容：

```text
8000
```

另一个文件：

```text
/run/worker-capacity/memory_bytes
```

内容：

```text
17179869184
```

Worker 可以直接读取这些文件获得自己的资源容量。

不需要自己调用 Kubernetes API 查询 Pod Spec。

### 13.2 两级资源管理

```mermaid
flowchart TB
    K["Kubernetes Scheduler"]

    P["Worker Pod / 8 CPU / 16 GiB"]

    D["Downward API"]
    W["ateworker"]
    S["Substrate Scheduler"]

    A["Actor A / 2 CPU / 4 GiB"]
    B["Actor B / 1 CPU / 2 GiB"]
    C["Actor C / 2 CPU / 4 GiB"]

    K --> P
    P --> D --> W
    W -->|Report Capacity| S
    S --> A
    S --> B
    S --> C

    A --> P
    B --> P
    C --> P
```

假设忽略运行时开销：

| 资源   | 总容量 | 已分配 |  剩余 |
| ------ | -----: | -----: | ----: |
| CPU    |      8 |      5 |     3 |
| Memory | 16 GiB | 10 GiB | 6 GiB |

实际实现还需要扣除：

- Worker 自身预留内存。
- Sandbox Runtime 开销。
- MicroVM 的 VMM 等额外资源。
- Actor 数量上限。

当前 API 文档中，`ateworker` 的 `--max-actors` 默认值为 1000。这是数量上限，不代表一个 Worker 实际能够同时运行 1000 个真实 Coding Agent。

### 13.3 一个生产环境容易忽略的问题

官方 API Guide 明确说明，如果 Worker 没有声明某个维度的 CPU 或内存限制，它可能报告该维度容量为零，而调度器会将缺失的容量约束视为不限制。

所以生产中建议明确配置：

```yaml
resources:
  requests:
    cpu: '8'
    memory: 16Gi
  limits:
    cpu: '8'
    memory: 16Gi
```

使用 requests 与 limits 相同的配置是一个可以评估的生产选项，尤其适用于希望获得更稳定资源保障的执行池。

但这不是 Substrate 的硬性要求，是否采用还需要结合 CPU 超卖策略、QoS 和实际工作负载。

---

## 十四、为什么 atelet 需要挂载 kubelet 的目录

再看一下 atelet 的三个 HostPath。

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

这三个目录的用途完全不同。

### 14.1 `/var/lib/kubelet/plugins`

用于访问 CSI Driver 的 Unix Domain Socket。

```mermaid
flowchart TB
    Actor["Actor Volume Request"]
    API["ate-api-server"]
    Let["atelet"]

    Socket["CSI Driver Socket"]
    CSI["CSI Node Plugin"]
    Storage["Remote Storage"]

    Actor --> API --> Let
    Let -->|CSI RPC| Socket
    Socket --> CSI
    CSI --> Storage
```

这使得 Substrate 能够在 Actor 生命周期中协调外部 Volume 的挂载。

官方文档：

[CSI Deployment](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/guides/csi-deployment.md)

### 14.2 `/var/lib/kubelet/device-plugins`

用于向 kubelet 注册 Device Plugin。

特别是 MicroVM 场景。

源码：

- [cmd/atelet/deviceplugin.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/deviceplugin.go)
- [internal/deviceplugin/deviceplugin.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/deviceplugin/deviceplugin.go)

这个设计非常有价值，因为它解决了另一个问题。

**MicroVM Worker 如何在非特权容器中访问 `/dev/kvm`？**

### 14.3 `/host/dev`

atelet 将宿主机 `/dev` 只读挂载到：

```text
/host/dev
```

它可以检查节点是否具备对应设备，例如 KVM 设备。

随后通过 Device Plugin 将设备能力报告给 kubelet。

---

## 十五、MicroVM Worker 是否需要 privileged

答案同样是当前实现不需要。

但是它和 gVisor Worker 的 Pod 配置有一些区别。

### 15.1 为什么不能只挂载 /dev/kvm

一种常见做法是：

```yaml
volumes:
  - name: kvm
    hostPath:
      path: /dev/kvm
      type: CharDevice
```

然后：

```yaml
volumeMounts:
  - name: kvm
    mountPath: /dev/kvm
```

文件虽然可以出现在容器内部，但是不代表进程一定具有访问这个设备的权限。

原因在于容器运行时还会通过设备访问控制限制字符设备。

所以可能出现：

```text
open /dev/kvm: operation not permitted
```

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

    S->>K: 分配 MicroVM Worker Pod
    K->>A: Allocate Device
    A-->>K: 返回设备配置

    K->>C: Create Container + Devices
    C->>W: 注入 /dev/kvm
    W->>W: Cloud Hypervisor 启动 VM
```

通过 Device Plugin：

- Kubernetes 能够感知哪些节点具备 KVM。
- Scheduler 可以根据扩展资源进行调度。
- kubelet 可以向 CRI 提供设备分配信息。
- Runtime 可以配置对应设备访问权限。
- Worker 无须因此获得全部宿主机设备权限。

而 `/dev/net/tun` 则通过字符设备 HostPath 挂载，结合 `NET_ADMIN` 创建 TAP。

源码：

[maybeApplyMicroVMPodShape](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atecontroller/internal/controllers/workerpool_apply.go#L503-L565)

### 15.3 两种 Worker 对比

| 配置           | gVisor Worker       | MicroVM Worker     |
| -------------- | ------------------- | ------------------ |
| privileged     | false               | false              |
| UID            | 0                   | 0                  |
| SYS_ADMIN      | ✓                   | ✓                  |
| NET_ADMIN      | ✓                   | ✓                  |
| NET_RAW        | ✓                   | —                  |
| IPC_LOCK       | ✓                   | —                  |
| SETPCAP        | —                   | ✓                  |
| FSETID         | —                   | ✓                  |
| `/dev/kvm`     | 默认不需要          | Device Plugin 分配 |
| `/dev/net/tun` | 默认不需要额外挂载  | HostPath           |
| Seccomp        | Unconfined          | Unconfined         |
| AppArmor       | Unconfined          | Unconfined         |
| Runtime        | runsc               | Cloud Hypervisor   |
| 文件系统       | gVisor 文件系统机制 | virtio-fs          |

---

## 十六、为什么 Object Store Plugin 使用 InitContainer

这是 Kubernetes Native Sidecar 的一个实际应用案例。

你可能注意到：

```yaml
initContainers:
  - name: objectstore-plugin
    restartPolicy: Always
```

传统的 InitContainer 在执行完成后结束。

但当 InitContainer 配置：

```yaml
restartPolicy: Always
```

就成为 Kubernetes Native Sidecar。

### 16.1 为什么采用这种方式

atelet 启动时需要 Object Store Plugin 提供：

- Snapshot 下载。
- Snapshot 上传。
- Runtime Asset 下载。

atelet 退出时，也可能正在上传 Snapshot。

因此希望保证启动和关闭顺序。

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

这是 Native Sidecar 非常适合的使用场景。

### 16.2 为什么不用普通 Sidecar

普通多个 Container 在 Pod 生命周期中，无法天然提供这里需要的严格依赖顺序。

Native Sidecar 配合 Startup Probe 可以实现：

- Plugin 先启动。
- Plugin Ready 后再启动 atelet。
- atelet 先退出。
- Plugin 最后退出。

同时：

```yaml
terminationGracePeriodSeconds: 330
```

配合：

```yaml
--drain-timeout=5m
```

为大体积 Snapshot 的传输和清理预留时间。

---

## 十七、为什么 Worker 的 terminationGracePeriodSeconds 是 3600

这个配置非常值得注意。

在 Controller 源码中：

```go
const workerTerminationGracePeriodSeconds int64 = 3600
```

也就是说 Worker Pod 允许最长约一个小时的优雅终止时间。

同时：

```yaml
strategy:
  rollingUpdate:
    maxSurge: 0
    maxUnavailable: 10%
```

以及：

```yaml
progressDeadlineSeconds: 4800
```

为什么需要这样的配置？

因为一个 Worker 下可能存在大量有状态 Actor。

```mermaid
flowchart TB
    W["Worker Pod"]

    W --> A["Actor A / Running"]
    W --> B["Actor B / Running"]
    W --> C["Actor C / Running"]
    W --> D["Actor D / Running"]

    A --> S1["Checkpoint A"]
    B --> S2["Checkpoint B"]
    C --> S3["Checkpoint C"]
    D --> S4["Checkpoint D"]

    S1 --> Storage[("Snapshot Storage")]
    S2 --> Storage
    S3 --> Storage
    S4 --> Storage
```

如果直接使用普通 Deployment 的 30 秒终止时间，可能不足以完成工作负载的退出、状态保存和清理。

生产运维中需要重点关注：

- Worker 进入 Draining 的时机。
- 是否停止接收新的 Actor。
- 现有 Actor 是否完成退出或挂起。
- Snapshot 是否已经持久化。
- 节点是否即将被强制回收。
- Kubelet 是否会提前结束 Pod。

需要强调，较长的 `terminationGracePeriodSeconds` 只提供时间预算，并不独立保证所有 Actor 一定完成同步持久化。

尤其是 Spot 实例回收、宿主机宕机、节点强制重启等情况。

---

## 十八、Worker 和 atelet 在生产中的安全边界

### 18.1 Worker 共享 HostPath 带来的问题

当前 Worker 挂载的是：

```yaml
hostPath:
  path: /var/lib/ate
```

而不是仅仅挂载：

```text
/var/lib/ate/workers/<自己的UID>
```

意味着从外层 Worker 的文件系统视角，节点上的多个 Worker 共享同一个基础目录。

```mermaid
flowchart TB
    subgraph Node["Node"]
        W1["Worker Pod A"]
        W2["Worker Pod B"]
        L["atelet"]

        Base["/var/lib/ate"]

        A["actors"]
        S["snapshots"]
        W["workers"]
        R["Runtime Cache"]

        W1 --> Base
        W2 --> Base
        L --> Base

        Base --> A
        Base --> S
        Base --> W
        Base --> R
    end
```

该图展示逻辑分类，具体缓存子目录以安装版本源码为准。

这里要区分两个信任边界：

- Actor 是不可信代码。
- ateworker 是可信运行时组件。

Actor 并不会因为 Worker 挂载了整个 `/var/lib/ate`，就天然可以直接访问该目录。Actor 仍位于 gVisor 或 MicroVM 内部。

但是，如果 Worker 本身出现严重漏洞，或者 Sandbox 隔离被突破，共享 HostPath 会扩大潜在影响范围。

项目自己的威胁模型也明确列出了相关风险。

参考：

- [Security Guide](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/security/security.md)
- [Threat Model](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/docs/security/threat-model.md)

其中值得重点阅读的是 T-21，即 Worker Pod 权限过大可能带来的节点级风险。

### 18.2 为什么 Worker 禁止挂载 Kubernetes Token

```yaml
automountServiceAccountToken: false
```

Worker 几乎不需要直接访问 Kubernetes API。

它通过：

- Downward API。
- PodCertificate。
- Unix Socket。
- atelet。
- Substrate 控制面。

获得执行任务所需的信息和身份。

因此即使 Worker 发生异常，也尽量减少 Kubernetes 凭证泄露带来的额外影响。

### 18.3 为什么 atelet 同样关闭 Automount

atelet 也设置：

```yaml
automountServiceAccountToken: false
```

但是它又显式挂载了：

```yaml
- name: kube-api-access
  mountPath: /var/run/secrets/kubernetes.io/serviceaccount
```

这是为了只将 Kubernetes Token 挂载给 atelet 主容器。

Object Store Plugin 不需要 Kubernetes 管理权限，因此不应该默认获得同样的 Token。

```mermaid
flowchart TB
    subgraph Pod["atelet Pod"]
        Let["atelet"]
        Plugin["Object Store Plugin"]

        Token["Kubernetes Token"]
        Credential["Storage Credentials"]

        Token --> Let
        Credential --> Plugin
    end

    Let --> API["Kubernetes API"]
    Plugin --> S3["S3 / GCS"]
```

体现的是不同组件之间的凭证分离。

---

## 十九、实际生产环境应该如何部署

如果是我在一个 Kubernetes 或者 ACK 集群中部署类似架构，我会优先考虑独立 Worker 节点池。

### 19.1 推荐架构

```mermaid
flowchart TB
    subgraph System["System NodePool"]
        API["ate-api-server"]
        Controller["atecontroller"]
        Router["atenet-router"]
        Egress["atenet-egress"]
    end

    subgraph Gvisor["gVisor NodePool"]
        L1["atelet"]
        W1["gVisor Worker"]
        W2["gVisor Worker"]
        D1[("Local NVMe")]

        L1 --> W1
        L1 --> W2
        L1 --> D1
    end

    subgraph VM["MicroVM NodePool"]
        L2["atelet"]
        M1["MicroVM Worker"]
        M2["MicroVM Worker"]
        D2[("Local NVMe")]

        L2 --> M1
        L2 --> M2
        L2 --> D2
    end

    PG[("PostgreSQL")]
    Storage[("Object Storage")]

    API --> PG
    API --> L1
    API --> L2

    Router --> W1
    Router --> M1

    L1 --> Storage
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

在 Agentic RL 场景中，建议将 Sandbox 资源和推理 GPU 资源分开。

这样可以分别进行容量规划，避免 Sandbox 的 Page Cache、Snapshot IO 和 OOM 影响训练和推理进程。

### 19.3 节点污点

官方支持下面的节点污点约定：

```bash
kubectl taint nodes worker-01 \
  ate.dev/sandboxClass=gvisor:NoSchedule
```

MicroVM 节点：

```bash
kubectl taint nodes worker-02 \
  ate.dev/sandboxClass=microvm:NoSchedule
```

Worker Controller 会根据 SandboxClass 添加对应的 Toleration。

atelet 则使用：

```yaml
tolerations:
  - key: ate.dev/sandboxClass
    operator: Exists
    effect: NoSchedule
```

保证不同 SandboxClass 的节点都能运行 atelet。

不过 Toleration 只代表允许调度到对应节点。

如果希望 Worker 必须调度到指定节点池，还需要配合 NodeSelector 或 NodeAffinity。

### 19.4 Pod Security Admission

即使 Worker 使用：

```yaml
privileged: false
```

它依然需要：

- SYS_ADMIN。
- NET_ADMIN。
- HostPath。
- Unconfined Seccomp。
- Unconfined AppArmor。

这些配置通常无法满足 Kubernetes [Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/) 的 Baseline 或 Restricted 策略。

所以部署时需要规划专用 Namespace 和准入策略，并限制普通业务用户在这些 Namespace 中创建 Pod 的权限。

不要因为需要部署 Substrate，就将整个集群的安全策略全部放开。

### 19.5 我认为部署前最需要检查的项目

| 检查项                   | 原因                         |
| ------------------------ | ---------------------------- |
| Cgroup v2                | Actor 嵌套资源管理           |
| Private Cgroup Namespace | Worker Delegate 初始化       |
| AppArmor                 | mount 和 remount 权限        |
| Seccomp                  | pivot_root 等系统调用        |
| HostPath                 | UDS 和 Snapshot 共享         |
| Mount Propagation        | 动态 Volume 可见性           |
| PodCertificate           | 工作负载身份                 |
| ClusterTrustBundle       | mTLS 信任链                  |
| Native Sidecar           | Object Store Plugin 生命周期 |
| CSI Plugin               | Actor 外部卷                 |
| KVM                      | MicroVM 后端                 |
| Local NVMe               | 快照缓存和镜像缓存           |
| Registry Credential      | Actor 镜像拉取               |
| 对象存储                 | Snapshot 持久化              |

尤其是 PodCertificate、ClusterTrustBundle 等能力，需要确认目标 Kubernetes 版本、Feature Gate 和发行版支持情况。

---

## 二十、部署之后如何验证

下面是我建议的排查顺序。

### 20.1 查看生成的 Deployment

```bash
kubectl get workerpool -A
```

```bash
kubectl get deployment \
  -n agent-runtime \
  gvisor-worker-pool \
  -o yaml
```

重点检查 Controller 实际生成的 YAML 与用户提交的 WorkerPool 之间的区别。

### 20.2 查看实际 Worker SecurityContext

```bash
kubectl get pod \
  -n agent-runtime \
  -l ate.dev/worker-pool=gvisor-worker-pool \
  -o json |
jq '.items[] | {
  name: .metadata.name,
  securityContext: .spec.containers[0].securityContext,
  runtimeClass: .spec.runtimeClassName,
  hostPID: .spec.hostPID,
  hostNetwork: .spec.hostNetwork
}'
```

### 20.3 检查 atelet

```bash
kubectl get daemonset atelet \
  -n ate-system \
  -o yaml
```

```bash
kubectl get pods \
  -n ate-system \
  -l app=atelet \
  -o wide
```

确认所有 Worker 所在节点均有可用的 atelet。

### 20.4 查看 Worker 和 atelet 的日志

```bash
kubectl logs \
  -n agent-runtime \
  <worker-pod> \
  -c worker
```

```bash
kubectl logs \
  -n ate-system \
  <atelet-pod> \
  -c atelet
```

```bash
kubectl logs \
  -n ate-system \
  <atelet-pod> \
  -c objectstore-plugin
```

### 20.5 在节点上检查 Unix Socket

在具备授权的 Worker 节点上：

```bash
sudo find /var/lib/ate/workers \
  -name worker.sock \
  -type s
```

查看 Runtime 配置：

```bash
sudo find /var/lib/ate/workers \
  -name sandbox-runtimes.json
```

查看本地状态数据：

```bash
sudo du -sh /var/lib/ate/*
```

检查节点文件系统挂载：

```bash
findmnt -T /var/lib/ate
```

### 20.6 检查实际 Cgroup

在节点上通过 CRI 获取 Worker 容器 PID 后，可以查看：

```bash
sudo cat /proc/<worker-pid>/cgroup
```

```bash
sudo cat /proc/<worker-pid>/status |
  grep -E 'CapEff|CapBnd|NoNewPrivs|Seccomp'
```

比较 Worker 和 Host 的 Namespace：

```bash
sudo readlink /proc/1/ns/cgroup
```

```bash
sudo readlink /proc/<worker-pid>/ns/cgroup
```

查看 Worker 自身的 Mount Namespace：

```bash
sudo cat /proc/<worker-pid>/mountinfo |
  grep -E 'cgroup|/var/lib/ate'
```

需要注意，从宿主机读取 `/proc/<pid>/cgroup` 和 Worker 在自己 Namespace 内读取 `/proc/self/cgroup`，所展示的路径可能不同。

另外，官方使用 Go 构建的精简镜像未必包含 Bash、cat、findmnt 等工具，所以部署验证时不要假定一定可以直接 `kubectl exec` 进入 Shell。

---

## 二十一、总结整个节点上的底层实现

现在我们可以将整个过程串起来。

```mermaid
flowchart TB
    Pool["WorkerPool CRD"]
    Controller["atecontroller"]
    Deployment["Deployment"]

    Pool --> Controller --> Deployment

    subgraph Node["Linux Worker Node"]
        Kubelet["Kubelet"]
        CRI["containerd / runc"]

        subgraph LetPod["atelet DaemonSet Pod"]
            Let["atelet"]
            Plugin["Object Store Plugin"]
            Let --> Plugin
        end

        subgraph HostFS["Host Storage"]
            Socket["worker.sock"]
            Assets["runsc Assets"]
            Images["OCI RootFS"]
            Snap["Snapshot Cache"]
        end

        subgraph WP["Worker Pod"]
            Worker["ateworker-gvisor"]
            CG["Cgroup Delegation"]
            Network["Actor Network"]
            Runtime["runsc"]

            Worker --> CG
            Worker --> Network
            Worker --> Runtime

            Runtime --> A1["gVisor Actor A"]
            Runtime --> A2["gVisor Actor B"]
        end

        Kubelet --> CRI
        CRI --> LetPod
        CRI --> WP

        Let --> Socket
        Socket --> Worker
        Let --> Assets
        Let --> Images
        Let --> Snap

        Assets --> Runtime
        Images --> Runtime
        Snap --> Runtime
    end

    Deployment --> Kubelet

    API["ate-api-server"]
    API --> Let

    Plugin --> Store[("S3 / GCS")]
```

最终可以概括为以下八个步骤。

1. `atecontroller` 根据 WorkerPool 创建 Deployment。
2. Kubernetes 使用默认容器运行时启动 Worker Pod。
3. `ateworker` 初始化自己的 Cgroup 环境并监听 Unix Socket。
4. `atelet` 发现本节点的 Worker，准备 Runtime Asset 和执行环境。
5. 控制面将 Actor 分配给某个 Worker。
6. `atelet` 通过共享 HostPath 上的 Unix Socket 调用 Worker。
7. `ateworker` 调用 runsc 创建或恢复独立的 gVisor Sandbox。
8. Actor 在自己的 Sandbox 中运行，挂起时再由运行时生成 Snapshot。

---

## 二十二、Agentic RL 沙箱平台可以借鉴的四项设计

### 22.1 将 Kubernetes 和 Sandbox Runtime 解耦

Kubernetes 只需要提供一个可信的 Worker 执行环境。

你可以在 Worker 内部自行管理：

```go
type SandboxRuntime interface {
    Create(ctx context.Context, spec Spec) error

    Start(ctx context.Context, id string) error

    Checkpoint(ctx context.Context, id string) error

    Restore(ctx context.Context, snapshot Snapshot) error

    Destroy(ctx context.Context, id string) error
}
```

这是可以参考的自研接口设计示意。

这样能够获得比单纯依赖 Kubernetes Pod 生命周期更精细的控制能力。

### 22.2 将环境准备与环境执行解耦

| Node Agent         | Worker             |
| ------------------ | ------------------ |
| 镜像下载           | 创建 Namespace     |
| 镜像缓存           | 创建 Sandbox       |
| Runtime Asset 管理 | 调用 runsc         |
| Snapshot 上传下载  | Checkpoint/Restore |
| Volume 协调        | 执行资源管理       |

这种拆分既有利于缓存复用，也有利于权限收敛。

### 22.3 将逻辑实例与 Kubernetes Pod 解耦

一个 Worker 可以承载多个 Actor，并且可以反复承载不同 Actor。

这对于大规模 Rollout 尤其有价值。

### 22.4 将 Runtime 本身也作为版本化资产管理

对于支持 Checkpoint/Restore 的平台，一个完整的执行环境需要考虑：

```text
OCI Image Digest
Runtime Binary Version
Runtime Configuration
Snapshot Format
RootFS State
Memory State
Volume State
Hardware Requirements
```

这也是我们以后设计自己的 Snapshot Metadata 时需要包含的重要信息。

---

**我建议下一步直接深入研究 `ateworker-gvisor` 的 `RunWorkload()` 实现。**

因为现在我们已经搞清楚了 Worker Pod 是如何启动的，接下来最关键的问题就是：

> 已经运行在 Kubernetes 容器中的 ateworker，如何通过 Go 代码准备 OCI Bundle、创建 Network Namespace、建立 veth、配置 Cgroup，最终执行 runsc create 和 runsc start，启动一个真正独立的 Actor？

建议沿着以下源码顺序阅读：

| 顺序 | 源码 | 目标 |
| --- | --- | --- |
| 1 | [atelet/oci.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/oci.go) | OCI 环境准备 |
| 2 | [internal/imagecache](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/imagecache) | 镜像拉取和缓存 |
| 3 | [internal/ocispec](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ocispec) | 生成 OCI Runtime Spec |
| 4 | [ateworker-gvisor/main.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go) | RunWorkload 执行链路 |
| 5 | [ateworker-gvisor/runsc.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go) | 构造 runsc 命令 |
| 6 | [internal/ateworker/cgroup](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/cgroup) | 嵌套 Cgroup |
| 7 | [internal/atunnel](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/atunnel) | Sandbox 网络通信 |

理解完这条链路，你就能够从源码层面解释一个完整的 **Sandbox Runtime inside a Kubernetes Pod** 是如何实现的，以及为什么它能够在没有开启 `privileged: true` 的情况下完成这些操作。
