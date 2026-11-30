---
title: 'Linux execve：进程映像、ELF 装载与文件描述符'
description: 跟踪 execve 如何装载 ELF 和脚本，解释 argv、envp、线程、文件描述符与权限在进程映像替换时的变化。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'Linux man-pages · execve(2)'
    url: https://man7.org/linux/man-pages/man2/execve.2.html
  - label: 'Linux man-pages · exec(3)'
    url: https://man7.org/linux/man-pages/man3/exec.3.html
  - label: 'Linux man-pages · elf(5)'
    url: https://man7.org/linux/man-pages/man5/elf.5.html
  - label: 'Linux man-pages · ld.so(8)'
    url: https://man7.org/linux/man-pages/man8/ld.so.8.html
---

如果想先了解 Shell 如何创建子进程并运行程序，可以读 [Linux 进程如何启动](../fork-exec-execve/)。本文专门追踪映像替换，权限继承的细节可接着看 [Linux no_new_privs](../linux-no-new-privs/)。

## 文档目标

本文循序渐进介绍 Linux 中的 `execve`：

- 什么是 `execve`
- 为什么需要 `execve`
- `execve` 到底做了什么
- `execve` 与进程、程序、线程之间的关系
- `execve` 与 `fork`、`clone`、`waitpid` 的关系
- `argv`、`envp`、文件描述符如何传递给新程序
- ELF 程序和脚本是如何被执行的
- 高级语言底层是否都会调用 `execve`
- `execve` 在 Shell、容器、seccomp、gVisor 等场景中的作用

---

## 1. 先用一句话理解 `execve`

`execve` 的核心作用是：

> 使用一个新的程序，替换当前进程正在运行的程序。

需要特别注意：

- `execve` **不会创建一个新进程**
- 调用前后的进程通常拥有相同的 PID
- 原程序的代码、数据、堆、栈等会被新程序替换
- 新程序会从自己的程序入口重新开始运行
- `execve` 成功后，不会返回到原程序

例如，一个 Shell 正在运行：

```text
bash
```

用户输入：

```bash
ls -l
```

Shell 通常会：

1. 创建一个子进程。
2. 在子进程中调用 `execve`。
3. 用 `/usr/bin/ls` 替换子进程当前运行的 Shell 程序。
4. `ls` 执行完后退出。
5. 父 Shell 回收子进程。

概念上类似：

```c
execve("/usr/bin/ls", argv, envp);
```

调用成功后，这个子进程不再运行 Bash 的代码，而是开始运行 `/usr/bin/ls`。

---

## 2. 程序和进程不是同一个概念

理解 `execve` 前，需要先区分“程序”和“进程”。

### 2.1 程序

程序通常是磁盘上的一个文件，例如：

```text
/usr/bin/ls
/usr/bin/curl
/bin/bash
/home/user/server
```

Linux 上的本地可执行程序通常采用 ELF 格式。

程序文件是静态的：

- 存储在磁盘上
- 包含机器指令
- 包含数据段信息
- 包含程序入口地址
- 可能记录动态链接器和共享库信息

### 2.2 进程

进程是程序运行起来之后形成的运行实例。

一个进程通常包含：

```text
进程
├── PID、TID、TGID 等标识符
├── 虚拟地址空间
│   ├── 代码段
│   ├── 只读数据段
│   ├── 全局变量
│   ├── 堆
│   ├── 栈
│   └── mmap 映射
├── 打开的文件描述符
├── 当前工作目录
├── 根目录
├── 环境变量
├── 用户和权限信息
├── 信号状态
├── namespace
├── 资源限制
└── 一个或多个线程
```

可以把二者理解为：

```text
程序文件                  进程
/usr/bin/ls      --->     正在运行的 ls
静态文件                  动态运行实体
```

`execve` 做的事情，就是让一个已经存在的进程，开始运行另一个程序。

---

## 3. `execve` 的系统调用接口

Linux 中 `execve` 的接口可以写成：

```c
int execve(
    const char *pathname,
    char *const argv[],
    char *const envp[]
);
```

三个参数分别是：

| 参数       | 含义                   |
| ---------- | ---------------------- |
| `pathname` | 要执行的程序路径       |
| `argv`     | 传给新程序的命令行参数 |
| `envp`     | 传给新程序的环境变量   |

示例：

```c
char *argv[] = {
    "ls",
    "-l",
    "/tmp",
    NULL,
};

char *envp[] = {
    "PATH=/usr/bin:/bin",
    "LANG=zh_CN.UTF-8",
    NULL,
};

execve("/usr/bin/ls", argv, envp);
```

这大致相当于运行：

```bash
/usr/bin/ls -l /tmp
```

并把指定的环境变量传给新程序。

---

## 4. `execve` 的核心：替换进程映像

内核文档中经常使用：

```text
process image
```

可以翻译为：

```text
进程映像
```

进程映像主要表示一个进程当前运行程序的用户空间内容，例如：

- 程序代码
- 只读数据
- 全局变量
- 堆
- 用户栈
- 共享库映射
- 动态链接器映射
- 其他 `mmap` 区域

调用 `execve` 前：

```text
PID 1234
┌──────────────────────────┐
│ 正在运行 bash            │
├──────────────────────────┤
│ bash 的代码              │
│ bash 的全局变量          │
│ bash 的堆                │
│ bash 的栈                │
│ bash 使用的共享库        │
└──────────────────────────┘
```

调用：

```c
execve("/usr/bin/ls", argv, envp);
```

调用成功后：

