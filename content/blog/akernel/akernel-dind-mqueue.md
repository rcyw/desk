---
title: AKernel DinD 中的 /dev/mqueue 为何返回 EPERM？从验证脚本到 gVisor
description: Terminal-Bench 的 distributed-dedup 任务在 Spark 启动前就失败了。沿着验证脚本里的 chown 和 chmod，追踪 gVisor 如何修复消息队列根目录的权限检查，以及 OCI 和 RAFS v6 两种环境的验证结果。
kind: article
lang: zh-CN
publishedAt: '2026-12-17'
updatedAt: '2026-12-25'
topics:
  - linux-systems
  - agent-infrastructure
projects:
  akernel:
    workType: debugging
    repositories: [gvisor, akernel]
    components: [runtime]
sources:
  - label: 'akernel-dev/gvisor PR #25 · mqfs 权限修复与验证记录'
    url: https://github.com/akernel-dev/gvisor/pull/25
    revision: ed1779a7875a6510ef720122eba8304d92f19d98
  - label: Terminal-Bench · distributed-dedup 的文件系统隔离脚本
    url: https://github.com/harbor-framework/terminal-bench/blob/4070d6cef56a7d20cb5dc98d5e10ada88a6b9440/tasks/distributed-dedup/tests/isolate_sample.py#L13-L96
    revision: 4070d6cef56a7d20cb5dc98d5e10ada88a6b9440
  - label: Harbor 0.28.0 · 验证环境与测试脚本执行
    url: https://github.com/harbor-framework/harbor/blob/5e117052dfa4a6262c93fc5d5655473b0ce38969/src/harbor/verifier/verifier.py#L198-L310
    revision: 5e117052dfa4a6262c93fc5d5655473b0ce38969
  - label: Linux · mq_open 的队列名称查找与权限检查
    url: https://github.com/torvalds/linux/commit/fa6fe07d1536361a227d655e69ca270faf28fdbe
    revision: fa6fe07d1536361a227d655e69ca270faf28fdbe
---

## 上篇 · gVisor [PR #25](https://github.com/akernel-dev/gvisor/pull/25) 的架构设计与实现

### 一、为什么需要这个 PR？

在 Terminal-Bench 4.1 的 `distributed-dedup` 任务中，原生 Docker 可以通过验证，而 AKernel 环境在初始化阶段就失败了。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    A["Terminal-Bench 4.1"] --> B["distributed-dedup"]
    B --> C["Harbor 启动测试环境"]

    C --> D["原生 Docker"]
    C --> E["AKernel + DinD"]

    D --> F["Linux Kernel"]
    E --> G["runsc / gVisor"]

    F --> H["修改 /dev/mqueue 权限"]
    G --> I["修改 /dev/mqueue 权限"]

    H --> J["执行成功"]
    I --> K["EPERM<br/>Operation not permitted"]

    J --> L["继续执行 Spark 验证"]
    K --> M["初始化失败<br/>无法进入业务验证"]

    style J fill:#dcfce7,stroke:#16a34a,color:#166534
    style L fill:#dcfce7,stroke:#16a34a,color:#166534
    style K fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style M fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

触发问题的操作可以简化为以下两个命令。

```bash
chown 1000:1000 /dev/mqueue
chmod 1777 /dev/mqueue
```

即使调用者具备相应权限，原来的 gVisor 实现也会直接返回 `EPERM`。

而且这个问题同时出现在 OCI 和 RAFS v6 镜像环境中。

**根因位于 gVisor 的虚拟文件系统实现。**

---

### 二、先理解 `/dev/mqueue` 是什么

Linux 提供了 POSIX Message Queue，允许不同进程通过消息队列进行通信。

例如，进程 A 创建一个名为 `/tasks` 的消息队列，进程 B 从中读取消息。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart LR
    subgraph APP["用户空间"]
        A["进程 A<br/>生产者"]
        B["进程 B<br/>消费者"]
    end

    subgraph KERNEL["Linux 内核"]
        Q["POSIX Message Queue<br/>tasks"]
    end

    subgraph FS["虚拟文件系统"]
        M["/dev/mqueue"]
        T["/dev/mqueue/tasks"]
        M --> T
    end

    A -->|"mq_open<br/>mq_send"| Q
    Q -->|"mq_receive"| B

    T -.->|"对应同一个队列对象"| Q

    style Q fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style M fill:#fef3c7,stroke:#d97706,color:#92400e
```

应用程序可以通过两种方式接触消息队列。

| 操作方式          | 示例                        | 用途           |
| ----------------- | --------------------------- | -------------- |
| POSIX MQ 系统调用 | `mq_open("/tasks", ...)`    | 打开或创建队列 |
| 消息操作          | `mq_send()`、`mq_receive()` | 发送、接收消息 |
| 普通文件系统操作  | `stat("/dev/mqueue/tasks")` | 查看队列属性   |
| 目录属性操作      | `chmod("/dev/mqueue", ...)` | 修改根目录权限 |

这里需要理解一个关键点。

`/dev/mqueue` 是内核提供的特殊虚拟文件系统，其权限既影响目录访问，也影响消息队列的创建。

---

### 三、这个功能在 gVisor 架构中的位置

gVisor 通过用户态内核 Sentry 实现 Linux 系统调用和文件系统语义。

这个 PR 涉及其中的 VFS、kernfs 和 mqfs。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    subgraph Container["AKernel 容器环境"]
        A["应用程序 / Docker / 初始化脚本"]
    end

    subgraph Sentry["gVisor Sentry 用户态内核"]
        B["Linux 系统调用入口"]

        C["VFS<br/>虚拟文件系统抽象层"]
        D["IPC Namespace<br/>进程间通信命名空间"]

        E["kernfs<br/>虚拟文件系统公共实现"]
        F["mq.Registry<br/>消息队列注册表"]

        G["mqfs<br/>POSIX 消息队列文件系统"]

        H["rootInode<br/>根目录"]
        I["queueInode<br/>队列节点"]
        J["mq.Queue<br/>消息队列对象"]
    end

    A -->|"chmod / chown / openat"| B
    A -->|"mq_open"| B

    B --> C
    B --> D

    C --> E
    D --> F

    E --> G
    F --> G

    G --> H
    H --> I
    I --> J

    style E fill:#fef3c7,stroke:#d97706,color:#92400e
    style G fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style H fill:#dcfce7,stroke:#16a34a,color:#166534
    style F fill:#dbeafe,stroke:#2563eb,color:#1e40af
```

各层的职责如下。

