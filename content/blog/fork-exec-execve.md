---
title: 'Linux 进程如何启动：fork、exec 与 execve'
description: 从 Shell 执行外部命令出发，解释 Linux 如何创建子进程、替换程序镜像，以及这套机制如何用于重定向、服务和容器启动。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: Linux man-pages · fork(2)
    url: https://man7.org/linux/man-pages/man2/fork.2.html
  - label: Linux man-pages · execve(2)
    url: https://man7.org/linux/man-pages/man2/execve.2.html
  - label: Linux man-pages · exec(3)
    url: https://man7.org/linux/man-pages/man3/exec.3.html
  - label: Linux man-pages · posix_spawn(3)
    url: https://man7.org/linux/man-pages/man3/posix_spawn.3.html
  - label: Go · os/exec
    url: https://pkg.go.dev/os/exec
  - label: Python · subprocess
    url: https://docs.python.org/3.14/library/subprocess.html
    revision: '3.14'
  - label: systemd · systemd.service(5)
    url: https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html
  - label: OCI Runtime Specification · Process
    url: https://github.com/opencontainers/runtime-spec/blob/v1.3.0/config.md#process
    revision: v1.3.0
  - label: Kubernetes · Pod termination
    url: https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination
---

## 1. 总体概念

在 Linux / Unix 系统中，`fork` 和 `exec` 是进程启动模型中非常核心的两个概念。

一句话理解：

> `fork` 负责“复制出一个新进程”，`exec` 负责“把当前进程替换成另一个程序”。

更精确地说：

- `fork()`：创建一个新的子进程。
- `exec()`：不是一个单独函数，而是一组函数族，用来替换当前进程的程序镜像。
- `execve()`：exec 函数族中最底层、最核心的系统调用。
- 经典外部程序启动流程通常是：`fork + execve`。

例如你在 shell 中执行：

```bash
ls -l
```

背后大致发生：

```mermaid
sequenceDiagram
  participant Parent as 父进程（shell）
  participant Child as 子进程
  Parent->>Child: fork() 创建子进程
  Note right of Child: 仍在运行 shell 的代码
  Child->>Child: execve() 加载 /bin/ls
  Note right of Child: PID 不变，开始运行 ls
  Child-->>Parent: 退出，父进程通过 waitpid() 取得状态
```

核心区别是：

```text
fork 之后：子进程仍然运行 shell 的代码
execve 之后：子进程不再是 shell，而是变成 ls
```

---

## 2. fork 是什么？

`fork()` 的作用是：

> 从当前进程复制出一个几乎一模一样的新进程。

原来的进程叫：

```text
parent process
```

新创建的进程叫：

```text
child process
```

示例：

```c
pid_t pid = fork();
```

`fork()` 调用后，会出现两个进程同时从 `fork()` 后面继续执行。

它们通过 `fork()` 的返回值区分自己是谁：

```c
pid_t pid = fork();

if (pid < 0) {
    // fork failed
} else if (pid == 0) {
    // child process
} else {
    // parent process
}
```

含义：

```text
pid == 0
    当前代码运行在子进程中

pid > 0
    当前代码运行在父进程中
    pid 的值是子进程的 PID

pid < 0
    fork 失败
```

---

## 3. fork 之后父子进程有什么关系？

`fork()` 之后，子进程会继承父进程的大量状态。

例如：

```text
代码段
堆
栈
打开的文件描述符
环境变量
当前工作目录
用户 ID / 组 ID
资源限制
信号处理配置
```

可以简单理解为：

```text
fork 前：

Process A
  code
  heap
  stack
  fd table
  env
  cwd
  signal handlers
  ...


fork 后：

Process A(parent)        Process B(child)
  code                     code
  heap                     heap
  stack                    stack
  fd table                 fd table
  env                      env
  cwd                      cwd
  ...
```

但是父子进程并不是同一个进程。

子进程有自己的：

```text
PID
进程调度实体
返回值
父子关系
```

---

## 4. fork 是否真的完整复制内存？

逻辑上像复制，实际上 Linux 使用的是 **Copy-On-Write，写时复制**。

也就是说：

