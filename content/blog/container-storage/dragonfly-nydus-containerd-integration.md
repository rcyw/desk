---
title: 'Dragonfly 与 Nydus 如何接入 containerd：镜像拉取与 Snapshotter'
description: 沿 containerd 的拉取与解包路径，定位 Dragonfly 与 Nydus 的接入点和各版本的配置。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: 'containerd · CRI configuration'
    url: https://github.com/containerd/containerd/blob/v2.3.1/docs/cri/config.md
    revision: 'v2.3.1'
  - label: 'containerd 官方文档'
    url: https://containerd.io/docs/
  - label: 'containerd content flow 文档'
    url: https://github.com/containerd/containerd/blob/v2.3.1/docs/content-flow.md
    revision: 'v2.3.1'
  - label: 'containerd snapshotters 文档'
    url: https://containerd.io/docs/2.2/snapshotters/readme/
    revision: '2.2'
  - label: 'containerd hosts.toml registry 配置文档'
    url: https://github.com/containerd/containerd/blob/v2.3.1/docs/hosts.md
    revision: 'v2.3.1'
  - label: 'containerd CRI registry 配置文档'
    url: https://github.com/containerd/containerd/blob/v2.3.1/docs/cri/registry.md
    revision: 'v2.3.1'
  - label: 'containerd overlayfs snapshotter Go package'
    url: https://pkg.go.dev/github.com/containerd/containerd/snapshots/overlay
  - label: 'Dragonfly 官方文档'
    url: https://d7y.io/docs/
  - label: 'Dragonfly containerd 集成文档'
    url: https://d7y.io/docs/operations/integrations/container-runtime/containerd/
  - label: 'Dragonfly / Nydus 集成文档'
    url: https://d7y.io/docs/operations/integrations/container-runtime/nydus/
  - label: 'nydus-snapshotter GitHub 仓库'
    url: https://github.com/containerd/nydus-snapshotter
  - label: 'Nydus 官方站点'
    url: https://nydus.dev/
  - label: 'Dragonfly image-service / Nydus containerd 环境文档'
    url: https://github.com/dragonflyoss/nydus/blob/master/docs/containerd-env-setup.md
  - label: 'stargz-snapshotter 作为另一个 lazy pulling snapshotter 对照'
    url: https://github.com/containerd/stargz-snapshotter
---

> 本文沿着 containerd 的镜像拉取和解包路径，说明 Dragonfly 接入镜像下载的位置，以及 Nydus 如何通过 snapshotter 提供容器 rootfs。两者的用途见 [Dragonfly 与 Nydus：镜像分发加速与容器启动加速](../dragonfly-nydus-image-acceleration/)。

---

## 0. 先给结论

containerd 里要区分三件事：

```text
1. image / content
   解决：镜像内容从 registry 下载到本地
   关键：resolver / fetcher / manifest / config / layer / content store / digest

2. snapshot / rootfs
   解决：把镜像 layer 变成可挂载的容器文件系统
   关键：snapshotter / unpack / overlayfs / lowerdir / upperdir / workdir

3. runtime / process
   解决：拿到 rootfs 和 OCI runtime spec 后启动容器进程
   关键：containerd-shim / runc / config.json / namespace / cgroup / execve
```

一句话：

```text
containerd pull 把 OCI blobs 拉进 content store；
snapshotter 把这些 blobs 变成可挂载 rootfs；
overlayfs snapshotter 通过 unpack + overlayfs 生成 rootfs；
Dragonfly 让 blob / chunk 下载走 P2P；
Nydus 让 rootfs 可以 lazy mount、按需读取；
runc 最终只拿 rootfs + OCI runtime spec 启动进程。
```

---

## 1. containerd 在 Kubernetes 中的位置

Kubernetes 创建 Pod 时，大致链路如下：

```text
kubectl apply
    |
    v
kube-apiserver
    |
    v
kubelet
    |
    | CRI gRPC
    | - PullImage
    | - CreateContainer
    | - StartContainer
    v
containerd CRI plugin
    |
    | containerd internal APIs
    v
containerd core
    |
    +--> image pull / content store
    |
    +--> snapshotter / rootfs
    |
    +--> runtime shim / runc
```

更细一点：

```text
Pod 被调度到某个 Node
        |
        v
kubelet 发现本机没有镜像
        |
        | ImageService.PullImage
        v
containerd CRI plugin
        |
        | resolve + fetch + store
        v
content store
        |
        | unpack
        v
snapshotter
        |
        | CreateContainer
        v
containerd-shim-runc-v2
        |
        v
runc
        |
        v
container process
```

这里有两个容易混淆的点：

```text
PullImage 阶段：
  主要负责下载镜像内容，并通常完成 unpack。

CreateContainer 阶段：
  基于已经 unpack 好的 image snapshot，创建这个容器自己的 writable snapshot。

StartContainer 阶段：
  通过 shim / runc 真正启动容器进程。
```

---

## 2. containerd 拉取镜像时到底发生了什么

以镜像为例：

```bash
docker.io/library/nginx:latest
```

这个 reference 可以拆成：

```text
registry: docker.io
repo:     library/nginx
tag:      latest
```

containerd 拉镜像时不是直接下载一个大文件，而是按 OCI Distribution / Registry API 获取一组 descriptor 和 blobs。

整体流程：

```text
containerd Pull("docker.io/library/nginx:latest")
        |
        v
resolver.Resolve()
        |
        | tag -> digest
        v
target descriptor
        |
        v
fetcher.Fetch()
        |
        +--> fetch index or manifest
        |
        +--> fetch config blob
        |
        +--> fetch layer blobs
        |
        v
content store
        |
        v
image metadata
        |
        v
unpack to snapshotter
```

更形象一点：

```text
docker.io/library/nginx:latest
        |
        | resolve
        v
sha256:<index-or-manifest-digest>
        |
        | fetch manifest / index
        v
manifest
 ├── config digest
 ├── layer digest 1
 ├── layer digest 2
 └── layer digest 3
        |
        | fetch blobs
        v
content store
```

如果返回的是 multi-arch image index，也就是常说的 manifest list，那么 containerd 还要根据平台选择具体 manifest：

```text
OCI Image Index
 ├── linux/amd64  -> manifest A
 ├── linux/arm64  -> manifest B
 └── linux/arm/v7 -> manifest C
```

所以在 Mac ARM、Linux amd64、Kubernetes 节点混合架构场景下，平台选择非常关键。

