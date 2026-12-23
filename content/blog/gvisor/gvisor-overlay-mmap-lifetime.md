---
title: MySQL 为什么偶发启动崩溃？追踪 gVisor Overlay 的 mmap 引用生命周期
description: 从 RAFS v5 镜像中的 MySQL 退出码 139 出发，追踪文件关闭后缓存映射为何失效、修复如何保留底层引用，以及升级运行时对旧快照的影响。
kind: article
lang: zh-CN
publishedAt: '2026-12-22'
topics:
  - linux-systems
projects:
  akernel:
    workType: debugging
    repositories: [gvisor, akernel, sandboxd]
    components: [runtime, storage]
sources:
  - label: 'AKernel Issue #238 · MySQL 启动故障与验证结果'
    url: https://github.com/inclusionAI/AKernel/issues/238
  - label: 'akernel-dev/gvisor PR #32 · Overlay 映射引用修复'
    url: https://github.com/akernel-dev/gvisor/pull/32
    revision: a850a1b65ee4f2f83139e320ef2c5bde252daa46
  - label: AKernel gVisor 发布说明
    url: https://github.com/akernel-dev/gvisor/releases/tag/release-20261012.0-akernel.11
    revision: release-20261012.0-akernel.11
---

同一个 MySQL 镜像，在两个运行 runsc 的节点上用 OCI 格式启动，60 次全部成功。换成 RAFS v5 后，20 次启动以退出码 139 结束。为什么换了镜像格式，崩溃的却是数据库进程？

