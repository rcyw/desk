---
title: 'Firecracker 如何运行 microVM：从 KVM 到设备与 I/O'
description: 从 KVM、虚拟 CPU 和地址转换入手，追踪 Firecracker 如何启动 microVM、提供 VirtIO 设备并管理 I/O、安全隔离和快照。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: Firecracker · Design
    url: https://github.com/firecracker-microvm/firecracker/blob/main/docs/design.md
  - label: Firecracker · microVM builder
    url: https://github.com/firecracker-microvm/firecracker/blob/main/src/vmm/src/builder.rs
  - label: Linux Kernel · KVM API
    url: https://docs.kernel.org/virt/kvm/api.html
---

Firecracker 是运行在 Linux 用户态的虚拟机监控器（VMM）。KVM 负责执行 Guest CPU，Firecracker 负责组装 microVM、提供虚拟设备并管理生命周期。本文沿着启动、CPU、内存和 I/O 的路径，拆解它们各自承担的工作。

本文以 Linux 宿主机、Linux Guest 和 KVM 为主，CPU 权限和地址转换主要以 x86-64 为例。设备通路重点看 Firecracker 内置的 VirtIO 网络与块设备。

原稿整理于 2026 年 9 月 14 日。部分源码链接指向上游 `main`，具体部署或对照源码时应以选定版本为准。图中的顺序体现主要依赖关系。

关心 Firecracker 如何与容器运行时组合，可以接着读 [Kata Containers 与 Firecracker：容器隔离与 Agent 沙箱选型](../kata-containers-and-firecracker/)。

<a id="s01"></a>

## 1. 先建立整体模型

**VMM，Virtual Machine Monitor，虚拟机监控器，是负责构建、运行和管理虚拟机器的软件。**

这里的 Monitor 不是观察 CPU 使用率的“监控面板”，而是控制虚拟机器运行的软件组件。

**Firecracker 是运行在 Linux 用户态的轻量级 VMM：它利用 KVM 和硬件虚拟化能力执行 Guest，并提供 Guest 所需要的内存、虚拟设备和生命周期管理。** 依据：[Firecracker 设计文档][fc-design]。

最容易理解整个体系的方式，是把三个问题分开：

| 问题 | 主要回答 |
| --- | --- |
| 这台虚拟机器由谁组装？ | Firecracker 配置 vCPU、Guest 内存、内核启动环境及虚拟设备 |
| Guest 指令由谁执行？ | 真实 CPU 在 KVM 管理的硬件虚拟化环境中执行 |
| Guest 的网络、磁盘请求由谁连接到 Host？ | Guest 驱动、虚拟设备后端与 Host 的网络、文件等机制共同完成 |

可以用一句话概括：

> **Linux 提供底层机制，Firecracker 组织资源并实现机器和设备行为，Guest Linux 在这台虚拟机器里运行。**

以下是职责关系，不是每条 Guest 指令都逐层经过的软件调用栈：

```text
Host 上的管理程序
        │ 配置与生命周期请求
        ▼
Firecracker 用户态 VMM
        │
        ├── KVM 接口 ───────────────► Guest CPU 执行环境
        ├── 内存映射与内存注册 ─────► Guest RAM
        ├── VirtIO 块设备后端 ──────► Host 磁盘镜像文件
        └── VirtIO 网络设备后端 ────► Host TAP 接口
```

上面的四条通路分别对应机器执行、内存和设备实现；具体接口可在 [KVM API][kvm-api]、[VM 源码][fc-vm]、[块设备源码][fc-block]和[网络设备源码][fc-net]中查看。

<a id="s02"></a>

## 2. 从真实机器理解 VMM、Host 和 Guest

### 2.1 一个操作系统需要的不只是一个进程入口

不考虑虚拟化时，可以先把计算机理解成：

```text
应用程序
   │ 系统调用
   ▼
Linux 内核
   │ 管理和访问硬件
   ▼
CPU / 内存 / 中断 / 时钟 / 磁盘 / 网卡
```

Linux 内核的工作前提，是存在一套它可以管理的机器资源和硬件接口。

如果希望同一台服务器上再运行一个 Linux 内核，不能只把内核文件当成普通可执行程序运行。它还需要自己的 CPU 状态、地址空间、启动信息、中断和设备接口。

VMM 的任务，就是构建这样的机器环境。例如：

```text
一台示例虚拟机器：

vCPU：      2 个
Guest RAM：512 MiB
块设备：   1 个
网络设备： 1 个
操作系统： Linux
```

这不是另一套独立的物理硬件，而是由 **宿主机资源、软件维护的机器状态和硬件虚拟化机制** 共同实现。Firecracker 的启动构建代码负责把这些部分连接起来。依据：[builder.rs][fc-builder]。

### 2.2 Host 和 Guest 分别是什么？

**Host** 是运行 Firecracker 的宿主机一侧，**Guest** 是虚拟机器及其操作系统一侧。

```text
Host 真实机器
└── Host Linux 内核
    └── Firecracker 进程
        └── 一台 microVM
            └── Guest Linux 内核
                ├── init
                ├── bash
                └── 业务应用
```

因此，这里有两套不同的内核：

| 内核        | 管理对象                                             |
| ----------- | ---------------------------------------------------- |
| Host Linux  | 真实 CPU、真实内存、宿主机设备和宿主机进程           |
| Guest Linux | 虚拟机器中的 vCPU、Guest 内存、虚拟设备和 Guest 进程 |

**Guest Linux 不是 Host Linux 的一个 namespace。** 它是运行在虚拟硬件环境中的另一份内核。依据：[Firecracker 设计文档][fc-design]。

### 2.3 VMM 与 Hypervisor 是不是同一个概念？

不同资料对 VMM、Virtual Machine Manager 和 Hypervisor 的使用有重叠，并不总有一条完全统一的术语边界。

本文采用便于分析 Linux/KVM 实现的划分：

```text
用户态 VMM：Firecracker、使用 KVM 加速的 QEMU 等
内核虚拟化子系统：KVM
硬件虚拟化机制：CPU 提供
```

先掌握这些组件的实际职责，比一开始争论它们究竟属于 Type 1 还是 Type 2 更有用。参考：[KVM API][kvm-api]、[QEMU 系统模拟简介][qemu-intro]。

<a id="s03"></a>

## 3. KVM、Firecracker 与 CPU 的分工

### 3.1 KVM 是什么？

KVM，即 Kernel-based Virtual Machine，是 Linux 内核中的虚拟化子系统。用户态程序通过 `/dev/kvm` 和相关 `ioctl()` 接口创建、配置与运行虚拟机。

**`/dev/kvm` 是接口入口，不是一台已经组装好的虚拟机器。**

例如，`KVM_CREATE_VM` 创建 VM 对象时，并不会顺便创建 vCPU 或分配完整的 Guest RAM。用户态还需要继续完成这些工作。依据：[KVM API][kvm-api]。

### 3.2 KVM 的对象为什么用 fd 表示？

Linux 经常使用文件描述符表示可以操作的内核对象。KVM 同样采用这种方式：

```text
open("/dev/kvm")
        │
        ▼
      kvm_fd
        │ KVM_CREATE_VM
        ▼
       vm_fd
        │ KVM_CREATE_VCPU
        ├────────────────────┐
        ▼                    ▼
    vcpu0_fd             vcpu1_fd
```

| 文件描述符 | 表示什么                                        |
| ---------- | ----------------------------------------------- |
| `kvm_fd`   | KVM 子系统接口，可查询能力并创建 VM             |
| `vm_fd`    | 一台 VM 的内核对象，可配置内存等资源并创建 vCPU |
| `vcpu_fd`  | 一个 vCPU 的内核对象，可配置寄存器并进入运行    |

这里的 fd 不是 Guest 的文件描述符，也不是每个对象都对应一个新的 `/dev/...` 路径。它们是 Host 用户态程序持有的内核对象句柄。参考：[kvm-ioctls 官方 crate 文档][kvm-ioctls]。

### 3.3 三层分工

| 层次 | 主要职责 | 不应误认为 |
| --- | --- | --- |
| CPU 硬件 | 执行 Guest 指令，提供受控进入、退出和地址转换能力 | 它能直接读取 Firecracker JSON 并自行创建虚拟机 |
| Linux KVM | 管理底层虚拟化状态，暴露 VM/vCPU 接口，处理部分虚拟化事件 | 它自动准备好 Guest 根文件系统、TAP 和所有设备 |
| Firecracker | 组装机器、加载 Guest 内核、实现设备后端、管理运行状态 | 它用 Rust 逐条解释所有 Guest CPU 指令 |

这三个层次共同构成实际运行环境。依据：[硬件虚拟化说明][hwvirt]、[KVM API][kvm-api]、[Firecracker 启动代码][fc-builder]。

### 3.4 为什么有了 KVM，还需要 Firecracker？

KVM 不会替使用者决定：

```text
使用哪一个 Guest Linux 内核？
Guest 内存有多大、布局是什么？
哪一个 Host 文件作为虚拟磁盘？
Guest 能看到什么设备？
网卡接到哪个 TAP？
启动请求如何变成机器构建流程？
如何暂停、保存状态、恢复和处理退出？
```

这些是用户态 VMM 及上层管理系统的职责。

因此：

```text
KVM：提供构建虚拟机所需的底层机制

Firecracker：利用这些机制实现一台具体的虚拟机器
```

这种关系可以在 Firecracker 的 [RPC 控制代码][fc-rpc]和[启动构建代码][fc-builder]中直接看到。

<a id="s04"></a>

## 4. Linux 接口与虚拟机器资源的对应关系

### 4.1 从 Guest 需求反推 Host 接口

