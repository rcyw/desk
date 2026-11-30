---
title: 'Linux 系统调用 ABI 与 gVisor：从寄存器传参到 Sentry'
description: 从 API、ABI 与 ISA 的区别出发，跟踪 Linux 系统调用如何传参，以及 gVisor 如何在用户态实现其语义。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux man-pages · syscall(2)'
    url: https://man7.org/linux/man-pages/man2/syscall.2.html
  - label: 'gVisor · Platform Guide'
    url: https://gvisor.dev/docs/architecture_guide/platforms/
  - label: 'gVisor · Task syscall dispatch'
    url: https://github.com/gvisor/gvisor/blob/master/pkg/sentry/kernel/task_syscall.go
---

程序执行 `write()` 时，调用号、参数和返回值都有一套二进制约定。本文先说明 Linux 的系统调用 ABI，再跟踪 gVisor 如何在 Sentry 内处理同一套接口。拦截入口见 [Trap、中断与 gVisor Systrap](../gvisor-systrap/)。

## 1. 从一个 `write()` 调用开始

假设一个 C 程序执行：

```c
write(fd, buffer, size);
```

从程序员角度看，`write` 是一个普通函数：

```c
ssize_t write(int fd, const void *buf, size_t count);
```

程序员看到的是：

- 函数名称是 `write`；
- 第一个参数是文件描述符；
- 第二个参数是缓冲区地址；
- 第三个参数是写入长度；
- 返回值是实际写入的字节数；
- 失败时返回 `-1`，并通过 `errno` 表示错误。

但是 CPU 并不理解下面这些高级概念：

```text
write
int
const void *
size_t
errno
```

CPU 最终只能处理：

- 寄存器；
- 内存地址；
- 整数；
- 栈；
- 机器指令。

因此，用户程序和内核之间必须提前约定：

```text
write 对应哪个系统调用编号？
文件描述符放在哪个寄存器？
buffer 地址放在哪个寄存器？
size 放在哪个寄存器？
执行哪条指令进入内核？
返回值放在哪个寄存器？
错误如何编码？
```

这套二进制层面的约定，就是 **syscall ABI**。

---

## 2. 什么是 API

API 的完整名称是：

```text
Application Programming Interface
应用程序编程接口
```

API 面向的是程序员和源代码。

例如：

```c
ssize_t write(int fd, const void *buf, size_t count);
```

这个 API 规定：

- 函数名；
- 参数数量；
- 参数类型；
- 返回值类型；
- 功能语义；
- 错误处理方式。

API 解决的问题是：

> 程序员应该怎样调用某个功能？

例如开发者只需要知道：

```c
write(1, "hello\n", 6);
```

而不需要一开始就知道：

- syscall number；
- CPU 寄存器；
- 陷入指令；
- 内核入口；
- 上下文切换。

---

## 3. 什么是 ABI

ABI 的完整名称是：

```text
Application Binary Interface
应用二进制接口
```

ABI 面向的是已经编译后的二进制程序。

它规定两个二进制组件之间如何交换信息，例如：

- 参数放在寄存器还是栈上；
- 参数使用哪些寄存器；
- 返回值放在哪里；
- 哪些寄存器由调用方保存；
- 哪些寄存器由被调用方保存；
- 栈需要如何对齐；
- 指针是多少位；
- 整数如何表示；
- 结构体字段如何排列；
- 系统调用编号是什么；
- 错误码是多少；
- 二进制文件采用什么格式。

可以把 ABI 看成：

> 两个已经编译完成的程序之间必须共同遵守的二进制协议。

如果双方对 ABI 的理解不同，即使源代码中的函数名完全相同，程序也无法正确工作。

---

### 3.1 一个简单例子

假设调用：

```c
long add(long a, long b);
```

调用方和被调用方至少要约定：

```text
a 放在哪里？
b 放在哪里？
返回值放在哪里？
函数执行后哪些寄存器会被修改？
栈指针要保持怎样的对齐？
```

例如，调用方认为：

```text
a -> RDI
b -> RSI
```

而被调用方却认为：

```text
a -> RCX
b -> RDX
```

那么双方虽然都知道函数叫 `add`，但仍然无法通信。

API 一致，ABI 不一致，程序依然会失败。

---

## 4. API、ABI 与 ISA 的区别

这三个概念很容易混淆。

| 层次 | 面向对象 | 解决的问题 | 示例 |
| --- | --- | --- | --- |
| API | 程序员、源代码 | 功能如何调用 | `write(fd, buf, size)` |
| ABI | 编译后的二进制 | 参数和数据如何传递 | syscall number、寄存器、结构体布局 |
| ISA | CPU | CPU 能执行哪些机器指令 | x86-64 `syscall`、ARM64 `svc` |

