---
title: '容器中的 OverlayFS：分层挂载、Copy-up 与 Whiteout'
description: 从手工挂载出发，理解 OverlayFS 的 lowerdir、upperdir、workdir，以及 copy-up 与 whiteout。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: 'Linux Kernel Documentation: Overlay Filesystem'
    url: https://docs.kernel.org/filesystems/overlayfs.html
  - label: 'containerd overlayfs snapshotter source code'
    url: https://github.com/containerd/containerd/blob/v2.3.1/plugins/snapshots/overlay/overlay.go
    revision: 'v2.3.1'
  - label: 'containerd snapshotters documentation'
    url: https://github.com/containerd/containerd/blob/v2.3.1/docs/snapshotters/README.md
    revision: 'v2.3.1'
---

> 本文用手工挂载观察 `lowerdir`、`upperdir`、`workdir` 和挂载后的合并视图（merged），再把它们对应到容器镜像层和可写层。快照如何准备这些目录，见 [containerd 如何准备 rootfs：镜像拉取、解包与 OverlayFS 快照](../containerd-image-unpack/)。

---

## 1. 先给结论

OverlayFS 是 Linux 内核提供的一种 **联合挂载文件系统**，也可以叫 **union mount filesystem**。

它的核心能力是：

> 把一个或多个底层目录，和一个可写目录，组合成一个最终可见的目录。

最小模型如下：

```text
lowerdir  = 底层只读目录，通常是基础内容
upperdir  = 上层可写目录，保存新增、修改、删除标记
workdir   = OverlayFS 内部工作目录，必须和 upperdir 在同一个文件系统
merged    = 最终挂载出来给用户看的目录
```

手工挂载命令类似：

```bash
mount -t overlay overlay \
  -o lowerdir=/lower,upperdir=/upper,workdir=/work \
  /merged
```

挂载完成后，你访问 `/merged`，看到的是：

```text
/merged = /upper 覆盖 /lower 之后的结果
```

图示：

```text
             read / write
                 |
                 v
             /merged
                 |
        +--------+--------+
        |                 |
    /upper            /lower
  writable          read-only-ish
```

在容器场景中，可以先粗略理解为：

```text
镜像层 layer  -> lowerdir
容器可写层    -> upperdir
内部临时工作区 -> workdir
容器看到的根目录 -> merged rootfs
```

---

## 2. 为什么需要 OverlayFS

假设有一个镜像 `nginx:latest`，里面有完整的 rootfs：

```text
/bin
/etc
/usr
/var
...
```

如果启动 100 个 nginx 容器，最笨的方式是：

```text
复制 100 份完整 rootfs
```

这会带来两个问题：

1. 浪费磁盘空间；
2. 启动慢，因为需要复制大量文件。

OverlayFS 的思路是：

```text
镜像内容只存一份，多个容器共享；
每个容器只保存自己的改动。
```

所以 100 个容器可以共享同一组只读镜像层：

```text
                         image lower layers
                               |
        +----------------------+----------------------+
        |                      |                      |
 container A upperdir   container B upperdir   container C upperdir
```

每个容器看到的 `/` 都像是完整 rootfs，但实际只有自己改动的部分写进自己的 `upperdir`。

这就是容器镜像分层和写时复制的基础。

---

## 3. 四个核心目录：lowerdir / upperdir / workdir / merged

### 3.1 lowerdir：底层目录

`lowerdir` 是底层目录。

特点：

```text
通常只读
可以有一个，也可以有多个
提供基础文件内容
被 upperdir 覆盖
```

比如：

```text
/lower
├── etc
│   └── os-release
├── bin
│   └── sh
└── app
    └── main
```

挂载后，如果 `upperdir` 里没有同名文件，那么 `/merged` 里会看到 lowerdir 的内容：

```text
/merged/etc/os-release  -> 实际来自 /lower/etc/os-release
/merged/bin/sh          -> 实际来自 /lower/bin/sh
```

