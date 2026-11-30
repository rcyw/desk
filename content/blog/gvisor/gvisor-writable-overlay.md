---
title: 'gVisor 可写层：内存后端、文件后端与 cgroup 记账'
description: 对照 gVisor Writable Overlay 的内存和文件后端，解释 Sentry、宿主 Page Cache、回写与 cgroup 记账的关系。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'gVisor · Filesystem Guide'
    url: https://gvisor.dev/docs/user_guide/filesystem/
  - label: 'Linux Kernel · cgroup v2 Memory Controller'
    url: https://docs.kernel.org/6.12/admin-guide/cgroup-v2.html#memory
    revision: v6.12
  - label: 'Linux Kernel · Page Cache'
    url: https://docs.kernel.org/6.12/mm/page_cache.html
    revision: v6.12
---

gVisor 可写层把文件写到哪儿，会影响宿主机将哪些页面记入 cgroup、怎样回收，以及数据压力落到内存还是存储。本文对照 `memory`、`self` 与 `dir=` 的后端路径。

## 文档目标

这篇笔记解释 gVisor writable overlay 的 backing medium 为什么会显著改变容器的内存行为，重点回答：

1. `--overlay2=root:memory` 中的数据究竟放在哪里。
2. `--overlay2=root:dir=/path` 是否意味着写入不再使用内存。
3. file-backed overlay 与 Linux page cache、writeback 和 cgroup 的关系。
4. 为什么把 writable data 从 memory backing 移到 file backing 可以缓解 OOM，但不能替代正确的内存和磁盘容量管理。
5. 排障时如何区分应用内存、gVisor runtime 开销、shmem 和 file cache。

具体实现和统计字段受 gVisor 版本、Linux 内核及部署方式影响。关于默认后端和回退条件，以部署所用版本的配置与源码为准。

Linux page cache、dirty/writeback 和 memory cgroup 的基础模型见 [Linux Page Cache 与 cgroup OOM](../page-cache-and-cgroup-oom/)。

runtime 在 `runsc create` 前为 readonly image 补齐 `/etc/hosts` 等 bind mount target 时，也可能使用 host OverlayFS 构造 sandbox-private rootfs view。它发生在 gVisor 之外，不是本文讨论的 Sentry writable upper；两者的职责和生命周期区别见 [gVisor Runtime-provided Files：Readonly Rootfs、Mount Target 与私有投影视图](../gvisor-readonly-rootfs-mounts/)。

---

## 1. 先给出核心结论

原先使用 `memory` medium 时，writable upper layer 是由 gVisor application memory 支持的 tmpfs。工作负载在 rootfs 中写入、解压或编译生成的文件，会持续消耗 runsc sandbox 所在 host cgroup 的内存预算；这类数据没有普通磁盘文件作为稳定后备，因此不能像 clean file cache 那样直接丢弃后再从原文件读取。

改成 `dir=/path` 后，gVisor 仍然在 sandbox 内提供 tmpfs/overlay 语义，但会在指定的 host 目录创建普通 backing file，并把它交给 Sentry 的内存文件管理层。Linux 访问这个普通文件时会使用 page cache：

```text
sandbox 写 writable upper
        │
        ▼
gVisor tmpfs / overlay upper
        │
        ▼
host regular backing file
        │
        ├── 热数据驻留 Linux page cache
        ├── dirty page 经 writeback 写入文件系统
        └── clean page 在内存压力下可回收
```

所以准确表述不是：

> `dir=` 完全不占内存。

而是：

> `dir=` 把 writable data 从缺少普通磁盘后备的 application-memory backing，转换成具有 host 文件系统后备的 file-backed memory；它仍会使用 page cache，也可能被 memory cgroup 记账，但 writeback 后的 clean file pages 具有更好的可回收性。

---

## 2. 为什么 rootfs 需要 writable overlay

容器镜像的 lower layer 通常应保持只读。应用仍然期望能够执行：

```text
写 /tmp
安装临时依赖
生成编译产物
修改 /etc 下的运行时文件
创建日志、缓存和中间文件
```

因此运行时通常组合：

```text
只读 lower layer
        +
可写 upper layer
        =
应用看到的 writable rootfs
```

overlay 的“可写”只说明写入进入 upper，并没有规定 upper 的数据必须放在 RAM 还是磁盘文件中。backing medium 决定了真正的资源行为。

