---
title: virtiofs 如何让虚拟机访问宿主机的目录？
description: 从宿主机编辑 Go 代码、虚拟机运行测试的场景出发，追踪 virtiofs 的文件读写路径，并说明缓存、文件通知和虚拟机快照各自覆盖什么。
kind: article
lang: zh-CN
publishedAt: '2026-12-05'
topics:
  - linux-systems
sources:
  - label: Linux 内核 · virtiofs 驱动与挂载
    url: https://docs.kernel.org/filesystems/virtiofs.html
  - label: virtiofs · 设计文档
    url: https://virtio-fs.gitlab.io/design.html
  - label: libvirt · 目录共享与快照限制
    url: https://libvirt.org/kbase/virtiofs.html
---

假设宿主机上有一个 Go 项目，路径是 `/srv/project`。你想用宿主机的 IDE 编辑代码，在 Linux 虚拟机里运行测试，测试结束后又能从宿主机直接查看报告。关键问题是：**怎样让两边的程序访问同一组文件，而不必在每次修改后复制代码？**

**virtiofs（也写作 virtio-fs）让宿主机导出一棵目录树，由虚拟机将它挂载到自己的文件系统中。** 例如，宿主机导出 `/srv/project`，虚拟机将它挂载为 `/workspace`。虚拟机程序可以使用普通的 `open()`、`read()`、`write()` 访问它，无须知道宿主机路径，也不需要为这段访问配置 Guest 网络。[Linux 内核：virtiofs][kernel]

**什么时候必须用？** 运行虚拟机、容器或 Agent Sandbox 都不天然要求 virtiofs。只有当选定的平台或配置以 virtiofs 提供所需的目录共享能力时，它才是这条实现路径上的必需组件。判断前先问：**Guest 是需要一块自己管理的盘，还是需要访问 Host 已经管理好的文件？**

## 1. 为什么普通容器能直接挂目录，而虚拟机不能照搬？

下文把宿主机称为 **Host**，虚拟机中的操作系统称为 **Guest**。

在原生 Linux 上使用 Docker Engine 和 runc 运行普通容器时，Host 进程与容器进程由同一个 Linux 内核处理系统调用。它们可以有不同的挂载命名空间，但内核可以把同一个现有目录挂载到容器视图中的另一个位置。例如，Host 的 `/srv/project` 可以通过 **bind mount** 出现在容器的 `/workspace`。共享源代码或取回构建产物都是典型用途。[Docker：Bind mounts][bind]

虚拟机多了一道内核边界。Guest 进程调用 `open("/workspace/main.go")`，先进入 **Guest 内核**。Guest 从自己的根目录出发，根据自己的挂载关系查找文件。即使 Host 上恰好也有同名路径，两者也没有自动建立联系。只在 Host 上执行一次 bind mount，不会修改 Guest 内核的挂载关系。

| 工作负载 | 谁解析工作负载看到的路径 | Host 要提供一个现成目录时怎么办 |
| --- | --- | --- |
| 原生 Linux 上的普通 runc 容器 | 与 Host 共用的 Linux 内核 | 可以使用 bind mount |
| 独立的 Linux 虚拟机 | Guest 内核 | 先通过 virtiofs 或其他共享机制跨过 VM 边界 |
| Linux VM 内的普通容器 | 运行容器的 Guest 内核 | 先将目录提供给 VM，再放入容器的挂载视图 |

这个区别也解释了为什么在 Linux 服务器和 Mac 上输入相同的 Docker 目录挂载参数，底层经过的路径可能不同。

## 2. 认清三个名字：Host 源目录、mount tag、Guest 挂载点

| 名字 | 本文示例 | 谁使用它 |
| --- | --- | --- |
| Host 源目录 | `/srv/project` | Host 文件服务从这里提供文件 |
| Mount tag（共享标识） | `project` | VMM 提供这个标识，Guest 用它选中对应的共享 |
| Guest 挂载点 | `/workspace` | Guest 应用从这里访问文件 |

**下面是一组最小验证步骤。** 前提是虚拟化平台已经把 Host 上的测试目录以 tag `project` 导出给这台 VM，Guest 内核支持 virtiofs，测试用户对目录有相应的读写权限。选择一个新的测试目录和一个空挂载点。各平台的导出配置不同，Linux + QEMU 用户可按 [libvirt 官方配置示例][libvirt] 准备设备。只在 Guest 中执行 `mount`，不能创建 Host 侧尚未配置的共享。

**第一步，在 Host 写入一个输入文件：**

```bash
printf 'prepared on host\n' > /srv/project/demo-input.txt
```