---

## 3. resolver / fetcher / descriptor 是什么

### 3.1 descriptor

OCI 里经常看到 descriptor，它可以理解成“一个内容对象的索引信息”：

```json
{
  "mediaType": "application/vnd.oci.image.manifest.v1+json",
  "digest": "sha256:...",
  "size": 1234
}
```

descriptor 至少说明三件事：

```text
mediaType:
  这个 blob 是什么类型，比如 image index、manifest、config、layer。

digest:
  这个 blob 的内容地址。

size:
  这个 blob 的大小。
```

### 3.2 resolver

resolver 解决的是：

```text
一个镜像名字 / tag 到底对应哪个 digest？
```

例如：

```text
nginx:latest
    |
    | resolve
    v
sha256:abc...
```

这一步可能会访问：

```text
GET /v2/library/nginx/manifests/latest
```

### 3.3 fetcher

fetcher 解决的是：

```text
给我一个 descriptor，我去把对应 blob 下载回来。
```

例如：

```text
descriptor.digest = sha256:layer1...
        |
        v
GET /v2/library/nginx/blobs/sha256:layer1...
```

### 3.4 resolver 和 fetcher 的关系

```text
resolver:
  name/tag -> descriptor

fetcher:
  descriptor -> content bytes
```

---

## 4. manifest / config / layer 分别是什么

一个 OCI image manifest 大概长这样：

```json
{
  "schemaVersion": 2,
  "mediaType": "application/vnd.oci.image.manifest.v1+json",
  "config": {
    "mediaType": "application/vnd.oci.image.config.v1+json",
    "digest": "sha256:config...",
    "size": 7023
  },
  "layers": [
    {
      "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
      "digest": "sha256:layer1...",
      "size": 32654
    },
    {
      "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
      "digest": "sha256:layer2...",
      "size": 16724
    }
  ]
}
```

可以这样理解：

```text
manifest:
  镜像的目录。
  说明这个镜像由哪个 config 和哪些 layer 组成。

config:
  镜像运行配置和 rootfs diff_ids。
  包括 Env、Entrypoint、Cmd、WorkingDir、User、History、RootFS 等。

layer:
  文件系统差异包。
  通常是 tar.gz / tar.zstd。
```

重要区别：

```text
manifest 是“镜像结构说明”
config 是“镜像运行和 rootfs 元数据”
layer 是“真正的文件系统差异内容”
```

---

## 5. content store 是什么

content store 是 containerd 本地保存 OCI blobs 的地方。

可以理解成：

```text
containerd 本地的 OCI blob 仓库
```

典型路径：

```bash
/var/lib/containerd/io.containerd.content.v1.content/
```

常见目录结构：

```text
/var/lib/containerd/io.containerd.content.v1.content/
├── blobs/
│   └── sha256/
│       ├── <manifest-digest>
│       ├── <config-digest>
│       ├── <layer1-compressed-digest>
│       ├── <layer2-compressed-digest>
│       └── <layer3-compressed-digest>
└── ingest/
    └── ...
```

注意：content store 保存的是“内容 blob”，不是最终 rootfs。

你可以用这些命令观察：

```bash
sudo ctr -n k8s.io content ls

sudo ls -lh /var/lib/containerd/io.containerd.content.v1.content/blobs/sha256
```

查看某个 content：

```bash
sudo ctr -n k8s.io content get sha256:<digest> | head
```

对于 manifest / config，它们是 JSON，可以直接看。

对于 layer，它通常是压缩 tar，不适合直接 cat。

---

## 6. content-addressable storage 是什么

content store 的核心思想是：

```text
内容决定地址。
地址就是内容的 digest。
```

也就是：

```text
digest = sha256(content)
```

所以 containerd 不是按下面这种名字保存：

```text
nginx-layer-1.tar.gz
```

而是按 digest 保存：

```text
sha256:9f21...
```

好处：

```text
1. 去重
   多个镜像共享相同 layer，只需要存一份。

2. 校验
   下载回来后重新计算 sha256，必须和 descriptor.digest 一致。

3. 引用稳定
   只要内容不变，digest 就不变。

4. 安全
   registry / mirror / P2P 系统即使参与传输，也不能随便篡改内容。
```

这也是为什么 Dragonfly 可以作为 P2P 加速层：

```text
containerd 要的是 sha256:xxx；
Dragonfly 最终必须返回相同内容；
containerd 仍然可以用 digest 校验。
```

---

## 7. digest / diffID / chainID

这一节非常关键。

### 7.1 digest：压缩 blob 的 digest

manifest 里的 layer digest 通常对应压缩后的 layer：

```text
layer.tar.gz -> sha256:<compressed-digest>
```

manifest 中：

```json
{
  "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
  "digest": "sha256:aaa...",
  "size": 123456
}
```

这个 digest 指向 content store 中的压缩 layer blob。

### 7.2 diffID：未压缩 layer 的 digest

config 里的 rootfs.diff_ids 对应未压缩 layer：

```json
{
  "rootfs": {
    "type": "layers",
    "diff_ids": ["sha256:111...", "sha256:222...", "sha256:333..."]
  }
}
```

对应关系：

```text
compressed layer blob
layer.tar.gz
    |
    | gunzip
    v
uncompressed layer tar
layer.tar
    |
    | sha256
    v
diffID
```

所以：

```text
manifest.layers[].digest:
  压缩后的 blob digest。

config.rootfs.diff_ids[]:
  解压后的 layer tar digest。
```

### 7.3 chainID：多层叠加后的身份

假设镜像有三层：

```text
diffID1
diffID2
diffID3
```

那么 snapshotter 关心的是“叠加到第 N 层之后”的身份：

```text
chainID(layer1)
chainID(layer1 + layer2)
chainID(layer1 + layer2 + layer3)
```

粗略理解：

```text
digest:
  下载 blob 时用。

diffID:
  校验 layer 解压后内容时用。

chainID:
  标识一串 layer 叠加后的 rootfs 状态。
```

---

## 8. image metadata 是什么

content store 只保存 blobs，但还需要保存镜像名字和 target descriptor 的关系。

例如：

```text
docker.io/library/nginx:latest
    |
    v
target descriptor: sha256:<manifest-or-index>
```

这部分存在 containerd metadata 中，典型路径：

```bash
/var/lib/containerd/io.containerd.metadata.v1.bolt/meta.db
```

可以用命令看：

