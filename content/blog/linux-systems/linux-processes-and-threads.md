---
title: 'Linux 进程与线程：task、PID、TID 与 TGID'
description: 从程序、进程和线程的关系入手，理解 Linux task、线程组、进程标识符、PID 命名空间和 gVisor 的任务模型。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux man-pages · getpid(2)'
    url: https://man7.org/linux/man-pages/man2/getpid.2.html
  - label: 'Linux man-pages · gettid(2)'
    url: https://man7.org/linux/man-pages/man2/gettid.2.html
  - label: 'Linux man-pages · clone(2)'
    url: https://man7.org/linux/man-pages/man2/clone.2.html
  - label: 'Linux man-pages · pid_namespaces(7)'
    url: https://man7.org/linux/man-pages/man7/pid_namespaces.7.html
---

进程和线程都由 Linux 内核作为 task 管理。读完本篇，可以继续看 [clone 与进程生命周期](../linux-clone-and-process-lifecycle/) 和 [进程调度、阻塞与唤醒](../linux-task-scheduling/)。

## 前言

在学习 Linux、容器、系统调用、调度器以及 gVisor 源码时，经常会遇到下面这些概念：

- Process
- Thread
- Task
- Identifier
- PID
- TID
- TGID
- PPID
- Thread Group
- `task_struct`

这些词看起来很多，而且有些词在用户空间和 Linux 内核中的含义并不完全一致。

尤其容易混淆的是：

> 为什么普通 `ps` 中看到的 PID，和 `/proc/<pid>/task/<tid>/status` 中的 `Pid` 看起来不是一回事？

要真正理解这些概念，需要先建立一个核心认识：

> 在现代 Linux 中，用户通常所说的“进程”，可以看作一组共享资源的线程；CPU 真正调度和执行的基本对象，则是其中的具体线程。

本文将从程序、进程、线程开始，逐步解释 PID、TID、TGID、PPID、`task_struct`、`/proc`、信号、PID Namespace，以及这些概念在 gVisor 中为什么重要。

---

## 1. 先建立整体模型

假设运行一个多线程 Web Server：

```text
Web Server 进程
├── 主线程：初始化程序、接收管理命令
├── 工作线程 1：处理请求 A
├── 工作线程 2：处理请求 B
└── 日志线程：写入日志
```

可以先这样理解：

- **Process，进程**：程序运行后形成的资源和执行环境
- **Thread，线程**：进程内部的一条独立执行路径
- **Identifier，标识符**：操作系统用来区分对象的编号或名称
- **PID**：通常用于标识一个用户空间进程
- **TID**：用于标识某个具体线程
- **TGID**：用于标识一组属于同一进程的线程

一个典型多线程进程可以表示为：

```text
进程：TGID = 3000

├── 主线程
│   ├── TID  = 3000
│   └── TGID = 3000
│
├── 工作线程 1
│   ├── TID  = 3001
│   └── TGID = 3000
│
└── 工作线程 2
    ├── TID  = 3002
    └── TGID = 3000
```

最重要的关系是：

```text
同一进程中的线程：
- TID 各不相同
- TGID 全部相同

主线程：
- TID = TGID
```

在普通用户空间语境中：

```text
PID 通常等于 TGID
```

---

## 第一部分：从程序到进程

### 2. Program 和 Process 的区别

#### 2.1 什么是 Program

Program，程序，通常是磁盘上的一个可执行文件。

例如：

```text
/usr/bin/bash
/usr/bin/nginx
/usr/bin/python3
```

它包含：

- 机器指令
- 静态数据
- ELF 元数据
- 动态链接信息
- 程序入口地址

但磁盘上的程序文件本身并没有执行。

它只是一个静态文件。

```text
Program = 磁盘上的静态代码和数据
```

---

#### 2.2 什么是 Process

当执行一个程序时，操作系统会为它创建运行环境。

例如：

```bash
nginx
```

Linux 会建立或准备：

- 虚拟地址空间
- 代码段
- 数据段
- 堆
- 用户栈
- 寄存器状态
- 文件描述符表
- 当前工作目录
- 环境变量
- 用户和权限信息
- 信号处理状态
- 一个初始线程

这个正在运行的程序实例，就是进程。

```text
Process = 程序运行起来后的动态实例
```

---

#### 2.3 同一个程序可以有多个进程

同一个可执行文件可以被执行多次：

```text
程序文件：/usr/bin/python3

运行实例 1：PID 1001
运行实例 2：PID 1002
运行实例 3：PID 1003
```

它们运行的是同一份程序代码，但属于三个不同的进程。

每个进程通常有自己独立的：

- 虚拟地址空间
- 堆
- 全局变量副本
- 文件描述符视图
- 权限和运行状态
- 线程集合

因此：

```text
程序是静态文件
进程是程序的一次运行实例
```

---

### 3. Process 可以理解为资源容器

可以把进程想象成一家公司。

```text
进程 = 公司
线程 = 公司里的员工
```

公司拥有：

- 办公室
- 文件
- 设备
- 公共资料
- 公共账户

员工负责实际完成任务。

对应到操作系统：

```text
进程拥有和组织资源
线程负责执行代码
```

一个进程通常包含：

```text
进程
├── 虚拟地址空间
├── 代码
├── 堆内存
├── 全局变量
├── 文件描述符
├── Socket
├── 当前工作目录
├── 用户权限
└── 一个或多个线程
```

因此，进程不仅仅是一条正在执行的代码。

它更像是：

> 一组资源，加上一组使用这些资源执行代码的线程。

---

## 第二部分：理解线程

### 4. 什么是 Thread

Thread，线程，是程序内部的一条执行流。

一条线程至少需要保存：