**第二步，在 Linux Guest 中挂载并验证：**

```bash
sudo mkdir -p /workspace
sudo mount -t virtiofs project /workspace
findmnt -T /workspace -o TARGET,SOURCE,FSTYPE
cat /workspace/demo-input.txt
```

`findmnt` 的 `FSTYPE` 应为 `virtiofs`，输入文件的内容应为 `prepared on host`。命令中的 `project` 是 tag；`/workspace` 是挂载点。Guest 不需要知道 `/srv/project` 这个名字。[Linux 挂载语法][kernel] · [libvirt 对 tag 的说明][libvirt]

**第三步，从 Guest 写一个新文件，再到 Host 读取：**

```bash
# Guest
printf 'generated in guest\n' > /workspace/demo-result.txt

# Host，在宿主机终端执行
cat /srv/project/demo-result.txt
```

只读导出允许第二步读取，但不会允许第三步写入。可写导出下，两边访问的是同一组底层文件：Guest 中创建、重命名、删除文件，都会影响 Host 上对应的目录。它不维护两个独立的项目副本，也不提供撤销修改的历史版本。

## 3. virtiofs 和 virtio-blk 的区别：让谁管理文件系统？

**Virtio** 是设备与驱动通信的一套标准。`virtio-net` 提供网络设备，`virtio-blk` 提供块设备，`virtio-fs` 提供文件系统访问。它们属于同一个设备标准体系，但交给 Guest 的东西不同。[Linux 内核：Virtio][virtio]

| 对比项 | virtio-blk：给 Guest 一块盘 | virtiofs：给 Guest 一棵目录树 |
| --- | --- | --- |
| Host 侧示例 | QEMU 用 `ubuntu.qcow2` 作为虚拟磁盘后端 | 文件服务导出 `/srv/project` |
| Guest 看到什么 | 如 `/dev/vda` 的块设备 | 可以按 tag 挂载的文件系统 |
| 跨边界表达什么 | 读取或写入磁盘的某段数据 | 查找某个名字、打开文件、读写文件的一段内容 |
| 谁理解目录、文件和 inode | Guest 中的 ext4 等文件系统驱动解释磁盘内容 | Host 的文件服务和底层文件系统处理操作，Guest 驱动呈现文件视图 |
| 如何在 Guest 中使用 | 可在块设备或其分区上创建、挂载文件系统；已有文件系统可直接挂载 | 挂载共享即可，无须对目录分区或运行 `mkfs` |
| 适合什么 | 独立系统盘、独占数据盘、由 Guest 管理的工作区 | 已由 Host 管理，需要从 Guest 按文件访问的目录 |

注意，**qcow2 是磁盘镜像格式，virtio-blk 是虚拟块设备接口**。QEMU 可以从 qcow2 镜像提供块设备；Guest 使用这块盘时，无须理解 qcow2 格式。反过来，已经存在的 Host 目录也不能只靠给它写一个 `/dev/vda` 名字，就变成可以安全地由两边共同管理的目录。[QEMU：Disk Images][images]

两种设备可以出现在同一台 VM 中。比如，Guest 的 `/` 来自虚拟磁盘上的 ext4，而 `/workspace` 来自 virtiofs。同一个进程读取 `/etc/os-release` 和 `/workspace/main.go` 时，两次都调用 `open()`；Guest 内核根据路径所在的挂载点，把它们送到不同的文件系统。

## 4. 跟着一次 `cat /workspace/main.go` 看实现原理

以 **Linux Host + QEMU + 独立 virtiofsd + Linux Guest** 为例。假设文件存在，需要向 Host 取数据，先忽略缓存命中、预读等优化。

1. **Guest 应用打开文件。** `cat` 调用 `open()`；Guest 的 VFS（虚拟文件系统层）解析路径，发现 `/workspace` 是 virtiofs 挂载点。
2. **Guest 驱动表达文件操作。** 驱动使用 **FUSE 协议**表达查找名字、打开文件、读取指定范围等请求。它传递的是文件操作的语义，不需要把应用的原始系统调用或绝对路径原样转发。
3. **请求经过 virtqueue。** Guest 与设备后端通过共享内存中的队列描述请求及其缓冲区。这里用 virtio 设备承担传输；传统 FUSE 在同一操作系统内常见的 `/dev/fuse` 通道，在这条路径上由 virtio-fs 设备接口代替。
4. **Host 后端实际访问文件。** Host 进程 `virtiofsd` 处理请求，通过 Host 系统调用读取导出目录里的对应文件。Host 文件系统可以从自己的 page cache 返回数据，也可以继续访问底层存储。
5. **读取结果返回 Guest。** 后端填好响应、通知请求完成，Guest 内核把结果交给 `cat`。由于两侧可能缓存数据，一次应用读取不必然对应一次后端请求，更不必然对应一次物理磁盘 I/O。

