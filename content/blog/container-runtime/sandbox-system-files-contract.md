---
title: '沙箱系统文件契约：跨运行时统一 hostname、hosts 与 DNS'
description: 讨论如何在选择 runsc 或 Kata 等后端之前统一准备沙箱系统文件、处理覆盖顺序并管理失败回滚。
kind: article
lang: zh-CN
publishedAt: '2026-11-30'
topics:
  - linux-systems
  - agent-infrastructure
projects:
  akernel:
    workType: architecture
    repositories: [sandboxd]
    components: [lifecycle, networking]
sources:
  - label: 'OCI Runtime Specification · Mounts'
    url: https://github.com/opencontainers/runtime-spec/blob/v1.3.0/config.md#mounts
    revision: v1.3.0
  - label: 'sandboxd · Default sandbox system files (PR #14)'
    url: https://github.com/inclusionAI/sandboxd/pull/14
  - label: 'sandboxd · Standard localhost hosts entries (PR #13)'
    url: https://github.com/inclusionAI/sandboxd/pull/13
---

本文面向同时接入 runsc、Kata 等后端的沙箱服务，讨论哪些系统文件策略适合在选择运行时之前统一确定，以及怎样处理覆盖顺序和失败清理。

## 文档定位

容器中的 `/etc/hostname`、`/etc/hosts` 和 `/etc/resolv.conf` 经常不是 image 的静态内容，而是 runtime 根据 sandbox 身份、网络和部署环境动态提供的系统文件。

这类能力可以在某个 runtime handler 中临时补齐，也可以被定义为 runtime-neutral 的 sandbox contract，在选择 runsc、Kata 或其他后端之前统一准备。后者通常具有更清晰的职责边界：

```text
sandbox service
└── 决定默认系统文件的策略、内容、override 与生命周期

runtime adapter
└── 启动已经准备好的 OCI workload
```

本文讨论第二种设计，重点回答：

1. 为什么 runtime-provided system files 应优先属于 common sandbox preparation；
2. hostname、hosts 和 resolver 为什么应作为一个一致的契约处理；
3. base spec、request mount 和 runtime defaults 如何确定优先级；
4. 如何在不破坏现有 handler 接口的前提下读取 runtime-specific defaults；
5. 如何建立失败原子性、清理和跨 runtime 验证；
6. 为什么 source preparation 与 readonly rootfs 的 destination materialization 仍是两个独立问题。

关于只读 rootfs 缺少 mount target、sandbox-private projection 和 gVisor mount setup 的详细讨论，见 [gVisor 只读 rootfs 的挂载点](../gvisor-readonly-rootfs-mounts/)。

---

## 1. 从单个文件修复提升为 sandbox contract

最初暴露的问题可能只是：

```text
localhost 无法解析
```

最小修复看起来是生成一个 hosts 文件：

```text
127.0.0.1 localhost
::1 localhost ip6-localhost ip6-loopback
```

但完整的 sandbox 身份与 DNS 语义还包括：

```text
kernel-visible hostname
/etc/hostname
/etc/hosts
/etc/resolv.conf
sandbox IP
deployment resolver policy
```

如果分别在不同 handler 或不同生命周期阶段处理这些对象，容易出现：

- `hostname(1)` 与 `/etc/hostname` 不一致；
- `/etc/hosts` 不包含 sandbox IP 和 hostname 映射；
- runsc 与 Kata 使用不同 resolver；
- request 已显式提供 `/etc`，runtime 仍追加嵌套默认 mount；
- 某个 runtime 修复了 localhost，其他 runtime 仍然失败；
- cleanup 只清理部分生成文件。

因此，更合适的问题定义是：

> sandbox service 应向所有 runtime 提供怎样的默认 identity 和 resolver contract？

---

## 2. 两个必须分离的层次

runtime-provided file 至少包含两个独立层次。

### 2.1 Policy 与 source preparation

这一层决定：

- 是否需要默认文件；
- effective hostname 是什么；
- hosts 文件包含哪些地址映射；
- resolver source 来自哪里；
- 显式 mount 是否覆盖默认值；
- 生成文件存放在哪里；
- startup 失败时由谁清理。

它适合位于 common sandbox preparation layer。

### 2.2 Destination compatibility

这一层决定：