> 对采用写时复制的私有映射，父子进程起初可以指向同一物理页。一方写入时，内核按需为写入方复制页面。共享映射仍可用于在进程间共享数据。

示意图：

```text
fork 刚完成：

Parent virtual memory ─┐
                       ├── same physical pages
Child virtual memory  ─┘


child 修改某个变量后：

Parent virtual page ─── old physical page
Child virtual page  ─── copied physical page
```

所以：

```text
fork 大进程不一定立刻很慢
fork 后马上 exec 是非常常见的模式
```

如果子进程很快调用 `execve()`，许多页面在地址空间被替换前都无需复制。`fork()` 仍需复制页表并创建子进程的内核数据结构。

---

## 5. exec 是什么？

`exec` 的作用是：

> 在当前进程中加载并运行另一个程序。

重点：

```text
exec 不创建新进程。
exec 会替换当前进程的程序镜像。
```

例如：

```text
执行 exec 前：

PID 1000
  program: shell
  memory: shell 的代码、堆、栈


执行 execve("/bin/ls") 后：

PID 1000
  program: ls
  memory: ls 的代码、堆、栈
```

注意：

> PID 不变，但是程序内容变了。

所以 exec 更像是：

```text
当前进程“变身”为另一个程序。
```

而不是：

```text
创建一个新进程。
```

---

## 6. execve 是什么？

`execve()` 是 Linux 中真正的底层系统调用之一。

函数原型大致是：

```c
int execve(const char *pathname, char *const argv[], char *const envp[]);
```

三个核心参数：

```text
pathname
    要执行的程序路径

argv
    传给新程序的命令行参数

envp
    传给新程序的环境变量
```

例如执行：

```bash
ls -l /tmp
```

底层可以理解为：

```c
char *argv[] = {"ls", "-l", "/tmp", NULL};
char *envp[] = {"PATH=/usr/bin:/bin", NULL};
execve("/bin/ls", argv, envp);
```

其中：

```text
argv[0] 通常是程序名，例如 "ls"
argv[1] 是第一个参数，例如 "-l"
argv[2] 是第二个参数，例如 "/tmp"
```

环境变量通过 `envp` 传入。

---

## 7. exec 和 execve 的关系

平时你可能会看到很多 exec 相关函数：

```c
execl()
execv()
execle()
execve()
execlp()
execvp()
execvpe()
```

这些都属于 **exec family**。

其中最核心的是：

```text
execve()
```

其他很多都是 libc 封装出来的便利函数。

可以这样理解：

```text
execve
    最接近系统调用的核心接口。
    需要显式指定路径、参数和环境变量。

execl
    参数用列表形式传入。

execv
    参数用数组形式传入。

execle
    可以显式指定环境变量。

execvp
    会根据 PATH 查找程序。

execlp
    列表参数 + PATH 查找。

execvpe
    查找使用调用者环境中的 PATH，envp 提供新程序的环境。
```

例如：

```c
execl("/bin/ls", "ls", "-l", (char *) NULL);
```

大致会转换为：

```c
execve("/bin/ls", (char *[]){ "ls", "-l", NULL }, environ);
```

再比如：

```c
execvp("ls", (char *[]){ "ls", "-l", NULL });
```

`execvp` 会根据 `PATH` 找到 `/bin/ls` 或 `/usr/bin/ls`，然后再调用类似：

```c
execve("/usr/bin/ls", (char *[]){ "ls", "-l", NULL }, environ);
```

---

## 8. fork 和 exec 的核心差别

| 对比项           | fork               | exec / execve        |
| ---------------- | ------------------ | -------------------- |
| 是否创建新进程   | 是                 | 否                   |
| PID 是否变化     | 子进程有新 PID     | PID 不变             |
| 程序代码是否变化 | 不变，还是原程序   | 变成新程序           |
| 内存空间         | 复制父进程地址空间 | 替换为新程序地址空间 |
| 常见用途         | 创建子进程         | 加载另一个程序       |
| 成功后是否返回   | 父子都会返回       | 成功后不返回         |

最重要的一点：

```text
execve 成功后不会返回。
```

示例：

```c
execve("/bin/ls", argv, envp);
printf("hello\n");
```

如果 `execve()` 成功，`printf("hello\n")` 不会执行。

