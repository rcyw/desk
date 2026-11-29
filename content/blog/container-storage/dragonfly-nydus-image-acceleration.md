---
title: 'Dragonfly 与 Nydus：镜像分发加速与容器启动加速'
description: 区分 Dragonfly 的 P2P 镜像分发和 Nydus 的按需读取，了解两者如何组合以缩短拉取与启动等待。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: 'containerd · CRI configuration'
    url: https://github.com/containerd/containerd/blob/v2.3.1/docs/cri/config.md
    revision: 'v2.3.1'
  - label: 'Dragonfly 官方文档'
    url: https://d7y.io/docs/
  - label: 'Dragonfly Kubernetes Quick Start'
    url: https://d7y.io/docs/getting-started/quick-start/kubernetes/
  - label: 'Dragonfly containerd 集成'
    url: https://d7y.io/docs/operations/integrations/container-runtime/containerd/
  - label: 'Dragonfly Nydus 集成'
    url: https://d7y.io/docs/operations/integrations/container-runtime/nydus/
  - label: 'Nydus 官方网站'
    url: https://nydus.dev/
  - label: 'Nydus GitHub 仓库'
    url: https://github.com/dragonflyoss/nydus
  - label: 'nydus-snapshotter GitHub 仓库'
    url: https://github.com/containerd/nydus-snapshotter
  - label: 'containerd hosts.toml 文档'
    url: https://github.com/containerd/containerd/blob/v2.3.1/docs/hosts.md
    revision: 'v2.3.1'
---

> 本文介绍 Dragonfly 如何加速镜像和制品分发，以及 Nydus 如何通过按需读取缩短容器启动等待。两者接入 containerd 的位置和配置见 [Dragonfly 与 Nydus 如何接入 containerd：镜像拉取与 Snapshotter](../dragonfly-nydus-containerd-integration/)。

---

## 1. 一句话理解

### Dragonfly 是什么？

**Dragonfly 是一个基于 P2P 的大规模文件 / 镜像 / OCI Artifact / 模型文件分发系统。**

它常见的云原生用途是：

> **做 Kubernetes 集群中的镜像拉取加速，降低 Registry 压力，提升大规模发布时的镜像分发效率。**

所以你可以先这样理解：

```text
Dragonfly = 集群级镜像下载加速器 + P2P 分发系统
```

但更准确地说，它不只加速镜像，也可以加速：

- 容器镜像
- OCI Artifact
- AI / ML 模型文件
- 依赖包
- 缓存文件
- 日志文件
- 其他大文件分发

---

### Nydus 是什么？

**Nydus 是一种面向容器镜像的 lazy pulling / 按需加载方案。**

它通常以 containerd snapshotter 的形式工作。

可以先这样理解：

```text
Nydus = 镜像格式 + snapshotter + 按需加载文件系统
```

它解决的问题不是“从哪里下载更快”，而是：

> **容器能不能不等完整镜像下载完成，就先启动起来。**

---

### 二者的核心区别

```text
Dragonfly 解决：镜像 / 文件从哪里下载更快
Nydus     解决：镜像是否需要完整下载后才能启动
```

组合起来就是：

```text
Dragonfly + Nydus = P2P 分发加速 + 镜像按需加载
```

---

## 2. 普通拉镜像为什么慢？

普通 Kubernetes 拉镜像路径大致是：

```text
Pod 创建
  ↓
kubelet
  ↓
CRI
  ↓
containerd
  ↓
远端 Registry
  ↓
下载 manifest / config / layers
  ↓
解压 layer
  ↓
创建 rootfs
  ↓
启动容器
```

如果一个 100 节点集群同时部署同一个大镜像，例如 3GB：

```text
Node-1   ───────► Registry
Node-2   ───────► Registry
Node-3   ───────► Registry
...
Node-100 ───────► Registry
```

会出现几个问题：

1. 每个节点都要从 Registry 拉一遍。
2. Registry 带宽压力非常大。
3. 跨地域 / 跨机房下载慢。
4. 镜像越大，冷启动越慢。
5. 大规模发布时容易形成“镜像拉取风暴”。
6. 节点本地没有缓存时，启动延迟明显。