| 模块          | 职责                               | 本次是否修改 |
| ------------- | ---------------------------------- | ------------ |
| Linux syscall | 接收应用系统调用                   | 否           |
| VFS           | 提供统一文件系统抽象及权限检查能力 | 否           |
| kernfs        | 实现内核虚拟文件系统的公共逻辑     | **是**       |
| mq.Registry   | 管理消息队列的查找与创建流程       | 否           |
| mqfs          | 实现消息队列文件系统               | **是**       |
| rootInode     | 保存根目录的所有者和权限           | **是**       |
| queueInode    | 表示具体消息队列节点               | 否           |

可以看到，这次修复主要集中在两个层面。

- **kernfs 公共层**负责正确处理挂载的只读限制。
- **mqfs 业务层**负责实现消息队列特有的权限规则。

---

### 四、第一个修复：允许修改根目录属性

#### 4.1 修复之前

原来的 `rootInode` 明确禁止任何属性修改。

```go
func (*rootInode) SetStat(
    context.Context,
    *vfs.Filesystem,
    *auth.Credentials,
    vfs.SetStatOptions,
) error {
    return linuxerr.EPERM
}
```

调用流程非常直接。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    A["chmod / chown / fchmod"] --> B["VFS"]
    B --> C["kernfs"]
    C --> D["mqfs.rootInode.SetStat"]

    D --> E["无条件返回 EPERM"]

    E --> F["普通用户失败"]
    E --> G["具备相应权限的 root 也失败"]

    style D fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style E fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style F fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style G fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

这导致了 Linux 兼容性问题。

#### 4.2 修复之后

实际上，`rootInode` 已经通过 Go 结构体嵌入具备了通用的属性管理能力。

```go
type rootInode struct {
    rootInodeRefs
    kernfs.InodeAlwaysValid
    kernfs.InodeAnonymous
    kernfs.InodeAttrs
    kernfs.OrderedChildren
    // ...
}
```

其中 `kernfs.InodeAttrs` 已经实现了 `SetStat()`。

这个 PR 删除了原来无条件返回 `EPERM` 的方法，使 Go 自动使用嵌入类型提供的实现。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    A["chmod / chown / fchmod"] --> B["VFS"]
    B --> C["kernfs"]
    C --> D["mqfs.rootInode"]

    D --> E["复用 kernfs.InodeAttrs.SetStat"]

    E --> F{"vfs.CheckSetStat<br/>调用者是否有权限？"}

    F -->|"没有权限"| G["返回 EPERM 等错误"]
    F -->|"具备权限"| H["更新 inode 属性"]

    H --> I["UID / GID"]
    H --> J["Mode"]
    H --> K["访问及修改时间"]

    style E fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style G fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style H fill:#dcfce7,stroke:#16a34a,color:#166534
```

这个设计的好处是直接复用现有权限检查逻辑，避免 mqfs 维护另一套容易产生行为差异的实现。

对应源码：[mqfs/root.go](https://github.com/akernel-dev/gvisor/blob/ed1779a7875a6510ef720122eba8304d92f19d98/pkg/sentry/fsimpl/mqfs/root.go)、[kernfs/inode_impl_util.go](https://github.com/akernel-dev/gvisor/blob/ed1779a7875a6510ef720122eba8304d92f19d98/pkg/sentry/fsimpl/kernfs/inode_impl_util.go#L300-L342)。

---

### 五、第二个修复：正确处理共享 inode 和只读挂载

这是整个 PR 中架构上更值得关注的部分。

如果只完成前面的修改，还会留下只读挂载的权限问题。

#### 5.1 同一个 IPC Namespace 可以挂载多次

假设一个容器执行以下操作。

```bash
mount -t mqueue none /mnt/mq1
mount -t mqueue none /mnt/mq2

mount -o remount,bind,ro /mnt/mq2
```

此时有两个挂载点，但它们共享同一套消息队列文件系统。

```mermaid
flowchart TD
    subgraph NS["同一个 IPC Namespace"]
        R["POSIX Queue Registry"]

        subgraph Mounts["两个独立的挂载对象"]
            M1["Mount A<br/>/mnt/mq1<br/>可读写 RW"]
            M2["Mount B<br/>/mnt/mq2<br/>只读 RO"]
        end

        FS["共享 mqfs filesystem"]

        ROOT["共享 rootInode<br/>UID = 0<br/>GID = 0<br/>Mode = 01777"]

        Q1["Queue A"]
        Q2["Queue B"]

        R --> FS
        M1 --> FS
        M2 --> FS

        FS --> ROOT
        ROOT --> Q1
        ROOT --> Q2
    end

    style M1 fill:#dcfce7,stroke:#16a34a,color:#166534
    style M2 fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style ROOT fill:#dbeafe,stroke:#2563eb,color:#1e40af
```

这里有两个不同维度的状态。

| 状态         | 存放位置                  | 是否共享 |
| ------------ | ------------------------- | -------- |
| UID          | inode                     | 共享     |
| GID          | inode                     | 共享     |
| Mode         | inode                     | 共享     |
| 消息队列集合 | IPC Namespace 对应的 mqfs | 共享     |
| Read-only    | Mount                     | 各自独立 |

因此，不能简单地在 `rootInode` 内增加一个 `readOnly` 字段。

否则一个挂载点变成只读，会错误地影响其他可写挂载点。

对应源码：[mqfs/mqfs.go](https://github.com/akernel-dev/gvisor/blob/ed1779a7875a6510ef720122eba8304d92f19d98/pkg/sentry/fsimpl/mqfs/mqfs.go#L48-L70)。

#### 5.2 正确的写入检查流程

PR 在 kernfs 公共层增加了一个统一方法。

```go
func (d *Dentry) setStat(
    ctx context.Context,
    mnt *vfs.Mount,
    creds *auth.Credentials,
    opts vfs.SetStatOptions,
) error {
    if opts.Stat.Mask == 0 {
        return nil
    }

    if err := mnt.CheckBeginWrite(); err != nil {
        return err
    }
    defer mnt.EndWrite()

    return d.inode.SetStat(
        ctx, mnt.Filesystem(), creds, opts,
    )
}
```

关键是将本次操作实际使用的 `Mount` 传递进来。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    A["chmod /mnt/mq1"] --> B["Mount A · RW"]
    C["chmod /mnt/mq2"] --> D["Mount B · RO"]

    B --> E["Dentry.setStat"]
    D --> E

    E --> F{"Mount.CheckBeginWrite"}

    F -->|"只读挂载"| G["EROFS"]
    F -->|"取得写引用"| H["Inode.SetStat"]

    H --> I{"调用者有修改权限？"}

    I -->|"否"| J["权限错误"]
    I -->|"是"| K["更新共享 inode"]

    J --> L["Mount.EndWrite"]
    K --> L

    L --> M["返回操作结果"]

    style G fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style J fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style K fill:#dcfce7,stroke:#16a34a,color:#166534
    style F fill:#fef3c7,stroke:#d97706,color:#92400e
```