- 当前执行到哪条机器指令
- CPU 寄存器内容
- 栈指针
- 自己的用户栈
- 自己的内核栈
- 调度状态
- 信号掩码等线程级状态
- 一个线程标识符

假设一个进程有三个线程：

```text
进程
├── 线程 A：正在处理网络请求
├── 线程 B：正在写日志
└── 线程 C：正在等待锁
```

三个线程可以处于完全不同的执行状态。

---

### 5. 线程共享什么

同一个进程中的线程通常共享很多资源：

- 虚拟地址空间
- 代码段
- 全局变量
- 堆内存
- 文件描述符表
- Socket
- 当前工作目录
- 用户和权限信息
- 一部分信号处理配置

例如：

```c
int counter = 0;
```

如果多个线程访问 `counter`，它们看到的是同一块进程内存。

这也是为什么多线程程序会出现：

- 数据竞争
- 锁竞争
- 死锁
- 内存可见性问题

---

### 6. 线程不共享什么

每个线程需要独立保存自己的执行现场，因此通常不共享：

- 指令指针
- 通用寄存器
- 栈指针
- 用户栈
- 内核栈
- 调度状态
- 阻塞状态
- TID
- 线程级信号掩码
- 线程局部存储

可以画成：

```text
进程共享区域
├── 代码段
├── 全局变量
├── 堆
├── 文件描述符
└── Socket

线程 1 独有
├── 寄存器
├── 指令指针
├── 栈
└── TID

线程 2 独有
├── 寄存器
├── 指令指针
├── 栈
└── TID
```

---

### 7. 共享关系表

| 资源或状态   | 同一进程中的线程是否共享 |
| ------------ | ------------------------ |
| 虚拟地址空间 | 共享                     |
| 代码段       | 共享                     |
| 全局变量     | 共享                     |
| 堆内存       | 共享                     |
| 文件描述符表 | 通常共享                 |
| Socket       | 通常共享                 |
| 当前工作目录 | 通常共享                 |
| 用户权限     | 通常共享                 |
| 信号处理配置 | 部分共享                 |
| CPU 寄存器   | 不共享                   |
| 指令指针     | 不共享                   |
| 用户栈       | 不共享                   |
| 内核栈       | 不共享                   |
| 调度状态     | 不共享                   |
| TID          | 不共享                   |

“通常共享”是因为 Linux 的 `clone` 机制允许调用者精细控制资源共享方式。

---

### 8. 为什么需要多线程

假设一个服务器只有一条执行流：

```text
接收请求 A
处理请求 A
返回请求 A
接收请求 B
处理请求 B
返回请求 B
```

如果请求 A 阻塞在磁盘或网络上，请求 B 也只能等待。

使用多个线程后：

```text
线程 1：处理请求 A
线程 2：处理请求 B
线程 3：处理请求 C
```

多个线程可以：

- 并发处理多个任务
- 在多个 CPU 核心上并行运行
- 在某个线程阻塞时继续处理其他任务
- 将不同功能拆分为独立执行流

但是线程并不是越多越好。

大量线程可能带来：

- 栈内存开销
- 调度开销
- 上下文切换
- CPU Cache 抖动
- 锁竞争
- 调试困难

---

## 第三部分：从 CPU 调度角度理解

### 9. CPU 真正执行的是什么

CPU 不会直接执行“一个虚拟地址空间”或者“一个文件描述符表”。

CPU 执行的是某个具体执行流的上下文，包括：

```text
寄存器
指令指针
栈指针
当前特权级
当前地址空间
下一条机器指令
```

因此，操作系统调度器面对的对象更接近线程。

例如：

```text
TID 1000：可运行
TID 1001：等待磁盘
TID 1002：等待互斥锁
TID 2000：可运行
```

调度器可能安排：

```text
CPU 0：运行 TID 1000
CPU 1：运行 TID 1002
CPU 2：运行 TID 2000
```

同一个进程中的两个线程，也可以同时运行在不同 CPU 核心上。

---

### 10. 为什么线程切换通常比进程切换轻

不同进程通常拥有不同的虚拟地址空间：

```text
进程 A
├── 地址空间 A
└── 资源 A

进程 B
├── 地址空间 B
└── 资源 B
```

从进程 A 切换到进程 B 时，可能需要切换：

- 寄存器状态
- 指令指针和栈
- 页表或地址空间上下文
- 与缓存和 TLB 相关的状态

同一进程中的线程共享地址空间：

```text
进程 A
├── 线程 A1
└── 线程 A2
```

线程 A1 切换到线程 A2 时，通常主要切换：

- CPU 寄存器
- 指令指针
- 栈指针
- 调度状态

因此线程通常被称为更轻量的执行实体。

不过这只是一般性结论。

现代 CPU、调度器和内存系统很复杂，线程切换仍然可能产生明显成本。

---

## 第四部分：什么是 Identifier

### 11. Identifier 的含义

Identifier，标识符，是用来唯一识别某个对象的编号、名称或句柄。

操作系统需要管理大量对象：

- 进程
- 线程
- 文件
- Socket
- 用户
- Namespace
- 容器
- 内存映射
- IPC 对象

为了区分它们，系统会分配标识符。

例如：

```text
进程 A：PID 1001
进程 B：PID 1002

进程 A 中的线程：
- TID 1001
- TID 1005
- TID 1006
```

这些标识符可以被用于：

- 查询状态
- 发送信号
- 调试
- 跟踪系统调用
- 统计资源使用
- 权限检查
- 调度
- `/proc` 文件系统展示

---

## 第五部分：PID、TID 和 TGID

### 12. 什么是 PID

PID 是：

```text
Process Identifier
```

通常翻译为：

```text
进程标识符
```

执行：

```bash
ps -ef
```