依据：[Linux 内核：virtiofs 内部机制][kernel] · [virtiofs 设计文档][design]。

```mermaid
flowchart TB
    subgraph Guest["Guest：Linux 虚拟机"]
        App["cat /workspace/main.go"] --> Driver["Guest VFS 和 virtiofs 驱动"]
    end
    subgraph Host["Host：宿主机"]
        QEMU["QEMU"] -.->|"vhost-user：配置队列和共享内存"| Backend["virtiofsd"]
        Backend -->|"Host 系统调用"| FS["Host 文件系统：/srv/project"]
    end
    QEMU -.->|"提供虚拟设备"| Driver
    Driver <-->|"virtqueue：FUSE 请求与响应"| Backend
```

这三个容易混淆的名字分别回答不同的问题：

| 名词 | 回答的问题 |
| --- | --- |
| FUSE | **要做什么？** 表达查找、打开、读取、创建等文件系统操作。 |
| virtqueue | **请求和结果怎么交接？** Guest 驱动与后端通过队列交换缓冲区描述符。 |
| vhost-user | **QEMU 怎么让独立后端接管队列？** 在常见 Linux 部署中，两者用 Unix socket 建立队列、内存和通知关系，包括传递文件描述符。 |

因此，在这种部署中，大多数文件操作可以由 virtiofsd 直接消费队列处理，**不能把数据路径理解成 QEMU 主循环把每次读取的全部文件内容通过 Unix socket 转发一遍**。其他 VMM 可以用自己的设备后端，不要求复用同一个 QEMU 进程模型。[QEMU：vhost-user 协议][vhost]

## 5. 性能与可见性：共享目录不等于共享所有缓存

**为什么值得为同机虚拟化单独设计协议？** Host 和 Guest 在同一台物理机上，可以通过共享内存队列交换请求。Guest 不需要为了读目录而启动网络、获取 IP 或连接 NFS 服务。若 Host 导出的目录本身来自网络存储，则从 Host 到存储系统的那一段仍然会走网络。[virtiofs 设计文档][design]

**共享队列也不代表文件数据天然零拷贝。** 普通缓存读路径下，一份文件内容可能同时出现在 Host page cache 和 Guest page cache 中。virtiofs 设计中的 **DAX（Direct Access）** 是另一项可选能力：在 Guest 内核、VMM、后端均支持且启用时，可以把文件内容映射给 Guest，减少部分数据搬运和重复缓存。挂载类型是 `virtiofs`，不能证明 DAX 已经启用。大量小文件引起的查找、属性读取，也不会仅因数据可以映射而消失。[virtiofs 项目 FAQ][faq]

对开发环境，最实用的是区分三个问题：

| 问题 | 应当关注什么 |
| --- | --- |
| Host 保存文件后，Guest 再读能否看到新内容？ | 内容和元数据的缓存策略。virtiofsd 文档把 `Auto` 描述为 close-to-open 一致性，而 `Always` 只适用于独占访问；Host 还会修改目录时，不能假设 Guest 已缓存的数据一直有效。 |
| Guest 中的热重载工具会不会被唤醒？ | 文件内容可读与文件事件通知是两件事。不能仅凭手动 `cat` 看到了变化，就断定 Host 的修改会产生 Guest 的 `inotify` 事件。需要按实际后端验证，必要时用轮询或额外转发。 |
| 源码、编译缓存和数据库要不要都放共享目录？ | 按谁需要访问来划分。在 Host 编辑源码、Guest 运行测试的场景，可以共享源码，先让 Guest 独占高频写入的缓存或数据库；再按工作负载测量决定。 |

依据：[virtiofsd 缓存策略][cache] · [virtiofsd 对 inotify 的说明][inotify] · [Docker Desktop 文件共享建议][docker]。

## 6. 四个常见场景，以及真正的“必须”

### 6.1 Mac 编辑源码，Linux 容器编译

在 Mac 上运行 Docker Desktop 时，Linux 容器位于 Linux VM 内。把本地项目提供给容器，可分为两段：**macOS → Linux VM** 负责跨内核文件共享；**Linux VM → 容器** 负责把 VM 可访问的目录放到容器挂载点。virtiofs 解决第一段，bind mount 可以解决第二段。

