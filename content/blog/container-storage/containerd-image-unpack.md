---
title: 'containerd 如何准备 rootfs：镜像拉取、解包与 OverlayFS 快照'
description: 从镜像拉取追踪到容器 rootfs，串起 content store、镜像层解包、OverlayFS 快照与容器可写层。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: 'containerd · CRI configuration'
    url: https://github.com/containerd/containerd/blob/v2.3.1/docs/cri/config.md
    revision: 'v2.3.1'
  - label: 'containerd content flow 文档'
    url: https://containerd.io/docs/2.3/content-flow/
    revision: '2.3'
  - label: 'containerd snapshotters 文档'
    url: https://containerd.io/docs/2.2/snapshotters/readme/
    revision: '2.2'
  - label: 'OCI Image Spec config'
    url: https://github.com/opencontainers/image-spec/blob/v1.1.1/config.md
    revision: 'v1.1.1'
  - label: 'containerd rootfs package'
    url: https://pkg.go.dev/github.com/containerd/containerd/v2/pkg/rootfs
  - label: 'containerd Go client package'
    url: https://pkg.go.dev/github.com/containerd/containerd
  - label: 'containerd overlay snapshotter 源码'
    url: https://github.com/containerd/containerd/blob/v2.3.1/plugins/snapshots/overlay/overlay.go
    revision: 'v2.3.1'
  - label: 'containerd rootfs apply 源码'
    url: https://github.com/containerd/containerd/blob/v2.3.1/pkg/rootfs/apply.go
    revision: 'v2.3.1'
  - label: 'containerd features 文档'
    url: https://github.com/containerd/containerd/blob/v2.3.1/docs/features.md
    revision: 'v2.3.1'
---

> 本文从镜像拉取追踪到容器根文件系统，说明内容存储、镜像层解包和 OverlayFS 快照如何衔接。挂载层的基础见 [容器中的 OverlayFS：分层挂载、Copy-up 与 Whiteout](../overlayfs-for-containers/)。

---

## 0. 学习背景与总览

下面从 kubelet 发起镜像拉取开始，跟踪镜像内容如何变成 runtime 能使用的 rootfs。

```text
kubelet
  -> CRI
  -> containerd
  -> resolver
  -> fetcher
  -> manifest / config / layer
  -> content store
  -> image metadata
  -> snapshotter
```

其中：

```text
content store:
  保存 OCI blobs
  包括 manifest、config、compressed layer
  核心索引是 digest

snapshotter:
  负责把镜像 layer 转换成可挂载的 rootfs snapshot
  overlayfs snapshotter 会用 lowerdir / upperdir / workdir / merged 组合最终 rootfs

Dragonfly:
  主要插在 containerd 下载 blob/chunk 的网络路径
  解决“从哪里下载更快”

Nydus:
  主要插在 snapshotter/rootfs lazy mount 的路径
  解决“不必完整下载也能启动”
```

本篇继续深入：

1. containerd pull 和 unpack 的区别
2. `ctr image pull`、`ctr image pull --unpack`、`ctr image unpack` 的区别
3. `containerd.WithPullUnpack` 在 Go client 中触发的流程
4. manifest / config / layer 如何遍历
5. layer blob 如何从 content store 读取、解压、apply 到 snapshot
6. diffID、chainID、snapshot key 的关系
7. overlayfs snapshotter 的 Prepare / Mount / Commit / Remove
8. image committed snapshot 和 container active snapshot 的区别
9. containerd 如何生成 overlayfs lowerdir / upperdir / workdir mount 信息
10. containerd-shim / runc 最终拿到的 rootfs 是什么

---

## 1. 总链路：从 registry 到 runc rootfs

可以先记住一句话：

> **pull 让 content store 里有 OCI blobs；unpack 让 snapshotter 里有可挂载的 rootfs snapshot；container create/run 再基于 image 的 committed snapshot 创建 container active snapshot；最终 shim/runc 只看到一个已经 mount 好的 rootfs。**

整体链路：

```text
Registry
  |
  | pull / fetch
  v
+-----------------------------+
| content store               |
|                             |
| manifest / config / layer   |
| blobs by digest             |
+-----------------------------+
  |
  | unpack
  | read layer blob -> decompress -> apply tar diff
  v
+-----------------------------+
| snapshotter                 |
|                             |
| committed snapshots         |
| key/name ~= chainID         |
+-----------------------------+
  |
  | container create
  v
+-----------------------------+
| active snapshot             |
| parent = image top chainID  |
| upperdir/workdir writable   |
+-----------------------------+
  |
  | task start
  v
containerd-shim -> runc -> OCI bundle rootfs
```

默认路径通常是：

```text
content store:
  /var/lib/containerd/io.containerd.content.v1.content

overlayfs snapshotter:
  /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs

runtime bundle:
  /run/containerd/io.containerd.runtime.v2.task/<namespace>/<container-id>
```

例如 Kubernetes 场景下 namespace 通常是：

```text
k8s.io
```

所以 runtime bundle 可能是：