在容器里，镜像 layer 展开后的只读快照通常会成为 lowerdir。

---

### 3.2 upperdir：上层可写目录

`upperdir` 是可写层。

特点：

```text
保存新增文件
保存修改后的文件
保存删除标记 whiteout
优先级高于 lowerdir
```

如果 lowerdir 和 upperdir 里都有同名文件：

```text
/lower/etc/config
/upper/etc/config
```

那么 `/merged/etc/config` 看到的是 upperdir 的版本：

```text
/merged/etc/config -> /upper/etc/config
```

这叫：

```text
upper wins
```

也就是：

> 上层覆盖下层。

容器中，容器运行过程中创建和修改的文件，通常都会落到容器自己的 upperdir 中。

---

### 3.3 workdir：OverlayFS 内部工作目录

`workdir` 是 OverlayFS 内部使用的工作目录。

特点：

```text
必须存在
必须为空
必须和 upperdir 在同一个文件系统
不是给用户直接读写数据用的
用于 OverlayFS 完成 copy_up、rename、whiteout 等内部操作
```

手工挂载时必须提供：

```bash
mount -t overlay overlay \
  -o lowerdir=/lower,upperdir=/upper,workdir=/work \
  /merged
```

你可以把 `workdir` 理解成 OverlayFS 的“事务工作区”或“临时中转区”。

它不是容器最终看到的目录，也不是用户数据目录。

在容器运行时里，你一般不需要关心它的内容，只需要知道：

```text
upperdir 负责保存最终变化
workdir 负责配合内核完成安全、原子的内部操作
```

---

### 3.4 merged：最终看到的目录

`merged` 是最终挂载点。

比如：

```bash
mount -t overlay overlay \
  -o lowerdir=/tmp/ovl/lower,upperdir=/tmp/ovl/upper,workdir=/tmp/ovl/work \
  /tmp/ovl/merged
```

那么你访问：

```bash
ls /tmp/ovl/merged
```

看到的是 upperdir 和 lowerdir 合成后的结果。

在容器里，`merged` 通常就对应容器进程看到的 rootfs：

```text
/run/containerd/io.containerd.runtime.v2.task/k8s.io/<container-id>/rootfs
```

或者 Docker 里常见的：

```text
/var/lib/docker/overlay2/<id>/merged
```

containerd 自己的 overlayfs snapshotter 不一定长期保留一个叫 `merged` 的目录；它更常见的是返回 overlay mount 参数，然后在 runtime bundle 的 `rootfs` 位置完成挂载。

---

## 4. 一个最小手工实验

你可以在 Linux VM 里执行下面实验。Mac 原生不支持 Linux OverlayFS，建议在 Linux VM、Ubuntu、Debian、CentOS、Kind 节点或容器特权环境里做。

### 4.1 准备目录

```bash
sudo mkdir -p /tmp/ovl/{lower,upper,work,merged}
```

创建 lowerdir 的基础文件：

```bash
echo "from lower" | sudo tee /tmp/ovl/lower/a.txt
echo "lower config" | sudo tee /tmp/ovl/lower/config.txt
sudo mkdir -p /tmp/ovl/lower/etc
echo "VERSION=lower" | sudo tee /tmp/ovl/lower/etc/os-release
```

当前结构：

```text
/tmp/ovl
├── lower
│   ├── a.txt
│   ├── config.txt
│   └── etc
│       └── os-release
├── upper
├── work
└── merged
```

### 4.2 挂载 OverlayFS

```bash
sudo mount -t overlay overlay \
  -o lowerdir=/tmp/ovl/lower,upperdir=/tmp/ovl/upper,workdir=/tmp/ovl/work \
  /tmp/ovl/merged
```

查看：

```bash
ls -R /tmp/ovl/merged
cat /tmp/ovl/merged/a.txt
cat /tmp/ovl/merged/etc/os-release
```

你会看到 lowerdir 的内容出现在 merged 里。

---

## 5. 读文件：优先 upper，再 lower

现在还没有 upper 内容：

