---
title: AKernel DinD 如何按需拉取镜像？从 Docker 请求到可写层
description: 对比按需拉取和预注册两种模式，追踪 Docker 请求如何到达节点、多个 Sandbox 如何共享只读镜像，以及如何验证各自的可写层和文件映射。
kind: article
lang: zh-CN
publishedAt: '2026-12-23'
topics:
  - agent-infrastructure
projects:
  akernel:
    workType: engineering
    repositories: [akernel, sandboxd, distill-fs]
    components: [images, storage]
sources:
  - label: AKernel DinD 接入与节点配置
    url: https://github.com/inclusionAI/AKernel/blob/bc70a94b7d980d379b472ba142fb1772269b4f46/builder/dind/README.md
    revision: bc70a94b7d980d379b472ba142fb1772269b4f46
---

在 AKernel Sandbox 内运行 Docker（Docker in Docker，简称 DinD）时，如果工作负载需要在运行期间决定拉取哪些镜像，推荐使用**按需拉取模式（On-demand DinD）**。客户端 SDK 创建 Sandbox 并启用 `dind`，用户在 Sandbox 内显式启动 Docker。之后可以直接用原始 OCI 镜像地址执行 `docker pull`、`docker run` 和 `docker compose`。

> **仅在可信 Sandbox 中启用按需拉取。** 该模式下的镜像拉取继承 sandboxd 的 Registry 访问权限。启用前应确认工作负载有权访问节点可拉取的全部镜像。

