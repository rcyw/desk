---
title: 'gVisor 只读 rootfs：如何为运行时系统文件准备挂载点'
description: 以 /etc/hosts 为例，区分运行时生成文件、OCI 挂载配置和只读 rootfs 中的挂载目标，并讨论沙箱私有视图。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
sources:
  - label: 'OCI Runtime Specification · Mounts'
    url: https://github.com/opencontainers/runtime-spec/blob/v1.3.0/config.md#mounts
    revision: v1.3.0
  - label: 'Linux Kernel · OverlayFS'
    url: https://docs.kernel.org/6.12/filesystems/overlayfs.html
    revision: v6.12
  - label: 'gVisor · Filesystem Guide'
    url: https://gvisor.dev/docs/user_guide/filesystem/
---

runtime 生成了 `/etc/hosts` 的内容，OCI spec 也声明了 bind mount。启动能否成功，还取决于运行时如何在只读 rootfs 中处理挂载目标。本文讨论 runsc 集成层的挂载点和沙箱私有视图。

## 文档定位

在容器启动过程中，`/etc/hosts`、`/etc/resolv.conf`、`/etc/hostname` 等文件看起来只是普通文件，但它们往往并不直接来自容器 image，而是由 container runtime 在创建 sandbox 时动态生成并挂载进去。

这会带来一个容易被忽略的问题：

> runtime 已经生成了 `/etc/hosts` 的内容，也已经在 OCI spec 中添加了 bind mount，但如果只读 image rootfs 中根本不存在 `/etc/hosts` 这个 mount target，`runsc create` 仍然可能失败。

因此，这个问题不能只从“生成文件”和“添加 mount”两个步骤理解，还必须回答：

1. mount destination 由谁拥有；
2. destination 在 effective rootfs 中是否存在；
3. destination 的类型是否兼容；
4. rootfs 只读时，如何补齐 target；
5. 如何避免修改共享 image；
6. 如何与已有 private writable rootfs 组合；
7. 失败时如何完整回滚；
8. 如何证明设计在真实 Linux、OverlayFS 和 runsc 生命周期中成立。

本文从最小问题模型开始，逐步建立一套适用于 gVisor runtime 集成层的设计、实现、review 和验证方法。

关于系统文件为何在选择后端前统一生成，以及如何处理覆盖和回滚，见 [沙箱系统文件契约](../sandbox-system-files-contract/)。

---

## 1. 先建立整体模型

一个 runtime-provided file 的完整链路，至少包含三个彼此独立的对象：

```text
image filesystem
└── 可能包含，也可能不包含 /etc/hosts

runtime-generated source
└── runtime 为当前 sandbox 生成的 hosts 内容

OCI bind mount
└── 将 runtime-generated source 挂载到 sandbox 内的 /etc/hosts
```

例如：

```text
Host bundle:
  /run/sandbox-123/hosts

OCI mount:
  source      = /run/sandbox-123/hosts
  destination = /etc/hosts
  type        = bind
```

应用最终看到的是：

```text
sandbox:/etc/hosts
        ↑
bind mount
        ↑
bundle/hosts
```

但是 bind mount 并不是凭空覆盖一个字符串路径。

在执行 mount setup 时，runtime 或 runsc 仍然需要面对 destination：

```text
/etc/hosts 是否存在？
/etc 是否存在？
/etc/hosts 是普通文件还是目录？
路径中是否包含 symlink？
rootfs 是否允许创建这个 target？
```

因此：

> “source 已经生成”不等于“destination 已经可以挂载”。

---

## 2. 为什么 image 可以没有 `/etc/hosts`

很多人会下意识认为 Linux rootfs 中天然存在：

```text
/etc/hosts
/etc/resolv.conf
/etc/hostname
```

但对于 container image 来说，这些文件不一定存在。

一个极简 image 完全可以只包含应用运行所需的少量文件。传统 container runtime 通常会在容器创建阶段动态提供这些 runtime-specific 文件，因此不能把“image 自带 `/etc/hosts`”当作启动前提。

需要明确区分：

| 对象 | 由谁提供 | 是否一定来自 image |
| :-- | :-- | :-- |
| `/etc` 目录 | image 或 runtime view | 不一定 |
| `/etc/hosts` mount target | image 或 runtime preparation | 不一定 |
| hosts 文件最终内容 | runtime | 通常不是 |
| `/etc/hosts` bind mount | OCI runtime 配置 | 不是 image 内容 |

这意味着，runtime 不仅要生成 hosts 内容，还必须保证最终交给 runsc 的 rootfs view 中存在一个安全、类型兼容的 mount target。