```text
PID 1234
┌──────────────────────────┐
│ 正在运行 ls              │
├──────────────────────────┤
│ ls 的代码                │
│ ls 的全局变量            │
│ ls 的堆                  │
│ ls 的新栈                │
│ ls 使用的共享库          │
└──────────────────────────┘
```

PID 仍然是：

```text
1234
```

但进程内部正在执行的程序已经发生变化。

可以用房子来类比：

> PID 像房子的门牌号，`execve` 不改变门牌号，但会把房子里的内容整体换成另一套。

---

## 5. 为什么需要 `execve`

### 5.1 创建进程和运行程序是两件不同的事

Linux 把下面两个动作分开：

```text
创建新的执行实体
运行新的程序
```

创建进程或线程通常使用：

```text
fork
clone
clone3
```

运行新程序通常使用：

```text
execve
execveat
```

经典组合是：

```text
父进程
   │
   │ fork / clone
   ▼
子进程
   │
   │ 准备运行环境
   ▼
execve
   │
   ▼
运行新程序
```

这种拆分给了调用者很大的控制空间。

### 5.2 可以在运行新程序前准备环境

子进程在调用 `execve` 前，可以完成很多操作：

- 设置标准输入、标准输出和标准错误
- 打开或关闭文件描述符
- 修改当前工作目录
- 修改根目录
- 设置 UID、GID
- 设置 capabilities
- 修改资源限制
- 加入或创建 namespace
- 配置挂载点
- 设置环境变量
- 设置 `no_new_privs`
- 安装 seccomp 过滤器
- 最后调用 `execve`

因此，`fork/clone + execve` 非常适合 Shell、容器运行时和进程管理器。

---

## 6. Shell 重定向为什么依赖 `execve`

例如：

```bash
ls > output.txt
```

Shell 可能执行：

```text
1. fork 创建子进程
2. 子进程打开 output.txt
3. 子进程把 stdout 指向 output.txt
4. 子进程调用 execve("/usr/bin/ls")
5. ls 向 stdout 输出
6. stdout 已经连接到 output.txt
```

简化代码：

```c
pid_t pid = fork();

if (pid == 0) {
    int fd = open(
        "output.txt",
        O_WRONLY | O_CREAT | O_TRUNC,
        0644
    );

    dup2(fd, STDOUT_FILENO);
    close(fd);

    char *argv[] = {"ls", NULL};
    execve("/usr/bin/ls", argv, environ);

    _exit(127);
}
```

这里：

- `open` 负责打开文件
- `dup2` 负责重定向标准输出
- `execve` 负责加载并执行 `ls`

`execve` 本身并不负责输出重定向。

---

## 7. 为什么 `execve` 成功后不会返回

普通系统调用，例如：

```c
read(...);
write(...);
open(...);
```

执行完成后，通常会返回调用者。

但 `execve` 不一样。

示例：

```c
printf("before\n");

execve("/usr/bin/ls", argv, envp);

printf("after\n");
```

如果 `execve` 成功：

```text
before
```

会被打印。

但：

```text
after
```

不会被打印。

原因是：

- 原程序的代码段已经被替换
- 原程序调用 `execve` 后面的指令已经不再属于当前进程
- CPU 会从新程序的入口开始执行

概念上：

```text
原程序
   │
   ├── printf("before")
   ├── execve(...)
   └── printf("after")   原程序成功替换后，这段代码不再存在
```

成功后的执行链路变成：

```text
新程序入口
   │
   ├── ELF 入口
   ├── 动态链接器
   ├── C Runtime 初始化
   └── main(argc, argv)
```

因此：

```text
execve 成功：不会返回
execve 失败：返回 -1，并设置 errno
```

---

## 8. `execve` 会替换哪些内容

调用成功后，原程序的大部分用户空间状态会被替换。

通常包括：

```text
原代码段                 被替换
原只读数据段             被替换
原全局变量               被替换
原堆                     被替换
原用户栈                 被替换
原共享库映射             被替换
原动态链接器映射         被替换
原 mmap 映射             通常被移除
原信号处理函数           通常重置
其他线程                 被终止
```

例如原程序中有：

```c
int value = 100;
```

调用 `execve` 成功后，新程序不能继续访问这个变量，因为原程序的地址空间已经被替换。

---

## 9. `execve` 会保留哪些内容

`execve` 不会把整个内核进程对象完全销毁后重建，因此一些“进程级属性”会继续存在。

通常保留的内容包括：

- PID
- 父进程关系
- 进程组关系
- 会话关系
- 当前工作目录
- 根目录
- `umask`
- 部分资源限制
- 部分凭证和权限状态
- 未设置 `FD_CLOEXEC` 的文件描述符

可以简单理解为：

```text
进程身份和部分内核资源       继续存在
程序代码和用户地址空间       被新程序替换
```

具体保留规则存在很多细节和例外，需要查阅 `execve(2)` 手册才能得到完整列表。

---

## 10. 文件描述符为什么默认会被保留

假设调用 `execve` 前：

```text
fd 0 -> stdin
fd 1 -> output.txt
fd 2 -> stderr
fd 3 -> socket
```

如果这些文件描述符没有设置 `FD_CLOEXEC`，调用 `execve` 后仍然存在：

```text
新程序
fd 0 -> stdin
fd 1 -> output.txt
fd 2 -> stderr
fd 3 -> socket
```

这正是 Shell 管道和重定向能够工作的基础。

例如：

```bash
cat file.txt | grep hello
```

Shell 会：

1. 创建一个管道。
2. 创建两个子进程。
3. 让 `cat` 的标准输出连接到管道写端。
4. 让 `grep` 的标准输入连接到管道读端。
5. 分别调用 `execve` 执行 `cat` 和 `grep`。