```bash
sudo ctr -n k8s.io images ls

sudo ctr -n k8s.io images inspect docker.io/library/nginx:latest
```

所以本地镜像可以拆成两块：

```text
image metadata:
  name -> target descriptor

content store:
  target descriptor 指向的 manifest/config/layers blobs
```

---

## 9. namespace：为什么 ctr 要加 -n k8s.io

containerd 有自己的 namespace 概念，不是 Linux namespace。

Kubernetes 通过 containerd CRI plugin 使用的 namespace 通常是：

```text
k8s.io
```

所以你经常需要：

```bash
sudo ctr -n k8s.io images ls
sudo ctr -n k8s.io containers ls
sudo ctr -n k8s.io snapshots ls
sudo ctr -n k8s.io content ls
```

如果不加 `-n k8s.io`，默认 namespace 可能是 `default`，你会发现 Kubernetes 创建的镜像和容器都看不到。

---

## 10. snapshotter 是什么

snapshotter 是 containerd 中负责管理容器文件系统快照的组件。

一句话：

```text
content store 负责保存 OCI blobs；
snapshotter 负责把 blobs 变成可挂载的 rootfs snapshots。
```

查看当前 containerd 支持哪些 snapshotter：

```bash
sudo ctr plugins ls | grep snapshotter
```

常见结果：

```text
io.containerd.snapshotter.v1    overlayfs    linux/amd64    ok
io.containerd.snapshotter.v1    native       linux/amd64    ok
```

常见 snapshotter：

```text
overlayfs:
  Linux 上最常用，性能好，依赖 overlayfs。

native:
  朴素复制文件，通常用于不支持 overlayfs 的场景，性能和空间效率较差。

btrfs / zfs:
  依赖对应文件系统能力。

nydus:
  external snapshotter，支持 lazy pulling / 按需加载。

stargz:
  remote snapshotter，支持 eStargz lazy pulling。

soci:
  AWS 生态中常见的 lazy loading snapshotter。
```

---

## 11. overlayfs snapshotter 的目录结构

默认路径通常是：

```bash
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
```

典型结构：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
├── metadata.db
└── snapshots/
    ├── 1/
    │   └── fs/
    ├── 2/
    │   └── fs/
    ├── 3/
    │   └── fs/
    └── 4/
        ├── fs/
        └── work/
```

其中：

```text
metadata.db:
  snapshotter 自己的元数据。

snapshots/<id>/fs:
  某一层 snapshot 的文件内容。

snapshots/<id>/work:
  overlayfs writable 层需要的 workdir。
```

注意：

```text
snapshots/1、2、3 这种数字 ID 是 snapshotter 内部 ID，
不等同于 layer digest，也不等同于 chainID。
```

digest / chainID / snapshot ID 之间需要通过 metadata 关联。

---

## 12. snapshotter 的核心 API：prepare / mount / commit / remove

可以把 snapshotter 理解成“文件系统快照版 Git”。

### 12.1 prepare

```text
Prepare(key, parent)
```

含义：

```text
基于 parent snapshot 创建一个 active snapshot。
这个 active snapshot 可以写。
```

unpack 第一层：

```text
parent = empty
prepare layer1-active
```

unpack 第二层：

```text
parent = committed-layer1
prepare layer2-active
```

### 12.2 mount / mounts

snapshotter 返回这个 snapshot 应该如何挂载。

对于 overlayfs，mount 信息可能类似：

```text
type: overlay
source: overlay
options:
  lowerdir=/var/lib/containerd/.../snapshots/3/fs:/var/lib/containerd/.../snapshots/2/fs
  upperdir=/var/lib/containerd/.../snapshots/4/fs
  workdir=/var/lib/containerd/.../snapshots/4/work
```

注意：

```text
snapshotter 通常返回 mount 描述；
containerd / runtime 相关逻辑再根据这些 mount 描述执行 mount。
```

### 12.3 commit

```text
Commit(name, key)
```

含义：

```text
把 active snapshot 固化成 committed snapshot。
```

典型 unpack：

```text
prepare layer1-active
apply layer1.tar
commit layer1-chainID

prepare layer2-active parent=layer1-chainID
apply layer2.tar
commit layer2-chainID

prepare layer3-active parent=layer2-chainID
apply layer3.tar
commit layer3-chainID
```

### 12.4 remove

```text
Remove(key)
```

含义：

```text
删除 snapshot metadata 和对应文件系统数据。
```

通常在镜像删除、容器删除、GC 时发生。

### 12.5 view

有些 snapshotter 还支持只读 view：

```text
View(key, parent)
```

可以理解成基于 parent 创建一个只读视图。

---

## 13. unpack：layer 如何变成 snapshot

containerd pull 下来的 layer 还是压缩 blob：

```text
content store:
  layer1.tar.gz
  layer2.tar.gz
  layer3.tar.gz
```

unpack 会做：

```text
1. 从 content store 读取 compressed layer blob
2. 解压成 tar stream
3. 校验 diffID
4. 把 tar 里的文件 apply 到 active snapshot
5. 处理 whiteout / opaque directory
6. commit 成 committed snapshot
```

流程图：

```text
compressed layer blob
        |
        | read from content store
        v
decompress
        |
        v
uncompressed tar stream
        |
        | apply
        v
active snapshot fs/
        |
        | commit
        v
committed snapshot
```

三层镜像：

```text
layer1.tar.gz
    |
    v
snapshot A

layer2.tar.gz
    |
    v
snapshot B, parent = A

layer3.tar.gz
    |
    v
snapshot C, parent = B
```

最终 image rootfs 的 parent chain 是：

```text
A -> B -> C
```

---

## 14. whiteout：删除文件是怎么表达的

镜像 layer 是“增量差异”。

新增文件容易理解：

```text
layer2 添加 /app/main
```

但删除文件怎么办？

OCI / Docker layer 用 whiteout 表示删除。

例如 lower layer 有：

```text
/etc/foo.conf
```

上层 layer 想删除它，会在 tar 里出现类似：

```text
/etc/.wh.foo.conf
```

apply 时，snapshotter / differ 会把它解释成：

```text
在最终 rootfs 中隐藏 /etc/foo.conf
```

目录不透明也有类似机制，常见是：

```text
.wh..wh..opq
```

含义是：

```text
这个目录对 lowerdir 中的同名目录不再透明继承。
```

这就是为什么 layer 不是简单地“复制覆盖”那么简单。

---

## 15. overlayfs rootfs 是如何组成的

overlayfs 的核心是：

```text
merged = lowerdir + upperdir + workdir 组合出来的统一视图
```

容器运行时 rootfs 看到的是 merged：

```text
merged/
 ├── bin/
 ├── etc/
 ├── usr/
 ├── var/
 └── app/