### 2.1 runsc `--overlay2` 不等于 Docker storage driver

这里的 `--overlay2` 是 runsc 的配置接口。它让 gVisor 在自己的 VFS 中把只读 lower 和 tmpfs upper 组合成 overlay filesystem：

```text
应用看到的 rootfs
        │
        ▼
gVisor overlay filesystem
        ├── lower：镜像或 host 提供的只读内容
        └── upper：gVisor 内部 tmpfs，保存可见修改
```

它不是 Docker 名为 `overlay2` 的 host storage driver，也不是让 sandbox 直接使用 Linux kernel OverlayFS。两者名称相似，但实现层次和资源边界不同。

### 2.2 哪些操作会在 upper 中产生占用

不能简单理解为“rootfs 上的每个操作都会写 upper”。更准确的规则是：

> 只读访问通常继续使用 lower；任何需要改变 sandbox 所见文件系统状态的操作，都必须在 upper 中保存文件内容或元数据。

| 操作 | upper 中的典型结果 |
| :-- | :-- |
| 读取未修改的 lower 文件 | 通常不创建 writable upper 内容 |
| 新建文件或目录 | 在 upper 创建 inode、目录项、数据和元数据 |
| 写入新文件 | 文件数据与元数据进入 upper |
| 修改 lower 中已有文件 | 发生 copy-up，再在 upper 保存修改后的文件 |
| 修改权限、owner、时间等 | upper 保存覆盖 lower 的元数据状态，具体 copy-up 粒度取决于实现 |
| 删除 lower 中的文件 | upper 创建 whiteout，隐藏 lower 对象 |
| rename、link、symlink | upper 保存新的目录项、链接关系或相关 copy-up 状态 |

因此，使用 `memory` medium 时，并不是每次 `read()` 都按读取量永久增加 writable overlay 内存；真正容易累积的是写文件、copy-up、whiteout、目录项和其他可见修改。

copy-up 尤其需要注意。例如应用只修改 lower 中一个大文件的一小部分，overlay 实现可能需要在 upper 建立该对象并复制数据或元数据，其资源成本不一定等于用户本次 `write()` 的字节数。精确行为应结合 gVisor 当前源码和实验判断。

### 2.3 upper 与 backing medium 是两个不同层次

在当前模型中，writable upper 的文件系统语义始终由 gVisor tmpfs/overlay 提供，backing medium 决定保存 tmpfs 数据的底层对象：

```text
gVisor writable upper
├── memory-backed
│   └── application-memory-backed MemoryFile
│
└── file-backed
    ├── self：mount source 内的 named host file
    └── dir=/path：指定目录内创建后立即 unlink 的 host file
```

所以“一个 RAM backend、一个 file backend”是正确的第一层抽象；进一步看，file backend 又分为 `self` 和 `dir=`，主要区别是 backing file 的位置、名字和外部容量统计方式，而不是 sandbox 内看到不同的 upper filesystem API。

---

## 3. `memory` medium 的实际含义

在 gVisor 配置模型中，`memory` 被定义为由 application memory 支持的 overlay。runsc 将它转换为：

```text
GoferMountConf{
    Upper: MemoryOverlay,
    Size:  <optional limit>,
}
```

Sentry 随后为 upper layer 建立内部 tmpfs，但不会收到独立的 host regular-file filestore FD。

可以用下面的心智模型理解：

```text
application write
      │
      ▼
gVisor VFS / tmpfs upper
      │
      ▼
gVisor application-memory backing
      │
      ▼
runsc sandbox host cgroup memory pressure
```

这里不应粗略等同为“用户进程 heap”。它是由 gVisor 管理、用于保存文件内容的内存，但在 host 资源边界上仍会形成真实内存占用，常表现为 shmem、file 或相关 runtime 内存统计，具体分类取决于 gVisor 和 host kernel 的实现版本。

### 3.1 为什么容易放大 OOM 风险

设任务本身需要：

```text
应用 heap / stack                 1.5 GiB
Sentry、gofer 和其他 runtime       0.3 GiB
writable overlay 文件数据          1.0 GiB
```

如果 host cgroup limit 是 2 GiB，那么即使应用认为自己只使用约 1.5 GiB，整体仍可能达到 2.8 GiB 并触发 memcg OOM。

