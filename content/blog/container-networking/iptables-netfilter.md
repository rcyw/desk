---
title: 'iptables 与 Netfilter：包处理路径、NAT 与 conntrack'
description: 沿着 Netfilter 的包处理路径，理解 iptables 规则链、地址转换与连接跟踪如何参与容器网络。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - networking
sources:
  - label: 'Netfilter · iptables'
    url: https://www.netfilter.org/projects/iptables/index.html
  - label: 'Netfilter · iptables-extensions(8)'
    url: https://man7.org/linux/man-pages/man8/iptables-extensions.8.html
  - label: 'Netfilter · conntrack-tools'
    url: https://www.netfilter.org/projects/conntrack-tools/index.html
  - label: 'CNI Plugins · portmap'
    url: https://www.cni.dev/plugins/current/meta/portmap/
  - label: 'Kubernetes · Virtual IPs and Service Proxies'
    url: https://kubernetes.io/docs/reference/networking/virtual-ips/
---

> 本文聚焦 Netfilter 的包处理路径、NAT 和 conntrack。容器网络的整体路径可参阅 [Linux 容器网络：veth、bridge、路由与 iptables](../linux-container-networking/)。

## 1. iptables 是什么

一句话理解：

> iptables 是 Linux 用户态配置工具，用来配置内核 Netfilter 框架中的包处理规则。

更准确地说：

```text
iptables 命令
    ↓
向内核写入规则
    ↓
Linux Netfilter 在网络包经过不同 Hook 点时执行这些规则
```

所以 iptables 本身不是转发引擎。真正处理网络包的是 Linux 内核中的 Netfilter 框架。

可以类比 Kubernetes：

```text
kubectl        ≈ iptables
apiserver/etcd ≈ 内核规则存储
controller     ≈ Netfilter 执行逻辑
```

例如执行：

```bash
iptables -t nat -A POSTROUTING -s 10.244.0.0/16 -j MASQUERADE
```

含义是：

> 往内核的 nat 表 POSTROUTING 链里追加一条规则：如果源地址来自 `10.244.0.0/16`，就做 MASQUERADE。

---

## 2. Linux 网络包为什么需要规则系统

假设一台 Linux 机器上有：

```text
eth0        宿主机物理网卡
cni0        CNI bridge
vethxxx     Pod 对应的 veth
Pod A       10.244.0.2
Pod B       10.244.0.3
Node IP     192.168.1.10
```

当一个网络包进入 Linux 内核后，内核需要判断：

```text
这个包是发给本机的吗？
这个包要转发给别的网络接口吗？
这个包要不要改目标地址？
这个包要不要改源地址？
这个包要不要丢弃？
这个包要不要允许通过？
```

也就是说，Linux 不只是简单收包和发包，它还可能做：

```text
过滤 filtering
转发 forwarding
地址转换 NAT
端口映射 port mapping
连接跟踪 conntrack
包标记 mark
策略路由 policy routing
```

iptables 就是 Linux 早期非常重要的网络包处理规则系统。

---

## 3. Netfilter 与 iptables 的关系

需要区分两个概念：

```text
iptables  = 用户态命令行工具，用来配置规则
Netfilter = Linux 内核里的包处理框架，真正执行规则
```

iptables 把规则写入内核，网络包经过 Netfilter Hook 点时，内核按照规则执行动作。

核心关系：

```text
用户执行 iptables 命令
        ↓
规则被写入内核
        ↓
包经过 PREROUTING / INPUT / FORWARD / OUTPUT / POSTROUTING
        ↓
Netfilter 根据规则执行 ACCEPT / DROP / DNAT / SNAT / MASQUERADE 等动作
```

---

## 4. iptables 的核心概念

iptables 有四个核心概念：

```text
table  表
chain  链
rule   规则
target 动作
```

### 4.1 table：表

表表示规则的用途。

常见表：