---

## 3. 最小失败场景

假设 image rootfs 是只读的，并且不包含 `/etc/hosts`：

```text
rootfs/
├── bin/
└── app/
```

runtime 做了两件事：

```text
1. 生成 bundle/hosts
2. 在 OCI spec 中添加：
   bundle/hosts -> /etc/hosts
```

启动过程可能变成：

```text
生成 bundle/hosts                       成功
        ↓
向 config.json 添加 /etc/hosts bind     成功
        ↓
runsc 准备 mount destination
        ↓
发现 rootfs/etc/hosts 不存在
        ↓
尝试创建 target
        ↓
rootfs 为 readonly
        ↓
EROFS
        ↓
runsc create 失败
```

所以真正的问题是：

```text
不是 source 不存在
不是 OCI mount 不存在
而是只读 rootfs 中缺少兼容的 destination
```

这也是为什么仅仅修改 OCI spec 通常不足以解决问题。

---

## 4. 需要先理解的几个术语

### 4.1 Image rootfs

image layers 按顺序合并之后形成的文件系统内容。

原始 image 可能由多层组成：

```text
layer 1
layer 2
layer 3
```

其中还可能包含：

- whiteout；
- opaque directory；
- 高层文件覆盖低层文件；
- 高层删除低层文件。

### 4.2 Effective rootfs

本文把 image layers 的覆盖、whiteout 和 opaque directory 等规则处理完以后，sandbox 在额外 runtime mount 生效前应该看到的最终 image filesystem view，称为：

```text
effective rootfs
```

它不是某一个原始 layer，也不是 runtime-generated bind mount 已经生效后的最终 sandbox filesystem。

可以把它理解为：

```text
原始 image layers
        ↓
rootfs provider 处理 layer merge
        ↓
effective rootfs
        ↓
再应用 runtime-generated mounts
        ↓
sandbox 最终视图
```

### 4.3 Rootfs provider

本文把负责解析 image layers，并向 runtime 提供 effective rootfs 的上游组件或子系统统称为：

```text
rootfs provider
```

这只是职责角色，不是 OCI 或 gVisor 规定的标准组件名称。

在不同系统中，它可能由以下组件承担：

- snapshotter；
- image service；
- storage driver；
- 自定义 rootfs preparation layer。

### 4.4 Mount target

对于下面这个 bind mount：

```text
source      = bundle/hosts
destination = /etc/hosts
```

`/etc/hosts` 就是 mount target。

对于 file bind mount，target 通常应是一个普通文件；对于 directory bind mount，target 通常应是目录。

### 4.5 Sandbox-private projection

当共享只读 rootfs 缺少 mount target 时，runtime 为单个 sandbox 构造一个私有 rootfs view，在这个 view 中补齐 `/etc/hosts`，但不修改共享 image lower。

本文把这种语义称为：

```text
sandbox-private rootfs projection
```

它强调的是“每个 sandbox 独享的补齐视图”，不限定底层一定使用 Linux OverlayFS。

---

## 5. 第一个设计原则：先判断 mount 的所有权

runtime 在自动添加 `/etc/hosts` 之前，必须先判断调用方是否已经对该路径做出了明确配置。

例如，调用方可能已经提供：

```text
destination = /etc/hosts
```

也可能提供：

```text
destination = /etc
```

甚至：

```text
destination = /
```

这些 mount 是否拥有 `/etc/hosts`，不能靠简单的字符串前缀判断。

错误示例：

```text
strings.HasPrefix("/etc2", "/etc")
```

它会错误地认为 `/etc2` 是 `/etc/hosts` 的父路径。

正确判断应基于：

- 清理后的绝对 container path；
- 真实路径层级关系；
- 产品对 parent mount 的契约；
- mount 顺序；
- 是否允许 runtime 在调用方 subtree 下继续增加嵌套 mount。

### 5.1 Authoritative mount

如果某个调用方 mount 按产品契约被认定为 authoritative，那么 runtime-generated default 必须完全 no-op。

这意味着不能：

- 再生成默认 hosts source；
- 再准备 `/etc/hosts` target；
- 再添加默认 bind mount；
- 改写调用方 rootfs。

推荐优先级：

```text
调用方显式配置
        >
runtime 默认配置
```

决策过程可以表示为：

```text
调用方 mount 是否按契约拥有 /etc/hosts？
                    │
             ┌──────┴──────┐
            是             否
            │               │
      完全保留调用方配置     继续检查 effective rootfs
      runtime 严格 no-op
```

这是整个设计中最重要的边界之一：

> runtime 默认行为不能覆盖调用方明确表达的 mount 所有权。

