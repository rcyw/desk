---
title: 'Linux 任务调度：进程状态、阻塞、唤醒与上下文切换'
description: 沿 task 从就绪、运行到阻塞和唤醒的路径，理解运行队列、抢占、上下文切换和常见等待机制。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux man-pages · sched(7)'
    url: https://man7.org/linux/man-pages/man7/sched.7.html
  - label: 'Linux Kernel · Scheduler'
    url: https://docs.kernel.org/6.12/scheduler/index.html
    revision: v6.12
  - label: 'Linux man-pages · futex(2)'
    url: https://man7.org/linux/man-pages/man2/futex.2.html
  - label: 'gVisor · Platform Guide'
    url: https://gvisor.dev/docs/architecture_guide/platforms/
---

这篇接在 [Linux 进程与线程](../linux-processes-and-threads/) 和 [clone 与进程生命周期](../linux-clone-and-process-lifecycle/) 之后，重点看 task 创建后如何获得 CPU，阻塞后又如何恢复执行。

> 面向 Linux 与 gVisor 源码学习的基础教程

## 1. 这一阶段要解决什么问题

前面已经学习了：

- process
- thread
- PID、TID、TGID
- fork、pthread、clone
- parent、child、thread group
- exit、exit_group
- zombie、waitpid、waitid
- execve

这些概念主要回答的是：

> Linux task 是怎样被创建、组织、替换、退出和回收的？

接下来要回答的是：

> 一个已经存在的 Linux task，怎样获得 CPU、失去 CPU、等待事件，然后再次运行？

这一阶段的核心主题包括：

- 进程和线程状态
- Linux 调度器
- 运行队列
- 抢占
- 阻塞与唤醒
- 等待队列
- 用户态与内核态
- 上下文切换
- 多核调度
- CPU affinity
- pthread 与 goroutine
- 容器和 gVisor 中的调度关系

---

## 2. 先建立一条完整执行链路

先不深入具体调度算法，只建立一个完整而正确的模型。

```text
pthread_create / clone
          │
          ▼
创建 Linux task
分配 task_struct、内核栈、初始寄存器状态
          │
          ▼
进入某个 CPU 的可运行队列
          │
          │  此时只是 runnable
          │  不一定已经获得 CPU
          ▼
调度器选择它
          │
          ▼
running：真正占用 CPU
          │
          ├────────────────────┐
          │                    │
          │ 被抢占              │ 调用阻塞系统调用
          │                    │ read/sleep/wait/futex
          ▼                    ▼
再次 runnable             sleeping / blocked
进入运行队列                     │
                               │ 数据到达、定时器到期、
                               │ 子进程退出、锁被释放
                               ▼
                             wakeup
                               │
                               ▼
                         重新变成 runnable
                         放回运行队列
                               │
                               ▼
                         再次被调度运行
                               │
                               ▼
                         从系统调用返回
                         继续执行用户代码
                               │
                               ▼
                         exit / exit_group
                               │
                               ▼
                         zombie → wait → 回收
```

这里最重要的一句话是：

```text
被唤醒 ≠ 已经运行
被唤醒 = 重新具备运行资格
```

线程被唤醒以后，通常只是重新进入 runnable 状态。

它仍然需要等待调度器把 CPU 分配给它。

---

## 3. Linux 调度的基本对象

### 3.1 调度器调度的是线程级 task

在 Linux 中，调度器真正处理的对象是：

```text
struct task_struct
```

也就是 Linux task。

一个 task 可以对应：

- 一个传统意义上的单线程进程
- 一个多线程进程中的某个线程
- 内核线程
- pthread 对应的内核线程

因此，从调度器角度看：

```text
进程 P
├── 线程 T1 → task_struct
├── 线程 T2 → task_struct
└── 线程 T3 → task_struct
```

真正进入运行队列的是 T1、T2、T3，而不是一个抽象的“进程 P”。

### 3.2 进程更像资源容器

多线程进程中的线程通常共享：

- 地址空间
- 代码段
- 全局变量
- 堆
- 文件描述符表
- 信号处理配置
- 文件系统上下文

每个线程独立拥有：

- TID
- 寄存器状态
- 用户栈
- 内核栈
- 调度状态
- CPU affinity
- 信号屏蔽字
- 线程局部存储

因此可以先记住：

> 进程负责组织资源，线程负责执行和调度。

---

## 4. Linux task 的主要状态

### 4.1 Running：正在运行

Running 表示：

> 这个线程当前正在某个逻辑 CPU 上执行指令。

例如一台四核机器：

```text
CPU 0 ── task A
CPU 1 ── task B
CPU 2 ── task C
CPU 3 ── idle
```

此时：

```text
A = running
B = running
C = running
```

一个逻辑 CPU 在同一瞬间通常只能执行一个线程。

但多个逻辑 CPU 可以同时执行多个线程。

---

### 4.2 Runnable：可以运行，但暂时没有 CPU

Runnable 表示：

> 线程已经具备运行条件，但暂时没有被 CPU 执行。

假设系统只有一个 CPU：

```text
CPU:
    当前运行 A

Run Queue:
    B
    C
```

此时：

```text
A = running
B = runnable
C = runnable
```

B 和 C 没有阻塞，也没有等待 I/O。

它们只是正在等待 CPU。

---

### 4.3 Linux 的 TASK_RUNNING

Linux 内核中的：

```c
TASK_RUNNING
```

宏观上同时覆盖：

- 当前正在 CPU 上运行
- 已经可以运行，但仍在运行队列中等待

也就是说：

```text
TASK_RUNNING
├── running
└── runnable
```

因此在 `ps` 中看到：

```text
R
```

并不保证进程在采样瞬间真的占用了 CPU。

它也可能只是处于运行队列中。

要进一步判断，通常还要结合：

- task 是否在 runqueue
- task 是否是某个 CPU 的 current task
- 调度器内部状态

---

### 4.4 Sleeping：睡眠或阻塞

Sleeping 表示：

> 线程正在等待某个条件，在条件满足之前，即使分配 CPU 也无法继续完成当前操作。

例如：

```c
read(socket_fd, buf, 1024);
```

如果 socket 接收队列中没有数据，线程无法完成 `read()`。

此时最合理的做法不是不断占用 CPU 检查，而是：

```text
socket 没有数据
      │
      ▼
线程进入睡眠
      │
      ▼
CPU 去运行其他线程
```

---

### 4.5 Interruptible Sleep：可中断睡眠

常见的用户空间显示状态是：

```text
S
```

它通常表示线程正在等待某个事件，同时可以被信号中断。

可能的唤醒原因包括：

- 等待条件满足
- 信号到达
- 超时
- 相关资源状态变化

常见场景：

- 等待 pipe 数据
- 等待 socket 数据
- `nanosleep`
- 等待子进程状态变化
- 部分 futex 等待

概念上可以表示为：

```text
TASK_INTERRUPTIBLE
```

---

### 4.6 Uninterruptible Sleep：不可中断睡眠

常见的用户空间显示状态是：

```text
D
```

它表示：

> task 正在等待某个内核事件，普通信号不能立即中断这次等待。

常见于某些：

- 块设备 I/O
- 文件系统操作
- 驱动操作
- 内核内部必须完整等待的过程

需要避免一个常见误解：

```text
D 状态 ≠ 一定正在读取磁盘
```

更准确地说：

> D 状态表示内核选择了不可由普通信号中断的等待方式。

除了 `TASK_UNINTERRUPTIBLE`，内核中还存在其他更细的等待状态，例如：

```text
TASK_KILLABLE
```

它允许某些致命信号打断等待。

---

### 4.7 Stopped：被停止

Stopped 表示：

> task 仍然存在，但暂时不允许继续执行。

例如：

```bash
kill -STOP <pid>
```

或者调试器通过 `ptrace` 暂停线程。

```text
程序运行
   │
   ▼
SIGSTOP / 断点 / ptrace
   │
   ▼
stopped
   │
   ▼
SIGCONT / 调试器继续
   │
   ▼
runnable
```

