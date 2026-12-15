---
title: OpenSandbox 架构原理与核心能力详解
description: 从创建沙箱到执行第一条命令，追踪控制面和 execd 的分工，再比较 Docker、Kubernetes 和 Firecracker 后端暂停后能恢复哪些状态。
lang: zh-CN
publishedAt: '2026-12-15'
topics:
  - execution-environments
  - state-recovery
sources:
  - label: opensandbox-group/OpenSandbox
    url: https://github.com/opensandbox-group/OpenSandbox
    revision: cd1fbb21f03365f15d333021daa1b44a45345c1c
  - label: OpenSandbox · 架构文档
    url: https://open-sandbox.ai/architecture/
  - label: OpenSandbox · 暂停与恢复
    url: https://open-sandbox.ai/guides/pause-resume
---

假设你用 OpenSandbox 给 Agent 创建一台工作机。创建请求返回后，什么时候能运行第一条命令？任务中途暂停，恢复后还能读到哪些文件，内存里的对象还在吗？

本文从 SDK 的 `create()` 和 `commands.run()` 出发，追踪控制面、沙箱内的执行服务 `execd` 和运行时后端各自负责的步骤，再比较 Docker、Kubernetes 和 Firecracker 的状态恢复方式。[官方架构文档][src-01]

源码分析以 2026 年 12 月 14 日的[仓库提交][src-30]为准。默认配置和兼容性说明需结合所用版本核对。本文依据源码和官方文档整理，未做性能实测或兼容性测试。

## 目录