所以镜像加速本质上不是单纯“换一个镜像源”，而是要解决两个核心问题：

```text
1. 大规模重复下载
2. 容器启动前必须等待完整镜像下载
```

其中：

```text
Dragonfly 主要解决第 1 个问题
Nydus     主要解决第 2 个问题
```

---

## 3. Dragonfly 解决什么问题？

Dragonfly 主要解决的是：

> **同一个镜像 / 文件，不要让每个节点都从 Registry 下载，而是让节点之间通过 P2P 互相分发。**

没有 Dragonfly：

```text
Node-A ─────► Registry
Node-B ─────► Registry
Node-C ─────► Registry
Node-D ─────► Registry
```

有 Dragonfly：

```text
第一次：
Node-A ─────► Registry 下载镜像 layer
Node-A 本地缓存 layer

后续：
Node-B ─────► Node-A 获取部分数据
Node-C ─────► Node-A / Node-B 获取部分数据
Node-D ─────► Node-B / Node-C 获取部分数据
```

也就是：

```text
Registry 压力下降
节点之间互相传输
下载速度提升
跨地域带宽减少
大规模发布更稳定
```

---

## 4. Dragonfly 的核心组件

可以按 Kubernetes 的控制面 / 数据面思路来理解 Dragonfly。

---

### 4.1 Manager

Manager 是管理面组件，负责：

- 管理多个 P2P 集群
- 动态配置
- 数据采集
- 控制台
- 集群关系维护

可以理解为：

```text
Manager = 管理面 / 控制台 / 配置中心
```

---

### 4.2 Scheduler

Scheduler 是调度器。

当某个节点要下载镜像 layer 时，Scheduler 会判断：

```text
这个文件谁有？
哪个 Peer 离你更近？
哪个 Peer 当前负载低？
是否需要 Seed Peer 回源？
如何安排 piece 分片下载？
```

可以理解为：

```text
Scheduler = P2P 下载路径调度器
```

它不是直接传输数据，而是负责决定：

```text
Peer-A 应该从谁那里拿数据
Peer-B 应该从谁那里拿数据
Seed Peer 是否需要回源
```

---

### 4.3 Seed Peer

Seed Peer 可以理解成：

```text
P2P 网络中的稳定种子节点 / 回源节点 / 中心缓存节点
```

它通常承担：

1. 从真实 Registry 回源下载。
2. 缓存热点镜像数据。
3. 向普通 Peer 分发数据。
4. 在 P2P 网络里作为 root node。

简化理解：

```text
Seed Peer = 比普通 Peer 更稳定、更适合回源和缓存的 Peer
```

---

### 4.4 Peer / dfdaemon

Peer 通常指运行在每个节点上的 Dragonfly 客户端，也就是 `dfdaemon`。

```text
每个 Kubernetes Node 上一个 dfdaemon
```

它做几件事：

1. 作为本机 containerd 的 HTTP Proxy。
2. 接收 containerd 的镜像拉取请求。
3. 向 Scheduler 注册下载任务。
4. 从 Seed Peer / 其他 Peer 下载数据分片。
5. 本地缓存数据。
6. 同时向其他节点上传自己已有的数据。

可以理解为：

```text
Peer / dfdaemon = 节点侧代理 + 缓存 + P2P 客户端
```

---

## 5. Dragonfly 镜像加速后的完整路径

普通路径：

```text
containerd ─────► Registry
```

Dragonfly 路径：

```text
containerd
  ↓
本机 dfdaemon / Peer HTTP Proxy
  ↓
Scheduler 注册下载任务
  ↓
判断数据来源
  ↓
Seed Peer / 其他 Peer / Registry
  ↓
分片下载
  ↓
返回给 containerd
  ↓
containerd 继续按普通镜像流程处理
```

架构图：