```text
upper: empty
lower: a.txt, config.txt, etc/os-release
```

读取：

```bash
cat /tmp/ovl/merged/a.txt
```

路径解析大概是：

```text
lookup /merged/a.txt
  -> upper/a.txt 不存在
  -> lower/a.txt 存在
  -> 返回 lower/a.txt
```

图示：

```text
read /merged/a.txt
       |
       v
check /upper/a.txt  -- not found
       |
       v
check /lower/a.txt  -- found
       |
       v
return lower content
```

---

## 6. 新建文件：直接写入 upperdir

在 merged 中创建新文件：

```bash
echo "new file" | sudo tee /tmp/ovl/merged/new.txt
```

查看 upperdir：

```bash
ls /tmp/ovl/upper
cat /tmp/ovl/upper/new.txt
```

你会发现：

```text
/tmp/ovl/upper/new.txt
```

真实存在。

也就是说：

```text
write /merged/new.txt
  -> create /upper/new.txt
```

lowerdir 不会被修改。

---

## 7. 修改 lowerdir 中已有文件：copy_up

现在修改 lowerdir 里已有的文件：

```bash
echo "modified from merged" | sudo tee /tmp/ovl/merged/a.txt
```

这时发生了一个重要动作：

```text
copy_up
```

也就是：

```text
1. 原始文件在 lowerdir 中
2. 用户要通过 merged 修改它
3. OverlayFS 不能改 lowerdir
4. 所以先把 lowerdir 的文件复制到 upperdir
5. 然后修改 upperdir 的副本
```

图示：

```text
before write:

/merged/a.txt
  -> /lower/a.txt

write /merged/a.txt
  -> copy /lower/a.txt to /upper/a.txt
  -> modify /upper/a.txt

after write:

/merged/a.txt
  -> /upper/a.txt
```

查看：

```bash
cat /tmp/ovl/lower/a.txt
cat /tmp/ovl/upper/a.txt
cat /tmp/ovl/merged/a.txt
```

你会看到：

```text
lower/a.txt  仍然是旧内容
upper/a.txt  是新内容
merged/a.txt 显示新内容
```

这就是容器文件系统里的写时复制：

```text
copy-on-write
```

---

## 8. 删除 lowerdir 中的文件：whiteout

现在删除一个来自 lowerdir 的文件：

```bash
sudo rm /tmp/ovl/merged/config.txt
```

问题来了：

```text
config.txt 实际在 lowerdir 中
lowerdir 不能被修改
那么怎么让 /merged/config.txt 看起来被删除了？
```

答案是：

```text
在 upperdir 里创建一个删除标记，叫 whiteout。
```

whiteout 的含义是：

```text
虽然 lowerdir 里有这个文件，
但 upperdir 声明这个名字已经被删除，
所以 merged 里不要显示它。
```

逻辑图：

```text
lower/config.txt exists
upper/config.txt has whiteout marker

lookup /merged/config.txt
  -> upper says: this name is whiteout
  -> hide lower/config.txt
  -> return not found
```

所以：

```bash
ls /tmp/ovl/lower/config.txt
ls /tmp/ovl/merged/config.txt
```

你会看到 lowerdir 里还在，但 merged 中已经不可见。

在真实实现上，whiteout 可能表现为特殊字符设备，也可能表现为带有 overlay xattr 的零长度文件，具体取决于内核和挂载选项。

---

## 9. 目录合并：不是简单覆盖

对于普通文件：

```text
upper 有同名文件 -> upper 覆盖 lower
```

对于目录：

```text
upper 和 lower 都有同名目录 -> 合并目录内容
```

例如：

```text
/lower/etc
├── os-release
└── hosts

/upper/etc
└── app.conf
```

那么：

```text
/merged/etc
├── os-release   # from lower
├── hosts        # from lower
└── app.conf     # from upper
```

图示：

```text
/merged/etc = merge(/upper/etc, /lower/etc)
```

