---
title: 'Linux clone 与进程生命周期：创建、退出与回收'
description: 从 fork、clone 和 pthread_create 追踪 task 的创建与资源共享，再解释退出、僵尸进程、waitpid 和 waitid。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux man-pages · clone(2)'
    url: https://man7.org/linux/man-pages/man2/clone.2.html
  - label: 'Linux man-pages · fork(2)'
    url: https://man7.org/linux/man-pages/man2/fork.2.html
  - label: 'Linux man-pages · pthread_create(3)'
    url: https://man7.org/linux/man-pages/man3/pthread_create.3.html
  - label: 'Linux man-pages · wait(2)'
    url: https://man7.org/linux/man-pages/man2/wait.2.html
---

概念背景见 [Linux 进程与线程](../linux-processes-and-threads/)。创建进程与替换程序映像经常一起出现，后者的完整过程见 [Linux execve 与进程映像](../linux-execve/)。

> 从 `fork`、`pthread_create`、parent/child、thread group，一直到 `exit`、zombie、`waitpid` 与 `waitid`

---

## 1. 为什么要把这些概念放在一起学习

下面这些词经常分别出现：

- `clone`
- `fork`
- `pthread_create`
- parent / child
- thread group
- `exit`
- `exit_group`
- zombie
- `waitpid`
- `waitid`
- wait status

如果逐个死记，很容易产生混乱。例如：

- 进程和线程到底是不是两种完全不同的内核对象？
- `fork` 和 `clone` 是什么关系？
- `pthread_create` 是否完全由用户空间实现？
- 一个线程退出，为什么整个进程有时还在？
- 子进程已经结束，为什么 `ps` 中仍然能看到？
- `waitpid()` 返回的 `status` 为什么不能直接当退出码使用？

理解这些问题的关键，是先建立一个统一视角：

> Linux 内核主要创建和调度的是 **task**。
>
> “进程”和“线程”的差异，主要来自 task 之间共享了哪些资源，以及它们是否属于同一个 thread group。

---

## 2. Linux 的统一模型：内核创建的是 task

在用户空间，我们通常使用两个词：

- 进程（process）
- 线程（thread）

但从 Linux 内核的角度看，它们都可以统一理解为某种 **task**。

每个 task 都需要具备独立执行所需的状态，例如：

```text
task
├── TID
├── CPU 寄存器状态
├── 程序计数器
├── 用户栈
├── 内核栈
├── 调度状态
├── 信号屏蔽字
├── 所属 thread group
├── 父子关系
└── 对各种共享资源的引用
```

一个 task 可以引用：

- 虚拟地址空间
- 文件描述符表
- 文件系统上下文
- 信号处理表
- namespace
- credentials
- thread group
- 父子关系结构

因此，进程和线程并不是简单地由“两套完全不同的内核对象”实现。

更准确的说法是：

```text
新 task 与旧 task 共享较少资源
    → 更像一个独立进程

新 task 与旧 task 共享大量资源
    → 更像同一进程中的线程
```

---

### 2.1 task 为什么必须有独立寄存器和栈

即使两个线程共享同一份代码和堆，它们仍然可能同时执行不同函数。

例如：

```c
void worker(void) {
    int value = 10;
    do_work(value);
}
```

两个线程同时执行 `worker()` 时，每个线程都需要保存自己的：

- 局部变量
- 返回地址
- 函数调用链
- 栈指针
- 指令执行位置
- CPU 寄存器内容

所以同一进程中的线程通常：

#### 共享

- 代码段
- 全局变量
- 堆
- `mmap` 映射
- 文件描述符表
- 信号处理方式

#### 独立

- TID
- CPU 寄存器
- 用户栈
- 内核栈
- 调度状态
- 信号屏蔽字
- TLS

示意图：

```text
进程 / Thread Group
┌─────────────────────────────────────────┐
│ 共享：代码、堆、全局变量、FD 表、映射    │
│                                         │
│  Thread A             Thread B          │
│  ┌────────────┐       ┌────────────┐    │
│  │ TID        │       │ TID        │    │
│  │ 寄存器     │       │ 寄存器     │    │
│  │ 用户栈     │       │ 用户栈     │    │
│  │ 内核栈     │       │ 内核栈     │    │
│  └────────────┘       └────────────┘    │
└─────────────────────────────────────────┘
```

---

## 3. PID、TID 与 TGID

理解 `clone`、线程组和退出机制之前，必须分清三个编号：

- PID
- TID
- TGID

---

### 3.1 TID：每个 task 的编号

Linux 中，每一个 task 都有自己的线程 ID：

```text
TID = Thread ID
```

假设一个多线程程序中有三个 task：

```text
Task A: TID = 1000
Task B: TID = 1001
Task C: TID = 1002
```

它们是三个独立的调度对象，可以分别：

- 在不同 CPU 上运行
- 进入睡眠
- 被唤醒
- 接收线程定向信号
- 单独退出

Linux 中可以通过：

```c
gettid();
```

获取当前 task 的 TID。

---

### 3.2 TGID：线程组编号

属于同一个用户进程的多个线程，会组成一个：

```text
thread group
```

整个线程组拥有一个统一编号：

```text
TGID = Thread Group ID
```

例如：

```text
Thread Group: TGID = 1000

├── Task A: TID = 1000
├── Task B: TID = 1001
└── Task C: TID = 1002
```

第一个线程通常是 thread group leader。

一般有：

```text
thread group leader 的 TID == TGID
```

因此：

