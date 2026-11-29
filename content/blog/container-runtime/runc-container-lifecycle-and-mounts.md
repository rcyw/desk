---
title: 'runc 如何创建容器：从 config.json 到 rootfs 和挂载选项'
description: 跟踪 runc 从 create 到 start 的过程，理解它如何应用 OCI 配置、准备 rootfs 并设置 Linux 挂载选项。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: 'OCI Runtime Specification · Runtime and Lifecycle'
    url: https://github.com/opencontainers/runtime-spec/blob/v1.3.0/runtime.md
    revision: 'v1.3.0'
  - label: 'OCI Runtime Specification · Configuration'
    url: https://github.com/opencontainers/runtime-spec/blob/v1.3.0/config.md
    revision: 'v1.3.0'
  - label: 'runc · CLI examples'
    url: https://github.com/opencontainers/runc/blob/v1.3.6/README.md
    revision: 'v1.3.6'
  - label: 'runc · libcontainer rootfs implementation'
    url: https://github.com/opencontainers/runc/blob/v1.3.6/libcontainer/rootfs_linux.go
    revision: 'v1.3.6'
  - label: 'util-linux · mount(8)'
    url: https://man7.org/linux/man-pages/man8/mount.8.html
  - label: 'Linux man-pages · proc_pid_mountinfo(5)'
    url: https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html
  - label: 'Linux man-pages · pivot_root(2)'
    url: https://man7.org/linux/man-pages/man2/pivot_root.2.html
---

> 本文沿着 runc 的创建与启动过程，说明它如何读取 `config.json`、设置 namespace 和 cgroup、准备 rootfs 并应用挂载选项。OCI 配置与进程权限的基础见 [OCI Bundle 与 `config.json`：容器配置和 Linux Capabilities](../oci-bundle-and-capabilities/)。

## 1. 整体心智模型

OCI 不是具体软件，而是一组容器标准，主要包括：

- **OCI Image Spec**
- **OCI Runtime Spec**
- **OCI Distribution Spec**

其中，OCI Runtime Spec 关心的是：

> 给定一个 rootfs 和一个 `config.json`，底层 runtime 应该如何创建、启动、停止、删除一个容器。

典型 OCI bundle 结构：

```text
bundle/
├── config.json
└── rootfs/
```

可以把 `config.json` 理解为：

> 底层容器运行时的“运行说明书”。

它描述：

- `process`：容器启动进程、args、env、cwd、user、capabilities
- `root`：容器 rootfs 路径
- `mounts`：`/proc`、`/sys`、`/dev`、volume bind mount 等
- `linux.namespaces`：pid、network、mount、ipc、uts、user、cgroup namespace
- `linux.resources`：CPU、memory、pids、io 等 cgroup 限制
- `linux.seccomp`：syscall 过滤
- `hooks`：生命周期 hook

核心模型：

```text
config.json 不是容器本身
config.json 是如何创建容器进程的说明书

runc / crun / youki 等 runtime
负责把 config.json 翻译成 Linux 内核操作
```

更底层一点：

```text
普通 Linux 进程
  +
namespace 隔离
  +
cgroup 资源限制
  +
rootfs 文件系统视图
  +
mount 视图
  +
capabilities 权限裁剪
  +
seccomp syscall 过滤
  +
LSM 安全策略

= 容器进程
```

所以：

> 容器不是一种特殊进程类型。
>
> 容器就是被 Linux kernel 特性约束和隔离起来的普通进程。

---

## 2. runc create / runc start / runc run 的区别

### 2.1 `runc create`

`runc create` 的含义是：

> 创建容器运行环境，但不真正执行用户指定的业务程序。

它通常会做：

1. 读取 bundle。
2. 解析 `config.json`。
3. 创建或加入 namespace。
4. 准备 mount namespace。
5. 准备 rootfs。
6. 配置部分 cgroup。
7. fork/clone 出一个容器 init 进程。
8. 让这个 init 进程停在同步点上，等待 `start`。

例如：

```bash
sudo runc create demo
```

此时容器可能已经有一个 host PID，例如：

```bash
sudo runc state demo
```

可能看到：

```json
{
  "id": "demo",
  "pid": 12345,
  "status": "created",
  "bundle": "/home/you/oci-demo"
}
```

但是此时 host 上看到的进程可能仍然是：

```text
runc init
```

而不是你的业务程序。

也就是说：

```text
create 阶段：
容器环境已经创建
但 process.args 还没有真正 execve
```

---

### 2.2 `runc start`

`runc start` 的含义是：

> 让已经 create 好的容器 init 进程继续执行，最终 `execve()` 成 `config.json` 中的 `process.args`。

例如 `config.json` 里：

```json
"process": {
  "args": ["sleep", "1000"],
  "cwd": "/",
  "env": [
    "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
  ]
}
```

执行：

```bash
sudo runc start demo
```

之后，原来的：

```text
runc init
```

会通过 `execve()` 变成：

```text
sleep 1000
```

重点：

> `execve()` 不是创建新进程，而是用新程序镜像替换当前进程镜像。

所以 host 上 PID 可能不变，但是进程内容变了。

---

### 2.3 `runc run`

`runc run` 基本可以理解为：

```bash
runc create demo
runc start demo
```

也就是：

```text
run = create + start
```

适合手动测试：

```bash
sudo runc run demo
```

而 `create` / `start` 分离更适合：

- containerd
- CRI-O
- Podman
- 高级 runtime 管理器

因为上层系统可以在 create 和 start 之间插入更多控制逻辑。

---

## 3. OCI bundle 与 config.json

典型 bundle：

```text
bundle/
├── config.json
└── rootfs/
    ├── bin/
    ├── etc/
    ├── lib/
    ├── usr/
    └── ...
```

`config.json` 中的核心字段：