```text
                         ┌─────────────────┐
                         │     Manager     │
                         │ 配置 / 控制台 / 观测 │
                         └────────┬────────┘
                                  │
                                  ▼
┌────────────┐             ┌──────────────┐
│ Registry   │◄────────────│  Seed Peer   │
└────────────┘   回源下载    └──────┬───────┘
                                  │
                                  ▼
                           ┌──────────────┐
                           │  Scheduler   │
                           │  调度 P2P 来源 │
                           └──────┬───────┘
                                  │
        ┌─────────────────────────┼─────────────────────────┐
        ▼                         ▼                         ▼
┌──────────────┐           ┌──────────────┐           ┌──────────────┐
│ Node-A Peer  │◄─────────►│ Node-B Peer  │◄─────────►│ Node-C Peer  │
│ dfdaemon     │           │ dfdaemon     │           │ dfdaemon     │
└──────┬───────┘           └──────┬───────┘           └──────┬───────┘
       │                          │                          │
       ▼                          ▼                          ▼
 containerd                  containerd                  containerd
```

核心点：

> containerd 以为自己在拉 Registry，实际上请求被本机 Dragonfly Peer 接管了。

---

## 6. Dragonfly 加速的本质

Dragonfly 的加速不是魔法，本质是三件事：

---

### 6.1 P2P 分片下载

镜像 layer 被拆成多个 piece：

```text
layer.tar.gz
  ├── piece-1
  ├── piece-2
  ├── piece-3
  └── piece-4
```

不同 piece 可以来自不同 Peer：

```text
Node-A 拿 piece-1
Node-B 拿 piece-2
Node-C 拿 piece-3
Seed   拿 piece-4
```

最后本机拼起来返回给 containerd。

---

### 6.2 节点缓存

如果某个节点已经拉过这个 layer：

```text
/var/lib/dragonfly/cache/...
```

后面再拉同一个 layer，就可以命中本地缓存。

缓存层级大致包括：

```text
本地 Peer 缓存
  ↓
其他 Peer 缓存
  ↓
Seed Peer 缓存
  ↓
Registry 回源
```

---

### 6.3 Registry 减压

大规模发布时，Registry 不再承受所有节点的完整下载压力。

没有 Dragonfly：

```text
1000 个节点 × 3GB = 约 3TB Registry 出流量
```

有 Dragonfly：

```text
少量回源 + 集群内 P2P 分发
```

这对私有镜像仓库、大规模发布、跨地域集群尤其重要。

---

## 7. 如何在 Kubernetes 中使用 Dragonfly 做镜像加速？

通常路径是：

```text
1. 使用 Helm 部署 Dragonfly
2. 每个节点运行 dfdaemon
3. 配置 containerd 使用 Dragonfly 作为 registry mirror / proxy
4. 拉镜像验证是否命中 Dragonfly
```

---

### 7.1 Helm 安装 Dragonfly

示例：

```bash
helm repo add dragonfly https://dragonflyoss.github.io/helm-charts/

helm install --wait \
  --create-namespace \
  --namespace dragonfly-system \
  dragonfly dragonfly/dragonfly \
  -f values.yaml
```

安装后检查组件：

```bash
kubectl get pods -n dragonfly-system
```

典型组件包括：

```text
dragonfly-manager
dragonfly-scheduler
dragonfly-seed-client
dragonfly-client
```

---

### 7.2 containerd 接入 Dragonfly：方式一，dfinit 自动注入

可以在 Helm values 里配置 `dfinit` 自动修改 containerd 配置。

示例：

```yaml
client:
  dfinit:
    enable: true
    config:
      containerRuntime:
        containerd:
          configPath: /etc/containerd/config.toml
          registries:
            - hostNamespace: docker.io
              serverAddr: https://index.docker.io
              capabilities: ['pull', 'resolve']
```

这种方式比较适合：

```text
Kubernetes 节点较多
希望自动化修改 containerd 配置
希望通过 Helm values 管理接入
```

---

### 7.3 containerd 接入 Dragonfly：方式二，手动配置 hosts.toml

containerd 新的 registry 配置推荐使用 `hosts.toml`。

以下为 containerd 1.x 的第 2 版写法。containerd 2.x 的 registry 配置位于 CRI image 插件下，版本对照见 [接入 containerd 一文](../dragonfly-nydus-containerd-integration/)。

```toml
version = 2

[plugins."io.containerd.grpc.v1.cri".registry]
  config_path = "/etc/containerd/certs.d"
```

然后创建目录：