```text
Task A:
TID  = 1000
TGID = 1000

Task B:
TID  = 1001
TGID = 1000

Task C:
TID  = 1002
TGID = 1000
```

---

### 3.3 用户空间中的 PID 通常对应 TGID

在多线程程序中，每个线程调用：

```c
getpid();
```

通常都会得到相同结果。

例如：

```text
线程 A: getpid() = 1000, gettid() = 1000
线程 B: getpid() = 1000, gettid() = 1001
线程 C: getpid() = 1000, gettid() = 1002
```

可以暂时这样记忆：

```text
TID  = 每个 Linux task 的编号
TGID = 整个线程组的编号
PID  = 用户空间通常看到的进程编号，通常等于 TGID
```

---

## 4. `clone`：Linux 的底层任务创建机制

`clone` 是 Linux 提供的通用任务创建机制。

它做的事情可以概括为：

> 创建一个新 task，并通过 flags 指定新 task 与调用者共享哪些资源。

概念上可以写成：

```c
clone(flags);
```

实际接口还会涉及：

- 子任务栈
- TID 地址
- TLS
- 退出信号
- 其他平台相关参数

但最重要的仍然是 `flags`。

---

### 4.1 `clone` flags 决定共享关系

常见共享维度包括：

- 是否共享虚拟地址空间
- 是否共享文件描述符表
- 是否共享文件系统上下文
- 是否共享信号处理表
- 是否加入同一个 thread group
- 是否共享 System V semaphore 调整状态
- 是否设置 TLS
- 是否创建新的 namespace

一些典型标志：

| 标志                   | 含义                                      |
| ---------------------- | ----------------------------------------- |
| `CLONE_VM`             | 共享虚拟地址空间                          |
| `CLONE_FILES`          | 共享文件描述符表                          |
| `CLONE_FS`             | 共享当前目录、根目录、umask 等            |
| `CLONE_SIGHAND`        | 共享信号处理函数表                        |
| `CLONE_THREAD`         | 加入同一个 thread group                   |
| `CLONE_SYSVSEM`        | 共享 SysV semaphore undo 状态             |
| `CLONE_SETTLS`         | 为新线程设置 TLS                          |
| `CLONE_PARENT_SETTID`  | 在父任务指定地址写入子 TID                |
| `CLONE_CHILD_SETTID`   | 在子任务指定地址写入子 TID                |
| `CLONE_CHILD_CLEARTID` | 线程退出时清零指定地址并唤醒 futex 等待者 |

因此，可以把 `clone` 想象成一个“可配置的 task 创建器”：

```text
创建一个新 task
        +
决定哪些资源共享
        +
决定所属线程组和父子关系
```

---

### 4.2 `clone3`

传统 `clone()` 的参数较复杂，而且不同 CPU 架构上的接口细节可能不同。

Linux 后来提供了 `clone3()`，使用结构体传递参数：

```c
struct clone_args {
    uint64_t flags;
    uint64_t pidfd;
    uint64_t child_tid;
    uint64_t parent_tid;
    uint64_t exit_signal;
    uint64_t stack;
    uint64_t stack_size;
    uint64_t tls;
    /* ... */
};
```

调用形式类似：

```c
clone3(&args, sizeof(args));
```

它的优点包括：

- 参数含义更清晰
- 更容易扩展
- 支持 pidfd
- 更容易指定 stack、TLS、TID 等信息
- 可以支持新的内核特性

但核心模型没有改变：

> `clone3` 仍然是在创建一个 task，并定义它与现有 task 的共享关系。

---

## 5. `fork` 与 `clone` 的关系

---

### 5.1 `fork` 创建一个新的进程执行流

调用：

```c
pid_t pid = fork();
```

之后会出现两个执行流：

```text
父进程
   |
   +------ fork() ------+
                        |
                     子进程
```

父进程中：

```text
fork() 返回子进程 PID
```

子进程中：

```text
fork() 返回 0
```

失败时：

```text
fork() 返回 -1
```

---

### 5.2 `fork` 后父子进程的主要关系

父子进程通常具有：

- 不同 PID/TGID
- 不同的虚拟地址空间
- 不同的文件描述符表
- 不同的 thread group
- 明确的 parent/child 关系
- 子进程退出后可由父进程 `wait`

但它们的初始内容又高度相似：

- 地址空间内容初始相同
- 文件描述符编号初始相同
- 信号处理方式初始相同
- 当前工作目录初始相同
- 环境变量初始相同

---

### 5.3 Copy-on-Write

`fork()` 后，父子进程逻辑上拥有独立地址空间。

但内核通常不会立即复制全部物理内存。

一开始可能是：

```text
父进程页表 ──┐
             ├── 同一个物理页
子进程页表 ──┘
```

这些页面通常被设置成不可直接写入。

当其中一方尝试修改页面时：

1. CPU 触发 page fault
2. 内核复制该物理页
3. 修改方切换到新副本
4. 父子双方以后分别使用自己的页面

```text
修改前：

父页表 ──┐
         ├── 页面 A
子页表 ──┘

子进程写入后：

父页表 ───── 原页面 A
子页表 ───── 页面 A 的副本
```

这就是：

```text
Copy-on-Write
写时复制
```

---

### 5.4 文件描述符表与 open file description

`fork()` 后，父子进程通常各自拥有一张 FD 表：

```text
父进程 FD 表
子进程 FD 表
```

两张表是独立的，但其中的 FD 项可能引用同一个内核打开文件对象：

```text
父进程 fd=3 ──┐
              ├── open file description
子进程 fd=3 ──┘
```

因此父子进程通常会共享该打开文件对象中的：

