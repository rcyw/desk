---
title: 'Linux Loop Device：文件系统镜像与 Go 实现'
description: 从普通文件、镜像、块设备和挂载的关系出发，结合 losetup 实验和 Go 代码理解 Linux loop 设备的使用与生命周期。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: Linux man-pages · loop(4)
    url: https://man7.org/linux/man-pages/man4/loop.4.html
  - label: util-linux · losetup(8)
    url: https://man7.org/linux/man-pages/man8/losetup.8.html
  - label: Linux · Loop block device driver
    url: https://github.com/torvalds/linux/blob/v6.12/drivers/block/loop.c
    revision: v6.12
  - label: Linux · Loop device UAPI
    url: https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/loop.h
    revision: v6.12
---

> 本文围绕一份 Go `loopdevice` 管理库，循序渐进说明普通文件、文件系统镜像、块设备、挂载之间的关系，以及 loop 的应用场景、命令对照、生命周期和代码实现。
>
> 核心结论：**这份代码把普通文件作为 Linux loop 块设备的后端存储，并管理映射的分配、校验和清理。它主要替代 `losetup` 这一层，不负责创建文件系统，也不负责挂载。**
>
> 实验步骤和调用示例面向 Linux 学习环境。涉及内核实现细节时，以文末列出的 Linux v6.12 源码为参照，其他内核版本和运行环境需要单独验证。

挂载点与容器路径视图的背景见 [Linux 挂载与容器文件系统](../linux-mount-and-container-filesystems/)。

<a id="overview"></a>

## 1. 先建立整体模型

假设宿主机上已经有一个文件系统镜像：

```text
/images/rootfs.erofs
```

采用本文代码的使用路径是：

```text
已经制作好的镜像文件
/images/rootfs.erofs
          │
          │ AttachReadOnly()
          ▼
Linux loop 块设备
/dev/loop7
          │
          │ 其他代码调用 mount()
          ▼
可以访问的目录树
/mnt/rootfs/
          ├── bin/
          ├── usr/
          ├── lib/
          └── etc/
```

loop 是一种块设备：它的后端可以是普通文件，也可以是另一个块设备。本文主要讨论普通文件作为后端的情况。[参考：loop(4)][ref-loop]

更准确地描述这份代码：

> **分配或复用一个内核 loop 设备，把已经打开的文件绑定为后端，再返回一个设备节点路径和仍然打开的设备句柄。**

它没有把普通文件“变成另一种文件”，也没有把文件复制进 `/dev/loop7`。普通文件仍然存在，只是增加了一条通过块设备接口访问其中字节的路径。

从系统职责看，可以分成四个阶段：

| 阶段 | 完成什么工作 | 常见执行者 |
| --- | --- | --- |
| 准备文件 | 创建文件、设置逻辑大小或分配空间 | `truncate`、`fallocate`、应用程序 |
| 制作文件系统 | 在文件里写入文件系统格式和初始内容 | `mkfs.ext4`、`mkfs.xfs`、`mkfs.erofs` 等 |
| 建立 loop 映射 | 把文件作为块设备的后端 | `losetup`、本文的 Go 库 |
| 挂载文件系统 | 将文件系统接入目录树 | `mount`、`unix.Mount` |

这些阶段不是同一件事；“制作文件系统”和“建立 loop”的顺序也可以根据工具调整。例如，可以先绑定 loop，再对这个块设备运行 `mkfs`。[参考：loop(4)][ref-loop]、[mke2fs(8)][ref-mke2fs]

本文中的 loop 指存储领域的 **loop device**，不是网络里的 `lo` 网卡或 `127.0.0.1`。

<a id="concepts"></a>

## 2. 普通文件、文件系统镜像与块设备

### 2.1 块设备负责提供数据空间，文件系统负责解释数据

可以先用一个简化模型理解：

```text
块设备：
    在某个位置读取或写入数据块。

文件系统：
    解释这些数据，组织出目录、文件、inode 等对象。

挂载：
    让这套文件系统出现在当前的目录树中。
```

例如：

```text
/dev/nvme0n1p1
        │
        │ 其中保存 ext4 数据结构
        ▼
按 ext4 挂载到 /data
        │
        ▼
/data/hello.txt
```

VFS 提供统一的文件访问抽象，具体文件系统负责解释各自的格式。[参考：Linux VFS 文档][ref-vfs]

### 2.2 “文件存放在 ext4 上”不等于“文件里面是一套 ext4”

这是最容易混淆的概念。

第一种情况：

```text
宿主机的 ext4 文件系统
└── /data/hello.txt
```

这里 `hello.txt` 是普通文本文件。它所在的文件系统是 ext4，但文件内容并不是一套 ext4 文件系统。

第二种情况：

```text
宿主机的 XFS 文件系统
└── /data/workspace.img
          │
          └── 文件内容：
              ext4 的元数据、目录数据和文件数据
```

这里 `workspace.img` 是一个 **ext4 文件系统镜像**。

因此，不建议说：

> 把“ext4 类型的普通文件”作为块设备。

更清晰的表达是：

> **把一个内部保存了 ext4 文件系统的普通文件，作为 loop 块设备的后端。**

`mkfs.ext4` 对应的 `mke2fs` 工具可以在文件里建立文件系统；XFS 的制作工具也支持普通文件目标。[参考：mke2fs(8)][ref-mke2fs]、[mkfs.xfs(8)][ref-mkfs-xfs]

### 2.3 外层文件系统和内层文件系统可以不同

完整关系可以是：

```text
物理存储
    │
    ▼
宿主机 XFS
    │
    └── /data/workspace.img        ← 外层普通文件
                 │
                 ▼
            /dev/loop7             ← 块设备访问入口
                 │
                 ▼
             内层 ext4
                 │
                 ▼
        /mnt/workspace/hello.txt
```

外层文件系统负责保存 `workspace.img`；内层文件系统负责管理镜像里的目录和文件。这是两套不同层次的数据组织。

loop 不需要知道后端内容是 ext4、XFS、EROFS，还是没有有效文件系统的数据。**能建立映射，并不意味着后面一定能成功挂载。**

### 2.4 空文件不等于文件系统镜像

执行：

```bash
truncate -s 1G data.img
```

得到的是逻辑大小为 1 GiB 的文件，不会自动得到 ext4。

之后执行：

```bash
mkfs.ext4 -F data.img
```

才会把 ext4 的数据结构写进去。这里的命令仅用于说明职责；完整实验会使用新建的临时目录，避免覆盖已有文件。[参考：truncate(1)][ref-truncate]、[mke2fs(8)][ref-mke2fs]

扩展名 `.img`、`.ext4` 或 `.erofs` 只是命名约定，不是格式转换操作。决定能否按某种文件系统挂载的，是实际内容和内核支持。

### 2.5 文件系统镜像与整盘镜像也要区分

本文主要使用这种结构：

```text
data.img
└── 从文件起始区域开始的一套文件系统
```

另一类镜像可能是：

```text
 disk.img
 ├── 分区表
 ├── 分区 1：文件系统 A
 └── 分区 2：文件系统 B
```

后者通常需要分区扫描，或者选取正确的偏移区域，不能直接把整盘镜像当成某个分区的文件系统来挂载。`losetup` 提供偏移、大小限制和分区扫描选项。[参考：losetup(8)][ref-losetup]

本文代码没有主动设置 `Offset`、`Sizelimit` 或 `LO_FLAGS_PARTSCAN`，所以不能把它理解成一个通用的整盘镜像分区管理库。

<a id="io-path"></a>

## 3. 挂载后的读写经过哪些层

### 3.1 读取镜像内部文件

假设：

```text
/images/rootfs.erofs → /dev/loop7 → /mnt/rootfs
```

应用程序读取：

```go
os.ReadFile("/mnt/rootfs/etc/config")
```

忽略缓存、预读和异步 I/O 等实现细节，逻辑路径可以画成：

```text
应用程序
    │ 读取 /mnt/rootfs/etc/config
    ▼
VFS
    ▼
EROFS 文件系统驱动
    │ 解释目录、inode 和数据位置
    ▼
/dev/loop7
    ▼
Linux loop 驱动
    │ 访问后端文件的相应区域
    ▼
/images/rootfs.erofs
    ▼
存放镜像文件的外层文件系统
    ▼
底层存储
```

VFS 和具体文件系统分别承担接口抽象与格式解释的职责；loop 位于块设备访问到后端存储之间。[参考：VFS][ref-vfs]、[loop 驱动源码][ref-loop-source]

这是一张逻辑职责图，**不意味着每次 `read()` 都会一路产生物理磁盘 I/O**。

### 3.2 写入镜像内部文件

对可写 ext4 镜像，关系类似：

```text
应用写入 /srv/filestore/result.txt
                  │
                  ▼
内层 ext4 更新目录、inode、文件数据等
                  │
                  ▼
向 loop 块设备提交写入
                  │
                  ▼
loop 更新 filestore.img 的相应区域
```

由这个结构可以直接推导出：**写入内层文件，最终修改的仍然是后端镜像文件的内容。** loop 没有创造新的物理磁盘容量。

### 3.3 Go 管理程序不转发每一次 I/O