---

## 6. 第二个设计原则：检查 effective rootfs，而不是原始 layers

假设 image 有三层：

```text
layer 1: 创建 /etc/hosts
layer 2: 修改 /etc/hosts
layer 3: whiteout 删除 /etc/hosts
```

如果 runtime 只扫描某个较低层，它可能错误地判断 `/etc/hosts` 存在。

另一个例子：

```text
layer 1: 创建 /etc/hosts
layer 2: 将 /etc 标记为 opaque directory
```

这时低层的 `/etc/hosts` 可能已经不再出现在最终视图中。

因此，target 检查不应重新实现一套 image layer merge 逻辑。

推荐职责边界：

```text
rootfs provider
└── 负责 image layers、whiteout、opaque 和覆盖规则

runtime target preparation
└── 只检查 rootfs provider 提供的 effective rootfs
```

这样可以避免系统中出现两个互相不一致的“最终文件系统事实源”。

---

## 7. 第三个设计原则：存在不等于兼容

即使 effective rootfs 中存在 `/etc/hosts`，也不能立即认为它可以作为 file bind mount target。

至少需要区分以下情况：

| Effective rootfs 状态 | 含义 | 推荐行为 |
| :-- | :-- | :-- |
| `/etc/hosts` 是普通文件 | target 类型兼容 | 直接添加 bind mount |
| `/etc/hosts` 不存在 | 缺少 file target | 在 private view 中补齐普通文件 |
| `/etc` 不存在 | 父目录也缺失 | 在 private view 中补齐最小目录树 |
| `/etc` 是 symlink | 路径可能离开预期 subtree | 默认拒绝 |
| `/etc/hosts` 是 symlink | target 解析具有逃逸风险 | 默认拒绝 |
| `/etc/hosts` 是目录 | 与 file bind mount 类型不兼容 | 明确拒绝或按契约安全遮蔽 |
| `/etc/hosts` 是 device、FIFO、socket | 非普通文件 | 明确拒绝 |
| lookup 返回权限或 I/O 错误 | 无法证明路径安全 | fail closed |

### 7.1 为什么 symlink 特别危险

假设 image 中：

```text
/etc -> /host/sensitive-path
```

如果 privileged runtime 直接在 host 上执行类似：

```text
mkdir -p rootfs/etc
touch rootfs/etc/hosts
```

并且路径解析跟随 symlink，就可能在预期 rootfs 之外创建文件。

即使只对最终路径执行 `lstat("/etc/hosts")` 也不够，因为父路径 `/etc` 仍可能是 symlink。

安全实现需要：

- 逐组件检查路径；
- 禁止跟随 symlink；
- 将解析限制在 rootfs 边界内；
- 或使用以 rootfs dirfd 为边界、具备 beneath/no-symlink 约束的解析机制。

核心安全条件是：

> host-side 文件操作不能逃逸到 rootfs 或 bundle 之外。

---

## 8. 完整决策树

将前面的所有原则组合起来，可以得到以下判断流程：

```text
准备 runtime-provided /etc/hosts
                │
                ▼
调用方 mount 是否拥有 /etc/hosts？
                │
        ┌───────┴───────┐
       是               否
       │                 │
严格 no-op              检查 effective rootfs
                         │
                         ▼
               /etc/hosts 是否为普通文件？
                         │
                 ┌───────┴───────┐
                是               否
                │                 │
        直接添加 bind mount       判断失败类型
                                  │
                 ┌────────────────┼────────────────┐
                 │                │                │
               缺失          symlink/非兼容类型   lookup 异常
                 │                │                │
                 ▼                ▼                ▼
       是否已有 private       默认拒绝         fail closed
       writable rootfs？
                 │
          ┌──────┴──────┐
         是             否
         │               │
在既有 upper 中补齐      创建 sandbox-private
空的普通文件             target projection
         │               │
         └──────┬────────┘
                ▼
         添加 runtime bind mount
```

这棵决策树体现了四个总原则：

1. 尊重调用方所有权；
2. 以 effective rootfs 为准；
3. 不修改共享 lower；
4. 只扩大完成任务所需的最小能力。

---

## 9. 推荐方案：Sandbox-private Rootfs Projection

### 9.1 为什么不能直接修改共享 rootfs

rootfs provider 提供的 mounted rootfs 可能：

- 被多个 sandbox 共享；
- 来自只读 snapshot；
- 被缓存复用；
- 由其他生命周期负责；
- 被认为是 image 的不可变视图。

直接执行：

```text
touch <shared-rootfs>/etc/hosts
```

会带来：