可以简单记忆：

```text
API：函数长什么样
ABI：编译后怎么传
ISA：CPU 怎么执行
```

---

### 4.1 三者之间的关系

```mermaid
flowchart TD
    A["源代码中的 API<br/>write(fd, buf, size)"]
    B["编译器 / libc / runtime"]
    C["ABI<br/>syscall number + 参数寄存器"]
    D["ISA<br/>syscall 或 svc 指令"]
    E["内核或 gVisor Sentry"]

    A --> B
    B --> C
    C --> D
    D --> E
```

---

## 5. 普通函数调用也需要 ABI

ABI 并不是系统调用专属的概念。

普通函数调用同样有 ABI。

在 Linux AMD64 环境中，普通 C 函数通常遵守 **System V AMD64 ABI**。

例如：

```c
long func(
    long a,
    long b,
    long c,
    long d,
    long e,
    long f
);
```

前六个整数参数通常放在：

```text
RDI, RSI, RDX, RCX, R8, R9
```

但是 Linux AMD64 syscall ABI 使用：

```text
RDI, RSI, RDX, R10, R8, R9
```

区别出现在第四个参数：

```text
普通函数调用：RCX
系统调用：    R10
```

原因是 x86-64 CPU 执行 `syscall` 指令时，会使用或覆盖 `RCX` 和 `R11`。

因此 Linux 不能继续用 `RCX` 传递第四个 syscall 参数，只能改用 `R10`。

这说明：

> 同一个 CPU 架构上，普通函数 ABI 和 syscall ABI 也可能不同。

---

## 6. 什么是 syscall ABI

syscall ABI 是 ABI 的一个子集。

它专门规定：

> 用户态程序如何以二进制形式向内核发起系统调用。

可以写成：

```text
用户程序
   │
   │ syscall ABI
   ▼
内核
```

syscall ABI 至少需要回答：

1. 使用哪条机器指令进入内核；
2. syscall number 放在哪里；
3. 参数放在哪些寄存器；
4. 最多支持多少个直接参数；
5. 返回值放在哪里；
6. 错误码如何表示；
7. 指针指向的数据结构怎样布局；
8. 信号中断后如何恢复或重启 syscall；
9. 不同 CPU 架构如何分别编码。

---

## 7. syscall ABI 具体规定了什么

### 7.1 如何进入内核

不同 CPU 架构使用不同的陷入指令。

| CPU 架构 | 常见系统调用指令 |
| -------- | ---------------- |
| x86-64   | `syscall`        |
| ARM64    | `svc`            |
| 旧 x86   | `int 0x80`       |

执行这些指令后，CPU 会进入一个受控的系统调用处理路径。

普通 Linux 中：

```text
应用
  ↓ syscall/svc
Linux 内核
```

gVisor 中：

```text
应用
  ↓ syscall/svc
gVisor 平台层截获
  ↓
Sentry
```

应用本身仍然按照 Linux syscall ABI 发起调用。

---

### 7.2 系统调用编号

应用不会向内核传递字符串：

```text
"write"
```

而是传递一个整数：

```text
syscall number
```

内核通过这个数字查表，找到具体的 syscall 实现。

概念上类似：

```text
syscall number 0 -> read
syscall number 1 -> write
syscall number 3 -> close
```

但要注意：

> syscall number 与 CPU 架构相关。

例如同一个 `write`：

```text
AMD64：syscall number 1
ARM64：syscall number 64
```

因此不能脱离架构讨论 syscall number。

---

### 7.3 AMD64 Linux syscall ABI

AMD64 上常见的规则如下：

| 内容           | 寄存器                                  |
| -------------- | --------------------------------------- |
| syscall number | `RAX`，入口状态中常通过 `orig_rax` 保留 |
| 参数 1         | `RDI`                                   |
| 参数 2         | `RSI`                                   |
| 参数 3         | `RDX`                                   |
| 参数 4         | `R10`                                   |
| 参数 5         | `R8`                                    |
| 参数 6         | `R9`                                    |
| 返回值         | `RAX`                                   |

例如：

```c
write(1, buf, 5);
```

大致会转换为：

```asm
mov rax, SYS_write
mov rdi, 1
mov rsi, buf
mov rdx, 5
syscall
```

在 gVisor 中，AMD64 架构代码按照以下方式提取参数：