本文从 [AKernel Issue #238](https://github.com/inclusionAI/AKernel/issues/238) 的现场记录出发，沿着文件描述符和内存映射追踪到 [AKernel 的 gVisor 分支 PR #32](https://github.com/akernel-dev/gvisor/pull/32)。修复已随 `release-20261012.0-akernel.11` 发布，实际部署还要核对 sandboxd 使用的运行时版本。

## 一、这个 PR 解决了什么问题？

**gVisor 缓存了一个文件的内存映射对象，却过早释放了这个对象依赖的底层文件资源，导致后续访问该文件的进程可能发生段错误（Segmentation Fault）。**

下表比较打包基线与修复候选构建。启动次数只统计 MySQL 首次达到健康状态的结果，完整任务另看验收结果。

| 测试场景 | 修复前 | 修复后 |
| --- | --: | --: |
| OCI 镜像启动 MySQL | 60/60 | 60/60 |
| RAFS v5 镜像启动 MySQL | 40/60 | 60/60 |
| RAFS v5 启动成功率 | 66.7% | 100% |
| Terminal-Bench 的 `live-database-cutover` 用例 | 曾因启动失败而中断 | 两种格式的验收得分均为 1.0 |

但这个问题并不局限于 MySQL。其他程序只要触发相同的文件映射生命周期问题，理论上也可能遇到类似的崩溃。

## 二、问题是在什么环境下发现的？

### 2.1 Terminal-Bench 是什么？

Terminal-Bench 是一个用于评估 AI Agent 在真实终端环境下完成复杂任务能力的基准测试。

例如，我们遇到问题的这个任务叫：

`live-database-cutover`

它涉及数据库在线切换，需要启动 MySQL、PostgreSQL、Redis 等多个服务。

正常情况下，测试流程大致如下。

```mermaid
flowchart TD
    A[创建 Sandbox] --> B[启动 Docker Compose]
    B --> C[启动 MySQL]
    B --> D[启动 PostgreSQL]
    B --> E[启动 Redis]
    C --> F[等待所有依赖服务健康]
    D --> F
    E --> F
    F --> G[执行 Oracle 标准解答]
    G --> H[执行 Verifier 验证]
    H --> I[获得测试结果]

    C -->|异常退出 139| J[任务提前失败]

    style J fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style I fill:#dcfce7,stroke:#16a34a,color:#166534
```

问题发生在非常早的阶段。

**甚至还没有开始执行实际的数据库切换任务，MySQL 就已经崩溃了。**

因此我们首先需要解决的是运行环境兼容性问题。

### 2.2 AKernel Standalone DinD 是什么？

先认识几个相关组件。

| 组件       | 作用                                            |
| ---------- | ----------------------------------------------- |
| AKernel    | 提供和管理 Sandbox                              |
| sandboxd   | 负责 Sandbox 的运行时管理                       |
| gVisor     | 在用户态实现 Linux 内核接口，提供隔离能力       |
| runsc      | gVisor 提供的容器运行时                         |
| DinD       | Docker in Docker，在一个隔离环境内部运行 Docker |
| distill-fs | 为镜像文件提供文件系统访问能力                  |
| RAFS       | 一种面向容器镜像的只读文件系统格式              |
| OverlayFS  | 将多个文件系统层合并成一个统一的文件系统视图    |

我们的测试环境可以简化成下面这样。

```mermaid
flowchart TB
    A[AKernel Standalone] --> B[sandboxd]
    B --> C[gVisor / runsc Sandbox]

    subgraph Sandbox内部
        C --> D[Docker Daemon]
        D --> E[MySQL 容器]
        D --> F[PostgreSQL 容器]
        D --> G[Redis 容器]

        E --> H[Overlay 文件系统]
        H --> I[可写层 Upper]
        H --> J[只读镜像层 Lower]
    end

    J --> K[distill-fs]
    K --> L[RAFS v5 镜像数据]

    style H fill:#fef3c7,stroke:#d97706,color:#92400e
    style J fill:#dbeafe,stroke:#2563eb,color:#1e40af
```

本次问题就发生在 **gVisor 实现的 Overlay 文件系统与底层文件映射对象的交互过程中**。

## 三、为什么文件系统会导致进程崩溃？

要理解这个问题，需要先了解三个 Linux 基础概念。

### 3.1 什么是文件描述符 FD？

当程序需要读取一个文件时，可以通过 `open()` 打开它。

```c
int fd = open("/etc/ld.so.cache", O_RDONLY);
```

假设返回值是 `3`。

那么程序后续就可以通过这个数字访问文件。

```c
read(fd, buffer, 4096);
```

使用结束后关闭它。

```c
close(fd);
```

这里的 `3` 就是文件描述符（File Descriptor，简称 FD）。

可以将它理解成程序访问文件时使用的一个编号。

```mermaid
flowchart LR
    A[应用程序] --> B[FD 3]
    B --> C[打开文件描述对象]
    C --> D["/etc/ld.so.cache"]
```

需要特别注意，同一个文件可以被多次独立打开。

```c
int fd1 = open("/etc/ld.so.cache", O_RDONLY);
int fd2 = open("/etc/ld.so.cache", O_RDONLY);
```

虽然它们访问的是同一个文件，但两次 `open()` 会产生两个独立的打开文件描述对象。

```mermaid
flowchart LR
    A[FD 3] --> B[打开文件对象 A]
    C[FD 4] --> D[打开文件对象 B]

    B --> E["/etc/ld.so.cache"]
    D --> E

    style B fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style D fill:#dcfce7,stroke:#16a34a,color:#166534
```

正常情况下，关闭 FD 3，不应该影响 FD 4。

这正是本次 Bug 违反的一个基本预期。

---

### 3.2 什么是 mmap？

除了通过 `read()` 读取文件，Linux 还支持另一种访问文件的方式，叫做 `mmap()`，也就是内存映射。

传统读取方式：

```c
char buffer[4096];

read(fd, buffer, 4096);

printf("%c", buffer[8]);
```

使用 mmap：

```c
char *p = mmap(
    NULL,
    4096,
    PROT_READ,
    MAP_PRIVATE,
    fd,
    0
);

printf("%c", p[8]);
```

它允许程序像访问内存一样访问文件内容。

```mermaid
flowchart LR
    subgraph 应用程序虚拟内存
        A["p[0]"]
        B["p[8]"]
        C["p[4095]"]
    end

    subgraph 文件内容
        D[第 0 个字节]
        E[第 8 个字节]
        F[第 4095 个字节]
    end

    A -.映射.-> D
    B -.映射.-> E
    C -.映射.-> F
```

大量常见程序都会使用 mmap，例如：

- 动态链接器
- MySQL
- Python
- Java
- 数据库引擎
- 共享动态库加载器

因此 mmap 是非常基础的系统能力。

### 3.3 为什么 mmap 成功了，访问时仍然可能崩溃？

这是理解本次问题的关键。

**mmap 成功并不意味着文件内容已经全部加载到物理内存中。**

Linux 通常采用按需加载机制。

当程序调用 mmap 时，系统可以先建立虚拟地址与文件之间的映射关系。等程序真正访问某个尚未加载的页面时，再去读取文件内容。

这个过程叫做缺页异常（Page Fault）。

```mermaid
sequenceDiagram
    participant App as 应用程序
    participant MM as 内存管理系统
    participant FS as 文件系统
    participant File as 底层文件

    App->>MM: mmap(fd)
    MM-->>App: 返回虚拟内存地址 p

    Note over App,MM: 此时文件数据可能尚未加载

    App->>MM: 访问 p[8]
    MM->>MM: 发生缺页异常
    MM->>FS: 请求对应文件页面
    FS->>File: 读取文件数据
    File-->>FS: 返回数据
    FS-->>MM: 建立页面映射
    MM-->>App: 成功读取 p[8]
```

缺页异常本身是正常机制。

但如果发生缺页异常时，文件系统发现自己依赖的底层文件描述符已经被关闭，就可能无法完成页面映射。

本次问题正是如此。

## 四、为什么崩溃的是 MySQL？

我们最初看到的是 MySQL 容器退出：

```text
ExitCode: 139
OOMKilled: false
RestartCount: 0
```

Linux 中常见的退出码计算方式是：

```text
128 + Signal Number
```

因此：

```text
139 = 128 + 11
```

信号 11 就是 `SIGSEGV`，也就是段错误。

进一步排查发现，故障可能发生在 MySQL 入口脚本执行类似命令的时候。

```bash
mysqld --verbose --help
```

这个命令用于读取和检查 MySQL 配置。

而 MySQL 是一个动态链接的可执行程序。它在启动过程中需要加载各种共享动态库，包括 libc 等。

动态链接器会读取一个重要文件：

```text
/etc/ld.so.cache
```

这个文件记录了系统中共享动态库的位置，可以帮助动态链接器快速找到所需的库。

```mermaid
flowchart TD
    A[启动 MySQL 容器] --> B[docker-entrypoint.sh]
    B --> C[mysqld --verbose --help]
    C --> D[启动动态链接器]
    D --> E["打开 /etc/ld.so.cache"]
    E --> F[mmap 映射文件]
    F --> G[读取缓存内容]
    G --> H[查找并加载动态库]
    H --> I[执行 MySQL 程序]

    G -->|映射失效| J[SIGSEGV]
    J --> K[容器退出 139]

    style J fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style K fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

在此前 RAFS v6 的诊断日志中，我们观察到：

- 7 次 `SIGSEGV` 都发生在执行 `mysqld --verbose --help` 时。
- 故障前均出现底层文件描述符返回 `EBADF`。
- 7 次故障地址均位于 `/etc/ld.so.cache` 映射起始地址偏移 8 字节的位置。

其中一次的地址如下。

```text
映射起始地址：0x7fec969f0000
故障访问地址：0x7fec969f0008
```

`EBADF` 就是 Bad File Descriptor，表示文件描述符无效。

这为后续 RAFS v5 的最小复现提供了非常具体的方向。

需要区分的是，v6 的历史日志帮助了定位，而本次修复后的完整验证是在 RAFS v5 上完成的。

## 五、OverlayFS 为什么会参与这个过程？

### 5.1 容器为什么需要 OverlayFS？

假设一个 MySQL 容器镜像有 500 MB。

如果每启动一个容器，都完整复制一份镜像，那么启动 100 个容器就需要复制约 50 GB 的数据。

为了避免这种开销，容器通常使用分层文件系统。

```mermaid
flowchart TB
    A[容器看到的统一文件系统]

    A --> B[OverlayFS]

    B --> C["Upper Layer<br/>容器独立可写层"]
    B --> D["Lower Layer<br/>共享只读镜像层"]

    C --> E["/var/lib/mysql/data"]
    C --> F["/tmp/runtime.log"]

    D --> G["/usr/bin/mysqld"]
    D --> H["/etc/ld.so.cache"]
    D --> I["/lib/libc.so"]

    style C fill:#dcfce7,stroke:#16a34a,color:#166534
    style D fill:#dbeafe,stroke:#2563eb,color:#1e40af
```

OverlayFS 将两层文件系统合并，让应用程序看到一个统一的目录结构。

| 层          | 作用                         |
| ----------- | ---------------------------- |
| Lower Layer | 保存镜像原始文件，通常只读   |
| Upper Layer | 保存容器运行过程中产生的修改 |
| Merged View | 容器最终看到的文件系统       |

当容器读取 `/etc/ld.so.cache`，如果 Upper 层没有修改过这个文件，就会读取 Lower 层中的原始文件。

### 5.2 什么是 Copy-up？

假设应用程序需要修改一个位于 Lower 层的文件。

由于 Lower 层是只读的，OverlayFS 通常需要先将文件复制到 Upper 层，再修改 Upper 层中的副本。

这个过程就叫 Copy-up。

```mermaid
flowchart LR
    subgraph 修改前
        A[Overlay 文件] --> B[Lower 原始文件]
    end

    subgraph Copy-up
        B -->|复制文件| C[Upper 文件副本]
    end

    subgraph 修改后
        D[Overlay 文件] --> E[Upper 修改后的文件]
        C --> E
    end
```

这也意味着，同一个 Overlay 文件所对应的底层文件可能发生变化。

我们的修复必须正确处理这种变化，否则可能出现：

- 继续访问旧文件。
- 引用提前释放。
- 资源泄漏。
- 并发访问错误。

这就是为什么 PR 中除了修改 mmap 的逻辑，还修改了 `copy_up.go`。

## 六、gVisor 内部是如何实现文件映射的？

现在进入真正的代码层面。

gVisor 内部有几个关键对象。

| 对象 | 可以理解成什么 | 主要职责 |
| --- | --- | --- |
| `dentry` | 文件系统中的目录项对象 | 管理文件在文件系统中的状态 |
| `FileDescription` | 一次打开文件产生的对象 | 管理文件访问和打开状态 |
| `Mappable` | 文件映射的实现对象 | 提供映射、地址转换和页面访问能力 |
| `MappingIdentity` | 内存映射对应的身份对象 | 提供映射身份和引用计数等能力 |
| `Gofer` | gVisor 与底层文件系统之间的访问组件 | 提供底层文件访问能力 |

其中最重要的是两个对象：

```go
Mappable
MappingIdentity
```

为了便于理解，可以把它们在本次问题中的职责简化为：

- `Mappable`：负责如何访问文件映射。
- `MappingIdentity`：持有相关引用，使底层资源能够持续存活。

对于本次涉及的某些 Gofer 文件实现，映射对象依赖于特定的一次文件打开。

如果对应的打开文件对象被释放，那么这个映射对象也可能失去访问底层文件的能力。

正常关系应该是：

```mermaid
flowchart TD
    A[Overlay dentry]

    A --> B[缓存的 Mappable]
    A --> C[持有 MappingIdentity 引用]

    B --> D[底层打开文件对象]
    C -->|保持对象存活| D

    D --> E[底层有效 FD]
    E --> F[实际文件数据]

    style C fill:#dcfce7,stroke:#16a34a,color:#166534
    style E fill:#dcfce7,stroke:#16a34a,color:#166534
```

这里涉及一个非常重要的编程概念：**引用计数（Reference Counting）**。

## 七、什么是引用计数？

假设有一个打开的文件对象 A。

有多个模块正在使用它，那么系统需要知道什么时候可以安全地释放这个对象。

一种常见方式就是维护一个计数器。

```go
IncRef() // 增加引用
DecRef() // 减少引用
```

可以用下面的例子理解。

| 操作             | 引用计数 | 文件状态 |
| ---------------- | -------: | -------- |
| 打开文件         |        1 | 有效     |
| Overlay 持有引用 |        2 | 有效     |
| 应用关闭文件     |        1 | 仍然有效 |
| Overlay 释放引用 |        0 | 可以释放 |

这里是简化示例，实际实现还可能存在其他临时引用。

关键原则是：

**只要某个组件仍然需要使用这个资源，就必须确保资源的生命周期覆盖它的使用周期。**

本次 Bug 就是违反了这个原则。

## 八、真正的 Bug 在哪里？

核心代码位于：

[`pkg/sentry/fsimpl/overlay/regular_file.go`](https://github.com/akernel-dev/gvisor/blob/a850a1b65ee4f2f83139e320ef2c5bde252daa46/pkg/sentry/fsimpl/overlay/regular_file.go#L401)

函数名为：

```go
ensureMappable()
```

它的职责是确保 Overlay 文件拥有一个可以用于内存映射的底层 `Mappable` 对象。

为了避免重复初始化，gVisor 会将这个对象缓存到 `dentry` 上。

这个缓存设计本身是合理的。

问题出在缓存对象时的引用管理。

### 8.1 修复前的代码

下面是简化后的原始逻辑。

```go
wrappedFD.ConfigureMMap(ctx, opts)

// 立即释放底层映射身份引用
if opts.MappingIdentity != nil {
    opts.MappingIdentity.DecRef(ctx)
    opts.MappingIdentity = nil
}

// 缓存 Mappable
if d.wrappedMappable == nil {
    d.wrappedMappable = opts.Mappable
}
```

可以看到，代码做了两件事：

1. 释放 `MappingIdentity` 引用。
2. 缓存 `Mappable` 对象，供后续重复使用。

这就产生了一个生命周期不匹配的问题。

```mermaid
flowchart TD
    A[Overlay dentry] --> B[缓存 Mappable]

    B --> C[底层打开文件对象 A]

    D[MappingIdentity] -->|过早 DecRef| E[引用已释放]

    C --> F[底层 FD]

    G[应用关闭第一次打开的文件] --> H[文件对象引用归零]
    H --> I[底层 FD 被关闭]

    I -.导致失效.-> F

    B --> J[仍然被缓存并复用]
    J --> K[访问已经关闭的底层 FD]

    style E fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style I fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style K fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

虽然 Go 中的 `Mappable` 对象可能仍然存在，但它依赖的底层文件资源已经被关闭了。

因此 Go 的垃圾回收机制也不能自动解决这个问题。

这是一个**底层资源生命周期管理错误**。

## 九、我们是如何最小复现这个 Bug 的？

为了证明问题与 MySQL 的业务逻辑无关，我们将复杂的 MySQL 启动过程缩减成了一个非常简单的 C 程序。

核心逻辑如下。

```c
// 第一次打开文件
int a = open("/etc/ld.so.cache", O_RDONLY);

// 第二次独立打开同一个文件
int b = open("/etc/ld.so.cache", O_RDONLY);

// 使用第一次打开的文件建立映射
volatile unsigned char *p = mmap(
    NULL, 4096, PROT_READ, MAP_PRIVATE, a, 0
);

// 读取第 8 个字节
int x = p[8];

// 解除第一次映射
munmap((void *)p, 4096);

// 关闭第一次打开的文件
close(a);

usleep(50000);

// 使用第二次打开的文件建立映射
p = mmap(
    NULL, 4096, PROT_READ, MAP_PRIVATE, b, 0
);

// Bug 在这里触发
int y = p[8];
```

从 Linux 语义上讲，这段程序完全合理。

因为文件 B 始终是打开的，没有被关闭。

但在修复前的 gVisor 特定配置下，它会崩溃。

### 9.1 修复前的完整执行过程

```mermaid
sequenceDiagram
    participant App as 应用程序
    participant Overlay as Overlay
    participant Cache as dentry 缓存
    participant A as 底层文件 A
    participant B as 底层文件 B

    App->>A: open 文件 A
    App->>B: open 文件 B

    App->>Overlay: mmap(A)
    Overlay->>A: ConfigureMMap
    A-->>Overlay: Mappable A + Identity A

    Overlay->>Cache: 缓存 Mappable A
    Overlay->>A: DecRef Identity A

    Note over Overlay,A: 缓存未持有底层资源引用

    App->>A: 读取 p[8]
    A-->>App: 读取成功

    App->>Overlay: munmap
    App->>A: close(A)

    Note over A: 引用归零，底层 FD 关闭

    App->>Overlay: mmap(B)
    Overlay->>Cache: 查找缓存
    Cache-->>Overlay: 返回旧的 Mappable A

    Overlay-->>App: mmap 成功

    App->>Overlay: 再次读取 p[8]
    Overlay->>A: 使用旧映射访问文件

    A-->>Overlay: EBADF
    Overlay-->>App: SIGSEGV

    Note over App: 进程退出 139
```

这里最值得注意的是：

**应用程序明明使用文件 B 进行第二次 mmap，Overlay 内部却复用了第一次打开文件 A 时创建的映射对象。**

而 A 依赖的底层资源已经失效了。

### 9.2 为什么能够确定是这个原因？

我们进行了多组对照实验。

| 镜像格式 | 访问方式 | 保留第一个 FD | 修复前  | 修复后   |
| -------- | -------- | ------------- | ------- | -------- |
| OCI      | 直接访问 | 是            | 成功    | 成功     |
| OCI      | 直接访问 | 否            | 成功    | 成功     |
| OCI      | Overlay  | 是            | 成功    | 成功     |
| OCI      | Overlay  | 否            | 成功    | 成功     |
| RAFS v5  | 直接访问 | 是            | 成功    | 成功     |
| RAFS v5  | 直接访问 | 否            | 成功    | 成功     |
| RAFS v5  | Overlay  | 是            | 成功    | 成功     |
| RAFS v5  | Overlay  | 否            | **139** | **成功** |

只有最后一种组合触发了故障。

这组实验非常重要，因为它将问题缩小到了三个条件的组合：

1. 使用具有特定文件句柄管理行为的底层文件系统。
2. 经过 Overlay 文件系统。
3. 第一次打开的文件被关闭后，复用旧的映射对象。

不需要启动 MySQL，也不需要运行 Terminal-Bench，就可以触发同一个故障模式。

## 十、为什么 OCI 正常，而 RAFS v5 会失败？

这是整个问题中比较容易让人困惑的地方。

原因涉及 gVisor 的一个配置：

```text
disable_file_handle_sharing
```

即禁用文件句柄共享。

### 10.1 允许共享文件句柄

在允许共享的情况下，底层文件访问资源可以由多个打开文件对象共享。

简化理解如下。

```mermaid
flowchart TD
    A[第一次打开文件 A] --> C[共享文件资源]
    B[第二次打开文件 B] --> C

    D[缓存 Mappable] --> C

    C --> E[有效的底层文件句柄]

    A -.关闭 A.-> F[A 的引用释放]

    style C fill:#dcfce7,stroke:#16a34a,color:#166534
    style E fill:#dcfce7,stroke:#16a34a,color:#166534
```

即使第一次打开的文件关闭了，共享资源仍然可能被其他对象持有。

因此原有的生命周期错误不一定会暴露出来。

### 10.2 禁用文件句柄共享

当 Gofer 使用独立的打开文件资源时，每次打开的文件可能拥有自己的映射对象和底层文件句柄。

```mermaid
flowchart TD
    A[第一次打开文件 A] --> C[独立文件资源 A]
    B[第二次打开文件 B] --> D[独立文件资源 B]

    E[缓存 Mappable A] --> C

    C --> F[底层 FD A]
    D --> G[底层 FD B]

    A -->|关闭| H[资源 A 被释放]
    H -.失效.-> F

    style F fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style G fill:#dcfce7,stroke:#16a34a,color:#166534
```

此时，即使文件 B 仍然有效，也无法保证文件 A 的映射对象继续有效。

这就暴露了 Overlay 原有的生命周期管理问题。

因此，不能简单地将这个 Bug 归因于 RAFS v5 或 distill-fs。

**RAFS v5 的实际运行配置暴露了 gVisor Overlay 中原本就存在的生命周期缺陷。**

同样，也不能据此认为所有使用 OCI 的环境都绝对不会触发该问题。

## 十一、为什么 MySQL 有时成功，有时失败？

此前我们测试了 60 次，其中：

- 40 次成功。
- 20 次失败。

原因是触发这个 Bug 需要满足特定的文件访问顺序和资源生命周期条件。

例如，下面这种情况可以成功。

```mermaid
sequenceDiagram
    participant A as 文件 A
    participant O as Overlay
    participant B as 文件 B

    A->>O: 第一次 mmap
    O->>O: 缓存映射 A
    B->>O: 第二次 mmap
    O->>A: 访问仍然有效的映射 A
    A-->>B: 读取成功
    A->>A: 关闭文件
```

而下面这种顺序则可能失败。

```mermaid
sequenceDiagram
    participant A as 文件 A
    participant O as Overlay
    participant B as 文件 B

    A->>O: 第一次 mmap
    O->>O: 缓存映射 A
    A->>A: 关闭文件，释放资源
    B->>O: 第二次 mmap
    O->>A: 访问已经失效的映射 A
    A-->>B: EBADF / SIGSEGV
```

在实际 MySQL 启动过程中，有多个进程以及多次配置读取和动态库加载。进程调度、文件打开顺序、引用释放时间等因素都可能影响是否触发问题。

这可以解释为什么真实业务中表现为偶发性故障，而专门构造的最小复现程序可以直接触发故障。

## 十二、这个 PR 具体是怎么修复的？

整个 PR 的修改量其实很小。

| 文件              | 修改内容                           |
| ----------------- | ---------------------------------- |
| `overlay.go`      | 保存和释放底层映射身份引用         |
| `regular_file.go` | 正确处理映射缓存初始化和引用所有权 |
| `copy_up.go`      | 处理文件层切换时的引用转移         |
| `mmap.cc`         | 增加系统调用回归测试               |

总共修改 4 个文件，新增 49 行，删除 11 行。

### 12.1 第一步：让缓存同时持有底层资源引用

原来的 Overlay dentry 只保存：

```go
wrappedMappable memmap.Mappable
```

现在新增一个字段：

```go
wrappedMappable memmap.Mappable

wrappedIdentity memmap.MappingIdentity
```

这两个字段分别负责：

| 字段              | 职责                   |
| ----------------- | ---------------------- |
| `wrappedMappable` | 如何访问文件映射       |
| `wrappedIdentity` | 持有底层映射身份的引用 |

修改后的关系如下。

```mermaid
flowchart TD
    A[Overlay dentry]

    A --> B[wrappedMappable]
    A --> C[wrappedIdentity]

    B -->|提供映射访问能力| D[底层打开文件对象]
    C -->|持有引用| D

    D --> E[有效的底层 FD]

    F[应用关闭原始 FD] --> G[应用引用释放]
    G --> H[Overlay 仍然持有引用]

    H --> D

    style C fill:#dcfce7,stroke:#16a34a,color:#166534
    style H fill:#dcfce7,stroke:#16a34a,color:#166534
    style E fill:#dcfce7,stroke:#16a34a,color:#166534
```

这样，只要 Overlay 还需要使用这个映射对象，它依赖的底层资源就能够保持有效。

### 12.2 第二步：正确转移引用所有权

修复后的核心代码如下。

```go
identity := opts.MappingIdentity
opts.MappingIdentity = nil

d.mapsMu.Lock()
d.dataMu.Lock()

if d.wrappedMappable == nil {
    d.wrappedMappable = opts.Mappable
    d.wrappedIdentity = identity

    identity = nil

    d.isMappable.Store(1)
}

d.dataMu.Unlock()
d.mapsMu.Unlock()

if identity != nil {
    identity.DecRef(ctx)
}
```

这里有一个非常重要的设计：**引用所有权转移**。

底层 `ConfigureMMap()` 已经返回了一个需要管理的引用。

我们将这个已有引用转移给 Overlay dentry，无须额外增加一次引用计数。

如果当前调用成功初始化了缓存：

```go
d.wrappedIdentity = identity
identity = nil
```

表示引用已经由 dentry 接管。

如果缓存已经被其他线程初始化，则释放当前调用获得的多余引用。

```go
if identity != nil {
    identity.DecRef(ctx)
}
```

这样既不会过早释放，也不会产生多余的引用泄漏。

### 12.3 第三步：处理多个线程同时初始化的情况

假设两个线程同时尝试初始化同一个文件的缓存。

```mermaid
sequenceDiagram
    participant T1 as 线程 1
    participant D as Overlay dentry
    participant T2 as 线程 2

    T1->>T1: 创建映射 A 和引用 A
    T2->>T2: 创建映射 B 和引用 B

    T1->>D: 获取锁
    T1->>D: 缓存映射 A
    T1->>D: 转移引用 A
    T1->>D: 释放锁

    T2->>D: 获取锁
    D-->>T2: 缓存已经存在
    T2->>D: 释放锁

    T2->>T2: DecRef 释放多余引用 B

    Note over D: 最终只持有映射 A 和引用 A
```

最终结果：

- 只有一个映射对象被缓存。
- 只有一个对应的引用被保留。
- 竞争失败的线程释放自己的临时引用。
- 释放操作在相关锁解除后执行。

这是 Reviewer 特别认可的部分之一。

### 12.4 第四步：在 Copy-up 时切换引用

还记得之前介绍的 Copy-up 吗？

当文件从只读 Lower 层复制到 Upper 层之后，Overlay 需要切换到底层新的映射对象。

此时旧映射仍可能正在被使用，因此旧引用不能立即释放。

我们修改后的逻辑可以简化成：

```go
// 切换到底层新的映射对象
d.wrappedMappable = upperMappable

// 交换新旧映射身份
d.wrappedIdentity, mmapOpts.MappingIdentity =
    mmapOpts.MappingIdentity, d.wrappedIdentity
```

然后通过延迟释放机制，在旧映射清理完成后释放旧引用。

```mermaid
flowchart TD
    A[当前使用 Lower 映射和引用]
    A --> B[创建 Upper 文件]
    B --> C[获取 Upper 映射和引用]
    C --> D{Copy-up 是否成功}

    D -->|失败| E[释放新的 Upper 引用]
    E --> F[保留原有 Lower 映射和引用]

    D -->|成功| G[切换到 Upper 映射和引用]
    G --> H[使旧映射失效]
    H --> I[移除旧 Lower 映射]
    I --> J[释放旧 Lower 引用]
    J --> K[Upper 映射继续工作]

    style F fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style K fill:#dcfce7,stroke:#16a34a,color:#166534
```

这保证了成功和失败两条路径下的引用计数都能够正确收敛。

### 12.5 第五步：销毁 dentry 时释放引用

既然 Overlay 持有了一个额外的底层资源引用，那么最终必须释放它。

PR 在 `destroyLocked()` 中新增：

```go
if d.wrappedIdentity != nil {
    d.wrappedIdentity.DecRef(ctx)
}
```

当这个 Overlay dentry 不再被使用并进入销毁流程时，底层资源引用也随之释放。

完整生命周期如下。

```mermaid
stateDiagram-v2
    [*] --> 未初始化

    未初始化 --> 持有Lower引用: 首次建立Lower映射
    未初始化 --> 持有Upper引用: 首次建立Upper映射

    持有Lower引用 --> 持有Lower引用: 重复映射或关闭原始FD
    持有Lower引用 --> 持有Lower引用: Copy-up失败并清理新引用

    持有Lower引用 --> 持有Upper引用: Copy-up成功并释放旧引用

    持有Upper引用 --> 持有Upper引用: 重复映射

    持有Lower引用 --> 已释放: dentry销毁
    持有Upper引用 --> 已释放: dentry销毁

    已释放 --> [*]
```

## 十三、修复前后最本质的区别

下面这张图基本能够概括整个 PR。

```mermaid
flowchart TB
    subgraph Before["修复前"]
        direction TB
        A1[首次 mmap] --> B1[缓存 Mappable]
        B1 --> C1[立即释放 MappingIdentity]
        C1 --> D1[关闭第一次打开的文件]
        D1 --> E1[底层资源失效]
        E1 --> F1[第二次 mmap 复用缓存]
        F1 --> G1[缺页时访问无效 FD]
        G1 --> H1[SIGSEGV / 139]
    end

    subgraph After["修复后"]
        direction TB
        A2[首次 mmap] --> B2[缓存 Mappable]
        B2 --> C2[同时持有 MappingIdentity]
        C2 --> D2[关闭第一次打开的文件]
        D2 --> E2[底层资源仍然有效]
        E2 --> F2[第二次 mmap 复用缓存]
        F2 --> G2[缺页时访问有效 FD]
        G2 --> H2[正常读取文件]
        H2 --> I2[dentry 销毁时释放引用]
    end

    style C1 fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style E1 fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style H1 fill:#fee2e2,stroke:#dc2626,color:#991b1b

    style C2 fill:#dcfce7,stroke:#16a34a,color:#166534
    style E2 fill:#dcfce7,stroke:#16a34a,color:#166534
    style H2 fill:#dcfce7,stroke:#16a34a,color:#166534
```

用一个简化的引用计数模型来表示：

| 操作                   |          修复前 |          修复后 |
| ---------------------- | --------------: | --------------: |
| 打开文件 A             |               1 |               1 |
| ConfigureMMap 获得引用 |               2 |               2 |
| Overlay 初始化缓存     |               1 |               2 |
| 解除映射并关闭文件 A   | **0，资源释放** | **1，保持有效** |
| 文件 B 复用缓存        |    访问失效资源 |        正常访问 |
| Overlay dentry 销毁    |               — |     0，资源释放 |

## 十四、为什么选择将引用绑定到 dentry？

这是本次修复中比较值得讨论的设计决策。

理论上存在几种解决方案。

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 每次 mmap 都重新创建底层映射 | 避免复用旧对象 | 增加开销，需要重新考虑映射复用和一致性 |
| 最后一个映射移除时释放引用 | 资源释放更及时 | 引用管理复杂，存在锁顺序问题 |
| 将引用绑定到 dentry | 生命周期清晰，保留缓存机制 | 底层资源可能比单次 mmap 存活更久 |

我们采用的是第三种方案。

原因在于 `wrappedMappable` 本来就被缓存到 dentry 上。

那么它依赖的资源也应该由同一个对象管理。

另外，如果在 `RemoveMapping()` 中释放引用，可能涉及内存管理锁与文件系统锁之间的顺序反转，带来潜在死锁风险。

gVisor 的 Overlay dentry 本身也没有额外的 LRU 缓存长期保留这些对象。当引用和相关 watches 消失后，就可以进入销毁流程。

因此这个方案在以下几个方面取得了比较好的平衡：

- 正确性
- 并发安全
- 锁顺序
- 资源管理
- 实现复杂度
- 原有缓存性能

这也是 [Reviewer 的评审意见](https://github.com/akernel-dev/gvisor/pull/32#pullrequestreview-6452011742) 中明确认可的设计。

## 十五、这个修复有没有副作用？

有几个需要关注的地方。

### 15.1 底层 FD 的生命周期有所延长

修复后，底层文件资源可能会一直保留到 Overlay dentry 销毁，或者发生 Copy-up 切换。

这是为了保证缓存对象可用所需要的资源持有。

目前代码审查认为引用计数是平衡的，没有发现引用泄漏。但大规模并发场景下的 FD 峰值变化仍然可以进一步测量。

### 15.2 旧 Checkpoint 存在兼容性问题

这是运行时升级时最需要注意的地方。

gVisor 支持将运行中的 Sandbox 状态保存下来，之后再恢复运行，也就是 Checkpoint/Restore。

由于我们在 `overlay.dentry` 中新增了一个需要保存的字段：

```go
wrappedIdentity memmap.MappingIdentity
```

保存状态的数据结构发生了变化。

```mermaid
flowchart LR
    subgraph Old["akernel.10"]
        A[运行中的 Sandbox] --> B[旧 Checkpoint]
    end

    subgraph New["akernel.11"]
        C[新版本运行时]
        D[新 Checkpoint]
        E[恢复 Sandbox]
    end

    B -->|字段集合不匹配| F[恢复失败]
    C --> D
    D --> E

    style F fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style E fill:#dcfce7,stroke:#16a34a,color:#166534
```

旧版本生成且包含 `overlay.dentry` 的 Checkpoint，不能直接假设可以在 `.11` 上恢复。

升级时需要考虑：

- 已有快照继续使用原版本运行时恢复。
- 新版本重新生成快照。
- 避免直接跨版本混用相关快照。

[.11 发布说明](https://github.com/akernel-dev/gvisor/releases/tag/release-20261012.0-akernel.11)明确指出，包含 Overlay 目录项的旧快照与该构建不兼容。

新版本自身的保存与恢复路径从代码审查上看是合理的，但仍值得在实际部署环境中进行专项验证。

### 15.3 自动化回归测试仍有完善空间

目前新增的 C++ 系统调用测试验证了：

```text
第一次打开文件
    ↓
建立映射
    ↓
解除映射并关闭文件
    ↓
通过第二次打开的文件重新映射
    ↓
正确读取内容
```

但是现有 Bazel 测试环境通常创建的是可写层中的新文件，没有完整覆盖本次触发问题的特殊 Lower 层配置。

所以目前最有说服力的证据是实际 DinD 环境中的最小复现和业务验证。

后续值得补充独立的 Go 单元测试，专门模拟具有独立文件句柄的 `Mappable`，覆盖并发竞争、Copy-up、回滚及引用释放。

## 十六、为什么还需要升级 sandboxd？

因为 gVisor 的代码合并后，并不会自动进入 AKernel 的运行环境。

它们之间存在版本依赖关系。

```mermaid
flowchart TD
    A[gVisor PR #32 合并]
    A --> B[构建 amd64 和 arm64]
    B --> C[发布 akernel.11]
    C --> D[sandboxd 更新 gVisor 固定版本]
    D --> E[更新版本与 SHA-512 校验信息]
    E --> F[构建新的运行时镜像]
    F --> G[AKernel 使用新版本 sandboxd]
    G --> H[Standalone DinD 实际获得修复]
    H --> I[重新执行 Terminal-Bench 验证]

    style A fill:#dcfce7,stroke:#16a34a,color:#166534
    style B fill:#dcfce7,stroke:#16a34a,color:#166534
    style C fill:#dcfce7,stroke:#16a34a,color:#166534
    style D fill:#fef3c7,stroke:#d97706,color:#92400e
```

gVisor PR 解决的是运行时内部的 Bug。

sandboxd 升级 PR 的职责是将该修复引入实际使用的运行时依赖中。

最终还需要 AKernel 消费更新后的 sandboxd 版本，才能让用户创建的 Sandbox 真正获得修复。

---

## 十七、总结

如果需要向其他同事解释这个问题，我建议这样归纳：

> 在 AKernel Standalone DinD 执行 Terminal-Bench 4.1 的 `live-database-cutover` 任务时，我们发现 RAFS v5 环境下 MySQL 存在约 33% 的启动失败率。
>
> 通过对照实验和最小复现，定位到 gVisor Overlay 文件系统中的内存映射生命周期管理问题。Overlay 缓存了底层 Mappable，却提前释放了对应的 MappingIdentity 引用。在禁用文件句柄共享的场景下，第一次打开的文件关闭后，后续 mmap 可能继续复用已经失去底层资源的映射对象，最终在缺页访问时触发 EBADF 和 SIGSEGV。
>
> PR #32 通过让 Overlay dentry 同时持有 Mappable 和 MappingIdentity，并正确处理并发初始化、Copy-up、回滚及销毁过程中的引用转移，解决了这一问题。修复后 MySQL 启动从 40/60 提升到 60/60，完整 Terminal-Bench 用例通过。

**从工程角度看，这次修复最有价值的地方，是从一个复杂的 AI Benchmark 业务故障，一直追踪到了用户态内核中的基础资源生命周期问题，并在文件系统实现层完成了通用修复。**

延伸阅读可参考[上一篇关于 gVisor 可写层的文章](../gvisor-writable-overlay/)。本次故障的原始记录如下。

- [AKernel Issue #238 — 问题与最小复现](https://github.com/inclusionAI/AKernel/issues/238)
- [gVisor PR #32 — 代码修复](https://github.com/akernel-dev/gvisor/pull/32)
- [PR #32 — 具体代码变更](https://github.com/akernel-dev/gvisor/pull/32/files)
- [Reviewer 技术评审意见](https://github.com/akernel-dev/gvisor/pull/32#pullrequestreview-6452011742)
- [gVisor release-20261012.0-akernel.11](https://github.com/akernel-dev/gvisor/releases/tag/release-20261012.0-akernel.11)