可能看到：

```text
UID      PID  PPID  CMD
root       1     0  /sbin/init
root     800     1  sshd
alice   1200   800  bash
alice   1300  1200  ./server
```

这里的 PID 用来标识用户看到的进程。

例如：

```bash
kill 1300
```

表示向 PID 为 1300 的进程发送信号。

---

### 13. 单线程时代的简单模型

在简单的单线程程序中：

```text
一个进程
=
一条执行流
=
一个标识编号
```

此时可以简单理解为：

```text
进程 A：PID 100
进程 B：PID 101
```

因为一个进程只有一个线程，所以不需要分别标识：

- 整个进程
- 进程里的某个线程

但多线程出现后，一个进程中可能有多个执行流：

```text
进程
├── 主线程
├── 工作线程 1
└── 工作线程 2
```

Linux 需要同时解决两个问题：

1. 如何标识整个进程？
2. 如何标识其中一个具体线程？

于是就需要 TID 和 TGID。

---

### 14. 什么是 TID

TID 是：

```text
Thread Identifier
```

即线程标识符。

每个 Linux 线程都有自己的 TID。

例如：

```text
一个进程包含四个线程

主线程：TID 3000
线程 2：TID 3001
线程 3：TID 3002
线程 4：TID 3003
```

在同一个 PID Namespace 中，这些 TID 分别标识不同线程。

系统需要区分线程，是因为不同线程可能有不同的：

- 寄存器状态
- 栈
- CPU 亲和性
- 调度策略
- 运行状态
- 阻塞状态
- 信号掩码
- 系统调用状态

例如：

```text
TID 3001：正在运行
TID 3002：等待磁盘 I/O
TID 3003：等待锁
```

---

### 15. 什么是 TGID

TGID 是：

```text
Thread Group Identifier
```

即线程组标识符。

Linux 把属于同一个用户空间进程的线程组织成一个线程组：

```text
Thread Group
├── 主线程
├── 工作线程 1
├── 工作线程 2
└── 工作线程 3
```

TGID 用来标识整个线程组。

而这个线程组，基本对应用户通常理解的“进程”。

例如：

```text
TGID = 3000

线程列表：
- TID 3000
- TID 3001
- TID 3002
- TID 3003
```

这四个线程：

- TID 不同
- TGID 相同
- 属于同一个用户态进程
- 共享地址空间及其他进程资源

因此：

```text
Thread Group ≈ 用户空间中的 Process
```

---

### 16. 主线程和 Thread Group Leader

每个线程组都有一个线程组组长：

```text
Thread Group Leader
```

它通常是进程最初创建出来的线程，也就是常说的主线程。

Linux 中有一个关键关系：

```text
主线程的 TID = TGID
```

例如：

```text
进程 TGID = 5000

主线程：
TID  = 5000
TGID = 5000

工作线程 1：
TID  = 5001
TGID = 5000

工作线程 2：
TID  = 5002
TGID = 5000
```

所以看到一个线程满足：

```text
TID == TGID
```

通常表示它是这个线程组的组长。

---

### 17. PID 到底是 TID 还是 TGID

这是最容易混淆的地方。

答案是：

> 必须根据当前讨论的是用户空间语义，还是 Linux 内核 task 语义来判断。

#### 17.1 用户空间中的 PID

在普通用户空间工具中：

```bash
ps
```

以及程序调用：

```c
getpid();
```

通常得到的是：

```text
TGID
```

也就是整个线程组的 ID。

因此，用户空间通常可以理解为：

```text
PID = TGID
```

---

#### 17.2 Linux 内核中的 PID

Linux 内核内部，每个可调度 task 都有自己的编号。

在很多内核代码和 `/proc` 字段中：

```text
task 的 pid
```

更接近具体线程的 TID。

而：

```text
task 的 tgid
```

才对应用户通常理解的进程 PID。

可以记忆为：

```text
用户空间的 PID：通常是 TGID
内核 task 的 pid：通常是该线程的 TID
```

这并不是说 PID 这个词有一个永远固定的单一含义，而是：

> PID 这个术语在不同接口和上下文中可能指向不同层次的标识符。

---

### 18. PID、TID、TGID 关系表

假设一个进程有三个线程：

```text
用户空间进程 PID = 7000
```

| 线程       |  TID | TGID | 用户空间看到的 PID |
| ---------- | ---: | ---: | -----------------: |
| 主线程     | 7000 | 7000 |               7000 |
| 工作线程 1 | 7001 | 7000 |               7000 |
| 工作线程 2 | 7002 | 7000 |               7000 |

核心规律：

```text
每个线程有自己的 TID
同一进程中的所有线程拥有相同 TGID
主线程的 TID 等于 TGID
用户空间通常把 TGID 称为 PID
```

---

## 第六部分：Linux 内核如何表示进程和线程

### 19. Linux 内核中的 task

Linux 内核并不是用两个完全独立的核心数据结构分别表示：

- 进程
- 线程

Linux 使用一个核心结构描述可调度任务：

```c
struct task_struct;
```

每一个线程通常对应一个 `task_struct`。

例如，一个拥有三个线程的用户空间进程：

```text
用户空间看到：
一个进程，三个线程

Linux 内核看到：
├── task_struct：主线程
├── task_struct：工作线程 1
└── task_struct：工作线程 2
```

因此 Linux 内核经常使用一个更统一的术语：

```text
task
```

task 可以表示：

- 单线程进程的唯一线程
- 多线程进程中的主线程
- 多线程进程中的普通线程
- 内核线程

---

### 20. 为什么 Linux 统一使用 task

从调度器的角度，最重要的问题不是：

```text
它是进程还是线程？
```

而是：