| Guest 所需要的东西 | Host 提供的底层能力 | Firecracker 自己承担的工作 |
| --- | --- | --- |
| CPU | `/dev/kvm`、VM/vCPU fd、运行接口 | 配置 CPU 状态、启动 vCPU 线程、处理返回事件 |
| RAM | `mmap()` 等内存机制、KVM 内存注册 | 管理 Guest 内存区域和地址布局 |
| 磁盘 | Host 文件、同步或异步文件 I/O | 实现 VirtIO 块设备语义，处理请求与完成 |
| 网卡 | TAP、Host 网络栈 | 实现 VirtIO 网卡，处理发送和接收队列 |
| 设备通知 | `eventfd`、KVM ioeventfd/irqfd | 建立 Guest 通知、后端处理、中断注入之间的关系 |
| 管理入口 | Unix domain socket | 实现 HTTP API、解析配置、调用状态机 |
| 安全限制 | namespace、权限、seccomp、cgroup | 与 jailer、外部管理程序协同限制 VMM |
| 快照恢复 | 文件映射、缺页机制、KVM 状态接口 | 保存和重建 Guest 内存、CPU 与设备状态 |

上述各行分别对应 [VM][fc-vm]、[VirtIO 网络][fc-net]、[VirtIO 块设备][fc-block]、[MMIO 管理][fc-mmio]、[API 适配][fc-api-adapter]、[jailer][fc-jailer]和[快照文档][fc-snapshot]。

### 4.2 为什么不能把这些都叫作“操作系统设备”？

`/dev/kvm` 和 `/dev/net/tun` 确实是设备文件入口，但并不是所有能力都来自设备节点。

例如：

```text
Guest 内存：用户态内存映射 + KVM 内存注册
虚拟磁盘：  普通的 Host 后端文件
管理 API：  Unix domain socket
事件通知：  eventfd
资源限制：  cgroup 等机制
```

更准确的总称是：

> **Linux 提供的内核接口与资源机制。**

尤其要避免把 Guest RAM 想成通过 `/dev/mem` 随意拿出一块宿主机物理内存。Firecracker 的普通 Guest RAM 路径是用户态映射和 KVM 注册。依据：[vm.rs][fc-vm]。

### 4.3 封装系统调用，不等于没有自身实现

可以用一个工程类比帮助理解：数据库也依赖文件 I/O、内存映射和网络接口，但数据库的价值并不只是“调用这些接口”，还包括数据结构、事务和协议语义。

同样，Firecracker 的关键工作不仅是拿到 Linux 资源，还包括：

```text
让这些资源符合 Guest 所期待的机器行为
```

其中最重要的例子，就是 VirtIO 虚拟设备模型。后面的设备章节会展开这一点。

<a id="s05"></a>

## 5. 从宿主机看：进程、线程与两层调度

### 5.1 一个 Firecracker 进程对应一台 microVM

在启用 API 的典型运行模式下，可以先把核心线程结构理解成：

```text
Host Linux

firecracker 进程
│
├── API 线程
│   └── 管理请求：配置、启动、暂停、快照等
│
├── VMM 主线程
│   └── 事件循环、设备后端、运行控制
│
├── vCPU 0 线程
│   └── 通过 KVM_RUN 执行 Guest
│
└── vCPU 1 线程
    └── 通过 KVM_RUN 执行 Guest
```

这是核心模型，不是对所有构建和配置的线程数量作严格承诺。例如，是否启用 API、调试功能或其他后端，会影响具体线程构成。依据：[设计文档][fc-design]、[vCPU 源码][fc-vcpu]。

### 5.2 vCPU 是什么？

从 Guest 看，vCPU 是可以运行任务的处理器。

从 Host 看，它对应 KVM 维护的一份虚拟 CPU 状态，并由 Firecracker 的一个宿主机线程驱动执行。

vCPU 不是凭空产生的一颗物理 CPU，也不天然对应一个独占的物理核心。Firecracker 会为 vCPU 启动线程，让其进入运行状态机。依据：[VM 的线程启动实现][fc-vm]。

### 5.3 为什么会有两层调度？

```text
Guest Linux 调度器
    决定哪个 Guest 任务运行在某个 vCPU 上

Host Linux 调度器
    决定承载这个 vCPU 的线程何时获得真实 CPU 时间
```

由这一结构可以推导：

> Guest 中一个任务处于 runnable 状态，不等于它此刻正在物理 CPU 上执行；承载它的 vCPU 线程也可能正在等待 Host 调度。

同样：

```text
Guest 运行 100 个进程
```

不等于：

```text
Host 出现 100 个一一对应的普通进程
```

Guest 的进程表、PID 和任务调度由 Guest 内核维护。Host 直接调度的是 Firecracker 的 vCPU 线程及其他宿主机线程。该理解来自上述[进程/线程架构][fc-design]。

### 5.4 管理面与执行面不是同一条路径

```text
管理面：
API 请求 → VMM 控制逻辑

CPU 执行面：
vCPU 线程 → KVM_RUN → Guest 指令执行

设备数据面：
Guest 驱动 → 队列 → 设备后端 → Host 资源
```

API 线程并不位于每条 Guest 指令或每次磁盘数据传输的快速路径上。依据：[设计文档][fc-design]。

<a id="s06"></a>

## 6. 从配置到启动：Firecracker 如何组装一台机器

### 6.1 第一步：接收机器配置

典型模式下，Firecracker 通过 Unix domain socket 提供 HTTP API。

| 配置资源             | 主要含义                                     |
| -------------------- | -------------------------------------------- |
| `machine-config`     | vCPU 数量、Guest 内存大小等                  |
| `boot-source`        | Guest 内核路径、内核启动参数、可选 initrd 等 |
| `drives`             | 虚拟磁盘及其 Host 后端文件                   |
| `network-interfaces` | 虚拟网卡及其 TAP 后端                        |

配置完成后，向动作接口提交：

```json
{
  "action_type": "InstanceStart"
}
```

才进入相应的启动流程。**Firecracker 进程已经存在，不代表 Guest 已经启动。** 除 API 配置外，项目也支持配置文件启动；具体参数以选定版本为准。依据：[入门文档][fc-start]。

### 6.2 API 请求怎样进入 VMM？

概念上：

```text
Host 管理程序
    ↓ HTTP over Unix socket
API 线程
    ↓ 解析为内部 VMM 操作
channel 传递请求 + eventfd 通知
    ↓
VMM 控制逻辑
    ↓
创建、配置和启动机器
```

channel 承载请求内容，eventfd 提供可被事件循环等待的通知；两者职责不同。依据：[api_server_adapter.rs][fc-api-adapter]。

### 6.3 第二步：创建 VM 与 vCPU

Firecracker 使用 KVM 创建 VM，并按照配置创建 vCPU。

此时可以理解为：

```text
VM 对象已经存在
vCPU 对象已经存在

但还没有完成一台可运行机器的全部配置
```

需要继续设置内存、设备、内核镜像和初始 CPU 状态。依据：[VM 实现][fc-vm]。

### 6.4 第三步：建立 Guest RAM

以 512 MiB Guest 内存为例：

```text
Firecracker 的 Host 虚拟地址空间
        │ 创建内存映射
        ▼
Guest RAM 的后备内存
        │ 向 KVM 注册 GPA 与 HVA 的对应关系
        ▼
Guest 可见的一组物理内存区域
```

Firecracker 使用 `GuestMemoryMmap` 一类结构管理这些内存区域。配置 Guest 内存大小，不等于要求 Host 提供一整块物理连续的同等大小内存，也不意味着全部页面必然已经驻留。依据：[内存注册源码][fc-vm]。

### 6.5 第四步：加载 Guest 内核

需要区分几个容易混淆的对象：

| 对象                   | 含义                                      |
| ---------------------- | ----------------------------------------- |
| Firecracker 可执行文件 | 运行在 Host 上的 VMM 程序                 |
| Guest 内核镜像         | 将在虚拟机器中执行的 Linux 内核           |
| rootfs 后端文件        | Guest 根文件系统所在的磁盘内容            |
| 可选 initrd/initramfs  | 为 Guest 早期启动提供的内存中用户空间内容 |

常见示例：

```text
firecracker   → Host 上运行的 VMM
vmlinux       → Guest Linux 内核镜像示例
rootfs.ext4   → Guest 根文件系统镜像示例
```

文件名是示意，不表示所有 CPU 架构和构建都使用相同格式。

Firecracker 把 Guest 内核加载到 Guest 内存中，并准备启动协议要求的数据。rootfs 通常作为虚拟块设备提供，不能把“加载内核”和“把整个磁盘镜像读入 RAM”混为一谈。依据：[入门文档][fc-start]、[builder.rs][fc-builder]。

### 6.6 第五步：构建设备与启动状态

一台能启动的机器，还需要让 Guest 知道内存和设备在哪里，以及从什么状态开始执行。

Firecracker 的装配工作包括 Guest 地址布局、设备挂接、启动参数，以及架构相关的 CPU 和系统启动信息。

```text
Guest RAM 中：
    内核代码与数据
    启动参数与必要的数据结构
    可选 initrd

机器模型中：
    vCPU
    虚拟设备
    中断和相关平台状态
```

具体路径涉及 `load_kernel()`、设备挂接和 `configure_system_for_boot()`。不同架构会走不同实现。依据：[builder.rs][fc-builder]。

### 6.7 第六步：让 vCPU 开始执行

当前源码把“构建完成”和“开始运行”分开：

```text
build_microvm_for_boot()
    ↓
创建并配置机器，vCPU 线程初始处于暂停状态
    ↓
resume_vm()
    ↓
vCPU 进入运行状态
    ↓
KVM_RUN
```

`build_and_boot_microvm()` 连接这两个阶段。依据：[启动函数源码][fc-builder]。

随后，Guest Linux 执行自己的初始化逻辑、识别设备、挂载根文件系统并启动用户空间。

Firecracker 的直接内核加载路径不要求先运行传统 PC 的完整 BIOS/UEFI 和磁盘引导程序链路；但这不表示完全不需要启动协议、平台信息或 CPU 初始状态。

### 6.8 启动全链路

```text
创建 Firecracker 进程
        ↓
读取配置 / 接收 API 请求
        ↓
创建 KVM VM 与 vCPU
        ↓
建立并注册 Guest 内存
        ↓
加载 Guest 内核，挂接虚拟设备
        ↓
准备架构相关启动状态
        ↓
启动 vCPU 执行
        ↓
Guest Linux 初始化
        ↓
Guest 应用运行
```