```text
/run/containerd/io.containerd.runtime.v2.task/k8s.io/<container-id>/
├── config.json
└── rootfs/
```

---

## 2. pull 和 unpack 的区别

### 2.1 pull：解决“本地有没有 OCI 内容”

`pull` 的核心是从 registry 下载 OCI 内容，并写入 content store。

抽象流程：

```text
image reference
  -> resolver.Resolve()
  -> fetch manifest / index
  -> fetch config
  -> fetch layers
  -> write content store
  -> create/update image metadata
```

pull 之后，containerd 本地通常会有：

```text
/var/lib/containerd/io.containerd.content.v1.content/
└── blobs/
    └── sha256/
        ├── <manifest-digest>
        ├── <config-digest>
        ├── <compressed-layer-digest-1>
        ├── <compressed-layer-digest-2>
        └── ...
```

此时 content store 中保存的是 OCI blob：

```text
manifest blob
config blob
compressed layer blob
```

这些 blob 仍然是 registry/content store 视角的内容。layer blob 多数还是压缩 tar，例如 gzip/zstd 压缩后的 filesystem diff。

关键点：

```text
pull 的结果不是最终 rootfs
pull 的结果是 content store 中有了镜像所需的 blobs
```

---

### 2.2 unpack：解决“本地有没有可挂载 rootfs”

`unpack` 的核心是把 content store 中的 layer blob 解出来，并通过 snapshotter 生成 committed snapshot。

抽象流程：

```text
read image manifest + config
  -> get layer descriptors
  -> get config.rootfs.diff_ids
  -> pair compressed blob digest with uncompressed diffID
  -> for each layer:
       snapshotter.Prepare(tempKey, parent)
       mount temp snapshot
       read compressed blob from content store
       decompress
       apply tar diff into mounted snapshot
       verify diffID
       snapshotter.Commit(chainID, tempKey)
```

unpack 完后，overlayfs snapshotter 中会出现一组 committed snapshots。

例如：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
├── metadata.db
└── snapshots/
    ├── 1/
    │   └── fs/
    ├── 2/
    │   └── fs/
    └── 3/
        └── fs/
```

注意：

```text
snapshots/1、snapshots/2、snapshots/3
```

这些数字目录不是 chainID 本身，而是 overlayfs snapshotter 的内部 ID。

真实关系通常是：

```text
snapshot key/name: sha256:<chainID>
  -> metadata.db 映射
  -> internal snapshot id: 1 / 2 / 3
  -> snapshots/<id>/fs
```

---

## 3. ctr image pull / pull --unpack / unpack 的区别

`ctr` 是 containerd 的调试和管理工具，不是 Kubernetes 常规用户接口。不同 containerd 版本中，`ctr` 的 flag 和默认行为可能略有变化，所以建议不要死记某个 CLI flag，而要记住背后的两阶段模型：

```text
阶段 1：fetch content
阶段 2：unpack rootfs snapshot
```

---

### 3.1 `ctr images pull`

常见命令：

```bash
sudo ctr -n k8s.io images pull \
  --snapshotter overlayfs \
  --platform linux/amd64 \
  docker.io/library/busybox:latest
```

在较新的 containerd/ctr 语义里，`ctr images pull` 通常会做：

```text
1. pull content
2. unpack image for selected platform and snapshotter
```

这也是为什么 `ctr images pull` 常见参数里会有：

```text
--snapshotter
--platform
--print-chainid
--sync-fs
```

这些参数和 unpack/snapshotter 相关。

---

### 3.2 `ctr image pull --unpack`

旧资料里经常出现：

```bash
ctr image pull --unpack ...
```

它可以理解成概念上的：

```text
pull image content
then unpack image into snapshotter
```

对应 Go client 中比较典型的写法是：

```go
client.Pull(ctx, ref, containerd.WithPullUnpack)
```

---

### 3.3 `ctr image unpack`

某些版本或资料中也会看到：

```bash
ctr image unpack IMAGE
```

它的概念是：

```text
不重新下载 blob
从本地 content store 读取 manifest/config/layers
把 layers apply 到 snapshotter
生成 committed snapshots
```

也就是：

```text
existing content store -> unpack only
```

---

### 3.4 三者总结

可以抽象为：

```text
ctr images pull
  ~= download content + maybe unpack depending version/default

ctr images pull --unpack
  ~= explicit download content + unpack

ctr images unpack
  ~= existing content store -> unpack only
```

真正要理解的是：

```text
pull 关注 content store
unpack 关注 snapshotter/rootfs
```

---

## 4. containerd.WithPullUnpack 触发的流程

Go client 中典型调用：

```go
client, err := containerd.New("/run/containerd/containerd.sock")
if err != nil {
    panic(err)
}

ctx := namespaces.WithNamespace(context.Background(), "k8s.io")

img, err := client.Pull(
    ctx,
    "docker.io/library/busybox:latest",
    containerd.WithPullUnpack,
    containerd.WithSnapshotter("overlayfs"),
    containerd.WithPlatform(platforms.Default()),
)
if err != nil {
    panic(err)
}

