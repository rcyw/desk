---
title: 'virtiofs 详解：从宿主机目录共享到 Agent Sandbox 的快照与恢复'
description: 追踪 virtiofs 如何把宿主机目录交给虚拟机，区分共享文件与 VM 快照的恢复范围，并用 libvirt 和 Go 测试演示双向读写。
kind: article
lang: zh-CN
publishedAt: '2026-12-05'
updatedAt: '2026-12-05'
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

**阅读顺序**

| 章节 | 要回答的问题 |
| --- | --- |
| 1–2 · 内核边界与挂载 | 为什么同名路径不一定是同一份文件？Host 路径、tag 和 Guest 路径怎么对应？ |
| 3–4 · 文件、块与设备 | 为什么有虚拟磁盘还需要共享目录？一次 `cat` 或一次写入经过哪些组件？ |
| 5 · 缓存、DAX 和通知 | 两侧什么时候能看到对方的修改？“读得到”与“热重载生效”为什么是两件事？ |
| 6 · 平台与选型 | Mac、Kata、Firecracker、分布式存储分别怎样处理文件访问？什么条件才构成“必须”？ |
| 7 · Sandbox 分支 | 恢复 VM 后工作区为什么可能停留在未来？怎样检查两个 rollout 真的独立？ |
| 8 · 完整实验 | 在一台已有的 Linux + libvirt 测试 VM 上，从 Host 导出目录，在 Guest 离线跑 Go 测试，并从 Host 读取结果。 |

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

用一个反例检验这个解释：分别在 Host 和 Guest 上执行 `mkdir -p /srv/project`。假设两边都没有配置共享，接着在 Host 创建 `main.go`，Guest 并不会多出这个文件。如果 Guest 自己再创建一个同名文件，两份内容还可以不同。**路径是相对于某个内核看到的根和挂载树解释的；路径文字不是跨内核的文件标识。** virtiofs 做的事情，就是在 Guest 的挂载树中设置一个入口，让经由这个入口的文件访问由 Host 后端服务。

## 2. 认清三个名字：Host 源目录、mount tag、Guest 挂载点

| 名字 | 本文示例 | 谁使用它 |
| --- | --- | --- |
| Host 源目录 | `/srv/project` | Host 文件服务从这里提供文件 |
| Mount tag（共享标识） | `project` | VMM 提供这个标识，Guest 用它选中对应的共享 |
| Guest 挂载点 | `/workspace` | Guest 应用从这里访问文件 |

两边的**挂载前缀不同**，导出根以下的相对路径保持对应：

| 相对于导出根的名字 | Host 打开的路径 | Guest 打开的路径 |
| --- | --- | --- |
| `main.go` | `/srv/project/main.go` | `/workspace/main.go` |
| `go.mod` | `/srv/project/go.mod` | `/workspace/go.mod` |
| `output/result.json` | `/srv/project/output/result.json` | `/workspace/output/result.json` |

因此，Host IDE 保存 `main.go`，Guest 编译器重新打开 `/workspace/main.go`；Guest 测试进程在 `output/` 写报告，Host 管理服务从 `/srv/project/output/` 取回。即使把 Guest 挂载点改成 `/mnt/repo`，Host 也不需要移动任何文件。**tag 用来选择一个已导出的共享，它不是宿主机路径，也不代表容量、镜像或快照版本。**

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

### 3.1 从同一个文件名，看清两条不同路径

假设 Guest 打开 `main.go`。走块设备时，Guest 内核先用自己的 ext4 驱动查找目录项和 inode，找出需要读取的磁盘位置；块设备后端只需要处理某段位置的读写。走共享目录时，Guest 可以把“在父目录中查找 `main.go`”表达为文件系统请求，Host 后端负责找到文件，然后按打开的文件及偏移处理读取。块设备接口通常无须知道程序打开的文件名；文件共享后端必须理解文件、目录及其操作。[virtiofs 设计][design] · [QEMU 磁盘镜像][images]