- 当前文件偏移量
- 文件状态标志
- socket 状态
- pipe 状态

但两张 FD 表本身仍然独立。

例如，子进程关闭自己的 `fd=3`，不会直接删除父进程 FD 表中的 `fd=3`。

---

### 5.5 从 `clone` 角度理解 `fork`

概念上可以把 `fork` 理解为：

```text
创建一个新 task
但不加入调用者的 thread group
不共享同一个虚拟地址空间
拥有独立 TGID
建立传统 parent/child 关系
退出时通常向父进程发送 SIGCHLD
```

因此可以粗略记忆为：

```text
fork ≈ clone 的“创建独立进程”参数组合
```

严格来说，Linux 可能提供不同系统调用入口：

- `fork`
- `vfork`
- `clone`
- `clone3`

但它们在内核中通常会汇入公共的任务创建逻辑。

---

## 6. `pthread_create` 与 `clone` 的关系

调用：

```c
pthread_create(&thread, NULL, worker, NULL);
```

表面上使用的是 POSIX pthread API。

但 Linux 仍然需要创建一个可以被内核调度的新 task。

常见的 Linux pthread 实现是 NPTL。它通常会通过 `clone` 或相关机制创建 task，并设置一组线程共享标志。

概念上类似：

```text
CLONE_VM
CLONE_FS
CLONE_FILES
CLONE_SIGHAND
CLONE_THREAD
CLONE_SYSVSEM
CLONE_SETTLS
CLONE_PARENT_SETTID
CLONE_CHILD_CLEARTID
...
```

不同 libc、内核版本和 CPU 架构的具体细节可能不同，但基本目标一致：

> 创建一个新 task，并让它加入当前进程的 thread group，同时共享进程级资源。

---

### 6.1 `fork` 子进程与 pthread 线程对比

| 资源或属性           | `fork` 子进程      | pthread 新线程 |
| -------------------- | ------------------ | -------------- |
| TID                  | 新 TID             | 新 TID         |
| TGID                 | 新 TGID            | 与原线程相同   |
| `getpid()`           | 与父进程不同       | 与其他线程相同 |
| `gettid()`           | 与父进程不同       | 每个线程不同   |
| 虚拟地址空间         | 独立，初始写时复制 | 共享           |
| 全局变量             | 逻辑独立           | 共享           |
| 堆                   | 逻辑独立           | 共享           |
| 用户栈               | 独立               | 每个线程独立   |
| 文件描述符表         | 复制               | 共享           |
| 信号处理表           | 复制               | 共享           |
| thread group         | 不同               | 相同           |
| 父进程能否 `waitpid` | 可以               | 不可以         |
| 线程等待方式         | 不适用             | `pthread_join` |

---

## 7. parent、child 与 thread group

这是两组不同的关系，不能混在一起。

---

### 7.1 parent/child 是创建与回收关系

假设进程 P 调用 `fork()` 创建 C：

```text
Parent P
└── Child C
```

这种父子关系主要决定：

- 子进程退出后谁收到通知
- 谁有资格等待子进程
- 谁负责回收退出状态
- 父进程退出后子进程由谁接管
- `getppid()` 返回什么

子进程可以调用：

```c
getppid();
```

查看自己的父进程 PID。

---

### 7.2 thread group 是“属于同一进程”的关系

例如：

```text
Thread Group: TGID=1000

├── TID=1000
├── TID=1001
└── TID=1002
```

thread group 关系主要影响：

- `getpid()` 返回值
- 进程级信号投递
- 是否共享进程级资源
- `exit_group` 影响哪些 task
- 进程级退出何时完成
- `/proc/<pid>/task/` 中有哪些线程

---

### 7.3 线程不是传统意义上可 `waitpid` 的 child

假设线程 1000 创建线程 1001：

```text
TGID=1000

├── TID=1000
└── TID=1001
```

线程 1001 虽然由线程 1000 发起创建，但由于它加入了同一个 thread group，所以不能简单理解为：

```text
线程 1000 的普通子进程
```

它退出后不应该使用：

```c
waitpid(1001, ...);
```

而应该使用：

```c
pthread_join(thread, ...);
```

或者把线程设置为 detached。

---

### 7.4 父进程是多线程程序时，谁可以 wait

假设父进程中有多个线程：

```text
父进程 TGID=500

├── TID=500
├── TID=501
└── TID=502
```

线程 501 创建了子进程 1000。

Linux 默认通常允许同一父线程组中的其他线程等待这个子进程。例如线程 502 可以调用：

```c
waitpid(1000, &status, 0);
```

这样更符合“整个进程共同管理子进程”的用户空间模型。

Linux 还有一些更底层的等待选项，例如 `__WNOTHREAD`，可以改变这种行为，但一般应用程序很少直接使用。

---

## 8. 多线程程序调用 `fork` 时发生什么

假设当前进程有三个线程：

```text
进程 TGID=1000

├── TID=1000
├── TID=1001
└── TID=1002
```

现在由线程 1001 调用：

```c
fork();
```

子进程中只会保留调用 `fork()` 的那个执行线程。

结果类似：

```text
父进程 TGID=1000
├── TID=1000
├── TID=1001
└── TID=1002

子进程 TGID=2000
└── TID=2000
```

子进程不会拥有父进程中的另外两个活动线程。

---

### 8.1 为什么这可能造成死锁

假设 `fork()` 发生前：

```text
线程 1002 持有某个互斥锁
```

调用 `fork()` 后：

- 子进程继承了内存状态
- 锁对象仍然可能显示“已加锁”
- 但持有锁的线程 1002 并不存在于子进程中

