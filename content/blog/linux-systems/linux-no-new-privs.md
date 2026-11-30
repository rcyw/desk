---
title: 'Linux no_new_privs：从 prctl 和 execve 到 seccomp'
description: 以 gVisor 的 prctl 调用为例，拆解系统调用寄存器传参，解释 no_new_privs 如何约束 execve，以及它和 seccomp 的关系。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux man-pages · PR_SET_NO_NEW_PRIVS(2const)'
    url: https://man7.org/linux/man-pages/man2/PR_SET_NO_NEW_PRIVS.2const.html
  - label: 'Linux man-pages · execve(2)'
    url: https://man7.org/linux/man-pages/man2/execve.2.html
  - label: 'Linux man-pages · seccomp(2)'
    url: https://man7.org/linux/man-pages/man2/seccomp.2.html
  - label: 'gVisor · Seccomp filter installation'
    url: https://github.com/google/gvisor/blob/master/pkg/seccomp/seccomp_unsafe.go
---

先读 [Linux execve 与进程映像](../linux-execve/) 可以了解权限变化发生在哪一步。系统调用过滤的策略和作用见 [seccomp 与 gVisor](../seccomp-and-gvisor/)。

## 1. 问题背景

在 gVisor 的 `pkg/seccomp/seccomp_unsafe.go` 中，可以看到类似下面的代码：

```go
if _, _, errno := unix.RawSyscall6(
    unix.SYS_PRCTL,
    linux.PR_SET_NO_NEW_PRIVS,
    1,
    0,
    0,
    0,
    0,
); errno != 0 {
    // 错误处理
}
```

这段代码看起来比较底层，涉及：

- Linux 系统调用；
- `prctl`；
- `PR_SET_NO_NEW_PRIVS`；
- `no_new_privs`；
- `RawSyscall6`；
- syscall ABI；
- CPU 寄存器传参；
- seccomp filter 安装前置条件。

这行代码的核心作用可以先概括为：

> gVisor 直接调用 Linux 内核的 `prctl` 系统调用，把当前调用线程的 `no_new_privs` 属性设置为 `1`，为后续安装 seccomp-BPF 过滤器建立安全前提。

不过需要进一步准确理解：

- 这一行本身并没有安装 seccomp；
- 它只是建立安装 seccomp 所需要的权限约束；
- 真正安装 seccomp filter 通常发生在后面的 `seccomp()` 系统调用中。

---

## 2. 这行代码整体在做什么

把代码简化为：

```go
unix.RawSyscall6(
    unix.SYS_PRCTL,
    linux.PR_SET_NO_NEW_PRIVS,
    1,
    0,
    0,
    0,
    0,
)
```

它表达的是：

```text
调用系统调用：prctl

操作类型：PR_SET_NO_NEW_PRIVS

设置值：1

其余参数：0
```

语义上等价于下面的 C 代码：

```c
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
```

执行成功后：

```text
当前线程的 no_new_privs = 1
```

它告诉 Linux 内核：

> 当前线程以及后续继承该属性的子任务，不允许通过 `execve()` 获得新的权限。

然后，gVisor 才会继续安装 seccomp filter。

整体流程可以先理解为：

```text
gVisor 构造 seccomp BPF 规则
                │
                ▼
设置 no_new_privs = 1
                │
                ▼
调用 seccomp() 安装 filter
                │
                ▼
后续系统调用受 seccomp 限制
```

---

## 3. 什么是系统调用

用户态程序不能直接操作 Linux 内核中的关键资源。

例如，普通程序不能自行完成：

- 创建进程；
- 打开文件；
- 建立网络连接；
- 分配虚拟内存；
- 修改进程权限；
- 安装 seccomp filter；
- 设置 `no_new_privs`；
- 修改 capability。

这些操作必须由 Linux 内核执行。

因此，用户程序需要通过**系统调用**向内核提出请求。

流程如下：