这张图展示逻辑阶段，不是对内部调用顺序的逐行还原。

<a id="s07"></a>

## 7. CPU 执行：KVM_RUN、Ring 与 VM exit

### 7.1 普通 Guest 指令由真实 CPU 执行

假设 Guest 程序执行：

```c
result = a + b;
```

对应的普通机器指令通常直接由真实 CPU 在 Guest 执行环境中执行，而不是每条指令都交给 Firecracker 的 Rust 代码模拟。

```text
不是：
Guest 加法 → Firecracker 模拟加法 → 返回结果

而是：
Firecracker 配置环境 → KVM 进入 Guest → CPU 执行 Guest 指令
```

这里的“直接执行”仍受到虚拟化控制和地址转换约束，不等于 Guest 获得宿主机的全部权限。依据：[硬件虚拟化说明][hwvirt]。

### 7.2 Guest 内核也能在 Ring 0，为什么不会控制 Host？

以 Intel VT-x 为例，需要分清两个维度。

**第一维：传统权限级别。**

```text
Ring 3：应用程序
Ring 0：操作系统内核
```

**第二维：虚拟化执行环境。**

```text
VMX root operation：Host 一侧
VMX non-root operation：Guest 一侧
```

两者组合形成以下简化模型：

|              | Host 一侧                  | Guest 一侧  |
| ------------ | -------------------------- | ----------- |
| 应用权限级别 | Firecracker、Host 普通应用 | Guest 应用  |
| 内核权限级别 | Host Linux、KVM            | Guest Linux |

**Guest Ring 0 不等于 Host Ring 0。**

Guest 内核获得的是虚拟机器内部的内核执行权限；哪些操作允许直接执行、哪些操作需要被拦截，由硬件虚拟化控制状态决定。Intel 的相关控制结构称为 VMCS。这里的 VMX root 也不是 Linux 用户账户里的 `root` 用户。依据：[硬件虚拟化说明][hwvirt]。

AMD 与 aarch64 使用不同的架构术语，不应把 Intel 的名称当成所有平台通用的寄存器和执行模式名称。

### 7.3 Guest 系统调用进入哪一个内核？

Guest 程序执行：

```c
read(fd, buffer, size);
```

首先进入的是：

```text
Guest 应用
    ↓ 系统调用
Guest Linux 内核
```

不是：

```text
Guest 应用 → Host Linux
```

也不是：

```text
Guest 应用 → Firecracker 实现的 read 系统调用
```

普通的 Guest 用户态与内核态切换可以在 Guest 执行环境内发生。系统调用处理后续是否触发虚拟化退出，要看它涉及的操作、设备交互和拦截配置，不能简单断言“每次 syscall 都会 VM exit”。参考：[硬件虚拟化说明][hwvirt]。

始终区分两套上下文：

```text
Guest 系统调用：
Guest App → Guest Kernel

Host 系统调用：
Firecracker → Host Kernel
```

### 7.4 KVM_RUN 是什么？

vCPU 线程通过：

```text
ioctl(vcpu_fd, KVM_RUN, ...)
```

请求 KVM 运行该 vCPU。它不是“执行一条指令”的接口，而是进入一段 Guest 执行过程，直到需要返回用户态处理某种情况。

KVM 和用户态还通过映射的 `struct kvm_run` 区域交换退出原因及相关数据。这个运行控制区与 Guest RAM 是不同的对象，不要因为二者都可能涉及 `mmap()` 就混为一谈。依据：[KVM API][kvm-api]、[kvm-ioctls 文档][kvm-ioctls]。

下面是概念伪代码，不可直接编译，也不是 Firecracker 源码的逐行翻译：

```text
配置 VM、Guest 内存和 vCPU 初始状态

只要 vCPU 没有结束：
    如果当前需要暂停：
        等待恢复或退出请求
        继续状态机

    调用 KVM_RUN

    如果被信号或控制请求打断：
        处理暂停、退出等控制事件
    否则如果有需要用户态处理的设备访问：
        按地址和设备类型处理访问
    否则如果 Guest 请求关闭或发生运行错误：
        按对应架构和状态机处理
    否则：
        处理该返回原因

    根据状态决定是否再次进入 Guest
```

Firecracker 的 `run_emulation()` 会调用封装后的 vCPU `run()`，并处理其结果；外层还有暂停、运行和结束状态机。函数名中出现 emulation，并不意味着每条 Guest 指令都在被软件解释。依据：[vcpu.rs][fc-vcpu]。

### 7.5 VM entry 与 VM exit

**VM entry** 表示进入 Guest 执行环境；**VM exit** 表示从 Guest 执行环境退出到 Host 一侧。

某些被配置为拦截的指令、设备操作或事件可能触发 VM exit。但必须区分：

```text
硬件 VM exit
    ≠
KVM_RUN 必然返回 Firecracker 用户态
```

实际路径可能是：

```text
Guest 执行
    ↓
发生 VM exit
    ↓
KVM 在内核中处理
    │
    ├── 内核即可处理完成 ───────────► 再次进入 Guest
    │
    └── 需要用户态参与
            ↓
       KVM_RUN 返回
            ↓
       Firecracker 处理
            ↓
       再次调用 KVM_RUN
```

Linux 文档也区分了从 Guest 返回内核以及继续返回用户态的路径。依据：[内核 entry/exit 文档][kernel-entry]。

另一个重要区别是：

> **VM exit 首先是执行环境切换，不等于 Host 必然切换到另一个线程。**

是否发生宿主机调度，是另一个维度的问题。

<a id="s08"></a>

## 8. 内存实现：mmap、GVA、GPA、HVA 与 HPA

### 8.1 四种地址分别是什么？

| 缩写 | 全称                   | 从谁的视角理解                         |
| ---- | ---------------------- | -------------------------------------- |
| GVA  | Guest Virtual Address  | Guest 程序使用的虚拟地址               |
| GPA  | Guest Physical Address | Guest 认为的物理地址                   |
| HVA  | Host Virtual Address   | Firecracker 等 Host 进程使用的虚拟地址 |
| HPA  | Host Physical Address  | 真实机器的物理地址                     |

这四个概念能把 Guest 页表、Host 内存映射和 KVM 内存管理连接起来。参考：[KVM x86 MMU 文档][kvm-mmu]。

### 8.2 Guest CPU 的常见两阶段地址转换

在常见的硬件辅助两阶段转换中：

```text
Guest 程序使用的地址：GVA
              │
              │ Guest 页表
              ▼
Guest 认为的物理地址：GPA
              │
              │ KVM 管理的第二阶段映射
              │ Intel EPT / AMD NPT
              ▼
真实机器的物理地址：HPA
```

Guest 内核负责自己的虚拟地址空间；KVM 管理的第二阶段转换限制 Guest 物理地址能够映射到哪些真实内存页面。

因此：

> **Guest 内核修改自己的页表，并不意味着它可以绕过第二阶段映射、任意选择宿主机物理内存。**

这里描述的是启用相应硬件能力的常见路径，不是穷举 KVM 所有 MMU 模式。依据：[KVM x86 MMU 文档][kvm-mmu]。

### 8.3 Firecracker 如何访问同一份 Guest RAM？

Firecracker 在 Host 用户态使用 HVA 访问 Guest RAM 的后备内存。

```text
Guest CPU 一侧：
GVA → GPA → HPA

Firecracker 一侧：
HVA → HPA
```

注册内存时，它告诉 KVM：

```text
Guest 的某段 GPA 范围
          ↕
Firecracker 进程中的某段 HVA 范围
```

在一个已经注册且范围有效的内存区域内，可以把地址换算理解为：

```text
Host 访问地址 = 该区域的 HVA 起点 + (GPA - 该区域的 GPA 起点)
```

这只是区域内的地址对应关系。真实实现还需要处理多区域布局、边界验证、访问权限和生命周期。依据：[VM 内存注册源码][fc-vm]。

### 8.4 不要把 HVA 当成 Guest CPU 必经的第四层转换

错误模型：

```text
GVA → GPA → HVA → HPA
```

更准确的理解：

```text
Guest 的硬件转换：GVA → GPA → HPA

VMM 管理和访问后备内存：使用 HVA
```

HVA 是 Host 用户态管理这份内存的地址，不是 Guest CPU 两阶段硬件转换中额外必经的一层。依据：[KVM MMU 文档][kvm-mmu]。

### 8.5 为什么普通进程的内存能成为 Guest RAM？

这里的关键是两个视角：

```text
从 Host 看：
这些页面是映射到 Firecracker 地址空间的内存

从 Guest 看：
这些页面构成这台虚拟机器的物理内存
```

KVM 将两边的地址关系和虚拟化状态连接起来，所以不需要给 Guest 暴露宿主机的任意物理地址。

Firecracker 也可以通过这些映射加载内核、读取 virtqueue 描述符、访问 I/O 缓冲区。依据：[vm.rs][fc-vm]、[VirtIO 请求实现][fc-block-request]。

### 8.6 配置 RAM 与实际资源占用不是同一个数

由前面的映射模型可以区分：

```text
配置了多少 Guest RAM
建立了多大的 Host 虚拟地址映射
当前实际驻留了多少页面
整台 VM 消耗了多少 Host 内存
```

它们不是同一项指标。完整资源成本还可能涉及 VMM 自身、线程栈、设备状态和相关内核对象。

因此，不能把“Guest RAM = 512 MiB”直接当成“宿主机只需为整个 VM 预留 512 MiB”。这是根据资源构成作出的容量规划结论，不是某个固定开销数字。

<a id="s09"></a>

## 9. 虚拟设备：VirtIO、virtqueue、MMIO 与 PCI

### 9.1 Guest 看见的设备，不等于 Host 后端资源

以磁盘为例：

```text
Guest 看到：一个符合设备协议的块设备
Host 提供：一个保存磁盘内容的后端文件

Firecracker：实现设备行为，并连接两者
```

以网络为例：

```text
Guest 看到：一张虚拟网卡
Host 提供：一个 TAP 接口

Firecracker：实现网卡行为，并交换网络数据
```

