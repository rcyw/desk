---
title: 'Trap、中断与 gVisor Systrap：应用系统调用如何交给 Sentry'
description: 区分同步异常、硬件中断和 Linux 信号，追踪 Systrap 平台上应用系统调用如何被交给 gVisor Sentry。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux Kernel · Entry and exit handling'
    url: https://docs.kernel.org/6.12/core-api/entry.html
    revision: v6.12
  - label: 'Linux man-pages · seccomp(2)'
    url: https://man7.org/linux/man-pages/man2/seccomp.2.html
  - label: 'gVisor · Platform Guide'
    url: https://gvisor.dev/docs/architecture_guide/platforms/
---

应用发起系统调用后，CPU 异常入口、Linux 信号和 gVisor 平台分别承担什么工作？本文从事件的分类讲到 Systrap 如何把调用交给 Sentry。调用号和寄存器约定见 [Linux 系统调用 ABI 与 gVisor](../gvisor-linux-syscall-abi/)，过滤边界见 [seccomp 与 gVisor](../seccomp-and-gvisor/)。

## 1. 为什么需要这套机制

CPU 在正常情况下，会一条接一条地执行程序指令：

```text
取指令
  ↓
解析指令
  ↓
执行指令
  ↓
更新程序计数器
  ↓
执行下一条指令
```

但是计算机不可能永远只执行普通指令。

程序运行过程中，可能发生很多特殊事件，例如：

- 程序主动发起系统调用；
- 程序访问了还没有映射的虚拟地址；
- 程序执行了非法指令；
- 程序执行除零操作；
- 定时器到期；
- 网卡收到数据；
- 磁盘读写完成；
- 调试器命中了断点；
- CPU 或硬件报告错误。

发生这些事件时，CPU 不能继续按照原来的顺序执行。

它需要：

1. 暂停当前程序；
2. 保存当前执行状态；
3. 跳转到预先设置好的处理入口；
4. 由操作系统处理事件；
5. 根据处理结果恢复程序、重新执行指令，或者终止程序。

可以把它理解为：

```text
普通程序正在执行
        ↓
发生特殊事件
        ↓
CPU 保存必要状态
        ↓
进入操作系统处理入口
        ↓
操作系统处理事件
        ↓
恢复程序或终止程序
```

异常和中断机制，就是 CPU 与操作系统共同提供的“特殊事件处理入口”。

---

## 2. 用户态和内核态

现代操作系统通常把程序执行分成不同权限级别。

最常见的两个概念是：

- 用户态；
- 内核态。

### 2.1 用户态

普通应用程序运行在用户态，例如：

- Shell；
- Web 服务；
- 数据库；
- 浏览器；
- 容器中的应用程序。

用户态程序受到严格限制，不能直接：

- 修改内核内存；
- 修改任意页表；
- 控制 CPU 的特权状态；
- 直接管理所有硬件设备；
- 读取其他进程的内存；
- 绕过文件权限检查。

### 2.2 内核态

Linux 内核运行在更高权限级别，可以：

- 管理进程和线程；
- 管理虚拟内存；
- 操作文件系统；
- 管理网络协议栈；
- 控制硬件设备；
- 执行权限检查；
- 调度 CPU。

### 2.3 为什么不能让程序直接跳进内核

用户程序不能通过普通跳转指令随意进入内核：

```asm
jmp kernel_address
```

否则任何程序都可以绕过操作系统的安全检查。

CPU 因此提供了受控的权限切换机制。

用户程序只能通过 CPU 预先定义的入口进入内核，例如：

- ARM64 的 `svc`；
- x86-64 的 `syscall`；
- 某些旧式系统上的软件中断指令。

CPU 会验证当前状态，并跳转到内核配置好的入口。

---

## 3. 最重要的分类：同步异常和异步中断

理解 trap 和中断时，最推荐先使用下面的分类：