- sandbox 之间状态泄漏；
- 并发竞态；
- cache 污染；
- image 不可复现；
- 生命周期所有权混乱；
- 破坏只读安全边界。

因此，缺失 target 必须在 sandbox-private view 中补齐。

### 9.2 基本结构

可以把 private projection 理解为：

```text
shared effective rootfs
        │
        │ readonly lower
        ▼
sandbox-private merged view
        ▲
        │
bundle-local projection
└── 只包含缺失的最小路径
```

例如，原始 rootfs 是：

```text
rootfs/
└── app/
```

projection 中只需要：

```text
projection/
└── etc/
    └── hosts
```

最终 merged view：

```text
merged/
├── app/
└── etc/
    └── hosts
```

其中 projection 中的 `/etc/hosts` 只是空的普通文件，用来提供 mount target。

最终用户看到的内容仍来自：

```text
bundle/hosts -> merged/etc/hosts
```

### 9.3 Projection 不是最终 hosts 内容

需要严格区分：

```text
projection/etc/hosts
└── 空 placeholder，只提供目标类型

bundle/hosts
└── runtime 为当前 sandbox 生成的真实内容

bind mount
└── 将真实内容覆盖到 placeholder 之上
```

因此 projection 不负责保存最终 hosts 数据。

---

## 10. Projection 的实现选择

`sandbox-private projection` 描述的是语义，不强制使用某一种实现。

推荐优先级如下。

### 10.1 优先让 rootfs provider 创建 private view

如果 rootfs provider 已经提供：

- sandbox-private snapshot；
- writable/private view；
- mount preparation API；
- target materialization API；

应优先复用这些能力。

原因是 rootfs provider 通常最了解：

- image layer 语义；
- filesystem 类型；
- idmap；
- metadata 转换；
- snapshot 生命周期；
- cleanup 所有权。

### 10.2 使用 bundle-local lower-only OverlayFS projection

如果 rootfs provider 只提供共享 readonly rootfs，runtime 可以考虑在 bundle 内建立独立的 private projection。

概念结构：

```text
lowerdir 1: bundle-local projection
lowerdir 2: shared effective rootfs
                ↓
readonly merged rootfs
```

其中 projection 处于更高优先级，只包含缺失 target。

这种 projection：

- 不保存应用写入；
- 不要求完整 writable upper；
- 不把整个 rootfs 暴露为 host-writable；
- 只负责让 runsc 接收到兼容的 rootfs view。

### 10.3 已有 private writable view 时复用 upper

如果某个其他能力已经为同一 sandbox 建立：

```text
effective rootfs readonly lower
        +
sandbox-private writable upper
        ↓
private merged rootfs
```

就不应该为了 `/etc/hosts` 再创建第二套 rootfs overlay。

正确做法是：

```text
在既有 upper 中创建：
upper/etc/hosts
```

然后 merged view 中就会出现：

```text
merged/etc/hosts
```

接着再挂载：

```text
bundle/hosts -> merged/etc/hosts
```

这样可以避免：

- 双重 rootfs overlay；
- 两套 cleanup 顺序；
- 两次 spec rewrite；
- mount namespace 关系复杂化；
- 两个功能争夺 rootfs 生命周期。

---

## 11. 如何与已有 private writable rootfs 渐进组合

“已经存在 private writable rootfs”不等于“target 已经存在”。

初始状态仍可能是：

```text
lower/etc/hosts   不存在
upper/etc/hosts   不存在
merged/etc/hosts  不存在
```

runtime 仍然需要补齐：

```text
upper/etc/hosts   空普通文件
        ↓
merged/etc/hosts  可作为 bind mount target
        ↓
bundle/hosts bind 到 merged/etc/hosts
```

完整组合顺序：

1. 调用方 mount 拥有 `/etc/hosts`：
   - 不生成默认 hosts；
   - 不准备 target；
   - 不修改既有 upper。

2. runtime 将生成 hosts，effective rootfs 已有普通文件：
   - target preparation no-op；
   - 直接添加 bind mount。

3. runtime 将生成 hosts，target 缺失，已有 private writable upper：
   - 只在该 upper 中补齐空 target；
   - 不建立第二个 overlay。

4. runtime 将生成 hosts，target 缺失，没有可复用 private view：
   - 请求 rootfs provider 创建 private view；
   - 或创建独立 readonly target projection。

### 11.1 Helper 的严格边界

与已有特殊路径组合时，target preparation helper 应满足：

```text
没有 runtime-generated hosts mount
└── no-op

调用方 mount 拥有 /etc/hosts
└── no-op

effective rootfs 已有 regular target
└── no-op

target 缺失且已有 private upper
└── 只创建最小 target

其他原能力的 mount、EROFS、spec write、cleanup
└── 不改写
```

