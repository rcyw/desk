---
title: 'seccomp 与 gVisor：系统调用过滤与隔离边界'
description: 解释 Linux 系统调用过滤的规则和边界，并区分 gVisor 截获应用系统调用与限制宿主系统调用这两种用途。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux man-pages · seccomp(2)'
    url: https://man7.org/linux/man-pages/man2/seccomp.2.html
  - label: 'Linux Kernel · Seccomp BPF'
    url: https://docs.kernel.org/6.12/userspace-api/seccomp_filter.html
    revision: v6.12
  - label: 'Linux man-pages · PR_SET_NO_NEW_PRIVS(2const)'
    url: https://man7.org/linux/man-pages/man2/PR_SET_NO_NEW_PRIVS.2const.html
  - label: 'gVisor · Platform Guide'
    url: https://gvisor.dev/docs/architecture_guide/platforms/
---

安装过滤器的权限前提见 [Linux no_new_privs](../linux-no-new-privs/)。本文聚焦过滤规则，以及 gVisor 如何用它们隔离应用与宿主内核。

## 1. 什么是 seccomp

`seccomp` 是 **Secure Computing Mode** 的缩写，是 Linux 内核提供的一种**系统调用过滤机制**。

它允许一个进程向 Linux 内核安装一组规则，用来控制：

- 哪些系统调用可以执行；
- 哪些系统调用需要被拒绝；
- 哪些系统调用触发错误；
- 哪些系统调用导致进程被终止；
- 哪些系统调用需要被捕获并交给用户态程序处理。

seccomp 的核心目标是：

> 限制进程能够使用的 Linux 内核接口，从而减少攻击面。

---

## 2. 为什么要从系统调用开始理解 seccomp

Linux 应用程序通常运行在用户态。

用户态程序不能直接：

- 操作磁盘；
- 创建页表；
- 配置网卡；
- 创建进程；
- 操作设备；
- 修改内核数据结构。

它必须通过 **system call，系统调用** 请求 Linux 内核完成这些操作。

例如：

```text
应用程序
  │
  ├─ openat()     打开文件
  ├─ read()       读取数据
  ├─ socket()     创建套接字
  ├─ connect()    建立网络连接
  ├─ clone()      创建进程或线程
  ├─ mount()      挂载文件系统
  └─ reboot()     重启系统
        │
        ▼
    Linux 内核
```

可以把系统调用理解为：

> 用户态程序进入 Linux 内核的正式入口。

Linux 提供了数百种系统调用，但一个具体程序通常只需要其中一小部分。

例如，一个普通 Web 服务可能需要：

```text
read
write
openat
close
mmap
munmap
futex
epoll_wait
socket
accept4
recvfrom
sendto
```

它通常不需要：

```text
mount
reboot
kexec_load
init_module
delete_module
ptrace
bpf
```

于是就产生了一个安全原则：

> 程序不需要的系统调用，就不应该允许它调用。

这正是 seccomp 的核心思路。

---

## 3. seccomp 的基本工作流程

一个进程执行系统调用时，Linux 内核会先检查安装在该进程上的 seccomp 过滤器。

```text
应用程序
    │
    │ syscall: openat(...)
    ▼
Linux syscall 入口
    │
    ▼
seccomp 过滤器
    │
    ├─ 允许 ──────> 正常执行系统调用
    │
    ├─ 返回错误 ──> 应用收到 EPERM 等错误
    │
    ├─ Trap ──────> 向进程发送 SIGSYS
    │
    ├─ 用户通知 ──> 交给用户态监控程序判断
    │
    └─ Kill ──────> 终止线程或整个进程
```

现代 Linux 中常见的 seccomp 形式是：

```text
seccomp-bpf
```

也就是使用 BPF 规则描述系统调用过滤逻辑。

---

## 4. 一个最简单的 seccomp 示例

假设一个计算程序只需要：

- 从标准输入读取数据；
- 执行计算；
- 向标准输出写入结果；
- 退出程序。

它可能只需要：

```text
read
write
exit
exit_group
rt_sigreturn
```

可以安装这样的策略：