常见状态显示：

```text
T  group stop，例如 SIGSTOP
t  tracing stop，例如 ptrace
```

Stopped 与 sleeping 的区别是：

- sleeping 在等待某个事件
- stopped 是被明确禁止继续运行
- stopped 通常需要 SIGCONT 或调试器操作才能继续

---

### 4.8 Zombie：僵尸状态

Zombie 表示：

> task 已经结束执行，但退出信息尚未被父进程读取。

它保留的信息通常包括：

- 退出码
- 导致退出的信号
- 部分资源使用统计
- 父子关系需要的状态

生命周期：

```text
child
  │
  │ exit()
  ▼
zombie
  │
  │ parent 调用 waitpid/waitid
  ▼
reaped
  │
  ▼
最终释放
```

Zombie 的特点：

- 不会再获得 CPU
- 不会继续运行用户代码
- 通常已经释放地址空间等主要资源
- 仅保留父进程回收所需的信息

因此：

```text
zombie 不是睡眠
zombie 不是 runnable
zombie 不会再被调度
```

---

### 4.9 Dead：彻底死亡

Dead 表示 task 已经完成最后的销毁过程。

用户空间一般很难稳定观察到这个状态，因为它往往只是退出路径中的短暂内部状态。

---

### 4.10 状态对照表

| 概念状态 | `ps` 常见显示 | 是否能获得 CPU | 含义 |
| --- | --: | --: | --- |
| Running | R | 正在使用 | 当前正在某个 CPU 上执行 |
| Runnable | R | 可以 | 已准备运行，等待调度 |
| Interruptible sleep | S | 不可以 | 等待事件，可被信号中断 |
| Uninterruptible sleep | D | 不可以 | 等待事件，普通信号不能打断 |
| Stopped | T/t | 不可以 | 被信号或调试器暂停 |
| Zombie | Z | 不可以 | 已退出，等待父进程回收 |
| Dead | X | 不可以 | 正在或已经完成最终销毁 |

---

## 5. 新线程什么时候真正获得 CPU

假设调用：

```c
pthread_create(&tid, NULL, worker, NULL);
```

在 Linux 常见的 NPTL pthread 实现中，一个 pthread 通常对应一个 Linux task。

创建过程可以简化为：

```text
pthread_create
      │
      ▼
glibc 准备用户栈、TLS 等
      │
      ▼
clone
      │
      ▼
内核创建 task_struct
      │
      ▼
建立调度属性和 CPU affinity
      │
      ▼
选择允许的 CPU
      │
      ▼
把新 task 变成 runnable
      │
      ▼
放入该 CPU 的 runqueue
```

但这里要特别注意：

```text
进入 runqueue ≠ 已经开始执行
```

新线程什么时候真正运行，取决于：

- 是否存在空闲 CPU
- 当前 CPU 上有哪些 runnable task
- task 的调度策略
- task 的优先级
- CPU affinity
- cgroup CPU 配额
- cpuset 限制
- 是否触发抢占
- 调度器的公平性判断

---

### 5.1 有空闲 CPU

假设：

```text
CPU 0: creator thread
CPU 1: idle
```

新线程创建后，调度器可能很快让它运行在 CPU 1：

```text
CPU 0: creator thread
CPU 1: new thread
```

这时父线程和新线程真正并行执行。

---

### 5.2 没有空闲 CPU

假设只有一个 CPU：

```text
CPU 0: creator thread

runqueue:
    new thread
    task B
    task C
```

新线程只能先进入 runnable 状态。

它需要等待调度器选择自己。

---

### 5.3 不要依赖线程自然执行顺序

`pthread_create()` 返回以后：

- 新线程可能还没有开始运行
- 新线程可能已经运行了一部分
- 新线程甚至可能已经结束

因此下面这种思路是错误的：

```c
pthread_create(&tid, NULL, worker, NULL);

// 不能假设 worker 一定还没有执行
```

正确做法是使用明确的同步机制，例如：

- mutex
- condition variable
- semaphore
- futex
- pthread_join
- channel
- atomic
- barrier

---

## 6. 调度器、运行队列、时间片与抢占

### 6.1 什么是调度器

调度器是内核中决定下面这件事的组件：

> 接下来哪个 runnable task 获得 CPU？

最抽象的伪代码是：

```c
for (;;) {
    previous = current_task;
    next = pick_next_runnable_task();

    if (next != previous) {
        context_switch(previous, next);
    }

    run(next);
}
```

真实 Linux 调度器复杂得多，但基本目标就是：

```text
从 runnable task 中选一个
        │
        ▼
让它在 CPU 上运行
```

---

### 6.2 什么是运行队列

运行队列也叫：

```text
runqueue
```

它保存当前已经具备运行条件的 task。

现代 Linux 通常为每个 CPU 维护自己的运行队列：

```text
CPU 0 runqueue:
    A
    B

CPU 1 runqueue:
    C

CPU 2 runqueue:
    D
    E
    F

CPU 3 runqueue:
    empty
```

每 CPU runqueue 的好处是：

- 减少全局锁竞争
- 提高多核扩展性
- 保留 CPU cache locality
- 方便每 CPU 调度
- 降低跨核同步开销

但这又带来了新问题：

- 某些 CPU 很忙
- 某些 CPU 很空闲
- task 应该放到哪个 CPU
- 是否需要迁移 task
- 怎样考虑 NUMA 和 CPU topology

因此调度器还需要进行负载均衡。

---

### 6.3 负载均衡

假设：

```text
CPU 2: D E F
CPU 3: idle
```

调度器可能迁移 task F：

```text
迁移后：

CPU 2: D E
CPU 3: F
```

不过 task 并不是总能迁移。

它还会受到：

- CPU affinity
- cpuset
- CPU 是否 online
- NUMA 策略
- 调度类
- 实时约束

等因素影响。

---

### 6.4 什么是时间片

为了理解调度，可以先使用一个简化的时间片模型：

```text
A 运行一段时间
B 运行一段时间
C 运行一段时间
A 再次运行
```

例如：

```text
时间 ─────────────────────────────►

CPU0: AAAA BBBB CCCC AAAA BBBB CCCC
```

时间片解决的问题是：

> 防止某一个持续计算的线程永久占用 CPU。

但是现代 Linux 普通调度不能简单理解为：

```text
所有线程永远拥有固定的 4ms 时间片
```

现代普通调度更接近：

- 记录每个 task 获得了多少 CPU 时间
- 考虑 task 权重和优先级
- 判断哪些 task 相对“欠”CPU 时间
- 在合适时机选择下一个 task
- 兼顾公平性和交互延迟

因此在入门阶段，可以把时间片理解为：

> 一个 task 连续占用 CPU 的有限运行机会。

但不要把它理解成所有 Linux 调度策略都使用固定不变的时间片。

---

### 6.5 什么是抢占

抢占表示：

> 当前 task 本来还想继续运行，但内核暂停它，把 CPU 分配给另一个 task。

例如：

```text
CPU 正在运行 task A
        │
        │ task B 被唤醒
        │ B 更应该尽快运行
        ▼
内核设置重新调度需求
        │
        ▼
保存 A 的上下文
恢复 B 的上下文
        │
        ▼
CPU 开始执行 B
```

状态变化：

```text
A: running → runnable
B: runnable → running
```

A 没有阻塞。

它只是暂时失去了 CPU。

---

### 6.6 常见抢占原因

常见原因包括：

- 更高优先级 task 被唤醒
- 实时任务变为 runnable
- 当前 task 已连续运行较长时间
- 其他 task 根据公平性更应该获得 CPU
- 当前 task 从内核返回用户态前需要重新调度
- 当前 task 主动调用调度相关路径

---

### 6.7 主动让出与被动失去 CPU

主动离开 CPU 的常见情况：

