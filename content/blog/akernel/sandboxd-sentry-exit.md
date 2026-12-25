---
title: sandboxd 如何判断 sentry 已退出？从 pidfd 到子进程回收
description: gVisor 控制连接断开后，sandboxd 如何用 pidfd 和 pidfs 识别僵尸进程与 PID 复用？结合四个实验，比较独立 Observer、共享 Observer 和 Subreaper 在重启恢复与子进程回收上的取舍。
kind: article
lang: zh-CN
publishedAt: '2026-12-25'
topics:
  - agent-infrastructure
  - linux-systems
projects:
  akernel:
    workType: architecture
    repositories: [sandboxd, gvisor]
    components: [lifecycle, runtime]
sources:
  - label: 'sandboxd PR #159 · 控制连接断开后的 sentry 退出判定'
    url: https://github.com/inclusionAI/sandboxd/pull/159
    revision: f69b41a9612aa6c67617639f614a0ea1435e2936
  - label: 'sandboxd PR #133 · 退出原因持久化与 Restore Observer'
    url: https://github.com/inclusionAI/sandboxd/pull/133
    revision: 49ae8096115aaec31d967372b24486e887c38b23
  - label: gVisor · runsc 的进程身份记录
    url: https://github.com/akernel-dev/gvisor/blob/a850a1b65ee4f2f83139e320ef2c5bde252daa46/runsc/specutils/specutils.go#L671-L697
    revision: a850a1b65ee4f2f83139e320ef2c5bde252daa46
---

## 第 1 章 控制连接断开后的 sentry 退出判定