```text
CPU 特殊事件
├── 同步异常
│   ├── 系统调用
│   ├── 缺页异常
│   ├── 非法指令
│   ├── 除零异常
│   ├── 断点异常
│   └── 对齐异常
│
└── 异步事件
    ├── 定时器中断
    ├── 网卡中断
    ├── 磁盘中断
    ├── 外部设备中断
    └── CPU 之间的中断
```

最核心的区别是：

> 同步异常由当前正在执行的指令直接引发；中断来自当前指令流之外。

---

## 4. 什么是同步异常

同步异常是指：

> 异常与当前正在执行的某条指令存在直接、明确的因果关系。

例如，ARM64 程序执行：

```asm
svc #0
```

这条指令主动请求进入内核，因此会产生同步异常。

再例如：

```asm
ldr x0, [x1]
```

如果 `x1` 指向的虚拟地址没有合法映射，这条加载指令可能触发缺页异常。

此时可以明确地说：

```text
就是当前这条指令触发了异常。
```

常见同步异常包括：

- 系统调用；
- 缺页异常；
- 非法指令；
- 除零异常；
- 断点；
- 单步调试异常；
- 内存访问权限异常。

### 4.1 “同步”不表示线程同步

这里的“同步”与锁、互斥量、条件变量无关。

它表示：

> 异常的发生与当前指令同步，可以定位到具体的指令。

---

## 5. 什么是中断

中断通常是指：

> 来自当前指令流之外的异步事件，要求 CPU 暂停当前执行并进入中断处理程序。

例如 CPU 正在执行：

```asm
add x0, x1, x2
```

这时网卡收到一个数据包，并向 CPU 发出中断。

并不是 `add` 指令导致网卡收到数据。只是网卡事件恰好在这个时间到达。

常见中断来源包括：

- CPU 定时器；
- 网卡；
- 磁盘或 NVMe 控制器；
- USB 设备；
- 键盘；
- 虚拟机中的虚拟设备；
- 其他 CPU 发出的 IPI。

### 5.1 中断的基本流程

```text
设备产生事件
    ↓
中断控制器记录事件
    ↓
中断被发送到某个 CPU
    ↓
CPU 暂停当前执行
    ↓
进入内核中断处理程序
    ↓
内核处理设备事件
    ↓
恢复程序或执行调度
```

### 5.2 中断处理完成后不一定立即恢复原线程

例如：

```text
线程 A 正在运行
    ↓
定时器中断到达
    ↓
Linux 发现线程 A 的时间片已经用完
    ↓
调度器选择线程 B
    ↓
CPU 开始运行线程 B
```

因此，中断处理完成后可能：

- 继续运行原线程；
- 切换到另一个线程；
- 唤醒等待 I/O 的线程；
- 推迟一部分工作稍后处理。

---

## 6. trap 到底是什么

`trap` 是一个容易产生歧义的词。

### 6.1 广义含义

在很多操作系统教材中，trap 泛指：

> 当前指令同步触发，使 CPU 进入操作系统处理入口的事件。

在这种语境中，下面这些都可能被称为 trap：

- 系统调用；
- 断点；
- 缺页；
- 非法指令；
- 除零。

因此，入门时可以暂时理解为：

```text
trap ≈ 同步陷入
```

### 6.2 更严谨的用法

不同 CPU 架构对术语的使用并不完全相同。

在 ARM64 中，更常用的正式说法是：

- synchronous exception；
- IRQ；
- FIQ；
- SError。

也就是：

```text
同步异常
异步中断
异步系统错误
```

在 x86 的传统分类中，异常还可能被细分为：

- fault；
- trap；
- abort。

因此，在跨架构讨论时，最稳妥的说法是：

> 系统调用、缺页和非法指令属于同步异常；一些教材会把同步进入内核的过程称为 trap。

---

## 7. fault、trap 和 abort

在 x86 的传统语义中，异常可以进一步分为三类。

### 7.1 Fault