```text
read 阻塞
sleep
wait
futex 等待
等待锁
sched_yield
线程退出
```

被动失去 CPU 的常见情况：

```text
被更高优先级 task 抢占
公平调度要求切换
实时任务被唤醒
内核设置 need_resched
```

二者都可能导致上下文切换。

但语义不同：

```text
主动阻塞：
    我现在不能继续执行

被动抢占：
    我仍然能执行，但 CPU 暂时分给别人
```

---

### 6.8 常见调度策略

Linux 常见调度策略包括：

#### SCHED_OTHER / SCHED_NORMAL

普通用户进程默认使用的调度策略。

主要目标是：

- 公平分配 CPU
- 保证交互响应
- 避免某个普通 task 永久独占 CPU

#### SCHED_BATCH

适合批处理型任务。

例如：

- 长时间计算
- 不太重视交互延迟
- 后台数据处理

#### SCHED_IDLE

优先级非常低。

适合只在系统比较空闲时运行的任务。

#### SCHED_FIFO

实时先进先出策略。

同优先级下，task 通常会持续运行，直到：

- 主动阻塞
- 主动让出
- 被更高优先级实时任务抢占
- 退出

#### SCHED_RR

实时轮转策略。

与 SCHED_FIFO 类似，但同优先级任务之间具有轮转时间量子。

#### SCHED_DEADLINE

基于以下概念进行调度：

- runtime
- deadline
- period

适合需要期限保证的实时工作负载。

---

## 7. 用户态上下文与内核态上下文

“上下文”这个词容易混淆。

首先要区分：

1. 用户态和内核态之间的切换
2. task A 与 task B 之间的上下文切换

这两者不是一回事。

---

### 7.1 用户态执行

线程运行普通应用代码时，处于用户态。

例如：

```text
main()
  └── handleRequest()
        └── parse()
```

用户态的特点：

- 权限受限
- 不能直接访问内核内存
- 不能直接操作硬件
- 不能直接修改页表
- 不能直接执行高权限操作

---

### 7.2 进入内核态

当应用调用：

```c
read(fd, buf, size);
```

CPU 通过系统调用入口进入内核态。

概念链路：

```text
用户态
  main
    handleRequest
      read
        │
        │ syscall
        ▼
内核态
  syscall entry
    sys_read
      VFS
        socket / pipe / filesystem
```

系统调用完成后：

```text
内核态
    │
    │ syscall return
    ▼
用户态
```

这里可能从头到尾都是同一个 task。

---

### 7.3 用户态切到内核态不等于 task 切换

例如一个很快完成的系统调用：

```text
task A 用户态
      │
      ▼
task A 内核态
      │
      ▼
task A 用户态
```

这里发生了：

- 特权级切换
- 系统调用入口与返回
- 用户寄存器保存与恢复

但没有发生：

```text
task A → task B
```

因此它不一定是调度意义上的上下文切换。

---

## 8. 什么是真正的上下文切换

真正的 task context switch 是：

```text
task A → task B
```

例如：

```text
A 在用户态调用 read
        │
        ▼
A 进入内核态
        │
        ▼
socket 没有数据
        │
        ▼
A 进入睡眠
        │
        ▼
调度器选择 B
        │
        ▼
CPU 开始执行 B
```

此时才发生真正的 task 上下文切换。

---

### 8.1 只有用户态/内核态切换

```text
A user
  → A kernel
  → A user
```

例如：

- 很快完成的系统调用
- 不阻塞的 read
- 已经有数据的 socket recv
- 简单的系统调用路径

---

### 8.2 同时发生 task 上下文切换

```text
A user
  → A kernel
  → B
  → C
  → A kernel
  → A user
```

例如：

- A 调用阻塞 read
- A 睡眠
- B 和 C 获得 CPU
- 数据到达后 A 被唤醒
- A 再次被调度
- A 从 read 返回用户态

---

### 8.3 自愿与非自愿上下文切换

通常可以分为：

#### 自愿上下文切换

当前 task 主动进入无法继续运行的状态。

例如：

- 阻塞 read
- sleep
- wait
- futex wait
- 等待 mutex
- 等待网络数据

#### 非自愿上下文切换

当前 task 仍然可以运行，但被调度器抢占。

例如：

- 更高优先级 task 被唤醒
- 调度器认为其他 task 更应该运行
- 实时任务到来

---

## 9. 上下文切换时具体发生什么

假设 CPU 从 task A 切换到 task B：

```text
CPU 当前寄存器中保存的是 A 的执行状态
                    │
                    ▼
              context switch
                    │
                    ▼
CPU 寄存器中变成 B 的执行状态
```

要让 A 以后能够继续执行，就必须保存足够的上下文。

---

### 9.1 保存和恢复寄存器

概念上需要处理：

- 程序计数器或指令位置
- 栈指针
- 通用寄存器
- 标志寄存器
- 架构相关状态
- 浮点寄存器
- SIMD/向量寄存器
- TLS 相关状态
- 调试寄存器
- 特殊控制状态

不过要注意：

> 并不是所有寄存器都由同一个函数一次性保存。

例如：

- 系统调用入口代码可能已经保存部分用户寄存器
- 调度切换代码保存内核上下文
- 浮点和向量状态可能由架构相关机制管理
- x86-64 与 ARM64 的实现不同

---

### 9.2 切换内核栈

每个 Linux task 通常拥有自己的内核栈。

假设 A 调用 `read()` 后阻塞：

```text
A 用户栈：

main
  └── worker
        └── read
```

进入内核以后：

```text
A 内核栈：

syscall entry
  └── sys_read
        └── socket read
              └── schedule
```

当 CPU 切换到 B 时：

```text
CPU 栈指针
    从 A 的内核栈
    切换到 B 的内核栈
```

B 会从自己上次暂停的位置继续执行。

---

### 9.3 切换地址空间

是否需要切换地址空间，取决于：

```text
prev->mm 是否与 next->mm 相同
```

#### 同一进程的线程切换

```text
Process P
├── Thread A
└── Thread B
```

A 和 B 通常共享同一个 `mm`：

```text
A → B
同一个用户地址空间
```

因此一般不需要换成另一套用户页表。

#### 不同进程的 task 切换

```text
Process P1 / Thread A
        ↓
Process P2 / Thread B
```

二者通常使用不同的 `mm`。

此时需要切换内存上下文：

```text
P1 页表
   │
   │ switch_mm
   ▼
P2 页表
```

---

### 9.4 页表切换与 TLB

CPU 通过页表把虚拟地址转换为物理地址。

为了加速转换，CPU 使用 TLB 缓存页表转换结果。

切换不同地址空间时，内核需要确保：

- CPU 使用新的页表
- 旧地址空间的 TLB 项不会被错误使用
- 尽量减少不必要的 TLB 刷新

现代架构可能使用：

- x86 PCID
- ARM ASID
- 架构相关 TLB tagging

来减少地址空间切换的成本。

初学阶段可以先理解为：

```text
不同 mm 切换
    │
    ├── 切换页表上下文
    └── 处理 TLB 状态
```

---

### 9.5 task 状态如何变化

假设 A 因 socket 没有数据而阻塞：

切换前：

```text
A: running
B: runnable
```

A 设置睡眠状态并调用调度器后：

```text
A: sleeping
B: running
```

如果 A 只是被抢占：

```text
A: runnable
B: running
```

如果 A 退出：

```text
A: zombie/dead
B: running
```

因此：

```text
离开 CPU ≠ 一定阻塞
```

离开 CPU 可能是：

- 被抢占
- 主动睡眠
- 主动让出
- 等待事件
- 线程退出

---

## 10. 为什么 read、sleep、wait 和 futex 会阻塞

阻塞的根本原因是：

> 当前操作依赖某个尚未发生的事件；继续占用 CPU 也无法完成操作。

---

### 10.1 read 为什么会阻塞

例如从 pipe 中读取：

```c
read(pipefd, buf, 100);
```

如果 pipe 中没有数据：