```text
用户态 Go 程序
      │
      │ 调用 unix.RawSyscall6(...)
      ▼
准备系统调用号和参数
      │
      ▼
CPU 执行 syscall / svc 指令
      │
      ▼
从用户态进入内核态
      │
      ▼
Linux 根据系统调用号分发
      │
      ▼
执行 prctl 对应的内核逻辑
      │
      ▼
修改当前线程属性
      │
      ▼
返回用户态
```

系统调用本质上是：

> 用户程序进入 Linux 内核、请求内核代为执行特权操作的标准接口。

---

## 4. 什么是 `prctl`

`prctl` 通常可以理解为：

```text
Process Control
```

即进程或线程控制接口。

它是 Linux 提供的一个多功能系统调用，用于查询或修改进程、线程的一些特殊属性。

C 语言接口形式大致为：

```c
int prctl(int op, ...);
```

第一个参数 `op` 表示：

> 本次想要执行哪一种进程或线程控制操作。

后面的参数含义根据 `op` 不同而变化。

例如：

### 设置线程名

```c
prctl(PR_SET_NAME, name);
```

### 设置父进程退出信号

```c
prctl(PR_SET_PDEATHSIG, SIGKILL);
```

### 设置进程是否可以产生 core dump

```c
prctl(PR_SET_DUMPABLE, 0);
```

### 设置 `no_new_privs`

```c
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
```

### 通过旧接口设置 seccomp

```c
prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, filter);
```

可以把 `prctl` 想象成一个包含很多功能的控制面板：

```text
prctl(op, ...)
    │
    ├── PR_SET_NAME
    ├── PR_SET_DUMPABLE
    ├── PR_SET_PDEATHSIG
    ├── PR_SET_SECCOMP
    ├── PR_SET_NO_NEW_PRIVS
    └── ...
```

内核会根据 `op` 进入不同的处理逻辑。

概念上类似：

```c
switch (op) {
case PR_SET_NAME:
    // 设置线程名
    break;

case PR_SET_DUMPABLE:
    // 设置 dumpable
    break;

case PR_SET_NO_NEW_PRIVS:
    // 设置 no_new_privs
    break;
}
```

因此，`prctl` 并不是专门为 seccomp 设计的。

它是 Linux 中用于控制进程和线程特殊属性的通用系统调用。

---

## 5. 这行 Go 代码等价于什么 C 代码

Go 代码：

```go
unix.RawSyscall6(
    unix.SYS_PRCTL,
    linux.PR_SET_NO_NEW_PRIVS,
    1,
    0,
    0,
    0,
    0,
)
```

语义上等价于：

```c
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
```

需要注意两个不同层次。

### `RawSyscall6` 的参数层次

```text
RawSyscall6(
    syscall_number,
    arg1,
    arg2,
    arg3,
    arg4,
    arg5,
    arg6
)
```

### `prctl` 的业务参数层次

```text
prctl(
    op,
    arg2,
    arg3,
    arg4,
    arg5
)
```

所以：

```go
unix.SYS_PRCTL
```

并不是 `prctl` 的第一个业务参数。

它是告诉内核：

> 本次调用的是哪一个系统调用。

参数映射如下：

```text
RawSyscall6 参数             对应含义
------------------------------------------------
trap                        SYS_PRCTL
a1                          PR_SET_NO_NEW_PRIVS
a2                          1
a3                          0
a4                          0
a5                          0
a6                          0
```

---

## 6. `RawSyscall6` 每个参数的含义

重新排版代码：

```go
unix.RawSyscall6(
    unix.SYS_PRCTL,              // 系统调用编号
    linux.PR_SET_NO_NEW_PRIVS,   // prctl 的 op
    1,                           // 将 no_new_privs 设置为 1
    0,                           // 未使用
    0,                           // 未使用
    0,                           // 未使用
    0,                           // RawSyscall6 补齐参数
)
```

### 6.1 `unix.SYS_PRCTL`