```text
read          -> ALLOW
write         -> ALLOW
exit          -> ALLOW
exit_group    -> ALLOW
rt_sigreturn  -> ALLOW
其他 syscall  -> KILL
```

如果程序被攻击者控制，攻击者尝试执行：

```c
socket(AF_INET, SOCK_STREAM, 0);
```

seccomp 会在这个系统调用进入 Linux 内核之前拦截它。

这样，即使攻击者已经控制程序的执行流，也不能任意调用 Linux 内核提供的能力。

因此 seccomp 的价值可以概括为：

> 即使进程内部被攻破，也尽量限制攻击者能够借助宿主内核做什么。

---

## 5. seccomp 的两种主要模式

### 5.1 Strict Mode

早期 seccomp 提供严格模式。

严格模式只允许极少数系统调用，例如：

```text
read
write
_exit
sigreturn
```

其他系统调用通常会导致进程被终止。

这种模式限制非常强，普通程序很难运行，因此实际应用较少。

---

### 5.2 Filter Mode

现代容器和沙箱系统通常使用过滤模式，也就是 `seccomp-bpf`。

它允许编写更灵活的规则：

```text
if syscall == read:
    ALLOW

if syscall == write:
    ALLOW

if syscall == mount:
    return EPERM

if syscall == reboot:
    KILL

default:
    KILL
```

Filter Mode 可以根据：

- 系统调用编号；
- CPU 架构；
- 系统调用参数；
- 参数中的标志位；

决定如何处理某次系统调用。

---

## 6. seccomp 可以检查什么

Linux 提供给 seccomp 过滤器的信息可以抽象为：

```c
struct seccomp_data {
    int nr;
    __u32 arch;
    __u64 instruction_pointer;
    __u64 args[6];
};
```

其中：

- `nr`：系统调用编号；
- `arch`：当前 CPU 架构；
- `instruction_pointer`：发起系统调用时的指令地址；
- `args[6]`：最多六个系统调用参数。

因此 seccomp 可以判断：

1. 调用了哪个系统调用；
2. 当前是哪种 CPU 架构；
3. 系统调用的原始参数值；
4. 某些参数是否包含特定标志位。

例如：

```text
允许 socket(AF_UNIX, ...)
禁止 socket(AF_INET, ...)
```

或者：

```text
允许 clone(...)
但不允许 CLONE_NEWUSER
```

或者：

```text
允许 read(fd, ...)
但 fd 只能是 0、1、2
```

需要注意的是，seccomp 看到的是**原始寄存器参数值**。

---

## 7. 什么是“寄存器参数”

在常见 CPU 架构中，程序执行系统调用时，通常会把：

- 系统调用编号；
- 系统调用参数；

放到约定好的 CPU 寄存器中。

以 x86-64 为例，系统调用参数通常通过以下寄存器传递：

```text
rax = 系统调用编号
rdi = 第 1 个参数
rsi = 第 2 个参数
rdx = 第 3 个参数
r10 = 第 4 个参数
r8  = 第 5 个参数
r9  = 第 6 个参数
```

例如：

```c
openat(dirfd, pathname, flags, mode)
```

进入内核时，参数会被放入对应寄存器。

seccomp 读取到的 `args[0]` 到 `args[5]`，本质上就是这些原始参数值。

因此 seccomp 能够比较整数、标志位、文件描述符编号等标量参数。

---

## 8. seccomp 不能直接检查什么

理解 seccomp 的能力边界非常重要。

### 8.1 不能安全地读取指针指向的内容

例如：

```c
openat(AT_FDCWD, "/etc/passwd", O_RDONLY, 0);
```

第二个参数 `pathname` 在系统调用参数中只是一个指针地址：

```text
args[1] = 0x7ffd12345678
```

seccomp 可以看到这个地址值，却不能直接、安全地解引用并判断它对应的字符串是不是：

```text
/etc/passwd
```

所以 seccomp 不适合直接表达：

```text
允许打开 /tmp/a.txt
禁止打开 /etc/shadow
```

这类策略通常应交给：

- 文件权限；
- mount namespace；
- AppArmor；
- SELinux；
- Landlock；
- gVisor VFS；
- 容器文件系统隔离。

---