**qcow2 是磁盘镜像格式，virtio-blk 是虚拟块设备接口，ext4 是文件系统。** 三者可以出现在同一条路径上：Host 的 `/var/lib/vms/ubuntu.qcow2` 由 QEMU 解释，为 Guest 呈现 `/dev/vda`，Guest 再挂载其中某个分区上的 ext4。raw 文件、逻辑卷等也可以作为磁盘后端。在普通磁盘方案中，Host 看到的是承载磁盘数据的镜像或卷；不会仅因虚拟机里创建了 `main.go`，Host 的 `/srv/project` 就出现一个名为 `main.go` 的普通文件。[QEMU：Disk Images][images]

两种设备可以出现在同一台 VM 中。比如，Guest 的 `/` 来自虚拟磁盘上的 ext4，而 `/workspace` 来自 virtiofs。同一个进程读取 `/etc/os-release` 和 `/workspace/main.go` 时，两次都调用 `open()`；Guest 内核根据路径所在的挂载点，把它们送到不同的文件系统。

可以在 Guest 中运行 `findmnt -T /etc/os-release` 和 `findmnt -T /workspace/main.go` 对照其来源与类型。共享文件系统不需要另一个 `/dev/vdX`；只用 `lsblk` 找不到共享目录，不能说明设备没有配置。反过来，也不要为了“共享目录”给正在运行的 Guest 磁盘再安排一个独立的 Host ext4 读写挂载：普通 ext4 的两套独立挂载不能作为并发共享协议使用。[virtiofs 设计：本地与远程文件系统][design]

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

### 4.1 Host、Guest、VMM 和后端分别知道什么？

| 组件 | 拿到什么信息 | 做什么 |
| --- | --- | --- |
| Guest 应用 | 自己打开的路径、文件描述符 | 像读普通文件一样调用 Linux 接口，无须知道 Host 路径或协议 |
| Guest VFS / virtiofs 驱动 | 挂载点、共享标识，以及内核维护的文件和目录状态 | 路由文件操作，按需查询后端，处理响应与缓存 |
| QEMU | 虚拟设备的配置、Guest 内存和后端连接 | 让 Guest 发现设备，向后端提供访问共享队列所需的资源 |
| Host 的 virtiofsd | 导出根、来自 Guest 的 FUSE 请求和后端保留的文件引用 | 在受配置约束的范围内，用 Host 系统调用执行访问 |
| Host 底层文件系统 | 本地文件或已挂载的远端文件 | 完成文件查找、数据读写与相应的存储操作 |

**“共享内存”在这里有两种容易混淆的含义。** QEMU 与独立后端建立共享内存关系，是为了让后端能访问 virtqueue 和 Guest 提供的请求、数据缓冲区。libvirt 示例里因此可以看到 `memfd` 和 `shared`。这不等于把整个 Host 目录加载到 RAM，也不等于 Guest 直接映射了每个文件的数据页。后者属于下一节讨论的可选 DAX 路径。[QEMU：vhost-user 后端][vhost-backends] · [libvirt：内存配置][libvirt]

### 4.2 Guest 写一个结果文件时，谁看到了修改？

例如，测试器在 Guest 执行 `printf 'pass\n' > /workspace/result.txt`。Shell 首先打开文件：若不存在则创建，若已存在则按重定向语义截断；随后写入内容并关闭它。需要后端处理的操作经过 virtiofs，最终由 Host 文件系统作用到 `/srv/project/result.txt`。Host 侧的收集器独立打开这个文件即可读取结果。应用调用的次数与请求、磁盘写入的次数没有一一对应关系。

还要区分 **结果可读、内容持久化、结果可回滚**：文件可读表示另一侧已经能取到相应内容；抵御断电要考虑应用刷盘和存储保证；恢复到某个旧时间点还要有对应的存储版本。只靠一次成功的 `cat`，只能验证第一项。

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

### 5.1 用两个程序验证“共享”的含义