这种窄 helper 比一次性抽象全部 rootfs projection 更容易 review 和验证。

---

## 12. 为什么不建议先做大规模重构

当系统中已经存在某个特殊 private writable rootfs 路径时，很容易产生一个想法：

> 先把所有 rootfs projection、overlay、upper、cleanup 全部统一抽象，再修 `/etc/hosts`。

但这种提交顺序通常风险更高。

reviewer 将同时面对：

- 功能修复；
- 目录重命名；
- helper 重构；
- 生命周期变化；
- cleanup 变化；
- 特殊硬件路径变化；
- 新 projection 行为。

这样很难判断：

```text
哪些变化是解决问题必须的？
哪些变化只是架构偏好？
旧功能是否真的保持不变？
```

更稳妥的演进顺序：

```text
1. 恢复并保留既有特殊路径
2. 增加独立、可测试的 runtime-file projection
3. 通过窄 helper 与既有 private upper 组合
4. 验证所有 no-op 条件
5. 等多个 consumer 行为稳定后再提炼公共抽象
```

“暂不重构”并不意味着接受临时 hack，而是让公共抽象建立在已经验证的共同生命周期上。

---

## 13. Metadata 保留问题

当 projection 需要补齐：

```text
/etc
/etc/hosts
```

不能无意中改变 image 原本可见的 `/` 或 `/etc` 属性。

需要事先定义哪些 metadata 属于 sandbox-visible contract。

可能涉及：

- owner；
- group；
- permission bits；
- sticky bit；
- setuid；
- setgid；
- modification time；
- 允许传播的 extended attributes。

### 13.1 User namespace 与 idmap

owner/group 不能简单按 host 看到的数值复制。

如果系统使用：

- user namespace；
- idmapped mount；
- UID/GID 映射；

就需要确保 projection 中的 metadata 与 sandbox 最终看到的身份语义一致。

### 13.2 Xattr 不能无条件复制

不可信 image 可能携带：

```text
security.*
trusted.*
user.*
```

其中某些属性：

- 需要额外 capability；
- 受 LSM 限制；
- 是 OverlayFS 内部语义；
- 不应复制到 privileged host path；
- 在目标 filesystem 上不受支持。

实现应明确：

- allowlist；
- denylist；
- 由 rootfs provider 负责转换；
- 哪些错误可以解释为“不支持保留”；
- 哪些错误必须终止。

可能遇到的错误包括：

```text
ENOTSUP
EOPNOTSUPP
EPERM
属性不存在
真实 I/O 错误
```

不能用统一的“忽略所有错误”掩盖权限或 I/O 问题。

---

## 14. Overlay mount option 的输入安全

Linux OverlayFS 的 mount options 常包含：

```text
lowerdir=
upperdir=
workdir=
```

多个路径可能使用逗号、冒号等字符编码。

如果 runtime 直接字符串拼接：

```text
lowerdir=<path1>:<path2>,upperdir=<path3>,workdir=<path4>
```

那么包含特殊字符的 bundle path 或 rootfs path 可能改变 option 结构。

因此应：

- 使用能够正确表达或转义 mount 参数的接口；
- 或拒绝无法安全编码的路径；
- 不让不受信路径注入额外 mount option。

这是 projection 设计中容易被忽略的输入安全边界。

---

## 15. 启动生命周期

一个较合理的启动顺序是：

```text
生成 OCI bundle
        ↓
检查 authoritative mount
        ↓
原子生成 runtime file source
        ↓
检查 effective rootfs target
        ↓
必要时建立 private target projection
        ↓
原子改写 config.json
        ↓
runsc create
        ↓
runsc start
```

其中每个准备步骤都必须拥有对应 cleanup。

### 15.1 Runtime file source 的原子生成

推荐流程：

```text
创建临时文件
    ↓
写入完整内容
    ↓
设置 mode
    ↓
close 成功
    ↓
rename 到最终路径
```

避免 runsc 看到半写入文件。

### 15.2 Config.json 的原子替换

同样应避免直接原地写坏 `config.json`。

推荐：

```text
写临时 config
    ↓
fsync/close
    ↓
rename 替换
```

如果 spec write 失败，必须清理本次创建的 projection。

---

## 16. 失败原子性与 Cleanup

一个完整 preparation 流程可以抽象为：

```text
prepare() -> cleanup closure
```

一旦后续任意步骤失败，都调用同一个 cleanup closure。

### 16.1 典型失败点