本文以 [AKernel develop 的 bc70a94b 版本](https://github.com/inclusionAI/AKernel/tree/bc70a94b7d980d379b472ba142fb1772269b4f46/builder/dind) 为基准。其他版本请核对对应的 [DinD 接入文档](https://github.com/inclusionAI/AKernel/tree/develop/builder/dind)和启动脚本。

## 一、DinD 的设计目标

Docker in Docker（DinD）让工作负载在 Sandbox 内运行自己的 Docker 守护进程。AKernel 将可复用的只读镜像数据交给 Worker 管理，同一节点上的多个 Sandbox 可以复用已经准备好的镜像。每个 Sandbox 仍有独立的 Docker 套接字、镜像名称、容器元数据和写入空间。

理解这套架构时，可以分别看两个问题。**镜像何时准备**决定了客户端如何接入，见第二至四节。**从哪里读取文件、把改动写到哪里**取决于实际挂载和存储配置，见第五至八节。第九节给出验收建议。如果任务还需要从源码构建镜像，可接着读[如何用远端 BuildKit 构建并在 Sandbox 内运行](../akernel-dind-remote-build/)。

## 二、两种镜像管理模式对比

**新接入优先选择按需拉取。** 用户自定义 Docker 环境、Agent 动态选择镜像，以及运行时才拿到 Compose 文件的任务，都可以从第三节开始。对镜像清单固定的批处理任务，或需要复现历史实验时，可按第四节预注册镜像。

| 对比项 | 按需拉取镜像 | 预注册镜像 |
| --- | --- | --- |
| 镜像准备时机 | Sandbox 运行期间按需拉取 | 创建 Sandbox 前确定 |
| 镜像列表 | 无需提前提供 | 提前提供 |
| SDK | `extra_config={"dind": True}` | `prepare_docker_images()`、`DockerRuntime` |
| Sandbox 内依赖 | 无需 Python 或 AKernel SDK | 参考实现使用 Python 启动流程 |
| Docker 启动 | 用户显式启动 | SDK 管理启动流程 |
| 镜像拉取 | 透明代理 `docker pull` | 提前注册指定镜像 |
| Registry 鉴权 | sandboxd 负责上游 Registry 鉴权 | 客户端与节点分别处理相关访问 |
| Nydus | 支持通过原始 OCI 地址进行加速 | 计划中指定预构建的 Nydus 镜像摘要 |
| Image Bridge | 作为 containerd Snapshotter 按需工作 | 镜像预注册及快照管理 |
| 自定义 Sandbox 镜像 | 保留 Snapshotter、配置文件及启动逻辑 | 适配预注册启动流程 |

## 三、按需拉取模式（推荐）

### 3.1 整体架构

以 Standalone 部署为例，Worker 上的 sandboxd 负责上游鉴权、镜像缓存和只读镜像准备。Sandbox 内的 Docker 管理容器，AKernel Snapshotter 为 containerd 提供文件系统挂载信息。先看节点侧。控制面把创建请求交给 Worker 上的 sandboxd。Sandbox 运行后，虚线所示的镜像请求才会按需到达代理。

```mermaid
flowchart TB
    SDK["用户 / Agent · AKernel SDK"] -->|"extra_config: dind=true"| CP["AKernel 控制面"]
    CP --> SD["Worker · sandboxd"]
    SD -->|"创建"| SB["gVisor Sandbox"]
    SD --> PROXY["DinD Registry 代理<br/>端口 15272"]
    SB -.->|"镜像请求"| PROXY
    PROXY --> AUTH["Registry 鉴权"]
    AUTH --> REG["Docker Hub 或私有 Registry"]
    PROXY --> IM["Image Manager"]
    IM --> CACHE["节点镜像缓存"]
    IM --> DISTILL["distill-fs<br/>Nydus 按需读取"]
```

再看 Sandbox 内部。用户显式启动 Docker 后，dockerd 通过节点代理拉取镜像，Snapshotter 请求节点准备只读镜像，并为容器分配独立的可写空间。

```mermaid
flowchart TB
    START["用户执行 start-docker"] --> SNAP["AKernel Snapshotter<br/>akernel-image-bridge"]
    START --> CT["containerd"]
    START --> DK["dockerd"]
    CLI["Docker CLI / Compose"] --> DK
    DK --> CT
    CT --> SNAP
    CT --> APPS["内部容器<br/>MySQL、Redis 或用户应用"]
    DK -.->|"透明代理"| PROXY["节点 Registry 代理"]
    SNAP -.->|"按需准备"| PROXY
    SNAP --> RO["只读镜像集合<br/>/opt/akernel-images"]
    SNAP --> RW["独立可写存储<br/>/var/lib/akernel-image-snapshots"]
```

### 3.2 创建 Sandbox 并启动 Docker

接入前先区分两类镜像。**外层镜像**用于创建 Sandbox，需要包含 Docker 工具、AKernel Snapshotter 和启动配置。**内层镜像**是 Docker 启动的业务镜像，例如下面的 `alpine:3.22`。

1. 按第 3.5 节准备外层镜像，把示例中的 `my-custom-docker-env:v1` 换成 Worker 可拉取的地址。
2. 在 Worker 上确认 sandboxd 的 `[plugin.dind]` 允许目标租户，并允许 Sandbox 访问节点桥接地址的 TCP 15272 端口。
3. 在客户端配置 AKernel SDK 连接。以下示例从 8 GiB 存储预算中分出 4 GiB 给 Docker 可写层，具体约束见第八节。

```python
from akernel_sdk import Sandbox

with Sandbox.create(
    image="my-custom-docker-env:v1",
    runtime="runsc",
    storage_mb=8192,
    extra_config={
        "dind": True,
        "fileBackedTmpfsMounts": [
            {
                "target": "/var/lib/akernel-image-snapshots",
                "sizeMB": 4096,
            }
        ],
    },
) as sandbox:

    sandbox.commands.run(
        "start-docker",
        check=True,
    )

    result = sandbox.commands.run(
        "docker run --rm alpine:3.22 echo ready",
        timeout=300,
        check=True,
    )

    print(result.stdout)
```

预期输出为 `ready`。`start-docker` 只需在新建的 Sandbox 中执行一次。以下命令可在同一 Sandbox 存活期间执行。使用 Python 示例时，请在退出 `with` 代码块前通过 `sandbox.commands.run()` 运行，或在 Sandbox 内的终端执行。`docker compose up` 需要在包含 Compose 配置的目录下运行。

```bash
docker pull mysql:8.0

docker run --name mysql \
    -e MYSQL_RANDOM_ROOT_PASSWORD=yes \
    -d mysql:8.0

docker pull redis:7

docker compose up -d
```

### 3.3 docker pull 的请求路径

以 `docker pull mysql:8.0` 为例，Registry 代理负责镜像元数据和上游鉴权，Snapshotter 负责将节点准备的只读镜像接入容器文件系统。

```mermaid
sequenceDiagram
    participant User as 用户
    participant Docker as dockerd
    participant CT as containerd
    participant SNAP as AKernel Snapshotter
    participant SD as sandboxd
    participant Cache as 节点镜像缓存
    participant Reg as 上游 Registry

    User->>Docker: docker pull mysql:8.0

    Docker->>SD: Registry 请求经 hosts.toml 代理
    SD->>Reg: 使用节点 Registry 身份访问
    Reg-->>SD: 返回镜像元数据
    SD-->>Docker: 返回镜像元数据

    Docker->>CT: 管理镜像及快照
    CT->>SNAP: Prepare Snapshot
    SNAP->>SD: 按需准备镜像

    SD->>Cache: 检查节点镜像缓存

    alt 缓存命中
        Cache-->>SD: 复用已有镜像
    else 缓存未命中
        SD->>Reg: 获取所需镜像数据
        SD->>Cache: 准备 OCI 或 Nydus 文件系统
    end

    SD-->>SNAP: 提供只读镜像根目录

    SNAP-->>CT: 返回快照挂载信息
    CT-->>Docker: 镜像准备完成
    Docker-->>User: Pull 完成
```

这是简化后的逻辑时序，具体元数据请求与快照准备顺序会随 Docker 版本和缓存状态变化。使用 Nydus 时，部分实际文件数据会延后到访问时加载。

### 3.4 Registry 透明代理

启动脚本将 `/etc/docker/certs.d/_default/hosts.toml` 链接到只读镜像集合中的 `/opt/akernel-images/.metadata/hosts.toml`。Docker 通过该配置将请求发往 `http://sandboxd.akernel.internal:15272`。自定义启动脚本应保留这个链接及主机名映射，并让该地址绕过 HTTP 代理。

Docker 优先检查 `/etc/docker/certs.d/<registry>/`。即使目录为空或仅含私有 CA，也可能绕过默认配置。需要经 sandboxd 访问的 Registry 应避免创建该专属目录，或将其中的 `hosts.toml` 链接到同一份配置。不要把镜像集合令牌或 Registry 凭据写入镜像。

### 3.5 自定义外层镜像与 Snapshotter 配置

[daemon.json](https://github.com/inclusionAI/AKernel/blob/bc70a94b7d980d379b472ba142fb1772269b4f46/builder/dind/daemon.json) 启用 containerd Snapshotter，并指定 `akernel` 作为存储驱动。

```json
{
  "features": {
    "containerd-snapshotter": true,
    "lazy-pull": true
  },
  "storage-driver": "akernel",
  "containerd": "/run/containerd/containerd.sock",
  "iptables": false,
  "ip6tables": false,
  "userland-proxy": true
}
```

保留 `features.lazy-pull`，可避免 Docker 29.9 及更新版本重复获取 Snapshotter 已提供的 OCI 镜像层。

按需模式下，`akernel-image-bridge` 作为 containerd 的 Snapshotter 运行。自定义外层镜像时，需要同时保留以下构建、注册和启动步骤。

#### 编译和安装二进制

[Dockerfile](https://github.com/inclusionAI/AKernel/blob/bc70a94b7d980d379b472ba142fb1772269b4f46/builder/dind/Dockerfile) 在构建阶段编译 Image Bridge。

```dockerfile
COPY builder/image-bridge/ ./

RUN CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" \
    go build -trimpath \
    -o /out/akernel-image-bridge .
```

随后将二进制复制到外层镜像。

```dockerfile
COPY --from=bridge \
    /out/akernel-image-bridge \
    /opt/akernel-image-bridge
```

#### 注册 Snapshotter

[containerd.toml](https://github.com/inclusionAI/AKernel/blob/bc70a94b7d980d379b472ba142fb1772269b4f46/builder/dind/containerd.toml) 将 `akernel` 插件注册到 Snapshotter 的 Unix 套接字。

```toml
[proxy_plugins.akernel]
  type = "snapshot"
  address = "/run/akernel-image-bridge/snapshotter.sock"
```

#### 按依赖顺序启动服务

[start-docker](https://github.com/inclusionAI/AKernel/blob/bc70a94b7d980d379b472ba142fb1772269b4f46/builder/dind/start-docker#L59-L65) 先启动 Snapshotter，指定 sandboxd 端点和可写存储根目录。

```bash
start /opt/akernel-image-bridge \
    --dind http://sandboxd.akernel.internal:15272 \
    --root "$upper"
```

脚本等待 Snapshotter 套接字就绪后启动 containerd，确认 containerd 可用后再启动 dockerd。自定义启动方式时也应保留这些就绪检查，以及参考脚本中对 `eth0` 的转发和 MASQUERADE 配置。

## 四、预注册镜像模式

当任务启动前已知所有镜像摘要时，可以保留脚本中的 Docker 名称，例如 `task-runner:current`，由客户端将它绑定到指定版本。这样即使上游标签后来发生变化，也能用同一份摘要清单复现任务。要复现完整实验，还需固定外层镜像、SDK 和 Worker 运行时版本。

### 4.1 整体架构

客户端准备名称和镜像元数据，Worker 准备镜像文件。Sandbox 内的 Image Bridge 把只读镜像根目录注册为 containerd 的已提交快照（Committed Snapshot），Docker 再通过原有名称找到它。这里的快照表示不可变的镜像文件系统层，与保存进程运行状态的 gVisor Checkpoint 用途不同。

```mermaid
flowchart TB
    subgraph Client["客户端 · SDK 或 runner"]
        Names["Docker 名称 → 固定摘要"] --> Plan["prepare_docker_images"]
        Plan --> Runtime["DockerRuntime"]
    end
    Registry["镜像仓库"]
    Plan -->|"读取并校验 manifest 和 config"| Registry
    subgraph Worker["Worker"]
        SD["sandboxd / Image Manager"] --> Cache["节点镜像缓存"]
        subgraph Guest["runsc Sandbox · runner-guest"]
            Roots["/opt/akernel-images 下的只读根目录"]
            Bridge["Image Bridge"]
            Snap["containerd 已提交快照"]
            Docker["dockerd 与本地镜像名"]
            Upper["Sandbox 私有可写层"]
            Merged["容器 Overlay 根文件系统"]
            Task["任务容器"]
            Bridge -->|"注册"| Snap
            Roots -->|"提供只读内容"| Snap
            Docker -->|"按名称启动"| Task
            Snap -->|"Lower"| Merged
            Upper -->|"Upper"| Merged
            Task -->|"访问文件"| Merged
        end
        Cache -->|"只读挂载"| Roots
    end
    Runtime -->|"创建时提交挂载计划"| SD
    Runtime -->|"启动时提供名称与元数据"| Bridge
    SD -->|"按摘要准备镜像"| Registry
    style Bridge fill:#ede9fe,stroke:#7c3aed,color:#5b21b6
    style Roots fill:#dcfce7,stroke:#16a34a,color:#166534
    style Upper fill:#fef3c7,stroke:#d97706,color:#92400e
```

### 4.2 使用 Python SDK 预注册镜像

以下示例采用 [DinD runner 的预装方式](https://github.com/inclusionAI/AKernel/blob/bc70a94b7d980d379b472ba142fb1772269b4f46/builder/dind/runner.py#L169-L190)。客户端和 Worker 都要能访问对应的 Registry，且所有候选 runsc Worker 都要支持目标镜像格式。准备好客户端 SDK 连接配置和以下三个环境变量。

| 环境变量 | 内容 |
| --- | --- |
| `IMAGE_BRIDGE_BINARY` | Linux 客户端可执行的 `akernel-image-bridge` 文件路径，架构与客户端匹配 |
| `AKERNEL_DIND_IMAGE` | 从 [Dockerfile](https://github.com/inclusionAI/AKernel/blob/bc70a94b7d980d379b472ba142fb1772269b4f46/builder/dind/Dockerfile) 的 `runner-guest` 目标构建并发布的 Linux/amd64 外层镜像，包含 Python 启动依赖和 `/opt/akernel-image-bridge` |
| `PINNED_TASK_IMAGE` | 内层任务镜像的完整引用，格式为 `registry.example.com/team/task@sha256:<64 位十六进制摘要>`。示例假设该镜像的默认命令执行完会退出 |

```python
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from akernel_sdk import DockerRuntime, Sandbox, prepare_docker_images

with TemporaryDirectory() as metadata:
    plan = prepare_docker_images(
        {"task-runner:current": os.environ["PINNED_TASK_IMAGE"]},
        output_dir=metadata,
        bridge_binary=Path(os.environ["IMAGE_BRIDGE_BINARY"]),
    )
    runtime = DockerRuntime(images=plan)
    with Sandbox(
        image=os.environ["AKERNEL_DIND_IMAGE"],
        storage_mb=4096,
        **runtime.sandbox_options(runtime="runsc"),
    ) as sandbox:
        runtime.start(sandbox)
        result = sandbox.commands.run(
            "docker run --rm --pull=never task-runner:current",
            timeout=300,
            check=True,
        )
        print(result.stdout)
```

`runtime.sandbox_options()` 生成创建 Sandbox 所需的挂载配置，`runtime.start()` 负责启动服务、注册镜像并校验名称和快照。对新建的 Sandbox 只调用一次，不要再执行第三节的 `start-docker`。示例用 `--pull=never` 限制这次运行只能使用本地已注册的镜像。若名称缺失，Docker 会直接报错。

### 4.3 镜像准备与启动时序

```mermaid
sequenceDiagram
    participant C as 客户端 SDK
    participant R as Registry
    participant W as Worker 上的 sandboxd
    participant S as Sandbox 内的 Image Bridge 与 containerd
    participant D as Sandbox 内的 dockerd
    C->>R: 按固定摘要获取 manifest 和 config
    R-->>C: 返回元数据，客户端校验并生成计划
    C->>W: 通过 AKernel 创建 Sandbox，提交只读挂载计划
    W->>W: 检查节点缓存
    opt 未命中缓存
        W->>R: 准备所需的 OCI 或 Nydus 镜像
    end
    W-->>C: Sandbox 就绪，已挂载只读根目录
    C->>S: runtime.start 启动服务并提交注册元数据
    S->>S: 关联镜像别名、摘要和已提交快照
    C->>D: 启动 dockerd
    C->>D: 核对 Docker 名称及其目标摘要
    C->>S: 核对已提交快照
    C->>D: docker run --pull=never task-runner:current
    D-->>C: 返回任务结果
```

使用 [SDK 的快照恢复流程](https://github.com/inclusionAI/AKernel/blob/bc70a94b7d980d379b472ba142fb1772269b4f46/sdk/python/README.md#prepare-named-docker-images-in-a-fresh-sandbox) 时，需保留镜像计划的元数据目录，沿用相同的镜像计划和可写层设置。示例中的临时目录适用于一次性任务。恢复已有 Docker 状态的 Sandbox 时不要重复调用 `runtime.start()`。

## 五、两种模式共用的底层组件

两种模式都使用 `akernel-image-bridge`，差异在于何时为 containerd 准备镜像快照。按需模式由 Docker 请求触发，预注册模式在任务启动前按计划完成。两者都由 Worker 管理只读镜像数据，Sandbox 分别维护自己的 Docker 元数据和可写层。

```mermaid
flowchart TB
    A["akernel-image-bridge"]

    A --> B["预注册镜像"]
    A --> C["按需拉取镜像"]

    B --> D["客户端提前提供镜像列表"]
    B --> E["创建时完成镜像准备"]
    B --> F["预注册镜像快照"]

    C --> G["Docker 按需发起 pull"]
    C --> H["sandboxd 透明代理"]
    C --> I["Snapshotter 动态准备镜像"]

    style B fill:#f3f4f6,stroke:#9ca3af,color:#374151
    style C fill:#dcfce7,stroke:#16a34a,color:#166534
```

## 六、OCI 与 Nydus 文件访问路径

**准备时机和文件系统类型是两个独立的选择。** 按需拉取与预注册都可以使用普通 OCI 镜像或预构建的 Nydus 镜像。以 MySQL 读取 `/etc/ld.so.cache` 为例，如果可写层没有覆盖该文件，gVisor Overlay 就会在只读下层查找它。

```mermaid
flowchart TB
    App["容器访问 /etc/ld.so.cache"] --> Overlay["gVisor Overlay"]
    Overlay -->|"已有修改"| Upper["容器私有 Upper"]
    Overlay -->|"原始镜像文件"| Lower["只读 Lower"]
    Lower --> Gofer["Gofer 访问 Worker 上的挂载"]
    subgraph Worker["Worker 上的只读镜像来源"]
        OCI["OCI：宿主 Linux OverlayFS"] --> Local["已物化的镜像层"]
        Nydus["Nydus：fuse.distill_fs"] --> FS["distill-fs"]
        FS --> Data["RAFS 数据和按需读取的文件块"]
    end
    Gofer -->|"OCI 路径"| OCI
    Gofer -->|"Nydus 路径"| Nydus
    style Overlay fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style Upper fill:#fef3c7,stroke:#d97706,color:#92400e
    style Nydus fill:#ede9fe,stroke:#7c3aed,color:#5b21b6
```

图中是历史实验观察到的两种挂载方式。OCI 路径中的宿主 Linux OverlayFS 与 Sandbox 内的 gVisor Overlay 是两层不同的实现。Nydus 路径下，部分文件块可以在读取时才加载。能否通过原始 OCI 地址命中 Nydus 取决于节点配置和对应的加速镜像是否可用，验收时应检查实际挂载。

## 七、gVisor Overlay 历史兼容性问题

[MySQL 退出 139 的复现和修复记录](../gvisor-overlay-mmap-lifetime/)使用预注册模式。按需拉取改变了镜像获取和注册流程，但两种模式都可能把 distill-fs 提供的只读镜像作为 gVisor Overlay 的下层。下图展示两种模式都命中 RAFS 镜像时的访问路径。

```mermaid
flowchart TB
    subgraph Old["预注册镜像"]
        A1["prepare_docker_images"]
        A2["DockerRuntime"]
        A3["提前挂载只读镜像"]
        A4["预注册镜像快照"]

        A1 --> A2
        A2 --> A3
        A3 --> A4
    end

    subgraph New["按需拉取镜像"]
        B1["docker pull"]
        B2["sandboxd Registry 代理"]
        B3["按需准备只读镜像"]
        B4["AKernel Snapshotter"]

        B1 --> B2
        B2 --> B3
        B3 --> B4
    end

    A4 --> C
    B4 --> C

    subgraph Shared["共同的容器文件访问路径"]
        C["内部 Docker 容器"]
        D["MySQL"]
        E["gVisor Overlay"]
        F["只读 Lower Layer"]
        G["Gofer"]
        H["FUSE / distill-fs"]
        I["RAFS 镜像数据"]

        C --> D
        D --> E
        E --> F
        F --> G
        G --> H
        H --> I
    end

    style A4 fill:#f3f4f6,stroke:#9ca3af,color:#374151
    style B4 fill:#dcfce7,stroke:#16a34a,color:#166534
    style E fill:#fee2e2,stroke:#dc2626,stroke-width:3px,color:#991b1b
    style H fill:#ede9fe,stroke:#7c3aed,color:#5b21b6
```

[按需 Snapshotter 的挂载逻辑](https://github.com/inclusionAI/AKernel/blob/bc70a94b7d980d379b472ba142fb1772269b4f46/builder/image-bridge/pull.go#L105-L158) 会调整 Overlay 的 `lowerdir`。当只读下层来自 FUSE，且 Gofer 为每次打开提供独立句柄时，未包含修复的 gVisor 仍可能复用已失效的底层映射。排查时应核实 Worker 实际运行的 gVisor 版本是否包含 [PR #32](https://github.com/akernel-dev/gvisor/pull/32)。

**验证范围**　预注册模式下，RAFS v5 的 MySQL 首次健康启动次数从修复前的 40/60 提升到候选构建的 60/60。按需模式需要单独复验，不能沿用这组成功率。

## 八、使用 fileBackedTmpfsMounts 配置可写层

gVisor 需要独立的文件系统存放内层 Overlay 的 Upper 和 Work 目录。建议将 `fileBackedTmpfsMounts` 的目标路径与启动脚本中的 `$upper` 保持一致。按需拉取模式使用第三节的配置。预注册模式由 `runtime.sandbox_options()` 提供相应挂载。

```python
extra_config={
    "dind": True,
    "fileBackedTmpfsMounts": [
        {
            "target": "/var/lib/akernel-image-snapshots",
            "sizeMB": 4096,
        }
    ],
}
```

只读镜像与可写层分别来自以下路径。

```mermaid
flowchart TB
    MYSQL["MySQL 容器"]
    ROOT["容器合并后的根文件系统"]

    MYSQL --> ROOT

    ROOT --> OVERLAY["gVisor Overlay"]

    OVERLAY --> LOWER["Lower Layer<br/>只读镜像"]
    OVERLAY --> UPPER["Upper Layer<br/>容器写入"]
    OVERLAY --> WORK["Work Directory<br/>Overlay 工作目录"]

    LOWER --> RO["/opt/akernel-images"]

    UPPER --> TMPFS["/var/lib/akernel-image-snapshots"]
    WORK --> TMPFS

    TMPFS --> BACK["File-backed tmpfs"]
    BACK --> DISK["Worker Filestore"]

    RO --> DISTILL["OCI / distill-fs"]

    style LOWER fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style UPPER fill:#dcfce7,stroke:#16a34a,color:#166534
    style BACK fill:#fef3c7,stroke:#d97706,color:#92400e
    style DISK fill:#fef3c7,stroke:#d97706,color:#92400e
```

如果没有显式提供这个挂载，`start-docker` 会回退到创建普通 tmpfs。

| 配置                         | 可写层数据存储                    |
| ---------------------------- | --------------------------------- |
| 只设置 `storage_mb`          | Docker 可写层仍可能使用内存 tmpfs |
| 配置 `fileBackedTmpfsMounts` | 文件数据由 Worker Filestore 支撑  |

File-backed tmpfs 仍然可能使用内存作为页面缓存，但可以避免将整个 Docker 可写层全部建立在纯内存存储上。

官方文档还要求所有 `sizeMB` 之和严格小于 `storage_mb`。

## 九、Terminal-Bench 4.1 验收建议

以下优先级用于规划回归测试。先用原生 Docker 建立基线，再分别验证按需模式的 OCI 和 Nydus 路径。需要对照历史故障时，补跑预注册模式。

| 验证场景               | 优先级 | 目的               |
| ---------------------- | ------ | ------------------ |
| Native Docker          | P0     | 原生行为基线       |
| On-demand DinD + OCI   | P0     | 标准镜像使用方式   |
| On-demand DinD + Nydus | P0     | 镜像加速路径       |
| 预注册 DinD + OCI      | P1     | 历史兼容性回归     |
| 预注册 DinD + RAFS     | P1     | 历史故障复现与对照 |

建议按以下顺序验证 `live-database-cutover`，分别记录接入、镜像后端和业务结果。

1. **确认存储驱动。** 在 Sandbox 中执行 `docker info --format '{{.Driver}}'`，预期返回 `akernel`。
2. **确认镜像路径。** 使用原始 OCI 地址执行 `docker pull` 和 `docker run`。在 Worker 上核对镜像摘要、实际挂载类型和缓存记录。验证 Nydus 路径时，确认目标镜像根目录使用 `fuse.distill_fs`。仅凭拉取成功无法判断是否命中加速。
3. **验证文件映射。** 通过内部容器运行 [MySQL 故障分析中的最小复现程序](../gvisor-overlay-mmap-lifetime/)，确认关闭第一次打开的文件后，第二次映射仍能读取 `/etc/ld.so.cache`。
4. **验证启动稳定性。** 在两个 Worker 上各连续启动 MySQL 30 次，分别统计首次达到健康状态的次数和失败退出码。
5. **验证完整任务。** 运行 `live-database-cutover` 的 Oracle 和 Verifier，记录断言结果和得分。单独启动 MySQL 的成功率与完整任务的验证结果分开报告。
