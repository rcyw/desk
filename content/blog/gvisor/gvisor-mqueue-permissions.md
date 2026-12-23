---
title: 'gVisor 为什么会拒绝对 /dev/mqueue 执行 chmod？'
description: 从两个进程收发一条消息开始，读懂 /dev/mqueue 的权限位、路径和文件描述符，再用两次挂载解释 gVisor 如何检查属性修改与队列访问。
kind: article
lang: zh-CN
publishedAt: '2026-12-17'
topics:
  - linux-systems
projects:
  akernel:
    workType: debugging
    repositories: [gvisor]
    components: [runtime]
sources:
  - label: 'akernel-dev/gvisor · #25 的故障与验证记录'
    url: https://github.com/akernel-dev/gvisor/pull/25
    revision: ed1779a7875a
  - label: 'akernel-dev/gvisor · 合并后的修复与回归测试'
    url: https://github.com/akernel-dev/gvisor/commit/4acefcf5fe5448452481ff8be88eb0752383c45b
    revision: 4acefcf5fe54
  - label: 'gVisor · 应用程序与沙箱内核'
    url: https://gvisor.dev/docs/
  - label: 'Linux · 路径、目录项与 inode'
    url: https://docs.kernel.org/6.16/filesystems/vfs.html
    revision: v6.16
  - label: 'Linux man-pages · POSIX 消息队列'
    url: https://man7.org/linux/man-pages/man7/mq_overview.7.html
  - label: 'Linux · mq_open 的名称查找与权限检查'
    url: https://github.com/torvalds/linux/blob/v6.16/ipc/mqueue.c#L867-L924
    revision: v6.16
  - label: 'Linux · 名称查找移除父目录权限检查的变更'
    url: https://github.com/torvalds/linux/commit/fa6fe07d1536361a227d655e69ca270faf28fdbe
    revision: fa6fe07d1536
---

一次分布式去重任务失败了，验证程序却还没开始检查 Spark 算出的结果。它在准备环境时尝试修改 `/dev/mqueue` 的属主或权限，系统返回 `EPERM`，表示这项操作不被允许。程序通常用 `chown()` 改变一个文件或目录归谁所有，用 `chmod()` 改变谁可以对它做什么。