- runtime source 创建失败；
- target lookup 失败；
- metadata 复制失败；
- overlay mount 失败；
- spec 原子替换失败；
- `runsc create` 失败；
- `runsc start` 失败；
- Delete 阶段 mount busy。

### 16.2 Cleanup 应满足的原则

```text
只清理本功能拥有的路径
不触碰共享 rootfs
不卸载其他能力拥有的 mount
允许重复调用
部分初始化时仍可安全执行
保留最原始、最可诊断的错误
```

### 16.3 Delete 顺序

正常 Delete 通常应先让 runsc 释放 sandbox，再清理 private mounts：

```text
runsc delete / sandbox release
        ↓
unmount projection
        ↓
删除 bundle-local projection 路径
```

对于 busy mount，可以按既定策略进行受控 detach，但不能把 lazy unmount 当成掩盖生命周期错误的默认方案。

### 16.4 Stale bundle

不能在 Start 入口无条件清理所有看起来像旧 projection 的目录。

正确做法是：

1. 先确认本次确实需要该 projection；
2. 只回收本功能拥有的 stale path；
3. 不卸载可能仍由其他生命周期持有的 mount。

---

## 17. 行为矩阵：OCI 与 Image 语义

| 场景 | 预期行为 |
| :-- | :-- |
| 显式 `/etc/hosts` mount | 完全保留，不生成默认 mount |
| authoritative parent mount | 不增加嵌套默认 mount |
| image 已有 regular `/etc/hosts` | 添加 bind mount，不创建 projection |
| image 缺少 `/etc/hosts` | 创建 sandbox-private target |
| image 缺少 `/etc` | 创建最小 `/etc/hosts` 路径 |
| `/etc` 是 symlink | 拒绝，不跟随到 rootfs 外 |
| `/etc` 是非目录 | 拒绝 |
| `/etc/hosts` 是 symlink | 拒绝或使用明确受约束的安全语义 |
| `/etc/hosts` 是目录、device、FIFO、socket | 明确处理或拒绝 |
| lookup 返回权限/I/O 错误 | fail closed |
| 既有 loader 已 materialize target | 不重复 projection |
| whiteout/opaque 改变可见结果 | 以 effective rootfs 为准 |

---

## 18. 行为矩阵：生命周期与兼容性

| 场景 | 预期行为 |
| :-- | :-- |
| overlay mount 失败 | 返回原始错误并清理已创建路径 |
| spec 原子替换失败 | 卸载 projection 并清理 |
| `runsc create` 失败 | 执行 preparation cleanup |
| `runsc start` 失败 | 执行 preparation cleanup |
| Delete 普通 sandbox | hosts cleanup 不触碰其他 private rootfs |
| Delete 特殊 writable-rootfs sandbox | 复用原 cleanup，不增加第二 rootfs overlay |
| 没有 generated runtime file | target helper 严格 no-op |
| target 已存在 | preparation 严格 no-op |
| authoritative mount 存在 | source、target、mount 全部 no-op |
| cleanup 被重复调用 | 保持幂等或安全可重入 |

---

## 19. 测试与验证金字塔

这个问题涉及：

- mount namespace；
- OverlayFS；
- readonly rootfs；
- OCI mount；
- runsc lifecycle；
- 真实 image 语义。

因此，仅有 unit test 不足以证明实现正确。

推荐验证层次：

```text
纯函数与路径判断 unit tests
                ↓
文件操作与 metadata tests
                ↓
Linux mount / cleanup tests
                ↓
runsc sandbox lifecycle smoke
                ↓
缺失 target 的 immutable image
                ↓
依赖 localhost 等真实语义的 workload
```

### 19.1 Unit tests

至少覆盖：

- container path 清理；
- authoritative mount 判断；
- `/etc2` 不属于 `/etc`；
- regular file；
- target missing；
- parent missing；
- symlink parent；
- symlink target；
- non-regular target；
- helper no-op 条件；
- cleanup 幂等；
- spec mount 去重。

### 19.2 Linux mount tests

验证：

- lower-only projection 是否能正确出现 target；
- readonly lower 不被修改；
- projection cleanup 是否卸载；
- mount option path 是否安全；
- mount namespace 是否正确隔离；
- mount failure 是否完整回滚。

### 19.3 Runsc lifecycle smoke

需要真实执行：

```text
runsc create
runsc start
runsc delete
```

并覆盖成功和失败路径。

### 19.4 Immutable image smoke

必须至少准备一个：

```text
只读
缺少 /etc/hosts
最好也缺少 /etc
```

的真实 image 走完整生命周期。