```text
它是不是一个可以被调度到 CPU 上运行的执行实体？
```

每个执行实体都需要保存：

- 调度状态
- 寄存器上下文
- 栈
- 优先级
- CPU 亲和性
- 运行时间统计
- 阻塞原因

所以 Linux 用 `task_struct` 统一描述它们。

不同 task 是否属于同一个用户空间进程，取决于它们是否：

- 具有相同 TGID
- 共享虚拟地址空间
- 共享文件描述符
- 共享信号处理结构
- 共享其他资源

---

### 21. 进程和线程是共享程度不同的 task

在 Linux 中，新 task 的创建与 `clone` 家族的机制密切相关。

通过不同的共享标志，Linux 可以决定新 task 是否与创建者共享：

- 地址空间
- 文件系统信息
- 文件描述符
- 信号处理配置
- 线程组
- Namespace

概念上可以理解为：

#### 创建新进程

```text
新 task：
- 拥有新的线程组
- 获得新的 TGID
- 通常不共享地址空间
- 拥有相对独立的进程资源
```

#### 创建新线程

```text
新 task：
- 加入原线程组
- TGID 与原线程相同
- TID 不同
- 共享地址空间
- 通常共享文件描述符等资源
```

因此从 Linux 内核模型看：

> 进程和线程可以理解为资源共享程度不同的 task。

---

## 第七部分：getpid 与 gettid

### 22. getpid()

`getpid()` 返回调用线程所在进程的 PID。

在 Linux 多线程模型中，它实际上对应当前线程组的 TGID。

例如：

```text
进程 TGID = 5000
```

无论哪个线程调用 `getpid()`，结果都是：

```text
5000
```

---

### 23. gettid()

`gettid()` 返回当前具体线程自己的 TID。

同一进程中的不同线程调用 `gettid()`，会得到不同结果。

例如：

```text
进程 TGID = 5000

主线程：
getpid() = 5000
gettid() = 5000

工作线程 1：
getpid() = 5000
gettid() = 5001

工作线程 2：
getpid() = 5000
gettid() = 5002
```

对应表格：

| 线程       | `getpid()` | `gettid()` |
| ---------- | ---------: | ---------: |
| 主线程     |       5000 |       5000 |
| 工作线程 1 |       5000 |       5001 |
| 工作线程 2 |       5000 |       5002 |

---

### 24. 一个简单的 C 示例

下面的程序会在主线程和工作线程中打印 PID 与 TID：

```c
#define _GNU_SOURCE

#include <pthread.h>
#include <stdio.h>
#include <sys/syscall.h>
#include <unistd.h>

static pid_t current_tid(void) {
    return (pid_t)syscall(SYS_gettid);
}

static void *worker(void *arg) {
    printf(
        "worker: pid=%d, tid=%d\n",
        getpid(),
        current_tid()
    );
    return NULL;
}

int main(void) {
    pthread_t thread;

    printf(
        "main:   pid=%d, tid=%d\n",
        getpid(),
        current_tid()
    );

    if (pthread_create(&thread, NULL, worker, NULL) != 0) {
        perror("pthread_create");
        return 1;
    }

    pthread_join(thread, NULL);
    return 0;
}
```

一次可能的输出：

```text
main:   pid=5000, tid=5000
worker: pid=5000, tid=5001
```

从输出可以看到：

- 两个线程的 `getpid()` 相同
- 两个线程的 `gettid()` 不同
- 主线程的 PID 和 TID 相同

---

## 第八部分：使用 ps 查看进程和线程

### 25. 普通 ps 主要展示进程

假设某个服务器进程包含四个线程：

```text
TGID 4200

├── TID 4200：主线程
├── TID 4201：工作线程
├── TID 4202：工作线程
└── TID 4203：日志线程
```

执行：

```bash
ps -ef
```

通常主要看到：

```text
UID      PID  PPID  CMD
alice   4200  3000  ./server
```

这里的 PID 4200 表示整个线程组，也就是用户空间进程。

---

### 26. 使用 ps -T 查看线程

执行：

```bash
ps -T -p 4200
```

可能看到：

```text
PID   SPID  CMD
4200  4200  server
4200  4201  worker
4200  4202  worker
4200  4203  logger
```

这里：

- `PID`：线程组 ID，也就是 TGID
- `SPID`：具体线程 ID，也就是 TID

不同 `ps` 参数和不同平台可能使用不同列名表示线程 ID。

常见名称包括：

- TID
- SPID
- LWP

---

### 27. LWP 是什么

LWP 是：

```text
Light Weight Process
```

即轻量级进程。

在 Linux 的一些用户空间工具中，LWP 通常表示内核可调度线程，因此很多时候可以近似理解为：

```text
LWP ID ≈ TID
```

例如：

```bash
ps -eLf
```

可以查看更完整的线程信息。

---

## 第九部分：在 /proc 中查看线程

### 28. /proc/<pid> 目录

假设某个进程的 TGID 为：

```text
4200
```

那么通常可以通过：

```text
/proc/4200/
```

查看该进程相关信息。

例如：

```bash
ls /proc/4200
```

可以看到：

- `status`
- `stat`
- `maps`
- `fd`
- `task`
- `cmdline`
- `environ`
- `ns`

---

### 29. /proc/<tgid>/task 目录

进程中的所有线程位于：

```text
/proc/<tgid>/task/
```

例如：

```bash
ls /proc/4200/task
```

可能输出：

```text
4200
4201
4202
4203
```

对应：

```text
/proc/4200/task/4200  主线程
/proc/4200/task/4201  工作线程
/proc/4200/task/4202  工作线程
/proc/4200/task/4203  日志线程
```

---

### 30. 查看某个线程的 status

执行：