```

但是底层来自：

```text
lowerdir:
  镜像只读层

upperdir:
  容器自己的可写层

workdir:
  overlayfs 内部工作目录
```

图示：

```text
container process
        |
        v
/   rootfs view
        |
        v
overlay merged
        |
        +-- upperdir: container writable layer
        |
        +-- lowerdir:
              image layer N
              image layer N-1
              image layer N-2
              ...
              image layer 1
        |
        +-- workdir: overlayfs internal workdir
```

读文件：

```text
read("/app/server")
        |
        v
先看 upperdir 有没有
        |
        +-- 有：读 upperdir
        |
        +-- 没有：按 lowerdir 顺序查找
```

写文件：

```text
write("/etc/nginx/nginx.conf")
        |
        v
如果文件来自 lowerdir
        |
        v
copy-up 到 upperdir
        |
        v
修改 upperdir 中的副本
```

删除文件：

```text
rm /etc/foo.conf
        |
        v
在 upperdir 创建 whiteout
        |
        v
merged 视图中看不到 lowerdir 的 /etc/foo.conf
```

---

## 16. snapshotter 和 rootfs 的关系

snapshotter 并不是 rootfs 本身。

更准确地说：

```text
snapshotter 管理一组 snapshots；
containerd 用这些 snapshots 生成容器 rootfs mount；
runtime 看到的是挂载后的 rootfs。
```

链路：

```text
image layers
    |
    | unpack
    v
committed snapshots
    |
    | prepare container writable snapshot
    v
active snapshot
    |
    | mounts
    v
rootfs mount
    |
    v
runc
```

创建容器时：

```text
image committed snapshot:
  layer1 -> layer2 -> layer3

container active snapshot:
  parent = chainID(layer1+layer2+layer3)
  upperdir = writable layer
```

也就是：

```text
镜像层是只读基础；
容器层是可写增量。
```

---

## 17. snapshotter 和 runc 的关系

runc 不负责拉镜像，也不负责解压 layer。

runc 只关心：

```text
1. OCI runtime spec，也就是 config.json
2. rootfs path / rootfs mount
3. namespace / cgroup / capability / seccomp 等运行时配置
```

containerd 负责在调用 runc 之前准备好：

```text
1. 镜像内容已经拉取
2. rootfs snapshot 已经创建
3. OCI runtime spec 已经生成
4. shim 已经准备好生命周期管理
```

关系图：

```text
containerd
   |
   | prepare rootfs snapshot
   | generate OCI runtime spec
   v
containerd-shim-runc-v2
   |
   | create OCI bundle
   v
runc
   |
   | read config.json
   | setup namespace/cgroup/mount/seccomp/capability
   | execve process.args
   v
container init process
```

常见 runtime task 目录可能在：

```bash
/run/containerd/io.containerd.runtime.v2.task/k8s.io/<container-id>/
```

可能看到：

```text
config.json
rootfs/
log.json
```

不同 containerd 版本、发行版、配置下目录细节可能不同，但整体思想一致。

---

## 18. 原生 containerd + overlayfs 的完整路径

```text
kubelet
  |
  | CRI PullImage
  v
containerd CRI
  |
  | resolver / fetcher
  v
registry
  |
  | manifest / config / layer blobs
  v
content store
  |
  | unpack
  v
overlayfs snapshotter
  |
  | committed image snapshots
  v
CreateContainer
  |
  | prepare writable snapshot
  v
container rootfs mount
  |
  v
containerd-shim-runc-v2
  |
  v
runc
  |
  v
process
```

换成一句话：

```text
下载 OCI blobs -> 保存 content store -> 解压 layer -> 生成 overlayfs snapshots -> 创建容器可写层 -> runc 启动。
```

---

## 19. containerd 配置：snapshotter

containerd 1.x 常见配置：

```toml
version = 2

[plugins."io.containerd.grpc.v1.cri".containerd]
  snapshotter = "overlayfs"
  default_runtime_name = "runc"
```

containerd 2.x 的默认 snapshotter 位于 CRI image 插件。

```toml
version = 3

[plugins."io.containerd.cri.v1.images"]
  snapshotter = "overlayfs"
```

以及 image registry 相关配置在：

```toml
[plugins."io.containerd.cri.v1.images".registry]
  config_path = "/etc/containerd/certs.d"
```

实际以当前机器上的配置文件为准：

```bash
containerd config dump | less

sudo cat /etc/containerd/config.toml
```

查看当前 CRI 使用的 snapshotter：

```bash
sudo crictl info | jq '.config.containerd.snapshotter'
```

或者：

```bash
sudo ctr plugins ls | grep snapshotter
```

---

## 20. containerd registry mirror / hosts.toml

新的 containerd 推荐通过 `certs.d` 目录和 `hosts.toml` 配置 registry。

全局 config 中设置：

containerd 1.x 常见：

```toml
version = 2

[plugins."io.containerd.grpc.v1.cri".registry]
  config_path = "/etc/containerd/certs.d"
```

containerd 2.x 常见：

```toml
version = 3

[plugins."io.containerd.cri.v1.images".registry]
  config_path = "/etc/containerd/certs.d"
```

然后为每个 registry 建目录：

```bash
sudo mkdir -p /etc/containerd/certs.d/docker.io
```

示例：

```toml
# /etc/containerd/certs.d/docker.io/hosts.toml

server = "https://index.docker.io"

[host."https://mirror.example.com"]
  capabilities = ["pull", "resolve"]
```

关键字段：

```text
server:
  原始 registry 地址。

host:
  mirror / proxy 地址。

capabilities:
  pull:
    允许从这里拉 blobs。
  resolve:
    允许从这里解析 tag -> digest。
  push:
    允许 push，镜像加速场景通常不需要。
```

Dragonfly 接 containerd 时，本质也是利用这套机制，把请求导向本地 dfdaemon。

---

## 21. Dragonfly 是插在哪里的

Dragonfly 主要插在：

```text
containerd resolver / fetcher 的网络路径
```

原生：

```text
containerd fetcher
        |
        v
registry
```

Dragonfly：

```text
containerd fetcher
        |
        v