否则测试可能只证明 mock 行为成立，并没有证明真实缺失 target 的 rootfs 可以启动。

### 19.5 Sandbox 内语义验证

至少检查：

```text
cat /etc/hosts 成功
IPv4 localhost entry 存在
IPv6 localhost entry 存在
localhost 连接不依赖外部 DNS
```

这些测试验证的不只是“mount 成功”，还验证 runtime-provided file 最终完成了预期功能。

---

## 20. Review 时如何区分证据

涉及 gVisor、Linux kernel、filesystem、EROFS 或硬件 hook 时，结论应区分三类证据。

### 20.1 源码事实

例如：

```text
当前 pinned 版本的某段代码会调用某个 helper
```

必须以对应版本源码为依据。

### 20.2 实验观察

只读镜像缺少 `/etc/hosts` 时能否完成 `runsc create`，需要对应内核、文件系统与运行时配置下的日志。源码和配置检查只能确定入口和预期行为。

### 20.3 工程推断

例如：

```text
复用既有 upper 可以减少双重 overlay 的 cleanup 复杂度
```

这属于基于设计关系得出的工程判断。

三者不应混写成同一种确定性结论。

记录验证状态时，分别交代验证了哪些代码路径和部署场景。

---

## 21. 常见反模式

### 21.1 直接修改 rootfs provider 的共享 rootfs

错误：

```text
touch <shared-rootfs>/etc/hosts
```

问题：

- 泄漏 sandbox-local 状态；
- 污染 cache；
- 并发不安全；
- 破坏 image 不可变语义；
- 生命周期所有权错误。

### 21.2 为一个 target 默认启用完整 host-writable rootfs

缺少一个空文件，不代表 runtime 需要获得修改整个 rootfs 的能力。

这样会扩大：

- host 工具写权限；
- 安全边界；
- cleanup 范围；
- 资源语义；
- review 面积。

### 21.3 在 projection 中重新解析 OCI layers

重新实现 whiteout、opaque 和覆盖规则会产生第二套 layer resolver。

正确边界是：

```text
rootfs provider 给出 effective rootfs
projection 只检查最终 view
```

### 21.4 跟随 symlink 创建路径

例如使用会跟随父目录 symlink 的递归 `MkdirAll`，可能让 privileged runtime 在 rootfs 外创建文件。

### 21.5 把修复与大规模 rename/refactor 混在一起

这会让 reviewer 无法区分：

- 必要修复；
- 可选重构；
- 旧路径回归。

### 21.6 只有 unit test，没有真实 image smoke

mock 无法充分覆盖：

- `EROFS`；
- mount namespace；
- OverlayFS options；
- runsc mount setup；
- cleanup 时序；
- 真实 filesystem 差异。

---

## 22. Host-side Projection 与 gVisor Writable Overlay 的区别

这两类机制都可能被称为 overlay，但它们位于不同层次，解决不同问题。

| 层次 | 创建者 | 时间 | 目的 |
| :-- | :-- | :-- | :-- |
| Host-side target projection | sandbox runtime | `runsc create` 前 | 为 readonly image 补齐 runtime mount target |
| gVisor root writable overlay | runsc / Sentry | sandbox 启动阶段 | 保存应用对 rootfs 的可见修改 |

### 22.1 Host-side target projection

它解决：

```text
runsc 接收到的 rootfs 中没有 /etc/hosts target
```

它不负责：

- 保存应用写入；
- 决定应用 rootfs 是否可写；
- 决定 writable data 使用 memory 还是 file backing；
- 替代 gVisor `--overlay2`。

### 22.2 gVisor writable overlay

它解决的是 sandbox 启动后：

```text
应用如何看到并保存对 rootfs 的修改
```

因此不能把 mount target compatibility 问题解释为 guest writable layer、page cache 或 memory limit 问题。

---

## 23. 推荐实现步骤

可以按以下顺序落地。

### 阶段一：明确契约

1. 哪些 runtime files 需要自动提供；
2. 调用方 mount 的优先级；
3. parent mount 是否 authoritative；
4. 非 regular target 如何处理；
5. symlink 是否一律拒绝；
6. 谁拥有 projection 生命周期。

### 阶段二：建立安全检查

1. 规范化 container destination；
2. 判断 authoritative mount；
3. 获取 effective rootfs；
4. 逐组件安全解析 target；
5. 区分 missing、regular、symlink、non-regular 和 lookup error。

### 阶段三：实现最小 preparation

1. target 已存在时 no-op；
2. 已有 private upper 时只 seed target；
3. 否则使用 rootfs provider private view；
4. 最后才考虑 bundle-local projection；
5. 不修改共享 lower。