fmt.Println(img.Name())
```

`WithPullUnpack` 的作用可以理解为：

```text
pull 完 image content 后，立刻调用 image unpack
```

概念伪代码：

```go
func Pull(ctx, ref string, opts ...RemoteOpt) (Image, error) {
    ro := defaultRemoteOpts()
    for _, opt := range opts {
        opt(&ro)
    }

    // 1. 解析镜像引用
    name, desc := resolver.Resolve(ctx, ref)

    // 2. 遍历 descriptor graph
    // index -> manifest -> config/layers
    fetch(ctx, desc, contentStore)

    // 3. 创建或更新 image metadata
    img := imageStore.CreateOrUpdate(name, desc)

    // 4. 如果指定 WithPullUnpack
    if ro.Unpack {
        img.Unpack(ctx, ro.Snapshotter)
    }

    return img, nil
}
```

核心区别：

```text
pull 阶段面对的是 descriptors 和 blobs
unpack 阶段面对的是 layers、diffID、chainID 和 snapshotter
```

---

## 5. manifest / config / layer 是如何遍历的

OCI image 的结构可以抽象成：

```text
image reference: docker.io/library/busybox:latest
  |
  v
index / manifest list
  |
  | choose platform: linux/amd64
  v
manifest
  ├── config descriptor
  │     digest = sha256:<config>
  │
  └── layer descriptors
        ├── sha256:<compressed-layer-1>
        ├── sha256:<compressed-layer-2>
        └── sha256:<compressed-layer-3>
```

---

### 5.1 manifest 里有什么

manifest 中记录：

```json
{
  "schemaVersion": 2,
  "config": {
    "mediaType": "application/vnd.oci.image.config.v1+json",
    "digest": "sha256:<config-digest>",
    "size": 1234
  },
  "layers": [
    {
      "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
      "digest": "sha256:<compressed-layer-digest-1>",
      "size": 123456
    },
    {
      "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
      "digest": "sha256:<compressed-layer-digest-2>",
      "size": 234567
    }
  ]
}
```

manifest 中的 layer digest 是：

```text
compressed layer digest
```

也就是 registry 传输和 content store 存储时用的 digest。

---

### 5.2 config 里有什么

config 中和 rootfs 相关的核心字段是：

```json
{
  "architecture": "amd64",
  "os": "linux",
  "rootfs": {
    "type": "layers",
    "diff_ids": [
      "sha256:<uncompressed-layer-1>",
      "sha256:<uncompressed-layer-2>",
      "sha256:<uncompressed-layer-3>"
    ]
  },
  "config": {
    "Env": [
      "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
    ],
    "Cmd": ["sh"]
  }
}
```

`rootfs.diff_ids` 记录的是：

```text
uncompressed tar digest
```

也就是 layer 解压之后的 tar stream 的 digest。

---

### 5.3 compressed digest 和 diffID 的配对关系

manifest 和 config 需要按顺序配对：

```text
manifest.layers[i].digest
  = compressed blob digest
  = registry/content-store 传输和存储使用的 digest

config.rootfs.diff_ids[i]
  = uncompressed tar digest
  = unpack/apply 后校验使用的 diffID
```

可以抽象成：

```go
type Layer struct {
    Blob Descriptor // manifest.layers[i], usually compressed
    Diff Descriptor // config.rootfs.diff_ids[i], uncompressed diffID
}
```

图示：

```text
manifest.layers[0].digest  ---- pairs with ---- config.rootfs.diff_ids[0]
manifest.layers[1].digest  ---- pairs with ---- config.rootfs.diff_ids[1]
manifest.layers[2].digest  ---- pairs with ---- config.rootfs.diff_ids[2]

compressed blob digest                         uncompressed diffID
```

关键点：

```text
compressed digest 用于下载、存储、校验 registry blob
uncompressed diffID 用于 unpack 后校验 rootfs diff 内容
```

---

## 6. layer blob 如何从 content store 读取、解压、apply 到 snapshot

假设一个镜像有三层：

```text
L0 diffID = sha256:d0
L1 diffID = sha256:d1
L2 diffID = sha256:d2
```

unpack 的执行顺序是从底到顶：

```text
apply L0 -> committed snapshot S0
apply L1 with parent S0 -> committed snapshot S1
apply L2 with parent S1 -> committed snapshot S2
```

---

### 6.1 unpack 伪代码

```go
func ApplyLayers(ctx context.Context, layers []Layer) (digest.Digest, error) {
    var chain []digest.Digest

    for _, layer := range layers {
        chain = append(chain, layer.Diff.Digest)

        chainID := identity.ChainID(chain)
        parent := identity.ChainID(chain[:len(chain)-1])

        // 如果当前 chainID 对应的 committed snapshot 已经存在，跳过
        if snapshotter.Stat(ctx, chainID.String()) == nil {
            continue
        }

        key := "extract-" + random() + "-" + chainID.String()

        // 基于 parent 创建 active snapshot
        mounts, err := snapshotter.Prepare(ctx, key, parent.String())
        if err != nil {
            return "", err
        }

        // 从 content store 读取 compressed blob
        reader, err := contentStore.ReaderAt(ctx, layer.Blob)
        if err != nil {
            snapshotter.Remove(ctx, key)
            return "", err
        }

        // 解压 gzip/zstd，然后 apply tar diff 到 mounted snapshot
        diff, err := applier.Apply(ctx, layer.Blob, mounts)
        if err != nil {
            snapshotter.Remove(ctx, key)
            return "", err
        }

        // 校验解压后的 diffID 是否和 image config 中记录的一致
        if diff.Digest != layer.Diff.Digest {
            snapshotter.Remove(ctx, key)
            return "", fmt.Errorf("wrong diffID")
        }

        // active snapshot -> committed snapshot
        err = snapshotter.Commit(ctx, chainID.String(), key)
        if err != nil {
            snapshotter.Remove(ctx, key)
            return "", err
        }
    }

    return identity.ChainID(chain), nil
}
```

---

### 6.2 I/O 流程

把它展开成 I/O 链路：

```text
content store compressed blob
  |
  | open reader by digest
  v