概念图：

```text
cat
stdout
   │
   ▼
pipe write end
   │
   ▼
pipe read end
   │
   ▼
stdin
grep
```

---

## 11. `FD_CLOEXEC`：在 `execve` 时自动关闭文件描述符

有些文件描述符不应该传给新程序。

可以设置：

```text
FD_CLOEXEC
```

含义是：

```text
close on exec
```

即在成功调用 `execve` 时自动关闭。

例如：

```c
fcntl(fd, F_SETFD, FD_CLOEXEC);
```

或者在创建文件描述符时直接指定：

```c
open(path, O_RDONLY | O_CLOEXEC);
```

调用 `execve` 后：

```text
普通文件描述符             保留
带 FD_CLOEXEC 的文件描述符 自动关闭
```

现代程序通常优先使用能够原子设置 close-on-exec 的接口，例如：

```text
O_CLOEXEC
SOCK_CLOEXEC
pipe2(..., O_CLOEXEC)
accept4(..., SOCK_CLOEXEC)
```

这样可以避免在多线程程序中出现文件描述符泄漏竞争。

---

## 12. 多线程进程调用 `execve` 会发生什么

假设一个线程组中有三个线程：

```text
TGID = 1000

线程 A：TID 1000
线程 B：TID 1001
线程 C：TID 1002
```

如果线程 B 调用 `execve`：

```text
调用前
┌─────────────────────────┐
│ 线程 A                  │
│ 线程 B -> execve        │
│ 线程 C                  │
└─────────────────────────┘
```

调用成功后：

```text
调用后
┌─────────────────────────┐
│ 新程序的单个主线程      │
└─────────────────────────┘
```

其他线程不会继续存在。

因此：

> `execve` 替换的是整个线程组共享的程序映像，而不是只替换某个线程的函数调用栈。

新程序从单线程状态开始运行。

Linux 对“非线程组 leader 调用 `execve`”还存在 TID、TGID 调整等细节，但初步理解时先记住：

```text
execve 成功后，原线程组中的其他线程消失。
```

---

## 13. `argv` 是什么

`argv` 是传给新程序的命令行参数数组。

例如命令：

```bash
curl -v https://example.com
```

对应：

```text
argv[0] = "curl"
argv[1] = "-v"
argv[2] = "https://example.com"
argv[3] = NULL
```

新程序中的：

```c
int main(int argc, char *argv[])
```

会看到：

```text
argc = 3

argv[0] = curl
argv[1] = -v
argv[2] = https://example.com
```

调用示例：

```c
char *argv[] = {
    "curl",
    "-v",
    "https://example.com",
    NULL,
};

execve("/usr/bin/curl", argv, envp);
```

### 13.1 `argv[0]` 不一定等于真正的程序路径

通常：

```text
argv[0]
```

被设置为程序名。

但内核并不强制要求它必须等于 `pathname`。

例如：

```c
char *argv[] = {
    "not-curl",
    "https://example.com",
    NULL,
};

execve("/usr/bin/curl", argv, envp);
```

真正执行的仍然是：

```text
/usr/bin/curl
```

但新程序看到的 `argv[0]` 是：

```text
not-curl
```

---

## 14. `envp` 是什么

`envp` 是传给新程序的环境变量数组。

形式类似：

```c
char *envp[] = {
    "PATH=/usr/local/bin:/usr/bin:/bin",
    "HOME=/home/user",
    "LANG=zh_CN.UTF-8",
    NULL,
};
```

新程序可以通过：

```c
getenv("HOME");
```

读取环境变量。

因此，从 `execve` 的角度看，环境变量本质上是调用者传给新程序的一组字符串。

---

## 15. `execve` 如何运行 ELF 程序

假设调用：

```c
execve("/usr/bin/ls", argv, envp);
```

内核大致会执行以下步骤。

### 15.1 查找并检查文件

内核会检查：

- 文件是否存在
- 调用进程是否有执行权限
- 文件是否是可执行类型
- 挂载点是否允许执行
- 文件格式是否受支持
- 参数和环境变量是否过大
- 是否有足够内存建立新映像

常见错误包括：

| errno     | 含义               |
| --------- | ------------------ |
| `ENOENT`  | 文件或解释器不存在 |
| `EACCES`  | 没有执行权限       |
| `ENOEXEC` | 文件格式无法执行   |
| `ENOMEM`  | 内存不足           |
| `E2BIG`   | 参数和环境变量过大 |

### 15.2 识别可执行文件格式

ELF 文件开头通常包含魔数：

```text
7f 45 4c 46
   E  L  F
```

内核会读取 ELF 结构，例如：

- 程序头表
- 需要映射的代码段
- 需要映射的数据段
- 程序入口地址
- 动态链接器路径

### 15.3 构造新的虚拟地址空间

新程序的地址空间可以抽象为：

```text
高地址
┌─────────────────────┐
│ 用户栈              │
│ argv / envp / auxv  │
├─────────────────────┤
│ mmap 区域           │
├─────────────────────┤
│ 共享库              │
├─────────────────────┤
│ 堆                  │
├─────────────────────┤
│ 数据段              │
├─────────────────────┤
│ 代码段              │
└─────────────────────┘
低地址
```

实际地址通常会受 ASLR 影响。

### 15.4 把 `argv`、`envp` 放到新栈

内核会在新程序的初始用户栈中准备：

- `argc`
- `argv` 指针数组
- `envp` 指针数组
- Auxiliary Vector，也就是辅助向量 `auxv`
- 参数字符串
- 环境变量字符串