设 Host 上的编辑器和 Guest 里的测试程序先后打开同一个 `main.go`。测试程序可能缓存两样东西：文件的数据页，以及目录项、文件属性等元数据。Host 改写已有文件内容，与 Host 新建、重命名文件，对这些缓存提出的要求不同。还要留意编辑器的保存方式：若编辑器创建临时文件再替换目标名，一个已打开的旧文件描述符与“按路径重新打开”本来就可能指向不同文件；不能仅凭两个进程读到的值不同，就归因为 virtiofs 延迟。

下面是 **Rust virtiofsd 的策略名**。它们描述该实现给客户端的缓存策略，不能直接当作所有产品通用的 CLI 参数。[virtiofsd：CachePolicy][cache]

| 策略 | 对普通文件/元数据意味着什么 | 选择前要确认什么 |
| --- | --- | --- |
| `Never` | 客户端不缓存普通文件内容，数据 I/O 转给服务端 | 若其他写入者能绕过客户端修改内容，官方推荐这类策略；Host 自身仍可使用 page cache |
| `Metadata` | 普通文件数据按不缓存处理，但保留目录、目录项或属性缓存 | 不能据此假定 Host 新建、删除的名字立刻在 Guest 可见；官方列出的适用条件包括独占访问 |
| `Auto` | 默认采用 close-to-open 语义，重新打开文件是重新确认缓存内容的关键边界 | 不保证长时间持有同一文件描述符的读者能立即看到外部写入 |
| `Always` | 客户端可以跨多次打开保留已缓存的内容 | 官方限定在独占访问目录时使用；不适合有未协调 Host 写入者的开发目录 |

调试热重载时，可以把问题拆成两次实验：先由 Host 改动，Guest **重新打开**文件并读取，验证内容；再单独启动 watcher，由 Host 以实际 IDE 的方式保存，观察 Guest 是否收到事件。前一项成功而后一项失败时，优先检查事件转发或采用轮询，同时核对缓存与编辑器保存方式。即使双方每次都读到新内容，也不能因此省去并发写入所需的锁或应用协调。

### 5.2 DAX 能减少什么？怎样验证性能收益？

在支持 DAX 的组合中，可以为一段文件内容建立内存映射，让 Guest 访问 Host 缓存中的相应数据页。建立和撤销映射仍需要驱动、VMM 和后端协作。目录查找、权限检查、创建或重命名文件等操作也不会随之消失。若大量 VM 反复读取同一份不可变大文件，减少重复数据缓存与数据搬运有价值；若慢在 `git status` 遍历很多小文件，就应先关注元数据请求和缓存策略。[virtiofs 项目 FAQ：DAX][faq]

若要给工程选型做测试，可以分别运行：**同一代码库的 `git status`**（大量目录与属性访问）、**一次干净构建和一次增量构建**（文件访问与构建缓存）、**顺序读取一个大文件**（偏向数据吞吐）。比较 virtiofs 与 Guest 私有盘时，应使用相同代码版本、VM 资源和存储条件，区分首次运行与缓存已热的运行。把“源文件放哪里”和“构建缓存放哪里”分开改变，才能知道哪个变化影响了测试。这里不从协议名称推断固定性能倍数。

## 6. 四个常见场景，以及真正的“必须”

### 6.1 Mac 编辑源码，Linux 容器编译

在 Mac 上运行 Docker Desktop 时，Linux 容器位于 Linux VM 内。把本地项目提供给容器，可分为两段：**macOS → Linux VM** 负责跨内核文件共享；**Linux VM → 容器** 负责把 VM 可访问的目录放到容器挂载点。virtiofs 解决第一段，bind mount 可以解决第二段。