1. [一句话理解 OpenSandbox](#overview)
2. [从使用者视角理解核心能力](#capabilities)
3. [整体框架与组件职责](#architecture)
4. [三条流量路径：控制、执行与出站安全](#traffic-paths)
5. [跟踪一次完整请求](#request-lifecycle)
6. [控制面内部实现](#control-plane)
7. [execd：沙箱内的统一执行服务](#execd)
8. [Docker 后端的实现原理](#docker)
9. [Kubernetes 容器后端的实现原理](#kubernetes)
10. [Fast Sandbox：Firecracker microVM 路径](#fast-sandbox)
11. [真正的安全边界与隔离机制](#security)
12. [暂停、恢复、快照与持久化](#state-management)
13. [与其他沙箱项目的对比](#comparison)
14. [源码阅读顺序与关键目录](#source-reading)
15. [容易产生误解的地方](#pitfalls)
16. [从架构推导出的评估方法](#evaluation)
17. [术语速查](#glossary)
18. [最终心智模型](#mental-model)
19. [资料来源与源码索引](#references)

---

<a id="overview"></a>

## 1. 一句话理解 OpenSandbox

**OpenSandbox 的核心，不是重新发明一种容器或虚拟机，而是把“创建隔离环境、执行任务、管理状态、控制网络和凭证”组织成一套面向 AI Agent 的统一平台。**

底层工作环境可以是 Docker 容器、Kubernetes 上的容器沙箱，也可以是通过 Fast Sandbox 接入的 Firecracker 微虚拟机。[1][src-01]

可以用下面的公式建立直觉：

> **OpenSandbox = 沙箱生命周期控制面 + 沙箱内部执行服务 + 可替换运行时 + 网络与凭证控制。**

### 1.1 它不是哪类项目？

它不是模型推理框架，不负责替代大模型进行推理；它也不只是“提交一段 Python 代码，返回一个字符串”的单次执行函数。

它提供的是一个可以通过 API 操作、具有生命周期和隔离边界的工作环境。Agent 可以在这个环境里处理文件、启动进程、执行多轮任务，并访问其中运行的应用服务。[2][src-02]

### 1.2 最重要的三个问题

理解整个系统时，可以始终围绕三个问题展开：

| 问题 | 对应的主要架构领域 |
| --- | --- |
| 环境怎么创建、分配和回收？ | 生命周期控制面与运行时后端 |
| 环境里如何运行任务、读写文件、管理上下文？ | `execd` 与沙箱数据面 |
| 环境可以访问什么，真实凭证由谁持有？ | 运行时隔离、Egress、Credential Vault |

这三个问题在 OpenSandbox 中被拆开处理，而不是全部交给一个中央服务完成。[1][src-01]

---

<a id="capabilities"></a>

## 2. 从使用者视角理解核心能力

### 2.1 一个典型的 Agent 工作流

假设你正在开发一个编程 Agent，需要它完成：

```text
读取项目
  → 修改代码
  → 安装依赖
  → 执行测试
  → 启动服务
  → 返回结果
```

这些动作需要真实的进程、文件系统、网络与运行环境。OpenSandbox 提供的就是这样一个可编程工作环境，而不是仅仅提供模型的函数调用描述。[2][src-02]

### 2.2 一个最小使用示例

下面的代码以已经启动本地 OpenSandbox Server、安装 Python SDK 为前提，展示“创建环境 → 写文件 → 执行命令 → 清理环境”的过程。连接地址和认证方式应与自己的 Server 配置一致。[2][src-02]

```python
import asyncio

from opensandbox import Sandbox
from opensandbox.models import WriteEntry


async def main() -> None:
    sandbox = await Sandbox.create("alpine")

    try:
        await sandbox.files.write_files([
            WriteEntry(
                path="/tmp/task.sh",
                data="printf 'Task completed\\n'\n",
            )
        ])

        result = await sandbox.commands.run("sh /tmp/task.sh")

        for message in result.logs.stdout:
            print(message.text)
    finally:
        await sandbox.destroy()


if __name__ == "__main__":
    asyncio.run(main())
```

这段代码中，`create`、`files`、`commands` 和 `destroy` 看起来属于同一个 Python 对象，但它们背后会进入不同的服务与网络路径。

**同一个 SDK 对象，是客户端的使用抽象；不意味着所有调用都由同一个后端组件处理。**

### 2.3 核心能力一览

| 核心能力 | 对 Agent 的价值 | 主要实现位置 |
| --- | --- | --- |
| 生命周期管理 | 创建、查询、续期、销毁工作环境 | Lifecycle Server + 运行时后端 |
| 命令与进程执行 | 运行测试、构建项目、安装依赖、启动服务 | 沙箱内部的 `execd` |
| 文件操作 | 上传、下载、修改、搜索文件 | `execd` 文件 API |
| 有状态代码解释器 | 多轮执行保留变量和解释器上下文 | `execd` + Jupyter kernels |
| 交互式终端 | 运行 REPL、交互式 CLI、浏览器终端 | PTY + WebSocket |
| 浏览器、桌面和 IDE 环境 | 浏览器自动化、GUI 操作、远程开发 | 对应镜像、应用服务与端口访问机制 |
| 预热、暂停与快照 | 降低等待时间和闲置资源成本 | Pool、运行时快照和恢复机制 |
| 网络与凭证控制 | 限制外联，避免将真实密钥直接交给 Agent | Egress + Credential Vault |
| 多语言接入与工具入口 | 从不同应用和 Agent 工具链使用沙箱 | SDK、CLI、MCP 等入口 |

上述能力来自平台和各组件的组合，不代表每一种后端、每一个镜像都自动具备所有能力。[2][src-02] [3][src-03]

### 2.4 镜像和平台能力不能混为一谈

普通 Alpine 镜像不会因为进入 OpenSandbox，就自动拥有浏览器、桌面、Python Notebook 或某个编译工具链。

可以这样区分：

```text
OpenSandbox 平台
    提供创建、连接、执行、管理与安全控制能力

工作负载镜像
    提供 Python、Node.js、浏览器、编译器、业务依赖等软件

二者组合
    形成 Agent 实际可使用的工作环境
```

因此，设计 Agent 环境时，需要同时考虑平台能力和镜像内容。[2][src-02] [3][src-03]

---

<a id="architecture"></a>

## 3. 整体框架与组件职责

### 3.1 总体架构图

```mermaid
flowchart TB
    APP["AI Agent / 业务应用"]
    SDK["SDK / CLI / MCP"]

    APP --> SDK

    subgraph CP["控制面：管理沙箱生命周期"]
        API["Lifecycle Server<br/>Python / FastAPI"]
        SERVICE["SandboxService 抽象"]
        DOCKER["DockerSandboxService"]
        COMPOSITE["CompositeSandboxService"]
        K8S["Kubernetes 容器后端<br/>BatchSandbox / agent-sandbox"]
        FAST["FastSandboxService<br/>连接 FastPath"]
        CATALOG[("SQLite / PostgreSQL<br/>模板与快照目录")]

        API --> SERVICE
        SERVICE --> DOCKER
        SERVICE --> COMPOSITE
        COMPOSITE --> K8S
        COMPOSITE --> FAST
        API --> CATALOG
    end

    SDK -->|"创建、查询、续期、暂停、销毁"| API

    subgraph DP["数据面：实际工作环境"]
        ACCESS["解析后的访问入口<br/>Docker 直连或 Kubernetes Ingress"]
        EXECD["execd<br/>命令、文件、终端、代码上下文"]
        WORKLOAD["用户进程<br/>代码 / 浏览器 / IDE / 服务"]
        EGRESS["Egress<br/>启用后执行出站策略"]
        VAULT["Credential Vault<br/>可选凭证注入"]

        ACCESS --> EXECD
        ACCESS -->|"应用端口"| WORKLOAD
        EXECD -->|"启动与管理"| WORKLOAD
        WORKLOAD --> EGRESS
        VAULT --> EGRESS
    end

    SDK -->|"命令流、文件、WebSocket"| ACCESS

    DOCKER -.->|"创建容器"| EXECD
    K8S -.->|"创建或分配 Pod"| EXECD
    FAST -.->|"创建 microVM"| EXECD

    EGRESS --> EXTERNAL["外部 API / 网络"]
```

图中实线表示主要调用或流量关系，虚线表示运行时创建、准备工作环境的关系。Egress 和 Credential Vault 的路径以启用了相应功能为前提。[1][src-01]

### 3.2 组件职责表

| 组件或层次 | 主要负责什么 | 不应误认为它负责什么 |
| --- | --- | --- |
| SDK / CLI / MCP | 向应用提供方便的调用入口 | 它们不是实际执行用户代码的隔离环境 |
| Lifecycle Server | 生命周期 API、参数校验、认证、租户范围、后端分派、Endpoint 解析 | 不直接承担所有文件传输和命令输出流量 |
| `SandboxService` | 统一不同运行时的服务接口 | 不意味着各后端拥有完全一致的状态语义 |
| Docker / Kubernetes / Fast Sandbox 后端 | 创建、配置、调度、回收实际工作环境 | 不替代沙箱内部的任务执行协议 |
| `execd` | 命令、文件、终端、解释器上下文、进程监督 | 不是 Docker Engine、Kubernetes Controller 或 Hypervisor |
| Ingress / Endpoint | 让客户端正确访问特定沙箱和应用端口 | 不负责出站网络访问控制 |
| Egress | 出站 DNS、IP、端口及相关代理策略 | 不是外层容器或 VM 隔离的替代品 |
| Credential Vault | 在可信侧持有和按规则注入真实凭证 | 不是简单地把密钥写入沙箱环境变量 |
| 模板与快照目录数据库 | 保存模板、快照等目录记录 | 不是所有活跃沙箱运行状态的唯一事实来源 |

以上职责划分来自官方架构、控制面和网络文档。[1][src-01] [4][src-04] [5][src-05] [6][src-06]

---

<a id="traffic-paths"></a>

## 4. 三条流量路径：控制、执行与出站安全

理解 OpenSandbox 时，比记住“有几层”更重要的是分清三条流量路径。

### 4.1 控制面流量：管理环境

典型操作包括：

```text
创建沙箱
查询状态
延长生命周期
暂停 / 恢复
创建快照
删除沙箱
```

这些请求交给 Lifecycle Server。它负责认证、参数校验、租户范围、后端分派和 Endpoint 解析，而不是亲自运行用户程序。[4][src-04]

### 4.2 执行数据面流量：操作环境

创建完成后，客户端获取沙箱的访问地址。之后的命令输出、文件上传下载、PTY 和应用服务请求等，通常进入执行数据面。

**这里的“直接访问数据面”不代表中间没有代理，而是不再经过生命周期 Server 的业务处理链路。**

Kubernetes 下通常仍经过 Ingress Gateway；Docker 下可以使用映射端口及 `execd` 自带的端口代理。[5][src-05]

### 4.3 出站安全流量：约束环境如何访问外部

沙箱内程序访问互联网，是另外一个方向的问题。启用相应功能后，这些流量由 Egress 执行 DNS、IP、端口策略，以及可选的 TLS 凭证注入。[6][src-06]

```text
控制面：客户端 → Lifecycle Server → 运行时后端

执行数据面：客户端 → 数据面入口 → execd / 应用端口

出站安全面：沙箱程序 → Egress → 外部服务
```

### 4.4 为什么要这样拆分？

从架构上可以推导出一个重要收益：

> 创建沙箱的控制逻辑，不必承担所有终端输出、文件传输和应用访问的数据吞吐。

这是一种控制面与数据面分离的设计，而不是将所有操作都塞进一个中央 API Server。这里描述的是设计收益，不是对特定部署性能的实测结论。

---

<a id="request-lifecycle"></a>

## 5. 跟踪一次完整请求

### 5.1 从 `create()` 到 `commands.run()`

下面用概念化时序图描述完整过程；具体 SDK 版本的轮询、连接建立和就绪检查细节可能有所不同。[3][src-03] [4][src-04] [5][src-05]

```mermaid
sequenceDiagram
    participant A as Agent / SDK
    participant S as Lifecycle Server
    participant R as Runtime Backend
    participant E as 沙箱内 execd
    participant G as 数据面入口
    participant P as 用户进程

    A->>S: POST /v1/sandboxes
    S->>S: 认证、参数校验、租户与策略检查
    S->>R: 创建或分配工作环境
    S-->>A: sandboxId + Pending

    R->>E: 启动并配置 execd
    loop 等待就绪
        A->>S: 查询生命周期状态
        S-->>A: Pending / Running
    end

    A->>S: 获取 execd Endpoint
    S-->>A: 地址 + 必需的路由或认证信息
    A->>G: 就绪检查
    G->>E: /ready

    A->>G: POST /command
    G->>E: 转发执行请求
    E->>P: 启动命令进程
    P-->>E: stdout / stderr / exit
    E-->>A: 经数据面返回 SSE 事件流

    A->>S: 删除沙箱
    S->>R: 回收工作环境
```

### 5.2 创建被接受，不等于任务已经可以执行

创建流程是异步的。HTTP API 可以先返回 `Pending`，后端继续进行镜像准备、调度、启动和初始化。SDK 的就绪等待封装，可以帮助调用方处理后续过程。[4][src-04]

必须区分：

| 阶段         | 含义                                       |
| ------------ | ------------------------------------------ |
| 请求被接受   | 控制面已经接收到创建意图                   |
| 环境启动     | 容器、Pod 或 microVM 正在或已经启动        |
| 执行服务就绪 | `execd` 已能接受预期请求                   |
| 业务服务就绪 | 浏览器、IDE 或用户应用已经达到自身可用条件 |

最后一项是由架构推导出的应用侧检查要求：基础执行服务可用，并不必然意味着工作负载中的每一个应用都已准备完成。

### 5.3 Endpoint 是独立抽象

客户端不应该自行猜测 Pod IP 或 Docker 映射端口，而应调用 Endpoint API。

服务端会返回访问地址，以及当前部署所需的路由或访问凭证信息。这个抽象帮助客户端屏蔽 Docker、Kubernetes 和不同数据面入口的差异。[5][src-05]

### 5.4 沙箱生命周期和命令生命周期不同

沙箱有自己的绝对过期时间 `expiresAt`；一条执行请求也可以具有独立的命令超时。

因此：

```text
命令执行结束 ≠ 沙箱必须销毁

命令超时 ≠ 沙箱生命周期一定结束

沙箱过期 ≠ 某条命令自然执行完成
```

执行控制器源码中，会为执行请求创建相应的超时或取消上下文。[4][src-04] [22][src-22]

---

<a id="control-plane"></a>

## 6. 控制面内部实现

### 6.1 `SandboxService` 是主要的后端边界

Server 的 API 层并不直接将所有业务逻辑绑定到 Docker 或 Kubernetes。

它面向统一的 `SandboxService` 接口，再由具体实现负责后端差异。当前架构中，Docker 对应 `DockerSandboxService`；Kubernetes 配置下，则通过组合服务同时接入容器沙箱与 Fast Sandbox。[4][src-04]

可以把它理解为：

```text
API 层
    负责请求契约与公共处理

SandboxService
    定义生命周期服务接口

具体后端
    将统一操作翻译成 Docker / Kubernetes / Fast Sandbox 的实际动作
```

### 6.2 `CompositeSandboxService` 如何选择后端？

实际源码中的核心分派规则可以整理为：

```text
创建请求包含非空 templateId
    → FastSandboxService

创建请求包含 snapshotId，且解析后的快照后端为 fsb
    → FastSandboxService

其他 Kubernetes 创建请求
    → KubernetesSandboxService

对已有沙箱进行操作时，sandboxId 以 fsb- 开头
    → FastSandboxService

对其他已有沙箱进行操作
    → KubernetesSandboxService
```

这里有一个容易被概览描述简化掉的细节：

**不能简单认为所有 `snapshotId` 请求都走容器后端。** `composite_service.py` 会检查快照解析后的后端归属；Fast Sandbox 产生的快照也会路由到 Fast Sandbox。[21][src-21]

该组合服务还会合并容器后端和 Fast Sandbox 后端的沙箱列表，并将查询、删除、暂停、恢复、续期和 Endpoint 获取等操作交给对应后端。[21][src-21]

### 6.3 支持多运行时，不等于每个请求都能任意切换安全配置

Docker 与 Kubernetes 的选择，主要属于服务端部署配置；容器安全运行时也有部署级作用域。

例如，官方文档建议：需要同时提供 `runc` 与 Kata 等不同安全档位时，可以部署不同配置的 Server，让客户端连接对应端点。预热 Pool 的 `runtimeClassName` 则需要在 Pool 模板中预先指定。[7][src-07]

必须区分两件事：

> **平台具备后端可替换能力。**
>
> **每个请求可以任意改变底层运行时形态。**

前者成立，并不意味着后者在所有路径上都成立。

### 6.4 谁是活跃沙箱状态的事实来源？

官方设计有一个明确原则：

> Docker 容器或 Kubernetes CRD，是活跃沙箱状态的事实来源；Server 数据库主要保存模板、快照等目录记录。

这避免 Server 自己维护另一份完整运行状态，再持续与 Docker 或 Kubernetes 做双向同步。[4][src-04]

| 信息类型                      | 主要事实来源                  |
| ----------------------------- | ----------------------------- |
| Docker 沙箱的实际运行状态     | Docker 对象与运行时状态       |
| Kubernetes 沙箱的实际运行状态 | Kubernetes CRD 与相关资源状态 |
| 模板、快照等目录记录          | Server 的目录存储             |

### 6.5 有数据库，不等于已经实现通用多副本 HA

当前文档仍明确说明：生命周期 Server 以 **single-active** 为基础设计。

因此，把 SQLite 换成 PostgreSQL，并不自动等价于实现通用的多副本负载均衡高可用。数据库共享只是架构的一部分，不能替代对控制面并发和协调方式的确认。[4][src-04]

---

<a id="execd"></a>

## 7. execd：沙箱内的统一执行服务

### 7.1 为什么它是理解项目的关键？

Docker、Kubernetes 和 Firecracker 解决的是“环境如何创建和隔离”；`execd` 解决的是：

> **环境启动之后，Agent 怎样可靠地操作里面的进程、文件和解释器。**

`execd` 是运行在每个沙箱内部的 Go 服务，默认端口为 `44772`。它提供命令、会话、代码上下文、PTY、文件、指标和本地端口代理等 API。[3][src-03]

### 7.2 内部功能结构

```mermaid
flowchart LR
    CLIENT["SDK / 数据面入口"] --> HTTP["execd HTTP 服务"]

    HTTP --> CMD["命令执行"]
    HTTP --> CODE["代码上下文"]
    HTTP --> FILE["文件 API"]
    HTTP --> PTY["交互式终端"]
    HTTP --> SESSION["隔离会话"]

    CMD --> PROC["Shell 或 argv 子进程"]
    PROC --> OUT["stdout / stderr / 退出事件"]
    OUT --> SSE["SSE 流"]

    CODE --> JUPYTER["Jupyter Kernel"]
    JUPYTER --> SSE

    FILE --> FS["沙箱文件系统"]

    PTY --> TTY["伪终端与进程"]
    TTY --> WS["WebSocket"]

    SESSION --> BWRAP["bubblewrap namespaces"]
    BWRAP --> SHELL["会话 Shell 与工作目录"]
```

该图概括主要功能分支，不表示全部执行类型都必须经过 Jupyter，也不表示隔离会话功能默认适用于所有环境。[3][src-03] [15][src-15] [22][src-22]

### 7.3 命令执行不是每次都去调用 `docker exec`

统一执行路径是：

```text
SDK → execd → 沙箱内部子进程
```

因此，容器与 microVM 都可以提供相近的执行协议，客户端不必了解底层如何进入容器或虚拟机。[3][src-03]

源码中的 `Controller.Execute()` 根据执行类型，分派到前台命令、后台命令、Jupyter 或 SQL 等实现；直接 `argv` 执行路径使用 Go 的 `exec.CommandContext` 创建进程。[22][src-22] [23][src-23]

### 7.4 Shell 字符串与 argv 数组的区别

| 方式 | 语义 | 使用时的理解重点 |
| --- | --- | --- |
| Shell 字符串 | 交给 Shell 解释，支持管道、变量展开等行为 | 存在 Shell 解析阶段 |
| argv 数组 | 明确给出可执行文件及参数 | 避免额外的 Shell 解析 |

前台执行通过 SSE 输出事件；后台执行提供状态与分页日志查询等机制。[3][src-03]

### 7.5 Code Interpreter 为什么可以保留变量？

因为它不是每次请求都启动一个全新的解释器、执行后立即丢弃。

`execd` 可以管理持久的 Jupyter kernel/context，并把执行结果转换成平台事件流。控制器源码中可以看到按会话保存的 Jupyter client/kernel 映射。[22][src-22]

例如，先执行：

```python
values = [10, 20, 30]
```

再在**同一个代码上下文**中执行：

```python
sum(values)
```

变量能否保留，取决于是否复用同一个上下文，而不只是两次请求是否使用了同一个 `Sandbox` 对象。

### 7.6 Sandbox、Shell session 和 Code context 不是一回事

| 状态层级      | 大致包含什么                       | 典型用途                |
| ------------- | ---------------------------------- | ----------------------- |
| Sandbox       | 文件系统、进程集合、网络与资源环境 | 为完整任务提供工作环境  |
| Shell session | 当前目录、Shell 环境变量等会话状态 | 连续操作一个终端会话    |
| Code context  | 解释器变量、对象、已加载模块       | Notebook 式多轮代码执行 |

源码分别维护命令、Bash session、Jupyter kernel、PTY 和 isolated session，而不是将它们全部混成一种“会话”。[22][src-22]

### 7.7 进程监督：不只是 HTTP 转发

当 `execd` 以 PID 1，或者在 microVM 中以 subreaper 模式运行时，它会参与入口进程监督、孤儿进程回收、终止信号传递和真实退出码传播。[3][src-03]

这些机制决定了环境能否可靠销毁、退出状态是否准确，以及长时间运行后是否积累未回收进程。

### 7.8 文件 API 也有自己的实现语义

文件操作并不只是一次字符串写入。官方文档描述了流式上传下载、搜索、权限管理，以及条件允许时采用的：

```text
写入临时同级文件
    → 完成内容写入
    → 原子重命名替换目标文件
```

这种策略有助于降低上传中断时破坏原文件的风险。但是，目录权限不允许时，也可能退回原地写入；不能假设所有写入路径都具有完全相同的原子性。[3][src-03]

---

<a id="docker"></a>

## 8. Docker 后端的实现原理

### 8.1 把工作负载镜像变成可编程环境

Docker 后端通过 Docker Engine 创建容器，并在启动过程中准备 `execd` 及相关启动逻辑。

它不要求所有工作负载都围绕某个固定的特殊基础镜像重新编写，但用户镜像仍然需要包含任务所需的软件和依赖。[1][src-01]

可以将职责拆成：

```text
用户镜像：提供工具链、依赖与应用
Docker：提供容器运行环境
OpenSandbox：准备统一执行入口并管理生命周期
execd：处理进程、文件、终端等实际操作
```

Docker 服务的主要源码入口位于 `server/opensandbox_server/services/docker/docker_service.py`。[25][src-25]

### 8.2 单机网络：单端口复用

Docker 路径的一个重要设计是通过 `execd` 对沙箱内部应用端口进行代理：

```text
客户端
  → 宿主机映射端口
  → execd:44772/proxy/目标端口
  → 沙箱内部 127.0.0.1:目标端口
```

因此，多个沙箱内部都可以运行监听 `3000` 或 `8000` 等相同端口的应用，而不需要把每个应用端口逐一映射到宿主机。[8][src-08]

### 8.3 启用 Egress 时的网络组织

在启用了 Egress 的 Docker bridge 场景中，会存在独立的 Egress 容器，工作负载容器加入它的网络命名空间。[6][src-06]

这说明网络策略的实施位置不一定是用户应用进程本身，也不只是给应用设置一个代理环境变量。

### 8.4 如何理解它的适用位置？

从架构上看，Docker 路径更便于理解单机开发和本地验证；是否适合作为生产方案，还需要结合隔离要求、资源规模、控制面部署方式和网络策略进行评估。

这里是基于架构的使用建议，不代表 Docker 路径在所有环境下都具有同样的性能或安全性质。

---

<a id="kubernetes"></a>

## 9. Kubernetes 容器后端的实现原理

### 9.1 声明式资源与 Controller

默认 Kubernetes 容器后端围绕以下资源工作：[9][src-09]

| 资源              | 主要职责                             |
| ----------------- | ------------------------------------ |
| `BatchSandbox`    | 描述沙箱实例、生命周期与可选批量任务 |
| `Pool`            | 维持预热 Pod 容量，负责分配与补充    |
| `SandboxSnapshot` | 驱动容器根文件系统等状态的快照操作   |

Controller 观察这些声明式资源，再创建 Pod、分配预热容量、处理过期、暂停和恢复。[9][src-09]

### 9.2 不使用 Pool 时的典型路径

```text
创建资源
    → Kubernetes 调度 Pod
    → kubelet 启动
    → 准备镜像
    → 初始化进程
    → 执行服务就绪
```

这条路径涉及完整的环境启动流程。

### 9.3 使用预热 Pool 时的典型路径

```text
提前启动并维护 Pod
    → 请求到来
    → 分配一个预热 Pod
    → 绑定沙箱身份和配置
    → 开放服务
```

Pool 把部分创建成本前移到请求到来之前，而不是让这些成本凭空消失。[9][src-09]

### 9.4 预热的约束：Pod 结构不能随请求任意重建

Pod 级别的卷、网络 sidecar 等结构，需要在 Pool 模板中提前定义；不能假设每次分配时都可以任意重构。`runtimeClassName` 也需要结合 Pool 模板配置理解。[7][src-07] [9][src-09]

因此，Pool 模板应当提前反映工作负载所需的：

```text
运行时类别
卷与挂载结构
网络组件
基础镜像与工具链
```

这些项目是对模板规划问题的归纳，不是对所有配置字段的完整列举。

### 9.5 预热环境何时对外开放？

预热中的 `execd` 不应立即对业务请求开放。

文档描述的分配流程，会先绑定沙箱 ID、访问令牌、环境变量和生命周期钩子，再开放就绪状态。[3][src-03]

从职责上看，预热 Pod 只是“可分配资源”；完成身份和配置绑定之后，才成为某次具体请求的工作环境。

---

<a id="fast-sandbox"></a>

## 10. Fast Sandbox：Firecracker microVM 路径

### 10.1 与普通 Kubernetes 容器路径有什么根本区别？

Fast Sandbox 是接入 OpenSandbox 的独立 microVM 平台。

它的核心变化是：

> **Kubernetes 先启动 Fastlet Pod；之后，大量沙箱以 Firecracker microVM 的形式分配到已经运行的 Fastlet 中。**

因此，创建每个沙箱时，不再重复走完整的 Pod 调度和 kubelet 启动路径。[10][src-10]

### 10.2 总体流程图

```mermaid
flowchart TB
    subgraph PREP["提前准备"]
        OCI["OCI 工作负载镜像"]
        BUILD["Template Builder"]
        ARTIFACT["不可变模板制品<br/>guest init + execd + workload"]
        POOL["SandboxPool"]
        FASTLET["预热 Fastlet Pod"]
        OCI --> BUILD --> ARTIFACT
        POOL --> FASTLET
    end

    REQ["创建沙箱请求<br/>templateId"] --> SERVER["OpenSandbox Server"]
    SERVER --> FP["FastPath gRPC"]

    FP --> INTENT["先持久化 Sandbox CR 意图"]
    INTENT --> ADMIT["选择有缓存和容量的 Fastlet"]
    ADMIT --> FASTLET

    ARTIFACT --> CACHE["节点本地缓存 / CoW 制品"]
    CACHE --> VM

    subgraph NODE["KVM 工作节点"]
        AGENT["Runtime Agent"]
        VM["Firecracker microVM<br/>独立 guest kernel<br/>execd + 用户进程"]
        AGENT --> VM
    end

    FASTLET -->|"节点本地运行时调用"| AGENT
```

该图概括 Fast Sandbox 的模板准备、快速分配和节点执行路径。[10][src-10] [11][src-11] [12][src-12]

### 10.3 模板构建前移

镜像、guest init、`execd`、入口程序和默认机器规格等，在模板构建阶段准备，而不是创建请求到来之后再逐项拼装。

这也是模板模式会限制部分创建时容器式参数修改的原因：模板已经固化了部分运行假设。[11][src-11]

### 10.4 容量和网络准备前移

Fastlet 与网络槽位预先存在。FastPath 从候选容量中选择目标，并在启动 VM 前持久化 CRD 意图。[12][src-12]

这里需要避免一个误解：

> 它不是完全绕过 Kubernetes，而是缩短每次创建请求必须经过的调度和启动路径。

### 10.5 不可变制品、本地缓存与写时复制

模板、检查点和快照使用不可变制品；节点本地 XFS reflink 提供写时复制能力，DART 提供节点间块分发，原始制品可以位于 S3 兼容存储或 OCI/OverlayBD 路径。[13][src-13]

这些机制共同减少了重复准备完整运行环境的工作量。

可以从三个角度理解它们：

| 机制             | 解决的主要问题                       |
| ---------------- | ------------------------------------ |
| 模板与不可变制品 | 提前固定可复用的环境基础             |
| 本地缓存与块分发 | 避免每次都重新获取全部制品           |
| 写时复制         | 共享基础数据，仅在修改时产生独立状态 |

这张表是对存储架构作用的归纳，不代表任何缓存命中率或延迟保证。

### 10.6 性能数字应该怎样阅读？

仓库基准测试明确区分 `t_api_ack`、首次 `/ping` 等指标，也覆盖不同的缓存、暂停恢复和负载场景。[24][src-24]

因此：

> **API 返回快，不等于任意大镜像从完全冷状态到第一次业务执行都同样快。**

评估性能时，至少需要明确测量的是请求受理、执行服务就绪，还是第一次实际任务执行。本文没有复跑仓库性能测试，也不对某个部署环境给出实测性能承诺。

---

<a id="security"></a>

## 11. 真正的安全边界与隔离机制

“叫 Sandbox”不能直接说明它隔离到了什么程度。OpenSandbox 的安全需要分别讨论外层环境隔离、内部进程限制，以及对外网络访问控制。[7][src-07]

### 11.1 第一层：外部运行时隔离

| 运行方式 | 主要隔离机制 | 理解重点 |
| --- | --- | --- |
| 普通 `runc` 容器 | Linux namespaces、cgroups 等机制 | 工作负载仍共享宿主机内核；cgroups 主要承担资源控制职责 |
| gVisor | 用户态应用内核，承接应用系统调用 | 不是简单的 syscall 黑名单，也不是传统硬件 VM |
| Kata Containers | 在容器接口之下使用独立 guest kernel / VM | 将虚拟机隔离接入容器生态 |
| Fast Sandbox / Firecracker | 每个沙箱独立的 KVM microVM | 具有自己的 guest Linux kernel |

这些是不同层次和实现方式的隔离机制，不应全部称为“Docker 隔离”，也不应把 OpenSandbox 本身与 gVisor 或 Firecracker 当成完全同层的替代品。[7][src-07] [10][src-10] [20][src-20]

### 11.2 第二层：沙箱内部的进程权限限制

`execd` 支持进一步降低用户进程权限，包括 capabilities 削减、`no_new_privs`、seccomp 和可选 Landlock。[14][src-14]

isolated sessions 则通过 bubblewrap 构造会话级 namespaces 和工作目录隔离。[15][src-15]

需要特别注意默认配置：

> 在本文引用的配置文档中，`hardening.enabled` 和 `landlock.enabled` 默认均为 `false`。

部分内核能力缺失时，系统会报告 `degraded` 或 `unsupported`，而不是一定阻止整个沙箱启动。[14][src-14]

因此，生产检查应该关注：

```text
配置了哪些限制？
    ↓
当前内核和运行时是否支持？
    ↓
最终实际生效了哪些限制？
```

### 11.3 隔离会话不等于独立跨租户 VM

一个沙箱内部的隔离会话，不应被直接当作一个独立的跨租户 VM 安全边界。

会话级隔离适合拆分工作目录和任务状态；外层容器或 VM 仍然承担更大的隔离责任。[15][src-15]

### 11.4 第三层：网络控制不只是 `HTTP_PROXY`

在 `dns+nft` 模式下，Egress 同时涉及 DNS 策略与内核 L3/L4 包过滤；需要凭证注入时，还会增加 TLS/L7 处理。[6][src-06]

```mermaid
flowchart LR
    PROC["沙箱内用户进程"]

    PROC -->|"DNS 查询"| DNS["DNS 策略代理"]
    DNS -->|"允许解析后的地址"| SET["动态 IP 允许集合"]

    PROC -->|"网络数据包"| NFT["nftables<br/>IP / CIDR / 端口策略"]
    SET -.->|"更新允许集合"| NFT

    NFT -->|"拒绝"| DROP["丢弃"]
    NFT -->|"允许"| PROXY["转发路径<br/>按配置选择 TLS / L7 处理"]

    VAULT["沙箱外的真实凭证"] -->|"匹配目标与请求规则后注入"| PROXY
    PROXY --> REMOTE["外部服务"]
```

图中的 TLS/L7 处理是按配置启用的分支，不表示全部出站连接都必然被以同样方式处理。[6][src-06] [16][src-16]

### 11.5 Credential Vault 的信任模型

Credential Vault 的设计目标是：应用将真实密钥写入 Egress 控制侧，沙箱内部只使用占位值或空值；符合规则的请求经过代理时，才加入真实认证材料。[16][src-16]

可以对比两种模型：

| 模型 | 真实密钥位于哪里？ | 主要区别 |
| --- | --- | --- |
| 直接传入环境变量 | 沙箱工作负载环境中 | 工作负载能够直接接触凭证材料 |
| Credential Vault 注入 | 受信任的控制和出站处理侧 | 按目标和请求规则注入，不直接把真实密钥交给沙箱工作负载 |

凭证不直接暴露，并不替代对允许目标、请求范围和使用权限的配置；这属于从其代理注入模型推导出的安全评估要求。

### 11.6 安全功能并非任意组合都兼容

官方文档指出，gVisor 与该 Egress sidecar 所需的 nftables/iptables 能力存在不兼容限制；Credential Vault 也不能随意与所有预热 Pool 或透明 Service Mesh sidecar 组合。[7][src-07] [16][src-16]

因此，正确的安全模型是：

> **按具体运行后端、网络模式与配置组合评估。**

而不是：

> 安全功能越多，就能不加验证地全部叠加。

---

<a id="state-management"></a>

## 12. 暂停、恢复、快照与持久化

### 12.1 同一个 `pause()`，三个后端可能做不同的事

| 后端 | 暂停时主要做什么 | 内存与进程是否保留 | 是否释放原计算环境 |
| --- | --- | --- | --- |
| Docker | 原地冻结容器进程 | 保留 | 不释放原容器及其内存等占用 |
| Kubernetes `BatchSandbox` | 提交 rootfs 为 OCI 镜像，再删除 Pod | 通常从入口重新启动；另有可选 QEMU VMState 合约 | 释放 Pod |
| Fast Sandbox | 捕获 rootfs、guest RAM 和 VM 状态，再释放 microVM | Full checkpoint 保留 | 释放 Fastlet 槽位 |

上述差异来自官方暂停恢复文档，不能用相同的 API 方法名抹平。[17][src-17]

### 12.2 文件还在，不代表内存里的对象还在

对 Agent 应用而言，尤其需要分清：

```text
工作目录恢复
    ≠ 原来的进程继续存在

磁盘文件保留
    ≠ Python 内存里的 DataFrame 保留

入口程序重新启动
    ≠ 从暂停前的指令位置继续执行
```

因此，设计跨轮次任务状态时，应分别考虑文件、进程与解释器内存，而不能只问“支不支持恢复”。

### 12.3 Fast Sandbox 的 Full checkpoint

Full checkpoint 保存文件系统、内存和 VM 状态，适合继续运行原来的工作环境，但存在 CPU 身份兼容等恢复约束。[18][src-18]

### 12.4 Fast Sandbox 的 Rootfs-only snapshot

Rootfs-only snapshot 只保留磁盘及相关元数据，恢复时冷启动，不保留原进程内存。它的迁移和规格调整约束，与 Full checkpoint 不同。[18][src-18]

| 维度         | Full checkpoint  | Rootfs-only snapshot     |
| ------------ | ---------------- | ------------------------ |
| 文件系统状态 | 保存             | 保存                     |
| 进程内存     | 保存             | 不保存                   |
| VM 执行状态  | 保存             | 不保留原执行状态         |
| 恢复方式     | 延续已有 VM 状态 | 冷启动                   |
| 约束重点     | CPU 身份兼容等   | 磁盘恢复与冷启动相关要求 |

### 12.5 挂载卷有独立的持久化语义

挂载卷中的数据，不应被假设自动包含在容器 rootfs 快照里。卷数据应结合其自己的持久化机制和恢复策略处理。[17][src-17]

### 12.6 恢复后需要重新解析连接信息

恢复后 Endpoint 可能改变，应使用重新解析后的连接信息，不要长期缓存一个旧地址并假设它永远有效。[17][src-17]

本章最重要的结论是：

> **统一方法名称，不等于统一状态保留语义。**

---

<a id="comparison"></a>

## 13. 与其他沙箱项目的对比

### 13.1 先确定比较层级

不要只比较“哪个也能运行 Python”，而要比较：

```text
项目负责哪一层？
环境怎样分配？
任务怎样执行？
状态怎样恢复？
安全边界在哪里？
```

这些问题比单个功能名称更能解释项目之间的差异。

### 13.2 OpenSandbox 与 E2B

E2B 的官方架构同样区分控制面与数据面：API 管理生命周期和放置，节点 orchestrator 运行 Firecracker VM，VM 内通过 `envd` 提供进程和文件等操作；模板快照恢复也是其重要启动机制。[19][src-19]

因此，不能简单比较为：

```text
OpenSandbox = 容器
E2B = 虚拟机
```

更准确的对比是：

```text
OpenSandbox
  → SandboxService
  → Docker / Kubernetes 容器 / Fast Sandbox
  → execd

E2B
  → API + 节点 orchestrator
  → Firecracker 沙箱与模板体系
  → envd
```

OpenSandbox 的鲜明特征，是在统一协议之下显式容纳不同运行后端。当仅比较 Fast Sandbox 路径与 E2B 时，两者已经有不少相似设计：microVM、模板、缓存，以及生命周期控制与执行数据面的分离。[10][src-10] [19][src-19]

#### SDK 兼容性需要单独确认

概念相似不代表 SDK 兼容。

在本文所读的提交中，`components/e2b-shim` 仍明确标注为开发脚手架。即使其中已有配置和规则处理辅助逻辑，它仍未注册 E2B HTTP 路由，不能据此承诺现有 E2B 应用可以直接替换到 OpenSandbox 后端。[27][src-27]

### 13.3 OpenSandbox 与 Daytona

Daytona 官方架构包含 API、代理、Runner 和沙箱内部 daemon；其 Toolbox API 覆盖文件、Git、进程、代码执行、终端与 computer use。[28][src-28]

| 比较维度 | OpenSandbox | Daytona 文档所描述的架构 |
| --- | --- | --- |
| 环境管理入口 | Lifecycle Server + `SandboxService` | API + Sandbox Manager |
| 计算环境管理 | Docker、Kubernetes providers、Fast Sandbox | Runner |
| 环境内部工具服务 | `execd` | Sandbox daemon / Toolbox API |
| 外部服务访问入口 | Endpoint + Ingress / Docker 代理 | Proxy |
| 架构观察重点 | 多运行时统一协议、Kubernetes 与 microVM 路径 | Runner 管理、工作环境工具 API 与平台整合 |

这张表描述结构映射，不是性能或安全强弱排名。

两者有明显功能重叠：不能只把 Daytona 理解成在线 IDE，也不能把 OpenSandbox 理解成只会执行代码的 API。[1][src-01] [28][src-28]

### 13.4 OpenSandbox 与 OpenShell

OpenShell 的官方架构特别强调 Agent 可以触碰什么，以及策略变化是否扩大风险。

它将不可信 workload 与可信 supervisor 分开，网络请求通过受控通道交由 supervisor 判断，真实凭证在可信侧处理，并提供策略变更的形式化检查与人工审批相关机制。[29][src-29]

OpenSandbox 的主要组织方式则是：

> 怎样提供可编程工作环境，并在不同运行时上统一创建、执行、连接和恢复。

这是根据两者架构做出的重心归纳，不是绝对分类。OpenSandbox 同样具有凭证隔离、出站控制和进程权限限制；OpenShell 也管理沙箱生命周期和运行时。[1][src-01] [29][src-29]

| 观察角度 | OpenSandbox | OpenShell |
| --- | --- | --- |
| 理解入口 | 可编程工作环境与统一执行协议 | Agent 权限、策略和可信监督边界 |
| 主要组织中心 | Lifecycle Server、运行后端、`execd` | Gateway / Policy、可信 Supervisor、隔离 Workload |
| 共同关注点 | 生命周期、隔离、网络、凭证 | 生命周期、隔离、网络、凭证 |
| 比较时应避免 | 把它理解为只有容器执行能力 | 把它理解为没有环境管理能力 |

#### 三个项目的组织中心示意图

```mermaid
flowchart TB
    subgraph OSB["OpenSandbox：工作环境与执行协议"]
        OSB_API["统一生命周期 API"]
        OSB_BACKEND["Docker / Kubernetes / Fast Sandbox"]
        OSB_EXEC["execd：命令、文件、代码、PTY"]
        OSB_NET["Egress / Credential Vault"]

        OSB_API --> OSB_BACKEND --> OSB_EXEC
        OSB_EXEC --> OSB_NET
    end

    subgraph E2B["E2B：microVM 沙箱平台"]
        E_API["API"]
        E_ORCH["节点 Orchestrator"]
        E_VM["Firecracker + envd"]

        E_API --> E_ORCH --> E_VM
    end

    subgraph SHELL["OpenShell：Agent 权限与策略执行"]
        S_GATE["Gateway / Policy"]
        S_SUP["可信 Supervisor"]
        S_WORK["隔离的 Agent Workload"]

        S_GATE --> S_SUP
        S_WORK -->|"受控通道"| S_SUP
    end
```

这张图突出各自的组织中心，不穷举所有组件，也不是部署或安全能力清单。[1][src-01] [19][src-19] [29][src-29]

### 13.5 OpenSandbox 与 gVisor、Kata、Firecracker

这几者主要是组合关系，而不是同层替代关系。

| 项目或技术 | 主要提供的能力 | 与 OpenSandbox 的关系 |
| --- | --- | --- |
| gVisor | 用户态内核隔离 | 可作为容器隔离实现的一部分，需确认兼容性 |
| Kata Containers | 将独立 VM / guest kernel 接入容器生态 | 可用于容器后端的更强隔离路径 |
| Firecracker | microVM 运行基础 | Fast Sandbox 路径的核心运行基础 |
| OpenSandbox | 生命周期 API、执行服务、多后端组织、网络与凭证控制 | 位于更上层的平台组织位置 |

相应的架构问题应当是：

> “OpenSandbox 的容器后端是否使用 Kata？”

而不只是：

> “OpenSandbox 还是 Kata？”

因为后者把不同层级的组件混在了一起。[7][src-07] [10][src-10] [20][src-20]

---

<a id="source-reading"></a>

## 14. 源码阅读顺序与关键目录

### 14.1 推荐顺序

不建议一开始就从全部部署配置和所有设计提案读起。更有效的方式，是先跟踪一次调用，再分别深入执行、调度、存储与安全。

| 顺序 | 源码位置 | 带着什么问题阅读 |
| --- | --- | --- |
| 1 | `specs/` | 生命周期和执行分别有哪些公共协议？ |
| 2 | `server/opensandbox_server/api/` | 请求在哪里校验、认证并进入服务层？ |
| 3 | `server/opensandbox_server/services/composite_service.py` | 容器与 Fast Sandbox 如何分派？ |
| 4 | `services/docker/docker_service.py`、`services/k8s/`、`services/fast_sandbox/` | 同一个 API 如何翻译为不同后端动作？ |
| 5 | `components/execd/pkg/runtime/ctrl.go` | 命令、解释器和会话如何分流？ |
| 6 | `kubernetes/` | CRD、Controller 和预热池如何协作？ |
| 7 | `components/ingress/`、`components/egress/` | 入站连接、外联策略和凭证在哪个边界处理？ |
| 8 | `benchmark/`、`oseps/` | 性能测量边界是什么？哪些内容只是设计或演进方向？ |

表中第 4 行的 `services/` 路径以 `server/opensandbox_server/` 为前缀；其他条目以仓库根目录为起点。[2][src-02] [21][src-21] [22][src-22] [24][src-24] [25][src-25]

### 14.2 第一条推荐阅读链：创建一个沙箱

```text
API 请求模型
  → Lifecycle API handler
  → SandboxService
  → CompositeSandboxService 或 DockerSandboxService
  → 对应后端
  → 容器 / Pod / microVM
```

重点关注后端如何选择、状态由谁维护、何时返回，以及如何处理失败和清理。

### 14.3 第二条推荐阅读链：执行一条命令

```text
SDK 命令调用
  → Endpoint
  → execd HTTP 接口
  → Controller.Execute()
  → 命令执行分支
  → 子进程
  → stdout / stderr / exit
  → SSE 或日志查询
```

重点关注命令超时、前后台语义、日志流和进程回收。[3][src-03] [22][src-22] [23][src-23]

### 14.4 第三条推荐阅读链：理解恢复语义

```text
pause / snapshot API
  → 所属后端
  → 实际捕获的状态
  → 释放哪些资源
  → 恢复到哪个位置
  → 是否冷启动
  → 是否重新解析 Endpoint
```

这条链可以直接揭示不同后端之间不能被统一 API 隐藏的差异。[17][src-17] [18][src-18]

### 14.5 “存在组件”不等于“已经端到端接入”

`components/execd/README.md` 明确提醒：镜像中虽然包含 `execd-ebpf` 变体，但 Server 侧自动选择与分发链路尚未完整接通。

因此，不能把它当成默认可用的生产审计能力。阅读源码时，需要追踪配置入口、制品分发、启动选择和运行验证，而不能只看某个二进制或目录是否存在。[26][src-26]

同样的原则适用于尚处脚手架阶段的 E2B 兼容组件。[27][src-27]

---

<a id="pitfalls"></a>

## 15. 容易产生误解的地方

| 常见理解 | 更准确的理解 | 依据 |
| --- | --- | --- |
| OpenSandbox 是一种新的 Hypervisor | 它是组织生命周期、执行和安全能力的平台，底层可接入不同运行时 | [1][src-01] |
| 所有操作都要经过 Lifecycle Server | 生命周期走控制面，大量执行流量走独立数据面 | [4][src-04] [5][src-05] |
| 任意镜像都会自动拥有浏览器和代码解释器 | 镜像仍需具备对应软件与依赖 | [2][src-02] [3][src-03] |
| `commands.run()` 等于远程调用 `docker exec` | 统一路径是通过沙箱内 `execd` 启动和管理进程 | [3][src-03] [22][src-22] |
| 使用同一个 Sandbox 就一定保留解释器变量 | 需要复用正确的代码上下文 | [22][src-22] |
| 多运行时意味着每次请求都能任意切换底层配置 | 一部分选择属于部署级配置，预热资源也有模板限制 | [7][src-07] [9][src-09] |
| 所有 snapshotId 都走容器后端 | 分派还会检查解析后的快照后端归属 | [21][src-21] |
| pause 的效果在所有后端完全相同 | Docker 冻结、容器 rootfs 恢复和 microVM Full checkpoint 语义不同 | [17][src-17] |
| rootfs 快照自动包含所有挂载卷 | 卷数据具有自己的持久化语义 | [17][src-17] |
| 安全功能默认全部启用 | 需要确认默认值、内核支持及实际生效状态 | [14][src-14] |
| 安全功能可以任意叠加 | gVisor、Egress、Vault、Pool 和 Service Mesh 等存在组合限制 | [7][src-07] [16][src-16] |
| 使用 PostgreSQL 就自动获得控制面多副本 HA | 当前文档仍以 single-active 为基础设计 | [4][src-04] |
| API 返回速度就是完整冷启动速度 | 基准测试区分受理、就绪等不同指标 | [24][src-24] |
| 仓库有 e2b-shim 就能直接兼容 E2B SDK | 所依据版本仍处脚手架阶段 | [27][src-27] |
| 镜像带 execd-ebpf 就代表默认审计链路已接通 | Server 选择与分发链路仍有未完成部分 | [26][src-26] |

---

<a id="evaluation"></a>

## 16. 从架构推导出的评估方法

本章是对前文事实的工程化归纳，不是新增的官方功能承诺，也不是性能或安全审计结果。

### 16.1 先确定工作负载需要保留什么状态

| 任务需求               | 需要进一步确认的能力               |
| ---------------------- | ---------------------------------- |
| 只运行一次短命令       | 命令执行、日志和超时               |
| 多轮操作同一项目       | 文件系统与沙箱生命周期             |
| 多轮执行并保留变量     | Jupyter kernel / code context 复用 |
| 长时间运行服务         | 后台进程、应用端口、健康检查与续期 |
| 暂停后继续内存中的任务 | Full checkpoint 或等价内存恢复机制 |
| 保存文件后换规格冷启动 | Rootfs-only snapshot 的具体约束    |

### 16.2 再确定隔离边界

评估时应分别询问：宿主机与工作负载是否共享内核，内部进程限制是否实际生效，真实凭证由谁持有，以及网络策略在何处执行。

不能仅凭“运行在 Kubernetes 上”或“有 Sandbox 这个名称”判断隔离强度。

### 16.3 最后评估容量与运维路径

需要把创建路径、预热资源占用、实际就绪时间、暂停后的资源释放、状态恢复约束和控制面可用性放在一起看。

例如，预热池会改变等待路径，但也引入模板约束和提前占用资源的需求；Fast Sandbox 缩短每次创建的调度路径，但仍依赖节点运行环境、模板制品和缓存体系。

### 16.4 一个简化的评估顺序

```text
任务要做什么？
  → 需要什么工具链和镜像？
  → 需要保留哪些状态？
  → 需要什么隔离边界？
  → 选择适合的后端和模板方式
  → 检查网络与凭证功能的兼容组合
  → 验证实际就绪、恢复和资源回收行为
```

这比先追求某一个“毫秒级启动”指标，再反向适配整个系统，更容易形成完整的架构判断。

---

<a id="glossary"></a>

## 17. 术语速查

以下释义用于帮助理解本文，不替代各项目对协议和字段的正式定义。

| 术语 | 本文中的含义 |
| --- | --- |
| Control Plane / 控制面 | 管理环境创建、查询、续期、暂停、恢复和删除等操作的服务部分 |
| Data Plane / 数据面 | 承载命令、文件、终端和应用访问等实际工作流量的部分 |
| Lifecycle Server | OpenSandbox 的生命周期服务入口 |
| `SandboxService` | 不同运行后端共同实现的服务抽象 |
| `execd` | 沙箱内部的统一执行与文件操作服务 |
| Endpoint | 客户端访问某个沙箱执行服务或应用端口所需的地址与相关信息 |
| Ingress | 从外部进入沙箱执行服务或应用服务的访问路径 |
| Egress | 从沙箱访问外部网络的路径及其控制机制 |
| Credential Vault | 将真实凭证保存在可信侧，并按规则注入出站请求的机制 |
| CRD | Kubernetes 自定义资源定义，用于表达沙箱等声明式对象 |
| Controller | 观察声明式对象并推动实际资源状态与之协调的组件 |
| Pool | Kubernetes 容器路径中的预热资源管理对象 |
| Fastlet | Fast Sandbox 中承载预热容量并组织 microVM 分配的节点侧组件 |
| FastPath | Fast Sandbox 快速创建和分配路径中的服务接口 |
| microVM | 具有精简设备模型和独立 guest kernel 的轻量虚拟机环境 |
| guest kernel | 虚拟机内部的操作系统内核 |
| CoW | Copy-on-Write，写时复制 |
| rootfs | 根文件系统 |
| SSE | 服务端向客户端连续发送事件的流式通信机制 |
| PTY | 伪终端，用于交互式终端程序 |
| Code context | 解释器变量、对象和执行状态所属的上下文 |
| Full checkpoint | 保存磁盘、内存及 VM 执行状态的检查点 |
| Rootfs-only snapshot | 只保存磁盘和相关元数据、恢复时冷启动的快照 |
| single-active | 以单个活跃控制面实例承担相关协调职责的部署模型 |

术语对应的项目语义，分别见架构、执行服务、Operator、Fast Sandbox 和快照文档。[1][src-01] [3][src-03] [4][src-04] [9][src-09] [10][src-10] [18][src-18]

---

<a id="mental-model"></a>

## 18. 最终心智模型

把整个项目压缩成一句话：

> **Server 是环境管理员，运行时负责提供隔离空间，`execd` 是空间内部的操作接口，Ingress 负责让外部正确连接进去，Egress 与 Vault 负责限制环境如何连接出去。**[1][src-01]

这些组件通过统一协议连接，而不是绑定在一种容器或虚拟机实现上。

最值得学习的架构思想，是把三件事情拆开：

```text
环境怎么分配

任务怎么执行

权限怎么约束
```

最不能忽略的评估原则是：

> **统一 API 不代表统一底层语义。隔离强度、预热限制、暂停后的状态、网络兼容性，都取决于实际后端与配置。**[7][src-07] [17][src-17]

从使用角度看，它像一台通过 API 管理的 Agent 工作机；从系统角度看，它是一套把控制面、执行数据面、运行时和安全边界连接起来的沙箱平台。

---

<a id="references"></a>

## 19. 资料来源与源码索引

下表汇总本文引用的官方资料与源码入口。带提交号的源码链接固定到当时所依据的版本；官网文档和 `main` 分支链接可能随项目更新而变化。

| 编号 | 资料 | 主要用途 |
| --- | --- | --- |
| 1 | [OpenSandbox Architecture Overview][src-01] | 总体架构、组件边界与请求流 |
| 2 | [OpenSandbox GitHub 仓库][src-02] | 项目定位、能力清单、SDK 示例与目录 |
| 3 | [execd 架构文档][src-03] | 命令、文件、会话、PTY、进程监督与就绪 |
| 4 | [Lifecycle Server 架构文档][src-04] | 控制面、状态来源、存储与部署边界 |
| 5 | [Ingress 架构文档][src-05] | Endpoint 和数据面入站访问 |
| 6 | [Egress 架构文档][src-06] | DNS、网络策略和出站控制 |
| 7 | [Secure Container 指南][src-07] | 安全运行时选择与兼容性 |
| 8 | [Single-host Network 架构文档][src-08] | Docker 单机网络与端口复用 |
| 9 | [Kubernetes Operator 架构文档][src-09] | BatchSandbox、Pool、SandboxSnapshot |
| 10 | [Fast Sandbox 架构概览][src-10] | microVM 路径与 Fastlet |
| 11 | [Fast Sandbox Templates][src-11] | 模板构建与创建参数约束 |
| 12 | [Fast Sandbox Scheduling][src-12] | FastPath、容量选择与意图持久化 |
| 13 | [Fast Sandbox Storage][src-13] | 不可变制品、缓存、CoW 和分发 |
| 14 | [Privilege Reduction 指南][src-14] | 进程权限限制、默认配置与降级状态 |
| 15 | [Isolation Sessions 指南][src-15] | bubblewrap 与会话级隔离 |
| 16 | [Credential Vault 指南][src-16] | 凭证隔离、注入方式与组合限制 |
| 17 | [Pause / Resume 指南][src-17] | 不同后端的暂停恢复语义 |
| 18 | [Fast Sandbox Checkpoints][src-18] | Full checkpoint 与 Rootfs-only snapshot |
| 19 | [E2B Runtime Architecture][src-19] | 与 E2B 的同层平台对比 |
| 20 | [gVisor 官方文档][src-20] | 用户态应用内核与隔离层级 |
| 21 | [`composite_service.py`，固定提交][src-21] | 后端分派与快照归属判断 |
| 22 | [`ctrl.go`，固定提交][src-22] | 执行类型分派和会话状态映射 |
| 23 | [`command_argv.go`，固定提交][src-23] | argv 子进程执行路径 |
| 24 | [`benchmark/README.md`，固定提交][src-24] | 指标口径和基准场景 |
| 25 | [`docker_service.py`，固定提交][src-25] | Docker 后端源码入口 |
| 26 | [`components/execd/README.md`，固定提交][src-26] | `execd-ebpf` 接入状态说明 |
| 27 | [`components/e2b-shim/README.md`，固定提交][src-27] | E2B 兼容组件的脚手架状态 |
| 28 | [Daytona Architecture][src-28] | Runner、Proxy、daemon 与 Toolbox 对比 |
| 29 | [OpenShell Architecture][src-29] | 可信 Supervisor、策略与凭证边界 |
| 30 | [OpenSandbox 基准提交][src-30] | 本文沿用的源码版本基准 |

[src-01]: https://open-sandbox.ai/architecture/
[src-02]: https://github.com/opensandbox-group/OpenSandbox
[src-03]: https://open-sandbox.ai/architecture/data-plane/execd
[src-04]: https://open-sandbox.ai/architecture/control-plane/server
[src-05]: https://open-sandbox.ai/architecture/network/ingress
[src-06]: https://open-sandbox.ai/architecture/network/egress
[src-07]: https://open-sandbox.ai/guides/secure-container
[src-08]: https://open-sandbox.ai/architecture/network/single-host-network
[src-09]: https://open-sandbox.ai/architecture/control-plane/operator
[src-10]: https://open-sandbox.ai/architecture/fast-sandbox/
[src-11]: https://open-sandbox.ai/architecture/fast-sandbox/templates
[src-12]: https://open-sandbox.ai/architecture/fast-sandbox/scheduling
[src-13]: https://open-sandbox.ai/architecture/fast-sandbox/storage
[src-14]: https://open-sandbox.ai/guides/privilege-reduction
[src-15]: https://open-sandbox.ai/guides/isolation-sessions
[src-16]: https://open-sandbox.ai/guides/credential-vault
[src-17]: https://open-sandbox.ai/guides/pause-resume
[src-18]: https://open-sandbox.ai/architecture/fast-sandbox/checkpoints
[src-19]: https://github.com/e2b-dev/runtime/blob/main/docs/ARCHITECTURE.md
[src-20]: https://gvisor.dev/docs/
[src-21]: https://github.com/opensandbox-group/OpenSandbox/blob/cd1fbb21f03365f15d333021daa1b44a45345c1c/server/opensandbox_server/services/composite_service.py
[src-22]: https://github.com/opensandbox-group/OpenSandbox/blob/cd1fbb21f03365f15d333021daa1b44a45345c1c/components/execd/pkg/runtime/ctrl.go
[src-23]: https://github.com/opensandbox-group/OpenSandbox/blob/cd1fbb21f03365f15d333021daa1b44a45345c1c/components/execd/pkg/runtime/command_argv.go
[src-24]: https://github.com/opensandbox-group/OpenSandbox/blob/cd1fbb21f03365f15d333021daa1b44a45345c1c/benchmark/README.md
[src-25]: https://github.com/opensandbox-group/OpenSandbox/blob/cd1fbb21f03365f15d333021daa1b44a45345c1c/server/opensandbox_server/services/docker/docker_service.py
[src-26]: https://github.com/opensandbox-group/OpenSandbox/blob/cd1fbb21f03365f15d333021daa1b44a45345c1c/components/execd/README.md
[src-27]: https://github.com/opensandbox-group/OpenSandbox/blob/cd1fbb21f03365f15d333021daa1b44a45345c1c/components/e2b-shim/README.md
[src-28]: https://www.daytona.io/docs/en/architecture/
[src-29]: https://docs.nvidia.com/openshell/about/architecture
[src-30]: https://github.com/opensandbox-group/OpenSandbox/commit/cd1fbb21f03365f15d333021daa1b44a45345c1c