可以抽象为：

```text
新用户栈
┌────────────────────────┐
│ 参数和环境变量字符串   │
├────────────────────────┤
│ auxiliary vector       │
├────────────────────────┤
│ envp[]                 │
├────────────────────────┤
│ argv[]                 │
├────────────────────────┤
│ argc                   │
└────────────────────────┘
```

### 15.5 跳转到新程序入口

如果是静态链接程序，内核可以直接开始执行程序入口。

如果是动态链接程序，ELF 中通常会指定动态链接器，例如：

```text
/lib64/ld-linux-x86-64.so.2
```

执行链路大致是：

```text
execve
  │
  ▼
Linux 内核识别 ELF
  │
  ▼
映射程序和动态链接器
  │
  ▼
动态链接器
  │
  ├── 加载 libc
  ├── 加载其他共享库
  ├── 完成符号重定位
  └── 运行初始化逻辑
  │
  ▼
程序入口 _start
  │
  ▼
C Runtime 初始化
  │
  ▼
main(argc, argv)
```

所以，动态 ELF 程序不是由内核直接跳转到 `main`。

中间还会经过：

```text
动态链接器
_start
C Runtime
```

---

## 16. 脚本如何通过 `execve` 运行

脚本也可以通过 `execve` 执行。

例如：

```bash
#!/bin/bash

echo hello
```

调用：

```c
execve("./script.sh", argv, envp);
```

内核读取文件开头的：

```text
#!
```

然后识别解释器：

```text
/bin/bash
```

概念上相当于执行：

```bash
/bin/bash ./script.sh
```

### 16.1 `#!/usr/bin/env python3`

例如 Python 脚本：

```python
#!/usr/bin/env python3

print("hello")
```

执行链路可以理解为：

```text
execve("./script.py")
       │
       ▼
内核读取 shebang
       │
       ▼
运行 /usr/bin/env
       │
       ▼
env 根据 PATH 查找 python3
       │
       ▼
启动 Python 解释器
       │
       ▼
Python 读取并执行 script.py
```

内核并不理解 Python、Shell 或 JavaScript 语法。

内核只负责启动对应的解释器程序，真正解析脚本的是解释器。

---

## 17. `fork` 和 `execve` 的区别

### 17.1 `fork`

`fork` 创建一个新进程。

调用前：

```text
bash，PID 100
```

调用后：

```text
父进程：bash，PID 100
子进程：bash，PID 101
```

两个进程最开始运行相同的程序代码。

现代 Linux 通常使用写时复制来避免立即复制全部物理内存。

### 17.2 `execve`

`execve` 不创建新进程，而是替换当前进程运行的程序：

```text
子进程 bash，PID 101
        │
        │ execve("/usr/bin/ls")
        ▼
子进程 ls，PID 101
```

组合起来：

```text
bash PID 100
   │
   │ fork
   ├──────────────────────────┐
   │                          │
bash PID 100              bash PID 101
父进程                    子进程
                              │
                              │ execve("/usr/bin/ls")
                              ▼
                          ls PID 101
```

可以简单记忆：

```text
fork：创建一个新的进程
execve：给当前进程换一个程序
```

---

## 18. 为什么不只提供一个“创建并运行程序”的系统调用

从应用程序视角看，“创建进程并运行程序”似乎可以做成一个接口。

事实上，POSIX 提供了更高层的：

```c
posix_spawn()
```

它在使用方式上更接近：

```text
创建进程 + 执行程序
```

但底层仍然需要完成两类工作：

```text
创建新的执行上下文
加载新的程序映像
```

Linux 将创建和替换分开，使调用者可以在两者之间精细配置运行环境。

这对于 Shell 和容器运行时非常重要。

---

## 19. `execve` 和 C 语言 exec 系列函数

C 语言中经常能看到：

```text
execl
execlp
execle
execv
execvp
execvpe
execve
```

这些函数并不一定对应不同的内核系统调用。

很多只是 libc 对 `execve` 或 `execveat` 的封装。

名称中的字母通常表示：

| 字母 | 含义                     |
| ---- | ------------------------ |
| `l`  | 参数使用 list 形式传入   |
| `v`  | 参数使用 vector 数组传入 |
| `p`  | 根据 `PATH` 搜索程序     |
| `e`  | 显式传入环境变量         |

例如：

```c
execl("/usr/bin/ls", "ls", "-l", NULL);
```

参数使用列表形式。

而：

```c
char *argv[] = {"ls", "-l", NULL};
execv("/usr/bin/ls", argv);
```

参数使用数组形式。

`execvp` 会根据 `PATH` 搜索程序：

```c
char *argv[] = {"ls", "-l", NULL};
execvp("ls", argv);
```

而系统调用 `execve` 本身通常需要明确路径：

```text
/usr/bin/ls
```

不会自动根据 `PATH` 搜索。

---

## 20. `execveat` 是什么

Linux 还提供：

```c
execveat()
```

它可以相对于一个目录文件描述符执行程序。

概念上：

```c
execveat(dirfd, "app", argv, envp, flags);
```

这里的 `app` 可以相对于 `dirfd` 指向的目录查找。

`execveat` 还可以配合：

```text
AT_EMPTY_PATH
```

通过一个已经打开的文件描述符执行程序。

因此更准确地说：

> Unix/Linux 上启动一个外部程序，最终通常会进入 `execve`、`execveat` 或基于它们实现的机制。

---

## 21. 高级语言底层都会调用 `execve` 吗

答案是：