```json
{
  "ociVersion": "1.2.0",
  "process": {
    "terminal": false,
    "args": ["sleep", "1000"],
    "env": [
      "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
    ],
    "cwd": "/",
    "capabilities": {
      "bounding": ["CAP_CHOWN", "CAP_DAC_OVERRIDE"],
      "permitted": ["CAP_CHOWN", "CAP_DAC_OVERRIDE"],
      "effective": ["CAP_CHOWN", "CAP_DAC_OVERRIDE"]
    },
    "noNewPrivileges": true
  },
  "root": {
    "path": "rootfs",
    "readonly": false
  },
  "mounts": [],
  "linux": {
    "namespaces": [],
    "resources": {},
    "seccomp": {}
  }
}
```

可以理解成：

```text
config.json
├── process
│   └── 最终要启动的进程是什么
├── root
│   └── 容器看到的 / 来自哪里
├── mounts
│   └── 容器里要额外挂载什么
└── linux
    ├── namespaces
    ├── resources
    ├── seccomp
    └── cgroupsPath
```

---

## 4. runc 如何读取和解析 config.json

执行：

```bash
sudo runc run -b /path/to/bundle demo
```

runtime 会找到：

```text
/path/to/bundle/config.json
/path/to/bundle/rootfs
```

概念伪代码：

```go
bundle := "/path/to/bundle"

data := readFile(bundle + "/config.json")

spec := json.Unmarshal(data)

validate(spec)

rootfs := resolve(bundle, spec.Root.Path)

process := spec.Process
mounts := spec.Mounts
linuxConfig := spec.Linux
```

解析之后，大致会形成这样的链路：

```text
OCI config.json
  |
  v
specs.Spec
  |
  v
runtime 内部 config
  |
  v
Linux syscalls / procfs / cgroupfs / seccomp / capability API
```

可以理解为：

```text
config.json 是声明式配置
runc/libcontainer 是解释器
Linux kernel 是真正执行者
```

---

## 5. runtime 如何创建或加入 namespace

OCI 中 namespace 配置类似：

```json
"linux": {
  "namespaces": [
    { "type": "pid" },
    { "type": "network" },
    { "type": "mount" },
    { "type": "ipc" },
    { "type": "uts" },
    { "type": "cgroup" }
  ]
}
```

这里有两种情况。

---

### 5.1 创建新的 namespace

如果 namespace 没有 `path`：

```json
{ "type": "network" }
```

表示创建新的 network namespace。

底层对应：

```c
clone(CLONE_NEWNET | CLONE_NEWNS | CLONE_NEWPID | ...)
```

或某些阶段使用：

```c
unshare(CLONE_NEWNS)
```

常见映射：

```text
pid      -> CLONE_NEWPID
network  -> CLONE_NEWNET
mount    -> CLONE_NEWNS
ipc      -> CLONE_NEWIPC
uts      -> CLONE_NEWUTS
user     -> CLONE_NEWUSER
cgroup   -> CLONE_NEWCGROUP
time     -> CLONE_NEWTIME
```

PID namespace 很特殊：

```text
父进程调用 clone(CLONE_NEWPID)
  |
  v
子进程成为新 PID namespace 里的 PID 1
```

所以不是当前进程自己变成 PID 1，而是 clone 出来的子进程成为新 PID namespace 的第一个进程。

---

### 5.2 加入已有 namespace

如果配置中有 `path`：

```json
{
  "type": "network",
  "path": "/proc/12345/ns/net"
}
```

表示加入已有 namespace。

底层对应：

```c
fd = open("/proc/12345/ns/net", O_RDONLY);
setns(fd, CLONE_NEWNET);
```

所以：

```text
创建新 namespace -> clone / unshare
加入旧 namespace -> setns
```

这正好解释 Kubernetes Pod sandbox / pause 容器模型：

```text
pause 容器先创建 netns
  |
  | CNI 在这个 netns 中配置 veth/IP/route
  v
业务容器通过 setns 加入 pause 的 netns
```

runc 本身不负责 CNI。
它只负责根据 config 进入或创建 namespace。

真正的：

- veth
- bridge
- IP
- route
- iptables
- HostPort

通常由 containerd / CRI-O 调 CNI 插件完成。

---

## 6. runtime 如何准备 rootfs

`config.json`：

```json
"root": {
  "path": "rootfs",
  "readonly": false
}
```

runtime 会解析：

```text
bundle/rootfs
```

但是 rootfs 只是一个目录：

```text
rootfs/
├── bin/
├── etc/
├── lib/
└── usr/
```

如果什么都不做，进程仍然看到宿主机 `/`。

所以 runtime 需要：

```text
让容器进程眼里的 / 指向 bundle/rootfs
```

这涉及：

- mount namespace
- bind mount rootfs
- `pivot_root`
- 某些情况下 fallback 到 `chroot`

---

## 7. chroot 与 pivot_root 的区别

### 7.1 chroot 是什么

`chroot` 做的是：

```c
chroot("/path/to/rootfs");
chdir("/");
```

之后进程路径解析从新的 root 开始。

例如：

```bash
/bin/sh
```

会解析成：

```text
/path/to/rootfs/bin/sh
```

但 `chroot` 有几个问题。

#### 问题一：它只改变路径解析的 root

它没有真正改变 mount namespace 的根挂载点。

#### 问题二：旧目录引用需要清理

`chroot` 只改变路径解析的根目录，已打开的文件描述符仍然有效。运行时需要显式控制继承给容器进程的目录引用和文件描述符，并配合挂载命名空间隔离文件系统视图。

#### 问题三：旧 root 没有被真正卸载

容器 runtime 希望容器进程的 mount 视角尽量干净：

```text
/
├── proc
├── sys
├── dev
└── app
```

而不是残留宿主机旧 root。

---

### 7.2 pivot_root 是什么

`pivot_root(new_root, put_old)` 做的是：

```text
把当前 mount namespace 的根挂载点切换到 new_root
同时把旧 root 移动到 put_old
```

典型流程：

```c
mount(rootfs, rootfs, NULL, MS_BIND | MS_REC, NULL);

mkdir(rootfs + "/.pivot_root");

pivot_root(rootfs, rootfs + "/.pivot_root");

chdir("/");

umount2("/.pivot_root", MNT_DETACH);

rmdir("/.pivot_root");
```

切换前：

```text
/
├── host-bin
├── host-etc
└── bundle/rootfs
```

切换后：