```bash
cat /proc/4200/task/4201/status
```

可能看到：

```text
Name:   worker
Tgid:   4200
Pid:    4201
PPid:   3000
```

这里：

```text
Tgid: 4200
```

表示该线程属于线程组 4200。

而：

```text
Pid: 4201
```

表示当前这个具体 task 的 ID，即 TID。

这正是术语容易混淆的地方：

- 普通 `ps` 中的 PID 通常是 TGID
- `/proc/.../task/.../status` 中的 `Pid` 是具体线程 TID

---

### 31. 为什么 /proc 中的 Pid 看起来是 TID

Linux 内核把每个线程看作一个独立 task。

因此，对于：

```text
/proc/4200/task/4201/status
```

当前观察对象是 TID 4201 这个 task。

所以其中显示：

```text
Pid: 4201
Tgid: 4200
```

可以记忆为：

```text
Pid：当前 task 自己的编号
Tgid：当前 task 所在线程组的编号
```

---

### 32. /proc/<tid> 的特殊视图

Linux 还允许通过某些 `/proc/<tid>` 路径访问线程信息。

但在普通目录枚举中，线程目录的可见方式和 `/proc/<tgid>/task/<tid>` 并不完全相同。

学习时最清晰、最推荐的方式是：

```text
/proc/<tgid>/task/<tid>/
```

因为这个路径明确表达了：

```text
线程 tid 属于线程组 tgid
```

---

## 第十部分：PPID 与父子关系

### 33. 什么是 PPID

PPID 是：

```text
Parent Process Identifier
```

即父进程标识符。

例如：

```text
bash：PID 3000
└── 启动 server：PID 4000
```

那么 server 通常有：

```text
PID  = 4000
PPID = 3000
```

执行：

```bash
ps -o pid,ppid,cmd
```

可能看到：

```text
PID   PPID  CMD
3000  2500  bash
4000  3000  ./server
```

---

### 34. 进程树

进程之间可以形成父子结构：

```text
systemd，PID 1
├── sshd，PID 800
│   └── bash，PID 1200
│       └── server，PID 1300
└── containerd，PID 900
```

可以使用：

```bash
pstree -p
```

查看带 PID 的进程树。

---

### 35. 线程的父子关系为什么更复杂

Linux 内核中的每个 task 都有创建关系和父子关系字段。

但是 POSIX 用户空间通常希望把多线程程序看作一个进程，因此很多用户工具会按线程组整理和展示父子关系。

在入门阶段，可以先使用下面的模型：

```text
PPID 主要描述用户空间进程之间的父子关系
```

深入阅读内核源码时，则需要进一步区分：

- `real_parent`
- `parent`
- 创建线程的 task
- 线程组组长
- 信号和等待语义

---

## 第十一部分：进程和线程的创建

### 36. fork 创建新进程

概念上，`fork()` 创建一个新的进程。

假设父进程：

```text
TGID 1000
TID  1000
```

调用 `fork()` 后创建子进程：

```text
父进程：
TGID 1000
TID  1000

子进程：
TGID 2000
TID  2000
```

子进程刚创建时通常只有一个线程，因此：

```text
子进程主线程 TID = 子进程 TGID
```

---

### 37. pthread_create 创建线程

假设子进程 2000 再创建两个线程：

```text
进程：TGID 2000

├── 主线程
│   ├── TID 2000
│   └── TGID 2000
│
├── 工作线程 1
│   ├── TID 2001
│   └── TGID 2000
│
└── 工作线程 2
    ├── TID 2002
    └── TGID 2000
```

从用户空间看：

```text
这是一个 PID 为 2000 的进程，包含三个线程。
```

从 Linux 内核视角看：

```text
这是三个 task_struct：
- task pid 2000
- task pid 2001
- task pid 2002

它们的 tgid 都是 2000。
```

---

### 38. clone 与资源共享

Linux 底层使用 `clone` 一类机制创建 task。

不同的标志决定新 task 与当前 task 共享哪些资源。

例如，从概念上看：

```text
CLONE_VM       共享地址空间
CLONE_FILES    共享文件描述符表
CLONE_FS       共享文件系统相关信息
CLONE_SIGHAND  共享信号处理器
CLONE_THREAD   加入同一线程组
```

创建 POSIX 线程时，通常会组合多个共享标志，使新 task：

- 与当前 task 共享地址空间
- 共享文件描述符
- 共享信号处理结构
- 加入同一个线程组
- 获得不同的 TID

---

## 第十二部分：pthread_t、TID 和 goroutine

### 39. pthread_t 是什么

POSIX 线程库中常见：

```c
pthread_t thread;
```

`pthread_t` 是线程库层面的线程标识或句柄。

它不保证等于 Linux 内核的 TID。

可以理解为：

```text
pthread_t：pthread 库使用的线程句柄
TID：Linux 内核为 task 分配的线程编号
```

程序不应该假设：

```text
pthread_t == TID
```

即使某些实现中二者存在直接或间接映射，这也不应被当作可移植语义。

---

### 40. Go goroutine 不是 Linux 线程

Go 程序中经常会创建大量 goroutine：

```go
go handleRequest()
```

但 goroutine 并不等于 Linux 线程。

Go Runtime 使用自己的调度器，将大量 goroutine 调度到相对少量的操作系统线程上：

```text
大量 goroutine
       │
       ▼
Go Runtime 调度器
       │
       ▼
若干 Linux 线程
       │
       ▼
CPU
```

因此：

```text
goroutine ID ≠ Linux TID
```

一个 goroutine 在不同时间甚至可能运行在不同的 Linux 线程上。

只有在使用某些机制，例如：

```go
runtime.LockOSThread()
```

时，才会将当前 goroutine 绑定到当前操作系统线程。