```text
reader:
    我要读取数据

pipe:
    当前为空
```

内核可能有三种处理方式：

1. 默认阻塞模式：等待数据
2. `O_NONBLOCK`：立即返回 `EAGAIN`
3. 被信号中断：返回 `EINTR` 或重启系统调用

默认阻塞路径可以简化为：

```text
检查 pipe 是否有数据
        │
        ├── 有
        │    └── 拷贝数据并返回
        │
        └── 无
             │
             ▼
        加入等待结构
             │
             ▼
        设置 sleeping 状态
             │
             ▼
        schedule()
```

---

### 10.2 sleep 为什么会阻塞

例如：

```c
nanosleep(...);
```

`sleep` 不是让 CPU 空转。

它通常会：

```text
建立定时器
    │
    ▼
当前 task 进入睡眠
    │
    ▼
CPU 执行其他 task
    │
    ▼
定时器到期
    │
    ▼
唤醒该 task
```

因此 sleep 期间，线程通常不消耗 CPU。

---

### 10.3 waitpid 为什么会阻塞

父进程调用：

```c
waitpid(child_pid, &status, 0);
```

如果子进程还没有退出：

```text
parent:
    等待 child 状态变化

child:
    仍然运行
```

父进程需要睡眠。

当 child 退出：

```text
child exit
    │
    ▼
保存退出状态
    │
    ▼
通知 parent
    │
    ▼
唤醒 waitpid
```

---

### 10.4 futex 为什么会阻塞

Futex 的核心思想是：

```text
无竞争：
    只操作用户态内存

有竞争：
    进入内核睡眠与唤醒
```

例如一个简化互斥锁：

```text
lock = 0  表示未锁
lock = 1  表示已锁
```

快速路径：

```c
if (atomic_compare_exchange(&lock, 0, 1)) {
    // 成功获得锁，不进入内核
}
```

发生竞争时：

```c
while (!try_lock()) {
    futex_wait(&lock, 1);
}
```

`FUTEX_WAIT` 概念流程：

```text
再次检查 lock 仍为 1
        │
        ▼
将当前 task 加入 futex 等待结构
        │
        ▼
task 睡眠
```

持锁线程解锁：

```c
lock = 0;
futex_wake(&lock, 1);
```

然后唤醒一个或多个等待线程。

---

### 10.5 网络 read 为什么会阻塞

例如：

```c
recv(socket_fd, buf, size, 0);
```

如果 socket 接收队列为空：

```text
应用 task
   │ recv
   ▼
socket receive queue 为空
   │
   ▼
task 进入等待
```

数据到达后：

```text
网卡收到 packet
      │
      ▼
硬件中断 / NAPI 轮询
      │
      ▼
Linux 网络协议栈
      │
      ▼
数据进入 socket receive queue
      │
      ▼
唤醒等待 socket 的 task
```

但仍然要强调：

```text
数据到达
  → task 被唤醒
  → task 变成 runnable
  → 等待调度
  → 最终 running
```

不是：

```text
数据到达
  → task 立即执行
```

---

## 11. 等待队列与唤醒机制

### 11.1 什么是等待队列

等待队列可以先理解为：

> 某个事件对应的一组正在等待的 task。

例如 pipe：

```text
pipe read wait queue:
    reader A
    reader B
    reader C
```

socket：

```text
socket receive wait queue:
    task D
```

子进程退出事件：

```text
child state wait queue:
    parent P
```

---

### 11.2 等待条件，而不是只等待一次 wakeup

正确的等待逻辑必须围绕一个条件进行。

错误伪代码：

```c
if (!condition)
    sleep();
```

它可能发生“丢失唤醒”：

```text
线程检查 condition=false
        │
        ▼
事件发生并发送 wakeup
        │
        ▼
线程这时才进入 sleep
        │
        ▼
以后可能再也没人唤醒它
```

正确模型应当使用循环：

```c
lock();

while (!condition) {
    prepare_to_wait(wait_queue, current);
    set_current_state(TASK_INTERRUPTIBLE);

    unlock();
    schedule();
    lock();
}

finish_wait(wait_queue, current);
unlock();
```

真实 Linux 代码会处理更多细节：

- 锁
- 内存屏障
- 信号
- 超时
- exclusive waiter
- task 状态
- 并发条件变化

但核心原则是：

```text
将 task 注册为等待者
        │
设置 task 状态
        │
再次检查条件
        │
条件仍不满足才真正睡眠
```

---

### 11.3 为什么醒来后还要重新检查条件

因为线程被唤醒可能是：

- 条件真的满足了
- 收到信号
- 超时
- 虚假唤醒
- 另一个线程先消费了资源
- 多个等待者同时被唤醒

例如两个 reader 都被唤醒：

```text
pipe 中只有一条数据

reader A 被唤醒
reader B 被唤醒
```

A 先获得 CPU 并读取数据。

B 后获得 CPU 时，pipe 可能已经空了。

因此必须：

```c
while (!condition) {
    sleep_again();
}
```

而不是：

```c
if (!condition) {
    sleep_once();
}
```

---

### 11.4 事件方如何唤醒

事件方伪代码：

```c
lock();

update_data();
condition = true;

unlock();

wake_up(wait_queue);
```

例如网络数据到达：

```text
网络协议栈将数据放入 socket 队列
        │
        ▼
socket 可读条件成立
        │
        ▼
wake_up(socket_wait_queue)
```

---

### 11.5 内核如何唤醒一个 task

概念流程：

```text
事件发生
   │
   ▼
wake_up(wait_queue)
   │
   ▼
找到符合条件的等待 task
   │
   ▼
try_to_wake_up(task)
   │
   ▼
task 状态改为 TASK_RUNNING
   │
   ▼
选择允许的目标 CPU
   │
   ▼
加入目标 CPU runqueue
   │
   ▼
必要时通知目标 CPU 重新调度
```

最终状态变化是：

```text
sleeping → runnable
```

而不是直接：

```text
sleeping → running
```

---

### 11.6 跨 CPU 唤醒

假设 task A 上次运行在 CPU 1，但事件由 CPU 3 处理：

```text
CPU 3:
    网络事件到达
    唤醒 task A

task A:
    适合运行在 CPU 1
```

CPU 3 可能需要：

- 修改 A 的调度状态
- 将 A 加入 CPU 1 的运行队列
- 向 CPU 1 发送跨 CPU 通知
- 请求 CPU 1 尽快重新调度

多核唤醒因此会涉及：

- runqueue 锁
- 原子操作
- 内存屏障
- IPI
- CPU affinity
- task migration

---

## 12. 阻塞、忙等待、yield 与自旋

### 12.1 阻塞

阻塞表示：

> 当前线程无法继续执行，因此离开运行队列，等待事件发生。

例如：

```c
read(fd, buf, size);
```

没有数据时：

```text
running
   │
   ▼
sleeping
```

特点：

- 不持续消耗 CPU
- 通常离开 runqueue
- 事件发生后需要被唤醒
- 可能产生上下文切换
- 重新运行需要经过调度

适合：

- 等待 I/O
- 等待网络
- 等待定时器
- 等待子进程
- 等待锁
- 等待条件变量

---

### 12.2 忙等待

忙等待表示：

```c
while (!ready) {
    // 持续检查
}
```

特点：

- 一直占用 CPU
- task 保持 running 或 runnable
- 持续访问内存或 cache
- 不进入睡眠
- 不需要唤醒操作

优点：

- 条件极快满足时延迟低
- 避免睡眠和唤醒开销
- 避免上下文切换

缺点：

- 浪费 CPU
- 增加 cache coherence 流量
- 可能影响其他线程获得 CPU
- 单核系统中可能阻碍真正负责修改条件的线程运行

---

### 12.3 自旋

自旋是一种有明确同步目的的短时间忙等待。

例如：

```c
while (!spin_try_lock(&lock)) {
    cpu_relax();
}
```

典型用途：