| 表     | 作用                                    |
| ------ | --------------------------------------- |
| filter | 过滤包，决定 ACCEPT / DROP              |
| nat    | 地址转换，例如 DNAT / SNAT / MASQUERADE |
| mangle | 修改包标记、TTL、TOS 等                 |
| raw    | 更早处理包，常用于绕过 conntrack        |

最常见的是：

```text
filter 表：防火墙
nat 表：地址转换
```

查看 filter 表：

```bash
iptables -t filter -L -n -v
```

查看 nat 表：

```bash
iptables -t nat -L -n -v
```

### 4.2 chain：链

链表示包处理路径上的一个阶段。

常见内置链：

```text
PREROUTING   包刚进入机器，还没路由判断
INPUT        包要进入本机进程
FORWARD      包要经过本机转发
OUTPUT       本机进程发出的包
POSTROUTING  包即将离开机器
```

CNI 和 Kubernetes 还会创建自定义链，例如：

```text
CNI-HOSTPORT-DNAT
CNI-HOSTPORT-MASQ
CNI-DN-xxxxxx
KUBE-SERVICES
KUBE-NODEPORTS
KUBE-POSTROUTING
KUBE-MARK-MASQ
KUBE-SVC-xxxx
KUBE-SEP-xxxx
```

### 4.3 rule：规则

规则就是条件判断。

例如：

```bash
iptables -t filter -A FORWARD -s 10.244.0.0/16 -j ACCEPT
```

含义：

```text
在 filter 表的 FORWARD 链追加一条规则：
如果源地址是 10.244.0.0/16，则允许转发。
```

规则通常由两部分组成：

```text
match 条件
target 动作
```

### 4.4 target：动作

常见动作：

| 动作       | 含义           |
| ---------- | -------------- |
| ACCEPT     | 放行           |
| DROP       | 丢弃           |
| REJECT     | 拒绝并返回错误 |
| DNAT       | 修改目标地址   |
| SNAT       | 修改源地址     |
| MASQUERADE | 动态 SNAT      |
| MARK       | 给包打 mark    |
| RETURN     | 返回上一层链   |
| LOG        | 打日志         |

例如：

```bash
iptables -t nat -A PREROUTING \
  -d 192.168.1.10 -p tcp --dport 8080 \
  -j DNAT --to-destination 10.244.0.2:80
```

含义：

```text
入站 TCP 包的目标是 192.168.1.10:8080 时，
就把目标地址改成 10.244.0.2:80。
```

---

## 5. iptables 的包处理路径

iptables 规则之所以能生效，是因为 Linux 内核在网络包处理路径上预留了几个关键 Hook 点。

```text
外部包进入网卡
    ↓
[ PREROUTING ]
    ↓
路由判断
    ↓
    ├── 发给本机
    │       ↓
    │   [ INPUT ]
    │       ↓
    │   本机进程
    │
    └── 转发给别的接口
            ↓
        [ FORWARD ]
            ↓
        [ POSTROUTING ]
            ↓
        发出网卡


本机进程发包
    ↓
[ OUTPUT ]
    ↓
路由判断
    ↓
[ POSTROUTING ]
    ↓
发出网卡
```

需要重点记住：

```text
PREROUTING   常用于 DNAT，因为此时还没有做路由判断
POSTROUTING  常用于 SNAT / MASQUERADE，因为此时包即将离开机器
FORWARD      常用于控制转发包是否允许通过
INPUT        常用于保护本机进程
OUTPUT       常用于处理本机进程发出的包
```

iptables 的规则是从上到下线性匹配的。

例如：

```text
1. 如果源地址是 10.0.0.1，DROP
2. 如果目标端口是 80，ACCEPT
3. 默认 DROP
```

可以类比 Go 代码：

```go
if src == "10.0.0.1" {
    drop()
} else if dport == 80 {
    accept()
} else {
    drop()
}
```

这也是 iptables 后续遇到性能和可维护性问题的重要原因。

---

## 6. 为什么早期 CNI 需要 iptables

CNI 的目标是：

> 给容器创建网络接口，并让容器能够和外部通信。

一个最基本的容器网络会遇到这些问题：