Fault 通常可以在处理后重新执行原来的指令。

典型例子是缺页异常。

```text
执行访存指令
    ↓
发现页面不存在
    ↓
触发 page fault
    ↓
内核建立页面映射
    ↓
重新执行原访存指令
```

### 7.2 Trap

Trap 通常在指令执行后报告，恢复时从后续位置继续。

调试断点和单步异常经常与这类语义有关。

### 7.3 Abort

Abort 表示更严重的问题，通常无法可靠地恢复原指令。

因此，在严格的 x86 语义中：

> trap 只是异常的一种，而不是所有异常的总称。

---

## 8. 系统调用为什么需要同步异常入口

用户程序需要很多操作系统能力，例如：

- 打开文件；
- 读取文件；
- 创建线程；
- 分配内存；
- 建立网络连接；
- 发送数据；
- 等待事件。

这些操作不能由用户程序直接访问内核数据结构完成。

因此，用户程序通过系统调用向内核发出请求。

### 8.1 ARM64 系统调用

在 Linux ARM64 ABI 中，系统调用通常使用：

```text
X8     = 系统调用号
X0-X5  = 系统调用参数
```

然后执行：

```asm
svc #0
```

简化流程：

```text
用户程序准备系统调用号和参数
                ↓
            执行 svc
                ↓
CPU 产生同步异常并进入内核
                ↓
Linux 根据系统调用号进行分发
                ↓
执行对应的系统调用实现
                ↓
返回值写入 X0
                ↓
恢复用户程序
```

### 8.2 x86-64 系统调用

在 Linux x86-64 ABI 中，通常使用：

```text
RAX = 系统调用号

RDI = 第 1 个参数
RSI = 第 2 个参数
RDX = 第 3 个参数
R10 = 第 4 个参数
R8  = 第 5 个参数
R9  = 第 6 个参数
```

然后执行：

```asm
syscall
```

返回值通常放在：

```text
RAX
```

---

## 9. “系统调用就是 trap”是否准确

作为入门描述，可以说：

> 系统调用通过同步陷入机制，从用户态进入内核态。

但是更严谨的说法是：

> 系统调用指令触发 CPU 架构定义的受控特权入口，属于同步事件；一些教材把这种过程称为 trap。

现代 x86-64 的 `syscall` 指令有专门的快速系统调用入口，并不一定经过传统中断描述符表中的普通 trap gate。

因此，下面的表达更准确：

```text
系统调用具有同步陷入的语义。
```

而不是：

```text
所有架构上的系统调用都一定属于同一种 trap 实现。
```

---

## 10. CPU 进入异常时保存了什么

为了以后能够恢复程序，CPU 和内核入口代码需要保存执行上下文。

常见内容包括：

- 程序计数器；
- 栈指针；
- CPU 状态寄存器；
- 通用寄存器；
- 异常原因；
- 发生内存异常时涉及的地址；
- 异常发生前的权限状态。

但是需要注意：

> 并不是所有寄存器都一定由 CPU 硬件自动保存。

通常是：

```text
CPU 自动保存一部分架构状态
            +
内核汇编入口继续保存通用寄存器
            ↓
形成完整的异常上下文
```

### 10.1 ARM64 的典型寄存器

ARM64 中常见的异常相关寄存器包括：

```text
ELR_EL1
```

保存异常返回地址。

```text
SPSR_EL1
```

保存异常发生前的处理器状态。

```text
ESR_EL1
```

保存异常原因。

```text
FAR_EL1
```

在某些内存异常中保存相关虚拟地址。

Linux 还会在异常入口中把通用寄存器保存成类似 `pt_regs` 的结构。

---

## 11. 异常处理后从哪里继续执行

不同异常的恢复语义不同。

### 11.1 系统调用

通常从系统调用指令之后继续：

```text
svc / syscall
下一条用户指令  ← 从这里继续
```

### 11.2 可修复的缺页异常