```go
func (c *Context64) SyscallNo() uintptr {
    return uintptr(c.Regs.Orig_rax)
}

func (c *Context64) SyscallArgs() SyscallArguments {
    return SyscallArguments{
        {Value: uintptr(c.Regs.Rdi)},
        {Value: uintptr(c.Regs.Rsi)},
        {Value: uintptr(c.Regs.Rdx)},
        {Value: uintptr(c.Regs.R10)},
        {Value: uintptr(c.Regs.R8)},
        {Value: uintptr(c.Regs.R9)},
    }
}
```

这段代码体现的正是 AMD64 Linux syscall ABI。

---

### 7.4 ARM64 Linux syscall ABI

ARM64 上通常使用：

| 内容           | 寄存器 |
| -------------- | ------ |
| syscall number | `X8`   |
| 参数 1         | `X0`   |
| 参数 2         | `X1`   |
| 参数 3         | `X2`   |
| 参数 4         | `X3`   |
| 参数 5         | `X4`   |
| 参数 6         | `X5`   |
| 返回值         | `X0`   |

gVisor 中对应逻辑大致为：

```go
func (c *Context64) SyscallNo() uintptr {
    return uintptr(c.Regs.Regs[8])
}

func (c *Context64) SyscallArgs() SyscallArguments {
    return SyscallArguments{
        {Value: uintptr(c.OrigR0)},
        {Value: uintptr(c.Regs.Regs[1])},
        {Value: uintptr(c.Regs.Regs[2])},
        {Value: uintptr(c.Regs.Regs[3])},
        {Value: uintptr(c.Regs.Regs[4])},
        {Value: uintptr(c.Regs.Regs[5])},
    }
}
```

这里有一个需要特别注意的点：

```text
X0 既是第一个 syscall 参数寄存器
X0 也是 syscall 返回值寄存器
```

因此 gVisor 在进入 syscall 处理路径时，需要先保存原始的 `X0`。

---

### 7.5 返回值与 errno

Linux syscall 底层通常使用：

```text
成功：返回非负结果
失败：返回 -errno
```

例如：

```text
-2   -> -ENOENT
-9   -> -EBADF
-13  -> -EACCES
-22  -> -EINVAL
```

而程序员在 libc API 中常看到：

```c
ret = -1;
errno = EINVAL;
```

这是因为 libc 在中间做了一次转换。

完整关系是：

```text
原始 syscall 返回：-EINVAL
          ↓
libc syscall wrapper
          ↓
API 返回 -1，同时设置 errno=EINVAL
```

因此要区分：

```text
syscall ABI 的错误返回
```

和：

```text
libc API 的错误返回
```

它们不是完全相同的表现形式。

---

### 7.6 数据结构布局

很多 syscall 参数并不是纯整数，而是指针。

例如：

```c
stat(path, struct stat *buf);
sigaction(sig, struct sigaction *act, ...);
sysinfo(struct sysinfo *info);
```

传入内核的通常只是一个用户地址：

```text
0x7fff12345678
```

内核还必须知道这个地址指向的数据怎样解释：

- 字段顺序；
- 字段大小；
- 字段偏移；
- 对齐方式；
- 填充字节；
- 指针宽度；
- 整数宽度；
- 大小端。

例如：

```c
struct example {
    uint32_t a;
    uint64_t b;
};
```

内存中可能是：

```text
offset 0:  a        4 字节
offset 4:  padding  4 字节
offset 8:  b        8 字节
```

总大小可能是 16 字节，而不是 12 字节。

因此 ABI 不仅规定寄存器，还必须规定数据结构的二进制布局。

---

## 8. 为什么需要 syscall ABI

### 8.1 用户程序不能直接调用内核函数

用户程序不能这样做：

```text
call linux_kernel.write
```

原因包括：

- 内核代码不属于普通用户进程地址空间；
- 用户程序没有内核权限；
- 内核不能信任用户地址；
- 内核必须检查权限；
- 内核必须校验文件描述符；
- 内核必须处理调度、信号和中断；
- CPU 必须通过受控入口切换执行环境。

因此需要：

```text
准备 syscall number 和参数
            ↓
执行 syscall/svc
            ↓
进入受控处理入口
            ↓
内核检查参数
            ↓
执行操作
            ↓
返回结果
```

---

### 8.2 保证二进制兼容

假设一个程序在很多年前已经编译完成：

```text
app.bin
```

后来 Linux 内核内部可能发生巨大变化：

- VFS 重构；
- 调度器重构；
- 网络栈重构；
- 内存管理重构；
- 文件系统实现变化；
- 内核内部函数名称变化。

