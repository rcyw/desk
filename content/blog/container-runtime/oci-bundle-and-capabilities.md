---
title: 'OCI Bundle 与 config.json：容器配置和 Linux Capabilities'
description: 从 rootfs 和 config.json 的分工出发，理解 OCI bundle 如何描述容器实例，以及 Linux capabilities 如何约束容器进程的权限。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: 'OCI Runtime Specification · Bundle'
    url: https://github.com/opencontainers/runtime-spec/blob/v1.3.0/bundle.md
    revision: 'v1.3.0'
  - label: 'OCI Runtime Specification · Configuration'
    url: https://github.com/opencontainers/runtime-spec/blob/v1.3.0/config.md
    revision: 'v1.3.0'
  - label: 'OCI Runtime Specification · Runtime and Lifecycle'
    url: https://github.com/opencontainers/runtime-spec/blob/v1.3.0/runtime.md
    revision: 'v1.3.0'
  - label: 'OCI Image Specification · Image Configuration'
    url: https://github.com/opencontainers/image-spec/blob/v1.1.1/config.md
    revision: 'v1.1.1'
  - label: 'Linux man-pages · capabilities(7)'
    url: https://man7.org/linux/man-pages/man7/capabilities.7.html
  - label: 'Linux man-pages · icmp(7)'
    url: https://man7.org/linux/man-pages/man7/icmp.7.html
---

> 本文先介绍 OCI bundle 里 rootfs 和 `config.json` 的分工，再用 Linux Capabilities 说明运行时如何配置容器进程的权限。

---

## 1. OCI 是什么

OCI，全称是 **Open Container Initiative**，即开放容器标准组织。

它不是一个具体的软件，而是一组容器生态标准。OCI 主要定义三类规范：

| 规范 | 解决的问题 |
| --- | --- |
| OCI Image Spec | 镜像应该长什么样，layer、manifest、image config 如何组织 |
| OCI Runtime Spec | 容器运行时应该如何根据配置创建容器 |
| OCI Distribution Spec | 镜像仓库 push / pull API 如何工作 |

我们这里讨论的 `config.json`，属于 **OCI Runtime Spec**。

一句话理解：

```text
OCI 的 config.json 是低级容器运行时的施工图。
```

containerd、CRI-O、Docker 这类上层组件会准备好 rootfs 和运行参数，然后生成 OCI bundle。底层 runtime，例如 `runc`、`crun`、`runsc`、Kata runtime，会读取其中的 `config.json`，按照里面的描述创建容器。

---

## 2. 为什么需要 OCI

如果没有 OCI 标准，容器生态可能会变成这样：

```text
Docker 自己一套格式
rkt 自己一套格式
LXC 自己一套格式
Kata 自己一套格式
gVisor 自己一套格式
```

这会导致：

```text
镜像不能通用
运行时不能替换
Kubernetes 很难适配不同 runtime
生态碎片化
```

OCI 的作用就是把容器运行和镜像格式标准化：

```text
镜像标准：镜像怎么存
运行时标准：容器怎么跑
分发标准：镜像怎么拉取和推送
```

这样 Kubernetes 不需要直接理解每个 runtime 的内部实现。只要某个 runtime 遵守 OCI Runtime Spec，上层组件就可以通过标准方式把容器交给它运行。

---

## 3. OCI Runtime 在容器链路中的位置

以 Kubernetes 为例：

```text
Kubernetes Pod YAML
        |
        v
kubelet
        |
        v
CRI：containerd / CRI-O
        |
        v
准备镜像 rootfs、网络、volume、资源限制
        |
        v
生成 OCI bundle
        |
        v
config.json + rootfs/
        |
        v
OCI runtime：runc / crun / runsc / kata-runtime
        |
        v
Linux namespace + cgroup + mount + seccomp + capabilities
        |
        v
容器进程启动
```

也就是说：

```text
PodSpec 不是 runc 直接理解的东西。
Docker CLI 参数也不是 runc 直接理解的东西。
CRI 请求也不是 runc 直接理解的东西。

runc 真正理解的是 OCI bundle，核心就是 config.json。
```

---

## 4. OCI bundle 是什么

OCI Runtime Spec 中，容器不是单独一个 `config.json`，而是一个目录，通常称为 **bundle**。

一个最小 bundle 大概长这样：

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

其中：

```text
rootfs/      容器看到的根文件系统
config.json 运行这个 rootfs 所需的运行配置
```

可以类比：

```text
rootfs 是房子里的内容
config.json 是怎么把这个房子封装成容器的施工图
runtime 是施工队
```

---

## 5. `config.json` 到底是什么

`config.json` 是一个 JSON 文件，用来描述：

```text
这个容器要启动哪个进程？
进程参数是什么？
环境变量是什么？
工作目录是什么？
rootfs 在哪里？
要挂载哪些目录？
要创建哪些 namespace？
要使用哪些 cgroup 限制？
要保留哪些 Linux capabilities？
要使用什么 seccomp 规则？
容器 hostname 是什么？
是否只读 rootfs？
是否启用 noNewPrivileges？
生命周期 hook 是什么？
```

它不是业务配置，而是**容器运行环境配置**。

---

## 6. 一个简化版 `config.json`

```json
{
  "ociVersion": "1.1.0",
  "process": {
    "terminal": true,
    "user": {
      "uid": 0,
      "gid": 0
    },
    "args": ["sh"],
    "env": [
      "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      "TERM=xterm"
    ],
    "cwd": "/",
    "capabilities": {
      "bounding": ["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_NET_RAW"],
      "effective": ["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_NET_RAW"],
      "permitted": ["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_NET_RAW"]
    },
    "noNewPrivileges": true
  },
  "root": {
    "path": "rootfs",
    "readonly": false
  },
  "hostname": "demo-container",
  "mounts": [
    {
      "destination": "/proc",
      "type": "proc",
      "source": "proc"
    },
    {
      "destination": "/dev",
      "type": "tmpfs",
      "source": "tmpfs",
      "options": ["nosuid", "strictatime", "mode=755", "size=65536k"]
    },
    {
      "destination": "/sys",
      "type": "sysfs",
      "source": "sysfs",
      "options": ["nosuid", "noexec", "nodev", "ro"]
    }
  ],
  "linux": {
    "namespaces": [
      {
        "type": "pid"
      },
      {
        "type": "network"
      },
      {
        "type": "ipc"
      },
      {
        "type": "uts"
      },
      {
        "type": "mount"
      }
    ],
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
}
```