gzip / zstd decompressor
  |
  v
tar stream
  |
  | apply whiteout / chmod / chown / symlink / hardlink / file write
  v
mounted active snapshot fs
  |
  | commit
  v
committed snapshot
```

对于 overlayfs snapshotter 来说：

```text
apply 过程中写入的是临时 active snapshot 的 upperdir/fs
commit 后，这个 active snapshot 变成 immutable committed snapshot
```

---

### 6.3 apply tar diff 时发生了什么

layer tar diff 中可能包含：

```text
普通文件
目录
软链接
硬链接
文件权限
uid/gid
xattr
whiteout 文件
opaque directory 标记
```

apply 的过程不是简单解压，而是要理解容器镜像 layer 的语义。

例如 whiteout：

```text
上层 layer 删除下层 layer 中的 /etc/foo
```

在 layer tar 里可能表示为：

```text
/etc/.wh.foo
```

apply 时需要把它转换成 snapshotter/rootfs 能理解的删除语义。

---

## 7. diffID、chainID、snapshot key 的关系

这是理解 unpack 的核心。

---

### 7.1 diffID：单层未压缩内容的 digest

定义：

```text
diffID(layer_i) = sha256(uncompressed tar stream of layer_i)
```

它来自 image config：

```json
{
  "rootfs": {
    "type": "layers",
    "diff_ids": ["sha256:d0", "sha256:d1", "sha256:d2"]
  }
}
```

它描述的是：

```text
这一层解压之后的 tar diff 内容身份
```

不是 registry 中 compressed blob 的 digest。

---

### 7.2 chainID：多层顺序叠加后的身份

OCI 定义了 chainID。

对于单层：

```text
ChainID(L0) = DiffID(L0)
```

对于多层：

```text
ChainID(L0|...|Ln)
  = Digest(ChainID(L0|...|Ln-1) + " " + DiffID(Ln))
```

所以：

```text
chainID0 = d0

chainID1 = sha256(chainID0 + " " + d1)

chainID2 = sha256(chainID1 + " " + d2)
```

chainID 的本质是：

```text
从底到顶应用这一组 diffID 后得到的 rootfs 状态身份
```

它是顺序敏感的：

```text
[d0, d1, d2] != [d0, d2, d1]
```

---

### 7.3 snapshot key/name：snapshotter 层面的名字

unpack 时，containerd 通常用 chainID 作为 committed snapshot 的 key/name：

```text
snapshot key = chainID.String()
```

例如：

```text
sha256:d0
  -> committed snapshot for first layer

sha256:chain(d0,d1)
  -> committed snapshot for first two layers

sha256:chain(d0,d1,d2)
  -> committed snapshot for full image rootfs
```

但是 overlayfs 真实目录不是：

```text
snapshots/sha256:xxxx
```

而是：

```text
snapshots/1/fs
snapshots/2/fs
snapshots/3/fs
```

metadata.db 里维护：

```text
key/name: sha256:<chainID>  -> internal id: 3
```

---

### 7.4 三者关系总结

```text
compressed layer digest
  registry/content store identity
  sha256:<compressed-blob>

diffID
  uncompressed tar identity
  sha256:<uncompressed-tar>

chainID
  cumulative rootfs identity
  sha256:<ordered-diffid-chain>

snapshot key/name
  snapshotter metadata key
  often chainID string

snapshot internal ID
  overlayfs local directory id
  snapshots/<number>/fs
```

再换一种说法：

```text
compressed digest:
  我下载的是哪个 blob？

diffID:
  这个 blob 解压后内容是否正确？

chainID:
  从底到顶叠完这一组 layer 后的 rootfs 是谁？

snapshot key:
  snapshotter 里如何命名这个 rootfs 状态？

snapshot internal id:
  overlayfs 本地实际目录在哪？
