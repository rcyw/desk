---
title: AKernel DinD 如何通过 OCI Referrers 复用 Nydus 镜像？
description: 跟踪两个 Sandbox 使用同一 OCI 镜像摘要启动的过程，看看 BuildKit Service 如何异步转换镜像，sandboxd 如何发现、校验并挂载 Nydus 产物。
kind: article
lang: zh-CN
publishedAt: '2026-12-23'
topics:
  - agent-infrastructure
projects:
  akernel:
    workType: architecture
    repositories: [sandboxd, buildkit-service]
    components: [images, build, storage]
sources:
  - label: 'BuildKit Service PR #49 · 按 OCI 摘要转换并发布 Nydus 产物'
    url: https://github.com/inclusionAI/buildkit-service/pull/49
    revision: 4c14cce7bf36674790f13401ff1f4e5c60e188c2
  - label: 'sandboxd PR #170 · 发现 Nydus 产物并在未命中时提交转换'
    url: https://github.com/inclusionAI/sandboxd/pull/170
    revision: 008d9a44c7596b0ae715060e43a9ab9ef69778fb
---

在 AKernel 的 Docker-in-Docker（DinD）环境里，两个 Sandbox 使用同一个 OCI 镜像摘要（digest），底层却可以分别挂载 OCI 和 Nydus 镜像。Docker 看到的始终是原始镜像，Agent、数据集、Dockerfile 和镜像引用都不用改。

如果受信仓库已启用 v2 自动转换，sandboxd 首次确认没有 Nydus 产物时，会直接使用 OCI，并异步向 BuildKit Service 提交转换请求。产物发布后，新建的 Sandbox 就可以通过 OCI Referrers 发现它，校验通过后按需读取 Nydus 数据。