```go
unix.SYS_PRCTL
```

这是系统调用编号。

它告诉 Linux：

> 我要调用 `prctl` 系统调用。

Linux 内核中维护着系统调用号到处理函数之间的映射。

概念上类似：

```text
系统调用号       内核处理逻辑
--------------------------------
SYS_READ         sys_read
SYS_WRITE        sys_write
SYS_OPENAT       sys_openat
SYS_PRCTL        sys_prctl
SYS_SECCOMP      sys_seccomp
```

系统调用编号和 CPU 架构有关。

例如：

```text
amd64 的 SYS_PRCTL 数值
```

与：

```text
arm64 的 SYS_PRCTL 数值
```

不一定相同。

因此代码使用：

```go
unix.SYS_PRCTL
```

而不是写死一个数字。

---

### 6.2 `linux.PR_SET_NO_NEW_PRIVS`

```go
linux.PR_SET_NO_NEW_PRIVS
```

这是 `prctl` 的第一个业务参数 `op`。

它告诉内核：

> 这次 `prctl` 操作要设置当前调用线程的 `no_new_privs` 属性。

可以表示为：

```c
op = PR_SET_NO_NEW_PRIVS;
```

---

### 6.3 参数 `1`

```go
1
```

表示：

```text
no_new_privs = 1
```

即启用该属性。

对于 `PR_SET_NO_NEW_PRIVS`，Linux 只允许设置为 `1`。

正确调用：

```c
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
```

不能通过下面这种方式关闭：

```c
prctl(PR_SET_NO_NEW_PRIVS, 0, 0, 0, 0);
```

一旦设置成功：

```text
no_new_privs: 0 → 1
```

就无法恢复成：

```text
no_new_privs: 1 → 0
```

它是不可逆的安全属性。

---

### 6.4 后面的 `0`

对于 `PR_SET_NO_NEW_PRIVS`：

```c
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
```

只有下面两个参数具有实际含义：

```text
op   = PR_SET_NO_NEW_PRIVS
arg2 = 1
```

其余参数必须填 `0`：

```text
arg3 = 0
arg4 = 0
arg5 = 0
```

而 `RawSyscall6` 固定接收六个系统调用参数，所以还需要额外补一个 `0`。

因此完整映射是：

```text
RawSyscall6(
    SYS_PRCTL,              // syscall number
    PR_SET_NO_NEW_PRIVS,    // prctl arg1
    1,                      // prctl arg2
    0,                      // prctl arg3
    0,                      // prctl arg4
    0,                      // prctl arg5
    0                       // RawSyscall6 第六参数，无业务意义
)
```

---

## 7. 什么是 `no_new_privs`

`no_new_privs` 可以拆开理解：

```text
no          new           privileges
不允许      新增加的       权限
```

更准确地说，它表示：

> 当前线程及其后代在后续执行 `execve()` 时，不能因为被执行文件的属性而获得调用前没有的新权限。

这里最重要的是：

```text
execve()
```

`execve()` 用于把当前进程的程序映像替换成另一个可执行文件。

例如：

```text
当前进程
    │
    │ execve("/bin/bash")
    ▼
同一个进程开始运行 bash
```

在 Linux 中，有些可执行文件可以在 `execve()` 时带来权限提升，例如：

- setuid；
- setgid；
- file capabilities；
- 某些 LSM 安全域切换。

---

## 8. `no_new_privs` 会阻止什么

### 8.1 阻止 setuid 带来的权限提升

假设某个程序属于 root，并设置了 setuid 位：

```text
-rwsr-xr-x root root /some/program
   ^
   setuid
```

普通用户执行它时，可能发生：

```text
执行前：

real UID      = 1000
effective UID = 1000

        │
        │ execve(setuid-root 程序)
        ▼

执行后：

real UID      = 1000
effective UID = 0
```

程序通过 `execve()` 获得了更高权限。

如果调用线程之前设置了：

```c
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
```

