---
title: AKernel DinD 远端构建：用 BuildKit 构建，在 Sandbox 内运行
description: 从一次 docker build 出发，追踪 Buildx 插件如何提交远端构建、按摘要拉回 Nydus 镜像，并让后续构建复用本地标签。
kind: article
lang: zh-CN
publishedAt: '2026-12-23'
topics:
  - agent-infrastructure
projects:
  akernel:
    workType: engineering
    repositories: [akernel, sandboxd]
    components: [build, images]
sources:
  - label: AKernel Buildx 插件与远端构建
    url: https://github.com/inclusionAI/AKernel/blob/251e80d04a094c8d5be09a6123c753cdec495eb9/builder/dind/buildx/README.md
    revision: 251e80d04a094c8d5be09a6123c753cdec495eb9
---

[AKernel #231](https://github.com/inclusionAI/AKernel/pull/231) 让 Agent 在运行 Docker 的 Sandbox（Docker in Docker，简称 DinD）里执行 `docker build` 或 `docker compose build`，由远端 BuildKit 构建镜像，再通过已有的 DinD 按需拉取路径，把镜像注册到当前 Sandbox 的 Docker 中。构建成功后，Agent 可以直接用自己指定的标签运行容器。

**构建发生在远端，容器运行在当前 Sandbox，镜像的只读数据由 AKernel 节点提供。**

本文以 [#231 的合并版本 251e80d](https://github.com/inclusionAI/AKernel/tree/251e80d04a094c8d5be09a6123c753cdec495eb9/builder/dind/buildx) 为准。第一至三节介绍用户体验和架构，第四至六节跟踪一次构建及后续复用，第七至九节说明接入方法、能力边界和部署规划。关于按需拉取和预注册的区别，另见 [AKernel DinD 如何按需拉取镜像？](../akernel-dind-on-demand/)。

## 一、用户视角

假设 Agent 要在 Sandbox 中构建一个 Python 应用。项目目录中已有 `app.py`、`requirements.txt` 和下面的 `Dockerfile`。

```dockerfile
FROM python:3.12-slim

WORKDIR /app
COPY . .
RUN pip install -r requirements.txt

CMD ["python", "app.py"]
```

平台完成第七节的配置后，Agent 可以直接执行熟悉的 Docker 命令。

```bash
docker build -t my-app:v1 .
docker run -d -p 8080:8080 my-app:v1
```

对于已有 Compose 配置的多服务项目，可以让 Compose 生成 Bake 构建计划，再用刚构建的本地镜像启动服务。

```bash
COMPOSE_BAKE=true docker compose build
docker compose up -d --no-build --pull never
```

```mermaid
flowchart LR
    A["Agent<br/>docker build"] --> B["远端 BuildKit<br/>构建镜像"]
    B --> C["私有 Registry<br/>保存构建产物"]
    C --> D["Sandbox<br/>按需拉取并打标签"]
    D --> E["Agent<br/>docker run"]

    classDef guest fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef remote fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef store fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    class A,D,E guest
    class B remote
    class C store
```

插件自动协调构建、发布、拉取和打标签。Agent 无需手动执行 `docker push`，也无需从远端构建日志中查找镜像摘要。

## 二、与此前 DinD 工作的关系

此前的 DinD 能力已经允许 Sandbox 拉取并运行现有镜像。#231 补上了从源码构建新镜像的步骤，构建结果继续走同一条 `docker pull` 和 `docker run` 路径。

| PR | 完成的能力 | 所属层次 |
| --- | --- | --- |
| [sandboxd #150](https://github.com/inclusionAI/sandboxd/pull/150) | 节点按需准备镜像及只读文件系统 | 镜像基础设施 |
| [AKernel #230](https://github.com/inclusionAI/AKernel/pull/230) | 在 Sandbox 中原生执行 `docker pull` 和 `docker run` | 容器运行 |
| [AKernel #236](https://github.com/inclusionAI/AKernel/pull/236) | 用 Shell 启动 DinD，基础运行环境可省去 Python | 环境兼容 |
| [sandboxd #167](https://github.com/inclusionAI/sandboxd/pull/167) | 按租户授权和 DinD 开关只读挂载节点工具 | 节点管理 |
| [AKernel #246](https://github.com/inclusionAI/AKernel/pull/246) | 打包节点工具并为 Docker 可写层分配独立存储 | 运行环境 |
| [AKernel #249](https://github.com/inclusionAI/AKernel/pull/249) | 通过 Sandbox 的 `extra_config` 配置原生 DinD，显式启动 Docker | SDK 接口 |
| **[AKernel #231](https://github.com/inclusionAI/AKernel/pull/231)** | **从 Sandbox 提交远端构建，并在本地运行生成的镜像** | **镜像构建** |

下图按能力分层，绿色部分是 #231 提供的构建入口。SDK 配置和远端构建都复用了原生 DinD 能力，插件也支持在镜像内自带启动器的环境中使用。

```mermaid
flowchart BT
    A["sandboxd 镜像管理<br/>OCI / Nydus / ROFS"]
    B["原生 DinD<br/>docker pull / docker run"]
    C["节点工具挂载<br/>独立 Docker 存储"]
    D["SDK 配置与启动<br/>extra_config / DockerRuntime"]
    E["单镜像远端构建<br/>docker build"]
    F["多服务远端构建<br/>docker compose build"]
    G["Agent 构建并运行容器"]

    A --> B
    B --> C --> D
    B --> E
    B --> F
    D --> G
    E --> G
    F --> G

    classDef existing fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef added fill:#dcfce7,stroke:#16a34a,stroke-width:2px,color:#14532d
    class A,B,C,D existing
    class E,F added
    style G fill:#fef3c7,stroke:#d97706,color:#92400e
```

## 三、完整架构

#231 新增的核心组件是 Sandbox 内的 **AKernel Buildx 插件**。它接收构建命令，调用官方 Buildx，再通过本地 Docker CLI 导入构建结果。实际执行 Dockerfile 的是远端 BuildKit，管理容器的仍是 Sandbox 内的 Docker Engine。

```mermaid
flowchart TB
    subgraph Client["客户端"]
        SDK["AKernel Python SDK"]
    end

    subgraph Node["AKernel 计算节点"]
        subgraph Sandbox["Sandbox · runsc"]
            Agent["Agent / 用户任务"]
            CLI["Docker CLI / Compose"]
            Plugin["AKernel Buildx 插件<br/>#231 新增"]
            Buildx["官方 Buildx"]
            Docker["dockerd"]
            CTD["containerd"]
            Bridge["akernel-image-bridge<br/>Snapshotter"]
            Upper["独立可写存储<br/>dockerStorageMB"]
            App["用户容器<br/>my-app:v1"]

            Agent --> CLI
            CLI -->|"build / bake"| Plugin
            Plugin -->|"提交构建参数"| Buildx
            CLI -->|"run / pull"| Docker
            Plugin -->|"pull / inspect / tag"| Docker
            Docker --> CTD --> Bridge
            Docker -->|"启动"| App
            Upper -->|"私有可写层"| App
            Bridge -->|"提供镜像挂载"| App
        end

        subgraph Host["节点侧镜像服务"]
            Sandboxd["sandboxd<br/>Registry 代理与快照接口"]
            Manager["Image Manager<br/>镜像管理与缓存"]
            ROFS["Nydus / ROFS<br/>只读镜像文件系统"]
            Sandboxd --> Manager --> ROFS
        end

        CTD -.->|"请求镜像元数据"| Sandboxd
        Bridge -.->|"请求准备快照"| Sandboxd
        ROFS -->|"只读挂载"| Bridge
    end

    subgraph Remote["远端构建服务"]
        BK["Remote BuildKit"]
        Exporter["Nydus Exporter<br/>RAFS v5"]
        BK --> Exporter
    end

    subgraph Registry["镜像仓库"]
        Base["基础镜像仓库"]
        Private["私有 Registry<br/>构建产物"]
    end

    SDK -.->|"通过平台创建 Sandbox"| Sandboxd
    Buildx -->|"提交构建上下文"| BK
    Base -->|"基础镜像"| BK
    Exporter -->|"发布镜像"| Private
    Private -->|"按 digest 提供镜像数据"| Manager

    style Plugin fill:#fef3c7,stroke:#d97706,stroke-width:3px,color:#92400e
    classDef remote fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef storage fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class BK,Exporter remote
    class ROFS,Upper storage
    style Private fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
```

读图时可以沿两条路径分别看。**构建路径**从 Agent 经插件和官方 Buildx 到达远端 BuildKit，最终将结果写入私有 Registry。**运行路径**从本地 Docker Engine 经 containerd 和 image-bridge 向节点请求镜像文件系统，容器的写入留在当前 Sandbox。

| 组件 | 所在位置 | 主要职责 |
| --- | --- | --- |
| Agent | Sandbox | 提交 Docker 命令和项目源码 |
| AKernel Buildx 插件 | Sandbox | 校验构建配置，生成远端发布名称，协调拉取、校验和本地打标签 |
| 官方 Buildx | Sandbox | 通过远端驱动与 BuildKit 通信，返回构建元数据 |
| Remote BuildKit | 远端构建服务 | 解析 Dockerfile，执行 `FROM`、`RUN`、`COPY` 等指令 |
| Nydus Exporter | 远端构建服务 | 以 OCI 媒体类型导出 Nydus RAFS v5 镜像 |
| 私有 Registry | 镜像仓库 | 保存镜像清单、配置和数据，支持按摘要读取 |
| sandboxd / Image Manager | AKernel 节点 | 鉴权、准备镜像、管理缓存和挂载生命周期 |
| akernel-image-bridge | Sandbox | 为 containerd 提供快照接口，将节点只读目录接入容器文件系统 |
| dockerd / containerd | Sandbox | 管理本地镜像元数据、标签、容器和运行环境 |

本次 PR 的主体是 [409 行 Python 插件](https://github.com/inclusionAI/AKernel/blob/251e80d04a094c8d5be09a6123c753cdec495eb9/builder/dind/buildx/dind_buildx.py)，另有打包文件、文档、测试和 CI 配置。它复用既有的 SDK、sandboxd 和容器运行时接口。

## 四、一次 docker build 的完整时序

### 4.1 从提交源码到启动容器

以 `docker build -t my-app:v1 .` 为例。图中的 Guest Docker 包含 Sandbox 内的 dockerd、containerd 和 image-bridge，便于看清构建与运行两条路径的交接点。

```mermaid
sequenceDiagram
    autonumber
    actor User as Agent
    participant P as Buildx 插件
    participant X as 官方 Buildx
    participant B as 远端 BuildKit
    participant R as Registry
    participant D as Guest Docker
    participant S as sandboxd

    User->>P: docker build -t my-app:v1 .

    rect rgb(239,246,255)
        Note over P,D: ① 构建准备
        P->>D: 查询本地镜像与标签
        D-->>P: 已有镜像和 digest
        P->>P: 生成父镜像映射与唯一发布标签
    end

    rect rgb(255,247,237)
        Note over P,R: ② 远端构建与发布
        P->>X: 指定远端 Builder 和导出参数
        X->>B: 提交 Dockerfile 和构建上下文
        B->>B: 执行构建并导出 Nydus RAFS v5
        B->>R: 推送唯一标签对应的镜像
        R-->>B: 发布成功
        B-->>X: 返回 manifest digest
        X-->>P: 写入构建元数据
    end

    rect rgb(240,253,244)
        Note over P,S: ③ 按摘要拉取镜像
        P->>D: docker pull repo@sha256:...
        D->>S: 请求镜像元数据和快照
        S->>R: 读取指定摘要的镜像
        S->>S: 准备只读镜像根目录
        S-->>D: 提供元数据和只读挂载
        D-->>P: 拉取完成
    end

    rect rgb(245,243,255)
        Note over P,D: ④ 校验并更新本地标签
        P->>D: docker image inspect
        D-->>P: 返回 RepoDigests 和镜像 ID
        P->>P: 确认摘要与构建结果一致
        P->>D: docker tag repo@digest my-app:v1
        D-->>P: 标签更新成功
        P-->>User: 构建成功
    end

    User->>D: docker run my-app:v1
    D-->>User: 容器启动成功
```

### 4.2 为什么需要远端标签、摘要和本地标签？

用户给镜像取名 `my-app:v1`。插件会在指定的输出仓库中生成独立的发布标签，例如 `registry.internal/team/session/dind:build-a829c3…`。构建完成后，插件从 Buildx 元数据中读取 `containerimage.digest`，用它精确标识这一次构建产生的镜像清单。

下面用 `DIGEST` 表示元数据中的完整 `sha256` 摘要。插件执行的关键操作等价于以下命令。

```bash
REPO=registry.internal/team/session/dind
docker pull "${REPO}@${DIGEST}"
docker image inspect "${REPO}@${DIGEST}"
# 确认 RepoDigests 包含预期引用后，再更新本地标签。
docker tag "${REPO}@${DIGEST}" my-app:v1
```

```mermaid
flowchart LR
    A["Sandbox 本地标签<br/>my-app:v1"]
    C["远端唯一发布标签<br/>dind:build-a829c3…"]
    B["不可变清单摘要<br/>sha256:abc123…"]
    D["镜像配置与 Nydus 数据"]

    A -->|"本地指向"| B
    C -->|"发布时指向"| B
    B -->|"清单引用"| D

    style A fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style B fill:#dcfce7,stroke:#16a34a,color:#14532d
    style C fill:#fef3c7,stroke:#d97706,color:#92400e
    style D fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
```

多个 Sandbox 可以同时构建同名的 `my-app:v1`。远端发布标签按构建任务生成，每个 Sandbox 只更新自己的本地标签。拉取时直接使用摘要，避免再次解析可能已经变化的远端标签。

对于多服务构建，插件先拉取并校验所有选中目标，再更新本地标签。构建、拉取或摘要校验失败时，已有标签保持原样。Docker 缺少多标签原子事务，插件会备份旧标签并尝试回滚。若更新过程中恰好中断，或 Docker 已写入但应答丢失，仍可能留下新旧版本混用的状态，重启服务前应核对相关标签。

## 五、为什么使用 Nydus？

假设 Agent 构建了一个包含大量 Python 依赖的 10 GB 镜像。常规的完整拉取流程会下载并解压镜像层。AKernel 的按需拉取路径让 Sandbox 内的 Docker 主要获取镜像清单和配置，节点负责准备只读镜像文件系统。

### 5.1 两条镜像交付路径

```mermaid
flowchart TB
    subgraph Normal["常规远端构建与完整拉取"]
        A1["Remote BuildKit"] --> A2["Registry"]
        A2 --> A3["下载镜像层"]
        A3 --> A4["在 Sandbox 内解压镜像层"]
        A4 --> A5["启动容器"]
    end

    subgraph AK["AKernel 远端构建与按需拉取"]
        B1["Remote BuildKit"] --> B2["Registry 中的 Nydus 镜像"]
        B2 --> B3["节点 Image Manager"]
        B3 --> B4["提供只读镜像挂载"]
        B4 --> B5["启动容器"]
        B5 --> B6["运行时按需读取文件数据"]
    end

    classDef full fill:#fef3c7,stroke:#d97706,color:#92400e
    classDef lazy fill:#dcfce7,stroke:#16a34a,color:#14532d
    class A3,A4 full
    class B3,B4,B6 lazy
```

远端 BuildKit 仍然要执行构建并发布镜像。节省的是每个 Sandbox 在运行前完整下载和解压镜像层的开销。同一节点的多个 Sandbox 可以复用节点已缓存的只读数据，实际收益取决于缓存命中率和工作负载访问的文件范围。

### 5.2 容器读写分别落在哪里？

```mermaid
flowchart TB
    A["容器看到的完整文件系统<br/>Merged RootFS"]
    A -->|"新增和修改"| B["可写层 UpperDir<br/>Sandbox 私有"]
    A -->|"读取镜像原有文件"| C["只读层 LowerDir<br/>节点提供"]
    B --> D["独立 Docker 可写存储<br/>dockerStorageMB"]
    C --> E["Nydus / ROFS"]
    E --> F["节点镜像缓存"]
    F -->|"未命中时按需读取"| G["远端 Registry"]

    style A fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef privateLayer fill:#fef3c7,stroke:#d97706,color:#92400e
    classDef readLayer fill:#dcfce7,stroke:#16a34a,color:#14532d
    class B,D privateLayer
    class C,E,F readLayer
```

| 数据                                 | 主要存储位置                   |
| ------------------------------------ | ------------------------------ |
| Dockerfile、项目源码和构建上下文原件 | Sandbox 自身的文件系统         |
| BuildKit 构建缓存                    | 远端 BuildKit Worker           |
| 构建完成的镜像                       | 私有 Registry                  |
| 镜像的只读文件                       | 节点提供的只读挂载和镜像缓存   |
| 容器运行时在可写层新增或修改的文件   | Sandbox 私有的 Docker 可写空间 |

因此，10 GB 的只读镜像也可能在分配了 4 GiB Docker 可写空间的 Sandbox 内运行。容量规划应关注容器实际写入量。修改镜像里的大文件时，OverlayFS 可能会将文件复制到可写层，这部分也会占用空间。这里的容量是示例，具体工作负载仍需实测。

## 六、如何连续构建依赖本地镜像的项目？

假设 Agent 先在当前 Sandbox 构建一个基础镜像。

```bash
docker build -t my-base:v1 -f Dockerfile.base .
```

接着，它在业务镜像的 Dockerfile 中直接引用这个本地标签。

```dockerfile
FROM my-base:v1

WORKDIR /app
COPY . .
CMD ["python", "app.py"]
```

```bash
docker build -t my-app:v1 .
```

这里有一个关键问题。**如果第二次构建落在一台没有缓存的远端 Worker 上，它怎么知道 Sandbox 里的 `my-base:v1` 指向哪个镜像？**

### 6.1 用 BuildKit Source Policy 解析父镜像

插件在构建开始前读取本地镜像标签，找出已经从当前输出仓库按摘要拉取的镜像。它把这些本地名称映射到对应的远端摘要，通过 `EXPERIMENTAL_BUILDKIT_SOURCE_POLICY` 交给官方 Buildx。

```mermaid
flowchart TB
    A["第一次构建<br/>docker build -t my-base:v1"]
    B["远端发布基础镜像<br/>dind@sha256:AAA…"]
    C["Sandbox 本地标签<br/>my-base:v1"]
    D["第二次构建<br/>FROM my-base:v1"]
    E["插件读取本地标签与已拉取的摘要"]
    F["生成 Source Policy<br/>my-base:v1 → dind@sha256:AAA…"]
    G["新的 BuildKit Worker<br/>本地构建缓存为空"]
    H["按摘要从 Registry 获取父镜像"]
    I["构建完成<br/>my-app:v1"]

    A --> B --> C
    C --> E
    D --> E
    E --> F --> G --> H --> I

    style F fill:#fef3c7,stroke:#d97706,stroke-width:3px,color:#92400e
    style G fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style I fill:#dcfce7,stroke:#16a34a,color:#14532d
```

下面的 JSON 展示了一条映射规则。摘要使用示例值，实际由插件从已拉取镜像的描述符中获取。

```json
{
  "rules": [
    {
      "action": "CONVERT",
      "selector": {
        "identifier": "docker-image://docker.io/library/my-base:v1",
        "matchType": "EXACT"
      },
      "updates": {
        "identifier": "docker-image://registry.internal/team/session/dind@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      }
    }
  ]
}
```

BuildKit 解析下面这种通过构建参数指定的父镜像时，同样可以应用这条规则。

```dockerfile
ARG BASE=my-base:v1
FROM ${BASE}
```

### 6.2 复用的前提与边界

- **更换构建 Worker** 时，只要当前 Sandbox 仍有本地别名、目标摘要仍保存在 Registry 中，并且新 Worker 有读取权限，就能继续使用同一父镜像。
- **更换 Sandbox** 时，新环境通常没有原来的本地标签。可以先按摘要拉取并重新打标签，或在 Dockerfile 中直接引用完整摘要。
- **显式使用 `--pull`** 时，#231 合入版本仍会为匹配的本地别名生成映射。若希望刷新上游同名标签，应注意最终解析结果可能仍指向原先的会话摘要。详见 [#231 关于父镜像解析的讨论](https://github.com/inclusionAI/AKernel/pull/231#discussion_r5027568835)。
- **清理 Registry** 时，应保留后续构建和已有快照依赖的镜像清单及数据。清理过早可能使新 Worker 或恢复后的 Sandbox 无法获取镜像。

## 七、实际接入

### 7.1 准备环境

平台需要准备支持 DinD 按需拉取的 AKernel 节点、支持 Nydus RAFS v5 导出及父镜像读取的远端 BuildKit，以及用于保存产物的私有 Registry。BuildKit 需要读取基础镜像并写入输出仓库，节点的镜像管理器需要独立的读取权限。

#231 验证使用的组合包括 Linux/amd64、Docker 28.3.3、官方 Buildx v0.27.0、Compose v2.39.2 和 `ghcr.io/nydusaccelerator/buildkit:v0.31.1-nydus.1`。平台应在运行时提供 Builder TLS 证书和仓库凭据，并限制各租户可访问的构建端点和仓库前缀。

基础 DinD 环境可以不安装 Python。使用远端构建插件时，需要在外层镜像中额外安装 Python 3 和插件。下面是基于 Alpine 的镜像片段，构建上下文为 AKernel 仓库根目录。

```dockerfile
RUN apk add --no-cache python3
COPY --chmod=0755 builder/dind/buildx/dind_buildx.py /usr/local/lib/docker/cli-plugins/docker-buildx
```

保留官方 Buildx 可执行文件 `/usr/local/libexec/docker/cli-plugins/docker-buildx`。插件调用 image-bridge 规范化镜像名时，优先使用节点只读挂载的 `/__dind/akernel-image-bridge`，也支持镜像内自带的 `/opt/akernel-image-bridge`。

### 7.2 创建 Sandbox 并启动 Docker

以下 Python 代码在 SDK 客户端运行。示例假设平台已启用节点工具挂载，且用户镜像已经安装可选的 Buildx 插件。需要将示例中的镜像、仓库、证书路径和构建端点替换为实际配置。

```python
from akernel_sdk import DockerRuntime, Sandbox

sandbox = Sandbox.create(
    image="registry.internal/team/docker-env:v1",
    runtime="runsc",
    storage_mb=4096,
    extra_config={
        "dind": True,
        "dockerStorageMB": 4096,
    },
)

DockerRuntime().start(sandbox)
```

这里为 Sandbox 根文件系统和 Docker 可写层各分配 4 GiB，SDK 向 ADX 提交的存储请求合计 8 GiB。如果启动器已打包在用户镜像内，可用 `sandbox.commands.run("start-docker", check=True)` 启动。两种方式选用一种，在新建 Sandbox 中启动一次即可。快照恢复时沿用已恢复的 Docker 进程。

### 7.3 注册远端 Builder 并启用插件

以下 Shell 命令在 Sandbox 内执行。创建一次具名的远端 Builder，然后在执行构建的 Shell 中设置环境变量。

```bash
docker buildx create \
  --name dind-remote \
  --driver remote \
  --driver-opt cacert=/run/secrets/ca.pem,cert=/run/secrets/client.pem,key=/run/secrets/client.key \
  tcp://buildkit.internal:1234

export AKERNEL_DIND_BUILDER=dind-remote
export AKERNEL_DIND_OUTPUT_PREFIX=registry.internal/team/session
```

| 变量 | 用途 |
| --- | --- |
| `AKERNEL_DIND_BUILDER` | 选择使用 `remote` 驱动的具名 Builder |
| `AKERNEL_DIND_OUTPUT_PREFIX` | 指定私有镜像仓库前缀，实际发布到该前缀下的 `dind` 仓库 |

两个变量都未设置时，插件把命令交给官方 Buildx。设置任意一个后，构建命令会校验两项配置。插件使用 Guest 的默认 Docker 上下文和本地标准 Socket。若通过 SDK 分多次运行命令，需要确保执行构建的进程也能读取这两个环境变量。

### 7.4 构建并运行

可以先用下面的最小示例验证完整路径。它在独立的临时目录中创建 Dockerfile，无需改动已有项目。

```bash
set -eu
cd "$(mktemp -d)"
printf 'FROM busybox:1.36\nCOPY message /message\n' > Dockerfile
echo hello > message

docker build -t hello:v1 .
docker image inspect hello:v1 --format '{{.Id}}'
docker run --rm --pull=never hello:v1 cat /message
```

最后一条命令应输出 `hello`。`--pull=never` 可以验证本地标签已经可用。回到第一节的项目目录后，即可用同样的方式构建 `my-app:v1`。完成任务后，由 SDK 客户端调用 `sandbox.kill()` 释放不再需要的 Sandbox。

## 八、能力边界

以下范围对应 #231 合入时的插件实现。

| 能力 | 支持情况与条件 |
| --- | --- |
| `docker pull`、`docker run` | 复用原生 DinD 按需拉取和容器运行能力 |
| `docker build`、`docker buildx build --load` | 支持单平台构建，完成后通过按摘要拉取注册本地镜像 |
| `docker compose build` | 支持 `COMPOSE_BAKE=true` 生成的本地镜像构建计划 |
| `docker compose up` | 可用 `--no-build --pull never` 直接启动已构建的本地镜像 |
| 连续构建、`ARG` 动态父镜像、新 Worker 无缓存构建 | 支持复用当前输出仓库中已拉取并有本地标签的镜像 |
| Linux/amd64 | 支持 |
| ARM64 和多架构构建 | 当前插件未支持 |
| 自定义导出器、任意 Bake 文件、`COMPOSE_BAKE=false` | 超出当前插件的支持范围 |
| 直接通过 Docker Engine API 构建 | 不经过 CLI 插件 |
| 最终镜像没有文件系统层 | 可能发布成功，但原生拉取失败 |
| 无 Python 环境 | 基础 DinD 可运行，远端构建插件需要 `/usr/bin/python3` |
| 自动部署和扩缩容 BuildKit | 由平台负责 |

原生 DinD 使用方可以单独安装插件，无需启用 Managed Runtime。远端构建服务、Registry、租户权限、证书、构建产物保留和回收策略仍由平台管理。

## 九、从单个 Sandbox 到多个资源池

部署规模扩大后，可以分别规划 Sandbox 执行资源、BuildKit 构建资源和镜像存储。下图展示一种部署方式。每个 Sandbox 使用已配置的 Builder，图中的连接仅表示一次可能的任务分配，具体调度和扩缩容策略由平台实现。

```mermaid
flowchart TB
    Agent["AI Agent / Terminal Benchmark"]

    subgraph Execution["执行资源池"]
        S1["Sandbox A"]
        S2["Sandbox B"]
        S3["Sandbox C"]
    end

    subgraph Build["构建资源池"]
        B1["BuildKit Worker 1"]
        B2["BuildKit Worker 2"]
        B3["BuildKit Worker N"]
    end

    subgraph Storage["镜像存储与分发"]
        R["Private Registry"]
        N["Nydus / 各节点镜像缓存"]
        R --> N
    end

    Agent --> S1
    Agent --> S2
    Agent --> S3
    S1 -->|"构建"| B1
    S2 -->|"构建"| B2
    S3 -->|"构建"| B3
    B1 -->|"发布"| R
    B2 -->|"发布"| R
    B3 -->|"发布"| R
    N -->|"只读镜像"| S1
    N -->|"只读镜像"| S2
    N -->|"只读镜像"| S3

    classDef guest fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef worker fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef store fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    class S1,S2,S3 guest
    class B1,B2,B3 worker
    class R,N store
```

| 资源池 | 主要职责 | 容量规划依据 |
| --- | --- | --- |
| Sandbox 执行资源池 | Agent 执行、容器运行、私有可写层 | 并发任务数、单任务 CPU、内存和写入量 |
| BuildKit 构建资源池 | 编译、依赖安装、镜像导出和构建缓存 | 同时构建的任务数、构建耗时和缓存命中率 |
| 镜像存储与分发 | 镜像持久化、节点缓存和按需读取 | 产物保留量、读取带宽和节点缓存容量 |

**#231 的架构价值在于让镜像构建与 Sandbox 执行可以独立扩容，同时保留 Agent 原有的 Docker CLI 工作流。** 平台可以集中提供构建能力，Sandbox 继续管理自己的容器、本地标签和可写数据。共享的 Registry 将两者连接起来，让后续构建或恢复后的任务仍能按摘要找到依赖镜像。

## 核心源码与文档

- [Buildx 插件实现](https://github.com/inclusionAI/AKernel/blob/251e80d04a094c8d5be09a6123c753cdec495eb9/builder/dind/buildx/dind_buildx.py) 包含命令分发、镜像别名、构建参数、拉取和标签回滚。
- [远端构建使用文档](https://github.com/inclusionAI/AKernel/blob/251e80d04a094c8d5be09a6123c753cdec495eb9/builder/dind/buildx/README.md) 说明安装步骤、经过验证的版本和支持的命令。
- [DinD 接入文档](https://github.com/inclusionAI/AKernel/blob/251e80d04a094c8d5be09a6123c753cdec495eb9/builder/dind/README.md) 说明节点配置、Docker 启动、存储和快照恢复。
- [Image Bridge 与按需拉取设计](https://github.com/inclusionAI/AKernel/blob/251e80d04a094c8d5be09a6123c753cdec495eb9/builder/image-bridge/README.md) 说明 containerd 快照与节点只读镜像的对接方式。