Apple 的 Virtualization framework 提供 Virtio 文件系统设备，可将选定的 macOS 目录提供给 Guest。Docker Desktop 的设置文档给了一个具体的“必须”例子：它列出 **Docker VMM 的文件共享实现只支持 VirtioFS**；使用 Apple Virtualization framework VMM 时，文档则列出了 VirtioFS 和 gRPC FUSE 选项。所以，选定 VMM 后可形成实现依赖，不能反过来说所有 Mac 虚拟机都必须用 virtiofs。[Apple：Shared directories][apple] · [Docker Desktop 设置][docker]

例如，在 Mac 的项目目录执行 `docker run --rm -v "$PWD:/src:ro" -w /src alpine ls`，容器能列出源码。这个命令只声明“把当前目录只读挂到容器的 `/src`”；它没有指定 macOS 与 Linux VM 之间使用什么协议，底层选择要看 Desktop 的配置。如果自己用 Apple 的框架创建 VM，对应的接口是 `VZVirtioFileSystemDeviceConfiguration`：Host 配置共享目录和 tag，Linux Guest 需要启用 `CONFIG_VIRTIO_FS` 并按 tag 挂载。[Apple：配置目录共享][apple]

开发时，可以在 Mac 上保留源码，把 Go 编译缓存或数据库数据留在 VM 私有卷。还有一个会影响测试真实性的细节：macOS 的文件系统常按不区分大小写配置，而 Linux 文件系统通常区分。验证仅大小写不同的两个文件名等 Linux 行为时，宜在 Guest 原生文件系统上复测。[Docker Desktop：文件共享与文件名][docker]

### 6.2 Kata：把 Host 准备好的容器文件交给 VM 内的进程

Host 上的容器运行时可能已经准备好容器镜像展开后的目录、卷、Secrets、ConfigMaps，以及 `hostname`、`hosts`、`resolv.conf` 等配置文件。工作负载却运行在 VM 内，这些文件仍然需要越过内核边界。Kata 的文档把 virtiofs 列为其常用的默认文件共享机制；在对应的存储路径中，Guest Agent 可把共享进来的容器 rootfs 作为工作负载的根目录。**容器的 rootfs 和用于启动 VM 的 Guest 根文件系统是两个概念。** 前者包含容器进程看到的程序和库；后者要能启动 VM 本身，并运行准备工作负载所需的服务。[Kata：共享哪些文件][kata]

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

这也能用于短生命周期 VM：VM 销毁后，下一个 VM 可以重新挂载仍被保留的任务目录。多个 Guest 也可读取同一份不可变输入。若要让多个 Guest 并发更新同一文件，则必须单独考虑缓存、文件锁和应用写入协议；共享标识不提供事务隔离。内核文档还列出了安装时向新 VM 提供文件、以及在配套启动配置下直接从 Host 上的根文件系统启动 Guest 等用途；后者与普遍使用虚拟磁盘启动、只把 `/workspace` 共享进来的方式不同。[Linux 内核：典型用途][kernel]

### 选型速查

| 实际需求 | 合适的起点 |
| --- | --- |
| 启动 VM，或需要 Guest 自己管理系统盘、数据盘 | 选虚拟块设备；不需要为此引入 virtiofs。 |
| 同一 Linux 内核下的普通容器需要 Host 目录 | 用 bind mount。 |
| VM 只需收到输入、回传结果各一次 | 先看复制、下载或 Guest Agent API 是否足够。 |
| Host 与同机 Guest 需要在任务进行中持续操作一棵目录树 | 优先评估 virtiofs；确认 VMM、Guest 驱动和缓存策略适配。 |
| 必须使用某个已配置为 virtiofs 的共享设备 | 这条路径要求服务端提供设备、Guest 有对应驱动；仅安装驱动或单独运行挂载命令都不够。 |
| 不同物理机上的任务要访问同一份数据 | 先选择网络或分布式存储；virtiofs 可承担各节点上 Host 到 Guest 的最后一段。 |
| 为 rollout 做 checkpoint 或回滚工作区 | 先选择能对 VM 和存储建立一致性点的方案；virtiofs、复制或块设备是接入选择，本身不保证可恢复。 |