只要外部 ABI 保持兼容，这个旧程序仍然可以运行。

应用不关心内核内部函数现在叫什么，它只关心：

```text
syscall number 是否相同
参数格式是否相同
结构体布局是否相同
返回值语义是否相同
错误码是否相同
```

所以 ABI 是操作系统向用户态提供的一种稳定契约。

---

### 8.3 让不同语言共享同一个内核

Linux 不需要分别理解：

```text
Go slice
Rust Vec
Java Object
Python list
C++ std::string
```

不同语言最终都会通过：

- libc；
- Go runtime；
- Rust 标准库；
- JVM；
- Python runtime；
- 直接 syscall wrapper；

转换成统一的 Linux syscall ABI。

内核看到的始终是：

```text
syscall number
整数参数
用户地址
长度
flag
固定布局的数据结构
```

---

### 8.4 支持不同 CPU 架构

AMD64 和 ARM64 的：

- 寄存器不同；
- syscall number 可能不同；
- 陷入指令不同；
- 返回寄存器不同；
- syscall 重启方式不同。

但是内核或 gVisor 可以在架构层把它们统一为：

```text
sysno
args[0]
args[1]
args[2]
args[3]
args[4]
args[5]
```

然后上层 syscall 实现就不必关心参数原来来自：

```text
RDI
```

还是：

```text
X0
```

---

## 9. syscall ABI 与系统调用语义的区别

ABI 和 syscall 语义是两个不同层次。

### 9.1 ABI 回答

```text
参数怎样传递？
```

例如 `write`：

- syscall number 放在哪里；
- fd 放在哪里；
- buffer 地址放在哪里；
- length 放在哪里；
- 返回值放在哪里。

### 9.2 语义回答

```text
这个 syscall 应该做什么？
```

例如 `write` 的语义包括：

- fd 必须是有效文件描述符；
- buffer 必须指向可读用户内存；
- 最多读取 count 字节；
- 可能只写入部分数据；
- 管道断开可能返回 `EPIPE`；
- 无效地址可能返回 `EFAULT`；
- 无效 fd 可能返回 `EBADF`。

所以：

```text
ABI 正确
≠
syscall 语义一定完整
```

gVisor 可能正确接收了一个 syscall，但某些 flag 或特殊行为尚未实现。

因此 gVisor 会区分：

- Full Support；
- Partial Support；
- Unimplemented。

---

## 10. gVisor 中的 ABI 是什么

gVisor 的重要目标之一是：

> 在用户态实现 Linux 用户空间 ABI。

对于运行在 gVisor 中的普通 Linux 应用：

```text
应用看到的仍然是 Linux ABI
而不是一套新的 gVisor ABI
```

应用仍然调用：

```text
openat
read
write
mmap
clone
futex
prctl
ioctl
socket
epoll_wait
```

应用通常不需要重新编译。

区别是这些 syscall 的处理方发生了变化。

---

### 10.1 普通 Linux

```mermaid
flowchart TD
    A["Linux 应用"]
    B["Linux syscall ABI"]
    C["Linux 内核"]

    A --> B
    B --> C
```

---

### 10.2 gVisor

```mermaid
flowchart TD
    A["Linux 应用"]
    B["Linux syscall ABI"]
    C["gVisor Sentry"]
    D["gVisor VFS / MM / Netstack / Task"]
    E["有限的宿主系统调用"]
    F["Host Linux"]

    A --> B
    B --> C
    C --> D
    D --> E
    E --> F
```

因此 gVisor 的核心不是创建新的应用 ABI，而是：

```text
模拟并兼容 Linux ABI
```

---

## 11. gVisor 中 ABI 的源码分层

gVisor 中的 ABI 不是一个单独的 Go interface 就能完整表示的。

它分布在多个包和层次中。

可以先建立以下总体结构：

```text
pkg/abi
├── ABI 顶层概念
└── pkg/abi/linux
    ├── Linux 常量
    ├── flag
    ├── errno
    ├── signal
    ├── capability
    ├── syscall 参数结构
    └── 用户可见结构体布局

pkg/sentry/arch
├── AMD64 寄存器解析
├── ARM64 寄存器解析
├── syscall number 获取
├── syscall 参数获取
├── 返回值写回
└── syscall restart

pkg/sentry/kernel
├── Task
├── doSyscall
├── seccomp
├── ptrace
├── SyscallTable
└── syscall 调度

pkg/sentry/syscalls/linux
├── read
├── write
├── mmap
├── futex
├── prctl
├── clone
└── 其他 Linux syscall 实现
```

---

### 11.1 `pkg/abi`