编译、包管理、解压和生成数据集尤其容易遇到这个问题，因为这些任务会向 rootfs upper 写入大量内容。

### 3.2 Swap 并不等同于普通文件后备

memory-backed tmpfs/shmem 在 host 配置 swap 时可能被换出，但这仍不同于普通文件页：

- clean 普通文件页可直接丢弃，之后从原文件重新读取；
- 没有普通文件后备的数据必须留在 RAM、进入 swap，或在无法继续承载时触发 OOM；
- swap 容量、`memory.swap.max` 和性能退化又形成另一组边界。

因此“主机有 swap”不是继续使用 memory overlay 的通用替代方案。

---

## 4. `dir=/path` 在 gVisor 中如何工作

`dir=/path` 在配置层属于匿名目录 backing medium。其主要生命周期是：

1. runsc 验证 `/path` 是绝对路径和现有目录。
2. gofer 在该目录创建形如 `runsc-filestore-*` 的临时普通文件。
3. 文件创建后立即 unlink，但 FD 保持打开；最后一个 FD 关闭时文件才真正释放。
4. filestore FD 被传入 Sentry。
5. Sentry 使用带 `DiskBackedFile` 标记的 `pgalloc.MemoryFile` 支持 tmpfs upper。
6. sandbox 销毁时释放 MemoryFile、关闭 FD 并回收磁盘空间。

简化关系如下：

```text
--overlay2=root:dir=/filestore
              │
              ▼
host /filestore/runsc-filestore-XXXX
              │ create + unlink, FD remains open
              ▼
donated filestore FD
              │
              ▼
Sentry pgalloc.MemoryFile (DiskBackedFile=true)
              │
              ▼
gVisor tmpfs upper
              │
              ▼
overlay rootfs
```

这仍然是 gVisor 内部 tmpfs upper，不是把 host kernel overlayfs 直接暴露给 sandbox。

---

## 5. 为什么 `dir=` 会走 page cache

backing object 是 host 普通文件。对普通文件进行 buffered write 或 shared mapping 修改时，Linux 通常通过 page cache 管理数据：

```text
首次写入
  └── 分配或取得 file-backed page
      └── 页面变 dirty
          └── writeback 写入文件系统
              └── 页面变 clean
                  └── 内存压力下可以回收
```

因此 `dir=` 同时使用两类资源：

```text
RAM
└── 当前热数据、dirty pages、映射和元数据

Disk / filesystem
└── writeback 后的 backing contents
```

### 5.1 它仍然可能增加 `memory.current`

Page cache 使用真实物理内存，并会受 memory cgroup 记账。filestore 文件由哪个进程和 cgroup 首次实例化页面、runsc/gofer/Sentry 如何组织进程，以及 host kernel 版本，都会影响精确归属。

因此不能把 `dir=` 理解为绕过 memory cgroup：

```text
dir= backing
    ≠ memory.current 永远不增长
    ≠ page cache 不参与 memcg OOM
```

正确预期是：同样写入 1 GiB 文件时，`memory.current` 可能先升高；随着 writeback 和 reclaim，clean file pages 可以被丢弃，驻留内存能够下降，而文件内容仍由磁盘恢复。

### 5.2 dirty page 不能立即回收

刚写入但尚未 writeback 的 page 仍然是 dirty：

```text
dirty file page
    └── 先写入 backing filesystem
        └── 变 clean
            └── 才适合直接回收
```

如果写入速度远高于磁盘 writeback、filestore 很慢或 cgroup limit 极紧，file-backed overlay 仍可能经历内存压力、direct reclaim、writeback stall，甚至 OOM。

---

## 6. `memory`、`self` 与 `dir=` 对比

三种 medium 不会改变应用看到的 upper filesystem API。它们改变的是 gVisor 内部 tmpfs upper 使用哪一种 `MemoryFile` backing：

```text
应用文件操作
    ↓
gVisor overlay filesystem
    ↓
gVisor tmpfs upper
    ↓
选择 backing medium
    ├── memory
    ├── self
    └── dir=/path
```