```

---

## 8. overlayfs snapshotter 的 Prepare / Mount / Commit / Remove

overlayfs snapshotter 的核心源码路径通常在：

```text
plugins/snapshots/overlay/overlay.go
```

或者老版本中类似：

```text
snapshots/overlay/overlay.go
```

其本地目录结构大致是：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
├── metadata.db
└── snapshots/
    ├── 1/
    │   └── fs/
    ├── 2/
    │   ├── fs/
    │   └── work/
    └── ...
```

---

### 8.1 Prepare：创建 active snapshot

调用形式：

```go
mounts, err := snapshotter.Prepare(ctx, key, parent)
```

含义：

```text
基于 parent committed snapshot
创建一个新的 active snapshot
返回这个 active snapshot 应该如何 mount
```

overlayfs 底层会创建类似目录：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
└── snapshots/
    └── 42/
        ├── fs/
        └── work/
```

其中：

```text
fs/   = upperdir
work/ = overlayfs workdir
```

如果是 unpack 某一层：

```text
key    = extract-xxxx-<chainID>
parent = previous chainID
```

如果是创建容器：

```text
key    = container writable snapshot key
parent = image top chainID
```

Prepare 可以理解为：

```text
我要准备一个可写层，父层是 parent，请给我一个 mount 方案。
```

---

### 8.2 Mount / Mounts：返回 mount instructions

snapshotter 的 `Mounts` 不一定直接执行 Linux `mount(2)`。

它更多是返回一组 mount instruction：

```go
[]mount.Mount{
    {
        Type:   "overlay",
        Source: "overlay",
        Options: []string{
            "workdir=...",
            "upperdir=...",
            "lowerdir=...",
        },
    },
}
```

overlayfs snapshotter 大体逻辑：

```go
if no parent {
    return bind mount of current fs
}

options := []string{}

if active {
    options = append(options,
        "workdir=<current>/work",
        "upperdir=<current>/fs",
    )
}

options = append(options,
    "lowerdir=<parent1>/fs:<parent2>/fs:...",
)

return overlay mount with options
```

也就是说：

```text
active snapshot:
  有 upperdir
  有 workdir
  有 lowerdir

view/readonly snapshot:
  通常只有 lowerdir
```

---

### 8.3 Commit：active snapshot 变成 committed snapshot

调用形式：

```go
err := snapshotter.Commit(ctx, name, key)
```

含义：

```text
把 active snapshot key
提交成 immutable committed snapshot name
```

例如 unpack 最后一层：

```text
key  = extract-random-sha256:<top-chainID>
name = sha256:<top-chainID>
```

Commit 不是把整个文件系统复制一份，而是更新 snapshotter metadata：

```text
metadata: active -> committed
key/name: chainID -> internal snapshot id
```

Commit 之后：

```text
这个 snapshot 成为只读的 image layer/rootfs 状态
后续容器会以它作为 parent
```

---

### 8.4 Remove：删除 snapshot metadata 和目录

调用形式：

```go
err := snapshotter.Remove(ctx, key)
```

含义：

```text
删除 snapshot metadata
删除或延迟清理对应 snapshots/<id> 目录
```

典型使用场景：

```text
unpack 失败时删除临时 active snapshot
container 删除时删除 container active snapshot
GC 清理不再被引用的 committed snapshot
```

---

## 9. image committed snapshot 和 container active snapshot

---

### 9.1 image committed snapshot

image unpack 后产生的是 committed snapshots：

```text
committed snapshot S0 = layer0 applied
committed snapshot S1 = layer0 + layer1 applied
committed snapshot S2 = layer0 + layer1 + layer2 applied
```

特点：

```text
只读
可共享
由 image unpack 产生
key/name 通常是 chainID
作为容器 active snapshot 的 parent
```

示意图：

```text
S0: chainID(d0)
  |
  v
S1: chainID(d0,d1)
  |
  v
S2: chainID(d0,d1,d2)   <-- image top committed snapshot
```

---

### 9.2 container active snapshot

创建容器时，containerd 会基于 image top committed snapshot 创建 active snapshot：

```text
active C0
  parent = S2
  upperdir = container writable layer
  workdir  = overlayfs workdir
```

多个容器可以共享同一个 image top snapshot：

```text
                  image top committed snapshot
                         S2
                          |
          +---------------+---------------+
          |                               |
 container A active                 container B active
 upperdir A                         upperdir B
```

特点：

```text
可写
属于某个容器
记录容器运行时产生的文件系统变化
删除容器时通常会被清理
```

---

### 9.3 两者对比

| 对象 | 来源 | 是否可写 | 是否可共享 | 典型 key | 作用 |
| --- | --- | --: | --: | --- | --- |
| image committed snapshot | image unpack | 否 | 是 | chainID | 镜像 rootfs 状态 |
| container active snapshot | container create | 是 | 否 | container snapshot key | 容器可写层 |

---

## 10. containerd 如何生成 overlayfs lowerdir / upperdir / workdir

假设一个镜像有三层，unpack 后 overlayfs metadata 映射如下：

```text
chainID0 -> snapshot id 10
chainID1 -> snapshot id 11
chainID2 -> snapshot id 12
```

容器创建 active snapshot：

```text
container active key -> snapshot id 20
parent = chainID2
```

目录结构可能是：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/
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

生成 mount 信息时，containerd 会把 parent chain 向上展开成 parent IDs：

```text
ParentIDs = [12, 11, 10]
```

然后生成：

```text
upperdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/20/fs

workdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/20/work

lowerdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/12/fs:
         /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/11/fs:
         /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/10/fs
```

最终 mount instruction 类似：

```text
type:   overlay
source: overlay
options:
  - workdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/20/work
  - upperdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/20/fs
  - lowerdir=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/12/fs:/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/11/fs:/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/10/fs
```

---

### 10.1 文件读取路径

```text
merged rootfs
   |
   | lookup /etc/hosts
   v

upperdir: snapshots/20/fs
   |
   | if not found
   v
lowerdir[0]: snapshots/12/fs
   |
   | if not found
   v
lowerdir[1]: snapshots/11/fs
   |
   | if not found
   v
lowerdir[2]: snapshots/10/fs
```

---

### 10.2 文件写入路径

容器写文件：

```text
write /app/data.log
  -> snapshots/20/fs/app/data.log
```

容器删除 lowerdir 里的文件：

```text
delete /etc/foo
  -> create whiteout in snapshots/20/fs/etc/
```

所以：

```text
容器自己的改动都在 active snapshot 的 upperdir 里
image committed snapshots 不会被修改
```

---

## 11. containerd-shim / runc 最终拿到什么

到 runtime 阶段，containerd-shim / runc 已经不关心：

```text
manifest
config blob
compressed layer blob
content store
diffID
chainID 计算过程
```

它们关心的是：

```text
一个 OCI bundle
一个 config.json
一个已经准备好的 rootfs mount
```

典型路径：

```text
/run/containerd/io.containerd.runtime.v2.task/k8s.io/<container-id>/
├── config.json
└── rootfs/
```

其中 `rootfs/` 是 overlay mount 的 merged view：

```bash
mount -t overlay overlay \
  -o lowerdir=...,upperdir=...,workdir=... \
  /run/containerd/io.containerd.runtime.v2.task/k8s.io/<container-id>/rootfs
```

runc 看到的是 OCI Runtime Spec：

```json
{
  "root": {
    "path": "rootfs",
    "readonly": false
  },
  "process": {
    "args": ["/bin/sh"]
  },
  "mounts": [
    {
      "destination": "/proc",
      "type": "proc",
      "source": "proc"
    }
  ]
}
```

所以完整路径是：

```text
content store
  -> snapshotter
  -> active snapshot
  -> overlay merged rootfs
  -> OCI bundle rootfs
  -> runc
```

runc 不需要知道镜像是怎么 pull 的，也不需要知道 layer 是几个。它只拿到一个普通的 rootfs 目录，然后按 OCI config.json 做：

```text
namespace
mount
cgroup
capability
seccomp
noNewPrivileges
execve
```

---

## 12. 一组真实命令：观察完整链路

下面用 `busybox` 举例。

---

### 12.1 拉取并 unpack

```bash
sudo ctr -n k8s.io images pull \
  --snapshotter overlayfs \
  --platform linux/amd64 \
  --print-chainid \
  docker.io/library/busybox:latest
```

---

### 12.2 查看 image

```bash
sudo ctr -n k8s.io images ls | grep busybox
```

也可以 inspect：

```bash
sudo ctr -n k8s.io images inspect docker.io/library/busybox:latest
```

---

### 12.3 查看 content store

```bash
sudo ctr -n k8s.io content ls
```

直接看目录：

```bash
sudo tree -L 3 /var/lib/containerd/io.containerd.content.v1.content
```

典型结构：

```text
/var/lib/containerd/io.containerd.content.v1.content/
└── blobs/
    └── sha256/
        ├── <manifest>
        ├── <config>
        └── <layer>
```

---

### 12.4 查看 manifest / config

先从 image inspect 中拿到 manifest digest：

```bash
sudo ctr -n k8s.io images inspect docker.io/library/busybox:latest
```

查看 manifest：

```bash
sudo ctr -n k8s.io content get sha256:<manifest-digest> | jq
```

从 manifest 中拿到 config digest 后：

```bash
sudo ctr -n k8s.io content get sha256:<config-digest> | jq '.rootfs.diff_ids'
```

你会看到：

```json
["sha256:<diffID>"]
```

对于多层镜像，这里会有多个 diffID。

---

### 12.5 查看 snapshots

不同版本 ctr 命令略有区别，可能是：

```bash
sudo ctr -n k8s.io snapshots --snapshotter overlayfs ls
```

或者：

```bash
sudo ctr -n k8s.io snapshot ls
```

再看 overlayfs 目录：

```bash
sudo tree -L 3 /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs
```

典型：

```text
/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs
├── metadata.db
└── snapshots
    ├── 1
    │   └── fs
    └── 2
        ├── fs
        └── work