```text
/
├── bin
├── etc
├── proc
├── sys
├── dev
└── .pivot_root/   # 临时挂着旧 root
```

然后：

```c
umount2("/.pivot_root", MNT_DETACH);
```

最终：

```text
/
├── bin
├── etc
├── proc
├── sys
└── dev
```

---

### 7.3 为什么容器 runtime 更常用 pivot_root

一句话：

```text
chroot     = 改进程路径解析起点
pivot_root = 改 mount namespace 的根挂载点
```

容器 runtime 更常用 `pivot_root`，因为它可以：

1. 真正切换 mount namespace 的 `/`。
2. 把旧 root 移走并卸载。
3. 降低旧 fd、旧 cwd、旧 mount 带来的逃逸风险。
4. 更符合“容器有独立文件系统视图”的模型。

---

## 8. runtime 如何挂载 /proc、/sys、/dev、volume

OCI `mounts` 示例：

```json
"mounts": [
  {
    "destination": "/proc",
    "type": "proc",
    "source": "proc",
    "options": ["nosuid", "noexec", "nodev"]
  },
  {
    "destination": "/dev",
    "type": "tmpfs",
    "source": "tmpfs",
    "options": ["nosuid", "strictatime", "mode=755", "size=65536k"]
  },
  {
    "destination": "/dev/pts",
    "type": "devpts",
    "source": "devpts",
    "options": ["nosuid", "noexec", "newinstance", "ptmxmode=0666", "mode=0620"]
  },
  {
    "destination": "/sys",
    "type": "sysfs",
    "source": "sysfs",
    "options": ["nosuid", "noexec", "nodev", "ro"]
  },
  {
    "destination": "/data",
    "type": "none",
    "source": "/host/data",
    "options": ["rbind", "rw"]
  }
]
```

可以近似理解为：

```bash
mount -t <type> <source> <destination> -o <options>
```

但注意 runtime 实际上是在容器 rootfs 内挂载：

```text
/rootfs/proc
/rootfs/sys
/rootfs/dev
/rootfs/data
```

---

### 8.1 /proc

```json
{
  "destination": "/proc",
  "type": "proc",
  "source": "proc",
  "options": ["nosuid", "noexec", "nodev"]
}
```

近似：

```bash
mount -t proc proc /rootfs/proc -o nosuid,noexec,nodev
```

作用：

```text
给容器提供 procfs 视图
```

如果容器有自己的 PID namespace：

```bash
cat /proc/1/status
```

看到的是容器 PID 1。

---

### 8.2 /sys

```json
{
  "destination": "/sys",
  "type": "sysfs",
  "source": "sysfs",
  "options": ["nosuid", "noexec", "nodev", "ro"]
}
```

近似：

```bash
mount -t sysfs sysfs /rootfs/sys -o nosuid,noexec,nodev,ro
```

作用：

```text
提供 sysfs 视图，但普通容器中通常只读
```

因为 `/sys` 暴露大量内核对象、设备、驱动信息。
如果给容器过多写权限，可能影响宿主机内核状态。

---

### 8.3 /dev

```json
{
  "destination": "/dev",
  "type": "tmpfs",
  "source": "tmpfs",
  "options": ["nosuid", "strictatime", "mode=755", "size=65536k"]
}
```

近似：

```bash
mount -t tmpfs tmpfs /rootfs/dev -o nosuid,strictatime,mode=755,size=65536k
```

作用：

```text
给容器创建一个干净、临时、受控的 /dev
```

runtime 不希望直接暴露宿主机完整 `/dev`，而是：

```text
先 mount 一个 tmpfs 到 /dev
再创建或 bind mount 必要设备
```

例如：

```text
/dev/null
/dev/zero
/dev/full
/dev/random
/dev/urandom
/dev/tty
/dev/console
/dev/pts
/dev/shm
/dev/mqueue
```

---

### 8.4 /dev/pts

```json
{
  "destination": "/dev/pts",
  "type": "devpts",
  "source": "devpts",
  "options": ["nosuid", "noexec", "newinstance", "ptmxmode=0666", "mode=0620"]
}
```

近似：

```bash
mount -t devpts devpts /rootfs/dev/pts \
  -o nosuid,noexec,newinstance,ptmxmode=0666,mode=0620
```

作用：

```text
给容器准备伪终端文件系统
```

这服务于：

```bash
docker run -it ...
kubectl exec -it ...
```

---

### 8.5 volume / bind mount

```json
{
  "destination": "/data",
  "type": "none",
  "source": "/host/data",
  "options": ["rbind", "rw"]
}
```

近似：

```bash
mount --rbind /host/data /rootfs/data
mount -o remount,rw /rootfs/data
```

作用：

```text
把宿主机 /host/data 递归挂载到容器 /data
```

Kubernetes 的 volumeMount 最终很多都会变成这类 bind mount。

---

## 9. runtime 如何创建 cgroup 并加入进程

namespace 解决：

```text
你能看到什么
```

cgroup 解决：

```text
你能用多少
```

OCI 里：

```json
"linux": {
  "cgroupsPath": "kubepods.slice/podxxx/containerxxx",
  "resources": {
    "memory": {
      "limit": 536870912
    },
    "cpu": {
      "quota": 50000,
      "period": 100000
    },
    "pids": {
      "limit": 128
    }
  }
}
```

---

### 9.1 cgroup v2

假设路径：

```text
/sys/fs/cgroup/myruntime/demo
```

runtime 会：

```bash
mkdir -p /sys/fs/cgroup/myruntime/demo
```

写限制：

```bash
echo 536870912 > /sys/fs/cgroup/myruntime/demo/memory.max
echo "50000 100000" > /sys/fs/cgroup/myruntime/demo/cpu.max
echo 128 > /sys/fs/cgroup/myruntime/demo/pids.max
```

加入进程：

```bash
echo <pid> > /sys/fs/cgroup/myruntime/demo/cgroup.procs
```

重点：

```text
只有进程 PID 被写入 cgroup.procs 后
这些 memory/cpu/pids/io 限制才真正作用到它
```

---

### 9.2 cgroup v1

cgroup v1 是多个 controller 多棵树：