这个文件表达的是：

```text
使用 rootfs 作为容器根文件系统
启动 sh
UID/GID 是 0
工作目录是 /
hostname 是 demo-container
挂载 /proc、/dev、/sys
创建 pid/network/ipc/uts/mount namespace
限制内存 512MiB
限制 CPU 为 0.5 核
只保留部分 capability
```

---

## 7. 底层 runtime 拿到 `config.json` 后会做什么

以 `runc` 为例，典型调用是：

```bash
runc create <container-id>
runc start <container-id>
```

可以粗略拆成：

```text
create 阶段：搭环境
start 阶段：启动进程
delete 阶段：清理环境
```

---

### 7.1 读取 rootfs

配置：

```json
"root": {
  "path": "rootfs",
  "readonly": false
}
```

runtime 会理解为：

```text
容器的根文件系统在 bundle/rootfs
```

然后 runtime 会做类似：

```text
准备 mount namespace
把 rootfs 设置为容器里的 /
必要时做 pivot_root 或 chroot
```

最终容器内看到的是：

```text
/
├── bin
├── etc
├── usr
├── proc
├── sys
└── dev
```

但宿主机上其实是：

```text
/path/to/bundle/rootfs/
```

所以：

```text
rootfs 决定容器“看见什么文件系统”
config.json 决定“如何把这个 rootfs 变成容器环境”
```

---

### 7.2 设置容器启动进程

配置：

```json
"process": {
  "args": ["sh"],
  "env": ["PATH=..."],
  "cwd": "/"
}
```

runtime 会理解为：

```text
容器启动后执行 sh
工作目录是 /
注入 PATH 环境变量
```

底层最终会做类似：

```text
fork/clone 子进程
进入 namespace
设置 uid/gid
设置 env
设置 cwd
execve("sh", ["sh"], env)
```

所以 `process.args` 就相当于容器最终的入口进程。

Dockerfile 中的：

```dockerfile
CMD ["nginx", "-g", "daemon off;"]
```

Kubernetes 中的：

```yaml
command: ['nginx']
args: ['-g', 'daemon off;']
```

最终都会被转换到 OCI `config.json` 的 `process.args`。

---

### 7.3 创建或加入 namespace

配置：

```json
"linux": {
  "namespaces": [
    { "type": "pid" },
    { "type": "network" },
    { "type": "ipc" },
    { "type": "uts" },
    { "type": "mount" }
  ]
}
```

对应关系大概是：

| OCI namespace | Linux 能力        | 容器效果                                |
| ------------- | ----------------- | --------------------------------------- |
| `pid`         | PID namespace     | 容器内进程号从 1 开始                   |
| `network`     | network namespace | 容器有自己的网卡、路由表、iptables 视图 |
| `mount`       | mount namespace   | 容器有自己的挂载视图                    |
| `uts`         | UTS namespace     | 容器有自己的 hostname                   |
| `ipc`         | IPC namespace     | 隔离 System V IPC、POSIX message queue  |
| `user`        | user namespace    | 容器内 UID/GID 映射到宿主机不同 UID/GID |
| `cgroup`      | cgroup namespace  | 隔离 cgroup 路径视图                    |

可以类比手工命令：

```bash
unshare --pid --net --mount --uts --ipc --fork sh
```

OCI runtime 做的事情和这个思路类似，只是它更完整、更标准、更安全。

---

### 7.4 设置 mount

配置：

```json
"mounts": [
  {
    "destination": "/proc",
    "type": "proc",
    "source": "proc"
  },
  {
    "destination": "/sys",
    "type": "sysfs",
    "source": "sysfs",
    "options": ["ro", "nosuid", "noexec", "nodev"]
  }
]
```

runtime 会在容器的 mount namespace 里执行挂载。

例如：

```text
mount proc 到 /proc
mount sysfs 到 /sys
mount tmpfs 到 /dev
bind mount volume 到 /data
```

Kubernetes volumeMount：

```yaml
volumeMounts:
  - name: data
    mountPath: /data
```

最终可能会变成 OCI config 里的一个 mount：

```json
{
  "destination": "/data",
  "type": "bind",
  "source": "/var/lib/kubelet/pods/.../volumes/.../data",
  "options": ["rbind", "rw"]
}
```

链路是：

```text
Kubernetes volumeMount
        |
        v
CRI / containerd 转换
        |
        v
OCI config.json mounts
        |
        v
runc 执行 mount
```

---

### 7.5 设置 cgroup 资源限制

配置：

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

runtime 会创建 cgroup，并把容器进程加入对应 cgroup。

cgroup v2 下可能对应：

```text
memory.max = 536870912
cpu.max = 50000 100000
```

cgroup v1 下可能对应：

```text
memory.limit_in_bytes = 536870912
cpu.cfs_quota_us = 50000
cpu.cfs_period_us = 100000
```

Kubernetes 中：

```yaml
resources:
  limits:
    memory: 512Mi
    cpu: '500m'
```

大概会转换成：

```json
"resources": {
  "memory": {
    "limit": 536870912
  },
  "cpu": {
    "quota": 50000,
    "period": 100000
  }
}
```

所以 `config.json` 不是简单记录信息，它会真正驱动 runtime 操作 cgroup。

---

### 7.6 设置 capabilities

配置：

```json
"capabilities": {
  "effective": [
    "CAP_CHOWN",
    "CAP_NET_RAW"
  ],
  "permitted": [
    "CAP_CHOWN",
    "CAP_NET_RAW"
  ],
  "bounding": [
    "CAP_CHOWN",
    "CAP_NET_RAW"
  ]
}
```

runtime 会根据这些字段设置容器进程的 Linux capability 集合。

这会影响容器内能否执行：