```

---

### 12.6 创建容器但不启动

```bash
sudo ctr -n k8s.io containers create \
  --snapshotter overlayfs \
  docker.io/library/busybox:latest \
  demo-busybox \
  sleep 3600
```

此时再看 snapshots，通常会看到多了一个 active snapshot。

---

### 12.7 启动 task

```bash
sudo ctr -n k8s.io tasks start -d demo-busybox
```

查看 shim runtime bundle：

```bash
sudo ls -R /run/containerd/io.containerd.runtime.v2.task/k8s.io/demo-busybox
```

重点看：

```text
config.json
rootfs/
```

也可以查看 mount：

```bash
mount | grep demo-busybox
mount | grep overlay
```

---

## 13. containerd 配置里 snapshotter 在哪里指定

Kubernetes 节点上的 containerd 配置通常在：

```text
/etc/containerd/config.toml
```

containerd 2.x 的第 3 版配置将默认 snapshotter 放在 CRI image 插件下，运行时配置由 runtime 插件管理。

```toml
version = 3

[plugins."io.containerd.cri.v1.images"]
  snapshotter = "overlayfs"

[plugins."io.containerd.cri.v1.runtime".containerd]
  default_runtime_name = "runc"

[plugins."io.containerd.cri.v1.runtime".containerd.runtimes.runc]
  runtime_type = "io.containerd.runc.v2"
```

containerd 1.7 使用第 2 版配置，常见写法如下。

```toml
version = 2

root = "/var/lib/containerd"
state = "/run/containerd"

[plugins."io.containerd.grpc.v1.cri".containerd]
  snapshotter = "overlayfs"
  default_runtime_name = "runc"

[plugins."io.containerd.grpc.v1.cri".containerd.runtimes.runc]
  runtime_type = "io.containerd.runc.v2"
```

overlayfs snapshotter 自身也可能有插件配置：

```toml
[plugins."io.containerd.snapshotter.v1.overlayfs"]
  mount_options = ["index=off"]
```

注册 Nydus 插件后，containerd 2.x 可在 CRI image 插件下选择默认 snapshotter。

```toml
[plugins."io.containerd.cri.v1.images"]
  snapshotter = "nydus"
```

这时 containerd 高层链路仍然是：

```text
image -> snapshotter -> rootfs
```

但 snapshotter 的实现不再是传统 overlayfs eager unpack，而是 Nydus 自己的 lazy rootfs 机制。

---

## 14. 源码阅读路径

建议按下面顺序阅读。

---

### 14.1 第一组：pull / resolver / fetch

路径：

```text
client/pull.go
core/remotes/docker/resolver.go
core/images/handlers.go
```

重点看：

```text
resolver.Resolve()
fetcher.Fetch()
descriptor graph traversal
content.Store writer
image metadata create/update
```

理解目标：

```text
image reference 如何变成 manifest descriptor
manifest/config/layers 如何被遍历
blobs 如何写入 content store
image metadata 如何记录 name -> target descriptor
```

---

### 14.2 第二组：unpack / apply layers

路径：

```text
pkg/rootfs/apply.go
client/image.go
core/diff/
```

重点看：

```text
ApplyLayers
ApplyLayer
identity.ChainID
snapshotter.Prepare
applier.Apply
snapshotter.Commit
```

这是理解 unpack 的核心。

你要重点抓住：

```text
chainID 计算
parent chainID
临时 unpack key
Prepare
Apply
diffID 校验
Commit
```

---

### 14.3 第三组：overlayfs snapshotter

路径：

```text
plugins/snapshots/overlay/overlay.go
core/snapshots/storage/
```

重点看：

```text
NewSnapshotter
Prepare
View
Mounts
Commit
Remove
upperPath
workPath
lowerdir generation
metadata.db mapping
```

理解目标：

```text
snapshot key 如何映射到 internal id
active snapshot 如何创建 fs/work
committed snapshot 如何复用已有 fs
lowerdir / upperdir / workdir 如何生成
```

---

### 14.4 第四组：container create / task / shim / runc

路径：

```text
client/container.go
client/task.go
runtime/v2/
cmd/containerd-shim-runc-v2/
pkg/oci/
```

重点看：

```text
WithNewSnapshot
container metadata
task start
OCI bundle generation
rootfs mount
runc create/start
```

理解目标：

```text
image top committed snapshot 如何变成 container active snapshot
containerd-shim 如何准备 bundle
runc 最终如何拿到 rootfs
```

---

## 15. 把完整链路串起来

完整流程如下：

```text
1. kubelet requests PullImage
   |
   v
2. containerd CRI plugin calls image pull
   |
   v
3. resolver resolves image reference
   |
   v
4. fetcher downloads:
      index / manifest / config / compressed layers
   |
   v
5. content store stores blobs by digest
   |
   v
6. image metadata records:
      image name -> target manifest descriptor
   |
   v
7. unpack starts:
      read manifest layers
      read config.rootfs.diff_ids
   |
   v