这个包描述的是：

```text
kernel 与 userspace 之间的接口
```

它提供 ABI 的顶层抽象，例如目标 OS。

概念上类似：

```go
type OS int

const (
    Linux OS = iota
)
```

但真正的 Linux ABI 内容主要在：

```text
pkg/abi/linux
```

---

### 11.2 `pkg/abi/linux`

这一层包含 Linux 用户程序能够看到的二进制定义，例如：

```text
O_CREAT
O_NONBLOCK
MAP_PRIVATE
MAP_ANONYMOUS
CLONE_NEWUSER
PR_SET_NO_NEW_PRIVS
SIGKILL
EFAULT
EINVAL
CAP_SYS_ADMIN
struct stat
struct sigaction
struct sockaddr
struct sysinfo
```

这些值和结构不能随意定义。

假设 Linux 规定：

```text
PR_SET_NO_NEW_PRIVS = 某个固定值
```

而 gVisor 使用了另一个值，那么应用传入的操作就会被错误解释。

同样，如果 `struct stat` 的字段偏移错误：

```text
应用写入的是 inode
gVisor 却把它当成 size
```

那么程序会直接出现数据损坏或兼容性问题。

因此 `pkg/abi/linux` 本质上是 gVisor 的 Linux 二进制兼容基础。

---

### 11.3 `pkg/sentry/arch`

这一层解决的是：

> 如何把不同 CPU 架构的寄存器状态转换成统一的 syscall 表示？

gVisor 把六个 syscall 参数统一表示成：

```go
type SyscallArgument struct {
    Value uintptr
}

type SyscallArguments [6]SyscallArgument
```

架构相关代码负责：

```text
AMD64：
RDI, RSI, RDX, R10, R8, R9
        ↓
args[0] ... args[5]

ARM64：
X0, X1, X2, X3, X4, X5
        ↓
args[0] ... args[5]
```

上层 syscall 实现只需要使用：

```go
args[0].Int()
args[1].Pointer()
args[2].SizeT()
```

而不需要关心寄存器名称。

这是一个非常重要的分层：

```text
CPU 架构差异
      ↓
pkg/sentry/arch
      ↓
统一 syscall 参数
```

---

### 11.4 `kernel.SyscallTable`

`SyscallTable` 表示某个：

```text
操作系统 + CPU 架构
```

对应的系统调用表。

核心结构大致为：

```go
type SyscallTable struct {
    OS    abi.OS
    Arch  arch.Arch
    Table map[uintptr]Syscall
}
```

本质上就是：

```text
syscall number -> syscall handler
```

例如概念上：

```text
1   -> Write
3   -> Close
9   -> Mmap
157 -> Prctl
```

因为 AMD64 和 ARM64 syscall number 不完全相同，所以需要不同的 syscall table。

gVisor 会根据：

```text
OS + Arch
```

选择正确的表。

---

### 11.5 `pkg/sentry/syscalls/linux`

这一层实现具体的 Linux syscall 语义。

统一的 syscall handler 类型大致为：

```go
type SyscallFn func(
    t *Task,
    sysno uintptr,
    args arch.SyscallArguments,
) (
    uintptr,
    *SyscallControl,
    error,
)
```

参数含义：

| 参数              | 含义                    |
| ----------------- | ----------------------- |
| `t *Task`         | 当前 gVisor 任务        |
| `sysno`           | syscall number          |
| `args`            | 六个统一 syscall 参数   |
| `uintptr` 返回值  | syscall 正常结果        |
| `*SyscallControl` | 控制特殊 syscall 流程   |
| `error`           | 对应 Linux errno 的错误 |

这时 handler 已经不再直接关心：

```text
RDI
R10
X0
X8
```

它只处理统一的 syscall 语义。

---

## 12. gVisor 的完整 syscall 调用链

下面是一个简化但完整的调用链。

```mermaid
flowchart TD
    A["应用调用 write()"]
    B["libc / runtime syscall wrapper"]
    C["按照 Linux ABI<br/>写入 syscall number 和参数寄存器"]
    D["执行 syscall / svc"]
    E["gVisor platform 截获"]
    F["pkg/sentry/arch<br/>提取 sysno 和 args"]
    G["seccomp 检查"]
    H["ptrace / tracing 检查"]
    I["kernel.SyscallTable 查表"]
    J["pkg/sentry/syscalls/linux handler"]
    K["VFS / MM / Netstack / Task"]
    L["返回 rval 或 error"]
    M["写回返回寄存器或 -errno"]
    N["应用继续运行"]

    A --> B
    B --> C
    C --> D
    D --> E
    E --> F
    F --> G
    G --> H
    H --> I
    I --> J
    J --> K
    K --> L
    L --> M
    M --> N
```