local dfdaemon
        |
        v
Dragonfly P2P network
        |
        +--> other peers
        +--> seed peer
        +--> registry fallback
```

完整图：

```text
              +--------------------+
              |  containerd        |
              |  resolver/fetcher  |
              +---------+----------+
                        |
                        | HTTP pull / resolve
                        v
              +--------------------+
              | local dfdaemon     |
              +---------+----------+
                        |
                        | P2P piece download
                        v
        +---------------+----------------+
        | Scheduler / Seed / Other Peers |
        +---------------+----------------+
                        |
                        | fallback
                        v
                    Registry
```

Dragonfly 的核心作用：

```text
1. 大规模节点同时拉同一个镜像时，降低 registry 压力。
2. 节点之间通过 P2P 分发数据。
3. Seed Peer 可以作为稳定数据源。
4. Scheduler 负责调度从哪些 peer 下载。
5. dfdaemon 在每个节点上作为本地代理 / peer。
```

---

## 22. Dragonfly 接 containerd 的典型配置

假设 dfdaemon 监听：

```text
127.0.0.1:4001
```

containerd 1.x：

```toml
version = 2

[plugins."io.containerd.grpc.v1.cri".registry]
  config_path = "/etc/containerd/certs.d"
```

containerd 2.x：

```toml
version = 3

[plugins."io.containerd.cri.v1.images".registry]
  config_path = "/etc/containerd/certs.d"
```

配置 Docker Hub：

```bash
sudo mkdir -p /etc/containerd/certs.d/docker.io
sudo vim /etc/containerd/certs.d/docker.io/hosts.toml
```

```toml
server = "https://index.docker.io"

[host."http://127.0.0.1:4001"]
  capabilities = ["pull", "resolve"]

[host."http://127.0.0.1:4001".header]
  X-Dragonfly-Registry = "https://index.docker.io"
```

配置 GHCR：

```bash
sudo mkdir -p /etc/containerd/certs.d/ghcr.io
sudo vim /etc/containerd/certs.d/ghcr.io/hosts.toml
```

```toml
server = "https://ghcr.io"

[host."http://127.0.0.1:4001"]
  capabilities = ["pull", "resolve"]

[host."http://127.0.0.1:4001".header]
  X-Dragonfly-Registry = "https://ghcr.io"
```

重启：

```bash
sudo systemctl restart containerd
```

验证：

```bash
sudo crictl pull docker.io/library/nginx:latest

journalctl -u containerd -f
journalctl -u dragonfly-dfdaemon -f
```

---

## 23. 为什么 Dragonfly 不一定改变镜像格式

Dragonfly 做的是：

```text
传输路径优化
```

不是：

```text
镜像格式重写
```

原始：

```text
containerd -> registry
```

Dragonfly：

```text
containerd -> dfdaemon -> P2P -> registry
```

但 containerd 仍然认为自己在下载：

```text
manifest blob
config blob
layer blob
```

digest 仍然是原来的 digest：

```text
sha256:xxx
```

所以 content store 里的内容仍然是 OCI 原始 blobs。

这也是 Dragonfly 非常适合接入现有集群的原因：

```text
对 containerd 来说，它只是一个 mirror / proxy；
对 registry 内容来说，OCI 格式不需要变化；
对 Kubernetes YAML 来说，镜像地址通常也不需要改。
```

---

## 24. Nydus 是插在哪里的

Nydus 主要插在：

```text
snapshotter / rootfs mount 链路
```

原生 overlayfs：

```text
containerd
  -> content store
  -> overlayfs snapshotter
  -> unpack all layers
  -> overlayfs rootfs
  -> runc
```

Nydus：

```text
containerd
  -> nydus snapshotter
  -> nydusd
  -> lazy rootfs
  -> runc
```

Nydus 的核心目标：

```text
不必完整下载和解压镜像，也能先启动容器；
容器运行过程中需要哪个文件 / chunk，再按需读取。
```

---

## 25. 为什么 Nydus 需要特殊 snapshotter

传统 OCI layer 是 tar.gz：

```text
layer.tar.gz
```

tar.gz 适合顺序解压，不适合随机访问某个文件的某个块。

但 lazy pulling 的核心需求是：

```text
容器启动时只读少量文件；
不应该为了读 /app/server 就先下载完整 10GB 镜像。
```

所以 Nydus 使用更适合按需访问的镜像组织方式。

简化模型：

```text
Nydus image
 ├── bootstrap metadata
 │    ├── directory tree
 │    ├── inode metadata
 │    ├── file -> chunks mapping
 │    └── chunk digest / index
 │
 └── blob data
      ├── chunk1
      ├── chunk2
      ├── chunk3
      └── chunkN
```

启动时：

```text
1. 先获取 bootstrap metadata。
2. 构建文件系统目录树视图。
3. runc 启动容器。
4. 容器进程读文件。
5. nydusd 根据 metadata 找到需要的 chunk。
6. 下载 chunk。
7. 放入本地 cache。
8. 返回给容器进程。
```

这和 overlayfs snapshotter 的工作模型不同：

```text
overlayfs snapshotter:
  下载 layer -> 解压 layer -> 本地有完整文件系统 -> 启动容器

nydus snapshotter:
  准备 metadata -> mount lazy rootfs -> 启动容器 -> 按需下载数据
```

---

## 26. Nydus 组件关系

典型组件：

```text
containerd
  |
  | snapshotter plugin API
  v
containerd-nydus-grpc
  |
  | manage nydusd
  v
nydusd
  |
  | filesystem service
  v
FUSE / EROFS / backend
```

简化图：

```text
containerd
    |
    | proxy plugin socket
    v
/run/containerd-nydus/containerd-nydus-grpc.sock
    |
    v
containerd-nydus-grpc
    |
    v
nydusd
    |
    +--> local cache
    |
    +--> registry / mirror / Dragonfly backend
```

Nydus 和 runc 的关系：

```text
runc 不知道 Nydus 的内部细节。
runc 只看到一个 rootfs mount。
真正的 lazy read 由 nydusd 在文件系统层处理。
```

---

## 27. Nydus 接 containerd 的典型配置

containerd proxy plugin：

```toml
[proxy_plugins]
  [proxy_plugins.nydus]
    type = "snapshot"
    address = "/run/containerd-nydus/containerd-nydus-grpc.sock"