只有 `execve()` 失败时，它才会返回 `-1`。

---

## 9. 为什么通常是 fork + exec，而不是单独 exec？

假设 shell 直接执行：

```text
shell execve("/bin/ls")
```

那么 shell 自己就会变成 `ls`。

`ls` 运行完后，shell 也就不存在了。

所以 shell 不能直接把自己替换掉。

它通常会这样做：

```text
shell fork 出 child
child execve("/bin/ls")
parent shell 等待 child 结束
parent shell 继续接受下一条命令
```

示意图：

```text
Parent shell
    |
    | fork()
    |
    ├── Parent: wait child，然后继续显示 prompt
    |
    └── Child: execve("/bin/ls")
```

这就是为什么你执行完一条命令后，shell 还能继续存在。

---

## 10. fork 后、exec 前可以做准备工作

`fork + exec` 模型非常强大的地方在于：

> fork 出子进程后，子进程可以在 exec 前调整自己的运行环境。

例如执行：

```bash
ls -l > out.txt
```

shell 大致会：

```text
1. fork child
2. child 打开 out.txt
3. child 把 stdout fd 1 重定向到 out.txt
4. child execve("/bin/ls")
5. ls 运行时认为自己在写 stdout，但实际写入 out.txt
```

伪代码：

```c
pid_t pid = fork();

if (pid == 0) {
    int fd = open("out.txt", O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd == -1)
        _exit(1);
    if (fd != STDOUT_FILENO) {
        if (dup2(fd, STDOUT_FILENO) == -1)
            _exit(1);
        close(fd);
    }

    execve("/bin/ls", argv, envp);
    _exit(127);
}
```

管道也是类似。

例如：

```bash
cat a.txt | grep hello
```

shell 会创建两个 child：

```text
child1: execve("/bin/cat")
child2: execve("/bin/grep")
```

中间用 pipe 连接：

```text
cat stdout -> pipe -> grep stdin
```

`fork()` 后，父子进程各有自己的文件描述符表，对应描述符可以指向同一个打开文件描述（open file description），因此共享文件偏移等状态。`execve()` 默认保留打开的文件描述符，标记了 `FD_CLOEXEC` 的描述符会关闭。

---

## 11. 单独 fork 的使用场景

不是所有 `fork()` 后都必须 `exec()`。

有些程序 fork 出子进程后，子进程继续运行同一份程序逻辑。

### 11.1 prefork server

某些服务器会提前 fork 多个 worker：

```text
master process
    |
    ├── worker process
    ├── worker process
    ├── worker process
    └── worker process
```

这些 worker 不一定 exec 新程序，而是继续执行当前程序里的服务逻辑。

典型例子：

```text
nginx master / worker 模型
Apache prefork 模型
传统 Unix daemon
```

### 11.2 daemon 化

传统 daemon 化流程里经常会：

```text
fork
parent exit
child setsid
调整 fd / cwd / umask
继续运行
```

这里 fork 主要是为了让子进程脱离父进程和终端控制。

---

## 12. 单独 exec 的使用场景

单独 exec 也很常见。

例如 shell 中：

```bash
exec nginx
```

这表示：

```text
当前 shell 直接变成 nginx。
```

执行后：

```text
shell 不再存在
nginx 使用原 shell 的 PID
```

这在容器入口脚本里非常常见。

例如 Docker entrypoint：

```sh
#!/bin/sh
set -e

echo "prepare config..."

exec nginx -g "daemon off;"
```

为什么最后要用 `exec nginx`？

因为这样：

```text
nginx 会成为容器的 PID 1。
```

而不是：

```text
PID 1 是 shell
shell 再启动 nginx 子进程
```

这对信号处理非常重要。

例如 Kubernetes 正常终止 Pod 时，容器运行时通常向容器的主进程发送 `SIGTERM`。镜像或运行配置可能指定其他停止信号。

如果 entrypoint 最后没有 `exec`，信号可能先发给 shell，nginx 未必能正确收到。

---

## 13. 程序最终都是通过 execve 启动的吗？

这个问题需要分层回答。

对于普通用户态程序，可以这样理解：