如果 upper 里有同名文件，则 upper 优先：

```text
/lower/etc/os-release
/upper/etc/os-release

/merged/etc/os-release -> /upper/etc/os-release
```

---

## 10. opaque directory：整个目录屏蔽 lower

有时候不是删除一个文件，而是希望 upper 中某个目录完全遮住 lower 中同名目录。

这时会用到：

```text
opaque directory
```

含义是：

```text
upper 中这个目录是不透明的；
不要再把 lower 中同名目录的内容合并进来。
```

例如：

```text
/lower/dir
├── a
└── b

/upper/dir  marked as opaque
└── c
```

最终：

```text
/merged/dir
└── c
```

而不是：

```text
/merged/dir
├── a
├── b
└── c
```

在容器镜像 layer 中，删除目录或者替换目录时会涉及类似语义。

---

## 11. 多个 lowerdir：容器镜像分层的关键

OverlayFS 支持多个 lowerdir：

```bash
mount -t overlay overlay \
  -o lowerdir=/lower1:/lower2:/lower3,upperdir=/upper,workdir=/work \
  /merged
```

多个 lowerdir 的关系可以理解成：

```text
/lower1 优先级最高
/lower2 次之
/lower3 最底层
```

也就是：

```text
/merged
  -> upperdir
  -> lower1
  -> lower2
  -> lower3
```

图示：

```text
              /merged
                 |
              /upper
                 |
              /lower1   top lower
                 |
              /lower2
                 |
              /lower3   bottom lower
```

这和容器镜像 layer 非常像。

假设一个镜像有三层：

```text
layer0: base OS
layer1: install nginx
layer2: copy app files
```

那么运行容器时，容器 active snapshot 可以类似这样挂载：

```text
upperdir = container writable layer
lowerdir = layer2:layer1:layer0
workdir  = container work dir
merged   = container rootfs
```

注意 lowerdir 的顺序通常是：

```text
越新的镜像层越靠左，越旧的镜像层越靠右。
```

因为查找时需要先看到最新层的内容。

---

## 12. OverlayFS 和容器镜像 layer 的关系

容器镜像是分层的。

例如：

```text
image rootfs:
  layer0 = ubuntu base
  layer1 = apt install curl
  layer2 = copy app
```

containerd unpack 后，会把这些 layer 转成 snapshotter 里的 committed snapshots：

```text
committed snapshot S0 = layer0
committed snapshot S1 = layer0 + layer1
committed snapshot S2 = layer0 + layer1 + layer2
```

创建容器时，会基于镜像最顶层 committed snapshot 创建一个 active snapshot：

```text
container active snapshot
  parent = S2
  upperdir = container writable fs
  workdir  = container overlay workdir
```

最终 overlay mount 信息类似：

```text
lowerdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/12/fs:
         /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/11/fs:
         /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/10/fs
upperdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/20/fs
workdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/20/work
```

图示：

```text
container rootfs
     |
     v
overlay mount
     |
     +-- upperdir: snapshots/20/fs       # 容器自己的写入
     |
     +-- workdir:  snapshots/20/work     # overlay 内部工作区
     |
     +-- lowerdir: snapshots/12/fs       # 镜像最上层
     |            snapshots/11/fs
     |            snapshots/10/fs        # 镜像最底层
```

所以容器中执行：

```bash
echo hello > /tmp/a.txt
```

大致会落到：

```text
snapshots/20/fs/tmp/a.txt
```

容器中修改镜像已有文件：

```bash
echo changed > /etc/nginx/nginx.conf
```

大致是：

```text
copy lowerdir 中的 /etc/nginx/nginx.conf
到 upperdir 中的 /etc/nginx/nginx.conf
然后修改 upperdir 的副本
```

容器中删除镜像已有文件：

```bash
rm /etc/nginx/nginx.conf
```

大致是：

```text
在 upperdir 中创建 whiteout
让 merged rootfs 中看不到 lowerdir 的该文件
```

---

## 13. containerd overlayfs snapshotter 中的真实目录