```text
/sys/fs/cgroup/memory/...
/sys/fs/cgroup/cpu/...
/sys/fs/cgroup/pids/...
/sys/fs/cgroup/blkio/...
/sys/fs/cgroup/devices/...
```

runtime 可能要分别：

```bash
mkdir -p /sys/fs/cgroup/memory/demo
mkdir -p /sys/fs/cgroup/cpu/demo
mkdir -p /sys/fs/cgroup/pids/demo

echo 536870912 > /sys/fs/cgroup/memory/demo/memory.limit_in_bytes
echo 50000 > /sys/fs/cgroup/cpu/demo/cpu.cfs_quota_us
echo 100000 > /sys/fs/cgroup/cpu/demo/cpu.cfs_period_us
echo 128 > /sys/fs/cgroup/pids/demo/pids.max

echo <pid> > /sys/fs/cgroup/memory/demo/tasks
echo <pid> > /sys/fs/cgroup/cpu/demo/tasks
echo <pid> > /sys/fs/cgroup/pids/demo/tasks
```

---

### 9.3 systemd cgroup driver

在 Kubernetes 节点上，如果使用 systemd 管理 cgroup，路径可能类似：

```text
/sys/fs/cgroup/kubepods.slice/
└── kubepods-burstable.slice/
    └── kubepods-burstable-pod<podUID>.slice/
        └── cri-containerd-<containerID>.scope/
```

本质仍然是：

```text
创建 cgroup
写资源限制
把容器进程加入 cgroup
```

只是路径和创建方式由 systemd 协调。

---

## 10. runtime 如何设置 capabilities、seccomp、noNewPrivileges

### 10.1 capabilities

OCI 示例：

```json
"process": {
  "capabilities": {
    "bounding": [
      "CAP_CHOWN",
      "CAP_DAC_OVERRIDE",
      "CAP_NET_BIND_SERVICE"
    ],
    "permitted": [
      "CAP_CHOWN",
      "CAP_DAC_OVERRIDE",
      "CAP_NET_BIND_SERVICE"
    ],
    "effective": [
      "CAP_CHOWN",
      "CAP_DAC_OVERRIDE",
      "CAP_NET_BIND_SERVICE"
    ]
  }
}
```

底层类似：

```c
capset(...);
prctl(PR_CAPBSET_DROP, ...);
prctl(PR_CAP_AMBIENT, ...);
```

核心含义：

```text
bounding    -> 整个进程树的 capability 天花板
permitted   -> 当前进程允许启用的能力
effective   -> 当前真正生效的能力
inheritable -> exec 后可能继承的能力
ambient     -> 非特权 exec 场景下可保留的能力
```

几个典型能力：

```text
CAP_NET_ADMIN          -> 管理网络接口、路由、iptables 等
CAP_NET_RAW            -> 创建 raw socket，例如 ping、抓包等
CAP_SYS_ADMIN          -> 权限巨大，很多内核管理操作都依赖它
CAP_SYS_PTRACE         -> ptrace 调试其他进程
CAP_BPF                -> BPF 相关能力
CAP_CHECKPOINT_RESTORE -> checkpoint/restore 相关能力
```

尤其注意：

```text
CAP_SYS_ADMIN 非常大，普通业务容器应该尽量避免授予
```

---

### 10.2 noNewPrivileges

OCI：

```json
"process": {
  "noNewPrivileges": true
}
```

底层：

```c
prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
```

含义：

```text
从现在开始，这个进程以及它的子进程
不能通过 execve 获得比当前更多的权限
```

它会限制：

- setuid 程序提权
- file capability 提权
- 某些 exec 之后的特权提升路径

例如容器里有：

```bash
-rwsr-xr-x root root /usr/bin/helper
```

如果启用 `noNewPrivileges`，执行它时不能获得额外权限。

---

### 10.3 seccomp

seccomp 是 syscall 级别过滤。

OCI 示例：

```json
"linux": {
  "seccomp": {
    "defaultAction": "SCMP_ACT_ERRNO",
    "architectures": ["SCMP_ARCH_X86_64"],
    "syscalls": [
      {
        "names": ["read", "write", "exit", "futex", "execve"],
        "action": "SCMP_ACT_ALLOW"
      }
    ]
  }
}
```

底层大概：

```c
seccomp(SECCOMP_SET_MODE_FILTER, flags, &bpf_program);
```

或通过 libseccomp 构造 BPF filter。

效果：

```text
容器进程调用 syscall
  |
  v
seccomp filter 判断
  |
  |-- allow  -> 进入内核执行
  |-- errno  -> 返回 EPERM/EACCES
  |-- kill   -> 杀死进程
  |-- trap   -> 触发信号
  |-- notify -> 交给 userspace supervisor
```

注意：

```text
seccomp 通常尽量晚设置
```

因为一旦 seccomp 生效，runtime 自己后续需要调用的 syscall 也可能被拦截。

---

## 11. runtime 最后如何通过 execve 启动 process.args

假设：

```json
"process": {
  "args": ["/bin/sh", "-c", "echo hello; sleep 1000"],
  "env": [
    "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
  ],
  "cwd": "/"
}
```

runtime 最后会类似：

```c
chdir("/");

setgroups(...);
setgid(...);
setuid(...);

setrlimit(...);

capset(...);

prctl(PR_SET_NO_NEW_PRIVS, 1);

seccomp(...);

execve(
  "/bin/sh",
  ["/bin/sh", "-c", "echo hello; sleep 1000"],
  envp
);
```

执行前：

```text
PID 12345 -> runc init
```

执行后：

```text
PID 12345 -> /bin/sh -c "echo hello; sleep 1000"
```

同一个 PID，程序镜像被替换。

所以容器 PID 1 本质上就是：

```text
被 namespace/cgroup/rootfs/mount/security 限制后的普通 Linux 进程
```

---

## 12. Kubernetes / containerd / CRI-O 如何生成 OCI config.json

整体链路：

```text
Kubernetes Pod YAML
  |
  v
kubelet
  |
  v
CRI: RunPodSandbox / CreateContainer / StartContainer
  |
  v
containerd 或 CRI-O
  |
  v
生成 rootfs + OCI config.json
  |
  v
containerd-shim-runc-v2 / conmon
  |
  v
runc create/start
  |
  v
Linux container process
```

