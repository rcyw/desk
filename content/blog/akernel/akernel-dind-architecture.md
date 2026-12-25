---
title: AKernel DinD 如何支持镜像构建、Compose 编排和跨节点恢复？
description: 以一个由 Web 和 Redis 组成的项目为例，串起 AKernel 与 sandboxd 的六个 PR，看看沙箱如何共享只读镜像、独立保存可写数据，并在另一台机器上恢复运行中的服务。
kind: article
lang: zh-CN
publishedAt: '2026-12-25'
topics:
  - agent-infrastructure
projects:
  akernel:
    workType: architecture
    repositories: [akernel, sandboxd]
    components: [runtime, images, build, storage, lifecycle, sdk]
    related:
      - blog/akernel-dind-on-demand
      - blog/akernel-dind-remote-build
sources:
  - label: 'AKernel #246 · 原生 DinD 与独立 Docker 存储'
    url: https://github.com/inclusionAI/AKernel/pull/246
    revision: ad7ed0c2abdc5170a0ae89b9835694cb727b6f62
  - label: 'AKernel #249 · 通过 extra_config 配置 DinD'
    url: https://github.com/inclusionAI/AKernel/pull/249
    revision: 1f010513201fedea3f070c2f2ddb2f97435a123a
  - label: 'AKernel #231 · 远端构建与 Buildx 插件'
    url: https://github.com/inclusionAI/AKernel/pull/231
    revision: 251e80d04a094c8d5be09a6123c753cdec495eb9
  - label: 'sandboxd #169 · 移除托管运行时配置'
    url: https://github.com/inclusionAI/sandboxd/pull/169
    revision: 337c8d99cdff6a0f11a1798c5a9fad8d932a2b03
  - label: 'sandboxd #175 · 删除中断后的恢复与沙箱 ID 复用'
    url: https://github.com/inclusionAI/sandboxd/pull/175
    revision: ec66f08d9525fb644b3435a80657b24134ef3c6a
  - label: 'AKernel #250 · 原生 Docker Compose 与快照恢复'
    url: https://github.com/inclusionAI/AKernel/pull/250
    revision: 6879054db0bcea09e8fbbc7f2ea616fc04a01195
---

这几个 PR 放在一起看，实际上完成了 AKernel 在 **Docker in Docker（DinD）、Docker Compose、镜像构建、镜像分发以及快照恢复** 方面的一次架构调整。

我们以一个典型场景为例，循序渐进地理解整个架构。

假设一个 AI Coding Agent 需要在沙箱中完成以下任务：

- 拉取一个 GitHub 项目。
- 使用 Dockerfile 构建 Web 应用。
- 使用 Docker Compose 启动 Web 和 Redis。
- 执行集成测试。
- 保存整个开发环境，下次继续工作。

---

## 一、最基础的能力：在 Sandbox 里面运行 Docker

首先理解 DinD 的含义。

以前，用户创建一个 Sandbox，主要是在里面运行 Python、Shell、Node.js 等程序。

现在，用户还可以在 Sandbox 内运行一套完整的 Docker Engine。

```mermaid
flowchart TB
    User["AI Agent / 用户"]

    subgraph Node["AKernel Worker Node"]
        SD["sandboxd"]

        subgraph Sandbox["Sandbox · gVisor runsc"]
            CLI["Docker CLI"]
            Compose["Docker Compose"]
            Docker["Docker Engine"]

            subgraph Containers["内部容器"]
                Web["Web Container"]
                Redis["Redis Container"]
                DB["MySQL Container"]
            end

            CLI --> Docker
            Compose --> Docker
            Docker --> Web
            Docker --> Redis
            Docker --> DB
        end

        SD -->|创建和管理| Sandbox
    end

    User -->|AKernel SDK| SD

    style Sandbox fill:#e8f4ff,stroke:#3182ce,fill-opacity:0.14
    style Containers fill:#e6ffed,stroke:#38a169,fill-opacity:0.14
    style Docker fill:#bee3f8,stroke:#3182ce,color:#333
```

这里有两层容器概念。

| 层级                  | 管理者               | 用途                          |
| --------------------- | -------------------- | ----------------------------- |
| 外层 Sandbox          | sandboxd + runsc     | 为用户提供隔离的运行环境      |
| 内层 Docker Container | Sandbox 内的 dockerd | 运行 Web、Redis、MySQL 等应用 |

每个 Sandbox 都可以拥有独立的 Docker Engine、容器、镜像名称和可写数据。

用户可以直接执行熟悉的命令：

```bash
docker pull redis:7
docker build -t my-web .
docker compose up -d
docker ps
```