- 临界区非常短
- 持锁者很快会释放锁
- 当前上下文不能睡眠
- 内核自旋锁
- 多核 CPU 上等待另一个核释放资源

自旋期间：

- 当前 CPU 仍然被占用
- task 不进入睡眠
- 不发生等待队列唤醒
- 可能不断读取同一 cache line

如果锁可能长时间持有，自旋通常不合适。

---

### 12.4 yield：主动让出 CPU

```c
sched_yield();
```

含义是：

> 当前 task 仍然可以运行，但主动请求调度器重新考虑运行其他 task。

状态上通常仍然是：

```text
runnable
```

它与阻塞的区别：

```text
阻塞：
    我现在不能继续执行

yield：
    我可以继续执行，但愿意先让别人运行
```

需要注意：

- yield 不保证另一个特定线程一定运行
- yield 后调度器仍可能再次选择当前 task
- 不能依赖 yield 构建正确的线程同步
- 不能用 yield 替代 mutex、condition variable 或 futex

---

### 12.5 对照表

| 方式 | 是否持续消耗 CPU | 是否离开 runnable | 是否需要唤醒 | 典型用途 |
| --- | --: | --: | --: | --- |
| 阻塞 | 否 | 是 | 是 | I/O、锁、网络、wait |
| sleep | 否 | 是 | 定时器唤醒 | 等待指定时间 |
| 忙等待 | 是 | 否 | 否 | 极短条件等待 |
| 自旋 | 是 | 否 | 否 | 极短锁临界区 |
| yield | 暂时让出 | 否 | 否 | 调度提示，不保证顺序 |

---

## 13. 进程切换与线程切换

### 13.1 调度器眼中都是 task 切换

调度器真正执行的是：

```text
task A → task B
```

它不会先进行抽象分类：

```text
这是进程切换
还是线程切换
```

所谓进程切换与线程切换，主要区别在于：

> 前后两个 task 共享了哪些资源。

---

### 13.2 同一进程内的线程切换

```text
Process P
├── Thread A
└── Thread B
```

通常共享：

- `mm`
- 用户地址空间
- 页表
- 代码
- 堆
- mmap
- 文件描述符表

独立拥有：

- 寄存器
- 用户栈
- 内核栈
- TLS
- 调度状态
- TID
- signal mask

切换时通常需要：

```text
保存 A 寄存器
切换到 B 的内核栈
恢复 B 寄存器
恢复线程相关状态
```

通常不需要切换成另一套用户页表。

---

### 13.3 不同进程之间的切换

```text
Process P1 / Thread A
        ↓
Process P2 / Thread B
```

除了寄存器和栈切换外，通常还需要：

- 切换 `mm`
- 切换页表上下文
- 处理 TLB
- 更新与地址空间相关的 CPU 状态

因此不同地址空间之间切换的成本通常更高。

---

### 13.4 不要死记“进程一定换页表”

更准确的判断标准是：

```text
prev->mm == next->mm ?
```

如果相同：

- 通常无需切换用户地址空间

如果不同：

- 通常需要切换内存上下文

还有一种特殊情况是内核线程。

内核线程可能没有普通用户地址空间，其 `mm` 处理方式又有所不同。

因此源码学习时，最好始终看：

- `prev->mm`
- `next->mm`
- `active_mm`
- `switch_mm`
- `context_switch`

---

## 14. 多核并行与 CPU affinity

### 14.1 并发与并行

单核 CPU 上多个线程轮流执行：

```text
时间 ─────────────────────────────►

CPU0: AAAA BBB CC AAA BBBB CC
```

这是并发。

多核 CPU 上多个线程同时运行：

```text
CPU0: task A
CPU1: task B
CPU2: task C
CPU3: task D
```

这是并行。

---

### 14.2 逻辑 CPU

假设机器有：

- 4 个物理核心
- 每核心 2 个硬件线程

Linux 可能看到：

```text
CPU0 CPU1 CPU2 CPU3 CPU4 CPU5 CPU6 CPU7
```

也就是 8 个逻辑 CPU。

调度器以逻辑 CPU 为主要调度单位。

---

### 14.3 每个 CPU 有自己的 current task

可以理解为：

```text
CPU0.current = task A
CPU1.current = task B
CPU2.current = task C
CPU3.current = idle task
```

每个 CPU 都有自己的：

- 当前 task
- runqueue
- 调度时钟
- 调度统计
- idle task
- 本地调度状态

---

### 14.4 什么是 CPU affinity

CPU affinity 表示：

> 一个 task 被允许在哪些 CPU 上运行。

例如：

```text
task A affinity = CPU 0-3
task B affinity = CPU 4
```

意味着：

```text
A 可以在 CPU0、CPU1、CPU2、CPU3 运行
B 只能在 CPU4 运行
```

---

### 14.5 CPU affinity 的作用

CPU affinity 常用于：

- 减少线程在 CPU 之间迁移
- 提高 cache locality
- 减少 TLB 和 cache 冷启动
- 隔离关键任务
- 隔离实时任务
- NUMA 优化
- 网络中断和业务线程配对
- 性能测试
- 避免关键线程互相干扰

---

### 14.6 affinity 过窄的代价

假设：

```text
task A 只能运行在 CPU0
CPU0 非常忙
CPU1、CPU2、CPU3 空闲
```

A 仍然不能使用其他 CPU。

因此：

```text
affinity 越严格
    │
    ├── locality 可能更好
    └── 调度灵活性可能更差
```

---

### 14.7 pthread 与 affinity

新 pthread 通常会继承创建它的线程的 CPU affinity mask。

例如：

```text
creator affinity = CPU 2-3
        │
        ▼
pthread_create
        │
        ▼
new thread affinity = CPU 2-3
```

除非程序或系统后续修改它。

---

## 15. pthread、Go goroutine 与 Linux task

### 15.1 pthread：通常是 1:1

在现代 Linux 上通常可以理解为：

```text
一个 pthread
      │
      ▼
一个 Linux task
      │
      ▼
一个 TID
      │
      ▼
直接进入 Linux 调度器
```

例如：

```text
pthread A → Linux task 1001
pthread B → Linux task 1002
pthread C → Linux task 1003
```

Linux 调度器直接决定这些 pthread 对应的 task 何时获得 CPU。

---

### 15.2 goroutine 不是 Linux task

Go goroutine 是 Go runtime 管理的用户态执行单元。

Go 调度器常用三个概念描述：

```text
G = goroutine
M = machine，即操作系统线程
P = 执行 Go 代码所需的调度资源
```

关系：

```text
很多 G
  │
  ▼
Go runtime 调度
  │
  ▼
少量或动态数量的 M
  │
  ▼
Linux task
  │
  ▼
Linux scheduler
  │
  ▼
CPU
```

例如：

```text
G1 ─┐
G2 ─┤
G3 ─┤── Go scheduler ── M1 ── Linux task 2001
G4 ─┤                 └─ M2 ── Linux task 2002
G5 ─┘
```

---

### 15.3 G、M、P 的基本关系

可以简化理解为：

- G：等待执行的 goroutine
- M：真正对应 Linux task 的 OS thread
- P：允许运行 Go 代码的逻辑处理器资源

只有 M 拿到 P，才能执行普通 Go 代码。

```text
G
│
▼
P
│
▼
M
│
▼
Linux CPU
```

---

### 15.4 goroutine 等待 channel

例如：

```go
v := <-ch
```

如果 channel 没有数据：

```text
G1 waiting
```

Go runtime 可以只挂起 G1：

```text
G1 阻塞
    │
    ▼
M 和 P 不一定阻塞
    │
    ▼
M/P 可以继续运行 G2
```

因此 goroutine 阻塞不一定意味着 Linux task 阻塞。

---

### 15.5 goroutine 等待网络

Go 网络库通常配合：

- epoll
- kqueue
- IOCP
- runtime netpoll

进行异步事件等待。

Linux 下可以简化为：