| Medium | Backing 位置 | Host 文件 | 主要容量资源 | 回收与可观测性 |
| :-- | :-- | :-- | :-- | :-- |
| `memory` | gVisor application memory | 无独立普通文件 | RAM，可能涉及 swap | 不具备普通文件 clean-page 的直接丢弃语义 |
| `self` | mount source 内隐藏文件 | 有，保留名字 | host filesystem + page cache | 便于 Kubernetes 等从 mount source 统计 ephemeral storage |
| `dir=/path` | 指定 host 目录中的匿名临时文件 | 有，创建后 unlink | 指定 filesystem + page cache | 生命周期与 FD 绑定，普通目录扫描看不到已 unlink 文件 |

### 6.1 `memory`：不创建独立的普通 backing file

`memory` 让 upper 数据由 gVisor application-memory-backed `MemoryFile` 承载。它避免普通文件系统 writeback 路径，因此在写入量较小、生命周期短、追求低延迟的 workload 中可能具有性能优势。

但不能把这种优势写成“`memory` 总是更快”：

- file-backed 热页同样可以命中 page cache；
- memory pressure、swap 或 memcg reclaim 可能抵消低延迟优势；
- workload 的 syscall、copy-up、metadata 和 lower-layer 访问也可能是主要瓶颈；
- 大量 writable data 会直接放大 runsc host cgroup 的内存压力。

因此它更适合容量小且可预测的临时写入，不适合作为大量编译产物、包缓存或数据生成的无条件默认方案。

### 6.2 `self`：把 backing file 放在被 overlay 的 source 自己内部

`self` 中的 “self” 表示 backing file 位于当前 mount source 自身：

```text
host rootfs / mount source
├── lower/source 原有内容
└── gVisor hidden filestore file
        └── 支持该 mount 的 tmpfs upper
```

runsc 为这个文件保留 host 路径和名字。为了不让 sandbox 应用看到运行时内部文件，gVisor 会在 overlay 视图中用 whiteout 隐藏它，并在 container 销毁时清理。

这种布局的主要价值是存储归属自然：writable data 与被 overlay 的 rootfs 或 mount 落在同一个 host source 中。Kubernetes、kubelet、filesystem quota 或其他扫描 source 目录的机制更容易把 backing file 计入相应容器的 ephemeral-storage 使用量。

选用 `self` 时，mount source 需要是目录。某些版本会在 source 是普通文件时回退到 `memory`，排障时应同时核对实际 GoferMountConf、runsc 日志和 backing file。

“source 是目录”只是使用 `self` 的必要条件，不代表 filestore 一定能创建成功。runtime 还必须能够在该目录创建和打开普通文件，source filesystem 也必须允许相应操作。支持回退的版本通常在配置阶段处理 source 不是目录的情况。如果目录可见，但因只读权限、文件系统能力或名称冲突无法创建 filestore，容器创建仍可能失败。

### 6.3 `dir=/path`：把 backing file 放入集中 filestore

`dir=/path` 将 backing file 放到 operator 指定的独立目录：

```text
/var/lib/runtime/filestore
├── sandbox A 的 backing file（已 unlink，FD 持有）
├── sandbox B 的 backing file（已 unlink，FD 持有）
└── sandbox C 的 backing file（已 unlink，FD 持有）
```

文件创建后立即 unlink，因此普通目录扫描通常看不到文件名；磁盘空间仍会持续占用，直到最后一个 FD 关闭。这适合 runtime 集中规划独立 XFS、磁盘池、IOPS 和总容量，但也意味着普通 `du` 或 kubelet 对 rootfs source 的扫描不一定能把容量归属到具体容器。

`dir=` 只保证 backing object 是指定目录中的普通文件，不保证该目录背后一定是持久块存储。如果目录位于 tmpfs、RAM disk、host overlay filesystem 或远程文件系统，其容量、writeback、reclaim 和故障行为会随实际 filesystem 改变。希望获得磁盘后备的内存回收特性时，runtime 必须在启动前验证目标路径的 mount、filesystem type 和容量；不能仅凭配置字符串中出现 `dir=` 就认定它已经是 disk-backed。

### 6.4 如何选择

```text
写入量小、低延迟优先、内存容量充足
    └── 考虑 memory

希望 writable data 沿用 rootfs/source 的容量归属和外部统计
    └── 考虑 self

希望 runtime 使用独立、集中管理的 filestore
    └── 考虑 dir=/path
```

`self` 和 `dir=` 都属于 file-backed，都可能使用 host page cache。两者最主要的差异不是“一个走内存、一个走磁盘”，而是 backing file 的位置、是否保留名字、容量如何归属和由谁负责观测。性能则主要取决于实际 backing filesystem、page-cache 命中、writeback、IOPS 和 workload 模式。