内核修复页表后，通常重新执行原来的访存指令：

```text
访存指令  ← 重新尝试
```

### 11.3 非法指令

内核通常无法修复，可能向进程发送 `SIGILL`。

### 11.4 中断

通常恢复被异步打断的执行，但也可能先发生线程调度。

所以不能简单地认为：

```text
所有异常都从下一条指令继续。
```

恢复位置由异常类型和 CPU 架构语义决定。

---

## 12. 缺页异常不一定表示程序出错

异常不一定意味着失败。

缺页异常经常是虚拟内存正常工作的一部分。

例如：

```c
char *p = malloc(4096);
p[0] = 'A';
```

`malloc` 可能只为程序预留虚拟地址空间，并没有立刻分配物理页。

第一次写入时：

```text
CPU 查询页表
    ↓
发现页面还没有物理映射
    ↓
产生缺页异常
    ↓
Linux 分配物理页
    ↓
Linux 更新页表
    ↓
重新执行写指令
    ↓
写入成功
```

程序通常不会感知这个过程。

缺页机制还可以用于：

- 按需分页；
- 文件映射；
- 写时复制；
- swap；
- 用户态缺页处理；
- 延迟分配物理内存。

---

## 13. 异常、中断和信号不是同一层概念

这是理解 systrap 时非常重要的一点。

### 13.1 CPU 异常或中断

这是 CPU 架构层面的事件，例如：

- page fault；
- illegal instruction；
- syscall entry；
- IRQ。

### 13.2 Linux 内核处理

CPU 进入 Linux 后，由 Linux 判断如何处理。

例如缺页：

```text
CPU 产生缺页异常
       ↓
Linux 检查虚拟内存区域和页表
       ↓
能够修复：建立映射后返回
       ↓
不能修复：准备向进程发送 SIGSEGV
```

### 13.3 Unix 信号

信号是 Linux 向用户进程交付事件的一种软件机制，例如：

- `SIGSEGV`；
- `SIGILL`；
- `SIGTRAP`；
- `SIGSYS`；
- `SIGALRM`。

因此：

```text
CPU 异常 ≠ Unix 信号
```

更准确的关系是：

```text
CPU 异常或内核事件
        ↓
Linux 处理
        ↓
Linux 可能决定向用户进程投递信号
```

---

## 14. outer Linux 是什么

在 gVisor 语境中，`outer Linux` 指：

> 运行 gVisor 的宿主 Linux 内核。

gVisor 的 Sentry 本身运行在用户态。

它仍然依赖宿主 Linux 提供很多底层能力，例如：

- CPU 调度；
- 用户态线程；
- 虚拟内存；
- 信号；
- seccomp；
- futex；
- 文件描述符；
- 宿主系统调用；
- 进程生命周期管理。

因此，gVisor 并不是替换了宿主 Linux。

更准确的关系是：

```text
硬件 CPU
   ↓
outer Linux
   ↓
gVisor Sentry
   ↓
guest application
```

guest 应用认为自己运行在 Linux 环境中，但大部分 guest Linux 内核语义由 Sentry 在用户态实现。

---

## 15. gVisor 为什么要拦截 guest 系统调用

假设 guest 应用执行：

```c
openat(...)
```

如果这个系统调用直接进入宿主 Linux 并正常执行，那么 guest 就会直接使用宿主内核提供的文件系统语义。

但 gVisor 的目标是：

> 让 Sentry 实现 guest 所看到的大部分 Linux 内核接口。

因此理想路径是：

```text
guest application 发起 openat
              ↓
系统调用被拦截
              ↓
事件交给 Sentry
              ↓
Sentry 执行 guest openat 语义
              ↓
结果返回 guest application
```

这样可以在 guest 应用和宿主 Linux 之间增加一个用户态内核隔离层。

---

## 16. systrap 是什么

`systrap` 是 gVisor 的一种平台实现。

它的核心目标是：