- image 中 `/etc/hosts` 是否存在；
- target 是否为普通文件；
- readonly rootfs 是否允许创建 target；
- EROFS placeholder 是否已经 materialize mount destination；
- 是否需要 sandbox-private rootfs view。

它通常依赖具体 rootfs provider 或 OCI runtime。

两层关系是：

```text
common sandbox preparation
└── 生成 source 并声明 OCI bind mount
            |
            v
rootfs/runtime preparation
└── 保证 destination 存在且类型兼容
            |
            v
runtime create/start
```

关键边界：

> 正确生成 source 和 mount declaration，不自动证明 readonly rootfs 中的 destination 可以成功挂载。

---

## 3. 为什么应在 runtime 分发前准备

假设系统支持：

```text
runsc
Kata
future runtime
```

如果在每个 handler 内分别实现：

```text
RunscHandler.Start -> generate hosts
KataHandler.Start  -> generate hosts
```

会产生重复策略：

- 文件内容可能逐渐分叉；
- override 判断重复实现；
- resolver 配置不一致；
- 新 runtime 容易漏掉默认行为；
- server rollback 无法统一拥有生成文件。

更合理的控制流是：

```text
Start request
      |
      v
prepare filesystem and network
      |
      v
resolve sandbox defaults
      |
      v
prepare hostname, hosts and resolver mounts
      |
      v
dispatch prepared StartConfig to selected runtime
```

这样 handler 的职责保持为：

```text
接受已经确定的 hostname、mounts、rootfs、network 和 resources
                      +
调用具体 runtime 完成 create/start/delete
```

---

## 4. 默认系统文件契约

一个常见的最小契约如下。

| 对象 | 默认来源 | sandbox-visible 语义 |
| :-- | :-- | :-- |
| OCI hostname | base spec；为空时使用稳定 fallback | kernel-visible hostname |
| `/etc/hostname` | effective hostname | 与 OCI hostname 一致 |
| `/etc/hosts` | runtime 原子生成 | localhost、sandbox IP 与 hostname |
| `/etc/resolv.conf` | deployment 配置的 resolver file | DNS resolver policy |

示例 hosts：

```text
127.0.0.1 localhost
::1 localhost ip6-localhost ip6-loopback
10.88.0.2 sandbox-name
```

这里最重要的不是固定使用某个名字，而是建立一致性：

```text
effective hostname
      |--------------------|
      v                    v
OCI spec.hostname     /etc/hostname
      |
      v
/etc/hosts 中的 sandbox IP 映射
```

---

## 5. Effective defaults 与 runtime-specific base spec

common layer 不一定直接拥有 runtime 的 base OCI spec。

例如：

- runsc 使用一份 base spec；
- Kata 使用另一份 base spec；
- 外部 handler 可能完全不使用 OCI；
- 测试 handler 只实现最小生命周期接口。

因此不宜直接扩大所有 handler 必须实现的核心接口。可以使用可选 capability：

```text
Handler
└── Start / Stop / Delete / Wait

Optional SandboxDefaultsProvider
└── effective hostname
└── base-spec mount destinations
```

common layer 的解析顺序可以是：

```text
handler 提供 defaults？
        |
   +----+----+
   |         |
  是         否
   |         |
使用 base    使用稳定 fallback
spec defaults
```

这种 optional extension 的价值是：

- 不破坏外部 handler；
- 不迫使非 OCI runtime 伪造 base spec；
- 让 common layer 能尊重 runtime 自己的显式配置；
- 新 runtime 可以渐进选择是否实现该能力。

---

## 6. Override 与 mount ownership

runtime defaults 的优先级应低于显式配置。

至少应同时检查：

```text
base OCI spec mounts
request mounts
```

对于目标 `/etc/hosts`，以下 destination 都可能按产品契约拥有它：

```text
/etc/hosts
/etc
/
```

推荐优先级：

```text
request/base explicit mount
            >
runtime-generated default
```

完整判断：

```text
base spec 或 request mount 是否拥有 target？
                    |
              +-----+-----+
              |           |
             是           否
              |           |
       保留显式配置     生成默认 source
       默认行为 no-op   添加 readonly bind
```

ownership 判断应基于清理后的 container path 层级，不能使用会把 `/etc2` 误判为 `/etc` 的普通字符串前缀。

需要额外明确：当调用方覆盖 `/etc/hostname` 时，它是否也负责保持该文件与 OCI hostname 一致。通常答案应是“是”，因为 runtime 已经失去该 subtree 的所有权。