**后端资源解决数据从哪里来、到哪里去；设备模型解决 Guest 怎样发现、配置和操作它。** 依据：[块设备实现][fc-block]、[网络实现][fc-net]。

### 9.2 VirtIO 是什么？

VirtIO 是驱动与设备之间的标准化接口。虚拟化场景下，Guest 内运行 VirtIO 驱动，VMM 或对应后端实现设备侧协议。

```text
Guest VirtIO 驱动
        ↕ VirtIO 协议
设备后端
        ↕ Host 接口
宿主机资源
```

它不要求完整模拟某一型号真实网卡或磁盘控制器的全部历史行为，而是提供适合虚拟化场景的设备接口。依据：[Linux VirtIO 文档][virtio]。

### 9.3 virtqueue：用共享内存传递请求

virtqueue 可以先理解成 Guest 驱动与设备后端共同访问的一组队列结构。

以常见的 split virtqueue 为例：

| 结构     | 可以先怎样理解                             |
| -------- | ------------------------------------------ |
| 描述符表 | 缓冲区地址、长度，以及设备可以读取还是写入 |
| 可用队列 | Guest 提交了哪些待处理描述符               |
| 已用队列 | 设备后端处理完成了哪些描述符               |

请求缓冲区和队列结构位于 Guest 内存中。Guest 提交请求，后端处理后更新完成信息；通知机制负责提示另一侧检查队列。依据：[Linux VirtIO 文档][virtio]。

示意：

```text
Guest 内存
┌──────────────────────────────────┐
│ 描述符：缓冲区地址、长度、读写方向 │
│ 可用队列：新请求                  │
│ 已用队列：已完成请求              │
│ 数据缓冲区                       │
└──────────────────────────────────┘
        ▲                    ▲
        │                    │
  Guest 驱动            Firecracker 后端
```

在本文讨论的典型路径中，设备缓冲区地址可以按 GPA 理解；扩展到含 IOMMU 等其他设备地址转换的环境时，需要进一步区分设备可见地址。

### 9.4 共享内存不等于完全没有复制或开销

共享队列避免了把每次设备操作都变成一个管理 API 请求，但不保证所有数据路径都零复制。

例如，网络后端仍需要与 TAP 交换数据，块设备后端仍需要向 Host 发起实际 I/O。请求验证、事件处理和完成通知也有成本。依据：[VirtIO 网络源码][fc-net]、[VirtIO 块设备源码][fc-block]。

### 9.5 MMIO 是什么？

MMIO，即 Memory-Mapped I/O，内存映射 I/O，是把设备寄存器放入地址空间的机制。

```text
普通 RAM 地址：读写内存内容

设备 MMIO 地址：读写设备寄存器或触发某种设备行为
```

例如，Guest 写一个队列通知寄存器，可以表示：“某个队列里有新请求。”

**MMIO 与 `mmap()` 不是同一个概念。** 前者描述设备接口在地址空间中的呈现方式，后者是 Linux 创建虚拟内存映射的系统调用。Firecracker 的 MMIO 设备管理代码负责分配设备地址和挂接相关通知。依据：[MMIO 管理源码][fc-mmio]。

### 9.6 VirtIO 与 MMIO、PCI 是不同层次

```text
VirtIO：驱动与设备按什么协议交互

VirtIO transport：这个设备怎样被发现、配置和通知
                 例如 virtio-mmio、virtio-pci
```

不要把 VirtIO 简化为“就是 MMIO”。反过来，PCI 设备的寄存器本身也可能使用 MMIO；“virtio-mmio 与 virtio-pci”是在比较 VirtIO transport，不是在说 PCI 完全不用内存映射寄存器。

版本说明：整理时查阅的 Firecracker `main` 入门文档已经说明，可通过 `--enable-pci` 启用 PCI VirtIO transport；不传该参数时使用 MMIO transport。使用 PCI 还需要匹配 Guest 内核要求。依据：[入门文档][fc-start]。

因此，不能把以下说法当成永远成立的结论：

```text
Firecracker 永远没有 PCI 支持
Firecracker 所有版本都只使用 virtio-mmio
```

本文后续使用 MMIO 通知路径讲原理，不代表这是所有版本、所有配置下的唯一路径。

<a id="s10"></a>

## 10. 设备通知：eventfd、epoll、ioeventfd 与 irqfd

### 10.1 为什么有队列后还需要通知？

共享队列告诉双方“请求和结果在哪里”，但还需要解决“什么时候去检查”的问题。

可以类比为：

```text
队列：放置工作内容的地方
通知：提示对方有新工作的门铃
```

设备协议允许批量处理、通知抑制等优化，因此不应假设每个请求都固定对应一个通知和一个中断。参考：[VirtIO 文档][virtio]。

### 10.2 eventfd 与 epoll 各自承担什么角色？

在这里可以先这样理解：

```text
eventfd：可通过 fd 表示和传递事件通知

epoll：让线程等待一组 fd 的就绪事件

事件循环：收到就绪事件后，分派到对应处理逻辑
```

Firecracker 的事件循环不仅处理设备通知，也可以处理控制请求通知。其 API 适配层使用 `EventFd`，并接入事件管理器。依据：[API 适配源码][fc-api-adapter]。

### 10.3 ioeventfd：Guest 通知设备后端

以 MMIO 路径为例，Firecracker 可以向 KVM 注册：某个设备通知地址与某个 eventfd 对应。

```text
Guest 驱动写入队列通知寄存器
        ↓
KVM 识别已注册的通知地址及匹配条件
        ↓
触发关联的 eventfd
        ↓
Firecracker 事件循环感知事件
        ↓
设备后端读取 virtqueue 并处理请求
```

源码中可以看到针对队列通知的 `register_ioevent()` 调用。依据：[MMIO 设备管理源码][fc-mmio]。

重要的是，这条路径可以避免先让该 vCPU 从 `KVM_RUN` 返回用户态，再由 vCPU 线程手工转发每次通知。

但它不等于：

```text
整个过程没有 VM exit
整个 I/O 都不需要用户态参与
```

设备后端仍然要完成相应工作。

### 10.4 irqfd：设备后端通知 Guest

反方向可以通过 irqfd 连接到 Guest 中断：

```text
设备后端处理完成
        ↓
更新 Guest 内存中的完成信息
        ↓
按协议需要触发中断 eventfd
        ↓
KVM 注入对应的虚拟中断
        ↓
Guest 驱动检查完成队列
```

`KVM_IRQFD` 把 eventfd 事件与 Guest 中断连接起来。依据：[KVM API][kvm-api]。

### 10.5 把请求与完成串起来

```text
Guest 驱动
    │ 写描述符和可用队列
    │ 通知
    ▼
KVM ioeventfd
    │
    ▼
Firecracker 设备后端
    │ 发起 Host I/O
    │ 更新已用队列
    │ 按需通知
    ▼
KVM irqfd
    │ 虚拟中断
    ▼
Guest 驱动
    │ 处理完成
    ▼
Guest 内核 / 应用继续执行
```

这是一条典型 I/O 通路示意，不表示所有寄存器访问和全部设备操作都必定经过同一个快捷路径。

<a id="s11"></a>

## 11. 磁盘路径：一次文件读取经过哪些层次

### 11.1 以读取 /etc/hostname 为例

假设 Guest 中执行：

```bash
cat /etc/hostname
```

先排除 Guest 页缓存命中的情况，考虑确实需要访问虚拟磁盘的路径：

```text
Guest 的 cat
    │ read()
    ▼
Guest Linux 的 VFS / 文件系统
    │ 文件内容对应哪些磁盘块？
    ▼
Guest 块层与 virtio-blk 驱动
    │ 提交块读取请求
    ▼
Guest 内存中的 virtqueue
    │ 通知
    ▼
Firecracker virtio-blk 后端
    │ 解析请求、验证缓冲区与范围
    │ 读取 Host 后端文件的对应位置
    ▼
Host 文件 I/O
    │ 数据返回
    ▼
Guest 内存中的目标缓冲区
    │ 更新完成信息、按需中断
    ▼
Guest Linux
    │
    ▼
cat 得到文件内容
```

其中，Firecracker 的请求处理围绕请求类型、扇区位置和 Guest 缓冲区等字段展开。依据：[块设备请求源码][fc-block-request]、[块设备实现][fc-block]。

### 11.2 Firecracker 通常不理解 Guest 文件路径

需要区分：

```text
Guest 中的文件路径：
/etc/hostname

Host 中的磁盘后端文件：
/var/lib/microvms/vm-001/rootfs.ext4
```

Guest 文件系统理解 `/etc/hostname` 对应哪些目录项、inode 和数据块。

Firecracker 的块设备后端主要理解：

```text
请求类型是什么？
读取虚拟磁盘的哪些扇区？
把数据写入 Guest 的哪些缓冲区？
```

所以不是：

```text
Guest 打开 /etc/hostname
    ↓
Firecracker 在 Host 上打开 /etc/hostname
```

**块设备后端提供的是磁盘块语义，而不是把 Guest 文件系统路径一对一转发为 Host 路径。** 依据：[request.rs][fc-block-request]。

### 11.3 并非每次 read 都会走完整磁盘路径

如果 Guest 页缓存已包含所需数据，Guest 内核可以直接满足读取，而不产生新的块设备请求。

同样，当请求到达 Host 后，是否访问真实存储设备，还与 Host 缓存和所选 I/O 模式有关。因此，完整理解是：

```text
Guest read
    不一定等于一次 virtio-blk 请求

一次 virtio-blk 请求
    不一定等于一次真实磁盘机械或闪存访问
```

这一区分是把文件读取语义与设备请求语义分层后的结果。Firecracker 内置块设备同时包含同步与异步 I/O 处理路径，具体机制应以配置和版本为准。依据：[块设备实现][fc-block]。

### 11.4 后端文件不是整个设备

Host 文件仅保存虚拟磁盘内容。Firecracker 还要提供队列、配置、请求解析、状态和完成通知。

因此：