> 拦截 guest 应用发出的系统调用，并把这些系统调用交给 Sentry 处理。

名字可以粗略理解为：

```text
syscall + trap
```

systrap 主要利用：

- CPU 的系统调用入口；
- Linux seccomp；
- `SECCOMP_RET_TRAP`；
- `SIGSYS`；
- 用户态信号处理程序；
- `ucontext`；
- 共享内存；
- 线程同步协议；
- Sentry 的系统调用分发逻辑。

---

## 17. seccomp 是什么

seccomp 是 Linux 提供的系统调用过滤机制。

线程可以安装一个 seccomp-BPF 过滤器。

当线程发起系统调用时，Linux 会运行这个过滤器，并根据返回结果决定如何处理。

常见动作包括：

```text
允许系统调用
拒绝系统调用并返回错误
终止线程或进程
记录系统调用
向线程发送 SIGSYS
```

systrap 会让需要由 Sentry 处理的系统调用命中：

```c
SECCOMP_RET_TRAP
```

---

## 18. SECCOMP_RET_TRAP 的含义

`SECCOMP_RET_TRAP` 是 seccomp API 中的一种策略动作。

它表示：

```text
线程进入宿主 Linux 系统调用入口
              ↓
Linux 执行 seccomp 过滤器
              ↓
过滤器返回 SECCOMP_RET_TRAP
              ↓
Linux 不执行目标宿主系统调用
              ↓
Linux 向当前线程投递 SIGSYS
```

这里的 `TRAP` 是 seccomp 动作的名称。

它不表示：

```text
CPU 又执行了一条新的 trap 指令。
```

应该分成三层理解：

```text
第一层：CPU 执行 syscall/svc，进入 Linux
第二层：Linux seccomp 返回 SECCOMP_RET_TRAP
第三层：Linux 向线程投递 SIGSYS
```

---

## 19. systrap 的完整系统调用路径

下面以 guest 应用发起系统调用为例。

### 19.1 guest 准备参数

在 ARM64 中，例如：

```text
X8     = guest 系统调用号
X0-X5  = guest 系统调用参数
```

然后执行：

```asm
svc #0
```

### 19.2 CPU 进入 outer Linux

CPU 根据架构定义的系统调用机制进入宿主 Linux。

此时从宿主 Linux 看，当前只是一个普通用户态线程发起了系统调用。

### 19.3 outer Linux 执行 seccomp 过滤器

Linux 在系统调用入口中运行该线程安装的 seccomp-BPF 过滤器。

对需要交给 Sentry 的系统调用，过滤器返回：

```c
SECCOMP_RET_TRAP
```

### 19.4 Linux 生成并投递 SIGSYS

Linux 不继续执行原来的宿主系统调用。

它会：

- 生成 `SIGSYS`；
- 保存用户态寄存器状态；
- 构造 signal frame；
- 将用户态执行位置切换到 systrap 安装的信号处理程序。

注意：

> SIGSYS 不是 CPU 直接产生的，而是 Linux 根据 seccomp 的处理结果生成的。

### 19.5 systrap handler 获取上下文

信号处理程序可以通过 `ucontext` 访问 guest 线程当时的寄存器状态。

概念上可以看到：

- 程序计数器；
- 栈指针；
- 通用寄存器；
- 系统调用号；
- 系统调用参数；
- CPU 状态。

handler 会把需要的信息发布到 systrap 的共享上下文中。

### 19.6 共享 ThreadContext

systrap 使用共享内存中的上下文结构，在 guest 执行线程和 Sentry 之间传递状态。

可以把它理解为一个共享信箱：

```text
guest/syscall 线程写入：
- 当前发生了什么事件
- 系统调用号
- 参数
- 寄存器状态

Sentry 写回：
- 系统调用返回值
- 修改后的寄存器
- 下一步状态
```

实际实现还包含状态机、线程唤醒和同步协议。

### 19.7 Sentry 处理 guest 系统调用