> 不是所有高级语言的所有代码都会使用 `execve`，但高级语言在 Linux 上启动外部程序时，最终通常会使用 exec 类系统调用。

需要按场景区分。

---

## 22. 场景一：高级语言启动外部程序

### 22.1 Go

```go
cmd := exec.Command("ls", "-l", "/tmp")
err := cmd.Run()
```

### 22.2 Python

```python
import subprocess

subprocess.run(["ls", "-l", "/tmp"])
```

### 22.3 Java

```java
new ProcessBuilder("ls", "-l", "/tmp")
    .start();
```

### 22.4 Node.js

```javascript
const { spawn } = require('child_process');

spawn('ls', ['-l', '/tmp']);
```

### 22.5 Rust

```rust
use std::process::Command;

Command::new("ls")
    .arg("-l")
    .arg("/tmp")
    .status();
```

这些高级接口在 Linux 上大致可能经过：

```text
高级语言 API
      │
      ▼
语言运行时或标准库
      │
      ├── fork + execve
      ├── vfork + execve
      ├── clone + execve
      └── posix_spawn
                 │
                 ▼
          execve / execveat
```

具体实现取决于：

- 操作系统
- libc
- 语言运行时版本
- 是否需要设置文件描述符
- 是否需要修改用户身份
- 是否是多线程程序
- 性能和安全策略

---

## 23. 场景二：普通函数调用不会使用 `execve`

例如 Go：

```go
result := add(1, 2)
```

Python：

```python
value = func()
```

普通函数调用只会在当前程序内部：

```text
准备参数
保存返回地址
跳转到函数入口
执行函数
返回调用者
```

它不会替换进程映像，因此不需要 `execve`。

---

## 24. 场景三：创建线程不会使用 `execve`

例如：

```c
pthread_create(...);
```

Go：

```go
go worker()
```

Java：

```java
new Thread(...).start();
```

创建线程是在当前进程地址空间中增加一个执行流。

Linux 底层可能使用：

```text
clone
clone3
```

但不会使用 `execve`。

因为线程通常共享：

- 代码
- 堆
- 全局变量
- 文件描述符
- 地址空间

而调用 `execve` 会替换整个程序映像。

---

## 25. 场景四：解释型语言执行脚本

执行：

```bash
python3 script.py
```

Shell 启动 Python 解释器时，会使用 exec 类调用：

```text
execve("/usr/bin/python3", ...)
```

Python 解释器启动后，再执行：

```text
读取 script.py
解析源代码
生成字节码
通过 Python 虚拟机执行
```

执行脚本本身通常不会再次调用 `execve`。

因此：

```text
启动 Python 解释器          通常使用 execve
Python 执行普通脚本代码     通常不使用 execve
```

---

## 26. 场景五：JVM 执行 Java 类

执行：

```bash
java Main
```

Shell 启动 JVM 时，通常会执行：

```text
execve("/usr/bin/java", ...)
```

JVM 启动后会：

- 加载 `Main.class`
- 验证字节码
- 解释执行
- JIT 编译
- 运行生成的机器码

这些动作都发生在 JVM 进程内部，不会为每个 Java 类调用 `execve`。

---

## 27. 场景六：动态加载共享库

例如：

```c
dlopen("plugin.so", RTLD_NOW);
```

动态加载共享库通常涉及：

```text
open
mmap
mprotect
动态链接
符号重定位
```

而不是 `execve`。

两者区别：

```text
dlopen：向当前程序中加入新的代码和数据
execve：用一个新程序整体替换当前程序
```

---

## 28. 场景七：Shell 内建命令

例如：

```bash
cd /tmp
```

`cd` 必须修改当前 Shell 自己的工作目录。

如果 Shell 创建子进程，并让子进程执行 `cd`：

```text
子进程工作目录改变
父 Shell 工作目录不变
```

这无法达到用户想要的效果。

因此 `cd` 通常是 Shell 内建命令，直接在 Shell 当前进程中执行。

常见 Shell 内建命令包括：

```text
cd
export
alias
unset
jobs
exec
```

而：

```text
ls
curl
grep
cat
```

通常是外部程序，需要 exec 类调用。

可以使用：

```bash
type cd
type ls
```

查看命令类型。

可能得到：

```text
cd is a shell builtin
ls is /usr/bin/ls
```

---

## 29. Go 中运行外部命令的完整链路

示例：

```go
package main

import (
    "log"
    "os"
    "os/exec"
)

func main() {
    cmd := exec.Command("ls", "-l", "/tmp")

    cmd.Stdout = os.Stdout
    cmd.Stderr = os.Stderr

    if err := cmd.Run(); err != nil {
        log.Fatal(err)
    }
}
```

概念上的运行流程：

```text
Go 程序
   │
   │ exec.Command(...)
   ▼
构造命令描述
   │
   │ cmd.Run()
   ▼
准备 argv、env、cwd、fd
   │
   ▼
创建子进程
   │
   ▼
子进程设置 stdin/stdout/stderr
   │
   ▼
execve("/usr/bin/ls", ...)
   │
   ▼
ls 开始执行
   │
   ▼
ls 调用 exit / exit_group
   │
   ▼
Go 父进程 wait
   │
   ▼
cmd.Run() 返回
```

需要注意：

```go
exec.Command(...)
```

本身只是构造 `Cmd`。

真正启动一般发生在：

```go
cmd.Start()
```

或者：

```go
cmd.Run()
```

概念上可以理解为：

```text
Run = Start + Wait
```

---

## 30. Shell 的 `exec` 内建命令

Shell 通常提供：