此时子进程如果再次尝试获取该锁，可能永远无法成功。

```text
父进程中的线程 1002 持锁
          |
       fork
          |
子进程继承“锁已持有”的内存状态
          |
但子进程没有线程 1002
          |
可能死锁
```

因此，多线程程序在 `fork()` 后的子进程中应非常谨慎。

常见安全模式是：

```text
fork
  ↓
子进程尽快 execve
```

不要在 `execve()` 前执行复杂的：

- malloc/free
- 日志库操作
- 带锁的 libc 操作
- 多线程运行时逻辑
- 非 async-signal-safe 函数

---

## 9. 进程和线程的完整生命周期

一个 task 的生命周期可以简化为：

```mermaid
flowchart TD
    A[clone / fork / pthread_create] --> B[创建新 task]
    B --> C[进入可运行状态]
    C --> D[运行]
    D --> E[睡眠 / 等待 / 停止]
    E --> C
    D --> F[退出当前 task]
    D --> G[退出整个 thread group]
    F --> H[释放线程相关资源]
    G --> I[终止线程组内所有 task]
    I --> J[释放进程的大部分资源]
    J --> K{是否需要父进程读取退出状态}
    K -->|否| L[直接销毁]
    K -->|是| M[保留 zombie 记录]
    M --> N[parent 调用 wait]
    N --> O[彻底回收]
```

从进程视角，还可以简化为：

```text
创建
  ↓
运行 / 睡眠 / 停止
  ↓
退出
  ↓
释放大部分资源
  ↓
保留退出状态
  ↓
zombie
  ↓
父进程 wait
  ↓
彻底回收
```

---

## 10. `exit`、`exit_group`、`exit()` 与 `pthread_exit()`

这里最容易混淆，因为多个接口都包含 `exit`。

必须区分：

- 内核系统调用
- libc 函数
- pthread 函数

---

### 10.1 原始 `SYS_exit`：退出当前 task

底层系统调用：

```c
syscall(SYS_exit, status);
```

它的核心语义是：

> 结束当前调用 task，而不是主动结束整个 thread group。

例如：

```text
TGID=1000

├── TID=1000
├── TID=1001
└── TID=1002
```

如果 TID 1001 执行原始 `SYS_exit`：

```text
退出后：

├── TID=1000
└── TID=1002
```

整个进程仍然存在。

---

### 10.2 `exit_group`：退出整个线程组

系统调用：

```c
exit_group(status);
```

语义是：

> 终止当前 thread group 中的所有线程。

例如：

```text
TGID=1000

├── TID=1000 ──退出
├── TID=1001 ──退出
└── TID=1002 ──退出
```

父进程最终观察到的是整个子进程：

```text
PID/TGID=1000
退出状态=status
```

---

### 10.3 C 标准库 `exit()`

调用：

```c
exit(0);
```

这是用户空间的 C 标准库函数。

它通常先执行用户空间清理，例如：

1. 调用 `atexit()` 注册的函数
2. 刷新 stdio 缓冲区
3. 处理标准库管理的资源
4. 最终终止整个进程

在 Linux 多线程程序中，它最终通常会走向整个线程组退出。

---

### 10.4 `_exit()`

调用：

```c
_exit(0);
```

它不会进行通常的标准库清理：

- 不执行 `atexit()` 回调
- 不主动刷新 stdio 缓冲区
- 不执行普通的 C/C++ 用户空间退出清理

它会直接进入进程终止流程。

需要特别注意：

> glibc 提供的 `_exit()` 包装函数，通常以终止整个进程为目标，不应简单等同于原始 `SYS_exit`。

所以要区分：

```text
glibc _exit()
```

和：

```text
syscall(SYS_exit, ...)
```

---

### 10.5 `pthread_exit()`

调用：

```c
pthread_exit(result);
```

表示：

> 结束当前 pthread，但不主动结束同一进程中的其他线程。

例如：

```text
主线程
工作线程 1
工作线程 2
```

工作线程 1 调用 `pthread_exit()` 后：

```text
主线程继续
工作线程 1 退出
工作线程 2 继续
```

---

### 10.6 从 `main()` 返回

```c
int main(void) {
    return 0;
}
```

从 `main()` 返回通常等价于调用：

```c
exit(0);
```

因此通常会终止整个进程，而不是只结束主线程。

如果主线程希望自己退出，同时让其他线程继续运行，可以使用：

```c
pthread_exit(NULL);
```

---

### 10.7 对比总结

| 接口                 | 大致作用范围      | 是否执行标准库清理             |
| -------------------- | ----------------- | ------------------------------ |
| 原始 `SYS_exit`      | 当前 task         | 否                             |
| `pthread_exit()`     | 当前 pthread      | pthread 线程清理               |
| `exit_group`         | 整个 thread group | 内核系统调用本身不做 libc 清理 |
| `exit()`             | 整个进程          | 是                             |
| `_exit()`            | 整个进程          | 否                             |
| `return` from `main` | 整个进程          | 通常等价于 `exit()`            |

---

## 11. 什么是 zombie

子进程退出后，内核不能总是立刻删除全部信息。

因为父进程可能仍然需要知道：

- 子进程是否正常退出
- 退出码是多少
- 是否被信号杀死
- 被哪个信号杀死
- 是否产生 core dump
- 子进程消耗了多少 CPU 时间

因此，子进程退出后，内核会暂时保留少量退出信息。

这个状态称为：

```text
zombie process
僵尸进程
```

---

### 11.1 zombie 已经不再运行