```

CRI 使用 nydus snapshotter：

containerd 1.x 常见：

```toml
[plugins."io.containerd.grpc.v1.cri".containerd]
  snapshotter = "nydus"
  disable_snapshot_annotations = false
```

containerd 2.x 的第 3 版配置在 CRI image 插件下选择默认 snapshotter。合并到实验节点现有配置后，可以用 `containerd config dump` 核对。

```toml
[plugins."io.containerd.cri.v1.images"]
  snapshotter = "nydus"
  disable_snapshot_annotations = false
```

验证：

```bash
sudo ctr plugins ls | grep nydus
```

可能看到：

```text
io.containerd.snapshotter.v1    nydus    -    ok
```

使用 nerdctl 指定 snapshotter：

```bash
sudo nerdctl --snapshotter nydus run --rm ghcr.io/dragonflyoss/image-service/nginx:nydus-latest
```

---

## 28. Nydus 一定需要转换镜像格式吗

需要分情况理解。

### 28.1 典型 Nydus RAFS 模式

典型 Nydus 使用 RAFS 格式，需要把普通 OCI 镜像转换成 Nydus image。

原因：

```text
普通 tar.gz layer 不适合高效随机访问；
Nydus RAFS 有 bootstrap metadata 和 chunk 索引；
可以支持按需读取、校验、缓存。
```

### 28.2 nydus-snapshotter 的扩展能力

较新的 nydus-snapshotter 也支持一些其他 lazy pulling 模式，例如 eStargz 或 OCI lazy pulling 相关能力。

但学习主线可以先抓住：

```text
Dragonfly:
  不一定改变镜像格式，主要改变下载路径。

Nydus:
  要实现高质量 lazy rootfs，通常需要 lazy-friendly 的镜像格式和特殊 snapshotter。
```

也就是说：

```text
是否转换格式，是具体 lazy 模式的问题；
是否需要特殊 snapshotter，是 lazy rootfs 模型的核心。
```

---

## 29. Dragonfly + Nydus 组合时完整路径

组合后，两者分工明确：

```text
Nydus:
  决定读哪些 chunk，以及什么时候读。

Dragonfly:
  决定这些 chunk / blob 从哪里下载更快。
```

完整链路：

```text
Pod start
   |
   v
kubelet
   |
   | CRI
   v
containerd CRI
   |
   | snapshotter = nydus
   v
containerd-nydus-grpc
   |
   | create lazy rootfs mount
   v
nydusd
   |
   | expose rootfs to runc
   v
runc starts container
   |
   v
container process reads file
   |
   v
nydusd detects missing chunk
   |
   | chunk/blob request
   v
local dfdaemon
   |
   | P2P download
   v
Peer / Seed Peer
   |
   | fallback
   v
registry
```

图示：

```text
                 Kubernetes
                     |
                     v
                  kubelet
                     |
                     | CRI
                     v
              containerd CRI plugin
                     |
                     | snapshotter = nydus
                     v
        +-----------------------------+
        | containerd-nydus-grpc       |
        | external snapshotter        |
        +-------------+---------------+
                      |
                      | manage mount / nydusd
                      v
                  nydusd
                      |
                      | lazy read chunk
                      v
               local dfdaemon
                      |
                      | P2P pieces
                      v
        +-------------+---------------+
        | Scheduler / Seed / Peers    |
        +-------------+---------------+
                      |
                      | fallback
                      v
                   Registry
```

---

## 30. 四种模式对比

| 模式 | 下载路径 | snapshotter | 镜像格式 | 启动前是否完整下载 | 运行时读取 |
| --- | --- | --- | --- | --- | --- |
| containerd + overlayfs | containerd -> registry | overlayfs | 普通 OCI | 通常需要 | 本地 overlayfs |
| containerd + Dragonfly + overlayfs | containerd -> dfdaemon -> P2P -> registry | overlayfs | 普通 OCI | 通常需要 | 本地 overlayfs |
| containerd + Nydus | containerd -> nydus snapshotter / nydusd -> registry | nydus | Nydus RAFS / lazy-friendly | 不一定 | 缺 chunk 时按需拉 |
| containerd + Dragonfly + Nydus | containerd -> nydus -> dfdaemon -> P2P -> registry | nydus | Nydus RAFS / lazy-friendly | 不一定 | 缺 chunk 时通过 Dragonfly 拉 |

核心区别：

```text
Dragonfly 优化：
  下载来源和分发路径。

Nydus 优化：
  下载时机和 rootfs 组织方式。
```

---

## 31. 常用观察命令

### 31.1 看 containerd 版本和配置

```bash
containerd --version

containerd config dump | less

sudo cat /etc/containerd/config.toml
```

### 31.2 看 CRI 信息

```bash
sudo crictl info | jq
```

重点看：

```bash
sudo crictl info | jq '.config.containerd'
```

### 31.3 看镜像

```bash
sudo ctr -n k8s.io images ls

sudo crictl images
```

### 31.4 拉镜像

```bash
sudo crictl pull docker.io/library/nginx:latest
```

或者：

```bash
sudo ctr -n k8s.io images pull docker.io/library/nginx:latest
```

不同 containerd / ctr 版本参数略有差异。如果需要指定 snapshotter，可以先看：

```bash
sudo ctr images pull --help
```

常见形式：

```bash
sudo ctr -n k8s.io images pull --snapshotter overlayfs docker.io/library/nginx:latest
```

### 31.5 看 content store

```bash
sudo ctr -n k8s.io content ls

sudo ls -lh /var/lib/containerd/io.containerd.content.v1.content/blobs/sha256
```

### 31.6 看 snapshot

```bash
sudo ctr -n k8s.io snapshots ls

sudo ctr -n k8s.io snapshots ls --snapshotter overlayfs

sudo ls -lh /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots
```

### 31.7 看 mounts

```bash
mount | grep overlay

findmnt -t overlay
```

### 31.8 看 containerd 事件

```bash
sudo ctr -n k8s.io events
```

### 31.9 看 containerd 日志

```bash
journalctl -u containerd -f
```

### 31.10 看 dfdaemon 日志

具体 service 名称取决于安装方式，可能是：

```bash
journalctl -u dragonfly-dfdaemon -f
```

或者：

```bash
journalctl -u dfdaemon -f
```

### 31.11 看 nydus snapshotter

```bash
sudo ctr plugins ls | grep nydus

sudo ss -lx | grep nydus