---

### 12.1 `Task.doSyscall()`

gVisor 进入 syscall 处理后，大致会执行：

```go
sysno := t.Arch().SyscallNo()
args := t.Arch().SyscallArgs()
```

这里完成的是：

```text
架构寄存器
    ↓
syscall number + SyscallArguments
```

然后进行：

- seccomp 检查；
- ptrace 处理；
- tracing；
- syscall table 查找；
- handler 调用。

---

### 12.2 syscall table 查找

核心过程概念上类似：

```go
fn := table.Lookup(sysno)

if fn != nil {
    rval, ctrl, err = fn(t, sysno, args)
} else {
    rval, err = table.Missing(t, sysno, args)
}
```

如果 syscall 未实现，可能返回：

```text
ENOSYS
```

如果实现存在，则执行具体的 Linux syscall 逻辑。

---

### 12.3 返回值写回

handler 执行完成后：

```text
成功 -> 写入正常返回值
失败 -> 写入 -errno
```

概念代码：

```go
if err != nil {
    t.Arch().SetReturn(uintptr(-errno))
} else {
    t.Arch().SetReturn(rval)
}
```

最终：

- AMD64 写入 `RAX`；
- ARM64 写入 `X0`。

应用恢复执行后，再由 libc 或 runtime 把底层结果转换为语言 API 可见的形式。

---

## 13. 使用 `prctl` 串起完整流程

以：

```c
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
```

为例。

Go 中也可能直接调用：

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

---

### 13.1 参数含义

```text
SYS_PRCTL
    └── syscall number

PR_SET_NO_NEW_PRIVS
    └── 参数 1

1
    └── 参数 2

0
    └── 参数 3

0
    └── 参数 4

0
    └── 参数 5

0
    └── 参数 6
```

---

### 13.2 AMD64 寄存器状态

大致为：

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

---

### 13.3 gVisor 架构层解析

gVisor 把寄存器转换成：

```text
sysno   = SYS_PRCTL
args[0] = PR_SET_NO_NEW_PRIVS
args[1] = 1
args[2] = 0
args[3] = 0
args[4] = 0
args[5] = 0
```

---

### 13.4 syscall table 查找

根据：

```text
SYS_PRCTL
```

找到：

```go
Prctl
```

handler。

---

### 13.5 `Prctl` 实现

handler 首先读取：

```go
option := args[0].Int()
```

然后处理：

```go
case linux.PR_SET_NO_NEW_PRIVS:
    if args[1].Int() != 1 ||
       args[2].Int() != 0 ||
       args[3].Int() != 0 ||
       args[4].Int() != 0 {
        return 0, nil, linuxerr.EINVAL
    }

    t.SetNoNewPrivs()
    return 0, nil, nil
```

完整路径为：

```text
RawSyscall6
      ↓
Linux AMD64 syscall ABI
      ↓
syscall 指令
      ↓
gVisor 截获
      ↓
arch.SyscallNo / SyscallArgs
      ↓
SyscallTable 查找
      ↓
Prctl handler
      ↓
修改 Task 的 no_new_privs 状态
      ↓
返回 0
```

---

## 14. gVisor 中的 ABI 不只是 syscall ABI

Linux 用户空间 ABI 的范围比 syscall ABI 更广。

可以把它理解成：

```text
Linux userspace ABI
├── syscall ABI
├── ELF ABI
├── signal ABI
├── ioctl ABI
├── socket ABI
├── netlink ABI
├── vDSO / vsyscall ABI
├── TLS ABI
├── procfs 用户可见格式
└── 各类常量与结构体布局
```

---

### 14.1 ELF ABI

gVisor 需要正确理解：

- ELF header；
- program header；
- interpreter；
- dynamic loader；
- entry point；
- auxiliary vector；
- 初始用户栈。

否则普通 Linux 二进制无法启动。

---

### 14.2 Signal ABI

信号处理涉及：

- signal number；
- `sigaction` 结构；
- signal mask；
- signal frame；
- 用户栈布局；
- `rt_sigreturn`；
- 被中断 syscall 是否重启。

这也是 ABI 的重要组成部分。

---

### 14.3 ioctl ABI

`ioctl` 经常包含：

- ioctl command；
- command 编码；
- 输入输出方向；
- 数据结构大小；
- 用户指针；
- 设备特定结构体。

这也是 gVisor 兼容性中比较复杂的一部分。