这在以下场景中很重要：

- 切换 Network Namespace
- 调用具有线程局部状态的 C 库
- GUI 线程模型
- 特定系统调用序列
- CNI 插件实现

---

## 第十三部分：信号与线程组

### 41. 给进程发送信号

假设一个进程：

```text
TGID 5000

├── TID 5000
├── TID 5001
└── TID 5002
```

执行：

```bash
kill 5000
```

通常表示向 PID 5000，也就是整个用户空间进程发送信号。

在 Linux 内核中，信号最终可能需要选择某个适合接收的线程进行处理。

---

### 42. 给具体线程发送信号

Linux 也支持向线程组中的某个具体线程发送信号。

一个相关系统调用是：

```c
tgkill(tgid, tid, signal);
```

例如：

```text
tgkill(5000, 5002, SIGUSR1)
```

表示：

```text
向线程组 5000 中的线程 5002 发送 SIGUSR1
```

---

### 43. 为什么 tgkill 同时需要 TGID 和 TID

只提供 TID，在并发和 PID 重用场景下可能产生歧义或竞争。

同时提供：

- TGID
- TID

内核可以验证：

```text
TID 5002 是否确实属于 TGID 5000
```

因此 `tgkill` 能更精确地定位：

```text
某个线程组中的某个线程
```

---

### 44. 进程级信号和线程级信号

可以先建立一个简化模型：

#### 进程定向信号

```text
信号发送给整个线程组
内核选择合适线程处理
```

#### 线程定向信号

```text
信号明确发送给某个具体 TID
```

实际 Linux 信号模型还涉及：

- 进程共享的 pending signal
- 线程私有的 pending signal
- 每个线程自己的 signal mask
- 信号处理函数
- synchronous signal
- asynchronous signal

后续学习 gVisor 的信号实现时，这些概念会非常重要。

---

## 第十四部分：PID Namespace

### 45. PID 并不是全局绝对编号

Linux 支持 PID Namespace。

同一个 task 在不同 PID Namespace 中，可能具有不同的可见 PID。

例如：

```text
宿主机看到容器进程：PID 24567
容器内部看到自己：PID 1
```

这并不是两个不同进程。

而是同一个 task 在不同 PID Namespace 中的编号不同。

---

### 46. 宿主机和容器中的 PID 视图

可以画成：

```text
宿主机 PID Namespace
└── 容器 init：PID 24567
    │
    ▼
容器 PID Namespace
└── 容器 init：PID 1
```

容器内部执行：

```bash
ps
```

可能看到：

```text
PID  CMD
1    /app/server
```

宿主机执行：

```bash
ps -ef
```

可能看到：

```text
24567  /app/server
```

两边看到的是同一个执行实体，但编号不同。

---

### 47. PID Namespace 的层级关系

PID Namespace 可以形成层级。

父 Namespace 通常能看到子 Namespace 中的进程，而子 Namespace 不能看到父 Namespace 中的全部进程。

例如：

```text
Host PID Namespace
└── Container PID Namespace
    └── Nested PID Namespace
```

同一个 task 可能在不同层级具有不同 PID。

因此：

```text
PID 的含义依赖于观察者所在的 PID Namespace
```

---

### 48. 容器中的 PID 1

在新的 PID Namespace 中，第一个进程的 PID 是：

```text
1
```

它相当于该 Namespace 的 init 进程。

例如：

```text
容器 PID Namespace

PID 1：容器主进程
├── PID 7：子进程
└── PID 8：子进程
```

PID 1 具有一些特殊职责和行为，例如：

- 收养孤儿进程
- 回收退出的子进程
- 作为 Namespace 内的初始化进程
- 对某些默认信号处理具有特殊规则

因此容器主进程需要正确：

- 接收退出信号
- 转发信号
- 调用 `wait` 回收子进程

一些容器会使用轻量 init 程序：

- `tini`
- `dumb-init`

---

## 第十五部分：僵尸进程和回收

### 49. 什么是僵尸进程

子进程退出后，内核需要保留少量退出信息，供父进程读取，例如：

- 退出状态
- 资源使用统计
- 终止信号

在父进程调用 `wait()` 或相关系统调用之前，退出的子进程可能处于 Zombie 状态。

```text
子进程退出
    │
    ▼
保留退出信息
    │
    ▼
父进程调用 wait()
    │
    ▼
内核释放最终记录
```

PID 1 需要负责回收自己收养的孤儿进程。

这就是容器中 PID 1 行为很重要的原因之一。

---

## 第十六部分：常见误区

### 50. 误区一：进程就是正在执行的一条代码

不够准确。

更好的理解是：

```text
进程 = 一组资源 + 一个或多个线程
```

真正承载独立执行现场的是线程。

---

### 51. 误区二：PID 永远只表示整个进程

不准确。

在普通用户空间：

```text
PID 通常表示 TGID
```

在内核 task 语境或某些 `/proc` 字段中：

```text
Pid 可能表示具体 task 的 TID
```

必须结合上下文判断。

---

### 52. 误区三：线程没有自己的 PID

Linux 内核中的每个线程都有一个唯一 task ID。

这个 ID 在用户空间通常称为：

```text
TID
```

但在内核结构和 `/proc` 线程状态中，也可能被标为 `Pid`。

---

### 53. 误区四：主线程没有 TID

主线程同样有 TID。

只是主线程满足：

```text
TID = TGID
```

所以它的线程编号和用户空间进程编号看起来相同。

---

### 54. 误区五：pthread_t 就是内核 TID

不保证。

```text
pthread_t：线程库标识
TID：Linux 内核线程标识
```

它们属于不同抽象层。

---

### 55. 误区六：goroutine 就是线程

不是。