containerd overlayfs snapshotter 默认数据目录通常是：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
```

里面常见：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
├── metadata.db
└── snapshots/
    ├── 10/
    │   └── fs/
    ├── 11/
    │   └── fs/
    ├── 12/
    │   └── fs/
    └── 20/
        ├── fs/
        └── work/
```

解释：

```text
metadata.db
  保存 snapshot key/name 到内部数字 ID 的映射

snapshots/<id>/fs
  对 containerd overlay snapshotter 来说，通常就是该 snapshot 的 upperPath

snapshots/<id>/work
  active snapshot 使用的 overlay workdir
```

containerd overlay snapshotter 生成 mount 信息时，大致逻辑是：

```go
if snapshot has no parent {
    return bind mount snapshots/<id>/fs
}

if snapshot is active {
    options += "workdir=snapshots/<id>/work"
    options += "upperdir=snapshots/<id>/fs"
}

parentPaths := []string{
    "snapshots/<parent-id-1>/fs",
    "snapshots/<parent-id-2>/fs",
    "snapshots/<parent-id-3>/fs",
}

options += "lowerdir=" + strings.Join(parentPaths, ":")

return mount.Mount{
    Type: "overlay",
    Source: "overlay",
    Options: options,
}
```

这里的关键点是：

```text
containerd 的 snapshots/<id>/fs 不一定永远只表示 upperdir；
它更准确地说是该 snapshot 的文件变化目录。

当这个 snapshot 被其他 snapshot 作为 parent 时，
它的 fs 目录就会出现在别人的 lowerdir 中。
```

也就是说：

```text
同一个 snapshots/<id>/fs：
  对自己来说，是自己的变化目录；
  对 child active snapshot 来说，是 lowerdir 的一部分。
```

---

## 14. image committed snapshot 和 container active snapshot

### 14.1 image committed snapshot

镜像 unpack 后得到的是 committed snapshot。

特点：

```text
只读
可共享
来自镜像 layer
多个容器可以复用
```

图示：

```text
image committed snapshots:

S0: base
 |
 v
S1: base + install packages
 |
 v
S2: base + install packages + app files
```

### 14.2 container active snapshot

创建容器时，containerd 会基于镜像最顶层 snapshot 创建 active snapshot。

特点：

```text
可写
属于某个容器
保存容器运行期间的改动
parent 是 image top committed snapshot
```

图示：

```text
image top snapshot S2
        |
        v
container active snapshot C0
        |
        v
upperdir/workdir for container
```

多个容器共享镜像层，但各自有自己的 active snapshot：

```text
                 image S2
                    |
       +------------+------------+
       |                         |
container A active          container B active
upperdir A                  upperdir B
```

---

## 15. 从容器视角理解读写删除

假设容器 rootfs 的 overlay 结构是：

```text
upperdir = container writable layer
lowerdir = image layer2:image layer1:image layer0
merged   = container /
```

### 15.1 读取文件

容器里：

```bash
cat /etc/os-release
```

查找顺序：

```text
upperdir/etc/os-release
  -> lower layer2/etc/os-release
  -> lower layer1/etc/os-release
  -> lower layer0/etc/os-release
```

找到第一个匹配的就返回。

---

### 15.2 新建文件

容器里：

```bash
echo hello > /tmp/hello.txt
```

实际：

```text
upperdir/tmp/hello.txt
```

---

### 15.3 修改镜像已有文件

容器里：

```bash
echo changed >> /etc/profile
```

实际：

```text
copy lowerdir/etc/profile -> upperdir/etc/profile
modify upperdir/etc/profile
```

---

### 15.4 删除镜像已有文件

容器里：

```bash
rm /bin/some-file
```

实际：

```text
create whiteout in upperdir/bin/
hide lowerdir/bin/some-file
```

---

## 16. 为什么 lowerdir 一般只读

OverlayFS 不是要求 lowerdir 物理上一定只读，但在容器场景里，lowerdir 通常被当成只读层使用。