### 8.2 seccomp 不是资源限制机制

seccomp 不能表达：

```text
最多使用 2 GB 内存
最多使用 2 个 CPU
磁盘带宽不能超过 100 MB/s
```

这些通常属于 cgroup 的职责。

---

### 8.3 seccomp 不是完整访问控制系统

seccomp 主要回答：

> 是否允许发起某种系统调用。

它通常不能完整回答：

- 能否访问某个具体路径；
- 能否连接某个具体 IP；
- 某个 inode 是否属于某个用户；
- 某个内核对象当前处于什么状态。

因此 seccomp 是安全体系中的一层，但不是完整沙箱。

---

## 9. seccomp 可以采取哪些动作

### 9.1 `SECCOMP_RET_ALLOW`

允许系统调用进入 Linux 内核并正常执行。

```text
read() -> ALLOW -> Linux 执行 read
```

---

### 9.2 `SECCOMP_RET_ERRNO`

阻止系统调用执行，并直接向应用返回错误。

例如：

```text
mount() -> ERRNO(EPERM)
```

应用看到的可能是：

```text
Operation not permitted
```

这种方式通常比直接终止进程兼容性更好。

---

### 9.3 `SECCOMP_RET_KILL_PROCESS`

终止整个进程。

适合处理理论上绝不应该出现的危险系统调用，例如：

```text
kexec_load() -> KILL_PROCESS
```

---

### 9.4 `SECCOMP_RET_KILL_THREAD`

只终止发起系统调用的线程。

在多线程程序中，这可能导致其他线程处于不一致状态，因此使用时需要谨慎。

---

### 9.5 `SECCOMP_RET_TRAP`

阻止系统调用，并向线程发送 `SIGSYS` 信号。

```text
应用执行 syscall
       │
       ▼
seccomp 返回 TRAP
       │
       ▼
Linux 发送 SIGSYS
       │
       ▼
用户态信号处理逻辑接管
```

这个功能在 gVisor 的 `systrap` 平台中非常重要。

---

### 9.6 `SECCOMP_RET_LOG`

记录系统调用行为。

它可以用于：

- 观察应用实际使用的系统调用；
- 生成后续白名单；
- 排查 seccomp 策略；
- 分析兼容性问题。

---

### 9.7 `SECCOMP_RET_USER_NOTIF`

将系统调用暂停，并通知另一个用户态监控程序。

用户态监控程序可以决定：

- 允许；
- 拒绝；
- 返回错误；
- 返回模拟结果；
- 在特定情况下代为处理。

简化流程：

```text
被监控进程
    │ syscall
    ▼
Linux seccomp
    │
    ▼
用户态监控进程
    │
    ├─ 允许
    ├─ 返回 EPERM
    └─ 返回模拟结果
```

---

## 10. seccomp 的本质：缩小内核攻击面

假设 Linux 提供数百个系统调用。

如果一个程序没有 seccomp：

```text
被攻破的进程
     │
     ├─ 可以尝试 bpf
     ├─ 可以尝试 keyctl
     ├─ 可以尝试 perf_event_open
     ├─ 可以尝试 userfaultfd
     ├─ 可以尝试各种 ioctl
     └─ 可以探测大量 Linux 内核接口
```

使用 seccomp 后：

```text
被攻破的进程
     │
     ├─ 必要 syscall -> 允许
     └─ 非必要 syscall -> 拒绝
```

攻击面从：

```text
整个 Linux syscall 接口
```

缩小为：

```text
程序真正需要的一小部分 syscall 接口
```

这体现了几个重要安全原则：

- 最小权限；
- 默认拒绝；
- 白名单；
- 攻击面缩减；
- 纵深防御。

---

## 11. 为什么普通容器需要 seccomp

普通容器和宿主机共享同一个 Linux 内核。

```text
容器应用
    │
    │ syscall
    ▼
宿主 Linux 内核
```

namespace 提供的是资源视图隔离：

```text
PID namespace     看到不同进程
mount namespace   看到不同挂载树
network namespace 使用不同网络栈
user namespace    使用不同 UID 映射
```

但是容器应用执行的系统调用，例如：

```text
openat
socket
ioctl
clone
bpf
```