goroutine 由 Go Runtime 调度，多个 goroutine 可以复用同一个 Linux 线程。

```text
goroutine ≠ pthread ≠ Linux TID
```

---

### 56. 误区七：容器 PID 和宿主机 PID 应该相同

不一定。

PID Namespace 会让同一个 task 在不同 Namespace 中显示不同 PID。

---

## 第十七部分：一个完整示例

### 57. 从进程创建到多线程

假设 shell 的 PID 为 3000：

```text
bash
PID  = 3000
TGID = 3000
TID  = 3000
```

shell 启动一个服务器：

```text
server
PID  = 4000
PPID = 3000
```

服务器初始只有主线程：

```text
server，TGID 4000

└── 主线程
    ├── TID 4000
    └── TGID 4000
```

然后创建三个工作线程：

```text
server，用户空间 PID 4000，TGID 4000

├── 主线程
│   ├── TID 4000
│   └── TGID 4000
│
├── 网络线程
│   ├── TID 4001
│   └── TGID 4000
│
├── 工作线程
│   ├── TID 4002
│   └── TGID 4000
│
└── 日志线程
    ├── TID 4003
    └── TGID 4000
```

---

### 58. 使用工具观察

普通进程视图：

```bash
ps -o pid,ppid,cmd -p 4000
```

输出可能是：

```text
PID   PPID  CMD
4000  3000  ./server
```

线程视图：

```bash
ps -T -p 4000
```

输出可能是：

```text
PID   SPID  CMD
4000  4000  server
4000  4001  network
4000  4002  worker
4000  4003  logger
```

查看 `/proc`：

```bash
ls /proc/4000/task
```

输出：

```text
4000
4001
4002
4003
```

查看工作线程：

```bash
cat /proc/4000/task/4002/status
```

可能看到：

```text
Name:   worker
Tgid:   4000
Pid:    4002
PPid:   3000
```

---

### 59. 系统调用返回值

在主线程中：

```text
getpid() = 4000
gettid() = 4000
```

在网络线程中：

```text
getpid() = 4000
gettid() = 4001
```

在工作线程中：

```text
getpid() = 4000
gettid() = 4002
```

在日志线程中：

```text
getpid() = 4000
gettid() = 4003
```

这完整体现了：

```text
getpid() 返回线程组 ID
gettid() 返回具体线程 ID
```

---

## 第十八部分：使用公司模型记忆

### 60. 公司与员工

可以把进程比作公司，把线程比作员工。

假设：

```text
公司编号：1000
```

公司中有三名员工：

```text
员工编号：1000
员工编号：1001
员工编号：1002
```

对应关系：

```text
TGID = 公司编号
TID  = 员工编号
```

公司负责人是第一个员工：

```text
负责人的员工编号 = 公司编号
```

对应 Linux：

```text
主线程的 TID = TGID
```

完整结构：

```text
公司 / 进程：TGID 1000

├── 负责人 / 主线程：TID 1000
├── 员工 / 工作线程：TID 1001
└── 员工 / 工作线程：TID 1002
```

这个类比可以帮助记忆：

- 进程组织公共资源
- 线程执行具体工作
- TGID 标识整个组织
- TID 标识某个执行者

---

## 第十九部分：在 gVisor 中为什么重要

### 61. gVisor 需要提供 Linux 进程语义

gVisor 的目标之一，是让沙箱内应用看到接近 Linux 的系统调用和内核语义。

应用可能调用：

```text
getpid()
gettid()
clone()
fork()
vfork()
execve()
wait4()
kill()
tkill()
tgkill()
set_tid_address()
```

gVisor 需要在自己的内核实现中维护：

- Task
- Thread Group
- PID 和 TID
- 父子进程关系
- PID Namespace
- 信号投递
- 进程退出
- 子进程等待和回收
- `execve` 对线程组的影响

---

### 62. gVisor 中可能存在多层 ID

在 gVisor 场景中，通常不能简单认为：

```text
沙箱内 PID = 宿主机 PID
```

可能同时存在：

```text
沙箱应用看到的 PID/TID
        │
        ▼
gVisor 内部管理的 Task 和 Thread Group ID
        │
        ▼
宿主 Linux 上 Sentry 进程或线程的 PID/TID
```

例如：

```text
沙箱内应用看到自己 PID = 10
```

并不代表宿主 Linux 上存在一个 PID 也为 10、且与它一一对应的进程。

gVisor 可能用自己的数据结构模拟和维护沙箱进程模型。

---

### 63. 为什么不能直接把沙箱线程映射为宿主线程

gVisor 的不同平台和实现方式可能采用不同策略。

但核心目标是：

> 沙箱内应用观察到的是由 gVisor 提供的 Linux ABI 和进程语义，而不是直接暴露宿主 Linux 的全部内部对象。

因此在阅读 gVisor 源码时，需要区分：

- Guest application 的 Task
- gVisor 的 Task 数据结构
- gVisor 的 Thread Group
- gVisor 的 PID Namespace
- 宿主机上的 runsc/Sentry 进程
- 宿主机上的实际 Linux 线程

---

### 64. gVisor 学习中的建议顺序

理解 PID、TID 和 TGID 后，可以继续按下面顺序学习：

```text
Task
  ↓
Thread Group
  ↓
PID Namespace
  ↓
Process creation
  ↓
clone / fork / execve
  ↓
Signal
  ↓
wait / exit / zombie
  ↓
gVisor kernel task implementation
```

这些概念是理解以下源码模块的基础：

- Task 生命周期
- Thread Group 管理
- PID 分配和查找
- 信号发送
- 系统调用上下文
- 进程退出
- Namespace 隔离
- 系统调用 ABI

---

## 第二十部分：Linux 实验