这就是 [AKernel #246](https://github.com/inclusionAI/AKernel/pull/246) 和 [#249](https://github.com/inclusionAI/AKernel/pull/249) 奠定的基础能力。

---

## 二、为什么要移除 managed_runtime

理解了 DinD，再看这次重构为什么需要移除原来的托管方案。

### 2.1 原来的托管架构

原来的设计中，平台负责管理 Docker 运行环境、构建服务、工具注入和部分 Compose 流程。

```mermaid
flowchart TB
    User["用户 / AI Agent"]
    SDK["AKernel SDK"]

    subgraph Platform["平台托管层"]
        Profile["Managed Runtime Profile"]
        Broker["Build Broker"]
        Inject["工具与启动配置注入"]
        Builder["托管构建服务"]
        Private["私有镜像管理 Socket"]
    end

    subgraph Node["Worker Node"]
        SD["sandboxd"]
        Manager["Image Manager"]

        subgraph Guest["Sandbox"]
            Docker["Docker Engine"]
            Apps["应用容器"]
        end
    end

    Registry["Registry"]

    User --> SDK
    SDK -->|managedRuntimeProfile| Profile
    SDK -->|提交构建任务| Broker
    Broker --> Builder
    Builder --> Registry
    Profile --> SD
    Profile --> Inject
    Inject --> Guest
    Broker --> Private
    Private --> Manager
    SD --> Guest
    Manager --> Registry
    Manager --> Docker
    Docker --> Apps

    style Platform fill:#fff5f5,stroke:#e53e3e,fill-opacity:0.14
    style Guest fill:#ebf8ff,stroke:#3182ce,fill-opacity:0.14
```

这种架构下，平台需要额外维护：

- Managed Runtime Profile 配置。
- 托管构建服务及 Broker。
- 构建任务提交协议。
- Docker 工具和配置注入。
- 私有镜像管理接口。
- 自定义 Compose 构建流程。
- 构建凭据与运行时凭据管理。

随着 Docker、Compose、BuildKit 的功能不断演进，平台需要持续适配这些变化。

### 2.2 本次重构后的架构

[sandboxd #169](https://github.com/inclusionAI/sandboxd/pull/169) 和 [AKernel #250](https://github.com/inclusionAI/AKernel/pull/250) 将职责重新划分。

```mermaid
flowchart TB
    User["用户 / AI Agent"]
    SDK["AKernel SDK"]
    ADX["ADX 调度与生命周期管理"]

    subgraph Node["Worker Node"]
        SD["sandboxd"]
        Image["Image Manager"]

        subgraph Guest["用户选择的 Sandbox"]
            CLI["Docker CLI"]
            Compose["官方 Docker Compose"]
            Buildx["可选 Buildx 插件"]
            Docker["Docker Engine"]
            Container["应用容器"]

            CLI --> Docker
            Compose --> Docker
            Docker --> Container
        end

        SD -->|创建和恢复| Guest
        SD --> Image
        Docker -->|按需访问镜像| SD
    end

    Registry["OCI / Nydus Registry"]
    BuildKit["可选远程 BuildKit"]

    User --> SDK
    SDK --> ADX
    ADX --> SD
    Buildx --> BuildKit
    BuildKit -->|发布镜像| Registry
    Image -->|消费镜像| Registry

    style Guest fill:#e6ffed,stroke:#38a169,fill-opacity:0.14
    style SD fill:#bee3f8,stroke:#3182ce,color:#333
    style BuildKit fill:#faf5ff,stroke:#805ad5,color:#333
    style Registry fill:#fffaf0,stroke:#dd6b20,color:#333
```

新的职责划分非常清晰。

| 组件           | 核心职责                                      |
| -------------- | --------------------------------------------- |
| AKernel SDK    | 创建 Sandbox，提供 Docker 和 Compose 操作接口 |
| ADX            | 调度、资源分配、生命周期管理                  |
| sandboxd       | 沙箱运行、镜像访问、挂载、快照与资源回收      |
| Docker Engine  | 管理用户内部容器                              |
| Docker Compose | 解析 Compose 项目及编排服务                   |
| BuildKit       | 构建镜像                                      |
| Registry       | 存储和分发镜像                                |

**平台负责提供运行基础设施，Docker 生态负责应用构建和编排。**

---

## 三、用户如何创建一个支持 Docker 的 Sandbox

对应 [AKernel #246](https://github.com/inclusionAI/AKernel/pull/246)、[#249](https://github.com/inclusionAI/AKernel/pull/249) 和 [#250](https://github.com/inclusionAI/AKernel/pull/250)。

用户侧代码可以简化为：

```python
from akernel_sdk import Sandbox, DockerRuntime

extra = {
    "dind": True,
    "dockerStorageMB": 8192,
}

sandbox = Sandbox.create(
    image="registry.example.com/team/docker-env:v1",
    runtime="runsc",
    storage_mb=4096,
    extra_config=extra,
)

DockerRuntime().start(sandbox)
```

这里用户选择外层镜像，并申请两部分存储空间。

- Sandbox 根文件系统 4 GiB。
- Docker 独立存储空间 8 GiB。

### 3.1 创建流程

```mermaid
sequenceDiagram
    autonumber

    participant U as 用户
    participant SDK as AKernel SDK
    participant ADX as ADX
    participant SD as sandboxd
    participant G as runsc Sandbox

    U->>SDK: 创建 Sandbox，启用 DinD
    SDK->>SDK: 计算 4 GiB + 8 GiB
    SDK->>ADX: 提交 12 GiB 存储需求
    ADX->>ADX: 选择合适的 Worker
    ADX->>SD: Start Sandbox

    SD->>SD: 校验租户与 DinD 配置
    SD->>SD: 准备外层 rootfs
    SD->>SD: 分配独立 Docker 存储
    SD->>SD: 创建只读镜像集合
    SD->>G: 启动 runsc Sandbox

    G-->>SD: Sandbox Ready
    SD-->>ADX: 创建成功
    ADX-->>SDK: 返回 Sandbox
    SDK-->>U: 返回 Sandbox 对象

    U->>SDK: DockerRuntime.start
    SDK->>G: 执行 start-docker
    G->>G: 启动 Snapshotter
    G->>G: 启动 containerd
    G->>G: 启动 dockerd
    G-->>U: Docker Ready
```

这里一个重要的设计是，**创建 Sandbox 和启动 Docker 是两个独立的操作。**

用户可以选择自己的外层镜像，决定何时启动 Docker。

### 3.2 存储架构

```mermaid
flowchart TB
    Total["ADX 调度资源<br/>总计 12 GiB"]

    subgraph Guest["Sandbox"]
        Root["根文件系统<br/>4 GiB"]
        DockerDisk["Docker 独立存储<br/>8 GiB"]
        ROFS["只读镜像集合<br/>/opt/akernel-images"]

        Code["源代码与开发工具"]
        Writable["容器可写层与构建数据"]
        Lower["只读镜像根文件系统"]

        Root --> Code
        DockerDisk --> Writable
        ROFS --> Lower
    end

    Cache["节点镜像缓存"]

    Total --> Root
    Total --> DockerDisk
    Cache -->|只读挂载| ROFS

    style Root fill:#ebf8ff,stroke:#3182ce,color:#333
    style DockerDisk fill:#e6ffed,stroke:#38a169,color:#333
    style ROFS fill:#fffaf0,stroke:#dd6b20,color:#333
```

| 存储区域        | 用途                             | 特点               |
| --------------- | -------------------------------- | ------------------ |
| Sandbox RootFS  | 代码、依赖、开发工具             | 独立额度           |
| Docker 可写存储 | 内部容器可写层、构建数据         | 独立额度           |
| 镜像只读层      | Ubuntu、Redis、Python 等镜像内容 | 节点侧缓存，可共享 |

这样能够避免 Docker 构建产生的大量临时数据直接耗尽 Sandbox 根文件系统的配额。

---

## 四、最核心的能力：Docker 镜像如何高效拉取

这是整个架构里最值得关注的部分。

如果每个 Sandbox 都独立下载、解压和保存相同的 Docker 镜像，节点会消耗大量网络带宽与磁盘空间。

AKernel 利用自定义 Snapshotter 和 sandboxd 的镜像管理能力，复用节点侧的只读镜像。

### 4.1 多个 Sandbox 共享镜像

假设三个用户都需要运行 `redis:7`。

```mermaid
flowchart TB
    Registry["Registry<br/>redis:7"]

    subgraph Node["Worker Node"]
        Manager["sandboxd Image Manager"]

        Cache["节点共享只读镜像<br/>Redis ROFS"]

        subgraph A["Sandbox A"]
            A1["Redis 只读层"]
            A2["A 私有可写层"]
            A3["Redis Container A"]

            A1 --> A3
            A2 --> A3
        end

        subgraph B["Sandbox B"]
            B1["Redis 只读层"]
            B2["B 私有可写层"]
            B3["Redis Container B"]

            B1 --> B3
            B2 --> B3
        end

        subgraph C["Sandbox C"]
            C1["Redis 只读层"]
            C2["C 私有可写层"]
            C3["Redis Container C"]

            C1 --> C3
            C2 --> C3
        end

        Manager --> Cache
        Cache -->|RO| A1
        Cache -->|RO| B1
        Cache -->|RO| C1
    end

    Registry --> Manager

    style Cache fill:#fefcbf,stroke:#d69e2e,color:#333
    style A2 fill:#bee3f8,stroke:#3182ce,color:#333
    style B2 fill:#c6f6d5,stroke:#38a169,color:#333
    style C2 fill:#e9d8fd,stroke:#805ad5,color:#333
```

三个 Sandbox 可以共享相同的不可变镜像内容，同时拥有各自独立的可写层。

每个 Sandbox 的 Docker 镜像名称、容器状态和写入操作仍然独立管理。

### 4.2 一次 docker pull 的内部调用流程

当用户执行：

```bash
docker pull redis:7
docker run -d redis:7
```

内部会发生以下调用。

```mermaid
sequenceDiagram
    autonumber

    participant User as 用户
    participant Docker as dockerd / containerd
    participant Bridge as AKernel Snapshotter
    participant SD as sandboxd
    participant IM as Image Manager
    participant Registry as Registry

    User->>Docker: docker pull redis:7

    Docker->>SD: 请求镜像 Manifest 和 Config
    SD->>Registry: 使用节点凭据解析镜像
    Registry-->>SD: 返回镜像元数据
    SD-->>Docker: 返回 Manifest 和 Config

    Docker->>Bridge: Snapshot Prepare
    Bridge->>SD: POST /snapshot/prepare

    SD->>IM: 准备只读镜像根

    alt 节点已有缓存
        IM->>IM: 复用已有镜像
    else 节点没有缓存
        IM->>Registry: 获取 OCI 或 Nydus 镜像
        IM->>IM: 准备只读文件系统
    end

    IM-->>SD: 镜像已就绪
    SD-->>Bridge: 只读镜像挂载已就绪

    Bridge->>Bridge: 关联镜像只读层
    Bridge-->>Docker: Snapshot Ready

    User->>Docker: docker run redis:7
    Docker->>Docker: 创建私有可写层并启动容器
```

#### 关键组件：AKernel Image Bridge

它是一个运行在 Sandbox 内部的 containerd Snapshotter。

```mermaid
flowchart TB
    subgraph Guest["Sandbox"]
        Docker["dockerd"]
        Containerd["containerd"]
        Bridge["akernel-image-bridge<br/>自定义 Snapshotter"]

        subgraph FS["容器文件系统"]
            Upper["Upper<br/>私有可写层"]
            Lower["Lower<br/>共享只读镜像"]
            Overlay["Overlay 文件系统"]
        end

        Docker --> Containerd
        Containerd --> Bridge
        Bridge --> Upper
        Bridge --> Lower
        Upper --> Overlay
        Lower --> Overlay
    end

    subgraph Host["Worker 节点"]
        API["sandboxd 镜像访问服务<br/>15272"]
        IM["Image Manager"]
        OCI["OCI Backend"]
        Nydus["Nydus Backend"]

        API --> IM
        IM --> OCI
        IM --> Nydus
    end

    Bridge -->|准备镜像| API
    IM -->|只读挂载| Lower

    style Bridge fill:#fefcbf,stroke:#d69e2e,color:#333
    style Lower fill:#c6f6d5,stroke:#38a169,color:#333
    style Upper fill:#bee3f8,stroke:#3182ce,color:#333
```

这套设计带来了几个重要收益：

- 相同镜像可以复用节点缓存。
- Sandbox 内减少重复下载和解压镜像层。
- 支持 OCI 和 Nydus 镜像。
- 镜像拉取凭据保留在节点。
- 用户继续使用标准 Docker CLI 和 Docker Socket。

相关实现见 [Image Bridge 架构说明](https://github.com/inclusionAI/AKernel/blob/8590ea73d221ac60af890c80877655e3b9743abc/builder/image-bridge/README.md#on-demand-docker-pulls)。

---

## 五、Docker Compose 如何运行一个完整项目

对应 [AKernel #250](https://github.com/inclusionAI/AKernel/pull/250)。

现在假设 AI Agent 克隆了一个项目，其中包含：

```yaml
services:
  web:
    build: .
    ports:
      - '8080:8080'

  redis:
    image: redis:7
```

这里有两个服务：

- Web 需要通过 Dockerfile 构建。
- Redis 直接从 Registry 拉取。

### 5.1 Compose 执行架构

```mermaid
flowchart TB
    Agent["AI Coding Agent"]
    Project["项目目录<br/>Dockerfile + compose.yaml"]
    SDK["AKernel ComposeProject"]

    subgraph Sandbox["Sandbox"]
        Files["项目文件"]
        Compose["官方 Docker Compose"]
        Docker["Docker Engine"]

        Build["docker compose build"]
        Pull["docker compose pull"]

        WebImage["Web 本地镜像"]
        RedisImage["Redis 镜像"]

        subgraph Network["Compose Network"]
            Web["Web Service<br/>8080"]
            Redis["Redis Service<br/>6379"]

            Web -->|redis:6379| Redis
        end

        Files --> Compose
        Compose --> Build
        Compose --> Pull

        Build --> WebImage
        Pull --> RedisImage

        Compose -->|docker compose up| Docker
        Docker --> Web
        Docker --> Redis
        WebImage --> Web
        RedisImage --> Redis
    end

    SD["sandboxd 镜像服务"]
    Registry["Registry"]

    Agent --> SDK
    Project --> SDK
    SDK -->|上传项目| Files
    SDK -->|执行命令| Compose
    Pull --> SD
    SD --> Registry

    style Compose fill:#bee3f8,stroke:#3182ce,color:#333
    style Network fill:#e6ffed,stroke:#38a169,fill-opacity:0.14
```

Compose 文件的解析工作交给 Sandbox 内的官方 Docker Compose 完成。

包括：

- `services`
- `build`
- `profiles`
- `include`
- `depends_on`
- `networks`
- `volumes`

SDK 负责项目上传、调用、状态记录和恢复后的重新连接。

### 5.2 用户侧的使用方式

```python
project = ComposeProject.prepare(...)

project.start_runtime(sandbox)

project.build()
project.pull()
project.up()
```

也可以明确控制启动策略：

```python
project.up(
    build=False,
    pull="never",
)
```

对应：

```bash
docker compose up --no-build --pull never
```

这样 AI Agent 就可以自行决定什么时候构建、什么时候拉取、什么时候启动服务。

---

## 六、Docker 镜像如何构建：本地构建与远程构建

对应 [AKernel #231](https://github.com/inclusionAI/AKernel/pull/231)。

目前提供两种构建方式。

### 6.1 本地构建

适合临时开发、快速验证和普通的 AI Coding 场景。

```mermaid
flowchart LR
    subgraph Sandbox["Sandbox"]
        Source["源代码"]
        Dockerfile["Dockerfile"]
        Builder["本地 Docker Builder"]
        Image["本地镜像"]
        App["应用容器"]

        Source --> Builder
        Dockerfile --> Builder
        Builder --> Image
        Image --> App
    end

    style Builder fill:#bee3f8,stroke:#3182ce,color:#333
    style Image fill:#c6f6d5,stroke:#38a169,color:#333
```

用户直接执行：

```bash
docker build -t my-app:v1 .
docker run my-app:v1
```

这种方式最直接，构建所需的 CPU、内存和可写存储由当前 Sandbox 承担。

### 6.2 远程 BuildKit 构建

对于大型项目、大规模并行构建、镜像发布和跨 Sandbox 复用，可以安装可选的 Buildx 插件。

```mermaid
flowchart TB
    subgraph Sandbox["Sandbox"]
        Source["项目源代码"]
        CLI["docker build<br/>docker compose build"]
        Plugin["AKernel Buildx 插件"]
        Buildx["官方 Buildx"]
        Docker["Docker Engine"]
        App["应用容器"]

        Source --> CLI
        CLI --> Plugin
        Plugin --> Buildx
        Docker --> App
    end

    subgraph Build["独立构建基础设施"]
        BuildKit["Remote BuildKit"]
        Cache["构建缓存"]

        BuildKit --> Cache
    end

    Registry["私有 Registry<br/>Nydus 镜像"]

    subgraph Worker["Worker Node"]
        SD["sandboxd"]
        IM["Image Manager"]

        SD --> IM
    end

    Buildx -->|提交构建上下文| BuildKit
    BuildKit -->|发布镜像| Registry
    BuildKit -->|返回镜像 Digest| Buildx
    Plugin -->|按 Digest 拉取| Docker
    Docker --> SD
    IM --> Registry
    IM -->|只读镜像挂载| Docker

    style Plugin fill:#e9d8fd,stroke:#805ad5,color:#333
    style Build fill:#faf5ff,stroke:#805ad5,fill-opacity:0.14
    style Registry fill:#fffaf0,stroke:#dd6b20,color:#333
```

一次远程构建分为五步。

1. 用户执行 `docker build`。
2. Buildx 插件调用官方 Buildx，将构建任务提交给远程 BuildKit。
3. BuildKit 构建并发布 Nydus 镜像到 Registry。
4. 插件获取不可变的镜像 Digest。
5. 通过原生 Docker Pull 路径将镜像接入当前 Sandbox。

| 维度            | 本地构建             | 远程构建                          |
| --------------- | -------------------- | --------------------------------- |
| 构建位置        | Sandbox 内           | 独立 BuildKit 集群                |
| CPU、内存消耗   | 当前 Sandbox         | 远程构建节点为主                  |
| 构建缓存        | 本地                 | 可集中管理                        |
| 镜像发布        | 用户自行决定         | 插件构建流程自动发布              |
| 跨 Sandbox 复用 | 需要额外发布         | 通过 Registry 复用                |
| 额外依赖        | 标准 Docker 构建环境 | 可选插件、Python 3、远程 BuildKit |
| 适用场景        | 开发、调试、小型项目 | 大型构建、集中发布、规模化复用    |

这里很重要的一点是，**Buildx 属于可选的扩展能力，不需要 sandboxd 参与构建任务管理。**

---

## 七、如何保存和恢复整个 Docker 开发环境

这是 AKernel 对 AI Agent 场景非常有价值的一项能力。

假设 AI Agent 已经花了十分钟完成：

- Git Clone。
- 安装项目依赖。
- Docker Build。
- 启动 Web 和 Redis。
- 初始化测试数据。
- 启动调试程序。

可以通过 Sandbox Snapshot 保存当前运行环境，下次直接恢复。

### 7.1 快照保存了什么

```mermaid
flowchart TB
    subgraph Sandbox["正在运行的 Sandbox"]
        Process["运行中的进程与内存"]
        RootFS["Sandbox 根文件系统"]
        DockerDisk["Docker 可写数据"]
        Images["只读镜像引用"]
    end

    subgraph Snapshot["Sandbox Checkpoint"]
        State["runsc 运行时状态"]
        RootData["RootFS Filestore"]
        DockerData["Docker Filestore"]
        Metadata["extra_images.json<br/>镜像 Digest 与挂载信息"]
    end

    Registry["Registry<br/>不可变镜像内容"]

    Process --> State
    RootFS --> RootData
    DockerDisk --> DockerData
    Images --> Metadata
    Metadata -.->|记录引用| Registry

    style Sandbox fill:#ebf8ff,stroke:#3182ce,fill-opacity:0.14
    style Snapshot fill:#e6ffed,stroke:#38a169,fill-opacity:0.14
    style Registry fill:#fffaf0,stroke:#dd6b20,color:#333
```

快照中包含：

| 数据                      | 保存方式                           |
| ------------------------- | ---------------------------------- |
| Docker Engine 运行状态    | runsc Checkpoint                   |
| 内部容器进程状态          | runsc Checkpoint                   |
| Sandbox 可写文件          | RootFS Filestore                   |
| Docker 私有可写层         | Docker Filestore                   |
| 外部只读镜像              | `extra_images.json` 记录不可变引用 |
| Compose 项目描述与命令 ID | 调用方保存并在恢复后使用           |

共享只读镜像可以通过 Digest 重新获取，因此 Registry 中的对应镜像需要在快照有效期内保持可用。

### 7.2 跨节点恢复

```mermaid
sequenceDiagram
    autonumber

    participant Agent as AI Agent
    participant A as Sandbox A
    participant Store as Snapshot Storage
    participant SD as 新节点 sandboxd
    participant Registry as Registry
    participant B as 恢复后的 Sandbox B

    Agent->>A: 创建快照
    A->>Store: 保存进程状态和可写数据
    A->>Store: 保存 extra_images.json

    Agent->>A: 删除源实例并确认完成

    Agent->>SD: Sandbox.from_snapshot
    SD->>Store: 读取完整快照
    SD->>SD: 校验租户和存储布局
    SD->>SD: 创建新的镜像集合
    SD->>Registry: 按 Digest 获取镜像
    Registry-->>SD: 返回指定版本镜像
    SD->>SD: 恢复只读镜像挂载
    SD->>B: 恢复 runsc 和可写数据
    B-->>Agent: Sandbox Ready

    Agent->>B: ComposeProject.attach
    Agent->>B: 重新连接原有命令
```

恢复后的 Sandbox 可以继续使用：

- 已运行的 Docker Engine。
- 原来的 Docker 容器。
- 原来的 Compose 服务。
- 原来的文件和进程状态。

外部网络连接可能需要重新建立。

### 7.3 SDK 使用方式

```python
# 保存运行环境
snapshot = sandbox.create_snapshot()

project_state = project.descriptor
command_id = process.command_id

# 对独占型工作负载，确认源实例已删除
sandbox.kill(
    delete_remote=True,
    require_confirmation=True,
)

# 恢复运行环境
restored = Sandbox.from_snapshot(
    snapshot,
    extra_config=extra,
)

# 重新连接 Compose 项目和原有进程
project = ComposeProject.attach(
    restored,
    project_state,
)

process = restored.commands.connect(command_id)
```

**恢复后无需再次启动 Docker，也无需重新执行 Compose Up。**

这对于持续数小时甚至数天的 AI Agent 开发任务很有价值。

---

## 八、为什么还需要 sandboxd #175

前面解决了功能问题，[sandboxd #175](https://github.com/inclusionAI/sandboxd/pull/175) 主要解决资源生命周期和异常恢复问题。

### 8.1 一个 Sandbox 实际持有哪些资源

```mermaid
flowchart TB
    Sandbox["Sandbox A"]

    Runtime["runsc Runtime"]
    Cgroup["Cgroup<br/>CPU 与内存控制"]
    TAP["TAP<br/>虚拟网络设备"]
    Root["RootFS 与可写存储"]
    Collection["DinD 镜像集合"]
    Owner["镜像所有权记录"]

    Image1["Redis 镜像"]
    Image2["Web 镜像"]

    Sandbox --> Runtime
    Sandbox --> Cgroup
    Sandbox --> TAP
    Sandbox --> Root
    Sandbox --> Collection
    Sandbox --> Owner

    Owner --> Collection
    Collection --> Image1
    Collection --> Image2

    style Sandbox fill:#bee3f8,stroke:#3182ce,color:#333
    style Cgroup fill:#fefcbf,stroke:#d69e2e,color:#333
    style TAP fill:#fefcbf,stroke:#d69e2e,color:#333
    style Collection fill:#c6f6d5,stroke:#38a169,color:#333
```

删除 Sandbox 时，上述资源都需要正确释放。

但生产环境中，删除过程可能因为以下原因中断：

- sandboxd 进程异常退出。
- 节点服务重启。
- 文件系统操作失败。
- 资源归还过程中出现错误。
- 删除请求被重复执行。

### 8.2 之前存在的问题

```mermaid
flowchart TB
    A["删除 Sandbox A"]
    Release["释放部分资源"]
    Crash["sandboxd 异常退出"]
    Restart["sandboxd 重启"]
    Unknown["无法准确判断删除进度"]

    Leak["资源泄漏<br/>TAP 或 Cgroup 一直占用"]
    Wrong["错误回收<br/>释放 Sandbox B 的资源"]
    Block["恢复失败<br/>sandboxd 无法正常启动"]

    A --> Release
    Release --> Crash
    Crash --> Restart
    Restart --> Unknown

    Unknown --> Leak
    Unknown --> Wrong
    Unknown --> Block

    style Crash fill:#fed7d7,stroke:#e53e3e,color:#333
    style Unknown fill:#fed7d7,stroke:#e53e3e,color:#333
    style Leak fill:#fff5f5,stroke:#e53e3e,color:#333
    style Wrong fill:#fff5f5,stroke:#e53e3e,color:#333
    style Block fill:#fff5f5,stroke:#e53e3e,color:#333
```

其中最严重的问题是，Sandbox A 的删除重试可能影响已经复用资源的 Sandbox B。

### 8.3 修复后的删除与恢复机制

```mermaid
flowchart TB
    Delete["删除 Sandbox A"]
    Stop["停止 Runtime<br/>清理文件系统与 ACL"]
    Prepare["准备归还 Cgroup<br/>暂时保持独占"]
    Pin["持久化删除标记"]
    Return["归还 TAP 和 Cgroup"]
    Remove["清理所有权与元数据"]
    Done["删除完成"]

    Crash["sandboxd 异常退出"]
    Recover["重启恢复"]
    Check{"是否已有删除标记"}

    Retain["依据现有 Bundle<br/>恢复资源归属"]
    Verify["核实实例身份与资源归属"]
    Finish["完成剩余清理<br/>保护已复用的资源"]

    Delete --> Stop
    Stop --> Prepare
    Prepare --> Pin
    Pin --> Return
    Return --> Remove
    Remove --> Done

    Prepare -.-> Crash
    Pin -.-> Crash
    Return -.-> Crash
    Remove -.-> Crash

    Crash --> Recover
    Recover --> Check
    Check -->|否| Retain
    Check -->|是| Verify
    Verify --> Finish
    Finish --> Done

    style Pin fill:#fefcbf,stroke:#d69e2e,color:#333
    style Crash fill:#fed7d7,stroke:#e53e3e,color:#333
    style Verify fill:#bee3f8,stroke:#3182ce,color:#333
    style Done fill:#c6f6d5,stroke:#38a169,color:#333
```

#175 主要建立了四项保障：

1. **删除进度可恢复**，通过持久化删除标记记录清理阶段。
2. **资源归还可重试**，已经成功归还的资源不会被重复操作。
3. **资源复用有明确归属**，避免旧实例误回收新实例的资源。
4. **Sandbox ID 可以安全复用**，普通 Sandbox 复用旧 ID 时不会错误阻塞 DinD 镜像回收。

此外，按照我们最后的 Review 决策，当前明确禁止同时申请 GPU 和 DinD，后续有实际业务需求时再完善该组合的异常恢复能力。

---

## 九、最终完整架构

把上述能力组合起来，就是本轮 PR 合入后形成的整体架构。

```mermaid
flowchart TB
    Agent["AI Agent / Developer"]

    subgraph Client["客户端"]
        SDK["AKernel Python SDK"]
        Runtime["DockerRuntime"]
        Project["ComposeProject"]
        SnapshotAPI["Snapshot API"]

        SDK --> Runtime
        SDK --> Project
        SDK --> SnapshotAPI
    end

    subgraph Control["控制面"]
        ADX["ADX<br/>调度与生命周期管理"]
    end

    subgraph Worker["AKernel Worker Node"]
        SD["sandboxd"]

        subgraph Resource["节点资源管理"]
            CG["Cgroup Manager"]
            Net["Network Manager"]
            FS["Filesystem Manager"]
            IM["Image Manager"]
            Lease["镜像租约与恢复管理"]
        end

        subgraph Guest["Sandbox · runsc"]
            Compose["Docker Compose"]
            CLI["Docker CLI"]
            BX["可选 Buildx 插件"]
            Docker["dockerd"]
            CTD["containerd"]
            Bridge["AKernel Snapshotter"]

            subgraph Apps["用户应用"]
                Web["Web"]
                Redis["Redis"]
                DB["Database"]
            end

            Upper["私有 Docker 可写存储"]
            ROFS["共享镜像只读挂载"]

            Compose --> Docker
            CLI --> Docker
            Compose --> BX
            CLI --> BX
            Docker --> CTD
            CTD --> Bridge
            Bridge --> Upper
            Bridge --> ROFS
            Docker --> Web
            Docker --> Redis
            Docker --> DB
        end

        SD --> CG
        SD --> Net
        SD --> FS
        SD --> IM
        SD --> Lease
        SD -->|创建与恢复| Guest
        Bridge -->|按需准备镜像| SD
        IM -->|只读镜像| ROFS
    end

    subgraph External["外部基础设施"]
        Registry["OCI / Nydus Registry"]
        Builder["Remote BuildKit"]
        Storage["Checkpoint Storage"]

        Builder -->|发布镜像| Registry
    end

    Agent --> SDK
    SDK --> ADX
    ADX --> SD

    Runtime -->|启动 Docker| Docker
    Project -->|执行 Compose| Compose
    BX -->|远程构建| Builder
    IM -->|拉取镜像| Registry
    SD <-->|保存与恢复| Storage

    style Client fill:#ebf8ff,stroke:#3182ce,fill-opacity:0.14
    style Control fill:#faf5ff,stroke:#805ad5,fill-opacity:0.14
    style Guest fill:#f0fff4,stroke:#38a169,fill-opacity:0.14
    style Resource fill:#fffaf0,stroke:#dd6b20,fill-opacity:0.14
    style External fill:#f7fafc,stroke:#718096,fill-opacity:0.14
    style SD fill:#bee3f8,stroke:#3182ce,color:#333
    style Bridge fill:#fefcbf,stroke:#d69e2e,color:#333
```

---

## 十、每个 PR 在整体架构中的定位

| PR | 核心能力 | 架构价值 |
| --- | --- | --- |
| [AKernel #246](https://github.com/inclusionAI/AKernel/pull/246) | 原生 DinD、独立 Docker 存储、节点工具 | 建立 Docker 运行基础 |
| [AKernel #249](https://github.com/inclusionAI/AKernel/pull/249) | 统一 `extra_config` | 统一资源配置入口 |
| [AKernel #231](https://github.com/inclusionAI/AKernel/pull/231) | 独立 Buildx 插件 | 构建计算与运行计算解耦 |
| [sandboxd #169](https://github.com/inclusionAI/sandboxd/pull/169) | 移除 managed_runtime | 简化节点职责 |
| [sandboxd #175](https://github.com/inclusionAI/sandboxd/pull/175) | 删除恢复、资源租约、ID 复用 | 提升运行可靠性 |
| [AKernel #250](https://github.com/inclusionAI/AKernel/pull/250) | 移除托管构建，统一原生 Compose | 收敛产品和 SDK 架构 |

上述六个 PR 均已合入。

---

## 十一、从长期产品架构来看

我认为这次重构最重要的价值，可以归纳为以下五个方面。

| 设计方向 | 最终效果                                           |
| -------- | -------------------------------------------------- |
| 标准化   | 用户使用熟悉的 Docker、Compose、Buildx             |
| 解耦     | 构建、镜像分发、沙箱运行可以独立演进               |
| 高效     | 节点共享镜像缓存，减少重复下载与解压               |
| 可恢复   | 保存 Docker 环境、运行中容器及开发状态             |
| 可扩展   | 后续可以独立建设 BuildKit 集群、镜像加速和预热能力 |

对于 AI Coding Agent，最终能够形成这样一个完整的工作闭环。

```mermaid
flowchart LR
    A["接收开发任务"]
    B["创建 Sandbox"]
    C["拉取代码"]
    D["构建镜像"]
    E["Compose 启动服务"]
    F["执行测试"]
    G{"任务完成？"}
    H["保存快照"]
    I["恢复开发环境"]
    J["提交代码与交付"]
    K["释放资源"]

    A --> B --> C --> D --> E --> F --> G
    G -->|暂停| H
    H --> I
    I --> F
    G -->|继续开发| D
    G -->|完成| J --> K

    style B fill:#bee3f8,stroke:#3182ce,color:#333
    style E fill:#c6f6d5,stroke:#38a169,color:#333
    style H fill:#e9d8fd,stroke:#805ad5,color:#333
    style I fill:#e9d8fd,stroke:#805ad5,color:#333
    style K fill:#c6f6d5,stroke:#38a169,color:#333
```

**AKernel 可以为 AI Agent 提供一个隔离、支持完整 Docker 生态、能够保存和恢复运行状态的开发环境。**

这使得 Agent 能够处理更接近真实软件工程的任务，包括多服务项目开发、数据库联调、Dockerfile 构建、端到端测试以及长周期开发任务。