原始 Go 代码只调用了打开、配置、查询和清理相关接口，没有实现读写转发循环。

成功配置后的后续 I/O 由内核完成。因此应区分：

```text
控制逻辑：
    Go 程序分配和管理 loop 映射。

实际数据读写：
    文件系统驱动、loop 驱动和外层存储共同完成。
```

不要把它理解成一个必须常驻、逐条转发块请求的用户态存储代理。

<a id="scenarios"></a>

## 4. 为什么需要 loop：三个典型应用场景

loop 的价值不是“多创建一个 `/dev/loopN`”，而是：

> **分发和管理时，把整套文件系统视为一个普通文件；使用时，把它作为文件系统挂载出来。**

### 4.1 场景一：按需使用只读运行环境镜像

#### 需求

假设一个 sandbox 服务需要为任务提供固定运行环境：

```text
rootfs/
├── bin/
│   └── bash
├── usr/
│   └── bin/
│       ├── python3
│       └── git
├── lib/
└── etc/
```

可以提前把这棵目录树制作成只读文件系统镜像：

```text
runtime-v1.erofs
runtime-v2.erofs
```

EROFS 官方文档列出的应用包括系统镜像、容器镜像、沙箱镜像和数据集等。[参考：EROFS 文档][ref-erofs]

#### 使用流程

```text
任务请求
    │
    ▼
选择 runtime-v2.erofs
    │
    ▼
AttachReadOnly()
    │
    ▼
得到一个 loop 块设备
    │
    ▼
其他代码挂载镜像
    │
    ▼
得到可供任务使用的目录树
```

分发阶段只需要管理镜像文件；使用阶段通过文件系统驱动访问其中的文件，而不是先将整个镜像展开为宿主机上的独立文件。

这里与原始代码对应的是：

```go
dev, err := m.AttachReadOnly(imagePath)
```

它只完成挂载准备，不负责制作镜像、选择版本、挂载目录或启动任务。

#### 任务需要写入时怎么办

一种设计是另行提供可写目录；另一种设计是把只读镜像作为 OverlayFS 的 lower 层，与可写 upper 层组合。OverlayFS 对 upper 文件系统和 work 目录存在具体要求，不能仅凭目录名字就判断配置有效。[参考：OverlayFS 文档][ref-overlayfs]

```text
只读镜像挂载目录 ── lower
                         │
可写文件系统中的目录 ─ upper
                         │
                         ▼
                  OverlayFS merged
                         │
                         ▼
                    任务访问入口
```

这是可以围绕该库构建的上层设计，**不是原始库已经实现的功能**。

#### loop 不是所有镜像挂载的唯一方式

支持并启用了相应配置的 EROFS 内核实现，可以直接使用普通文件作为后端，不必经过 loop。本文解释的是原始代码选择的块设备路径，不能据此推导“所有文件系统镜像必须先绑定 loop”。[参考：EROFS 的 File-backed mounts][ref-erofs]

### 4.2 场景二：用一个文件承载独立的可写 filestore

#### 需求

假设一个服务需要保存项目、缓存和执行结果。你希望拥有一套独立文件系统，但不想申请新磁盘或调整真实分区。

可以准备：

```text
/var/lib/myservice/filestore.img
```

在其中建立 ext4 或 XFS，再通过 loop 挂载：

```text
filestore.img
      │
      │ AttachWritable()
      ▼
 /dev/loop8
      │
      │ 其他代码挂载
      ▼
 /srv/filestore/
      ├── projects/
      ├── cache/
      └── results/
```

其设计价值在于：**服务的数据目录属于一套由镜像承载的独立文件系统，而不只是宿主机文件系统中的一个普通子目录。**

#### 原始代码已经透露出的使用意图

注释写着：

```go
// It is intended for the single shared filestore initialized serially.
```

从这条注释可以确定：可写接口预期用于串行初始化一个共享 filestore。

但仅凭这份代码，不能确定它使用 ext4 还是 XFS，也不能确定它是为哪个具体服务设计，更不能推断“每个 sandbox 都会分配一块独立盘”。这些都需要调用方代码才能判断。

#### 独立文件系统并不等于独立物理资源

假设镜像逻辑大小为 10 GiB，内层文件系统会受到该数据空间约束，但仍然依赖外层存储。

尤其是稀疏文件，逻辑大小不代表已预留同等物理空间。因此，不能把“镜像里还有空闲空间”当成“宿主机一定还有可用空间”。[参考：truncate(1)][ref-truncate]

同理，loop 本身没有实现完整的存储性能隔离、快照或数据一致性备份协议。原始代码也没有这些功能。

#### “共享”不等于对同一文件反复建立独立可写映射

需要区分：

```text
方式 A：
一个镜像 → 一次挂载 → 多个使用者访问这套文件系统。

方式 B：
同一个镜像 → 多个独立 loop → 分别可写挂载。
```

方式 B 可能产生缓存和文件系统状态冲突，造成数据损坏。`losetup` 文档明确提醒避免同一后端被多个独立 loop 重叠使用。[参考：losetup(8)][ref-losetup]

共享访问本身还需要应用层处理并发写入语义。loop 不能替代文件锁或数据库事务。

### 4.3 场景三：不调整真实分区，做文件系统实验

假设宿主机使用 ext4，而你想测试一套 XFS 文件系统。

可以在新建测试文件中制作 XFS，然后绑定 loop 并挂载。这样不必拿真实生产分区做实验。XFS 制作工具支持以普通文件构建镜像。[参考：mkfs.xfs(8)][ref-mkfs-xfs]

```text
新建测试文件
    │
    ▼
制作 ext4 / XFS
    │
    ▼
绑定 loop
    │
    ▼
挂载并验证行为
    │
    ▼
卸载和解除映射
```

第 13 章会给出 ext4 的完整实验。

<a id="alternatives"></a>

## 5. 什么时候不需要 loop

如果需求只是：

> 给程序一个位置保存文件。

那么普通目录往往已经足够：

```text
/var/lib/myservice/data/
```

如果需求是：

> 把宿主机上的已有目录提供给容器。

可以考虑 bind mount。它把已有目录树放到另一个访问位置，不会因此创建一套新的文件系统。[参考：mount(8) 的 Bind mount operation][ref-mount]

| 需求                    | 通常的选择           | loop 的位置                |
| ----------------------- | -------------------- | -------------------------- |
| 保存普通业务文件        | 普通目录             | 通常不必引入               |
| 把已有目录提供给容器    | bind mount           | 不是必要步骤               |
| 使用已有文件系统镜像    | 镜像文件系统挂载路径 | 可以用作文件到块设备的适配 |
| 用文件承载独立 ext4/XFS | 文件系统镜像加 loop  | 是典型应用                 |
| 文件系统格式和行为实验  | 测试镜像加 loop      | 避免修改真实分区           |

这是一种根据需求推导的选择方式，不意味着 loop 在性能、隔离或运维复杂度上总是优于目录方案。

<a id="interfaces"></a>

## 6. 设备节点、loop-control、文件描述符与 ioctl

### 6.1 设备节点是入口，不是镜像的数据容器

例如：

```text
/dev/loop7
```

它是块设备节点。节点的重要属性包括设备类型和设备号，而不只是文件名。Linux 为 loop 块设备分配的主设备号是 `7`。[参考：Linux allocated devices][ref-devices]

在常见默认编号布局中：

```text
/dev/loop7 → 主设备号 7，次设备号 7
```

原始代码这样创建节点：

```go
device := int(unix.Mkdev(7, uint32(number)))
return unix.Mknod(path, unix.S_IFBLK|0600, device)
```

在次设备号确实等于 loop 编号的前提下，`number == 7` 时近似对应：

```bash
sudo mknod -m 600 /your/device-dir/loop7 b 7 7
```

`b` 表示块设备，`600` 表示节点访问权限。`mknod()` 创建特殊文件入口，不会自动把镜像绑定上去。[参考：mknod(2)][ref-mknod]

**注意：次设备号并非所有内核配置下都等于 loop 编号。** 第 15 章会解释原始代码的这个假设。

### 6.2 设备节点、内核设备、映射状态不是一回事

可以分别理解为：

```text
设备节点：
    在文件系统里用什么路径访问设备。

内核 loop 设备：
    内核中分配的 loop 实例。

映射状态：
    这个实例当前是否绑定后端，绑定了哪个文件、采用什么参数。
```

因此：

```text
节点存在 ≠ 已经绑定后端文件
解除映射 ≠ 删除镜像文件
换一个节点目录 ≠ 创建独立设备池
```

`LOOP_CTL_GET_FREE` 可以寻找或分配空闲 loop；原始代码随后可能补建节点，最后才执行绑定。[参考：loop(4)][ref-loop]

### 6.3 loop-control 是管理入口

```text
/dev/loop-control
```

是 loop 的字符设备管理入口，设备号为 `10:237`。[参考：Linux allocated devices][ref-devices]

它用于控制操作，不是用于访问某个镜像的数据内容。

原始代码把管理入口放在可配置目录下：

```go
path := filepath.Join(m.deviceDir, "loop-control")
```

例如 `New("/run/myservice/dev")` 会尝试使用：

```text
/run/myservice/dev/loop-control
/run/myservice/dev/loop0
/run/myservice/dev/loop1
...
```

