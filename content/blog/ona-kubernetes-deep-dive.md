---
title: Gitpod 为什么离开 Kubernetes，以及 Ona 的后续架构
description: 回顾 Gitpod 离开 Kubernetes 的原因，并梳理 Ona 的 Runner、VM、Dev Container 与开发环境启动机制。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - agent-infrastructure
---

开发者在云端工作区里写代码时，编辑器连着远端进程，磁盘上可能还有未提交的修改。工作区如果换到另一台机器，平台既要恢复文件，也要重新接上编辑器和开发服务。Gitpod 在 2024 年的迁移复盘里解释了为什么这类交互式工作区让 Kubernetes 的调度、存储和隔离变得难以兼顾。本文沿着这次迁移，看后来的 Ona 如何用 Runner、VM 和 Dev Container 分担这些职责。 [Gitpod 迁移复盘](https://ona.com/stories/we-are-leaving-kubernetes)

> 原稿整理于 2026 年 6 月 13 日。下文的「当前 Ona」指原稿记录的当时架构。Ona 后来宣布于 2026 年 10 月 31 日关停 Ona Cloud。 [Ona Cloud 关停公告](https://ona.com/stories/ona-core-shutdown)

## 1. 核心结论

Gitpod 团队的判断来自运营云开发环境的经验。

> **Kubernetes 很适合运行受控的应用工作负载，但不一定适合承载云开发环境这种强状态、强交互、强权限、低延迟、强隔离的系统级工作负载。**

云开发环境看起来像容器，因为它需要镜像、工具链、依赖和可复现性。但本质上，它更像一台给开发者或 AI Agent 使用的远程机器：

- 里面有源码、未提交改动、依赖、缓存、IDE server、terminal、测试进程、数据库和本地服务；
- 用户不希望环境随便被重启、迁移或丢状态；
- 资源使用模式高度突发，尤其是 CPU、内存和 I/O；
- 经常需要 root-like 权限、Docker-in-Docker、FUSE、网络调试、安装系统包等能力；
- 同时又必须隔离任意代码执行，尤其在多租户和 AI Agent 场景中。

因此，Ona/Gitpod 最终不是抛弃云原生思想，而是离开 Kubernetes 的通用工作负载模型，转向更专门的开发环境 / Agent Runtime 架构：

```text
旧模型：Kubernetes Pod + PVC + Service + CNI + 一堆 runtime hack
新模型：Management Plane + Runner + per-environment VM + Dev Container + Prebuild/Snapshot + Guardrails/Veto
```

简化理解：

> **Ona 保留了 Kubernetes 的声明式控制、控制器思想和自动化理念，但不再把 Kubernetes Pod 作为开发环境的核心运行时。**

---

## 2. 文章《We’re leaving Kubernetes》在讲什么

Ona/Gitpod 的文章《We’re leaving Kubernetes》发表于 2024 年 10 月 31 日。文章背景是 Gitpod 团队多年运行大规模云开发环境平台后的工程复盘。

文中提到，他们在约 6 年时间里服务过约 150 万用户，并经常每天启动数千个开发环境。文章的重点不是讨论生产应用是否应该使用 Kubernetes，而是讨论云开发环境是否适合建立在 Kubernetes 之上。

文章最重要的判断是：

> Kubernetes 是优秀的应用编排平台，但云开发环境不是普通应用。

普通线上服务通常是无状态、可复制、可滚动升级、可随时重启的。云开发环境则是用户正在使用的远程机器，里面有大量交互状态和本地状态。

这导致 Kubernetes 的许多默认假设在云开发环境场景中会失效或变得很昂贵。

---

## 3. 什么是云开发环境 CDE

CDE 是 Cloud Development Environment，即云开发环境。

它的基本形态是：开发者不在本地电脑上配置完整开发环境，而是在云端启动一个远程环境；这个环境里有源码、依赖、构建缓存、IDE Server、terminal、Docker、测试数据、预览端口等；开发者通过浏览器、VS Code、JetBrains、Cursor、SSH 或 CLI 连接进去工作。

和普通线上应用相比，CDE 有明显差异：

| 对比项   | 普通应用服务                 | 云开发环境                         |
| -------- | ---------------------------- | ---------------------------------- |
| 状态     | 尽量无状态                   | 极度有状态                         |
| 生命周期 | 可以随时重启、漂移、滚动升级 | 用户正在操作，不能随便迁移或丢状态 |
| 权限     | 通常受限                     | 经常需要 root-like 权限            |
| 资源模式 | 相对可预测                   | 高度突发，不可预测                 |
| 故障影响 | 自动拉起通常可接受           | 可能导致代码、上下文、进程状态丢失 |
| 典型用户 | 外部请求流量                 | 人类开发者或 AI Agent              |

云开发环境里可能运行：

- IDE Server；
- shell；
- language server；
- 编译器；
- 测试进程；
- Docker；
- 临时数据库；
- 文件监听器；
- 用户手动安装的软件；
- 嵌套容器运行时，甚至嵌套 Kubernetes。

因此，CDE 不只是“跑一个容器”，而是在云端给用户提供一台近似完整的开发机。

---

## 4. 为什么最初会选择 Kubernetes

从表面看，Kubernetes 确实是合理选择。

Kubernetes 提供了：

- 容器调度；
- 资源声明；
- 节点池；
- 自动扩缩容；
- 网络模型；
- 存储抽象；
- Service 和 Ingress；
- 声明式 API；
- 控制器模式；
- 成熟生态；
- 云厂商托管服务。

对于“远程、标准化、自动化”的开发环境平台来说，Kubernetes 一开始看起来很匹配。

但问题在于：

> Kubernetes 擅长管理“应用容器”，而云开发环境本质上更像“一台给用户使用的小机器”。

这就造成了后续一系列架构错配。

---

## 5. Kubernetes 与云开发环境的核心错配

可以把错配概括成下面几组矛盾：

| Kubernetes 默认假设 | 云开发环境真实需求 |
| --- | --- |
| Pod 可以被重启 | 用户正在写代码，不能随便重启 |
| 工作负载可复制 | 每个环境对应独立用户状态 |
| 容器应尽量无状态 | 开发环境高度有状态 |
| 资源 request/limit 可提前声明 | 资源需求由人类交互触发，突发强 |
| 容器权限应受限 | 开发者经常需要 root-like 权限 |
| 存储可通过 PVC 抽象 | 启动时间、I/O 延迟、attach/detach 会直接影响体验 |
| 网络可用 Service/Ingress 抽象 | 每个用户环境有大量端口、预览服务和隔离需求 |
| 安全边界主要靠容器 runtime | 任意代码执行和 AI Agent 需要更强边界 |

Kubernetes 当然可以扩展，也可以通过 DaemonSet、controller、admission webhook、CSI、CNI、cgroup、eBPF、user namespace、seccomp 等机制解决问题。

但 Ona/Gitpod 的经验是：

> 每解决一个问题，就要增加一层定制逻辑；最后系统越来越像“绕过 Kubernetes 默认假设的一堆补丁”。

---

## 6. 资源管理问题：CPU 与内存

### 6.1 CPU：开发环境是突发型负载

开发环境大部分时间 CPU 很低，但一旦开发者触发构建、测试、依赖安装、代码索引，可能瞬间需要多个核心。

这种突发经常是交互式的：

- 用户敲下命令后立即等待结果；
- IDE 的 language server 卡顿会被马上感知；
- 测试或构建延迟会影响开发节奏；
- CPU throttling 不只是指标问题，而是直接的用户体验问题。

Kubernetes 的 CPU request/limit 模型要求提前声明资源需求。但开发环境的需求经常无法准确提前声明：

- limit 太低：构建、测试、IDE 会卡；
- limit 太高：节点利用率差，成本高；
- 多个环境共享节点：容易产生 noisy neighbor；
- 动态调节：通常要等观测到 throttling 后才知道资源不够，控制环路天然慢半拍。

这意味着 Kubernetes 的资源调度模型和 CDE 的交互式突发负载之间存在天然张力。

### 6.2 内存：固定分配浪费，过度超卖危险

内存也有类似问题。

如果每个开发环境都分配很大的固定内存，资源利用率会很低。因为大部分环境不是一直满负载。

如果过度超卖，当多个环境同时吃内存，就可能触发 OOM。对普通服务来说，OOM 后自动重启也许还能接受；但对开发环境来说，OOM 可能意味着：

- IDE 崩溃；
- 构建中断；
- 测试状态丢失；
- 本地数据库挂掉；
- 用户上下文和临时状态丢失。

Kubernetes 后来支持 swap 能缓解一部分问题，但它并没有消除开发环境资源管理的本质复杂性。

---

## 7. 存储问题：真正的复杂度中心

存储是云开发环境里最关键、也最容易被低估的问题。

开发环境对文件系统高度敏感，因为源码、依赖、构建缓存、Docker 镜像、测试数据、索引文件都在磁盘上。

影响体验的不是单一指标，而是一组指标：

- IOPS；
- 延迟；
- 吞吐；
- 启动时挂载速度；
- 备份速度；
- 恢复速度；
- 节点故障后的数据恢复能力；
- 跨可用区调度能力。

### 7.1 本地 SSD / RAID 0

优点：

- 性能好；
- IOPS 高；
- 延迟低；
- 用户体验好。

缺点：

- 数据绑定具体节点；
- 节点坏了数据风险高；
- 环境迁移困难；
- 削弱 Kubernetes “Pod 可重新调度到任意节点”的假设。

### 7.2 云盘，例如 EBS 或 Google Persistent Disk

优点：

- 比纯本地盘更可靠；
- 云厂商支持成熟；
- 可在一定范围内 attach/detach；
- 数据生命周期和计算生命周期可以分离。

缺点：

- 吞吐和延迟通常不如本地 SSD；
- attach/detach 时间不稳定；
- 有可用区限制；
- 有单节点可挂载数量限制；
- 会影响调度和启动时间。

### 7.3 Kubernetes PVC

PVC 是 Kubernetes 里最自然的存储抽象。但在云开发环境场景中，它会带来很多具体问题：

- 挂载和卸载时间不可预测；
- 工作区启动时间不可预测；
- 调度复杂度增加；
- 云盘 attach 数量有限；
- 可用区 locality 影响调度；
- 底层云厂商可靠性问题会在用户启动环境时直接暴露。

关键问题是：

> Kubernetes 的抽象没有消灭底层存储的物理约束，只是把它们延后暴露出来。

对于普通无状态服务，这些问题可能可接受；对于开发环境，用户点“启动”后等多久、会不会失败，直接决定产品体验。

### 7.4 备份和恢复

为了使用本地磁盘又保障数据安全，可以通过 DaemonSet 把本地磁盘内容上传/下载到对象存储，例如 S3。

但这又引入新的资源竞争：

- 压缩节省网络，但消耗 CPU；
- 不压缩节省 CPU，但消耗网络；
- 并发上传/下载会争抢 I/O；
- 备份恢复可能影响同节点其他工作区；
- 需要 cgroup 级别 I/O 限速。

这说明：存储不仅是“盘放在哪里”的问题，而是调度、启动、恢复、成本和用户体验的综合问题。

---

## 8. 启动速度、扩缩容与镜像拉取

云开发环境非常看重启动时间。用户点击进入工作区后，如果等待几十秒甚至几分钟，体验会很差。

Kubernetes 自动扩缩容适合很多服务端场景，但云开发环境存在一个特殊矛盾：

- 平台希望提高机器利用率，尽量不浪费资源；
- 用户希望环境立即启动，不想等节点扩容和镜像拉取；
- 开发环境镜像可能非常大，解压后可能超过 10GB；
- 镜像拉取和解压会消耗节点 CPU、I/O 和网络；
- 多个环境同时启动会形成启动风暴。

Ona/Gitpod 曾尝试过多种 Kubernetes 时代优化：

- DaemonSet 预拉镜像；
- 最大化镜像层复用；
- 把镜像预烘焙进节点镜像；
- lazy pulling；
- registry facade；
- IPFS；
- ghost workspaces；
- ballast pods；
- cluster-autoscaler 插件。

这些方案本质上都在解决同一个问题：

> 在用户真正需要资源之前，提前准备好计算、镜像、缓存和存储状态。

但每种方案都有代价。有的增加复杂度，有的只在特定场景有效，有的限制用户镜像选择，有的在扩容时不生效。

最终经验是：

> 镜像缓存没有银弹。镜像同质化、预构建、快照和 warm pool 才是更直接的启动优化路径。

---

## 9. 网络问题

开发环境的网络需求比普通应用复杂。

每个用户的环境都需要隔离。一个用户的环境不能访问另一个用户环境。同时，用户又需要访问自己环境里的 IDE、终端、预览服务和临时端口。

Kubernetes 中常见做法是：

```text
Workspace Pod -> Service -> Ingress/Proxy -> 用户浏览器或 IDE
```

但规模变大后，会出现：

- Service 数量过多；
- DNS 解析压力大；
- 环境变量注入过多；
- 端口和服务发现复杂；
- Ingress/Proxy 路由表变大；
- CNI 带宽控制和隔离复杂；
- 某个用户大量下载依赖或镜像，影响同节点其他用户。

这说明问题不在于 Kubernetes 没有网络能力，而在于：

> 把 Kubernetes 的 Service、Ingress、DNS、CNI、NetworkPolicy 等能力组合成高规模、低延迟、强隔离、用户友好的云开发环境访问模型，非常复杂。

---

## 10. 安全与隔离问题

这是全文最核心的技术矛盾之一。

开发者在开发环境中天然需要高权限：

- 安装软件包；
- 运行 Docker；
- 修改系统配置；
- mount 文件系统；
- 使用 FUSE；
- 跑本地数据库；
- 运行嵌套容器；
- 调试网络；
- 甚至运行嵌套 Kubernetes。

但平台又必须假设用户代码是不可信的，因为云开发环境会执行任意代码，包括用户从互联网拉下来的依赖、脚本、构建工具和测试程序。

如果简单地给容器内 root 权限，就可能影响宿主机或同节点其他租户。

于是需要大量机制组合：

- user namespace；
- UID shifting；
- shiftfs；
- fuse-overlayfs；
- idmapped mounts；
- masked proc；
- seccomp notify；
- FUSE；
- eBPF device filter；
- network namespace；
- slirp4netns；
- veth；
- nftables；
- Docker/runc 定制。

这说明：

> Kubernetes 的容器隔离模型，不是为“给用户一台近似完整 Linux 机器，并允许其执行任意操作”专门设计的。

为了让开发环境既像真实机器，又不突破安全边界，平台不得不在 Linux 内核、容器运行时、Kubernetes、网络和文件系统之间打很多补丁。

---

## 11. 为什么尝试 microVM

当容器隔离越来越复杂时，microVM 成为自然候选。

microVM 的吸引力在于：

- 每个开发环境像一个轻量 VM；
- 隔离边界比共享宿主机内核的容器更强；
- 用户可以在 VM 内部做更多系统级操作；
- 更适合 Docker-in-Docker、Kubernetes-in-VM；
- 理论上支持快照和快速恢复；
- 更符合“开发机”的直觉。

Ona/Gitpod 曾探索 Firecracker、Cloud Hypervisor、QEMU 等技术。

但 microVM 也不是银弹：

- 比容器开销更高；
- OCI 镜像需要转换为 VM 可用文件系统；
- 不同 microVM 技术有自己的限制；
- GPU、virtiofs、快照恢复等能力在不同阶段成熟度不同；
- 大规模移动内存快照会影响调度和启动时间；
- 存储仍然是关键瓶颈。

这次实验的重要收获是：

> 存储是同时实现可靠启动性能、可靠工作区和高机器利用率的关键元素。

---

## 12. Ona/Gitpod 离开 Kubernetes 后走向什么

2024 年，Gitpod 发布 Gitpod Flex，并开始转向新的后 Kubernetes 架构。

这个转向不是抛弃 Kubernetes 思想，而是保留其优秀理念：

- 控制平面；
- 声明式 API；
- 控制器 / 调谐思想；
- 自动化编排；
- desired state；
- 生命周期管理。

但它不再把 Kubernetes 的 Pod、PVC、Service、CNI 作为开发环境底座。

更准确地说：

> Ona 离开的不是 Kubernetes 的思想，而是 Kubernetes 这个通用平台在 CDE/Agent Runtime 场景下的具体工作负载模型。

---

## 13. 当前 Ona 的定位：从 CDE 到 Agent Runtime

Ona 当前已经不只是“在线开发环境”。

2025 年，Gitpod 更名为 Ona，并把自己定位为面向 autonomous software engineering agents 的平台。Ona 的核心不只是 Environments，还包括 Agents、Guardrails、Automations 等能力。

可以把当前 Ona 理解为：

> **给人类开发者和 AI Agent 共用的、安全隔离、可自动化、可审计的云端软件工程运行时。**

传统 CDE 主要服务人类开发者；Ona 当前进一步服务 AI Agent：

- Agent 可以在云端环境里 clone repo；
- 安装依赖；
- 修改代码；
- 运行测试；
- 迭代修复；
- commit、push、open PR；
- 人类工程师可以接管 Agent 所在的 exact environment。

这意味着 Ona 的底层运行时必须同时满足人类和 Agent：

```text
人类需要：IDE、终端、依赖、服务、持久状态、快速启动
Agent 需要：repo、工具链、测试、secret、网络权限、审计、可控执行
Ona 目标：用同一个 Environment Runtime 同时服务两者
```

---

## 14. 当前 Ona 总体架构：Management Plane + Runner

Ona 当前公开架构核心是两层：

```text
                Ona Management Plane
        认证 / 组织 / 策略 / 审计 / API / 协调
                         |
                         | 控制指令、策略、元数据
                         v
          Runner：Ona Cloud 或客户自己的 AWS/GCP
  环境创建 / 源码访问 / secret 注入 / agent 执行 / 构建测试
                         |
                         v
                 Environment VM
   Dev Container / repo / tools / agent / editor / persistent disk
```

### 14.1 Management Plane

Management Plane 由 Ona 托管，负责：

- 认证；
- 用户和组织管理；
- 项目配置；
- 策略与 guardrails；
- runner 协调；
- API；
- dashboard；
- 审计和控制体验。

它更像 SaaS 控制面，不直接承担所有代码执行。

### 14.2 Runner

Runner 是实际执行面，可以运行在：

- Ona Cloud；
- 客户自己的 AWS；
- 客户自己的 GCP。

Runner 负责：

- 创建环境；
- 访问源码；
- 注入 secrets；
- 执行 agents；
- 运行构建和测试；
- 执行 prebuilds；
- 管理环境生命周期。

这个拆分的意义很大：

> Ona 控制面提供统一 SaaS 体验；客户敏感代码、secret、内部网络访问留在 Runner 所在的客户云环境中。

这适合企业对数据主权、合规、内部网络和私有依赖的要求。

---

## 15. 执行对象从 Pod 变成 VM

这是 Ona “离开 Kubernetes”最关键的变化。

在 Kubernetes 时代，开发环境通常是：

```text
Pod + Container + PVC + Service + Ingress + CNI + runtime hacks
```

当前 Ona 公开文档显示，开发环境底层是 isolated VM，而不是 Kubernetes Pod。

每个 task / environment 会获得自己的：

- compute；
- storage；
- network；
- Dev Container 配置；
- 工具链；
- repo；
- agent 或 editor 入口。

在 AWS Runner 中，development environments 运行在 EC2 instances 上；在 GCP Runner 中，development environments 运行在 Compute Engine instances 上。

因此，Ona 的思路不是完全不用云平台原语，而是：

> 不用 Kubernetes 作为开发环境运行时；改用云厂商 VM、磁盘、快照、镜像仓库、负载均衡、私网连接等原语，再在上面构建面向开发环境和 Agent 的专用控制器。

---

## 16. Dev Container 在新架构中的角色

Ona 没有抛弃容器，而是改变了容器的角色。

可以这样理解：

```text
旧 Kubernetes 模型：
Pod/Container = 调度对象 + 隔离边界 + 环境封装

Ona 当前模型：
VM = 调度对象 + 隔离边界
Dev Container = 环境定义格式 + 工具链封装
```

也就是说：

- VM 负责隔离、资源边界和运行时安全；
- Dev Container 负责声明开发环境内容，包括基础镜像、工具、features、ports、hooks、IDE 配置等。

这是一种 VM 与容器的组合，而不是二选一。

它的好处是：

- 对开发者来说，仍然使用熟悉的 `devcontainer.json`；
- 对平台来说，真正的多租户隔离不再主要依赖共享宿主机内核上的容器；
- 对 Agent 来说，可以获得完整、可复现、接近真实开发机的执行环境。

---

## 17. 一个 Ona 环境如何启动

根据公开资料，可以把一个 Ona 环境的启动流程概括为：

```text
用户 / Agent / Automation 发起请求
        |
        v
Management Plane 做身份、组织、策略、Runner 选择
        |
        v
Runner 接管执行
        |
        v
根据 Environment Class 创建或领取 VM
        |
        v
挂载 / 恢复 persistent storage
        |
        v
构建或复用 Dev Container image
        |
        v
应用 prebuild snapshot 或执行 lifecycle commands
        |
        v
启动 IDE / terminal / services / agent tasks
        |
        v
用户或 Agent 开始工作
```

### 17.1 请求来源

环境可能由以下动作触发：

- 开发者打开 workspace；
- AI Agent 执行任务；
- Automation 定时或事件触发；
- PR、issue、repository 事件触发。

### 17.2 Management Plane 决策

Management Plane 判断：

- 用户是谁；
- 属于哪个组织；
- 是否有权限；
- 使用哪个项目配置；
- 应该选择哪个 Runner；
- 应用哪些 guardrails；
- 使用什么 environment class。

### 17.3 Runner 执行

Runner 在执行面做真实工作：

- 创建或复用 VM；
- 获取代码；
- 注入 secrets；
- 拉取或构建镜像；
- 准备持久磁盘；
- 执行 prebuild 或 restore；
- 启动 Dev Container；
- 启动 Agent 或 IDE 入口。

### 17.4 Environment Class

Environment Class 定义环境规格，例如：

- CPU；
- memory；
- disk size；
- cloud instance type；
- 是否使用 spot；
- 是否支持 GPU。

在 AWS Runner 中，environment class 可以映射到具体 EC2 instance type。

这取代了 Kubernetes 时代的 Pod resource request/limit，把开发环境当成一台明确规格的云开发机。

---

## 18. Ona 如何解决 Kubernetes 时代的痛点

### 18.1 资源隔离：从 cgroup 微调变成 VM class

Kubernetes 中，开发环境需要在共享节点上做细粒度 cgroup、CPU、memory、I/O、network 控制。

Ona 当前更倾向于使用 VM 作为资源和隔离单元：

```text
每个环境 -> 一个 isolated VM -> 明确规格的 compute/storage/network
```

这样做的好处：

- noisy neighbor 更少；
- 资源边界更清晰；
- 安全隔离更强；
- 更适合运行 root-like 操作和嵌套容器；
- 开发环境更像真实机器。

代价是：

- VM 粒度更粗；
- bin-packing 密度可能不如 Pod；
- 成本控制依赖 warm pool、spot、stopped environment、capacity planning 等机制。

底层哲学是：

> 与其在一个 Kubernetes 节点上用复杂 cgroup/namespace/I/O 限流去模拟开发机，不如直接把开发环境当成一台短生命周期、可自动化管理的开发机。

---

### 18.2 存储：从 PVC 复杂性转向 VM-attached persistent disk

Ona 当前环境使用 attached to underlying VM 的 persistent storage。

生命周期可以理解为：

```text
运行中环境     -> VM + persistent disk
停止环境       -> 释放或停止计算，disk 保留
重新启动       -> 重新挂载或恢复 disk
删除环境       -> 删除 persistent storage
```

这种模型更符合用户直觉：

> 停止开发机不等于删除磁盘。

与 Kubernetes PVC 相比，它减少了 Pod/PVC 调度、attach/detach 和 Service 生命周期之间的错配。

但它也带来新的云资源规划问题，例如：

- 停止的环境仍然可能占用磁盘；
- 停止的 EC2 instance 可能保留 private IP；
- 子网 IP 需要按所有环境规划，而不只是 running environments；
- 不同云厂商的磁盘和实例生命周期语义不同。

这是架构权衡：

> 摆脱 Kubernetes PVC 的复杂性，但承担云 VM/IP/磁盘容量规划的复杂性。

---

### 18.3 启动速度：Prebuild + Image Cache + Warm Pool

Ona 当前启动优化有三层。

#### 第一层：Dev Container Image Cache

Image cache 解决镜像构建慢的问题。

Ona 会根据以下内容计算缓存 key：

- `devcontainer.json`；
- Dockerfile 内容；
- 直接基础镜像 digest；
- 构建配置。

如果相同配置已经构建过，就直接复用 Runner registry 中的缓存镜像。

在不同云上，缓存可能存放在：

- AWS ECR；
- GCP Artifact Registry；
- Ona Cloud 的 registry。

#### 第二层：Prebuild Snapshot

Prebuild 提前执行环境初始化，然后保存 snapshot。

没有 Prebuild：

```text
创建 VM -> 拉镜像 -> 安装依赖 -> 跑 setup -> 用户等待
```

有 Prebuild：

```text
提前创建临时环境 -> 跑 setup -> 做 snapshot
用户启动时 -> 从 snapshot 恢复 -> 快速进入
```

Prebuild snapshot 包含 Dev Container filesystem。因为 prebuild 阶段没有具体用户上下文，用户相关 hooks 和 user secrets 不会在这个阶段执行。

#### 第三层：Warm Pool

Warm Pool 保留预初始化实例。

用户或 Agent 来时，Runner 可以直接 claim 一个 warm instance，而不是从零创建 VM。

这可以把启动从分钟级降低到秒级，但会带来成本权衡：

- warm pool 太大：浪费资源；
- warm pool 太小：高峰期仍然冷启动；
- 需要按项目、region、environment class 做容量策略；
- idle 时可以 scale to zero，但这又影响下一次冷启动。

三层合起来：

```text
Dev Container Image Cache：减少镜像构建时间
Prebuild Snapshot：减少环境初始化时间
Warm Pool：减少 VM 创建和恢复时间
```

这比 Kubernetes 时代单纯依赖 image pull cache、DaemonSet 预拉镜像、cluster autoscaler 更贴近 CDE 启动路径。

---

### 18.4 网络：从 Kubernetes Service/Ingress 转向 Runner 网络边界

Kubernetes 时代常见模型是：

```text
Workspace Pod -> Service -> Ingress/Proxy -> 用户
```

Ona 当前更倾向于：

```text
Environment VM -> Runner networking/proxy/LB -> 用户或企业网络
```

在 Enterprise Runner 场景中，网络能力会和云厂商原语结合：

- VPC；
- Load Balancer；
- PrivateLink；
- custom domain；
- TLS certificate；
- HTTP proxy；
- custom CA；
- private endpoints；
- IAM boundary。

这把网络复杂度从 Kubernetes Service 层转移到：

- Runner；
- 云厂商网络；
- 企业 VPC；
- 端口分享和访问控制机制。

对企业来说，这种模型更自然，因为执行环境可以直接落在企业云边界内。

---

## 19. Agent 与 Automation：为什么这个架构适合 AI 编程

Ona 当前特别强调 Automations 和 Agents。

AI 编程 Agent 不是只需要一个简单容器。它需要一个完整软件工程运行时：

- 可访问 repo；
- 能安装依赖；
- 能运行构建；
- 能运行测试；
- 能访问必要的 secret；
- 能启动本地服务；
- 能调试失败；
- 能修改代码；
- 能提交分支；
- 能打开 PR；
- 需要审计和权限控制。

这和人类开发者需要的环境高度一致。

Ona 的关键思路是：

```text
人类开发者和 AI Agent 使用同一种 Environment Runtime
```

这带来一个重要能力：

> Agent 做了一半的任务，人类工程师可以接管同一个环境，看到同样的代码、依赖、状态、测试结果和上下文。

这比传统 CI/CD 或一次性 sandbox 更适合复杂软件工程任务。

---

## 20. 安全机制：Veto 的实现思想

Ona 当前最值得深入关注的安全技术是 Veto。

Veto 是面向 AI Agents 的 kernel-level enforcement engine。它作为 Linux Security Module 运行在 environment kernel 内，位于用户态和 agent 之下。

### 20.1 为什么需要 Veto

传统 command deny list 通常基于路径或命令名，例如：

```text
禁止 /usr/bin/node
禁止 /usr/bin/npx
禁止 curl
禁止某些 shell 命令
```

路径规则的覆盖取决于可执行文件在各层环境中的位置。对安全策略而言，更稳定的做法是由内核根据实际执行的文件及其内容身份做判断。

### 20.2 Veto 的核心：按内容 hash，而不是按路径

Veto 的核心设计是 content-addressable enforcement。

它不是问：

```text
这个程序是不是叫 /usr/bin/node？
```

而是问：

```text
当前 execve 要执行的这个文件，其内容 SHA-256 hash 是否在禁止列表中？
```

执行流程可以简化为：

```text
Agent/User process
      |
      | execve(executable)
      v
Linux kernel + Veto LSM
      |
      | resolve file
      | read/hash executable content
      | compare hash with policy map
      |
      +-- deny: return EPERM before binary starts
      |
      +-- allow: continue exec
```

这种方式比路径 denylist 更强，因为：

- rename 不影响 hash；
- symlink 不影响 hash；
- 复制到其他路径后仍是同一个 hash；
- 检查发生在内核 execve 路径上；
- 用户态 wrapper 更难绕过。

### 20.3 Veto discovery

仅有 hash enforcement 还不够，因为管理员不一定知道某个二进制在环境里的所有路径。

例如 `npx` 可能存在于：

- devcontainer 层；
- Docker-in-Docker 容器层；
- npm 安装目录；
- 构建过程中动态下载的位置；
- 用户自己复制的位置。

Veto discovery 的思路是：

```text
管理员输入命令名
        |
        v
BPF discovery agent 扫描 devcontainer 和 DinD 容器层
        |
        v
找到匹配 executable
        |
        v
计算 hash
        |
        v
加入 enforcement map
        |
        v
实时 watch filesystem 变化
```

也就是说，Veto 分两层：

```text
Discovery layer：从名字找到所有实际 executable，并计算 hash
Enforcement layer：在内核 execve 路径上按 hash 阻止执行
```

### 20.4 Veto 不是万能安全边界

Veto 很强，但不是完整安全系统。

这里讨论的是 Veto 的可执行文件策略。它覆盖该策略所识别的程序启动事件，网络、文件、凭证和数据外发需要各自的访问控制。

因此 Veto 更准确的定位是：

> 它是一个很强的内核级执行控制层，显著优于路径型 denylist，但还不是完整 DLP、网络隔离、行为安全或数据外流控制系统。

完整 Agent Runtime 安全还需要：

- 身份；
- 短期凭证；
- secret scope；
- SCM 权限；
- 网络 egress 控制；
- 审计；
- 文件访问策略；
- 数据外流防护；
- 组织级 policy；
- 人类审批流程。

---

## 21. Kubernetes 旧模型与 Ona 当前模型对比

| 问题 | Kubernetes 旧模型 | Ona 当前倾向 |
| --- | --- | --- |
| 调度对象 | Pod / container | Environment VM |
| 环境定义 | Container image + Pod spec | Dev Container + environment class |
| 隔离边界 | namespace / cgroup / seccomp / userns / runtime hacks | VM + cloud network + kernel-level guardrails |
| 存储 | PVC / cloud disk / local disk + backup | VM-attached persistent storage + snapshots |
| 启动优化 | image cache / pre-pull / autoscaler / ballast pods | image cache + prebuild snapshot + warm pool |
| 网络访问 | Service / Ingress / DNS / CNI | Runner proxy/LB + port sharing + VPC/PrivateLink |
| 安全控制 | K8s policies + container runtime + admission | Guardrails + Veto LSM + audit + identity |
| 目标工作负载 | 应用容器 | 人类开发者 + AI Agent 的完整开发机 |
| 资源模型 | request/limit | environment class / VM size |
| 用户状态 | Pod 与 PVC 组合管理 | 环境磁盘与开发机生命周期更直接绑定 |

核心变化：

> Ona 不再把 Kubernetes 当成底层 runtime，而是把云厂商 VM 当成 runtime primitive，把 Dev Container 当成环境配置格式，把 Runner 当成专用 orchestrator，把 Veto/Guardrails 当成 Agent 安全控制层。

---

## 22. Ona 当前方案的设计原则

### 原则一：控制面 SaaS 化，执行面客户化

Management Plane 负责统一体验、组织、API、策略和审计；Runner 放在 Ona Cloud 或客户云中执行敏感任务。

这样可以同时满足：

- SaaS 产品体验；
- 企业数据主权；
- 内部网络访问；
- 私有源码和私有依赖保护；
- secret 不离开客户边界。

### 原则二：VM 作为安全和资源隔离基本单元

对 CDE 和 AI Agent 来说，容器经常遇到“既要 root-like 权限，又要安全隔离”的矛盾。

VM 提供更强隔离，更适合：

- 任意代码执行；
- Docker-in-Docker；
- 复杂工具链；
- 用户可控进程；
- AI Agent 自动执行任务；
- 多租户和企业合规。

### 原则三：Dev Container 保持开发体验标准化

VM 解决隔离，但裸 VM 容易带来环境漂移。

Dev Container 解决环境可复现问题：

- 基础镜像；
- tools；
- features；
- lifecycle commands；
- ports；
- editor config；
- 项目级约定。

所以 Ona 不是“VM 取代容器”，而是：

```text
VM：隔离与资源边界
Dev Container：环境定义与开发体验
```

### 原则四：性能靠缓存和快照，而不是临时调度

CDE 启动慢的核心原因不是单一调度问题，而是：

- VM 冷启动；
- 镜像构建；
- 依赖安装；
- 文件系统准备；
- repo clone；
- IDE server 启动；
- 服务初始化；
- secret 注入。

因此 Ona 使用组合优化：

```text
image cache + prebuild snapshot + warm pool
```

### 原则五：Agent 安全必须下沉到 runtime/kernel

AI Agent 时代，仅靠 prompt、用户态脚本、wrapper 或路径 denylist 不够。

关键策略需要下沉到：

- kernel；
- LSM；
- eBPF；
- network；
- identity；
- credentials；
- audit。

Veto 就是这一原则的体现。

---

## 23. 这套方案的代价和风险

### 23.1 成本和密度

Pod 可以在节点上细粒度 bin-pack。VM 粒度更粗，每个环境独占 VM 时，资源利用率可能低于容器共享节点。

Ona 需要通过以下方式优化成本：

- stopped environments；
- spot instances；
- warm pools；
- prebuilds；
- environment class；
- capacity planning；
- idle timeout；
- auto-delete；
- scale-to-zero。

### 23.2 云厂商耦合

AWS Runner 会依赖 AWS 原语，例如：

- EC2；
- EBS；
- ECR；
- ECS；
- CloudFormation；
- VPC；
- endpoints；
- NLB；
- PrivateLink；
- IAM。

GCP Runner 会依赖 GCP 原语，例如：

- Compute Engine；
- Load Balancer；
- Memorystore Redis；
- Cloud Storage；
- Artifact Registry；
- Terraform；
- VPC。

这让 Ona 更贴近企业云，但也意味着每个云的实现细节不同。

它不再是“随便在哪个 Kubernetes 集群都能跑”的完全统一抽象。

### 23.3 自研控制面复杂度

离开 Kubernetes 后，很多 Kubernetes 原本提供的能力需要 Ona 自己实现或重新组合：

- 调度；
- 生命周期管理；
- 健康检查；
- 容量管理；
- 镜像缓存；
- 快照缓存；
- 网络路由；
- 权限边界；
- 审计；
- 故障恢复；
- 多区域；
- 升级；
- 计费和配额。

Ona 的优势是场景更窄，可以做 domain-specific orchestrator；代价是平台工程复杂度转移到了 Ona 自己的 Runner 和控制面里。

### 23.4 Veto 仍在演进

Veto 很有创新性，但不是最终完整答案。

当前重点是 executable deny list 和 hash-based exec enforcement。更完整的数据外流控制、网络控制、文件控制、内存级控制仍需要继续演进。

---

## 24. 尚未完全公开的实现细节

公开资料已经足够看清 Ona 的总体架构，但还不足以完整复刻。

| 未完全公开的部分 | 重要性 |
| --- | --- |
| Management Plane 与 Runner 的具体协议 | 决定控制面如何下发 desired state、策略和任务 |
| Runner 调度算法 | 决定如何选择 region、class、warm pool、实例、磁盘 |
| VM 镜像和启动 agent 内部实现 | 决定冷启动速度、升级、兼容性 |
| Prebuild snapshot 的底层格式 | 文档说明语义，但没有完整展开实现 |
| Veto 的完整内核/BPF 源码级设计 | 有原理文章，但不是完整开源实现说明 |
| 多租户故障隔离和恢复策略 | 影响 SRE、可靠性和企业 SLA |
| Ona Cloud 的底层 provider 细节 | 公开文档更关注用户可见能力 |

准确说：

> 有文章说明 Ona 的设计方向和主要机制，但没有公开到可以完整复刻底层系统的程度。

---

## 25. 对云原生团队的启发

这两篇分析最重要的启发是：

> 不要把 Kubernetes 当成所有平台问题的默认答案。

Kubernetes 的强项是：

- 部署应用；
- 服务发现；
- 滚动升级；
- 弹性伸缩；
- 声明式管理；
- 控制器生态；
- 标准化基础设施接口。

但如果你的工作负载具有下面特点，就要谨慎：

- 单个实例承载用户交互状态；
- 不能轻易重启；
- 不能轻易迁移；
- 需要强隔离；
- 需要 root-like 权限；
- 需要运行任意代码；
- 对本地磁盘延迟敏感；
- 对启动时间极度敏感；
- 需要复杂嵌套容器能力；
- 需要按用户维度做安全边界；
- 需要 AI Agent 自动执行代码修改和测试。

这些场景下，Kubernetes 仍然可能可用，但要问的不是“能不能做”，而是：

> 做到可用、安全、低延迟、低成本、低运维负担，需要付出多少复杂度？

---

## 26. 判断你的团队是否应该“离开 Kubernetes”

不要直接模仿 Ona 的结论。应该先看自己的场景。

### 26.1 适合继续使用 Kubernetes 的情况

如果满足以下条件，继续用 Kubernetes 可能更合理：

- 团队规模不大；
- 开发环境主要内部使用；
- 用户可信度较高；
- 镜像比较统一；
- 对启动时间要求不极端；
- 不需要很强的 Docker-in-Docker 或 nested Kubernetes；
- 运维团队熟悉 Kubernetes；
- 可以接受一定资源浪费换取简单性；
- 已有成熟 K8s 平台和观测体系。

### 26.2 需要重新评估 Kubernetes 的情况

如果出现以下情况，就应该重新评估：

- 多租户；
- 用户代码不可信；
- AI Agent 自动执行代码和命令；
- 需要强 zero-trust 隔离；
- 开发环境极度有状态；
- 用户无法接受数据丢失或长时间启动；
- 每个环境都需要 root-like 权限；
- 需要高密度部署来控制成本；
- 需要跨区域、跨边界、合规隔离；
- Kubernetes 上已经积累大量底层 hack；
- 存储、网络、安全、启动优化都在不断绕过 K8s 默认模型。

这篇文章不是说 Kubernetes 不能做 CDE，而是说：

> 当你把 Kubernetes 用到它不擅长的工作负载上，最后可能会花大量时间绕过它的默认假设。

---

## 27. 最终总结

Ona/Gitpod 的经验可以概括为三层：

### 第一层：Kubernetes 不等于云原生全部

Kubernetes 是优秀的通用应用平台，但不是所有云原生系统都应该以 Kubernetes 为运行时中心。

云原生更本质的东西是：

- 自动化；
- 声明式；
- 弹性；
- 可观测；
- 隔离；
- 快速恢复；
- 资源抽象；
- 平台化。

这些思想可以脱离 Kubernetes 具体实现而存在。

### 第二层：工作负载模型决定平台架构

云开发环境不是普通应用容器。

它更像：

```text
低延迟 + 强状态 + 高权限 + 任意代码执行 + 用户交互 + 持久磁盘 + 可接管上下文
```

这类工作负载天然更接近 VM / cloud workstation / agent sandbox，而不是无状态 Pod。

### 第三层：Ona 的新方案是 domain-specific orchestrator

Ona 当前方案可以理解为一个面向开发环境和 AI Agent 的专用编排系统：

```text
Management Plane：组织、身份、策略、审计、API
Runner：客户云或 Ona Cloud 中的执行面
Environment VM：隔离和资源边界
Dev Container：环境定义和可复现性
Prebuild/Image Cache/Warm Pool：启动性能
Guardrails/Veto：Agent 安全和内核级控制
```

最终结论：

> **Ona 离开的不是云原生，而是 Kubernetes 的通用工作负载模型。它保留了声明式控制、自动化、隔离和弹性这些云原生思想，但把底层 runtime 重构成一个面向开发环境和 AI Agent 的专用 VM 编排系统。**

---

## 28. 参考资料

以下资料用于支撑本文整理和进一步阅读：

- [Ona / Gitpod，《We’re leaving Kubernetes》](https://ona.com/stories/we-are-leaving-kubernetes)

- [Ona Docs，Architecture Overview](https://ona.com/docs/ona/understanding/architecture)

- [Ona Docs，How Ona Works](https://ona.com/docs/ona/understanding/how-ona-works)

- [Ona Docs，Core Components](https://ona.com/docs/ona/understanding/core-components)

- [Ona Docs，Runners Overview](https://ona.com/docs/ona/runners/overview)

- [Ona Docs，AWS Runner Overview](https://ona.com/docs/ona/runners/aws/overview)

- [Ona Docs，GCP Runner Overview](https://ona.com/docs/ona/runners/gcp/overview)

- [Ona Docs，AWS Environment Classes](https://ona.com/docs/ona/runners/aws/environment-classes)

- [Ona Docs，Persistent Storage](https://ona.com/docs/ona/environments/persistent-storage)

- [Ona Docs，Prebuilds](https://ona.com/docs/ona/projects/prebuilds)

- [Ona Docs，Dev Container Image Cache](https://ona.com/docs/ona/runners/devcontainer-image-cache)

- [Ona Docs，Warm Pools](https://ona.com/docs/ona/projects/warm-pools)

- [Ona Docs，Dev Container Overview](https://ona.com/docs/ona/configuration/devcontainer/overview)

- [Ona Docs，Ports](https://ona.com/docs/ona/integrations/ports)

- [Ona Docs，Guardrails Overview](https://ona.com/docs/ona/guardrails/overview)

- [Ona Docs，Veto](https://ona.com/docs/ona/guardrails/veto)

- [Ona Docs，Executable Deny List](https://ona.com/docs/ona/organizations/policies/executable-deny-list)

- [Ona Story，Gitpod is now Ona](https://ona.com/stories/gitpod-is-now-ona)

- [Ona Story，Ona Automations](https://ona.com/stories/ona-automations-proactive-background-agents)

- [Ona Story，Introducing Veto](https://ona.com/stories/introducing-veto-security-for-the-next-era-of-software)

- [Ona Story，Veto discovers what to block](https://ona.com/stories/veto-discovers-what-to-block)

- [Ona Story，Ona joins OpenAI](https://ona.com/stories/ona-joins-openai)