那么再执行 setuid-root 程序时：

```text
执行前：

UID = 1000
no_new_privs = 1

        │
        │ execve(setuid-root 程序)
        ▼

执行后：

不会因为 setuid 位获得 root 权限
```

---

### 8.2 阻止 setgid 带来的组权限提升

setgid 与 setuid 类似，只不过影响的是有效组 ID。

设置 `no_new_privs` 后，执行 setgid 文件不能因此获得新的组权限。

---

### 8.3 阻止 file capabilities 增加权限

Linux 可执行文件可以带有 file capabilities。

例如：

```text
cap_net_raw+ep
```

普通情况下，执行带有 capability 的程序，进程可能获得额外的 capability。

设置 `no_new_privs` 后：

```text
execve(file-capability 程序)
```

不能让进程获得调用前没有的新 capability。

---

## 9. `no_new_privs` 不会做什么

`no_new_privs` 并不等于：

```text
drop_all_privileges
```

也不等于：

```text
become_unprivileged
```

它不会自动删除当前已经拥有的权限。

例如，某个进程当前已经拥有：

```text
CAP_NET_ADMIN
```

设置：

```text
no_new_privs = 1
```

之后，已有的 `CAP_NET_ADMIN` 不会自动消失。

它仍然可以执行当前权限范围内允许的操作。

因此，`no_new_privs` 的准确含义是：

> 阻止通过后续 `execve()` 获得新的权限，而不是清空当前所有权限。

可以对比理解：

```text
no_new_privs
    =
execve 不能带来权限提升
```

而不是：

```text
no_new_privs
    =
当前线程立即失去全部权限
```

它也不能代替：

- `setuid()` 降权；
- capability 清理；
- user namespace；
- seccomp；
- LSM；
- namespace 隔离；
- chroot；
- mount namespace。

这些机制解决的是不同层面的安全问题。

---

## 10. `no_new_privs` 的继承和不可逆特性

### 10.1 一旦设置，不可关闭

状态只能这样变化：

```text
0 → 1
```

不能这样变化：

```text
1 → 0
```

这是一种单向安全承诺。

原因是，如果允许不可信代码关闭它，就可能出现：

```text
父进程设置 no_new_privs
        │
        ▼
运行不可信代码
        │
        ▼
不可信代码关闭 no_new_privs
        │
        ▼
执行 setuid 程序
        │
        ▼
重新获得额外权限
```

Linux 直接禁止这种回退路径。

---

### 10.2 通过 `fork()` 和 `clone()` 继承

如果父任务设置了：

```text
no_new_privs = 1
```

创建的新任务也会继承：

```text
父线程 no_new_privs = 1
            │
            ├── fork()
            └── clone()
                 │
                 ▼
子任务 no_new_privs = 1
```

---

### 10.3 跨 `execve()` 保留

即使进程执行了新的程序：

```text
程序 A
no_new_privs = 1
      │
      │ execve("/bin/program-b")
      ▼
程序 B
no_new_privs = 1
```

这个属性仍然存在。

这正是它能够对后续执行链产生持续安全约束的原因。

---

## 11. 为什么安装 seccomp 前需要它

Linux 对安装 seccomp filter 有一个重要要求。

调用线程必须满足以下条件之一：

```text
拥有当前 user namespace 中的 CAP_SYS_ADMIN
```

或者：

```text
已经设置 no_new_privs = 1
```

过滤器会跨 `execve()` 继承，并影响后续程序所见的系统调用结果。对于非特权调用者，内核要求先启用 `no_new_privs`，保证执行 setuid、setgid 或带文件 capabilities 的程序时，文件属性不会给调用线程增加权限。

这项约束适用于后续的 `execve()`。过滤规则仍由后续的 `seccomp()` 调用安装。

---

## 12. 放回 gVisor 的 seccomp 流程中理解

在 gVisor 中，可以把流程粗略理解为：