把经常被视为“替代选项”的几种机制具体比较：

| 机制 | Guest 工作时用的是什么？ | 与 virtiofs 的核心取舍 |
| --- | --- | --- |
| 文件复制、Git checkout、同步工具或 Guest Agent 文件 API | Guest 侧本地副本 | 适合初始化或任务结束后交付；持续同步时要额外定义延迟、冲突和权威版本。 |
| Guest 直接挂 NFS 等网络文件系统 | 网络文件服务提供的目录树 | 可跨物理机；Guest 通常需要网络连通、相应客户端与访问授权。若由 Host 挂好再导出，Guest 端的接入条件随之变化。 |
| virtio-9p 等其他 VM 共享机制 | VMM 对外提供的另一种文件接口 | 也能在支持的平台上跨 VM 共享目录；设备支持、文件语义与负载表现要按选定实现验证。 |
| 私有块设备 | Guest 文件系统中的数据 | Guest 可以独立控制文件系统；Host 若需读取结果，适合通过 Guest 服务或离线一致副本获取。 |

选型前依次问四个问题：① 是否只需交付一次文件？② 两边是否真的需要在运行中看到同一棵树？③ VMM 与 Guest 驱动支持什么？④ 可写状态由谁持久化、做版本和回滚？只有第二项成立且第三项指向 virtiofs 时，它才可能成为所选架构中的硬依赖。[virtiofs：设计动机与已有方案][design]

## 7. Agent rollout 的关键边界：恢复 VM，谁恢复目录？

假设 Agent 修改的 `/workspace/main.go` 就是前文共享的文件。平台希望从同一个 checkpoint 分叉，让两个 Agent 尝试不同方案：

| 时刻 | 操作 | Host 上的文件内容 |
| --- | --- | --- |
| T0 | 工作区中的文件是 A；平台保存 VM 状态 | A |
| T1 | 第一个 rollout 把文件改成 B，修改已写至 Host | B |
| T2 | 平台只恢复 T0 的 VM 状态，继续挂载原来的 Host 目录 | **仍是 B** |

**恢复进程、内存和虚拟设备状态，不会自动让外部目录回到 T0。** 恢复后的 Guest 内存可能还保留旧的缓存或打开文件的信息，Host 上却是新的目录状态；这种组合甚至不能作为一致的分支起点。libvirt 明确指出，其 VM 快照操作不包含通过 virtiofs 共享的文件内容。是否支持携带该设备进行保存或迁移还与 VMM 和 virtiofsd 版本有关；“能保存设备状态”与“能回滚共享文件”是两项能力。[libvirt：快照与迁移限制][libvirt]

读版本说明时，要区分三个动词：**迁移**是让状态能在目标端继续使用；**保存**是记录运行状态，以便将来恢复；**回滚**则要求某个具体数据集恢复到过去的版本。libvirt 特别指出，1.11 之前的 virtiofsd 不支持迁移，因而某些带内存的保存或快照操作可能不可用。这个版本说明不能读成“新版本自动把导出目录打进 VM 快照”。[libvirt：Virtiofs 说明][libvirt]

对支持 rollout 分叉的平台，建议把三个决定写进存储设计：

1. **明确共享范围和权限。** 只导出任务需要的目录，在 Host 侧限制写权限，并配置用户和组的 ID 映射。Guest 中的用户名相同，不代表 Host 上的权限相同。分支不应共用同一个可写目录。[libvirt：用户与组映射][libvirt]
2. **把 VM checkpoint 与存储版本配对。** 创建一致性点时，先协调所有写入方，按应用需要停写、刷盘，再保存相匹配的 VM、设备后端状态和工作区版本。处于同一时间附近的两份独立快照，不必然是一组一致状态。
3. **为每条恢复分支提供独立的写入位置。** 从同一份不可变工作区快照创建独立的可写副本或写时复制层，并使用虚拟化栈支持的设备恢复流程。还需验证已打开的文件句柄能否恢复；仅把同一个 tag 指向另一个相似的目录，不能保证无缝恢复。