```text
一个磁盘镜像文件
    +
一个符合 VirtIO 协议的块设备实现
    +
Guest 驱动
    =
Guest 能使用的虚拟磁盘通路
```

这正是“管理资源”和“实现设备行为”的区别。

<a id="s12"></a>

## 12. 网络与通信：TAP、virtio-net 和 vsock

### 12.1 TAP 是什么？

TAP 是让用户态程序与 Host 网络栈交换以太网帧的虚拟网络接口。

程序通过 `/dev/net/tun` 及相关接口与 TAP 关联，再通过文件描述符收发数据。TUN 主要处理三层 IP 包，TAP 处理二层以太网帧；Firecracker 的典型网卡后端使用 TAP。依据：[Linux TUN/TAP 文档][tuntap]。

一个容易混淆的方向问题是：

```text
Firecracker 向 TAP fd 写入帧
    → 相当于向 Host 网络栈注入从该 TAP 接口收到的帧

Firecracker 从 TAP fd 读取帧
    → 取得 Host 经该 TAP 接口发向用户态后端的帧
```

具体代码还会处理 VirtIO 网络头等细节；这里先关注网络方向。

### 12.2 Guest 发包的完整路径

```text
Guest 应用
    │ socket / send
    ▼
Guest Linux 网络栈
    │ IP 包与以太网帧
    ▼
Guest virtio-net 驱动
    │ 写入发送队列
    ▼
Firecracker virtio-net 后端
    │ 读取队列和数据缓冲区
    ▼
Host TAP 接口
    │
    ▼
Host bridge / 路由 / 防火墙 / NAT
    │
    ▼
外部网络
```

Firecracker 的网络实现负责处理发送和接收队列，并与 TAP 交换数据。依据：[virtio-net 源码][fc-net]。

接收方向可以反过来理解：

```text
外部网络 → Host 网络 → TAP → Firecracker 后端
    → Guest 接收缓冲区 → Guest 驱动 → Guest 网络栈 → 应用
```

这描述的是普通网络数据通路，并未展开所有 offload、元数据服务等特殊处理。

### 12.3 TAP 为什么不等于 Guest 网卡？

TAP 解决的是 Host 一侧如何与用户态交换网络帧。

Guest 驱动并不能直接使用一个 Host fd 或 TAP 名称作为自己的网卡。中间仍然需要一个设备模型：

```text
面向 Guest：
表现为符合 VirtIO 协议的网络设备

面向 Host：
使用 TAP 接口

Firecracker：
连接两者，并持续实现设备行为
```

因此，不能把实现理解成：

```text
创建 TAP → 把 TAP 名字传给 Guest → 工作结束
```

实际还要处理设备配置、特性协商、队列、缓冲区、通知与完成。依据：[virtio-net 源码][fc-net]。

### 12.4 Firecracker 不包办完整网络环境

即使已经配置了虚拟网卡，也不代表 Guest 自动具备：

```text
IP 地址
默认路由
DNS
Host 转发能力
NAT 或到目标网络的路由
合适的安全规则
```

TAP 后面的 bridge、路由、防火墙和网络隔离，通常由 Host 配置或外部管理程序完成。Guest 内部也需要正确配置网络。依据：[网络配置文档][fc-network]。

因此，排查“Guest 不能访问公网”时，不能只看 Firecracker 网卡是否创建成功，而要沿整条网络链路检查。

### 12.5 vsock：另一条 Host–Guest 通信通路

virtio-vsock 适合 Host 与 Guest 之间的通信，不必把控制通道建立在普通 IP 网络之上。

Firecracker 的实现将 Guest 侧的 vsock 通信连接到 Host 侧的 Unix domain socket。依据：[vsock 文档][fc-vsock]。

一个可用于 Sandbox 的设计示例：

```text
Host Sandbox 管理服务
        │ Unix domain socket
        ▼
Firecracker vsock 后端
        │ virtio-vsock
        ▼
Guest agent
        │
        ├── 执行命令
        ├── 返回执行状态
        └── 传输结果
```

这里的 Guest agent 和命令执行协议需要自行实现或集成。

**Firecracker 提供通信机制，不代表它已经提供一套完整的 Guest 远程命令执行服务。**

<a id="s13"></a>

## 13. 为什么不只是包装 /dev/kvm

### 13.1 原始理解抓住了什么？

可以先这样理解：

> Firecracker 在用户态调用 Linux 的 KVM、内存、文件与网络接口，利用这些接口运行虚拟机。

这个底层视角是正确的。

特别是它并没有自己重新实现 Host Linux 的进程调度器、整个物理内存管理器或硬件网络驱动。它依赖宿主机已有机制。

### 13.2 还缺少哪一层？

缺少的是：

> **把 Linux 资源组织成 Guest 能理解和使用的机器接口，并持续实现其行为。**

可以分为三个层次：

| 层次               | 示例                                                    |
| ------------------ | ------------------------------------------------------- |
| 接口封装           | 把 `ioctl()` 包装为更易用的 VM/vCPU 操作                |
| 资源和生命周期管理 | 分配内存、连接后端、加载内核、启动和暂停                |
| 机器与设备实现     | 设备配置、VirtIO 队列处理、请求验证、完成通知和状态维护 |

Firecracker 同时包含这些层次，而不是只做第一层。依据：[kvm-ioctls][kvm-ioctls]、[builder.rs][fc-builder]、[设备管理源码][fc-mmio]。

### 13.3 为什么不是一个“准备环境的脚本”？

即使已经得到：

```text
一个 KVM VM
两个 vCPU
一组 Guest 内存区域
一个 TAP
一个磁盘镜像文件
```

还需要完成机器启动，并在运行期间持续处理 vCPU 状态、设备请求和控制事件。

因此，在本文讨论的正常运行模式下，Firecracker 不会“准备好环境之后就退出”，而是这台 microVM 的常驻运行组件。依据：[vCPU 运行状态机][fc-vcpu]、[API/VMM 事件循环][fc-api-adapter]。

### 13.4 把这句话改写得更准确

较粗略的说法：

> Firecracker 包装了 `/dev/kvm`，再用其他操作系统设备准备网络和内存。

更准确的说法：

> **Firecracker 是基于 Linux 内核接口实现的用户态 VMM。它利用 KVM 驱动 Guest CPU 执行，利用宿主机内存映射提供 Guest RAM，利用 TAP 和文件提供网络与存储后端；同时，它实现机器装配、Guest 启动、虚拟设备协议和运行时管理。**

可以进一步压缩成：

```text
不是只有：Linux 接口封装

而是：
Linux 接口封装
    + 资源组织
    + 机器与设备语义
    + 运行生命周期
```

<a id="s14"></a>

## 14. 安全隔离：KVM、jailer、seccomp 与 cgroup

### 14.1 已经有虚拟机隔离，为什么还需要其他限制？

因为 Guest 不可信，处理 Guest 输入的 VMM 也不能被假定为永远没有漏洞。

Guest 可以通过虚拟设备协议与 VMM 交互，所以描述符、长度、地址、设备请求等都是需要正确处理的输入。

Firecracker 采用多层防护：虚拟化边界约束 Guest，进程级限制则进一步约束 VMM 自身。依据：[安全设计][fc-design]。

### 14.2 第一层：虚拟化边界

CPU 虚拟化和 KVM 管理的地址转换，使 Guest 内核不能把自身权限直接等同于 Host 内核权限。

但是，“拥有虚拟化隔离”不等于完全没有攻击面。虚拟设备实现、KVM 和其他相关组件仍属于需要正确实现和维护的系统边界。参考：[硬件虚拟化说明][hwvirt]、[Firecracker 设计][fc-design]。

### 14.3 第二层：seccomp 限制 Host 系统调用

在常规、受支持的生产构建中，Firecracker 默认按线程安装 seccomp 过滤器，限制 VMM 可以向 Host 发起的系统调用及部分参数。

版本与构建限定：整理时官方文档明确提醒，debug 二进制和实验性的 GNU 构建不默认安装这些过滤器；因此不能把“默认启用 seccomp”无条件套到所有构建类型。依据：[seccomp 文档][fc-seccomp]。

最重要的区别是：

```text
Host 上 Firecracker 的 seccomp：
限制 Firecracker 线程调用 Host Linux 的接口

Guest 内部的 seccomp：
限制 Guest 应用调用 Guest Linux 的接口
```

例如，即使 Host 上的某个 Firecracker 线程不能随意 `execve()`，也不意味着 Guest 不能运行 `bash`。

Guest 启动进程是 Guest 内核内部的行为，不是让 Firecracker 在 Host 上启动一个一一对应的 `bash` 进程。

### 14.4 第三层：jailer 准备受限执行环境

jailer 是配套的启动程序，用于准备受限制的 Host 环境，随后降低权限并 `exec` 进入 Firecracker。

其相关工作包括：

```text
准备资源和隔离目录
        ↓
设置 mount namespace、根目录隔离
        ↓
根据参数配置 cgroup、资源上限等
        ↓
按需加入指定的 network namespace
        ↓
降低 UID/GID 权限
        ↓
执行 Firecracker
```

该图只表示主要职责；具体顺序与可选行为以源码和参数为准。启用新的 PID namespace 等选项时，还会涉及额外的进程创建步骤。

**jailer 并不会无条件替使用者创建完整的隔离网络。** `--netns` 用于加入指定的 network namespace；TAP、路由等仍需结合外部环境准备。依据：[jailer 文档][fc-jailer]。

它的目的，是尽量限制 VMM 进程被攻破后能够触及的 Host 资源，而不是证明 VMM 永远无法被攻破。

### 14.5 cgroup 限制的对象是谁？

Host cgroup 限制的是承载虚拟机的 Firecracker 进程和线程，而不是直接操作 Guest 的每个进程。

```text
Host cgroup
└── Firecracker 进程
    ├── API / VMM 线程
    ├── vCPU 0 线程
    └── vCPU 1 线程
```

因此，这三个概念必须分开：