```text
1. 根据允许规则构造 seccomp BPF 程序
                   │
                   ▼
2. 调用 prctl 设置 no_new_privs
                   │
                   ▼
3. 调用 seccomp() 安装过滤器
                   │
                   ▼
4. 后续系统调用经过 seccomp 检查
```

需要明确：

```text
PR_SET_NO_NEW_PRIVS
```

并不是在安装 seccomp filter。

它只是设置前置安全属性。

真正安装 filter 的操作通常是：

```c
seccomp(
    SECCOMP_SET_MODE_FILTER,
    flags,
    &program
);
```

两步的职责不同：

```text
prctl(PR_SET_NO_NEW_PRIVS, 1)
    =
我保证后续 execve 不会让我获得新权限
```

```text
seccomp(SECCOMP_SET_MODE_FILTER, ...)
    =
把这套系统调用过滤规则安装到线程上
```

安装完成后，系统调用会经历类似流程：

```text
应用发起 syscall
       │
       ▼
进入 Linux 内核
       │
       ▼
执行 seccomp BPF 过滤程序
       │
       ├── ALLOW
       ├── ERRNO
       ├── KILL_THREAD
       ├── KILL_PROCESS
       ├── TRAP
       ├── TRACE
       └── USER_NOTIF
```

在 gVisor 中，这套过滤通常用于限制运行时自身能够向宿主 Linux 内核发起的系统调用。

---

## 13. 什么是 `RawSyscall6`

函数形式可以概括为：

```go
func RawSyscall6(
    trap uintptr,
    a1 uintptr,
    a2 uintptr,
    a3 uintptr,
    a4 uintptr,
    a5 uintptr,
    a6 uintptr,
) (
    r1 uintptr,
    r2 uintptr,
    err Errno,
)
```

参数含义：

```text
trap
    系统调用编号

a1 ~ a6
    最多六个系统调用参数
```

返回值含义：

```text
r1
    第一个返回值寄存器内容

r2
    第二个返回值寄存器内容

err
    Linux errno
```

原代码：

```go
if _, _, errno := unix.RawSyscall6(...); errno != 0 {
```

等价于：

```go
_, _, errno := unix.RawSyscall6(...)

if errno != 0 {
    // 系统调用失败
}
```

这里：

```go
_
```

表示忽略返回值。

因为设置 `no_new_privs` 时，调用者主要关心是否成功，不关心普通返回值。

成功：

```text
errno == 0
```

失败：

```text
errno != 0
```

例如参数非法时，可能返回：

```text
EINVAL
```

---

### 为什么叫 Raw

`RawSyscall6` 中的 `Raw` 可以理解为：

> 直接使用接近 Linux 内核 ABI 的低级系统调用接口。

调用层次大致如下：

```text
高级 Go API
    │
    ▼
os.Open()
    │
    ▼
Unix 封装 API
    │
    ▼
unix.Open()
    │
    ▼
低级 syscall 封装
    │
    ▼
RawSyscall / RawSyscall6
    │
    ▼
汇编 syscall / svc 指令
    │
    ▼
Linux 内核
```

使用 `RawSyscall6` 时，调用者必须清楚：

- 系统调用号；
- 参数顺序；
- 参数宽度；
- 指针生命周期；
- CPU 架构 ABI；
- 返回值约定；
- errno 处理；
- Go runtime 相关约束。

这类代码非常底层，也更容易因错误的参数或指针造成严重问题。

这也是文件名中出现：

```text
seccomp_unsafe.go
```

的一部分原因。

---

## 14. 什么是寄存器参数

CPU 内部有一组很小但速度非常快的存储单元，称为寄存器。

例如，在 x86-64 中常见：

```text
RAX
RBX
RCX
RDX
RSI
RDI
R8
R9
R10
R11
RSP
RIP
```

程序调用函数或进入系统调用时，需要把参数放到双方约定的位置。

这种约定称为：

```text
Calling Convention
调用约定
```

