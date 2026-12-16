---
title: OpenSandbox 多运行时部署指南：从选型到上线验收
description: 沿一次沙箱创建请求，追踪 gVisor、Kata 和 Firecracker 如何接入 OpenSandbox，核对节点配置、预热池和模板的作用，并检查命令执行与状态恢复是否符合预期。
kind: article
lang: zh-CN
publishedAt: '2026-12-16'
topics:
  - agent-infrastructure
  - linux-systems
sources:
  - label: opensandbox-group/OpenSandbox
    url: https://github.com/opensandbox-group/OpenSandbox
    revision: e64084825d9c919044de6ece4b8e1ac2ac125d46
  - label: opensandbox-group/fast-sandbox
    url: https://github.com/opensandbox-group/fast-sandbox
    revision: b79605a3338a431a73e8f231ee6898073c3d551d
  - label: OpenSandbox · Secure Container Runtime
    url: https://open-sandbox.ai/guides/secure-container
---

假设团队已经在 Kubernetes 集群里建好一批预热 Pod，接下来想让新任务用 Kata 运行。改完 OpenSandbox Server 的配置，再从池里取出一个沙箱，它就会用上 Kata 吗？

预热池交付的是已经创建的 Pod。它们使用的运行时由建池时的 Pod 模板决定。要核对一次请求最终落在哪种环境里，需要从 Server 的后端选择一路查到资源池、节点配置和实际运行的工作负载。[安全运行时指南][R01]

本文面向负责部署和运维的平台工程师，从运行时选型讲到上线验收与故障排查。需要先了解控制面和执行服务的分工，可以参阅[《OpenSandbox 架构原理与核心能力详解》](../../github/opensandbox-group-opensandbox/)。