```bash
iptables -L
ip link add dummy0 type dummy
ping -c 1 127.0.0.1
mount -t tmpfs tmpfs /mnt
ptrace <pid>
```

例如：

```text
CAP_NET_ADMIN 影响网卡、路由、iptables、tc 等操作
CAP_NET_RAW 影响 raw socket，例如 ping
CAP_SYS_ADMIN 影响大量系统管理操作，例如部分 mount 操作
CAP_SYS_PTRACE 影响 ptrace 调试其他进程
```

后面会单独深入讲 `effective`、`permitted`、`bounding`。

---

### 7.7 设置 seccomp

`config.json` 里还可以包含 seccomp 配置。

概念上类似：

```json
"seccomp": {
  "defaultAction": "SCMP_ACT_ERRNO",
  "syscalls": [
    {
      "names": ["read", "write", "exit", "futex"],
      "action": "SCMP_ACT_ALLOW"
    }
  ]
}
```

runtime 会把它转换成 Linux seccomp 过滤规则。

结果是：

```text
允许某些 syscall
拒绝某些 syscall
```

例如容器中某些危险 syscall 可能会被禁止：

```text
mount
ptrace
keyctl
bpf
clone3
```

---

### 7.8 执行 hooks

`config.json` 可以定义 hooks：

```json
"hooks": {
  "prestart": [
    {
      "path": "/usr/bin/setup-network",
      "args": ["setup-network"]
    }
  ]
}
```

hooks 可以在容器生命周期不同阶段执行额外动作。

常见阶段包括：

```text
prestart
createRuntime
createContainer
startContainer
poststart
poststop
```

普通业务容器一般不直接关心 OCI hooks，更多是底层 runtime、特殊插件、安全组件、GPU runtime 等使用。

---

## 8. `config.json` 和 Dockerfile、Pod YAML 的关系

它们不是同一层东西。

```text
Dockerfile
    ↓ build
OCI Image
    ↓ pull/unpack
rootfs + image config
    ↓ containerd/CRI-O 根据运行参数生成
OCI Runtime config.json
    ↓ runc/crun/runsc/kata
Linux container process
```

Kubernetes 场景：

```text
Pod YAML
    ↓
kubelet
    ↓ CRI
containerd / CRI-O
    ↓
OCI bundle:
  - config.json
  - rootfs
    ↓
runc / crun / runsc
```

| 层级 | 文件/对象 | 作用 |
| --- | --- | --- |
| 应用构建层 | Dockerfile | 描述如何构建镜像 |
| 镜像层 | OCI image config / layers | 描述镜像内容和默认启动配置 |
| 编排层 | Pod YAML | 描述集群中怎么运行 |
| CRI 层 | CRI request | kubelet 和 runtime manager 的接口 |
| OCI runtime 层 | `config.json` | 描述底层 runtime 如何创建容器 |
| Linux 层 | namespace/cgroup/mount/seccomp | 真正的隔离和限制机制 |

一句话：

```text
Dockerfile / Pod YAML 是上层意图
config.json 是底层执行计划
Linux syscall / cgroup / mount 是最终动作
```

---

## 9. 一个 PodSpec 如何变成 `config.json`

例如 Kubernetes 里写：

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: demo
spec:
  containers:
    - name: app
      image: busybox
      command: ['sh', '-c', 'sleep 3600']
      workingDir: /
      env:
        - name: ENV
          value: prod
      resources:
        limits:
          memory: 512Mi
          cpu: '500m'
      securityContext:
        privileged: false
        capabilities:
          add:
            - NET_RAW
```

经过 kubelet、CRI、containerd 后，会变成类似：

```json
{
  "process": {
    "args": ["sh", "-c", "sleep 3600"],
    "env": ["ENV=prod", "PATH=..."],
    "cwd": "/",
    "capabilities": {
      "effective": ["CAP_NET_RAW"]
    }
  },
  "root": {
    "path": "rootfs"
  },
  "linux": {
    "resources": {
      "memory": {
        "limit": 536870912
      },
      "cpu": {
        "quota": 50000,
        "period": 100000
      }
    },
    "namespaces": [
      { "type": "pid" },
      { "type": "network" },
      { "type": "ipc" },
      { "type": "uts" },
      { "type": "mount" }
    ]
  }
}
```

真实的 `config.json` 会更复杂，但核心思想就是：

```text
PodSpec 的运行意图被 CRI/containerd 翻译成 OCI runtime 可以理解的 config.json。
```

---

## 10. `runc create` 和 `runc start` 的区别

### 10.1 create 阶段

```bash
runc create demo
```

大致会做：

```text
读取 config.json
校验配置
准备 namespace
准备 rootfs
设置 mount
创建 cgroup
准备容器 init 进程
但不真正执行用户命令
```

### 10.2 start 阶段

```bash
runc start demo
```

大致会做：

```text
真正启动 process.args 指定的进程
容器状态变成 running
```

### 10.3 delete 阶段

```bash
runc delete demo
```

大致会做：

```text
清理容器状态
清理 cgroup
清理 runtime 临时资源
```

可以类比：

```text
create = 搭舞台
start  = 演员上台
delete = 拆舞台
```

---

## 11. `config.json` 是谁生成的

通常不是用户手写。

### 11.1 直接使用 runc

可以手动生成：

```bash
mkdir bundle
cd bundle
mkdir rootfs
runc spec
```

`runc spec` 会生成一个默认的 `config.json`。

然后准备 rootfs：

```bash
docker export $(docker create busybox) | tar -C rootfs -xvf -
```

最后运行：

```bash
sudo runc run demo
```

这是最原始的 OCI runtime 使用方式。

### 11.2 Docker 场景

```bash
docker run nginx
```

背后大概是：

```text
docker CLI
    ↓
dockerd
    ↓
containerd
    ↓
生成 OCI config.json
    ↓
runc
```

### 11.3 Kubernetes 场景

```text
Pod YAML
    ↓
kubelet
    ↓
containerd / CRI-O
    ↓
OCI config.json
    ↓