或者更广义地称为：

```text
ABI
Application Binary Interface
应用二进制接口
```

所谓“寄存器参数”就是：

> 调用方把函数或系统调用参数放入指定 CPU 寄存器，被调用方按照约定从这些寄存器中取出参数。

例如：

```text
第一个参数 → 某个寄存器
第二个参数 → 某个寄存器
第三个参数 → 某个寄存器
```

而不是所有参数都必须先写入内存或栈。

系统调用发生时，内核能够从保存下来的寄存器状态中获得：

```text
系统调用编号
参数 1
参数 2
参数 3
参数 4
参数 5
参数 6
用户态指令地址
用户态栈指针
CPU 状态
```

然后根据系统调用号分发执行。

---

## 15. x86-64 Linux 系统调用寄存器约定

在 Linux x86-64 上，系统调用通常使用下面的寄存器约定：

```text
RAX = 系统调用编号

RDI = 第 1 个参数
RSI = 第 2 个参数
RDX = 第 3 个参数
R10 = 第 4 个参数
R8  = 第 5 个参数
R9  = 第 6 个参数
```

因此，下面的 Go 调用：

```go
unix.RawSyscall6(
    unix.SYS_PRCTL,
    linux.PR_SET_NO_NEW_PRIVS,
    1,
    0,
    0,
    0,
    0,
)
```

在 x86-64 Linux 上，概念上会被整理成：

```text
RAX = SYS_PRCTL

RDI = PR_SET_NO_NEW_PRIVS
RSI = 1
RDX = 0
R10 = 0
R8  = 0
R9  = 0
```

然后执行：

```asm
syscall
```

完整过程：

```text
Go 代码
   │
   ▼
RawSyscall6
   │
   ▼
底层汇编准备寄存器
   │
   ├── RAX = SYS_PRCTL
   ├── RDI = PR_SET_NO_NEW_PRIVS
   ├── RSI = 1
   ├── RDX = 0
   ├── R10 = 0
   ├── R8  = 0
   └── R9  = 0
   │
   ▼
执行 syscall 指令
   │
   ▼
Linux 内核系统调用入口
   │
   ▼
根据 RAX 分发到 prctl
```

---

## 16. 普通函数 ABI 与系统调用 ABI 的区别

在 x86-64 System V ABI 中，普通 C 函数调用常使用：

```text
RDI = 第 1 个参数
RSI = 第 2 个参数
RDX = 第 3 个参数
RCX = 第 4 个参数
R8  = 第 5 个参数
R9  = 第 6 个参数
```

但是 Linux 系统调用使用：

```text
RDI = 第 1 个参数
RSI = 第 2 个参数
RDX = 第 3 个参数
R10 = 第 4 个参数
R8  = 第 5 个参数
R9  = 第 6 个参数
```

区别在第四个参数：

```text
普通函数调用：RCX

Linux syscall：R10
```

原因与 x86-64 的 `syscall` 指令行为有关。

执行 `syscall` 时，CPU 会使用：

```text
RCX
```

保存返回用户态后的指令地址。

同时使用：

```text
R11
```

保存一部分处理器标志。

所以 Linux syscall ABI 不能把第四个业务参数放在 `RCX` 中，而改用：

```text
R10
```

因此底层 syscall 汇编封装需要把参数整理到正确寄存器。

---

## 17. arm64 上的系统调用寄存器约定

不同 CPU 架构使用的寄存器名称和系统调用指令不同。

在 Linux arm64 上，典型约定是：

```text
X8 = 系统调用编号

X0 = 第 1 个参数
X1 = 第 2 个参数
X2 = 第 3 个参数
X3 = 第 4 个参数
X4 = 第 5 个参数
X5 = 第 6 个参数
```

因此同一段 Go 代码在 arm64 上，概念上是：

```text
X8 = SYS_PRCTL

X0 = PR_SET_NO_NEW_PRIVS
X1 = 1
X2 = 0
X3 = 0
X4 = 0
X5 = 0
```