### 7.1 把设计落到一条 SWE 任务上

假设任务是修复一个 Go 项目。基线提交固定为 `C0`，Agent 在 `/workspace` 修改代码并运行测试，verifier 最后收取补丁和测试报告。两种架构都能完成任务，差别在于工作区由谁管理：

| 任务数据 | 方案 A：Host 工作目录 + virtiofs | 方案 B：Guest 私有数据盘 |
| --- | --- | --- |
| 输入和工作树 | Host 准备 `C0`，每条分支使用独立的可写目录，Guest 统一挂载为 `/workspace`。公共测试输入可按版本只读导出。 | 平台把 `C0` 放入基础镜像，或通过 Guest Agent 写入私有盘。分支从同一磁盘快照创建独立可写层。 |
| 构建缓存 | Go 编译缓存默认留在 Guest 私有盘，避免 Host 为收补丁而承担全部小文件 I/O。 | 源码和缓存都可在 Guest 内。可重建的缓存是否随快照保留，取决于是否要求复现中间构建状态。 |
| 产物 | 每个分支写入各自的导出目录，Host 可直接收取。 | Guest Agent 读取补丁和报告，回传给平台。Host 无须挂载正在写入的 Guest 文件系统。 |
| 分支恢复 | 平台协调 VM、共享设备后端状态和目录的存储快照。 | 平台协调 VM 状态和对应磁盘快照；只保存 VM 内存同样不够。 |

**如何选择？** 如果 Host 端 verifier 需要在 Agent 工作期间按文件检查变化，方案 A 有直接价值。如果平台只在开始时下发输入、结束时取回结果，方案 B 已能满足要求。两种方案都应给分支单独的产物位置，例如 `任务号/分支号/report.json`，防止后完成的结果覆盖先完成的结果。

### 7.2 一次能够暴露错误恢复的双分支实验

1. **建立 T0。** 在 `C0` 上创建内容为 `ABCDE` 的测试文件。让 Guest 中的小程序以只读方式打开它，读出 `AB` 后等待，保持描述符打开。记录工作树内容及预期偏移量 2，再用平台支持的流程取得一致的 VM 和存储 checkpoint。
2. **执行分支 A。** 从 T0 继续运行，原地把文件末尾三字节改为 `111`，新增 `only-A.txt`，生成 A 的报告。确认修改已写入其存储后，再从 T0 恢复分支 B。
3. **检查分支 B。** B 按路径打开文件应读到 `ABCDE`，目录里不应出现 `only-A.txt`；唤醒 T0 时已打开文件的程序，继续使用原描述符读取，应得到 `CDE`。再让 B 创建 `only-B.txt`，回到 A 确认看不到它。两份报告也应各自存在。
4. **解释失败。** B 读到 `111` 或看到了 A 的新文件，说明旧工作区没有被正确恢复或两个分支仍共用写入位置。若按路径读取正确，但旧描述符报错、偏移错误或读到另一版本，则“重新打开文件”这个弱测试掩盖了设备后端或文件身份恢复的问题。仅把同名 mount tag 指向一份内容相同的目录，不能证明可透明恢复运行中的进程。[libvirt 的快照说明][libvirt]

这项实验检验的是本地文件和运行中进程。若 T0 以后还写过远端数据库、对象存储或外部任务队列，恢复 VM 与工作区不会撤销那些写入。要比较两条 rollout，可以给外部资源分配分支独立的命名空间，按版本读取输入；不纳入恢复范围的副作用应在实验记录中标明。

因此，设计 VM Sandbox 时，一个实用的顺序是：**先决定谁拥有工作目录，再决定目录怎样跨过 VM 边界，最后定义谁负责它的快照与恢复。** virtiofs 回答第二个问题。把三个问题分开，既能看清它在哪一层必不可少，也能避免给它分配它不具备的职责。