---

## 7. Resolver 应是部署策略，而不是硬编码内容

hosts 和 hostname 通常适合按 sandbox 生成；resolver 则往往属于部署环境：

- host `/etc/resolv.conf`；
- Kubernetes 或 CNI 生成的 resolver；
- 节点本地 DNS cache；
- 专门维护的 sandbox resolver file。

因此更通用的设计是配置 source path：

```text
resolv_conf_path = "/path/to/resolv.conf"
```

runtime：

1. 验证 source 存在；
2. 验证最终对象是允许的文件类型；
3. 以 readonly bind mount 提供给 sandbox；
4. 不擅自重写 resolver 内容。

这使 resolver policy 仍由部署层拥有，同时保证不同 runtime 获得一致输入。

---

## 8. 文件生成与失败原子性

生成的 sandbox-local 文件应位于 sandbox 生命周期拥有的目录中，例如：

```text
<sandbox-bundle>/sandbox-files/
├── hostname
└── hosts
```

单个文件推荐使用：

```text
create temporary file
        |
write complete content
        |
set mode
        |
close successfully
        |
atomic rename
```

准备过程应返回一个具备统一所有权的对象：

```text
PreparedSandboxFiles
├── Mounts()
└── Rollback()
```

server startup rollback 应覆盖：

- 文件创建部分成功；
- resolver source 校验失败；
- runtime create 失败；
- runtime start 失败；
- 后续网络或资源配置失败。

成功启动后，生成文件保留到 sandbox bundle 生命周期结束。cleanup 应删除本功能拥有的目录，而不是根据文件名扫描或修改 image rootfs。

---

## 9. 安全边界

runtime-provided system files 涉及 privileged host 文件操作，需要至少检查：

### 9.1 Sandbox ID 与生成目录

路径必须通过受约束的 root join 构造，不能让 sandbox ID 逃逸 bundle root。

### 9.2 Hostname 输入

hostname 最低限度应拒绝：

- 空值；
- 超出长度上限；
- whitespace 和 control characters；
- `/`、`\` 等路径字符。

如果产品要求 DNS hostname 兼容，还应定义更严格的 label 规则，而不是把隐含假设留给下游。

### 9.3 Resolver source

部署配置的 resolver source 应显式验证。是否允许 symlink，应由产品契约决定并通过一致的 follow/no-follow 语义实现。

### 9.4 Mount destinations

所有 destination 应作为 container path 规范化，并防止 path-prefix ownership 误判。

---

## 10. 跨 Runtime 验证矩阵

common layer 的主要价值是跨 runtime 一致性，因此只验证一种 runtime 不足以证明设计目标。

| 验证项 | runsc | Kata | 其他 handler |
| :-- | :-: | :-: | :-: |
| effective hostname | 必须 | 必须 | 按能力 |
| `/etc/hostname` 一致 | 必须 | 必须 | 按能力 |
| IPv4/IPv6 localhost | 必须 | 必须 | 按能力 |
| sandbox IP hostname entry | 必须 | 必须 | 按能力 |
| resolver 内容 | 必须 | 必须 | 按能力 |
| external DNS | 必须 | 必须 | 按能力 |
| base-spec override | 必须 | 必须 | provider unit |
| request parent mount override | common unit + integration | common unit + integration | common unit |
| startup rollback | common unit + failure integration | common unit + failure integration | common unit |

还需要一项独立的 filesystem 验证：

```text
readonly immutable image
        +
缺少 /etc/hosts 或 /etc
        +
真实 runtime create/start/delete
```

它证明的是 destination compatibility，不应被普通 system-file unit tests 或包含完整 `/etc` 的 E2E image 替代。

---

## 11. 一个可复用的架构判断

当某个 runtime-specific PR 修复了系统文件问题时，可以按以下顺序判断是否应提升到 common layer：

```text
这个行为是否属于 workload 可观察的通用容器语义？
        |
   +----+----+
   |         |
  否         是
   |         |
保留在      多个 runtime 是否需要相同行为？
handler      |
        +----+----+
        |         |
       否         是
        |         |
   保留窄能力   提升 policy/source preparation
               到 common sandbox layer
                         |
                         v
               runtime-specific 部分只保留
               destination/materialization 机制