Apple 的 Virtualization framework 提供 Virtio 文件系统设备，可将选定的 macOS 目录提供给 Guest。Docker Desktop 的设置文档给了一个具体的“必须”例子：它列出 **Docker VMM 的文件共享实现只支持 VirtioFS**；使用 Apple Virtualization framework VMM 时，文档则列出了 VirtioFS 和 gRPC FUSE 选项。所以，选定 VMM 后可形成实现依赖，不能反过来说所有 Mac 虚拟机都必须用 virtiofs。[Apple：Shared directories][apple] · [Docker Desktop 设置][docker]

### 6.2 Kata：把 Host 准备好的容器文件交给 VM 内的进程

Host 上的容器运行时可能已经准备好容器镜像展开后的目录、卷、Secrets、ConfigMaps、`hosts`、`resolv.conf`。工作负载却运行在 VM 内，这些文件仍然需要越过内核边界。Kata 可以通过 virtiofs 完成目录共享；在对应的存储路径中，Guest Agent 可把共享进来的容器 rootfs 作为工作负载的根目录。**容器的 rootfs 和用于启动 VM 的 Guest 根文件系统是两个概念。**

Kata 也有块设备路径。若底层提供的是合适的块设备，虚拟机可以直接使用它，无须先转换成 Host 目录再共享。另一个边界是 VMM 设备支持：QEMU 和 Cloud Hypervisor 有 Kata 的 virtiofs 集成；Firecracker 的官方容器集成文档则说明，其描述的实现没有 virtio-fs 设备，某些文件系统型 remote snapshotter 因此需走其他路径。**具有 KVM 加速能力，不能推导出 VMM 实现了 virtio-fs。** [Kata：virtio-fs][kata] · [Kata：存储架构][kata-storage] · [firecracker-containerd：remote snapshotter][firecracker]

### 6.3 Agent Sandbox：由谁管理工作区？

假设平台在 Host 上 checkout 代码，让 VM 中的 Agent 运行 `go test ./...`，最后由 Host 上的 verifier 读取修改和测试报告。可以这样组织：

| Guest 路径 | 提供方式示例 | 为什么这样放 |
| --- | --- | --- |
| `/workspace` | 每条任务独立的 Host 工作目录，可读写导出 | Agent 修改代码，Host 读取 diff；任务之间有独立写入位置 |
| `/datasets` | 固定版本的只读导出 | 多个任务可读同一份输入，同时保留可复现的版本 |
| `/artifacts` | 每个任务单独的输出目录 | Host 收集报告与产物，不必把整块 VM 磁盘取出来 |
| 编译缓存或临时数据库 | Guest 私有块设备或临时空间 | Host 无须逐文件访问，可以减少跨边界文件操作 |

这是架构选择，不是 Sandbox 的固有要求。如果平台只需提交任务、最后取回补丁，可以让工作区完全位于 Guest 私有盘，由 Guest Agent API 负责初始化文件和回传结果。**一次性交换输入输出，与整个任务期间持续共享目录，是两种不同的需求。**

### 6.4 Host 代理访问远程或分布式存储

Host 可以先挂载 NFS、CephFS 等存储，再把一个目录通过 virtiofs 提供给 Guest。平台由此集中管理存储客户端、凭据与网络接入，应用继续使用普通文件 API。不过，跨主机复制、持久化、容灾和版本管理仍由后端存储及平台负责。若 Host 导出的目录本来就是临时目录，virtiofs 不会把它变成持久卷。[virtiofs 设计文档：File-system-as-a-service][design]

### 选型速查

| 实际需求 | 合适的起点 |
| --- | --- |
| 启动 VM，或需要 Guest 自己管理系统盘、数据盘 | 选虚拟块设备；不需要为此引入 virtiofs。 |
| 同一 Linux 内核下的普通容器需要 Host 目录 | 用 bind mount。 |
| VM 只需收到输入、回传结果各一次 | 先看复制、下载或 Guest Agent API 是否足够。 |
| Host 与同机 Guest 需要在任务进行中持续操作一棵目录树 | 优先评估 virtiofs；确认 VMM、Guest 驱动和缓存策略适配。 |
| 必须使用某个已配置为 virtiofs 的共享设备 | 这条路径要求服务端提供设备、Guest 有对应驱动；仅安装驱动或单独运行挂载命令都不够。 |
| 不同物理机上的任务要访问同一份数据 | 先选择网络或分布式存储；virtiofs 可承担各节点上 Host 到 Guest 的最后一段。 |

## 7. Agent rollout 的关键边界：恢复 VM，谁恢复目录？

假设 Agent 修改的 `/workspace/main.go` 就是前文共享的文件。平台希望从同一个 checkpoint 分叉，让两个 Agent 尝试不同方案：