## 8. Linux + libvirt 完整实验：Host 写一个 Go 项目，Guest 测试，Host 读报告

本实验展示从“Host 上只有一个普通目录”到“Guest 中可以按路径读取、编译并写回”的完整过程。示例依据 [libvirt 的 virtiofs 配置文档][libvirt] 和 [Linux 内核的挂载说明][kernel] 编写；已检查下列 shell 命令和 XML 片段的语法，未在本次整理环境中运行 Go 测试或实际启动 QEMU/KVM 虚拟机；下文列出的是预期观察结果。

**实验条件：** Linux Host 已安装 QEMU、libvirt 和发行版提供的 `virtiofsd`；有一台可关机修改配置的**测试 VM**，Guest 是支持 virtiofs 的 Linux，且已预装 Go 1.21 或更高版本。示例使用 `qemu:///system`、读写导出和直接传递 UID/GID 的测试配置，假设两侧实验用户的数字 UID/GID 对应。非特权 libvirt 或配置了 ID 映射的环境，需要先确认映射到哪个 Host 身份。不要直接套用到在跑业务的 VM，也不要修改已有工作目录的所有权。

### A. Host：准备只用于本次实验的目录

为避免碰到已有的 `/srv/project`，这里改用此前不存在的 `/srv/virtiofs-lab` 演示；**tag 仍为 `project`，Guest 挂载点仍为 `/workspace`**。若目录已存在，另选一个新名字，并相应调整后面的 XML。

```bash
# Host：在子 shell 中遇错即停；已有同名目录时不会覆盖原文件
(
set -e
sudo mkdir -m 0755 /srv/virtiofs-lab
sudo chown "$(id -u):$(id -g)" /srv/virtiofs-lab
cd /srv/virtiofs-lab

cat > go.mod <<'EOF'
module example.com/virtiofs-lab

go 1.21
EOF

cat > add.go <<'EOF'
package lab

func Add(a, b int) int { return a + b }
EOF

cat > add_test.go <<'EOF'
package lab

import "testing"

func TestAdd(t *testing.T) {
    if got := Add(2, 3); got != 5 {
        t.Fatalf("Add(2, 3) = %d; want 5", got)
    }
}
EOF
)
```

模块路径只是本地项目的名字。代码只用 Go 标准库，Guest 不需要从网络下载依赖。

### B. Host：向已有测试 VM 提供设备

让测试 VM 正常关机，在 Host 上运行 `virsh -c qemu:///system list --all` 确认 VM 名称和关闭状态。对**已有持久定义**的测试 VM，先执行 `virsh -c qemu:///system dumpxml --inactive VM名称 > 原始定义备份.xml` 将原始定义保存到新的备份文件，再用 `virsh -c qemu:///system edit VM名称` 合并下面两个片段。若 VM 已有特殊内存配置，先确认其兼容性；勿直接覆盖整个域定义，也不要重复添加同名节点。

在域的 `<domain>` 下配置共享内存后端：

```xml
<memoryBacking>
  <source type='memfd'/>
  <access mode='shared'/>
</memoryBacking>
```

在**现有** `<devices>` 内增加一个文件系统设备：

```xml
<filesystem type='mount' accessmode='passthrough'>
  <driver type='virtiofs'/>
  <source dir='/srv/virtiofs-lab'/>
  <target dir='project'/>
</filesystem>
```

这里容易误读两个字段。`<target dir='project'/>` 里的 `project` 是 **tag**，不是 Guest 中一个叫做 `project` 的目录。`<memoryBacking>` 使 QEMU 能把 Guest RAM 的后端以共享方式提供给独立的 virtiofsd，后者才可以访问处理队列所需的描述符和缓冲区。它不会把共享目录整个装进 RAM，也没有因此打开 DAX。[libvirt 配置说明][libvirt] · [QEMU：vhost-user][vhost]

保存定义后，用 `virsh -c qemu:///system start VM名称` 启动测试 VM。以上是**下次冷启动**使用的配置，不假设能给正在运行的 VM 热插拔文件系统设备。