最终仍会进入宿主 Linux 内核。

因此传统容器的重要安全风险是：

> 容器应用仍然直接暴露在宿主 Linux 系统调用接口之上。

seccomp 可以禁止容器使用不必要的系统调用，从而减少容器逃逸和内核漏洞利用的机会。

---

## 12. gVisor 是什么

gVisor 是一个运行在用户态的应用内核。

普通容器的调用路径是：

```text
┌─────────────────────────┐
│      Container App      │
└────────────┬────────────┘
             │ Linux syscall
             ▼
┌─────────────────────────┐
│     Host Linux Kernel   │
└─────────────────────────┘
```

gVisor 的调用路径则更接近：

```text
┌─────────────────────────┐
│      Container App      │
└────────────┬────────────┘
             │ Linux ABI syscall
             ▼
┌─────────────────────────┐
│      gVisor Sentry      │
│                         │
│ VFS / MM / Netstack     │
│ Process / Signal / IPC  │
└────────────┬────────────┘
             │ 少量 host syscall
             ▼
┌─────────────────────────┐
│     Host Linux Kernel   │
└─────────────────────────┘
```

容器应用的大部分系统调用先由 gVisor Sentry 处理，而不是直接由宿主 Linux 执行。

---

## 13. gVisor 已经有用户态内核，为什么还需要 seccomp

gVisor 仍然依赖宿主 Linux 内核来完成：

- 线程调度；
- 内存映射；
- 信号处理；
- 文件描述符；
- 事件等待；
- KVM 访问；
- 文件代理；
- 进程管理。

因此需要解决两个不同的问题：

1. 如何截获容器应用的系统调用；
2. 如何限制 gVisor 自身组件对宿主 Linux 的访问。

seccomp 正好在这两个方向都发挥作用。

---

## 14. gVisor 中 seccomp 的第一类作用：截获应用系统调用

在 gVisor 的 systrap 平台中，容器应用代码运行在受控地址空间中。

当容器应用执行：

```c
openat(...);
```

gVisor 不希望它直接进入宿主 Linux 内核完成文件操作，而是希望将其交给 Sentry。

systrap 可以利用 seccomp 的 Trap 行为：

```text
1. 容器线程执行 openat()
2. CPU 进入宿主 Linux syscall 入口
3. seccomp 过滤器匹配该 syscall
4. seccomp 返回 SECCOMP_RET_TRAP
5. Linux 向线程发送 SIGSYS
6. gVisor 的 handler 或 trampoline 接管
7. syscall 编号和参数被转交给 Sentry
8. Sentry 执行自己的 openat 实现
9. 结果返回给容器线程
```

整体流程：

```text
Sandboxed Application
        │
        │ openat("/etc/hosts")
        ▼
Host Linux syscall entry
        │
        ▼
seccomp filter
        │
        │ SECCOMP_RET_TRAP
        ▼
SIGSYS
        │
        ▼
gVisor systrap handler
        │
        ▼
Sentry syscall implementation
        │
        ├─ 查询 gVisor VFS
        ├─ 检查 sandbox 权限
        ├─ 处理虚拟文件描述符
        └─ 返回 guest 结果
```

在这里，seccomp 不只是一个安全过滤器，而是：

> gVisor 从应用执行流切换到用户态内核的一种系统调用截获机制。

---

## 15. gVisor 中 seccomp 的第二类作用：限制 Sentry

即使容器应用的系统调用已经由 Sentry 模拟，Sentry 本身仍然是一个宿主 Linux 用户态进程。

假设攻击者利用了 Sentry 中的漏洞：

```text
Container App
     │
     │ 恶意 syscall 参数
     ▼
Sentry 存在漏洞
     │
     ▼
攻击者获得 Sentry 进程内代码执行
```

如果 Sentry 没有限制，攻击者可能继续调用大量宿主 Linux 系统调用。

因此 gVisor 会给 Sentry 安装 seccomp 白名单。

例如：