runc / crun / runsc
```

---

## 12. `config.json` 的核心字段分层

OCI config 大体可以分成两部分：

```text
通用字段
平台相关字段
```

### 12.1 通用字段

| 字段          | 作用                           |
| ------------- | ------------------------------ |
| `ociVersion`  | 使用哪个 OCI Runtime Spec 版本 |
| `process`     | 容器内要启动的进程             |
| `root`        | rootfs 路径                    |
| `hostname`    | 容器 hostname                  |
| `mounts`      | 额外挂载                       |
| `hooks`       | 生命周期 hook                  |
| `annotations` | 元数据                         |

### 12.2 Linux 字段

| 字段                  | 作用                                            |
| --------------------- | ----------------------------------------------- |
| `linux.namespaces`    | 配置 PID、NET、MNT、IPC、UTS、USER 等 namespace |
| `linux.resources`     | 配置 cgroup 资源限制                            |
| `linux.devices`       | 配置设备                                        |
| `linux.seccomp`       | 配置 syscall 过滤                               |
| `linux.uidMappings`   | user namespace UID 映射                         |
| `linux.gidMappings`   | user namespace GID 映射                         |
| `linux.maskedPaths`   | 屏蔽敏感路径                                    |
| `linux.readonlyPaths` | 设置只读路径                                    |

---

## 13. 用“手工容器”类比 `config.json`

如果不用 runc，手工创建容器，大概要执行：

```bash
# 1. 创建 namespace
unshare --mount --uts --ipc --pid --net --fork bash

# 2. 设置 hostname
hostname demo

# 3. 准备 rootfs
chroot ./rootfs /bin/sh

# 4. 挂载 proc/sys/dev
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t tmpfs tmpfs /dev

# 5. 设置 cgroup
mkdir /sys/fs/cgroup/demo
echo $$ > /sys/fs/cgroup/demo/cgroup.procs
echo 536870912 > /sys/fs/cgroup/demo/memory.max

# 6. 设置 capability/seccomp
# 7. 设置网络
# 8. exec 启动业务进程
```

OCI `config.json` 就是把这些手工步骤标准化描述出来：

```text
unshare 哪些 namespace？
mount 哪些文件系统？
chroot/pivot_root 到哪个 rootfs？
hostname 是什么？
cgroup 限制是多少？
进程 args 是什么？
env 是什么？
uid/gid 是什么？
capabilities 是什么？
seccomp 规则是什么？
```

因此可以理解为：

```text
config.json = 用 JSON 描述“如何执行一组 Linux 容器初始化动作”
```

---

## 14. `config.json` 和 rootfs 谁更重要

两个都重要，但作用不同。

```text
rootfs 决定容器里面有什么
config.json 决定容器怎么被运行
```

rootfs 决定：

```text
有没有 /bin/sh
有没有 /usr/bin/nginx
有没有 libc
有没有 /etc/resolv.conf
有没有应用程序文件
```

`config.json` 决定：

```text
启动 /bin/sh 还是 nginx
是否挂载 /proc
是否创建 network namespace
内存限制是多少
CPU 限制是多少
使用什么 hostname
是否只读 rootfs
是否允许 CAP_NET_ADMIN
```

如果没有 rootfs：

```text
容器没有文件系统，进程没地方运行
```

如果没有 `config.json`：

```text
runtime 不知道怎么把 rootfs 变成容器
```

---

## 15. `config.json` 不是镜像 config

OCI 里有两个不同的 config。

### 15.1 镜像 config

属于 **OCI Image Spec**。

它描述镜像默认配置，例如：

```text
Env
Cmd
Entrypoint
WorkingDir
User
ExposedPorts
Volumes
```

它是镜像的一部分。

### 15.2 runtime `config.json`

属于 **OCI Runtime Spec**。

它描述运行容器实例需要的完整配置，例如：

```text
process
root
mounts
linux.namespaces
linux.resources
linux.seccomp
process.capabilities
```

它是容器运行时 bundle 的一部分。

二者关系是：

```text
image config 提供默认值
Pod/Docker run 参数覆盖或补充默认值
containerd/CRI-O 生成 runtime config.json
runc/crun 根据 runtime config.json 创建容器
```

一句话：

```text
镜像 config 是“镜像默认说明书”
runtime config.json 是“这一次容器实例的执行说明书”
```

---

## 16. `config.json` 不是 Kubernetes PodSpec

PodSpec 是 Kubernetes API 对象。

OCI `config.json` 是 OCI runtime 对象。

关系是：

```text
PodSpec
  containers[].command
  containers[].args
  containers[].env
  containers[].resources
  containers[].securityContext
  volumes
  volumeMounts
  hostNetwork
  hostPID
  hostIPC
        |
        v
CRI implementation 转换
        |
        v
OCI config.json
```

PodSpec 更高层，表达的是：

```text
我希望集群里怎么运行这个 Pod
```

OCI `config.json` 更低层，表达的是：

```text
请 runtime 在这台机器上如何创建这个容器进程
```

---

## 17. `config.json` 里的 network namespace 会直接配置 IP 吗

通常不会。

OCI Runtime Spec 主要负责：

```text
创建或加入 network namespace
```

但不会负责完整 CNI 网络配置。

Kubernetes 中一般是：

```text
1. kubelet / CRI 创建 Pod sandbox
2. CNI 插件创建 veth、bridge、route、iptables、IPAM
3. containerd 生成 OCI config
4. OCI runtime 让容器加入对应 network namespace
```

所以 `config.json` 里可能出现：

```json
{
  "type": "network",
  "path": "/proc/12345/ns/net"
}
```

意思是：

```text
不要新建 netns，而是加入已有的 netns
```

这在 Kubernetes Pod 里非常关键：

```text
pause 容器先创建 Pod network namespace
业务容器加入同一个 network namespace
所以同一个 Pod 里的容器共享 IP、端口、lo、路由表
```

也就是说：

```text
CNI 负责搭网络
OCI runtime 负责让进程进入这个网络 namespace
```

---

## 18. pause 容器和 `config.json` 的关系

Kubernetes 里 Pod 不是直接等于一个业务容器。

典型流程：

```text
创建 Pod sandbox / pause 容器
        |
        v