### C. Guest：先确认挂载，再运行测试

使用一个尚未挂载且为空的 `/workspace`。在 Guest 里执行：

```bash
sudo mkdir -p /workspace
sudo mount -t virtiofs project /workspace
findmnt -T /workspace -o TARGET,SOURCE,FSTYPE,OPTIONS
cd /workspace
ls -l
cat add.go
```

预期：`findmnt` 的 `FSTYPE` 为 `virtiofs`；可以读到 Host 写下的 `go.mod`、`add.go` 和 `add_test.go`。单凭“两边都有同名文件”不能确认挂载类型，因此先用 `findmnt` 检查。

接着用普通实验用户执行，不需要 `sudo go test`：

```bash
go version
GOTOOLCHAIN=local GOPROXY=off GOWORK=off go test -count=1 -json ./... > result.jsonl
```

`GOTOOLCHAIN=local` 要求使用已安装的工具链，`GOPROXY=off` 禁用模块下载，`GOWORK=off` 避免环境中其他 Go workspace 干扰，`-count=1` 确保这次测试实际运行。成功时测试进程退出码为 0，shell 重定向在共享目录中生成报告；它的格式是**每行一个 JSON 对象**。

### D. 回到 Host：读出 Guest 生成的结果

```bash
ls -l /srv/virtiofs-lab/result.jsonl
tail -n 3 /srv/virtiofs-lab/result.jsonl
```

预期：报告中可以看到表示测试通过的 `"Action":"pass"` 记录。Host 无须 SSH 进入 VM 把文件拷出来。结合步骤 C，可以分别验证两个方向：**Host 写的源码被 Guest 编译，Guest 创建的报告被 Host 读取。** 可另起一个 Host 终端，把 `add.go` 中的 `+` 改为 `-` 后保存；在 Guest 重新打开文件、确认内容改变，再运行同一条命令。此时预期测试失败，Host 可从报告看到 `fail` 记录。这两轮测试验证挂载和重新打开后的内容可见性；它们没有启动 watcher，因此无法验证跨端事件通知。

### E. 出现问题时，按故障出现的位置检查

| 现象 | 先检查哪里 |
| --- | --- |
| VM 在 Host 启动失败 | 检查持久域定义是否保留了正确的内存配置、Host 路径是否存在、libvirt 能否找到并启动本机发行版提供的 virtiofsd。 |
| Guest 提示未知文件系统类型 | 检查 Guest 内核 virtiofs 驱动是否启用；若它以模块提供，可尝试 `sudo modprobe virtiofs`。内建驱动无需装载模块。 |
| Guest 能识别 virtiofs，却挂载不了给定 tag | 核对 `mount` 使用的 tag 和 `<target dir=...>`，确认 VM 已用新定义冷启动，Host 后端已正常启动。 |
| 可以读源码，却不能创建报告 | 先分别在两侧执行 `id`，用 `ls -ldn` 查看目录的数字所有者；检查后端和 Guest 挂载是否只读，以及 Host 的访问控制。不要把整个导出目录改为全员可写来掩盖映射问题。 |
| 能写普通文件，但 Go 测试失败 | 查看 `go version`、测试退出码和 `result.jsonl` 中的输出；区分 Go 工具链、权限或测试断言问题与挂载失败。 |
| Host 改过源码，Guest 没有自动重跑 | 先在 Guest 重新打开文件核对内容，再单独检查缓存策略和工具是否依赖跨端 inotify。 |

完成后在 Guest 执行 `cd /`、`sudo umount /workspace`。如不再需要该设备，可在测试 VM 正常关机后，从域定义移除本次新增的 `<filesystem>`；只有确认没有其他设备依赖并保存了原配置，才还原内存配置。卸载不会删除 Host 目录，实验源码和报告可以继续保留。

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
[vhost-backends]: https://www.qemu.org/docs/master/system/devices/virtio/vhost-user.html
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