[akernel-dev/gvisor #25](https://github.com/akernel-dev/gvisor/pull/25) 记录了这个案例。测试来自 Terminal-Bench 4.1 的 `distributed-dedup` 任务，用分布式计算框架 Spark 处理数据。同一份参考解法在原生 Docker 上通过了验证。在 AKernel 的测试环境中，Docker 运行在另一个容器里，使用 gVisor 的容器运行时 `runsc`。无论镜像采用 OCI 还是 RAFS v6 格式，验证程序都停在修改目录属性这一步。

`/dev/mqueue` 是 Linux 用来展示消息队列的目录。假设现在查询它的属性，得到下面这行示例输出。

```text
drwxrwxrwt 1777 0:0 /dev/mqueue
```

这行里的三个 `w` 表明，属主、同组用户和其他用户都有写权限。**既然人人可写，为什么还会拒绝 `chmod()`？** 关键在于，写目录允许改动里面的条目，`chmod()` 要改的是目录自己的权限。两件事需要分别授权。旧版 `runsc` 在处理这个目录时，连属主发起的合法修改也一律拒绝。

解决了这一步，还会遇到一个更奇怪的现象。管理员收紧目录权限后，一个普通进程可能连 `/dev/mqueue/jobs` 都打不开，却还能从同名队列接收消息。要看清其中的原因，我们从两个进程和一条消息开始。

## 一个进程发任务，另一个进程领取

假设我们把一个大文件切成许多块。派发进程刚刚切好第 7 块，想告诉工作进程“请处理第 7 块”。这两个正在运行的程序各有自己的内存。派发进程把数字 `7` 写进自己的变量，工作进程不会因此读到它。双方需要一种进程间通信（IPC）机制。

操作系统中管理进程、内存和文件等资源的核心部分叫作内核。这里可以请内核维护一条有名字的消息队列。POSIX 是一组规定程序如何使用操作系统接口的标准，其中就定义了[消息队列](https://man7.org/linux/man-pages/man7/mq_overview.7.html)。双方约定队列名为 `/jobs`。派发进程放进去的每一条消息都有自己的边界，工作进程可以一次取出一条完整的消息。

下面构造一个小例子，假设两个进程能看到同一组队列，权限足够，所有调用都成功。这个例子用来解释消息队列的行为。原故障记录没有说明 Spark 是否使用了消息队列。

| 动作             | 接口         | 排队的消息 |
| ---------------- | ------------ | ---------- |
| 派发进程创建队列 | `mq_open`    | 0 条       |
| 派发进程发送任务 | `mq_send`    | 1 条       |
| 工作进程打开队列 | `mq_open`    | 1 条       |
| 工作进程接收任务 | `mq_receive` | 0 条       |

这里有两个容易忽略的时间点。派发进程发送时，工作进程还没打开队列。消息先由内核保存。后来工作进程打开队列，只是取得使用它的资格。直到 [`mq_receive()` 成功取出消息](https://man7.org/linux/man-pages/man3/mq_receive.3.html)，这条消息才从队列中移除。

### 关闭描述符后，消息还在吗

名字让另一个进程找到队列。打开成功后，`mq_open()` 返回一个**消息队列描述符**，供这个进程在后续收发时指定队列。在 Linux 上可以把它理解为进程手中的一个编号。两个进程各自打开 `/jobs`，拿到的编号可以不同，操作的仍是同一条队列。

如果派发进程发完消息就调用 `mq_close()` 关闭自己的描述符，工作进程稍后仍可以按名字打开队列。如果双方都已经打开队列，此时有权的进程调用 [`mq_unlink("/jobs")`](https://man7.org/linux/man-pages/man3/mq_unlink.3.html)，名字会立刻消失，已经打开的进程仍可以使用原来的队列，直到最后一个引用关闭。

取走一条消息，改变的是队列里的内容。关闭一个描述符，结束的是一次打开。移除一个名字，影响的是下一次按名查找。可最初失败的程序在改一个目录的属性，这和队列有什么关系？

## 为什么队列会出现在一个目录里

程序已经可以用 `mq_open("/jobs", …)` 找到队列，`/dev/mqueue` 从哪里来？

Linux 把许多内核管理的对象通过文件系统展示出来。这样，用户可以用熟悉的目录和文件工具查看它们。`mqueue` 就是展示 POSIX 消息队列的虚拟文件系统。它提供目录、名字和属性，队列中的消息由内核管理，不需要为每条消息在磁盘上建一个文件。

### 把文件系统接到路径上

一个文件系统有自己的根目录。**挂载**就是选定一个路径，让沿这条路径走到这里的进程进入那个文件系统。选中的位置叫挂载点。把 `mqueue` 挂载到 `/dev/mqueue` 后，访问这个路径就会到达消息队列文件系统的根目录。挂载前那个用来承接挂载的目录仍在，挂载期间沿该路径看到的是挂上来的根目录。

这里的“根”指一个文件系统的起点。整棵路径树从 `/` 开始，挂上来的 `mqueue` 也有自己的根。说到用户身份时，`root` 又是管理员用户的名字。

队列名 `/jobs` 去掉开头的斜杠，就得到目录中的名字 `jobs`。对照下面三种写法。`mq_open()` 按队列名查找，`open()` 则按文件系统路径查找。表里的省略号代表暂时不影响比较的打开参数。

| 调用                          | 查找的对象          |
| ----------------------------- | ------------------- |
| `mq_open("/jobs", …)`         | 名为 `/jobs` 的队列 |
| `open("/dev/mqueue/jobs", …)` | 展示队列的文件      |
| `open("/jobs", …)`            | 根目录下的 `jobs`   |

第三行可能找不到任何东西。第一行的斜杠是 POSIX 队列名格式的一部分，第三行的斜杠要求从进程看到的根目录开始解析路径。

再把时间拨回到消息刚发出的时候。在有读权限的前提下，读取 [`/dev/mqueue/jobs` 的文件内容](https://man7.org/linux/man-pages/man7/mq_overview.7.html)可以看到队列的状态摘要，例如当前消息占用的字节数。工作进程随后仍能取走那条消息。由此可以区分“查看队列状态”和“领取一项任务”。

### 哪些进程能看到同一条队列

假设两个容器里都有一个程序使用 `/jobs`。光看这个字符串，还无法断定它们会不会取走对方的任务。Linux 用**命名空间**划定一组进程共享或隔离哪些系统资源。这里涉及两种。

- [IPC 命名空间](https://man7.org/linux/man-pages/man7/ipc_namespaces.7.html)决定 `mq_open()` 在哪一组消息队列里查名字。如果两个进程分别在不同的 IPC 命名空间里创建 `/jobs`，它们得到两条独立的队列。
- [挂载命名空间](https://man7.org/linux/man-pages/man7/mount_namespaces.7.html)决定进程能看到哪些挂载，以及这些挂载分别接在哪些路径上。两个进程可以共享一组消息队列，却在各自的路径树里看到不同的挂载布局。

因此，一个进程即使看不到 `/dev/mqueue` 这个挂载点，只要当前 IPC 命名空间里有 `/jobs`，并且具备所需权限，仍可能用 `mq_open()` 打开它。反过来，排查一个容器里的路径错误时，要看那个容器实际看到的挂载。

## 改目录会改变队列的权限吗

假设管理员执行 `chmod("/dev/mqueue", 0700)`，把目录的访问权限收紧到只有属主能用。目录里的 `/dev/mqueue/jobs` 也会跟着变成 `0700` 吗？

要回答它，可以跟着系统走一遍 `/dev/mqueue/jobs`。从进程的根目录开始，先找到 `dev`，再找到子目录 `mqueue`。这里有一个挂载，于是进入消息队列文件系统的根目录。只有路径里还剩下 `jobs` 时，才需要继续在这个目录里找子项。

```mermaid
flowchart TD
    start["从 / 开始"] --> dev["找到 dev 目录"]
    dev --> point["到达 mqueue 挂载点"]
    point --> root["队列文件系统的根目录"]
    root -->|继续查找 jobs| queue["队列 jobs"]
```

在[虚拟文件系统的术语](https://docs.kernel.org/6.16/filesystems/vfs.html)里，一个目录下的名字和它所指向的对象可以分开理解。**目录项**记录在这个目录里用什么名字找到子项。**索引节点**（inode）代表文件系统中的对象，保存类型、属主、属组、权限位和时间戳等属性。这些描述对象本身的信息统称为元数据。

路径是 `/dev/mqueue` 时，沿图走到倒数第二步就停下，拿到根目录的 inode。路径多出一段 `/jobs`，才继续找到队列的 inode。两个对象各有一份属性。所以，`chmod("/dev/mqueue", 0700)` 只改目录本身的权限。`jobs` 的权限位可以保持不变，但别人走到它所需的条件已经变了。

### 目录描述符能省掉哪几步

[打开文件或目录](https://man7.org/linux/man-pages/man2/open.2.html)后，内核会保留这次打开的记录，进程用一个文件描述符（FD）引用它。假设程序先打开目录，取得名为 `dirfd` 的描述符。以下两次调用都使用 `dirfd`，却会在图中的不同位置停下。

- `fchmod(dirfd, 0700)` 直接修改这个已打开目录的权限，目标已经确定。
- `openat(dirfd, "jobs", O_RDONLY)` 把这个目录当作查找起点，继续向下找 `jobs`。`O_RDONLY` 表示希望以只读方式打开找到的对象。

所以，一个已有的目录描述符可以省去前半段路径查找。至于能否走完最后一步，还得看目录现在允许谁查找子项。

## 从 drwxrwxrwt 读到 01777

现在可以拆开文章开头那一行了。假设派发进程由管理员运行，队列和目录都归管理员所有。下面这组示例值里，第一行是目录，第二行是展示队列的文件。

```text
drwxrwxrwt 1777 0:0 /dev/mqueue
-rw-r--r--  644 0:0 /dev/mqueue/jobs
```

### 先选出对这个进程有效的那一组

第一列的首字符表示类型，`d` 表示目录，`-` 表示普通文件。接着的九个位置每三个一组，依次给属主、属组和其他人。`0:0` 分别是对象所属用户的编号（UID）和所属组的编号（GID）。这里两者都是 `0`。

进程也有自己的[用户和组身份](https://man7.org/linux/man-pages/man7/credentials.7.html)。先只考虑传统权限位，假定没有额外的访问控制规则，也没有能绕过这些检查的特权。[系统先看进程是不是属主](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/vfs/permissions.go#L67-L86)。如果是，就使用第一组。否则看它是否属于对象的属组，符合就使用第二组。两者都不符合，才使用第三组。选定一组以后，不会把另外两组的权限加进来。

下文让工作进程以 UID `1000` 运行，也不属于 GID 为 `0` 的组。它读这两行时，都要看最后一组。

### 为什么目录上的 x 叫搜索权限

[权限位](https://man7.org/linux/man-pages/man7/path_resolution.7.html)里的 `r`、`w`、`x` 通常读作读、写、执行。目录记录了名字与子项的对应关系，所以同一个字母落在目录上，含义会随操作对象改变。

| 权限位      | 对普通文件 | 对目录                             |
| ----------- | ---------- | ---------------------------------- |
| `r`，数值 4 | 读取内容   | 列出子项的名字                     |
| `w`，数值 2 | 写入内容   | 允许改动目录项，还要满足搜索等条件 |
| `x`，数值 1 | 执行程序   | 按名字查找子项                     |

知道名字和列出名字是两件事。假设工作进程已经知道子项叫 `jobs`。目录只给它 `x` 时，它无法列出所有名字，却可以查找 `jobs`。如果只给它 `r`，它可能列得出 `jobs`，却无法沿这个名字继续取得队列文件的属性。列目录时，一个命令还可能挨个查询子项属性，所以要看具体是哪一步失败。

### 把字母换算成数字

对每一组，把有的权限相加。`rwx` 是 `4 + 2 + 1 = 7`，`rw-` 是 `4 + 2 = 6`，`r--` 是 `4`，`---` 是 `0`。三组拼起来，`rw-r--r--` 就是 `644`。代码里常在前面写一个 `0` 表示八进制，所以会看到 `0644`。

第一行最后一个位置写的是 `t`。这里既有其他人的搜索权限，还设置了[粘滞位](https://man7.org/linux/man-pages/man1/chmod.1.html)。在一般共享目录中，它会限制普通用户删除或改名他人的条目。这个特殊位在三组数字前再记一个 `1`。于是 `rwxrwxrwt` 写成 `1777`，代码里写成 `01777`。这也是 Linux 创建 [`mqueue` 根目录时的默认设置](https://github.com/torvalds/linux/blob/v6.16/ipc/mqueue.c#L415-L424)。

现在可以判断 UID 为 `1000` 的工作进程能做什么。对目录，它有读、写和搜索权限。对队列，它只有读权限。这意味着它能用 `/jobs` 接收任务，在目录里也能申请创建另一条队列。要是它想往已有的 `/jobs` 里派发任务，申请以只写方式打开这条队列却会失败。**写目录和写队列，检查的是两个 inode。**

### 写目录和修改目录权限又有什么差别

再让工作进程尝试 `chmod("/dev/mqueue", 0700)`。如果成功，三组权限就从 `777` 变成 `700`，只有属主保留读、写和搜索权限。假如目录的 `w` 足以授权这次修改，那么一个被允许新建队列的普通用户，就能让所有其他普通用户无法再创建队列，连自己也被挡在外面。

Linux 对修改元数据有单独的授权规则。它把部分管理特权拆成可以分别授予进程的[能力](https://man7.org/linux/man-pages/man7/capabilities.7.html)。在这里，调用者要[改权限位](https://man7.org/linux/man-pages/man2/chmod.2.html)，通常需要是属主或具备适用的 `CAP_FOWNER` 能力。用 `chown()` [把属主换成另一个用户](https://man7.org/linux/man-pages/man2/chown.2.html)，则需要 `CAP_CHOWN`。能给自己的文件改权限，并不意味着能把它交给任意一个用户。

只改变调用者的身份，就能看出原来的问题。下面根据修改前的源码推演，假定挂载可写、路径能正常到达，每次都从 `01777` 开始，请求把目录改成 `0700`。

| 谁发起请求       | 预期结果 | 修复前的结果 |
| ---------------- | -------- | ------------ |
| 普通用户，非属主 | `EPERM`  | `EPERM`      |
| 目录属主         | 成功     | `EPERM`      |

只测第一行，原来的实现似乎是对的。第二行才暴露出它对任何调用者都给出了相同答案。

## 一次 chmod 在 gVisor 里经过哪些步骤

程序要改变内核管理的对象，就通过系统调用向内核提出请求。应用常用的是 C 库提供的接口，例如 `chmod()`。如果操作失败，程序可以通过错误码了解系统拒绝了什么。前面看到的 `EPERM` 就是其中之一。

在普通 Linux 容器里，处理这类请求的是宿主机的 Linux 内核。[gVisor](https://gvisor.dev/docs/) 提供了一个名为 `runsc` 的容器运行时，负责创建和运行沙箱。沙箱里还有一个运行在用户空间的内核，叫 [Sentry](https://gvisor.dev/docs/architecture_guide/intro/)。它实现应用需要的 Linux 接口。这一次，应用访问的消息队列文件系统由 Sentry 自己实现，修改属性的请求可以在沙箱内就得到答复。

### 从调用者的请求走到旧实现

文件系统有很多种，应用可以用同一套 `open()`、`stat()` 和 `chmod()` 接口操作它们。这里的 `stat()` 用来查询属性。把共通操作整理成统一接口，再交给具体文件系统处理的这一层叫**虚拟文件系统（VFS）**。

在 Sentry 的源码里还会遇到两个名字。`kernfs` 是实现多种内核虚拟文件系统时复用的目录、属性等公共代码。`mqfs` 借助它实现应用看到的 `mqueue`。下面只画出这次修改权限要经过的主要步骤。

```mermaid
flowchart TD
    call["应用请求 chmod"] --> mode["Sentry 记录要改的权限位"]
    mode --> vfs["VFS 找到目标挂载"]
    vfs --> dir["kernfs 定位根目录"]
    dir --> inode["根目录处理 SetStat"]
    inode --> err["旧实现返回 EPERM"]
```

[`chmod` 的系统调用入口](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/syscalls/linux/sys_file.go#L1447-L1474)把“这次只改权限位”写进请求。随后 [VFS 将请求交给目标文件系统](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/vfs/vfs.go#L729-L748)。查找结束时，`SetStat` 负责把请求中的属性写回目标 inode。

问题出在图的最后一步。旧版 `mqfs` 为[根目录单独实现了 `SetStat`](https://github.com/akernel-dev/gvisor/blob/4baef31adb26c12773a261a926fac82089967316/pkg/sentry/fsimpl/mqfs/root.go#L77-L80)，方法体只有一条 `return linuxerr.EPERM`。它甚至没有用到调用者的身份，也没有检查这次想改哪个字段。`chmod()` 和 `chown()` 传进来的属性不同，到了这里却都会失败。

### 删除一个方法，权限检查为什么还在

根目录早就[包含了 `kernfs.InodeAttrs`](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/fsimpl/mqfs/root.go#L28-L51)，这是用来管理 inode 属性的通用组件。gVisor 的这部分代码用 Go 编写。利用 [Go 的类型嵌入](https://go.dev/doc/effective_go#embedding)，根目录可以直接使用这个组件提供的方法。原来根目录自己声明了同名方法，调用就会落到那条无条件拒绝上。

#25 删除根目录自己的 `SetStat`，让调用落到[通用属性更新方法](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/fsimpl/kernfs/inode_impl_util.go#L298-L328)。它先检查哪些属性允许更新，再让 VFS 的 [`CheckSetStat`](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/vfs/permissions.go#L227-L256) 按具体操作核对属主、身份和能力。检查通过后才写入新值。这样，权限位、属主和时间戳等属性就能复用各自原有的规则。

回到上面的对照表，第一行仍然得到 `EPERM`，第二行终于可以成功。这里还有个没展开的前提，即挂载必须可写。有两个路径都指向这个目录时，这个前提可能只在其中一条路径上成立。

## 两个挂载指向同一个目录，其中一个只读

继续用同一组消息队列。这次让管理员在同一个 IPC 命名空间里把 `mqueue` 挂载两次。把 `/dev/mqueue` 记作 A，把 `/mnt/mq` 记作 B。于是 `/dev/mqueue/jobs` 和 `/mnt/mq/jobs` 都能用来查看原来那条队列。

如果每次挂载都新建一份根目录，通过 A 收紧权限后，再走 B 就可能看到旧权限。实际上，[`mqfs` 在同一个 IPC 命名空间里复用文件系统和根目录](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/fsimpl/mqfs/mqfs.go#L48-L69)。A、B 共享同一个根目录 inode，改属主和权限位时，双方都能看到新值。

但 Linux 还允许[单独把某个挂载改为只读](https://man7.org/linux/man-pages/man2/mount.2.html)。只读状态记在各自的挂载上。于是 A 和 B 可以指向同一份属性，一边能改，另一边只能查。

### 两种“只读”分别约束什么

管理员在 B 仍可写时，用 `open("/mnt/mq", O_RDONLY | O_DIRECTORY)` 打开根目录，得到文件描述符 `fdB`。这里的 `O_DIRECTORY` 要求目标是目录。`O_RDONLY` 指定只读打开。管理员还能用 `fchmod(fdB, 0700)` 改权限吗？

可以。`O_RDONLY` 限制通过描述符读写内容的方式。`fchmod()` 修改的是目录元数据，系统会另外检查调用者是否有权修改属性。只要挂载可写、调用者有权，就能用这个目录描述符改权限。

接下来只把挂载 B 切成只读，保持管理员身份和 `fdB` 不变，再做一次修改。

```mermaid
sequenceDiagram
    participant p as 管理进程
    participant s as Sentry
    Note over p,s: A 和 B 共享根目录
    p->>s: 用 fdB 设 0700
    s-->>p: 成功
    Note over p,s: 仅将 B 设为只读
    p->>s: 用 fdB 设 0755
    s-->>p: 返回 EROFS
    p->>s: 经 A 设为 01777
    s-->>p: 成功
    p->>s: 经 B 查询
    s-->>p: 01777
```

这组操作来自 [#25 的双挂载测试](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/test/syscalls/linux/mq.cc#L332-L375)。图中有三处值得分别核对。

1. **属性确实共享。** A、B 都可写时，经 A 改属主，B 能看到。再用 `fchown()` 通过 `fdB` 改回属主，并用 `fchmod()` 把权限改成 `0700`，从 A 也能读到这些变化。
2. **旧描述符没有保留写入资格。** B 改为只读后，通过路径 B 执行 `chmod()`，或用旧的 `fdB` 执行 `fchmod()`，都返回 `EROFS`，表示这次修改遇到了只读文件系统。两种方式改属主也一样。此时从 A 读到的权限仍是 `0700`。
3. **只读挂载能看到别处发生的变化。** 通过 A 把权限改回 `01777` 后，从 B 也能看到新值。B 限制的是经由它发起的写入，查询时依然读取共享的 inode。

`fdB` 为什么一直受 B 约束？Sentry 在[打开这个根目录时](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/fsimpl/mqfs/root.go#L55-L62)就把本次访问经过的挂载交给了目录描述符。它保留了“经 B 打开”这件事。以后每次改属性，都要检查 B **现在是否可写**。

### 为什么还要登记一次写操作

只在 inode 上检查，系统无法分辨请求来自 A 还是 B。只在解析路径时检查，又会漏掉已经拿到 `fdB` 的调用者。#25 让[路径操作](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/fsimpl/kernfs/filesystem.go#L960-L985)从解析结果取挂载，让[目录描述符操作](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/fsimpl/kernfs/fd_impl_util.go#L275-L278)从打开记录取挂载，最后都调用 `kernfs` 的 `Dentry.setStat`。

这里还有一个时间差。假设系统只在开始时查看一次只读标志。进程甲看见 B 可写，正准备修改权限。进程乙抢先把 B 改成只读，得到成功答复。随后甲才把新权限写进去。这样，乙明明已经收到“改为只读成功”，仍然有一次经 B 发起的修改落在了它之后。

Sentry 给每个挂载记录正在进行的写操作。申请一次[写引用](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/vfs/mount.go#L1521-L1556)，就是在更新开始前登记，结束后撤销登记。

- 乙先把 B 设为只读，甲的 `CheckBeginWrite()` 就返回 `EROFS`，不会进入 inode 更新。
- 甲先登记成功，乙这时尝试切成只读会得到 `EBUSY`，表示还有操作在进行。甲执行 `EndWrite()` 后，这个阻碍才消失。

还有一条容易漏测的路径。甲登记成功，随后才发现自己无权改属主。即便更新失败，也得撤销登记。代码用 Go 的 `defer` 安排函数返回时执行 `EndWrite()`。[回归测试](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/fsimpl/kernfs/kernfs_test.go#L397-L424)专门让一次属性更新返回 `EPERM`，再把挂载改成只读。如果忘了撤销登记，第二步就会暴露问题。

## 目录改成 0700，为什么还能打开队列

到这里，管理员已经能改目录权限了。接下来的问题是，新的权限会影响哪些程序？

让挂载 A 保持可写，根目录恢复到 `01777`。队列 `/jobs` 实际权限为 `0644`，属主仍是管理员。UID 为 `1000` 的工作进程先打开目录 A，拿到 `dirfd`。现在管理员把根目录改为 `0700`。下面三次请求都由这个工作进程发起，每次都尝试重新打开或创建对象。

### 沿着目录查找 jobs

`openat(dirfd, "jobs", O_RDONLY)` 需要从目录 A 走到子项。根据[普通路径解析规则](https://man7.org/linux/man-pages/man7/path_resolution.7.html)，最后一步要检查 A 的搜索权限。`0700` 给其他人的权限是 `0`，没有 `x`。于是查找返回 `EACCES`，表示缺少这次访问所需的权限。队列本身的 `0644` 还没有机会起作用。

### 按队列名打开 /jobs

`mq_open("/jobs", O_RDONLY)` 在当前 IPC 命名空间里按队列名查找。它无需先拼出 `/dev/mqueue/jobs`，也不接收 `dirfd`。这个调用在不同版本的 Linux 上会给出不同结果。

- [Linux 6.15 的 `do_mq_open`](https://github.com/torvalds/linux/blob/v6.15/ipc/mqueue.c#L896-L924) 用 `lookup_one_len` 查名。这一步还会[检查父目录搜索权限](https://github.com/torvalds/linux/blob/v6.15/fs/namei.c#L2872-L2955)。工作进程缺少 `x`，得到 `EACCES`。
- [Linux 6.16](https://github.com/torvalds/linux/blob/v6.16/ipc/mqueue.c#L867-L924) 随[名称查找接口的调整](https://github.com/torvalds/linux/commit/fa6fe07d1536361a227d655e69ca270faf28fdbe)改用 `lookup_noperm`。查名时跳过父目录权限检查。找到已有队列后，`prepare_open` 仍会根据请求的访问方式检查队列自身的权限。工作进程请求只读，`0644` 允许它读，所以成功。

把这次请求换成 `mq_open("/jobs", O_WRONLY)`，即以只写方式打开。即使按 6.16 的规则，工作进程也会收到 `EACCES`。队列给其他人的 `4` 只有读权限。这正好能验证 `lookup_noperm` 省去的是哪一次检查。

### 创建尚不存在的 /next

程序创建队列时也调用 `mq_open()`。例如，下面这次调用要求新建一条只有创建者可以读写的队列。这里只展示一次 [C 接口调用](https://man7.org/linux/man-pages/man3/mq_open.3.html)的参数，假定 `/next` 不存在、资源充足。

```c
mq_open("/next",
        O_RDONLY | O_CREAT | O_EXCL,
        0600, NULL);
```

- `O_RDONLY` 说明这次拿到的描述符用于读。`O_CREAT` 表示如果没有这个名字，就尝试创建。与 `O_EXCL` 一起使用时，名字必须是新的。
- `0600` 是希望赋给**新队列**的权限。Linux 创建对象时还会用进程的[创建掩码 `umask`](https://man7.org/linux/man-pages/man2/umask.2.html)去掉指定的权限位。最后的 `NULL` 让系统使用默认的队列容量、消息大小等设置。

这里有两个看似矛盾的要求。工作进程只想以只读方式打开队列，却还得有写权限。原因就在于 `0600` 约束的是新队列建好后的访问，而眼下要向已有目录写入一个新名字。Linux 的[创建逻辑](https://github.com/torvalds/linux/blob/v6.16/fs/namei.c#L3421-L3436)调用 [`may_create`](https://github.com/torvalds/linux/blob/v6.16/fs/namei.c#L3228-L3240)，要求当前根目录同时允许写和搜索。工作进程在 `0700` 下两项都没有，所以创建失败，得到 `EACCES`。

### 同一个 mq_open，该把检查放在哪里

在 Sentry 中，队列名和队列对象的对应关系保存在一张注册表里。[`mq_open` 从当前 IPC 命名空间取得注册表](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/syscalls/linux/sys_mq.go#L53-L60)，再调用 [`FindOrCreate`](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/kernel/mq/mq.go#L161-L190)。这段代码先看名字是否存在，随后才知道需要打开已有队列，还是插入新名字。

原来的 [`Get` 已经检查队列的读写权限，`New` 却直接插入新名字](https://github.com/akernel-dev/gvisor/blob/4baef31adb26c12773a261a926fac82089967316/pkg/sentry/fsimpl/mqfs/registry.go#L85-L114)。默认的 `01777` 使这个遗漏很难被观察到。一旦管理员能把目录改成 `0700`，这个差别就很重要。即使目录已经收紧，旧的创建逻辑仍然可能放行。

#25 保留已有队列的访问检查，在 [`New` 插入新名字之前](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/pkg/sentry/fsimpl/mqfs/registry.go#L86-L121)加上 `MayWrite | MayExec`，要求同时具有写和搜索权限。如果把它提前到 `FindOrCreate` 的开头，连只想读已有 `/jobs` 的工作进程也会被拒绝。

可以试着预测一个稍有变化的调用。工作进程使用 `O_RDONLY | O_CREAT`，没有指定 `O_EXCL`。在 Linux 6.16 和修复后的 `runsc` 中，名字是已有的 `/jobs` 时，它会成功打开。只把名字换成还不存在的 `/next`，它就会在创建时失败。**`O_CREAT` 允许创建，但只有找不到名字时才需要创建。**

## 用四组权限找出漏掉的检查

假如需要验证这次修复，最容易想到两个极端。目录为 `0700`，工作进程无法创建队列。目录为 `01777`，它能创建。可即使代码只检查写权限，完全漏掉搜索权限，这两项测试照样能通过。

要分清哪一项在起作用，可以每次只给其中一项。继续用 UID 为 `1000` 的工作进程，保持已有队列 `/jobs` 的权限为 `0644`，对它只请求读权限。每轮开始时 `/next` 都不存在，并用刚才的 `O_CREAT | O_EXCL` 组合尝试新建。只改变根目录的权限。

下表按这些条件推演。中间一列比较三种情况，即普通路径、Linux 6.15 的 `mq_open()` 和 Linux 6.16 的 `mq_open()`。其中“仅 6.16”表示只有第三种能成功，修复后的 `runsc` 与它一致。被拒绝的操作都返回 `EACCES`。

| 根目录权限 | 哪些能打开 `/jobs` | 新建 `/next` |
| ---------- | ------------------ | ------------ |
| `0700`     | 仅 6.16            | 拒绝         |
| `0711`     | 三种都能           | 拒绝         |
| `0722`     | 仅 6.16            | 拒绝         |
| `01777`    | 三种都能           | 成功         |

先看 `0711`。最后一位 `1` 给工作进程搜索权限。它知道名字就可以查找，但缺少写权限，无法新建队列。这一行能找出只查搜索权限的错误。再看 `0722`。最后一位 `2` 给了写权限，少了搜索权限，依然不能新建。这一行能找出只查写权限的错误。

[#25 的权限测试](https://github.com/akernel-dev/gvisor/blob/4acefcf5fe5448452481ff8be88eb0752383c45b/test/syscalls/linux/mq.cc#L378-L434)逐行检查了打开已有队列和创建新队列的结果。它还确认，在全部四组权限下，普通用户对目录执行 `fchmod()` 都得到 `EPERM`。对于普通路径，测试断言了缺少搜索权限时会失败。表里 `0711` 和 `01777` 下普通路径能成功，是根据路径规则推导的。

测试在原生 Linux 上会按内核版本调整预期。对 `runsc`，无论宿主机内核版本如何，测试都按 Linux 6.16 的规则检查。这里比较的是处理该调用的内核实现，宿主机版本号无法代替沙箱实际提供的行为。

最后换个条件试试。保持目录权限 `01777`，只把队列 `/jobs` 从 `0644` 改为 `0600`。工作进程还有哪些操作会成功？它仍能按名字找到 `jobs`，也能新建 `/next`，但不能以只读方式打开 `/jobs`。目录允许搜索和新增，队列自身却只允许属主读写。

## 在自己的环境里怎样核对

先在出现问题的容器里查看状态。下面的命令只查询信息，不会取走消息、修改权限或重新挂载文件系统。

```sh
id
findmnt -T /dev/mqueue \
  -o TARGET,FSTYPE,VFS-OPTIONS
stat -c '%A %a %u:%g %n' /dev/mqueue
```

先看 [`id` 输出的用户和组编号](https://man7.org/linux/man-pages/man1/id.1.html)，再和目录的属主、属组对照。这里有一个限制，`id` 显示的是运行这条命令的身份。若排查用的终端以管理员身份启动，工作进程却以普通用户运行，就不能用终端里的结果代替工作进程的身份。有权限查看时，可以从[出错进程的 `/proc/<pid>/status`](https://man7.org/linux/man-pages/man5/proc_pid_status.5.html) 核对它的用户、组和能力信息，其中 `<pid>` 是进程编号。

[`findmnt -T`](https://man7.org/linux/man-pages/man8/findmnt.8.html) 会找出包含这个路径的挂载。先看 `TARGET` 和 `FSTYPE`，确认命中的挂载点和文件系统类型。若只看到上层的根文件系统，不能单凭目录名就认定已经挂载了 `mqueue`。再看 `VFS-OPTIONS`，`rw` 表示这个挂载允许写，`ro` 表示只读。即使是 `rw`，后续仍要检查操作对象和调用者。

[GNU `stat`](https://man7.org/linux/man-pages/man1/stat.1.html) 这一行正好能读出文章开头的四项信息。`%A` 显示字母形式的权限，`%a` 显示八进制权限，`%u:%g` 显示属主和属组编号，`%n` 显示名字。如果实际已有名为 `/jobs` 的队列，可以再查一次 `/dev/mqueue/jobs`，对比这两行的属主与权限。

如果环境里恰好有 A、B 两个挂载，可以把第二个路径换成实际位置，再核对一次。

```sh
stat -c '%d %i %n' \
  /dev/mqueue /mnt/mq
findmnt -T /mnt/mq \
  -o TARGET,FSTYPE,VFS-OPTIONS
```

`%d` 是文件所在设备的编号，`%i` 是 inode 编号。[inode 编号的唯一性有文件系统范围](https://man7.org/linux/man-pages/man7/inode.7.html)，所以两项要一起对照。在本文的双挂载例子中，两行的前两项相同，就能解释为什么一边改权限、另一边立即可见。两个 `findmnt` 结果仍可以一个是 `rw`，另一个是 `ro`。

有些精简容器没有这些工具。这时可以查看 [`/proc/self/mountinfo`](https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html) 里的挂载点、挂载选项和文件系统类型。`self` 指读取它的进程，只有在它和出错进程看到同一套挂载时，这份信息才适合用来对照。若失败的是 `fchmod()`，还要弄清那个描述符从哪个挂载打开，事后只查一个同名路径未必能还原当时的访问。

## 回到最初的 EPERM

再遇到权限错误，可以从失败的调用开始缩小范围。下面几行只覆盖本文讨论的条件，错误码本身不能唯一确定根因。

| 失败的操作           | 错误码   | 先检查什么                 |
| -------------------- | -------- | -------------------------- |
| 改权限或属主         | `EPERM`  | 谁在改，是否有权改这项属性 |
| 经路径或 FD 修改属性 | `EROFS`  | 实际经过的挂载现在是否只读 |
| 沿路径打开子项       | `EACCES` | 能否搜索父目录、访问目标   |
| 打开或新建队列       | `EACCES` | 名字是否存在，进入哪个分支 |

去重任务遇到的是第一行。验证程序在准备环境时就需要改挂载根目录的属性。即使 Spark 从未收发过一条消息，旧版 `mqfs` 的无条件拒绝也足以让整个验证停下来。镜像格式没有参与这项权限判断。

这也是为什么一次 `EPERM` 会牵涉三处改动。首先，根目录复用常规的属性检查，让属主可以修改权限。接着，`kernfs` 必须按照本次访问经过的挂载保护只读状态，旧描述符也不能例外。最后，目录权限能变了，创建队列就必须遵守新的权限。把这项检查放在创建分支，才能保留 Linux 6.16 打开已有队列的行为。

这项修复于 2026 年 12 月 17 日[合入 `akernel-dev/gvisor` 的 `develop` 分支](https://github.com/akernel-dev/gvisor/commit/4acefcf5fe5448452481ff8be88eb0752383c45b)。排查具体部署时，还要确认 `runsc` 的构建版本包含这项修改。[#25 的验证记录](https://github.com/akernel-dev/gvisor/pull/25)区分了两轮结果。

- 早期提交 `8a8f15e5f92d` 跑过完整的去重任务。OCI 和 RAFS v6 两种镜像各自通过了与原生 Docker 相同的 13 项验证断言。
- 合并前最后一个提交 `ed1779a7875a` 在 amd64 上用原生 Linux 6.8、Linux 7.0 虚拟机，以及 `runsc` 的 systrap、ptrace、KVM 三种运行方式分别跑过全部 21 个消息队列测试。五种环境均通过。这个版本没有重跑完整的去重任务。