```text
1. Pod 怎么访问外网？
2. 外部怎么访问 Pod？
3. Pod 之间怎么通信？
4. Pod 访问 Service VIP 怎么转发到后端 Pod？
5. NodePort 怎么把宿主机端口转发给 Pod？
6. 不同节点上的 Pod 怎么互通？
7. 容器网络和宿主机网络地址不一致时，怎么做 NAT？
```

iptables 正好可以解决其中很多问题。

早期 CNI、Docker、Kubernetes 都大量使用 iptables，主要原因是它已经提供了：

```text
SNAT
DNAT
MASQUERADE
端口映射
防火墙
包标记
连接跟踪
转发控制
```

---

## 7. CNI / Kubernetes 中 iptables 的典型场景

### 7.1 Pod 访问外网：MASQUERADE

假设：

```text
Pod A: 10.244.0.2
Node:  192.168.1.10
外网:  8.8.8.8
```

Pod 访问外网：

```text
10.244.0.2 -> 8.8.8.8
```

问题是：

> 外部网络通常不知道怎么回到 `10.244.0.2`。

因为 `10.244.0.0/16` 是集群内部地址，外部路由器没有这条路由。

所以包出去时需要把源地址改成 Node IP：

```text
原始包：
10.244.0.2 -> 8.8.8.8

SNAT 后：
192.168.1.10 -> 8.8.8.8
```

典型规则：

```bash
iptables -t nat -A POSTROUTING \
  -s 10.244.0.0/16 \
  ! -d 10.244.0.0/16 \
  -j MASQUERADE
```

流程：

```text
Pod
10.244.0.2
  ↓
veth
  ↓
cni0
  ↓
Node 路由
  ↓
POSTROUTING: MASQUERADE
  ↓
eth0
192.168.1.10
  ↓
外网
```

这是早期 CNI 依赖 iptables 的第一个重要原因：

> 容器网络地址通常不是外部网络可路由地址，需要通过 NAT 出去。

---

### 7.2 HostPort：DNAT

假设希望访问宿主机的 8080 端口，转发到 Pod 的 80 端口：

```text
NodeIP:8080 -> PodIP:80
```

例如：

```text
192.168.1.10:8080 -> 10.244.0.2:80
```

这需要 DNAT。

规则类似：

```bash
iptables -t nat -A PREROUTING \
  -d 192.168.1.10 -p tcp --dport 8080 \
  -j DNAT --to-destination 10.244.0.2:80
```

外部访问路径：

```text
Client
  ↓
192.168.1.10:8080
  ↓
PREROUTING DNAT
  ↓
10.244.0.2:80
  ↓
Pod
```

这就是 Docker `-p 8080:80`、CNI hostport 插件、Kubernetes HostPort 的底层思路。

---

### 7.3 Pod 访问 Service：Service VIP 到 Endpoint 的转换

Kubernetes Service 有一个虚拟 IP：

```text
Service VIP: 10.96.0.10:80
Backend Pod:
  10.244.0.2:8080
  10.244.1.3:8080
```

Pod 访问：

```text
10.96.0.10:80
```

但这个 IP 通常不是一个真实网卡上的 IP，它只是 Kubernetes 逻辑上的 VIP。

早期 kube-proxy 使用 iptables 来实现：

```text
Service VIP:Port
    ↓ DNAT
某个 Endpoint PodIP:Port
```

简化后的规则思路：

```bash
iptables -t nat -A PREROUTING \
  -d 10.96.0.10 \
  -p tcp --dport 80 \
  -j DNAT --to-destination 10.244.0.2:8080
```

实际 Kubernetes 中更复杂，因为需要支持：

```text
多个 Endpoint
随机负载均衡
SessionAffinity
NodePort
ExternalIP
ClusterIP
LoadBalancer
```

kube-proxy iptables 模式大概会生成：

```text
KUBE-SERVICES
  ↓
KUBE-SVC-xxxx
  ↓
KUBE-SEP-xxxx
  ↓
DNAT 到具体 Pod
```

