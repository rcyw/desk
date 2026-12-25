---
title: AKernel 如何分流沙箱出站流量？从 sandboxd 到模型 API
description: 跟踪一次 Agent 调用模型 API 的请求，看 sandboxd 如何按连接分流、ADX 如何校验 HTTP 请求并改写请求头，以及托管真实模型凭证还需要哪些能力。
kind: article
lang: zh-CN
publishedAt: '2026-12-25'
topics:
  - agent-infrastructure
  - networking
projects:
  akernel:
    workType: architecture
    repositories: [akernel, agent-dx, sandboxd]
    components: [networking, control-plane, sdk]
sources:
  - label: 'sandboxd PR #154 · runc 网络 ACL 与 TCP 选择性分流'
    url: https://github.com/inclusionAI/sandboxd/pull/154
    revision: 25e4046ddd4ae09cba3ca2d945697d93984e09d8
  - label: AKernel SDK · HTTP 出站访问规则
    url: https://github.com/inclusionAI/AKernel/blob/85bcf7f2058161221416f0ee6d888556a932284d/sdk/python/README.md#L280-L310
    revision: 85bcf7f2058161221416f0ee6d888556a932284d
  - label: Agent DX · HTTP 请求校验与请求头改写
    url: https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/gateway/apiserver/docs/environment-lifecycle-api.md#L341-L374
    revision: 18ee9af1aebdf3f1326256bbb7f560d55a4677a7
---