> 一个新的用户态程序镜像，最终通常是通过 `execve()` 或同类的 `execveat()` 进入内核加载的。

例如：

```text
shell 执行 ls
Python subprocess.Popen
Go os/exec
systemd 启动服务
containerd / runc 启动容器内进程
ssh 登录后启动远端命令
cron 定时任务
```

这些最终大多会走到：

```text
fork / clone / vfork / posix_spawn + execve
```

不过要注意几个例外和细节。

---

## 14. 例外和补充

### 14.1 第一个用户态进程不是普通进程 execve 出来的

系统启动时，内核会启动第一个用户态进程，通常是：

```text
/sbin/init
/lib/systemd/systemd
```

它不是某个已有用户进程调用 `execve()` 出来的，而是内核启动用户空间时加载的。

之后，systemd 再通过 fork/execve 启动其他服务。

---

### 14.2 线程不是 execve 出来的

线程通常是通过：

```text
clone()
```

创建的。

线程不是独立加载一个新程序，而是共享同一个进程地址空间。

例如 Go runtime 创建新的系统线程，本质上不会 execve 一个新程序。

---

### 14.3 fork 出来的子进程可以不 exec

例如：

```text
nginx worker
数据库 worker
prefork server
```

它们是新进程，但不是新程序镜像。

---

### 14.4 Linux 还有 execveat

Linux 还有一个相关系统调用：

```c
execveat()
```

它可以基于目录 fd 等方式执行文件。

但从概念上，它和 `execve()` 属于同一类：

```text
加载并替换当前进程的程序镜像。
```

所以可以把它归到 exec 机制中理解。

---

## 15. systemd 启动服务时的流程

例如：

```bash
systemctl start nginx
```

大致是：

```text
systemd 进程
    |
    | fork/clone
    v
child process
    |
    | 设置 uid/gid、环境变量、cgroup、namespace、rlimit、working directory
    |
    | execve("/usr/sbin/nginx", ...)
    v
nginx master process
```

所以 systemd 很像增强版 shell：

```text
创建子进程
设置运行环境
执行目标程序
监管进程状态
收集退出码
处理重启策略
```

---

## 16. container runtime 启动容器进程时也是这样吗？

是的。

Linux 容器中的初始用户程序通常也通过 exec 机制加载。以下以 containerd 和 runc 为例。

例如 Kubernetes 启动一个容器：

```yaml
command: ['/bin/sh']
args: ['-c', 'echo hello && sleep 3600']
```

底层大致链路是：

```text
kubelet
  -> CRI
  -> containerd
  -> shim
  -> runc
  -> clone/fork
  -> 设置 namespace / cgroup / mount / capability / seccomp
  -> execve("/bin/sh", ["sh", "-c", "..."], envp)
```

容器的特殊之处不是“不用 execve”，而是：

```text
execve 前，runtime 先准备好了隔离环境：
- mount namespace
- pid namespace
- network namespace
- uts namespace
- ipc namespace
- cgroup
- rootfs
- capabilities
- seccomp
```

最后在准备好的隔离环境中解析可执行路径并执行：

```text
execve(resolved_path, process.args, env)
```

这可以和 OCI `config.json` 串起来理解：

```text
OCI config.json
    |
    v
runtime 读取配置
    |
    v
准备 namespace / cgroup / rootfs / mounts / capabilities
    |
    v
解析可执行路径并执行 execve
```

---

## 17. execve 之后内核做了什么？

当调用：

```c
execve("/bin/ls", argv, envp)
```

内核大致会：

```text
1. 检查文件是否存在
2. 检查执行权限
3. 判断文件格式
   - ELF binary
   - script with shebang
4. 清空当前进程原来的用户态地址空间
5. 映射新程序的代码段、数据段
6. 准备用户栈
   - argv
   - envp
   - auxiliary vector
7. 处理动态链接器
8. 设置入口地址
9. 切换到用户态开始执行新程序
```

如果是动态链接程序，例如 `/bin/ls`，内核不是直接跳到 `main()`。

大致流程是：

```text
kernel
  -> 加载 ELF
  -> 加载 dynamic linker，例如 /lib64/ld-linux-x86-64.so.2
  -> dynamic linker 加载 libc 等共享库
  -> 调用程序入口
  -> libc 初始化
  -> main(argc, argv, envp)
```