sudo ls -lh /run/containerd-nydus/
```

---

## 32. 一个建议的本地实验路径

以下实验会修改镜像记录、registry 配置并重启 containerd。请在单独的 Linux 测试虚拟机上按顺序执行。

### 实验 1：原生 containerd + overlayfs

目标：

```text
确认 content store 和 overlayfs snapshotter 的路径变化。
```

步骤：

```bash
sudo ctr -n k8s.io images pull docker.io/library/nginx:latest

sudo ctr -n k8s.io images ls | grep nginx

sudo ctr -n k8s.io content ls | head

sudo ctr -n k8s.io snapshots ls --snapshotter overlayfs

sudo ls /var/lib/containerd/io.containerd.content.v1.content/blobs/sha256 | head

sudo ls /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots | head
```

观察重点：

```text
1. content store 多了 manifest/config/layer blobs。
2. snapshotter 多了 unpack 后的 snapshots。
3. 镜像 metadata 中有 nginx:latest -> digest 的映射。
```

### 实验 2：删除镜像和 GC

目标：

```text
理解 image metadata、content、snapshot 不一定立即消失。
```

步骤：

```bash
sudo ctr -n k8s.io images rm docker.io/library/nginx:latest

sudo ctr -n k8s.io images ls | grep nginx

sudo ctr -n k8s.io content ls | grep '<某个digest>'
```

观察：

```text
1. image metadata 删除不等于 content 立刻删除。
2. containerd 有 GC 和 lease 机制。
3. 如果还有容器、snapshot、lease 引用，content 不会被回收。
```

### 实验 3：containerd registry mirror

目标：

```text
理解 hosts.toml 如何改变 resolver / fetcher 网络路径。
```

步骤：

```bash
sudo mkdir -p /etc/containerd/certs.d/docker.io
sudo vim /etc/containerd/certs.d/docker.io/hosts.toml
sudo systemctl restart containerd
sudo crictl pull docker.io/library/nginx:latest
```

观察：

```text
1. containerd 是否访问 mirror。
2. mirror 是否支持 resolve。
3. 如果只支持 pull，不支持 resolve，会出现什么问题。
```

### 实验 4：Dragonfly mirror

目标：

```text
确认 containerd 拉镜像请求进入本地 dfdaemon。
```

步骤：

```bash
sudo crictl pull docker.io/library/nginx:latest

journalctl -u containerd -f
journalctl -u dfdaemon -f
```

观察：

```text
1. dfdaemon 是否收到请求。
2. 是否命中本地 cache。
3. 是否从 peer / seed peer 下载。
4. 是否 fallback 到 registry。
```

### 实验 5：Nydus snapshotter

目标：

```text
确认 containerd 使用 nydus snapshotter 创建 lazy rootfs。
```

步骤：

```bash
sudo ctr plugins ls | grep nydus

sudo nerdctl --snapshotter nydus run --rm ghcr.io/dragonflyoss/image-service/nginx:nydus-latest
```

观察：

```text
1. nydus snapshotter plugin 是否 OK。
2. nydusd 是否启动。
3. 是否有 lazy read / backend fetch 日志。
4. 本地 cache 是否增长。
```

---

## 33. 常见排障思路

### 33.1 镜像拉不下来

先区分：

```text
是 resolve 失败？
还是 fetch blob 失败？
还是认证失败？
还是 mirror 配置失败？
```

检查：

```bash
journalctl -u containerd -f

sudo crictl pull <image>

sudo ctr -n k8s.io images pull <image>
```

如果是 registry mirror：

```bash
sudo cat /etc/containerd/certs.d/<registry>/hosts.toml
```

重点看：

```text
server 是否正确
host 是否正确
capabilities 是否包含 pull / resolve
HTTP / HTTPS 是否匹配
认证配置是否正确
```

### 33.2 content 有了，但 snapshot 没有

可能是：

```text
1. 只 pull，没有 unpack。
2. unpack 失败。
3. snapshotter 配置不正确。
4. 平台不匹配。
```

检查：

```bash
sudo ctr -n k8s.io content ls
sudo ctr -n k8s.io images ls
sudo ctr -n k8s.io snapshots ls --snapshotter overlayfs
journalctl -u containerd -f
```

### 33.3 containerd 能拉，kubelet 拉失败

可能是 namespace / CRI 配置差异：

```text
ctr 默认 namespace 可能不是 k8s.io。
kubelet 通过 CRI plugin 使用 containerd。
hosts.toml 配置路径可能没被 CRI plugin 使用。
```

检查：

```bash
sudo ctr -n k8s.io images pull <image>
sudo crictl pull <image>
sudo crictl info | jq '.config'
```

### 33.4 Dragonfly 没有生效

检查：

```text
1. containerd 是否启用了 config_path。
2. hosts.toml 是否放在正确 registry 目录。
3. dfdaemon 是否监听 127.0.0.1:4001。
4. capabilities 是否包含 pull / resolve。
5. X-Dragonfly-Registry header 是否正确。
6. containerd 是否已经重启。
```

命令：

```bash
sudo ss -lntp | grep 4001

sudo cat /etc/containerd/certs.d/docker.io/hosts.toml