本文按 [BuildKit Service #49 的合并版本 `4c14cce`](https://github.com/inclusionAI/buildkit-service/commit/4c14cce7bf36674790f13401ff1f4e5c60e188c2) 和 [sandboxd #170 的合并版本 `008d9a4`](https://github.com/inclusionAI/sandboxd/commit/008d9a44c7596b0ae715060e43a9ab9ef69778fb) 说明实现。图中的 `sha256:AAA`、`sha256:BBB` 是缩写，分别代表原始镜像和已发布的 Nydus 产物。

---

## 一、首先理解这两个 PR 解决了什么问题

假设用户需要运行一个 10 GB 的 Docker 镜像。

传统 OCI 镜像需要下载并解压镜像层，而 Nydus 支持按需读取镜像数据，可以减少 Sandbox 启动时需要下载的数据量。

这两个 PR 希望实现下面的效果。

```mermaid
flowchart TD
    A["用户使用同一个 Docker 镜像"] --> B["第一次创建 Sandbox"]
    B --> C["使用原始 OCI 镜像启动"]
    C --> D["Sandbox 正常运行"]

    C -.-> E["后台自动转换为 Nydus"]
    E --> F["Nydus 镜像准备完成"]

    A --> G["后续创建新 Sandbox"]
    G --> H["自动发现 Nydus 镜像"]
    F -.-> H
    H --> I["使用 Nydus 按需加载"]
    I --> J["Sandbox 启动，后续按需读取"]

    style C fill:#fff3cd,stroke:#d4a017,color:#333
    style E fill:#dbeafe,stroke:#2563eb,color:#333
    style F fill:#dcfce7,stroke:#16a34a,color:#333
    style I fill:#dcfce7,stroke:#16a34a,color:#333
    style J fill:#dcfce7,stroke:#16a34a,color:#333
```

整个过程对用户透明。

| 对比项               | 首次启动，尚未转换 | 新 Sandbox 启动，已命中有效产物 |
| -------------------- | ------------------ | ------------------------------- |
| 用户指定的镜像       | 原始 OCI           | 原始 OCI                        |
| Docker 看到的 digest | D                  | D                               |
| 实际使用的存储后端   | OCI                | Nydus                           |
| 镜像加载方式         | 常规拉取           | 按需加载                        |
| 是否需要修改 Agent   | 否                 | 否                              |
| 是否需要修改数据集   | 否                 | 否                              |
| 是否等待镜像转换完成 | 否                 | 否                              |

---

## 二、两个 PR 分别负责什么

整个系统主要涉及三个组件。

- **sandboxd** 负责发现和使用加速镜像。
- **BuildKit Service** 负责将原始镜像转换为加速镜像。
- **ACR** 负责存储原始镜像、加速镜像以及两者的关联关系。

```mermaid
flowchart TB
    subgraph User["用户层"]
        Agent["Agent / Dataset / Docker Compose"]
    end

    subgraph Runtime["运行时层"]
        SD["sandboxd<br/>PR #170"]
        OCI["OCI 存储后端"]
        NY["Nydus 存储后端"]
    end

    subgraph Build["镜像转换服务"]
        BK["BuildKit Service<br/>PR #49"]
        Worker["BuildKit Worker"]
    end

    subgraph Registry["香港 ACR"]
        Source["原始 OCI 镜像"]
        Ref["OCI Referrers"]
        Target["Nydus 镜像"]
    end

    Agent -->|"正常拉取镜像"| SD

    SD -->|"查询加速镜像"| Ref
    SD -->|"未命中"| OCI
    SD -->|"命中"| NY

    OCI --> Source
    NY --> Target

    SD -.->|"异步提交转换任务"| BK
    BK --> Worker
    Worker -->|"读取原始镜像"| Source
    BK -->|"发布转换产物"| Target

    Target -->|"subject"| Source
    Ref -.-> Target

    style SD fill:#dbeafe,stroke:#2563eb,color:#333
    style BK fill:#f3e8ff,stroke:#9333ea,color:#333
    style Source fill:#fff3cd,stroke:#d4a017,color:#333
    style Target fill:#dcfce7,stroke:#16a34a,color:#333
    style Ref fill:#fef3c7,stroke:#ca8a04,color:#333
```

| PR | 职责 | 角色 |
| --- | --- | --- |
| [BuildKit Service #49](https://github.com/inclusionAI/buildkit-service/pull/49) | 接收转换请求、去重、构建、发布、恢复 | 生产者 |
| [sandboxd #170](https://github.com/inclusionAI/sandboxd/pull/170) | 查询转换结果、校验、选择存储后端、异步触发转换 | 消费者 |

两边通过 ACR 中的 OCI Referrers 关联起来，sandboxd 无需持续轮询 BuildKit Service 的任务状态。

---

## 三、通过 OCI Referrers 关联两种镜像

这是理解本次技术方案最关键的地方。

### 3.1 原来基于 Tag 的方案

以使用 Tag 的镜像为例。

```text
registry.example.com/team/app:v1
```

之前的转换方式会创建一个带特殊后缀的 Tag。

```mermaid
flowchart LR
    subgraph ACR["ACR Repository"]
        T1["app:v1"]
        T2["app:v1_nydus_v3"]

        M1["OCI Manifest<br/>sha256:AAA"]
        M2["Nydus Manifest<br/>sha256:BBB"]

        T1 --> M1
        T2 --> M2
    end

    T1 -.->|"通过命名规则关联"| T2

    style M1 fill:#fff3cd,stroke:#d4a017,color:#333
    style M2 fill:#dcfce7,stroke:#16a34a,color:#333
```

这种方式对于明确使用 Tag 的镜像很方便。

用户也可以直接用 digest 固定镜像。

```text
registry.example.com/team/app@sha256:AAA
```

此时没有一个确定的源 Tag 可以追加 `_nydus_v3` 后缀，原有的发现机制就不适用了。

### 3.2 现在基于 OCI Referrers 的方案

OCI Referrers 允许一个独立的 manifest，通过 `subject` 指向另一个 manifest。

```mermaid
flowchart TB
    subgraph ACR["ACR Repository"]
        Tag["app:v1"]

        subgraph Original["原始 OCI 镜像"]
            M1["OCI Manifest<br/>sha256:AAA"]
            C1["OCI Config"]
            L1["OCI Layers"]
            M1 --> C1
            M1 --> L1
        end

        subgraph Converted["转换后的 Nydus 镜像"]
            M2["Nydus Manifest<br/>sha256:BBB"]
            C2["Nydus Config<br/>source-digest = sha256:AAA"]
            L2["Nydus Data Blobs"]
            Boot["RAFS v5 Bootstrap"]

            M2 --> C2
            M2 --> L2
            M2 --> Boot
        end

        Tag --> M1
        M2 ==>|"subject.digest = sha256:AAA"| M1

        Ref["OCI Referrers API"]
        Ref -.->|"发现关联产物"| M2
    end

    style M1 fill:#fff3cd,stroke:#d4a017,color:#333
    style M2 fill:#dcfce7,stroke:#16a34a,color:#333
    style Ref fill:#dbeafe,stroke:#2563eb,color:#333
    style Boot fill:#dcfce7,stroke:#16a34a,color:#333
```

下面只展示最终 Nydus manifest 中与关联有关的字段。`subject` 记录原始 manifest 的类型、摘要和字节数，示例中的大小仅作演示。实际产物还包含 Config 和非空的 Layers。

```json
{
  "artifactType": "application/vnd.akernel.nydus.v1",
  "subject": {
    "digest": "sha256:AAA",
    "mediaType": "application/vnd.oci.image.manifest.v1+json",
    "size": 1234
  }
}
```

sandboxd 可以通过原始镜像的 digest 查询关联产物。

```http
GET /v2/team/app/referrers/sha256:AAA
```

ACR 返回关联产物的描述符列表，sandboxd 再按候选 digest 读取并校验 manifest 和 Config。

**这个设计最大的好处是原始镜像完全不需要修改。**

- 原始 OCI manifest 不变。
- 原始 OCI digest 不变。
- 原始 Tag 不变。
- Nydus 使用独立的 manifest digest。
- digest 转换不再生成最终的 Nydus Tag。

### 3.3 一次转换中的三个 digest

把上图中的源镜像摘要 `sha256:AAA` 记作 `D`，最终产物摘要 `sha256:BBB` 记作 `N`。构建和发布之间还有一个临时产物，它的摘要记作 `A`。即使 Executor 开启了直推，按 digest 转换也会经过这个阶段。

```mermaid
flowchart LR
    Source["D · 原始镜像<br/>平台 Manifest"] -->|"Worker 执行 Solve"| Attempt["A · 临时产物<br/>durable-* Tag"]
    Attempt -->|"校验并写入 subject 和 artifactType"| Final["N · 最终产物<br/>按 digest 发布"]
    Final -.->|"subject.digest = D"| Source
    Client["sandboxd"] -->|"查询 D 的 Referrers"| Index["Registry"]
    Index -.->|"返回 N 的描述符"| Final

    style Source fill:#fff3cd,stroke:#d4a017,color:#333
    style Attempt fill:#dbeafe,stroke:#2563eb,color:#333
    style Final fill:#dcfce7,stroke:#16a34a,color:#333
```

| 摘要 | 对应的 manifest | BuildKit Service 何时记录 |
| --- | --- | --- |
| `D` | 原始镜像的单平台 manifest。多架构镜像先解析到目标平台，再提交该平台的 digest | Solve 前固定到任务的 `source_digest`，重试时沿用它 |
| `A` | Worker 通过私有 `durable-*` Tag 上传的临时 Nydus 产物 | 记录构建输出时写入 `execution_outputs.digest`，供发布器读取和校验 |
| `N` | 发布器在临时 manifest 上补入 `subject` 和 `artifactType` 后得到的独立产物 | 发送 PUT 前将最终摘要存入任务的 `referrer_digest`，供丢失回执时核实 |

增加这两个字段会改变 manifest 的字节内容，所以 `A` 和 `N` 不同。发布器向同一仓库发送 `PUT /v2/<repo>/manifests/<N>`。如果回执丢失，它会先查 `D` 的 Referrers。即使临时产物 `A` 已被清理，只要能找到并校验 `N`，就能确认本次写入。详见[发布与回读逻辑](https://github.com/inclusionAI/buildkit-service/blob/4c14cce7bf36674790f13401ff1f4e5c60e188c2/cmd/buildctl-daemon/conversion_referrer.go#L151-L230)。

---

## 四、第一次创建 Sandbox 的完整流程

假设 ACR 中目前只有原始 OCI 镜像，sandboxd 已按第七章配置受信仓库和 v2 自动转换。

```mermaid
sequenceDiagram
    autonumber

    participant U as 用户 / Agent
    participant D as Sandbox 内 Docker
    participant S as sandboxd
    participant R as ACR
    participant B as BuildKit Service
    participant W as BuildKit Worker

    U->>D: docker pull app@sha256:AAA
    D->>S: 请求镜像
    S->>R: 获取原始镜像元数据
    R-->>S: OCI Manifest AAA

    S->>R: 查询 Referrers AAA
    R-->>S: 没有 Nydus 产物

    par Sandbox 启动路径
        S->>R: 拉取原始 OCI 镜像
        R-->>S: OCI Layers
        S-->>D: 提供 OCI 存储后端
        D-->>U: Sandbox 可以运行
    and 后台异步转换
        S->>B: POST /v2/conversions
        B-->>S: HTTP 202 Accepted
        B->>W: 调度转换任务
        W->>R: 读取原始 OCI 镜像
        W->>W: 转换为 Nydus RAFS v5
        W->>R: 上传私有转换产物
        B->>R: 发布带 subject 的最终 manifest
        B->>R: 回读 Referrers 确认发布
        R-->>B: Nydus 产物可发现
    end
```

这里有一个非常重要的设计原则。

**镜像转换不阻塞首次 Sandbox 启动。**

即使 BuildKit Service 暂时不可用、转换失败或者任务正在排队，当前 Sandbox 仍然可以继续使用原始 OCI 镜像。

---

## 五、第二次创建 Sandbox 的完整流程

转换已经完成后，另一个新 Sandbox 再次使用相同的镜像。

```mermaid
sequenceDiagram
    autonumber

    participant U as 用户 / Agent
    participant D as Sandbox 内 Docker
    participant S as sandboxd
    participant R as ACR
    participant N as Nydus / distill_fs

    U->>D: docker pull app@sha256:AAA
    D->>S: 请求相同镜像

    S->>R: 获取原始镜像元数据
    R-->>S: OCI Manifest AAA

    S->>R: 查询 Referrers AAA
    R-->>S: 返回 Nydus Manifest BBB 的描述符

    S->>R: 获取 Manifest 和 Config
    R-->>S: 返回 Nydus 元数据

    S->>S: 校验 subject、平台、标签和 RAFS 版本

    S->>N: 使用 Nydus BBB 创建挂载
    N->>R: 获取 Bootstrap
    R-->>N: 返回文件系统元数据

    N-->>S: 挂载就绪
    S-->>D: 保留原始 OCI 镜像身份
    D-->>U: Sandbox 启动完成

    Note over U,N: Sandbox 开始执行实际任务

    U->>N: 读取文件
    N->>R: 按需请求数据块
    R-->>N: 返回所需数据
    N-->>U: 返回文件内容
```

这一次不需要再请求 BuildKit Service。

Docker 仍然认为自己使用的是原始镜像 `sha256:AAA`，底层实际使用的是 Nydus 产物 `sha256:BBB`。

---

## 六、BuildKit Service #49 的内部架构

接下来单独展开生产者这一侧。

```mermaid
flowchart TB
    subgraph Clients["转换请求来源"]
        S1["sandboxd 1"]
        S2["sandboxd 2"]
        S3["sandboxd N"]
    end

    subgraph Service["BuildKit Service"]
        E1["Entry 1"]
        E2["Entry 2"]

        Check["请求校验与仓库授权"]
        Dedup["按镜像引用进行在途任务去重"]

        DB[("PostgreSQL<br/>任务与执行状态")]

        EX["Executor<br/>任务调度与恢复"]
        Verify["检查已有 Referrers"]
        Publish["Publisher<br/>生成并发布最终 Manifest"]
    end

    subgraph Workers["BuildKit Worker Pool"]
        W1["Worker 1"]
        W2["Worker 2"]
        W3["Worker N"]
    end

    subgraph Registry["ACR"]
        OCI["原始 OCI 镜像"]
        Temp["durable-* 临时产物"]
        Final["最终 Nydus Manifest"]
        Ref["Referrers API"]
    end

    S1 --> E1
    S2 --> E2
    S3 --> E1

    E1 --> Check
    E2 --> Check
    Check --> Dedup
    Dedup --> DB

    DB --> EX
    EX --> Verify
    Verify --> Ref

    Verify -->|"命中有效产物"| Reuse["复用并结束任务"]
    Verify -->|"确认未命中"| Select["选择一个可用的 Worker"]
    Select -.-> W1
    Select -.-> W2
    Select -.-> W3

    W1 --> Temp
    W2 --> Temp
    W3 --> Temp

    W1 -.-> OCI
    W2 -.-> OCI
    W3 -.-> OCI

    Temp --> Publish
    Publish --> Final
    Publish -->|"确认发布结果"| Ref
    Publish -->|"记录任务状态"| DB

    Final -->|"subject"| OCI

    style DB fill:#f3e8ff,stroke:#9333ea,color:#333
    style Dedup fill:#dbeafe,stroke:#2563eb,color:#333
    style OCI fill:#fff3cd,stroke:#d4a017,color:#333
    style Final fill:#dcfce7,stroke:#16a34a,color:#333
    style Publish fill:#dcfce7,stroke:#16a34a,color:#333
```

### 6.1 并发请求如何去重

假设同时启动 100 个 Sandbox，使用的都是同一个尚未转换的镜像。

如果没有去重，可能触发 100 次重复转换。

最新版本将去重放在任务入口，通过共享 PostgreSQL 协调。

```mermaid
flowchart TB
    A["100 个 Sandbox<br/>请求相同镜像"] --> B["Entry A<br/>Scope A"]
    A --> C["Entry B<br/>Scope B"]

    B --> K["计算统一的去重 Key"]
    C --> K

    K --> Key["Registry API Host<br/>+ Repository<br/>+ Tag 或 Digest"]

    Key --> DB[("共享 PostgreSQL")]

    DB --> Q{"是否已有在途任务？"}

    Q -->|"没有"| Create["创建一个转换任务"]
    Q -->|"有"| Scope{"是否同一 Scope？"}

    Scope -->|"是"| ID["返回已有 Build ID"]
    Scope -->|"否"| Accepted["返回 202 Accepted<br/>不暴露其他 Scope 的 ID"]

    Create --> Solve["执行一次 Solve"]
    Solve --> Publish["发布 Nydus 产物"]

    style DB fill:#f3e8ff,stroke:#9333ea,color:#333
    style Create fill:#dbeafe,stroke:#2563eb,color:#333
    style Solve fill:#dcfce7,stroke:#16a34a,color:#333
    style Publish fill:#dcfce7,stroke:#16a34a,color:#333
```

这里的 Scope 可以理解为 BuildKit Service 的逻辑任务隔离域。

不同 Scope 可以共享同一个 PostgreSQL，同时保留各自的任务可见性。Tag 和 digest 分别去重，即使它们此刻指向同一份内容。转换任务从入口到发布结束共用一个在途任务键，普通分阶段构建仍保留发布目标锁。

### 6.2 转换任务如何恢复

Executor 在 Solve 前和发布前都会检查 Referrers。只有完整查询确认没有 Nydus 候选时才继续写入。查询失败、索引不完整或所有候选都无效时，服务会停止本次写入。

```mermaid
flowchart TD
    A["接收转换任务"] --> B["检查已有 Referrers"]

    B -->|"已有有效产物"| Success["任务成功"]
    B -->|"未命中"| C["执行 Nydus 转换"]

    C --> D["上传并记录临时产物 A"]
    D --> Check{"发布前复查 Referrers"}
    Check -->|"已有有效产物"| Success
    Check -->|"确认未命中"| E["校验 A 并生成最终 Manifest"]
    E --> F["持久化最终 digest N"]
    F --> G["按 N 发送 Manifest PUT"]

    G -->|"写入成功"| H["回读 Referrers"]
    G -->|"首次明确返回 401 / 403"| Fail["任务失败，允许重新提交"]
    G -->|"超时或丢失回执"| Recovery["进入恢复流程"]

    H -->|"找到有效产物"| Success
    H -->|"暂时不可见"| Recovery

    Recovery --> I{"能否确认有效产物？"}

    I -->|"可以"| Success
    I -->|"不能"| J{"是否超过恢复期限？"}

    J -->|"未超过"| Retry["继续核实<br/>仅在任务截止前按条件重试 PUT"]
    Retry --> Recovery

    J -->|"已超过"| Expire["结束旧任务"]
    Expire --> New["允许后续请求重新提交"]

    style Success fill:#dcfce7,stroke:#16a34a,color:#333
    style Fail fill:#fee2e2,stroke:#dc2626,color:#333
    style Recovery fill:#fef3c7,stroke:#ca8a04,color:#333
    style Expire fill:#f3e8ff,stroke:#9333ea,color:#333
```

回读时，如果找到另一个通过校验的产物，任务可以直接复用它并返回成功。只有在发送后实际发现本次记录的 `N`，服务才会把自己的输出标记为 `verified`。下表概括了[发布恢复的边界](https://github.com/inclusionAI/buildkit-service/blob/4c14cce7bf36674790f13401ff1f4e5c60e188c2/docs/zh-CN/distributed-daemon.md#L42-L48)。

| 故障场景 | 恢复方式 |
| --- | --- |
| Executor 在转换过程中退出 | 通过数据库中的任务及租约状态恢复 |
| 私有产物已上传，Executor 崩溃 | 检查已有私有产物并接管 |
| 首次 PUT 明确返回 401/403 | 任务失败，允许重新提交 |
| 首次 PUT 的结果不明，重试时才收到拒绝 | 首次请求仍可能已写入，继续核实结果 |
| 回执丢失或索引延迟可见 | 重查 Referrers。对处于 `sending` 的任务，截止后最多再核实 45 秒，期间只查询、不再发送 PUT |
| 原 Scope 已离线 | 相同请求再次到达时可以回收过期任务。若仍在等待 PUT 确认，先返回 HTTP 503 和 `Retry-After` |

---

## 七、sandboxd #170 如何决定使用 OCI 还是 Nydus

### 7.1 配置发现和自动转换

**可以先让 sandboxd 复用已有产物，再开启自动转换。** 下表针对已配置 Nydus 客户端、按 digest 首次拉取的 DinD 镜像链。请求需使用 DinD 配置的私有 Registry，仓库名须与 `digest_referrer_repositories` 中的完整名称精确匹配。Docker Hub 和 managed build 不进入此流程。私有仓库的显式 Tag 仍走原有的 `_nydus_v3` 查询路径。

| 仓库在受信列表中 | `enabled` | `buildkit_api_version` | 查询 Referrers 并复用有效产物 | 确认未命中后可异步提交 digest |
| --- | --- | --- | --- | --- |
| 否（默认列表为空） | 任意 | v1 或 v2 | 否 | 否 |
| 是 | `false`（默认） | v1 或 v2 | 是 | 否 |
| 是 | `true` | v1（默认） | 是 | 否 |
| 是 | `true` | v2 | 是 | 是 |

下例假设 DinD 的 Registry 已配置为 `registry.example.com`。仅需发现已有产物时，保留受信仓库列表并将 `enabled` 设为 `false` 即可。Tag 自动转换也依赖这个开关。若需保留 Tag 自动转换，同时只查询已有的 digest 产物，可使用 `enabled = true` 和 v1。

```toml
[plugin.image.conversion]
digest_referrer_repositories = ["registry.example.com/team/app"]
enabled = true
buildkit_api_version = "v2"
buildkit_endpoint = "https://buildkit.example.com"
buildkit_token_file = "/etc/sandboxd/buildkit/token"
```

启用提交时需要可用的 BuildKit Service 根地址和可读的令牌文件。上例中的 [转换队列](https://github.com/inclusionAI/sandboxd/blob/008d9a44c7596b0ae715060e43a9ab9ef69778fb/pkg/imagemanager/conversion/queue.go#L55-L133) 会在根地址后拼接 `/v2/conversions`。队列满或重复请求被抑制时，本次 OCI 启动仍会继续。

Registry 需要原生支持 OCI 1.1 Referrers，并保留无标签的最终产物。`subject` 只能表明关联的源镜像，无法验证发布者身份，因此应仅将写入权限受控的仓库列为受信仓库。

### 7.2 区分未命中和查询失败

```mermaid
flowchart TD
    Start["DinD 准备挂载镜像链"] --> A{"是否已记录后端？"}

    A -->|"是"| Existing["继续使用原有后端"]
    A -->|"否"| C{"镜像引用方式"}

    C -->|"Tag"| Tag["原有 _nydus_v3 查询逻辑"]
    C -->|"Digest"| B{"允许在该仓库查询 Referrers？"}
    B -->|"否"| Original["沿用原有镜像处理逻辑"]
    B -->|"是"| Ref["查询 OCI Referrers"]

    Ref --> Result{"查询结果"}

    Result -->|"完整列表且无候选"| OCI["使用 OCI"]
    Result -->|"存在 Nydus 候选"| Validate["依次校验候选产物"]
    Result -->|"查询失败或列表不完整"| Error["探测异常"]

    Validate --> Valid{"是否存在有效候选？"}

    Valid -->|"是"| Nydus["使用 Nydus"]
    Valid -->|"全部无效"| Error

    Error --> Fallback{"是否开启 OCI 回退？"}

    Fallback -->|"是"| FallbackOCI["使用 OCI<br/>不提交转换"]
    Fallback -->|"否"| Failed["返回错误"]

    OCI -.->|"已开启 V2 自动转换"| Submit["异步提交转换"]

    OCI --> Bind["先记录存储后端，再绑定"]
    Nydus --> Bind
    FallbackOCI --> Bind

    style OCI fill:#fff3cd,stroke:#d4a017,color:#333
    style FallbackOCI fill:#fff3cd,stroke:#d4a017,color:#333
    style Nydus fill:#dcfce7,stroke:#16a34a,color:#333
    style Submit fill:#dbeafe,stroke:#2563eb,color:#333
    style Failed fill:#fee2e2,stroke:#dc2626,color:#333
```

| 情况 | 使用后端 | 是否触发转换 |
| --- | --- | --- |
| 完整有效的列表为空，或仅含签名等其他类型的产物 | OCI | 满足 7.1 的 v2 提交条件时可入队 |
| 有一个或多个候选通过校验 | 按 Registry 返回顺序使用首个有效 Nydus | 否 |
| Registry 返回 403/503 | 根据回退配置处理 | 否 |
| Referrers 列表不完整 | 根据回退配置处理 | 否 |
| 所有候选均校验失败 | 根据回退配置处理 | 否 |

探测失败时，sandboxd 默认返回错误。在 `[plugin.dind]` 或对应的 managed DinD profile 中设置 `oci_fallback_on_nydus_error = true`，可以在请求仍有效时回退到 OCI。这个开关只处理后端选择阶段的探测错误。一旦记录了后端，挂载失败时会保留该选择供重试。

### 7.3 Checkpoint 恢复时如何保留后端

sandboxd 按镜像集合和镜像链保存 [`DinDMount`](https://github.com/inclusionAI/sandboxd/blob/008d9a44c7596b0ae715060e43a9ab9ef69778fb/pkg/imagemanager/api/dind.go#L20-L57)。`Source` 是原始镜像引用，`Backend` 是实际挂载的镜像引用。下表用 `app@D` 和 `app@N` 简写同一仓库下的完整 digest 引用。

```mermaid
sequenceDiagram
    participant A as Sandbox A
    participant S as sandboxd
    participant B as BuildKit Service
    participant C as Sandbox B

    A->>S: 首次拉取 app@D，确认未命中
    S-->>A: 绑定 OCI，Source = app@D，Backend = app@D

    S->>B: 异步提交转换
    B->>B: 转换完成并发布 Nydus

    Note over A: 继续使用 OCI 后端

    C->>S: 新集合首次拉取 app@D，校验通过
    S-->>C: 绑定 Nydus，Source = app@D，Backend = app@N

    Note over A,C: 两个 Sandbox 使用相同镜像身份

    A->>S: 从 Checkpoint 恢复
    S-->>A: 重新绑定 app@D，继续使用 OCI
    C->>S: 从 Checkpoint 恢复
    S-->>C: 重新绑定 app@N，继续使用 Nydus
```

| 保存 Checkpoint 时的状态 | `Source` | `Backend` | 恢复后的行为 |
| --- | --- | --- | --- |
| Sandbox A 已挂载 OCI | `app@D` | `app@D` | 重新绑定 OCI，即使此时已能发现 Nydus |
| Sandbox B 已挂载 Nydus | `app@D` | `app@N` | 重新绑定指定的 `N`，即使索引中又出现其他候选 |
| 只解析过镜像，尚未挂载 | `app@D` | 空 | 先恢复源引用和发现提示，首次使用时再选择后端 |

为什么要区分“已选后端”和“已挂载”？[准备挂载时](https://github.com/inclusionAI/sandboxd/blob/008d9a44c7596b0ae715060e43a9ab9ef69778fb/pkg/imagemanager/api/dind.go#L97-L139)，sandboxd 先保存 `Backend` 并设置 `Pending = true`，绑定成功后才清除 `Pending`。如果中途被打断，同一集合内的重试会沿用已记录的后端。

[制作 Checkpoint 时](https://github.com/inclusionAI/sandboxd/blob/008d9a44c7596b0ae715060e43a9ab9ef69778fb/internal/server/managed_lifecycle.go#L151-L181)，sandboxd 会检查 `Pending` 记录的实际挂载点。已经挂载就保留 `Backend`，尚未挂载则只保存 `Source` 和适用的 `Tag` 或 `Referrers` 提示。[恢复时](https://github.com/inclusionAI/sandboxd/blob/008d9a44c7596b0ae715060e43a9ab9ef69778fb/internal/server/managed_runtime.go#L511-L527)，有 `Backend` 的镜像链会立即重新绑定。没有 `Backend` 的镜像链等到首次使用时，才根据保存的提示和当前节点的受信配置决定是否查询 Referrers。

---

## 八、为什么最终允许多个 Nydus Manifest 共存

这是本次 Review 过程中比较重要的一次架构调整。

在分布式环境下，即使已经做了任务去重，仍然可能因为延迟写入、Registry 索引滞后等原因，产生多个有效的 Nydus 产物。

最终方案允许这些产物共存。

```mermaid
flowchart TB
    subgraph ACR["ACR"]
        OCI["原始 OCI Manifest<br/>sha256:AAA"]

        N1["Nydus Manifest 1<br/>sha256:BBB"]
        N2["Nydus Manifest 2<br/>sha256:CCC"]
        N3["异常 Manifest<br/>sha256:DDD"]

        N1 -->|"subject"| OCI
        N2 -->|"subject"| OCI
        N3 -->|"subject"| OCI
    end

    SD["sandboxd"] --> Ref["查询 Referrers AAA"]

    Ref --> List["候选列表<br/>DDD、BBB、CCC"]

    List --> Check1["检查 DDD"]
    Check1 -->|"校验失败"| Check2["检查 BBB"]
    Check2 -->|"校验通过"| Use["使用 BBB 启动 Sandbox"]

    style OCI fill:#fff3cd,stroke:#d4a017,color:#333
    style N1 fill:#dcfce7,stroke:#16a34a,color:#333
    style N2 fill:#dcfce7,stroke:#16a34a,color:#333
    style N3 fill:#fee2e2,stroke:#dc2626,color:#333
    style Use fill:#dcfce7,stroke:#16a34a,color:#333
```

[sandboxd 的候选校验](https://github.com/inclusionAI/sandboxd/blob/008d9a44c7596b0ae715060e43a9ab9ef69778fb/pkg/imagemanager/nydus/referrers.go#L22-L88) 涵盖以下信息。

- Manifest digest 和大小。
- ArtifactType。
- Subject 是否关联原始镜像。
- Config 中的 `io.akernel.nydus.source-digest` 标签是否等于 `D`。
- OS 和 CPU Architecture。
- Nydus Bootstrap 标记及 RAFS v5 版本。

[sandboxd #170 的合并前验证](https://github.com/inclusionAI/sandboxd/pull/170) 在隔离的 Zot 仓库中为同一源镜像放入两份不同的 RAFS v5 产物，解析器成功选中一个有效 digest。[对应测试](https://github.com/inclusionAI/sandboxd/blob/008d9a44c7596b0ae715060e43a9ab9ef69778fb/pkg/imagemanager/api/dind_referrers_test.go#L33-L139) 还覆盖了第一个候选无效、后续候选有效，以及所有候选都无效的情况。

这个方案降低了生产者对严格全局唯一性的依赖，也提高了消费侧面对重复产物时的可用性。

---

## 九、放到 AKernel 整体架构中看

结合 AKernel 的生产使用场景，这两个 PR 最终形成下面的架构。

```mermaid
flowchart TB
    subgraph Business["业务层"]
        Agent["AI Agent"]
        Dataset["Benchmark Dataset"]
        Compose["Docker Compose"]
        Verifier["Verifier / Oracle"]
    end

    subgraph AKernel["AKernel"]
        Controller["Sandbox 调度与生命周期管理"]

        subgraph Node["AKernel Node"]
            Sandboxd["sandboxd #170"]
            Manager["Image Manager"]
            OCIBackend["OCI Backend"]
            NydusBackend["Nydus / distill_fs"]

            subgraph Sandbox["Sandbox Runtime"]
                Docker["DinD / Docker"]
                Env["Environment Container"]
                Verify["Verifier Container"]
            end
        end
    end

    subgraph BuildCluster["BuildKit 集群"]
        Entry["BuildKit Service #49"]
        PG[("PostgreSQL")]
        Executor["Executor"]
        Workers["BuildKit Workers"]
    end

    subgraph ACR["香港 ACR"]
        Original["OCI Images"]
        Ref["OCI Referrers"]
        Nydus["Nydus Artifacts"]
    end

    Agent --> Controller
    Dataset --> Controller
    Controller --> Sandboxd

    Compose --> Docker
    Docker --> Env
    Docker --> Verify
    Verifier --> Verify

    Sandboxd --> Manager
    Docker -->|"镜像拉取"| Manager

    Manager -->|"查询"| Ref
    Manager --> OCIBackend
    Manager --> NydusBackend

    OCIBackend --> Original
    NydusBackend -->|"按需读取"| Nydus

    Manager -.->|"异步转换请求"| Entry

    Entry --> PG
    PG --> Executor
    Executor --> Workers

    Workers -->|"读取"| Original
    Executor -->|"发布"| Nydus

    Nydus -->|"subject"| Original
    Ref -.-> Nydus

    style Sandboxd fill:#dbeafe,stroke:#2563eb,color:#333
    style Entry fill:#f3e8ff,stroke:#9333ea,color:#333
    style PG fill:#f3e8ff,stroke:#9333ea,color:#333
    style Original fill:#fff3cd,stroke:#d4a017,color:#333
    style Nydus fill:#dcfce7,stroke:#16a34a,color:#333
    style NydusBackend fill:#dcfce7,stroke:#16a34a,color:#333
    style Ref fill:#fef3c7,stroke:#ca8a04,color:#333
```

这张图是整体逻辑架构，省略了具体的网络代理、挂载和部分控制面组件。

---

## 十、这套架构最终带来的价值

### 10.1 同一道 Oracle 任务，两轮验证

团队在隔离仓库中用 `mvcc-lsm-compaction` 跑了两轮 Oracle。环境容器和验证容器各自使用的源镜像在两轮间保持一致，Agent 和数据集的哈希值也没有变化。[sandboxd #170](https://github.com/inclusionAI/sandboxd/pull/170) 将这组结果列为早期端到端验证。

| 轮次 | 环境容器（Environment） | 验证容器（Verifier） | 通过用例 | Reward |
| --- | --- | --- | --- | --- |
| 第一轮，尚未命中 | OCI | OCI | 15/15 | 1.0 |
| 第二轮，新 Sandbox 命中已发布产物 | Nydus | Nydus | 15/15 | 1.0 |

两轮结果说明，在这道任务和这组镜像上，切换后端后仍能通过同一套验证。该记录没有给出启动耗时、网络流量或磁盘占用的对照数据，无法据此量化加速幅度。第八章单独列出了最终提交对多候选选择的验证。

### 10.2 后续任务如何共享转换结果

多轮 Benchmark 可以反复使用同一组基础镜像。只要新集合能发现并校验同一仓库里的产物，即使任务调度到另一个节点，也可以直接使用它。

```mermaid
flowchart LR
    A["第一轮任务<br/>OCI"] --> B["后台自动转换"]
    B --> C["ACR 持久化 Nydus 产物"]

    C --> D["第二轮任务<br/>Nydus"]
    C --> E["第三轮任务<br/>Nydus"]
    C --> F["其他节点任务<br/>Nydus"]
    C --> G["后续 Benchmark<br/>Nydus"]

    style A fill:#fff3cd,stroke:#d4a017,color:#333
    style B fill:#dbeafe,stroke:#2563eb,color:#333
    style C fill:#f3e8ff,stroke:#9333ea,color:#333
    style D fill:#dcfce7,stroke:#16a34a,color:#333
    style E fill:#dcfce7,stroke:#16a34a,color:#333
    style F fill:#dcfce7,stroke:#16a34a,color:#333
    style G fill:#dcfce7,stroke:#16a34a,color:#333
```

| 维度       | 带来的价值                                               |
| ---------- | -------------------------------------------------------- |
| 启动性能   | Nydus 可按需加载，启动前所需的传输量取决于实际访问的数据 |
| 用户透明性 | 无需修改 Agent、Dataset、Dockerfile                      |
| 镜像一致性 | 保留原始 OCI digest 和 Docker 镜像身份                   |
| 跨节点复用 | 转换产物存储在 ACR，其他节点可以直接发现                 |
| 可用性     | 首次未命中继续使用 OCI，转换异步进行                     |
| 扩展性     | 多入口通过 PostgreSQL 实现任务去重                       |
| 兼容性     | 原有 Tag 转换路径继续保留                                |
| 灰度能力   | 按受信仓库开启，默认关闭                                 |

**Docker 继续使用原始镜像身份，sandboxd 为每个镜像集合选择挂载后端。** 开启 v2 自动转换后，首次确认未命中时可以异步生成 Nydus 产物。后续新集合可复用通过校验的产物，已经挂载的镜像链在恢复后沿用原来的后端。