```bash
exec
```

例如：

```bash
exec /usr/bin/python3 server.py
```

它表示：

> 不创建新的子进程，直接让当前 Shell 进程调用 exec 类系统调用，把自己替换为 Python。

调用前：

```text
bash PID 1000
```

调用后：

```text
python3 PID 1000
```

PID 不变，但 Bash 已经不再存在。

普通执行：

```bash
python3 server.py
```

大致是：

```text
bash PID 1000
   │
   └── python3 PID 1001
```

使用 `exec`：

```bash
exec python3 server.py
```

大致是：

```text
bash PID 1000
   │
   │ execve
   ▼
python3 PID 1000
```

---

## 31. 为什么容器启动脚本经常使用 `exec`

假设容器入口脚本：

```bash
#!/bin/sh

python3 server.py
```

进程树可能是：

```text
容器 PID 1：sh
   │
   └── PID 20：python3
```

当容器停止时，信号通常首先发送给容器 PID 1：

```text
SIGTERM -> sh
```

但真正提供服务的是 Python 子进程。

这会导致：

- 信号转发不正确
- 服务无法优雅退出
- 子进程回收复杂
- 僵尸进程处理困难

更好的写法：

```bash
#!/bin/sh

exec python3 server.py
```

执行后：

```text
容器 PID 1：python3
```

原 Shell 被 Python 替换。

此时：

```text
SIGTERM
   │
   ▼
python3 PID 1
```

服务可以直接接收信号。

因此 Docker entrypoint 脚本常见：

```bash
#!/bin/sh
set -e

do_some_initialization

exec "$@"
```

含义是：

1. Shell 完成初始化。
2. 使用用户命令替换 Shell。
3. 最终应用成为容器主进程。

---

## 32. `execve` 与 PID

假设：

```text
bash PID 100
```

Shell 创建子进程：

```text
父 bash PID 100
子 bash PID 101
```

子进程调用：

```c
execve("/usr/bin/ls", ...);
```

结果：

```text
bash PID 100
ls   PID 101
```

不会产生一个新的 PID 102。

因此：

```text
fork / clone：通常会增加进程或线程数量
execve：通常不会增加 PID 数量
```

---

## 33. `execve` 是否保留父子关系

会。

调用前：

```text
bash PID 100
└── 子进程 PID 101
```

子进程调用 `execve` 后：

```text
bash PID 100
└── ls PID 101
```

父子关系仍然存在。

当 `ls` 退出后，父 Shell 可以通过：

```text
wait
waitpid
waitid
```

读取退出状态并回收子进程。

完整链路：

```text
Shell
  │
  ├── fork / clone
  │     │
  │     └── 子进程
  │            │
  │            └── execve
  │                    │
  │                    └── 新程序运行
  │                            │
  │                            └── exit / exit_group
  │
  └── waitpid / waitid
          │
          └── 读取退出状态并完成回收
```

---

## 34. `execve` 与权限变化

`execve` 不只是加载代码，也可能影响进程权限。

例如，可执行文件可能设置：

```text
setuid
setgid
file capabilities
```

执行这些文件时，有可能改变：

- 有效用户 ID
- 有效组 ID
- permitted capabilities
- effective capabilities

例如：

```text
普通用户
   │
   │ execve("/usr/bin/passwd")
   ▼
passwd 程序
   │
   └── 可能获得完成密码修改所需的受控权限
```

权限提升是否发生，还会受到很多机制约束：

- `no_new_privs`
- `nosuid` 挂载选项
- ptrace 状态
- 文件 capabilities
- Linux Security Module
- namespace 和用户 namespace
- 安全策略

---

## 35. `no_new_privs` 与 `execve`

调用：

```text
prctl(PR_SET_NO_NEW_PRIVS, 1, ...)
```

会设置：

```text
no_new_privs = 1
```

其核心含义是：

> 当前线程及其后续执行链不能因为 `execve` 获得新的权限。

设置后，后续 `execve` 不能仅仅依靠：

- setuid
- setgid
- 文件 capabilities

来获得调用前没有的额外权限。

在 sandbox 和容器中，常见顺序是：

```text
设置 no_new_privs
       │
       ▼
安装 seccomp
       │
       ▼
execve 目标程序
```

---

## 36. `execve` 与 seccomp

seccomp 可以限制进程允许调用的系统调用。

典型 sandbox 启动流程：

```text
sandbox launcher
   │
   ├── 配置 namespace
   ├── 配置 rootfs
   ├── 配置 capabilities
   ├── 设置 no_new_privs
   ├── 安装 seccomp filter
   └── execve 目标程序
             │
             ▼
       目标程序在限制中运行
```

很多情况下，安装的 seccomp 过滤器会在 `execve` 后继续约束新程序。

因此可以先准备安全边界，再执行不可信目标程序。

这也是 gVisor、容器运行时和 sandbox 系统经常关注 `execve` 的原因。

---

## 37. `execve` 失败时原程序是否还存在

一般情况下，`execve` 失败会返回到原程序。

例如：

```c
char *argv[] = {"does-not-exist", NULL};

int ret = execve("/does/not/exist", argv, environ);

if (ret == -1) {
    perror("execve");
}
```

因为文件不存在，调用返回：

```text
-1
```

并设置：

```text
errno = ENOENT
```

原程序可以继续执行错误处理逻辑。

常见写法：

```c
execve(path, argv, envp);

perror("execve");
_exit(127);
```

### 37.1 为什么常用 `_exit` 而不是 `exit`

在 `fork` 后的子进程中，如果 `execve` 失败，通常应使用：