---

### 14.4 Socket ABI

网络相关 ABI 包括：

- `sockaddr`；
- `sockaddr_in`；
- `sockaddr_in6`；
- socket option；
- ancillary data；
- control message；
- netlink message。

gVisor 的 netstack 即使内部实现和 Linux 不同，也必须对外表现出兼容的 socket ABI。

---

## 15. ABI 与 systrap、ptrace、KVM 的关系

在学习 gVisor 时，很容易把这些概念混在一起。

### 15.1 systrap、ptrace、KVM 解决什么

它们主要解决：

> 应用执行 syscall 时，怎样把执行控制权交给 Sentry？

也就是：

```text
如何截获 syscall
```

---

### 15.2 syscall ABI 解决什么

syscall ABI 解决：

> 控制权交给 Sentry 后，寄存器中的数字分别代表什么？

也就是：

```text
如何解释 syscall
```

---

### 15.3 两者的关系

```text
systrap / ptrace / KVM
        │
        │ 负责截获和切换控制权
        ▼
pkg/sentry/arch
        │
        │ 按照 syscall ABI 解析寄存器
        ▼
SyscallTable
        │
        ▼
Linux syscall 实现
```

所以：

```text
platform 机制 ≠ ABI
```

但 platform 机制必须能够捕获并保存满足 ABI 解析需求的寄存器状态。

---

## 16. 常见误区

### 误区一：ABI 就是 API

错误。

```text
API 面向源代码
ABI 面向二进制
```

两个程序可以使用相同 API 名称，但 ABI 不兼容。

---

### 误区二：syscall number 在所有架构上都相同

错误。

syscall number 通常与架构相关。

```text
AMD64 write = 1
ARM64 write = 64
```

因此 gVisor 需要架构相关 syscall table。

---

### 误区三：`write()` 一定直接执行 syscall

不一定。

libc 或 runtime 可能：

- 做参数处理；
- 使用缓冲；
- 调用其他函数；
- 选择 vDSO；
- 最后才进入 syscall；
- 某些情况下甚至不立刻调用 syscall。

---

### 误区四：gVisor 创建了自己的应用 syscall ABI

一般不这样理解。

对于普通 Linux 应用：

```text
应用使用的是 Linux ABI
```

gVisor 的 Sentry 负责实现或模拟它。

---

### 误区五：ABI 兼容就等于行为完全兼容

错误。

一个 syscall 可能：

- 编号正确；
- 参数解析正确；
- 返回格式正确；

但某个 flag、边界行为或特殊路径尚未实现。

因此还要区分：

```text
ABI 兼容
语义兼容
完整兼容
```

---

### 误区六：gVisor 的 `pkg/abi/linux` 就是全部 ABI

不是。

Linux ABI 还涉及：

- 架构寄存器；
- syscall table；
- syscall 语义；
- ELF；
- signal；
- VDSO；
- TLS；
- ioctl；
- procfs；
- socket。

`pkg/abi/linux` 是关键基础，但不是全部。

---

## 17. 推荐的 gVisor 源码阅读顺序

如果准备从源码角度继续深入，可以按下面顺序阅读。

---

### 第一阶段：理解统一参数表示

阅读：

```text
pkg/sentry/arch/arch.go
```

重点关注：

- `SyscallArgument`；
- `SyscallArguments`；
- 参数类型转换；
- `Context` 接口；
- 返回值写回接口。

目标：

```text
理解 gVisor 如何在内部统一表示 syscall 参数
```

---

### 第二阶段：理解不同架构的 syscall ABI

阅读：

```text
pkg/sentry/arch/syscalls_amd64.go
pkg/sentry/arch/syscalls_arm64.go
```

重点对比：

| 项目                   | AMD64      | ARM64 |
| ---------------------- | ---------- | ----- |
| syscall number         | `Orig_rax` | `X8`  |
| 参数 1                 | `RDI`      | `X0`  |
| 参数 4                 | `R10`      | `X3`  |
| 返回值                 | `RAX`      | `X0`  |
| restart syscall number | 不同       | 不同  |

目标：

```text
理解架构 ABI 差异如何被消除
```

---

### 第三阶段：理解 syscall 主调用链

阅读：

```text
pkg/sentry/kernel/task_syscall.go
```

重点关注：

- `Task.doSyscall()`；
- `SyscallNo()`；
- `SyscallArgs()`；
- seccomp；
- ptrace；
- `doSyscallInvoke()`；
- 返回值写回；
- syscall restart。

目标：

```text
理解一个 syscall 怎样从寄存器进入 Sentry
```