然后执行：

```asm
svc #0
```

所以，`RawSyscall6` 为 Go 代码提供了统一接口：

```go
RawSyscall6(trap, a1, a2, a3, a4, a5, a6)
```

而底层实现会根据目标架构选择不同的：

- 寄存器；
- 汇编代码；
- 系统调用指令；
- ABI 细节。

可以表示为：

```text
Go RawSyscall6
      │
      ├── amd64：syscall + RAX/RDI/RSI/...
      │
      └── arm64：svc #0 + X8/X0/X1/...
```

---

## 18. 为什么说设置的是当前线程

`PR_SET_NO_NEW_PRIVS` 设置的是：

> calling thread，也就是当前发起系统调用的线程。

Linux 中，一个进程可能包含多个线程：

```text
进程
 ├── 线程 A
 ├── 线程 B
 └── 线程 C
```

某些属性属于整个线程组，而另一些属性是每线程属性。

`no_new_privs` 是针对调用线程设置的。

不过：

- 后续通过 `fork()` 或 `clone()` 创建的任务会继承；
- 跨 `execve()` 仍然保留。

需要特别注意：

```text
线程 A 设置 no_new_privs 并安装 seccomp filter
```

不一定意味着：

```text
线程 B 和线程 C 已经自动安装相同 filter
```

多线程进程安装 seccomp 时，通常需要考虑：

```text
SECCOMP_FILTER_FLAG_TSYNC
```

`TSYNC` 表示尝试将新安装的 seccomp filter 同步到同一个线程组中的其他线程。

可以粗略理解为：

```text
线程 A 安装 filter
        │
        │ SECCOMP_FILTER_FLAG_TSYNC
        ▼
尝试同步到线程 B、线程 C
```

---

## 19. 如何在 Linux 中验证

可以写一个简单的 C 程序：

```c
#include <stdio.h>
#include <sys/prctl.h>
#include <linux/prctl.h>
#include <errno.h>
#include <string.h>

int main(void) {
    int ret = prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
    if (ret == -1) {
        fprintf(stderr, "prctl failed: %s\n", strerror(errno));
        return 1;
    }

    printf("no_new_privs enabled\n");
    getchar();

    return 0;
}
```

保存为：

```text
nnp.c
```

编译：

```bash
gcc -O2 -Wall nnp.c -o nnp
```

运行：

```bash
./nnp
```

输出：

```text
no_new_privs enabled
```

程序停在 `getchar()` 时，在另一个终端查看：

```bash
cat /proc/$(pgrep -n nnp)/status | grep NoNewPrivs
```

预期输出：

```text
NoNewPrivs:    1
```

还可以使用 `strace` 观察真实系统调用：

```bash
strace -e prctl ./nnp
```

输出类似：

```text
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) = 0
```

这可以直观看到：

```go
RawSyscall6(
    SYS_PRCTL,
    PR_SET_NO_NEW_PRIVS,
    1,
    0,
    0,
    0,
    0,
)
```

最终确实对应：

```c
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
```

---

## 20. 对原代码逐行翻译

原代码：

```go
if _, _, errno := unix.RawSyscall6(
    unix.SYS_PRCTL,
    linux.PR_SET_NO_NEW_PRIVS,
    1,
    0,
    0,
    0,
    0,
); errno != 0 {
    // 错误处理
}
```

逐行解释如下。

### 第一行

```go
if _, _, errno := unix.RawSyscall6(
```

含义：

> 发起一个底层系统调用，忽略两个普通返回值，只保留错误码 `errno`。

---

### 第二行

```go
unix.SYS_PRCTL,
```

含义：

> 本次调用的 Linux 系统调用是 `prctl`。

---

### 第三行

```go
linux.PR_SET_NO_NEW_PRIVS,
```

含义：

> `prctl` 的操作类型是设置 `no_new_privs`。

---

### 第四行