[上篇](#上篇) 讲 sandboxd #154 如何按连接分流，适合先了解网络架构。[下篇](#下篇) 用一次模型请求串起 AKernel SDK、ADX 和 sandboxd，最后讨论真实凭证托管。

## 上篇

这个 PR 主要实现了两个功能：

- **runc 支持网络 ACL**，可以动态控制每个沙箱的网络访问权限。
- **选择性透明代理（Selective TCP Egress）**，让 `runsc` 和 `runc` 都能在 `iptables` 和 `bpfnat` 两种网络后端上，按规则决定哪些 IPv4 TCP 连接需要经过代理。

下面从业务需求开始，逐步深入到 Linux 内核实现。

> **阅读提示**　[sandboxd #154](https://github.com/inclusionAI/sandboxd/pull/154) 负责在 TCP 层分流。下文用 443 端口说明 TCP 连接如何到达代理。实际接收方需要支持相应的应用协议。[配套版本的 ADX Egress](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/gateway/apiserver/docs/environment-lifecycle-api.md#L341-L374) 仅支持明文 HTTP/1.1 请求头改写，不能向 HTTPS 流量中直接注入凭证。

---

### 一、先理解它解决了什么问题

假设一个 AI Agent 运行在沙箱中，需要访问三个不同的服务。

| 访问目标         | 期望行为                 |
| ---------------- | ------------------------ |
| 模型 API         | 经过代理，由代理处理认证 |
| 软件下载 CDN     | 直接访问，减少代理开销   |
| 未授权的外部服务 | 禁止访问                 |

现在可以在**同一个沙箱**中实现这三种行为。

```mermaid
flowchart TB
    App["沙箱内的 AI Agent"] --> ACL{"ACL 是否允许访问？"}

    ACL -->|DENY| Drop["禁止访问"]
    ACL -->|ALLOW| Route{"是否需要代理？"}

    Route -->|DIRECT| CDN["软件下载 CDN"]
    Route -->|PROXY| Proxy["透明代理 Egress"]

    Proxy -->|校验后转发| API["模型 API"]

    style Drop fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style CDN fill:#dcfce7,stroke:#16a34a,color:#166534
    style Proxy fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style API fill:#dbeafe,stroke:#2563eb,color:#1e40af
```

这里有两个非常重要的概念。

| 概念       | 解决的问题       | 可选值         |
| ---------- | ---------------- | -------------- |
| ACL Action | 能不能访问       | ALLOW / DENY   |
| Delivery   | 允许访问后怎么走 | DIRECT / PROXY |

**ACL 决定访问权限，Delivery 决定流量路径。**

应用仍然连接原始服务地址，无须感知透明代理的存在。

---

### 二、这个 PR 补齐了哪些能力

在 #154 合并之前，选择性代理仅支持 `runsc + bpfnat` 组合。

合并之后，支持范围扩展到了四种组合。

| Runtime | 网络后端 | 合并前           | 合并后              |
| ------- | -------- | ---------------- | ------------------- |
| runsc   | iptables | 普通 ACL         | ✅ ACL + 选择性代理 |
| runsc   | bpfnat   | ACL + 选择性代理 | ✅ 统一代理架构     |
| runc    | iptables | 不支持 ACL       | ✅ ACL + 选择性代理 |
| runc    | bpfnat   | 不支持 ACL       | ✅ ACL + 选择性代理 |

整体架构变成了下面这样。

```mermaid
flowchart TB
    CP["上层控制服务"] -->|NetworkPolicy V2| SD["sandboxd"]

    subgraph Runtime["沙箱运行时"]
        G["runsc / gVisor"]
        R["runc"]
    end

    G --> TAP["TAP"]
    R --> VETH["Host veth"]

    subgraph Host["宿主机网络"]
        NM["Network ACL Manager"]
        DP["iptables 或 bpfnat"]
        DNS["Managed DNS"]
    end

    SD --> NM
    NM -.->|下发策略| DP
    NM --> DNS

    TAP --> DP
    VETH --> DP

    DP -->|DIRECT| Internet["外部服务"]
    DP -->|PROXY| Relay["Egress / Relay"]
    DP -->|DENY| Drop["丢弃"]

    Relay --> Internet

    style NM fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style DP fill:#ede9fe,stroke:#7c3aed,color:#5b21b6
    style Relay fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style Drop fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

这里可以看到，两个运行时仍然保留各自的网络实现。

- **runsc** 使用池化的 TAP 设备。
- **runc** 使用独立的网络命名空间和 veth 设备。
- **sandboxd** 统一在宿主机侧管理网络策略。

这意味着上层调用方可以使用统一的 NetworkPolicy API，无须针对不同运行时设计两套访问控制逻辑。

### 三、NetworkPolicy 是如何生效的

#### 3.1 策略下发

假设我们定义以下策略，默认禁止所有出站访问，只允许两个目标。

| 目标              | 协议 | 端口 | Action | Delivery |
| ----------------- | ---- | ---- | ------ | -------- |
| `api.example.com` | TCP  | 443  | ALLOW  | PROXY    |
| `cdn.example.com` | TCP  | 443  | ALLOW  | DIRECT   |
| 其他目标          | 任意 | 任意 | DENY   | —        |

对应的策略下发流程如下。

```mermaid
sequenceDiagram
    participant C as 上层控制服务
    participant S as sandboxd
    participant A as ACL Manager
    participant K as Linux 内核

    C->>S: ListAvailableRuntimes
    S-->>C: selective_egress_v1 = true

    C->>S: Start 或 SetNetworkPolicy
    S->>S: 校验运行时及代理能力
    S->>A: 注册或更新沙箱策略
    A->>A: 关联沙箱 IP 和主机接口
    A->>K: 安装 ACL 及流量分流规则
    K-->>A: 安装完成
    A-->>S: 策略生效
    S-->>C: 成功
```

支持两种使用方式。

- `Start` 创建沙箱时直接携带网络策略。
- `SetNetworkPolicy` 在沙箱运行过程中动态替换完整策略。

配置上，普通 ACL 和透明代理可以分别启用。

```toml
[plugin.network]

enable_network_acl = true

nat_backend = "iptables"

selective_egress_port = 15080
```

其中 `15080` 是示例透明代理端口，需要另外部署支持 `IP_TRANSPARENT` 的监听服务。设置为 `0` 时，普通 ACL 仍然可以工作。

#### 3.2 域名如何转换成内核规则

Linux 内核处理 TCP 数据包时，看到的是 IP 地址和端口。

那么 `api.example.com` 这样的域名规则如何生效？

这就需要 Managed DNS。

```mermaid
sequenceDiagram
    participant A as 沙箱应用
    participant D as Managed DNS
    participant K as 内核 ACL
    participant P as Egress 代理

    A->>D: 查询 api.example.com
    D->>D: 获取上游 DNS 结果
    D->>K: 登记目标 IP 和有效期
    D-->>A: 返回 192.0.2.10

    A->>K: 连接 192.0.2.10:443
    K->>K: 匹配 ALLOW + PROXY
    K->>P: 透明投递并保留原始目标
    P->>P: 校验请求和目标
```

这个机制使 sandboxd 可以根据实际 DNS 解析结果，动态维护每个沙箱的域名授权。

有一个边界需要注意，多个域名可能共享同一个 IP 和端口。网络层无法精确区分这些域名，因此应用层的进一步校验仍由 Egress 服务负责。

#### 3.3 runc 的 DNS 切换

这是本次 PR 新增的一项重要能力。

```mermaid
stateDiagram-v2
    state "无策略，直连 DNS" as Direct
    state "有策略，托管 DNS" as Managed

    [*] --> Direct

    Direct --> Managed: 设置非空 ACL
    Managed --> Managed: 更新 ACL
    Managed --> Direct: 清空 ACL

    Direct --> [*]: 删除沙箱
    Managed --> [*]: 删除沙箱
```

对于由 sandboxd 管理解析器文件的 runc 沙箱，整个过程无需重启沙箱。

如果清空策略时恢复直连 DNS 失败，sandboxd 会返回错误并尝试回滚 ACL，避免策略状态与 DNS 状态不一致。

还有一个容易混淆的地方：

**清空 ACL 意味着解除网络限制。要完全禁止访问，应保留默认 DENY 的策略。**

---

### 四、深入内核，透明代理究竟是怎么实现的

这是整个 PR 最核心的技术部分。

本次实现让两个网络后端共用一套基于 Linux 网桥、nftables TPROXY 和策略路由的透明投递机制。

下面两张图对比同一条 TCP 连接在两种网络后端中的处理顺序。

#### 4.1 iptables 后端

```mermaid
flowchart TB
    Port["主机侧 TAP 或 veth"] --> TC["TC flower 匹配源地址<br/>skbedit 与 mirred 重定向"]
    TC --> Bridge["sandbox0 三层入口"]
    Bridge --> Mark["iptables mangle 标记路径"]
    Mark -->|PROXY| TP["nftables TPROXY<br/>网桥策略路由"]
    TP --> In["INPUT 校验 ACL"]
    In --> Relay["透明代理"]
    Mark -->|DIRECT| Fwd["FORWARD 校验 ACL"]
    Fwd --> Out["正常转发"]
```

iptables 路径使用 Linux 原生 TC 机制完成流量重定向，无须加载 eBPF 程序。

| 组件            | 职责                     |
| --------------- | ------------------------ |
| TC flower       | 匹配主机接口上的沙箱流量 |
| skbedit         | 修改数据包类型           |
| mirred          | 重定向到网桥主设备       |
| iptables mangle | 判断 DIRECT 或 PROXY     |
| nftables TPROXY | 选择透明代理套接字       |
| INPUT / FORWARD | 执行最终 ACL 授权检查    |

这里尤其要注意，**选中了代理路径，并不意味着获得了访问权限**。iptables 仍然会根据原始目的地址进行 ACL 校验。

[iptables 实现源码](https://github.com/inclusionAI/sandboxd/blob/25e4046ddd4ae09cba3ca2d945697d93984e09d8/pkg/networkmanager/networkacl/iptables_delivery.go#L89-L116)

#### 4.2 bpfnat 后端

```mermaid
flowchart TB
    Port["主机侧 TAP 或 veth"] --> TC["TC eBPF 检查 ACL<br/>记录连接路径并打标"]
    TC --> Bridge["sandbox0 三层入口"]
    Bridge -->|PROXY| TP["nftables TPROXY<br/>网桥策略路由"]
    TP --> Relay["透明代理"]
    Bridge -->|DIRECT| Out["正常转发"]
```

bpfnat 复用了已有的 TC eBPF 分类器，在数据包进入网桥之前完成 ACL 判断和路径标记。

```mermaid
flowchart TB
    Packet["TCP 数据包"] --> BPF["TC eBPF"]

    BPF --> Policy[("Policy Map")]
    BPF --> Domain[("Domain Map")]
    BPF --> Conn[("Connection Map")]

    BPF --> Decision{"访问决策"}

    Decision -->|DENY| Drop["丢弃"]
    Decision -->|DIRECT| Direct["正常转发"]
    Decision -->|PROXY| Mark["设置代理标记"]

    Mark --> Bridge["sandbox0"]
    Bridge --> TP["nftables TPROXY"]
    TP --> Proxy["透明代理"]

    style BPF fill:#ede9fe,stroke:#7c3aed,color:#5b21b6
    style Drop fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style Direct fill:#dcfce7,stroke:#16a34a,color:#166534
    style Proxy fill:#dbeafe,stroke:#2563eb,color:#1e40af
```

两种后端虽然执行 ACL 的位置不同，但最终共用相同的透明代理投递机制。

[TC eBPF 实现源码](https://github.com/inclusionAI/sandboxd/blob/25e4046ddd4ae09cba3ca2d945697d93984e09d8/bpf/networkacl/prog/networkacl.bpf.c#L764-L818)

#### 4.3 为什么使用 TPROXY

假设应用发起以下连接。

```text
192.0.2.10:443
```

代理监听在宿主机的 `15080` 端口。

```mermaid
flowchart LR
    App["沙箱应用"] -->|"目标 192.0.2.10:443"| T["TPROXY"]

    T -->|"透明投递"| P["Egress<br/>监听 15080"]

    P -->|"校验后建立连接"| Up["192.0.2.10:443"]

    style T fill:#ede9fe,stroke:#7c3aed,color:#5b21b6
    style P fill:#dbeafe,stroke:#2563eb,color:#1e40af
```

TPROXY 的关键价值是**保留原始目的地址**。

因此 Egress 能够知道应用原本想连接哪个服务，再决定是否允许请求、如何处理认证以及如何连接上游。

已经被标记为 PROXY 的流量，在透明代理投递失败时也不会自动降级为直连。

[共享透明投递实现](https://github.com/inclusionAI/sandboxd/blob/25e4046ddd4ae09cba3ca2d945697d93984e09d8/pkg/networkmanager/networkacl/steering.go#L106-L160)

---

### 五、对于 AI Agent，长连接怎么处理

这是这个 PR 中非常有实际价值的一部分。

模型 API 经常使用 SSE 流式响应，一次请求可能持续几分钟，而 DNS TTL 可能只有几秒。

如果 DNS 授权一过期就中断连接，会直接影响正在生成的模型响应。

这个 PR 对已经建立的选择性 TCP 连接做了专门处理。

```mermaid
flowchart TB
    L["已建立的 PROXY 长连接"]

    L -->|DNS 到期或 IP 变化| A["继续使用原连接"]
    L -->|策略改为 DIRECT| B["旧连接停止转发"]
    L -->|策略改为 DENY| C["旧连接停止转发"]

    A --> D["新连接按最新授权判断"]
    B --> E["重新建连后直连"]
    C --> F["新连接也被拒绝"]

    style A fill:#dcfce7,stroke:#16a34a,color:#166534
    style B fill:#fef3c7,stroke:#d97706,color:#92400e
    style C fill:#fee2e2,stroke:#dc2626,color:#991b1b
```

具体行为如下。

| 触发事件            | 已建立的连接         |
| ------------------- | -------------------- |
| DNS TTL 到期        | 保持原有路径         |
| DNS 解析结果变化    | 保持原有路径         |
| 更新无关 ACL 规则   | 尽量保持原连接       |
| 明确撤销访问权限    | 停止转发             |
| DIRECT 切换到 PROXY | 必须重新建立连接     |
| PROXY 切换到 DIRECT | 必须重新建立连接     |
| sandboxd 重启恢复   | 通常需要重建应用连接 |

根据 [PR 中记录的验证结果](https://github.com/inclusionAI/sandboxd/pull/154)，四种运行时与后端组合都验证了 **4 秒 DNS TTL 下持续 300 秒的 SSE 流式连接**。

---

### 六、放到 AKernel + ADX 整体架构中理解

结合 ADX Relay / Egress 的集成场景，最终可以形成下面的架构。

```mermaid
flowchart TB
    User["用户 / SDK"] --> AK["AKernel 控制面"]

    AK -->|创建沙箱及下发策略| SD["sandboxd"]

    subgraph Worker["Worker 节点"]
        subgraph Sandbox["Sandbox"]
            Agent["AI Agent"]
        end

        SD -->|管理| Sandbox
        SD -->|配置网络规则| ACL["Network ACL"]

        Agent --> ACL

        ACL -->|模型 API · PROXY| Relay["ADX Relay / Egress"]
        ACL -->|软件下载 · DIRECT| NAT["正常网络出口"]
        ACL -->|未授权访问| Drop["阻断"]
    end

    Relay -->|请求校验及认证处理| LLM["模型服务"]
    NAT --> CDN["CDN / 软件仓库"]

    style Agent fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style ACL fill:#ede9fe,stroke:#7c3aed,color:#5b21b6
    style Relay fill:#dbeafe,stroke:#2563eb,color:#1e40af
    style Drop fill:#fee2e2,stroke:#dc2626,color:#991b1b
    style NAT fill:#dcfce7,stroke:#16a34a,color:#166534
```

各组件的职责边界也就清晰了。

| 组件               | 核心职责                             |
| ------------------ | ------------------------------------ |
| AKernel            | 编排沙箱、决定访问策略               |
| sandboxd           | 管理网络策略、DNS 授权和透明流量分流 |
| Linux 内核         | 执行数据包过滤和转发                 |
| ADX Relay / Egress | 应用层请求校验、认证处理及上游访问   |

其中 HTTP/TLS 处理、凭据注入属于外部 Egress 服务的职责，#154 实现的是 sandboxd 侧的网络能力。上图描述集成架构，实际部署还需要对应的 AKernel 和 ADX 配置。

---

**总结一下，#154 让 sandboxd 具备了按沙箱、按目标、按连接控制网络出口的能力。** 对于 AI Agent 平台，可以让敏感的模型 API 请求经过受控代理，同时让普通下载流量保持直连，并动态撤销不再需要的权限。

---

## 下篇

上篇的 `15080` 是 sandboxd 配置示例。AKernel 默认使用 `19004` 作为 Relay 的透明监听端口。两者都指节点上的代理入口，与沙箱应用访问的业务端口分开。 下篇使用 `llm.example.test:8080` 演示明文 HTTP 请求头的替换。

### 一、从 SDK 开始，用户如何配置

假设有一个提供 OpenAI 兼容接口的内部模型测试服务。

```text
http://llm.example.test:8080/v1/chat/completions
```

我们希望实现以下效果。

- Agent 只能访问指定的模型服务。
- 只允许调用 `POST /v1/chat/completions`。
- 代理统一替换请求中的 `Authorization`。
- Agent 无须配置代理地址。

#### 1.1 沙箱外部的 SDK 配置

AKernel 已经提供了 `NetworkPolicy` 和 `Access` 两套配置。

```python
from akernel_sdk import (
    Access,
    NetworkPolicy,
    NetworkRule,
    Rule,
    Sandbox,
)

host = "llm.example.test"

# 网络层访问权限
network = NetworkPolicy.allowlist([
    NetworkRule(
        domain=host,
        protocol="tcp",
        port_range=8080,
    ),
])

# HTTP 层访问规则
access = Access(rules=[
    Rule.http(
        host,
        port=8080,
        method="POST",
        path_exact="/v1/chat/completions",
        set_request_headers={
            "Authorization": "Bearer DEMO_ONLY",
        },
    ),
])

with Sandbox(
    runtime="runc",
    network_policy=network,
    access=access,
) as sb:
    result = sb.commands.run("python3 /app/agent.py")
```

这里的 `DEMO_ONLY` 是无任何权限的演示值。当前 ADX 会把请求头值作为普通配置存储，**不能在这里填写真实的模型 API Key**。

#### 1.2 SDK 的调用时序

```mermaid
sequenceDiagram
    autonumber
    participant User as 沙箱创建方
    participant AK as AKernel SDK
    participant SDK as ADX SDK
    participant API as ADX API Server

    User->>AK: Sandbox(network_policy, access)
    AK->>AK: 构造 SandboxSpec
    AK->>SDK: 转换为 NetworkPolicy 和 Access

    SDK->>API: GET /api/environment/v1/capabilities
    API-->>SDK: inline-access-v1

    SDK->>API: POST /api/environment/v1/environments
    API->>API: 校验管理员权限
    API->>API: 校验网络及 HTTP 规则
```

AKernel SDK 会将自己的配置对象转换为 ADX SDK 的原生对象。

我使用当前固定的 `adx-environment==0.1.0rc23` 做了离线序列化验证，实际创建请求中包含以下两部分。

```json
{
  "network": {
    "schemaVersion": 2,
    "traffic": {
      "egressDefaultAction": "deny",
      "mode": "stateful",
      "rules": [
        {
          "action": "allow",
          "direction": "egress",
          "protocol": "tcp",
          "priority": 100,
          "peer": {
            "domain": "llm.example.test",
            "portRange": {
              "first": 8080,
              "last": 8080
            }
          }
        }
      ]
    }
  },
  "access": {
    "inlinePolicy": {
      "rules": [
        {
          "match": {
            "scheme": "http",
            "host": "llm.example.test",
            "port": 8080,
            "method": "POST",
            "pathExact": "/v1/chat/completions"
          },
          "setRequestHeaders": {
            "Authorization": "Bearer DEMO_ONLY"
          }
        }
      ]
    }
  }
}
```

可以看到，SDK 发送的网络规则里还没有 `PROXY` 字段。

**究竟是谁决定这条连接需要经过代理？** 答案是节点上的 `adxlet`。

对应源码：

- [AKernel SDK 的 Rule 与 Access 定义](https://github.com/inclusionAI/AKernel/blob/85bcf7f2058161221416f0ee6d888556a932284d/sdk/python/akernel_sdk/types.py#L127-L182)
- [AKernel 转换为 ADX 原生对象](https://github.com/inclusionAI/AKernel/blob/85bcf7f2058161221416f0ee6d888556a932284d/sdk/python/akernel_sdk/_backends/adx.py#L313-L339)
- [ADX SDK 请求序列化](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/platform/sdk/environment/python/adx_environment/types.py#L1144-L1197)

---

### 二、控制面如何将策略下发到计算节点

理解这一阶段，关键是区分两个维度的策略。

| 策略 | 负责执行的组件 | 判断内容 |
| --- | --- | --- |
| NetworkPolicy | sandboxd + Linux 内核 | IP、域名、协议、端口、放行与拒绝、流量路径 |
| Access | ADX Relay / Egress | HTTP Host、Method、Path、请求头替换 |

同一个创建请求到达计算节点后，`adxlet` 会分别配置这两个执行方。

#### 2.1 调度到支持透明代理的节点

```mermaid
sequenceDiagram
    autonumber
    participant SD as sandboxd
    participant E as Relay / Egress
    participant N as adxlet
    participant C as Coordinator

    N->>SD: ListAvailableRuntimes
    SD-->>N: runc 和 runsc 的代理能力

    N->>E: GetDiversionState
    E-->>N: 监听端口及实例标识

    N->>N: 检查绑定恢复及代理就绪状态
    N->>C: 上报 ADX_INLINE_ACCESS 能力

    Note over N,C: 例如 v1:runc,runsc

    C->>C: 筛选满足运行时和 Access 要求的节点
    C->>N: 分派 EnvironmentSpec
```

这里存在三层能力检查。

| 能力标识              | 使用位置                                  |
| --------------------- | ----------------------------------------- |
| `inline-access-v1`    | SDK 检查 ADX API 是否支持 Access          |
| `ADX_INLINE_ACCESS`   | 调度器检查节点是否支持指定运行时          |
| `selective_egress_v1` | adxlet 检查 sandboxd 是否具备实际分流能力 |

这样可以避免把配置了 Access 的沙箱调度到不具备代理能力的节点。

[ADX 调度过滤代码](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/platform/crates/scheduling/src/constraints.rs#L32-L44)

#### 2.2 adxlet 将策略分成两路

这是整个控制面最关键的一步。

```mermaid
sequenceDiagram
    autonumber
    participant C as ADX 控制面
    participant N as adxlet
    participant S as sandboxd
    participant E as Relay / Egress

    C->>N: 分派 EnvironmentSpec
    N->>S: ListAvailableRuntimes
    S-->>N: selective_egress_v1 = true

    N->>N: effective_network 合并网络与访问规则

    rect rgba(37, 99, 235, 0.09)
        Note over N,S: 第一路，安装网络层策略
        N->>S: Start(network_policy)
        S->>S: 创建网络接口并安装 ACL
        S->>S: 启用 Managed DNS 和分流规则
        S-->>N: 返回沙箱 IP
    end

    rect rgba(22, 163, 74, 0.09)
        Note over N,E: 第二路，安装 HTTP 层策略
        N->>E: InstallEgress
        E->>E: 建立沙箱 IP 与策略的映射
        E-->>N: 安装成功
    end

    N->>N: 等待 Execd Ready
    N->>N: 激活环境路由
    N-->>C: Environment Running
```

##### 第一路，发送给 sandboxd

ADX 中的核心函数是：

```rust
fn effective_network(
    spec: &EnvironmentSpec,
    config: &Config,
) -> Result<Option<proto::NetworkPolicy>>
```

它将用户配置的 ACL 和 Access 规则进行合并。

合并前：

```text
ALLOW
TCP
llm.example.test:8080
priority = 100
```

合并后：

```text
ALLOW
TCP
llm.example.test:8080
priority = 100
delivery = PROXY
```

其中，`delivery = PROXY` 就是连接到 sandboxd #154 的关键字段。

sandboxd 获得网络层规则，不需要了解 HTTP 路径和认证头。

这里还有一个重要的权限约束。默认出站为 `DENY` 时，ADX 只能给已有的精确放行规则增加 `PROXY` 标记，Access 本身不会额外授予网络访问权限。

[effective_network 源码](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/platform/adxlet/src/sandboxd.rs#L1366-L1505)

##### 第二路，发送给 Relay / Egress

沙箱创建完成、获得 IP 后，adxlet 通过节点本地 Unix Socket 调用 `InstallEgress`。

其真实 protobuf 定义如下。

```protobuf
message InstallEgressRequest {
  string environment_id = 1;
  string runtime_id = 2;
  uint64 ownership_generation = 3;
  optional string sandbox_ip = 4;
  EnvironmentAccessConfig config = 5;
}
```

例如，Relay 会获得下面这样的逻辑映射。

```text
10.88.0.23
    │
    ├── Environment ID = env-001
    ├── Runtime ID = runtime-001
    ├── Generation = 1
    │
    └── Access
         ├── Host   = llm.example.test
         ├── Port   = 8080
         ├── Method = POST
         ├── Path   = /v1/chat/completions
         └── Header = Authorization: Bearer DEMO_ONLY
```

因此，当 Relay 收到来自 `10.88.0.23` 的连接时，可以找到该沙箱对应的 HTTP 规则。

**这一步必须在环境对外报告 Ready 之前完成。**

对应源码：

- [adxlet 启动与策略安装顺序](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/platform/adxlet/src/controller.rs#L2013-L2059)
- [InstallEgress 调用](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/platform/adxlet/src/egress_control.rs#L94-L115)
- [EgressManager 注册来源映射](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/gateway/egress/src/egress_manager.rs#L49-L122)

---

### 三、沙箱内的 Agent 开始调用模型 API

现在沙箱已经创建完成，两路策略也已经安装。

假设沙箱内的 `/app/agent.py` 包含如下调用。

```python
import http.client
import json

conn = http.client.HTTPConnection(
    "llm.example.test", 8080
)

body = {
    "model": "demo",
    "messages": [
        {"role": "user", "content": "你好"}
    ]
}

conn.request(
    "POST",
    "/v1/chat/completions",
    json.dumps(body),
    headers={
        "Content-Type": "application/json",
        "Authorization": "Bearer GUEST_PLACEHOLDER",
    },
)

print(conn.getresponse().read().decode())
```

Agent 只知道模型服务地址。

它无须配置 `HTTP_PROXY`，也无须知道宿主机上的 Relay 监听在哪个端口。

#### 3.1 首先发生 DNS 解析

```mermaid
sequenceDiagram
    autonumber
    participant A as 沙箱 Agent
    participant D as sandboxd DNS
    participant U as 上游 DNS
    participant K as Linux 内核

    A->>D: 查询 llm.example.test
    D->>D: 根据沙箱 IP 查询 DNS 策略
    D->>U: 查询 A 记录
    U-->>D: 192.0.2.10，TTL 60s

    D->>K: 登记域名对应的 IPv4 授权
    K-->>D: 更新完成

    D-->>A: 192.0.2.10

    Note over A,K: 新连接可匹配 PROXY 规则
```

此时内核中具备了类似下面的决策依据。

```text
源地址        10.88.0.23
目的地址      192.0.2.10
目的端口      8080
协议          TCP
访问权限      ALLOW
投递路径      PROXY
DNS 有效期    60s
```

这也是为什么域名类型的选择性代理需要配合 sandboxd Managed DNS。

#### 3.2 TCP 连接被透明代理接管

```mermaid
sequenceDiagram
    autonumber
    participant A as 沙箱 Agent
    participant I as TAP / veth
    participant K as 内核网络后端
    participant T as TPROXY
    participant E as Relay / Egress

    A->>I: TCP SYN 到 192.0.2.10:8080
    I->>K: 数据包进入宿主机
    K->>K: 匹配 ACL 和 PROXY 路径
    K->>T: 带路径标记进入透明投递
    T->>E: 投递至本机 19004 监听器

    E->>E: 获取原始目的地址
    E->>E: 获取来源沙箱 IP

    Note over A,E: TCP 连接建立

    A->>E: POST /v1/chat/completions
```

这张图将不同后端的内核钩子顺序做了抽象。实际实现中，iptables 和 bpfnat 分别完成流量分类，并共享 TPROXY 和策略路由。

在 AKernel 的默认部署配置中，有三个值得区分的端口。

| 端口    | 组件                 | 用途               |
| ------- | -------------------- | ------------------ |
| `53`    | sandboxd Managed DNS | 域名解析与授权学习 |
| `19003` | ADX Runtime Control  | Execd 控制连接     |
| `19004` | ADX Relay / Egress   | 透明代理业务连接   |

**TPROXY 的核心价值是保留原始目的地址。**

虽然连接实际被本机的 `19004` 监听器接收，Relay 仍然能够获得原始目标 `192.0.2.10:8080`。

对应源码：

- [AKernel 透明代理部署配置](https://github.com/inclusionAI/AKernel/blob/85bcf7f2058161221416f0ee6d888556a932284d/deploy/README.md#L761-L805)
- [sandboxd TPROXY 实现](https://github.com/inclusionAI/sandboxd/blob/25e4046ddd4ae09cba3ca2d945697d93984e09d8/pkg/networkmanager/networkacl/steering.go#L106-L160)
- [ADX 获取原始目的地址](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/gateway/egress/src/egress_proxy.rs#L77-L90)

---

### 四、Relay 如何完成请求头注入

这是整个数据面最核心的部分。

ADX Egress 收到请求后，需要完成一系列校验，才能把配置的请求头写入发往上游的请求。

```mermaid
sequenceDiagram
    autonumber
    participant A as 沙箱 Agent
    participant P as EgressProxy
    participant M as EgressManager
    participant D as 节点 DNS
    participant L as 模型测试服务

    A->>P: POST /v1/chat/completions

    P->>M: 根据来源 IP 查找沙箱身份
    M-->>P: Environment 和 Runtime 信息

    P->>P: 解析 HTTP 请求头

    P->>M: 校验 Host、Port、Method、Path

    alt 访问规则不匹配
        M-->>P: Deny
        P-->>A: 403 egress denied
    else 访问规则匹配
        M-->>P: Allow 和 set_request_headers
    end

    P->>D: 解析 llm.example.test
    D-->>P: 返回 IPv4 地址集合

    P->>P: 校验原始目标 IP 和端口

    P->>P: compose_forward_head
    P->>P: 替换 Authorization

    P->>L: 携带新请求头访问原始目标
    L-->>P: JSON 或 SSE 响应
    P-->>A: 转发模型响应
```

#### 4.1 为什么还需要第二次 DNS 校验

前面 sandboxd 已经进行过一次域名解析，Relay 为什么还要解析？

两次解析的目的不同。

| 组件       | DNS 解析的用途                        |
| ---------- | ------------------------------------- |
| sandboxd   | 确定哪些 IP 的 TCP 连接需要经过代理   |
| ADX Egress | 确认 HTTP Host 与实际连接目的地址一致 |

例如，对于本次模型调用，Relay 需要确认以下条件成立。

```text
HTTP Host     = llm.example.test:8080
原始目标 IP   = 192.0.2.10
原始目标端口  = 8080

节点解析 llm.example.test 的地址集合
包含 192.0.2.10
```

全部通过后，代理才会组装新的请求头。

[ADX Egress 请求校验源码](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/gateway/egress/src/egress_proxy.rs#L174-L339)

#### 4.2 请求头究竟在哪里被替换

实际执行替换的函数是 ADX 中的 `compose_forward_head()`。

假设 Agent 发出的请求为：

```http
POST /v1/chat/completions HTTP/1.1
Host: llm.example.test:8080
Content-Type: application/json
Authorization: Bearer GUEST_PLACEHOLDER
```

经过 Egress 处理后，上游收到的是：

```http
POST /v1/chat/completions HTTP/1.1
Host: llm.example.test:8080
Content-Type: application/json
Authorization: Bearer DEMO_ONLY
```

具体实现会忽略大小写，移除所有同名请求头，再写入一次配置值。

```mermaid
sequenceDiagram
    participant A as Agent
    participant E as ADX Egress
    participant L as 模型服务

    A->>E: Authorization = GUEST_PLACEHOLDER

    Note over E: 移除原有同名请求头
    Note over E: 写入规则中配置的值

    E->>L: Authorization = DEMO_ONLY

    L-->>E: 模型响应
    E-->>A: 返回响应内容
```

如果 Agent 完全省略 `Authorization`，代理同样可以添加该请求头。

[compose_forward_head 实现](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/gateway/egress/src/egress_proxy.rs#L1480-L1536)

---

### 五、如何实现真正的模型 API Key 托管

这一部分需要特别区分**当前已经实现的功能**与**完整的凭证托管设计**。

#### 5.1 当前代码的两个限制

##### 限制一：仅支持明文 HTTP

当前 ADX Egress 的代码明确拒绝 TLS ClientHello。

```rust
RequestHead::Tls => {
    deny_and_close(
        &mut client_rd,
        &mut client_wr,
        502,
        "HTTPS_UNSUPPORTED",
    ).await?;

    return Ok(());
}
```

因此，如果 Agent 直接访问一个 HTTPS 模型 API，即使把对应 TCP 连接引流到了 Relay，当前实现也不能直接修改加密的 HTTP 请求头。

[HTTPS 处理源码](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/gateway/egress/src/egress_proxy.rs#L199-L216)

##### 限制二：当前 Access 配置保存的是普通字符串

当前实际下发的规则定义是：

```protobuf
message EgressRule {
  EgressMatch match = 1;
  map<string, string> set_request_headers = 2;
}
```

因此，如果直接把真实 API Key 填入 `set_request_headers`，它就会进入普通的 Environment 配置记录。

AKernel 的 [SDK 文档](https://github.com/inclusionAI/AKernel/blob/85bcf7f2058161221416f0ee6d888556a932284d/sdk/python/README.md#L280-L310) 也明确要求仅使用非敏感请求头。

#### 5.2 ADX 已经具备部分凭证托管基础

ADX 仓库中已经有以下数据结构和接口。

| 组件                            | 预期职责                   |
| ------------------------------- | -------------------------- |
| `CredentialRef`                 | 引用外部凭证               |
| `CredentialBindingDefinition`   | 定义凭证使用目标与注入位置 |
| `CredentialProvider.describe()` | 查询凭证元数据             |
| `CredentialProvider.read()`     | 获取凭证租约               |
| `CredentialLease`               | 表示受期限约束的凭证       |

例如，已经定义了以下 protobuf。

```protobuf
message CredentialRef {
  string provider = 1;
  string secret_id = 2;
  string version = 3;
}

message CredentialInject {
  string header = 1;
  string scheme = 2;
}
```

但我核对了当前 Egress 实现，其内联访问路径仍然直接读取 `set_request_headers`，没有调用 CredentialProvider。该版本内置的凭证提供方也只有 `mock`。

- [凭证绑定协议](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/platform/api/proto/access_control.proto#L47-L113)
- [CredentialProvider 接口及内置后端](https://github.com/openJiuwen-ai/agent-dx/blob/18ee9af1aebdf3f1326256bbb7f560d55a4677a7/platform/crates/credential-provider/src/lib.rs#L96-L149)

#### 5.3 真正托管模型凭证的目标架构

如果目标是让 Agent 调用外部 HTTPS 模型服务，同时完全不持有供应商的真实 API Key，可以补充一个受信任的模型网关。

下面是**扩展设计示意，当前版本尚未打通这条链路**。

```mermaid
sequenceDiagram
    autonumber
    participant Admin as 平台管理员
    participant V as 凭证服务
    participant C as AKernel / ADX
    participant A as 沙箱 Agent
    participant G as 受信任模型网关
    participant L as 外部模型 API

    rect rgba(37, 99, 235, 0.09)
        Note over Admin,C: 阶段一，凭证准备
        Admin->>V: 存储真实模型 API Key
        V-->>Admin: 返回凭证引用
        Admin->>C: 配置访问策略及凭证绑定
    end

    rect rgba(22, 163, 74, 0.09)
        Note over C,G: 阶段二，安装访问策略
        C->>G: 下发允许的目标和凭证引用
        C->>A: 启动 Agent
    end

    rect rgba(217, 119, 6, 0.09)
        Note over A,L: 阶段三，真实模型调用
        A->>G: HTTPS 模型请求，不含供应商密钥
        G->>G: 验证调用身份及目标权限

        G->>V: 根据 CredentialRef 获取凭证
        V-->>G: 返回受限凭证租约

        G->>G: 注入 Authorization
        G->>L: HTTPS 请求，携带真实凭证

        L-->>G: SSE 模型响应
        G-->>A: 流式返回响应
    end
```

这里的模型网关作为明确的 TLS 终点，独立验证调用方身份，并与模型提供方建立经过校验的 HTTPS 连接。它需要额外实现或部署。

最终希望达到的效果是：

| 组件           | 是否需要持有真实模型 API Key |
| -------------- | ---------------------------- |
| 沙箱内 Agent   | 否                           |
| AKernel SDK    | 否                           |
| ADX API Server | 否                           |
| Coordinator    | 否                           |
| sandboxd       | 否                           |
| 受信任模型网关 | 请求处理期间按需获取         |
| 凭证服务       | 是                           |

---

### 六、总结整个技术分工

回到这个 PR 本身，它在整个体系中的作用就很清晰了。

| 层次           | 组件               | 当前实现状态                      |
| -------------- | ------------------ | --------------------------------- |
| 用户配置       | AKernel SDK        | ✅ Access、NetworkPolicy          |
| API 接入       | ADX API Server     | ✅ 权限检查及配置校验             |
| 调度           | Coordinator        | ✅ 按节点代理能力调度             |
| 策略转换       | adxlet             | ✅ 合成 PROXY 网络规则            |
| 网络执行       | sandboxd #154      | ✅ ACL、DNS、透明分流             |
| HTTP 代理      | ADX Relay / Egress | ✅ HTTP/1.1 校验及请求头替换      |
| 凭证托管       | CredentialProvider | 🟡 已有接口，尚未接通当前代理路径 |
| HTTPS 模型认证 | 可信出口服务       | ⬜ 仍需补齐                       |

**sandboxd #154 解决了如何透明地把指定连接送到代理，ADX Egress 解决了如何识别沙箱、校验 HTTP 请求及修改请求头。真实模型凭证的安全托管，还需要将凭证服务和受信任的 HTTPS 出口接入这条链路。**