| 概念                | 含义                               |
| ------------------- | ---------------------------------- |
| vCPU 数量           | Guest 看到多少个虚拟处理器         |
| CPU 时间配额        | Host 允许相关任务使用多少 CPU 时间 |
| CPU 亲和性 / cpuset | 相关任务允许在哪些 Host CPU 上运行 |

**配置 2 个 vCPU，不等于保留 2 个独占物理核心。** CPU 亲和性和配额等需要另行配置。依据：[jailer 资源配置说明][fc-jailer]。

内存限制同样需要覆盖合理的整机成本，不能只照搬 Guest RAM 数字。

### 14.6 正确理解整体安全模型

```text
不可信 Guest 工作负载
        ↓
Guest 内核与虚拟设备协议
        ↓
CPU/KVM 虚拟化边界 + VMM 实现
        ↓
Firecracker 进程的 seccomp、权限与隔离环境
        ↓
Host 资源和外部网络策略
```

这些机制解决不同问题：虚拟化限制 Guest 的机器权限，seccomp 限制 Host 系统调用面，namespace 与文件权限限制可见和可访问的资源，cgroup 约束资源使用。

它们相互补充，不能用“有 KVM”替代全部其他防护。

<a id="s15"></a>

## 15. 为什么叫 microVM，轻量化体现在哪里

### 15.1 micro 不表示没有 Guest 内核

Firecracker 仍然运行独立的 Guest Linux 内核。

它的轻量化方向是精简机器模型、设备和兼容性负担，并简化启动与管理路径，而不是把 Guest 内核取消。依据：[Firecracker 设计][fc-design]。

可以把这种取舍理解成：

```text
不追求复现所有类型的通用计算机
        ↓
选择满足目标工作负载的机器模型
        ↓
减少不必要的设备与兼容性复杂度
        ↓
降低 VMM 的开销和攻击面
```

### 15.2 不能把设计取舍写成永不变化的功能禁令

某些历史资料会用“没有某种总线、没有某种设备”解释轻量化。

这些描述可能对当时的版本成立，但不一定适用于后续实现。前面提到的可选 PCI transport 就是例子。

因此，应把核心原则记成：

> **按目标工作负载约束机器模型和实现复杂度，而不是机械记住一个永久不变的设备清单。**

版本相关行为以[当前版本文档][fc-start]为准。

### 15.3 microVM 启动快，不等于业务一定立刻就绪

根据前面的启动链路，端到端就绪时间可以概念性拆成：

```text
任务可用时间
    = 资源与镜像准备
    + Host 网络和安全环境准备
    + VMM / Guest 启动或恢复
    + Guest 用户空间初始化
    + 应用初始化与健康检查
```

这是用于工程分析的分解，不是固定性能公式；这些阶段可能有并行和重叠。

因此，评估 Sandbox 启动性能时，要明确测量的是进程创建、Guest 开始执行、Guest agent 可用，还是整个应用真正可服务，而不能把它们都称为同一个“启动时间”。

<a id="s16"></a>

## 16. 快照恢复：内存、机器状态与外部世界

### 16.1 Snapshot 保存的是什么？

快照用于保存已经运行到某个状态的 microVM，使其之后可以从该状态恢复。

可以把相关对象分成：

```text
Guest 内存状态
CPU 和虚拟设备状态
与该状态匹配的磁盘内容
```

Firecracker 生成 Guest 内存文件和 microVM 状态文件。磁盘后端文件由使用者负责管理；生成 VM 快照并不自动等于生成了一套独立、完整的磁盘备份。依据：[快照文档][fc-snapshot]。

### 16.2 冷启动与恢复的区别

```text
冷启动：
加载内核 → 内核初始化 → 用户空间初始化 → 应用初始化

快照恢复：
建立恢复环境 → 恢复内存和机器状态 → 继续执行
```

快照可以减少重复执行初始化的工作，但不消除镜像调度、文件读取、缺页处理或外部资源准备的成本。

### 16.3 是否必须先读入整个内存文件？

不一定。

文件后端恢复路径可以用 `MAP_PRIVATE` 映射内存快照，页面按需加载，写入时发生写时复制。这样可以避免在恢复瞬间读取全部页面，但恢复后的首次访问仍可能支付缺页和读取成本。依据：[快照恢复说明][fc-snapshot]。

```text
内存快照文件
      │ 私有文件映射
      ▼
恢复实例的 Guest RAM 映射
      │
      ├── 首次访问未就绪的页面 → 加载页面
      └── 写入共享文件页       → 写时复制
```

这与 `mmap`、page fault、page cache 和 copy-on-write 的知识直接相连。

### 16.4 userfaultfd 路径是什么？

Firecracker 也提供基于 `userfaultfd` 的恢复路径，使外部用户态缺页处理程序能够参与页面供给。

可以先理解成：

```text
Guest 访问尚未就绪的页面
        ↓
缺页事件被交给用户态处理程序
        ↓
处理程序准备并填入页面
        ↓
Guest 继续执行
```

具体后端设计、页面来源与性能取舍，需要进一步查看该模式的接口和实现。依据：[快照文档中的内存后端说明][fc-snapshot]、[VM 的 userfaultfd 状态][fc-vm]。

### 16.5 Pause、Snapshot 与释放资源是三件事

```text
Pause：暂停 vCPU 执行

Snapshot：把内存和机器状态保存下来

销毁运行实例：结束相关执行环境并释放其资源
```

**暂停不会自动释放 Guest 内存，生成快照也不会自动销毁当前实例。**

因此，以释放 Host 资源为目标的生命周期，可以设计成：

```text
协调应用状态 → 暂停 → 保存状态 → 妥善保存磁盘内容
    → 销毁实例 → 之后重建与恢复
```

这是依据上述机制构建的管理流程示例，具体一致性和失败回滚需要由上层系统处理。

### 16.6 快照不会把外部世界一起回滚

快照恢复无法保证外部服务、网络连接和共享资源同步回到相同时间点。

例如，Guest 恢复了一个“连接仍存在”的内存状态，并不意味着远端服务器还保留对应连接。官方文档明确说明，网络连接不保证在恢复后继续存活；vsock 的既有连接也有重置行为。依据：[快照文档][fc-snapshot]。

对 Sandbox 管理系统来说，这意味着恢复后应重新检查控制通道和应用状态，而不是把内存恢复成功等同于端到端任务一定可继续。

### 16.7 快照也是需要管理的资产

内存快照可能包含应用数据与凭证，恢复还依赖与之匹配的磁盘和运行环境。Firecracker 并不包办快照的分发、权限控制、认证、加密和完整生命周期。

因此，快照除了是启动优化机制，也是上层系统需要管理的敏感状态对象。依据：[快照安全与文件管理说明][fc-snapshot]。

<a id="s17"></a>

## 17. 与 QEMU、runc、gVisor、Kata 的关系

### 17.1 QEMU 与 Firecracker：可以处于相似的用户态位置

```text
QEMU + KVM

Firecracker + KVM
```

QEMU 面向广泛的机器和设备组合，既可以通过 KVM 等机制使用硬件加速，也可以使用软件模拟。Firecracker 面向精简的 microVM 机器模型。

**Firecracker 运行 Guest，不需要先启动一个 QEMU。** 两者并不是天然的上下级关系。依据：[QEMU 简介][qemu-intro]、[Firecracker 启动源码][fc-builder]。

### 17.2 runc：典型容器共享 Host 内核

普通 Linux 容器中的应用通常通过系统调用使用 Host Linux 内核；runc 按 OCI 规范创建和运行相应的容器环境。

```text
普通 runc 容器：
容器应用 → Host Linux 内核

Firecracker microVM：
Guest 应用 → Guest Linux 内核
```

因此，Guest 内核不是“另一个 namespace 的 Host 内核”。参考：[runc 项目文档][runc]、[Firecracker 设计][fc-design]。

### 17.3 gVisor：重点看谁实现应用的系统调用

gVisor 的 Sentry 实现应用所需的内核接口与行为。

```text
gVisor：
应用系统调用 → Sentry 实现的内核逻辑

Firecracker：
应用系统调用 → 独立运行的 Guest Linux
```

gVisor 可以使用不同的平台机制，其中包括 KVM。**使用 KVM 不等于一定是在启动一套普通 Guest Linux。** 判断架构时，不仅要看有没有 KVM，还要看它用来承载什么。依据：[gVisor 架构说明][gvisor]。

### 17.4 Kata：容器运行时与虚拟机隔离的集成层

Kata Containers 将容器运行时、VMM、Guest 内核和 Guest agent 等组件整合起来，使容器工作负载获得虚拟机边界的隔离。

```text
Kata 的集成视角：
容器接口 / 运行时
       ↓
VMM + Guest 内核 + Guest agent
       ↓
容器工作负载
```

因此，Kata 与 Firecracker 不完全处于同一抽象层级。Kata 的具体 VMM 选择和支持范围取决于版本及配置，不能把它简单等同于某一个 VMM。依据：[Kata 架构文档][kata]。

### 17.5 用同一组问题比较

| 技术 | 应用的系统调用主要由谁实现 | 主要定位 |
| --- | --- | --- |
| 普通 runc 容器 | Host Linux 内核 | OCI 容器执行环境 |
| gVisor | Sentry 的内核逻辑 | 面向应用的内核接口隔离层 |
| Firecracker | Guest Linux 内核 | 轻量级用户态 VMM |
| QEMU + KVM | Guest 操作系统内核 | 更广泛机器模型的用户态 VMM 与硬件加速组合 |
| Kata Containers | 虚拟机内的 Guest 内核 | 容器工作负载与虚拟机隔离的整合方案 |

表中描述的是各自的典型架构；这些组件还可以被放进更复杂的组合环境。资料来源见本节各项目官方文档。

<a id="s18"></a>

## 18. 放到 Agent Sandbox 系统里理解职责边界

这一节是基于前面机制构建的工程示例，不表示 Firecracker 已经实现了整个 Agent Sandbox 平台。

### 18.1 Firecracker 位于哪一层？

```text
任务 / Agent Harness
        ↓
Sandbox 管理服务
        ↓
调度、镜像、网络、资源与生命周期管理
        ↓
Firecracker VMM
        ↓
Guest Linux + Guest agent + 工作负载
```