Sentry 读取共享上下文后，会识别：

```text
这是一个 guest 系统调用
系统调用号是什么
参数是什么
```

然后进入 gVisor 内部的系统调用分发路径。

例如：

```text
platform.Context.Switch
        ↓
Task 识别 syscall 事件
        ↓
Task.doSyscall
        ↓
Sentry 对应 syscall 实现
```

Sentry 可能进一步访问：

- gVisor VFS；
- gVisor 网络协议栈；
- gVisor 内存管理器；
- guest 文件描述符表；
- guest 进程和线程状态。

### 19.8 Sentry 写回返回值

系统调用处理完成后，Sentry 按 guest ABI 写回返回寄存器。

ARM64 中通常写回：

```text
X0
```

x86-64 中通常写回：

```text
RAX
```

例如成功返回 guest 文件描述符：

```text
X0 = 3
```

发生错误时，内核 ABI 通常使用负 errno：

```text
X0 = -ENOENT
```

用户态 libc 可能进一步转换成：

```text
函数返回 -1
errno = ENOENT
```

### 19.9 guest 恢复执行

systrap 完成共享状态切换后，信号处理程序从 signal handler 返回。

outer Linux 根据修改后的 signal frame 恢复用户态寄存器。

guest 应用从系统调用之后继续执行，并看到 Sentry 写回的返回值。

---

## 20. systrap 路径图

```mermaid
sequenceDiagram
    autonumber

    participant Guest as guest application
    participant CPU as CPU
    participant Linux as outer Linux
    participant Seccomp as seccomp-BPF
    participant Handler as systrap SIGSYS handler
    participant Shared as shared ThreadContext
    participant Sentry as gVisor Sentry

    Guest->>CPU: 准备系统调用号和参数，执行 syscall/svc
    CPU->>Linux: 进入宿主 Linux 系统调用入口
    Linux->>Seccomp: 执行 seccomp 过滤器
    Seccomp-->>Linux: 返回 SECCOMP_RET_TRAP
    Linux->>Linux: 阻止目标宿主系统调用
    Linux->>Handler: 构造 signal frame 并投递 SIGSYS
    Handler->>Shared: 发布 guest 寄存器和 syscall 状态
    Shared->>Sentry: 通过共享状态和同步协议通知事件
    Sentry->>Shared: 读取 syscall number 和参数
    Sentry->>Sentry: 执行 guest Linux syscall 语义
    Sentry->>Shared: 写回返回值和新的寄存器状态
    Shared-->>Handler: 标记处理完成
    Handler-->>Linux: 从 signal handler 返回
    Linux-->>Guest: 恢复修改后的用户上下文
```

---

## 21. outer Linux 不会直接调用 Sentry

容易产生一个误解：

```text
outer Linux 收到系统调用
        ↓
outer Linux 直接调用 Sentry
```

实际并不是这样。

Sentry 是普通用户态进程。

宿主 Linux 不知道某个系统调用应该调用 gVisor 中的哪个 Go 函数。

outer Linux 负责的是：

- 系统调用入口；
- seccomp 执行；
- SIGSYS 投递；
- signal frame；
- 用户态线程调度；
- futex 和共享内存；
- 从信号处理程序返回。

systrap 自己通过用户态机制建立：

```text
SIGSYS handler
      ↓
共享内存
      ↓
状态机和同步协议
      ↓
Sentry
```

因此更准确地说：

> systrap 利用 outer Linux 的 seccomp、信号、调度和共享内存能力，在用户态建立了一套把 guest 系统调用交给 Sentry 的协议。

---

## 22. trap、中断、信号和 systrap 的层次关系

可以使用下面的分层模型。