生成一个 Pod 级别的 network namespace
        |
        v
CNI 给这个 namespace 配 veth、IP、路由
        |
        v
业务容器启动时加入 pause 容器的 netns
```

业务容器的 OCI config 里可能类似：

```json
"namespaces": [
  {
    "type": "network",
    "path": "/proc/<pause-pid>/ns/net"
  },
  {
    "type": "pid"
  },
  {
    "type": "mount"
  },
  {
    "type": "ipc"
  },
  {
    "type": "uts"
  }
]
```

这表示：

```text
network namespace 共享 Pod 的
pid/mount 等 namespace 可以是自己的
```

因此：

```text
同一个 Pod 内多个容器共享 IP
但默认不共享 PID namespace
```

---

## 19. 不同 runtime 如何理解 `config.json`

同一个 OCI bundle：

```text
config.json + rootfs
```

可以交给不同 runtime：

```text
runc
crun
runsc
kata-runtime
youki
```

但实现方式不同。

### 19.1 runc / crun

```text
直接使用 Linux namespace + cgroup + seccomp
容器进程就是宿主机上的普通 Linux 进程
```

### 19.2 runsc / gVisor

```text
仍然接收 OCI config
但内部创建一个用户态内核/沙箱
容器 syscall 不直接进入宿主机内核
```

### 19.3 Kata

```text
仍然接收 OCI config
但内部用轻量 VM 隔离
容器进程运行在 VM 内
```

OCI 标准不要求所有 runtime 都必须用同样的底层实现。它要求的是：

```text
你要理解这个 config.json
你要按照规范创建等价的容器执行环境
```

---

## 20. `config.json` 的核心作用总结

### 20.1 描述进程

```json
"process": {
  "args": ["nginx", "-g", "daemon off;"],
  "env": ["PATH=..."],
  "cwd": "/"
}
```

作用：

```text
告诉 runtime 容器里跑什么
```

### 20.2 描述文件系统

```json
"root": {
  "path": "rootfs"
}
```

作用：

```text
告诉 runtime 容器的根目录在哪里
```

### 20.3 描述挂载

```json
"mounts": [
  {
    "destination": "/proc",
    "type": "proc",
    "source": "proc"
  }
]
```

作用：

```text
告诉 runtime 容器里哪些路径需要额外挂载
```

### 20.4 描述隔离

```json
"linux": {
  "namespaces": [
    {"type": "pid"},
    {"type": "network"},
    {"type": "mount"}
  ]
}
```

作用：

```text
告诉 runtime 要创建或加入哪些 namespace
```

### 20.5 描述资源限制

```json
"resources": {
  "memory": {
    "limit": 536870912
  }
}
```

作用：

```text
告诉 runtime 如何配置 cgroup
```

### 20.6 描述安全策略

```json
"capabilities": {}
"seccomp": {}
"noNewPrivileges": true
```

作用：

```text
告诉 runtime 如何限制权限和 syscall
```

---

## 21. 深入理解 capabilities

在 OCI `config.json` 里，capabilities 通常长这样：

```json
{
  "process": {
    "capabilities": {
      "bounding": ["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_NET_RAW"],
      "effective": ["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_NET_RAW"],
      "permitted": ["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_NET_RAW"],
      "inheritable": [],
      "ambient": []
    }
  }
}
```

这里重点理解：

```text
effective
permitted
bounding
```

它们不是三份重复配置，而是 Linux capability 的三个不同权限集合。

---

## 22. capability 是什么

Linux 传统上只有两类身份：

```text
root     几乎什么都能做
non-root 权限有限
```

但这太粗了。于是 Linux 把 root 权限拆成很多小权限，叫 **capabilities**。

例如：

| Capability               | 能力                          |
| ------------------------ | ----------------------------- |
| `CAP_NET_ADMIN`          | 配网卡、路由、iptables、tc 等 |
| `CAP_NET_RAW`            | 创建 raw socket，例如 ping    |
| `CAP_SYS_ADMIN`          | 大量系统管理操作，权限非常大  |
| `CAP_SYS_PTRACE`         | ptrace 调试其他进程           |
| `CAP_SYS_CHROOT`         | 执行 chroot                   |
| `CAP_MKNOD`              | 创建设备文件                  |
| `CAP_BPF`                | 执行特权 BPF 操作             |
| `CAP_CHECKPOINT_RESTORE` | checkpoint/restore 相关能力   |

所以容器内的 root 并不一定是真正的“全能 root”。

容器中：

```bash
id
# uid=0(root) gid=0(root)
```

只能说明当前 UID 是 0，但还要看 capability、seccomp、namespace、LSM 等安全机制。

---

## 23. OCI `capabilities` 的作用

OCI `process.capabilities` 用来描述容器进程应该拥有的 capability 集合。

runtime 在启动容器 init 进程时会设置这些集合。

链路是：

```text
config.json
    |
    v
runc / crun / runsc / kata-runtime
    |
    v
设置容器 init 进程的 Linux capabilities
    |
    v
容器内进程实际能不能执行某些特权操作
```

它会影响容器内能不能执行：

```bash
ip link add dummy0 type dummy
iptables -L
ping -c 1 127.0.0.1
mount -t tmpfs tmpfs /mnt
ptrace <pid>
```

---

## 24. effective、permitted、bounding 分别是什么

先给直觉：

```text
permitted = 这个进程“允许拥有”的 capability 上限集合
effective = 这个进程“当前正在生效”的 capability 集合
bounding  = 限制执行新程序时能从文件 permitted 集合获得哪些 capability
```

表格理解：

| 集合 | 中文理解 | 作用 |
| --- | --- | --- |
| `effective` | 当前实际生效的权限 | 内核做权限检查时主要看它 |
| `permitted` | 当前进程最多可以启用的权限 | effective 只能从 permitted 里取 |
| `bounding` | 随进程继承的边界 | 限制文件 permitted 集合向新程序授予的权限 |

三者关系：

```text
bounding
   |
   | 限制 exec 时能从文件 permitted 集合获得哪些权限
   v
permitted
   |
   | 当前进程允许启用什么
   v