```text
Sentry
  │
  ├─ mmap             -> 允许
  ├─ futex            -> 允许
  ├─ epoll_wait       -> 允许
  ├─ 必要 signal      -> 允许
  ├─ 某些 read/write  -> 允许
  │
  ├─ mount            -> 拒绝
  ├─ reboot           -> 拒绝
  ├─ kexec_load       -> 拒绝
  └─ 非必要 syscall   -> 拒绝
```

这样，即使攻击者突破了 Sentry，还要继续突破 seccomp 限制，才能扩大对宿主内核的访问。

这构成纵深防御：

```text
恶意容器应用
    │
    ▼
第一道边界：gVisor 实现的 Linux ABI
    │
    ▼
第二道边界：Sentry 的内部校验和实现
    │
    ▼
第三道边界：Sentry 的 seccomp 白名单
    │
    ▼
第四道边界：namespace / capability / cgroup
    │
    ▼
宿主 Linux 内核
```

---

## 16. gVisor 中 seccomp 的第三类作用：限制 Gofer

gVisor 中经常由 Gofer 代理部分宿主文件系统访问。

简化结构：

```text
Container App
     │
     ▼
Sentry VFS
     │
     │ 文件请求
     ▼
Gofer
     │
     ▼
Host Filesystem
```

Gofer 直接与宿主文件系统交互，因此它也是一个安全边界。

gVisor 可以为 Gofer 安装独立的 seccomp 策略，只允许它执行文件代理所需的系统调用，例如：

```text
openat
read
write
fstat
close
mmap
munmap
```

而拒绝：

```text
mount
ptrace
bpf
reboot
kexec_load
init_module
```

这样即使 Gofer 被攻击，也只能使用有限的宿主内核接口。

---

## 17. gVisor 中 seccomp 的两种核心角色

需要明确区分以下两类用途。

### 17.1 角色一：系统调用截获器

用于 systrap：

```text
Guest syscall
    │
    ▼
seccomp TRAP
    │
    ▼
SIGSYS
    │
    ▼
Sentry
```

它解决的问题是：

> 如何把容器应用的系统调用交给 gVisor，而不是直接交给宿主 Linux。

---

### 17.2 角色二：宿主系统调用防火墙

用于限制 Sentry 和 Gofer：

```text
Sentry / Gofer 发起 host syscall
              │
              ▼
        seccomp allowlist
              │
        ┌─────┴─────┐
        │           │
      必要         非必要
        │           │
      ALLOW       DENY/KILL
```

它解决的问题是：

> 即使 gVisor 自身组件被攻破，也不能任意调用宿主 Linux 内核。

---

## 18. 一个完整的 gVisor 文件访问示例

假设容器应用执行：

```c
fd = open("/data/a.txt", O_RDONLY);
read(fd, buf, 4096);
```

### 18.1 libc 发起真实系统调用

现代 libc 通常会把 `open()` 转换为：

```c
openat(AT_FDCWD, "/data/a.txt", O_RDONLY, 0);
```

seccomp 过滤的是实际进入内核的系统调用编号，而不是源代码层看到的函数名。

---

### 18.2 systrap 截获系统调用

```text
openat syscall
    │
    ▼
seccomp RET_TRAP
    │
    ▼
SIGSYS
```

---

### 18.3 Sentry 处理系统调用

Sentry 查询和处理：

- gVisor 任务结构；
- 文件描述符表；
- mount namespace；
- VFS；
- dentry；
- inode；
- 路径解析；
- 文件权限。

这里执行的是 gVisor 自己实现的 Linux 文件系统语义。

---

### 18.4 必要时请求 Gofer

如果文件需要访问宿主文件系统：

```text
Sentry
  │ 文件协议请求
  ▼
Gofer
```

---

### 18.5 Gofer 调用宿主 Linux

Gofer 可能执行：

```text
openat
read
fstat
close
```

---

### 18.6 Gofer 的 seccomp 再次检查

```text
Gofer openat(...)
       │
       ▼
Gofer seccomp filter
       │
       ├─ 符合规则 -> ALLOW
       └─ 不符合   -> DENY/KILL
```

---

### 18.7 结果返回容器应用

```text
Host file
   │
   ▼
Gofer
   │
   ▼
Sentry
   │
   ▼
Container App 获得虚拟 fd
```

---

## 19. 为什么不能只使用 seccomp，而不使用 gVisor