在这一设计中，Firecracker 更接近“单台虚拟机器的执行引擎”，而不是集群调度器或任务平台。

### 18.2 一个更完整的职责图

```mermaid
flowchart TD
    A["任务或 Agent Harness"] --> B["Sandbox 管理服务"]
    B --> C["镜像、网络与资源准备"]
    B --> D["生命周期与状态管理"]
    C --> E["jailer / Firecracker"]
    D --> E
    E --> F["KVM + Host 内存与 I/O"]
    E --> G["microVM：Guest Linux"]
    G --> H["Guest agent"]
    H --> I["命令执行、测试与工作负载"]
    B -. "控制协议，经网络或 vsock" .-> H
```

其中 Firecracker 的基础能力来自前面的[设计][fc-design]、[jailer][fc-jailer]和[vsock][fc-vsock]机制；上层方框表示需要额外实现的系统职责。

### 18.3 谁负责什么？

| 工作 | 在这个示例架构中的承担者 |
| --- | --- |
| 任务放在哪台 Host | 上层调度系统 |
| 准备内核和 rootfs | 镜像构建与分发系统 |
| 准备 TAP、网络 namespace、路由和安全规则 | Host 网络管理组件 |
| 配置 CPU、内存和运行限制 | Sandbox 管理服务，配合 jailer/cgroup |
| 创建并运行 microVM | Firecracker + KVM |
| 在 Guest 中执行命令 | Guest agent 或相应用户空间服务 |
| 收集任务日志、测试结果和轨迹 | Guest agent、任务控制与观测系统 |
| 打包、保存、分发快照 | 快照与存储管理组件 |

这张表强调的是职责拆分，不要求它们必须是独立进程或独立服务。

### 18.4 控制 API 与 Guest 任务协议要分开

```text
Firecracker API：
配置和管理虚拟机器

Guest agent 协议：
要求 Guest 执行命令、返回状态和结果
```

例如，启动一台 VM 与在其中运行一次测试，是两个不同层次的操作。具备 Firecracker API，不等于自动具备完整的命令执行、超时处理和结果收集接口。

<a id="s19"></a>

## 19. 循序渐进的源码阅读路线

### 19.1 先固定源码版本

文中链接指向 `main`，便于定位概念，但学习时应在本地记录所用版本：

```bash
# 在已经获取的 Firecracker 仓库根目录执行。
git rev-parse HEAD
git describe --tags --always
```

这两个只读命令用于记录 commit 和版本描述，不改变源码。

固定版本后，再把笔记里的链接改成对应 commit 的 permalink，可以减少后续重构带来的理解偏差。

### 19.2 第一条线：从 InstanceStart 找到启动入口

```text
src/firecracker/src/main.rs
        ↓
src/firecracker/src/api_server_adapter.rs
        ↓
src/vmm/src/rpc_interface.rs
        ↓
src/vmm/src/builder.rs
```

建议追踪的问题是：

```text
一个 InstanceStart 请求怎样变成内部 VmmAction？
请求怎样跨线程传递？
启动前的控制逻辑怎样触发 start_microvm()？
最终在哪里进入机器构建函数？
```

入口、通信和控制分别参见：[main.rs][fc-main]、[API 适配层][fc-api-adapter]、[rpc_interface.rs][fc-rpc]。

### 19.3 第二条线：看一台机器怎样被组装

重点文件：

```text
src/vmm/src/builder.rs
```

当前源码中的关键关系：

```text
build_and_boot_microvm()
        ↓
build_microvm_for_boot()
        ↓
组织 Guest 内存、VM、vCPU、内核和设备
        ↓
configure_system_for_boot() 等架构相关初始化
        ↓
启动处于 Paused 状态的 vCPU 线程
        ↓
resume_vm()
```

这里的调用层级中会穿插更多辅助函数；先抓住“构建好”和“开始执行”的边界。依据：[builder.rs][fc-builder]。

### 19.4 第三条线：看 VM 和 vCPU 怎样使用 KVM

| 关注点 | 主要文件 | 阅读目标 |
| --- | --- | --- |
| VM、内存区域与 KVM 内存注册 | `src/vmm/src/vstate/vm.rs` | 找到 VM fd、Guest RAM 和内存注册的关系 |
| vCPU 线程与状态机 | `src/vmm/src/vstate/vcpu.rs` | 看暂停、运行、恢复和退出怎样切换 |
| KVM ioctl 的 Rust 封装 | `kvm-ioctls` crate | 对照底层接口理解类型和方法 |

在 vCPU 文件中，重点串起：

```text
线程启动
    ↓
run()
    ↓
Running / Paused / Finished 状态
    ↓
running()
    ↓
run_emulation()
    ↓
封装后的 vCPU fd.run()
    ↓
KVM_RUN
```

其中底层返回原因还会交给相关处理函数，架构相关逻辑不一定都在同一个文件。依据：[vm.rs][fc-vm]、[vcpu.rs][fc-vcpu]、[kvm-ioctls][kvm-ioctls]。

### 19.5 第四条线：只选一个设备，把请求走完

先选磁盘或网卡中的一个，不必同时读完所有设备。

| 要回答的问题 | 主要源码 |
| --- | --- |
| MMIO 通知地址如何连接 eventfd | `src/vmm/src/device_manager/mmio.rs` |
| 网络 TX/RX 队列如何连接 TAP | `src/vmm/src/devices/virtio/net/device.rs` |
| 块设备后端如何执行 I/O | `src/vmm/src/devices/virtio/block/virtio/device.rs` |
| 块请求类型、扇区和缓冲区如何解析 | `src/vmm/src/devices/virtio/block/virtio/request.rs` |

分别对应：[MMIO 管理][fc-mmio]、[网络设备][fc-net]、[块设备][fc-block]、[块请求][fc-block-request]。

建议带着这一条路径读：

```text
设备在哪里创建？
    ↓
队列和通知在哪里注册？
    ↓
Guest 提交请求后，哪个处理函数被调用？
    ↓
如何验证 Guest 提供的描述符和缓冲区？
    ↓
在哪里发起 Host I/O？
    ↓
如何更新完成队列并通知 Guest？
```

### 19.6 最后再读安全与快照

前面的机器和设备对象明确后，再研究这些对象怎样被限制和序列化：

```text
jailer：宿主机受限环境怎样建立？

seccomp：不同线程需要哪些 Host 系统调用？

snapshot：哪些状态必须保存，哪些资源需要外部管理？
```

资料入口：[jailer][fc-jailer]、[seccomp][fc-seccomp]、[snapshot][fc-snapshot]。

<a id="s20"></a>

## 20. 常见误区与概念核对

下面汇总前文已经解释的边界，便于复习；各项依据见对应章节。

| 容易产生的理解 | 更准确的理解 |
| --- | --- |
| VMM 就是查看虚拟机指标的监控程序 | VMM 负责构建和控制虚拟机器 |
| 打开 `/dev/kvm` 就有一台完整 VM | 还要创建和配置 vCPU、内存、设备、启动状态 |
| Firecracker 只是把 KVM API 包一层 | 它还实现机器装配、设备协议和运行管理 |
| Linux 的所有相关能力都是 `/dev` 设备 | 还涉及内存映射、普通文件、socket 和其他内核机制 |
| Firecracker 用 Rust 执行每一条 Guest 指令 | 大量 Guest 指令由真实 CPU 在 Guest 环境中执行 |
| Guest syscall 直接进入 Host Linux | 首先进入 Guest Linux |
| Guest 内核 Ring 0 等于 Host Ring 0 | 权限级别与虚拟化执行环境是两个维度 |
| VM exit 一定返回 Firecracker 用户态 | KVM 可以在内核处理后直接重新进入 Guest |
| VM exit 必然意味着切换到另一个 Host 线程 | 执行环境切换与调度切换不是同一件事 |
| Guest 的物理地址就是真实物理地址 | GPA 还要经过第二阶段映射到 HPA |
| Guest CPU 依次经过 GVA→GPA→HVA→HPA | HVA 是 VMM 访问后备内存的地址，不是额外的必经硬件阶段 |
| Guest RAM 必须来自 `/dev/mem` | 常见路径是用户态内存映射加 KVM 注册 |
| 给 VM 配 2 vCPU 就是独占 2 核 | vCPU 数量、CPU 配额和 CPU 亲和性需要分开 |
| Guest 有 100 个进程，Host 就有 100 个对应进程 | Guest 进程由 Guest 内核管理，Host 调度 vCPU 线程 |
| 一个 TAP 就是 Guest 的网卡 | TAP 是 Host 后端，还需要 Guest 可见的设备模型 |
| Guest 读文件时，Firecracker 打开同名 Host 文件 | 块设备后端主要处理扇区和缓冲区，不直接处理 Guest 路径 |
| VirtIO 就是 MMIO | VirtIO 协议与 transport 需要区分 |
| Firecracker 永远不支持 PCI | 支持范围随版本变化，应查所用版本文档 |
| ioeventfd 表示完全没有 VM exit 或用户态处理 | 它优化通知路径，不消除全部虚拟化与 I/O 工作 |
| Host seccomp 禁止 `execve`，Guest 就不能启动程序 | Host 和 Guest 是两套系统调用上下文 |
| 有 KVM 隔离就不再需要 jailer 等保护 | 虚拟设备和 VMM 仍需要纵深防护 |
| jailer 自动完成全部网络隔离与路由 | 网络 namespace 加入和具体网络配置有各自职责 |
| Pause 会释放 Guest RAM | 暂停、保存状态、销毁实例是不同操作 |
| Snapshot 自动保存全部磁盘和外部连接 | 磁盘需外部管理，外部世界不会一起回滚 |
| Firecracker 等于完整的 Sandbox 平台 | 调度、镜像、Guest agent 和任务管理属于上层职责 |

<a id="s21"></a>

## 21. 术语速查