```bash
mkdir -p /etc/containerd/certs.d/docker.io
```

创建 `/etc/containerd/certs.d/docker.io/hosts.toml`：

```toml
server = "https://index.docker.io"

[host."http://127.0.0.1:4001"]
  capabilities = ["pull", "resolve"]

[host."http://127.0.0.1:4001".header]
  X-Dragonfly-Registry = "https://index.docker.io"
```

这里的关键点是：

```text
127.0.0.1:4001 = 本机 dfdaemon 暴露给 containerd 的代理地址
X-Dragonfly-Registry = 告诉 dfdaemon 真实上游 registry 是谁
```

然后重启 containerd：

```bash
systemctl restart containerd
```

---

### 7.4 验证是否走 Dragonfly

拉一个镜像：

```bash
crictl pull alpine:3.19
```

或者使用 nerdctl：

```bash
nerdctl pull alpine:3.19
```

查看 Dragonfly client 日志：

```bash
kubectl -n dragonfly-system logs <dragonfly-client-pod>
```

如果看到类似：

```text
download task succeeded
```

说明镜像下载请求已经经过 Dragonfly。

也可以观察：

```text
是否命中本地缓存
是否从其他 Peer 下载
是否触发 Seed Peer 回源
是否直接访问 Registry
```

---

## 8. Dragonfly 适合什么场景？

适合：

1. Kubernetes 集群节点很多。
2. 镜像经常大规模同时拉取。
3. 私有 Registry 压力大。
4. 跨地域 / 跨机房分发慢。
5. CI/CD 发布时镜像拉取成为瓶颈。
6. 希望不改镜像格式，先做分发层优化。
7. 需要分发 AI 模型、大文件、依赖包、缓存文件。

不一定适合：

1. 只有几个节点的小集群。
2. 镜像都很小。
3. 节点本地镜像缓存命中率已经很高。
4. 瓶颈不是网络，而是应用启动慢。
5. Registry 已经离节点很近，并且带宽充足。

---

## 9. Nydus 解决什么问题？

如果 Dragonfly 解决的是：

```text
镜像从哪里下载更快
```

那么 Nydus 解决的是：

```text
容器能不能不等完整镜像下载完就启动
```

普通 OCI 镜像启动通常需要：

```text
下载完整 layer
  ↓
解压 layer
  ↓
合并成 rootfs
  ↓
启动容器
```

对于大镜像，可能有一个典型浪费：

```text
镜像 5GB
但容器启动时只需要读取 /bin/app 和少量依赖
```

普通 OCI 拉取仍然要等待相关 layer 下载完成。

Nydus 的思路是：

```text
先拿到文件系统元数据
容器先启动
真正访问某个文件时，再按 chunk 下载对应数据
```

---

## 10. Nydus 的核心思想：按需加载

Nydus 把镜像重新组织成更适合按需读取的格式。

传统 OCI 镜像：

```text
先下载整个压缩 layer
再解压
再启动
```

Nydus 镜像：

```text
先获取 bootstrap 元数据
容器可以先启动
访问文件时再下载对应 chunk
```

例如容器启动时访问：

```bash
/bin/app
/lib/libc.so
/etc/ssl/certs/...
```

Nydus 只需要加载这些文件对应的数据块，而不是把整个镜像全部下载下来。

---

## 11. Nydus 架构

Nydus 通常以 containerd external snapshotter 形式工作：

```text
kubelet
  ↓
CRI
  ↓
containerd
  ↓
nydus snapshotter
  ↓
nydusd / FUSE / EROFS / virtiofs
  ↓
远端 Registry / Dragonfly / OSS / S3
```

普通 containerd 使用 overlayfs snapshotter：

```text
containerd
  ↓
overlayfs snapshotter
  ↓
本地完整 rootfs
```

Nydus 使用 nydus snapshotter：

```text
containerd
  ↓
nydus snapshotter
  ↓
远程按需读取 chunk
  ↓
本地缓存
```

---

## 12. Nydus 镜像格式：RAFS

Nydus 的核心格式叫 RAFS：

```text
RAFS = Registry Acceleration File System
```

可以理解为：

```text
面向容器镜像优化的只读文件系统格式
```