```text
G1 调用网络 read
       │
       ▼
fd 当前不可读
       │
       ▼
G1 被 Go runtime 挂起
       │
       ▼
M/P 继续运行其他 G
       │
       ▼
epoll 等待事件
       │
       ▼
网络数据到达
       │
       ▼
G1 重新成为 runnable goroutine
```

因此：

```text
10 万个等待网络的 goroutine
≠
10 万个持续阻塞的 Linux task
```

---

### 15.6 goroutine 进入真正阻塞的系统调用

某些系统调用会真正阻塞当前 M 对应的 Linux task：

```text
G1 在 M1 上执行阻塞 syscall
          │
          ▼
M1 对应的 Linux task 阻塞
          │
          ▼
Go runtime 将 P 转交给其他 M
          │
          ▼
M2 继续运行其他 goroutine
```

所以 Go 程序存在两层调度：

```text
第一层：
    Go scheduler 调度 G 到 M/P

第二层：
    Linux scheduler 调度 M 对应的 Linux task 到 CPU
```

---

### 15.7 Go 调度器与 cgroup

在容器中，Go runtime 还会受到：

- 可见逻辑 CPU 数
- CPU affinity
- cpuset
- cgroup CPU quota
- GOMAXPROCS

影响。

例如容器虽然运行在 64 核宿主机上，但：

```text
cpuset.cpus = 4-7
```

则容器任务只能使用 4 个逻辑 CPU。

如果：

```text
cpu.max = 200000 100000
```

表示每 100ms 周期最多使用 200ms CPU 时间，可以近似理解为 2 个 CPU 的吞吐额度。

Go runtime 的并行度需要结合这些限制理解。

---

## 16. 容器、namespace 与 cgroup

### 16.1 容器没有独立的硬件调度器

普通容器中的线程最终仍然是宿主机 Linux task：

```text
Container application
        │
        ▼
Host Linux task
        │
        ▼
Host Linux scheduler
        │
        ▼
Physical CPU
```

容器不会创建一套完全独立的 CPU 调度器。

---

### 16.2 namespace 的作用

Namespace 主要解决：

> task 看见什么？

常见 namespace：

```text
PID namespace
    看见不同的 PID 视图

mount namespace
    看见不同挂载树

network namespace
    看见独立网络栈视图

UTS namespace
    看见不同 hostname

IPC namespace
    看见不同 IPC 对象

user namespace
    看见不同 UID/GID 映射
```

例如同一个 task：

```text
容器内 PID = 1
宿主机 PID = 38271
```

底层仍然是同一个 Linux task。

只是不同 PID namespace 中的编号不同。

---

### 16.3 namespace 与调度

Namespace 通常不会直接决定 task 能用多少 CPU。

它主要改变：

- 可见性
- 标识符
- 资源视图
- 系统调用语义中的隔离范围

CPU 资源分配主要由 cgroup 和调度器约束。

---

### 16.4 cgroup 的作用

Cgroup 主要解决：

> task 可以使用多少资源，以及多个工作负载如何竞争资源？

CPU 相关常见控制：

```text
cpu.weight
    与其他 cgroup 竞争时的相对权重

cpu.max
    CPU 带宽配额和周期

cpuset.cpus
    允许使用哪些 CPU

cpuset.mems
    允许使用哪些 NUMA memory nodes

cpu.uclamp.min
cpu.uclamp.max
    利用率约束
```

---

### 16.5 cpu.weight

`cpu.weight` 表示不同 cgroup 竞争 CPU 时的相对权重。

例如：

```text
cgroup A weight = 100
cgroup B weight = 200
```

当二者都持续需要 CPU 时，B 通常会获得更大的相对份额。

但它不是绝对 CPU 数量保证。

---

### 16.6 cpu.max

例如：

```text
cpu.max = 50000 100000
```

可以近似理解为：

```text
每 100ms 周期
最多使用 50ms CPU 时间
```

也就是约 0.5 个 CPU 的持续吞吐额度。

注意：

- 它不是固定绑定某一个 CPU
- task 可以在多个 CPU 间迁移
- 但总 CPU 时间受配额约束
- 配额耗尽后，cgroup 可能被 throttled

---

### 16.7 cpuset.cpus

例如：

```text
cpuset.cpus = 2-5
```

表示该 cgroup 中的 task 只能运行在：

```text
CPU2 CPU3 CPU4 CPU5
```

这会进一步限制 task 的实际 CPU affinity。

可以理解为：

```text
task 设置的 affinity
        ∩
cgroup cpuset.cpus
        =
实际允许 CPU 集合
```

---

### 16.8 容器中看到的状态

容器内执行：

```bash
ps
top
cat /proc/<pid>/status
```

看到的仍然是 Linux task 状态：

```text
R S D T Z
```

只是以下内容可能受到隔离影响：

- PID 编号
- 能看见哪些进程
- `/proc` 挂载视图
- cgroup 统计
- CPU 可见范围

---

## 17. gVisor 中的对应模型

gVisor 比普通容器多了一层用户态内核 Sentry。

---

### 17.1 普通容器调用链

普通容器大致是：

```text
Container application
        │ syscall
        ▼
Host Linux kernel
        │
        ▼
Hardware
```

容器应用发出的系统调用直接进入宿主 Linux 内核。

---

### 17.2 gVisor 调用链

gVisor 大致是：

```text
Sandboxed application
        │ syscall / page fault / exception
        ▼
gVisor Sentry
用户态实现 Linux 内核语义
        │ 必要的 host syscall
        ▼
Host Linux kernel
        │
        ▼
Hardware
```

因此 gVisor 中需要区分：

- guest application 的线程
- Sentry 中的 Task
- Go runtime goroutine
- Sentry 的 host Linux thread
- systrap stub thread
- host Linux scheduler

---

### 17.3 gVisor 中的 Task

在 gVisor Sentry 中，可以先建立如下对应：

```text
Guest Linux thread
        │
        ▼
gVisor kernel.Task
        │
        ▼
task run-loop goroutine
```

每个 guest task 的执行状态机通常由一个 Go goroutine 驱动。

因此出现了三层调度：

```text
第一层：Guest task
    guest 应用理解的 Linux thread

第二层：Go goroutine
    Sentry 中执行 guest task 状态机

第三层：Host Linux task
    执行 Go runtime M 的宿主线程
```

最终真正获得物理 CPU 的仍然是 host Linux task。

---

### 17.4 gVisor 中的阻塞

原生 Linux 中常见模型：

```text
task_struct
    │
    ▼
Linux wait queue
    │
    ▼
schedule()
```

gVisor Sentry 中，guest task 的等待很多时候可以表现为：

```text
kernel.Task
    │
    ▼
task goroutine
    │
    ▼
等待 channel / waiter / blocker
    │
    ▼
Go scheduler 运行其他 goroutine
```

可能的唤醒来源：

- 文件可读
- socket 可读
- 定时器到期
- 信号到达
- 其他 task 通知
- checkpoint interrupt
- 外部事件
- host fd 事件

---

### 17.5 guest task 阻塞不一定等于 host thread 阻塞

这是理解 gVisor 的关键。

例如：

```text
Guest Task A 调用 read
        │
        ▼
Sentry 判断当前无数据
        │
        ▼
Task A 对应 goroutine 阻塞
        │
        ▼
Go runtime 在相同 M 上运行其他 goroutine
```

此时：

- guest task A 是阻塞的
- A 对应的 goroutine 是等待的
- host Linux task 可能仍在运行其他 Sentry goroutine

所以：

```text
guest task 阻塞
≠
host Linux task 必然阻塞
```

---

### 17.6 systrap 下的执行链路

使用 systrap platform 时，可以先建立下面的概念模型：