由此形成两层独立检查。

1. **Mount 层**判断当前挂载是否允许写入。
2. **Inode 层**判断当前用户是否允许修改属性。

即使 inode 的权限检查失败，`defer mnt.EndWrite()` 也会释放写引用，避免影响后续只读重挂载。

对应源码：[kernfs/filesystem.go](https://github.com/akernel-dev/gvisor/blob/ed1779a7875a6510ef720122eba8304d92f19d98/pkg/sentry/fsimpl/kernfs/filesystem.go#L960-L989)。

---

### 六、为什么还需要处理已经打开的 FD？

文件系统操作可以通过路径执行，也可以通过文件描述符执行。

例如：

```c
int fd = open("/mnt/mq2", O_RDONLY | O_DIRECTORY);

chmod("/mnt/mq2", 0700);
fchmod(fd, 0700);
```

虽然最终操作的是同一个目录，但在 gVisor 内部走的是不同入口。

#### 6.1 本次统一了两条调用路径

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    subgraph Path["基于路径的操作"]
        A["chmod / chown"]
        B["Filesystem.SetStatAt"]
        C["rp.Mount()"]

        A --> B --> C
    end

    subgraph FD["基于文件描述符的操作"]
        D["fchmod / fchown"]
        E["GenericDirectoryFD.SetStat"]
        F["fd.vfsfd.Mount()"]

        D --> E --> F
    end

    C --> G["统一的 Dentry.setStat"]
    F --> G

    G --> H["Mount.CheckBeginWrite"]
    H --> I["Inode.SetStat"]
    I --> J["Mount.EndWrite"]

    style G fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style H fill:#fef3c7,stroke:#d97706,color:#92400e
```

这样可以保证路径和目录 FD 使用相同的挂载写入检查规则。

#### 6.2 一个容易遗漏的场景

如果先打开 FD，然后将挂载改成只读，会发生什么？

```mermaid
sequenceDiagram
    participant App as 应用进程
    participant A as Mount A
    participant B as Mount B
    participant Root as 共享 rootInode

    App->>B: open 目录
    B-->>App: 返回 fd

    App->>B: fchmod(fd, 0700)
    B->>Root: 更新 Mode 为 0700
    Root-->>App: 成功

    App->>B: remount 为只读
    B-->>App: 成功

    App->>B: fchmod(fd, 0755)
    B-->>App: EROFS

    App->>A: chmod(01777)
    A->>Root: 更新 Mode 为 01777
    Root-->>App: 成功

    App->>B: stat 查询属性
    B->>Root: 读取共享属性
    Root-->>App: Mode = 01777
```

这正是本次新增的 `MountedRootAttributes` 测试所覆盖的核心场景。

**已经打开的目录 FD 不能绕过后续生效的只读挂载限制。与此同时，另一个可写挂载修改的属性仍然可见。**

---

### 七、第三个修复：完善 mq_open 的权限语义

根目录现在可以修改权限了，那么这些权限究竟应该如何影响消息队列的使用？

这里需要区分三种操作。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    A["应用访问消息队列"]

    A --> B["普通路径访问<br/>openat"]
    A --> C["打开已有队列<br/>mq_open"]
    A --> D["创建新队列<br/>mq_open + O_CREAT"]

    B --> E["检查目录搜索权限 x"]
    E --> F["检查目标节点权限"]

    C --> G["Registry.Get<br/>按名称查找已有队列"]
    G --> H["检查队列自身的访问权限"]

    D --> I["Registry.New"]
    I --> J["检查根目录写权限 w"]
    J --> K["检查根目录搜索权限 x"]
    K --> L["创建并注册队列"]

    style E fill:#fef3c7,stroke:#d97706,color:#92400e
    style H fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style J fill:#dcfce7,stroke:#16a34a,color:#166534
    style K fill:#dcfce7,stroke:#16a34a,color:#166534
```

#### 7.1 打开已有队列

```c
mq_open("/tasks", O_RDONLY);
```

对于已经存在的队列，按照 Linux 6.16 及之后的查找语义，`mq_open` 通过 IPC Namespace 中的注册表查找队列，并检查队列自身的访问权限。

Linux 在 [fa6fe07d1536](https://github.com/torvalds/linux/commit/fa6fe07d1536361a227d655e69ca270faf28fdbe) 中调整了相关查找行为。

#### 7.2 创建新队列

```c
mq_open("/new_queue", O_CREAT | O_RDWR, 0600, NULL);
```

创建新队列需要修改根目录的内容，因此必须检查根目录权限。

PR 增加了以下逻辑。

```go
if err := root.CheckPermissions(
    ctx,
    creds,
    vfs.MayWrite | vfs.MayExec,
); err != nil {
    return nil, err
}
```

对于目录而言：

- `MayWrite` 表示允许修改目录内容。
- `MayExec` 表示允许搜索目录、访问其中的名称。

两项权限必须同时满足。

对应源码：[mqfs/registry.go](https://github.com/akernel-dev/gvisor/blob/ed1779a7875a6510ef720122eba8304d92f19d98/pkg/sentry/fsimpl/mqfs/registry.go#L86-L121)。

#### 7.3 用实际权限矩阵理解

假设：

- 当前进程是非目录所有者的普通用户。
- 不具有绕过权限检查的 capability。
- 已有队列的权限为 `0644`，当前用户可以读取。
- 使用 Linux 6.16 及之后的 `mq_open` 语义。

| 根目录权限 | 普通路径通过目录检查 | 打开已有队列 | 创建新队列 |
| ---------- | -------------------- | ------------ | ---------- |
| `0700`     | ❌                   | ✅           | ❌         |
| `0711`     | ✅                   | ✅           | ❌         |
| `0722`     | ❌                   | ✅           | ❌         |
| `01777`    | ✅                   | ✅           | ✅         |

其中最容易误解的是 `0722`。

普通用户拥有写权限，但没有目录搜索权限，因此依旧无法创建新队列。

这四组权限正是 PR 中 `MountedRootPermissions` 测试覆盖的场景。

---

### 八、将整个 PR 的实现串起来

下面是修复完成后的整体架构。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    subgraph Application["应用层"]
        A["chmod / chown"]
        B["fchmod / fchown"]
        C["mq_open"]
    end

    subgraph Sentry["gVisor Sentry"]
        subgraph VFS["VFS 与 kernfs 公共层"]
            D["Filesystem.SetStatAt"]
            E["GenericDirectoryFD.SetStat"]
            F["Dentry.setStat"]
            G{"挂载允许写入？"}
            H["InodeAttrs.SetStat"]
            I{"具备属性修改权限？"}
        end

        subgraph IPC["IPC Namespace"]
            J["mq.Registry.FindOrCreate"]
            K{"队列是否存在？"}
            L["Registry.Get<br/>检查队列自身权限"]
            M["Registry.New<br/>检查根目录 w + x"]
        end

        subgraph MQFS["共享 mqfs"]
            N["rootInode<br/>UID / GID / Mode"]
            O["queueInode"]
            P["mq.Queue"]
        end

        R["EROFS"]
        S["EPERM 等权限错误"]
        T["EACCES"]

        A --> D
        B --> E
        D --> F
        E --> F
        F --> G
        G -->|"否"| R
        G -->|"是"| H
        H --> I
        I -->|"否"| S
        I -->|"是"| N

        C --> J
        J --> K
        K -->|"已存在"| L
        K -->|"不存在且请求创建"| M

        L -->|"允许"| O
        L -->|"拒绝"| T
        M -->|"读取根目录权限"| N
        M -->|"允许创建"| O
        M -->|"拒绝"| T

        N -->|"管理子节点"| O
        O --> P
    end

    style F fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style H fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style M fill:#dcfce7,stroke:#16a34a,color:#166534
    style N fill:#dcfce7,stroke:#16a34a,color:#166534
    style R fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style S fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style T fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

整个实现最终建立了四条明确的规则。

| 设计原则                    | 实现方式                         |
| --------------------------- | -------------------------------- |
| 根目录属性可以正常修改      | 复用 `kernfs.InodeAttrs.SetStat` |
| 挂载只读限制独立生效        | 使用实际 Mount 的写引用          |
| 路径与目录 FD 行为一致      | 统一进入 `Dentry.setStat`        |
| 消息队列访问符合 Linux 语义 | 区分已有队列访问和新队列创建     |

---

### 九、实际修改了多少代码？

这个 PR 一共修改了 **7 个文件，新增 162 行，删除 17 行**。

核心实现只涉及四个 Go 文件。

| 文件 | 修改内容 |
| --- | --- |
| [mqfs/root.go](https://github.com/akernel-dev/gvisor/blob/ed1779a7875a6510ef720122eba8304d92f19d98/pkg/sentry/fsimpl/mqfs/root.go) | 删除无条件拒绝属性修改的实现 |
| [mqfs/registry.go](https://github.com/akernel-dev/gvisor/blob/ed1779a7875a6510ef720122eba8304d92f19d98/pkg/sentry/fsimpl/mqfs/registry.go) | 完善队列查找及创建权限检查 |
| [kernfs/filesystem.go](https://github.com/akernel-dev/gvisor/blob/ed1779a7875a6510ef720122eba8304d92f19d98/pkg/sentry/fsimpl/kernfs/filesystem.go) | 增加统一的挂载写引用检查 |
| [kernfs/fd_impl_util.go](https://github.com/akernel-dev/gvisor/blob/ed1779a7875a6510ef720122eba8304d92f19d98/pkg/sentry/fsimpl/kernfs/fd_impl_util.go) | 目录 FD 复用统一属性修改流程 |

其余三个文件用于回归测试及构建依赖。

根据 [PR #25 的验证记录](https://github.com/akernel-dev/gvisor/pull/25)，最终版本的验证结果包括：

- Linux 6.8、Linux 7.0 原生环境各通过 21 个 MQ 测试。
- systrap、ptrace、KVM 各通过 21 个 MQ 测试。
- 12 个相关 Bazel 测试目标全部通过。
- 7 个候选清单测试全部通过。
- 较早版本已在 OCI 和 RAFS v6 上通过全部 13 项端到端验证，最终补充提交没有重新执行这一层验证。

---

### 十、这个 PR 的长期架构价值

我认为这里最有价值的地方，是把权限管理放回了各自应该负责的层级。

```mermaid
flowchart BT
    A["Mount<br/>当前挂载是否允许写入"]
    B["Inode<br/>当前用户是否有权修改属性"]
    C["mqfs<br/>消息队列特有的访问规则"]
    D["应用程序<br/>获得符合 Linux 预期的行为"]

    A --> B
    B --> C
    C --> D

    style A fill:#e0e7ff,stroke:#4f46e5,color:#312e81
    style B fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style C fill:#dcfce7,stroke:#16a34a,color:#166534
    style D fill:#fef3c7,stroke:#d97706,color:#92400e
```

这里表达的是职责分层，各类系统调用根据自身语义使用相应的检查。

这也解释了为什么修复一个 Terminal-Bench 兼容性问题，需要同时调整 kernfs 和 mqfs。前者解决虚拟文件系统的通用挂载语义，后者解决 POSIX 消息队列特有的权限语义。

**最终，AKernel 在保持原有沙箱隔离和权限约束的前提下，获得了更加接近原生 Linux 的容器兼容性。**

---

## 下篇 · `distributed-dedup` 验证流程与权限错误溯源

### 一、为什么 distributed-dedup 会涉及 `/dev/mqueue`？

#### 1.1 先理解这个任务是怎么评分的

`distributed-dedup` 要求 Agent 使用 Scala 和 Spark 实现一个分布式数据去重算法。

验证程序需要比较两套实现：

- **Human**：专家提供的参考实现。
- **Submission**：Agent 提交的实现。

除了验证计算结果，还需要比较执行时间、内存消耗、Shuffle 数据量等性能指标。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    A["distributed-dedup"] --> B["Agent 编写 Scala 去重算法"]
    B --> C["提交 SubmissionDedup.scala"]

    C --> D["启动独立 Verifier 容器"]

    D --> E["Human<br/>专家参考实现"]
    D --> F["Submission<br/>Agent 提交实现"]

    E --> G["执行 3 次独立计算"]
    F --> H["执行 3 次独立计算"]

    G --> I["汇总计算结果与性能指标"]
    H --> I

    I --> J["pytest 执行 13 项断言"]
    J --> K["生成 reward.txt"]

    style D fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style E fill:#dcfce7,stroke:#16a34a,color:#166534
    style F fill:#fef3c7,stroke:#d97706,color:#92400e
    style J fill:#dcfce7,stroke:#16a34a,color:#166534
```

这里有一个重要的历史背景。

Terminal-Bench 在 [PR #2535](https://github.com/harbor-framework/terminal-bench/pull/2535) 中，将 `distributed-dedup` 升级到了 **2.4.0**，引入了以下机制：

- 每套实现进行三次独立性能测量。
- 每次使用新的 Worker 和 JVM。
- 每次计算结束后重置临时状态。
- 允许单次计算内部使用 checkpoint。

这正是我们当时运行的任务版本。

---

#### 1.2 为什么需要重置临时状态？

假设第一轮 Spark 执行产生了一些中间结果，第二轮可以直接复用这些结果，那么第二轮的耗时就无法准确反映算法的实际性能。

```mermaid
flowchart LR
    subgraph R1["第一轮计算"]
        A["Spark JVM 1"]
        B["生成中间计算结果"]
        A --> B
    end

    subgraph Shared["容器内共享状态"]
        C["/tmp"]
        D["/var/tmp"]
        E["/dev/shm"]
        F["/dev/mqueue"]
    end

    subgraph R2["第二轮计算"]
        G["Spark JVM 2"]
        H["性能测量结果"]
        G --> H
    end

    B -.-> C
    B -.-> D
    B -.-> E
    B -.-> F

    C -.-> G
    D -.-> G
    E -.-> G
    F -.-> G

    style Shared fill:#ea580c,fill-opacity:0.08,stroke:#ea580c
    style F fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style H fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

图中表示的是验证程序需要防范的潜在跨轮次状态，并不意味着 Spark 实际使用了其中所有目录。

| 路径          | 用途           | 为什么需要隔离                   |
| ------------- | -------------- | -------------------------------- |
| `/tmp`        | 普通临时文件   | 可能残留计算结果                 |
| `/var/tmp`    | 临时文件       | 可能跨进程保留数据               |
| `/dev/shm`    | POSIX 共享内存 | 可在进程间共享数据               |
| `/dev/mqueue` | POSIX 消息队列 | 队列可以在创建进程退出后继续存在 |

尤其是 POSIX 消息队列具有内核持久性，创建它的进程退出后，队列仍然可能存在，直到被显式删除或相应生命周期结束。参考 [Linux mq_overview(7)](https://man7.org/linux/man-pages/man7/mq_overview.7.html)。

因此，任务作者将 `/dev/mqueue` 纳入了统一的临时状态管理范围。

---

### 二、到底是谁执行了 chown 和 chmod？

先给出完整的代码调用链。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    A["Harbor 0.28.0"] --> B["trial.py<br/>_run_separate_verifier()"]

    B --> C["verifier.py<br/>Verifier.verify()"]

    C --> D["/tests/test.sh"]

    D --> E["/tests/run_benchmark.py<br/>main()"]

    E --> F["/tests/isolate_sample.py<br/>isolate_shared_paths()"]

    F --> G["os.chown(path, 0, 0)"]
    G --> H["os.chmod(path, 0700)"]

    H --> I["初始化 RewardKit Worker"]

    I --> J["启动 JVM / Spark"]
    J --> K["执行去重算法"]

    style A fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style F fill:#fef3c7,stroke:#d97706,color:#92400e
    style G fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style H fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style J fill:#dcfce7,stroke:#16a34a,color:#166534
```

可以明确区分各组件的职责。

| 组件                    | 实际行为                             |
| ----------------------- | ------------------------------------ |
| AKernel                 | 提供运行环境                         |
| Docker / Compose        | 创建并启动容器                       |
| Harbor                  | 调度任务和验证程序                   |
| `test.sh`               | 启动验证脚本                         |
| `run_benchmark.py`      | 负责性能测试编排                     |
| **`isolate_sample.py`** | **直接执行 chown、chmod 和环境清理** |
| RewardKit Worker        | 在隔离身份下执行每轮计算             |
| Spark                   | 执行实际去重算法                     |
| gVisor                  | 实现和处理 Linux 系统调用            |

下面我们逐层看实际代码。

---

### 三、第一阶段：Harbor 启动独立 Verifier

#### 3.1 任务配置

在 [`distributed-dedup/task.toml`](https://github.com/harbor-framework/terminal-bench/blob/4070d6cef56a7d20cb5dc98d5e10ada88a6b9440/tasks/distributed-dedup/task.toml#L6-L16) 中，可以看到任务只收集一个 Scala 提交文件。

```toml
artifacts = [
  "/app/submission/src/main/scala/tb/dedup/submission/SubmissionDedup.scala",
]
```

同时配置了独立的验证环境。

```toml
[verifier]
timeout_sec = 3900.0
environment_mode = "separate"
```

这意味着 Agent 执行环境和 Verifier 执行环境是分开的。

```mermaid
sequenceDiagram
    autonumber

    participant H as Harbor
    participant D as Docker Compose
    participant A as Agent 容器
    participant V as Verifier 容器

    H->>D: 创建 Agent 环境
    D->>A: 启动容器
    H->>A: 执行 Oracle 或 Agent

    A->>A: 生成 SubmissionDedup.scala
    A-->>H: 收集提交文件

    H->>D: 创建独立 Verifier 环境
    D->>V: 启动 Verifier 容器

    H->>V: 上传 SubmissionDedup.scala
    H->>V: 准备测试脚本
    H->>V: 执行 /tests/test.sh

    Note over V: 从这里开始进入任务自己的验证逻辑
```

对应 Harbor 0.28.0 的实际源码：

- [trial.py 第 1073–1117 行](https://github.com/harbor-framework/harbor/blob/5e117052dfa4a6262c93fc5d5655473b0ce38969/src/harbor/trial/trial.py#L1073-L1117)
- [verifier.py 第 198–310 行](https://github.com/harbor-framework/harbor/blob/5e117052dfa4a6262c93fc5d5655473b0ce38969/src/harbor/verifier/verifier.py#L198-L310)

Harbor 本身也会执行一次 `chmod +x`，但操作对象是 `/tests/test.sh`，用于赋予脚本执行权限。

这与 `/dev/mqueue` 的权限修改是两个独立操作。

---

### 四、第二阶段：test.sh 启动性能验证程序

实际入口位于 [`tests/test.sh` 第 14–19 行](https://github.com/harbor-framework/terminal-bench/blob/4070d6cef56a7d20cb5dc98d5e10ada88a6b9440/tasks/distributed-dedup/tests/test.sh#L14-L19)。

```bash
cd /app
BENCH_LOG=/tmp/dedup_bench.log
set +e
/opt/rewardkit/bin/python -I /tests/run_benchmark.py
WORKER_STATUS=$?
if [ "$WORKER_STATUS" -eq 70 ]; then exit 70; fi
```

这里有一个非常重要的细节。

如果 `run_benchmark.py` 返回退出码 `70`，整个验证脚本直接退出。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    A["test.sh"] --> B["执行 run_benchmark.py"]

    B --> C{"退出码是否为 70？"}

    C -->|"是"| D["直接 exit 70"]
    C -->|"否"| E["读取 Benchmark 日志"]

    E --> F["执行 pytest"]
    F --> G{"13 项断言是否通过？"}

    G -->|"通过"| H["reward.txt = 1"]
    G -->|"失败"| I["reward.txt = 0"]

    D --> J["没有生成 reward.txt"]

    style D fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style J fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style H fill:#dcfce7,stroke:#16a34a,color:#166534
```

退出码 `70` 表示验证环境准备失败。

这也解释了为什么我们当时看到 Harbor 报告的是 `RewardFileNotFoundError`，而不是普通的测试断言失败。

---

### 五、第三阶段：run_benchmark.py 初始化隔离环境

这是整个问题开始出现的位置。

在 [`tests/run_benchmark.py` 第 97–111 行](https://github.com/harbor-framework/terminal-bench/blob/4070d6cef56a7d20cb5dc98d5e10ada88a6b9440/tasks/distributed-dedup/tests/run_benchmark.py#L97-L111) 中，验证程序通过 `runpy.run_path()` 加载隔离模块。

核心代码如下。

```python
boundary = runpy.run_path(
    str(Path(__file__).with_name("isolate_sample.py"))
)

try:
    shared_dirs = boundary["isolate_shared_paths"]()
except (OSError, RuntimeError) as error:
    raise WorkerSetupError(str(error)) from error

worker = Worker(
    private_paths=(
        Path("/tests"),
        Path("/logs/verifier"),
        Path("/app"),
    ),
    env=ENV,
)
```

注意调用顺序。

```mermaid
sequenceDiagram
    autonumber

    participant T as test.sh
    participant B as run_benchmark.py
    participant I as isolate_sample.py
    participant W as RewardKit Worker
    participant S as Spark JVM

    T->>B: 启动 main()
    B->>I: runpy.run_path()
    B->>I: isolate_shared_paths()

    rect rgba(220, 38, 38, 0.09)
        Note over I: 收紧共享目录权限
        I->>I: chown 和 chmod
    end

    alt 初始化成功
        I-->>B: 返回 shared_dirs
        B->>W: 创建 Worker
        B->>W: 执行隔离能力预检查
        B->>W: 执行性能测试
        W->>S: 启动 JVM
    else 初始化失败
        I-->>B: 抛出 OSError
        B->>B: 包装为 WorkerSetupError
        B-->>T: 返回退出码 70
    end
```

**发生 `/dev/mqueue` 错误时，连 RewardKit Worker 都还没有创建，更没有执行 Spark。**

---

### 六、第四阶段：真正执行 chown 和 chmod 的代码

这是最关键的源码。

文件为 [`tests/isolate_sample.py` 第 13–57 行](https://github.com/harbor-framework/terminal-bench/blob/4070d6cef56a7d20cb5dc98d5e10ada88a6b9440/tasks/distributed-dedup/tests/isolate_sample.py#L13-L57)。

#### 6.1 首先检查执行身份

```python
def isolate_shared_paths() -> list[str]:
    if os.geteuid() != 0:
        raise RuntimeError(
            "Filesystem preparation requires root"
        )

    shared = set()
```

验证程序要求以 root 身份执行文件系统的准备工作。

这也是为什么简单地将问题归因于容器内用户不是 root，并不能解释当时的现象。

#### 6.2 扫描整个文件系统

接着，验证程序会扫描根文件系统，收紧可共享写入的路径。

```python
for directory, dirs, files in os.walk(
    "/", topdown=True, onerror=fail, followlinks=False
):
    if directory == "/":
        dirs[:] = [
            name for name in dirs
            if name not in {"proc", "sys", "dev"}
        ]
```

可以看到，它特意排除了三个特殊目录：

```text
/proc
/sys
/dev
```

那么为什么最后又会访问 `/dev/mqueue`？

因为紧接着有一段**显式指定特殊共享目录的代码**。

#### 6.3 问题的直接触发点

第 49–56 行：

```python
for name in ("/tmp", "/var/tmp", "/dev/shm", "/dev/mqueue"):
    path = Path(name)

    if path.exists():
        if path.is_symlink() or not path.is_dir():
            raise RuntimeError(
                f"Expected a real temporary directory: {path}"
            )

        os.chown(path, 0, 0)
        os.chmod(path, 0o700)
        shared.add(name)
```

这就是直接原因。

它逐个处理四个目录，并尝试统一设置为 `root:root` 和 `0700`。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    A["isolate_shared_paths()"] --> B["检查当前 EUID = 0"]

    B --> C["扫描根文件系统"]
    C --> D["跳过 /proc、/sys、/dev"]

    D --> E["显式处理共享目录清单"]

    E --> F1["/tmp"]
    F1 --> F2["/var/tmp"]
    F2 --> F3["/dev/shm"]
    F3 --> F4["/dev/mqueue"]

    F4 --> G["os.chown(path, 0, 0)"]
    G --> H["os.chmod(path, 0700)"]
    H --> I["加入 shared_dirs 集合"]

    style E fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style F4 fill:#fef3c7,stroke:#d97706,color:#92400e
    style G fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style H fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

还有一个很容易忽略的细节：

即使 `/dev/mqueue` 本来就属于 `root:root`，代码仍会执行：

```python
os.chown(path, 0, 0)
```

它没有先比较目录当前的 UID 和 GID。

因此，旧版 gVisor 中无条件返回 `EPERM` 的实现必然会影响这条调用路径。

---

### 七、第五阶段：为什么每轮还要重复修改权限？

初始准备只是第一步。

验证程序还定义了一个 Python 上下文管理器 `sample_filesystem()`，用于管理每次 Worker 执行前后的文件系统状态。

源码位于 [`isolate_sample.py` 第 65–96 行](https://github.com/harbor-framework/terminal-bench/blob/4070d6cef56a7d20cb5dc98d5e10ada88a6b9440/tasks/distributed-dedup/tests/isolate_sample.py#L65-L96)。

下面保留关键逻辑，省略部分目录身份校验。

```python
@contextmanager
def sample_filesystem(shared_dirs):
    paths = [Path(name) for name in shared_dirs]

    # 记录执行前的目录内容
    baseline = ...

    try:
        for path in paths:
            os.chown(path, 0, 0)
            os.chmod(path, 0o1777)

        yield

    finally:
        for path in paths:
            os.chmod(path, 0o700)

        # 清理本轮计算新增的文件和目录
        ...
```

这里有两种权限模式。

| 权限    | 含义                                | 使用阶段                 |
| ------- | ----------------------------------- | ------------------------ |
| `0700`  | 只有所有者可以访问                  | 隔离准备及每次计算结束后 |
| `01777` | 所有用户可以读写搜索，带 sticky bit | 每次 Worker 执行期间     |

其中 `01777` 就是常见的 `/tmp` 权限模式。

#### 完整的单轮执行时序

```mermaid
sequenceDiagram
    autonumber

    participant B as run_benchmark.py
    participant I as isolate_sample.py
    participant F as 共享临时目录
    participant W as RewardKit Worker
    participant J as Spark JVM

    B->>I: 进入 sample_filesystem()

    I->>F: 记录目录 inode 和已有内容
    I->>F: chown root:root
    I->>F: chmod 01777

    Note over F: 临时开放写入权限

    I-->>B: yield

    B->>W: worker.run()
    W->>W: 使用新的执行身份
    W->>J: 启动独立 JVM

    J->>J: 执行 Spark 去重算法
    J->>J: 生成性能数据
    J-->>W: 返回计算结果

    W->>W: 清理本轮执行进程
    W-->>B: 返回结果及日志

    B->>I: 离开上下文，进入 finally

    I->>F: chmod 0700
    I->>F: 删除本轮新增内容
    I->>F: 校验目录恢复情况

    Note over F: 恢复隔离状态

    I-->>B: 本轮清理完成
```

因此，整个过程中 `/dev/mqueue` 的权限会反复变化。

```mermaid
stateDiagram-v2
    state "初始挂载 01777" as Initial
    state "隔离状态 0700" as Closed
    state "允许临时写入 01777" as Open
    state "Worker 执行计算" as Running
    state "清理本轮新增状态" as Cleanup
    state "验证完成" as Done

    [*] --> Initial
    Initial --> Closed: chown root 和 chmod 0700
    Closed --> Open: chown root 和 chmod 01777
    Open --> Running: worker.run
    Running --> Cleanup: chmod 0700
    Cleanup --> Closed: 完成清理及校验
    Closed --> Done: 所有测量完成
    Done --> [*]
```

---

### 八、整个任务一共会执行多少次 chown 和 chmod？

从 [`run_benchmark.py` 第 104–147 行](https://github.com/harbor-framework/terminal-bench/blob/4070d6cef56a7d20cb5dc98d5e10ada88a6b9440/tasks/distributed-dedup/tests/run_benchmark.py#L104-L147) 可以看到，所有 Worker 调用都会经过统一的包装函数。

```python
def run(command, **kwargs):
    with boundary["sample_filesystem"](shared_dirs):
        return worker.run(command, **kwargs)
```

这个函数先执行一次隔离能力预检查，然后执行六次正式计算。

```mermaid
flowchart TD
    A["初始化共享目录"] --> B["Preflight<br/>执行 /bin/true"]

    B --> C1["Sample 1 · Human"]
    C1 --> C2["Sample 1 · Submission"]

    C2 --> D1["Sample 2 · Submission"]
    D1 --> D2["Sample 2 · Human"]

    D2 --> E1["Sample 3 · Human"]
    E1 --> E2["Sample 3 · Submission"]

    E2 --> F["聚合性能数据"]
    F --> G["pytest 评分"]

    style A fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style B fill:#fef3c7,stroke:#d97706,color:#92400e
    style C1 fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style D2 fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style E1 fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style C2 fill:#dcfce7,stroke:#16a34a,color:#166534
    style D1 fill:#dcfce7,stroke:#16a34a,color:#166534
    style E2 fill:#dcfce7,stroke:#16a34a,color:#166534
```

假设 `/dev/mqueue` 存在，并且完整执行成功，根据源码可以计算出：

| 执行阶段            | chown |  chmod |
| ------------------- | ----: | -----: |
| 初始化共享目录      |     1 |      1 |
| Preflight           |     1 |      2 |
| Human 三次计算      |     3 |      6 |
| Submission 三次计算 |     3 |      6 |
| **合计**            | **8** | **15** |

也就是说，**一次成功的完整验证，仅针对 `/dev/mqueue` 就会执行 23 次属性修改操作。**

这是按照代码控制流计算出的正常执行次数，并非当时失败现场的 syscall 采样结果。

---

### 九、这些调用如何进入 AKernel 和 gVisor？

先看 `/dev/mqueue` 是谁创建的。

当时 AKernel DinD 使用的是 Docker Engine 28.3.3。Docker 的默认 Linux OCI 配置中，已经包含了 `mqueue` 挂载。

参考 [Moby v28.3.3 · oci/defaults.go](https://github.com/moby/moby/blob/v28.3.3/oci/defaults.go#L95-L105)。

```go
{
    Destination: "/dev/mqueue",
    Type:        "mqueue",
    Source:      "mqueue",
    // ...
}
```

所以即使这个任务本身从未要求使用 POSIX 消息队列，Verifier 容器仍然会有这个挂载点。

实际运行架构如下。

```mermaid
---
config: { flowchart: { wrappingWidth: 300 } }
---
flowchart TD
    H["Harbor 0.28.0"]

    subgraph AK["AKernel Standalone"]
        SDK["AKernel SDK"]
        SD["sandboxd"]

        subgraph Sandbox["gVisor / runsc Sandbox"]
            D["内层 Docker Engine 28.3.3"]
            C["Docker Compose"]

            subgraph V["distributed-dedup Verifier 容器"]
                T["test.sh"]
                P["run_benchmark.py"]
                I["isolate_sample.py"]
                M["/dev/mqueue"]

                T --> P --> I
                I -->|"chown / chmod"| M
            end

            subgraph S["gVisor Sentry"]
                SYS["Linux Syscall"]
                VFS["VFS"]
                K["kernfs"]
                MQ["mqfs.rootInode"]

                SYS --> VFS --> K --> MQ
            end

            D --> C
            C --> V
            M --> SYS
        end

        SDK --> SD
        SD --> Sandbox
    end

    H --> SDK

    style I fill:#fef3c7,stroke:#d97706,color:#92400e
    style M fill:#fef3c7,stroke:#d97706,color:#92400e
    style MQ fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

在这个架构中，Verifier 认为自己在普通 Linux 容器中执行 Python 系统调用。

实际上，这些系统调用由外层 gVisor Sentry 处理。

---

### 十、修复前的完整失败时序图

结合 Python 代码和旧版本 gVisor 的实现，可以还原出以下调用链。

```mermaid
sequenceDiagram
    autonumber

    participant H as Harbor
    participant T as test.sh
    participant B as run_benchmark.py
    participant I as isolate_sample.py
    participant S as gVisor Syscall
    participant V as VFS / kernfs
    participant M as mqfs.rootInode

    H->>T: 启动独立验证脚本
    T->>B: Python 执行 main()
    B->>I: isolate_shared_paths()

    I->>I: 检查当前为 root
    I->>I: 处理 tmp、var/tmp、dev/shm

    I->>S: os.chown("/dev/mqueue", 0, 0)
    S->>S: 构造 UID、GID 属性更新请求
    S->>V: VFS.SetStatAt()
    V->>V: Filesystem.SetStatAt()
    V->>M: rootInode.SetStat()

    rect rgba(220, 38, 38, 0.09)
        M-->>V: EPERM
        V-->>S: EPERM
        S-->>I: Operation not permitted
    end

    I-->>B: OSError
    B->>B: 转换为 WorkerSetupError

    B-->>T: return 70
    T-->>H: exit 70

    H->>H: 查找 reward.txt 和 reward.json
    H->>H: RewardFileNotFoundError

    Note over H,M: Worker 尚未创建，Spark 尚未启动
```

旧版 gVisor 的调用分别经过：

1. [sys_file.go · Chown / fchownat](https://github.com/akernel-dev/gvisor/blob/a713089b3881f49aa573a8e1bfc32b0c1e30f612/pkg/sentry/syscalls/linux/sys_file.go#L1361-L1424)
2. [kernfs/filesystem.go · SetStatAt](https://github.com/akernel-dev/gvisor/blob/a713089b3881f49aa573a8e1bfc32b0c1e30f612/pkg/sentry/fsimpl/kernfs/filesystem.go#L960-L981)
3. [mqfs/root.go · SetStat](https://github.com/akernel-dev/gvisor/blob/a713089b3881f49aa573a8e1bfc32b0c1e30f612/pkg/sentry/fsimpl/mqfs/root.go#L77-L80)

最后进入：

```go
func (*rootInode) SetStat(
    context.Context,
    *vfs.Filesystem,
    *auth.Credentials,
    vfs.SetStatOptions,
) error {
    return linuxerr.EPERM
}
```

这就是最终失败的位置。

#### 究竟是 chown 先失败，还是 chmod 先失败？

根据实际代码：

```python
os.chown(path, 0, 0)     # 第 54 行
os.chmod(path, 0o700)    # 第 55 行
```

旧版 `rootInode.SetStat()` 无条件拒绝属性修改，因此结合代码顺序判断，**首次失败应当发生在第 54 行的 `os.chown()`，随后第 55 行的 `os.chmod()` 尚未执行。**

当时保留的失败日志没有记录逐条 syscall，所以这一点属于源码控制流推断。能够直接确认的是 `/dev/mqueue` 属性操作返回了 `EPERM`。

---

### 十一、与当时真实运行日志交叉验证

我重新检查了 12 月 10 日保留的原始实验产物。

#### OCI 环境

`test-stdout.txt` 摘录

```text
[Errno 1] Operation not permitted: '/dev/mqueue'
```

#### RAFS v6 环境

`test-stdout.txt` 摘录

```text
[Errno 1] Operation not permitted: '/dev/mqueue'
```

#### Harbor 最终报告的异常

`exception.txt` 摘录

```text
harbor.verifier.verifier.RewardFileNotFoundError:
No reward file found
```

还有一项能够帮助确认失败阶段的证据。

`run_benchmark.py` 对两个阶段的异常进行了不同包装。

| 失败阶段 | 错误信息 |
| --- | --- |
| 初始化 `isolate_shared_paths()` | 直接保留原始 Python 异常 |
| 每轮 `sample_filesystem()` | 增加 `Temporary filesystem reset failed` 前缀 |

实际日志里没有第二种错误前缀，进一步支持了失败发生在**初始隔离准备阶段**的判断。

---

### 十二、PR #25 修复后的完整执行时序

```mermaid
sequenceDiagram
    autonumber

    participant H as Harbor
    participant B as Benchmark
    participant I as Isolation
    participant V as gVisor VFS
    participant M as mqfs
    participant W as Worker / Spark

    H->>B: 启动 Verifier

    B->>I: isolate_shared_paths()

    I->>V: chown /dev/mqueue
    V->>V: 检查 Mount 可写
    V->>M: InodeAttrs.SetStat()
    M->>M: 检查调用者权限
    M-->>I: 成功

    I->>V: chmod 0700
    V->>M: 更新根目录 Mode
    M-->>I: 成功

    I-->>B: 返回 shared_dirs

    B->>W: 创建 RewardKit Worker
    B->>W: Preflight

    loop 3 轮 Human 和 Submission
        B->>I: 准备本轮文件系统
        I->>V: chown root 和 chmod 01777
        V-->>I: 成功

        B->>W: 启动独立 JVM
        W->>W: Spark 去重计算
        W-->>B: 返回性能指标

        B->>I: 清理本轮文件系统
        I->>V: chmod 0700
        I->>I: 清理新增状态
    end

    B->>B: 汇总性能指标
    B-->>H: 进入 pytest 验证

    H->>H: 13 项断言通过
    H->>H: reward = 1
```

当时使用[早期修复版本 `8a8f15e5f92d`](https://github.com/akernel-dev/gvisor/pull/25) 重新执行原始任务，结果如下。

| 环境                 | 修复前 | 修复后    |
| -------------------- | ------ | --------- |
| Native Docker        | 13/13  | 基线      |
| AKernel DinD OCI     | EPERM  | **13/13** |
| AKernel DinD RAFS v6 | EPERM  | **13/13** |

原始成功日志：

- OCI 验证结果，`test-stdout.txt` 第 216 行
- RAFS v6 验证结果，`test-stdout.txt` 第 216 行

我还逐字节比较了修复前后使用的 `test.sh`、`run_benchmark.py` 和 `isolate_sample.py`，三个文件完全一致。它们也与当时锁定的 Terminal-Bench 源码版本 `4070d6cef56a` 一致。

这说明验证程序没有被放宽，原有测试逻辑得到了完整保留。

---

### 十三、最终结论

如果把整个问题压缩成一张图，就是下面这条因果链。

```mermaid
flowchart TD
    A["Terminal-Bench 需要公平测量 Spark 性能"]
    B["每种算法独立运行三次"]
    C["避免跨轮次复用临时状态"]
    D["Verifier 主动管理共享目录"]
    E["显式包含 /dev/mqueue"]
    F["执行 chown root:root 和 chmod 0700"]
    G["gVisor mqfs 拒绝属性更新"]
    H["Verifier 初始化失败"]
    I["Spark 尚未启动"]
    J["Harbor 找不到 reward.txt"]

    A --> B --> C --> D --> E --> F --> G
    G --> H --> I --> J

    G -.->|"PR #25"| K["复用标准 inode 权限检查"]
    K --> L["授权属性修改成功"]
    L --> M["完整执行 Spark 验证"]
    M --> N["13/13 通过"]

    style E fill:#fef3c7,stroke:#d97706,color:#92400e
    style G fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style J fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style K fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style N fill:#dcfce7,stroke:#16a34a,color:#166534
```

这次排查还有一个值得重视的架构启示。

**Terminal-Bench 对 AKernel 的 Linux 兼容性要求，既来自 Agent 所执行的业务负载，也来自评测框架自身的环境隔离机制。**

即使一个任务的核心业务完全没有使用 POSIX Message Queue，它的验证程序仍可能依赖消息队列文件系统的权限语义。

这也是为什么完善 gVisor 对 Linux ABI 和虚拟文件系统的兼容性，对 AKernel 这类面向 AI Agent 的通用沙箱产品具有长期价值。