前提是这些路径确实能作为相应设备的访问入口，且权限和运行环境允许使用。

### 6.4 文件描述符与 loop 编号没有关系

原始代码中有三类 fd：

| 名称        | 指向什么                  | 主要作用                     |
| ----------- | ------------------------- | ---------------------------- |
| `backingFD` | 后端镜像文件              | 将已经打开的文件交给内核绑定 |
| `controlFD` | `loop-control`            | 获取候选 loop 编号           |
| `loopFD`    | `/dev/loopN` 或自定义节点 | 配置、查询和保持设备引用     |

例如：

```text
backingFD = 3
controlFD = 4
loopFD = 5，但指向 /dev/loop7
```

fd 是当前进程打开对象后的整数句柄；loop 编号是内核设备索引。两者不是同一个编号体系。[参考：open(2)][ref-open]

`O_CLOEXEC` 表示在成功执行 `exec` 时关闭该描述符，避免它意外泄漏到新程序；它并不是“禁止 fork 继承”的开关。[参考：open(2)][ref-open]

### 6.5 ioctl 是设备特定的控制接口

可以用这张表对应原始库：

| 原始库操作  | 内核请求            | 含义                   |
| ----------- | ------------------- | ---------------------- |
| `getFree`   | `LOOP_CTL_GET_FREE` | 获取候选空闲 loop 编号 |
| `setFD`     | `LOOP_SET_FD`       | 绑定后端文件           |
| `setStatus` | `LOOP_SET_STATUS64` | 设置状态参数           |
| `configure` | `LOOP_CONFIGURE`    | 一次完成绑定和参数配置 |
| `status`    | `LOOP_GET_STATUS64` | 查询当前状态           |
| `clear`     | `LOOP_CLR_FD`       | 请求解除后端关联       |

这些名称和结构体属于 Linux loop 的用户态接口。[参考：Linux loop UAPI 头文件][ref-loop-uapi]

因此，这个库不是执行 shell 命令再解析输出，而是通过 `golang.org/x/sys/unix` 直接调用内核接口。

<a id="architecture"></a>

## 7. Go 代码的整体结构