```text
Guest application code
运行于 stub thread
        │
        │ syscall
        ▼
seccomp trap / signal
        │
        ▼
sysmsg signal handler
        │
        ▼
通知 Sentry
        │
        ▼
Sentry task goroutine
处理 guest syscall
        │
        ├── 可以立即完成
        │       │
        │       ▼
        │   恢复 stub thread
        │
        └── 需要等待
                │
                ▼
          Sentry task 阻塞
                │
                ▼
          等待事件通知
                │
                ▼
          再次处理
                │
                ▼
          恢复 guest 应用
```

---

### 17.7 分析 gVisor 调度问题时要问四个问题

遇到 gVisor 中的“线程为什么没运行”时，要分别判断：

#### 1. Guest task 是否 runnable

guest 内核语义中的线程是否允许继续执行？

#### 2. Task goroutine 是否 runnable

Sentry 中对应的 Go goroutine 是否正在等待 channel、锁或事件？

#### 3. Host Linux task 是否 runnable

执行 Go runtime M 的宿主线程是否被 Linux 阻塞或抢占？

#### 4. Host cgroup 是否允许继续使用 CPU

是否受到：

- cpu.max
- cpu.weight
- cpuset
- host CPU 竞争

限制？

---

### 17.8 原生 Linux 与 gVisor 对照

| 原生 Linux           | gVisor Sentry                 |
| -------------------- | ----------------------------- |
| `task_struct`        | `kernel.Task`                 |
| 内核中的线程执行路径 | Task run-loop goroutine       |
| Linux wait queue     | waiter/channel/blocker        |
| `schedule()` 睡眠    | goroutine 阻塞或等待          |
| `wake_up()`          | event/channel notification    |
| Linux scheduler      | Go scheduler + host scheduler |
| 用户进程系统调用     | guest syscall 进入 Sentry     |
| 内核地址空间         | Sentry 用户态内核实现         |

这个表只是整体概念映射，不表示实现细节完全一一对应。

---

## 18. 一次阻塞式 socket read 的完整链路

下面把前面的概念串成一条完整链路。

---

### 18.1 创建线程

用户程序调用：

```c
pthread_create(&thread, NULL, worker, NULL);
```

简化过程：

```text
pthread_create
    │
    ▼
clone
    │
    ▼
创建 task_struct
    │
    ▼
继承或设置地址空间、文件表、affinity
    │
    ▼
wake_up_new_task
    │
    ▼
进入某个 CPU runqueue
```

此时新线程状态：

```text
runnable
```

还不一定已经运行。

---

### 18.2 获得 CPU

调度器选择新线程：

```text
new task in runqueue
        │
        ▼
pick next task
        │
        ▼
context switch
        │
        ▼
恢复新线程寄存器与栈
```

此时状态：

```text
running
```

---

### 18.3 执行用户代码

```c
void *worker(void *arg) {
    char buf[1024];

    int n = read(socket_fd, buf, sizeof(buf));

    process(buf, n);
    return NULL;
}
```

执行链：

```text
用户态 worker
      │
      ▼
调用 read
      │
      ▼
系统调用入口
      │
      ▼
进入内核态
```

注意：

```text
这里仍然可能是同一个 task
尚未发生 task 上下文切换
```

---

### 18.4 内核发现没有数据

```text
sys_read
   │
   ▼
socket read path
   │
   ▼
socket receive queue 为空
   │
   ▼
当前操作不能完成
```

如果 fd 是阻塞模式，内核会：

```text
将 task 加入 socket 等待结构
        │
        ▼
设置 task sleeping 状态
        │
        ▼
调用 schedule()
```

---

### 18.5 切换到另一个 task

```text
保存 worker 的内核上下文
        │
        ▼
从 runqueue 选择 task B
        │
        ▼
切换寄存器和内核栈
        │
        ▼
必要时切换 mm
        │
        ▼
CPU 开始运行 task B
```

worker 状态：

```text
sleeping
```

task B 状态：

```text
running
```

---

### 18.6 网络数据到达

```text
网卡收到 packet
      │
      ▼
中断 / NAPI
      │
      ▼
网络协议栈处理
      │
      ▼
数据放入 socket receive queue
      │
      ▼
socket 变为可读
      │
      ▼
唤醒等待者
```

worker 状态变化：

```text
sleeping → runnable
```

然后被放入某个 CPU 的 runqueue。

---

### 18.7 再次获得 CPU

调度器稍后选择 worker：

```text
worker runnable
      │
      ▼
context switch
      │
      ▼
worker running
```

它从之前暂停的内核位置继续执行：

```text
schedule() 返回
      │
      ▼
重新检查 socket 条件
      │
      ▼
发现已有数据
      │
      ▼
将数据复制到用户 buf
      │
      ▼
read 返回
```

---

### 18.8 返回用户态

```text
内核态 read
      │
      ▼
恢复用户态寄存器
      │
      ▼
系统调用返回
      │
      ▼
继续执行 worker
```

用户代码继续：

```c
process(buf, n);
```

---

### 18.9 线程退出

worker 返回：

```text
worker return
    │
    ▼
pthread 线程退出路径
    │
    ▼
task 退出
    │
    ▼
释放线程资源
```

如果这是整个线程组的最后一个线程，则进程进入整体退出路径。

父进程后续可以通过：

```text
waitpid
waitid
```

读取退出状态并完成回收。

---

### 18.10 完整状态机

```text
创建
 │
 ▼
runnable
 │
 │ 被调度
 ▼
running
 │
 ├──────────── 被抢占 ────────────┐
 │                                │
 │                                ▼
 │                             runnable
 │                                │
 │                                └──── 再次调度
 │
 ├──────────── read 无数据
 │
 ▼
sleeping
 │
 │ 网络数据到达
 ▼
runnable
 │
 │ 再次调度
 ▼
running
 │
 │ read 返回，继续用户代码
 ▼
exit
 │
 ▼
zombie / dead
 │
 │ wait
 ▼
reaped
```

---

## 19. 最重要的整体结论

### 19.1 调度对象

Linux 调度器真正调度的是：

```text
task
```

也就是线程级执行实体。

---

### 19.2 running 与 runnable 不同

```text
running:
    正在 CPU 上执行

runnable:
    可以执行，但正在等待 CPU
```

Linux 的 `TASK_RUNNING` 宏观上包含这两种情况。

---

### 19.3 被唤醒不等于立即运行

```text
wakeup
  → sleeping 变为 runnable
  → 加入 runqueue
  → 等待调度器选择
  → running
```

---

### 19.4 进入内核态不等于 task 切换

```text
A user → A kernel → A user
```

可能完全没有切换到其他 task。

---

### 19.5 阻塞的本质

阻塞表示：

> 当前操作需要等待一个尚未发生的事件，继续占用 CPU 没有意义。

---

### 19.6 等待队列连接等待者和事件

等待队列负责组织：

```text
谁正在等待
等待什么条件
条件满足后唤醒谁
```

---

### 19.7 上下文切换的核心

上下文切换主要处理：

- 寄存器
- 栈
- task 状态
- 调度状态
- 线程相关状态
- 必要时切换地址空间
- 必要时处理 TLB

---

### 19.8 进程切换和线程切换的真正差异

更准确的判断不是名称，而是：

```text
prev->mm 与 next->mm 是否相同
```

---

### 19.9 多核实现真正并行

多个逻辑 CPU 可以同时运行多个 task。

CPU affinity 决定 task 被允许在哪些 CPU 上运行。

---

### 19.10 Go 存在两层调度

```text
goroutine
    │ Go scheduler
    ▼
OS thread / Linux task
    │ Linux scheduler
    ▼
CPU
```

---

### 19.11 gVisor 又增加一层

```text
Guest Linux task
        │
        ▼
Sentry Task goroutine
        │
        ▼
Host Linux task
        │
        ▼
Physical CPU
```

---

## 20. Linux 与 gVisor 源码学习顺序

建立完整模型后，再进入源码。

---

### 20.1 第一阶段：task 状态定义

重点文件：

```text
include/linux/sched.h
```

关注：