| 时刻 | 操作 | Host 上的文件内容 |
| --- | --- | --- |
| T0 | 工作区中的文件是 A；平台保存 VM 状态 | A |
| T1 | 第一个 rollout 把文件改成 B，修改已写至 Host | B |
| T2 | 平台只恢复 T0 的 VM 状态，继续挂载原来的 Host 目录 | **仍是 B** |

**恢复进程、内存和虚拟设备状态，不会自动让外部目录回到 T0。** 恢复后的 Guest 内存可能还保留旧的缓存或打开文件的信息，Host 上却是新的目录状态；这种组合甚至不能作为一致的分支起点。libvirt 明确指出，其 VM 快照操作不包含通过 virtiofs 共享的文件内容。是否支持携带该设备进行保存或迁移还与 VMM 和 virtiofsd 版本有关；“能保存设备状态”与“能回滚共享文件”是两项能力。[libvirt：快照与迁移限制][libvirt]

对支持 rollout 分叉的平台，建议把三个决定写进存储设计：

1. **明确共享范围和权限。** 只导出任务需要的目录，在 Host 侧限制写权限，并配置用户和组的 ID 映射。Guest 中的用户名相同，不代表 Host 上的权限相同。分支不应共用同一个可写目录。[libvirt：用户与组映射][libvirt]
2. **把 VM checkpoint 与存储版本配对。** 创建一致性点时，先协调所有写入方，按应用需要停写、刷盘，再保存相匹配的 VM、设备后端状态和工作区版本。处于同一时间附近的两份独立快照，不必然是一组一致状态。
3. **为每条恢复分支提供独立的写入位置。** 从同一份不可变工作区快照创建独立的可写副本或写时复制层，并使用虚拟化栈支持的设备恢复流程。还需验证已打开的文件句柄能否恢复；仅把同一个 tag 指向另一个相似的目录，不能保证无缝恢复。

因此，设计 VM Sandbox 时，一个实用的顺序是：**先决定谁拥有工作目录，再决定目录怎样跨过 VM 边界，最后定义谁负责它的快照与恢复。** virtiofs 回答第二个问题。把三个问题分开，既能看清它在哪一层必不可少，也能避免给它分配它不具备的职责。

## 官方资料

| 想深入理解的问题 | 建议阅读 |
| --- | --- |
| 驱动、挂载与设备通信 | [Linux 内核：virtiofs][kernel]、[Linux 内核：Virtio 与 virtqueues][virtio] |
| 设计动机、FUSE、可选 DAX | [virtiofs 设计文档][design]、[项目主页与 FAQ][faq] |
| QEMU 设备后端和磁盘镜像 | [vhost-user 协议][vhost]、[QEMU 磁盘镜像][images] |
| 实际导出、权限映射、快照和迁移 | [libvirt：Sharing files with Virtiofs][libvirt] |
| 缓存和文件通知 | [virtiofsd：CachePolicy][cache]、[virtiofsd：inotify 支持讨论][inotify] |
| macOS 与容器 | [Apple Virtualization：Shared directories][apple]、[Docker Desktop 设置][docker]、[Docker bind mounts][bind] |
| Kata 与 Firecracker 的实现选择 | [Kata 共享目录][kata]、[Kata 存储架构][kata-storage]、[firecracker-containerd 远程 snapshotter][firecracker] |

[kernel]: https://docs.kernel.org/filesystems/virtiofs.html
[virtio]: https://docs.kernel.org/driver-api/virtio/virtio.html
[design]: https://virtio-fs.gitlab.io/design.html
[faq]: https://virtio-fs.gitlab.io/index.html
[vhost]: https://www.qemu.org/docs/master/interop/vhost-user.html
[images]: https://www.qemu.org/docs/master/system/images.html
[libvirt]: https://libvirt.org/kbase/virtiofs.html
[cache]: https://virtio-fs.gitlab.io/virtiofsd/doc/virtiofsd/passthrough/enum.CachePolicy.html
[inotify]: https://gitlab.com/virtio-fs/virtiofsd/-/issues/203
[apple]: https://developer.apple.com/documentation/virtualization/shared-directories
[docker]: https://docs.docker.com/desktop/settings-and-maintenance/settings/
[bind]: https://docs.docker.com/engine/storage/bind-mounts/
[kata]: https://github.com/kata-containers/kata-containers/blob/main/docs/how-to/how-to-use-virtio-fs-with-kata.md
[kata-storage]: https://github.com/kata-containers/kata-containers/blob/main/docs/design/architecture/storage.md
[firecracker]: https://github.com/firecracker-microvm/firecracker-containerd/blob/main/docs/remote-snapshotter.md