seccomp 可以：

```text
允许 syscall
拒绝 syscall
检查部分标量参数
Trap syscall
通知用户态监控程序
```

但是它不会实现：

- 文件系统；
- 虚拟内存；
- 进程模型；
- 文件描述符表；
- 信号机制；
- TCP/IP 协议栈；
- `/proc`；
- epoll；
- futex；
- namespace 语义。

seccomp 不能直接决定：

```text
openat 应该返回哪个文件描述符
fork 后如何构造任务
socket 如何发送 TCP 数据
mmap 如何维护地址空间
/proc/self/maps 应该显示什么
```

因此：

```text
seccomp = 系统调用过滤与截获机制
gVisor  = 用户态应用内核
```

它们不属于同一个层次。

---

## 20. 为什么不能只依赖 gVisor，而不使用 seccomp

gVisor 自己仍然运行在宿主 Linux 上。

Sentry 和 Gofer 仍依赖宿主内核提供：

- 调度；
- 页表；
- 物理内存；
- 文件描述符；
- 信号；
- KVM；
- IPC；
- 文件系统。

如果攻击者成功控制 Sentry 或 Gofer，seccomp 可以继续限制它们可以使用哪些宿主系统调用。

二者的关系可以总结为：

```text
gVisor：
减少容器应用直接接触宿主内核的机会

seccomp：
减少 gVisor 自身组件可以调用的宿主内核接口
```

---

## 21. seccomp 与其他隔离机制的区别

| 机制               | 主要作用                             |
| ------------------ | ------------------------------------ |
| namespace          | 控制进程能够看到哪些内核资源         |
| cgroup             | 限制 CPU、内存、IO 等资源使用量      |
| capabilities       | 将 root 权限拆分为更细粒度权限       |
| seccomp            | 控制可以调用哪些系统调用以及参数形式 |
| SELinux / AppArmor | 控制进程能访问哪些对象               |
| Landlock           | 限制进程访问文件系统对象             |
| gVisor             | 在用户态实现 Linux ABI               |
| VM / KVM           | 使用独立 guest kernel 建立虚拟化边界 |

例如：

```text
禁止 mount syscall              -> seccomp
即使调用 mount 也没有权限        -> capability
只能看到自己的挂载树             -> mount namespace
限制能够访问哪些路径             -> AppArmor / SELinux
重新实现 openat 和 mount 语义    -> gVisor
限制最多使用 2 GB 内存           -> cgroup
```

这些机制通常是组合使用，而不是互相替代。

---

## 22. seccomp 能做到哪些功能

### 22.1 系统调用白名单

```text
默认拒绝
只允许程序实际需要的 syscall
```

安全性更强，但维护成本较高。

---

### 22.2 系统调用黑名单

```text
默认允许
只禁止少数危险 syscall
```

兼容性更好，但安全边界较弱。

---

### 22.3 禁止创建新的 namespace

可以限制：

```text
clone
clone3
unshare
setns
```

也可以进一步检查部分标志位，例如禁止：

```text
CLONE_NEWUSER
CLONE_NEWNET
CLONE_NEWNS
```

---

### 22.4 禁止加载内核功能

可以限制：

```text
bpf
perf_event_open
kexec_load
init_module
finit_module
delete_module
```

---

### 22.5 限制 socket 类型

可以根据 `socket()` 参数限制：

```text
AF_INET
AF_INET6
AF_UNIX
SOCK_RAW
```

例如：

```text
允许 AF_UNIX
禁止 SOCK_RAW
```

---

### 22.6 限制 clone 标志

例如：

```text
允许普通线程创建
禁止创建新的 user namespace
```

---

### 22.7 限制 ioctl 命令

seccomp 可以检查 `ioctl` 的命令编号。

但是 `ioctl` 非常复杂：

- 不同设备含义不同；
- 文件描述符来源不同；
- 参数可能是指针；
- 参数结构依赖设备驱动。

因此精细限制通常比较困难。

---

### 22.8 记录程序实际使用的系统调用

可以先观察：

```text
程序实际调用了哪些 syscall
```

再根据观测结果生成更严格的 seccomp profile。