[PR #159](https://github.com/inclusionAI/sandboxd/pull/159) 解决了一个问题：**当 sandboxd 与 gVisor 的控制连接断开后，如何可靠地判断沙箱是否已经退出？**

我们从正常工作流程开始，逐步深入到 Linux 内核的进程检测机制。

### 1.1 先理解整体架构

这里有三个关键角色。

- **sandboxd** 负责管理沙箱生命周期。
- **sentry** 是运行在宿主机上的 gVisor 用户态内核进程。
- **init** 是沙箱内部的工作负载主进程。

正常情况下，sandboxd 通过 Unix Socket 向 sentry 发起 Wait RPC，等待 init 退出并获得退出码。

问题在于，如果 sentry 自己突然退出了，谁来告诉 sandboxd？

### 1.2 这个 PR 改变了什么

先忽略 Restore 和 OOM，看看最核心的变化。

```mermaid
flowchart TD
    A["Wait 连接断开"] --> B["重连 sentry，重新请求退出状态"]
    B -->|"收到有效回复"| C["EXITED · 使用工作负载退出码"]
    B -->|"连接或 RPC 失败"| D{"新增检查<br/>能确认原 sentry 已退出吗？"}
    D -->|"能"| E["RUNTIME_STOPPED · 255"]
    D -->|"不能"| F["本轮 Unavailable"]
    F -->|"后台退避重试"| B

    style D fill:#fff3cd,stroke:#d97706,color:#854d0e
    style E fill:#dcfce7,stroke:#16a34a,color:#166534
```

以前重连失败就只能继续重试。现在多了一条路径，可以向宿主机 Linux 内核确认 sentry 的生存状态。

### 1.3 分六步深入理解实现

| 步骤 | sandboxd 如何处理 |
| --- | --- |
| 1. 正常退出 | 启动或恢复时，sandboxd 向 sentry 提交 `Wait`，获取工作负载的退出状态。 |
| 2. 控制连接断开 | sentry 退出后，套接字文件可能仍在。旧逻辑会反复重连，却拿不到退出码。 |
| 3. 重连并核实状态 | `Client.Wait` 先尝试重新获取工作负载的状态。连接或 RPC 失败后，再用同一份 runsc 状态文件中的进程信息检查 sentry。 |
| 4. 检查原 sentry | PID 已不存在、已被非主线程复用、pidfs 身份不匹配或 pidfd 可读，都能确认原 sentry 已退出。 |
| 5. 选择退出码 | 未收到工作负载的有效回复时，优先采用完整的恢复记录。记录尚未写完时继续重试。只有记录不存在且能确认 sentry 已退出时，才使用兜底码 `255`。 |
| 6. 持久化并通知调用方 | Manager 优先采用本次沙箱的有效 OOM 证据。保存退出状态后，`Wait` 和 `List` 可以读到同一结果。写入失败时，Manager 保留首次观察到的结果和时间，重试写入。 |

### 1.4 最值得理解的设计

假设两次重连都收到了完全相同的 `connection refused`。

第一次，sentry 仍然活着，sandboxd 必须继续等待，否则可能误判一个正在运行的沙箱。

第二次，sentry 已经成为僵尸进程。虽然 PID 仍然存在，但 `pidfd` 已经可读，sandboxd 可以确认运行时停止。在没有恢复记录和 OOM 证据的情况下，返回 `RUNTIME_STOPPED` 和兜底码 `255`。

**这个 PR 的核心价值是将控制连接的可用性与运行时进程的生存状态分开判断。** 同时复用了已有的退出监控和持久化机制，没有引入新的常驻 watcher，也没有修改 API。

## 第 2 章 pidfd 原理、僵尸进程检测与 PID 复用识别

理解这个 PR，最关键的是理解 **PID、pidfd 和 pidIdentity 三者分别解决什么问题**。

假设 sandboxd 启动了一个 gVisor 沙箱，其 sentry 在宿主机上的 PID 是 `4200`。现在控制连接断开了，sandboxd 需要回答三个问题。

1. PID 4200 还存在吗？
2. 如果存在，它还是原来的 sentry 吗？
3. 如果还是原来的 sentry，它是否已经退出、只是尚未被回收？

这三个问题分别涉及进程存在性、PID 复用和僵尸进程。

下面结合 Linux 内核实现以及 [PR #159 合并后的代码](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/sentry_exit.go) 展开。

---

### 2.1 传统 PID 为什么不够用？

#### 2.1.1 PID 本质上是一个可以复用的数字

假设系统中运行着如下进程。

```mermaid
flowchart LR
    subgraph Userspace["用户空间"]
        D["sandboxd"]
        S["sentry A"]
        B["其他进程 B"]
    end

    subgraph Kernel["Linux 内核"]
        P1["PID 4200"]
        P2["PID 4201"]
        T1["task_struct A"]
        T2["task_struct B"]
    end

    D -->|"查询 PID 4200"| P1
    P1 --> T1
    P2 --> T2
    T1 --> S
    T2 --> B
```

传统的进程存活检测可能使用：

```go
err := unix.Kill(pid, 0)
```

或者检查：

```bash
test -d /proc/4200
```

这两种方式都存在局限性。

| 场景               | PID 是否存在 | 原 sentry 是否仍在运行 |
| ------------------ | ------------ | ---------------------- |
| 正常运行           | 是           | 是                     |
| 僵尸进程           | 是           | 否                     |
| 已退出并回收       | 否           | 否                     |
| PID 被其他进程复用 | 是           | 否                     |

后三种情况都需要正确处理。

#### 2.1.2 PID 复用带来的问题

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant K as Linux 内核
    participant A as sentry A
    participant B as 新进程 B

    K->>A: 分配 PID 4200
    D->>D: 记录 PID 4200

    A->>K: 退出
    K->>K: 回收 A，释放 PID 4200

    Note over K,B: 一段时间后发生 PID 复用

    K->>B: 分配 PID 4200

    D->>K: 检查 PID 4200
    K-->>D: 进程存在

    Note over D: 可能误认为 sentry A 仍然存活
```

即使每次查询 PID 都能得到正确的内核结果，应用层依然可能将两个不同的进程混为一谈。

这就是 pidfd 要解决的核心问题之一。

---

### 2.2 pidfd 的工作原理

#### 2.2.1 什么是 pidfd？

pidfd 是 **Process ID File Descriptor**，即进程文件描述符。

Linux 5.3 引入了 `pidfd_open()` 系统调用，可以通过一个已有的 PID 获取对应的文件描述符。

```go
fd, err := unix.PidfdOpen(4200, 0)
if err != nil {
    return err
}
defer unix.Close(fd)
```

假设这里返回 `fd = 7`。

此时有两个数字：

- `4200` 是目标进程的 PID。
- `7` 是 sandboxd 自己持有的文件描述符。

这个文件描述符稳定地引用打开时对应的进程身份。

参考 [Linux pidfd_open(2)](https://man7.org/linux/man-pages/man2/pidfd_open.2.html)。

#### 2.2.2 Linux 内核内部如何实现？

Linux 内核中有三个需要区分的数据结构。

| 数据结构      | 作用                         |
| ------------- | ---------------------------- |
| `pid_t`       | 用户空间看到的数字 PID       |
| `struct pid`  | 内核维护的进程标识对象       |
| `task_struct` | 内核维护的具体任务或线程对象 |

pidfd 的关键是持有对 `struct pid` 的引用。

```mermaid
flowchart TB
    subgraph User["用户空间 · sandboxd"]
        D["pidfd_open(4200, 0)"]
        FD["文件描述符 fd = 7"]
    end

    subgraph Kernel["Linux 内核"]
        NS["PID Namespace"]
        MAP["数字 PID 4200"]
        FILE["struct file"]
        PID["struct pid A"]
        TASK["task_struct<br/>sentry A"]
        QUEUE["wait_pidfd<br/>退出等待队列"]
    end

    D --> NS
    NS --> MAP
    MAP -->|"查找"| PID

    FD --> FILE
    FILE -->|"持有稳定引用"| PID

    PID --> TASK
    PID --> QUEUE

    style PID fill:#dbeafe,stroke:#2563eb,color:#172554
    style FD fill:#dcfce7,stroke:#16a34a,color:#14532d
```

以 Linux 6.16 为例，`pidfd_open()` 内部的大致流程是：

1. 通过 `find_get_pid()` 找到对应的 `struct pid`。
2. 检查目标进程及调用参数。
3. 创建关联该 `struct pid` 的文件对象。
4. 通过 `fd_install()` 将文件描述符安装到调用者的文件描述符表。
5. 将 fd 返回给用户空间。

内核源码见 [kernel/pid.c](https://github.com/torvalds/linux/blob/v6.16/kernel/pid.c#L618-L663) 和 [include/linux/pid.h](https://github.com/torvalds/linux/blob/v6.16/include/linux/pid.h#L9-L36)。

#### 2.2.3 为什么 pidfd 能避免 PID 复用问题？

当 PID 被重新分配时，Linux 会创建一个新的 `struct pid` 对象。

旧 pidfd 仍然引用旧对象。

```mermaid
flowchart TB
    subgraph Before["阶段一 · sentry A 正常运行"]
        FD1["pidfd = 7"]
        N1["PID 4200"]
        P1["struct pid A"]
        A["sentry A"]

        FD1 --> P1
        N1 --> P1
        P1 --> A
    end

    subgraph After["阶段二 · A 已回收，PID 被 B 复用"]
        FD2["原 pidfd = 7"]
        N2["PID 4200"]
        P2["旧 struct pid A"]
        P3["新 struct pid B"]
        DEAD["A 已退出"]
        B["进程 B 正常运行"]

        FD2 --> P2
        P2 --> DEAD
        N2 --> P3
        P3 --> B
    end

    Before --> After

    style P2 fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style P3 fill:#dcfce7,stroke:#16a34a,color:#14532d
```

这里有一个非常重要的性质。

**持有 pidfd 不会阻止目标进程退出、被回收，也不会阻止数字 PID 被复用。它保证的是已有引用不会自动指向新进程。**

因此，即使 PID 4200 已经分配给了进程 B，通过原来的 fd 7 检查，得到的依然是 A 的退出状态。

---

### 2.3 pidfd 如何感知进程退出？

作为一种文件描述符，pidfd 可以接入 Linux 已有的事件通知机制。

- `poll`
- `select`
- `epoll`

其中，这个 PR 使用的是 `poll`。

#### 2.3.1 内核的退出通知机制

`struct pid` 内部维护着一个等待队列。

简化表示如下。

```c
struct pid {
    refcount_t count;

    // 其他字段省略
    wait_queue_head_t wait_pidfd;
};
```

当进程退出时，内核会通知正在等待它的观察者。

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant P as pidfd_poll
    participant Q as wait_pidfd
    participant S as sentry
    participant K as Linux 退出路径

    D->>P: poll(pidfd)
    P->>Q: 注册等待
    P->>P: 检查进程退出状态

    Note over D,Q: 假设使用阻塞等待

    S->>K: 最后一个线程退出
    K->>Q: do_notify_pidfd
    Q-->>P: 唤醒等待者
    P->>P: 再次检查退出状态
    P-->>D: POLLIN
```

对应的 Linux 内核代码：

- [pidfd_poll()](https://github.com/torvalds/linux/blob/v6.16/fs/pidfs.c#L212-L233)
- [do_notify_pidfd()](https://github.com/torvalds/linux/blob/v6.16/kernel/signal.c#L2151-L2159)

内核既支持等待未来发生的退出事件，也支持立即检查当前是否已经退出。

后者正是这个 PR 使用的能力。

#### 2.3.2 POLLIN 到底表示什么？

对于常规文件描述符，我们通常认为 `POLLIN` 表示有数据可以读取。

对于进程级 pidfd，`POLLIN` 表示目标进程已经退出。

| 目标进程状态             | pidfd 的事件                         |
| ------------------------ | ------------------------------------ |
| 正常运行                 | 无 `POLLIN`                          |
| 睡眠、阻塞、暂停         | 无 `POLLIN`                          |
| 线程组中仍有线程正在运行 | 无 `POLLIN`                          |
| 已退出，处于僵尸状态     | `POLLIN`                             |
| 已被回收，仍持有旧 pidfd | `POLLIN`，部分内核还会报告 `POLLHUP` |

这里讨论的是 `pidfd_open(pid, 0)` 获得的进程级描述符。

还有一个容易误解的地方。

```go
unix.Read(pidfd, buf)
```

不能通过这种方式直接读取进程退出码。当前 Linux 实现会返回 `EINVAL`。

如果调用方是目标进程的父进程，可以使用 `waitid()` 等机制取得子进程退出状态。普通观察者则可以通过 pidfd 获知目标已经退出。

参考 [pidfd_open(2) 的事件语义](https://man7.org/linux/man-pages/man2/pidfd_open.2.html#NOTES)。

---

### 2.4 这个 PR 如何处理僵尸进程？

#### 2.4.1 僵尸进程是怎么产生的？

进程退出和进程被回收是两个独立阶段。

```mermaid
stateDiagram-v2
    [*] --> Running: 创建进程
    Running --> Zombie: exit 或被终止
    Zombie --> Reaped: 父进程 wait 回收
    Reaped --> [*]

    Running: 正常运行
    Zombie: 僵尸进程
    Reaped: 已回收
```

在常见的父子进程模型下，当一个进程退出时：

- 进程已经结束执行。
- 大部分运行资源已经释放。
- 内核仍然保留 PID、退出状态等信息。
- 等待父进程调用 `wait()` 或 `waitpid()` 收集退出状态。

这个中间阶段就是 Zombie，通常在 `ps` 中显示为 `Z`。

参考 [Linux wait(2)](https://man7.org/linux/man-pages/man2/wait.2.html)。

#### 2.4.2 为什么传统检测会失败？

假设 sentry A 已经退出，但是父进程还没有回收它。

```mermaid
flowchart TB
    D["sandboxd"]
    Z["sentry A<br/>PID 4200 · Zombie"]

    D --> A["检查 /proc/4200"]
    D --> B["kill(4200, 0)"]
    D --> C["pidfd_open + poll"]

    A -->|"目录仍存在"| E["无法确认退出"]
    B -->|"PID 仍存在"| E
    C -->|"POLLIN"| F["确认已经退出"]

    Z -.-> A
    Z -.-> B
    Z -.-> C

    style E fill:#fef3c7,stroke:#d97706,color:#78350f
    style F fill:#dcfce7,stroke:#16a34a,color:#14532d
```

僵尸进程依然占有 PID，因此 `pidfd_open()` 也可能成功。

真正识别僵尸进程的是后续的 `poll()`。

#### 2.4.3 PR 的实际实现

代码位于 [sentry_exit.go:72-83](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/sentry_exit.go#L72-L83)。

```go
fds := []unix.PollFd{{
    Fd:     int32(fd),
    Events: unix.POLLIN,
}}

for {
    _, err := unix.Poll(fds, 0)
    if errors.Is(err, unix.EINTR) {
        continue
    }
    if err != nil {
        return false, err
    }

    return fds[0].Revents&unix.POLLIN != 0, nil
}
```

注意三个设计细节。

##### 2.4.3.1 timeout 为 0

```go
unix.Poll(fds, 0)
```

立即检查当前状态并返回。

所以 PR 没有创建额外的长期等待 goroutine，也没有引入新的常驻进程监控机制。

已有的退出监控负责重试，每次运行时等待失败时，执行一次这样的即时检查。

##### 2.4.3.2 检查 POLLIN 位

```go
fds[0].Revents & unix.POLLIN != 0
```

即使同时返回其他事件位，例如 `POLLHUP`，只要包含 `POLLIN`，仍然能够识别退出。

##### 2.4.3.3 EINTR 重试

如果系统调用受到信号中断，则再次执行检查。其他检查错误保持可重试状态。

#### 2.4.4 我在本机做了一个真实实验

在 Linux `6.8.0-139-generic` 上创建一个真实子进程，让它经历运行、僵尸、回收三个阶段。

同时采用两种观察方式。

- 始终持有启动时打开的 pidfd。
- 模拟 PR，每次检查时重新打开 pidfd。

实际结果如下。

| 进程阶段            | 始终持有的 pidfd | 每次重新打开 pidfd |
| ------------------- | ---------------- | ------------------ |
| 正常运行            | `poll = 0`       | 成功，`poll = 0`   |
| Zombie              | `POLLIN`         | 成功，`POLLIN`     |
| 已回收且 PID 未复用 | `POLLIN`         | `ESRCH`            |

实验中，子进程真实退出码为 17，父进程通过 `waitpid()` 获得了 17。

而 pidfd 的 `poll()` 只能告诉我们它已经退出。

这也解释了 PR 为什么需要使用兜底退出码 255。

将以下代码保存为 `sandboxd-159-pidfd-demo.py`。

<details>
<summary>查看完整 Python 实验源码（116 行）</summary>

```python
#!/usr/bin/env python3
"""Observe our own child on Linux with Python 3.9+. No privileges required.

The first pidfd is kept solely to demonstrate its lifetime. The separate
pidfd_open for each observation is the pattern used by sandboxd PR #159.
The last check uses a live worker thread to simulate an already reused ID.
"""

import errno
import os
import platform
import select
import signal
import subprocess
import threading


def poll_mask(fd):
    poller = select.poll()
    poller.register(fd, select.POLLIN)
    events = poller.poll(0)
    mask = events[0][1] if events else 0
    return "|".join(name for name in ("POLLIN", "POLLHUP", "POLLERR", "POLLNVAL")
                    if mask & getattr(select, name)) or "0"


def check_again(pid):
    try:
        fd = os.pidfd_open(pid, 0)
    except OSError as exc:
        return errno.errorcode[exc.errno]
    try:
        return "opened, poll=" + poll_mask(fd)
    finally:
        os.close(fd)


def inspect_descriptors(child_fd):
    parent_fd = os.pidfd_open(os.getpid(), 0)
    try:
        print("inode    parent=%d, child=%d" %
              (os.fstat(parent_fd).st_ino, os.fstat(child_fd).st_ino))
        try:
            fs = subprocess.check_output(
                ["stat", "-L", "-f", "--format=%t %T",
                 f"/proc/{os.getpid()}/fd/{child_fd}"],
                text=True, stderr=subprocess.DEVNULL
            ).strip()
        except (OSError, subprocess.CalledProcessError):
            fs = "stat -f unavailable"
        print("filesystem", fs)
        try:
            os.read(parent_fd, 1)
        except OSError as exc:
            print("read     pidfd read(1) returned", errno.errorcode[exc.errno])
    finally:
        os.close(parent_fd)


def child_lifetime():
    signal.signal(signal.SIGCHLD, signal.SIG_DFL)
    reader, writer = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(writer)
        os.read(reader, 1)
        os._exit(17)

    os.close(reader)
    first_fd = None
    reaped = False
    try:
        first_fd = os.pidfd_open(pid, 0)
        print(f"PID {pid}, first pidfd {first_fd}")
        inspect_descriptors(first_fd)
        print(f"live     held={poll_mask(first_fd)}, fresh={check_again(pid)}")
        os.close(writer)  # EOF lets the child exit.
        writer = None
        result = os.waitid(os.P_PID, pid, os.WEXITED | os.WNOWAIT)
        assert result.si_pid == pid and result.si_status == 17
        with open(f"/proc/{pid}/status", encoding="utf8") as status:
            state = next(s for s in status if s.startswith("State:")).strip()
        print(f"zombie   held={poll_mask(first_fd)}, fresh={check_again(pid)}, {state}")
        _, status = os.waitpid(pid, 0)
        reaped = True
        print(f"reaped   held={poll_mask(first_fd)}, fresh={check_again(pid)}")
        print(f"parent   exit code from waitpid={os.waitstatus_to_exitcode(status)}")
    finally:
        if writer is not None:
            os.close(writer)
        if not reaped:
            os.waitpid(pid, 0)
        if first_fd is not None:
            os.close(first_fd)


def thread_example():
    stop = threading.Event()
    worker = threading.Thread(target=stop.wait)
    worker.start()
    try:
        tid = worker.native_id
        assert tid and tid != os.getpid()
        print(f"non-leader thread   TGID={os.getpid()}, TID={tid}, fresh={check_again(tid)}")
    finally:
        stop.set()
        worker.join()


if __name__ == "__main__":
    if platform.system() != "Linux" or not hasattr(os, "pidfd_open"):
        raise SystemExit("This demo requires Linux, pidfd_open and Python 3.9 or newer.")
    print(platform.system(), platform.release(), platform.machine())
    child_lifetime()
    thread_example()

```

</details>

```bash
python3 sandboxd-159-pidfd-demo.py
```

---

### 2.5 这个 PR 如何处理 PID 复用？

这是整个实现中最值得深入理解的部分。

#### 2.5.1 一个关键区别：什么时候打开 pidfd？

前面已经说过，pidfd 可以避免 PID 复用带来的问题。

那么，为什么 PR 还需要额外引入 `PidIdentity`？

因为 **pidfd 只能保证打开之后引用的进程身份稳定。**

如果 PID 在打开 pidfd 之前就已经被复用了，打开的可能已经是另一个进程。

##### 2.5.1.1 方案 A：启动时打开并一直持有

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant K as Linux
    participant A as sentry A
    participant B as 新进程 B

    K->>A: 分配 PID 4200
    D->>K: pidfd_open(4200)
    K-->>D: fd 7 引用 A

    A->>K: 退出并被回收
    K->>B: 复用 PID 4200

    D->>K: poll(fd 7)
    K-->>D: POLLIN

    Note over D: 正确识别 A 已经退出
```

这种情况下，旧 pidfd 可以直接识别 A 的退出。

##### 2.5.1.2 方案 B：这个 PR 实际采用的按需打开

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant K as Linux
    participant A as sentry A
    participant B as 新进程 B

    K->>A: 分配 PID 4200
    D->>D: 保存 PID 和进程身份

    A->>K: 退出并被回收
    K->>B: 复用 PID 4200

    Note over D: 控制连接失败，开始检查

    D->>K: pidfd_open(4200)
    K-->>D: fd 9 引用 B

    D->>K: poll(fd 9)
    K-->>D: 无退出事件

    Note over D: 还需要核对进程身份
```

如果仅仅依赖 `pidfd_open + poll`，此时就会遇到另一个问题。

新进程 B 还活着，它的 pidfd 自然不会报告退出。

因此，需要额外的进程身份信息来关联启动时的 sentry 和当前 PID 指向的进程。

---

### 2.6 pidIdentity 如何解决这个问题？

#### 2.6.1 Linux 的 pidfs

Linux 6.9 引入了 pidfs，为 pidfd 提供专用的内核文件系统。

在本项目支持的 64 位 Linux 平台上，pidfs 使用与 `struct pid` 关联的 inode 编号表示进程身份。

可以通过以下两个系统调用进行检查。

```go
unix.Fstatfs(fd, &fs)
unix.Fstat(fd, &st)
```

分别得到：

- `fs.Type`，文件系统类型。
- `st.Ino`，inode 编号。

pidfs 的 magic number 为：

```go
const pidfsMagic = 0x50494446
```

参考 [Linux 6.9 pidfs 实现](https://github.com/torvalds/linux/blob/v6.9/fs/pidfs.c#L152-L159) 和 [Linux 6.16 pidfs 的 inode 分配](https://github.com/torvalds/linux/blob/v6.16/fs/pidfs.c#L88-L123)。

#### 2.6.2 runsc 启动时已经记录进程身份

这个能力原本就存在于 gVisor 中。

PR 合并版本固定的 gVisor `akernel.11` 在创建 sentry 时，会执行以下逻辑。

```go
s.Pid.Store(cmd.Process.Pid)

s.PidIdentity, err =
    specutils.ProcessIdentity(cmd.Process.Pid)
```

源码见 [gVisor sandbox.go](https://github.com/akernel-dev/gvisor/blob/a850a1b65ee4f2f83139e320ef2c5bde252daa46/runsc/sandbox/sandbox.go#L1483-L1488)。

```mermaid
flowchart TB
    A["runsc create"] --> B["创建 sentry A"]
    B --> C["获取 PID 4200"]
    C --> D["pidfd_open"]
    D --> E["fstatfs 检查文件系统"]

    E -->|"pidfs"| F["fstat 获取 inode"]
    E -->|"不支持 pidfs"| G["Identity = 0"]

    F --> H["Identity = 81001"]
    H --> J["写入 runsc 状态文件"]
    G --> J

    J --> K["关闭本次 pidfd"]

    style H fill:#dcfce7,stroke:#16a34a,color:#14532d
```

对应 gVisor 的 [ProcessIdentity 实现](https://github.com/akernel-dev/gvisor/blob/a850a1b65ee4f2f83139e320ef2c5bde252daa46/runsc/specutils/specutils.go#L671-L697)。

runsc 保存的状态文件可以简化为：

```json
{
  "id": "sbox-123",
  "status": "running",
  "sandbox": {
    "id": "sbox-123",
    "pid": 4200,
    "pidIdentity": 81001,
    "controlSocketPath": "/run/runsc/control.sock"
  }
}
```

这里的 `81001` 是示例 inode 值。

PR 做的一件重要事情，就是让 sandboxd 也能够解析这个字段。

#### 2.6.3 当 PID 被其他进程复用

假设出现以下情况。

| 属性        | 原 sentry A | 新进程 B |
| ----------- | ----------: | -------: |
| PID         |        4200 |     4200 |
| pidfs inode |       81001 |    92002 |
| 当前状态    |      已退出 | 正常运行 |

此时 sandboxd 重新打开 pidfd。

```mermaid
flowchart TB
    subgraph Saved["启动时保存的信息"]
        F["runsc state"]
        P1["PID = 4200"]
        I1["pidIdentity = 81001"]
        F --> P1
        F --> I1
    end

    subgraph Current["当前 Linux 内核"]
        O["pidfd_open(4200, 0)"]
        B["进程 B"]
        I2["fstat · inode = 92002"]
        O --> B
        B --> I2
    end

    P1 --> O

    I1 --> CMP{"81001 == 92002 ?"}
    I2 --> CMP

    CMP -->|"不相等"| DEAD["确认原 sentry A 已退出"]
    DEAD --> RESULT["RUNTIME_STOPPED"]

    style CMP fill:#fef3c7,stroke:#d97706,color:#78350f
    style DEAD fill:#dcfce7,stroke:#16a34a,color:#14532d
```

实际实现位于 [sentry_exit.go:56-70](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/sentry_exit.go#L56-L70)。

```go
if identity != 0 {
    var fs unix.Statfs_t

    if err := unix.Fstatfs(fd, &fs); err != nil {
        return false, err
    }

    if fs.Type == pidfsMagic {
        var st unix.Stat_t

        if err := unix.Fstat(fd, &st); err != nil {
            return false, err
        }

        if st.Ino != identity {
            return true, nil
        }
    }
}
```

注意，身份不匹配时，代码直接返回 `true`。

因为此时已经能够确认原来的 sentry 不存在了，无需等待当前进程 B 退出。

---

### 2.7 如果 Linux 内核不支持 pidfs 呢？

这是这个 PR 的一个重要能力边界。

在较早的 Linux 内核上，pidfd 使用的是匿名 inode，无法通过 inode 区分不同的进程。

我在当前 Linux 6.8 主机上，分别为父进程和子进程打开了 pidfd，得到了以下实际结果。

| 属性     |        父进程 |        子进程 |
| -------- | ------------: | ------------: |
| PID      |          不同 |          不同 |
| 文件系统 | anon-inode FS | anon-inode FS |
| inode    |            69 |            69 |

两个完全不同的进程，inode 居然相同。

因此，PR 必须先执行 `Fstatfs` 判断文件系统类型。

```mermaid
flowchart TB
    A["打开 pidfd 成功"] --> B{"有原始 pidIdentity？"}

    B -->|"否"| P["poll 检查退出事件"]
    B -->|"是"| C{"当前文件系统是 pidfs？"}

    C -->|"否"| P
    C -->|"是"| D{"inode 是否一致？"}

    D -->|"不一致"| E["原 sentry 已退出"]
    D -->|"一致"| P

    P -->|"POLLIN"| E
    P -->|"无退出事件"| U["无法确认退出<br/>继续重试"]

    style E fill:#dcfce7,stroke:#16a34a,color:#14532d
    style U fill:#fef3c7,stroke:#d97706,color:#78350f
```

所以在没有 pidfs 的情况下，PR 仍然能够处理：

- 进程已经被回收。
- 进程处于 Zombie 状态。
- PID 被非主线程复用。

但如果 PID 已经被另一个正常运行的进程复用，同时没有可验证的身份信息，就无法可靠地区分新旧进程。

**这种情况下，PR 会保守地继续返回 `Unavailable`。**

这是一个明确的兼容性边界。本机实测覆盖了匿名 inode 路径，pidfs 身份不匹配路径通过内核源码及 PR 测试逻辑核对。

---

### 2.8 特殊情况：PID 被线程复用

这是 PR 第二个 commit 专门修复的问题。

Linux 中，每个线程都有自己的 TID，同一个进程中的线程共享 TGID。

例如：

```mermaid
flowchart TB
    A["原 sentry A<br/>PID 4200"]
    A -->|"退出并被回收"| FREE["释放数字 4200"]

    subgraph ProcessB["新进程 B · TGID 5500"]
        T1["主线程<br/>TID 5500"]
        T2["工作线程<br/>TID 5501"]
        T3["工作线程<br/>TID 4200"]
    end

    FREE -->|"号码被复用"| T3

    D["sandboxd"] -->|"pidfd_open(4200, 0)"| K{"是否为线程组组长？"}
    T3 --> K

    K -->|"否"| ERR["EINVAL 或 ENOENT"]
    ERR --> STOP["原 sentry 已退出"]

    style T3 fill:#fef3c7,stroke:#d97706,color:#78350f
    style STOP fill:#dcfce7,stroke:#16a34a,color:#14532d
```

此时数字 `4200` 确实存在，但已成为另外一个进程的工作线程 TID。

由于 PR 使用：

```go
unix.PidfdOpen(pid, 0)
```

没有指定 `PIDFD_THREAD`，Linux 要求目标是线程组组长。

不同内核版本可能返回不同的错误。

| 内核版本 | 返回错误 | 内核源码 |
| --- | --- | --- |
| Linux 6.8 | `EINVAL` | [fork.c](https://github.com/torvalds/linux/blob/v6.8/kernel/fork.c#L2178-L2184) |
| Linux 6.16 | `ENOENT` | [fork.c](https://github.com/torvalds/linux/blob/v6.16/kernel/fork.c#L1828-L1838) |

因此，PR 最终采用了下面的处理。

```go
fd, err := unix.PidfdOpen(pid, 0)

if errors.Is(err, unix.ESRCH) ||
    errors.Is(err, unix.EINVAL) ||
    errors.Is(err, unix.ENOENT) {
    return true, nil
}
```

这段逻辑有一个重要前提：调用前已经确认 PID 合法，并且 flags 固定为 0。

本机 Linux 6.8 上使用真实的非主线程 TID 验证，也确实得到了 `EINVAL`。

---

### 2.9 把整个 PR 的判断逻辑串起来

现在可以完整理解 `sentryStopped()` 的设计了。

```mermaid
flowchart TB
    START["Wait 控制连接失败"] --> CHECK{"状态文件校验通过？"}

    CHECK -->|"否"| RETRY["无法确认退出<br/>继续重试"]
    CHECK -->|"是"| OPEN["pidfd_open(pid, 0)"]

    OPEN -->|"ESRCH"| DEAD["原 sentry 已退出"]
    OPEN -->|"EINVAL / ENOENT"| DEAD
    OPEN -->|"其他错误"| RETRY
    OPEN -->|"成功"| HAS{"pidIdentity 非零？"}

    HAS -->|"是"| FS{"支持 pidfs？"}
    HAS -->|"否"| POLL["poll(pidfd, 0)"]

    FS -->|"是"| ID{"inode 匹配？"}
    FS -->|"否"| POLL

    ID -->|"否 · PID 已复用"| DEAD
    ID -->|"是"| POLL

    POLL -->|"POLLIN · 包含 Zombie"| DEAD
    POLL -->|"没有退出事件"| RETRY

    DEAD --> OBS{"Restore 观察记录"}

    OBS -->|"完整有效"| EXACT["RUNTIME_STOPPED<br/>记录中的退出码"]
    OBS -->|"不存在"| FALLBACK["RUNTIME_STOPPED<br/>255"]
    OBS -->|"为空或不完整"| RETRY

    style DEAD fill:#dcfce7,stroke:#16a34a,color:#14532d
    style FALLBACK fill:#dbeafe,stroke:#2563eb,color:#172554
    style RETRY fill:#fef3c7,stroke:#d97706,color:#78350f
```

图中省略了部分错误处理。实际实现中，即使 pidfd 检查未能确认退出，完整的 Restore 观察记录依然可以独立提供退出结果。宿主机有效的 OOM 证据也仍然拥有更高优先级。

另外，PR 还有几个保护措施：

- 校验容器 ID、Sandbox ID 和请求 ID 一致。
- 校验 PID 在合法的正整数范围内。
- 控制连接和 PID 信息来自同一份 runsc 状态文件。
- 使用 `json.RawMessage` 保留 64 位进程身份，避免浮点数转换带来的精度损失。
- 同一次检查中的 `fstat` 和 `poll` 使用同一个 pidfd，避免两次检查之间发生 PID 复用。

---

### 2.10 总结

可以将整个方案归纳为三个层次。

| 机制                  | 解决的问题                                 |
| --------------------- | ------------------------------------------ |
| `pidfd_open`          | 当前是否能够获取对应的进程引用             |
| `pidfs + pidIdentity` | 当前进程是否仍然是启动时的那个 sentry      |
| `poll + POLLIN`       | 该进程是否已经退出，包括尚未回收的僵尸进程 |

我认为这个 PR 最值得关注的设计，就是 **将进程身份判断和进程存活判断分开处理**。

- Zombie 问题属于进程存活判断。
- PID 复用问题属于进程身份判断。
- Socket 断连只是触发上述检查的条件。

三者结合，才能在控制连接丢失后，尽可能可靠地确认原 sentry 是否已经退出，同时避免误判仍然正常运行的沙箱。

[PR 核心实现 sentry_exit.go](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/sentry_exit.go)

## 第 3 章 长期持有 pidfd 的优势与 sandboxd 重启后的限制

**可以，而且在 sandboxd 不重启的情况下，我认为你的方案更直接，也更可靠。**

如果 sandboxd 从 sentry 创建时就正确地持有它的 pidfd，那么即使发生以下情况，也能准确判断原来的 sentry 是否已经退出。

- sentry 变成僵尸进程。
- sentry 被父进程回收。
- 原 PID 被其他进程复用。
- 原 PID 被其他进程的线程复用。
- 宿主机内核支持 pidfd，但不支持 pidfs。

不过，sandboxd 的架构有两个额外的问题需要解决。**一个是 sentry 的创建者是 runsc，另一个是 sandboxd 支持独立重启并接管已有 sandbox。**

我们一步步来看。

### 3.1 你的方案为什么成立

假设 sandboxd 在 sentry 启动时就获得了正确的 pidfd，并一直持有。

```mermaid
flowchart LR
    subgraph D["sandboxd"]
        FD["pidfd = 8"]
    end

    subgraph K["Linux Kernel"]
        F["struct file"]
        P1["struct pid A"]
        P2["struct pid B"]
        MAP["PID 映射表<br/>1234"]
    end

    A["原 sentry A<br/>PID 1234<br/>已退出并被回收"]
    B["新进程 B<br/>PID 1234<br/>运行中"]

    FD --> F
    F --> P1
    P1 -.-> A
    MAP --> P2
    P2 --> B

    style FD fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style P1 fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style A fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style B fill:#dcfce7,stroke:#16a34a,color:#166534
```

Linux 内核在复用数字 PID 时，会为新进程分配新的 `struct pid`。已经打开的 pidfd 仍然引用原来的 `struct pid`。

这一点在 Linux 内核的 [include/linux/pid.h](https://github.com/torvalds/linux/blob/v6.16/include/linux/pid.h#L9-L36) 注释中有明确说明。

因此，无论 PID 1234 后面被复用多少次，原来的 fd 8 始终对应 sentry A。

| sentry A 的状态    | PID 1234 当前归属 | 原 pidfd 的 poll 结果 |
| ------------------ | ----------------- | --------------------- |
| 正常运行           | A                 | 未就绪                |
| 已退出，成为僵尸   | A                 | `POLLIN`              |
| 已被回收           | 无                | 已就绪                |
| PID 被进程 B 复用  | B                 | 已就绪                |
| PID 被其他线程复用 | 某个 TID          | 已就绪                |

整个过程中都不需要读取 inode，也不需要判断是否支持 pidfs。

代码可以非常简单。

```go
func sentryExited(pidfd int) (bool, error) {
    fds := []unix.PollFd{{
        Fd:     int32(pidfd),
        Events: unix.POLLIN,
    }}

    for {
        _, err := unix.Poll(fds, 0)
        if errors.Is(err, unix.EINTR) {
            continue
        }
        if err != nil {
            return false, err
        }

        return fds[0].Revents&unix.POLLIN != 0, nil
    }
}
```

甚至可以一直持有 pidfd，等到控制连接失败时再调用一次 `poll`，无需额外的后台 goroutine。

### 3.2 为什么当前 PR 需要 pidfs

因为两种方案打开 pidfd 的时间不同。

#### 3.2.1 方案 A：启动时打开并持有 pidfd

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant K as Linux Kernel
    participant A as sentry A
    participant B as 进程 B

    A->>K: 启动，获得 PID 1234
    D->>K: pidfd_open(1234)
    K-->>D: fd 8，指向 A

    Note over D: 持续保存 fd 8

    A->>K: 退出
    K->>K: 回收 A
    B->>K: 启动，复用 PID 1234

    D->>K: poll(fd 8)
    K-->>D: POLLIN

    Note over D: 确认原 sentry A 已退出
```

#### 3.2.2 方案 B：PR #159 的实现

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant R as runsc
    participant K as Linux Kernel
    participant S as State 文件

    R->>K: 创建 sentry A，PID 1234
    R->>K: pidfd_open(1234)
    K-->>R: pidfd A
    R->>K: fstat，获取 inode 888
    R->>K: close(pidfd A)
    R->>S: 保存 PID 1234 和 identity 888

    Note over D,K: 正常运行期间 sandboxd 没有持有 pidfd

    K->>K: A 退出并被回收
    K->>K: B 复用 PID 1234

    D->>D: Wait RPC 失败
    D->>S: 读取 PID 和 identity
    D->>K: pidfd_open(1234)
    K-->>D: pidfd B
    D->>K: fstat(pidfd B)
    K-->>D: inode 999

    Note over D: 999 != 888<br/>确认原 sentry 已退出
```

区别非常关键。

|                         | 启动时持有 pidfd       | PR #159               |
| ----------------------- | ---------------------- | --------------------- |
| 打开时机                | sentry 创建时          | Wait 失败后           |
| 打开的对象              | 原 sentry A            | 当前占用该 PID 的进程 |
| 是否可能打开 B          | 正确获取后不会         | 可能                  |
| 是否需要验证进程身份    | 获取正确 fd 后无需验证 | 需要                  |
| 是否依赖 pidfs 识别复用 | 否                     | 是                    |

**pidfs 在这里解决的是丢失原始 pidfd 后，如何重新确认进程身份的问题。**

当前 PR 中对应的代码在 [sentry_exit.go#L45-L84](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/sentry_exit.go#L45-L84)。

```go
fd, err := unix.PidfdOpen(pid, 0)
```

打开之后才需要执行这一系列判断。

```go
if identity != 0 {
    var fs unix.Statfs_t
    unix.Fstatfs(fd, &fs)

    if fs.Type == pidfsMagic {
        var st unix.Stat_t
        unix.Fstat(fd, &st)

        if st.Ino != identity {
            return true, nil
        }
    }
}
```

如果一直持有原始 pidfd，这部分逻辑确实可以从正常运行路径中删除。

### 3.3 第一个现实问题：谁创建了 sentry

先看 sandboxd 当前的启动架构。

```mermaid
flowchart TD
    D["sandboxd"]

    subgraph CREATE["Create 阶段"]
        R["runsc create<br/>短生命周期 CLI"]
        S["sentry<br/>长期运行"]
        G["gofer"]
        F[("runsc state<br/>PID / identity / socket")]
    end

    subgraph START["Start 阶段"]
        C["Control RPC"]
        W["Wait RPC"]
    end

    D -->|"exec.Command"| R
    R -->|"创建"| S
    R -->|"创建"| G
    R -->|"保存"| F
    R -->|"完成后退出"| X["CLI 结束"]

    D -->|"读取"| F
    D --> C
    C -->|"StartRootContainer"| S
    D --> W
    W --> S

    style D fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style S fill:#dcfce7,stroke:#16a34a,color:#166534
    style R fill:#fef3c7,stroke:#d97706,color:#92400e
```

在 [sandboxd/client.go#L182-L209](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/client.go#L182-L209) 中，普通创建流程是：

```go
cmd := exec.CommandContext(ctx, c.Binary, cmdArgs...)
...
err = cmd.Run()
```

这里创建的是 `runsc create` 进程。

真正的 sentry 有自己的 PID，由 runsc 在内部创建。

有意思的是，**runsc 实际上已经在 sentry 创建时打开过 pidfd 了。**

在当前固定版本的 [gVisor sandbox.go#L1483-L1488](https://github.com/akernel-dev/gvisor/blob/a850a1b65ee4f2f83139e320ef2c5bde252daa46/runsc/sandbox/sandbox.go#L1483-L1488) 中：

```go
s.child = true
s.Pid.Store(cmd.Process.Pid)

if s.PidIdentity, err =
    specutils.ProcessIdentity(cmd.Process.Pid); err != nil {
    return err
}
```

继续看 [ProcessIdentity 的实现](https://github.com/akernel-dev/gvisor/blob/a850a1b65ee4f2f83139e320ef2c5bde252daa46/runsc/specutils/specutils.go#L673-L697)。

```go
func ProcessIdentity(pid int) (uint64, error) {
    pidfd, err := OpenProcess(pid, 0)
    if err != nil {
        return 0, err
    }

    defer unix.Close(pidfd)

    return pidfdIdentity(pidfd)
}
```

它获取 identity 后就关闭了 pidfd，没有把这个 pidfd 传给 sandboxd。

#### 3.3.1 能否由 sandboxd 在 Create 返回后立即打开？

可以，这是一个成本比较低的改进方向。

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant R as runsc create
    participant S as sentry
    participant K as Kernel

    D->>R: Create()
    R->>S: 创建 sentry
    R-->>D: Create 成功并退出

    D->>D: loadState()
    D->>K: pidfd_open(sentryPID)
    K-->>D: pidfd

    Note over D: 保存 pidfd

    D->>S: StartRootContainer RPC
    D->>S: Wait RPC
```

这里还存在一个很小的时间窗口。

```mermaid
flowchart TD
    A["runsc 创建 sentry A"]
    B["runsc create 返回"]
    C["sentry A 异常退出并被回收"]
    D["PID 被进程 B 复用"]
    E["sandboxd 调用 pidfd_open"]
    F["获得了进程 B 的 pidfd"]

    A --> B --> C --> D --> E --> F

    style C fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style D fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style F fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

普通 Start 后续还要与 sentry 成功完成控制 RPC，这会进一步限制该竞态的实际影响。但单独依赖从 state 读取 PID 再打开 pidfd，无法从内核语义上完全消除这个窗口。

#### 3.3.2 更彻底的方案：由 runsc 传递 pidfd

Linux 已经提供了两个适合实现这个功能的机制。

- [`CLONE_PIDFD`](https://man7.org/linux/man-pages/man2/clone.2.html) 可以在创建进程时原子地获得对应 pidfd。
- [`SCM_RIGHTS`](https://man7.org/linux/man-pages/man7/unix.7.html) 可以通过 Unix Domain Socket 在不同进程之间传递文件描述符。

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant R as runsc create
    participant K as Linux Kernel
    participant S as sentry

    D->>R: Create + Unix socket
    R->>K: clone(CLONE_PIDFD)
    K->>S: 创建 sentry
    K-->>R: PID 1234 + pidfd

    R->>D: SCM_RIGHTS 传递 pidfd
    D->>D: 保存 sentry pidfd

    R->>K: 关闭自己的 pidfd
    R-->>D: Create 完成并退出

    Note over D,S: sandboxd 持续持有原始 pidfd

    S->>K: 退出
    K-->>D: pidfd 就绪
```

这样可以彻底解决首次获取时的 PID 复用问题。

代价是需要扩展当前 sandboxd 和 runsc 之间的创建协议。

### 3.4 第二个现实问题：sandboxd 可以独立重启

这是我认为更关键的架构约束。

sandboxd 支持 daemon 重启之后恢复已有 sandbox 的管理和退出监控。

在 [manager.go#L133-L149](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/sandbox/manager.go#L133-L149) 中，启动时会执行：

```go
m.loadSandboxes()
m.recoverRuntimeStates()

for item := range m.sandboxes.IterBuffered() {
    ...
    m.startMonitorGoroutine(...)
}
```

也就是说，sandboxd 的生命周期可能短于 sentry。

```mermaid
sequenceDiagram
    participant D1 as sandboxd v1
    participant K as Kernel
    participant S as sentry
    participant D2 as sandboxd v2
    participant F as State 文件

    D1->>S: 启动 sandbox
    D1->>K: 获得 pidfd 8
    D1->>F: 持久化 sandbox 元数据

    Note over D1,S: 正常运行

    D1->>K: daemon 退出
    K->>K: 关闭 D1 的所有 FD

    Note over S: sentry 继续运行

    D2->>F: 加载 sandbox 元数据
    F-->>D2: PID 1234 和 identity

    Note over D2: 原来的 pidfd 已丢失

    D2->>K: pidfd_open(1234)
    K-->>D2: 返回新的 pidfd

    Note over D2: 需要重新验证进程身份
```

进程退出时，内核会关闭它持有的文件描述符。[Linux `_exit(2)`](https://man7.org/linux/man-pages/man2/_exit.2.html)

即使把数字 `8` 保存到 JSON 文件中，新 sandboxd 进程中的 fd 8 也没有任何原来的语义。

#### 3.4.1 更麻烦的情况

在 sandboxd 重启期间，sentry 也退出了。

```mermaid
sequenceDiagram
    participant D1 as sandboxd v1
    participant A as sentry A
    participant K as Kernel
    participant B as 进程 B
    participant D2 as sandboxd v2

    D1->>K: 持有 A 的 pidfd
    D1->>K: daemon 退出，pidfd 关闭

    rect rgba(217, 119, 6, 0.09)
        Note over A,B: sandboxd 离线期间
        A->>K: 退出
        K->>K: 回收 A
        B->>K: 复用 PID 1234
    end

    D2->>K: pidfd_open(1234)
    K-->>D2: 获得 B 的 pidfd

    Note over D2: B 仍然存活<br/>仅靠 poll 无法确认 A 已退出
```

这时候你的方案又回到了 PR #159 需要处理的问题。

如果宿主机支持 pidfs，可以通过原来持久化的 identity 识别 PID 复用。

如果不支持 pidfs，又没有其他可靠的进程身份信息，则只能保守地继续重试。

所以，**只让 sandboxd 自己长期持有 pidfd，解决不了跨 daemon 重启的进程身份问题。**

### 3.5 能不能让一个独立的进程持有 pidfd？

可以，而且 sandboxd 当前已经有类似的架构。

在 Restore 流程中，sandboxd 使用了一个独立的 `RestoreObserver`。

源码见 [restore_process.go](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/restore_process.go#L20-L161)。

```mermaid
flowchart TD
    D["sandboxd"]
    O["Restore Observer<br/>独立进程"]
    R["runsc create"]
    S["sentry"]
    F[("runsc.restore-exit<br/>持久化退出状态")]

    D -->|"启动"| O
    O -->|"设置 PR_SET_CHILD_SUBREAPER"| O
    O -->|"执行"| R
    R -->|"创建"| S
    R --> X["runsc create 退出"]
    O -.->|"接管孤儿进程"| S
    S -->|"退出后由 wait4 获取状态"| O
    O -->|"写入退出状态"| F
    D -->|"恢复时读取"| F

    style O fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style S fill:#dcfce7,stroke:#16a34a,color:#166534
    style F fill:#fef3c7,stroke:#d97706,color:#92400e
```

这个 Observer 会执行：

```go
unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
```

使自己成为 subreaper，在 `runsc create` 退出后接管 sentry。

然后通过：

```go
child, err := unix.Wait4(-1, &status, 0, nil)
```

获得真正的宿主机进程退出状态，并将其写入持久化文件。

它甚至比单纯持有 pidfd 更强。

| 能力                   | 长期持有 pidfd   | Restore Observer              |
| ---------------------- | ---------------- | ----------------------------- |
| 判断 sentry 存活       | ✅               | ✅                            |
| 判断僵尸进程           | ✅               | ✅                            |
| 避免 PID 复用干扰      | ✅               | ✅                            |
| 回收僵尸进程           | 单靠 pidfd 不行  | ✅                            |
| 获取真实 sentry 退出码 | 非父进程通常不行 | ✅                            |
| 跨 sandboxd 重启       | 单独持有不行     | ✅，Observer 存活或记录已写入 |
| 额外常驻进程           | 无               | 每个被观察的 sandbox 一个     |

这里需要注意，pidfd 可以让非父进程观察目标退出，但不会自动赋予它通过 `waitid` 回收目标、获取退出状态的权限。相关语义见 [pidfd_open(2)](https://man7.org/linux/man-pages/man2/pidfd_open.2.html)。

目前这套 Observer 机制用于 Restore，普通 Start 没有使用。

### 3.6 几种方案的架构对比

| 维度 | PR #159 | sandboxd 长期持有 pidfd | 独立 Observer | 混合方案 |
| --- | --- | --- | --- | --- |
| 常驻 pidfd | 无 | 每个 sandbox 1 个 | 可不需要 | 每个 sandbox 1 个 |
| 额外常驻进程 | 无 | 无 | 每个 sandbox 1 个 | 无 |
| 僵尸识别 | ✅ | ✅ | ✅ | ✅ |
| 无 pidfs 时识别活进程复用 | ❌ | ✅，正确获取并持续持有期间 | ✅ | ✅，持有期间 |
| daemon 重启恢复 | ✅，存在身份验证限制 | ❌，需要额外机制 | ✅ | ✅，退回现有逻辑 |
| 获取真实 sentry 退出状态 | 通常不能 | 通常不能 | ✅ | 通常不能 |
| 修改 runsc | 无需 | 原子获取方案需要 | 无需 | 可选 |
| 生命周期管理复杂度 | 低 | 中 | 高 | 中 |

这里说的 pidfs 不兼容，是指内核已经支持 pidfd，但没有提供可用于身份验证的 pidfs inode。如果连 pidfd 系统调用都不支持，长期持有方案同样无法工作。

### 3.7 如果让我设计，我会选择混合方案

我会保留 PR #159 的恢复逻辑，同时在正常启动路径增加长期持有 pidfd 的能力。

```mermaid
flowchart TD
    A{"sandbox 来源"}

    A -->|"新建"| B["runsc create"]
    A -->|"daemon 重启恢复"| C["加载已有 state"]

    B --> D["获取并确认 sentry pidfd"]
    D --> E["保存到 sandbox 生命周期对象"]

    E --> F["提交 Guest Wait RPC"]
    C --> F

    F --> G{"Wait 或重新连接成功？"}

    G -->|"是"| H["EXITED<br/>真实 Guest 退出码"]
    G -->|"否"| I{"有 Restore Observer 记录？"}

    I -->|"完整"| J["RUNTIME_STOPPED<br/>真实宿主机退出码"]
    I -->|"尚未完成"| R["等待并重试"]
    I -->|"无"| K{"持有可信的原始 pidfd？"}

    K -->|"是"| L["poll 原始 pidfd"]
    K -->|"否"| M["使用 PR #159 的逻辑<br/>pidfd_open + identity 校验"]

    L --> N{"确认 sentry 已退出？"}
    M --> N

    N -->|"是"| O["RUNTIME_STOPPED<br/>兜底退出码 255"]
    N -->|"否或无法确认"| R

    style E fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style L fill:#dcfce7,stroke:#16a34a,color:#166534
    style M fill:#fef3c7,stroke:#d97706,color:#92400e
    style O fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

图中省略了取消请求和已有的 OOM 优先级处理。

#### 3.7.1 正常运行路径

持有 pidfd，并在需要判断 sentry 生命周期时使用。

- 无需重复调用 `pidfd_open`。
- 无需反复执行 `fstatfs` 和 `fstat`。
- 不受后续 PID 复用影响。
- 支持没有 pidfs 的旧内核。
- 无需额外的监控线程。

#### 3.7.2 daemon 重启恢复路径

没有原始 pidfd 时，使用 PR #159 已有的身份验证逻辑。

#### 3.7.3 额外需要管理的资源

每个 sandbox 多持有一个文件描述符，需要在启动失败、删除、确认退出以及 sandbox ID 被重新使用时正确释放，同时考虑 `RLIMIT_NOFILE`。

尤其需要保证 pidfd 与具体的 sandbox 创建实例绑定，避免旧实例的 fd 被新实例误用。

### 3.8 总结

我认为你的思路是成立的，而且指出了当前 PR 在旧内核上的一个实际局限。

PR 作者在 [PR 描述](https://github.com/inclusionAI/sandboxd/pull/159) 中明确提到了希望避免增加后台 watcher 和 API 变更。不过，长期持有 pidfd 本身也不要求增加后台 watcher。至于作者为什么没有选择这一方案，PR 中没有给出明确解释。

从架构上看，可以把三个机制的职责归纳为：

- **pidfd** 解决持续持有期间的进程身份和退出检测问题。
- **pidfs identity** 解决原始 pidfd 丢失后重新识别进程的问题。
- **独立 Observer** 解决跨 daemon 生命周期的退出观察、回收和退出状态保存问题。

如果目标是改善普通运行期间的可靠性，我赞成增加长期持有 pidfd 的设计。

如果目标是彻底消除对 pidfs 的依赖，同时还要支持 sandboxd 任意重启，那么就需要进一步引入独立的 pidfd 持有者，或者复用现有的 Observer 架构。

## 第 4 章 普通 Start 流程复用 Restore Observer 的取舍

**可以复用。而且如果目标是可靠地获取 sentry 的退出状态，包括 sandboxd 重启期间发生的退出，我认为统一使用 Observer 是一个值得认真考虑的架构方案。**

在 sandboxd 的退出监控这一层，确实可以摆脱对 pidfd 和 pidfs 的依赖。

我特意回溯了引入 Restore Observer 的 [PR #133](https://github.com/inclusionAI/sandboxd/pull/133)，发现这里有一些历史原因和架构取舍。

### 4.1 为什么最初只有 Restore 引入 Observer？

#### 4.1.1 普通 Start 的执行流程

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant R as runsc create
    participant S as sentry
    participant G as Guest Init

    D->>R: Create
    R->>S: 创建 sentry
    R-->>D: Create 成功并退出

    D->>S: 建立 Control Connection
    D->>S: StartRootContainer
    S->>G: 启动工作负载
    S-->>D: Start 成功

    D->>S: 在同一连接提交 Wait

    Note over D,S: 保持已有连接

    G-->>S: exit 42
    S-->>D: Wait 返回 42
```

普通 Start 有一个优势，sandboxd 可以在已经建立的控制连接上直接提交 Wait 请求。

即使 Guest 很快退出，监听 socket 已经关闭，也有机会通过原有连接取得退出状态。

对应代码见 [client.go#L432-L446](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/client.go#L432-L446)。

#### 4.1.2 Restore 的执行流程

Restore 比较特殊。gVisor 在恢复过程中会替换控制服务，并且可能在 Restore RPC 返回之前就恢复 Guest 的执行。

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant S as sentry
    participant G as Guest Init

    D->>S: Restore RPC
    S->>S: 恢复 checkpoint
    S->>S: 替换 Control Server
    S->>G: 恢复 Guest 执行

    rect rgba(220, 38, 38, 0.09)
        G-->>S: 立即 exit 73
        S->>S: 关闭 Control Listener
    end

    S-->>D: Restore RPC 返回成功

    D->>S: 尝试建立 Wait 连接
    S--xD: Connection refused

    Note over D: 丢失退出状态
```

这是 PR #133 当时实际发现的竞态问题，见[原始 P2 Review](https://github.com/inclusionAI/sandboxd/pull/133#discussion_r4795009414)。

因此，Restore 增加了两层保护：

1. 在 Restore RPC 进行期间提前提交 Guest Wait。
2. 创建独立 Observer，保存 sentry 的宿主机退出状态。

这解释了 Observer 为什么最早出现在 Restore 路径。

至于为什么没有进一步推广给普通 Start，原 PR 没有明确说明决策原因。

### 4.2 如果普通 Start 也使用 Observer

我们先看统一后的架构。

```mermaid
flowchart TD
    D["sandboxd"]

    A["普通 Start"]
    B["Checkpoint Restore"]

    O["Sentry Observer<br/>独立进程<br/>Child Subreaper"]

    R["runsc create"]
    S["sentry"]
    G["Guest Init"]

    F[("持久化退出记录<br/>runsc.exit")]

    D --> A
    D --> B

    A --> O
    B --> O

    O -->|"exec"| R
    R -->|"创建"| S
    S -->|"运行"| G

    R --> X["runsc create 退出"]

    O -.->|"接管成为父进程"| S
    D <-->|"Control RPC / Guest Wait"| S

    S -->|"wait4 获取退出状态"| O
    O -->|"写入并同步"| F
    D -->|"控制连接丢失时读取"| F

    style O fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style S fill:#dcfce7,stroke:#16a34a,color:#166534
    style F fill:#fef3c7,stroke:#d97706,color:#92400e
```

`runsc.exit` 是这里建议统一后的文件名，当前实现叫 `runsc.restore-exit`。

其实现在的代码已经非常接近这种架构了。

[client.go#L205-L209](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/client.go#L205-L209) 中：

```go
if args.ObserveRestoreExit {
    err = createObserved(
        ctx, cmd,
        c.stateFilePath(args.ID),
        args.BundleDir,
    )
} else {
    err = cmd.Run()
}
```

Restore 当前设置了：

```go
startArgs := StartArgs{
    ObserveRestoreExit: true,
    // ...
}
```

普通 Start 没有设置这个字段，默认值为 `false`。

从调用机制上看，两条路径完全有条件共享 Observer。

### 4.3 为什么 Observer 可以解决 PID 复用和僵尸进程问题？

核心是 Linux 的 `PR_SET_CHILD_SUBREAPER` 机制。

#### 4.3.1 创建 sentry 时的父子关系

```mermaid
flowchart TD
    D["sandboxd<br/>PID 100"]
    O["Observer<br/>PID 200<br/>Subreaper"]
    R["runsc create<br/>PID 300"]
    S["sentry<br/>PID 400"]

    D --> O
    O --> R
    R --> S

    style O fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style S fill:#dcfce7,stroke:#16a34a,color:#166534
```

Observer 在启动 `runsc create` 之前执行：

```go
unix.Prctl(
    unix.PR_SET_CHILD_SUBREAPER,
    1, 0, 0, 0,
)
```

#### 4.3.2 runsc create 退出后

Linux 会将孤儿进程交给最近的、仍然存活的祖先 subreaper。

```mermaid
flowchart TD
    D["sandboxd<br/>PID 100"]
    O["Observer<br/>PID 200<br/>Subreaper"]
    R["runsc create<br/>已退出"]
    S["sentry<br/>PID 400"]

    D --> O
    O -.-> R
    O -->|"新的父子关系"| S

    style O fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style S fill:#dcfce7,stroke:#16a34a,color:#166534
    style R fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

此时 Observer 已经成为 sentry 的宿主机父进程。

现有代码还会通过下面的调用验证父子关系，同时保留可能已经产生的退出状态。

```go
unix.Waitid(
    unix.P_PID,
    pid,
    &info,
    unix.WEXITED | unix.WNOHANG | unix.WNOWAIT,
    nil,
)
```

相关实现见 [restore_process.go#L134-L161](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/restore_process.go#L134-L161) 和 [Linux subreaper 文档](https://man7.org/linux/man-pages/man2/PR_SET_CHILD_SUBREAPER.2const.html)。

#### 4.3.3 sentry 退出时

```mermaid
sequenceDiagram
    participant O as Observer
    participant K as Linux Kernel
    participant S as sentry PID 400
    participant F as Exit Record

    O->>K: wait4(-1)，阻塞等待

    S->>K: exit 73
    K->>K: 保留 PID 和退出状态
    K-->>O: wait4 返回 PID 400 和 status

    Note over K,O: sentry 被回收<br/>Observer 已获得退出状态

    K->>K: PID 400 可以被复用

    O->>F: 写入 status
    O->>F: fsync
    O->>O: 退出
```

这里天然解决了两个问题。

| 问题         | Observer 如何处理                                        |
| ------------ | -------------------------------------------------------- |
| 僵尸进程     | `wait4()` 在获取退出状态的同时完成回收                   |
| PID 复用     | 子进程被回收之前，PID 不会被其他进程复用                 |
| 快速退出     | 即使 Observer 尚未开始等待，内核也可以保留子进程退出状态 |
| 退出码丢失   | 通过 `wait4()` 获得完整的宿主机退出状态                  |
| pidfs 兼容性 | 这套退出观察机制无需比较 inode                           |

Linux 的这些语义可以参考 [wait(2)](https://man7.org/linux/man-pages/man2/wait.2.html)。

因此，只要 Observer 正常存活并完成记录，就没有必要在 sandboxd 中重新根据数字 PID 猜测 sentry 是否退出。

### 4.4 sandboxd 重启也能处理

这也是 Observer 相比由 sandboxd 长期持有 pidfd 更有价值的地方。

```mermaid
sequenceDiagram
    participant D1 as sandboxd v1
    participant O as Observer
    participant S as sentry
    participant F as Exit Record
    participant D2 as sandboxd v2

    D1->>O: 创建 Observer
    O->>S: 通过 runsc 创建 sentry
    D1->>S: Start

    Note over D1,S: 正常运行

    D1->>D1: daemon 崩溃或重启

    rect rgba(22, 163, 74, 0.09)
        Note over O,S: Observer 和 sentry 继续运行
        S-->>O: 退出，wait4 返回 73
        O->>F: 持久化退出状态
        O->>O: 退出
    end

    D2->>D2: 恢复已有 sandbox
    D2->>S: 尝试 Guest Wait
    S--xD2: 连接失败
    D2->>F: 读取退出状态
    F-->>D2: 73

    Note over D2: RUNTIME_STOPPED / 73
```

PR #133 已经对这个场景做过真实的 systemd 环境验证，包括 sandboxd 被杀死、Guest 在 daemon 离线期间退出、新 daemon 成功恢复退出状态。

见 [PR #133 的验证记录](https://github.com/inclusionAI/sandboxd/pull/133)。

### 4.5 既然如此，为什么不全部使用 Observer？

我认为主要有三个工程上的代价。下面是根据现有实现分析出的取舍，原作者没有明确给出这些理由。

#### 4.5.1 每个 sandbox 都需要额外的常驻进程

当前 Observer 的实现是重新执行 sandboxd 自身的二进制。

```go
observer := exec.Command("/proc/self/exe", args...)
```

它是一个独立的 Go 进程。

假设单机运行 1000 个 sandbox。

| 资源                          | PR #159 | 长期持有 pidfd | 统一 Observer |
| ----------------------------- | ------: | -------------: | ------------: |
| 额外常驻监控进程              |       0 |              0 |          1000 |
| sandboxd 长期持有的额外 pidfd |       0 |           1000 |             0 |
| 独立退出记录                  |       0 |              0 |          1000 |
| 每次创建额外启动 Observer     |      无 |             无 |            有 |

这里仅比较普通 Start 的额外资源。

Observer 阻塞在 `wait4()` 时 CPU 消耗很低，但仍然需要进程、地址空间、Go Runtime、文件描述符等资源。

具体的内存开销和启动延迟需要 benchmark，我没有找到现有 PR 提供这组数据。

#### 4.5.2 systemd 生命周期管理变得复杂

独立进程并不天然意味着它可以跨 daemon 重启存活。

```mermaid
flowchart TD
    subgraph BAD["默认情况"]
        CG1["sandboxd.service cgroup"]
        D1["sandboxd"]
        O1["Observer"]
        CG1 --> D1
        CG1 --> O1
    end

    subgraph GOOD["当前 Restore 的处理"]
        SL["system.slice"]
        CG2["sandboxd.service"]
        SC["独立 transient scope"]
        D2["sandboxd"]
        O2["Observer"]

        SL --> CG2
        SL --> SC
        CG2 --> D2
        SC --> O2
    end

    K["systemd 重启服务"]
    K -->|"清理整个服务 cgroup"| CG1
    K -->|"清理服务 cgroup"| CG2

    style O1 fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style O2 fill:#dcfce7,stroke:#16a34a,color:#166534
```

这也是 PR #133 曾经发现的一个 [P2 问题](https://github.com/inclusionAI/sandboxd/pull/133#discussion_r4795486753)。

当前解决方案是为 Observer 创建独立的 systemd transient scope。

见 [restore_systemd.go](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/restore_systemd.go#L17-L63)。

如果推广到普通 Start，在以 systemd service 运行的环境中，每个 sandbox 创建都可能增加：

- 一次独立进程启动。
- systemd D-Bus 通信。
- 一个独立的 transient scope。
- 对 systemd 权限和可用性的依赖。
- Observer 初始化失败后的回滚处理。

这些都会进入普通 Start 的关键路径。

此外，当前 Restore 在 `Create` 失败时会主动执行 runtime 清理，普通 Start 在这个位置的错误处理有所不同。因此不能只修改一个 `ObserveRestoreExit: true` 就直接上线。

#### 4.5.3 Observer 自身也可能异常退出

这一点很容易忽略，也是我认为统一使用 Observer 之前最需要解决的问题。

假设 Observer 因为异常被杀死。

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant O as Observer
    participant S as sentry
    participant F as Exit Record

    D->>O: 创建 Observer
    O->>F: 创建空退出记录
    O->>S: 创建 sentry

    Note over O: Observer 异常退出

    S->>S: 继续运行
    S->>S: 一段时间后退出

    D->>S: Wait RPC
    S--xD: Connection refused

    D->>F: 读取退出记录
    F-->>D: EOF，文件为空

    loop 持续重试
        D->>F: 再次读取
        F-->>D: EOF
    end
```

**当前实现确实存在这种情况下持续重试的可能。**

看 [handler.go#L445-L455](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/handler.go#L445-L455)：

```go
if exit, readErr := restoredSentryExit(bundle); readErr == nil {
    return exit, nil
} else if errors.Is(readErr, os.ErrNotExist) {
    if errors.Is(err, errSentryStopped) {
        return runtimecore.Exit{
            Source:   runtimecore.ExitFromRuntimeStop,
            ExitCode: 255,
        }, nil
    }
}
```

注意这里对记录状态的区分。

| Observer 记录        | 当前行为                          |
| -------------------- | --------------------------------- |
| 文件存在且内容完整   | 返回 Observer 记录的退出状态      |
| 文件不存在           | 允许使用 pidfd 确认退出并返回 255 |
| 文件存在但为空       | 继续重试                          |
| 文件不完整或无法读取 | 继续重试                          |

即使 pidfd 已经确认 sentry 死亡，只要 Observer 留下了空文件，当前逻辑也不会使用 255 兜底。

这个行为还有专门的[回归测试](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/sentry_exit_test.go#L129-L145)，目的是避免 Observer 正在写入真实退出状态时被提前覆盖。

因此，如果统一使用 Observer，就需要进一步区分 **Observer 仍在等待** 和 **Observer 已经异常死亡**。

### 4.6 还有一个需要区分的地方

即使统一使用 Observer，也需要保留 Guest Wait RPC。

因为 Observer 和 Guest Wait 得到的是不同层面的退出状态。

```mermaid
flowchart TD
    G["Guest Init"]
    S["sentry"]
    D["sandboxd"]
    O["Observer"]

    G -->|"Guest 退出状态"| S
    S -->|"Wait RPC"| D

    S -->|"宿主机进程退出状态"| O
    O -->|"持久化记录"| D

    D --> A["EXITED<br/>确认 Guest 退出"]
    D --> B["RUNTIME_STOPPED<br/>确认 sentry 退出"]

    style A fill:#dcfce7,stroke:#16a34a,color:#166534
    style B fill:#fef3c7,stroke:#d97706,color:#92400e
```

例如：

| 实际情况 | 获取状态的方式 | 对外结果 |
| --- | --- | --- |
| Guest 正常退出 42 | Guest Wait | `EXITED / 42` |
| sentry 被 SIGKILL | Observer | `RUNTIME_STOPPED / 137` |
| sentry 正常退出 73，Guest Wait 丢失 | Observer | `RUNTIME_STOPPED / 73` |
| sentry 消失且没有 Observer 记录 | PR #159 | `RUNTIME_STOPPED / 255` |
| 有明确宿主机 OOM 证据 | cgroup OOM | `OOM_KILLED / 137` |

Observer 可以提高退出状态的完整性，但不能单凭 sentry 的退出码推断 Guest 的退出原因。

### 4.7 如果重新设计，我会怎么选择？

我会考虑将 Observer 从 Restore 专用机制提升为通用的 Sentry Observer，并设计好 Observer 异常退出的降级路径。

```mermaid
flowchart TD
    A["Start / Restore"]
    A --> B["统一创建 Sentry Observer"]
    B --> C["runsc create"]
    C --> D["Start / Restore RPC"]
    D --> E["Guest Wait"]

    E --> F{"获得 Guest 退出状态？"}

    F -->|"是"| G["EXITED<br/>Guest Exit Code"]
    F -->|"否"| H{"Observer 记录完整？"}

    H -->|"是"| I["RUNTIME_STOPPED<br/>Sentry Exit Code"]
    H -->|"否"| J{"Observer 仍然存活？"}

    J -->|"是"| K["继续等待 Observer"]
    J -->|"否或从未创建"| L["独立确认 sentry 是否退出"]

    L --> M{"确认退出？"}
    M -->|"是"| N["RUNTIME_STOPPED<br/>255"]
    M -->|"无法确认"| P["重试"]

    style B fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style G fill:#dcfce7,stroke:#16a34a,color:#166534
    style I fill:#dcfce7,stroke:#16a34a,color:#166534
    style L fill:#fef3c7,stroke:#d97706,color:#92400e
```

图中的 Observer 存活判断需要新增机制，例如使用退出记录文件上的独占文件锁来辅助判断写入者是否还存在，并正确处理初始化和退出时的竞态。

这里仍保留独立确认 sentry 退出的能力，主要用于 Observer 异常死亡和升级前创建的存量 sandbox。

### 4.8 最终结论

回到你的两个问题。

**为什么普通 Start 不复用 Restore Observer？**

技术上完全可以复用。它最初是为解决 Restore 特有的快速退出竞态引入的。推广到普通 Start 需要权衡额外常驻进程、启动延迟、systemd 管理以及 Observer 自身的可靠性。

**复用之后，是不是连 pidfd 和 pidfs 都不需要了？**

需要分三个范围来看。

| 范围 | 能否去掉 pidfd / pidfs |
| --- | --- |
| Observer 正常工作的 sandboxd 退出观察路径 | ✅ 可以 |
| Observer 异常退出及历史 sandbox 的恢复路径 | 仍需其他可靠的退出确认机制 |
| 整个 runsc 运行时 | ❌ 当前 gVisor 内部仍然使用 pidfd 和 pidfs identity |

最后一点可以从 [gVisor 的 ProcessIdentity 实现](https://github.com/akernel-dev/gvisor/blob/a850a1b65ee4f2f83139e320ef2c5bde252daa46/runsc/specutils/specutils.go#L673-L697) 看出来。即使 sandboxd 不再使用 pidfd，runsc 创建 sentry 时仍然会调用它。

**我的判断是，如果 sandboxd 更重视运行时退出状态的可靠性和完整性，统一 Observer 比单纯长期持有 pidfd 更值得考虑。如果更重视高密度部署和极低的启动开销，PR #159 当前的轻量方案有它的合理性。**

真正值得下一步验证的是，每个 sandbox 增加一个 Observer 的实际内存开销，以及对 Start P50、P99 延迟的影响。这组数据会直接决定是否值得统一架构。

## 第 5 章 多个沙箱共享 Observer 的架构与故障处理

**可以，而且我认为这是一个比每个 sandbox 独立启动 Observer 更值得探索的架构。**

可以将现有的 Restore Observer 改造成一个常驻的、由所有 runsc sandbox 共享的 **Sentry Supervisor**，统一负责 sentry 的创建、子进程接管、退出状态收集和持久化。

这样既能保留 Observer 的优势，又能将额外常驻进程数量从 O(N) 降到 O(1)。

我刚才还在本机 Linux 上做了一个实验，验证了这个机制的可行性。

### 5.1 从独立 Observer 演进到共享 Observer

#### 5.1.1 当前 Restore 架构

每个恢复出来的 sandbox 都有自己的 Observer。

```mermaid
flowchart TD
    D["sandboxd"]

    D --> O1["Observer 1"]
    D --> O2["Observer 2"]
    D --> O3["Observer 3"]
    D --> ON["Observer N"]

    O1 --> S1["Sentry 1"]
    O2 --> S2["Sentry 2"]
    O3 --> S3["Sentry 3"]
    ON --> SN["Sentry N"]

    S1 --> G1["Guest 1"]
    S2 --> G2["Guest 2"]
    S3 --> G3["Guest 3"]
    SN --> GN["Guest N"]

    style O1 fill:#fef3c7,stroke:#d97706,color:#92400e
    style O2 fill:#fef3c7,stroke:#d97706,color:#92400e
    style O3 fill:#fef3c7,stroke:#d97706,color:#92400e
    style ON fill:#fef3c7,stroke:#d97706,color:#92400e
```

#### 5.1.2 建议的共享架构

```mermaid
flowchart TD
    D["sandboxd"]

    O["Shared Sentry Supervisor<br/>常驻独立进程<br/>PR_SET_CHILD_SUBREAPER"]

    D <-->|"Unix Domain Socket"| O

    O --> S1["Sentry 1"]
    O --> S2["Sentry 2"]
    O --> S3["Sentry 3"]
    O --> SN["Sentry N"]

    S1 --> G1["Guest 1"]
    S2 --> G2["Guest 2"]
    S3 --> G3["Guest 3"]
    SN --> GN["Guest N"]

    O --> DB[("Exit Records<br/>持久化退出状态")]
    D -.->|"恢复时读取"| DB

    style O fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style DB fill:#dcfce7,stroke:#16a34a,color:#166534
```

假设一台机器运行 1000 个 sandbox，且全部启用退出观察。

| 资源                        | 独立 Observer | 共享 Observer |
| --------------------------- | ------------: | ------------: |
| Observer 进程数量           |          1000 |             1 |
| Observer 的 Go Runtime 实例 |          1000 |             1 |
| Observer 独立 systemd 单元  |          1000 |             1 |
| Observer 启动次数           |          1000 |             1 |
| sentry 进程数量             |          1000 |          1000 |
| 需要管理的退出状态          |          1000 |          1000 |
| `runsc create` 执行次数     |          1000 |          1000 |

进程级别的额外开销可以大幅降低。每个 sandbox 的状态管理成本仍然存在。

### 5.2 一个 Subreaper 能接管多个 sentry 吗？

完全可以。

Linux 的 `PR_SET_CHILD_SUBREAPER` 没有要求一个 subreaper 只能接管一个子进程。它可以接管多个失去原父进程的后代进程。

但有一个关键的前提。

**共享 Observer 必须位于 sentry 的祖先进程链上。**

#### 5.2.1 下面这种设计行不通

```mermaid
flowchart TD
    D["sandboxd"]

    D --> O["Shared Observer<br/>Subreaper"]
    D --> R1["runsc create 1"]
    D --> R2["runsc create 2"]

    R1 --> S1["Sentry 1"]
    R2 --> S2["Sentry 2"]

    O -.->|"无法直接 wait4"| S1
    O -.->|"无法直接 wait4"| S2

    style O fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

这里 Observer 和 `runsc create` 是兄弟进程。

即使 Observer 设置了 `PR_SET_CHILD_SUBREAPER`，它也不会自动接管这些 sentry。

仅仅把 sentry 的 PID 发送给 Observer 也没有用。

#### 5.2.2 正确的创建方式

必须让共享 Observer 负责执行 `runsc create`。

```mermaid
flowchart TD
    D["sandboxd"]

    D -->|"Create 请求"| O["Shared Observer<br/>Subreaper"]

    O --> R1["runsc create 1"]
    O --> R2["runsc create 2"]
    O --> R3["runsc create 3"]

    R1 --> S1["Sentry 1"]
    R2 --> S2["Sentry 2"]
    R3 --> S3["Sentry 3"]

    style O fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
```

当三个 `runsc create` 分别退出后，内核自动调整父子关系。

```mermaid
flowchart TD
    D["sandboxd"]

    D <-->|"Unix Socket"| O["Shared Observer<br/>Subreaper"]

    O -->|"parent"| S1["Sentry 1<br/>PID 1001"]
    O -->|"parent"| S2["Sentry 2<br/>PID 1002"]
    O -->|"parent"| S3["Sentry 3<br/>PID 1003"]

    O -->|"parent"| G1["Gofer 1"]
    O -->|"parent"| G2["Gofer 2"]
    O -->|"parent"| G3["Gofer 3"]

    style O fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style S1 fill:#dcfce7,stroke:#16a34a,color:#166534
    style S2 fill:#dcfce7,stroke:#16a34a,color:#166534
    style S3 fill:#dcfce7,stroke:#16a34a,color:#166534
```

Observer 还可能接管 gofer 等辅助进程，因此需要区分不同类型的子进程。

相关内核机制见 [PR_SET_CHILD_SUBREAPER](https://man7.org/linux/man-pages/man2/PR_SET_CHILD_SUBREAPER.2const.html)。

### 5.3 共享 Observer 内部怎么实现？

我建议将它分成四个模块。

```mermaid
flowchart TD
    D["sandboxd"]

    subgraph OBS["Shared Sentry Supervisor"]
        RPC["Unix Socket RPC Server"]

        L["Launcher<br/>并发执行 runsc create"]

        T["Process Registry<br/>PID 与 Sandbox 实例映射"]

        R["Child Reaper<br/>统一回收子进程"]

        E["Exit Recorder<br/>退出状态持久化"]

        RPC --> L
        L --> T
        R --> T
        R --> E
    end

    D <-->|"Create / Query / Subscribe"| RPC

    L --> C["runsc create"]
    C --> S["Sentry"]

    S -->|"退出"| K["Linux Kernel"]
    K -->|"wait4"| R

    E --> F[("Sandbox Bundle<br/>Exit Record")]
    E -.->|"Exit Notification"| D

    style OBS fill:#eff6ff,stroke:#2563eb,fill-opacity:0.14
    style R fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style T fill:#fef3c7,stroke:#d97706,color:#92400e
```

#### 5.3.1 Process Registry

维护当前所有受管理进程的信息。

例如：

|  PID | Sandbox ID | Attempt ID | 类型   |
| ---: | ---------- | ---------- | ------ |
| 1001 | sandbox-a  | attempt-01 | sentry |
| 1002 | sandbox-b  | attempt-02 | sentry |
| 1003 | sandbox-c  | attempt-03 | sentry |
| 2001 | sandbox-a  | attempt-01 | gofer  |
| 2002 | sandbox-b  | attempt-02 | gofer  |
| 3001 | sandbox-d  | attempt-04 | create |

Go 中可以抽象成：

```go
type Process struct {
    PID       int
    SandboxID string
    AttemptID string
    Kind      ProcessKind
    ExitFile  *os.File
}

type Supervisor struct {
    mu        sync.Mutex
    processes map[int]*Process
}
```

这里需要特别保留 `AttemptID`。

同一个 Sandbox ID 删除后可能重新创建。旧实例的迟到退出事件绝对不能覆盖新实例的记录。

当前 Restore Observer 已经通过每次创建独立的文件 inode 解决了类似问题，可以继续复用这个思路。

#### 5.3.2 Child Reaper

整个 Observer 可以统一回收所有子进程。

核心系统调用仍然是：

```go
pid, err := unix.Wait4(-1, &status, 0, nil)
```

其中 `-1` 表示等待任意符合条件的子进程。

假设三个 sentry 分别退出。

```mermaid
sequenceDiagram
    participant A as Sentry A
    participant B as Sentry B
    participant C as Sentry C
    participant K as Kernel
    participant O as Shared Observer
    participant F as Exit Records

    O->>K: wait4(-1)

    B->>K: exit 42
    K-->>O: PID 1002, status 42
    O->>F: 保存 sandbox-b = 42

    O->>K: wait4(-1)

    A->>K: exit 17
    K-->>O: PID 1001, status 17
    O->>F: 保存 sandbox-a = 17

    O->>K: wait4(-1)

    C->>K: exit 73
    K-->>O: PID 1003, status 73
    O->>F: 保存 sandbox-c = 73
```

这里不需要为每个 sentry 创建独立的监控线程，也不需要为每个 sentry 持有 pidfd。

实际实现还要处理当前没有子进程时的 `ECHILD`、`EINTR`、新进程注册以及并发退出等情况。

### 5.4 最需要注意的是并发创建和回收竞态

这是将当前 Observer 改为共享进程时，首先需要处理的工程问题。

现有代码在 [restore_process.go#L134-L161](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/restore_process.go#L134-L161) 中先执行：

```go
cmd.Run()
```

等 `runsc create` 退出后，再读取 sentry PID，随后进入 `wait4(-1)` 循环。

单实例下这样处理比较简单。

多个 sandbox 并发创建后，可能出现下面的竞态。

#### 5.4.1 竞态一：抢走 runsc create 的退出状态

```mermaid
sequenceDiagram
    participant L as Launcher
    participant R as Child Reaper
    participant K as Kernel
    participant C as runsc create

    L->>C: cmd.Start()
    L->>K: cmd.Wait()

    R->>K: wait4(-1)

    C->>K: exit 0

    K-->>R: 获得 create 退出状态
    K--xL: ECHILD

    Note over L,R: Launcher 误以为创建失败
```

因此，不能直接将现有的多个 `cmd.Run()` 和全局 `wait4(-1)` 循环并发使用。

需要统一协调子进程的创建和回收，明确每一份退出状态的消费者。

#### 5.4.2 竞态二：sentry 退出早于注册

```mermaid
sequenceDiagram
    participant L as Launcher
    participant S as Sentry
    participant R as Child Reaper
    participant T as Registry

    L->>S: 创建 sentry
    S->>R: 快速退出
    R->>T: 查询 PID 1001
    T-->>R: 尚未注册

    L->>T: 注册 PID 1001

    Note over R,T: 如果提前丢弃状态<br/>就会永远丢失此次退出事件
```

可以利用 `waitid(..., WNOWAIT)` 保留未消费的退出状态，协调注册完成后再正式回收，并确保不会阻塞其他实例的回收。

这里尤其要避免先回收未知 PID，再长期根据数字 PID 匹配迟到的注册请求，否则又会重新引入 PID 复用问题。

### 5.5 sandboxd 重启后怎么办？

共享 Observer 应该具有独立于 sandboxd 的生命周期。

例如部署成两个 systemd 服务。

```mermaid
flowchart TD
    SYSTEMD["systemd"]

    SYSTEMD --> D["sandboxd.service"]
    SYSTEMD --> O["sandboxd-supervisor.service"]

    D <-->|"Unix Domain Socket"| O

    O --> S1["Sentry A"]
    O --> S2["Sentry B"]
    O --> S3["Sentry C"]

    O --> F[("Exit Records")]

    D -.->|"恢复和查询"| F

    style D fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style O fill:#dcfce7,stroke:#16a34a,color:#166534
```

sandboxd 重启时：

```mermaid
sequenceDiagram
    participant D1 as sandboxd v1
    participant O as Shared Observer
    participant S as Sentry A
    participant D2 as sandboxd v2

    D1->>O: Create sandbox A
    O->>S: 创建并接管
    O-->>D1: Create 成功

    D1->>D1: daemon 重启

    Note over O,S: Observer 持续运行

    S-->>O: exit 42
    O->>O: 保存退出状态

    D2->>O: 重新建立连接
    D2->>O: 查询 sandbox A
    O-->>D2: 已退出，status 42

    Note over D2: 恢复退出状态
```

这样就不需要像现有 Restore Observer 那样，为每个 sandbox 单独创建 transient scope。

在非 systemd 或 Pod 部署环境中，也需要相应的独立生命周期管理机制。

### 5.6 这个方案最大的缺点：共享 Observer 成为单点故障

假设 Observer 自身发生崩溃。

```mermaid
flowchart TD
    O1["Shared Observer v1<br/>异常退出"]

    O1 -.-> S1["Sentry A"]
    O1 -.-> S2["Sentry B"]
    O1 -.-> S3["Sentry C"]

    INIT["PID 1 或其他祖先 Subreaper"]

    INIT -->|"接管"| S1
    INIT -->|"接管"| S2
    INIT -->|"接管"| S3

    O2["Shared Observer v2<br/>重新启动"]

    O2 -.->|"无法恢复父子关系"| S1
    O2 -.->|"无法恢复父子关系"| S2
    O2 -.->|"无法恢复父子关系"| S3

    style O1 fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style O2 fill:#fef3c7,stroke:#d97706,color:#92400e
```

即使 systemd 马上拉起新的 Observer，它也不能重新获得这些存量 sentry 的父进程身份。

这是 Linux 父子进程模型本身的限制。

#### 5.6.1 本机实验验证

我在 Linux 6.8 上使用真实子进程模拟了这个架构，连续运行了 10 次。

测试包含：

- 一个共享 Observer。
- 三个并发的模拟 `runsc create`。
- 三个模拟 sentry。
- 三个额外的辅助进程。
- 一个 sentry 在创建过程完成前就退出。
- Observer 异常退出后，新 Observer 尝试接管已有进程。

结果如下。

```text
One observer adopted three mock sentries.
A already exited.

Sandbox A -> exit 17
Sandbox C -> exit 73
Sandbox B -> exit 42

Reaped 3 additional helpers separately.

Replacement observer -> ECHILD for the old sentry.
The original ancestor reaped the old sentry.

All children reaped.
```

将以下代码保存为 `sandboxd-159-shared-observer.py`。

<details>
<summary>查看完整 Python 实验源码（152 行）</summary>

```python
#!/usr/bin/env python3
"""Run with python3 on Linux. No runsc, systemd, or root privileges required.

A small process-tree experiment, not an implementation of the sandboxd protocol.
The mock launchers run concurrently. To make ownership explicit, the observer
waits for this finite batch of launchers by PID before draining adopted children.
A production service needs to coordinate launches and reaping continuously.
"""

import ctypes
import os
import signal
import socket
import sys

PR_SET_CHILD_SUBREAPER = 36
CASES = {"A": 17, "B": 42, "C": 73}


def subreaper():
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err))


def spawn(fn, *args):
    pid = os.fork()
    if pid:
        return pid
    try:
        signal.alarm(10)
        fn(*args)
    except BaseException:
        import traceback
        traceback.print_exc()
        os._exit(1)
    os._exit(0)


def finish(pid, expected=0):
    child, status = os.waitpid(pid, 0)
    if child != pid or os.waitstatus_to_exitcode(status) != expected:
        raise RuntimeError(f"Unexpected child or status: {child}, {status}")


def sentry(gate, code):
    if gate is not None:
        os.read(gate, 1)
    os._exit(code)


def launcher(name, gate, channel):
    pid = spawn(sentry, gate, CASES[name])
    if name == "A":
        # Force A to be a zombie before its launcher reports its PID.
        os.waitid(os.P_PID, pid, os.WEXITED | os.WNOWAIT)
    spawn(os._exit, 0)  # Unrelated helper for this sandbox.
    channel.send(f"{name} {pid}".encode())


def observe(report, gates):
    subreaper()
    reader, writer = socket.socketpair(type=socket.SOCK_DGRAM)
    launchers = [spawn(launcher, k, gates[k], writer) for k in CASES]
    for pid in launchers:
        finish(pid)
    owners = {}
    for _ in CASES:
        name, number = reader.recv(128).decode().split()
        pid = int(number)
        info = os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
        if (info is not None) != (name == "A"):
            raise RuntimeError("Unexpected early child exit")
        owners[pid] = name
    print("One observer adopted three mock sentries. A already exited.", flush=True)
    helpers = 0
    while True:
        try:
            pid, status, _ = os.wait4(-1, 0)
        except ChildProcessError:
            break
        if pid in owners:
            name = owners.pop(pid)
            report.send(f"{name} {os.waitstatus_to_exitcode(status)}".encode())
        else:
            helpers += 1
    if owners or helpers != len(CASES):
        raise RuntimeError("Missing child statuses")
    print(f"Reaped {helpers} additional helpers separately.", flush=True)


def shared_test():
    gates = {name: os.pipe() for name in ("B", "C")}
    reader, writer = socket.socketpair(type=socket.SOCK_DGRAM)
    observer = spawn(observe, writer, {"A": None, **{k: p[0] for k, p in gates.items()}})
    for name in ("A", "C", "B"):
        if name in gates:
            os.write(gates[name][1], b"x")
        message = reader.recv(128).decode()
        if message != f"{name} {CASES[name]}":
            raise RuntimeError(f"Unexpected exit: {message}")
        print(f"Sandbox {name} -> exit {CASES[name]}", flush=True)
    finish(observer)
    for pair in gates.values():
        for fd in pair:
            os.close(fd)


def old_observer(channel, gate):
    subreaper()
    channel.send(str(spawn(sentry, gate, 21)).encode())
    # Exit while the sentry is still alive.


def replacement(pid):
    subreaper()
    try:
        os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
    except ChildProcessError:
        print("Replacement observer -> ECHILD for the old sentry.", flush=True)
        return
    raise RuntimeError("Unexpected parentage")


def restart_test():
    gate, release = os.pipe()
    reader, writer = socket.socketpair(type=socket.SOCK_DGRAM)
    old = spawn(old_observer, writer, gate)
    finish(old)
    pid = int(reader.recv(128))
    finish(spawn(replacement, pid))
    os.write(release, b"x")
    finish(pid, 21)
    os.close(gate)
    os.close(release)
    print("The original ancestor reaped the old sentry.", flush=True)


if __name__ == "__main__":
    if sys.platform != "linux":
        sys.exit("Linux is required.")
    signal.alarm(15)
    subreaper()  # The test harness is the fallback ancestor for orphan cleanup.
    shared_test()
    restart_test()
    try:
        os.waitpid(-1, os.WNOHANG)
    except ChildProcessError:
        print("All children reaped.")
    else:
        raise RuntimeError("Unexpected remaining child")
```

</details>

```bash
python3 sandboxd-159-shared-observer.py
```

这个实验验证了 Linux 的进程接管和回收机制。它使用模拟 launcher 和 sentry，尚未验证真实 runsc 集成、systemd 生命周期以及持续并发创建场景。

### 5.7 能不能进一步解决 Observer 单点故障？

可以考虑固定数量的 Observer 分片。

```mermaid
flowchart TD
    D["sandboxd"]

    D --> H["按 Sandbox ID 分配"]

    H --> O1["Observer 0"]
    H --> O2["Observer 1"]
    H --> O3["Observer 2"]
    H --> O4["Observer 3"]

    O1 --> S1["Sandbox 1-250"]
    O2 --> S2["Sandbox 251-500"]
    O3 --> S3["Sandbox 501-750"]
    O4 --> S4["Sandbox 751-1000"]

    style O1 fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style O2 fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style O3 fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style O4 fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
```

以 1000 个 sandbox 为例，假设分配均匀。

| 方案              | Observer 数量 | 单个 Observer 崩溃影响范围 |
| ----------------- | ------------: | -------------------------: |
| 每个 sandbox 独立 |          1000 |               1 个 sandbox |
| 全局共享          |             1 |            1000 个 sandbox |
| 固定 4 个分片     |             4 |          约 250 个 sandbox |
| 固定 16 个分片    |            16 |           约 63 个 sandbox |

这里的影响范围指丢失父进程退出观察能力，sentry 本身仍有可能继续运行。

分片可以缩小故障范围，但无法恢复已经丢失的父子关系。

### 5.8 最终我推荐的架构

结合前面讨论的 pidfd、pidfs 和 Observer，我会考虑下面的设计。

```mermaid
flowchart TD
    subgraph D["sandboxd"]
        M["Sandbox Manager"]
        H["runsc Handler"]
        W["Exit Monitor"]

        M --> H
        H --> W
    end

    subgraph O["Shared Sentry Supervisor"]
        L["Launcher"]
        R["Child Reaper"]
        T["Process Registry"]

        L --> T
        R --> T
    end

    subgraph RUNTIME["gVisor Runtime"]
        S1["Sentry A"]
        S2["Sentry B"]
        SN["Sentry N"]
    end

    H -->|"Create"| L
    L -->|"runsc create"| RUNTIME

    W <-->|"Guest Wait RPC"| RUNTIME

    RUNTIME -->|"wait4"| R
    R --> F[("Exit Records")]

    F --> W

    W --> Q{"Guest 和 Observer<br/>均无法提供结果？"}

    Q -->|"是"| P["pidfd / pidfs<br/>异常恢复兜底"]
    Q -->|"否"| E["Persist Exit Status"]

    P -->|"确认已退出"| E
    P -->|"无法确认"| RETRY["Retry"]

    style O fill:#eff6ff,stroke:#2563eb,fill-opacity:0.14
    style P fill:#fef3c7,stroke:#d97706,color:#92400e
    style E fill:#dcfce7,stroke:#16a34a,color:#166534
```

三个层次各自承担不同职责。

| 优先级 | 机制 | 职责 |
| --- | --- | --- |
| 第一层 | Guest Wait RPC | 获取真实 Guest 退出状态 |
| 第二层 | Shared Observer | 获取真实 sentry 退出状态，回收僵尸进程，支持 daemon 重启 |
| 第三层 | pidfd + pidfs | Observer 异常死亡、历史实例等场景的恢复兜底 |

第三层需要能够确认 Observer 已失效，并处理遗留的空退出记录，这部分需要扩展 PR #159 当前的逻辑。

---

**我的建议是，从一个共享 Observer 开始验证，保留 PR #159 作为异常恢复机制。**

这样可以同时获得较低的常驻资源开销、准确的宿主机退出状态、可靠的僵尸进程回收，以及跨 sandboxd 重启的观察能力。

从整个 sandboxd 的长期架构来看，共享 Observer 还可以逐步承担其他需要跨 daemon 生命周期管理的宿主机子进程，前提是这些进程的创建和回收职责也能够统一协调。

## 第 6 章 sandboxd 作为 Subreaper 的职责与限制

**可以。实际上，直接让 sandboxd 自己作为 Subreaper，是这几种方案中进程架构最简单的一种。**

它可以做到：

- 无需额外的 Observer 进程。
- 无需额外的 Observer RPC 通信。
- 直接回收 sentry 僵尸进程。
- 直接获取 sentry 的真实宿主机退出状态。
- 在 sandboxd 持续运行期间，不依赖 pidfd 和 pidfs 来判断所接管的 sentry 是否退出。

但它有两个需要解决的核心问题，**Go 子进程的回收冲突，以及 sandboxd 自身重启后的父子关系丢失。**

---

### 6.1 让 sandboxd 自己成为 Subreaper

在 sandboxd 初始化阶段，也就是创建任何 runtime 子进程之前，执行：

```go
if err := unix.Prctl(
    unix.PR_SET_CHILD_SUBREAPER,
    1, 0, 0, 0,
); err != nil {
    return fmt.Errorf("set child subreaper: %w", err)
}
```

然后继续使用现有的 `runsc create` 调用方式。

#### 6.1.1 创建阶段

```mermaid
flowchart TD
    D["sandboxd<br/>PID 100<br/>Subreaper"]

    D --> R1["runsc create<br/>PID 201"]
    D --> R2["runsc create<br/>PID 202"]
    D --> R3["runsc create<br/>PID 203"]

    R1 --> S1["Sentry A<br/>PID 301"]
    R2 --> S2["Sentry B<br/>PID 302"]
    R3 --> S3["Sentry C<br/>PID 303"]

    R1 --> G1["Gofer A"]
    R2 --> G2["Gofer B"]
    R3 --> G3["Gofer C"]

    style D fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style R1 fill:#fef3c7,stroke:#d97706,color:#92400e
    style R2 fill:#fef3c7,stroke:#d97706,color:#92400e
    style R3 fill:#fef3c7,stroke:#d97706,color:#92400e
```

#### 6.1.2 runsc create 退出后

Linux 内核自动将这些孤儿进程交给最近的存活祖先 Subreaper。

```mermaid
flowchart TD
    D["sandboxd<br/>PID 100<br/>Subreaper"]

    D --> S1["Sentry A<br/>PID 301"]
    D --> S2["Sentry B<br/>PID 302"]
    D --> S3["Sentry C<br/>PID 303"]

    D --> G1["Gofer A"]
    D --> G2["Gofer B"]
    D --> G3["Gofer C"]

    style D fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style S1 fill:#dcfce7,stroke:#16a34a,color:#166534
    style S2 fill:#dcfce7,stroke:#16a34a,color:#166534
    style S3 fill:#dcfce7,stroke:#16a34a,color:#166534
```

此时 sandboxd 就是这些 sentry 的直接父进程，可以调用 `wait4()` 获取退出状态。

这是 Linux 原生支持的机制，详见 [PR_SET_CHILD_SUBREAPER](https://man7.org/linux/man-pages/man2/PR_SET_CHILD_SUBREAPER.2const.html)。

### 6.2 退出监控架构可以进一步简化

将 Observer 的逻辑直接放进 sandboxd 内部。

```mermaid
flowchart TD
    subgraph D["sandboxd 进程"]
        M["Sandbox Manager"]
        H["runsc Handler"]
        W["Guest Wait Monitor"]
        R["Child Reaper"]
        T["Process Registry"]
        E["Exit 状态管理"]

        M --> H
        H --> W
        H --> T
        R --> T
        T --> E
        W --> E
    end

    H -->|"exec"| C["runsc create"]
    C -->|"创建"| S["Sentry"]

    W <-->|"Wait RPC"| S

    S -->|"退出"| K["Linux Kernel"]
    K -->|"wait4"| R

    E --> DB[("持久化 Sandbox 状态")]

    style D fill:#eff6ff,stroke:#2563eb,fill-opacity:0.14
    style R fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style E fill:#dcfce7,stroke:#16a34a,color:#166534
```

有两条独立的退出观察路径。

| 路径           | 获取的信息            | 用途              |
| -------------- | --------------------- | ----------------- |
| Guest Wait RPC | Guest Init 退出状态   | `EXITED`          |
| `wait4()`      | sentry 宿主机退出状态 | `RUNTIME_STOPPED` |

即使控制 socket 突然断开，也可以从内核获得真实的 sentry 退出状态。

```mermaid
sequenceDiagram
    participant W as Guest Wait
    participant R as Child Reaper
    participant K as Linux Kernel
    participant S as Sentry
    participant M as Sandbox Manager

    W->>S: Wait RPC
    R->>K: wait4(sentryPID)

    S->>K: 被 SIGKILL
    S--xW: Control Connection 丢失

    K-->>R: WaitStatus = SIGKILL
    R->>M: 保存宿主机退出状态 137

    W->>M: Guest Wait 失败

    Note over M: RUNTIME_STOPPED / 137
```

相比 PR #159 当前只能确认进程消失并使用兜底退出码 255，这里能够获取更准确的信息。

当然，已有的 cgroup OOM 证据仍然应该保留最高优先级。

### 6.3 第一个问题：Go 的子进程回收冲突

这个问题非常现实。

我重新看了现有 Restore Observer 的源码，发现作者已经在注释中特别提到了这一点。

[restore_process.go#L86-L89](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/restore_process.go#L86-L89)

```go
// Only this process
// becomes a subreaper, so it cannot consume any of sandboxd's other children.
```

当前独立 Observer 有意将子进程回收限制在自己的进程范围内。

因为 sandboxd 内部还有大量其他子进程。

```mermaid
flowchart TD
    D["sandboxd"]

    D --> R["runsc create"]
    D --> K["Kata Shim"]
    D --> F["Firecracker VMM"]
    D --> V["virtiofsd"]
    D --> U["runc Shim"]
    D --> S["Sentry"]
    D --> G["Gofer"]

    D --> W["全局 wait4 -1"]

    W -.->|"可能抢走退出状态"| R
    W -.->|"可能抢走退出状态"| K
    W -.->|"可能抢走退出状态"| F
    W -.->|"可能抢走退出状态"| V
    W -.->|"可能抢走退出状态"| U

    style W fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style S fill:#dcfce7,stroke:#16a34a,color:#166534
    style G fill:#dcfce7,stroke:#16a34a,color:#166534
```

例如现有代码中：

- [runsc create](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runsc/client.go#L205-L209) 使用 `cmd.Run()`。
- [Firecracker VMM](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/firecracker/handler.go#L1349-L1378) 使用 `command.Wait()`。
- [runc shim](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/pkg/runtime/runc/handler.go#L302-L311) 使用 `cmd.Wait()`。

如果直接增加一个全局回收 goroutine：

```go
go func() {
    for {
        var status unix.WaitStatus
        pid, err := unix.Wait4(-1, &status, 0, nil)
        // ...
    }
}()
```

就可能发生退出状态竞争。

```mermaid
sequenceDiagram
    participant C as Go exec.Cmd
    participant R as Global Reaper
    participant K as Linux Kernel
    participant P as runsc create

    C->>P: cmd.Start()
    R->>K: wait4(-1)

    P->>K: exit 0

    K-->>R: PID + status 0

    C->>K: cmd.Wait()
    K--xC: ECHILD

    Note over C: 实际创建成功<br/>但 Go 收到等待错误
```

#### 6.3.1 如何解决？

一个相对容易落地的办法是，针对已经确认接管的 sentry 使用指定 PID 等待。

```go
func waitSentry(pid int) (unix.WaitStatus, error) {
    for {
        var status unix.WaitStatus

        _, err := unix.Wait4(pid, &status, 0, nil)
        if errors.Is(err, unix.EINTR) {
            continue
        }

        return status, err
    }
}
```

```mermaid
flowchart TD
    subgraph D["sandboxd"]
        A["exec.Cmd.Wait"]
        B["wait4 PID 301"]
        C["wait4 PID 302"]
        E["wait4 PID 303"]
    end

    A --> R["runsc create"]
    B --> S1["Sentry A"]
    C --> S2["Sentry B"]
    E --> S3["Sentry C"]

    style B fill:#dcfce7,stroke:#16a34a,color:#166534
    style C fill:#dcfce7,stroke:#16a34a,color:#166534
    style E fill:#dcfce7,stroke:#16a34a,color:#166534
```

这样可以避免抢走 `exec.Cmd` 管理的子进程退出状态。

不过仍然需要解决两个问题：

- sandboxd 成为 Subreaper 后，还需要回收 gofer 等其他被接管的孤儿进程。
- 大量 goroutine 阻塞在 `wait4()` 系统调用上可能带来大量 OS 线程，需要考虑统一事件处理机制。

因此，生产实现需要一个协调所有子进程回收职责的模块。

### 6.4 第二个问题：sandboxd 重启后怎么办？

**这是直接使用 sandboxd 作为 Subreaper 最大的架构限制。**

#### 6.4.1 sandboxd 正常运行时

```mermaid
flowchart TD
    I["systemd / PID 1"]
    D["sandboxd v1<br/>Subreaper"]
    A["Sentry A"]
    B["Sentry B"]
    C["Sentry C"]

    I --> D
    D --> A
    D --> B
    D --> C

    style D fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
```

#### 6.4.2 sandboxd 崩溃后

假设 sentry 在独立的 cgroup 中继续运行。

```mermaid
flowchart TD
    I["systemd / PID 1<br/>或其他祖先 Subreaper"]

    D1["sandboxd v1<br/>已退出"]
    D2["sandboxd v2<br/>新的 Subreaper"]

    A["Sentry A"]
    B["Sentry B"]
    C["Sentry C"]

    I -.-> D1
    I --> D2
    I --> A
    I --> B
    I --> C

    D2 -.->|"wait4 返回 ECHILD"| A
    D2 -.->|"wait4 返回 ECHILD"| B
    D2 -.->|"wait4 返回 ECHILD"| C

    style D1 fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style D2 fill:#fef3c7,stroke:#d97706,color:#92400e
```

新的 sandboxd 即使重新设置 `PR_SET_CHILD_SUBREAPER`，也无法重新获得这些已有 sentry 的父进程身份。

它仍然可以通过 Control RPC 管理存活的 sentry，也可以通过 pidfd 观察退出，但无法直接通过 `wait4()` 获取这些进程的退出状态。

#### 6.4.3 更严重的是 daemon 离线期间发生退出

```mermaid
sequenceDiagram
    participant D1 as sandboxd v1
    participant S as Sentry
    participant K as Kernel / PID 1
    participant D2 as sandboxd v2

    D1->>S: 启动 sandbox
    D1->>K: 注册为 Subreaper

    D1->>D1: 崩溃退出

    K->>S: 重新指定父进程

    rect rgba(220, 38, 38, 0.09)
        S->>K: exit 73
        K->>K: 由新父进程回收
        Note over K: 原退出状态已被消费
    end

    D2->>K: 设置 Subreaper
    D2->>K: wait4(旧 PID)
    K--xD2: ECHILD

    D2->>K: pidfd_open(旧 PID)
    K--xD2: ESRCH

    Note over D2: 能确认 sentry 已退出<br/>无法恢复退出码 73
```

这时候 PR #159 可以帮助我们确认 sentry 已经退出，但通常只能返回 `RUNTIME_STOPPED / 255`。

### 6.5 这个问题在 sandboxd 中已经有明确的 E2E 用例

我查了当前仓库的测试。

[test/e2e/e2e-run.sh#L2903-L2921](https://github.com/inclusionAI/sandboxd/blob/f69b41a9612aa6c67617639f614a0ea1435e2936/test/e2e/e2e-run.sh#L2903-L2921)

现有测试专门验证了下面的场景。

```mermaid
sequenceDiagram
    participant T as E2E Test
    participant D as sandboxd
    participant O as Restore Observer
    participant S as Restored Sentry

    T->>D: Restore
    D->>O: 创建独立 Observer
    O->>S: 创建并接管 sentry

    T->>D: SIGKILL
    Note over D: 阻止 daemon 立即重启

    T->>S: 允许 Guest 退出
    S-->>O: exit 73
    O->>O: 持久化退出状态

    T->>D: 允许重新启动
    T->>D: 查询退出状态

    D-->>T: RUNTIME_STOPPED / 73
```

最终断言是：

```bash
assert_inspected_exit \
    "${target}" \
    SANDBOX_EXIT_REASON_RUNTIME_STOPPED \
    73
```

如果直接删除 Restore Observer，完全依靠 sandboxd 自己作为 Subreaper，在没有其他持久化退出状态来源的情况下，这个测试就无法继续满足。

这是已有的产品行为约束。

### 6.6 我做了一个 Go 实验

为了验证前面的两个问题，我使用 sandboxd 对应的 Go 1.25.5，在本机 Linux 6.8 上编写了一个独立实验。

连续运行了 10 次，结果一致。

| 实验                                    | 结果                       |
| --------------------------------------- | -------------------------- |
| sandboxd 作为 Subreaper 接管模拟 sentry | 成功                       |
| `wait4(sentryPID)` 获取退出码           | 73                         |
| 同时使用普通 `Cmd.Wait()`               | 正常返回 0                 |
| 全局 `wait4(-1)` 抢先回收普通子进程     | `Cmd.Wait()` 返回 `ECHILD` |
| 新 daemon 尝试接管旧 sentry             | `ECHILD`                   |
| 实验结束后的残留子进程                  | 0                          |

实际输出：

```text
1. Targeted wait4(sentryPID) got exit 73,
   independent Cmd.Wait got exit 0

2. wait4(-1) consumed the direct child's exit 0,
   Cmd.Wait returned waitid: no child processes

3. New daemon cannot wait for the still-live old sentry:
   ECHILD
```

将以下代码保存为 `sandboxd-159-subreaper.go`。

<details>
<summary>查看完整 Go 实验源码（145 行）</summary>

```go
//go:build linux

// Run with "go run sandboxd-159-subreaper.go" on Linux.
// Uses only this program's own processes. No sandboxd, runsc, or systemd required.
// The test harness is an ancestor subreaper to collect orphans after daemon exit.
package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func require(ok bool, message string) {
	if !ok {
		panic(message)
	}
}

func enableSubreaper() {
	const prSetChildSubreaper = 36
	_, _, errno := syscall.Syscall6(syscall.SYS_PRCTL, prSetChildSubreaper, 1, 0, 0, 0, 0)
	if errno != 0 {
		panic(errno)
	}
}

func wait(pid int, flags int) (int, syscall.WaitStatus, error) {
	var status syscall.WaitStatus
	for {
		child, err := syscall.Wait4(pid, &status, flags, nil)
		if err != syscall.EINTR {
			return child, status, err
		}
	}
}

func mock(role string, args ...string) *exec.Cmd {
	exe, err := os.Executable()
	check(err)
	return exec.Command(exe, append([]string{role}, args...)...)
}

func number(s string) int {
	n, err := strconv.Atoi(strings.TrimSpace(s))
	check(err)
	require(n > 0, "invalid PID")
	return n
}

// The subprocess reports the mock sentry PID before it exits. The pipe keeps the
// sentry alive so that the parentage tests cannot race its termination.
func launch(role string, gate *os.File) int {
	cmd := mock(role)
	cmd.ExtraFiles = []*os.File{gate}
	data, err := cmd.Output()
	check(err)
	pid := number(string(data))
	child, _, err := wait(pid, syscall.WNOHANG)
	check(err)
	require(child == 0, "expected a live adopted child")
	return pid
}

func collect(pid int, release *os.File) {
	check(release.Close())
	child, status, err := wait(pid, 0)
	check(err)
	require(child == pid && status.Exited() && status.ExitStatus() == 73, "wrong status")
}

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "sentry":
			_, err := io.Copy(io.Discard, os.NewFile(3, "gate"))
			check(err)
			os.Exit(73)
		case "create":
			child := mock("sentry")
			child.ExtraFiles = []*os.File{os.NewFile(3, "gate")}
			check(child.Start())
			fmt.Println(child.Process.Pid)
			// Simulate the launcher exiting without waiting for the sentry.
		case "daemon1":
			enableSubreaper()
			fmt.Println(launch("create", os.NewFile(3, "gate")))
		case "daemon2":
			enableSubreaper()
			_, _, err := wait(number(os.Args[2]), syscall.WNOHANG)
			require(errors.Is(err, syscall.ECHILD), "replacement unexpectedly acquired parentage")
			fmt.Println("3. New daemon cannot wait for the still-live old sentry: ECHILD")
		default:
			panic("unknown test role")
		}
		return
	}

	enableSubreaper()

	// Keep the direct child's exit status for os/exec.
	reader, writer, err := os.Pipe()
	check(err)
	pid := launch("create", reader)
	check(reader.Close())
	other := exec.Command("/bin/true")
	check(other.Start())
	collect(pid, writer)
	check(other.Wait())
	fmt.Println("1. Targeted wait4(sentryPID) got exit 73, independent Cmd.Wait got exit 0")

	// Force the ordering in which an indiscriminate reaper wins the race.
	other = exec.Command("/bin/true")
	check(other.Start())
	child, status, err := wait(-1, 0)
	check(err)
	require(child == other.Process.Pid && status.ExitStatus() == 0, "wrong direct child")
	err = other.Wait()
	require(errors.Is(err, syscall.ECHILD), "expected ECHILD from Cmd.Wait")
	fmt.Printf("2. wait4(-1) consumed the direct child's exit 0, Cmd.Wait returned %v\n", err)

	// The old daemon exits. Its surviving child moves to the harness.
	reader, writer, err = os.Pipe()
	check(err)
	pid = launch("daemon1", reader)
	check(reader.Close())
	next := mock("daemon2", strconv.Itoa(pid))
	next.Stdout, next.Stderr = os.Stdout, os.Stderr
	check(next.Run())
	collect(pid, writer)
	_, _, err = wait(-1, syscall.WNOHANG)
	require(errors.Is(err, syscall.ECHILD), "unreaped child")
	fmt.Println("   Ancestor collected exit 73. All test children reaped.")
}
```

</details>

```bash
go run sandboxd-159-subreaper.go
```

实验使用真实 Linux 进程模拟了进程创建、接管和回收，没有修改 sandboxd，也没有运行真实 gVisor E2E。

### 6.7 将前面讨论的四种方案放在一起比较

| 能力 | PR #159 | 独立 Observer | 共享 Observer | sandboxd Subreaper |
| --- | --- | --- | --- | --- |
| 额外常驻进程 | 0 | N | 1 | **0** |
| 主动回收 sentry 僵尸 | ❌ | ✅ | ✅ | ✅ |
| 获取 sentry 真实退出状态 | ❌ | ✅ | ✅ | ✅ |
| 持续运行期间避免 PID 复用 | 依赖身份验证 | ✅ | ✅ | ✅ |
| 跨 daemon 重启保留观察能力 | 重新检查 | ✅ | ✅ | ❌ |
| daemon 离线时保存退出码 | ❌ | ✅ | ✅ | ❌ |
| 与 Go `Cmd.Wait` 回收冲突 | 无 | 隔离 | 需要协调 | 需要全局协调 |
| 额外跨进程通信 | 无 | 少量 | 需要 | 无 |
| 对其他 runtime 的影响 | 小 | 小 | 可隔离 | 较大 |

表中 Observer 的跨重启能力以 Observer 自身持续存活或已经完成退出记录为前提。

### 6.8 我的架构建议

如果沿着你的思路继续演进，我会考虑一种更贴合当前 sandboxd 的混合架构。

```mermaid
flowchart TD
    subgraph D["sandboxd Subreaper"]
        M["Sandbox Manager"]
        H["runsc Handler"]
        R["Child Reaper"]
        W["Guest Wait Monitor"]
        E["Exit 状态管理"]

        M --> H
        H --> W
        R --> E
        W --> E
    end

    H -->|"普通 Start"| A["runsc create"]
    A --> S1["Sentry A"]
    S1 -->|"wait4"| R

    H -->|"Restore"| O["独立 Restore Observer"]
    O --> S2["Sentry B"]
    S2 -->|"wait4"| O
    O --> F[("Exit Record")]
    F --> E

    W <-->|"Wait RPC"| S1
    W <-->|"Wait RPC"| S2

    E --> Q{"是否缺少退出状态？"}
    Q -->|"是"| P["PR 159<br/>pidfd + pidfs 兜底"]
    Q -->|"否"| DB[("持久化状态")]

    P -->|"确认退出"| DB

    style D fill:#eff6ff,stroke:#2563eb,fill-opacity:0.14
    style O fill:#dcfce7,stroke:#16a34a,color:#166534
    style P fill:#fef3c7,stroke:#d97706,color:#92400e
```

- **普通 Start** 使用 sandboxd 自身的 Subreaper 能力，提高控制连接丢失时获取真实退出状态的能力。
- **Restore** 保留独立 Observer，满足现有跨 daemon 重启的退出状态保证。
- **重启恢复** 保留 PR #159 的 pidfd 和 pidfs 检查，处理已经失去父子关系的存量 sandbox。

不过，如果普通 Start 也要求在 sandboxd 崩溃期间完整保存 sentry 的退出码，那么我仍然更倾向于上一轮讨论的共享 Observer。

---

**最终，决定架构选择的关键是 sandboxd 和 sandbox 的生命周期是否独立。**

如果允许 sandboxd 崩溃期间丢失准确的宿主机退出码，那么让 sandboxd 自己成为 Subreaper 是很合理的方案。

如果要求 sandboxd 随时可以被 SIGKILL、升级、重启，且期间发生的 sentry 退出也必须保留准确的退出状态，就需要一个生命周期独立于 sandboxd 的状态收集机制。共享 Observer 正好可以承担这个职责。

## 第 7 章 子进程回收器与 Go `exec.Cmd.Wait()` 的分工

解决这个冲突的核心原则是，**每个子进程的退出状态只能有一个明确的回收者（Owner）。**

对于 sandboxd，我最推荐的方案是：

**`SIGCHLD` + 子进程注册表 + `wait4(pid, WNOHANG)`，保留现有的 `exec.Cmd.Wait()`。**

如果考虑大规模 sandbox 场景，还可以进一步优化成 `pidfd + epoll`。

我们逐步分析。

### 7.1 为什么 `wait4(-1)` 和 `Cmd.Wait()` 会冲突？

先看 Go 1.25.5 的实现。

[exec.Cmd.Wait() 源码](https://github.com/golang/go/blob/go1.25.5/src/os/exec/exec.go#L914-L950) 最终会调用：

```go
state, err := c.Process.Wait()
```

在 Linux 上，Go 根据内核支持情况选择：

```go
waitid(P_PIDFD, pidfd, ..., WEXITED)
```

或者：

```go
wait4(pid, ..., 0, ...)
```

参考 [Go pidfd_linux.go](https://github.com/golang/go/blob/go1.25.5/src/os/pidfd_linux.go#L82-L124)。

它们与 `wait4(-1)` 都会消费内核保存的子进程退出状态。

```mermaid
flowchart TD
    subgraph D["sandboxd"]
        A["exec.Cmd.Wait()"]
        B["Global Reaper"]
    end

    subgraph K["Linux Kernel"]
        W1["waitid P_PIDFD<br/>或 wait4 指定 PID"]
        W2["wait4 -1"]
        Z["Zombie Process<br/>PID 1234<br/>Exit Status 42"]
    end

    A --> W1
    B --> W2

    W1 -->|"竞争回收"| Z
    W2 -->|"竞争回收"| Z

    Z --> C{"谁先消费退出状态？"}

    C -->|"Cmd.Wait"| R1["正常返回 42"]
    C -->|"Global Reaper"| R2["Cmd.Wait 返回 ECHILD"]

    style Z fill:#fef3c7,stroke:#d97706,color:#92400e
    style R1 fill:#dcfce7,stroke:#16a34a,color:#166534
    style R2 fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

这里有一个容易误解的地方。

**即使 Go 内部已经使用 pidfd，也无法避免这个冲突。**

pidfd 解决进程身份问题，内核仍然只提供一份可以被消费的退出状态。

---

### 7.2 有哪些解决方案？

| 方案 | 保留 `Cmd.Wait()` | 兼容旧内核 | 大规模性能 | 实现复杂度 |
| --- | --- | --- | --- | --- |
| 全局 `wait4(-1)` 统一接管 | ❌ 需要重构 | 高 | 高 | 高 |
| 全局加 Mutex | 无法单独解决 | 高 | 低 | 中 |
| `waitid(WNOWAIT)` 预检查 | 有条件 | 高 | 取决于实现 | 高 |
| **SIGCHLD + 指定 PID 回收** | ✅ | 高 | 中 | 中 |
| **pidfd + epoll** | ✅ | 依赖 pidfd | 高 | 中 |
| 独立 Observer 进程 | ✅ | 高 | 取决于部署 | 中 |

我会优先考虑第四和第五种方案。

### 7.3 方案一：SIGCHLD + 指定 PID 回收

#### 7.3.1 先划分子进程的所有权

sandboxd 中的子进程可以划分为两类。

```mermaid
flowchart TD
    D["sandboxd<br/>Subreaper"]

    subgraph DIRECT["直接创建的子进程"]
        A["runsc create"]
        B["Firecracker VMM"]
        C["runc shim"]
        E["virtiofsd"]
    end

    subgraph ADOPT["Subreaper 接管的子进程"]
        S1["Sentry A"]
        S2["Sentry B"]
        G1["Gofer A"]
        G2["Gofer B"]
    end

    D --> DIRECT
    D --> ADOPT

    DIRECT --> W1["exec.Cmd.Wait()"]
    ADOPT --> W2["Child Reaper<br/>wait4 指定 PID"]

    style DIRECT fill:#eff6ff,stroke:#2563eb,fill-opacity:0.14
    style ADOPT fill:#f0fdf4,stroke:#16a34a,fill-opacity:0.14
    style W1 fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style W2 fill:#dcfce7,stroke:#16a34a,color:#166534
```

| 进程            | 创建者       | 退出状态回收者        |
| --------------- | ------------ | --------------------- |
| runsc create    | sandboxd     | `exec.Cmd.Wait()`     |
| Firecracker VMM | sandboxd     | `exec.Cmd.Wait()`     |
| runc shim       | sandboxd     | `exec.Cmd.Wait()`     |
| Sentry          | runsc create | sandboxd Child Reaper |
| Gofer           | runsc create | sandboxd Child Reaper |

两类回收者各自只等待自己负责的 PID。

这样原有的 `exec.Cmd.Run()`、`exec.Cmd.Wait()` 和 `exec.Cmd.CombinedOutput()` 都可以继续使用。

#### 7.3.2 维护一个接管进程注册表

例如：

```go
type AdoptedProcess struct {
    PID       int
    SandboxID string
    AttemptID string
    Kind      ProcessKind
}

type ChildReaper struct {
    children map[int]*AdoptedProcess
    sigchld  chan os.Signal
}
```

注册表中只存放已经确认由 Subreaper 接管、且没有其他等待者负责的进程。

| PID | Sandbox ID | 类型   | 回收者      |
| --: | ---------- | ------ | ----------- |
| 301 | sandbox-a  | sentry | ChildReaper |
| 302 | sandbox-b  | sentry | ChildReaper |
| 303 | sandbox-c  | sentry | ChildReaper |
| 401 | sandbox-a  | gofer  | ChildReaper |
| 402 | sandbox-b  | gofer  | ChildReaper |

`exec.Cmd` 创建并负责等待的进程不会进入这张表。

#### 7.3.3 使用 SIGCHLD 触发回收

Linux 在子进程退出时会通知父进程。

Go 中可以通过 `os/signal` 接收。

```go
sigchld := make(chan os.Signal, 1)

signal.Notify(sigchld, syscall.SIGCHLD)
```

架构如下。

```mermaid
flowchart TD
    S1["Sentry A 退出"]
    S2["Sentry B 退出"]
    C["普通 exec.Cmd 退出"]

    S1 --> K["Linux Kernel"]
    S2 --> K
    C --> K

    K -->|"SIGCHLD"| SIG["signal.Notify"]

    SIG --> R["Child Reaper"]

    R --> T["Adopted Process Registry"]

    T --> W1["wait4 301 WNOHANG"]
    T --> W2["wait4 302 WNOHANG"]
    T --> W3["wait4 303 WNOHANG"]

    W1 --> E1["回收 Sentry A"]
    W2 --> E2["回收 Sentry B"]
    W3 --> E3["仍在运行"]

    C -.->|"独立等待"| G["exec.Cmd.Wait()"]

    style R fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style E1 fill:#dcfce7,stroke:#16a34a,color:#166534
    style E2 fill:#dcfce7,stroke:#16a34a,color:#166534
```

即使普通 `exec.Cmd` 退出也触发了 SIGCHLD，Child Reaper 只检查注册表中的 PID，因此不会消费普通命令的退出状态。

#### 7.3.4 核心回收代码

下面是简化后的实现，假设注册和回收由同一个事件循环串行处理。

```go
func (r *ChildReaper) reap(pid int) {
    child, ok := r.children[pid]
    if !ok || pid <= 0 {
        return
    }

    for {
        var status unix.WaitStatus

        got, err := unix.Wait4(
            pid,
            &status,
            unix.WNOHANG,
            nil,
        )

        if errors.Is(err, unix.EINTR) {
            continue
        }

        if err != nil {
            r.handleWaitError(child, err)
            return
        }

        if got == 0 {
            // Child is still running.
            return
        }

        delete(r.children, pid)

        r.publishExit(child, status)
        return
    }
}
```

事件循环：

```go
func (r *ChildReaper) run(ctx context.Context) {
    for {
        select {
        case <-ctx.Done():
            return

        case child := <-r.registerCh:
            r.children[child.PID] = child

            // Handle exits before registration.
            r.reap(child.PID)

        case <-r.sigchld:
            for pid := range r.children {
                r.reap(pid)
            }
        }
    }
}
```

这里有三个关键点：

- 使用指定的正数 PID，避免误回收其他进程。
- 使用 `WNOHANG`，避免因为某个存活的进程阻塞整个事件循环。
- 注册完成后立即检查一次，处理提前退出的进程。

实际实现还需要拒绝重复注册、校验创建实例身份，以及对 `ECHILD` 单独处理。`ECHILD` 表示等待关系出了问题，不能当作成功退出。

### 7.4 怎么解决 sentry 在注册之前就退出的竞态？

这是这个方案非常有意思的地方。

假设 sentry 创建后立即退出。

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant R as runsc create
    participant S as Sentry
    participant K as Kernel
    participant C as Child Reaper

    D->>R: Create
    R->>S: 创建 sentry
    R-->>D: Create 完成

    S->>K: exit 73
    K-->>C: SIGCHLD

    C->>C: 检查注册表
    Note over C: 此时尚未注册 PID 301

    Note over K: PID 301 保留为 Zombie<br/>退出状态 73 仍然存在

    D->>D: 读取 runsc state
    D->>C: Register PID 301

    C->>K: wait4(301, WNOHANG)
    K-->>C: PID 301, status 73

    Note over C: 成功获取提前退出的状态
```

在正常的 Linux 子进程等待语义下，只要没有其他回收者提前消费退出状态，僵尸进程就会保留 PID 和退出状态。

因此，注册时主动补查一次即可处理这个时间窗口。

另外，`SIGCHLD` 是普通信号，多个信号可能合并，不能假设一次信号就对应一个退出事件。

例如 100 个 sandbox 同时退出，可能只收到少量 SIGCHLD 通知。因此每次唤醒需要检查所有登记的子进程。

参考 [Linux signal(7)](https://man7.org/linux/man-pages/man7/signal.7.html) 和 [wait(2)](https://man7.org/linux/man-pages/man2/wait.2.html)。

### 7.5 能不能用 `waitid(WNOWAIT)` 优化？

可能会想到下面这种实现。

```go
unix.Waitid(
    unix.P_ALL,
    0,
    &info,
    unix.WEXITED |
        unix.WNOHANG |
        unix.WNOWAIT,
    nil,
)
```

先查看哪个进程退出了，暂时不回收。

然后判断 PID 是否归 Child Reaper 管理。

```mermaid
flowchart TD
    A["SIGCHLD"]
    B["waitid P_ALL + WNOWAIT"]
    C{"PID 在注册表中？"}

    A --> B --> C

    C -->|"是"| D["wait4 指定 PID<br/>消费退出状态"]
    C -->|"否"| E["留给 exec.Cmd.Wait"]

    D --> F["继续检查"]
    E --> F

    F --> B

    style E fill:#fef3c7,stroke:#d97706,color:#92400e
```

看起来很优雅，但这里有一个问题。

**`WNOWAIT` 没有提供遍历所有已退出子进程的游标。**

假设存在两个僵尸进程：

| PID | Owner             | Exit Code |
| --: | ----------------- | --------: |
| 101 | `exec.Cmd.Wait()` |        17 |
| 302 | Child Reaper      |        42 |

如果 PID 101 尚未被 `Cmd.Wait()` 回收，连续调用 `waitid(P_ALL, WNOWAIT)` 可能一直返回 PID 101。

我在本机做了实验，两个子进程都已经成为僵尸，连续调用四次的结果为：

```text
Repeated waitid(P_ALL, WNOWAIT):

17, 17, 17, 17

Reaped:

17, 42
```

这样就可能产生空转，或者导致后面的 sentry 退出状态无法及时处理。

所以我不建议将 `waitid(P_ALL, WNOWAIT)` 作为主要的事件遍历机制。

### 7.6 方案二：pidfd + epoll，更适合高密度场景

前面一直在讨论如何避免 pidfd，但这里 pidfd 又有了一个很合适的用途。

它可以解决 `SIGCHLD` 方案需要全表扫描的问题。

假设单机有 10000 个 sandbox。

| 场景                   |        SIGCHLD + 扫描 |    pidfd + epoll |
| ---------------------- | --------------------: | ---------------: |
| 监控 10000 个 sentry   |        无需额外 pidfd |   10000 个 pidfd |
| 1 个 sentry 退出       | 最多检查 10000 个 PID | 处理对应就绪事件 |
| 100 个 sentry 同时退出 | 每轮扫描 10000 个 PID | 处理对应就绪事件 |
| 普通 `exec.Cmd` 退出   |        也可能触发扫描 |         无需处理 |
| 每个进程独立阻塞线程   |                  无需 |             无需 |

#### 7.6.1 架构设计

```mermaid
flowchart TD
    subgraph D["sandboxd Subreaper"]
        H["runsc Handler"]
        T["Process Registry"]
        EP["epoll Event Loop"]
        R["Child Reaper"]
        W["exec.Cmd.Wait()"]
        E["Exit Manager"]

        H --> T
        T --> EP
        EP --> R
        R --> E
    end

    subgraph K["Linux Kernel"]
        P1["pidfd A"]
        P2["pidfd B"]
        P3["pidfd C"]

        S1["Sentry A"]
        S2["Sentry B"]
        S3["Sentry C"]

        P1 --> S1
        P2 --> S2
        P3 --> S3
    end

    EP -->|"监听"| P1
    EP -->|"监听"| P2
    EP -->|"监听"| P3

    R -->|"waitid P_PIDFD"| K

    W --> C["普通直接子进程"]

    style EP fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style R fill:#dcfce7,stroke:#16a34a,color:#166534
```

#### 7.6.2 执行流程

```mermaid
sequenceDiagram
    participant D as sandboxd
    participant R as runsc create
    participant K as Kernel
    participant E as Epoll
    participant S as Sentry

    D->>R: Create
    R->>S: 创建 sentry
    R-->>D: Create 完成

    Note over D,S: sandboxd 成为 sentry 父进程

    D->>K: pidfd_open(sentryPID)
    K-->>D: pidfd 8

    D->>E: epoll_ctl ADD fd 8

    Note over E: 等待多个 sentry 的退出事件

    S->>K: exit 73
    K-->>E: fd 8 EPOLLIN

    E->>K: waitid(P_PIDFD, fd 8)
    K-->>E: 退出状态 73

    E->>D: 发布 sentry 退出事件
    E->>K: 关闭 fd 8
```

这里结合了之前讨论的两种机制。

- **Subreaper** 赋予 sandboxd 回收 sentry、获取真实退出状态的能力。
- **pidfd** 提供稳定的进程引用。
- **epoll** 提供高效的批量事件通知。
- **waitid(P_PIDFD)** 精确消费对应子进程的退出状态。

在已经确认接管且没有其他回收者的前提下，即使 sentry 在打开 pidfd 前退出，也会作为僵尸保留，从而避免此前讨论的 PID 复用窗口。

这条正常路径也不需要依赖 pidfs 的 inode。

内核接口的具体语义见 [pidfd_open(2)](https://man7.org/linux/man-pages/man2/pidfd_open.2.html)。

---

### 7.7 我用 Go 做了并发实验

为了验证第一种方案，我写了一个独立的 Go 程序，使用真实 Linux 子进程模拟 sandboxd、runsc create 和 sentry。

测试环境为 Linux 6.8.0、Go 1.25.5。

同时覆盖以下场景：

- 4 个 sentry 在注册前退出。
- 12 个 sentry 同时退出。
- 16 个普通 `exec.Cmd` 并发退出，包含正常和非零退出码。
- 一个容量为 1 的 SIGCHLD 通知 channel。
- 指定 PID 的非阻塞回收。

结果如下。

```text
Immediate targeted probe recovered
4 pre-registration exits.

One wake-up drained
12 adopted exits in one registry scan.

All 16 concurrent Cmd.Wait calls
preserved exit codes and output.
```

| 验证项                   | 结果 |
| ------------------------ | ---- |
| 提前退出的 sentry        | ✅   |
| 批量退出                 | ✅   |
| SIGCHLD 合并场景         | ✅   |
| `exec.Cmd.Wait()` 退出码 | ✅   |
| `exec.Cmd` stdout 收集   | ✅   |
| 连续运行 10 次           | ✅   |
| Go Race Detector         | ✅   |
| go vet                   | ✅   |

将以下代码保存为 `sandboxd-159-wait-owners.go`。

<details>
<summary>查看完整 Go 实验源码（189 行）</summary>

```go
//go:build linux

// Run with: go run sandboxd-159-wait-owners.go
// Standalone Linux experiment. Requires /bin/sh and /proc. No runsc needed.
// The launcher reports ALL adopted children. This demo does not discover
// arbitrary orphans. A production subreaper must handle that separately.
package main

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	early  = 4
	burst  = 12
	direct = 16
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func require(ok bool, what string) {
	if !ok {
		panic(what)
	}
}

// The short-lived launcher hands its children to the ancestor subreaper.
// Its stdout contains their PIDs. Only the launcher writes to that pipe.
func launcher() {
	for i := 0; i < early+burst; i++ {
		script := fmt.Sprintf("exit %d", 40+i)
		if i >= early {
			script = "read gate; " + script
		}
		child, err := os.StartProcess("/bin/sh", []string{"sh", "-c", script}, &os.ProcAttr{
			Files: []*os.File{os.Stdin, os.Stderr, os.Stderr},
		})
		check(err)
		fmt.Println(child.Pid)
		check(child.Release())
	}
}

// Test synchronization only. Do not use procfs state to decide what to reap.
// Wait until all selected children are zombies to force the specified ordering.
func awaitZombies(pids []int) {
	deadline := time.Now().Add(5 * time.Second)
	for _, pid := range pids {
		for {
			data, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
			check(err)
			stat := string(data)
			if strings.HasPrefix(stat[strings.LastIndexByte(stat, ')')+1:], " Z ") {
				break
			}
			require(time.Now().Before(deadline), "timeout waiting for zombie")
			time.Sleep(time.Millisecond)
		}
	}
}

// Only the event loop touches these entries. In real code, include the
// sandbox attempt ID and the child role. No exec.Cmd PID enters this map.
type registry map[int]int // adopted PID -> expected exit code

func (r registry) probe(pid int) bool {
	want, owned := r[pid]
	require(owned && pid > 0, "refusing to wait for an unowned child")
	for {
		var status syscall.WaitStatus
		got, err := syscall.Wait4(pid, &status, syscall.WNOHANG, nil)
		if err == syscall.EINTR {
			continue
		}
		check(err) // ECHILD would indicate lost ownership. Never turn it into exit 0.
		if got == 0 {
			return false
		}
		require(got == pid && status.Exited() && status.ExitStatus() == want, "wrong adopted status")
		delete(r, pid)
		return true
	}
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "launcher" {
		launcher()
		return
	}
	const prSetChildSubreaper = 36
	_, _, errno := syscall.Syscall6(syscall.SYS_PRCTL, prSetChildSubreaper, 1, 0, 0, 0, 0)
	if errno != 0 {
		panic(errno)
	}

	rd, release, err := os.Pipe()
	check(err)
	defer rd.Close()
	exe, err := os.Executable()
	check(err)
	cmd := exec.Command(exe, "launcher")
	cmd.Stdin = rd
	// Output would otherwise create a stderr pipe inherited by long-lived children.
	cmd.Stderr = os.Stderr
	out, err := cmd.Output() // Go owns the launcher status, including its pipe cleanup.
	check(err)
	var pids []int
	for _, s := range strings.Fields(string(out)) {
		pid, err := strconv.Atoi(s)
		check(err)
		pids = append(pids, pid)
	}
	require(len(pids) == early+burst, "missing launcher records")
	awaitZombies(pids[:early]) // The reaper has not seen any signals yet.

	wake := make(chan os.Signal, 1)
	signal.Notify(wake, syscall.SIGCHLD)
	defer signal.Stop(wake)
	owned := make(registry)
	for i, pid := range pids {
		owned[pid] = 40 + i
		collected := owned.probe(pid) // immediate check on registration
		require(collected == (i < early), "unexpected registration result")
	}
	fmt.Printf("Immediate targeted probe recovered %d pre-registration exits.\n", early)

	// Direct commands exit at the same time. Each must keep its actual exit
	// status, including nonzero codes, and its stdout copied by Go.
	done := make(chan struct{}, direct)
	for i := 0; i < direct; i++ {
		code := i % 4
		other := exec.Command("/bin/sh", "-c", fmt.Sprintf("read gate; echo ok; exit %d", code))
		other.Stdin = rd
		var buf bytes.Buffer
		other.Stdout = &buf
		check(other.Start())
		go func() {
			err := other.Wait()
			if code == 0 {
				check(err)
			} else {
				exit, ok := err.(*exec.ExitError)
				require(ok && exit.ExitCode() == code, "lost direct command status")
			}
			require(buf.String() == "ok\n", "missing direct command output")
			done <- struct{}{}
		}()
	}
	check(release.Close())     // EOF releases both the adopted and direct children.
	awaitZombies(pids[early:]) // Force a burst while the event loop is paused.
	select {
	case <-wake:
		for pid := range owned {
			owned.probe(pid)
		}
	case <-time.After(5 * time.Second):
		panic("no SIGCHLD notification")
	}
	require(len(owned) == 0, "burst was not fully collected")
	fmt.Printf("One wake-up drained %d adopted exits in one registry scan.\n", burst)
	for i := 0; i < direct; i++ {
		<-done
	}
	fmt.Printf("All %d concurrent Cmd.Wait calls preserved exit codes and output.\n", direct)
	// All owners have completed. Use a non-consuming diagnostic via procfs to
	// check the adopted PIDs are no longer our zombies, allowing for PID reuse.
	for _, pid := range pids {
		data, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
		if os.IsNotExist(err) {
			continue
		}
		check(err)
		stat := string(data)
		fields := strings.Fields(stat[strings.LastIndexByte(stat, ')')+1:])
		require(fields[0] != "Z" || fields[1] != strconv.Itoa(os.Getpid()), "adopted zombie remaining")
	}
}
```

</details>

```bash
go run sandboxd-159-wait-owners.go

go run -race sandboxd-159-wait-owners.go
```

这个实验验证了回收所有权分离的可行性。实验中的 launcher 会报告所有被接管的子进程，尚未覆盖真实 runsc 的未知辅助进程和完整生命周期。

### 7.8 还有一个生产环境必须解决的问题

成为 Subreaper 是整个进程级别的行为。

sandboxd 可能接管一些没有提前登记的孤儿进程。

例如当前 gVisor 除了 sentry、gofer，还可能启动 `runsc-fd-parking` 辅助进程，见 [sandbox.go#L1498-L1527](https://github.com/akernel-dev/gvisor/blob/a850a1b65ee4f2f83139e320ef2c5bde252daa46/runsc/sandbox/sandbox.go#L1498-L1527)。

```mermaid
flowchart TD
    D["sandboxd Subreaper"]

    D --> A["已登记 Sentry"]
    D --> B["已登记 Gofer"]
    D --> C["exec.Cmd 管理的进程"]
    D --> U["未登记的被接管进程"]

    A --> R["Child Reaper"]
    B --> R
    C --> W["Cmd.Wait()"]
    U --> Z["无人回收<br/>可能积累 Zombie"]

    style Z fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

无论使用 SIGCHLD 扫描还是 pidfd + epoll，单独依靠已登记进程都无法解决未知孤儿进程的回收。

生产环境需要进一步统一管理子进程创建和注册，覆盖创建失败、辅助进程及并发注册的情况。如果无法可靠区分所有子进程的归属，独立 Supervisor 仍然是更容易保证隔离性的选择。

### 7.9 最终我会怎么选？

对于 sandboxd，我倾向于下面的架构。

```mermaid
flowchart TD
    subgraph D["sandboxd Subreaper"]
        A["Process Lifecycle Manager"]

        A --> B["直接创建的进程"]
        A --> C["接管的已知子进程"]
        A --> U["其他被接管进程"]

        B --> W["exec.Cmd.Wait()"]

        C --> P["pidfd + epoll"]
        P --> R["waitid P_PIDFD"]

        U --> Q["协调归属与回收"]

        R --> E["Exit Manager"]
    end

    E --> DB[("持久化退出状态")]

    style W fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    style P fill:#dcfce7,stroke:#16a34a,color:#166534
    style Q fill:#fef3c7,stroke:#d97706,color:#92400e
```

如果先做一个低成本原型，我会选择 `SIGCHLD + wait4(pid, WNOHANG)`。

如果目标是支持单机数千甚至上万个 sandbox，我会优先验证 `pidfd + epoll + waitid(P_PIDFD)`，同时保留 PR #159 处理 daemon 重启后失去父子关系的进程。

**无论选择哪种实现，最重要的约束都是同一个 PID 的退出状态只能由一个 Owner 消费。** 只要坚持这个原则，就可以让 Subreaper 和现有的 Go `exec.Cmd.Wait()` 共存。