---

### 7.4 NodePort

NodePort 是：

```text
NodeIP:30080 -> Service -> Backend Pod
```

例如：

```text
192.168.1.10:30080
    ↓
Service
    ↓
10.244.1.3:8080
```

iptables 规则会在 Node 上拦截这个端口：

```text
如果访问本机 30080 端口
    ↓
跳到 KUBE-NODEPORTS
    ↓
找到对应 Service
    ↓
DNAT 到某个 Endpoint Pod
```

所以 NodePort 本质上不是某个进程真的 listen 了 `30080`，而是内核 NAT 规则拦截并改写了包。

观察命令：

```bash
iptables -t nat -L KUBE-NODEPORTS -n -v
iptables-save | grep KUBE-NODEPORTS
```

---

### 7.5 跨节点 Pod 通信

假设：

```text
Node1:
  Pod A: 10.244.1.2

Node2:
  Pod B: 10.244.2.3
```

Pod A 访问 Pod B：

```text
10.244.1.2 -> 10.244.2.3
```

这件事是否需要 iptables，取决于 CNI 模型。

#### Overlay 模型

例如 Flannel VXLAN：

```text
Pod A
  ↓
Node1 cni0
  ↓
flannel.1 VXLAN 封装
  ↓
Node1 eth0
  ↓
物理网络
  ↓
Node2 eth0
  ↓
flannel.1 解封装
  ↓
Node2 cni0
  ↓
Pod B
```

这种情况下，Pod 到 Pod 的主路径主要依赖：

```text
路由表
VXLAN 设备
FDB
ARP
```

iptables 可能主要负责：

```text
Pod 出公网 NAT
HostPort
Service 转发
NetworkPolicy
```

#### Underlay / BGP 模型

例如 Calico BGP 模型：

```text
Pod CIDR 被发布到物理网络或节点之间
```

如果外部网络知道：

```text
10.244.1.0/24 via Node1
10.244.2.0/24 via Node2
```

那么 Pod 跨节点通信可以直接路由，不一定需要 NAT。

---

## 8. iptables 与 conntrack

iptables 的 NAT 很多时候依赖 conntrack。

conntrack 是 Linux 内核的连接跟踪系统。

例如一个 TCP 连接：

```text
Pod 10.244.0.2:50000 -> 8.8.8.8:443
```

经过 MASQUERADE 后变成：

```text
Node 192.168.1.10:40001 -> 8.8.8.8:443
```

conntrack 会记录：

```text
原始方向:
10.244.0.2:50000 -> 8.8.8.8:443

转换后:
192.168.1.10:40001 -> 8.8.8.8:443

返回方向:
8.8.8.8:443 -> 192.168.1.10:40001
需要还原为:
8.8.8.8:443 -> 10.244.0.2:50000
```

返回包回来时，内核需要知道：

```text
这个包应该还原给哪个 Pod？
```

这就依赖 conntrack。

常用查看命令：

```bash
conntrack -L
conntrack -S
cat /proc/net/nf_conntrack
sysctl net.netfilter.nf_conntrack_max
sysctl net.netfilter.nf_conntrack_count
```

常见问题：

```text
nf_conntrack: table full, dropping packet
```

这说明连接跟踪表满了，可能导致新连接失败。

---

## 9. iptables 曾经适合 CNI 的原因

### 9.1 Linux 内核原生能力

iptables / Netfilter 是 Linux 很成熟的机制。

CNI 插件不用自己写内核模块，也不用自己实现转发引擎，只需要下发规则：

```bash
iptables -t nat -A POSTROUTING ...
```

### 9.2 功能覆盖面广

CNI 需要的很多能力，iptables 都能提供：

```text
SNAT
DNAT
MASQUERADE
端口映射
防火墙
NetworkPolicy
包标记
跳转链
连接跟踪
```

### 9.3 容易集成

早期 Docker、Kubernetes、CNI 都可以用 shell 命令或 Go 库操作 iptables。