它会把镜像拆成：

```text
Nydus Image
  ├── bootstrap 元数据
  │     ├── 文件树
  │     ├── inode 信息
  │     ├── chunk 索引
  │     └── digest / 校验信息
  │
  └── blob 数据块
        ├── chunk-1
        ├── chunk-2
        ├── chunk-3
        └── chunk-N
```

容器启动时先拿 bootstrap，就知道：

```text
有哪些文件？
每个文件在哪些 chunk 里？
chunk 去哪里下载？
chunk 的 digest 是什么？
```

当进程真正访问某个文件时，Nydus 再按需下载对应 chunk。

---

## 13. 如何使用 Nydus？

通常步骤是：

```text
1. 安装 nydus snapshotter
2. 把普通 OCI 镜像转换成 Nydus 镜像
3. containerd 使用 nydus snapshotter 运行
4. 观察 lazy pulling 效果
```

---

### 13.1 安装 nydus snapshotter

Nydus snapshotter 是 containerd 的外部插件，负责让 containerd 能够使用 Nydus 镜像。

简化理解：

```text
containerd 本身负责容器生命周期
nydus snapshotter 负责给 containerd 提供按需加载的 rootfs
```

---

### 13.2 把普通 OCI 镜像转换成 Nydus 镜像

可以使用 `nydusify`：

```bash
nydusify convert \
  --source myregistry/repo:tag \
  --target myregistry/repo:tag-nydus
```

示例：

```bash
DOCKERHUB_REPO_NAME=<your_dockerhub_repo_name>

sudo nydusify convert \
  --nydus-image /usr/local/bin/nydus-image \
  --source alpine:3.19 \
  --target $DOCKERHUB_REPO_NAME/alpine:3.19-nydus
```

转换后，你得到的是一个 Nydus 格式的镜像。

---

### 13.3 使用 nydus snapshotter 运行

本地测试可以使用 nerdctl：

```bash
sudo nerdctl --snapshotter nydus run --rm -it \
  myregistry/repo:tag-nydus
```

示例：

```bash
sudo nerdctl --snapshotter nydus run --rm -it \
  $DOCKERHUB_REPO_NAME/alpine:3.19-nydus
```

这时 containerd 会通过 nydus snapshotter 运行镜像，而不是普通 overlayfs snapshotter。

---

## 14. Dragonfly 与 Nydus 的区别

| 维度 | Dragonfly | Nydus |
| --- | --- | --- |
| 解决问题 | 大规模分发慢 | 容器启动要等完整镜像下载 |
| 核心能力 | P2P 下载、缓存、回源减压 | Lazy Pulling、按需加载、chunk 去重 |
| 所在位置 | containerd 前面的代理 / 分发系统 | containerd snapshotter / 文件系统层 |
| 是否改变镜像格式 | 通常不要求改变原 OCI 镜像 | 通常需要 Nydus 格式 |
| 重点 | “从哪里下载更快” | “不用完整下载也能启动” |
| 最适合 | 大集群、大规模发布、热点镜像 | 大镜像、冷启动优化、弹性扩容 |
| 可以一起用吗 | 可以 | 可以 |

一句话：

```text
Dragonfly = 下载分发加速
Nydus     = 镜像访问与启动加速
Dragonfly + Nydus = 分发加速 + 按需加载
```

---

## 15. Dragonfly + Nydus 组合后的路径

组合后的完整路径：

```text
Pod 创建
  ↓
kubelet
  ↓
containerd
  ↓
nydus snapshotter
  ↓
读取 Nydus bootstrap
  ↓
容器先启动
  ↓
进程访问文件
  ↓
Nydus 按 chunk 请求数据
  ↓
Dragonfly dfdaemon
  ↓
P2P 获取 chunk
  ↓
返回给 Nydus
  ↓
容器继续运行
```

也就是：

```text
Dragonfly 管 chunk 从哪里来
Nydus 管 chunk 什么时候需要
```

架构图：