### 6.5 为什么支持多种 rootfs 的 runtime 往往选择集中 `dir=`

gVisor 默认 rootfs overlay 使用 `self`，但 runtime 的 rootfs 不一定都是适合注入 runtime-owned 文件的 host directory。常见 lower source 或承载方式还包括：

```text
普通目录
OCI image mount
EROFS image file
lazy rootfs
FUSE mount
共享 language runtime
只读 backing store 或远程挂载目录
```

`self` 需要在被 overlay 的 source 内创建普通 backing file。如果 source 是 EROFS image 这样的普通文件而不是目录，gVisor 无法在“自己内部”创建 filestore，相关路径可能回退到 `memory`。如果不同 rootfs 类型发生不同 fallback，就会形成难以接受的资源差异：

```text
directory lower
    → self / file-backed

EROFS file lower
    → self 不可用
    → 可能回退 memory-backed
```

这意味着相同 task request 仅因 image representation 不同，就可能产生完全不同的 memory pressure 和 OOM 行为。

集中 `dir=` 可以把 lower representation 与 writable storage 解耦：

```text
directory lower ─────┐
EROFS lower ─────────┤
lazy/shared lower ───┼──> dedicated filestore directory
immutable lower ─────┘              └── per-sandbox backing file
```

这里的 immutable 或 read-only lower 是 overlay 的底层数据源：应用看到的合成 rootfs 仍可通过 upper 写入。它不同于 OCI `Root.Readonly=true`；后者表示最终 rootfs 就应只读，runsc 会禁用 writable overlay，而不是再为它创建 `self` 或 `dir=` upper。

#### 保持 lower immutable 和 shareable

`self` 会在 host source 中创建有名字的隐藏文件。虽然 gVisor 使用 whiteout 避免 guest 看到它，但 host source 仍被修改。对于 image cache、共享 rootfs、lazy mount 或由其他 manager 管理生命周期的 source，这会混合两类状态：

```text
lower image/cache state
        +
runtime writable state
```

`dir=` 则保持：

```text
lower rootfs
    → read-only、immutable、可共享

filestore
    → runtime-owned、writable、按 sandbox 回收
```

这样 lower mount、cache、去重和销毁逻辑不需要理解 writable upper 的存储生命周期。

#### 统一 filesystem 能力和容量模型

独立 filestore 可以明确选择和验证 backing filesystem，例如在兼容性和性能验证后统一使用满足需求的 XFS 或 ext4。runtime 可以在同一位置观测：

```text
filesystem type
total capacity
available capacity
host filesystem inode 状态
IOPS / throughput
writeback latency
```

一个 filestore backing file 可以承载许多 guest tmpfs inode，因此 host `df -i` 并不等于 guest inode 使用量；这里观测的是 host filesystem 自身是否还能创建新的 backing file。

再结合每个 gVisor tmpfs upper 的 `size=`，建立两层限制：

```text
per-sandbox ephemeral-storage hard quota
        +
node filestore total capacity
```

注意 `statfs` 的当前 available bytes 仍不等于调度意义上的 available storage。多个并发 task 已经获得但尚未实际写满的 quota 必须进入 reservation ledger：

```text
schedulable storage available
    = filestore capacity
    - system reserve
    - accepted ephemeral-storage reservations
```

不能只依赖当前磁盘已用空间，否则会重复出售尚未实际写入的 reservation。

#### 收紧 host 写权限

集中模式只要求 runtime 对专用 filestore 可写，不要求向 lower source 注入 named file：

```text
lower sources          无需 runtime 注入写入
dedicated filestore    writable
```

相比要求所有 rootfs source 都允许创建隐藏文件，这种权限边界更容易审计，也更适合来源多样或由其他组件管理的 lower layer。

gVisor 在构造 overlay 时仍会把内部 lower mount 设为只读，应用写入的是 upper；这里描述的是 host 侧 source 与 filestore 的权限边界，不是在改变应用最终看到的 rootfs 权限。

#### 需要接受的代价

集中 `dir=` 也不是无条件优于 `self`：