### 65. 实验一：查看当前 shell 的 PID

执行：

```bash
echo $$
```

输出可能是：

```text
1200
```

表示当前 shell 的用户空间 PID，也就是它的 TGID。

也可以执行：

```bash
ps -o pid,ppid,cmd -p $$
```

---

### 66. 实验二：查看进程中的线程

选择一个多线程进程：

```bash
ps -ef
```

假设目标 PID 为 4200：

```bash
ps -T -p 4200
```

也可以使用：

```bash
ps -eLf | grep 4200
```

重点观察：

- PID
- LWP 或 SPID
- NLWP

其中：

```text
PID  ≈ TGID
LWP  ≈ TID
NLWP = 线程数量
```

---

### 67. 实验三：查看 /proc 线程目录

```bash
ls /proc/4200/task
```

查看每个线程的状态：

```bash
for tid in /proc/4200/task/*; do
    echo "=== $tid ==="
    grep -E '^(Name|Tgid|Pid|PPid|State):' "$tid/status"
done
```

可以观察到：

- 每个线程 `Pid` 不同
- 每个线程 `Tgid` 相同
- 主线程的 `Pid` 等于 `Tgid`

---

### 68. 实验四：观察线程当前运行在哪个 CPU

可以执行：

```bash
ps -T -p 4200 -o pid,spid,psr,stat,comm
```

其中：

- `PID`：TGID
- `SPID`：TID
- `PSR`：最近或当前运行的 CPU 编号
- `STAT`：线程状态

可能看到：

```text
PID   SPID  PSR  STAT  COMMAND
4200  4200  2    Sl    server
4200  4201  5    Sl    worker
4200  4202  1    Rl    worker
```

说明同一进程中的不同线程可以被安排到不同 CPU 上。

---

### 69. 实验五：在容器内外观察 PID

启动一个容器：

```bash
docker run --rm -it alpine sh
```

容器内执行：

```bash
echo $$
ps
```

容器中的 shell 可能显示为 PID 1。

在宿主机上执行：

```bash
docker top <container-id>
```

或者使用：

```bash
ps -ef
```

会看到对应进程拥有另一个宿主机 PID。

这说明：

```text
同一个 task 在不同 PID Namespace 中有不同 PID
```

---

## 第二十一部分：术语对照表

### 70. 核心术语

| 术语 | 英文全称 | 主要含义 |
| --- | --- | --- |
| Program | Program | 磁盘上的静态程序文件 |
| Process | Process | 程序运行后的资源和执行环境 |
| Thread | Thread | 进程内的一条执行流 |
| Task | Task | Linux 内核中的可调度执行实体 |
| PID | Process Identifier | 用户空间通常表示进程 ID，即 TGID |
| TID | Thread Identifier | 具体线程的标识符 |
| TGID | Thread Group Identifier | 线程组标识符，对应用户空间进程 |
| PPID | Parent Process Identifier | 父进程标识符 |
| LWP | Light Weight Process | 工具中通常表示线程，接近 TID |
| SPID | Secondary Process ID | 一些 `ps` 输出中表示线程 ID |
| Thread Group | Thread Group | 属于同一用户进程的一组线程 |
| Thread Group Leader | Thread Group Leader | 线程组组长，通常是主线程 |
| `task_struct` | Task Structure | Linux 内核描述 task 的核心结构 |

---

## 第二十二部分：最终核心模型

### 71. 完整结构

```text
程序文件
   │
   │ exec
   ▼
进程 / Thread Group
   │
   │ TGID 标识整个线程组
   │
   ├── 主线程
   │   ├── TID = TGID
   │   ├── 自己的寄存器
   │   ├── 自己的用户栈
   │   ├── 自己的内核栈
   │   └── 自己的调度状态
   │
   ├── 工作线程 1
   │   ├── 独立 TID
   │   ├── 自己的寄存器
   │   ├── 自己的栈
   │   └── 自己的调度状态
   │
   └── 工作线程 2
       ├── 独立 TID
       ├── 自己的寄存器
       ├── 自己的栈
       └── 自己的调度状态

线程之间通常共享：
- 虚拟地址空间
- 代码
- 全局变量
- 堆
- 文件描述符
- Socket
```

---

### 72. 最重要的七句话

```text
1. Program 是磁盘上的静态程序文件。

2. Process 是程序运行后形成的资源和执行环境。

3. Thread 是进程内部真正承载执行现场的执行流。

4. Linux 内核使用 task_struct 描述可调度 task。

5. 每个线程都有自己的 TID。

6. 同一进程中的所有线程拥有相同 TGID。

7. 主线程的 TID 等于 TGID，用户空间通常把 TGID 称为 PID。
```

---

### 73. 一句话总结

> 在 Linux 中，一个用户空间进程通常对应一个 Thread Group；线程组由多个 task 组成，每个线程有独立 TID，所有线程共享同一个 TGID，而用户空间通常把这个 TGID 称为进程 PID。

---

## 附录 A：快速判断方法

看到某个数字时，可以按下面方式判断：

```text
它是否标识整个用户进程？
    └── 通常是 PID / TGID

它是否标识进程中的某个具体线程？
    └── 通常是 TID / LWP / SPID

它是否出现在 /proc/<tgid>/task/<tid>/status 的 Pid 字段？
    └── 表示具体线程 TID

它是否来自 getpid()？
    └── 表示 TGID

它是否来自 gettid()？
    └── 表示当前线程 TID
```

---

## 附录 B：推荐记忆口诀

```text
Process 是资源容器
Thread 是执行单位
Task 是内核调度对象
TID 标识具体线程
TGID 标识整个线程组
用户 PID 通常等于 TGID
主线程 TID 等于 TGID
```