例如 Go 项目中常用：

```text
github.com/coreos/go-iptables/iptables
```

### 9.4 和 Linux 网络模型天然契合

CNI 常见模型本来就是：

```text
veth
bridge
route
ip rule
iptables
```

这套组合简单、稳定、通用。

---

## 10. iptables 遇到的问题

iptables 的问题主要集中在：

```text
性能
规模
可维护性
调试复杂度
更新原子性
conntrack 压力
规则冲突
后端兼容性
```

### 10.1 规则线性匹配，规模大后性能下降

iptables 规则是按顺序线性匹配的。

当一个节点上有大量 Service、Endpoint、NetworkPolicy 时，会产生大量规则。

例如：

```text
1000 个 Service
每个 Service 10 个 Endpoint
```

可能生成大量链和规则：

```text
KUBE-SERVICES
KUBE-SVC-xxx
KUBE-SEP-xxx
KUBE-MARK-MASQ
KUBE-NODEPORTS
...
```

包进入时可能需要经过多层规则判断，导致：

```text
CPU 开销上升
延迟增加
规则同步变慢
```

### 10.2 规则数量爆炸，可读性差

执行：

```bash
iptables-save
```

可能看到几千甚至几万行规则。

不同系统都会写规则：

```text
Docker
Kubernetes kube-proxy
CNI plugin
NetworkPolicy plugin
firewalld
systemd
用户手工规则
云厂商 agent
```

这些规则全部堆在同一个内核规则系统里，很容易产生冲突。

### 10.3 规则更新成本高

很多组件需要：

```text
读取当前规则
生成目标规则
比较差异
执行 iptables-restore
```

当规则很多时，会出现：

```text
全量刷新慢
锁竞争严重
规则短暂不一致
```

iptables 有全局锁，常见锁文件：

```text
/run/xtables.lock
```

多个组件同时操作 iptables 时，可能出现：

```text
等待锁
更新失败
规则覆盖
短暂流量异常
```

### 10.4 conntrack 压力大

iptables NAT 严重依赖 conntrack。

连接多时，conntrack 表可能成为瓶颈。

典型问题：

```text
nf_conntrack: table full, dropping packet
```

会导致：

```text
新连接失败
DNS 查询失败
Service 访问异常
间歇性超时
```

### 10.5 调试困难

包可能经过：

```text
PREROUTING
路由判断
FORWARD
POSTROUTING
```

再叠加：

```text
DNAT
SNAT
MASQUERADE
MARK
conntrack
policy routing
bridge netfilter
```

在不同接口抓包，看到的地址可能不同：

```text
eth0 上看到 NodePort
cni0 上看到 PodIP
Pod 内看到源地址可能是 client，也可能是 nodeIP
```

如果不了解 NAT 时机，就很容易排查困难。

### 10.6 legacy 与 nft 后端混乱

现在很多 Linux 发行版中，`iptables` 命令可能有两个后端：

```text
iptables-legacy
iptables-nft
```

查看：

```bash
iptables --version
```

可能看到：

```text
iptables v1.8.x (legacy)
```

或者：

```text
iptables v1.8.x (nf_tables)
```

这会带来兼容性问题：

```text
有些组件写 legacy
有些组件写 nft
规则看起来不一致
工具输出不一致
行为存在差异
```

---

## 11. 为什么现代系统减少对 iptables 的依赖

更准确地说，不是完全不用 iptables，而是：

> 不再把大量核心数据路径逻辑都建立在 iptables 规则堆叠上。

原因是：

```text
规模大后规则多
线性匹配性能差
规则同步慢
调试困难
conntrack 压力大
多组件共享规则空间容易冲突
新内核能力出现了更好的选择
```

现代 CNI 倾向于：

```text
路由直接转发，减少 NAT
用 BGP / VXLAN / Geneve 管理跨节点
用 eBPF 实现 Service 和 Policy
用 IPVS 或 eBPF 替代 kube-proxy iptables 模式
用 nftables 替代传统 iptables 规则系统
```