Zombie 并不是“还在运行但失去控制”的进程。

它已经：

- 不再执行用户代码
- 不再被正常调度
- 地址空间通常已经释放
- 文件描述符通常已经关闭
- 大部分内核资源已经释放

内核主要保留：

- PID
- 退出原因
- 退出码或终止信号
- 资源统计
- 父子关系
- 少量 task 元数据

可以把它理解为一张“死亡记录”：

```text
PID: 2001
状态: 已退出
退出原因: exit(42)
等待回收者: parent 1000
```

---

### 11.2 为什么必须暂时保留

假设子进程刚退出，父进程随后调用：

```c
waitpid(2001, &status, 0);
```

父进程需要获取退出信息。

如果内核在子进程退出时立刻删除全部记录，父进程将无法知道：

- 哪个子进程退出
- 是正常退出还是信号终止
- 退出码是什么

因此生命周期是：

```text
子进程退出
    ↓
释放大部分资源
    ↓
保留退出信息
    ↓
成为 zombie
    ↓
父进程 wait
    ↓
彻底删除记录
```

---

### 11.3 如果父进程一直不 wait

如果父进程一直运行，却从不调用等待接口：

```text
父进程仍在运行
子进程已经退出
父进程不 wait
```

那么子进程可能长期处于：

```text
Z
zombie
<defunct>
```

`ps` 中可能看到：

```text
PID   PPID  STAT  COMMAND
1001  1000  Z     child <defunct>
```

单个 zombie 占用资源很少，但大量 zombie 会持续占用：

- PID
- task 表项
- 内核管理结构

最终可能影响新进程创建。

---

## 12. 什么是回收 reap

父进程调用 `wait` 系列接口，读取子进程的退出状态，并让内核删除其 zombie 记录，这一过程称为：

```text
reap
回收
```

例如：

```c
int status;
pid_t pid = waitpid(child_pid, &status, 0);
```

这次调用通常完成两件事：

1. 把子进程退出状态返回给父进程
2. 让内核彻底删除该 zombie 的残留记录

因此：

> `wait` 不只是等待，它还承担回收职责。

---

## 13. orphan 与 zombie 的区别

这两个概念经常被混淆。

---

### 13.1 orphan：父进程先退出

```text
父进程先退出
子进程仍然运行
```

这个子进程称为孤儿进程：

```text
orphan process
```

它并不是 zombie，因为它仍然可能继续运行。

孤儿进程会被重新托管给：

- 最近的 child subreaper
- 或当前 PID namespace 中的 init 进程

---

### 13.2 zombie：子进程先退出

```text
子进程已经退出
父进程尚未 wait
```

这才是 zombie。

---

### 13.3 对比

| 状态   | 谁先退出     | 子进程是否仍运行 | 核心问题               |
| ------ | ------------ | ---------------: | ---------------------- |
| orphan | 父进程先退出 |           通常是 | 需要新的父进程托管     |
| zombie | 子进程先退出 |               否 | 等待父进程读取退出状态 |

如果 zombie 的父进程随后也退出，该 zombie 通常会被重新托管给 subreaper 或 PID namespace 中的 init，随后由新的父进程完成回收。

---

## 14. `SIGCHLD` 的作用

当可等待的子进程发生某些状态变化时，父进程通常会收到：

```text
SIGCHLD
```

可能触发 `SIGCHLD` 的情况包括：

- 子进程正常退出
- 子进程被信号终止
- 子进程停止
- 子进程从停止状态继续运行

父进程可以注册信号处理函数，然后进行非阻塞回收：

```c
void handler(int sig) {
    while (waitpid(-1, NULL, WNOHANG) > 0) {
    }
}
```

这里使用循环的原因是：

> 一次 `SIGCHLD` 到达时，可能已经有多个子进程等待回收。

真实程序中还要注意：

- 信号处理函数只能安全调用 async-signal-safe 函数
- 正确处理 `errno`
- 防止竞态
- 也可以使用 `signalfd` 或事件循环统一处理信号

---

## 15. `waitpid`：等待并回收子进程

函数原型：

```c
pid_t waitpid(pid_t pid, int *status, int options);
```

它用于：

> 等待一个或一组子进程发生目标状态变化，并获取编码后的 wait status。

---

### 15.1 `pid` 参数

#### `pid > 0`

等待指定 PID 的子进程：

```c
waitpid(1234, &status, 0);
```

---

#### `pid == -1`

等待任意子进程：

```c
waitpid(-1, &status, 0);
```

它与：

```c
wait(&status);
```

的常见效果相近。

---

#### `pid == 0`

等待与调用者位于同一个 **process group** 的任意子进程。

注意：

```text
process group != thread group
```

进程组主要用于：

- shell job control
- 前台/后台任务
- 向一组进程发送信号

线程组则表示同一进程中的线程集合。

---

#### `pid < -1`

等待 process group ID 等于 `-pid` 的任意子进程。

例如：

```c
waitpid(-2000, &status, 0);
```

表示等待进程组 2000 中的子进程。

---

### 15.2 常见 `options`

#### `0`

```c
waitpid(child, &status, 0);
```

如果当前没有满足条件的状态变化，调用者阻塞。

---

#### `WNOHANG`

```c
waitpid(child, &status, WNOHANG);
```

没有可用状态时立即返回。

常见返回值：

```text
> 0  已获取某个子进程的状态
= 0  当前没有满足条件的状态变化
-1   出错
```

---

#### `WUNTRACED`

除了退出事件，也报告被停止的子进程，例如：

- `SIGSTOP`
- `SIGTSTP`

