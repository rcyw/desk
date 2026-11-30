---
title: 'Kata Containers 与 Firecracker：容器隔离与 Agent 沙箱选型'
description: 从 Kubernetes Pod 出发，对照 Kata runtime 与 Firecracker 的分工，梳理 Guest、镜像、网络、快照和 Agent 沙箱选型。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
  - agent-infrastructure
sources:
  - label: Kata Containers · Architecture
    url: https://github.com/kata-containers/kata-containers/blob/main/docs/design/architecture/README.md
  - label: Kata Containers · Firecracker integration guide
    url: https://github.com/kata-containers/kata-containers/blob/main/docs/how-to/how-to-use-kata-containers-with-firecracker.md
  - label: Firecracker · Device hotplugging
    url: https://github.com/firecracker-microvm/firecracker/blob/v1.16.0/docs/device-hotplug.md
    revision: v1.16.0
  - label: Kubernetes · RuntimeClass
    url: https://kubernetes.io/docs/concepts/containers/runtime-class/
---

Kata Containers 把虚拟机隔离接入容器的镜像、生命周期和编排接口。Firecracker 是 Kata 可选的虚拟机监控器（VMM）之一，负责创建和运行 microVM。本文从一个 Kubernetes Pod 出发，跟踪这两层如何协作，以及如何为 Agent 沙箱选择运行方案。