---

### 12.1 containerd 路径

containerd 不是直接等于 runc。

常见路径：

```text
kubelet
  |
  | CRI gRPC
  v
containerd CRI plugin
  |
  | pull image
  | unpack image layers
  | create snapshot
  | generate OCI spec
  v
containerd-shim-runc-v2
  |
  | fork/exec runc
  v
runc
```

containerd 负责：

```text
镜像拉取
镜像解压
snapshot/overlayfs
生成 OCI spec
管理 shim
日志/stdio
生命周期 API
```

runc 负责：

```text
namespace
cgroup
mount
rootfs
capabilities
seccomp
execve
```

---

### 12.2 CRI-O 路径

CRI-O 更专门服务 Kubernetes：

```text
kubelet
  |
  | CRI
  v
CRI-O
  |
  | 拉镜像
  | 准备 rootfs
  | CNI 配置 pod 网络
  | 生成 OCI config.json
  v
conmon
  |
  v
runc
```

CRI-O 负责：

- 镜像管理
- 容器存储
- CNI 网络
- 生成 OCI spec
- 管理 conmon

runc 负责真正创建容器进程。

---

### 12.3 Kubernetes 字段到 OCI 字段的映射

#### image ENTRYPOINT/CMD / command / args -> process.args

Kubernetes：

```yaml
command: ['nginx']
args: ['-g', 'daemon off;']
```

OCI：

```json
"process": {
  "args": ["nginx", "-g", "daemon off;"]
}
```

---

#### env -> process.env

Kubernetes：

```yaml
env:
  - name: APP_ENV
    value: prod
```

OCI：

```json
"process": {
  "env": [
    "APP_ENV=prod",
    "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
  ]
}
```

---

#### workingDir -> process.cwd

Kubernetes：

```yaml
workingDir: /app
```

OCI：

```json
"process": {
  "cwd": "/app"
}
```

---

#### securityContext.capabilities -> process.capabilities

Kubernetes：

```yaml
securityContext:
  capabilities:
    add: ['NET_ADMIN']
    drop: ['SYS_ADMIN']
```

OCI：

```json
"process": {
  "capabilities": {
    "bounding": ["CAP_NET_ADMIN", "..."],
    "permitted": ["CAP_NET_ADMIN", "..."],
    "effective": ["CAP_NET_ADMIN", "..."]
  }
}
```

---

#### allowPrivilegeEscalation -> noNewPrivileges

Kubernetes：

```yaml
securityContext:
  allowPrivilegeEscalation: false
```

OCI：

```json
"process": {
  "noNewPrivileges": true
}
```

---

#### resources -> linux.resources

Kubernetes：

```yaml
resources:
  limits:
    memory: '512Mi'
    cpu: '500m'
```

OCI：

```json
"linux": {
  "resources": {
    "memory": {
      "limit": 536870912
    },
    "cpu": {
      "quota": 50000,
      "period": 100000
    }
  }
}
```

---

#### volumeMounts -> mounts

Kubernetes：

```yaml
volumeMounts:
  - name: config
    mountPath: /etc/app
    readOnly: true
```

OCI：

```json
"mounts": [
  {
    "destination": "/etc/app",
    "type": "none",
    "source": "/var/lib/kubelet/pods/<uid>/volumes/.../config",
    "options": ["rbind", "ro"]
  }
]
```

---

#### Pod network namespace -> linux.namespaces

Pod sandbox / pause 先创建 netns。

业务容器 OCI spec 可能是：

```json
"linux": {
  "namespaces": [
    {
      "type": "network",
      "path": "/proc/<pause-pid>/ns/net"
    },
    {
      "type": "ipc",
      "path": "/proc/<pause-pid>/ns/ipc"
    },
    {
      "type": "uts",
      "path": "/proc/<pause-pid>/ns/uts"
    },
    {
      "type": "mount"
    },
    {
      "type": "pid"
    }
  ]
}
```

底层就是：

```c
setns(open("/proc/<pause-pid>/ns/net"), CLONE_NEWNET);
```

---

## 13. mounts.options 的本质

`mounts[].options` 可以理解为：

> runtime 最终调用 Linux `mount(2)` 时传入的挂载选项。

一部分会变成内核 mount flag，例如：

```text
nosuid
noexec
nodev
ro
rw
rbind
```

另一部分作为文件系统专属参数传给内核，例如：

```text
tmpfs: mode=755,size=65536k
devpts: newinstance,ptmxmode=0666,mode=0620
```

通用模型：

```text
mount -t <type> <source> <destination> -o <options>
```

例如：

```json
{
  "destination": "/dev",
  "type": "tmpfs",
  "source": "tmpfs",
  "options": ["nosuid", "strictatime", "mode=755", "size=65536k"]
}
```

近似：

```bash
mount -t tmpfs tmpfs /rootfs/dev -o nosuid,strictatime,mode=755,size=65536k
```

---

### 13.1 注意：前面列出的不是所有 options

常见默认容器挂载里经常看到：

```text
nosuid
noexec
nodev
ro
rw
rbind
strictatime
mode=755
size=65536k
newinstance
ptmxmode=0666
mode=0620
```

但这不是全部。

OCI mount options 本质上不是一个小闭集，而是 Linux mount 语义的标准表达。常见类别包括：

```text
mounts[].options
├── 通用 VFS/mount flag
│   ├── ro / rw
│   ├── nosuid / suid
│   ├── noexec / exec
│   ├── nodev / dev
│   ├── noatime / relatime / strictatime / lazytime
│   └── nosymfollow / symfollow
│
├── bind mount 行为
│   ├── bind
│   └── rbind
│
├── mount propagation
│   ├── private / rprivate
│   ├── shared / rshared
│   ├── slave / rslave
│   └── unbindable / runbindable
│
├── recursive mount attributes
│   ├── rro / rrw
│   ├── rnosuid
│   ├── rnoexec
│   ├── rnodev
│   └── ...
│
├── 文件系统专属 options
│   ├── tmpfs: mode=, size=, uid=, gid=
│   ├── devpts: newinstance, ptmxmode=, mode=, gid=
│   ├── overlay: lowerdir=, upperdir=, workdir=
│   ├── nfs: vers=, addr=, nolock=
│   └── ...
│
└── runtime/OCI 扩展语义
    ├── idmap
    ├── ridmap
    └── tmpcopyup
```