```text
                    ┌─────────────────────┐
                    │       Registry       │
                    │ Nydus bootstrap/blob │
                    └──────────┬──────────┘
                               │
                               ▼
                         ┌───────────┐
                         │ Seed Peer │
                         └─────┬─────┘
                               │
                               ▼
                         ┌───────────┐
                         │ Scheduler │
                         └─────┬─────┘
                               │
┌──────────────────────────────┼──────────────────────────────┐
│                              │                              │
▼                              ▼                              ▼
Node-A                         Node-B                         Node-C
┌───────────────┐              ┌───────────────┐              ┌───────────────┐
│ containerd    │              │ containerd    │              │ containerd    │
│   ↓           │              │   ↓           │              │   ↓           │
│ nydus snap.   │              │ nydus snap.   │              │ nydus snap.   │
│   ↓           │              │   ↓           │              │   ↓           │
│ dfdaemon      │◄────────────►│ dfdaemon      │◄────────────►│ dfdaemon      │
└───────────────┘              └───────────────┘              └───────────────┘
```

---

## 16. 三种模式对比

### 16.1 只用 Dragonfly

```text
镜像还是普通 OCI 镜像
containerd 还是完整拉取 layer
但 layer 来源可能是其他 Peer，而不是 Registry
```

优点：

```text
接入成本较低
对镜像格式侵入小
适合大规模集群分发
```

缺点：

```text
容器通常还是要等镜像完整下载 / 解压后再启动
```

---

### 16.2 只用 Nydus

```text
镜像变成 Nydus 格式
containerd 通过 nydus snapshotter 按需加载
可以不完整下载就启动
```

优点：

```text
冷启动快
大镜像收益明显
chunk 去重
端到端校验
```

缺点：

```text
需要 snapshotter
需要镜像转换或构建链路支持
运维复杂度更高
```

---

### 16.3 Dragonfly + Nydus

```text
Nydus 决定按需读取哪些 chunk
Dragonfly 决定这些 chunk 从哪个 Peer 下载
```

优点：

```text
启动快
分发快
Registry 压力低
大规模弹性扩容效果好
```

缺点：

```text
链路更复杂
需要同时维护 Dragonfly 和 Nydus
需要关注兼容性、回源、缓存、观测、故障降级
```

---

## 17. 什么时候应该用 Dragonfly？

适合：

1. 集群节点数量较多。
2. 镜像经常大规模同时拉取。
3. 私有 Registry 压力大。
4. 跨地域 / 跨机房分发慢。
5. CI/CD 发布时镜像拉取成为瓶颈。
6. 希望不改镜像格式，先做分发层优化。
7. 除镜像外，还需要分发模型文件、依赖包、大文件缓存。

不一定适合：

1. 只有几个节点的小集群。
2. 镜像都很小。
3. 节点本地镜像缓存命中率已经很高。
4. 瓶颈不是网络，而是应用自身启动慢。
5. Registry 已经离节点很近，并且带宽充足。

---

## 18. 什么时候应该用 Nydus？

适合：

1. 镜像很大，例如 GB 级。
2. 冷启动很慢。
3. 弹性扩容要求快。
4. Serverless / 函数计算 / CI Worker 等场景。
5. 容器启动只访问镜像中的少量文件。
6. 愿意改造镜像构建和运行时链路。

不一定适合：

1. 镜像很小。
2. 应用启动瓶颈在 JVM / 业务初始化 / 网络依赖，而不是镜像拉取。
3. 不想维护额外 snapshotter。
4. 环境对 FUSE / EROFS / snapshotter 插件限制较多。

---

## 19. 最终心智模型

可以这样建立整体理解：

```text
Registry：
  镜像仓库，负责存镜像。

containerd：
  节点上的容器运行时管理组件，负责拉镜像、管理 snapshot、启动容器。

Dragonfly：
  站在 containerd 和 Registry 之间，负责 P2P 分发和缓存。

Nydus：
  站在 containerd snapshotter 层，负责把镜像变成可按需加载的文件系统。

Dragonfly + Nydus：
  Dragonfly 让数据来源更快；
  Nydus 让数据不必一次性全部下载。
```

最终路径可以记成：

```text
普通镜像启动慢：
  等完整镜像下载 + 解压

Dragonfly 优化：
  完整镜像仍要下载，但下载来源从 Registry 变成 P2P

Nydus 优化：
  不等完整镜像下载，访问哪个文件就拉哪个 chunk

Dragonfly + Nydus：
  访问哪个 chunk，就通过 P2P 快速拿哪个 chunk
```