---

## 12. IPVS、nftables、eBPF 的替代方向

### 12.1 IPVS

IPVS 是 Linux 内核里的 L4 负载均衡能力。

iptables 模式：

```text
Service VIP
  ↓
匹配规则
  ↓
随机跳转
  ↓
DNAT 到 Endpoint
```

IPVS 模式：

```text
Virtual Server:
  10.96.0.10:80

Real Servers:
  10.244.0.2:8080
  10.244.1.3:8080
```

查看 IPVS：

```bash
ipvsadm -Ln
```

IPVS 优点：

```text
查询更高效
更适合大量 Service
内置多种负载均衡算法
规则结构更清晰
```

但 IPVS 并不是完全摆脱 iptables，很多场景仍然需要：

```text
MASQUERADE
NodePort 辅助规则
包标记
SNAT
```

所以 IPVS 模式通常是：

```text
Service 负载均衡用 IPVS
部分 NAT / MASQ 仍用 iptables
```

### 12.2 nftables

nftables 是 Linux 新一代包过滤框架，用来替代：

```text
iptables
ip6tables
arptables
ebtables
```

nftables 的目标是统一成：

```text
nft
```

优势：

```text
统一 IPv4 / IPv6 / ARP / bridge 规则
规则模型更现代
支持 set/map
更新更原子
性能更好
表达能力更强
```

例如 nftables 可以用 set 高效表示大量地址：

```text
set backend_ips {
  type ipv4_addr
  elements = { 10.244.0.2, 10.244.1.3 }
}
```

不需要生成大量重复规则。

### 12.3 eBPF

eBPF 的思路是：

> 在内核网络路径上的特定 Hook 点运行小程序，直接进行包处理、转发、负载均衡和策略判断。

例如 Cilium 可以用 eBPF 实现：

```text
Pod 网络转发
Service 负载均衡
NetworkPolicy
kube-proxy replacement
连接跟踪
可观测性
```

iptables 与 eBPF 的对比：

```text
iptables:
  规则链线性匹配

eBPF:
  程序 + map
  可以 O(1) 查 Service / Backend
  可以挂到 TC/XDP/cgroup/socket 等位置
```

粗略理解：

```text
iptables 像一长串 if-else 规则

eBPF 像在内核里运行一段可验证的小程序，
并且可以用 map 做高效查询
```

优点：

```text
性能更好
可观测性更强
可编程能力更强
减少 iptables 规则数量
可以替代 kube-proxy
更适合大规模集群
```

成本：

```text
内核版本要求
调试门槛更高
实现复杂
不同发行版兼容性
需要理解 BPF map、hook、verifier
```

### 12.4 对比总结

| 能力       | iptables     | IPVS              | nftables | eBPF     |
| ---------- | ------------ | ----------------- | -------- | -------- |
| 包过滤     | 强           | 弱                | 强       | 强       |
| NAT        | 强           | 部分依赖 iptables | 强       | 可实现   |
| Service LB | 可实现但笨重 | 强                | 可实现   | 强       |
| 规则规模   | 一般         | 好                | 较好     | 好       |
| 可编程性   | 低           | 低                | 中       | 高       |
| 可观测性   | 一般         | 一般              | 一般     | 强       |
| 学习门槛   | 中           | 中                | 中       | 高       |
| 生态成熟度 | 很高         | 高                | 中高     | 高但复杂 |

---

## 13. 学习 iptables 的推荐路径

### 第一层：包路径

必须先理解：

```text
PREROUTING
INPUT
FORWARD
OUTPUT
POSTROUTING
```

重点问题：

```text
包是进本机，还是被本机转发？
包是外部进来，还是本机进程发出？
NAT 发生在路由前还是路由后？
```

### 第二层：filter 和 nat

重点掌握：

```text
filter INPUT
filter FORWARD
filter OUTPUT

nat PREROUTING
nat OUTPUT
nat POSTROUTING
```

对应关系：