journalctl -u dfdaemon -f
```

### 33.5 Nydus 没有生效

检查：

```text
1. containerd 是否注册 proxy plugin。
2. socket 是否存在。
3. CRI snapshotter 是否设置为 nydus。
4. 镜像是否是 Nydus/lazy-friendly 镜像。
5. disable_snapshot_annotations 是否影响镜像选择。
```

命令：

```bash
sudo ctr plugins ls | grep nydus
sudo ss -lx | grep nydus
sudo crictl info | jq '.config.containerd.snapshotter'
journalctl -u containerd -f
```

---

## 34. 源码阅读路径

如果下一阶段要深入源码，建议按这个顺序。

### 34.1 containerd image pull 主线

关注：

```text
client.Pull
images.Dispatch
remotes.Resolver
remotes.Fetcher
content.Store
```

你要看的是：

```text
1. image reference 如何 resolve。
2. descriptor graph 如何遍历。
3. manifest/config/layer 如何 fetch。
4. content store 如何 writer/commit。
5. unpack 是在哪里触发的。
```

### 34.2 content store

关注：

```text
content.Store
content.ReaderAt
content.Writer
content.Ingester
```

核心问题：

```text
1. blob 是如何按 digest 存的？
2. ingest 临时目录是什么？
3. writer commit 时如何校验 digest？
4. GC 和 lease 如何防止内容被误删？
```

### 34.3 unpack / differ / apply

关注：

```text
images.Unpack
rootfs.ApplyLayer
archive.Apply
diff.Apply
```

核心问题：

```text
1. compressed digest 如何对应 diffID？
2. 解压后的 tar 如何 apply 到 snapshot？
3. whiteout 如何处理？
4. 每层 apply 后如何 commit snapshot？
```

### 34.4 overlayfs snapshotter

关注：

```text
snapshots.Snapshotter
snapshots/overlay
Prepare
Mounts
Commit
Remove
```

核心问题：

```text
1. parent snapshot 如何变成 lowerdir？
2. active snapshot 的 upperdir/workdir 如何创建？
3. committed snapshot 为什么只读？
4. metadata.db 如何关联 key、parent、snapshot ID？
```

### 34.5 runtime / shim / runc

关注：

```text
runtime/v2
containerd-shim-runc-v2
OCI spec generation
runc create/start
```

核心问题：

```text
1. containerd 如何生成 OCI config.json？
2. rootfs mount 如何交给 shim/runc？
3. shim 为什么需要独立存在？
4. runc create 和 start 分别做什么？
```

### 34.6 Dragonfly 接入链路

关注：

```text
containerd hosts.toml
dfdaemon proxy
scheduler
seed peer
peer task / piece task
```

核心问题：

```text
1. containerd 请求如何进入 dfdaemon？
2. dfdaemon 如何识别真实 registry？
3. blob 如何切 piece？
4. scheduler 如何选择 peer？
5. P2P 失败时如何回源？
```

### 34.7 Nydus snapshotter 链路

关注：

```text
containerd proxy plugin
nydus-snapshotter
containerd-nydus-grpc
nydusd
RAFS bootstrap
backend
cache manager
```

核心问题：

```text
1. containerd 如何调用 external snapshotter？
2. nydus snapshotter 如何返回 mount？
3. nydusd 如何提供 rootfs？
4. 文件 read 如何映射到 chunk？
5. chunk 如何从 backend / cache 获取？
```

---

## 35. 一张总图

```text
                                  Kubernetes
                                      |
                                      v
                                   kubelet
                                      |
                                      | CRI
                                      v
                            containerd CRI plugin
                                      |
          +---------------------------+---------------------------+
          |                                                       |
          | PullImage                                             | CreateContainer/StartContainer
          |                                                       |
          v                                                       v
   resolver / fetcher                                      snapshotter / runtime
          |                                                       |
          |                                                       |
          v                                                       v
   registry / mirror / dfdaemon                         prepare writable snapshot
          |                                                       |
          v                                                       v
   manifest / config / layers                            rootfs mount
          |                                                       |
          v                                                       v
   content store                                          containerd-shim-runc-v2
          |                                                       |
          | unpack                                                v
          v                                                     runc
   committed image snapshots                                |
          |                                                   execve
          v                                                     v
   image rootfs chain                                  container process
```

Dragonfly 插入点：

```text
resolver / fetcher -> registry
变成：
resolver / fetcher -> dfdaemon -> P2P -> registry
```

Nydus 插入点：

```text
snapshotter / rootfs
变成：
nydus snapshotter -> nydusd -> lazy rootfs
```

组合：

```text
container process
    |
    | read file
    v
nydusd
    |
    | need chunk
    v
dfdaemon
    |
    | P2P
    v
peer / seed / registry
```

---

## 36. 学习时最容易混淆的点

### 36.1 image 不是 rootfs

```text
image 是 manifest/config/layers 组成的内容对象；
rootfs 是 snapshotter 处理 layer 后生成的可挂载文件系统视图。
```

### 36.2 content store 不是 snapshotter

```text
content store:
  保存原始 blobs。

snapshotter:
  保存 unpack 后的 filesystem snapshots。
```

### 36.3 layer digest 不是 diffID

```text
layer digest:
  压缩后的 digest。

diffID:
  解压后的 digest。
```

### 36.4 snapshot ID 不是 layer digest

```text
snapshotter/snapshots/1 这种数字目录是内部 ID；
layer digest 是 content store 里的 blob 地址；
chainID 是多层 rootfs 的身份。
```

### 36.5 Dragonfly 不等于 lazy pulling

```text
Dragonfly:
  P2P 分发加速。

Nydus:
  lazy pulling / 按需加载。

它们能组合，但解决的问题不同。
```

### 36.6 Nydus 不是 runc 的替代品

```text
Nydus 是 snapshotter / image service 层；
runc 仍然负责真正启动容器进程。
```

---

## 37. 推荐下一阶段学习

下一阶段建议进入：

```text
containerd unpack 源码路径 + overlayfs snapshotter prepare/commit 实现细节
```

学习目标：

```text
1. 从 client.Pull 追到 images.Dispatch。
2. 从 content.Store 追到 layer blob 保存。
3. 从 images.Unpack 追到 ApplyLayer。
4. 从 snapshotter.Prepare 追到 overlayfs lowerdir/upperdir/workdir。
5. 从 Commit 追到 committed snapshot metadata。
6. 最后看 CreateContainer 时如何 prepare container writable layer。
```

可以用下面这段话开启新会话：

```text
我想继续深入学习 containerd unpack 源码路径与 overlayfs snapshotter 的 prepare / mount / commit 实现细节。

我的背景是后端 / Kubernetes / Linux / Go 开发，已经理解 OCI、containerd content store、manifest/config/layer、digest/diffID/chainID、snapshotter、overlayfs lowerdir/upperdir/workdir、runc/rootfs 的基础概念。

现在我希望从源码和真实目录变化两个角度循序渐进学习：

1. containerd client.Pull 如何触发 resolver / fetcher / content store。
2. manifest/config/layer descriptor graph 如何被遍历。
3. layer blob 如何进入 content store。
4. unpack 是在哪里触发的。
5. compressed digest 和 diffID 如何对应。
6. ApplyLayer 如何把 tar 内容应用到 active snapshot。
7. overlayfs snapshotter 的 Prepare / Mounts / Commit / Remove 分别做什么。
8. lowerdir / upperdir / workdir 是如何生成的。
9. containerd 如何基于 image snapshot 创建 container writable snapshot。
10. 最终 rootfs mount 如何交给 containerd-shim-runc-v2 / runc。

请结合 Go 源码路径、关键接口、ASCII 图、真实目录、命令观察和底层原理说明。
```