所以从 C 程序员视角看是：

```c
int main(int argc, char *argv[], char *envp[])
```

但底层实际经历了：

```text
ELF loader
dynamic linker
libc 初始化
main()
```

---

## 18. 执行脚本时也是 execve 吗？

是的。

例如：

```bash
./hello.sh
```

脚本内容：

```sh
#!/bin/bash
echo hello
```

shell 可能调用：

```c
execve("./hello.sh", (char *[]){ "./hello.sh", NULL }, envp);
```

内核发现文件开头是：

```text
#!/bin/bash
```

内核在同一次系统调用内按 shebang 加载解释器，并构造解释器的参数。这个例子最终传给 Bash 的参数大致如下：

```text
argv = ["/bin/bash", "./hello.sh"]
```

所以脚本不是由内核直接解释执行的。

而是：

```text
内核识别 shebang
启动解释器
由解释器执行脚本
```

Python 脚本也是类似：

```python
#!/usr/bin/env python3
print("hello")
```

最后会变成启动：

```text
/usr/bin/env python3 script.py
```

或者直接启动：

```text
/usr/bin/python3 script.py
```

---

## 19. Go 里的 os/exec 对应什么？

Go 中：

```go
cmd := exec.Command("ls", "-l")
err := cmd.Run()
```

底层不是 Go 自己实现一个 `ls`。

它会让操作系统创建子进程并执行外部程序。

大致是：

```text
Go process
    |
    | fork/clone
    v
child process
    |
    | execve("/bin/ls", ["ls", "-l"], envp)
    v
ls process
```

如果你配置：

```go
cmd.Stdout = os.Stdout
cmd.Stderr = os.Stderr
cmd.Env = append(os.Environ(), "FOO=bar")
cmd.Dir = "/tmp"
```

这些本质上都是在子进程 `execve()` 前准备：

```text
工作目录
环境变量
stdin/stdout/stderr
文件描述符
```

---

## 20. Python subprocess 也是一样

Python：

```python
import subprocess
subprocess.run(["ls", "-l"])
```

底层也是类似：

```text
Python process
    |
    | fork/posix_spawn
    v
child
    |
    | execve("/bin/ls", ...)
    v
ls
```

现代系统中，很多语言运行时可能使用：

```text
posix_spawn()
```

可以把它理解成：

```text
更高层、更高效的 fork + exec 封装。
```

但最终执行新程序这件事，仍然会落到 exec 语义。

---

## 21. 为什么有时不是 fork，而是 clone / vfork / posix_spawn？

Linux 内核里更底层的进程/线程创建接口是：

```text
clone()
```

`fork()` 在 Linux 上可以看成是特定参数下的 `clone()` 封装。

还有：

```text
vfork()
```

它用于优化：

```text
fork 后马上 exec
```

因为这种场景下没必要复制太多父进程状态。

还有：

```text
posix_spawn()
```

它常用于更安全或更高效地创建子进程并执行程序。

但从概念上可以统一理解为：

```text
创建执行上下文：
    fork / clone / vfork / posix_spawn

替换为新程序：
    execve / execveat
```

---

## 22. 最小 C 示例：fork + execve

```c
#include <errno.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

int main(void) {
    pid_t pid = fork();
    if (pid == -1) {
        perror("fork");
        return 1;
    }

    if (pid == 0) {
        char *argv[] = {"ls", "-l", NULL};
        char *envp[] = {NULL};
        execve("/bin/ls", argv, envp);
        perror("execve");
        _exit(127);
    }

    int status;
    pid_t waited;
    do {
        waited = waitpid(pid, &status, 0);
    } while (waited == -1 && errno == EINTR);
    if (waited == -1) {
        perror("waitpid");
        return 1;
    }

    if (WIFEXITED(status)) {
        int code = WEXITSTATUS(status);
        printf("child exited with status %d\n", code);
        return code;
    }

    fprintf(stderr, "child terminated by signal %d\n", WTERMSIG(status));
    return 1;
}
```

执行流程：