- backing file 创建后立即 unlink，普通 `du` 和目录扫描难以定位单 sandbox 占用；
- backing 不位于 rootfs source，kubelet 等 source-local 扫描不一定自动归属容量；
- runtime 必须维护 storage reservation、capacity reporting、进程与 FD 生命周期，并在 sandbox 结束时回收 reservation；匿名文件本身会在最后一个 FD 关闭时由内核释放；
- 当多个 sandbox 使用同一个 filestore pool 时，需要处理 I/O contention 和 ENOSPC；
- 当多个 sandbox 位于同一个 filesystem 时，该 filesystem 的故障会形成共享故障域。

因此选择原则可以总结为：

```text
rootfs 始终是允许注入 named file 的目录
+ 依赖 source-local ephemeral-storage accounting
    → self 通常更自然

rootfs representation 多样
+ lower 需要 immutable/shareable
+ runtime 自己管理 storage capacity 和 quota
    → 集中 dir=/path 通常更一致
```

---

## 7. `size=` 限制的是什么

配置：

```text
--overlay2=root:dir=/filestore,size=2g
```

其中 `size=2g` 被传给 gVisor tmpfs upper，表示单个 overlay upper 的容量限制。

它不是：

- `/filestore` 所在文件系统的总容量；
- 节点上所有 sandbox 共享的总配额；
- host cgroup 的 memory limit；
- 应用 heap limit。

假设节点允许 32 个 sandbox，每个 upper 最大 2 GiB：

```text
理论 upper 总需求可达到 64 GiB
```

即使单 sandbox `size=` 正确，filestore 总容量不足仍会产生 `ENOSPC`。生产系统至少需要同时管理：

```text
每 sandbox overlay size
节点 filestore 总容量
预留空间和并发上限
磁盘 IOPS / throughput
inode 与文件系统健康
sandbox 进程、filestore FD 和 reservation 的生命周期回收
```

---

## 8. file backing 解决什么，不解决什么

### 8.1 它主要解决

- 大量 writable-rootfs 数据长期挤占 memory-backed upper。
- 编译、解压、包安装等磁盘型 workload 因 shmem/application-memory backing 过早 OOM。
- 没有普通文件后备时，文件数据难以通过 clean page reclaim 降低驻留内存的问题。

### 8.2 它不解决

- sandbox 应用自身 heap、stack、匿名 mmap 的峰值。
- Sentry、gofer、网络栈、页表和其他 runtime 固定或动态开销。
- lower-layer EROFS mmap、普通文件读取产生的 page cache 或其他 host memory charge。
- filestore 的磁盘容量、writeback、IOPS 和延迟问题。
- orchestrator 对 gVisor runtime overhead 的调度和 node-capacity accounting。
- 真正独立的 guest memory limit 与 host runtime cgroup limit。

如何从嵌套 cgroup hierarchy 计算 effective capacity，并将 runtime overhead 与任务 reservation 纳入 available resource，见 [Linux cgroup 有效资源容量与调度记账](../cgroup-capacity-and-scheduler-accounting/)。

因此常见的长期方案是：

```text
file-backed writable overlay
        +
合理的 per-sandbox overlay size
        +
节点 filestore capacity accounting
        +
应用 memory limit
        +
按 runtime class 预留 Sentry/gofer 等 overhead
```

而不是仅把 cgroup limit 无条件扩大。

---

## 9. 如何验证 backing medium 是否符合预期

排查时可先核对生效的后端配置，再结合 cgroup 和 filestore 的统计判断压力来源。

### 9.1 运行时配置

```text
runsc 实际参数中的 --overlay2
OCI rootfs annotations
filestore mount 的文件系统类型和容量
runsc、gofer、Sentry 和外层 runtime 进程的 host cgroup 路径
```

不能只验证配置文件内容；必须确认最终传给 runsc 的参数或 annotation。

### 9.2 memory cgroup

检查以下 cgroup v2 统计：

```text
memory.current
memory.peak
memory.events
memory.stat: anon, file, shmem, file_dirty, file_writeback
memory.pressure
```

重点不是要求 `dir=` 的 `memory.current` 完全不增长，而是比较：

- `memory` 是否主要累积为难回收的 application-memory/shmem 类占用；
- `dir=` 是否形成 dirty/writeback/file cache，并在 writeback/reclaim 后下降；
- 应用可用内存和 OOM 行为是否改善。

### 9.3 filestore

```text
findmnt -T <filestore>
df -h <filestore>
df -i <filestore>
磁盘吞吐和延迟
打开但已删除的 runsc filestore 文件
```