```

这个判断避免两个极端：

- 把所有问题都塞进某个 runtime handler；
- 为追求统一而把真实依赖 rootfs/runtime 的机制强行抽象到 common layer。

---

## 12. 案例：从 handler-specific hosts 修复到 common defaults

一个 runsc-specific 修复可能同时承担：

- 生成 `/etc/hosts`；
- 添加 OCI mount；
- 检查 image target；
- 创建 private rootfs projection；
- 与特殊 writable-rootfs 路径组合；
- 管理 mount cleanup。

后续 common-layer 方案可以重新划分职责：

```text
common layer
├── effective hostname
├── hosts/hostname source generation
├── resolver source
├── base + request override
└── startup rollback

runtime/rootfs layer
└── 仅保留确实依赖具体 runtime 的 destination compatibility
```

这种重新划分通常更容易维护，因为：

- 所有 runtime 获得一致行为；
- handler 不再承担容器 identity policy；
- 不需要为了普通 defaults 修改 NVProxy 等特殊路径；
- source 生命周期由 server startup transaction 统一拥有；
- 新 runtime 默认继承同一语义。

但不能由此推导：

```text
common layer 已生成 mount
        =>
所有 readonly image 都一定能启动
```

如果已知某个 immutable image 缺少 file target，仍需使用完全相同的 image digest 和真实 runtime 验证。若失败，应保留 common contract，只在最靠近 rootfs provider/runtime 的层次增加最小 target materialization。

---

## 13. 设计与验证检查清单

### Contract

- [ ] 是否统一定义 hostname、hosts 和 resolver？
- [ ] OCI hostname 与 `/etc/hostname` 是否一致？
- [ ] hosts 是否包含 localhost 与 sandbox identity？
- [ ] resolver policy 是否由部署配置拥有？

### Placement

- [ ] 通用策略是否在 runtime dispatch 前准备？
- [ ] handler 是否只保留 runtime-specific 机制？
- [ ] 新 runtime 是否能复用同一 contract？
- [ ] 是否避免修改 NVProxy 等无关特殊路径？

### Overrides

- [ ] 是否同时尊重 base spec 和 request mounts？
- [ ] exact target 与 authoritative parent 是否都覆盖？
- [ ] path ownership 判断是否避免字符串前缀误判？

### Lifecycle

- [ ] source 是否原子生成？
- [ ] startup 任意失败是否 rollback？
- [ ] 成功后的文件是否由 bundle 生命周期拥有？
- [ ] cleanup 是否只删除本功能拥有的路径？

### Validation

- [ ] common unit tests 是否覆盖内容、override 和 rollback？
- [ ] 是否分别验证 runsc 与 Kata？
- [ ] 是否验证 hostname、hosts、resolver 和 external DNS？
- [ ] 是否使用缺失 target 的 readonly immutable image 验证 destination compatibility？

---

## 14. 最终总结

runtime-provided system files 的长期设计可以压缩为三条原则：

1. **把通用策略放在 common sandbox preparation layer。** hostname、hosts、resolver、override 和 source lifecycle 不应在每个 handler 中重复实现。

2. **让 runtime adapter 只承担具体启动机制。** runsc、Kata 和未来 runtime 接收相同的已准备 contract；只有 destination materialization 等真实 runtime 差异留在下层。

3. **始终区分 source correctness 与 destination compatibility。** common design 可以更完整、更简洁，但 readonly rootfs 缺少 target 的问题仍必须用真实 immutable image 证明。

推荐的最终关系是：

```text
base spec + request + network + deployment resolver
                        |
                        v
             common sandbox defaults
                        |
          +-------------+-------------+
          |                           |
          v                           v
  generated sources            prepared StartConfig
          |                           |
          +-------------+-------------+
                        v
             runtime/rootfs adapter
                        |
                        v
               sandbox-visible files
```

---

## 15. 参考案例与资料

- [inclusionAI/sandboxd PR #14：add default sandbox system files](https://github.com/inclusionAI/sandboxd/pull/14)
- [inclusionAI/sandboxd PR #13：provide standard localhost hosts entries](https://github.com/inclusionAI/sandboxd/pull/13)
- [Open Container Initiative Runtime Specification：Configuration](https://github.com/opencontainers/runtime-spec/blob/main/config.md)
- [gVisor 只读 rootfs 的挂载点](../gvisor-readonly-rootfs-mounts/)