---

### 22.9 将系统调用交给用户态处理

可以利用：

```text
SECCOMP_RET_TRAP
SECCOMP_RET_USER_NOTIF
```

构建：

- syscall 拦截器；
- 沙箱；
- 兼容层；
- 用户态模拟器；
- 安全代理。

gVisor systrap 就使用了这一类能力。

---

## 23. seccomp 做不到哪些事情

seccomp 通常不能单独可靠实现：

```text
只允许打开 /data，不允许打开 /etc
只允许连接 10.0.0.1
一个进程最多使用 1 GB 内存
只允许读取某个 inode
只允许访问属于某个用户的文件
完整解析复杂 ioctl 指针结构
阻止所有利用已允许 syscall 的内核漏洞
```

尤其需要注意：

> 被允许的系统调用仍然可能存在内核漏洞。

例如 seccomp 允许了某个 `ioctl`，而该 `ioctl` 对应的设备驱动存在漏洞，攻击者仍可能利用它。

因此 seccomp 的安全性不仅取决于允许了多少 syscall，还取决于：

- 允许了哪些 syscall；
- 参数限制是否合理；
- 进程持有哪些 capability；
- 进程能访问哪些设备；
- 文件描述符来自哪里；
- namespace 如何配置；
- 宿主内核是否存在漏洞。

---

## 24. 为什么 seccomp 通常是单向收紧的

一个重要安全原则是：

```text
进程可以继续增加限制
但不能随意解除已经安装的限制
```

否则攻击者控制进程后，只需要禁用 seccomp 即可。

seccomp 过滤器可以层叠：

```text
过滤器 A
   │
   ▼
过滤器 B
   │
   ▼
最终同时受到 A 和 B 的约束
```

后续规则不能简单地重新开放之前已经禁止的能力。

---

## 25. no_new_privs 与 seccomp 的关系

非特权进程通常在安装 seccomp filter 之前设置：

```c
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
```

它表示：

> 当前线程以及之后派生出来的线程，在执行新程序时不能获得额外权限。

例如不能因为执行：

- setuid 程序；
- setgid 程序；
- 带文件 capabilities 的程序；

而获得比当前更多的权限。

过滤规则会跨 `execve()` 保留。这个前提确保非特权线程可以为后续程序设置更严格的过滤环境，同时维持原有的权限边界。

因此，普通非特权进程要安装 seccomp filter，通常需要先设置：

```text
no_new_privs = 1
```

而且这个设置一旦开启就不能关闭。

---

## 26. seccomp 的性能考虑

每次系统调用都可能经过 seccomp 过滤器：

```text
syscall
  │
  ▼
执行 BPF filter
  │
  ▼
返回处理动作
```

如果过滤规则很多、结构不合理，可能增加系统调用开销。

在 gVisor 中，这一点尤其重要：

1. systrap 使用 seccomp 截获 sandbox syscall；
2. Sentry 自身的 host syscall 也经过 seccomp；
3. Gofer 的 host syscall 也可能经过 seccomp；
4. 系统调用通常是高频路径。

因此 seccomp 规则需要考虑：

- 规则顺序；
- 常见 syscall 是否走快速路径；
- BPF 指令数量；
- 参数判断复杂度；
- 不同运行模式下的动态规则生成。

---

## 27. gVisor 中可能存在多份 seccomp 策略

在 gVisor 场景下，不要简单理解成“只有一份 seccomp profile”。

至少需要区分：

```text
1. OCI 容器配置中的 seccomp 策略
2. systrap 用于截获 guest syscall 的 seccomp filter
3. Sentry 用于限制 host syscall 的 seccomp filter
4. Gofer 用于限制 host syscall 的 seccomp filter
```

| 策略 | 作用对象 | 主要目的 |
| --- | --- | --- |
| OCI seccomp profile | 容器工作负载 | 定义工作负载允许的逻辑 syscall |
| systrap trap filter | sandbox 中执行的应用线程 | 截获 syscall 并交给 Sentry |
| Sentry seccomp filter | Sentry 宿主进程 | 限制 Sentry 的宿主 syscall |
| Gofer seccomp filter | Gofer 宿主进程 | 限制文件代理的宿主 syscall |