```c
_exit(127);
```

而不是：

```c
exit(127);
```

因为 `exit` 可能：

- 刷新继承自父进程的用户态缓冲区
- 执行 `atexit` 回调
- 重复执行父进程尚未完成的用户态清理逻辑

`_exit` 更直接，适合 fork 后 exec 失败的子进程路径。

---

## 38. 最小 `execve` 示例

```c
#include <stdio.h>
#include <unistd.h>

extern char **environ;

int main(void) {
    printf("before execve: pid=%d\n", getpid());
    fflush(stdout);

    char *argv[] = {
        "echo",
        "hello from execve",
        NULL,
    };

    execve("/usr/bin/echo", argv, environ);

    // 只有 execve 失败才会执行到这里。
    perror("execve");
    return 1;
}
```

编译：

```bash
gcc exec_demo.c -o exec_demo
```

运行：

```bash
./exec_demo
```

输出类似：

```text
before execve: pid=12345
hello from execve
```

可以看到：

- 第一行来自原程序
- 第二行来自 `/usr/bin/echo`
- `execve` 成功后原程序不会继续执行

---

## 39. 验证 `execve` 前后 PID 不变

可以把新程序改成 Shell：

```c
char *argv[] = {
    "sh",
    "-c",
    "echo new-program-pid=$$",
    NULL,
};

execve("/bin/sh", argv, environ);
```

输出可能是：

```text
before execve: pid=12345
new-program-pid=12345
```

这说明：

```text
execve 前后的 PID 相同
```

---

## 40. `fork + execve + waitpid` 完整示例

```c
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

int main(void) {
    pid_t pid = fork();

    if (pid < 0) {
        perror("fork");
        return 1;
    }

    if (pid == 0) {
        // 子进程。
        char *argv[] = {
            "ls",
            "-l",
            "/tmp",
            NULL,
        };

        execve("/usr/bin/ls", argv, environ);

        // 只有 execve 失败才会执行。
        perror("execve");
        _exit(127);
    }

    // 父进程。
    int status;

    if (waitpid(pid, &status, 0) < 0) {
        perror("waitpid");
        return 1;
    }

    if (WIFEXITED(status)) {
        printf(
            "child exited, code=%d\n",
            WEXITSTATUS(status)
        );
    } else if (WIFSIGNALED(status)) {
        printf(
            "child killed by signal=%d\n",
            WTERMSIG(status)
        );
    }

    return 0;
}
```

完整结构：

```text
父进程
   │
   ├── fork
   │       │
   │       └── 子进程
   │              │
   │              └── execve("/usr/bin/ls")
   │                     │
   │                     └── ls 执行并退出
   │
   └── waitpid
          │
          └── 获得退出状态并回收子进程
```

---

## 41. 使用 `strace` 观察 `execve`

直接观察一个程序：

```bash
strace -f -e trace=process ls -l
```

可能看到：

```text
execve("/usr/bin/ls", ["ls", "-l"], ...) = 0
exit_group(0) = ?
```

观察 Shell 创建并执行子程序：

```bash
strace -f \
  -e trace=clone,fork,vfork,execve,wait4 \
  bash -c 'ls -l'
```

可能看到概念上类似：

```text
clone(...) = 12345
[pid 12345] execve("/usr/bin/ls", ["ls", "-l"], ...) = 0
[pid 12344] wait4(12345, ...)
[pid 12345] exit_group(0)
[pid 12344] wait4(...) = 12345
```

链路为：

```text
clone / fork
      │
      ▼
execve
      │
      ▼
exit_group
      │
      ▼
wait4
```

### 41.1 为什么 `strace` 显示 `execve(...) = 0`

从调用程序的语义看，`execve` 成功后不会返回。

`strace` 显示：

```text
execve(...) = 0
```

是跟踪工具对系统调用成功的展示方式。

这不意味着原程序真的拿到了返回值 0，并继续执行后面的代码。

---

## 42. 常见误区

### 42.1 误区：`execve` 会创建一个新进程

错误。

```text
fork / clone：创建新的进程或线程
execve：替换当前进程的程序映像
```

### 42.2 误区：`execve` 后 PID 会改变

通常错误。

```text
调用前 PID 1234
调用后 PID 1234
```

改变的是程序，不是进程身份。

### 42.3 误区：`execve` 成功后返回 0

不准确。

```text
成功：原程序不再继续运行
失败：返回 -1，并设置 errno
```

### 42.4 误区：高级语言运行任何代码都会调用 `execve`

错误。

以下操作通常不会调用 `execve`：

- 普通函数调用
- 创建线程
- Go goroutine
- Python 函数执行
- Java 方法执行
- JIT 编译
- 动态加载共享库
- 调用 RPC

### 42.5 误区：内核直接理解 Python 或 Shell 脚本

错误。

内核通常只识别：

- ELF
- shebang
- 已注册的二进制格式处理器

Python、Shell、Node.js 等脚本由解释器程序负责解析和执行。

### 42.6 误区：`execve` 会保留原程序内存中的变量

错误。

原程序的堆、栈、全局变量等都会被新程序映像替换。

### 42.7 误区：所有文件描述符都会被保留

错误。

带有：

```text
FD_CLOEXEC
```

标志的文件描述符会在成功 exec 时自动关闭。

---

## 43. `execve` 在完整进程生命周期中的位置

Linux 中一个常见的进程生命周期可以表示为：