---

#### `WCONTINUED`

报告之前停止、后来通过 `SIGCONT` 恢复运行的子进程。

---

## 16. wait status：如何读取退出原因

`waitpid()` 的第二个参数：

```c
int status;
```

不是普通退出码。

它是一个编码后的状态值，可能表示：

- 正常退出
- 被信号终止
- 是否产生 core dump
- 被停止
- 从停止状态恢复

因此不能直接写：

```c
printf("exit code=%d\n", status);
```

而应该使用标准宏解析。

---

### 16.1 正常退出

```c
if (WIFEXITED(status)) {
    int code = WEXITSTATUS(status);
}
```

含义：

```text
WIFEXITED(status)
    判断子进程是否正常退出

WEXITSTATUS(status)
    获取正常退出码
```

例如子进程：

```c
_exit(42);
```

父进程：

```c
if (WIFEXITED(status)) {
    printf("exit code=%d\n", WEXITSTATUS(status));
}
```

输出：

```text
exit code=42
```

常见进程退出码只保留低 8 位，因此通常观察到：

```text
0～255
```

---

### 16.2 被信号终止

```c
if (WIFSIGNALED(status)) {
    int sig = WTERMSIG(status);
}
```

例如子进程由于 `SIGSEGV` 终止：

```text
WIFSIGNALED(status) = true
WTERMSIG(status)    = SIGSEGV
```

某些系统还支持：

```c
WCOREDUMP(status)
```

用于判断是否生成 core dump。

---

### 16.3 被停止

```c
if (WIFSTOPPED(status)) {
    int sig = WSTOPSIG(status);
}
```

通常需要在 `waitpid()` 中指定：

```c
WUNTRACED
```

才会观察普通停止事件。

---

### 16.4 继续运行

```c
if (WIFCONTINUED(status)) {
    printf("continued\n");
}
```

通常配合：

```c
WCONTINUED
```

使用。

---

### 16.5 完整解析示例

```c
int status;
pid_t result = waitpid(child_pid, &status, 0);

if (result == -1) {
    perror("waitpid");
} else if (WIFEXITED(status)) {
    printf("normally exited, code=%d\n",
           WEXITSTATUS(status));
} else if (WIFSIGNALED(status)) {
    printf("killed by signal=%d\n",
           WTERMSIG(status));
#ifdef WCOREDUMP
    if (WCOREDUMP(status)) {
        printf("core dumped\n");
    }
#endif
} else if (WIFSTOPPED(status)) {
    printf("stopped by signal=%d\n",
           WSTOPSIG(status));
} else if (WIFCONTINUED(status)) {
    printf("continued\n");
}
```

---

### 16.6 Shell 中的 `128 + signal`

Shell 经常用：

```bash
echo $?
```

查看上一条命令状态。

当程序被信号杀死时，shell 常用：

```text
128 + signal number
```

表示结果。

例如：

```text
SIGKILL = 9
shell status = 128 + 9 = 137
```

但这只是 shell 的表示约定。

内核返回给 `waitpid()` 的 wait status 并不简单等于 137。

在 C 程序中仍然应该使用：

```c
WIFSIGNALED(status)
WTERMSIG(status)
```

进行判断。

---

## 17. `waitid`：结构化的等待接口

`waitid()` 与 `waitpid()` 作用相似，但返回结果更加结构化。

简化原型：

```c
int waitid(
    idtype_t idtype,
    id_t id,
    siginfo_t *infop,
    int options
);
```

它通过：

```c
siginfo_t
```

返回状态，而不是要求调用者解析编码后的 `int status`。

---

### 17.1 `idtype` 与 `id`

#### 等待指定 PID

```c
waitid(P_PID, child_pid, &info, WEXITED);
```

#### 等待任意子进程

```c
waitid(P_ALL, 0, &info, WEXITED);
```

#### 等待指定进程组

```c
waitid(P_PGID, pgid, &info, WEXITED);
```

#### 通过 pidfd 等待

在支持的 Linux 版本中，可以使用：

```c
waitid(P_PIDFD, pidfd, &info, WEXITED);
```

pidfd 可以减少单纯使用数字 PID 时的 PID 重用竞态。

---

### 17.2 `waitid` 的常见 options

#### `WEXITED`

报告已经退出的子进程。

#### `WSTOPPED`

报告停止的子进程。

#### `WCONTINUED`

报告恢复运行的子进程。

#### `WNOHANG`

没有满足条件的状态时立即返回。

#### `WNOWAIT`

读取状态，但暂时不回收：

```c
waitid(P_PID, pid, &info, WEXITED | WNOWAIT);
```

此时：

- 可以观察退出信息
- zombie 记录仍然保留
- 后续还需要再次调用不带 `WNOWAIT` 的等待操作完成回收

这是 `waitid()` 相比传统 `waitpid()` 很有代表性的能力。

---

### 17.3 `siginfo_t` 中的重要字段

```c
siginfo_t info;
```

常见字段：

| 字段             | 含义                     |
| ---------------- | ------------------------ |
| `info.si_pid`    | 发生状态变化的子进程 PID |
| `info.si_uid`    | 子进程用户 ID            |
| `info.si_code`   | 状态变化类型             |
| `info.si_status` | 退出码或信号编号         |

常见 `si_code`：

| 值              | 含义                       |
| --------------- | -------------------------- |
| `CLD_EXITED`    | 正常退出                   |
| `CLD_KILLED`    | 被信号终止                 |
| `CLD_DUMPED`    | 被信号终止并生成 core dump |
| `CLD_STOPPED`   | 被停止                     |
| `CLD_TRAPPED`   | 因 ptrace 等原因陷入停止   |
| `CLD_CONTINUED` | 恢复运行                   |