原稿资料查阅于 2026 年 9 月 12 日。热插拔和快照等能力取决于 VMM 版本与 Kata 后端的集成情况，详见[第十章](#chapter-10)。文中的 YAML 用于说明配置关系，安装流程未作实机验证。

想深入 KVM 调用、虚拟设备和 I/O 路径，可读 [Firecracker 如何运行 microVM：从 KVM 到设备与 I/O](../firecracker-kvm-microvm/)。

<a id="chapter-01"></a>

## 一、先建立整体认识：它们分别处在哪一层

### 1.1 两句话区分职责

**Firecracker 是 VMM，负责运行 microVM。** 它通过 Linux KVM 创建和运行虚拟机，向 Guest 提供虚拟 CPU、内存和所需设备。

**Kata Containers 是基于虚拟机隔离的容器运行时系统。** 它让上层继续使用容器镜像和容器生命周期接口，而实际工作负载运行在虚拟机内部。

Kata 可以选择 Firecracker 作为底层 VMM，也可以选择 QEMU、Cloud Hypervisor 等后端。因此，“选择 Kata”并不等于“选择 Firecracker”。

依据：[Kata 官方架构][kata-architecture]、[Kata 虚拟化设计与后端说明][kata-virtualization]、[Firecracker 项目说明][fc-repo]。

### 1.2 用分层图理解，而不是把两个项目平铺比较

```text
应用与任务层
    Agent Harness / CI / 在线代码执行 / 业务应用
                         │
                         ▼
调度与管理层
    Kubernetes / 自研 Sandbox Control Plane
                         │
                         ▼
运行时集成层
    containerd + Kata / 自研 sandboxd + Guest Agent
                         │
                         ▼
虚拟机监控器层
    Firecracker / QEMU / Cloud Hypervisor / 其他 VMM
                         │
                         ▼
内核虚拟化层
    Linux KVM
                         │
                         ▼
硬件
```

这是一张理解职责的概念图，不代表每种产品都采用完全相同的进程划分。例如，某些运行时可以把 VMM 作为库集成，而不一定额外启动独立 VMM 进程。

对本文讨论的典型 Kata + Firecracker 组合，可以进一步简化为：

```text
Kubernetes → containerd → Kata → Firecracker → KVM
```

这里的箭头表示管理和集成关系，**不是应用每次执行系统调用时经过的路径**。系统调用路径会在后文单独说明。

### 1.3 三种可以成立的组合

| 组合                                      | 上层获得的主要抽象 | VM 由谁运行 |
| ----------------------------------------- | ------------------ | ----------- |
| Kata + Firecracker                        | 容器 / Pod         | Firecracker |
| Kata + QEMU 或 Cloud Hypervisor           | 容器 / Pod         | 对应 VMM    |
| 自研 sandboxd + Firecracker + Guest Agent | 自定义 Sandbox API | Firecracker |

这个表格不是推荐排名，而是在说明：**容器集成层和 VMM 层可以分别作出选择。**

---

<a id="chapter-02"></a>

## 二、普通容器的隔离边界：应用仍然使用宿主机内核

### 2.1 普通容器不是“带有独立 Linux 内核的小虚拟机”

假设在同一台 Linux 主机上启动两个普通容器：一个运行 Python，另一个运行 Node.js。

```text
容器 A                         容器 B
Python 进程                    Node.js 进程
    │                              │
    │ 系统调用                     │ 系统调用
    └──────────────┬───────────────┘
                   ▼
           宿主机 Linux 内核
                   │
                   ▼
                  硬件
```

两者有不同的文件系统视图、进程视图和资源限制，但应用使用的仍然是同一个宿主机 Linux 内核。

Namespace 用于隔离或组织进程所看到的资源视图；cgroup 用于资源记账、限制和分配。配合 capabilities、seccomp 等机制，可以进一步限制容器权限和可用接口，但这并没有为普通容器引入独立 Guest 内核。

依据：[gVisor 官方对 Linux 隔离机制与虚拟化的说明][gvisor-intro]、[OCI Runtime Specification][oci-runtime]。

### 2.2 从一次文件写入看调用路径

容器中的 Python 程序：

```python
with open("/tmp/result.txt", "w") as f:
    f.write("hello")
```

忽略语言运行时与缓冲细节，调用关系可以概括为：

```text
Python 代码
    ↓
openat / write / close 等系统调用
    ↓
宿主机 Linux 内核
    ↓
容器对应的文件系统与存储后端
```

这里的 `/tmp/result.txt` 是容器可见路径，其底层存储可能对应宿主机文件系统、挂载卷或其他后端；关键不是路径名字，而是**谁在处理系统调用**。

### 2.3 为什么运行不可信代码时会关心这一点

如果任务代码不可信，那么它能使用的宿主机内核接口也是需要防护的攻击面。

因此，普通容器的准确定位是：它提供很有价值的环境隔离和权限约束，但不能被等同于独立内核隔离。虚拟机型 Sandbox 的设计动机，就是在这些机制之外，再增加一个不同的隔离边界。

这不意味着“普通容器必然不安全”，也不意味着“虚拟机必然无法逃逸”。正确做法是根据威胁模型明确：哪些代码不可信，哪些资源允许访问，哪些组件属于可信计算基础。

---

<a id="chapter-03"></a>

## 三、虚拟机增加了什么：Guest 内核与虚拟化边界

### 3.1 每台虚拟机拥有自己的 Guest 内核

引入虚拟机之后，应用与内核的关系变成：

```text
VM A                              VM B
┌─────────────────────┐           ┌─────────────────────┐
│ Python 进程          │           │ Node.js 进程         │
│       ↓ 系统调用     │           │       ↓ 系统调用    │
│ Guest Linux Kernel A│           │ Guest Linux Kernel B│
└──────────┬──────────┘           └──────────┬──────────┘
           │                                │
           └──────────────┬─────────────────┘
                          │
                   虚拟化隔离边界
                          │
                  VMM + Host Linux/KVM
                          │
                         硬件
```

Guest Linux 是虚拟机内部的 Linux 内核。应用的系统调用由它处理，而不是直接请求宿主机内核执行。

Kata 利用这种方式，把 Guest 内的容器机制与外层虚拟化边界叠加起来。在 Kubernetes 中，典型的 VM 隔离单元是 Pod。

依据：[Kata 虚拟化设计][kata-virtualization]。

### 3.2 Guest 内核与宿主机内核承担不同职责

Guest 内核负责虚拟机内部的进程、虚拟内存、文件系统、网络栈等；宿主机内核仍负责主机资源管理，并通过 KVM 支撑 Guest 的执行。

例如，Guest 中的一次文件写入可以概括为：

```text
Guest 应用
    ↓ write 等系统调用
Guest Linux 的 VFS / 文件系统 / 块层
    ↓ 需要实际设备 I/O 时
虚拟块设备及相应后端
    ↓
宿主机存储系统
```

并不是每个文件操作都会立刻产生实际设备 I/O；缓存、缓冲与同步策略会影响具体路径。这个图强调的是职责分层，而非逐条指令级追踪。

### 3.3 系统调用与 VM exit 不是同一回事

不能把虚拟机理解成：

```text
Guest 每执行一个系统调用
    → 都陷入宿主机
    → 宿主机代执行同名系统调用
```

Guest 内部的用户态到内核态切换，可以由 Guest 自身处理。只有需要虚拟化层介入的事件，才涉及相应的退出或处理路径。

因此，**应用与 Guest 内核之间的边界**，和 **Guest 与宿主机虚拟化系统之间的边界**，是两个不同层次。

依据：[Linux KVM API][kvm-api]、[Firecracker 设计说明][fc-design]。

---

<a id="chapter-04"></a>

## 四、KVM、VMM、Guest Linux 与 microVM 的关系

### 4.1 四个术语放在一起看

| 术语 | 所处位置 | 主要作用 |
| --- | --- | --- |
| KVM | 宿主机 Linux 内核 | 提供创建 VM、创建 vCPU、运行 Guest 等虚拟化接口 |
| VMM | 通常在宿主机用户空间 | 管理 Guest 内存、虚拟 CPU、设备模型和 VM 生命周期 |
| Guest Linux | 虚拟机内部 | 为 Guest 应用提供 Linux 内核服务 |
| microVM | 虚拟机的一种精简设计形态 | 保留 VM 隔离边界，减少不需要的设备与初始化负担 |

在本文的典型组合中，Firecracker 就是 VMM，KVM 则是它依赖的宿主机内核虚拟化基础。

### 4.2 Firecracker 如何使用 KVM

Linux KVM API 以文件描述符和 `ioctl` 为核心。概念上的步骤包括：

```text
打开 /dev/kvm
    ↓
创建 VM，获得 VM 文件描述符
    ↓
配置 Guest 内存等资源
    ↓
创建 vCPU，获得 vCPU 文件描述符
    ↓
使用 KVM_RUN 等接口运行 Guest vCPU
```

其中常见接口包括 `KVM_CREATE_VM`、`KVM_CREATE_VCPU`、`KVM_RUN`。这不是一段足以直接启动 VM 的完整程序；真实 VMM 还要完成寄存器、内存布局、设备与事件处理等工作。

依据：[Linux KVM API 文档][kvm-api]。

### 4.3 VMM 不等于“逐条解释所有 CPU 指令”

在 KVM 支撑的硬件虚拟化路径上，Guest 代码由硬件虚拟化机制运行，VMM 不需要把每条普通指令都当成软件解释器来执行。

Firecracker 的工作重点，是构造和管理 Guest 的执行环境，以及处理需要用户空间设备模型等组件参与的事件。

因此，更适合同层比较的是：

```text
Firecracker ↔ QEMU/KVM ↔ Cloud Hypervisor
```

而不是：

```text
Firecracker ↔ Kubernetes
```

### 4.4 microVM 的“轻量”没有取消 Guest 内核

Firecracker 的设计强调减少不必要的虚拟设备和面向 Guest 的功能，从而降低资源开销和攻击面。

它仍然运行 Guest Linux，也仍然要提供 Guest 内存和 vCPU。所谓 microVM，不应理解成一种“没有内核的 VM”，更不应理解成普通容器的另一种名字。

依据：[Firecracker 项目说明][fc-repo]。

---

<a id="chapter-05"></a>

## 五、Firecracker：轻量虚拟机的运行基础

### 5.1 一个 Firecracker 进程对应一台 microVM

Firecracker 的进程模型可以这样理解：

```text
宿主机 Linux

Firecracker 进程 A ── microVM A
Firecracker 进程 B ── microVM B
Firecracker 进程 C ── microVM C
```

单个 Firecracker 进程内部有不同职责的线程，包括 API 线程、VMM 线程和 vCPU 线程；Guest 的每个 vCPU 对应一个 vCPU 线程。

API 线程负责管理接口，不是 VM 正常执行的数据快路径。不能据此把 Firecracker 理解成“所有运行操作都通过 HTTP 请求转发”。

依据：[Firecracker 内部架构][fc-design]。

### 5.2 它提供的主要是 VM 级接口

直接使用 Firecracker 时，通常需要准备 Guest 内核、根文件系统以及所需宿主机资源，再配置 VM 并启动。

从调用者视角，管理对象更接近：

```text
Guest kernel
Guest rootfs / block devices
vCPU count
Guest memory
network interface
vsock communication
VM start / pause / resume
snapshot create / load
```

这些对象与 Kubernetes 的 Pod、Deployment，以及容器的 `exec`、镜像拉取等概念不同。

Firecracker 的管理 API 与 Guest 内应用服务也是两个平面：**VMM API 管理虚拟机，Guest 中的服务管理工作负载或业务协议。**

依据：[Firecracker 入门指南][fc-getting-started]、[Firecracker 快照说明][fc-snapshots]。

### 5.3 它不自动补齐完整 Sandbox 平台

假设有一套自研服务要对外提供：

```text
CreateSandbox(image)
Exec(command)
UploadFile(path, content)
DownloadArtifact(path)
DestroySandbox(id)
```

这些是平台接口设计示例，不是 Firecracker 原生 API。

采用 Firecracker 后，上层仍需实现或集成：镜像与磁盘准备、Guest 命令执行、日志回传、网络与访问控制、实例调度、配额和资源清理等。Firecracker 负责其中的 VM 运行基础，而不是整个产品闭环。

这个区别解释了为什么“已经能启动 Firecracker”与“已经具备可用 Sandbox 服务”之间，仍有相当多的工程工作。

### 5.4 Firecracker 本身不是 OCI 镜像运行器

一个 OCI 容器镜像提供的是镜像层、配置与相关元数据；一台可启动 VM 则需要 Guest 内核和能支撑 Guest 启动的文件系统环境。

因此，不能把下面两件事直接画等号：

```text
获得一个 OCI 镜像
             ≠
已经准备好一台可启动、可接收任务的 microVM
```

可以设计转换或集成层，把容器镜像用于 VM 中的工作负载，但这不是 Firecracker 自动完成的功能。

依据：[OCI Image Specification][oci-image]、[Firecracker 入门指南][fc-getting-started]。

### 5.5 firecracker-containerd 是集成层的一个例子

`firecracker-containerd` 项目展示了如何把 Firecracker 接入 containerd，并引入宿主机 runtime、Guest agent 和 Guest rootfs 构建等组件。

它说明了一个很重要的结构事实：**Firecracker 上面确实还需要容器管理与 Guest 工作负载管理层。**

本文将其作为架构参考，而不是未经版本核对就推荐为默认生产方案。其文档、依赖版本和维护状态，应与实际部署需求另行核实。

依据：[firecracker-containerd 项目说明][fc-containerd]。

---

<a id="chapter-06"></a>

## 六、Kata Containers：把虚拟机接入容器体系

### 6.1 Kata 保留的是容器的使用方式

对于使用者，仍然希望表达：使用哪个镜像、启动什么命令、挂载哪些文件、限制多少资源，以及如何获取日志和退出状态。

Kata 在这些容器语义和底层 VM 机制之间做映射。它与容器生态兼容，并通过 containerd、CRI-O 等 CRI 实现接入 Kubernetes。

以 containerd 为例：

```text
kubelet
    │ CRI
    ▼
containerd 的 CRI 集成
    │ containerd shim v2
    ▼
Kata runtime
    ├── 管理 VM
    └── 通过 Guest agent 管理 VM 内的容器
```

这里要区分两种接口：**CRI 是 kubelet 与容器运行时服务之间的接口；shim v2 是 containerd 与底层运行时之间的接口。**不能简单把 Kata shim 描述成一个直接替代 containerd 的 CRI 服务。

依据：[Kata 官方架构][kata-architecture]、[containerd Runtime v2 文档][containerd-runtime-v2]。

### 6.2 宿主机 runtime 与 Guest agent 分工

```text
宿主机
┌──────────────────────────────────────────────────┐
│ containerd                                       │
│     │                                            │
│     ▼                                            │
│ Kata runtime / containerd-shim-kata-v2            │
│     │                                            │
│     ├── VMM 管理接口 → Firecracker / QEMU / ...   │
│     │                                            │
│     └── Guest 管理通道 ────────────────────────┐  │
└───────────────────────────────────────────────│──┘
                                                │
                     通常使用 vsock 承载 ttRPC   │
                                                ▼
Guest VM
┌──────────────────────────────────────────────────┐
│ kata-agent                                       │
│     ├── 创建容器环境                             │
│     ├── 启动与管理进程                           │
│     └── 执行容器生命周期操作                     │
│                                                  │
│ Container A                  Container B         │
│      └─────────────┬──────────────┘              │
│               Guest Linux                        │
└──────────────────────────────────────────────────┘
```

`containerd-shim-kata-v2` 是常见部署中的 shim v2 入口。`kata-agent` 是 Guest 内的常驻管理进程；它与宿主机 runtime 使用 ttRPC 协议通信。

此处的 **agent 是运行时管理代理，不是大模型 Agent**。在 Agent Sandbox 场景中，这两个词可能同时出现，但它们承担完全不同的职责。

依据：[Kata 架构与 shim v2][kata-architecture]、[kata-agent 文档][kata-agent]。

### 6.3 Kata 不只是“在 VM 里执行一条命令”

工作负载在 Guest 内仍然运行于容器环境。Guest 的 namespace、cgroup 等机制负责容器内部的隔离和资源管理，而虚拟机提供另一层边界。

```text
第一层：Guest VM 与宿主机之间的虚拟化隔离
第二层：Guest 内容器环境的隔离与约束
```

Kata 不是把容器概念完全丢掉，而是把容器运行的位置从宿主机内核之上，迁移到 Guest 内核之上。

依据：[Kata Guest assets][kata-guest-assets]。

### 6.4 管理路径与系统调用路径必须分开

创建容器时：

```text
containerd → Kata runtime → kata-agent → 创建容器并启动进程
```

应用运行后：

```text
应用进程 → Guest Linux 内核
```

应用不会在每次 `open`、`read`、`fork` 或 `mmap` 时，先通过 kata-agent 把请求发回宿主机。

Guest 内核需要磁盘或网络设备时，才进入相应虚拟设备 I/O 路径。这样理解，才能避免把 Kata 误认为系统调用远程代理。

### 6.5 Kubernetes 中通常是一台 VM 对应一个 Pod

```text
Pod A → VM A
        ├── 主容器
        ├── Sidecar
        └── Guest Kernel A

Pod B → VM B
        ├── 主容器
        └── Guest Kernel B
```

同一 Pod 的多个容器通常共享同一个 Guest 内核，并不因为使用 Kata 就获得“每个容器各一台 VM”的隔离。

因此，从该架构推导出的多租户设计原则是：**需要相互保持 VM 级隔离的任务，应放到不同 Pod/VM，而不只是拆成同一 Pod 的两个容器。**

依据：[Kata 对 Pod Sandbox 的虚拟化映射][kata-virtualization]。

---

<a id="chapter-07"></a>

## 七、从一个 Kubernetes Pod 看完整运行流程

### 7.1 示例的前置条件

下列 YAML 只说明如何通过 RuntimeClass 选择运行时。节点必须预先具备可用的 KVM 环境、Kata 与对应 VMM，以及匹配的 CRI runtime handler；存储和网络也必须配置正确。

**创建 RuntimeClass 不会替你安装 Kata、Firecracker 或配置 snapshotter。**如果只有部分节点具备该运行时，还要通过 RuntimeClass 的调度约束或其他节点选择机制，让 Pod 落到正确节点。

依据：[Kubernetes RuntimeClass][k8s-runtimeclass]。

### 7.2 RuntimeClass 与 Pod 示例

```yaml
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: kata-fc
handler: kata-fc
---
apiVersion: v1
kind: Pod
metadata:
  name: sandbox-demo
spec:
  runtimeClassName: kata-fc
  containers:
    - name: worker
      image: python:3.12-slim
      command:
        - python
        - -c
        - |
          import time
          print("hello from sandbox", flush=True)
          time.sleep(3600)
```

`metadata.name` 是 Pod 引用的 RuntimeClass 名称；`handler` 指向节点 CRI 已配置的运行时处理器。两者可以同名，但不是必须同名。

这里的 `kata-fc` 是示例标识，不是保证所有安装方式都存在的固定名称。生产环境还应固定镜像 digest，并补齐资源、安全和调度策略。

### 7.3 第一条链路：虚拟机准备

```text
kubelet / containerd 请求创建 Pod Sandbox
    ↓
Kata runtime 选择对应 VMM 配置
    ↓
配置 Firecracker 的 vCPU、内存、设备与 Guest 启动资源
    ↓
Firecracker 通过 KVM 运行 Guest Linux
    ↓
Guest 的 kata-agent 就绪
```

### 7.4 第二条链路：容器准备

```text
准备容器镜像与运行配置
    ↓
将容器 rootfs 和所需挂载接入 Guest
    ↓
Kata runtime 向 kata-agent 下发容器操作
    ↓
kata-agent 创建容器环境
    ↓
在容器中启动 Python
```

这两条链路表示逻辑职责，真实实现可能并行处理部分工作；不同存储方案也会改变文件系统准备方式。

依据：[Kata 架构中的容器创建流程][kata-architecture]、[Kata 存储设计][kata-storage]。

### 7.5 运行后看到的是容器管理接口

具备前置环境后，可以用熟悉的 Kubernetes 操作观察它：

```bash
kubectl get runtimeclass kata-fc
kubectl get pod sandbox-demo -o wide
kubectl logs sandbox-demo
kubectl exec sandbox-demo -- uname -a
kubectl describe pod sandbox-demo
```

其中 `kubectl exec` 触发的是“在已有容器里启动额外进程”的管理动作，不是给已有应用的每个系统调用加上一层转发。

`uname -a` 可以辅助观察 Guest 内核信息，但内核版本字符串相同不等于共享同一个内核，也不能单靠这一条命令证明隔离是否正确。确认后端还应结合节点配置、Kata 日志和 VMM 进程等证据。

### 7.6 停止与删除也是运行时集成的一部分

从平台设计角度，完整生命周期不仅是启动：还需要终止工作负载、回收 Guest 与 VMM 资源、清理磁盘与网络状态，并处理部分失败。

例如，“进程退出但 VM 未清理”与“VM 已销毁但任务状态未上报”，在平台上是不同故障。这也是复用成熟容器集成层与自研 VM 管理层之间的重要工程取舍。

---

<a id="chapter-08"></a>

## 八、镜像与存储：容器 rootfs 如何进入虚拟机

### 8.1 首先区分三套文件系统环境

| 文件系统环境    | 主要内容                              | 服务对象       |
| --------------- | ------------------------------------- | -------------- |
| 宿主机 rootfs   | 宿主机服务、VMM、运行时、管理工具     | 宿主机进程     |
| Guest rootfs    | Guest 启动所需用户空间、kata-agent 等 | Guest 管理环境 |
| 业务容器 rootfs | Python、Node.js、应用代码和依赖       | 业务容器进程   |

在 Kata 中，Guest 镜像和业务容器镜像是不同的资产。容器使用某个发行版的用户空间，不要求承载它的 Guest 基础镜像来自同一个发行版。

```text
Guest VM
├── Guest Linux 内核
├── Guest rootfs
│   └── kata-agent 等基础组件
└── 业务容器 rootfs
    ├── Python / Node.js
    ├── 依赖库
    └── 应用代码
```

这是一张逻辑关系图，不意味着容器 rootfs 必须物理复制进 Guest 基础镜像；实际可以通过设备或共享文件系统接入。

依据：[Kata Guest assets][kata-guest-assets]。

### 8.2 普通容器的挂载不能原封不动穿过 VM 边界

普通容器可以由宿主机内核直接建立挂载关系。但 Guest 有自己的内核，不能天然理解“宿主机 `/some/path` 是一个可直接使用的目录”。

常见接入方式可分为两类：

```text
文件系统共享
宿主机目录 / 文件系统服务
    → virtio-fs 等机制
    → Guest 可见的挂载

块设备接入
宿主机上的磁盘后端
    → virtio-blk 等虚拟块设备
    → Guest 块设备
    → Guest 挂载的文件系统
```

文件系统共享与块设备接入提供的接口不同，对一致性、权限、性能与运维方式的影响也不同。

依据：[Kata 存储设计][kata-storage]、[Kata virtio-fs 文档][kata-virtiofs]。

### 8.3 Kata + Firecracker 的官方指南采用块设备方案

Kata 的 Firecracker 集成指南描述了以块设备作为 VM 存储后端，并使用 containerd `devmapper` snapshotter 的方案。

可以把这条路径概括为：

```text
业务容器镜像
    ↓
containerd 的镜像与 snapshotter 处理
    ↓
可用于 Guest 的块设备后端
    ↓
Firecracker 的虚拟块设备
    ↓
Guest 文件系统与容器 rootfs
```

这意味着，已有的 containerd 默认存储配置未必能不作调整就用于该组合。

但也不能倒过来说“任何 Firecracker 平台都必须用 devmapper”。这是 **Kata 官方集成指南中的具体路径**，不是 Firecracker 对所有上层平台的唯一存储要求。

依据：[Kata + Firecracker 配置指南][kata-firecracker-guide]、[containerd devmapper snapshotter][containerd-devmapper]。

### 8.4 为什么 virtio-fs 支持会影响选择

Kata 的后端文档将 QEMU、Cloud Hypervisor 的文件系统共享能力，与 Firecracker 后端的相应限制区分开来。对于需要直接共享工作目录、复杂挂载语义的任务，这会显著影响实现方式。

不过，支持 virtio-fs 也不意味着可以随意暴露宿主机目录。共享目录扩大了 Guest 被允许访问的资源集合，仍需要明确读写范围和信任边界。

依据：[Kata 虚拟化后端说明][kata-virtualization]、[Kata virtio-fs 文档][kata-virtiofs]。

### 8.5 对代码执行 Sandbox 的实际影响

以下是基于上述架构的工程分析。

一个 Agent 任务需要的不只是 Guest 启动。它还需要代码仓库、编译器、运行时、依赖缓存、可写工作目录，以及结果导出方式。

因此，“VM 启动很快”与“仓库已经准备好、第一条测试命令可以运行”是两回事。存储设计应明确：哪些内容可共享且只读，哪些内容每个任务独立可写，哪些结果需要持久保存。

一个可用于分析的逻辑划分是：

```text
基础环境：语言运行时、编译工具、公共依赖
任务工作区：代码仓库、Agent 修改、临时文件
产物区：测试报告、补丁、日志、构建结果
```

这三类数据不必使用同一种生命周期或存储后端。把它们分开设计，通常比只关注 VMM 冷启动数字更有价值。

---

<a id="chapter-09"></a>

## 九、网络与通信：CNI、TAP、virtio-net 和 vsock

### 9.1 Firecracker 提供网卡接口，不提供完整集群网络

Firecracker 的常见网络接入路径是：

```text
Guest 应用
    ↓
Guest Linux 网络栈
    ↓
virtio-net
    ↓
Firecracker 网络设备后端
    ↓
宿主机 TAP 设备
    ↓
宿主机网络方案
    ↓
外部网络
```

TAP 提供的是 VM 与宿主机网络之间的接入点。IP 地址、路由、NAT、DNS、访问策略与集群连通性，需要宿主机网络方案或上层集成来解决。

Firecracker 官方说明明确指出，它本身不执行网络流量过滤，因此不能把有虚拟网卡理解成已经具备访问控制。

依据：[Firecracker 网络集成与威胁模型][fc-design]。

### 9.2 Kata 要对接 CNI 的网络视图与 VM 的设备视图

典型容器网络插件常围绕 network namespace、veth 等接口工作，而 VM 通常通过 TAP 等设备接入。

Kata 的网络设计文档描述了使用 TC 重定向衔接 veth 与 TAP 的方式：

```text
CNI / 节点网络
    ↕
veth
    ↕
TC 重定向
    ↕
TAP
    ↕
VMM 虚拟网卡
    ↕
Guest 网络栈
```

这是一种代表性路径，不是所有后端、CNI 和配置都完全一致的固定结构。实际环境要检查所选 networking model。

依据：[Kata 网络设计][kata-networking]。

### 9.3 Kata 不会使网络策略的责任消失

即使容器运行在 VM 内，平台仍然要回答：它能访问哪些内网地址，是否能访问云元数据服务，能否访问控制平面，是否需要下载外网依赖。

从工程上，应把“VM 如何联网”和“任务允许访问什么”分开验证。具体策略是否生效，还要在所选 CNI、Kata 后端及网络模型上实测。

### 9.4 vsock 与业务 IP 网络不是一回事

vsock 是用于 Guest 与宿主侧通信的一类接口。Kata 通常通过这类通道承载 runtime 与 kata-agent 之间的管理协议。

可以区分两个平面：

```text
管理通信
Kata runtime ↔ kata-agent

业务通信
Guest 应用 ↔ 依赖服务 / 互联网 / 其他任务
```

它们可能采用不同的传输通道、鉴权方式和生命周期。不能因为管理通道连通，就认为业务 DNS、外网或网络策略已经正常。

依据：[kata-agent 协议与配置][kata-agent]、[Kata 虚拟化设备映射][kata-virtualization]。

<a id="chapter-10"></a>

## 十、后端能力与版本差异：不要把集成限制当作永久限制

### 10.1 一个能力至少要经过四层确认

讨论“某个功能是否支持”时，需要区分：

```text
VMM 是否实现
    ↓
Guest 内核与驱动是否支持
    ↓
Kata 对应后端是否接入
    ↓
containerd / Kubernetes / 自研平台是否暴露并正确使用
```

例如，VMM 有内存调整 API，不意味着修改一个 Pod 配置就会自动调用该 API；VMM 能保存内存，也不意味着 Kubernetes 已具备完整的 Pod 克隆语义。

这是理解后端功能矩阵最重要的方法。

### 10.2 面向 Kata 集成的能力对照

下表重点比较 **Kata 场景下的后端能力与核对事项**，不是给所有版本的 VMM 作永久定义。

| 能力 | Kata + QEMU / Cloud Hypervisor | Kata + Firecracker 的注意事项 |
| --- | --- | --- |
| virtio-fs 文件系统共享 | 官方文档提供相应支持说明 | Kata 后端文档列为不支持，不应直接照搬其他后端的目录共享配置 |
| VFIO 设备直通 | 官方文档列有相关能力 | Kata Firecracker 后端文档列为限制；不要默认具备 GPU 等设备直通能力 |
| CPU 动态调整 | 有相应后端能力，仍需核对架构与配置 | 不能因其他资源可动态调整，就推断 vCPU 热插拔可用 |
| 内存动态调整 | 有相应能力，取决于具体集成 | Firecracker 上游已有 `virtio-mem`；不能再笼统归为“VMM 不支持”，但 Kata 集成需另查 |
| 设备热插拔 | 有相应支持，具体设备需分别核对 | Firecracker 上游已有部分 PCI virtio 设备的开发预览能力，不代表 Kata 自动接入 |
| 容器与 Kubernetes 语义 | 仍需结合具体工作负载验证 | Kata 文档提示其 Firecracker 后端存在额外兼容限制，尤其要验证挂载、设备和生命周期操作 |

依据：[Kata 后端说明][kata-virtualization]、[Firecracker 内存热插拔][fc-memory-hotplug]、[Firecracker v1.16.0 设备热插拔][fc-device-hotplug]。

### 10.3 修正一：Firecracker 已有 virtio-mem 内存动态调整

Firecracker 上游文档描述了基于 `virtio-mem` 的内存热添加与热移除。

概念上，先配置一个可动态调整的内存区域，再通过目标大小要求 Guest 加入或释放其中的内存。它需要 Guest 内核与驱动配合，并不等同于宿主机单方面修改一个 cgroup 数值。

需要区分：

```text
宿主机 cgroup 限制
    控制宿主侧进程 / 资源组能够消耗的资源

Guest 内存容量与动态内存区域
    控制 Guest 能看到、能使用的内存

Guest 内部容器的 cgroup 限制
    控制 Guest 内某个容器的资源使用
```

这三者有关联，但不是同一件事。尤其不能把降低宿主机限制当成 Guest 一定能安全释放内存的保证。

依据：[Firecracker Memory Hotplugging with virtio-mem][fc-memory-hotplug]。

### 10.4 修正二：设备热插拔也不能再笼统写成“完全没有”

Firecracker `v1.16.0` 的指定版本文档将设备热插拔标为 **Developer Preview**。文档涉及 PCI 传输下的 `virtio-block`、`virtio-pmem`、`virtio-net`，并说明 Guest 需要手动完成设备发现或移除等配合。

这不是“任意设备都能热插拔”，也不是“VFIO 已经支持”，更不是“所有 Kata 部署都能直接使用”。

准确表述应是：**Firecracker 上游的能力已经演进，但生产可用性、设备范围和 Kata 接入情况仍要按具体版本验证。**

依据：[Firecracker v1.16.0 Device Hotplugging][fc-device-hotplug]。

### 10.5 为什么官方文档之间也可能出现不一致

Kata 的后端矩阵可能反映某个运行时集成路径或版本组合；Firecracker 上游文档则可能描述更近的功能演进。更新节奏不同，就会出现“集成文档仍列为限制、上游已经有相应实现”的情况。

本文保留这一区别，不把任一张概览表当作所有部署的最终结论。对于内存、设备与快照等关键能力，应同时检查发行说明、目标版本配置与实际集成代码，并通过验证用例确认。

本文没有实测某个具体 Kata + Firecracker 版本组合，因此不对上述新能力在 Kata 中的可用性作保证。

延伸：[Firecracker 发行记录][fc-releases]、[Kata 版本依赖表][kata-versions]。

---

<a id="chapter-11"></a>

## 十一、性能与资源：启动时间、内存开销与端到端指标

### 11.1 为什么“Firecracker 比 Kata 快”不是严谨比较

Kata 是容器集成系统，Firecracker 是 VMM。比较二者时，很容易把两个不同范围的指标放在一起：

```text
Firecracker：VM 从启动请求到 Guest 开始运行

Kata：从容器运行请求，到 VM、agent、rootfs 和工作负载全部就绪
```

后者可能包含前者，却还做了额外工作。只有先统一测量边界，性能结果才有意义。

合理的实验可以比较：Kata + Firecracker、Kata + 其他 VMM，以及自研管理层 + Firecracker 的完整任务就绪时间，并记录每一阶段的耗时。

这属于基于职责分层提出的测量方法，不是本文给出的实际性能排名。

### 11.2 如何正确理解 125 ms

Firecracker 官方规格给出的启动指标，是在限定配置和测试条件下，从收到 `InstanceStart` API 请求，到 Linux Guest 用户空间 `/sbin/init` 开始运行，耗时不超过 125 ms。

规格涉及 1 个 vCPU、128 MiB Guest 内存，以及精简内核和根文件系统等条件；它不是对任意硬件、内核、镜像和业务任务的普遍承诺。

尤其要注意测量终点：

```text
Guest init 开始运行
             ≠
Guest 管理服务已经可用
             ≠
业务容器已经运行
             ≠
代码仓库和依赖已经准备好
```

依据：[Firecracker SPECIFICATION][fc-spec]。

### 11.3 如何正确理解 5 MiB

同一规格中的不超过 5 MiB，描述的是特定配置下的 VMM 线程内存开销。文档也说明它会受工作负载与配置影响，不是整台 microVM 的总内存需求。

不能把它解释成：

```text
一台运行 Linux、Python 和测试套件的 VM
总共只需要 5 MiB 内存
```

做容量规划时，至少要考虑业务、Guest 内核与基础进程、VMM，以及宿主侧管理和 I/O 等开销。

还要注意统计口径：Guest 内存可能映射在 VMM 进程地址空间中。不能把“VMM 进程 RSS”与“Guest 实际使用内存”不加区分地直接相加，否则可能重复记账。

依据：[Firecracker SPECIFICATION][fc-spec]、[KVM 的 Guest 内存管理接口][kvm-api]。

### 11.4 建议使用端到端就绪指标

以下是一套供 Sandbox 平台采用的分析模型：

```text
任务提交
    ↓
调度与排队
    ↓
镜像 / 磁盘 / 网络准备
    ↓
VM 启动或快照恢复
    ↓
Guest 管理服务可用
    ↓
容器与工作区初始化
    ↓
第一条任务命令可成功执行
```

部分阶段可以并行，最终应测量真实关键路径，而不是把所有阶段机械相加。

| 指标 | 建议定义 | 用途 |
| --- | --- | --- |
| VM boot time | VMM 启动请求到选定 Guest 启动事件 | 定位虚拟机启动开销 |
| Agent ready time | VM 启动或恢复到 Guest 管理接口可用 | 定位 Guest 初始化问题 |
| Sandbox ready time | 创建请求到第一条命令可成功执行 | 衡量用户实际等待 |
| Task completion time | 任务提交到结果完成并持久保存 | 衡量业务吞吐与成本 |
| Teardown time | 删除请求到计算、磁盘、网络资源回收完成 | 发现资源泄漏和回收瓶颈 |

这些定义是建议采用的工程口径，不是各项目共同规定的标准指标。

### 11.5 基准测试要控制哪些变量

为了避免得到误导性结论，应固定或明确记录宿主机硬件、Host/Guest 内核、VMM 与运行时版本、vCPU 与内存配置、镜像内容、存储后端、网络配置，以及安全加固方式。

冷缓存、热缓存、预热池和快照恢复应分开报告；单实例与高并发也应分开测试。对 Agent 场景，还应观察首条命令延迟、文件操作、测试执行、峰值内存与失败率，而不只测空 VM。

### 11.6 Kubernetes 的 Pod Overhead

虚拟机型 Pod 的成本不只有业务容器的资源请求。Kubernetes 的 RuntimeClass 可以声明 Pod Overhead，让调度和资源管理考虑运行时带来的额外开销。

这里的 overhead 应根据实际配置测量，而不是直接填写 Firecracker 的某个宣传数字。不同 Guest 镜像、容器数量和 VMM 配置会改变开销。

依据：[Kubernetes Pod Overhead][k8s-overhead]。

---

<a id="chapter-12"></a>

## 十二、快照与恢复：能力、边界和 Sandbox 克隆

### 12.1 先区分三种容易混淆的“快照”

| 概念 | 主要保存或管理什么 | 不应误解为 |
| --- | --- | --- |
| 容器镜像 | 文件系统层和镜像配置 | 一个正在运行的进程或 VM 的完整状态 |
| 存储 snapshotter 管理的快照 | 文件系统或块存储视图 | 自动包含 Guest 内存和虚拟 CPU 状态 |
| microVM 运行状态快照 | Guest 内存与虚拟硬件状态等 | 自动打包并管理所有磁盘、外部连接和身份信息 |

因此，containerd 的 `snapshotter` 与 Firecracker 的 VM snapshot 不是同一层的机制。

依据：[OCI Image Specification][oci-image]、[Kata 存储设计][kata-storage]、[Firecracker 快照说明][fc-snapshots]。

### 12.2 Firecracker 快照保存哪些内容

Firecracker 的快照机制用于保存运行中的 Guest 内存，以及 KVM / Firecracker 管理的虚拟硬件状态，然后在另一个 Firecracker 进程中恢复执行。

磁盘文件需要使用者管理。不能把 VM 内存和状态文件理解成已经自带所有外部存储数据的单一包。

```text
一个可恢复环境的逻辑组成
├── Guest memory 文件
├── microVM state 文件
├── 与该状态匹配的磁盘数据
└── 恢复所需的宿主侧配置与管理信息
```

最后一项是上层平台需要补齐的管理内容，不是 Firecracker 自动生成的统一制品格式。

依据：[Firecracker Snapshotting][fc-snapshots]。

### 12.3 一个用于 Agent 任务的快照设计示例

下面是工程设计示例，而非某个框架的默认行为：

```text
启动基础 VM
    ↓
准备语言运行时、工具链和可复用依赖
    ↓
启动 Guest 管理服务
    ↓
进入无任务凭证、无用户工作数据的干净状态
    ↓
制作基础快照，并保存匹配的磁盘版本
    ↓
新任务恢复独立实例
    ↓
建立任务身份、独立工作区和管理连接
    ↓
注入最小权限凭证并执行任务
```

它的目标不是让多个任务共享同一个运行中环境，而是复用初始化成果，同时让每个任务拥有独立的可写状态和权限范围。

### 12.4 按需加载与写时复制意味着什么

Firecracker 文档描述的文件后端恢复路径，可以通过私有内存映射按需加载快照页，写入转向写时复制的匿名内存。相应文档也讨论了使用 `userfaultfd` 处理恢复期间缺页的方式。

这与 Linux 的 `mmap`、page fault 和 Copy-on-Write 概念直接相关。

由此可以推导出一个性能判断：**恢复 API 很快返回，不代表后续工作负载不会再为缺页和存储读取付出代价。**首次访问的工作集大小与快照缓存状态，会影响首条命令和后续任务耗时。

依据：[Firecracker 恢复时的缺页处理][fc-pagefaults]。

### 12.5 网络与 vsock 连接不是透明保留的

Firecracker 文档提醒，恢复到新的进程后，网络连接状态不保证存活；拍快照时已建立的 vsock 连接会关闭，Guest 的监听端点则可以接受新连接。

所以 Guest 管理协议应能处理断线、重新建立连接，以及恢复后的身份确认。业务连接也需要应用层重试或恢复策略。

不能把“VM 能恢复”直接推导成“所有 TCP 会话与任务控制流都能无感继续”。

依据：[Firecracker 快照说明][fc-snapshots]、[快照克隆的网络处理][fc-clone-network]。

### 12.6 上层必须处理磁盘、身份与一致性

对自研 Sandbox 平台，建议在设计阶段明确下表中的责任：

| 问题 | 需要明确的设计 |
| --- | --- |
| 磁盘与内存是否匹配 | 如何得到同一逻辑时刻的可恢复状态，必要时协调暂停与应用一致性 |
| 多个实例能否写同一份数据 | 明确只读共享与独立写入后端，避免多个 Guest 不安全地共享可写文件系统 |
| 任务身份会不会重复 | 恢复后重新分配实例身份，核对随机状态、缓存身份及协议状态 |
| 凭证会不会扩散 | 基础快照避免包含长期凭证和其他租户数据，按任务注入授权 |
| 快照能否被篡改 | 校验来源与完整性，建立传输、存储和访问保护 |
| 跨节点是否可恢复 | 验证 CPU、内核、VMM 和快照格式兼容性 |
| 快照如何回收 | 建立版本、引用关系、保留策略和清理机制 |

这些是基于 Firecracker 快照边界提出的平台设计要求，不是声称项目已经自动实现上述能力。

尤其要注意：Firecracker 将快照文件视为可信输入的一部分。平台不应把任意用户上传的 VM 状态文件，未经验证就作为可信快照恢复。

依据：[Firecracker 快照文件管理与安全说明][fc-snapshots]。

### 12.7 底层支持快照，不等于 Kata 自动提供完整容器恢复

需要分开看：

```text
VMM save / restore
    与
运行时 checkpoint / restore 接口
    与
Kubernetes / 平台的任务恢复和克隆语义
```

本次核对的 Kata 限制文档仍将 runtime 的 `checkpoint`、`restore` 命令列为未提供。该说明不能被扩展成“Kata 任何内部路径或任何版本都绝对没有 VM 恢复能力”，但足以提醒：不要仅因为选择了 Firecracker，就默认上层标准接口已经具备完整快照体验。

依据：[Kata Limitations][kata-limitations]。

---

<a id="chapter-13"></a>

## 十三、安全：虚拟化边界之外仍然需要多层防护

### 13.1 不应把任何一层当作绝对安全保证

采用 Guest 内核之后，不可信应用不再直接使用宿主机系统调用接口；但宿主系统仍包含 VMM、KVM、设备后端、管理接口和运行时等组件。

因此，安全设计仍需要限制各层权限，更新可信组件，并控制暴露给 Guest 的资源。

```text
不可信工作负载
    ↓
Guest 内的权限、容器与资源约束
    ↓
Guest 与 VMM/KVM 之间的虚拟化边界
    ↓
宿主机对 VMM 进程的限制
    ↓
平台权限、网络策略与宿主机安全基线
```

这是一张防护分层图，不代表每次攻击都必须严格按这个顺序穿过每一层；错误授权可能直接暴露原本需要保护的资源。

依据：[Firecracker 设计与防护模型][fc-design]、[Firecracker seccomp 文档][fc-seccomp]。

### 13.2 jailer 约束的是宿主机上的 Firecracker 进程

Firecracker 提供 `jailer`，用于准备需要权限的运行环境，设置隔离与资源约束，然后降低权限并启动 Firecracker。

相关机制包括受限文件系统环境、UID/GID、namespace、cgroup 与资源限制等，具体取决于配置。

正确理解是：

```text
Guest 受虚拟化边界约束

Firecracker 宿主进程
    还需要受到宿主机权限与资源机制约束
```

jailer 不是 VM 内的容器管理器，也不是用于执行用户任务的 Guest agent。

依据：[Firecracker Jailer][fc-jailer]。

### 13.3 Firecracker 的 seccomp 不等于 Guest 应用的 syscall policy

Firecracker 使用 seccomp 限制的是其宿主侧线程可以调用的宿主机系统调用。

Guest 应用自己的系统调用由 Guest Linux 处理；限制 Guest 应用权限或系统调用，需要在 Guest 内部或相应容器配置层面设计。

因此，应区分：

```text
Host seccomp → 限制 VMM 对宿主机的调用面
Guest/container policy → 限制任务在 Guest 内的能力
```

依据：[Firecracker Seccomp][fc-seccomp]。

### 13.4 Kata 的 privileged 不等于 runc 的 privileged

Kata 的 privileged 容器主要是在 Guest 内获得提升的 capabilities。它不等同于普通 runc privileged 容器直接获得宿主机设备等能力的默认行为。

这对于构建、测试等任务可能很有价值：任务需要 Guest 内较高权限，不一定意味着它也需要宿主机权限。

但 privileged 仍然会扩大 Guest 内任务的能力，同一 Pod / VM 内其他组件也要纳入威胁模型，不能把 Guest 内的高权限当作没有风险。

依据：[Kata privileged 与运行限制说明][kata-limitations]。

### 13.5 显式授权可以绕开很多隔离收益

以下是平台设计层面的推导。

如果把宿主机敏感目录、容器管理 socket、控制平面凭证或过大的网络权限交给 Guest，虚拟化不会替平台收回这些授权。

例如，一个任务即使运行在独立 VM 中，只要它拿到了有权管理整个集群的凭证，就仍然可能通过合法 API 操作影响集群。这不是 VM 逃逸，而是授权范围过大。

**隔离机制决定边界如何实现；授权设计决定哪些资源允许越过边界。两者必须同时正确。**

### 13.6 资源隔离也需要跨层设计

CPU、内存、磁盘容量、I/O 带宽和网络资源，不能都由“给 VM 配了几个 vCPU”来概括。

Kata 官方限制文档指出，资源约束可能需要施加在 Guest、Guest 内容器与宿主侧 VMM 等不同层次。

因此，对高并发 Sandbox，还应验证恶意或失控任务是否会造成磁盘耗尽、网络泛洪、内存压力，以及宿主机管理服务饥饿等问题。

依据：[Kata 资源约束的多层模型][kata-limitations]、[Firecracker Jailer][fc-jailer]。

---

<a id="chapter-14"></a>

## 十四、综合对比，并与 runc、gVisor 对齐

### 14.1 Kata Containers 与 Firecracker 的综合区别

| 比较维度 | Kata Containers | Firecracker |
| --- | --- | --- |
| 所在层次 | 容器运行时与 VM 集成层 | 虚拟机监控器 VMM |
| 核心职责 | 把容器生命周期与资源语义映射到 VM | 创建和运行 microVM |
| 主要管理对象 | Pod Sandbox、容器、容器进程 | VM、vCPU、Guest 内存和虚拟设备 |
| 对外接口 | 通过 containerd 等接入容器生态 | VM 配置和生命周期 API |
| Guest 管理组件 | 提供 kata-agent | 需要上层自行提供或集成 |
| 底层选择 | 可以使用多个 VMM 后端 | 自己就是一个 VMM，依赖 KVM |
| 典型隔离粒度 | Kubernetes 中通常一个 Pod 一台 VM | 一个 Firecracker 进程一台 VM，VM 内放什么由上层决定 |
| OCI 镜像运行体验 | 通过容器栈与运行时集成提供 | 本身不直接提供完整 OCI 镜像运行体系 |
| 集群调度 | 依赖 Kubernetes 等上层 | 依赖外部管理层 |
| 快照能力 | 取决于具体运行时、后端与上层接口 | 提供 VM 快照机制，但文件、磁盘和生命周期管理仍需外部补齐 |
| 主要工程取舍 | 复用容器生态，同时接受后端兼容约束 | 获得直接 VM 控制，同时承担更多平台建设工作 |

依据：[Kata 架构][kata-architecture]、[Firecracker 项目说明][fc-repo]、[Firecracker 快照][fc-snapshots]。

### 14.2 把 runc、gVisor、Kata 放到“谁处理系统调用”这条线上

```text
普通 runc 容器
应用 → 宿主机 Linux 内核

gVisor
应用 → Sentry 应用内核 → 必要且受限制的宿主侧操作

Kata + VMM
应用 → Guest Linux 内核 → 需要时经虚拟设备与宿主系统交互
```

gVisor 的核心是 Sentry 应用内核：它实现 Linux 系统调用接口的语义，而不是简单把应用 syscall 原样转交宿主机。

Kata 则运行真正的 Guest Linux，让 Guest Linux 为容器提供内核服务。

依据：[gVisor 架构与安全介绍][gvisor-intro]、[Kata Guest assets][kata-guest-assets]。

### 14.3 不能只用“是否使用 KVM”区分 gVisor 与 Kata

gVisor 可以使用不同运行平台，其中包括 KVM 平台。它使用 KVM 时，也不能因此被等同于“启动一个普通 Guest Linux 的 Kata VM”。

更本质的区别仍然是：**由 Sentry 提供系统调用语义，还是由 Guest Linux 提供系统调用语义。**

依据：[gVisor Platform Guide][gvisor-platforms]。

### 14.4 兼容性也要区分不同维度

对 Agent 任务，可以把兼容性拆成三个问题：

| 兼容性维度     | 核对问题                                                   |
| -------------- | ---------------------------------------------------------- |
| 应用内核接口   | 工具和测试所需的系统调用、文件系统与内核特性是否具备？     |
| 设备与存储     | 需要的挂载、共享目录、GPU 或其他设备能否接入？             |
| 管理与平台语义 | exec、日志、退出状态、资源限制和恢复行为是否符合上层预期？ |

使用 Guest Linux 不代表所有宿主机设备和 Kubernetes 特性自动可用；选择 gVisor 也需要验证工作负载所需的内核接口是否实现。

这张表是评估方法，而不是没有实测依据的兼容性排名。

---

<a id="chapter-15"></a>

## 十五、Agent Harness / Sandbox 场景下如何选择

本章是基于前述事实的工程建议，不是某个开源项目规定的标准架构，也不代表已经测得某种组合性能更好。

### 15.1 路线 A：已有 Kubernetes，希望加强任务隔离

可以优先评估：

```text
Agent Harness
    ↓
Sandbox API / Controller
    ↓
Kubernetes Pod
    ↓
containerd
    ↓
Kata runtime
    ↓
按需求选择 VMM
```

它适合继续使用 Pod、镜像、调度、日志与资源声明的团队。平台侧主要围绕任务生命周期、环境准备和权限策略开展工作，而不必先实现完整 VM 管理系统。

但应该先确定文件共享、复杂挂载、设备直通和资源调整需求，再选 VMM。不要因为 Firecracker 知名度高，就忽略它在具体 Kata 集成路径上的能力边界。

后端选择依据：[Kata 虚拟化后端说明][kata-virtualization]。

### 15.2 路线 B：希望直接掌握 VM 生命周期和快照系统

可以评估：

```text
Agent Harness
    ↓
自研 Sandbox Control Plane
    ↓
宿主机 sandboxd
    ├── 镜像 / 磁盘管理
    ├── 网络与资源管理
    ├── 快照生命周期管理
    └── Firecracker
            ↓
       Guest Linux
            ↓
       自研或复用的 Guest Agent
            ↓
       命令执行与任务工作区
```

它适合需要高度定制环境模板、快照分发、暂停恢复和任务状态管理的场景。

代价是平台需要承担更多责任：Guest agent 协议、磁盘一致性、网络、进程控制、超时、回收和故障恢复等。能够调用 Firecracker API，只覆盖其中一部分。

职责边界依据：[Firecracker 入门指南][fc-getting-started]、[Firecracker 快照说明][fc-snapshots]、[firecracker-containerd 架构示例][fc-containerd]。

### 15.3 自研 Firecracker 平台不等于必须放弃 Kubernetes

从系统分层上，可以让 Kubernetes 管理宿主机侧的服务或控制组件，而由自研 Sandbox 控制面管理每个 microVM；也可以让每个 Sandbox 直接对应一个由 Kata 承载的 Pod。

这两种方案区别在于：**谁是单个 Sandbox 生命周期的权威管理者，以及谁负责资源记账与回收。**

如果混合使用，必须避免出现两个系统都认为对方负责清理的状态。自研服务创建的 VM 及其资源，也不能因为没有普通业务容器就被调度和容量管理忽略。

### 15.4 将 Sandbox API 与具体后端分开

可以先定义平台需要的语义，再设计 provider 层。以下是建议的接口草图，不是 Kata 或 Firecracker 的原生 API：

```text
CreateSandbox(spec)
Exec(sandboxID, command, options)
PutFile(sandboxID, path, content)
GetArtifact(sandboxID, path)
GetStatus(sandboxID)
DestroySandbox(sandboxID)
```

可选能力单独声明：

```text
SupportsPause
SupportsSnapshot
SupportsClone
SupportsFilesystemSharing
SupportsDevicePassthrough
SupportsMemoryResize
```

不应为了让接口看起来统一，而假装所有后端都有等价快照、暂停和恢复语义。对于不支持的能力，应明确拒绝或采用事先定义的替代行为。

例如，“重新拉起同样镜像”与“恢复原进程内存状态”都可能让任务重新可运行，但它们不是同一种恢复。

### 15.5 对 Agent 评测与训练平台，端到端吞吐更重要

从系统优化角度，任务总耗时可以拆为模型推理、工具执行、环境等待，以及数据和结果处理等部分。

因此，要先测量真正的瓶颈。若大量时间消耗在依赖安装、镜像下载或网络等待，仅缩短 VM 内核启动未必显著提升吞吐；若短任务频繁创建环境，冷启动与快照恢复就可能更关键。

对于训练与评测，还应特别关注任务间状态污染、可复现性、超时和失败归因。一个更快但偶尔复用脏工作区的 Sandbox，会使评测结果变得难以解释。

这些是平台设计判断，不是本文提供的性能实验结论。

### 15.6 一个实用的决策顺序

先明确对外抽象是标准容器/Pod，还是自定义 Sandbox。随后明确隔离单元、文件系统与设备需求，再决定是否需要真实的运行状态快照。

最后才比较各个候选后端在目标工作负载上的性能、资源成本与运维复杂度。

可以归纳成：

```text
接口语义 → 信任边界 → 存储/网络/设备 → 生命周期 → 实测 → 选型
```

而不是：

```text
看到某个启动数字很小 → 直接固定整个架构
```

---

<a id="chapter-16"></a>

## 十六、部署验证与常见误区

### 16.1 建议建立最小验证矩阵

下面是一份可用于技术验证的检查表，不是声明任何后端已经通过这些测试。

| 领域       | 最小验证内容                                                   |
| ---------- | -------------------------------------------------------------- |
| 基础环境   | Linux/KVM 可用，权限与虚拟化环境正确，Host/Guest/VMM 版本明确  |
| 运行时选择 | RuntimeClass、CRI handler、Kata 配置与实际 VMM 一致            |
| 隔离粒度   | 两个任务是否进入不同 VM，同一 Pod 的 Sidecar 是否符合信任边界  |
| 文件系统   | 容器 rootfs、只读基础数据、可写工作区和结果导出均可工作        |
| 网络       | DNS、依赖下载、必要内网访问，以及禁止访问的地址均按预期处理    |
| 生命周期   | 创建、exec、信号、超时、退出码、删除与异常清理正确             |
| 资源       | CPU、内存、磁盘与 I/O 限制在目标压力下有效                     |
| 快照       | 恢复后的磁盘一致性、身份、凭证、管理连接与首次访问延迟符合要求 |
| 故障       | Guest 崩溃、VMM 退出、管理服务重启后不会泄漏资源或误报成功     |
| 性能       | 冷/热缓存、单实例/并发、不同任务类型分别测量                   |

部署入口参考：[Kata Quick Start][kata-quickstart]、[Kata + Firecracker 配置指南][kata-firecracker-guide]、[Firecracker Getting Started][fc-getting-started]。

### 16.2 误区：Kata 与 Firecracker 是同类替代品

更准确的认识是：Kata 是容器集成层，Firecracker 是 VMM 层，两者可以组合。真正的同层比较应明确是在比较容器运行体系，还是比较 VMM。

### 16.3 误区：microVM 不需要 Guest 内核

microVM 仍然有 Guest 内核、内存和 vCPU。精简的是设备与实现范围，而不是把 VM 变成普通容器。

### 16.4 误区：Kata 每个容器都会单独创建一台 VM

在典型 Kubernetes 模型中，一台 VM 对应一个 Pod。同一 Pod 的多个容器通常共享 Guest 内核。

### 16.5 误区：kata-agent 会转发每个系统调用

kata-agent 负责管理工作负载；普通系统调用由 Guest Linux 处理。不要把管理协议路径和应用运行路径混为一谈。

### 16.6 误区：VMM 占用几 MiB，整个 Sandbox 就只占几 MiB

VMM 开销、Guest 内存与业务实际内存是不同口径；做容量规划还要避免在不同统计指标之间重复计算同一部分内存。

### 16.7 误区：有快照就能安全地克隆任意运行状态

快照还涉及磁盘、外部连接、身份、随机状态、凭证和格式兼容性。快速恢复机制不是完整的多租户克隆产品。

### 16.8 误区：VM 隔离意味着可以随意挂载宿主机目录

虚拟化不会取消显式授权。暴露敏感目录、控制接口或高权限凭证，仍然可能让任务影响宿主机或平台。

### 16.9 误区：一个旧功能矩阵能代表所有后续版本

内存热插拔和部分设备热插拔已经是需要按新版本重新核对的例子。还必须区分上游实现、开发预览状态和 Kata 实际集成。

这些误区的依据分别见前文对应章节；涉及版本能力时，以[第十章](#chapter-10)的分层核对方法为准。

---

<a id="chapter-17"></a>

## 十七、术语速查与最终总结

### 17.1 术语速查

| 术语               | 本文中的含义                                         |
| ------------------ | ---------------------------------------------------- |
| Host               | 运行 VMM 和管理组件的宿主侧环境                      |
| Guest              | 虚拟机内部的环境                                     |
| KVM                | Linux 内核的虚拟化接口与实现                         |
| VMM                | 管理 VM、Guest 内存、vCPU 和设备的虚拟机监控器       |
| microVM            | 精简设备与实现范围、强调轻量运行的虚拟机设计         |
| OCI Image          | 容器镜像格式与配置规范                               |
| OCI Runtime        | 容器运行配置与生命周期相关规范                       |
| CRI                | kubelet 与容器运行时服务的接口                       |
| containerd shim v2 | containerd 与底层运行时的集成接口与运行模型          |
| RuntimeClass       | Kubernetes 中选择运行时配置的资源                    |
| Kata runtime       | 宿主侧容器与 VM 生命周期集成组件                     |
| kata-agent         | Guest 内负责管理容器和进程的代理                     |
| rootfs             | 某个运行环境看到的根文件系统                         |
| snapshotter        | 容器存储视图或快照管理组件，不等同于 VM 运行状态快照 |
| virtio             | Guest 与虚拟设备后端协作的一类半虚拟化接口体系       |
| virtio-blk         | 虚拟块设备接口                                       |
| virtio-net         | 虚拟网络设备接口                                     |
| virtio-fs          | 宿主侧文件系统与 Guest 共享的机制                    |
| virtio-mem         | Guest 动态内存管理设备机制                           |
| TAP                | 常用于接入 VM 网络的宿主侧虚拟网络设备               |
| vsock              | 用于 Guest 与宿主侧等场景的 socket 通信机制          |
| VFIO               | 与设备安全访问、分配和直通相关的 Linux 框架          |
| jailer             | 为 Firecracker 宿主进程设置受限运行环境的工具        |
| Sentry             | gVisor 中实现应用内核语义的组件                      |

这些术语在本文对应章节有上下文说明；需要深入接口细节时，参见下一章官方资料。

### 17.2 最后记住三个问题

**第一，我要向上层提供什么？**

是标准容器/Pod 体验，还是更贴近 VM 生命周期的自定义 Sandbox API？

**第二，我需要怎样的隔离边界？**

是共享宿主机内核的普通容器，还是 gVisor 的应用内核，或者 Guest Linux + VMM 的虚拟机边界？

**第三，我需要哪些实际能力？**

包括存储、网络、设备、资源调整、快照恢复，以及它们在具体版本和集成路径中的可用程度。

最终结论是：

> **Kata Containers 是“以容器方式使用虚拟机”的运行时系统；Firecracker 是“运行轻量虚拟机”的底层组件。可以选择 Kata + Firecracker，也可以选择 Kata + 其他 VMM，还可以在 Firecracker 之上构建自己的 Sandbox 运行体系。**
>
> **选型应从接口语义、信任边界和工作负载需求出发，而不是把两个不同层次的项目简单比较成谁替代谁。**

---

<a id="references"></a>

## 十八、官方资料与延伸阅读

正文中的引用均可点击。以下按学习主题集中列出资料及其用途。

**阅读提醒：**`main` 链接会随项目更新；指定版本链接有利于复现。概览文档与底层功能文档不一致时，应进一步核对目标版本及实现，不要忽略集成层差异。

### 18.1 Kata Containers：架构、后端与部署

| 资料 | 阅读重点 |
| --- | --- |
| [Kata Containers Architecture][kata-architecture] | shim v2、宿主与 Guest 组件、容器创建和整体架构 |
| [Virtualization in Kata Containers][kata-virtualization] | Pod 与 VM 的映射、不同 VMM 后端能力与限制 |
| [Guest Assets][kata-guest-assets] | Guest kernel、Guest rootfs、业务容器镜像之间的关系 |
| [Kata Agent][kata-agent] | Guest agent 的角色、ttRPC 协议和配置入口 |
| [Kata Storage Architecture][kata-storage] | 容器 rootfs 与卷如何接入 Guest |
| [Kata Networking Architecture][kata-networking] | veth、TAP、TC 重定向与网络集成 |
| [Kata Containers with virtio-fs][kata-virtiofs] | 文件系统共享、部署与安全注意事项 |
| [Configure Kata Containers to use Firecracker][kata-firecracker-guide] | Kata + Firecracker 的具体集成与 devmapper 存储路径 |
| [Kata Limitations][kata-limitations] | privileged、checkpoint/restore、网络与资源管理限制 |
| [Kata Quick Start Guide][kata-quickstart] | 入门与安装文档入口 |
| [Kata versions.yaml][kata-versions] | 当前分支记录的依赖版本；部署时应切到目标 release |

### 18.2 Firecracker：核心架构与安全

| 资料 | 阅读重点 |
| --- | --- |
| [Firecracker Repository][fc-repo] | 项目定位、平台要求与官方文档入口 |
| [Firecracker Design][fc-design] | 进程/线程模型、网络与存储集成、威胁模型 |
| [Firecracker Getting Started][fc-getting-started] | Guest kernel、rootfs、API 和 VM 启动流程 |
| [Firecracker Specification][fc-spec] | 启动性能与内存开销的测试口径和条件 |
| [Firecracker Jailer][fc-jailer] | 宿主侧权限降低、隔离和资源约束 |
| [Firecracker Seccomp][fc-seccomp] | VMM 宿主线程的系统调用过滤 |
| [Firecracker Releases][fc-releases] | 功能演进、开发预览与缺陷修复记录 |

### 18.3 Firecracker：快照、动态内存与设备

| 资料 | 阅读重点 |
| --- | --- |
| [Firecracker Snapshotting][fc-snapshots] | 状态与内存文件、磁盘责任、网络、兼容性和安全 |
| [Handling Page Faults on Snapshot Resume][fc-pagefaults] | 按需加载、缺页处理与 userfaultfd |
| [Network Connectivity for Clones][fc-clone-network] | 多个恢复实例的网络处理 |
| [Memory Hotplugging with virtio-mem][fc-memory-hotplug] | 动态内存区域、Guest 协作和宿主侧保护 |
| [Device Hotplugging，v1.16.0][fc-device-hotplug] | 指定版本的 PCI virtio 设备热插拔开发预览能力 |
| [firecracker-containerd][fc-containerd] | 容器集成层、Guest agent 与 rootfs 构建的架构参考 |

### 18.4 Kubernetes、containerd 与 OCI

| 资料 | 阅读重点 |
| --- | --- |
| [Kubernetes RuntimeClass][k8s-runtimeclass] | runtimeClassName、handler 与节点调度约束 |
| [Kubernetes Pod Overhead][k8s-overhead] | 将运行时额外成本纳入 Pod 资源管理 |
| [containerd Runtime v2][containerd-runtime-v2] | shim v2 接口与运行时集成 |
| [containerd devmapper snapshotter][containerd-devmapper] | 块设备型 snapshotter 的配置与存储管理 |
| [OCI Runtime Specification][oci-runtime] | 容器配置、生命周期与 Linux 运行设置 |
| [OCI Image Specification][oci-image] | 容器镜像层、配置与元数据 |

### 18.5 Linux 与 gVisor：补齐底层认识

| 资料 | 阅读重点 |
| --- | --- |
| [Linux KVM API][kvm-api] | /dev/kvm、VM/vCPU 文件描述符与 ioctl |
| [gVisor Architecture and Security Introduction][gvisor-intro] | 普通容器、虚拟化和 Sentry 应用内核之间的区别 |
| [gVisor Platform Guide][gvisor-platforms] | 为什么 gVisor 使用 KVM 也不等同于启动 Guest Linux |

### 18.6 建议的阅读顺序

先阅读 Kata Architecture 与 Firecracker Design，建立分层认识；再阅读 RuntimeClass、Kata Guest Assets、Storage 和 Networking，把容器语义与 VM 机制连接起来。

需要构建快照型 Sandbox 时，再进入 Firecracker Snapshotting、缺页处理与克隆网络文档。最后结合目标版本的配置指南和限制说明完成验证，而不是直接拼接来自不同年份的安装命令。

---

<!-- Reference-style links: all external links are collected here for maintenance. -->

[kata-architecture]: https://github.com/kata-containers/kata-containers/blob/main/docs/design/architecture/README.md
[kata-virtualization]: https://github.com/kata-containers/kata-containers/blob/main/docs/design/virtualization.md
[kata-guest-assets]: https://github.com/kata-containers/kata-containers/blob/main/docs/design/architecture/guest-assets.md
[kata-agent]: https://github.com/kata-containers/kata-containers/blob/main/src/agent/README.md
[kata-storage]: https://github.com/kata-containers/kata-containers/blob/main/docs/design/architecture/storage.md
[kata-networking]: https://github.com/kata-containers/kata-containers/blob/main/docs/design/architecture/networking.md
[kata-virtiofs]: https://github.com/kata-containers/kata-containers/blob/main/docs/how-to/how-to-use-virtio-fs-with-kata.md
[kata-firecracker-guide]: https://github.com/kata-containers/kata-containers/blob/main/docs/how-to/how-to-use-kata-containers-with-firecracker.md
[kata-limitations]: https://github.com/kata-containers/kata-containers/blob/main/docs/Limitations.md
[kata-quickstart]: https://github.com/kata-containers/kata-containers/blob/main/docs/quick-start-guide.md
[kata-versions]: https://github.com/kata-containers/kata-containers/blob/main/versions.yaml
[fc-repo]: https://github.com/firecracker-microvm/firecracker
[fc-design]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/design.md
[fc-getting-started]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/getting-started.md
[fc-spec]: https://github.com/firecracker-microvm/firecracker/blob/main/SPECIFICATION.md
[fc-jailer]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/jailer.md
[fc-seccomp]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/seccomp.md
[fc-releases]: https://github.com/firecracker-microvm/firecracker/releases
[fc-snapshots]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/snapshot-support.md
[fc-pagefaults]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/handling-page-faults-on-snapshot-resume.md
[fc-clone-network]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/network-for-clones.md
[fc-memory-hotplug]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/memory-hotplug.md
[fc-device-hotplug]: https://github.com/firecracker-microvm/firecracker/blob/v1.16.0/docs/device-hotplug.md
[fc-containerd]: https://github.com/firecracker-microvm/firecracker-containerd
[k8s-runtimeclass]: https://kubernetes.io/docs/concepts/containers/runtime-class/
[k8s-overhead]: https://kubernetes.io/docs/concepts/scheduling-eviction/pod-overhead/
[containerd-runtime-v2]: https://github.com/containerd/containerd/blob/main/docs/runtime-v2.md
[containerd-devmapper]: https://github.com/containerd/containerd/blob/main/docs/snapshotters/devmapper.md
[oci-runtime]: https://github.com/opencontainers/runtime-spec
[oci-image]: https://github.com/opencontainers/image-spec
[kvm-api]: https://docs.kernel.org/virt/kvm/api.html
[gvisor-intro]: https://gvisor.dev/docs/architecture_guide/intro/
[gvisor-platforms]: https://gvisor.dev/docs/architecture_guide/platforms/