```text
父进程
   │
   │ fork / clone
   ▼
新子进程
   │
   │ 配置 fd、cwd、权限、namespace、seccomp
   ▼
execve
   │
   │ 替换为目标程序
   ▼
目标程序运行
   │
   │ exit / exit_group
   ▼
僵尸状态
   │
   │ waitpid / waitid
   ▼
进程被回收
```

例如：

```bash
curl https://example.com > result.txt
```

完整链路可以表示为：

```text
bash
  │
  ├── fork / clone
  │       │
  │       ▼
  │    子进程
  │       │
  │       ├── open("result.txt")
  │       ├── dup2(fd, stdout)
  │       └── execve("/usr/bin/curl", ...)
  │                  │
  │                  ▼
  │              curl 运行
  │                  │
  │                  └── exit_group
  │
  └── waitpid
          │
          └── 读取退出状态并回收子进程
```

---

## 44. `execve` 与容器运行时

一个容器运行时启动容器进程时，通常会经历类似流程：

```text
runc / runsc / container runtime
        │
        ├── clone 创建子进程
        ├── 创建或加入 namespace
        ├── 配置 mount namespace
        ├── 准备 rootfs
        ├── pivot_root / chroot
        ├── 配置 UID / GID
        ├── 配置 capabilities
        ├── 配置 rlimit
        ├── 配置环境变量
        ├── 配置文件描述符
        ├── 设置 no_new_privs
        ├── 安装 seccomp
        └── execve 容器入口程序
```

最终，容器配置中的：

```text
process.args
process.env
process.cwd
```

会转化为目标进程所需的：

```text
pathname
argv
envp
当前工作目录
```

`execve` 是从“容器启动器”切换到“容器业务程序”的关键步骤。

---

## 45. `execve` 与 gVisor 学习的关系

在 gVisor 中，需要区分两层视角。

### 45.1 外层宿主 Linux

gVisor 本身的进程，例如：

```text
runsc
sentry
gofer
```

由宿主 Linux 创建和调度。

它们在启动新宿主进程映像时，会使用宿主 Linux 提供的进程和 exec 机制。

### 45.2 gVisor 沙箱内部

沙箱中的应用也会调用：

```text
execve
execveat
```

但这些系统调用会被 gVisor 的 sentry 拦截和实现。

从应用视角看，它调用的是 Linux ABI。

从实现视角看，gVisor 需要模拟 Linux 的 exec 语义，包括：

- 解析可执行文件
- 建立新内存映射
- 准备用户栈
- 构造 `argv`、`envp`、`auxv`
- 处理线程组
- 处理文件描述符
- 处理权限和凭证
- 处理信号状态
- 切换到新程序入口

因此，学习 `execve` 是理解 gVisor 进程模型、内存管理、VFS、ELF 加载和系统调用实现的重要基础。

---

## 46. 一张图理解所有关键概念

```text
磁盘上的程序文件
/usr/bin/ls
      │
      │ execve
      ▼
已有进程的程序映像被替换
      │
      ├── PID 通常不变
      ├── 父子关系不变
      ├── cwd 通常保留
      ├── 普通文件描述符保留
      ├── CLOEXEC 文件描述符关闭
      ├── 原代码、堆、栈消失
      ├── 原其他线程消失
      ├── 新 argv/envp 写入初始栈
      └── 从新程序入口开始执行
```

完整生命周期：

```text
创建执行实体        替换程序映像        进程退出          父进程回收
fork / clone   ->   execve          -> exit_group   -> waitpid
```

---

## 47. 最终总结

### 47.1 `execve` 是什么

```text
execve 使用指定的可执行文件，替换当前进程的程序映像。
```

### 47.2 为什么需要 `execve`

因为 Linux 将：

```text
创建进程
```

和：

```text
运行新程序
```

拆分为两个独立动作。

这样调用者可以在执行新程序前准备：

- 文件描述符
- 环境变量
- 工作目录
- 权限
- namespace
- rootfs
- seccomp
- 资源限制

### 47.3 `execve` 不做什么

```text
execve 不创建新进程。
```

### 47.4 `execve` 通常保留什么

```text
PID
父子关系
进程组和会话
当前工作目录
部分进程属性
未设置 CLOEXEC 的文件描述符
```

### 47.5 `execve` 替换什么

```text
代码
数据
堆
栈
共享库映射
其他用户空间映射
其他线程
原程序的执行状态
```

### 47.6 成功和失败

```text
成功：不返回到原程序
失败：返回 -1，并设置 errno
```

### 47.7 与 `fork` 的关系

```text
fork：创建子进程
execve：让当前进程运行另一个程序
```

### 47.8 与高级语言的关系

```text
高级语言启动外部程序：
通常最终会使用 execve、execveat 或基于它们实现的 posix_spawn。

高级语言执行普通内部代码：
通常不会使用 execve。
```

### 47.9 最精简的记忆方式

```text
fork / clone：创建“进程或线程的执行实体”
execve：替换“当前进程运行的程序”
exit_group：结束进程
waitpid：父进程读取退出状态并回收
```

---

## 48. 推荐的后续学习顺序

完成 `execve` 后，可以继续按照下面的顺序学习：

```text
ELF 文件格式
    │
    ▼
程序头表与 PT_LOAD
    │
    ▼
动态链接器与共享库
    │
    ▼
用户栈、argc、argv、envp、auxv
    │
    ▼
fork / clone 与写时复制
    │
    ▼
文件描述符继承与 CLOEXEC
    │
    ▼
setuid、capabilities、no_new_privs
    │
    ▼
seccomp 与 execve
    │
    ▼
容器运行时启动流程
    │
    ▼
gVisor 中的 ELF 加载与 exec 实现
```