示例：

```c
siginfo_t info = {0};

if (waitid(P_PID, child_pid, &info, WEXITED) == -1) {
    perror("waitid");
    return;
}

if (info.si_code == CLD_EXITED) {
    printf("exit code=%d\n", info.si_status);
} else if (info.si_code == CLD_KILLED ||
           info.si_code == CLD_DUMPED) {
    printf("signal=%d\n", info.si_status);
}
```

---

## 18. `waitpid` 与 `waitid` 对比

| 特性           | `waitpid`             | `waitid`                    |
| -------------- | --------------------- | --------------------------- |
| 返回状态形式   | 编码后的 `int status` | `siginfo_t`                 |
| 正常退出判断   | `WIFEXITED`           | `si_code == CLD_EXITED`     |
| 获取退出码     | `WEXITSTATUS`         | `si_status`                 |
| 信号终止判断   | `WIFSIGNALED`         | `CLD_KILLED` / `CLD_DUMPED` |
| 等待指定 PID   | 支持                  | 支持                        |
| 等待任意子进程 | 支持                  | 支持                        |
| 等待进程组     | 支持                  | 支持                        |
| 非阻塞         | `WNOHANG`             | `WNOHANG`                   |
| 观察但不回收   | 不直接提供            | `WNOWAIT`                   |
| pidfd          | 不直接使用            | 可通过 `P_PIDFD`            |

可以简单记忆：

```text
waitpid
    传统、常用、通过宏解析状态

waitid
    结构化、语义更明确、支持 WNOWAIT 和 pidfd
```

---

## 19. 线程退出与 `pthread_join`

线程退出后，通常不会成为父进程可通过 `waitpid()` 看到的 zombie。

但默认创建的 pthread 通常是：

```text
joinable
```

线程运行结束后，线程库仍可能需要保留一些资源和信息，例如：

- 线程返回值
- pthread 控制结构
- 线程栈映射
- TLS 相关资源
- join 同步状态

其他线程通过：

```c
pthread_join(thread, &result);
```

等待并回收这些线程库层面的资源。

也可以提前将线程设置为 detached：

```c
pthread_detach(thread);
```

Detached 线程退出后，线程库可以自动回收其相关资源。

---

### 19.1 与进程 zombie 的区别

```text
进程 zombie：
    内核保留退出记录
    等待父进程调用 waitpid / waitid

已退出但未 join 的 pthread：
    主要由 pthread 库保留线程级资源
    等待 pthread_join
```

两者都体现了“退出后仍需某种回收”，但不是同一种机制。

---

### 19.2 主线程退出的几种情况

#### 主线程从 `main()` 返回

```c
return 0;
```

通常会结束整个进程。

#### 主线程调用 `exit()`

结束整个进程。

#### 主线程调用 `pthread_exit()`

只结束主线程，其他线程可以继续运行。

例如：

```text
原来：

├── 主线程 TID=1000
├── 工作线程 TID=1001
└── 工作线程 TID=1002

主线程 pthread_exit 后：

├── 工作线程 TID=1001
└── 工作线程 TID=1002
```

线程组仍然存在，直到最后一个线程退出或整个线程组被终止。

---

## 20. 完整示例：fork、退出、zombie 与回收

```c
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#include <sys/wait.h>

int main(void) {
    pid_t pid = fork();

    if (pid == -1) {
        perror("fork");
        return 1;
    }

    if (pid == 0) {
        printf("child: pid=%d, ppid=%d\n",
               getpid(), getppid());

        sleep(1);
        _exit(42);
    }

    printf("parent: pid=%d, child=%d\n",
           getpid(), pid);

    /*
     * 父进程故意等待 5 秒后再回收。
     * 在这段时间内，子进程退出后可能处于 zombie 状态。
     */
    sleep(5);

    int status;
    pid_t result = waitpid(pid, &status, 0);

    if (result == -1) {
        perror("waitpid");
        return 1;
    }

    if (WIFEXITED(status)) {
        printf("child exited with code %d\n",
               WEXITSTATUS(status));
    } else if (WIFSIGNALED(status)) {
        printf("child killed by signal %d\n",
               WTERMSIG(status));
    }

    return 0;
}
```

---

### 20.1 执行过程

```text
1. 父进程调用 fork()
2. 内核创建子进程
3. 父子进程分别继续运行
4. 子进程 sleep 1 秒
5. 子进程调用 _exit(42)
6. 子进程释放大部分资源
7. 子进程保留退出状态并成为 zombie
8. 父进程仍在 sleep，暂时没有回收
9. 父进程调用 waitpid()
10. 父进程读取退出码 42
11. zombie 记录被彻底删除
```

在第 7 到第 9 步之间，可以尝试查看：

```bash
ps -o pid,ppid,stat,cmd
```

可能看到：

```text
child <defunct>
```

---

## 21. 常见误区

---

### 21.1 “进程和线程是两种完全不同的内核对象”

不准确。

更好的理解是：

> Linux 统一创建 task，资源共享关系和 thread group 归属决定它表现为进程还是线程。

---

### 21.2 “`fork` 会复制父进程的所有线程”

错误。

多线程程序中，子进程只保留调用 `fork()` 的那个线程。

---

### 21.3 “`pthread_create` 完全不需要内核”

错误。

新线程必须成为可调度 task，因此需要内核参与创建和调度。

---

### 21.4 “同一进程中的线程 PID 都不同”