### 阶段四：接入生命周期

1. 原子生成 runtime source；
2. preparation 返回 cleanup closure；
3. 原子更新 spec；
4. create/start 失败统一回滚；
5. Delete 阶段按所有权清理。

### 阶段五：验证

1. unit tests；
2. Linux mount tests；
3. runsc lifecycle；
4. immutable image；
5. localhost workload；
6. 特殊 private writable rootfs 组合测试。

---

## 24. 实现检查清单

### 所有权

- [ ] 是否先检查调用方显式 mount？
- [ ] parent mount 的 authoritative 语义是否明确？
- [ ] 是否基于规范化绝对 container path 判断？
- [ ] `/etc2` 是否不会被误判为 `/etc`？

### Rootfs 语义

- [ ] 是否检查 effective rootfs？
- [ ] 是否避免重新解析 image layers？
- [ ] whiteout 和 opaque 结果是否由 rootfs provider 决定？

### 路径安全

- [ ] 是否检查所有父路径？
- [ ] 是否禁止跟随 symlink？
- [ ] host-side 操作是否受 rootfs 边界约束？
- [ ] 非 regular target 是否明确拒绝或处理？
- [ ] lookup 异常是否 fail closed？

### Projection

- [ ] 是否不修改共享 lower？
- [ ] 是否只创建最小目录树？
- [ ] 是否优先复用已有 private upper？
- [ ] 是否避免第二个 rootfs overlay？
- [ ] 是否不无意扩大 host-writable 范围？

### Metadata

- [ ] owner/group 是否考虑 user namespace 或 idmap？
- [ ] permission bits 是否按契约保留？
- [ ] xattr 是否有明确 allowlist/denylist？
- [ ] 是否区分“不支持”与真实错误？

### 生命周期

- [ ] source 是否原子生成？
- [ ] config.json 是否原子替换？
- [ ] preparation 是否返回统一 cleanup？
- [ ] create/start 失败是否回滚？
- [ ] cleanup 是否只操作本功能路径？
- [ ] cleanup 是否可重复调用？
- [ ] stale bundle 是否只在确认需要时清理？

### 验证

- [ ] 是否有真实 readonly image？
- [ ] 是否真的缺少 `/etc/hosts`？
- [ ] 是否覆盖 `/etc` 也缺失的场景？
- [ ] 是否执行 runsc create/start/delete？
- [ ] 是否验证 localhost 的真实语义？
- [ ] 无硬件环境时是否准确声明证据边界？

---

## 25. 最终总结

runtime-provided file 问题表面上是：

```text
如何把 bundle/hosts 挂载到 /etc/hosts
```

但真正需要解决的是：

```text
在不信任 image 路径、
不修改共享 rootfs、
不扩大 host 写权限、
不覆盖调用方配置、
不破坏已有特殊 rootfs 生命周期的前提下，
为 readonly effective rootfs 提供一个安全、兼容、
sandbox-private 的 mount target。
```

推荐模型可以压缩为以下四条：

1. **尊重调用方所有权**。显式 target mount 或契约中的 authoritative parent mount 优先，runtime 默认行为严格 no-op。

2. **以 effective rootfs 为事实源**。不重新解析 image layers，不复制第二套 whiteout 和 opaque 逻辑。

3. **缺失 target 只在 private view 中补齐**。不写共享 lower；已有 private upper 时优先复用，否则创建最小 projection。

4. **把生命周期和验证当作设计的一部分**。preparation、spec rewrite、runsc create/start、Delete 和 cleanup 必须形成完整闭环，并通过真实 readonly image 验证。

最终理想的启动关系是：

```text
调用方配置
      │
      ▼
ownership 判断
      │
      ▼
effective rootfs 检查
      │
      ├── target 已兼容 ─────────────┐
      │                              │
      └── target 缺失                │
              │                      │
              ▼                      │
      sandbox-private 补齐            │
              │                      │
              └──────────┬───────────┘
                         ▼
               runtime-generated bind mount
                         ▼
                    runsc create
                         ▼
                  sandbox 正常启动
```

---

## 26. 参考资料

- [Open Container Initiative Runtime Specification：Configuration](https://github.com/opencontainers/runtime-spec/blob/main/config.md)
- [Open Container Initiative Image Specification：Layer Filesystem Changeset](https://github.com/opencontainers/image-spec/blob/main/layer.md)
- [gVisor Filesystem Guide](https://gvisor.dev/docs/user_guide/filesystem/)
- [Linux Kernel Overlay Filesystem](https://docs.kernel.org/filesystems/overlayfs.html)