`dir=` 创建的临时文件会立即 unlink，普通 `ls` 可能看不到空间使用者。必要时通过进程 FD、`lsof +L1` 或等价只读手段观察，但不要误删运行中 sandbox 持有的 backing file。

### 9.4 采用集中 `dir=` 前的检查表

在把集中 filestore 作为长期默认值前，至少确认：

- `dir=` 使用绝对路径，目标目录已存在，并能从 gofer 的 mount namespace 访问；
- runtime 能创建、打开并立即 unlink 临时普通文件；
- `findmnt -T` 显示的是预期 filesystem，而不是意外的 tmpfs 或其他中间 mount；
- backing filesystem 的容量、保留空间、I/O 性能和故障行为已经验证；
- 每个 upper 的 `size=`、节点总容量和并发 reservation 使用同一单位且不会超卖；
- 监控能够覆盖 filesystem available、I/O latency、writeback、ENOSPC 和打开但已删除的 filestore 文件；
- 正常退出、强制终止和 runtime 崩溃后，相关进程与 FD 会结束，磁盘空间和 reservation 都能回到预期值；
- 使用真实写入而不是仅用 `truncate`，对比验证 memory、page cache、writeback、磁盘 占用和 OOM 行为。

---

## 10. 常见误解

### 误解一：`dir=` 后 writable data 直接绕过 RAM

错误。普通文件 I/O 通常仍经过 page cache，热页和 dirty 页都使用 RAM。

### 误解二：page cache 可回收，所以不会 OOM

错误。dirty/writeback、频繁访问的热页、极紧 cgroup limit 和慢磁盘都可能让回收无法及时提供足够内存。

### 误解三：`size=` 就是 filestore 总配额

错误。它是每个 gVisor tmpfs upper 的限制，节点总容量需要独立管理。

### 误解四：file-backed overlay 后不再需要 runtime memory overhead

错误。它主要转移 writable file data；Sentry、gofer 和其他 runtime 内存仍然存在。

### 误解五：观察到 `file` 增长就说明配置错误

错误。file-backed 方案本来就可能增加 file cache。应结合 dirty、writeback、reclaim、磁盘增长和 OOM 结果判断。

---

## 11. 源码阅读入口

在部署所用版本的 gVisor 源码中，建议沿以下路径阅读：

```text
runsc/config/config.go
  OverlayMedium、Overlay2、size 解析

runsc/container/container.go
  createGoferConf
  createGoferFilestores
  createGoferFilestoreInSelf
  createGoferFilestoreInDir

runsc/specutils/gofer_conf.go
  MemoryOverlay、SelfOverlay、AnonOverlay

runsc/boot/vfs.go
  configureOverlay
  createPrivateMemoryFile

pkg/sentry/pgalloc/pgalloc.go
  MemoryFile
  MemoryFileOpts.DiskBackedFile
  DecommitOnDestroy
```

关键链路可以概括为：

```text
CLI / annotation medium
        ↓
GoferMountConf upper type
        ↓
可选 host filestore FD
        ↓
pgalloc.MemoryFile
        ↓
tmpfs upper
        ↓
gVisor overlay filesystem
```

---

## 12. 最终心智模型

```text
memory medium
  writable data
      → gVisor application-memory-backed tmpfs
      → 强烈占用 sandbox host memory budget
      → 无普通磁盘文件可供 clean-page reload

dir medium
  writable data
      → gVisor tmpfs
      → host regular filestore
      → Linux page cache + writeback
      → clean pages 可回收，数据由文件系统恢复
      → 同时消耗内存、磁盘容量和 I/O
```

最重要的一句话是：

> file-backed overlay 不是“不要内存”，而是让 writable file data 拥有可写回、可重新读取的磁盘后备，从而把内存压力从难回收的数据驻留，转变成可由 page cache、writeback 和 reclaim 管理的文件数据；代价是必须认真管理磁盘容量和 I/O。

---

## 13. 参考资料

- [gVisor Filesystem Guide](https://gvisor.dev/docs/user_guide/filesystem/)
- [Linux Page Cache](https://docs.kernel.org/mm/page_cache.html)
- [Linux cgroup v2 Memory Controller](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory)
- [Linux VFS `address_space`](https://docs.kernel.org/filesystems/vfs.html#the-address-space-object)