从 `getpid()` 看通常相同，因为返回 TGID。

从 `gettid()` 看不同，因为每个 task 有独立 TID。

---

### 21.5 “`exit` 一定只退出当前线程”

错误，需要区分接口：

```text
原始 SYS_exit
    → 当前 task

pthread_exit
    → 当前 pthread

exit_group
    → 整个 thread group

libc exit()
    → 通常清理后终止整个进程
```

---

### 21.6 “zombie 仍然在执行代码”

错误。

Zombie 已经停止运行，仅保留少量退出记录等待父进程读取。

---

### 21.7 “`waitpid()` 只是等待”

不完整。

它还负责读取退出状态并完成 zombie 回收。

---

### 21.8 “`waitpid()` 返回的 status 就是退出码”

错误。

必须使用：

```c
WIFEXITED
WEXITSTATUS
WIFSIGNALED
WTERMSIG
WIFSTOPPED
WSTOPSIG
WIFCONTINUED
```

等宏解析。

---

### 21.9 “`pthread_join()` 等同于 `waitpid()`”

不等同。

```text
pthread_join
    等待同一进程中的 pthread
    回收线程库管理的线程资源

waitpid
    等待可等待子进程
    读取内核退出状态并回收 zombie
```

---

### 21.10 “process group 与 thread group 是同一个概念”

不是。

#### Thread group

同一进程中的线程集合。

#### Process group

多个进程的集合，常用于 shell job control。

---

## 22. 在 gVisor 源码中如何映射这些概念

在 gVisor 中阅读进程和线程相关代码时，可以沿着以下主线理解：

```text
clone / fork / vfork
        ↓
创建新的 Task
        ↓
根据 clone flags
决定共享哪些对象
```

典型映射：

```text
CLONE_THREAD
    ↓
是否加入同一个 ThreadGroup

CLONE_VM
    ↓
是否共享 MemoryManager / 地址空间

CLONE_FILES
    ↓
是否共享文件描述符表

CLONE_SIGHAND
    ↓
是否共享信号处理配置

parent / child
    ↓
决定退出通知、等待关系和回收关系

exit
    ↓
结束当前 Task

exit_group
    ↓
结束整个 ThreadGroup

zombie / exit status
    ↓
保存可供父任务读取的退出信息

wait4 / waitid
    ↓
查找符合条件的 child event
    ↓
返回退出信息
    ↓
完成回收
```

---

### 22.1 阅读源码时始终问五个问题

看到 task、thread group、clone 或退出逻辑时，可以逐个确认：

#### 1. 当前对象代表什么

```text
一个独立 Task？
还是整个 ThreadGroup？
```

#### 2. 新 task 共享了什么

```text
地址空间？
文件描述符表？
信号处理表？
文件系统上下文？
```

#### 3. TID 与 TGID 是什么

```text
它是否加入已有 thread group？
它是否是新的 thread group leader？
```

#### 4. 谁是 parent，谁能够 wait

```text
退出通知发给谁？
退出状态保存在哪里？
```

#### 5. 当前发生的是线程退出还是进程退出

```text
结束当前 Task？
还是结束整个 ThreadGroup？
```

这五个问题清楚以后，gVisor 中的：

- Task
- ThreadGroup
- PID namespace
- clone flags
- exit state
- wait event

就会逐渐形成完整体系。

---

## 23. 最终统一模型

可以把整套机制压缩成下面四个阶段。

---

### 23.1 创建阶段

```text
clone 创建 task
```

如果新 task：

```text
不共享地址空间
不加入同一个 thread group
拥有新的 TGID
```

它表现得更像独立进程，也就是 `fork` 的典型效果。

如果新 task：

```text
共享地址空间
共享文件描述符表
共享信号处理表
加入同一个 thread group
```

它表现得更像 pthread 线程。

---

### 23.2 运行阶段

每个 task 都有独立的：

```text
TID
寄存器
用户栈
内核栈
调度状态
```

同一 thread group 中的 task 通常共享：

```text
TGID
地址空间
文件描述符表
信号处理配置
进程级资源
```

---

### 23.3 退出阶段

```text
SYS_exit / pthread_exit
    ↓
当前线程退出

exit_group / exit()
    ↓
整个线程组退出
```

---

### 23.4 回收阶段

可等待的子进程退出后：

```text
释放大部分资源
    ↓
保留退出信息
    ↓
成为 zombie
    ↓
父进程调用 waitpid / waitid
    ↓
读取 wait status
    ↓
彻底回收
```

pthread 线程退出后通常通过：

```text
pthread_join
或
pthread_detach
```

处理线程库层面的资源。

---

## 总结图

```mermaid
flowchart LR
    A[clone] --> B{共享哪些资源}
    B -->|少量共享<br/>新 TGID| C[fork 风格的新进程]
    B -->|大量共享<br/>相同 TGID| D[pthread 风格的新线程]

    C --> E[独立运行]
    D --> F[同一 ThreadGroup 内运行]

    E --> G[进程退出]
    F --> H{退出范围}
    H -->|当前线程| I[SYS_exit / pthread_exit]
    H -->|整个线程组| G

    G --> J[释放大部分资源]
    J --> K[zombie]
    K --> L[waitpid / waitid]
    L --> M[彻底回收]

    I --> N[pthread_join / detach]
```

最核心的一句话是：

> Linux 使用 `clone` 风格的机制创建 task；通过资源共享和 thread group 归属区分进程与线程；task 或线程组退出后，再通过 pthread join 或 parent wait 完成不同层次的回收。