8. for each layer:
      compressed blob digest + uncompressed diffID
      read blob from content store
      decompress
      snapshotter.Prepare(tempKey, parentChainID)
      apply tar diff into mounted snapshot
      verify diffID
      snapshotter.Commit(chainID, tempKey)
   |
   v
9. image top committed snapshot exists:
      key/name = top chainID
   |
   v
10. container create:
      snapshotter.Prepare(containerSnapshotKey, topChainID)
   |
   v
11. overlayfs snapshotter returns:
      lowerdir = image committed snapshots
      upperdir = container active fs
      workdir  = container active work
   |
   v
12. containerd-shim mounts rootfs into OCI bundle:
      /run/containerd/io.containerd.runtime.v2.task/<ns>/<id>/rootfs
   |
   v
13. runc reads config.json:
      root.path = rootfs
   |
   v
14. runc sets namespaces/cgroups/mounts and execve() process.args
```

---

## 16. Dragonfly / Nydus 放回这条链路

现在可以重新理解 Dragonfly / Nydus 的位置。

```text
Dragonfly:
  mainly affects step 3-5
  resolver/fetcher/blob download path

Nydus:
  mainly affects step 7-12
  snapshotter/rootfs/lazy mount path
```

更具体地说：

```text
overlayfs snapshotter:
  content blob
    -> full decompress/apply
    -> local committed snapshots
    -> normal overlay rootfs

nydus snapshotter:
  image artifact / bootstrap / blob cache
    -> lazy file access
    -> remote/lazy rootfs view
```

所以：

```text
Dragonfly 优化 content distribution
Nydus 重定义 snapshotter/rootfs materialization
```

containerd 的核心抽象刚好把这两件事拆开：

```text
content store 管内容
snapshotter 管 rootfs
```

关于两者接入位置的差异，可继续读 [Dragonfly 与 Nydus 如何接入 containerd](../dragonfly-nydus-containerd-integration/)。

---

## 17. 推荐实验顺序

如果要动手验证，建议按下面顺序做。

---

### 实验 1：只观察 content store

目标：理解 pull 后本地有哪些 blobs。

```bash
sudo ctr -n k8s.io images pull \
  --snapshotter overlayfs \
  --platform linux/amd64 \
  docker.io/library/busybox:latest

sudo ctr -n k8s.io content ls
sudo tree -L 3 /var/lib/containerd/io.containerd.content.v1.content
```

关注：

```text
manifest digest
config digest
compressed layer digest
```

---

### 实验 2：观察 manifest/config/diffID

目标：理解 compressed digest 和 diffID 的区别。

```bash
sudo ctr -n k8s.io images inspect docker.io/library/busybox:latest
sudo ctr -n k8s.io content get sha256:<manifest-digest> | jq
sudo ctr -n k8s.io content get sha256:<config-digest> | jq '.rootfs.diff_ids'
```

关注：

```text
manifest.layers[].digest
config.rootfs.diff_ids[]
```

---

### 实验 3：观察 snapshotter

目标：理解 unpack 后 committed snapshots 的存在。

```bash
sudo ctr -n k8s.io snapshots --snapshotter overlayfs ls
sudo tree -L 3 /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs
```

关注：

```text
metadata.db
snapshots/<id>/fs
chainID -> snapshot internal id
```

---

### 实验 4：创建容器，观察 active snapshot

目标：理解 image committed snapshot 和 container active snapshot 的区别。

```bash
sudo ctr -n k8s.io containers create \
  --snapshotter overlayfs \
  docker.io/library/busybox:latest \
  demo-busybox \
  sleep 3600

sudo ctr -n k8s.io snapshots --snapshotter overlayfs ls
sudo tree -L 3 /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs
```

关注：

```text
新出现的 active snapshot
它的 parent 是 image top chainID
它有 upperdir/workdir
```

---

### 实验 5：启动 task，观察 runtime bundle

目标：理解 runc 最终拿到什么。

```bash
sudo ctr -n k8s.io tasks start -d demo-busybox

sudo ls -R /run/containerd/io.containerd.runtime.v2.task/k8s.io/demo-busybox
sudo cat /run/containerd/io.containerd.runtime.v2.task/k8s.io/demo-busybox/config.json | jq '.root'
mount | grep overlay
```

关注：

```text
config.json
rootfs/
overlay mount lowerdir/upperdir/workdir
```

---

## 18. 一句话复盘

这条链路可以最终压缩成：

```text
pull:
  registry -> content store

unpack:
  content store compressed layer
    -> decompress
    -> apply tar diff
    -> snapshotter committed snapshot

container create:
  image top committed snapshot
    -> container active snapshot
    -> overlayfs upperdir/workdir/lowerdir

runtime:
  containerd-shim mounts rootfs
    -> runc reads config.json
    -> runc starts process
```

或者更短：

```text
content store 保存“镜像内容”
snapshotter 生成“可挂载 rootfs”
shim/runc 运行“已经准备好的 OCI bundle”
```