本章及后续代码解析以[附录中的原始代码](#original-code)为依据。

```text
Manager
    │ 管理设备目录，分配和接管映射
    ▼
operations 接口
    │ 抽象 open / close / ioctl / mknod / fstat
    ▼
systemOperations
    │ 使用 golang.org/x/sys/unix
    ▼
Linux 内核接口
```

### 7.1 operations：方便替换和测试底层操作

```go
type operations interface {
    open(string, int, uint32) (int, error)
    close(int) error
    getFree(int) (int, error)
    makeDevice(string, int) error
    setFD(int, int) error
    setStatus(int, *unix.LoopInfo64) error
    configure(int, *unix.LoopConfig) error
    clear(int) error
    status(int) (*unix.LoopInfo64, error)
    fstat(int, *unix.Stat_t) error
}
```

测试中可以模拟：

```text
第一次 getFree 返回 7
第一次 configure 返回 EBUSY
第二次 getFree 返回 8
第二次 configure 成功
```

这样就能验证重试和资源清理逻辑，不必实际占用设备。原始代码只是提供这种可测试结构，并没有在所给片段中包含测试实现。

### 7.2 Manager：保存目录和底层操作

```go
type Manager struct {
    deviceDir string
    ops       operations
}
```

`New()` 只做绝对路径、非根目录检查和路径清理。

它不会创建目录，不会准备 `loop-control`，也不会主动加载内核模块。因此 `New()` 成功不等于实际设备环境已经准备好。

### 7.3 Device：不仅是一个路径，也是一个资源句柄

```go
type Device struct {
    path string
    fd   int
    ops  operations
    once sync.Once
    err  error
}
```

其中：

```text
path：后续挂载可以使用的设备节点路径。
fd：当前程序仍然持有的 loop 设备句柄。
once：使终结操作最多执行一次。
err：保存该操作的结果。
```

fd 的存在与 AUTOCLEAR 的生命周期直接相关，这也是库不能只返回路径字符串的原因。

<a id="attach-readonly"></a>

## 8. AttachReadOnly：建立只读映射

### 8.1 整体流程

```text
只读打开后端文件
    │
    ▼
打开 loop-control
    │
    ▼
获取候选空闲编号
    │
    ▼
打开设备节点，必要时创建节点
    │
    ▼
LOOP_CONFIGURE：绑定后端 + READ_ONLY + AUTOCLEAR
    │
    ├── EBUSY：关闭本次 loopFD，重新尝试
    ├── 其他错误：关闭本次 loopFD，返回错误
    └── 成功：返回仍然持有 loopFD 的 Device
```

### 8.2 打开后端文件

```go
backingFD, err := m.ops.open(
    backingPath,
    unix.O_CLOEXEC|unix.O_RDONLY,
    0,
)
defer m.ops.close(backingFD)
```

没有 `O_CREAT`，所以文件必须已经存在。

随后检查：

```go
if uint64(backingFD) > math.MaxUint32 {
    // 返回错误
}
```

这是检查 fd 数字能否放入 `LoopConfig.Fd` 的 32 位字段，**不是限制镜像文件最大只能有 4 GiB**。[参考：loop UAPI][ref-loop-uapi]

### 8.3 获取空闲编号，但尚未独占预留

```go
number, err := m.ops.getFree(controlFD)
```

候选编号与最终绑定之间存在竞争。例如：

```text
进程 A                           进程 B
  │                                │
GET_FREE → 7                       │
  │                            GET_FREE → 7
  │                                │
CONFIGURE loop7 成功                │
  │                            CONFIGURE loop7
  │                                │
  │                              EBUSY
```

内核源码中的候选查询不会把返回设备变成调用者的独占预留对象，因此真正配置时仍需处理竞争。[参考：loop 驱动源码][ref-loop-source]

### 8.4 openDevice：节点不存在时补建

```text
打开 deviceDir/loopN
       │
       ├── 成功：返回 fd
       │
       └── ENOENT：
            mknod 创建节点
                 │
                 ▼
            再次打开
```

创建节点时允许 `EEXIST`，是为了处理“另一个进程抢先创建同名节点”的情况。

但这只是处理存在性竞争。原始实现没有验证已经存在的节点是否为预期类型和设备号。

### 8.5 配置后端、只读和自动清理

```go
config := &unix.LoopConfig{Fd: uint32(backingFD)}
config.Info.Flags = unix.LO_FLAGS_AUTOCLEAR | unix.LO_FLAGS_READ_ONLY
copy(config.Info.File_name[:], backingPath)
```

这里真正指定后端对象的是 `Fd`。

`File_name` 是有限长度的参考字段，不是让内核重新根据这个字符串打开文件，也不是可靠的文件身份标识。原始代码使用 `copy()`，长路径会被截断。[参考：loop UAPI][ref-loop-uapi]、[losetup 的 loop-ref 说明][ref-losetup]

其余字段保留零值，因此没有显式请求非零偏移、容量截断、分区扫描或 direct I/O。

### 8.6 “原子配置”不等于整个流程是原子事务

```go
m.ops.configure(loopFD, config)
```

使用 `LOOP_CONFIGURE`，一次完成后端绑定和相关参数设置。该接口从 Linux 5.8 开始提供。[参考：loop(4)][ref-loop]

但以下整个过程不是单个原子事务：

```text
找空闲编号 → 建节点 → 打开节点 → 配置 → 后续挂载
```

因此，不能把注释中的 “atomically” 解读成“完全没有并发竞争”。

### 8.7 EBUSY 时为什么只 close，不 clear

```go
_ = m.ops.close(loopFD)
if errors.Is(err, unix.EBUSY) {
    continue
}
```

因为设备可能已经被另一个进程成功绑定。当前尝试失败，只应释放自己打开的 fd，不能顺手清掉别人的映射。

原始代码最多尝试 64 次。这个数字是重试上限，不是最多支持 64 个 loop 设备；重试中也没有退避等待或上下文取消逻辑。

### 8.8 返回时哪些 fd 被保留

| fd          | 成功返回后的状态         |
| ----------- | ------------------------ |
| `backingFD` | 由 `defer` 关闭          |
| `controlFD` | 由 `defer` 关闭          |
| `loopFD`    | 保存在返回的 `Device` 中 |

后端 fd 关闭后映射仍然能工作，是因为成功绑定时内核保留了后端文件的引用。[参考：loop 驱动源码][ref-loop-source]

保留 `loopFD` 则用于跨越“配置已完成，但挂载还没有完成”的阶段。

<a id="lifecycle"></a>

## 9. AUTOCLEAR、Release 与 Detach：生命周期管理

### 9.1 AUTOCLEAR 的精确定义

原始注释把它描述成“最后的挂载消失后清理映射”，这能表达常见场景，但不够完整。

更准确的模型是：

> **启用 AUTOCLEAR 后，loop 设备的最后一个打开引用释放时，内核会清理后端映射。挂载和其他打开该设备的句柄都可能维持它的使用状态。**[参考：loop(4)][ref-loop]

因此，它不是一个单纯“检查还有没有挂载”的开关。

### 9.2 正常成功路径

```text
AttachReadOnly 成功
        │
        │ 管理程序持有 loopFD
        │ 即使尚未挂载，映射也得到保持
        ▼
mount 成功
        │
        │ 挂载使用底层块设备
        ▼
Release()
        │
        │ 关闭管理程序自己的 loopFD
        │ 挂载仍然维持设备使用
        ▼
umount，且其他相关引用也释放
        │
        ▼
AUTOCLEAR 清理后端映射
```

这是引用关系的逻辑示意，不是内核引用计数的精确数值展示。[参考：loop 驱动源码][ref-loop-source]

### 9.3 为什么不能先 Release 再 mount

错误顺序：

```go
dev, err := m.AttachReadOnly(imagePath)
// 此处假设 err == nil。

dev.Release()

// 此时还未建立挂载，映射可能已经被自动清理。
unix.Mount(dev.Path(), target, "erofs", unix.MS_RDONLY, "")
```

正确顺序是：

```text
Attach → 保持 fd → mount 成功 → Release
```

这正是原始函数注释要求调用方把设备句柄保留到挂载完成的原因。

### 9.4 Release：只关闭自己的句柄

```go
func (d *Device) Release() error {
    if d == nil {
        return nil
    }
    d.once.Do(func() { d.err = d.ops.close(d.fd) })
    return d.err
}
```

它不调用 `LOOP_CLR_FD`，也不调用 `umount`。

其含义是：

> 当前 `Device` 不再持有这个设备；是否继续存在，由其余使用者和 AUTOCLEAR 规则决定。

虽然它通常用于挂载成功后，但函数本身不会检查挂载是否已经发生。

### 9.5 Detach：请求解除映射，再关闭自己的句柄

```go
clearErr := d.ops.clear(d.fd)
if errors.Is(clearErr, unix.ENXIO) {
    clearErr = nil
}
d.err = errors.Join(clearErr, d.ops.close(d.fd))
```

典型使用场景是：

```text
Attach 成功 → mount 失败 → Detach 清理
```

`ENXIO` 被视为没有需要清理的关联。`errors.Join()` 保留解除映射与关闭 fd 时发生的错误。

**Detach 不是卸载文件系统。** 对仍在使用中的 loop，现代 Linux 可以采用延迟解绑：先设置自动清理状态，等使用结束再完成处理。[参考：losetup(8)][ref-losetup]

所以，`Detach()` 返回成功不能一概解释为“设备已经立刻完全不再使用”。

### 9.6 两个方法共享 sync.Once

原始实现只有一个：

```go
once sync.Once
```

因此：

```go
dev.Release()
dev.Detach() // 不会再执行 clear。
```

反过来：

```go
dev.Detach()
dev.Release() // 不会再次关闭 fd。
```

两条路径是对同一对象的两种终结方式：

```text
成功路径：Release
失败路径：Detach
```

不是“先 Release，稍后再用同一个对象 Detach”。重复调用会返回第一次终结操作保存的结果；第一次操作失败，也不会自动重新执行。

`sync.Once` 保证一个实例的动作最多执行一次。包含同步原语的对象不应随意按值复制，因此这里应继续通过 `*Device` 使用，而不是复制结构体。[参考：Go sync 文档][ref-sync]

### 9.7 清理的到底是什么

| 对象                   | AUTOCLEAR 是否负责删除     |
| ---------------------- | -------------------------- |
| loop 与后端文件的关联  | 负责清理该映射             |
| 镜像文件本身           | 不会删除                   |
| 镜像内部的文件数据     | 不会因解除映射而被主动删除 |
| 挂载点目录             | 不会删除                   |
| 程序自行创建的设备节点 | 原始代码没有删除节点操作   |

还要注意：`Path()` 只是返回保存的字符串。对象终结之后，路径仍可能存在，设备编号也可能被后来其他映射复用，不能只凭旧路径认定映射身份。

<a id="attach-writable"></a>

## 10. AttachWritable：建立可写映射

### 10.1 目标与只读接口相似，配置方式不同

后端文件以读写方式打开：

```go
backingFD, err := m.ops.open(
    backingPath,
    unix.O_CLOEXEC|unix.O_RDWR,
    0,
)
```

随后使用传统两步流程：

```text
LOOP_SET_FD
    │ 先绑定后端
    ▼
LOOP_SET_STATUS64
    │ 再设置 AUTOCLEAR 等参数
    ▼
返回 Device
```

具体代码是：

```go
if err := m.ops.setFD(loopFD, backingFD); err != nil {
    // 关闭本次 fd，必要时重试。
}

info := &unix.LoopInfo64{Flags: unix.LO_FLAGS_AUTOCLEAR}
copy(info.File_name[:], backingPath)

if err := m.ops.setStatus(loopFD, info); err != nil {
    // 回滚。
}
```

这里没有设置 `LO_FLAGS_READ_ONLY`。但没有只读标志，并不代表后续一切写入一定成功；底层文件、存储和挂载本身仍有各自的约束。

### 10.2 为什么第二步失败需要回滚

因为此时第一步已经成功：

```text
后端已经绑定
    │
    ▼
状态设置失败
    │
    ▼
必须请求清除刚刚建立的映射，并关闭 fd
```

原始代码：

```go
clearErr := m.ops.clear(loopFD)
closeErr := m.ops.close(loopFD)
return nil, errors.Join(
    fmt.Errorf("configure loop device %s: %w", loopPath, err),
    clearErr,
    closeErr,
)
```

这使调用者能够看到主要失败原因和清理错误。

### 10.3 两步之间存在异常退出窗口

从代码顺序可以直接看出：

```text
LOOP_SET_FD 成功
        │
        │ 进程在这里异常退出
        ▼
LOOP_SET_STATUS64 尚未成功
```

此时可能留下没有开启 AUTOCLEAR 的关联。串行初始化并不能消除进程异常退出窗口。

### 10.4 为什么可写接口使用旧方式

这是该实现自己的选择，不是内核要求“只读用新接口、可写必须用旧接口”。

`LOOP_CONFIGURE` 也能配置可写映射，只要不请求只读即可。单次配置与传统两步配置的区别来自接口能力，而不是文件系统必须只读或可写。[参考：loop UAPI][ref-loop-uapi]

原始注释说用于“串行初始化共享 filestore”，表示调用方约定；所给代码里没有为整个可写初始化流程加互斥锁。

<a id="adopt"></a>

## 11. Adopt：重新接管已有映射

### 11.1 为什么需要接管

考虑这个上层场景：

```text
旧服务进程建立映射并挂载
           │
           ▼
服务进程重启
           │
           │ 已有挂载仍在新进程可见的环境中
           ▼
新进程希望复用已有映射
```

这里“挂载仍保留且新进程可见”是场景前提，并非所有服务重启都会自动满足。

`Adopt()` 的目标是：

> 重新打开已有 loop，确认后端文件及关键标志符合预期，再交给新进程一个 `Device` 句柄。

它不负责在所有挂载环境中搜寻目标，也不负责恢复整个服务状态。

### 11.2 从来源字符串解析编号

```go
base := filepath.Base(loopSource)
```

例如：

```text
/dev/loop7 → loop7 → 数字 7
```

随后按当前 `deviceDir` 构造节点路径。

这意味着：

```text
输入路径：/dev/loop7
实际打开：当前配置目录下的 loop7
```

它只利用输入的 basename 提取编号，不是原样打开 `loopSource`。

`loop-control`、`loop7p1` 不符合这个解析方式。因此它接管的是整个 loop 设备编号，而不是其中的分区节点。

### 11.3 查询当前状态

```go
status, err := m.ops.status(loopFD)
```

对应 `LOOP_GET_STATUS64`。

如果设备没有正确的后端映射，查询会失败；`Adopt()` 不是把任意空闲节点变成可用映射的替代接口。

### 11.4 用设备号和 inode 验证后端文件身份

原始代码打开期望的后端文件，再执行：

```go
var stat unix.Stat_t
if err := m.ops.fstat(backingFD, &stat); err != nil {
    // 返回错误。
}
```

比较：

```go
if status.Device != uint64(stat.Dev) || status.Inode != stat.Ino {
    // 后端不匹配。
}
```

`st_dev` 和 `st_ino` 分别表示文件所在设备和 inode 标识；`fstat()` 获取的是已打开文件的属性。[参考：stat(2)][ref-stat]

为什么不比较路径？看这个例子：

```text
原文件：/images/rootfs.erofs → inode 100
                   │
                   │ 路径被另一个文件替换
                   ▼
新文件：/images/rootfs.erofs → inode 200

已有 loop 仍然可能指向旧文件对象。
```

路径相同，不代表对象相同。原始代码通过文件身份校验来发现这类不一致。

但这不是内容校验：同一个文件对象的内容可能被修改，inode 比较并不能证明内容未变。

### 11.5 status.Device 不是 loop 节点自己的设备号

这里有两种不同的设备号：

```text
stat.Dev：
    这个文件所在文件系统的设备标识。

设备节点的 stat.Rdev：
    这个特殊文件代表的设备号，例如某个 loop 设备。
```

`Adopt()` 比较的是后端文件身份，不是在验证 `/dev/loop7` 的主次设备号。[参考：stat(2)][ref-stat]

### 11.6 检查只读与 AUTOCLEAR 标志

```go
actualReadOnly := status.Flags&unix.LO_FLAGS_READ_ONLY != 0
if actualReadOnly != readOnly {
    // 返回错误。
}

if status.Flags&unix.LO_FLAGS_AUTOCLEAR == 0 {
    // 返回错误。
}
```

这些状态不符合预期时，函数直接失败，不会自动修改已有映射。

### 11.7 失败只释放本次打开的句柄

```go
keep := false
defer func() {
    if !keep {
        _ = m.ops.close(loopFD)
    }
}()
```

它不主动调用 `clear()` 拆除原有映射。成功后设置 `keep = true`，把 fd 留在返回对象中。

这并不绕过原有 AUTOCLEAR 规则，只是表明函数没有额外发出解除关联请求。

### 11.8 Adopt 不会验证哪些内容

从代码中看，它没有检查挂载表，也没有校验全部 loop 参数。

| 检查内容                           | 当前实现是否包含 |
| ---------------------------------- | ---------------- |
| 输入 basename 能否解析为 loop 编号 | 包含             |
| 后端文件设备标识和 inode 是否匹配  | 包含             |
| loop 只读标志是否符合预期          | 包含             |
| AUTOCLEAR 是否启用                 | 包含             |
| 是否实际挂载                       | 不包含           |
| 挂载点是否正确                     | 不包含           |
| 挂载使用 ext4、XFS 还是 EROFS      | 不包含           |
| 挂载本身是否只读                   | 不包含           |
| Offset、Sizelimit 是否符合预期     | 不包含           |
| 镜像内容完整性和版本               | 不包含           |

所以，“已有的已挂载映射”是调用方提供的前提，而不是 `Adopt()` 独立证明出来的结论。

<a id="commands"></a>

## 12. 代码与命令的对应关系

### 12.1 功能对照

下面是功能近似，不代表生命周期完全相同。

| 原始代码 | 接近的命令或系统调用 | 关键区别 |
| --- | --- | --- |
| `AttachReadOnly(path)` | `losetup --find --show --read-only path` | 代码设置 AUTOCLEAR，并保留设备 fd |
| `AttachWritable(path)` | `losetup --find --show path` | 代码设置 AUTOCLEAR，且使用传统两步 ioctl |
| `openDevice()` 缺失节点分支 | `mknod` | 只创建设备入口，不绑定镜像 |
| `Adopt()` | 查询 loop 状态并核对文件属性 | 还会返回一个保留的 fd，没有完全相同的单条命令 |
| `Release()` | `close(loopFD)` | 不调用 `umount` 或 `LOOP_CLR_FD` |
| `Detach()` | `losetup --detach /dev/loopN` 加关闭自己的 fd | 对仍在使用的设备可能延迟解绑 |

`losetup` 提供关联、查询和解除关联的命令接口；不能把普通命令行配置默认视作本库 AUTOCLEAR 生命周期的完全替代。[参考：losetup(8)][ref-losetup]

### 12.2 一条 mount -o loop 为什么看起来完成了所有工作

例如：

```bash
sudo mount -t ext4 -o loop data.img /mnt/data
```

这里 `mount` 用户态工具可以代为处理 loop 建立，再完成文件系统挂载，并处理其管理的自动清理生命周期。[参考：mount(8) 的 LOOP DEVICE SUPPORT][ref-mount]

因此：

```text
mount -o loop 的工作
    ≈ 处理 loop 映射 + 挂载文件系统
```

而直接调用：

```go
unix.Mount(...)
```

不会自动执行外部 `losetup` 程序。本文代码就是把需要的前置管理逻辑显式写进服务。[参考：mount(2)][ref-mount-syscall]

部分文件系统及新内核存在直接文件后端路径，所以这是一种典型工作模型，不是断言任意版本、任意文件系统都会走完全相同的底层路径。

### 12.3 用命令理解与 AUTOCLEAR 接近的流程

以下是对已有有效 EROFS 镜像的示意，目标目录需提前准备。每一步成功后再继续：

```bash
loop=$(sudo losetup --find --show --read-only /images/rootfs.erofs)

sudo mount -t erofs -o ro "$loop" /mnt/rootfs

# 设备仍被挂载使用；请求延迟解绑。
sudo losetup --detach "$loop"

# 使用 /mnt/rootfs……

sudo umount /mnt/rootfs
```

挂载失败时，应解除前面创建的 loop；不要继续把后续步骤当成成功路径执行。

这个顺序与 Go 库不同：

```text
Go：
    配置时启用 AUTOCLEAR → 用 loopFD 保持 → 挂载 → 关闭 loopFD。

上面命令：
    建立普通映射 → 挂载 → 请求延迟解绑。
```

二者最终清理效果可以接近，但中间状态和失败窗口不同。延迟解绑不会替代 `umount`。[参考：losetup(8)][ref-losetup]

<a id="lab"></a>

## 13. 完整实验：把 ext4 文件系统装进普通文件

### 13.1 实验前提与安全范围

在 Linux 实验环境中执行，需要对应文件系统支持、loop 访问权限以及 `mkfs.ext4`、`losetup`、`mount` 等工具。

只操作本实验新创建的文件。**不要把 `mkfs` 目标替换为已有业务镜像或真实磁盘分区。**

以下步骤应在同一个 shell 中执行，以保留变量。某一步失败就停止并检查状态；不要继续把空变量或失败结果传给后续命令。

### 13.2 创建全新的实验目录和文件

```bash
work=$(mktemp -d "$HOME/loop-demo.XXXXXX")
image="$work/data.img"
mountpoint="$work/mnt"

mkdir "$mountpoint"
truncate -s 1G "$image"

printf '实验目录：%s\n' "$work"
```

此时文件有 1 GiB 的逻辑大小，但没有文件系统。

`truncate` 产生的扩展区域可以是稀疏区域，不能据此认为已预留等量物理存储。[参考：truncate(1)][ref-truncate]

### 13.3 在文件内部建立 ext4

```bash
mkfs.ext4 -F "$image"
```

这个目标是刚刚新建的测试文件。`-F` 不应无差别地用于已有数据目标。[参考：mke2fs(8)][ref-mke2fs]

此时：

```text
data.img：外层普通文件
    └── 内部已有 ext4 文件系统
```

### 13.4 建立 loop 映射

```bash
loop=$(sudo losetup --find --show "$image")
printf '本次分配的 loop：%s\n' "$loop"
```

输出可能是 `/dev/loop7`，也可能是其他编号，不要硬编码。

这一阶段最接近原始代码的 `AttachWritable()`，但普通 `losetup` 的生命周期与该库保留 fd、设置 AUTOCLEAR 的行为不同。

### 13.5 挂载，失败时清理已创建的映射

```bash
if sudo mount -t ext4 "$loop" "$mountpoint"; then
    printf '挂载成功：%s\n' "$mountpoint"
else
    printf '挂载失败，解除本次创建的 loop 映射。\n' >&2
    sudo losetup --detach "$loop"
    # 停止实验，不执行后续读写步骤。
fi
```

只有挂载成功，才继续下一节。

此时整体关系是：

```text
$work/data.img → $loop → $work/mnt
```

### 13.6 写入并读取镜像内部文件

```bash
printf 'hello from loop\n' | sudo tee "$mountpoint/hello.txt"
cat "$mountpoint/hello.txt"
```

`hello.txt` 属于镜像内部的 ext4。由前面的映射关系可知，其数据最终保存在 `data.img` 内部。

### 13.7 卸载后解除映射

```bash
sudo umount "$mountpoint" &&
sudo losetup --detach "$loop"
```

使用 `&&` 避免把卸载失败当成已经正常完成清理。

不要用 `losetup --detach-all` 代替这里的单设备清理，以免影响其他工作负载。

镜像文件仍然保留在：

```text
$work/data.img
```

### 13.8 重新挂载，验证数据还在

在前一轮已经成功卸载并解除映射之后：

```bash
loop=$(sudo losetup --find --show "$image")
sudo mount -t ext4 "$loop" "$mountpoint"

cat "$mountpoint/hello.txt"

sudo umount "$mountpoint" &&
sudo losetup --detach "$loop"
```

挂载失败时同样需要解除本次映射，不能继续读取挂载点来判断镜像内容。

实验说明：**卸载和解除 loop 关联不等于删除镜像中的数据。**

### 13.9 XFS 版本如何理解

对 XFS，概念和流程相同，只是制作工具与挂载类型不同。例如，另建一个测试目录，再在普通文件中制作镜像：

```bash
xfs_work=$(mktemp -d "$HOME/loop-xfs-demo.XXXXXX")
mkfs.xfs -d "file=1,name=$xfs_work/data.img,size=1g"
```

随后按同样流程绑定 loop，并使用 `mount -t xfs`。这个命令使用 XFS 的文件目标选项；实际可用特性还取决于本机工具和内核支持。[参考：mkfs.xfs(8)][ref-mkfs-xfs]

### 13.10 将实验步骤对应回 Go 库

```text
创建 data.img                 → 不在库中
mkfs.ext4 / mkfs.xfs          → 不在库中
losetup 关联文件              → AttachWritable / AttachReadOnly
mount                        → 不在库中
关闭管理程序持有的 loopFD     → Release
umount                       → 不在库中
解除映射                     → Detach 或 AUTOCLEAR
```

<a id="go-example"></a>

## 14. Go 调用示例：连接映射与挂载

以下是可以放到同一个 `loopdevice` 包中的扩展示例，不是附录原始代码的一部分。它展示成功与失败路径，并通过返回 `mounted` 避免把“关闭句柄失败”误解为“挂载没有发生”。

```go
//go:build linux

package loopdevice

import (
    "errors"
    "fmt"

    "golang.org/x/sys/unix"
)

// MountImage 建立 loop 映射并挂载已有文件系统镜像。
//
// 前提：
//   - backingPath 已经存在，且包含 fsType 对应的有效文件系统。
//   - target 已经存在，调用方已确认它适合作为本次挂载目标。
//   - 调用环境具备必要权限和内核支持。
//
// mounted 表示本次挂载调用是否已成功。
// 即使 err != nil，mounted 仍可能为 true：挂载成功后 Release 可能报错。
func (m *Manager) MountImage(
    backingPath string,
    target string,
    fsType string,
    readOnly bool,
) (mounted bool, err error) {
    var dev *Device
    if readOnly {
        dev, err = m.AttachReadOnly(backingPath)
    } else {
        dev, err = m.AttachWritable(backingPath)
    }
    if err != nil {
        return false, err
    }

    var flags uintptr
    if readOnly {
        flags = unix.MS_RDONLY
    }

    // 此时仍保留 dev 持有的 loopFD，避免 AUTOCLEAR 提前清理。
    if mountErr := unix.Mount(dev.Path(), target, fsType, flags, ""); mountErr != nil {
        return false, errors.Join(
            fmt.Errorf("mount %s on %s: %w", dev.Path(), target, mountErr),
            dev.Detach(),
        )
    }

    // 挂载已建立，可以释放管理程序自己的设备句柄。
    if releaseErr := dev.Release(); releaseErr != nil {
        return true, fmt.Errorf(
            "filesystem mounted at %s, but releasing loop descriptor failed: %w",
            target,
            releaseErr,
        )
    }
    return true, nil
}
```

`unix.Mount` 才是真正的挂载调用。loop 只读配置与 `MS_RDONLY` 位于不同层次，示例同时表达这两层的意图。[参考：mount(2)][ref-mount-syscall]

调用方应区分：

```text
mounted == false，err != nil：
    本次没有成功建立挂载；检查错误及可能的清理错误。

mounted == true，err == nil：
    挂载成功，设备句柄已正常释放。

mounted == true，err != nil：
    挂载已经成功，但后续释放出现错误。
    不能不加检查地重复整个创建流程。
```

后续停止使用时，需要执行正常卸载：

```go
if err := unix.Unmount(target, 0); err != nil {
    return fmt.Errorf("unmount %s: %w", target, err)
}
```

不要对已经 `Release()` 的同一个对象调用 `Detach()` 来代替卸载。实际服务还应处理挂载点冲突、并发请求、恢复和业务数据一致性；这个示例没有宣称覆盖这些上层问题。

<a id="boundaries"></a>

## 15. 运行条件、实现边界与改进方向

### 15.1 这是 Linux 代码，不是跨平台虚拟磁盘接口

原始代码使用 Linux loop 专用 ioctl。跨平台 Go 项目可以把这一实现放在 `_linux.go` 文件中，或使用适当的构建约束，避免把 Linux 实现当成 macOS 等系统上的同名能力。

实际执行需要支持相关功能的 Linux 环境。`AttachReadOnly()` 直接使用 `LOOP_CONFIGURE`，没有实现旧接口回退；该接口的内核起始版本为 Linux 5.8。[参考：loop(4)][ref-loop]

`AttachWritable()` 使用旧 ioctl，不等于整个库自动兼容任意旧内核。

### 15.2 设备节点、内核支持与权限必须同时满足

不能只检查某个路径存在。

```text
内核提供 loop 能力
        ＋
设备节点指向正确设备
        ＋
当前进程可访问并执行相应控制操作
        ＋
挂载所需的文件系统支持与权限
```

创建块设备节点涉及 `CAP_MKNOD`，挂载通常涉及 `CAP_SYS_ADMIN` 等权限条件。容器中的 root 身份并不自动意味着具备宿主机全部能力。[参考：capabilities(7)][ref-capabilities]

原始代码会补建 `loopN` 节点，但不会准备设备目录或创建 `loop-control`。

### 15.3 自定义 deviceDir 不是设备隔离

例如：

```text
/dev/loop7
/run/myservice/dev/loop7
```

只要类型和设备号指向同一个设备，它们就是同一内核设备的不同访问入口。loop 驱动维护的设备索引不会因为路径目录不同，就为每个 `Manager` 单独建立一套设备池。[参考：loop 驱动源码][ref-loop-source]

所以 `deviceDir` 解决的是设备入口的组织问题，不是 sandbox 隔离问题。

### 15.4 Mkdev(7, number) 有编号布局假设

原始代码直接使用：

```go
unix.Mkdev(7, uint32(number))
```

这隐含假设：

```text
loop 编号 == 主设备下的起始次设备号
```

但在所参照的内核实现中，分区相关配置会影响次设备号布局，核心关系是：

```text
first_minor = loop_index << part_shift
```

`part_shift` 非零时，上面的直接等同就不成立。[参考：Linux v6.12 loop 驱动的 loop_add 实现][ref-loop-source]

面向更多内核配置时，应读取真实设备号。例如检查：

```bash
cat /sys/class/block/loop7/dev
```

再以实际编号创建或验证节点，而不是无条件硬编码 `7:7`。

这一问题主要影响“节点缺失，需要库自行创建”的路径；不能因为在常见环境里工作，就认为它适用于所有 loop 分区编号布局。

### 15.5 设备目录需要可信，现有节点需要验证

`New()` 的绝对路径检查不会验证符号链接或目录所有者。

原始 `openDevice()` 在节点存在时直接打开，没有通过 `fstat()` 检查：

```text
是否为块设备；
是否指向期望的设备号；
是否经过了不可信的路径替换。
```

面向高权限服务，合理的改进方向是确保目录不能被不可信进程修改，并在打开后验证设备类型和 `st_rdev`。仅确认文件名叫 `loop7` 不够。[参考：mknod(2)][ref-mknod]、[stat(2)][ref-stat]

路径权限、符号链接限制和打开后的校验应作为一套设计考虑，不能只增加一个字符串检查就认定问题全部解决。

### 15.6 空闲设备重试不等于防止同一后端重复绑定

原始重试处理的是：

```text
这个 loop 设备是不是被别人先占用了？
```

没有处理：

```text
同一个镜像是不是已经由另一个 loop 使用了？
```

两个调用可能取得不同编号，然后绑定同一个镜像。对可写文件系统，上层应统一决定复用、互斥和挂载策略，而不是依赖当前重试代码来保证数据安全。

`losetup --find --nooverlap` 提供相关冲突检查和复用行为，但并发环境下仍需要考虑整个初始化流程的同步。[参考：losetup(8)][ref-losetup]

### 15.7 三个层次的“只读”不能混为一谈

| 层次 | 原始代码或调用方式 | 表达的约束 |
| --- | --- | --- |
| 后端文件打开模式 | `O_RDONLY` | 当前打开的文件句柄不请求写入 |
| loop 设备配置 | `LO_FLAGS_READ_ONLY` | 通过该 loop 的块访问按只读工作 |
| 文件系统挂载 | `MS_RDONLY` 或 `mount -o ro` | 挂载按只读语义使用 |

前两层出现在 `AttachReadOnly()` 中；第三层需要调用方挂载时设置。

只读挂载也不能在所有情况下简单理解为“底层绝无写入尝试”。例如 ext4 的日志恢复存在额外语义；干净的只读镜像与需要恢复的可写文件系统不能不加区分地处理。不要把某个跳过恢复选项当成普遍的数据修复方案。[参考：mount(8) 的只读说明][ref-mount]

此外，这份代码没有阻止其他进程通过别的可写句柄修改后端文件，也没有实现哈希校验、快照或内容认证。

因此：

> **只读访问路径不等于整个后端文件从此不可改变。**

### 15.8 接管、清理与恢复仍需要上层协调

`Adopt()` 检查的只是部分状态。若上层要求“完整文件从偏移 0 映射，挂载到指定目录，并使用指定文件系统”，就应把这些条件纳入恢复检查。

同样，进程异常退出后的行为也取决于退出时处于哪个阶段：

```text
原子配置已成功，尚未挂载：
    没有其他设备引用时，关闭 fd 可触发 AUTOCLEAR。

挂载已经建立：
    映射可能由挂载继续保持，需要上层恢复或卸载流程。

可写旧流程仅完成 LOOP_SET_FD：
    AUTOCLEAR 可能尚未设置，存在遗留关联风险。
```

这是根据接口生命周期和原始代码顺序推导的状态分析，不是对某个未提供的服务恢复行为作保证。

### 15.9 错误处理和测试可以进一步完善

原始代码在部分路径忽略了 `close()` 返回值；其他路径通过 `errors.Join()` 汇总错误。这是可以进一步统一的工程选择。

`operations` 接口也适合覆盖以下测试重点：

| 测试主题 | 需要验证的行为                                 |
| -------- | ---------------------------------------------- |
| 配置竞争 | `EBUSY` 后释放本次句柄并重试，不清理别人的映射 |
| 节点竞争 | `ENOENT` 后创建；并发 `EEXIST` 时继续打开      |
| 可写回滚 | 第二个 ioctl 失败后执行 clear 和 close         |
| 接管拒绝 | 后端身份、只读或 AUTOCLEAR 不符时返回错误      |
| 幂等终结 | `Release` 与 `Detach` 共享一次终结动作         |
| 内核兼容 | 不支持 `LOOP_CONFIGURE` 时的错误与可选回退策略 |

这些是基于代码的测试建议，不表示本文已经执行过这些测试。

<a id="summary"></a>

## 16. 常见误区与最终总结

### 16.1 常见误区

| 容易误解的说法 | 更准确的理解 |
| --- | --- |
| “创建一个 ext4 类型的普通文件” | 在普通文件内部建立 ext4 文件系统 |
| “把普通文件转换成块设备” | 普通文件仍存在，通过 loop 增加块设备访问入口 |
| “loop 会识别并创建 ext4” | loop 管理后端映射，不负责文件系统格式制作 |
| “mknod 就完成了映射” | mknod 只创建设备节点，绑定由 ioctl 完成 |
| “Attach 就是 mount” | Attach 准备块设备，mount 接入目录树 |
| “GET_FREE 保证设备已归我独占” | 它返回候选编号，配置时仍可能竞争失败 |
| “AUTOCLEAR 删除镜像” | AUTOCLEAR 清理后端映射，不删除镜像文件 |
| “Release 相当于 umount” | Release 只关闭管理程序的设备句柄 |
| “Detach 一定立即使设备完全消失” | 仍在使用时可以延迟解绑 |
| “Adopt 校验了整个挂载状态” | 当前实现只校验后端身份与部分 loop 标志 |
| “不同 deviceDir 提供独立 loop 池” | 节点目录不同不等于内核设备隔离 |
| “1 GiB 镜像保证已有 1 GiB 物理空间” | 稀疏文件的逻辑大小不等于物理空间预留 |

这些结论分别来自前面的概念、原始代码和所引接口资料；可沿各章中的链接继续核对。

### 16.2 整套流程的职责图

```text
准备普通文件
    │ 其他代码或工具
    ▼
在文件中建立文件系统
    │ mkfs.ext4 / mkfs.xfs / mkfs.erofs 等
    ▼
建立 loop 映射
    │ AttachReadOnly / AttachWritable
    ▼
挂载文件系统
    │ mount / unix.Mount
    ▼
释放管理程序自己的设备句柄
    │ Release
    ▼
应用访问目录和文件
    │
    ▼
正常卸载
    │ umount / unix.Unmount
    ▼
最后的设备使用引用释放
    │ AUTOCLEAR
    ▼
解除 loop 与后端文件的关联

镜像文件仍然可以保留，等待下次使用。
```

其中，文件系统制作与 loop 建立的顺序可以根据工具调整；示意图采用“已有镜像交给本库”的典型使用方式。

### 16.3 最后应该记住的三句话

**第一，loop 是文件到块设备的适配层，不是文件系统本身。**

**第二，它适合只读运行环境镜像、文件承载的独立可写文件系统和文件系统实验；仅仅需要一个目录时，不必为此引入 loop。**

**第三，这份 Go 库主要实现 `losetup` 层的管理，并通过保留 fd、AUTOCLEAR、Release、Detach 和 Adopt 协调映射生命周期。**

至于具体业务中哪个镜像采用 ext4、XFS 或 EROFS，以及挂载到哪里，都需要由镜像制作流程和调用方代码决定，不能仅凭这份库推断。

---

<a id="original-code"></a>

## 17. 附录：原始 Go 代码

以下保留用户提供的代码，便于独立对照阅读，**不是加入了本文改进建议的修订版**。其中关于 AUTOCLEAR 的简化注释，应结合第 9 章的精确定义理解。

```go
// Package loopdevice allocates and adopts Linux loop devices without relying
// on mount(8) or losetup(8) to discover device nodes below /dev.
package loopdevice

import (
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"golang.org/x/sys/unix"
)

const allocationRetries = 64

type operations interface {
	open(string, int, uint32) (int, error)
	close(int) error
	getFree(int) (int, error)
	makeDevice(string, int) error
	setFD(int, int) error
	setStatus(int, *unix.LoopInfo64) error
	configure(int, *unix.LoopConfig) error
	clear(int) error
	status(int) (*unix.LoopInfo64, error)
	fstat(int, *unix.Stat_t) error
}

type systemOperations struct{}

func (systemOperations) open(path string, flags int, mode uint32) (int, error) {
	return unix.Open(path, flags, mode)
}

func (systemOperations) close(fd int) error { return unix.Close(fd) }

func (systemOperations) getFree(fd int) (int, error) {
	return unix.IoctlRetInt(fd, unix.LOOP_CTL_GET_FREE)
}

func (systemOperations) makeDevice(path string, number int) error {
	device := int(unix.Mkdev(7, uint32(number)))
	return unix.Mknod(path, unix.S_IFBLK|0600, device)
}

func (systemOperations) setFD(loopFD, backingFD int) error {
	return unix.IoctlSetInt(loopFD, unix.LOOP_SET_FD, backingFD)
}

func (systemOperations) setStatus(fd int, info *unix.LoopInfo64) error {
	return unix.IoctlLoopSetStatus64(fd, info)
}

func (systemOperations) configure(fd int, config *unix.LoopConfig) error {
	return unix.IoctlLoopConfigure(fd, config)
}

func (systemOperations) clear(fd int) error {
	return unix.IoctlSetInt(fd, unix.LOOP_CLR_FD, 0)
}

func (systemOperations) status(fd int) (*unix.LoopInfo64, error) {
	return unix.IoctlLoopGetStatus64(fd)
}

func (systemOperations) fstat(fd int, stat *unix.Stat_t) error {
	return unix.Fstat(fd, stat)
}

// Manager allocates loop devices from a configurable device directory.
type Manager struct {
	deviceDir string
	ops       operations
}

// New creates a loop device manager.
func New(deviceDir string) (*Manager, error) {
	if !filepath.IsAbs(deviceDir) || filepath.Clean(deviceDir) == "/" {
		return nil, fmt.Errorf("loop device directory must be an absolute non-root path")
	}
	return &Manager{deviceDir: filepath.Clean(deviceDir), ops: systemOperations{}}, nil
}

// Device is an attached loop mapping. AUTOCLEAR removes the mapping after its
// final mount disappears.
type Device struct {
	path string
	fd   int
	ops  operations
	once sync.Once
	err  error
}

// Path returns the configured loop block-device path.
func (d *Device) Path() string { return d.path }

// Release closes the manager descriptor after the filesystem is mounted.
func (d *Device) Release() error {
	if d == nil {
		return nil
	}
	d.once.Do(func() { d.err = d.ops.close(d.fd) })
	return d.err
}

// Detach clears an unmounted mapping and closes its descriptor.
func (d *Device) Detach() error {
	if d == nil {
		return nil
	}
	d.once.Do(func() {
		clearErr := d.ops.clear(d.fd)
		if errors.Is(clearErr, unix.ENXIO) {
			clearErr = nil
		}
		d.err = errors.Join(clearErr, d.ops.close(d.fd))
	})
	return d.err
}

func (m *Manager) openDevice(number int) (string, int, error) {
	loopPath := filepath.Join(m.deviceDir, "loop"+strconv.Itoa(number))
	loopFD, err := m.ops.open(loopPath, unix.O_CLOEXEC|unix.O_RDWR, 0)
	if errors.Is(err, unix.ENOENT) {
		if nodeErr := m.ops.makeDevice(loopPath, number); nodeErr != nil &&
			!errors.Is(nodeErr, unix.EEXIST) {
			return "", 0, fmt.Errorf("create loop device %s: %w", loopPath, nodeErr)
		}
		loopFD, err = m.ops.open(loopPath, unix.O_CLOEXEC|unix.O_RDWR, 0)
	}
	if err != nil {
		return "", 0, fmt.Errorf("open loop device %s: %w", loopPath, err)
	}
	return loopPath, loopFD, nil
}

func (m *Manager) openControl() (int, error) {
	path := filepath.Join(m.deviceDir, "loop-control")
	fd, err := m.ops.open(path, unix.O_CLOEXEC|unix.O_RDWR, 0)
	if err != nil {
		return 0, fmt.Errorf("open loop control %s: %w", path, err)
	}
	return fd, nil
}

// AttachReadOnly atomically maps a file to a read-only, autoclearing loop
// device. The caller must keep the returned descriptor open until mount.
func (m *Manager) AttachReadOnly(backingPath string) (*Device, error) {
	backingFD, err := m.ops.open(backingPath, unix.O_CLOEXEC|unix.O_RDONLY, 0)
	if err != nil {
		return nil, fmt.Errorf("open loop backing file %s: %w", backingPath, err)
	}
	defer m.ops.close(backingFD)
	if uint64(backingFD) > math.MaxUint32 {
		return nil, fmt.Errorf("backing file descriptor %d exceeds loop ABI", backingFD)
	}

	controlFD, err := m.openControl()
	if err != nil {
		return nil, err
	}
	defer m.ops.close(controlFD)

	for attempt := 0; attempt < allocationRetries; attempt++ {
		number, err := m.ops.getFree(controlFD)
		if err != nil {
			return nil, fmt.Errorf("get free loop device: %w", err)
		}
		loopPath, loopFD, err := m.openDevice(number)
		if err != nil {
			return nil, err
		}
		config := &unix.LoopConfig{Fd: uint32(backingFD)}
		config.Info.Flags = unix.LO_FLAGS_AUTOCLEAR | unix.LO_FLAGS_READ_ONLY
		copy(config.Info.File_name[:], backingPath)
		if err := m.ops.configure(loopFD, config); err != nil {
			_ = m.ops.close(loopFD)
			if errors.Is(err, unix.EBUSY) {
				continue
			}
			return nil, fmt.Errorf("configure loop device %s: %w", loopPath, err)
		}
		return &Device{path: loopPath, fd: loopFD, ops: m.ops}, nil
	}
	return nil, fmt.Errorf("allocate loop device: still busy after %d attempts", allocationRetries)
}

// AttachWritable maps a writable backing file with the legacy ioctl sequence.
// It is intended for the single shared filestore initialized serially.
func (m *Manager) AttachWritable(backingPath string) (*Device, error) {
	backingFD, err := m.ops.open(backingPath, unix.O_CLOEXEC|unix.O_RDWR, 0)
	if err != nil {
		return nil, fmt.Errorf("open loop backing file %s: %w", backingPath, err)
	}
	defer m.ops.close(backingFD)

	controlFD, err := m.openControl()
	if err != nil {
		return nil, err
	}
	defer m.ops.close(controlFD)

	for attempt := 0; attempt < allocationRetries; attempt++ {
		number, err := m.ops.getFree(controlFD)
		if err != nil {
			return nil, fmt.Errorf("get free loop device: %w", err)
		}
		loopPath, loopFD, err := m.openDevice(number)
		if err != nil {
			return nil, err
		}
		if err := m.ops.setFD(loopFD, backingFD); err != nil {
			_ = m.ops.close(loopFD)
			if errors.Is(err, unix.EBUSY) {
				continue
			}
			return nil, fmt.Errorf("set backing file on loop device %s: %w", loopPath, err)
		}
		info := &unix.LoopInfo64{Flags: unix.LO_FLAGS_AUTOCLEAR}
		copy(info.File_name[:], backingPath)
		if err := m.ops.setStatus(loopFD, info); err != nil {
			clearErr := m.ops.clear(loopFD)
			closeErr := m.ops.close(loopFD)
			return nil, errors.Join(
				fmt.Errorf("configure loop device %s: %w", loopPath, err),
				clearErr,
				closeErr,
			)
		}
		return &Device{path: loopPath, fd: loopFD, ops: m.ops}, nil
	}
	return nil, fmt.Errorf("allocate loop device: still busy after %d attempts", allocationRetries)
}

// Adopt reopens an existing mounted loop mapping and validates its backing
// file, access mode, and AUTOCLEAR flag.
func (m *Manager) Adopt(loopSource, backingPath string, readOnly bool) (*Device, error) {
	base := filepath.Base(loopSource)
	if !strings.HasPrefix(base, "loop") {
		return nil, fmt.Errorf("mount source %q is not a loop device", loopSource)
	}
	number, err := strconv.ParseUint(strings.TrimPrefix(base, "loop"), 10, 32)
	if err != nil {
		return nil, fmt.Errorf("mount source %q is not a loop device", loopSource)
	}
	loopPath, loopFD, err := m.openDevice(int(number))
	if err != nil {
		return nil, err
	}
	keep := false
	defer func() {
		if !keep {
			_ = m.ops.close(loopFD)
		}
	}()
	status, err := m.ops.status(loopFD)
	if err != nil {
		return nil, fmt.Errorf("read loop status for %s: %w", loopPath, err)
	}
	backingFlags := unix.O_CLOEXEC | unix.O_RDWR
	if readOnly {
		backingFlags = unix.O_CLOEXEC | unix.O_RDONLY
	}
	backingFD, err := m.ops.open(backingPath, backingFlags, 0)
	if err != nil {
		return nil, fmt.Errorf("open expected loop backing file %s: %w", backingPath, err)
	}
	defer m.ops.close(backingFD)
	var stat unix.Stat_t
	if err := m.ops.fstat(backingFD, &stat); err != nil {
		return nil, fmt.Errorf("stat expected loop backing file %s: %w", backingPath, err)
	}
	if status.Device != uint64(stat.Dev) || status.Inode != stat.Ino {
		return nil, fmt.Errorf("loop device %s does not use backing file %s", loopPath, backingPath)
	}
	actualReadOnly := status.Flags&unix.LO_FLAGS_READ_ONLY != 0
	if actualReadOnly != readOnly {
		return nil, fmt.Errorf("loop device %s read-only state is %t, want %t", loopPath, actualReadOnly, readOnly)
	}
	if status.Flags&unix.LO_FLAGS_AUTOCLEAR == 0 {
		return nil, fmt.Errorf("loop device %s does not have autoclear enabled", loopPath)
	}
	keep = true
	return &Device{path: loopPath, fd: loopFD, ops: m.ops}, nil
}
```

<a id="references"></a>

## 18. 参考资料

正文中的引用可以直接跳转到下列官方文档、项目手册或内核源码。原始 Go 库的具体分支和错误处理分析，则以第 17 章保留的用户代码为依据。

| 资料 | 重点阅读内容 |
| --- | --- |
| [Linux loop(4)][ref-loop] | loop 的定义、控制接口、AUTOCLEAR、LOOP_CONFIGURE |
| [util-linux losetup(8)][ref-losetup] | 创建与查询映射、重复后端、延迟解绑、命令选项 |
| [util-linux mount(8)][ref-mount] | loop mount、bind mount、只读挂载语义 |
| [Linux v6.12：drivers/block/loop.c][ref-loop-source] | 具体内核实现；候选分配、后端引用、设备编号和清理 |
| [Linux v6.12：include/uapi/linux/loop.h][ref-loop-uapi] | ioctl 常量、标志位与 ABI 结构体 |
| [Linux VFS 文档][ref-vfs] | VFS、文件系统与设备访问的职责关系 |
| [Linux allocated devices][ref-devices] | loop 和 loop-control 的设备号 |
| [mknod(2)][ref-mknod] | 创建设备节点的系统调用 |
| [open(2)][ref-open] | 文件描述符、打开模式与 O_CLOEXEC |
| [stat(2) / fstat(2)][ref-stat] | st_dev、st_ino、st_rdev 等属性 |
| [mount(2)][ref-mount-syscall] | 挂载系统调用与 MS_RDONLY |
| [mke2fs(8)][ref-mke2fs] | 创建 ext2/ext3/ext4，包括文件目标 |
| [mkfs.xfs(8)][ref-mkfs-xfs] | XFS 创建选项与普通文件镜像 |
| [EROFS 内核文档][ref-erofs] | 镜像应用场景、块设备和文件后端 |
| [OverlayFS 内核文档][ref-overlayfs] | lower、upper、work 与组合文件系统 |
| [GNU truncate(1)][ref-truncate] | 文件逻辑大小与稀疏区域 |
| [capabilities(7)][ref-capabilities] | CAP_MKNOD、CAP_SYS_ADMIN 等能力边界 |
| [Go sync 文档][ref-sync] | sync.Once 的执行与复制约束 |

[ref-loop]: https://man7.org/linux/man-pages/man4/loop.4.html
[ref-losetup]: https://man7.org/linux/man-pages/man8/losetup.8.html
[ref-mount]: https://man7.org/linux/man-pages/man8/mount.8.html
[ref-loop-source]: https://github.com/torvalds/linux/blob/v6.12/drivers/block/loop.c
[ref-loop-uapi]: https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/loop.h
[ref-vfs]: https://docs.kernel.org/filesystems/vfs.html
[ref-devices]: https://docs.kernel.org/admin-guide/devices.html
[ref-mknod]: https://man7.org/linux/man-pages/man2/mknod.2.html
[ref-open]: https://man7.org/linux/man-pages/man2/open.2.html
[ref-stat]: https://man7.org/linux/man-pages/man2/stat.2.html
[ref-mount-syscall]: https://man7.org/linux/man-pages/man2/mount.2.html
[ref-mke2fs]: https://man7.org/linux/man-pages/man8/mke2fs.8.html
[ref-mkfs-xfs]: https://man7.org/linux/man-pages/man8/mkfs.xfs.8.html
[ref-erofs]: https://docs.kernel.org/filesystems/erofs.html
[ref-overlayfs]: https://docs.kernel.org/filesystems/overlayfs.html
[ref-truncate]: https://man7.org/linux/man-pages/man1/truncate.1.html
[ref-capabilities]: https://man7.org/linux/man-pages/man7/capabilities.7.html
[ref-sync]: https://pkg.go.dev/sync