---

## 20. 和你已有容器知识的对应关系

你已经理解 OCI / containerd / runtime / rootfs / snapshotter，可以把它们这样对应：

```text
OCI Image Spec：
  定义镜像 manifest / config / layer 等格式。

containerd：
  负责拉取镜像、管理 content store、snapshotter、调用 runtime。

snapshotter：
  负责把镜像 layer 准备成容器可用的 rootfs。

overlayfs snapshotter：
  传统方式，layer 需要完整下载和解压后合并。

nydus snapshotter：
  按需加载方式，不必完整下载镜像即可提供 rootfs。

Dragonfly：
  不改变 containerd 的生命周期模型，主要接管镜像下载流量和文件分发路径。

runc：
  最终还是拿到准备好的 rootfs，然后根据 OCI config.json 创建容器。
```

也就是说：

```text
Dragonfly 影响的是 image pull / content fetch 阶段
Nydus 影响的是 snapshot / rootfs 准备阶段
runc 仍然负责最后的容器进程创建
```

---

## 21. 推荐下一步学习方向

如果要继续深入，建议按下面顺序学习：

### 阶段一：containerd 镜像拉取链路

重点理解：

```text
kubelet -> CRI -> containerd -> resolver -> fetcher -> content store -> snapshotter
```

镜像拉取和解包的详细路径见 [containerd 如何准备 rootfs：镜像拉取、解包与 OverlayFS 快照](../containerd-image-unpack/)。

问题清单：

1. containerd pull 一个镜像时到底做了什么？
2. manifest / config / layer 分别存在哪里？
3. content store 和 snapshotter 的关系是什么？
4. overlayfs snapshotter 如何 prepare / mount？
5. containerd 如何调用 runc？

---

### 阶段二：Dragonfly 接入 containerd 的真实机制

重点理解：

```text
containerd hosts.toml
registry mirror
HTTP proxy
dfdaemon
scheduler
peer task
piece downloading
```

问题清单：

1. containerd 为什么会把请求发给 dfdaemon？
2. `X-Dragonfly-Registry` 的作用是什么？
3. Dragonfly 如何识别同一个 layer？
4. Scheduler 如何调度 Peer？
5. 缓存命中和回源失败如何处理？

---

### 阶段三：Nydus 与 snapshotter 原理

重点理解：

```text
external snapshotter
RAFS
bootstrap
blob
chunk
lazy pulling
FUSE / EROFS
```

问题清单：

1. snapshotter 在 containerd 中到底是什么角色？
2. overlayfs snapshotter 和 nydus snapshotter 有什么区别？
3. Nydus bootstrap 里保存了什么？
4. 文件访问时如何触发 chunk 下载？
5. lazy pulling 的一致性和完整性如何保证？

---

### 阶段四：Dragonfly + Nydus 生产实践

重点理解：

```text
镜像构建链路
镜像转换
节点插件部署
缓存目录
监控指标
故障降级
灰度策略
```

问题清单：

1. 如何在 CI/CD 中生成 Nydus 镜像？
2. 如何灰度启用 nydus snapshotter？
3. 如果 Dragonfly 故障，能否回退 Registry？
4. 如果 Nydus 按需加载失败，容器如何表现？
5. 如何观测镜像加速效果？

---

## 22. 总结

最终可以浓缩为三句话：

```text
Dragonfly 是 P2P 分发系统，常用于 Kubernetes 镜像加速。
Nydus 是容器镜像 lazy pulling / 按需加载方案，常用于大镜像冷启动优化。
Dragonfly + Nydus 可以同时降低 Registry 压力和缩短容器启动前等待时间。
```

更工程化地说：

```text
Dragonfly 优化的是“数据分发路径”
Nydus 优化的是“镜像访问方式”
containerd 负责把二者接入容器运行时链路
```

对于大规模 Kubernetes 集群、AI 模型分发、大镜像发布、Serverless 冷启动、CI Worker 弹性扩容等场景，这两个项目都非常值得深入学习。