```text
main process
    |
    | fork
    |
    ├── parent: waitpid(child)
    |
    └── child: execve("/bin/ls")
```

如果 `execve()` 成功：

```text
child 进程变成 ls。
```

如果失败：

```text
子进程报告 execve 错误并以状态码 127 退出，父进程读取并返回该退出码。
```

---

## 23. 用 strace 观察真实系统调用

可以用 `strace` 观察真实行为。

观察 shell 执行命令：

```bash
env -u BASH_ENV strace -f -e trace=%process bash -c 'ls -l; :'
```

末尾的 `:` 让 Bash 在 `ls` 完成后还有一条命令要执行，便于观察父 shell 保留时的启动和等待过程。输出可能类似：

```text
clone(...)
execve("/usr/bin/ls", ["ls", "-l"], ...)
wait4(...)
```

也可以观察单个程序启动：

```bash
strace /bin/ls
```

一开始通常会看到：

```text
execve("/bin/ls", ["/bin/ls"], ...)
```

这个 `execve` 是 `strace` 启动目标程序时观察到的核心调用。

---

## 24. 核心心智模型

可以把 Linux 程序启动理解为：

```text
已有进程
   |
   | 创建新执行流
   | fork / clone / vfork / posix_spawn
   v
子进程
   |
   | 准备运行环境
   | fd / env / cwd / uid / gid / cgroup / namespace / mount
   v
子进程环境准备完成
   |
   | execve()
   v
加载目标程序
   |
   v
目标程序开始运行
```

其中：

```text
fork 解决：
    我要不要多一个进程？

execve 解决：
    这个进程要运行哪个程序？
```

---

## 25. 和 Linux / OCI / container runtime 的关系

对于 Linux、OCI、容器运行时学习来说，这条主线非常重要：

```text
runtime / shell / systemd 先创建进程
然后准备隔离和运行环境
最后 execve 用户指定的程序
```

容器 runtime 的核心不是绕过 `execve()`，而是在 `execve()` 之前准备好：

```text
namespace
cgroup
rootfs
mount
capabilities
seccomp
uid/gid
working directory
environment
file descriptors
```

然后执行目标程序：

```text
execve(resolved_path, process.args, env)
```

也就是说：

```text
OCI Runtime Spec 中的 process.args
提供 exec 风格的参数，其中首项用于定位可执行文件，也会作为 argv[0] 传给程序。
```

例如 OCI `config.json` 里：

```json
{
  "process": {
    "args": ["/bin/sh", "-c", "echo hello && sleep 3600"],
    "env": [
      "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
    ],
    "cwd": "/"
  }
}
```

可以理解成 runtime 最后会做类似：

```c
chdir("/");
char *argv[] = {"/bin/sh", "-c", "echo hello && sleep 3600", NULL};
execve("/bin/sh", argv, envp);
```

当然在这之前 runtime 已经完成 namespace、cgroup、mount、rootfs 等准备工作。

---

## 26. 最终总结

### fork

```text
fork:
  创建一个新进程。
  新进程一开始和父进程几乎一样。
  常用于并发、daemon、worker、启动外部程序前的准备。
```

### exec

```text
exec:
  替换当前进程的程序镜像。
  不创建新进程。
  PID 不变。
  成功后不返回。
```

### execve

```text
execve:
  exec 家族中最核心的底层系统调用。
  明确指定：
    - 程序路径 pathname
    - 参数 argv
    - 环境变量 envp
```

### fork + execve

```text
fork + execve:
  Unix/Linux 启动外部程序的经典模型。
```

### 对“程序最终都是通过 execve 启动的吗？”的回答

普通用户态程序的加载运行，绝大多数最终都会走到：

```text
execve()
```

或者同类的：

```text
execveat()
```

但是：

```text
创建进程本身不一定是 fork，也可能是 clone、vfork、posix_spawn。
线程不是 execve 出来的。
内核第一个用户态进程不是普通用户进程调用 execve 启动的。
fork 出来的 worker 也可以不 exec。
```

对 Linux 进程启动模型，最重要的理解就是：

```text
创建执行上下文：fork / clone / vfork / posix_spawn
替换为目标程序：execve / execveat
```

这就是 Linux 用户态程序启动的核心路径。