所以前面那组只是：

> 普通 Linux 容器最常见的一组默认挂载选项。

---

## 14. 常见 mount options 逐个解释

### 14.1 nosuid

含义：

```text
不尊重 setuid / setgid 位，也不通过 file capability 获得额外权限
```

例如某个文件：

```bash
-rwsr-xr-x root root /somefs/bin/helper
```

如果挂载点有 `nosuid`，执行它时 setuid 效果会被忽略。

用途：

```text
防止从该挂载点上的文件获得额外权限
```

容器中 `/proc`、`/sys`、`/dev` 经常使用。

---

### 14.2 noexec

含义：

```text
不允许直接执行这个挂载点上的二进制或脚本
```

例如：

```bash
mount -t tmpfs tmpfs /mnt/test -o noexec
echo 'echo hello' > /mnt/test/a.sh
chmod +x /mnt/test/a.sh
/mnt/test/a.sh
```

可能失败：

```text
Permission denied
```

该挂载选项限制直接执行，文件读取仍由文件权限和其他访问控制机制管理。

---

### 14.3 nodev

含义：

```text
不把这个文件系统里的字符设备 / 块设备文件当成真实设备解释
```

例如里面有：

```bash
crw-rw-rw- 1 root root 1, 3 null
```

如果挂载点有 `nodev`，内核不会把它当真实设备使用。

用途：

```text
防止该挂载点成为访问宿主机设备的入口
```

---

### 14.4 ro

含义：

```text
read-only，只读挂载
```

常用于：

```text
/sys
ConfigMap
Secret
只读 hostPath
```

---

### 14.5 rw

含义：

```text
read-write，可读写挂载
```

注意：

```text
rw 只是 mount 层允许写
最终能不能写还要看 UID/GID、文件权限、SELinux/AppArmor 等
```

---

### 14.6 bind / rbind

`bind`：

```text
只 bind 当前目录本身
```

`rbind`：

```text
recursive bind mount
递归 bind 当前目录以及下面已有的子挂载点
```

例子：

宿主机：

```text
/host/data
├── a.txt
└── inner-mount/       # 这里本身又是一个挂载点
    └── b.txt
```

`bind` 可能只看到：

```text
/data/a.txt
/data/inner-mount/
```

`rbind` 可以看到：

```text
/data/a.txt
/data/inner-mount/b.txt
```

Kubernetes volume 场景经常使用 `rbind`。

---

### 14.7 strictatime

含义：

```text
严格更新文件访问时间 atime
```

Linux 文件时间：

```text
mtime -> 文件内容修改时间
ctime -> inode 状态变化时间
atime -> 文件最近访问时间
```

现代 Linux 默认通常是 `relatime`，减少频繁更新 atime 带来的写入开销。

`strictatime` 表示：

```text
每次访问文件都尽量更新 atime
```

---

### 14.8 tmpfs 的 mode=755

用于：

```json
{
  "type": "tmpfs",
  "options": ["mode=755"]
}
```

含义：

```text
设置 tmpfs 根目录的初始权限为 0755
```

也就是：

```bash
drwxr-xr-x
```

例如 `/dev`：

```text
root 可以创建/删除
普通用户可以进入和读取
普通用户不能随便创建文件
```

---

### 14.9 tmpfs 的 size=65536k

含义：

```text
限制 tmpfs 最大约 64 MiB
```

`65536k = 64MiB`

作用：

```text
防止容器往 tmpfs 中写入大量文件，占用过多内存或 swap
```

---

### 14.10 devpts 的 newinstance

含义：

```text
创建一个新的、私有的 devpts 实例
```

用于容器隔离伪终端。

有了 `newinstance` 后：

```text
容器 A 的 /dev/pts/0
容器 B 的 /dev/pts/0
宿主机的 /dev/pts/0
```

可以是不同实例中的不同对象。

---

### 14.11 devpts 的 ptmxmode=0666

含义：

```text
设置 /dev/pts/ptmx 的权限
```

`0666` 表示：

```bash
crw-rw-rw-
```

作用：

```text
让容器内程序可以正常申请伪终端
```

---

### 14.12 devpts 的 mode=0620

含义：

```text
设置新创建的 /dev/pts/N 伪终端 slave 节点权限
```

`0620` 表示：

```bash
crw--w----
```

通常：

```text
owner 可以读写
tty 组可以写
其他用户无权限
```

---

## 15. 常见 mount 场景与最佳实践

### 15.1 普通应用容器

适合：

```text
nginx
api server
普通 Go/Java/Python 服务
不需要特权
不需要访问宿主机设备
不需要 mount propagation
```

推荐：

```json
"mounts": [
  {
    "destination": "/proc",
    "type": "proc",
    "source": "proc",
    "options": ["nosuid", "noexec", "nodev"]
  },
  {
    "destination": "/dev",
    "type": "tmpfs",
    "source": "tmpfs",
    "options": ["nosuid", "strictatime", "mode=755", "size=65536k"]
  },
  {
    "destination": "/dev/pts",
    "type": "devpts",
    "source": "devpts",
    "options": ["nosuid", "noexec", "newinstance", "ptmxmode=0666", "mode=0620", "gid=5"]
  },
  {
    "destination": "/dev/shm",
    "type": "tmpfs",
    "source": "shm",
    "options": ["nosuid", "noexec", "nodev", "mode=1777", "size=65536k"]
  },
  {
    "destination": "/dev/mqueue",
    "type": "mqueue",
    "source": "mqueue",
    "options": ["nosuid", "noexec", "nodev"]
  },
  {
    "destination": "/sys",
    "type": "sysfs",
    "source": "sysfs",
    "options": ["nosuid", "noexec", "nodev", "ro"]
  }
]
```