| 术语               | 本文中的含义                                         |
| ------------------ | ---------------------------------------------------- |
| VMM                | 构建、运行和管理虚拟机器的软件                       |
| Host               | 宿主机及其操作系统一侧                               |
| Guest              | 虚拟机器及其中操作系统、应用的一侧                   |
| KVM                | Linux 内核虚拟化子系统                               |
| microVM            | 采用精简机器模型的轻量虚拟机                         |
| vCPU               | Guest 可见的处理器执行环境和相关虚拟 CPU 状态        |
| fd                 | Host 进程持有的文件描述符或内核对象句柄              |
| ioctl              | 对文件或设备对象执行控制操作的系统调用接口           |
| KVM_RUN            | 请求运行一个 vCPU 的 KVM 接口                        |
| VM entry / VM exit | 进入或退出 Guest 执行环境                            |
| VMCS               | Intel VT-x 管理虚拟化执行所使用的重要控制结构        |
| GVA / GPA          | Guest 虚拟地址 / Guest 物理地址                      |
| HVA / HPA          | Host 虚拟地址 / Host 物理地址                        |
| EPT / NPT          | Intel / AMD 的第二阶段地址转换机制名称               |
| mmap               | 建立用户态虚拟内存映射的系统调用                     |
| VirtIO             | 驱动与设备之间的标准化接口                           |
| virtqueue          | VirtIO 中传递缓冲区与请求、完成信息的队列机制        |
| MMIO               | 通过地址空间中的设备寄存器进行 I/O                   |
| transport          | VirtIO 设备发现、配置、通知等所采用的传输机制        |
| TAP                | 向用户态暴露以太网帧收发能力的虚拟网络接口           |
| eventfd            | 通过文件描述符进行事件通知的 Linux 机制              |
| epoll              | 等待一组文件描述符就绪事件的 Linux 机制              |
| ioeventfd          | 将指定 Guest I/O 通知与 Host eventfd 连接的 KVM 机制 |
| irqfd              | 将 Host eventfd 事件与 Guest 中断连接的 KVM 机制     |
| vsock              | 面向 Host–Guest 通信的 socket 机制                   |
| jailer             | 为 Firecracker 准备受限执行环境的配套程序            |
| seccomp            | 限制进程或线程可使用的 Host 系统调用的机制           |
| cgroup             | Linux 对任务组进行资源管理和限制的机制               |
| Snapshot           | 可用于恢复 Guest 执行状态的内存和机器状态记录        |
| userfaultfd        | 让用户态程序参与特定缺页处理的 Linux 接口            |

<a id="s22"></a>

## 22. 最终总结：控制线、执行线与 I/O 线

### 22.1 控制线

```text
管理程序
    ↓
Firecracker API
    ↓
内部请求与 VMM 控制逻辑
    ↓
创建 / 启动 / 暂停 / 快照 / 恢复
```

控制线回答：**这台机器如何被配置和管理？**

### 22.2 执行线

```text
Firecracker vCPU 线程
    ↓
KVM_RUN
    ↓
KVM 与硬件虚拟化环境
    ↓
真实 CPU 执行 Guest Linux 和 Guest 应用
```

执行线回答：**Guest 的代码由谁运行？**

### 22.3 I/O 线

```text
Guest 应用
    ↓
Guest Linux 与设备驱动
    ↓
VirtIO 队列与通知
    ↓
Firecracker 设备后端
    ↓
Host 文件、TAP 与相应内核机制
```

I/O 线回答：**Guest 的设备请求如何连接到真实资源？**

### 22.4 最后记住的完整表述

> **Firecracker 在用户态利用 Linux 的 KVM、内存映射、文件和网络接口，把一台机器组装出来；通过 KVM 让真实 CPU 在受控的 Guest 环境中执行代码；再用虚拟设备模型连接 Guest 与 Host 资源，并持续管理这台机器的运行状态。**

因此：

> **“基于 Linux 接口做封装和管理”是正确的底层视角；加上“实现 Guest 可见的机器和设备行为”，这个模型才完整。**

它不是逐条解释所有指令的 CPU 解释器，也不是替 Guest 实现全部 Linux 系统调用的用户态内核；它是将 CPU、内存、设备与生命周期组织为一台 microVM 的 VMM。

<a id="s23"></a>

## 23. 官方资料与源码链接

以下链接均为项目官方资料、官方源码或对应技术的维护方文档。正文使用同一组引用，便于沿章节继续阅读。

### 23.1 Firecracker 设计与运行文档

| 资料 | 用途 |
| --- | --- |
| [Firecracker Design][fc-design] | 整体架构、Host 集成、线程模型与安全边界 |
| [Getting Started][fc-start] | 环境要求、启动 API、内核与 rootfs、transport 配置 |
| [Network Setup][fc-network] | Host TAP、路由以及 Guest 网络配置 |
| [Vsock][fc-vsock] | Guest vsock 与 Host Unix socket 通路 |
| [Jailer][fc-jailer] | 受限环境、权限、namespace 与 cgroup |
| [Seccomp][fc-seccomp] | 默认过滤器、线程策略与构建类型限定 |
| [Snapshot Support][fc-snapshot] | 内存与机器状态保存、按需恢复、限制和安全管理 |

### 23.2 KVM、VirtIO 与 Linux 基础接口

| 资料 | 用途 |
| --- | --- |
| [KVM API Documentation][kvm-api] | VM/vCPU fd、内存区域、KVM_RUN、ioeventfd、irqfd |
| [The x86 KVM MMU][kvm-mmu] | Guest 地址与 Host 地址关系、两阶段转换 |
| [Entry/Exit Handling][kernel-entry] | Guest、内核与用户态的进入退出关系 |
| [VirtIO on Linux][virtio] | VirtIO 驱动、设备与 virtqueue 的基本模型 |
| [Universal TUN/TAP Driver][tuntap] | TUN/TAP 的接口和数据方向 |
| [kvm-ioctls][kvm-ioctls] | KVM ioctl 的 Rust 封装及基础示例 |
| [Oracle：Hardware Virtualization Details][hwvirt] | VT-x、VMX root/non-root、Ring 与硬件执行模型；此处只用于基础原理 |

### 23.3 Firecracker 源码入口

| 文件 | 核心问题 |
| --- | --- |
| [main.rs][fc-main] | 程序入口、运行模式与初始化 |
| [api_server_adapter.rs][fc-api-adapter] | API 线程与 VMM 的请求、响应和事件连接 |
| [rpc_interface.rs][fc-rpc] | 启动前后控制逻辑与 VMM 动作 |
| [builder.rs][fc-builder] | 装配、加载和启动 microVM |
| [vstate/vm.rs][fc-vm] | KVM VM、内存注册和 vCPU 管理 |
| [vstate/vcpu.rs][fc-vcpu] | vCPU 线程状态机与运行循环 |
| [device_manager/mmio.rs][fc-mmio] | MMIO 设备与通知注册 |
| [virtio/net/device.rs][fc-net] | VirtIO 网络队列与 TAP 后端 |
| [virtio/block/virtio/device.rs][fc-block] | 块设备运行逻辑与 I/O 后端 |
| [virtio/block/virtio/request.rs][fc-block-request] | 块请求类型、扇区、描述符和缓冲区解析 |

### 23.4 相关项目

| 项目            | 资料                                        |
| --------------- | ------------------------------------------- |
| QEMU            | [System Emulation Introduction][qemu-intro] |
| runc            | [项目 README][runc]                         |
| gVisor          | [架构与安全介绍][gvisor]                    |
| Kata Containers | [Architecture][kata]                        |

---

<!-- 引用定义：链接指向 main 或文档站；固定实验环境时，请替换为选定 release/commit。 -->

[fc-design]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/design.md
[fc-start]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/getting-started.md
[fc-network]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/network-setup.md
[fc-vsock]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/vsock.md
[fc-jailer]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/jailer.md
[fc-seccomp]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/seccomp.md
[fc-snapshot]: https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/snapshot-support.md
[kvm-api]: https://docs.kernel.org/virt/kvm/api.html
[kvm-mmu]: https://docs.kernel.org/virt/kvm/x86/mmu.html
[kernel-entry]: https://docs.kernel.org/core-api/entry.html
[virtio]: https://docs.kernel.org/driver-api/virtio/virtio.html
[tuntap]: https://docs.kernel.org/networking/tuntap.html
[kvm-ioctls]: https://docs.rs/kvm-ioctls/latest/kvm_ioctls/
[hwvirt]: https://docs.oracle.com/en/virtualization/virtualbox/6.0/admin/hwvirt-details.html
[fc-main]: https://github.com/firecracker-microvm/firecracker/blob/main/src/firecracker/src/main.rs
[fc-api-adapter]: https://github.com/firecracker-microvm/firecracker/blob/main/src/firecracker/src/api_server_adapter.rs
[fc-rpc]: https://github.com/firecracker-microvm/firecracker/blob/main/src/vmm/src/rpc_interface.rs
[fc-builder]: https://github.com/firecracker-microvm/firecracker/blob/main/src/vmm/src/builder.rs
[fc-vm]: https://github.com/firecracker-microvm/firecracker/blob/main/src/vmm/src/vstate/vm.rs
[fc-vcpu]: https://github.com/firecracker-microvm/firecracker/blob/main/src/vmm/src/vstate/vcpu.rs
[fc-mmio]: https://github.com/firecracker-microvm/firecracker/blob/main/src/vmm/src/device_manager/mmio.rs
[fc-net]: https://github.com/firecracker-microvm/firecracker/blob/main/src/vmm/src/devices/virtio/net/device.rs
[fc-block]: https://github.com/firecracker-microvm/firecracker/blob/main/src/vmm/src/devices/virtio/block/virtio/device.rs
[fc-block-request]: https://github.com/firecracker-microvm/firecracker/blob/main/src/vmm/src/devices/virtio/block/virtio/request.rs
[qemu-intro]: https://www.qemu.org/docs/master/system/introduction.html
[runc]: https://github.com/opencontainers/runc/blob/main/README.md
[gvisor]: https://gvisor.dev/docs/architecture_guide/intro/
[kata]: https://github.com/kata-containers/kata-containers/blob/main/docs/design/architecture/README.md