```text
PREROUTING  常用于 DNAT
POSTROUTING 常用于 SNAT / MASQUERADE
FORWARD     常用于控制转发是否允许
INPUT       常用于保护本机服务
OUTPUT      常用于本机进程发包处理
```

### 第三层：DNAT / SNAT / MASQUERADE

这三个必须非常熟。

```text
DNAT:
  改目标地址
  常用于端口转发、Service、NodePort

SNAT:
  改源地址
  常用于固定出口地址

MASQUERADE:
  动态 SNAT
  常用于宿主机出口地址可能变化的场景
```

简单记忆：

```text
进来找服务：DNAT
出去隐藏自己：SNAT / MASQUERADE
```

### 第四层：conntrack

必须理解：

```text
NAT 是有状态的
返回包需要根据 conntrack 还原
conntrack 表满会导致丢包
```

常用命令：

```bash
conntrack -L
conntrack -S
sysctl net.netfilter.nf_conntrack_count
sysctl net.netfilter.nf_conntrack_max
```

### 第五层：Kubernetes / CNI 规则

重点观察：

```bash
iptables-save | grep CNI
iptables-save | grep KUBE
iptables -t nat -L -n -v
iptables -t filter -L -n -v
```

重点链：

```text
CNI-HOSTPORT-DNAT
CNI-HOSTPORT-MASQ
KUBE-SERVICES
KUBE-NODEPORTS
KUBE-POSTROUTING
KUBE-MARK-MASQ
KUBE-SVC-*
KUBE-SEP-*
```

---

## 14. 总结

iptables 是 Linux 早期容器网络非常核心的基础设施。

它在 CNI / Kubernetes 里的价值主要是：

```text
1. Pod 出公网 SNAT/MASQUERADE
2. HostPort / NodePort DNAT
3. Service VIP 到 Endpoint 的转换
4. FORWARD 放行和流量过滤
5. NetworkPolicy 实现
6. 包标记和连接跟踪
```

早期需要它，是因为它：

```text
成熟
通用
内核原生
功能完整
易于集成
```

后来逐渐减少对它的依赖，是因为它在大规模场景下有明显问题：

```text
规则线性匹配
规则数量爆炸
更新慢
调试困难
conntrack 压力大
多组件规则冲突
legacy/nft 后端兼容问题
```

现代替代方向是：

```text
IPVS:
  更适合 L4 Service 负载均衡

nftables:
  更现代的规则系统

eBPF:
  更高性能、更可编程、更适合现代 CNI 数据路径
```

最后一句话概括：

> 早期 CNI 使用 iptables，是因为 Linux 容器网络需要 NAT、端口转发、Service 转发和访问控制，而 iptables 正好是当时最成熟、最通用的内核级工具；后来逐渐不用或少用 iptables，是因为现代集群规模和性能要求提高后，iptables 的线性规则、conntrack 压力和调试复杂度开始成为瓶颈。

---

## 附录：常用命令

### 查看规则

```bash
iptables-save
iptables -t nat -L -n -v
iptables -t filter -L -n -v
```

### 查看 CNI / Kubernetes 相关规则

```bash
iptables-save | grep CNI
iptables-save | grep KUBE
```

### 查看 NodePort 规则

```bash
iptables -t nat -L KUBE-NODEPORTS -n -v
```

### 查看 conntrack

```bash
conntrack -L
conntrack -S
cat /proc/net/nf_conntrack
```

### 查看 conntrack 配置

```bash
sysctl net.netfilter.nf_conntrack_count
sysctl net.netfilter.nf_conntrack_max
sysctl net.netfilter.nf_conntrack_tcp_timeout_established
```

### 查看 iptables 后端

```bash
iptables --version
```

可能输出：

```text
iptables v1.8.x (legacy)
```

或者：

```text
iptables v1.8.x (nf_tables)
```

## 下一步

继续读 [Linux Bridge 与 CNI：MAC 学习、FDB 和 ARP 广播](../linux-bridge-cni/)，把视角移到 bridge，观察以太网帧如何到达目标端口。