阅读源码时应先问：

> 这份 seccomp filter 安装在哪个进程或线程上？

以及：

> 它过滤的是 guest syscall，还是 gVisor 自己发起的 host syscall？

---

## 28. 从 gVisor 源码角度如何学习 seccomp

可以按照以下顺序阅读。

### 28.1 通用 seccomp 规则生成器

重点目录：

```text
pkg/seccomp/
```

可以关注：

```text
SyscallRules
SyscallRule
Action
Allow
Kill
Trap
参数匹配
BPF 生成
规则优化
过滤器安装
```

这一层解决的是：

> 如何把高级规则描述转换成 Linux 内核可执行的 seccomp BPF 程序。

---

### 28.2 Sentry 的 host syscall 规则

重点关注：

```text
runsc/boot/filter/
```

这里通常定义：

- Sentry 可以调用哪些宿主 syscall；
- 不同平台允许哪些额外 syscall；
- 网络模式变化时规则如何变化；
- 文件系统模式变化时规则如何变化；
- KVM 和 systrap 模式的差异。

---

### 28.3 Gofer 的 seccomp 规则

重点目录：

```text
runsc/fsgofer/filter/
```

可以研究：

- Gofer 为什么需要某些文件系统 syscall；
- 哪些系统调用被禁止；
- 是否对参数进行进一步约束；
- 不同文件访问模式如何影响规则。

---

### 28.4 systrap 的 syscall 拦截路径

重点理解：

```text
sandboxed application
    -> syscall
    -> seccomp TRAP
    -> SIGSYS
    -> trampoline / handler
    -> Sentry syscall dispatch
```

建议进一步结合以下概念学习：

- Linux syscall ABI；
- 信号处理；
- `SIGSYS`；
- `ucontext_t`；
- 寄存器保存与恢复；
- trampoline；
- seccomp BPF；
- Sentry syscall table；
- guest 与 host syscall 的区别。

---

## 29. 一个形象类比

可以把 Linux 内核想象成一个拥有几百个服务窗口的大厅。

不同窗口提供不同能力：

```text
文件窗口
网络窗口
进程窗口
设备窗口
调试窗口
内核模块窗口
虚拟化窗口
```

普通进程理论上可以尝试访问很多窗口。

seccomp 相当于给进程发一张通行证：

```text
只允许访问 1、3、8、12 号窗口
其他窗口全部拒绝
```

在 gVisor systrap 中，seccomp 还有另一种作用：

```text
容器应用来到宿主内核窗口时
先触发警报
然后把请求交给 gVisor 自己的模拟窗口处理
```

对 Sentry 和 Gofer 而言：

```text
即使这些模拟窗口的工作人员被攻击者控制
他们能够进入宿主大厅的窗口也非常有限
```

---

## 30. 最终整体理解

seccomp 不是：

```text
完整容器隔离机制
完整文件访问控制系统
完整资源限制机制
完整用户态内核
```

seccomp 是：

```text
Linux 系统调用层面的过滤、拒绝、截获、记录和通知机制
```

它的核心价值是：

```text
减少进程能够接触的 Linux 内核接口
```

在普通容器中：

```text
seccomp
  = 限制容器应用可以直接调用哪些宿主 syscall
```

在 gVisor 中，它至少承担两项关键职责：

```text
1. systrap 使用 seccomp TRAP 截获容器应用 syscall，
   将其交给 Sentry 实现。

2. gVisor 使用 seccomp 白名单限制 Sentry 和 Gofer，
   防止这些组件被攻破后任意调用宿主 Linux 内核。
```

最终调用链可以概括为：

```text
容器应用
   │
   │ guest syscall
   ▼
seccomp TRAP
   │
   ▼
gVisor Sentry
   │
   │ 必要的 host syscall
   ▼
seccomp allowlist
   │
   ▼
宿主 Linux 内核
```

最值得记住的一句话是：

> 第一层 seccomp 将容器应用的系统调用导向 gVisor；第二层 seccomp 限制 gVisor 自身能够如何使用宿主 Linux 内核。

这正是 gVisor 纵深防御体系中的关键组成部分。