```c
struct task_struct
TASK_RUNNING
TASK_INTERRUPTIBLE
TASK_UNINTERRUPTIBLE
TASK_STOPPED
EXIT_ZOMBIE
EXIT_DEAD
```

学习目标：

- task 状态存在哪里
- 哪些状态属于可运行
- 哪些状态属于睡眠
- 退出状态与运行状态如何区分

---

### 20.2 第二阶段：线程创建到进入 runqueue

重点文件：

```text
kernel/fork.c
kernel/sched/core.c
```

关注函数：

```text
kernel_clone
copy_process
wake_up_new_task
```

建立链路：

```text
clone
  → kernel_clone
  → copy_process
  → 创建 task_struct
  → wake_up_new_task
  → enqueue
  → runnable
```

---

### 20.3 第三阶段：调度主路径

重点文件：

```text
kernel/sched/core.c
```

关注函数：

```text
schedule
__schedule
pick_next_task
context_switch
switch_to
```

学习时重点回答：

1. 当前 task 为什么进入 `schedule()`？
2. `prev` 是谁？
3. `next` 是在哪里选择的？
4. task 状态如何影响是否重新入队？
5. 上下文切换发生在哪一层？
6. 地址空间在哪里切换？

---

### 20.4 第四阶段：普通调度类

重点文件：

```text
kernel/sched/fair.c
```

先关注整体行为：

```text
enqueue_task_fair
dequeue_task_fair
pick_next_task_fair
wakeup_preempt
```

再逐步学习：

- `sched_entity`
- 权重
- 虚拟运行时间
- lag
- virtual deadline
- EEVDF
- 唤醒抢占
- 负载均衡

暂时不要一开始深入复杂数学。

---

### 20.5 第五阶段：等待队列

重点文件：

```text
include/linux/wait.h
kernel/sched/wait.c
kernel/sched/core.c
```

关注：

```text
prepare_to_wait
finish_wait
wake_up
default_wake_function
try_to_wake_up
```

学习链路：

```text
设置 task 状态
  → 加入等待队列
  → schedule
  → 事件发生
  → wake_up
  → try_to_wake_up
  → 重新入队
```

---

### 20.6 第六阶段：结合具体子系统

等待队列不能只看抽象实现，还需要结合实际场景。

推荐依次阅读：

1. completion
2. pipe
3. eventfd
4. socket
5. epoll
6. waitpid
7. futex

每次都回答：

```text
等待条件是什么？
等待者在哪里注册？
谁修改条件？
谁调用 wakeup？
醒来后在哪里重新检查条件？
```

---

### 20.7 第七阶段：futex

重点目录：

```text
kernel/futex/
```

关注完整链路：

```text
FUTEX_WAIT
  → 检查用户内存值
  → 构造等待项
  → 加入 futex queue
  → task 睡眠

FUTEX_WAKE
  → 查找等待项
  → 唤醒 task
  → task 进入 runqueue
```

然后连接到：

- pthread mutex
- condition variable
- Go runtime semaphore
- 用户态原子操作
- 无竞争快速路径
- 竞争慢速路径

---

### 20.8 第八阶段：架构相关上下文切换

根据机器架构选择：

```text
arch/x86/
arch/arm64/
```

重点理解：

- 系统调用入口
- 中断/异常入口
- pt_regs
- 用户寄存器保存
- 内核栈
- switch_to
- 页表寄存器
- TLB/ASID/PCID

这一阶段再深入具体寄存器和汇编。

---

### 20.9 第九阶段：gVisor Task 模型

推荐阅读：

```text
pkg/sentry/kernel/README.md
pkg/sentry/kernel/task_run.go
pkg/sentry/kernel/task_block.go
pkg/sentry/kernel/task_syscall.go
```

重点建立：

```text
Guest task state
    │
    ▼
Task run-loop
    │
    ▼
Block / interrupt / wakeup
    │
    ▼
继续执行 guest syscall 或用户代码
```

---

### 20.10 第十阶段：gVisor systrap

推荐阅读：

```text
pkg/sentry/platform/systrap/README.md
pkg/sentry/platform/systrap/
```

重点理解：

- stub thread
- sysmsg
- seccomp trap
- SIGSYS
- Sentry 与 stub 的通信
- guest syscall 如何停止
- guest task 如何恢复
- host Linux scheduler 如何参与

始终画出：

```text
Guest application thread
        │
        ▼
stub thread
        │
        ▼
Sentry task goroutine
        │
        ▼
Go M / host Linux task
        │
        ▼
Host CPU
```

---

## 21. 推荐实验

### 21.1 观察线程状态

写一个程序分别创建：

- 忙循环线程
- sleep 线程
- pipe read 阻塞线程
- mutex 等待线程

然后观察：

```bash
ps -eLo pid,tid,stat,psr,comm,wchan
```

重点看：

- `STAT`
- `PSR`
- `WCHAN`
- PID 与 TID
- running 与 sleeping 的区别

---

### 21.2 观察上下文切换

可以使用：

```bash
pidstat -w -p <pid> 1
```

观察：

- voluntary context switches
- nonvoluntary context switches

对应：

```text
voluntary:
    read/sleep/wait/futex 等主动阻塞

nonvoluntary:
    被调度器抢占
```

---

### 21.3 使用 strace 观察阻塞系统调用

例如：

```bash
strace -f -ttT ./program
```

关注：

- `read`
- `futex`
- `nanosleep`
- `wait4`
- `epoll_wait`

以及系统调用持续时间。

---

### 21.4 使用 perf sched

可以尝试：

```bash
sudo perf sched record ./program
sudo perf sched timehist
```

观察：

- task 什么时候进入 runnable
- 等待了多久才获得 CPU
- 什么时候发生上下文切换
- 哪个 task 抢占了哪个 task

---

### 21.5 CPU affinity 实验

将程序限制到单 CPU：

```bash
taskset -c 0 ./program
```

再允许多个 CPU：

```bash
taskset -c 0-3 ./program
```

比较：

- 多线程是否并行
- 总运行时间
- task 的 `PSR`
- 上下文切换次数

---

### 21.6 cgroup CPU 实验

在 cgroup v2 中设置：

```text
cpu.max
cpu.weight
cpuset.cpus
```

观察：

- runnable task 是否一直等待 CPU
- cgroup 是否发生 throttling
- affinity 与 cpuset 的交集
- Go 程序的并行度变化

---

### 21.7 Go goroutine 实验

创建大量 goroutine：

1. 等待 channel
2. 等待网络
3. 调用阻塞 syscall
4. 忙循环

同时观察：

```bash
ps -eLo pid,tid,stat,psr,comm
```

以及 Go runtime：

```bash
GODEBUG=schedtrace=1000,scheddetail=1
```

理解：

```text
goroutine 数量
≠
Linux task 数量
```

---

## 总结

这一阶段可以用一条完整链路概括：

```text
线程创建
    │
    ▼
Linux task 进入 runqueue
    │
    ▼
调度器选择 task
    │
    ▼
task 获得 CPU
    │
    ▼
执行用户态代码
    │
    ▼
系统调用进入内核态
    │
    ├── 条件已满足 → 直接返回
    │
    └── 条件未满足
             │
             ▼
        加入等待结构
             │
             ▼
        task 阻塞并 schedule
             │
             ▼
        CPU 执行其他 task
             │
             ▼
        外部事件发生
             │
             ▼
        wake_up / try_to_wake_up
             │
             ▼
        task 重新进入 runqueue
             │
             ▼
        再次获得 CPU
             │
             ▼
        从系统调用返回
             │
             ▼
        继续执行用户代码
             │
             ▼
        exit / exit_group
             │
             ▼
        zombie / wait / 回收
```

当这条链路建立以后，再阅读：

```text
clone
schedule
context_switch
try_to_wake_up
wait queue
futex
Go scheduler
gVisor Task
systrap
```

就不再是孤立地看函数，而是在追踪一个 task 从创建、运行、阻塞、唤醒到退出的完整生命周期。