effective
   |
   | 内核权限检查时真正生效
   v
是否允许执行特权操作
```

更形象一点：

```text
bounding  = 公司制度：你这个岗位最多能申请哪些权限
permitted = 你账号里已经被批准的权限
effective = 你当前 session 正在启用的权限
```

---

## 25. effective：当前真正生效的能力

`effective` 是最直接的。

例如：

```json
"effective": [
  "CAP_NET_RAW"
]
```

表示这个容器进程当前实际拥有 `CAP_NET_RAW`。

于是它可以做 raw socket 相关操作，例如：

```bash
ping -c 1 127.0.0.1
```

如果没有 `CAP_NET_RAW`，有些环境下普通 `ping` 可能失败，报错类似：

```text
Operation not permitted
```

再比如：

```json
"effective": [
  "CAP_NET_ADMIN"
]
```

容器内进程就可能执行：

```bash
ip link add dummy0 type dummy
ip route add ...
iptables -L
tc qdisc add ...
```

当然，是否最终成功还取决于 namespace、seccomp、LSM、只读文件系统、runtime 限制等因素。

核心是：

```text
effective 决定“现在能不能做”。
```

---

## 26. permitted：允许启用的能力

`permitted` 表示这个进程被允许拥有的 capability 集合。

它和 `effective` 的关系是：

```text
effective 必须是 permitted 的子集
```

也就是：

```text
你当前生效的能力，不能超过你被允许拥有的能力。
```

例如：

```json
"permitted": [
  "CAP_NET_RAW",
  "CAP_CHOWN"
],
"effective": [
  "CAP_NET_RAW"
]
```

表示：

```text
当前实际生效：CAP_NET_RAW
允许拥有但当前没启用：CAP_CHOWN
```

理论上，进程可以通过 capability API 把 `CAP_CHOWN` 从 permitted 提升到 effective。

类比：

```text
permitted = 你的权限背包里有哪些工具
effective = 你现在手里正在拿着哪些工具
```

工具在背包里，不代表现在正在用；但如果背包里没有，就不能凭空拿出来。

---

## 27. bounding：权限天花板

`bounding` 是最容易忽略但很关键的集合。

它表示：

```text
执行新程序时，内核用 bounding 集合过滤文件的 permitted capability。
```

如果 `bounding` 不包含某项 capability，执行带有该项文件 permitted 标记的程序也无法通过文件 permitted 路径获得它。`bounding` 不直接屏蔽已经存在于进程 inheritable 集合中的能力。后面的示例以容器常见的空 inheritable、ambient 集合为前提。

例如：

```json
"bounding": [
  "CAP_CHOWN",
  "CAP_NET_RAW"
]
```

在上述前提下，文件 permitted 集合最多可以授予：

```text
CAP_CHOWN
CAP_NET_RAW
```

如果不包含：

```text
CAP_NET_ADMIN
```

那么容器里即使某个二进制文件尝试通过 file capability 获得 `CAP_NET_ADMIN`，也会被 bounding set 限制住。

所以：

```text
bounding = runtime 给容器进程树画的一条权限红线
```

这个设计对容器非常重要。因为容器内的 root 用户不应该等价于宿主机 root。运行时可以同时收紧 bounding、permitted 与 inheritable 等集合，减少容器内进程可获得的权限。

---

## 28. 为什么容器里三者经常配置成一样

你经常会看到：

```json
"bounding": [
  "CAP_CHOWN",
  "CAP_DAC_OVERRIDE",
  "CAP_NET_RAW"
],
"effective": [
  "CAP_CHOWN",
  "CAP_DAC_OVERRIDE",
  "CAP_NET_RAW"
],
"permitted": [
  "CAP_CHOWN",
  "CAP_DAC_OVERRIDE",
  "CAP_NET_RAW"
]
```

这是因为容器 runtime 通常想表达一个简单语义：

```text
这个容器允许的能力 = 当前生效的能力 = 后续进程最大能继承/获得的能力
```

这样最简单、最可控。

但它们本质上可以不同。

---

## 29. 示例一：用 `CAP_NET_RAW` 理解 ping

配置：

```json
{
  "process": {
    "capabilities": {
      "bounding": ["CAP_NET_RAW"],
      "permitted": ["CAP_NET_RAW"],
      "effective": ["CAP_NET_RAW"]
    }
  }
}
```

容器内：

```bash
ping -c 1 127.0.0.1
```

以下以回环接口已启用为前提。部分 `ping` 实现会打开 raw socket，此路径需要 `CAP_NET_RAW`。Linux 也可通过 `net.ipv4.ping_group_range` 允许普通进程使用 ICMP datagram socket，单凭 ping 的结果无法判断进程是否拥有 `CAP_NET_RAW`。以下是 raw socket 路径所用的能力：

```text
CAP_NET_RAW
```

链路是：

```text
ping
  |
  v
socket(AF_INET, SOCK_RAW, ...)
  |
  v
kernel 检查 CAP_NET_RAW
  |
  v
effective 里有 CAP_NET_RAW
  |
  v