原因是：

```text
镜像层需要可复用
多个容器共享同一份镜像层
如果某个容器能修改 lowerdir，会影响其他容器
```

所以容器运行时的设计是：

```text
镜像层不可变
容器改动进入自己的可写层
```

这保证了：

```text
同一个镜像启动多个容器，互不污染。
```

---

## 17. 为什么需要 workdir 和 upperdir 在同一个文件系统

OverlayFS 要在 upperdir 和 workdir 之间执行一些内部操作。

这些操作通常需要依赖同一个底层文件系统的语义，比如 rename、临时文件转换、copy_up 过程中的中间状态等。

因此内核要求：

```text
workdir 必须是空目录
workdir 必须和 upperdir 在同一个文件系统
```

错误示例：

```text
upperdir 在 /data1
workdir  在 /data2
```

如果 `/data1` 和 `/data2` 是不同文件系统，挂载可能失败。

正确示例：

```text
/data/upper
/data/work
```

其中 `/data/upper` 和 `/data/work` 位于同一个文件系统下。

---

## 18. OverlayFS 和普通 bind mount 的区别

### bind mount

bind mount 是把一个已有目录挂到另一个位置：

```bash
mount --bind /src /dst
```

它没有分层语义。

```text
/dst 就是 /src
写 /dst 等于写 /src
```

### overlay mount

overlay mount 是把多个目录合成一个新视图：

```bash
mount -t overlay overlay \
  -o lowerdir=/lower,upperdir=/upper,workdir=/work \
  /merged
```

它有分层语义：

```text
读：upper 优先，然后 lower
写：写入 upper
删：upper 记录 whiteout
```

对比：

| 机制          | 是否分层 | 是否 copy-on-write | 是否需要 upper/lower/work |
| ------------- | -------: | -----------------: | ------------------------: |
| bind mount    |       否 |                 否 |                        否 |
| overlay mount |       是 |                 是 |                        是 |

---

## 19. OverlayFS 和 volume 的区别

容器中常见两类存储：

```text
1. 容器 rootfs 的 overlay 可写层
2. 用户显式挂载的 volume / bind mount
```

它们不是一回事。

### rootfs overlay upperdir

```text
属于容器 rootfs
生命周期通常跟容器相关
删除容器后可能被清理
适合保存容器运行时的临时改动
```

### volume / bind mount

```text
显式挂载进容器
通常用于持久化数据
生命周期可以独立于容器
可能来自宿主机目录、云盘、PVC、CSI volume
```

例如容器里：

```text
/etc/nginx/nginx.conf
```

如果没有额外挂载 volume，修改它通常进入 overlay upperdir。

但如果你把 volume 挂到：

```text
/data
```

那么写：

```bash
echo hello > /data/a.txt
```

通常写入的是 volume，而不是 rootfs overlay upperdir。

---

## 20. Docker / containerd 中如何观察

### 20.1 Docker overlay2

Docker 常见目录：

```text
/var/lib/docker/overlay2/
```

某个容器或 layer 下可能看到：

```text
/var/lib/docker/overlay2/<id>/diff
/var/lib/docker/overlay2/<id>/work
/var/lib/docker/overlay2/<id>/merged
/var/lib/docker/overlay2/<id>/lower
```

其中：

```text
diff   类似 upperdir 或 layer diff 内容
work   OverlayFS workdir
merged 最终挂载点
lower  记录 lowerdir 链接
```

### 20.2 containerd overlayfs snapshotter

containerd 常见目录：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
```

查看：

```bash
sudo tree -L 3 /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs
```

查看当前 mount：

```bash
mount | grep overlay
```

或者：

```bash
findmnt -t overlay
```

你可能看到类似：

```text
overlay on /run/containerd/io.containerd.runtime.v2.task/k8s.io/<id>/rootfs type overlay \
  (rw,lowerdir=...,upperdir=...,workdir=...)