```go
1,
```

含义：

> 将 `no_new_privs` 设置为启用状态。

---

### 后续参数

```go
0,
0,
0,
0,
```

含义：

> 这些参数在 `PR_SET_NO_NEW_PRIVS` 操作中不使用，因此填零；最后一个参数只是为了补齐 `RawSyscall6` 的固定参数形式。

---

### 错误判断

```go
); errno != 0 {
```

含义：

> 如果内核返回的 errno 非零，说明系统调用失败，进入错误处理逻辑。

---

## 21. 完整心智模型

从 Go 代码到 Linux 内核，再到 seccomp 的完整流程如下：

```text
gVisor 构造 seccomp BPF 程序
              │
              ▼
调用 unix.RawSyscall6
              │
              ▼
trap = SYS_PRCTL
a1   = PR_SET_NO_NEW_PRIVS
a2   = 1
其余 = 0
              │
              ▼
底层汇编将参数放入 CPU 寄存器
              │
              ▼
执行 syscall / svc 指令
              │
              ▼
CPU 从用户态切换到内核态
              │
              ▼
Linux 根据系统调用号找到 prctl
              │
              ▼
执行 PR_SET_NO_NEW_PRIVS 分支
              │
              ▼
当前线程 no_new_privs = 1
              │
              ├── 不可恢复为 0
              ├── fork/clone 后继承
              └── execve 后仍保留
              │
              ▼
后续 execve 不能带来新权限
              │
              ▼
gVisor 调用 seccomp()
              │
              ▼
安装 seccomp-BPF filter
              │
              ▼
后续 syscall 受到过滤规则限制
```

也可以把关键关系浓缩成：

```text
PR_SET_NO_NEW_PRIVS
        │
        ▼
建立不可撤销的权限边界
        │
        ▼
允许非 CAP_SYS_ADMIN 线程安装 seccomp filter
        │
        ▼
seccomp 限制后续系统调用
```

---

## 22. 总结

这行代码：

```go
if _, _, errno := unix.RawSyscall6(
    unix.SYS_PRCTL,
    linux.PR_SET_NO_NEW_PRIVS,
    1,
    0,
    0,
    0,
    0,
); errno != 0 {
```

可以准确描述为：

> gVisor 通过 `RawSyscall6` 直接调用 Linux 的 `prctl` 系统调用，将当前调用线程的 `no_new_privs` 设置为 `1`。

设置之后：

- 当前线程不能再通过后续 `execve()` 获得新的权限；
- setuid、setgid 和 file capabilities 不再能够带来新的权限提升；
- 该属性不可撤销；
- 会通过 `fork()`、`clone()` 继承；
- 会跨 `execve()` 保留；
- 它不会自动清空线程当前已经拥有的权限；
- 它为非特权线程安装 seccomp filter 提供安全前提。

各参数含义如下：

```text
unix.SYS_PRCTL
    Linux 系统调用编号，表示调用 prctl

linux.PR_SET_NO_NEW_PRIVS
    prctl 操作类型，表示设置 no_new_privs

1
    启用 no_new_privs

0, 0, 0, 0
    未使用参数和 RawSyscall6 补齐参数
```

“寄存器参数”表示：

> 底层汇编按照 Linux syscall ABI，把系统调用号和参数放入 CPU 约定的寄存器，再执行系统调用指令进入内核。

在 x86-64 Linux 上概念上是：

```text
RAX = SYS_PRCTL
RDI = PR_SET_NO_NEW_PRIVS
RSI = 1
RDX = 0
R10 = 0
R8  = 0
R9  = 0
```

最后需要记住最关键的区别：

```text
PR_SET_NO_NEW_PRIVS
    不是安装 seccomp filter
```

而是：

```text
为后续安全安装 seccomp filter 建立前置条件
```

真正安装过滤器通常由后续的：

```c
seccomp(SECCOMP_SET_MODE_FILTER, ...)
```

完成。