```text
第一层：CPU 架构层
├── 同步异常
│   ├── syscall / svc
│   ├── page fault
│   ├── illegal instruction
│   └── breakpoint
│
└── 异步事件
    ├── IRQ
    ├── FIQ
    └── 异步硬件错误

第二层：outer Linux 内核层
├── syscall entry
├── exception handler
├── interrupt handler
├── seccomp
├── signal delivery
└── scheduler

第三层：systrap 用户态平台层
├── SIGSYS handler
├── stub/sysmsg thread
├── shared ThreadContext
├── 状态机
├── 线程同步
└── platform.Context.Switch

第四层：Sentry 内核语义层
├── Task
├── syscall dispatch
├── VFS
├── network stack
├── memory manager
└── guest Linux ABI

第五层：guest application
└── 读取系统调用返回值并继续执行
```

---

## 23. trap 和中断的对比

| 维度 | 同步异常或 trap 式事件 | 中断 |
| --- | --- | --- |
| 来源 | 当前正在执行的指令 | 当前指令流之外 |
| 时间关系 | 同步 | 异步 |
| 是否能定位到具体指令 | 通常可以 | 通常不能归因于当前指令 |
| 常见例子 | syscall、缺页、非法指令、断点 | 定时器、网卡、磁盘 |
| 是否可能重新执行原指令 | 某些异常可以 | 通常恢复被打断的上下文 |
| 是否可能导致信号 | 可以 | 也可能间接导致信号或唤醒 |
| 主要目的 | 请求内核服务、修复错误或报告异常 | 响应外部设备和异步事件 |

---

## 24. 最容易混淆的几个结论

### 24.1 trap 不等于所有异常

在教材中，trap 常被广义使用；在某些架构中，trap 又是更窄的术语。

跨架构学习时，优先使用：

- 同步异常；
- 异步中断。

### 24.2 系统调用不是普通函数调用

系统调用涉及：

- ABI 参数约定；
- CPU 特权入口；
- 内核系统调用分发；
- 权限检查；
- 内核态执行；
- 返回用户态。

### 24.3 CPU 异常不等于 Unix 信号

CPU 先进入 Linux。

Linux 处理后，才可能决定向用户进程发送信号。

### 24.4 SIGSYS 不是 CPU 直接产生的 systrap trap

在 systrap 中：

```text
CPU 执行 syscall/svc
        ↓
进入 outer Linux
        ↓
Linux 执行 seccomp
        ↓
SECCOMP_RET_TRAP
        ↓
Linux 投递 SIGSYS
```

### 24.5 systrap 不是一个新的内核

systrap 是 gVisor 的用户态系统调用拦截和上下文切换机制。

它仍然依赖 outer Linux 提供：

- 系统调用入口；
- seccomp；
- 信号；
- 调度；
- 虚拟内存；
- futex；
- 线程。

### 24.6 outer Linux 不会直接调用 Sentry

Linux 只负责标准的内核机制。

handler、共享内存、状态机和 Sentry 之间的交互，是 gVisor 自己建立的用户态协议。

---

## 25. 最终记忆模型

只需要记住下面四句话：

### 第一句

> 同步异常由当前指令直接触发，例如系统调用、缺页和非法指令。

### 第二句

> 中断来自当前指令流之外，例如定时器、网卡和磁盘事件。

### 第三句

> trap 在很多教材中表示同步陷入，但不同 CPU 架构中的正式含义可能不同。

### 第四句

> gVisor systrap 利用 outer Linux 的 seccomp `SECCOMP_RET_TRAP` 和 `SIGSYS`，把 guest 系统调用转交给用户态 Sentry 处理。

完整链路可以压缩为：

```text
guest syscall
    ↓
CPU 进入 outer Linux
    ↓
outer Linux 执行 seccomp
    ↓
SECCOMP_RET_TRAP
    ↓
outer Linux 投递 SIGSYS
    ↓
systrap handler 获取 guest 上下文
    ↓
共享 ThreadContext 和同步协议
    ↓
Sentry 执行 guest syscall
    ↓
写回返回寄存器
    ↓
outer Linux signal return
    ↓
guest application 继续执行
```