原则：

```text
能只读就只读
能 noexec 就 noexec
能 nodev 就 nodev
能 nosuid 就 nosuid
/dev 不直接暴露宿主机，而是 tmpfs + 精确设备
```

---

### 15.2 ConfigMap / Secret 只读挂载

适合：

```text
/etc/app/config.yaml
/etc/nginx/nginx.conf
/run/secrets/xxx
```

OCI 可能类似：

```json
{
  "destination": "/etc/app",
  "type": "none",
  "source": "/var/lib/kubelet/pods/<podUID>/volumes/kubernetes.io~configmap/app-config",
  "options": ["rbind", "ro", "nosuid", "nodev", "noexec"]
}
```

推荐理由：

```text
ro       -> 应用不能改配置源
nosuid   -> 配置目录不应该提供提权程序
nodev    -> 配置目录不应该解释设备文件
noexec   -> 配置目录不应该直接执行程序
rbind    -> 保留底层 volume 可能存在的子挂载
```

注意：

如果你把脚本放在 ConfigMap 里并希望直接执行：

```bash
/etc/app/init.sh
```

那么 `noexec` 会导致失败。

更推荐：

```text
脚本放进镜像
ConfigMap 只放配置
```

---

### 15.3 hostPath 日志只读采集

适合：

```text
日志采集 agent
安全审计 agent
只需要读取宿主机日志
```

示例：

```json
{
  "destination": "/host/var/log",
  "type": "none",
  "source": "/var/log",
  "options": ["rbind", "ro", "nosuid", "nodev", "noexec"]
}
```

推荐理由：

```text
ro       -> 只能读，不能改宿主机日志
rbind    -> 子挂载也能看到
nosuid   -> 不允许从日志目录提权
nodev    -> 不解释设备文件
noexec   -> 不从日志目录执行程序
```

---

### 15.4 应用数据目录可写 volume

适合：

```text
数据库数据目录
上传文件目录
缓存目录
业务持久化目录
```

示例：

```json
{
  "destination": "/var/lib/app",
  "type": "none",
  "source": "/var/lib/kubelet/pods/<podUID>/volumes/kubernetes.io~csi/pvc-xxx/mount",
  "options": ["rbind", "rw", "nosuid", "nodev"]
}
```

是否加 `noexec` 要看业务：

```text
数据库数据、上传文件、缓存：建议 noexec
需要执行插件/动态脚本：不能加 noexec
```

更安全的上传目录：

```json
{
  "destination": "/var/lib/app/uploads",
  "type": "none",
  "source": "/host/app/uploads",
  "options": ["rbind", "rw", "nosuid", "nodev", "noexec"]
}
```

---

### 15.5 HostToContainer mount propagation agent

适合：

```text
节点监控 agent
存储 agent
需要看到宿主机后续新增 mount 的容器
```

示例：

```json
{
  "destination": "/host/var/lib/kubelet",
  "type": "none",
  "source": "/var/lib/kubelet",
  "options": ["rbind", "ro", "rslave", "nosuid", "nodev", "noexec"]
}
```

含义：

```text
rbind   -> 递归绑定当前已有挂载
rslave  -> 宿主机后续新增挂载可以传播进容器
ro      -> 容器不能写
```

这是一个经典区别：

```text
普通 rbind 只能看到挂载时已经存在的东西
rslave 可以继续接收宿主机后续 mount event
```

---

### 15.6 CSI / FlexVolume / 特权存储插件

适合：

```text
CSI node plugin
FlexVolume
需要在容器里 mount，然后让宿主机也看到结果
```

可能需要：

```text
Bidirectional mountPropagation
```

对应 Linux：

```text
rshared
```

示例：

```json
{
  "destination": "/host",
  "type": "none",
  "source": "/",
  "options": ["rbind", "rw", "rshared"]
}
```

这是高风险配置。

原则：

```text
只有存储插件、节点级系统组件才用 rshared
普通业务容器绝对不要用
能用 rslave 就不要用 rshared
能 ro 就不要 rw
```

---

### 15.7 rootless / user namespace 下的 idmapped mount

适合：

```text
rootless container
宿主机目录 UID/GID 和容器内 UID/GID 不一致
不想 chown 整个目录
```

概念示例：

```json
{
  "destination": "/data",
  "type": "none",
  "source": "/host/data",
  "options": ["rbind", "rw", "idmap"],
  "uidMappings": [
    {
      "containerID": 0,
      "hostID": 100000,
      "size": 65536
    }
  ],
  "gidMappings": [
    {
      "containerID": 0,
      "hostID": 100000,
      "size": 65536
    }
  ]
}
```

解决的问题：

```text
宿主机上文件属于 UID 100000
容器内看起来属于 UID 0
```

这样 rootless 容器更容易使用宿主机目录，而不需要真的 `chown -R`。

---

### 15.8 实用判断表

| 场景 | 推荐 options |
| --- | --- |
| `/proc` | `nosuid,noexec,nodev` |
| `/sys` | `nosuid,noexec,nodev,ro` |
| `/dev` | `tmpfs,nosuid,mode=755,size=...` |
| `/dev/pts` | `devpts,nosuid,noexec,newinstance,ptmxmode=0666,mode=0620,gid=5` |
| `/dev/shm` | `tmpfs,nosuid,noexec,nodev,mode=1777,size=...` |
| `/dev/mqueue` | `mqueue,nosuid,noexec,nodev` |
| ConfigMap / Secret | `rbind,ro,nosuid,nodev,noexec` |
| 普通只读 hostPath | `rbind,ro,nosuid,nodev,noexec` |
| 普通可写数据卷 | `rbind,rw,nosuid,nodev`，能 noexec 就加 noexec |
| 需要看宿主机后续 mount | `rbind,rslave` |
| 需要容器 mount 反向传播到宿主机 | `rbind,rshared`，只给特权系统组件 |
| rootless UID/GID 映射 | `idmap` 或 `ridmap` |

---

## 16. 动手实验：手工创建一个 OCI bundle 并用 runc 启动

### 16.1 准备 rootfs