```

---

## 21. 和 containerd pull / unpack / snapshotter 的关系

把之前学习的 containerd 链路放进来：

```text
pull
  -> content store 保存 manifest/config/compressed layers

unpack
  -> 读取 layer blob
  -> 解压 tar diff
  -> apply 到 snapshotter
  -> 生成 committed snapshots

container create
  -> 基于 image top committed snapshot
  -> 创建 container active snapshot

container start
  -> overlayfs mount
  -> runc 看到 rootfs
```

OverlayFS 参与的是：

```text
snapshotter -> rootfs mount
```

不是：

```text
registry download
content store blob 存储
```

所以可以这样定位：

```text
content store 管 OCI blobs
snapshotter 管 rootfs snapshots
overlayfs 管多个目录如何合成一个 rootfs 视图
```

---

## 22. 和 Nydus 的关系

OverlayFS snapshotter 是传统 eager 模式：

```text
pull layer blob
  -> unpack 全量解压
  -> apply 到本地 snapshot
  -> overlayfs 组合 rootfs
```

Nydus 的思路不同：

```text
不一定把所有文件完整解压到本地
通过特殊镜像格式和 lazy pulling
按需读取文件数据
```

所以在你理解 Dragonfly / Nydus 时，可以这样分层：

```text
OverlayFS:
  Linux 内核提供的联合挂载能力
  负责把 lowerdir + upperdir + workdir 组合成 merged rootfs

containerd overlayfs snapshotter:
  用 OverlayFS 实现 image snapshot 和 container writable snapshot

Nydus snapshotter:
  替代传统 overlayfs snapshotter 的 rootfs materialization 路径
  更强调 lazy loading / 按需加载
```

---

## 23. 常见误区

### 误区 1：upperdir 是最终 rootfs

不准确。

```text
upperdir 只是可写变化层；
merged 才是最终看到的完整 rootfs。
```

---

### 误区 2：lowerdir 被修改了

通常不会。

修改 lowerdir 中已有文件时，OverlayFS 会 copy_up 到 upperdir，然后修改 upperdir 的副本。

---

### 误区 3：删除 lowerdir 文件就是把 lowerdir 文件删了

不是。

删除 lowerdir 文件时，OverlayFS 通常在 upperdir 里创建 whiteout，隐藏 lowerdir 中的文件。

---

### 误区 4：workdir 是缓存目录

不准确。

workdir 是 OverlayFS 内部工作目录，不应该当成业务缓存或用户数据目录。

---

### 误区 5：容器所有写入都进 upperdir

不一定。

容器 rootfs 中没有被 volume 覆盖的路径，写入通常进入 upperdir。

但如果某个路径挂载了 volume、bind mount、tmpfs，那么写入会进入对应挂载，而不是 rootfs overlay upperdir。

---

## 24. 一句话总结

OverlayFS 的本质是：

> 用一个可写 upperdir 覆盖一个或多个 lowerdir，最终在 merged 挂载点提供一个统一的文件系统视图；读的时候 upper 优先，写的时候进入 upper，删除 lower 内容时用 whiteout 隐藏。

放到容器里就是：

> 镜像层作为 lowerdir，容器可写层作为 upperdir，workdir 供内核内部使用，最终挂载出来的 merged/rootfs 交给 runc 作为容器根文件系统。

---

## 25. 建议你亲手验证的实验顺序

建议按下面顺序做一遍：

```text
1. 手工创建 lower/upper/work/merged
2. mount -t overlay
3. 从 merged 读取 lower 文件
4. 在 merged 新建文件，观察 upper
5. 在 merged 修改 lower 文件，观察 copy_up
6. 在 merged 删除 lower 文件，理解 whiteout
7. 创建多个 lowerdir，理解 layer 顺序
8. 用 mount / findmnt 观察真实容器的 overlay mount 参数
9. 对照 containerd snapshots/<id>/fs 和 snapshots/<id>/work
10. 回到 containerd unpack / snapshotter 链路中理解 committed snapshot 与 active snapshot
```