实现分析基于 [OpenSandbox 提交 e640848](https://github.com/opensandbox-group/OpenSandbox/commit/e64084825d9c919044de6ece4b8e1ac2ac125d46) 和 [fast-sandbox 提交 b79605a](https://github.com/opensandbox-group/fast-sandbox/commit/b79605a3338a431a73e8f231ee6898073c3d551d)。本文依据源码和文档整理，未实测安装、性能、兼容性或故障恢复。

配置片段中的 `<…>` 表示需要替换的值。请按部署版本核对配置，合并到现有 Docker 或 containerd 配置后再验证。

## 目录

1. [谁决定沙箱运行在哪里](#sec-01)
2. [把基础设施、运行时和执行服务分层](#sec-02)
3. [“动态选择”到底发生在哪一层](#sec-03)
4. [OpenSandbox 的接口抽象与后端分派](#sec-04)
5. [gVisor：从 OpenSandbox 到 runsc 的调用链](#sec-05)
6. [Kata：容器接口之下的虚拟机与 guest agent](#sec-06)
7. [Kubernetes：RuntimeClass 如何连接节点运行时](#sec-07)
8. [Firecracker 的两条接入路径](#sec-08)
9. [沙箱创建后，用户命令如何执行](#sec-09)
10. [运维选型：先确定能力组合，再部署组件](#sec-10)
11. [配置边界、关键示例与安全注入](#sec-11)
12. [部署顺序与依赖关系](#sec-12)
13. [一个平台如何提供多种运行环境](#sec-13)
14. [预热池、模板和容量的运维边界](#sec-14)
15. [网络与认证：控制面可用不等于数据面可用](#sec-15)
16. [上线验收：从节点到端到端任务](#sec-16)
17. [日常容量、监控与生命周期管理](#sec-17)
18. [暂停、快照、恢复与持久化语义](#sec-18)
19. [变更、升级与运行时迁移](#sec-19)
20. [高可用、故障恢复与备份](#sec-20)
21. [常见故障的定位路径](#sec-21)
22. [运维交付标准与分阶段落地建议](#sec-22)
23. [常见问题与最终心智模型](#sec-23)
24. [源码阅读路径与参考资料](#sec-24)

---

<a id="sec-01"></a>

## 1. 谁决定沙箱运行在哪里

### 1.1 正确的基本理解

运维在部署阶段，先准备能够运行沙箱的基础设施，再配置 OpenSandbox 如何连接、选择和使用这些基础设施。业务应用通过统一 API 创建工作环境，不需要自己安装 `runsc`、Kata 或 Firecracker。[R01] · [R02]

可以把它概括为：

> **运维建设并限定可用的执行环境；OpenSandbox 把这些环境组织成统一服务；业务在已经部署、验证和授权的环境中创建沙箱。**

### 1.2 需要修正的理解一：Server 装在哪里，不等于沙箱跑在哪里

真正决定执行位置的是：

```text
Server 的后端配置
    + Docker / Kubernetes / FastPath 的连接目标
    + 工作负载命名空间
    + 节点调度约束
    + RuntimeClass / Pool / SandboxPool / 模板
```

Server 可以位于管理节点，沙箱位于其他执行节点；Kubernetes 模式也可以由集群外的 Server 使用 kubeconfig 连接集群。[R02] · [R03]

因此，不应把“Server 部署位置”和“沙箱执行位置”当成一个概念。

### 1.3 需要修正的理解二：支持多运行时，不等于任意请求级三选一

在本文所读的实现中：

- `runtime.type` 主要是 Server 级后端选择。
- `secure_runtime` 主要是 Server 级容器隔离运行时配置。
- 普通容器预热 Pool 的运行时由预先创建的 Pod 模板决定。
- Kubernetes 容器与 Fast Sandbox 之间，可以依据 `templateId` 或快照所属后端进行请求分派。[R01] · [R04] · [R05]

不能由此推导出存在一个通用的、可任意使用的：

```python
# 仅表示一种容易产生的误解，不是这里确认存在的 SDK 调用方式。
Sandbox.create(runtime="gvisor-or-kata-or-firecracker")
```

### 1.4 需要修正的理解三：Kata 和 Firecracker 不是完全同层的替代品

Kata 是把虚拟机隔离接入容器生态的运行时体系；Firecracker 是可以被 Kata 使用的 VMM，也可以由 Fast Sandbox 直接集成。[R01] · [R06]

因此至少要区分：

```text
Kata + Firecracker

Fast Sandbox + 原生 Firecracker
```

两者使用相同的 VMM 名称，但上层调度、运行时管理和生命周期路径不同。

### 1.5 需要修正的理解四：统一 API 不等于统一功能和状态语义

不同后端的网络策略兼容性、暂停方式、内存保留、快照限制和资源释放行为并不一致。生产交付必须说明实际支持的能力，而不能只声明“已支持某种 runtime”。[R01] · [R07]

---

<a id="sec-02"></a>

## 2. 把基础设施、运行时和执行服务分层

### 2.1 四层结构

| 层次 | 主要问题 | 典型组件或对象 |
| --- | --- | --- |
| 业务与平台入口 | 谁可以创建、访问和管理沙箱？ | SDK、CLI、MCP、Lifecycle Server |
| 编排与分配 | 在哪里创建，怎样分配容量？ | Docker、Kubernetes、Controller、FastPath、资源池 |
| 隔离与运行 | 用什么机制运行不可信工作负载？ | runsc、Kata、Firecracker |
| 环境内部操作 | 如何执行命令、管理文件和终端？ | execd、用户进程、语言解释器 |

这是一种帮助理解职责的划分。OpenSandbox 不是只包装一个底层启动命令，而是把不同层的组件组织成一套生命周期与执行服务。[R02] · [R08]

### 2.2 Server 与执行节点的关系

下图是一种可行拓扑，不要求每个部署都同时包含所有后端。

```mermaid
flowchart TB
    APP["业务应用 / Agent"]

    subgraph CONTROL["管理环境：不一定具备 KVM"]
        SERVER["OpenSandbox Lifecycle Server"]
        API["Kubernetes API"]
        FASTPATH["Fast Sandbox FastPath"]
    end

    APP --> SERVER
    SERVER -->|"容器生命周期"| API
    SERVER -->|"microVM 生命周期"| FASTPATH

    subgraph WORKERS["实际执行沙箱的节点"]
        subgraph GV["gVisor 节点组"]
            RUNSC["containerd + runsc"]
            GVPOD["gVisor 沙箱 Pod"]
            RUNSC --> GVPOD
        end

        subgraph KT["Kata 节点组"]
            KATA["containerd + Kata + 虚拟化能力"]
            KATAPOD["Kata VM 内的沙箱"]
            KATA --> KATAPOD
        end

        subgraph FC["Fast Sandbox 节点组"]
            FASTLET["Fastlet + 节点 Runtime Agent"]
            VMS["多个 Firecracker microVM"]
            FASTLET --> VMS
        end
    end

    API -->|"RuntimeClass + 调度约束"| RUNSC
    API -->|"RuntimeClass + 调度约束"| KATA
    API -.->|"管理 Fastlet 等基础设施"| FASTLET
    FASTPATH -->|"向已有容量分配沙箱"| FASTLET
```

**需要准备底层 runtime、KVM 和相应存储条件的，是实际执行沙箱的节点，而不一定是 Server 所在节点。**[R02] · [R09]

### 2.3 运维职责可以分成四组

| 职责         | 应交付什么                                               |
| ------------ | -------------------------------------------------------- |
| 执行基础设施 | 合格节点、runtime 安装、网络、存储、虚拟化条件           |
| 平台配置     | Server 后端、身份认证、RuntimeClass、Controller、Gateway |
| 工作环境     | 镜像、模板、预热池、允许的资源规格                       |
| 服务承诺     | 隔离方式、兼容能力、状态保留、容量和故障恢复目标         |

这里的职责分组是运维组织建议，不是 OpenSandbox 强制规定的团队结构。

---

<a id="sec-03"></a>

## 3. “动态选择”到底发生在哪一层

### 3.1 选择层次与生效范围

| 选择项 | 主要生效范围 | 典型选择方式 | 需要提前存在的条件 |
| --- | --- | --- | --- |
| Docker / Kubernetes | Server 部署 | `runtime.type` | 可连接的 Docker daemon 或 Kubernetes 集群 |
| gVisor / Kata 容器隔离 | Server profile | `secure_runtime` | runtime 已安装并注册 |
| Kubernetes runtime handler | Pod 创建 | `runtimeClassName` | RuntimeClass、节点 handler 和调度条件匹配 |
| 预热容器环境 | Pool 模板与已有 Pod | Pool 配置及分配 | 对应 Pod 已按要求预热 |
| 容器 / Fast Sandbox | 创建请求分派 | 镜像、`templateId`、快照后端 | 选中的后端已部署并可用 |
| Fast Sandbox 工作环境 | 模板与容量池 | 模板 ID、池选择 | 模板可用、节点合格、容量足够 |

上述范围来自 Server 工厂、组合服务和运行时配置文档。[R01] · [R03] · [R04] · [R05]

### 3.2 基础设施能动态选择，不代表 OpenSandbox 暴露了同样的 API

Docker 可以在不同容器之间选择不同 runtime；Kubernetes 可以在不同 Pod 之间指定不同 RuntimeClass。但这不意味着 OpenSandbox 的公共创建接口默认暴露了一个完全自由的 runtime 字段。[R10] · [R11]

要分清两句话：

> **底层平台具备多运行时能力。**

> **上层产品允许调用方以何种方式使用这种能力。**

第二句话受 Server 配置、预热池设计、权限与产品协议约束。

### 3.3 多 Server Endpoint 是一种明确的部署方式

官方文档支持部署不同的 Server profile，例如：

```text
opensandbox-gvisor.example.com
    → 配置为 gVisor 的容器后端

opensandbox-kata.example.com
    → 配置为 Kata 的容器后端
```

业务通过相应连接配置选中环境；同一个沙箱的后续生命周期操作应继续使用其所属 Endpoint。[R01]

这些域名只是示例，不能替代真正的身份、授权与命名空间隔离。

### 3.4 创建时选择，不是运行中热切换

不要把运行时选择理解成：

```text
已经运行的 gVisor 沙箱
    → 修改一个字段
    → 原地变成 Kata VM
```

不同运行时涉及不同进程、内核和状态边界。实际迁移应通过新环境创建、业务状态迁移、支持的快照恢复或任务重新调度完成，而不是假设存在通用的原地转换能力。[R07]

---

<a id="sec-04"></a>

## 4. OpenSandbox 的接口抽象与后端分派

### 4.1 第一层抽象：SandboxService

源码位置：

```text
server/opensandbox_server/services/sandbox_service.py
```

`SandboxService` 是沙箱生命周期的抽象基类。简化结构如下，省略了类型、诊断和辅助方法：

```python
# 教学性接口示意，不是可直接替换源码的完整定义。
class SandboxService(ABC):
    async def create_sandbox(self, request):
        ...

    def get_sandbox(self, sandbox_id):
        ...

    def delete_sandbox(self, sandbox_id):
        ...

    def pause_sandbox(self, sandbox_id):
        ...

    def resume_sandbox(self, sandbox_id):
        ...

    def get_endpoint(self, sandbox_id, port, **options):
        ...
```

它统一的是**环境生命周期及访问入口**，而不是定义三个同级的 `runsc`、`kata-runtime`、`firecracker` 命令包装器。[R12]

### 4.2 工厂与组合服务

本文所读的工厂关系是：

```text
runtime.type = docker
    → DockerSandboxService

runtime.type = kubernetes
    → CompositeSandboxService
        ├── KubernetesSandboxService
        └── FastSandboxService
```

Kubernetes 配置下，组合服务负责把不同请求交给正确后端。[R04]

创建分派可以简化为：

```python
# 教学性伪代码。
if request.template_id:
    return fast_sandbox.create(request)

if request.snapshot_id and request.resolved_snapshot_backend == "fsb":
    return fast_sandbox.create(request)

return kubernetes_container_backend.create(request)
```

已有 `sandbox_id` 以 `fsb-` 开头时，后续生命周期操作分派到 Fast Sandbox。[R05]

**注意：不能把所有 `snapshotId` 请求都归入容器后端。**源码会检查快照解析后的后端归属。

### 4.3 第二层抽象：SecureRuntimeResolver

源码位置：

```text
server/opensandbox_server/services/runtime_resolver.py
```

它负责把 Server 配置翻译成下层平台使用的名字：

```text
secure_runtime
    ├── Docker runtime 名称
    └── Kubernetes RuntimeClass 名称
```

默认映射如下：[R13]

| `secure_runtime.type` | 默认 Docker runtime | 默认 Kubernetes RuntimeClass |
| --- | --- | --- |
| `gvisor` | `runsc` | `gvisor` |
| `kata` | `kata-runtime` | `kata-qemu` |
| `firecracker` | 没有对应的默认 Docker 映射 | `kata-fc` |

显式配置 `docker_runtime` 或 `k8s_runtime_class` 会覆盖默认值。

这些名称只是**引用已部署资源的配置值**。解析器不会安装 runtime，也不会创建 KVM 能力。

### 4.4 为什么 Kata 的名称需要特别留意

源码默认值可能是 `kata-runtime`，而现代 Docker 部署常把 runtime 别名注册为 `kata`，底层使用 `io.containerd.kata.v2`。[R01] · [R10] · [R13]

因此应写成与实际注册一致的配置，例如：

```toml
[secure_runtime]
type = "kata"
docker_runtime = "kata"
```

不要为了匹配文档中的某个示例字符串，就误判节点上的 runtime 安装错误。

### 4.5 整体集成关系

```mermaid
flowchart TB
    API["OpenSandbox Lifecycle API"]
    SVC["SandboxService"]
    API --> SVC

    SVC --> D["DockerSandboxService"]
    SVC --> C["CompositeSandboxService"]
    C --> K["KubernetesSandboxService"]
    C --> F["FastSandboxService"]

    RES["SecureRuntimeResolver"]
    RES -.->|"Docker runtime 名称"| D
    RES -.->|"RuntimeClass 名称"| K

    D -->|"Docker Engine API"| DE["Docker / containerd"]
    K -->|"Kubernetes API + Controller"| POD["Pod：runtimeClassName"]
    POD --> KL["kubelet → CRI → containerd"]

    DE --> GV["gVisor / runsc"]
    DE --> KATA["Kata runtime"]
    KL --> GV
    KL --> KATA

    KATA --> Q["QEMU / Cloud Hypervisor"]
    KATA --> KF["Firecracker：Kata 路径"]

    F -->|"FastPath gRPC"| FP["Fast Sandbox / Fastlet"]
    FP --> RT["Fast Sandbox 运行时层"]
    RT --> NF["Firecracker：原生 microVM 路径"]
```

这张图体现的是两种策略：**复用容器基础设施的运行时接入机制**，以及**集成专门的 microVM 后端**。[R04] · [R10] · [R14]

---

<a id="sec-05"></a>

## 5. gVisor：从 OpenSandbox 到 runsc 的调用链

### 5.1 是不是通过命令行启动？

需要区分观察层次：

- 从底层看，`runsc` 是可执行程序，可以通过命令行使用。
- 从 OpenSandbox 看，通常调用 Docker API 或 Kubernetes API，由下面的容器基础设施启动 `runsc`。[R10] · [R15]

所以，“gVisor 能用命令行启动”是对的；“OpenSandbox Server 主要通过直接执行 runsc 来集成 gVisor”则不准确。

### 5.2 Docker 路径的实际调用

```mermaid
sequenceDiagram
    participant A as 业务应用
    participant O as OpenSandbox Server
    participant D as Docker Engine
    participant R as containerd / shim / runsc
    participant E as 沙箱内 execd

    A->>O: 创建沙箱
    O->>O: 读取配置并解析 Docker runtime
    O-->>A: 异步创建响应：sandboxId 与状态
    O->>D: Engine API：创建容器，runtime=runsc
    O->>D: 准备运行所需文件并启动容器
    D->>R: 按已注册的 runtime 启动
    R->>E: 在 gVisor 环境中运行 execd
    A->>O: 查询状态与 Endpoint
    O-->>A: 生命周期状态与路由信息
    A->>E: 通过数据面检查就绪
    E-->>A: 就绪结果
```

图中省略状态轮询和数据面代理。创建响应与实际启动不应被理解为同一就绪时刻；`execd` 也不需要主动向 Server 注册。

OpenSandbox 源码中会设置：

```python
host_config_kwargs["runtime"] = self.docker_runtime
```

随后调用 Docker Python SDK：

```python
# 摘要化展示调用形态，省略参数构造和异常处理。
host_config = self.docker_client.api.create_host_config(**host_config_kwargs)
response = self.docker_client.api.create_container(**container_kwargs)
container = self.docker_client.containers.get(response["Id"])
container.start()
```

源码位于 `services/docker/container_ops.py`。[R16]

这不同于在 Server 中运行：

```python
# 以下是错误心智模型示意，不是实际主要集成路径。
subprocess.run(["docker", "run", "--runtime=runsc", "..."])
subprocess.run(["runsc", "run", "..."])
```

### 5.3 宿主机准备顺序

```text
安装并验证 Docker
    → 安装 runsc
    → 注册 Docker runtime
    → 独立验证 Docker + runsc
    → 配置 OpenSandbox
    → 验证由 OpenSandbox 创建的实际容器
```

在已安装 `runsc` 的测试宿主机上，可使用以下形式进行注册和验证：[R01] · [R15]

```bash
# OpenSandbox 的 Docker 快照工作流要求关注 overlay 配置。
sudo runsc install -- --overlay2=none

# 生产执行前应评估重启 Docker 对现有工作负载的影响。
sudo systemctl restart docker

# 先独立确认 Docker 能使用 runsc。
docker run --rm --runtime=runsc hello-world
```

`runsc install` 是 runtime 注册步骤，不是在创建 OpenSandbox 沙箱。`--overlay2=none` 则是当前文档针对 Docker commit / 快照路径提出的要求，不应推广成所有 gVisor 使用场景都相同的默认选择。[R01]

### 5.4 OpenSandbox 配置

```toml
[runtime]
type = "docker"
execd_image = "<经过验证并固定版本或 digest 的 execd 镜像>"

[secure_runtime]
type = "gvisor"
docker_runtime = "runsc"
```

Server 启动时会检查配置的 Docker runtime 是否存在；但 runtime 名称存在，不等于每个业务镜像和功能组合都已通过验证。[R01] · [R13]

### 5.5 能否不经过 Docker，直接运行 runsc？

可以，但需要先准备 OCI bundle，包括 `config.json` 和根文件系统。例如：[R17]

```bash
# 当前目录必须已经准备好 OCI bundle。
sudo runsc run demo
```

此时镜像展开、OCI 配置、网络和资源准备等工作要由调用方负责。OpenSandbox 使用 Docker / Kubernetes 的一个价值，就是复用这些平台已有的生命周期与基础设施能力。

---

<a id="sec-06"></a>

## 6. Kata：容器接口之下的虚拟机与 guest agent

### 6.1 上半段仍然复用容器基础设施

Docker 场景：

```text
OpenSandbox
    → Docker API
    → containerd
    → Kata runtime shim
```

Kubernetes 场景：

```text
OpenSandbox
    → Kubernetes API
    → Pod
    → kubelet
    → containerd
    → Kata runtime shim
```

现代 Kata 的重要组件是 `containerd-shim-kata-v2`。这不是 OpenSandbox 每次直接执行一次 `kata-runtime run` 的简单包装。[R06] · [R10]

### 6.2 下半段启动虚拟机，并管理 guest 内部环境

Kata runtime 启动所选 hypervisor 和 VM，再与 guest 中的 `kata-agent` 通信。常见通信路径使用 VSOCK 和 ttRPC。[R06]

```mermaid
flowchart TB
    OSB["OpenSandbox Server"]
    ENGINE["Docker 或 Kubernetes / containerd"]
    SHIM["containerd-shim-kata-v2"]
    HV["Hypervisor：QEMU / Cloud Hypervisor / Firecracker"]

    OSB --> ENGINE
    ENGINE --> SHIM
    SHIM -->|"启动和管理 VM"| HV

    subgraph VM["Kata 虚拟机"]
        KERNEL["独立 guest Linux kernel"]
        KA["kata-agent"]
        CT["容器环境"]
        EX["OpenSandbox execd"]
        APP["用户进程"]

        KA -->|"管理容器"| CT
        CT --> EX
        EX -->|"执行用户命令"| APP
    end

    HV --> KERNEL
    SHIM -->|"通常为 VSOCK + ttRPC"| KA
```

### 6.3 kata-agent 与 execd 不是同一个角色

| 组件         | 所属系统    | 主要职责                                      |
| ------------ | ----------- | --------------------------------------------- |
| `kata-agent` | Kata        | 接受宿主机 runtime 的请求，管理 VM 内的容器   |
| `execd`      | OpenSandbox | 提供命令、文件、PTY、代码上下文等应用执行接口 |

二者可以同时存在。OpenSandbox 不需要替代 `kata-agent`，Kata 也不会自动替代 OpenSandbox 的执行协议。[R06] · [R08]

### 6.4 Docker + Kata 的配置方式

前提是执行节点已经准备好所需虚拟化条件、Kata 运行时、guest kernel 和对应 hypervisor。OpenSandbox 文档中的常见配置要求包括 `/dev/kvm`。[R01]

向现有 Docker `daemon.json` 合并如下片段：

```json
{
  "runtimes": {
    "kata": {
      "runtimeType": "io.containerd.kata.v2"
    }
  }
}
```

然后在维护窗口内按实际环境重载或重启服务，再验证：

```bash
docker run --rm --runtime=kata hello-world
```

这里 `kata` 是注册别名，`io.containerd.kata.v2` 则标识对应的 shim runtime 类型。[R10]

OpenSandbox 对应设置：

```toml
[secure_runtime]
type = "kata"
docker_runtime = "kata"
```

OpenSandbox 将名称交给 Docker，不负责直接构造 QEMU 参数，也不直接把业务命令发送给 `kata-agent`。[R13] · [R16]

---

<a id="sec-07"></a>

## 7. Kubernetes：RuntimeClass 如何连接节点运行时

### 7.1 三种名称不能混为一谈

以 gVisor 为例：

```text
Pod.spec.runtimeClassName = "gvisor"
    ↓ 查找 RuntimeClass
RuntimeClass.metadata.name = "gvisor"
RuntimeClass.handler = "runsc"
    ↓ kubelet 将 handler 交给 CRI 实现
containerd 中名为 runsc 的 runtime 配置
    ↓
containerd-shim-runsc-v1
    ↓
runsc
```

RuntimeClass 名称、runtime handler 名称、二进制名称分别属于不同配置层，不要求字符串完全相同。[R11] · [R18]

### 7.2 节点侧：先安装和注册 handler

以 **containerd 2.x、配置格式 version 3** 为例，相关片段是：[R18]

```toml
version = 3

[plugins."io.containerd.cri.v1.runtime".containerd.runtimes.runsc]
runtime_type = "io.containerd.runsc.v1"
```

执行节点还需要安装 `runsc` 和对应 shim。不同 containerd 版本的配置路径可能不同，不能把这个片段直接覆盖到任意版本的完整配置中。

### 7.3 集群侧：创建或检查 RuntimeClass

```yaml
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: gvisor
handler: runsc
```

这个资源表达的是：使用名为 `gvisor` 的 RuntimeClass 时，选择节点上的 `runsc` handler。

**创建 RuntimeClass 不会自动在工作节点上安装软件。**[R11]

异构节点环境中，还应通过 RuntimeClass 的 `scheduling.nodeSelector` 和 tolerations 等机制，把 Pod 限制到合格节点。[R11]

例如，向已存在的 Kata RuntimeClass 合并以下调度片段：

```yaml
# 仅为 RuntimeClass 中的调度配置片段。
scheduling:
  nodeSelector:
    sandbox.example.com/kata-ready: 'true'
```

该标签应在节点完成安装和验收后由运维流程设置，不能仅为了让 Pod 被调度就随意标记。

### 7.4 OpenSandbox 侧：引用 RuntimeClass

```toml
[runtime]
type = "kubernetes"
execd_image = "<经过验证并固定版本或 digest 的 execd 镜像>"

[secure_runtime]
type = "gvisor"
k8s_runtime_class = "gvisor"
```

Kubernetes provider 会把解析后的值写入 Pod spec：

```python
if self.runtime_class:
    pod_spec["runtimeClassName"] = self.runtime_class
```

在默认 BatchSandbox 路径下，Controller 再根据相应资源创建或分配 Pod。[R19] · [R20]

```mermaid
sequenceDiagram
    participant O as OpenSandbox Server
    participant A as Kubernetes API
    participant C as Sandbox Controller
    participant K as kubelet
    participant T as containerd
    participant R as runsc 或 Kata shim

    O->>A: 创建沙箱 CR，包含 Pod 模板 / Pool 引用
    C->>A: 创建或分配相应 Pod
    A-->>K: Pod 被调度到合格节点
    K->>K: 解析 runtimeClassName 对应的 handler
    K->>T: 通过 CRI 请求启动 Pod sandbox / 容器
    T->>R: 使用配置的 runtime handler
    R-->>K: 启动结果
    K->>A: 更新 Pod 状态与事件
```

这不是 OpenSandbox SSH 到节点执行命令，也不要求 Server 通过 `kubectl` 子进程完成每次创建。

### 7.5 预热池的重要例外

普通容器 Pool 复用已经创建好的 Pod。修改 Server 的 `[secure_runtime]` 不会重写这些 Pod；必须在 Pool 的 `spec.template.spec.runtimeClassName` 中预先设置正确运行时。[R01] · [R20]

因此，验收应检查**最终实际分配的 Pod**，而不仅是 Server 配置文件。

---

<a id="sec-08"></a>

## 8. Firecracker 的两条接入路径

### 8.1 路径 A：Kata + Firecracker

这条路径仍属于容器运行时体系：

```text
OpenSandbox
    → Kubernetes
    → RuntimeClass：kata-fc
    → Kata runtime
    → Firecracker
    → guest kernel + kata-agent + 容器
```

本文所读的 `SecureRuntimeResolver` 将 `secure_runtime.type = "firecracker"` 默认映射到 `kata-fc`。[R13]

因此，下面的配置不代表启用原生 Fast Sandbox：

```toml
[secure_runtime]
type = "firecracker"
```

它表达的是：在容器路径上引用默认的 Kata-Firecracker RuntimeClass。仍然需要集群与节点事先完成对应部署。[R01]

### 8.2 路径 B：Fast Sandbox + 原生 Firecracker

这条路径由专门的 microVM 平台管理环境：

```text
OpenSandbox Server
    → FastSandboxService
    → FastPath gRPC
    → Fastlet
    → Fast Sandbox 运行时层
    → Firecracker microVM
```

Kubernetes 管理 Fastlet、节点服务和声明式状态；每次创建沙箱时，主要向已经存在的容量分配 microVM，而不是为每个沙箱重新走一遍普通 Pod 创建与调度路径。[R14]

业务通过已构建成功的模板创建环境，例如：

```python
# 示例：在异步函数中调用。
# connection_config 必须指向已正确部署 Fast Sandbox 的 Server。
sandbox = await Sandbox.create_from_template(
    "<已构建成功的模板 ID>",
    connection_config=connection_config,
)
```

请求中的 `templateId` 触发后端分派，不是靠修改容器路径的 `secure_runtime.type` 完成。[R05] · [R21] · [R41]

### 8.3 Fast Sandbox 内部也有运行时接口

除了 OpenSandbox Server 的 Python `SandboxService`，fast-sandbox 内部还定义了 Go 运行时契约，例如：

```text
internal/runtime/contract/sandbox_runtime.go
```

其中包含 `EnsureSandbox`、`InspectSandbox`、`DeleteSandbox` 等操作。[R22]

这是更靠近 microVM 管理的抽象层，不应与 Server 的生命周期接口混为一谈，也不能由接口名称推断所有后端具备完全相同的检查点和恢复语义。

### 8.4 最底层会启动本地 Firecracker 进程

源码位置：

```text
internal/runtime/firecracker/launcher.go
```

`ExecProcessRunner` 使用 Go 的进程启动接口：

```go
command := exec.Command(name, args...)
```

根据配置，启动目标可以是 `firecracker`，也可以是先建立隔离环境再执行 VMM 的 `jailer`。[R23]

直接启动形态可用下列命令理解：

```bash
# 仅用于理解 VMM 进程启动方式，不是完整沙箱部署脚本。
firecracker --id demo --api-sock /tmp/demo-firecracker.sock
```

**这一步只启动 VMM 进程及其控制接口，不代表完整 VM 和业务环境已经可用。**还需要准备块设备、网络、镜像或快照，再通过 API 配置或恢复 microVM。[R23] · [R24]

### 8.5 启动后，通过 Unix Socket 上的 HTTP API 控制

源码位置：

```text
internal/runtime/firecracker/client.go
```

这里使用 Go HTTP client，并将底层连接指向 Unix domain socket，而不是不断执行 `curl` 子进程：[R25]

```go
DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
    return (&net.Dialer{}).DialContext(ctx, "unix", socketPath)
}
```

该 client 涉及的主要 API 包括：

| 操作              | Firecracker API                      |
| ----------------- | ------------------------------------ |
| 配置 CPU 和内存   | `PUT /machine-config`                |
| 配置 guest kernel | `PUT /boot-source`                   |
| 挂载块设备        | `PUT /drives/{drive_id}`             |
| 配置网络设备      | `PUT /network-interfaces/{iface_id}` |
| 冷启动 VM         | `PUT /actions`，动作 `InstanceStart` |
| 加载快照          | `PUT /snapshot/load`                 |
| 暂停或恢复 VM     | `PATCH /vm`                          |
| 创建快照          | `PUT /snapshot/create`               |

这些接口不是每次按表格从上到下全部调用。

**冷启动与快照恢复是不同路径。**在本文所读的快照恢复逻辑中，加载快照必须先于机器、磁盘和网络的普通配置调用；加载后通过 VM 状态接口恢复执行，不是再次发送冷启动 `InstanceStart`。[R25]

```mermaid
sequenceDiagram
    participant O as OpenSandbox Server
    participant F as FastPath / Fastlet
    participant R as Fast Sandbox 运行时层
    participant V as Firecracker 进程
    participant E as guest 内 execd

    O->>F: gRPC 创建沙箱
    F->>F: 分配容量与网络槽位
    F->>R: 请求创建或恢复 microVM
    R->>R: 准备私有磁盘、快照和资源约束
    R->>V: 启动 firecracker 或 jailer
    R->>V: Unix Socket HTTP：加载快照
    R->>V: Unix Socket HTTP：恢复 VM
    V->>E: guest 继续运行
    F->>E: 检查数据面就绪
    E-->>F: 就绪结果
    F-->>O: 生命周期与路由信息
```

官方节点委托架构中，节点本地 Runtime Agent 等组件承接 VM 生命周期管理。集群控制面不需要把 Firecracker 的控制 socket 直接暴露为网络服务。[R09]

### 8.6 两条路径对比

| 维度 | Kata-Firecracker | Fast Sandbox-Firecracker |
| --- | --- | --- |
| OpenSandbox 接入层 | Kubernetes 容器后端 | FastSandboxService |
| 选择方式 | RuntimeClass，例如 `kata-fc` | 模板请求及快照后端分派 |
| 容器运行时集成 | 通过 Kata | 不依赖 Kata 创建 guest |
| VMM 管理者 | Kata runtime | Fast Sandbox 运行时层 |
| 环境准备中心 | Pod / 容器运行时配置 | 模板、Fastlet、SandboxPool、制品 |
| 运维重点 | Kata handler、节点虚拟化与 Pod 调度 | 专门的 microVM 容量、存储、模板和检查点体系 |

两者都使用 Firecracker，但不能用相同的安装清单和容量模型来对待。[R01] · [R09] · [R14]

---

<a id="sec-09"></a>

## 9. 沙箱创建后，用户命令如何执行

### 9.1 创建环境与执行任务，是两条不同链路

生命周期操作主要经过 Server 和后端：

```text
SDK
    → Lifecycle Server
    → SandboxService
    → Docker / Kubernetes / Fast Sandbox
```

正常的用户命令执行主要经过数据面：

```text
SDK
    → 沙箱访问入口
    → execd
    → 沙箱内部用户进程
```

这就是为什么底层隔离方式不同，应用层的 `sandbox.commands.run()` 仍可以基本保持不变。[R02] · [R08]

### 9.2 不是每条命令都重新调用 runtime exec

不应使用下列心智模型：

```text
gVisor 沙箱执行任务
    → OpenSandbox 每次调用 runsc exec

Kata 沙箱执行任务
    → OpenSandbox 每次直接调用 kata-agent

Firecracker 沙箱执行任务
    → OpenSandbox 每次寻找一个 firecracker exec 命令
```

`execd` 在已经建立的隔离环境中创建和管理用户进程，并提供文件、终端和代码上下文等接口。[R08]

### 9.3 不同后端如何获得 execd

| 后端            | execd 的主要准备方式                         |
| --------------- | -------------------------------------------- |
| Docker          | 平台在容器准备阶段放入执行服务及启动逻辑     |
| Kubernetes 容器 | 通过 init container 等机制准备到工作负载环境 |
| Fast Sandbox    | 在模板构建过程中放入 guest 工作环境          |

因此，平台有两套互补的统一机制：[R02] · [R08]

> **SandboxService 统一生命周期；execd 协议统一环境内部的操作能力。**

---

<a id="sec-10"></a>

## 10. 运维选型：先确定能力组合，再部署组件

### 10.1 不要以“安装了多少种 runtime”作为交付目标

正确的起点是业务依赖：

- 是否需要完整 Linux guest 环境和特定系统调用？
- 是否需要平台提供的出站策略与凭证注入？
- 是否需要暂停后保留内存中的对象和进程？
- 是否需要预热降低创建等待？
- 是否已经具备 Kubernetes、KVM 和相应存储运维能力？

这些问题决定应验证的组合，而不是默认所有功能都能叠加使用。[R01] · [R07] · [R14]

### 10.2 三类部署的管理重点

| 方案 | 适合评估的需求 | 运维主要工作 |
| --- | --- | --- |
| Docker + gVisor / Kata | 单机验证、小规模环境、任务兼容性验证 | daemon、runtime 注册、宿主机资源、端口、单机恢复 |
| Kubernetes + gVisor / Kata | 已有集群，希望纳入现有调度和节点管理 | RuntimeClass、节点分组、Controller、Gateway、Pool |
| Kubernetes + Fast Sandbox | 模板化 microVM、预热分配、完整内存状态恢复 | KVM 节点、Fastlet、Runtime Agent、模板与制品存储 |

这不是性能排名，也不是“越复杂越适合生产”。应按业务需求和团队已有能力选择。[R01] · [R14]

### 10.3 兼容性必须提前验证

本文所读的文档明确指出：[R01]

| 组合或功能 | 需要注意的边界 |
| --- | --- |
| gVisor + OpenSandbox nftables Egress sidecar | 当前不兼容；带相应网络策略的创建会被拒绝 |
| gVisor + Kubernetes rootfs 提交式暂停恢复 | 当前不支持该路径 |
| Docker + gVisor 快照 | 需关注 runsc overlay 配置 |
| Kata-Firecracker | 不应假设它与 Kata-QEMU / CLH 在所有能力上完全一致 |
| 原生 Fast Sandbox | 除 VM 能启动外，还需验证模板、存储、容量和恢复兼容性 |

某个 runtime 成功运行 `hello-world`，只证明一项基础能力，不证明整个 Agent 工作流已满足需求。

### 10.4 推荐的决策方式

这是运维建议，不是项目强制流程：

```text
列出实际任务与依赖
    → 排除不兼容组合
    → 选择最少必要的部署方案
    → 完成节点与运行时验证
    → 完成端到端任务验证
    → 再考虑预热、规模化和高阶恢复能力
```

---

<a id="sec-11"></a>

## 11. 配置边界、关键示例与安全注入

### 11.1 配置生效范围表

| 配置或对象 | 主要作用 | 不会自动完成的事情 |
| --- | --- | --- |
| `[runtime]` | 选择 Server 后端与 execd 镜像 | 不安装 Docker，不创建 Kubernetes 集群 |
| `[secure_runtime]` | 指定容器 runtime 名称或 RuntimeClass | 不安装 gVisor / Kata，不创建硬件虚拟化能力 |
| `[kubernetes]` | 指定命名空间、provider、连接与 FastPath 参数等 | 不保证每个节点具备对应 handler |
| RuntimeClass | 映射 runtime handler，设置可选调度约束 | 不在节点上安装二进制 |
| 容器 Pool 模板 | 预先定义 Pod 的运行环境 | 不把已有 Pod 原地转换成另一种运行时 |
| SandboxPool | 定义 Fast Sandbox 容量和放置策略 | 不把容器 Pool 自动转换成 microVM Pool |
| Fast Sandbox 模板 | 准备 guest 工作环境和默认机器配置 | 不等于每次创建时任意重构工作环境 |

配置项及其作用应以目标版本配置参考为准。[R01] · [R03] · [R20] · [R21]

### 11.2 配置文件路径

Server 默认配置文件为：

```text
~/.sandbox.toml
```

可以通过 `SANDBOX_CONFIG_PATH` 或命令行 `--config` 指定其他路径。[R03]

运维应记录**进程实际加载的文件位置**，避免修改了宿主机上的配置，却让容器继续使用另一份挂载文件。

### 11.3 Docker + gVisor 关键配置片段

```toml
[runtime]
type = "docker"
execd_image = "<已验证的 execd 镜像 tag 或 digest>"

[secure_runtime]
type = "gvisor"
docker_runtime = "runsc"

[docker]
network_mode = "bridge"

[ingress]
mode = "direct"
```

这里显式使用 `bridge`，以避免把宿主机网络共享当成理所当然的默认行为。`host` 模式还会带来相同应用端口之间的冲突风险。Docker 模式的数据面应按返回的 direct Endpoint 和实际网络拓扑验收。[R03] · [R26]

**本片段没有包含完整认证、日志、存储和发布端口策略，不能直接视为生产配置。**

### 11.4 Kubernetes + Kata 关键配置片段

```toml
[runtime]
type = "kubernetes"
execd_image = "<已验证的 execd 镜像 tag 或 digest>"

[kubernetes]
namespace = "sandbox-kata"
workload_provider = "batchsandbox"

# Server 在集群外时，按实际需要启用：
# kubeconfig_path = "/etc/opensandbox/kubeconfig"

[secure_runtime]
type = "kata"
k8s_runtime_class = "kata-qemu"
```

`namespace` 指工作负载目标命名空间，不要求与 Server 自身的部署命名空间相同。`k8s_runtime_class` 必须与实际安装的 RuntimeClass 一致。[R03]

### 11.5 配置不能代替凭证管理

生命周期 API Key、Docker daemon 访问凭证、Kubernetes 身份、FastPath 调用身份、Gateway 访问令牌，属于不同的信任边界。[R03] · [R27] · [R28]

生产交付应使用受控的 Secret 或凭证注入机制，不把真实密钥写进可公开分发的 TOML、README、模板示例或版本库。

Server chart 支持从 Kubernetes Secret 注入 `OPENSANDBOX_SERVER_API_KEY` 的部署方式。[R01]

```yaml
# Helm values 中的环境变量片段，字段层级需与所选 chart 版本核对。
server:
  env:
    - name: OPENSANDBOX_SERVER_API_KEY
      valueFrom:
        secretKeyRef:
          name: opensandbox-api-key
          key: api-key
```

这只处理生命周期 API 的一项身份配置，不会自动开启所有数据面和内部组件的认证。

### 11.6 默认值不等于生产策略

配置参考中，网络、认证和自动化功能存在不同默认行为。例如 Egress sidecar 是否被附加，还与创建请求是否带网络策略及所选模式有关。[R03]

因此，“配置了 Egress 镜像”不应直接解释成“所有沙箱已经执行默认拒绝的出站策略”。生产验收必须检查实际行为。

---

<a id="sec-12"></a>

## 12. 部署顺序与依赖关系

### 12.1 Docker 路径

```text
执行宿主机验收
    → Docker 安装与连接验证
    → runtime 安装和注册
    → 独立运行测试
    → Server 配置与凭证
    → 沙箱创建与数据面验收
```

一个容易忽略的问题是：**终端 Docker CLI 和 Server 必须指向同一个 daemon。**CLI context、环境变量和容器内配置不同，可能导致“手工测试成功、Server 创建失败”。[R29]

在与 Server 相同的连接目标下检查：

```bash
docker info --format '{{json .Runtimes}}'

docker inspect <sandbox-container-id> \
  --format '{{.HostConfig.Runtime}}'
```

### 12.2 Kubernetes 路径

官方组件部署顺序为：[R30]

```text
base
    → opensandbox-controller
    → fast-sandbox（启用时）
    → ingress-gateway
    → opensandbox-server
```

但在这些平台组件之前，还需要完成执行节点的 runtime 安装、RuntimeClass 和必要的节点条件验证。

各阶段的意义：

| 阶段           | 主要目的                        |
| -------------- | ------------------------------- |
| 节点与 runtime | 确保目标机器具有实际执行能力    |
| base           | 提供 CRD 与公共资源             |
| Controller     | 管理沙箱声明式对象及其生命周期  |
| Fast Sandbox   | 提供启用 microVM 路径所需的后端 |
| Gateway        | 提供沙箱数据面访问路径          |
| Server         | 对外提供统一生命周期服务        |

### 12.3 configToml 的覆盖行为

当前部署文档说明，Helm values 中的 `configToml` 是**替换完整配置文件**，不是自动深度合并某几个 TOML 字段。[R30]

错误做法的典型形态是：

```yaml
# 不能假设这会自动保留所有原有配置。
configToml: |
  [secure_runtime]
  type = "kata"
```

建议从目标发行版的完整配置生成自己的版本，审阅差异后发布，而不是只填入局部段落。

### 12.4 Fast Sandbox 的额外节点条件

本文所读的架构文档要求关注：[R09]

| 条件                 | 运维关注点                                          |
| -------------------- | --------------------------------------------------- |
| KVM / TUN            | 节点真实具备相应能力，不能只看 Pod 配置声明         |
| Linux 内核           | 满足所用发行版的支持要求；该文档列出内核不低于 5.10 |
| cgroup v2            | 宿主机层级与资源管理要求匹配                        |
| XFS reflink 状态目录 | 文件系统与写时复制能力符合运行时要求                |
| 磁盘和内存余量       | 节点能承受 VM、模板与检查点工作负载                 |
| CPU 身份             | 完整内存检查点的恢复兼容性需要核对                  |
| 节点服务             | Runtime Agent、DART 和相应 DaemonSet 正常           |

Fast Sandbox 节点应按专门的交付标准验收，而不是把普通 Kubernetes 节点简单贴上“支持 Firecracker”的标签。

---

<a id="sec-13"></a>

## 13. 一个平台如何提供多种运行环境

### 13.1 建立清晰的环境方案

可以对业务提供几个明确方案。下面名称是运维设计示例，**不是内置 API 字段**：

| 对外方案 | 组合 | 适用边界 |
| --- | --- | --- |
| `gvisor-compatible` | Kubernetes + gVisor | 已通过系统调用与所需功能兼容性测试的任务 |
| `kata-standard` | Kubernetes + Kata | 需要完整 Linux guest 和相应平台功能的任务 |
| `microvm-resumable` | Fast Sandbox + Firecracker | 需要模板化环境及完整内存检查点的任务 |

运行环境命名应表达可验证的能力，而不是抽象地宣称某个名称“最安全”或“最快”。

### 13.2 多 Server profile 的资源命名与 Gateway

官方文档支持一个集群中部署多个 Server profile。运维应关注：[R01]

- Server chart 与 Gateway chart 使用不同的 `fullnameOverride`，避免固定名称及集群级 RBAC 冲突。
- 按需要设置不同的控制面命名空间和工作负载命名空间。
- 对外启用 Gateway 时，部署与 profile 对应且配置一致的 Gateway。

仅改变 Helm release 名称，不应被假定为一定解决所有固定资源名冲突。

### 13.3 Runtime profile 不等于租户隔离

以下两件事不同：

```text
团队 A 使用 gVisor，团队 B 使用 Kata

团队 A 不能读取、修改或连接团队 B 的沙箱
```

前者是环境选择，后者是身份和授权问题。

多个 Server profile 共用一个工作负载命名空间，可以提供不同运行时入口，但不自动构成租户隔离。需要独立命名空间、受控身份与权限，或正确启用项目的 Kubernetes 多租户能力。[R01] · [R31]

### 13.4 自建统一网关时，路由归属要稳定

业务可以直接选择 Endpoint，也可以由自己的业务网关按环境方案选路。后者属于平台扩展设计，不是这里确认存在的默认 runtime 自动选择器。

建议记录：

```text
sandbox_id
    → 所属平台入口 / profile
    → 工作负载命名空间
    → 后端类型
    → 相关池与模板
```

已有沙箱的续期、删除、暂停和恢复需要回到正确的控制路径，不能只在创建时选路，后续请求再随机发往其他 Server。

---

<a id="sec-14"></a>

## 14. 预热池、模板和容量的运维边界

### 14.1 容器 Pool 与 SandboxPool 不同

| 对象 | 主要服务路径 | 管理对象或作用 |
| --- | --- | --- |
| 容器 `Pool` | Kubernetes 容器后端 | 提前创建并维护可分配的 Pod |
| Fast Sandbox `SandboxPool` | 原生 microVM 后端 | 管理 Fastlet 容量、放置和相关资源策略 |
| Fast Sandbox 模板 | 原生 microVM 后端 | 准备和发布 guest 工作环境制品 |

名字中都有“Pool”，不代表它们能互换或用同一套容量参数描述。[R20] · [R21] · [R32]

### 14.2 预热是把工作前移，不是消除约束

容器 Pool 中的 runtime、卷、sidecar 等 Pod 结构应提前配置；已有 Pod 不会因为 Server 配置变化而自动转换。[R01] · [R20]

Fast Sandbox 的环境则依赖模板构建结果、缓存和可用 Fastlet 容量。创建请求到来前，运维需要确认这些准备已完成。[R21] · [R32]

### 14.3 至少验收三个独立状态

```text
工作环境制品可用
    ≠
节点条件合格
    ≠
当前有可分配容量
```

例如模板已构建成功，不等于目标节点已缓存模板；节点正常，也不等于池内还有可分配槽位。

### 14.4 Pool 或模板选择应受控

对于承诺“某类入口只能创建指定隔离级别环境”的平台，应同时检查：

- Server profile 的配置。
- 可被选择的 Pool 和模板。
- 最终实际分配结果。

不能只检查 `[secure_runtime]`，就认为所有预热或模板请求自然遵循同一隔离策略。这是基于多条创建路径提出的运维准入建议。[R01] · [R05] · [R20]

---

<a id="sec-15"></a>

## 15. 网络与认证：控制面可用不等于数据面可用

### 15.1 三个网络方向

```mermaid
flowchart LR
    CLIENT["业务客户端"]
    SERVER["Lifecycle Server"]
    GATE["数据面入口：Direct Endpoint 或 Gateway"]
    EXECD["沙箱内 execd / 应用端口"]
    EG["启用后的 Egress / 凭证代理"]
    EXT["外部服务"]

    CLIENT -->|"创建、查询、续期、销毁"| SERVER
    CLIENT -->|"命令、文件、终端、应用访问"| GATE
    GATE --> EXECD
    EXECD -->|"工作负载出站请求"| EG
    EG --> EXT
```

图中 Egress 路径表示已正确启用相应功能的情况，不表示所有部署默认都经过该组件。[R03] · [R08] · [R33]

### 15.2 常见现象：创建成功，但命令执行超时

可能出现：

```text
API 接受创建请求
    → 沙箱进入 Running
    → SDK 无法连接 execd
```

这时需要检查返回 Endpoint、DNS、TLS、Gateway 路由、代理超时和客户端网络，而不能直接归因于 runtime 没启动。Kubernetes Gateway 也会区分没有就绪上游与上游传输失败等情况。[R33]

### 15.3 认证至少分三层

| 层次         | 要保护的操作或连接                      |
| ------------ | --------------------------------------- |
| 生命周期 API | 创建、删除、查询、续期等平台管理操作    |
| 沙箱数据面   | execd、终端、文件、应用服务访问         |
| 内部控制链路 | Server / Gateway 到 FastPath 等组件调用 |

Server API Key 不自动等价于所有数据面和内部链路都已受保护。[R03] · [R27] · [R28]

`secureAccess` 有后端适用边界；Fast Sandbox 的内部 TLS 和调用身份也应按对应指南单独配置。当前文档中，FastPath 认证默认关闭，不能仅因为流量位于集群内就忽略风险。[R03] · [R28]

### 15.4 入站路由不是入站授权

某个通配域名或路由头能够找到沙箱，只说明路由可达，不代表请求已经认证。配置参考也明确提示，特定 Fast Sandbox 无签名 wildcard 路径本身不提供客户端认证，需要网络隔离或前置认证代理等保护。[R03]

运维验收应包含“没有授权信息时访问被拒绝”，不能只验证“带正确地址时能访问成功”。

### 15.5 管理凭证不能进入用户工作负载

Docker socket、Kubernetes 管理凭证、Runtime Agent 控制接口和 Firecracker API socket 都应保留在平台管理边界内。

尤其是 Docker daemon 的访问权属于高权限管理能力，不应为了让 Agent 执行普通命令，就把它挂入沙箱。[R29]

### 15.6 出站限制需要做负向测试

建议同时验证：

```text
允许的目标能访问
禁止的目标被拒绝
受限端口不可达
凭证注入只对符合规则的目标生效
未授权请求不能使用真实凭证
```

这些是测试目标，不表示所有后端都支持同一网络控制方案。gVisor 与当前 Egress sidecar 的限制应在部署方案阶段排除或使用经验证的替代控制。[R01] · [R34]

---

<a id="sec-16"></a>

## 16. 上线验收：从节点到端到端任务

### 16.1 不以 Server 的健康检查作为验收终点

生命周期 Server、runtime、数据面、认证和状态恢复分别由不同组件完成。仅证明 Server 进程健康，不能证明整个服务可用。[R02] · [R08] · [R33]

建议按以下层次验收：

| 验收层 | 要证明的事情 | 需要留下的证据 |
| --- | --- | --- |
| 节点能力 | runtime 和虚拟化条件真实可用 | 节点安装记录、独立运行结果 |
| 配置引用 | Server 指向正确后端、RuntimeClass 和命名空间 | 生效配置、连接目标、对象检查 |
| 生命周期 | 创建、查询、续期、销毁正常 | 请求记录、最终状态、资源回收结果 |
| 执行面 | 命令、文件、终端与应用端口可用 | 实际任务日志、文件校验、连接结果 |
| 入站授权 | 未授权访问被拒绝 | 正向和负向认证测试 |
| 出站限制 | 实际允许与拒绝行为符合策略 | 允许目标与禁止目标测试结果 |
| 资源管理 | 超限行为和清理机制符合预期 | 资源指标、退出原因、剩余资源检查 |
| 状态恢复 | 保留的状态符合后端语义 | 文件、进程或内存状态的恢复验证 |

这是建议的验收组织方式，不是项目默认已经为每个部署自动完成的检查清单。

### 16.2 Docker 验证

```bash
# 确认 CLI 与 Server 指向相同 daemon 后再执行。
docker info --format '{{json .Runtimes}}'

docker inspect <sandbox-container-id> \
  --format '{{.HostConfig.Runtime}}'
```

除了输出 runtime 名称，还应确认实际任务能运行，并检查需要的网络和快照功能。[R01]

### 16.3 Kubernetes 验证

```bash
kubectl get runtimeclass

kubectl get pods -n sandbox-kata \
  -o custom-columns='NAME:.metadata.name,NODE:.spec.nodeName,RUNTIME:.spec.runtimeClassName,PHASE:.status.phase'

kubectl describe pod -n sandbox-kata <pod-name>
```

`runtimeClassName` 表示声明使用的运行时。判断实际是否成功，仍要结合 Pod 状态、事件、节点 handler 配置和日志。[R11]

对于预热 Pool，还应确认最终分配的 Pod 来自符合要求的 Pool 模板，而不是仅检查新建请求的 Server 配置。[R01] · [R20]

### 16.4 建议至少完成一个真实任务闭环

测试任务应包括：

```text
创建沙箱
    → 等待数据面就绪
    → 上传或写入文件
    → 执行真实依赖与命令
    → 读取结果
    → 访问需要的应用端口
    → 删除或让其过期
    → 检查资源是否回收
```

用真实依赖替代仅运行 `echo`，才能更早发现系统调用、文件系统、网络和包安装等兼容性问题。

### 16.5 暂停恢复测试必须区分文件与内存

分别测试：

```text
写入文件
    → 暂停与恢复
    → 文件是否仍然存在？

创建内存对象或启动状态进程
    → 暂停与恢复
    → 原内存与进程是否仍然连续？
```

后一项不能用“文件还在”代替。不同后端的能力应参照暂停恢复语义表。[R07] · [R37]

---

<a id="sec-17"></a>

## 17. 日常容量、监控与生命周期管理

### 17.1 不只监控 Server CPU

建议围绕以下边界建立仪表板和告警：

| 层面 | 重点指标 | 用途 |
| --- | --- | --- |
| 生命周期 API | 创建成功率、错误率、响应时延 | 判断入口与控制操作是否正常 |
| 创建与分配 | 排队时间、首次可执行时间、池耗尽 | 区分请求已接受与实际可运行 |
| 预热容量 | 空闲 Pod / 槽位、补充速度、分配失败 | 判断预热是否满足需求 |
| 执行节点 | CPU、内存、OOM、磁盘余量、节点状态 | 防止节点饱和影响沙箱 |
| 数据面 | 命令延迟、文件传输、Gateway 错误 | 判断运行中的任务是否可用 |
| 出站控制 | 拒绝计数、代理错误、策略更新结果 | 发现误配与异常访问 |
| 模板与快照 | 构建失败、缓存、制品发布和恢复时长 | 判断 microVM 创建与恢复依赖是否健康 |

OpenSandbox 提供跨 Server、Controller、execd、Ingress、Egress 等组件的遥测能力；具体指标名称与启用方式应查阅所选版本。[R35]

### 17.2 分开记录“创建请求返回”和“第一次可执行”

建议为创建过程区分：

```text
请求被接受
    → 工作环境分配完成
    → execd 就绪
    → 第一条业务命令成功
```

这些阶段可以受 API、调度、镜像、缓存、网络与应用初始化分别影响。不要把 API ACK 延迟当作完整任务启动延迟。[R02] · [R14]

### 17.3 容器 Pool 的容量

至少区分：

- 已启动但尚未分配的预热 Pod。
- 已被业务占用的 Pod。
- 池的总规模与补充速度。

预热减少请求到来后的启动工作，但会持续占用一定资源。池耗尽时是否排队、超时或失败，应根据实际配置和任务需求制定策略。[R03] · [R20]

### 17.4 Fast Sandbox 的容量

除了 Fastlet 数量和可分配 VM 槽位，还要关注节点内存、磁盘、模板缓存和检查点操作带来的资源消耗。[R09] · [R32]

不要把“配置允许多少个 VM”直接当成“真实任务能稳定运行多少个 VM”。应使用代表性工作负载验证资源峰值和并发行为。

### 17.5 生命周期上限、命令超时和闲置回收不是同一个设置

| 概念                     | 主要控制对象                 |
| ------------------------ | ---------------------------- |
| 沙箱过期时间 `expiresAt` | 整个工作环境的生命周期       |
| 命令执行超时             | 单次执行请求                 |
| 闲置暂停或回收           | 根据活动情况控制资源使用     |
| 创建请求 timeout 上限    | 限制创建时指定的初始存活时间 |
| 业务总时长 / 成本限制    | 平台或业务层的额外政策       |

当前配置中的 `max_sandbox_timeout_seconds` 限制创建请求的 timeout，**不自动限制后续续期或累计存活时长**。[R03] · [R36]

要控制资源成本，应把续期权限、最大累计使用时长、租户并发容量和清理机制分别设计，不能把一个创建参数误当成完整预算策略。

### 17.6 定期检查资源清理

建议定期核对：

```text
生命周期记录
    ↔ 容器 / Pod / Sandbox CR
    ↔ 节点上实际运行资源
    ↔ 关联的快照与制品
```

这里是运维核对建议，不要求通过危险的全局清理命令处理差异。发现资源遗留时，应先明确归属，再按项目支持的删除和清理路径处理。

---

<a id="sec-18"></a>

## 18. 暂停、快照、恢复与持久化语义

### 18.1 统一方法名，不代表统一资源行为

| 后端 | 主要暂停方式 | 内存和进程 | 是否回收原计算环境 |
| --- | --- | --- | --- |
| Docker | 原地冻结容器进程 | 原进程状态保留 | 不应按释放原容器资源计算 |
| Kubernetes BatchSandbox | rootfs 提交后删除 Pod | 通常重新启动进程；不能默认保留内存 | 释放 Pod |
| Fast Sandbox | 完整检查点保存 guest 状态并释放 microVM | Full checkpoint 可保留内存和 VM 状态 | 释放相应运行槽位 |

这是本文所读的主要路径。容器侧存在特定可选 VMState 合约等情况，不能据此把所有 Kubernetes 容器沙箱都视作完整内存恢复。[R07]

### 18.2 文件还在，不代表任务连续

以下状态属于不同层：

```text
磁盘上的项目文件
Shell 的当前目录与环境
解释器内的变量和对象
后台服务的进程状态
外部连接和远端系统状态
```

只保存 rootfs 的恢复，不能承诺解释器变量或后台进程连续。即使恢复了 VM 内存，业务也应测试外部连接和依赖的恢复行为，不能把 VM 状态恢复等同于外部世界也同步回退。

最后一点是运维与应用设计上的推论，而不是某个统一 API 提供的事务保证。

### 18.3 Full checkpoint 与 rootfs-only snapshot

| 类型 | 主要保留内容 | 运维关注点 |
| --- | --- | --- |
| Full checkpoint | 文件系统、guest 内存、VM 状态 | CPU 身份兼容、制品完整性、恢复所需资源 |
| Rootfs-only snapshot | 磁盘及相关元数据 | 恢复后冷启动，不保留原进程内存 |

Fast Sandbox 对这些路径有不同约束。恢复目标的 CPU、节点能力、模板与制品状态需要符合实际版本要求。[R09] · [R37]

### 18.4 挂载卷需要独立考虑

容器 rootfs 快照不自动代表所有挂载卷都进入同一快照。业务持久化卷、对象存储和外部数据库需要自己的备份与恢复策略。[R07]

### 18.5 恢复后重新解析 Endpoint

暂停恢复可能改变底层工作环境或网络位置。客户端应通过项目支持的恢复和 Endpoint 解析流程重新建立连接，不应永久缓存某个 Pod IP 或旧端口。[R02] · [R07]

---

<a id="sec-19"></a>

## 19. 变更、升级与运行时迁移

### 19.1 把 runtime 切换当成环境迁移

从 gVisor 改为 Kata，建议先部署和验证新环境，再逐步将新任务切换过去，而不是直接修改旧入口配置并假设所有已有沙箱同步变化。

```mermaid
flowchart LR
    A["准备新节点与 runtime"]
    B["创建新 RuntimeClass / Pool / 模板"]
    C["部署新 Server 配置或新入口"]
    D["端到端验收"]
    E["新任务逐步切换"]
    F["旧任务结束或按支持路径迁移"]
    G["回收旧环境"]

    A --> B --> C --> D --> E --> F --> G
```

这是建议的运维流程。其依据是已有 Pool Pod、模板和 VM 状态并不会因 Server 配置变化而自动转换。[R01] · [R20] · [R21]

### 19.2 保留旧沙箱的管理入口

切换新任务流量后，旧沙箱仍可能需要：

```text
查询状态
续期
获取日志
暂停 / 恢复
删除与回收
```

在旧环境清空前，不应提前移除它的生命周期入口、必要凭证或 Gateway 路由。

### 19.3 版本固定要覆盖整条链路

建议记录并管理：

| 组件层       | 典型版本对象                                   |
| ------------ | ---------------------------------------------- |
| 平台         | Server、Controller、Gateway、Egress、execd     |
| 容器基础设施 | Docker / containerd、runsc、Kata shim          |
| VM 环境      | hypervisor、guest kernel、模板                 |
| Fast Sandbox | FastPath、Fastlet、Runtime Agent、相关制品组件 |

这是一项变更管理建议。不同组件具备何种跨版本兼容保证，应以目标发行版为准，不能假设任意版本混搭可用。

生产镜像应采用经过验证的固定版本或 digest，并保留测试记录，而不是依赖滚动变化的 `latest`。

### 19.4 节点维护需要区分后端

普通容器 Pod 的迁移、Kata VM 的生命周期、Fastlet 承载的多个 microVM，具有不同的故障影响范围。

不要默认一次 Kubernetes 节点排空就能无损保留所有内存状态。维护前应明确：

```text
是否允许任务终止？
是否必须提前创建检查点？
检查点能否在目标节点恢复？
执行节点上是否仍有归属不明的资源？
```

这些是根据后端状态语义提出的运维检查项。[R07] · [R09] · [R37]

### 19.5 回滚也要设计状态兼容性

回滚不只是把 Server 镜像改回旧 tag。还要检查新模板、新检查点和目录元数据是否可被回滚后的版本正确识别。

对于没有明确兼容承诺的组合，应先在测试环境完成恢复验证，再发布变更。

---

<a id="sec-20"></a>

## 20. 高可用、故障恢复与备份

### 20.1 多副本不自动等于完整高可用

本文所读的官方文档说明：

- Lifecycle Server 以 single-active 为基础设计。PostgreSQL 能提供持久目录元数据，并支持特定公共快照协调场景，但不等于所有生命周期操作已具备通用多副本负载均衡 HA。[R02]
- FastPath 也有单活约束，控制面恢复与执行节点故障应分别分析。[R38]

因此，不能只设置 `replicas: 3` 就宣布整体平台具备完整高可用。

### 20.2 区分故障域

| 故障域              | 主要关注点                           |
| ------------------- | ------------------------------------ |
| Lifecycle Server    | 新的创建、查询、续期、删除等控制操作 |
| Gateway             | 运行中沙箱的数据面可访问性           |
| Kubernetes 控制链路 | 对象操作、调度与状态更新             |
| FastPath            | Fast Sandbox 的分配和控制操作        |
| 执行节点 / Fastlet  | 该节点或容量单元上的实际运行沙箱     |
| 制品存储            | 模板、检查点、克隆和恢复能力         |
| 目录数据库          | 模板与快照元数据等 Server 管理记录   |

这是故障分析框架，不代表每个组件失效都只影响表中一项。应通过演练验证真实依赖和退化行为。[R02] · [R09] · [R33] · [R38]

### 20.3 活跃沙箱不主要以 Server 数据库表为事实来源

官方架构说明：容器或 Kubernetes CRD 是活跃沙箱状态的事实来源；Server 数据库主要保存快照、模板等目录元数据。[R02]

因此，数据库恢复成功，不等于所有运行环境也自动恢复。

### 20.4 备份范围

| 对象                   | 为什么需要备份或重建方案             |
| ---------------------- | ------------------------------------ |
| Server 与 Helm 配置    | 重建连接目标、运行环境方案和组件参数 |
| 凭证与密钥             | 恢复认证、制品访问及相关信任关系     |
| 目录数据库             | 恢复模板与快照元数据                 |
| Kubernetes 声明式状态  | 恢复运行对象、池和策略的管理视图     |
| 模板与检查点制品       | 提供实际恢复数据，不能只保留目录条目 |
| 持久化卷与外部业务数据 | 承担不包含在 rootfs 快照内的业务状态 |

Fast Sandbox 的模板和检查点有独立的制品存储路径，因此应联合考虑元数据和制品的恢复一致性。[R02] · [R39]

### 20.5 恢复目标应分开定义

建议至少定义：

```text
控制面恢复目标
数据面重新可达目标
执行节点故障后的任务处理策略
检查点恢复目标
业务数据可接受的丢失范围
```

这些属于平台运营承诺，不是统一 SDK 方法天然提供的保证。

---

<a id="sec-21"></a>

## 21. 常见故障的定位路径

下面的表格结合官方故障说明与前文架构边界整理。排查顺序是建议，不是穷举所有原因。[R01] · [R03] · [R09] · [R33]

| 现象 | 优先检查 | 常见误区 |
| --- | --- | --- |
| Server 提示 runtime 不存在 | 实际连接的 Docker daemon、已注册 runtime 名称 | 只检查另一套 Docker context |
| RuntimeClass 存在，但 Pod 卡在 ContainerCreating | 节点 handler、shim、KVM、Pod 事件 | 认为创建 RuntimeClass 就安装好了 runtime |
| 手动 Docker 测试成功，OpenSandbox 失败 | Server 连接目标、环境变量、权限、实际配置文件 | 把宿主机 CLI 环境当成 Server 环境 |
| 配置改为 Kata，池里仍分配旧 runtime Pod | Pool 模板与已有 Pod | 认为 Server 配置会重写预热 Pod |
| gVisor 下带 networkPolicy 的创建被拒绝 | Egress 兼容性矩阵 | 把不支持的组合当成偶发网络故障 |
| 沙箱 Running，但 commands.run 超时 | Endpoint、Gateway、DNS、TLS、路由与客户端网络 | 只检查生命周期 API 健康 |
| Gateway 返回没有就绪上游的错误 | 上游就绪状态、路由与实际工作负载 | 立即重装 runtime |
| Fast Sandbox 模板 Ready，但创建失败 | Fastlet 容量、节点条件、制品可用性与缓存 | 把模板成功视为所有条件已满足 |
| Full checkpoint 在另一节点恢复失败 | CPU 身份、节点能力、制品与版本兼容性 | 认为所有 KVM 节点可任意互换 |
| 暂停后容量没有按预期下降 | 后端暂停语义，尤其 Docker 冻结方式 | 把 pause 统一理解为释放资源 |
| 文件恢复了，但 Python 变量丢失 | rootfs-only 与 Full checkpoint 的区别 | 用文件持久化代替内存连续性验收 |
| 增加 Server 副本后控制操作异常 | 当前单活约束及发布拓扑 | 把 replicas 数量当成 HA 能力 |
| 到期任务仍长期占用资源 | 续期规则、累计时长政策、清理和实际资源归属 | 认为创建 timeout 上限限制了总生命周期 |

### 排障时建议先问五个问题

1. 请求实际进入了哪个 Server profile？
2. 这个 Server 当前连接哪个后端和命名空间？
3. 沙箱最终落在哪个节点、Pool 或 Fastlet？
4. 失败发生在生命周期、启动、数据访问还是任务内部？
5. 所需功能在这个后端组合中是否受支持？

这五个问题通常比反复修改同一个 runtime 名称更能缩小排查范围。

---

<a id="sec-22"></a>

## 22. 运维交付标准与分阶段落地建议

### 22.1 每个运行环境应有一份配置档案

以下是运维交付模板，不是要求新增某个 OpenSandbox CRD：

| 项目       | 应记录内容                                                 |
| ---------- | ---------------------------------------------------------- |
| 环境名称   | 对业务提供的方案名称及用途                                 |
| 后端与隔离 | Docker / Kubernetes / Fast Sandbox；实际 runtime           |
| 执行位置   | 集群、命名空间、节点组、RuntimeClass、Pool / SandboxPool   |
| 软件版本   | Server、Controller、execd、runtime、guest kernel、模板版本 |
| 工作环境   | 镜像来源、模板构建流程、允许的依赖与规格                   |
| 资源规则   | 单沙箱限制、池容量、租户并发、生命周期与续期规则           |
| 入站保护   | 生命周期认证、数据面认证、TLS、Gateway 方式                |
| 出站保护   | 网络策略、允许目标、凭证注入范围                           |
| 状态承诺   | 文件持久化范围、暂停是否保留内存、恢复限制                 |
| 故障处理   | 节点失效处理、检查点恢复、人工介入方式                     |
| 运维目标   | 创建成功率、首次可执行时延、恢复与回收目标                 |
| 验证证据   | runtime 实际检查、端到端测试和故障演练结果                 |

其价值是把“支持 Kata”转化为可验证的承诺：

> 哪些节点支持、哪些版本支持、哪些功能可用、能承载多少、如何访问、失败后怎样恢复。

### 22.2 建议分阶段落地

**阶段一：证明最小链路。**

只选择一种后端和运行环境，完成创建、执行、文件传输、访问、销毁的闭环，并确认最终实际 runtime。

**阶段二：补齐安全与资源边界。**

配置并验证身份、入口保护、出站策略、租户隔离、资源上限和清理行为。确认选择的 backend 支持所需功能。[R01] · [R27] · [R31]

**阶段三：引入预热和容量管理。**

通过真实任务测量启动等待和容量，逐步启用 Pool 或 SandboxPool，建立空闲容量与饱和告警。[R20] · [R32] · [R35]

**阶段四：验证恢复与变更。**

根据业务需要启用快照、暂停和恢复，并演练节点维护、版本升级、回滚与备份恢复。[R07] · [R37] · [R38]

这是一种降低排错复杂度的实施建议，不是必须按四次独立发布执行。

### 22.3 不建议一开始同时引入所有复杂度

同时启用多个 runtime、多租户、复杂网络代理、预热池、自动暂停和跨节点恢复，会显著增加故障定位维度。

更可控的方式是每次增加一项能力，都保留可复现的验收结果，再把它纳入对业务的服务承诺。

---

<a id="sec-23"></a>

## 23. 常见问题与最终心智模型

### Q1：OpenSandbox Server 部署在 Kubernetes 中，就一定使用 Kubernetes 创建沙箱吗？

不能仅根据 Server 的部署位置判断。应检查 `runtime.type`、连接目标和完整拓扑。部署位置是控制面运行位置，后端配置才决定它请求哪套执行基础设施。[R02] · [R03]

### Q2：修改 secure_runtime 后，已有沙箱会自动切换吗？

不能这样理解。该配置主要影响对应创建路径；已有容器、Pod 和预热池不会因为配置变化就原地转换为另一种隔离实现。[R01]

### Q3：同一 Kubernetes 集群能运行多种 runtime 吗？

可以通过不同 RuntimeClass 和节点配置支持，但 OpenSandbox 对业务如何开放选择，还取决于 Server profile、Pool、模板和准入规则。[R01] · [R11]

### Q4：OpenSandbox 是直接执行 runsc 和 kata-runtime 吗？

主要接入路径不是这样。它使用 Docker API 或 Kubernetes API，由下层基础设施调用相应 runtime。[R13] · [R16] · [R19]

### Q5：原生 Firecracker 路径有没有本地进程调用？

有。fast-sandbox 的启动器会使用进程接口启动 Firecracker 或 jailer，再通过 Unix Socket HTTP API 控制 VM。这个工作位于 Fast Sandbox 的运行时层，而非业务 SDK 或一般生命周期 API 路由中。[R23] · [R25]

### Q6：secure_runtime.type = firecracker 是否启用 Fast Sandbox？

不是。本文所读的默认映射是 Kubernetes `kata-fc`。Fast Sandbox 使用独立组件、容量池和模板请求分派。[R01] · [R05] · [R13]

### Q7：为什么不同 runtime 可以用相同的 commands.run？

因为用户执行能力主要由沙箱内 `execd` 的协议提供，生命周期则由 `SandboxService` 统一。执行命令不需要每次由 OpenSandbox 重新拼装不同 runtime 的 exec 命令。[R08] · [R12]

### Q8：配置了安全运行时，就完成生产安全了吗？

没有。还需验证认证、数据面访问、出站策略、凭证管理、租户边界和资源限制。运行时隔离是其中一个边界，不是全部安全控制。[R01] · [R27] · [R31] · [R34]

### Q9：默认 execd init 模式是否表示进程 hardening 全部开启？

不是。当前配置参考区分 `execd_run_as_init` 与额外 hardening；后者需要显式配置。不能把进程监督或 PID 1 角色等同于所有权限限制都已启用。[R03] · [R40]

### Q10：使用 PostgreSQL 并增加副本，是否完成 HA？

不能这样推导。数据库持久化与生命周期服务的多副本协调是不同问题，应遵守对应版本的 single-active 设计和支持范围。[R02] · [R38]

### 最终心智模型

```text
运维交付可运行的节点与基础设施
    ↓
注册并验证 runtime / RuntimeClass
    ↓
配置 Server、身份、Gateway、Pool 和模板
    ↓
OpenSandbox 通过 SandboxService 管理环境生命周期
    ↓
Docker / Kubernetes / Fast Sandbox 创建实际隔离环境
    ↓
execd 提供统一的命令、文件、终端和代码执行接口
    ↓
业务在已部署、已验证、已授权的环境中工作
```

把项目压缩成一句话：

> **OpenSandbox 不只是把三种隔离工具包装成 API，而是把预先准备好的执行基础设施，组织成具有统一生命周期、执行协议、访问边界和运维规则的沙箱服务。**

---

<a id="sec-24"></a>

## 24. 源码阅读路径与参考资料

### 24.1 优先阅读这些实现位置

| 顺序 | 文件 | 重点问题 |
| --- | --- | --- |
| 1 | `server/opensandbox_server/services/sandbox_service.py` | 生命周期抽象包含什么，不包含什么？ |
| 2 | `server/opensandbox_server/services/factory.py` | Server 如何实例化后端？ |
| 3 | `server/opensandbox_server/services/composite_service.py` | 容器与 Fast Sandbox 如何分派？ |
| 4 | `server/opensandbox_server/services/runtime_resolver.py` | 配置如何映射成 runtime / RuntimeClass 名称？ |
| 5 | `server/opensandbox_server/services/docker/container_ops.py` | runtime 如何传入 Docker Engine API？ |
| 6 | `server/opensandbox_server/services/k8s/batchsandbox_provider.py` | RuntimeClass 如何写入 Pod 模板？ |
| 7 | `fast-sandbox/internal/runtime/contract/sandbox_runtime.go` | microVM 后端内部抽象如何定义？ |
| 8 | `fast-sandbox/internal/runtime/firecracker/launcher.go` | 谁启动 Firecracker / jailer？ |
| 9 | `fast-sandbox/internal/runtime/firecracker/client.go` | 如何使用 Unix Socket HTTP 控制 VM？ |

最后三项的 `fast-sandbox/` 表示仓库名，不是 OpenSandbox 仓库内的子目录。

### 24.2 来源索引

| 编号 | 来源 | 主要支持内容 |
| --- | --- | --- |
| [R01] | OpenSandbox — Secure Container Runtime | 安全运行时配置、兼容性、节点前提、多 profile 和 Pool 限制 |
| [R02] | OpenSandbox — Lifecycle Server | 生命周期分层、状态来源、目录持久化、single-active 设计 |
| [R03] | OpenSandbox — Server Configuration Reference | TOML 字段、环境变量、默认行为和后端限制 |
| [R04] | OpenSandbox — `services/factory.py` | Docker / Kubernetes 后端实例化 |
| [R05] | OpenSandbox — `services/composite_service.py` | templateId、快照后端和 fsb ID 的分派 |
| [R06] | Kata Containers — Architecture | shim、hypervisor、kata-agent 与通信关系 |
| [R07] | OpenSandbox — Pause & Resume | 不同后端的暂停、状态保留和恢复差异 |
| [R08] | OpenSandbox — execd | 沙箱内部执行协议及运行方式 |
| [R09] | OpenSandbox — Fast Sandbox Firecracker | 节点条件、Runtime Agent、Fastlet 与 microVM 网络边界 |
| [R10] | Docker — Alternative Container Runtimes | runtime 注册、containerd shim 集成 |
| [R11] | Kubernetes — RuntimeClass | 名称、handler、节点调度与资源语义 |
| [R12] | OpenSandbox — `services/sandbox_service.py` | 生命周期抽象接口 |
| [R13] | OpenSandbox — `services/runtime_resolver.py` | 默认映射与启动校验 |
| [R14] | OpenSandbox — Fast Sandbox Overview | 原生 microVM 集成与整体边界 |
| [R15] | gVisor — Docker Quick Start | runsc 与 Docker 的接入方式 |
| [R16] | OpenSandbox — `docker/container_ops.py` | HostConfig.Runtime 与 Docker SDK 调用 |
| [R17] | gVisor — OCI Quick Start | 使用 OCI bundle 直接运行 runsc |
| [R18] | gVisor — containerd Quick Start | containerd 与 runsc shim 配置 |
| [R19] | OpenSandbox — `k8s/batchsandbox_provider.py` | Pod 模板与 RuntimeClass 写入 |
| [R20] | OpenSandbox — Kubernetes Controller | BatchSandbox、Pool 与声明式控制 |
| [R21] | OpenSandbox — Fast Sandbox Templates | 模板构建、制品与创建约束 |
| [R22] | fast-sandbox — `runtime/contract/sandbox_runtime.go` | 内部运行时接口 |
| [R23] | fast-sandbox — `runtime/firecracker/launcher.go` | Firecracker / jailer 的本地进程启动 |
| [R24] | Firecracker — Getting Started | VMM 进程、API 和 VM 配置的关系 |
| [R25] | fast-sandbox — `runtime/firecracker/client.go` | Unix Socket HTTP、冷启动与快照接口 |
| [R26] | OpenSandbox — Single-Host Network | Docker 网络与直接 Endpoint |
| [R27] | OpenSandbox — Secure Access | 数据面访问保护及适用范围 |
| [R28] | OpenSandbox — Fast Sandbox System Auth | 内部调用身份与 TLS |
| [R29] | Docker — Protect the Docker Daemon Socket | daemon 连接、权限与凭证保护 |
| [R30] | OpenSandbox — Kubernetes Deployment | 组件部署顺序与 Helm 配置行为 |
| [R31] | OpenSandbox — Multi-Tenancy | 租户身份与命名空间边界 |
| [R32] | OpenSandbox — Fast Sandbox Scheduling | Fastlet 选择、资源池与容量分配 |
| [R33] | OpenSandbox — Ingress | Endpoint、Gateway 和数据面路由 |
| [R34] | OpenSandbox — Credential Vault | 外联凭证注入与控制边界 |
| [R35] | OpenSandbox — Telemetry | 组件遥测与观测边界 |
| [R36] | OpenSandbox — Configuration Guide | 生命周期和运行配置 |
| [R37] | OpenSandbox — Fast Sandbox Checkpoints | Full / rootfs-only 与恢复限制 |
| [R38] | OpenSandbox — Fast Sandbox HA | 单活与故障恢复边界 |
| [R39] | OpenSandbox — Fast Sandbox Storage | 模板、检查点和制品存储 |
| [R40] | OpenSandbox — Privilege Reduction | execd hardening 与实际生效边界 |
| [R41] | fast-sandbox — Repository README | 集成使用方式与模板调用示例 |

[R01]: https://open-sandbox.ai/guides/secure-container
[R02]: https://open-sandbox.ai/architecture/control-plane/server
[R03]: https://github.com/opensandbox-group/OpenSandbox/blob/main/server/configuration.md
[R04]: https://github.com/opensandbox-group/OpenSandbox/blob/e64084825d9c919044de6ece4b8e1ac2ac125d46/server/opensandbox_server/services/factory.py
[R05]: https://github.com/opensandbox-group/OpenSandbox/blob/e64084825d9c919044de6ece4b8e1ac2ac125d46/server/opensandbox_server/services/composite_service.py
[R06]: https://github.com/kata-containers/kata-containers/blob/main/docs/design/architecture/README.md
[R07]: https://open-sandbox.ai/guides/pause-resume
[R08]: https://open-sandbox.ai/architecture/data-plane/execd
[R09]: https://open-sandbox.ai/architecture/fast-sandbox/firecracker
[R10]: https://docs.docker.com/engine/daemon/alternative-runtimes/
[R11]: https://kubernetes.io/docs/concepts/containers/runtime-class/
[R12]: https://github.com/opensandbox-group/OpenSandbox/blob/e64084825d9c919044de6ece4b8e1ac2ac125d46/server/opensandbox_server/services/sandbox_service.py
[R13]: https://github.com/opensandbox-group/OpenSandbox/blob/e64084825d9c919044de6ece4b8e1ac2ac125d46/server/opensandbox_server/services/runtime_resolver.py
[R14]: https://open-sandbox.ai/architecture/fast-sandbox/
[R15]: https://gvisor.dev/docs/user_guide/quick_start/docker/
[R16]: https://github.com/opensandbox-group/OpenSandbox/blob/e64084825d9c919044de6ece4b8e1ac2ac125d46/server/opensandbox_server/services/docker/container_ops.py
[R17]: https://gvisor.dev/docs/user_guide/quick_start/oci/
[R18]: https://gvisor.dev/docs/user_guide/containerd/quick_start/
[R19]: https://github.com/opensandbox-group/OpenSandbox/blob/e64084825d9c919044de6ece4b8e1ac2ac125d46/server/opensandbox_server/services/k8s/batchsandbox_provider.py
[R20]: https://open-sandbox.ai/architecture/control-plane/operator
[R21]: https://open-sandbox.ai/architecture/fast-sandbox/templates
[R22]: https://github.com/opensandbox-group/fast-sandbox/blob/b79605a3338a431a73e8f231ee6898073c3d551d/internal/runtime/contract/sandbox_runtime.go
[R23]: https://github.com/opensandbox-group/fast-sandbox/blob/b79605a3338a431a73e8f231ee6898073c3d551d/internal/runtime/firecracker/launcher.go
[R24]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/getting-started.md
[R25]: https://github.com/opensandbox-group/fast-sandbox/blob/b79605a3338a431a73e8f231ee6898073c3d551d/internal/runtime/firecracker/client.go
[R26]: https://open-sandbox.ai/architecture/network/single-host-network
[R27]: https://open-sandbox.ai/guides/secure-access
[R28]: https://open-sandbox.ai/guides/fast-sandbox-system-auth
[R29]: https://docs.docker.com/engine/security/protect-access/
[R30]: https://open-sandbox.ai/deployment/
[R31]: https://open-sandbox.ai/guides/multi-tenancy
[R32]: https://open-sandbox.ai/architecture/fast-sandbox/scheduling
[R33]: https://open-sandbox.ai/architecture/network/ingress
[R34]: https://open-sandbox.ai/guides/credential-vault
[R35]: https://open-sandbox.ai/guides/telemetry
[R36]: https://open-sandbox.ai/getting-started/configuration
[R37]: https://open-sandbox.ai/architecture/fast-sandbox/checkpoints
[R38]: https://open-sandbox.ai/architecture/fast-sandbox/ha
[R39]: https://open-sandbox.ai/architecture/fast-sandbox/storage
[R40]: https://open-sandbox.ai/guides/privilege-reduction
[R41]: https://github.com/opensandbox-group/fast-sandbox