允许
```

---

## 30. 示例二：没有 `CAP_NET_ADMIN`，不能改网络

配置：

```json
{
  "process": {
    "capabilities": {
      "bounding": ["CAP_NET_RAW"],
      "permitted": ["CAP_NET_RAW"],
      "effective": ["CAP_NET_RAW"]
    }
  }
}
```

容器内执行：

```bash
ip link add dummy0 type dummy
```

可能失败：

```text
RTNETLINK answers: Operation not permitted
```

原因是这个操作需要：

```text
CAP_NET_ADMIN
```

但当前：

```text
effective 里没有 CAP_NET_ADMIN
permitted 里没有 CAP_NET_ADMIN
bounding 里也没有 CAP_NET_ADMIN
```

所以失败。

---

## 31. 示例三：permitted 有，但 effective 没有

假设配置：

```json
{
  "process": {
    "capabilities": {
      "bounding": ["CAP_NET_ADMIN"],
      "permitted": ["CAP_NET_ADMIN"],
      "effective": []
    }
  }
}
```

含义是：

```text
这个进程被允许拥有 CAP_NET_ADMIN
但是当前没有启用 CAP_NET_ADMIN
```

这时候进程直接执行网络管理操作可能失败，因为内核检查的是当前 `effective`。

但是进程如果主动调用 capability API，把 `CAP_NET_ADMIN` 从 permitted 放到 effective，之后再执行，就可能成功。

这个配置表达的是：

```text
我允许你拿这个权限，但默认不激活。
```

这在普通容器里不常见，但在精细权限控制场景下有意义。

---

## 32. 示例四：bounding 没有，file capability 也救不了

假设容器里有一个程序 `/usr/bin/tool`，它被设置了 file capability：

```bash
setcap cap_net_admin+ep /usr/bin/tool
```

理论上执行这个程序时，它可能获得：

```text
CAP_NET_ADMIN
```

但是如果 OCI config 是：

```json
{
  "process": {
    "capabilities": {
      "bounding": ["CAP_NET_RAW"],
      "permitted": ["CAP_NET_RAW"],
      "effective": ["CAP_NET_RAW"]
    }
  }
}
```

这里 `bounding` 没有：

```text
CAP_NET_ADMIN
```

那么 `/usr/bin/tool` 即使带了 file capability，也不能突破 bounding set。

这就是 bounding 的价值：

```text
防止容器内某些二进制文件通过 file capability 获得 runtime 不希望给它的权限。
```

---

## 33. 示例五：容器里执行 iptables 为什么失败

容器内执行：

```bash
iptables -L
```

常见失败：

```text
iptables v1.8.x: can't initialize iptables table `filter': Permission denied
```

这通常需要：

```text
CAP_NET_ADMIN
```

如果 `config.json` 里没有：

```json
"effective": [
  "CAP_NET_ADMIN"
]
```

就会失败。

Kubernetes 里如果配置：

```yaml
securityContext:
  capabilities:
    add:
      - NET_ADMIN
```

最终会影响 OCI config，大概变成：

```json
"capabilities": {
  "bounding": [
    "CAP_NET_ADMIN",
    "...其他默认 capability..."
  ],
  "permitted": [
    "CAP_NET_ADMIN",
    "...其他默认 capability..."
  ],
  "effective": [
    "CAP_NET_ADMIN",
    "...其他默认 capability..."
  ]
}
```

这时容器内才可能执行网络管理相关操作。

---

## 34. 示例六：为什么 `CAP_SYS_ADMIN` 很危险

很多人调试容器时会说：

```yaml
securityContext:
  capabilities:
    add:
      - SYS_ADMIN
```

这通常对应：

```json
"effective": [
  "CAP_SYS_ADMIN"
]
```

`CAP_SYS_ADMIN` 是 Linux 里最“膨胀”的 capability 之一，很多系统级操作都挂在它下面。

它可能影响：

```text
mount
namespace 管理
部分 bpf/perf 历史操作
某些文件系统操作
设备相关操作
```

所以在容器里：

```text
CAP_SYS_ADMIN 接近半个 privileged
```

不应该随便给。

如果只是需要改路由、iptables、tc，通常应该考虑：

```text
CAP_NET_ADMIN
```

而不是直接给：

```text
CAP_SYS_ADMIN
```

---

## 35. 常见 capability 值完整列表

不同内核版本支持的 capability 集合会有差异，较新的内核支持 `CAP_PERFMON`、`CAP_BPF`、`CAP_CHECKPOINT_RESTORE`。

| Capability               | 作用简述                              |
| ------------------------ | ------------------------------------- |
| `CAP_CHOWN`              | 修改文件 UID/GID                      |
| `CAP_DAC_OVERRIDE`       | 绕过普通文件读写执行权限检查          |
| `CAP_DAC_READ_SEARCH`    | 绕过文件读权限、目录搜索权限          |
| `CAP_FOWNER`             | 绕过一些“必须是文件 owner”的检查      |
| `CAP_FSETID`             | 保留 setuid/setgid 位                 |
| `CAP_KILL`               | 向非同 UID 进程发送信号               |
| `CAP_SETGID`             | 修改 GID、设置 supplementary groups   |
| `CAP_SETUID`             | 修改 UID                              |
| `CAP_SETPCAP`            | 修改 capability 集合                  |
| `CAP_LINUX_IMMUTABLE`    | 设置 inode immutable/append-only 标志 |
| `CAP_NET_BIND_SERVICE`   | 绑定 1024 以下端口                    |
| `CAP_NET_BROADCAST`      | 历史保留，基本未使用                  |
| `CAP_NET_ADMIN`          | 网络管理：网卡、路由、iptables、tc 等 |
| `CAP_NET_RAW`            | 使用 raw socket、packet socket        |
| `CAP_IPC_LOCK`           | 锁定内存，mlock 等                    |
| `CAP_IPC_OWNER`          | 绕过 System V IPC owner 检查          |
| `CAP_SYS_MODULE`         | 加载/卸载内核模块                     |
| `CAP_SYS_RAWIO`          | 原始 I/O 操作，例如 ioperm/iopl       |
| `CAP_SYS_CHROOT`         | 使用 chroot                           |
| `CAP_SYS_PTRACE`         | ptrace 调试其他进程                   |
| `CAP_SYS_PACCT`          | 进程 accounting                       |
| `CAP_SYS_ADMIN`          | 大量系统管理操作，范围非常大          |
| `CAP_SYS_BOOT`           | reboot 系统                           |
| `CAP_SYS_NICE`           | 调整 nice、调度策略、CPU affinity 等  |
| `CAP_SYS_RESOURCE`       | 绕过资源限制                          |
| `CAP_SYS_TIME`           | 修改系统时间                          |
| `CAP_SYS_TTY_CONFIG`     | TTY 配置                              |
| `CAP_MKNOD`              | 使用 mknod 创建设备文件               |
| `CAP_LEASE`              | 建立文件 lease                        |
| `CAP_AUDIT_WRITE`        | 写 audit 日志                         |
| `CAP_AUDIT_CONTROL`      | 配置 audit 子系统                     |
| `CAP_SETFCAP`            | 设置文件 capability                   |
| `CAP_MAC_OVERRIDE`       | 覆盖 MAC 策略，主要用于 Smack         |
| `CAP_MAC_ADMIN`          | 配置 MAC 策略，主要用于 Smack         |
| `CAP_SYSLOG`             | 特权 syslog 操作                      |
| `CAP_WAKE_ALARM`         | 设置唤醒系统的 alarm                  |
| `CAP_BLOCK_SUSPEND`      | 阻止系统 suspend                      |
| `CAP_AUDIT_READ`         | 读取 audit 日志                       |
| `CAP_PERFMON`            | 使用特权 perf 性能监控                |
| `CAP_BPF`                | 使用特权 BPF 操作                     |
| `CAP_CHECKPOINT_RESTORE` | checkpoint/restore 相关操作           |

在 OCI `config.json` 里，这些值一般以字符串形式出现：

```json
"effective": [
  "CAP_NET_ADMIN",
  "CAP_NET_RAW",
  "CAP_SYS_CHROOT"
]
```

---

## 36. Docker / Kubernetes 默认不会给所有 capability

一个普通容器虽然容器内可能是 root：

```bash
id
# uid=0(root) gid=0(root)
```

但它不是完整宿主机 root。

因为 runtime 默认会丢掉很多危险 capability，例如：

```text
CAP_SYS_ADMIN
CAP_SYS_MODULE
CAP_SYS_TIME
CAP_SYS_RAWIO
CAP_SYS_PTRACE
CAP_BPF
CAP_CHECKPOINT_RESTORE
```

这就是为什么容器里的 root 不能随便：

```bash
mount ...
modprobe ...
date -s ...
bpftool prog load ...
```

因为 root 身份只是 UID=0，而真正的特权操作还要看 capability。

---

## 37. 和 privileged 容器的关系

Kubernetes 里：

```yaml
securityContext:
  privileged: true