在装有 Docker、runc 和 jq 的 Linux 测试机上执行。实验使用临时 bundle、独立的运行时状态目录和唯一的容器 ID。

```bash
bundle=$(mktemp -d -t oci-demo.XXXXXXXX)
cd "$bundle"
mkdir rootfs
state_root="$bundle/.runc-state"
id=${bundle##*/}

cid=$(docker create busybox:latest)
docker export "$cid" | sudo tar -C rootfs -xf -
docker rm "$cid"
```

### 16.2 生成 config.json

```bash
runc spec
```

此时：

```bash
tree -L 2 .
```

类似：

```text
.
├── config.json
└── rootfs
    ├── bin
    ├── dev
    ├── etc
    ├── proc
    ├── sys
    └── usr
```

### 16.3 修改 process.args

如果安装了 `jq`：

```bash
jq '
  .process.terminal=false |
  .process.args=["sleep","1000"] |
  .process.cwd="/"
' config.json > config.new.json

mv config.new.json config.json
```

### 16.4 create 但不 start

```bash
sudo runc --root "$state_root" create "$id"
sudo runc --root "$state_root" state "$id"
pid=$(sudo runc --root "$state_root" state "$id" | jq -er '.pid')
```

可能看到：

```json
{
  "ociVersion": "1.2.0",
  "id": "oci-demo.abcd1234",
  "pid": 12345,
  "status": "created",
  "bundle": "/tmp/oci-demo.abcd1234"
}
```

查看进程：

```bash
ps -fp "$pid"
```

可能是：

```text
UID   PID     CMD
root  12345   runc init
```

说明：

```text
容器环境已创建
但 sleep 1000 还没有执行
```

### 16.5 查看 namespace

```bash
sudo ls -l "/proc/$pid/ns"
```

类似：

```text
mnt -> mnt:[4026533001]
uts -> uts:[4026533002]
ipc -> ipc:[4026533003]
pid -> pid:[4026533004]
net -> net:[4026533005]
cgroup -> cgroup:[4026533006]
```

在宿主机读取容器进程的挂载表：

```bash
sudo findmnt --task "$pid" --mountpoint /
sudo findmnt --task "$pid" --mountpoint /proc
sudo findmnt --task "$pid" --mountpoint /dev
```

进入 network namespace 看：

```bash
sudo nsenter -t "$pid" -n -- ip addr
```

### 16.6 start

```bash
sudo runc --root "$state_root" start "$id"
sudo runc --root "$state_root" state "$id"
```

再看：

```bash
ps -fp "$pid"
```

现在可能变成：

```text
UID   PID     CMD
root  12345   sleep 1000
```

这就是：

```text
runc init --execve--> sleep 1000
```

### 16.7 查看 cgroup

```bash
cat "/proc/$pid/cgroup"
```

cgroup v2 上可能看到：

```text
0::/myruntime/demo
```

然后：

```bash
cgroup_path=$(awk -F: '$1 == "0" { print $3 }' "/proc/$pid/cgroup")
sudo cat "/sys/fs/cgroup$cgroup_path/memory.max"
sudo cat "/sys/fs/cgroup$cgroup_path/cpu.max"
sudo cat "/sys/fs/cgroup$cgroup_path/pids.max"
```

### 16.8 清理

```bash
sudo runc --root "$state_root" delete --force "$id"
```

---

## 17. 最后总结

### 17.1 从 config.json 到容器进程

runc 做的事情可以压缩成一句话：

```text
把 config.json 翻译成一组 Linux 内核操作
```

包括：

```text
clone / setns / unshare
  -> 创建或加入 namespace

mount / pivot_root
  -> 构造容器文件系统视图

写 cgroupfs
  -> 限制 CPU / memory / pids / io 等资源

capset / prctl / seccomp
  -> 收紧权限和 syscall 能力

execve
  -> 启动 process.args 指定的程序
```

最终：

```text
config.json
  |
  v
runc / crun / youki
  |
  v
Linux syscalls
  |
  v
容器 PID 1
```

---

### 17.2 create / start / run 的最终理解

```text
runc create
  -> 创建容器运行环境
  -> fork/clone 容器 init
  -> 但不执行用户程序

runc start
  -> 通知容器 init 继续
  -> 设置最终安全限制
  -> execve(process.args)

runc run
  -> create + start
```

---

### 17.3 mounts.options 的最终理解

`mounts.options` 不是 OCI 自己发明的一套小语义，而是：

```text
Linux mount 语义在 OCI config.json 中的标准表达
```

普通容器里最重要的是：

```text
ro / rw
nosuid / noexec / nodev
bind / rbind
rprivate / rslave / rshared
tmpfs 的 mode / size
devpts 的 newinstance / ptmxmode / mode
```

判断一个 mount 时，建议按五层看：

```text
第一层：挂什么？
source -> destination

第二层：怎么挂？
bind / rbind / tmpfs / proc / sysfs / devpts

第三层：读写权限？
ro / rw

第四层：传播行为？
rprivate / rslave / rshared

第五层：安全限制？
nosuid / noexec / nodev
```

例子：

```json
{
  "destination": "/data",
  "type": "none",
  "source": "/host/data",
  "options": ["rbind", "rw", "rslave", "nosuid", "nodev"]
}
```

可以读成：

```text
把宿主机 /host/data 递归挂载到容器 /data
容器可写
宿主机后续 mount 可以传播进容器
容器不能通过该挂载点 setuid 提权
容器不能把该挂载点里的设备节点当真实设备使用
```

---

### 17.4 一句话最终收束

> OCI Runtime Spec 把“如何创建容器”标准化成 `config.json`；
>
> runc 把 `config.json` 翻译成 namespace、cgroup、mount、pivot_root、capabilities、seccomp、execve 等 Linux 内核操作；
>
> 最终得到的容器，本质上就是一个被 Linux 内核隔离和约束起来的普通进程。

## 下一步

理解 rootfs 如何挂进容器后，可以继续读 [容器的可写层：Docker `overlay2`、containerd OverlayFS 与 gVisor `--overlay2`](../container-runtime-overlay-storage/)，追踪根文件系统来自哪里，以及容器写入落在哪一层。