---

### 第四阶段：理解 syscall table

阅读：

```text
pkg/sentry/kernel/syscalls.go
```

重点关注：

- `Syscall`；
- `SyscallFn`；
- `SyscallTable`；
- `LookupSyscallTable()`；
- `RegisterSyscallTable()`；
- fast lookup；
- support level；
- missing syscall。

目标：

```text
理解 syscall number 怎样映射到 Go handler
```

---

### 第五阶段：阅读一个简单 syscall

建议先读：

```text
pkg/sentry/syscalls/linux/sys_prctl.go
```

从一个分支开始：

```text
PR_SET_NO_NEW_PRIVS
```

重点观察：

- 怎样从 `args[]` 读取参数；
- 怎样校验参数；
- 怎样修改 `Task`；
- 怎样返回 `EINVAL`；
- 怎样返回成功值。

---

### 第六阶段：阅读文件 syscall

继续阅读：

```text
read
write
openat
close
fstat
```

重点追踪：

```text
syscall handler
    ↓
Task.GetFile
    ↓
VFS FileDescription
    ↓
具体文件系统实现
```

---

### 第七阶段：阅读复杂 syscall

最后再进入：

```text
mmap
clone
futex
epoll
ioctl
socket
sendmsg
recvmsg
```

这些 syscall 会把 ABI 与：

- 内存管理；
- 调度；
- 文件系统；
- 网络；
- 并发；
- 信号；

联系起来。

---

## 18. 总结

### 18.1 ABI 的核心定义

> ABI 是两个已经编译成机器代码的组件之间，关于二进制信息如何传递和解释的约定。

---

### 18.2 syscall ABI 的核心定义

> syscall ABI 是用户程序与内核之间关于 syscall number、参数寄存器、返回值、错误码和数据结构布局的二进制契约。

---

### 18.3 为什么需要 ABI

ABI 解决：

- 用户程序与内核如何通信；
- 已编译程序如何长期兼容；
- 不同语言如何共享同一个操作系统；
- 不同 CPU 架构如何实现统一 syscall 语义；
- 内核内部实现如何在变化时保持用户态稳定。

---

### 18.4 gVisor 中 ABI 的关键认识

> gVisor 中的普通 Linux 应用仍然使用 Linux ABI，而不是重新使用一套新的 gVisor 应用 ABI。

gVisor 通过以下分层完成兼容：

```text
pkg/abi/linux
    └── 定义 Linux 常量和结构体布局

pkg/sentry/arch
    └── 解析不同 CPU 架构的 syscall ABI

kernel.SyscallTable
    └── 将 syscall number 映射到 handler

pkg/sentry/syscalls/linux
    └── 实现 Linux syscall 语义
```

---

### 18.5 最完整的一句话

> 应用按照 Linux syscall ABI 把 syscall number 和参数放入寄存器，gVisor 截获执行后由 `pkg/sentry/arch` 解析寄存器，由 `SyscallTable` 找到对应 handler，再由 `pkg/sentry/syscalls/linux` 实现 Linux 语义，最后把正常结果或 `-errno` 按架构 ABI 写回应用寄存器。

---

## 19. 参考源码

以下文件适合作为后续源码阅读入口：

- [`pkg/abi/abi.go`](https://github.com/google/gvisor/blob/master/pkg/abi/abi.go)
- [`pkg/abi/linux`](https://github.com/google/gvisor/tree/master/pkg/abi/linux)
- [`pkg/sentry/arch/arch.go`](https://github.com/google/gvisor/blob/master/pkg/sentry/arch/arch.go)
- [`pkg/sentry/arch/syscalls_amd64.go`](https://github.com/google/gvisor/blob/master/pkg/sentry/arch/syscalls_amd64.go)
- [`pkg/sentry/arch/syscalls_arm64.go`](https://github.com/google/gvisor/blob/master/pkg/sentry/arch/syscalls_arm64.go)
- [`pkg/sentry/kernel/syscalls.go`](https://github.com/google/gvisor/blob/master/pkg/sentry/kernel/syscalls.go)
- [`pkg/sentry/kernel/task_syscall.go`](https://github.com/google/gvisor/blob/master/pkg/sentry/kernel/task_syscall.go)
- [`pkg/sentry/syscalls/linux/linux64.go`](https://github.com/google/gvisor/blob/master/pkg/sentry/syscalls/linux/linux64.go)
- [`pkg/sentry/syscalls/linux/sys_prctl.go`](https://github.com/google/gvisor/blob/master/pkg/sentry/syscalls/linux/sys_prctl.go)