```

或者 Docker：

```bash
docker run --privileged ...
```

通常会让容器获得更多 capability，甚至接近全量 capability，并放松设备、seccomp、AppArmor/SELinux 等限制。

普通 add capability：

```yaml
capabilities:
  add:
    - NET_ADMIN
```

是：

```text
只增加某几个 capability
```

而 privileged 是：

```text
大幅放开 capability + 设备 + 安全策略
```

所以建议优先使用：

```text
按需添加 capability
```

而不是直接 privileged。

---

## 38. 如何在容器内查看当前 capability

可以看当前进程的 capability：

```bash
cat /proc/self/status | grep Cap
```

可能看到：

```text
CapInh:  0000000000000000
CapPrm:  00000000a80425fb
CapEff:  00000000a80425fb
CapBnd:  00000000a80425fb
CapAmb:  0000000000000000
```

对应关系是：

| `/proc/self/status` | 含义        |
| ------------------- | ----------- |
| `CapPrm`            | permitted   |
| `CapEff`            | effective   |
| `CapBnd`            | bounding    |
| `CapInh`            | inheritable |
| `CapAmb`            | ambient     |

可以用工具解码：

```bash
capsh --decode=00000000a80425fb
```

或者：

```bash
getpcaps $$
```

---

## 39. 最关键的心智模型

### 39.1 OCI `config.json` 的心智模型

```text
OCI image = 容器的文件和默认元数据
OCI bundle = rootfs + config.json
config.json = 容器实例的运行说明书
OCI runtime = 按说明书创建隔离进程的执行器
Linux kernel = 真正提供 namespace/cgroup/mount/seccomp 的底座
```

更工程化一点：

```text
config.json 是 containerd/CRI-O 与 runc/crun/runsc/kata 之间的标准化交接文件。
```

完整链路：

```text
用户意图
  |
  |  docker run / Pod YAML
  v
上层容器管理器
  |
  |  Docker / kubelet / CRI
  v
中层 runtime manager
  |
  |  containerd / CRI-O
  |  负责：拉镜像、解压 rootfs、准备 snapshot、处理 volume、调用 CNI
  v
OCI bundle
  |
  |-- rootfs/
  |     容器文件系统
  |
  |-- config.json
        容器运行配置
  v
OCI runtime
  |
  |  runc / crun / runsc / kata
  |  负责：namespace、cgroup、mount、capability、seccomp、exec
  v
Linux kernel
  |
  |  namespace / cgroup / mount / netns / seccomp
  v
容器进程
```

### 39.2 capability 的心智模型

```text
effective：现在真正有的权限，内核权限检查主要看它
permitted：允许你启用的权限，effective 不能超过它
bounding：随进程继承，过滤 exec 时来自文件 permitted 集合的能力
```

压缩成一句话：

```text
bounding 决定最高天花板，permitted 决定当前可用库存，effective 决定当前是否真的生效。
```

放到 OCI 容器语境下：

```text
OCI config.json 的 capabilities 字段，就是 runtime 在启动容器 init 进程时，用来限制“容器内 root 到底有多少 root 能力”的配置。
```

所以容器安全不是简单看：

```bash
uid=0(root)
```

而是要看：

```text
namespace 隔离了什么
cgroup 限制了什么
seccomp 禁止了什么 syscall
capabilities 保留了哪些 root 权限碎片
bounding set 有没有锁死权限上限
```

---

## 40. 下一步学习建议

接着读 [runc 如何创建容器：从 `config.json` 到 rootfs 和挂载选项](../runc-container-lifecycle-and-mounts/)，观察运行时如何把 bundle 中的配置应用到 Linux 进程。

如果继续深入 OCI / runtime，建议按这个顺序：

```text
1. 手工创建一个 OCI bundle，用 runc spec 生成 config.json
2. 修改 process.args，观察启动进程变化
3. 修改 mounts，观察 /proc、/sys、bind mount 变化
4. 修改 linux.namespaces，理解是否共享 host namespace
5. 修改 linux.resources，观察 cgroup 文件变化
6. 修改 process.capabilities，观察 ping、iptables、ip link 的行为变化
7. 再学习 seccomp，理解 syscall 级别的限制
8. 最后结合 containerd shim、CRI、Kubernetes Pod sandbox 理解完整链路
```
