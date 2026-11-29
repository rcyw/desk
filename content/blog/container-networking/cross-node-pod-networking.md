---
title: '跨节点 Pod 网络：直接路由、VXLAN 与 Calico BGP'
description: 沿两个节点追踪 Pod 流量，对照静态直接路由、VXLAN 封装与 Calico 的 BGP 路由发布。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - networking
sources:
  - label: 'iproute2 · ip-route(8)'
    url: https://man7.org/linux/man-pages/man8/ip-route.8.html
  - label: 'RFC 7348 · Virtual eXtensible Local Area Network'
    url: https://www.rfc-editor.org/rfc/rfc7348.html
  - label: 'Linux Kernel · VXLAN'
    url: https://docs.kernel.org/networking/vxlan.html
  - label: 'RFC 4271 · Border Gateway Protocol 4'
    url: https://www.rfc-editor.org/rfc/rfc4271.html
  - label: 'Calico · Configure BGP peering'
    url: https://docs.tigera.io/calico/latest/networking/configuring/bgp
  - label: 'Calico · Overlay networking'
    url: https://docs.tigera.io/calico/latest/networking/configuring/vxlan-ipip
---

> 从 Pod A 访问另一节点上的 Pod B 出发，对照静态路由、VXLAN 封装与 Calico BGP 路由发布。节点内二层转发的细节见 [Linux Bridge 与 CNI：MAC 学习、FDB 和 ARP 广播](../linux-bridge-cni/)。

---

## 1. 当前前置基础

在进入跨节点 Pod 网络之前，需要先具备以下基础理解：

1. **veth**：连接 Pod network namespace 和 host network namespace 的虚拟网线。
2. **bridge**：Linux 内核里的二层交换机，例如 `cni0`、`docker0`。
3. **route**：三层选路，决定目标 IP 应该从哪个接口、哪个下一跳出去。
4. **iptables**：负责 NAT、DNAT、SNAT、MASQUERADE、过滤、Service 转换等。
5. **ARP**：把下一跳 IP 解析成下一跳 MAC。
6. **路由决定 ARP 问谁，ARP 决定以太网帧发给谁。**

容器内常见两条路由：

```bash
10.244.0.0/24 dev eth0 scope link
default via 10.244.0.1 dev eth0
```

含义是：

```text
10.244.0.0/24 dev eth0 scope link:
  目标在本地二层链路，直接 ARP 目标 IP。

default via 10.244.0.1 dev eth0:
  目标不在本地链路，先 ARP 网关 10.244.0.1。
```

---

## 2. 跨节点 Pod 网络的核心问题

假设有如下拓扑：

```text
Pod A:
  IP: 10.244.1.2/24
  在 Node1 上

Pod B:
  IP: 10.244.2.2/24
  在 Node2 上

Node1 Underlay IP:
  192.168.100.1

Node2 Underlay IP:
  192.168.100.2
```

路径图：

```text
Pod A                  Node1                      Node2                  Pod B
10.244.1.2         192.168.100.1              192.168.100.2           10.244.2.2
   |                    |                           |                      |
 eth0 --- veth --- cni0/host stack ---- underlay ---- host stack/cni0 --- veth --- eth0
```

跨节点 Pod 网络要解决的核心问题是：

```text
Node1 收到目标为 10.244.2.2 的包后，
它到底怎么知道这个包应该发给 Node2？
```

不同 CNI 的本质区别，很大程度上就在于：

```text
谁负责告诉 Node1：10.244.2.0/24 在 Node2 后面？
谁负责把正确的路由表、FDB、邻居表、隧道表写进 Linux 内核？
```

---

## 3. 模型一：最简单的纯三层路由模型

### 3.1 核心思想

纯三层模型没有 VXLAN，没有 overlay，没有封装。

Node1 的路由表里直接有：

```bash
10.244.2.0/24 via 192.168.100.2 dev eth0
```

Node2 的路由表里直接有：

```bash
10.244.1.0/24 via 192.168.100.1 dev eth0
```

意思是：

```text
去 Node2 上的 Pod 网段，下一跳就是 Node2 的 underlay IP。
```

### 3.2 数据路径

```text
Pod A
10.244.1.2
  |
  | 1. Pod A 发现 10.244.2.2 不在本地 10.244.1.0/24
  | 2. 所以走 default via 10.244.1.1
  v
Node1 cni0
10.244.1.1
  |
  | 3. Node1 查路由：10.244.2.0/24 via 192.168.100.2
  | 4. Node1 ARP 192.168.100.2
  v
Underlay Network
192.168.100.1 ---> 192.168.100.2
  |
  | 5. Node2 收到原始 Pod IP 包
  |    src=10.244.1.2 dst=10.244.2.2
  v
Node2 cni0
10.244.2.1
  |
  | 6. Node2 ARP 10.244.2.2
  v
Pod B
10.244.2.2
```

### 3.3 Pod A 内发生什么？

Pod A 查路由：

```text
目标 10.244.2.2 不属于本地 10.244.1.0/24，
所以走 default via 10.244.1.1。
```

因此 Pod A 不会 ARP `10.244.2.2`，而是 ARP 本机网关：

```text
Who has 10.244.1.1?
```

Pod A 发出的以太网帧是：

```text
Ethernet:
  src MAC = Pod A eth0 MAC
  dst MAC = Node1 cni0 MAC

IP:
  src IP = 10.244.1.2
  dst IP = 10.244.2.2
```

注意：

```text
二层目的 MAC 是网关 MAC，
三层目的 IP 仍然是 Pod B 的 IP。
```

### 3.4 Node1 上发生什么？

Node1 的 cni0 收到包后，因为目的 MAC 是 cni0 的 MAC，所以包进入 Node1 的三层协议栈。

Node1 查路由：

```bash
10.244.2.0/24 via 192.168.100.2 dev eth0
```

于是 Node1 在 underlay 网络上 ARP：

```text
Who has 192.168.100.2?
```

拿到 Node2 underlay 网卡 MAC 后，Node1 发出：

```text
Ethernet:
  src MAC = Node1 underlay MAC
  dst MAC = Node2 underlay MAC

IP:
  src IP = 10.244.1.2
  dst IP = 10.244.2.2
```

重点：

```text
IP 头没有变。
没有封装。
没有 NAT。
```

### 3.5 Node2 上发生什么？

Node2 收到这个 IP 包，发现：

```text
dst IP = 10.244.2.2
```

这是自己本机负责的 Pod 网段，于是查路由：

```bash
10.244.2.0/24 dev cni0
```

然后 Node2 在 cni0 上 ARP：

```text
Who has 10.244.2.2?
```

Pod B 回复自己的 MAC，Node2 最后把包发给 Pod B。

### 3.6 纯三层模型里的 bridge

bridge 只负责本节点本地 Pod 的二层交换。

Node1 上：

```text
Pod A eth0 <--- veth ---> bridge port <--- cni0
```

Node2 上：

```text
Node2 cni0 <--- bridge port <--- veth ---> Pod B eth0
```

跨节点部分是：

```text
Node1 underlay eth0 ---> Node2 underlay eth0
```

这是三层路由转发，不是 bridge 跨节点转发。

### 3.7 纯三层模型里的 iptables

Pod IP 直连时，一般不需要：

```text
DNAT
SNAT
MASQUERADE
Service VIP 转换
```

但包仍可能经过：

```text
FORWARD chain
mangle table
filter table
conntrack
```

如果没有 NetworkPolicy、没有防火墙、没有 Service VIP，iptables 基本只是“路过”。

---

## 4. 模型二：VXLAN Overlay 模型

### 4.1 为什么需要 VXLAN？

纯三层模型要求底层网络知道：

```text
10.244.1.0/24 在 Node1 后面
10.244.2.0/24 在 Node2 后面
```

但很多真实环境中，底层网络只认识 Node IP：

```text
Node1 = 192.168.100.1
Node2 = 192.168.100.2
```

底层网络不知道 PodCIDR。

所以如果 Node1 直接把这个包发出去：

```text
src = 10.244.1.2
dst = 10.244.2.2
```

中间网络可能不知道怎么转发，也可能不允许这种源地址。

VXLAN 的解决思路是：

```text
既然底层网络只认识 Node IP，
那就把 Pod 包封装进 Node IP 包里面。
```

---

## 5. 什么是 VXLAN？

VXLAN 全称：

```text
Virtual eXtensible LAN
```

一句话理解：

```text
VXLAN 是一种把二层以太网帧封装进三层 UDP/IP 包里的隧道技术。
```

更贴近 CNI 的理解：

```text
VXLAN = 用 Node IP 网络承载 Pod 网络。
```

或者：

```text
VXLAN = 外层走 Node IP，内层保留 Pod IP。
```

它的本质是：

```text
一种基于已有 underlay IP 可达性的 overlay 隧道技术。
```

---

## 6. Underlay 和 Overlay

### 6.1 Underlay

Underlay 是底层真实网络。

例如：

```text
Node1 IP = 192.168.100.1
Node2 IP = 192.168.100.2
```

包括：

```text
物理交换机
物理路由器
云厂商 VPC
宿主机网卡 eth0
```

这些都属于 underlay。

### 6.2 Overlay

Overlay 是建立在 underlay 之上的虚拟网络。

例如：

```text
Pod A = 10.244.1.2
Pod B = 10.244.2.2
```

Pod 网络可以理解为 overlay。

图示：

```text
Overlay:
  Pod A 10.244.1.2  ----------------->  Pod B 10.244.2.2

                 VXLAN tunnel

Underlay:
  Node1 192.168.100.1 -------------->  Node2 192.168.100.2
```

VXLAN 的作用是：

```text
在 underlay 之上构造一个 overlay 网络。
```

---

## 7. VXLAN 包长什么样？

普通 Pod 包原本是：

```text
Inner Ethernet
  Inner IP
    src = 10.244.1.2
    dst = 10.244.2.2
```

经过 VXLAN 封装后变成：

```text
Outer Ethernet
  Outer IP
    src = 192.168.100.1
    dst = 192.168.100.2
  UDP
    dst port = 4789
  VXLAN Header
    VNI = 100
  Inner Ethernet
    Inner IP
      src = 10.244.1.2
      dst = 10.244.2.2
```

关键点：

```text
外层：Node1 IP -> Node2 IP
内层：Pod A IP -> Pod B IP
```

underlay 网络只处理外层：

```text
192.168.100.1 -> 192.168.100.2
```

它不需要理解内层：

```text
10.244.1.2 -> 10.244.2.2
```

---

## 8. VXLAN 的两个关键概念

### 8.1 VTEP

VTEP 全称：

```text
VXLAN Tunnel Endpoint
```

含义是：

```text
VXLAN 隧道端点。
```

在 Linux 里，通常就是一个 vxlan 类型的虚拟网卡，例如：

```bash
ip link show type vxlan
```

可能看到：

```text
flannel.1
vxlan.calico
vxlan0
```

这些设备负责：

```text
发送端：封装 VXLAN 包
接收端：解封装 VXLAN 包
```

### 8.2 VNI

VNI 全称：

```text
VXLAN Network Identifier
```

可以理解成：

```text
VXLAN 网络 ID。
```

类似 VLAN 里的 VLAN ID。

例如：

```text
VNI 100：业务网络 A
VNI 200：业务网络 B
VNI 300：业务网络 C
```

同一套物理 underlay 网络上可以承载多个 VXLAN 虚拟网络，它们通过 VNI 隔离。

---

## 9. VXLAN 数据路径

假设：

```text
Pod A = 10.244.1.2
Pod B = 10.244.2.2
Node1 = 192.168.100.1
Node2 = 192.168.100.2
```

路径如下：

```text
Pod A
10.244.1.2
  |
  | 原始 Pod 包：
  | src=10.244.1.2 dst=10.244.2.2
  v
Node1
192.168.100.1
  |
  | VXLAN 封装：
  |
  | 外层：
  |   src=192.168.100.1
  |   dst=192.168.100.2
  |
  | 内层：
  |   src=10.244.1.2
  |   dst=10.244.2.2
  v
Underlay Network
只认识 Node IP
  |
  v
Node2
192.168.100.2
  |
  | VXLAN 解封装
  | 取出里面的 Pod 包
  v
Pod B
10.244.2.2
```

---

## 10. VXLAN 中的 ARP 怎么理解？

这是最容易混淆的地方。

### 10.1 Pod A 层面

Pod A 想访问：

```text
10.244.2.2
```

Pod A 查路由，发现目标不在本地 `10.244.1.0/24`，所以走默认网关：

```bash
default via 10.244.1.1 dev eth0
```

所以 Pod A 不会 ARP `10.244.2.2`。

它会 ARP：

```text
Who has 10.244.1.1?
```

也就是问本机网关。

### 10.2 Node1 VXLAN 层面

包到 Node1 之后，Node1 查路由，可能看到：

```bash
10.244.2.0/24 via 10.255.0.2 dev vxlan0
```

Node1 知道：

```text
发往 10.244.2.0/24 的流量要走 vxlan0，
并封装到 Node2 的 underlay IP：192.168.100.2。
```

### 10.3 Underlay 层面

Node1 最终需要把外层包发给 Node2：

```text
Outer IP:
  src = 192.168.100.1
  dst = 192.168.100.2
```

如果 Node1 和 Node2 在同一个二层 underlay 中，则 Node1 需要 ARP：

```text
Who has 192.168.100.2?
```

如果中间隔着路由器，则 Node1 ARP 的可能是 underlay 默认网关，而不是 Node2。

总结：

```text
Pod A 层面：ARP 本机网关 10.244.1.1
Node1 underlay 层面：ARP Node2 underlay IP 或 underlay 网关
```

Pod A 通常不会直接 ARP 远端 Pod B。

---

## 11. VXLAN 和 bridge 的关系

你已经理解：

```text
Linux bridge 是二层交换机。
```

单节点内：

```text
Pod A eth0 --- veth --- cni0 bridge
```

bridge 可以在本节点内转发二层帧。

但是普通 bridge 不能直接跨 Node。

因为 Node1 上的 cni0 和 Node2 上的 cni0 不是天然同一个二层网络。

VXLAN 可以理解为：

```text
用三层 IP 网络模拟一个跨节点的二层网络。
```

粗略理解：

```text
bridge 负责本机二层转发。
VXLAN 负责跨节点二层延伸。
```

在 Kubernetes CNI 中，可能有多种组合：

```text
bridge + vxlan
route + vxlan
veth + vxlan
eBPF + vxlan
```

具体取决于 CNI 实现。

---

## 12. VXLAN 和 iptables 的关系

VXLAN 本身不是 iptables。

VXLAN 负责：

```text
跨节点封装 / 解封装
```

iptables 负责：

```text
NAT
DNAT
SNAT
MASQUERADE
Service VIP 转换
NetworkPolicy
filter
```

如果只是：

```text
Pod A 直接访问 Pod B 的 Pod IP
```

通常不需要 iptables 做 NAT。

但是如果访问的是：

```text
ClusterIP Service
NodePort
HostPort
外部网络
```

那么 iptables 或 eBPF dataplane 可能会参与。

---

## 13. VXLAN 会不会改变 Pod IP？

一般不会。

VXLAN 不是 NAT。

它不会把：

```text
10.244.1.2 -> 10.244.2.2
```

改成别的 IP。

它只是在外面再套一层：

```text
192.168.100.1 -> 192.168.100.2
```

封装后是：

```text
外层：
  192.168.100.1 -> 192.168.100.2

内层：
  10.244.1.2 -> 10.244.2.2
```

解封装后，Pod B 看到的源 IP 仍然是：

```text
10.244.1.2
```

这点和 SNAT/MASQUERADE 完全不同。

---

## 14. 对 VXLAN 的准确理解

可以这样理解：

```text
VXLAN 是 Linux/网络设备提供的一种隧道封装能力。
它不创造新的物理网络，而是复用原本已经可达的 underlay IP 网络。
发送端把“内层以太网帧/Pod 包”封装进“外层 UDP/IP 包”。
接收端根据 UDP 4789 + VXLAN Header 识别这是 VXLAN 包，
然后解封装，还原出内层包，再交给本机网络栈继续处理。
```

也可以压缩成：

```text
VXLAN = 用 Node IP 网络承载 Pod 网络。
```

或者：

```text
VXLAN = 外层走 Node IP，内层保留 Pod IP。
```

---

## 15. 用户理解的修正版

原始理解：

```text
VXLAN 就是 Linux 提供的一个隧道手段，基于原先的 IP 路由协议做封装，
然后不同的节点上对某个网段都开启 VXLAN，这样 VXLAN 可能识别到自己包装的数据，
就可以正常的解包，然后给底层的 L2、L3 处理。
其实可以理解为一种软件处理手段。
利用的还是 underlay 原本就可以通信的方式。
```

这个理解大方向正确。更精确地说：

```text
VXLAN 是一种基于已有 underlay IP 可达性的 overlay 隧道技术。
不同节点上创建同一个 VNI 的 VXLAN 设备。
发送端把内层二层帧封装进外层 UDP/IP 包。
underlay 只负责转发外层 Node IP 包。
接收端根据 UDP 4789 和 VNI 找到对应 VXLAN 设备，完成解封装。
解封装后的内层包再交给本机 Linux 网络栈继续处理。
```

需要修正的一点是：

```text
封装后的外层包交给 underlay L2/L3 处理。
解封装后的内层包交给本机 overlay 网络栈处理。
```

不是简单地“解包后交给底层 L2/L3”，而是分层处理：

```text
外层 underlay：
  Node1 IP -> Node2 IP
  由真实网络 L2/L3 处理。

内层 overlay：
  Pod A IP -> Pod B IP
  由目标 Node 本机的路由、bridge、veth、iptables 继续处理。
```

---

## 16. 模型三：Calico BGP 模型

### 16.1 Calico BGP 的本质

Calico BGP 模型可以理解成：

```text
纯三层路由模型 + 自动路由发布。
```

纯三层实验中，我们手工写：

```bash
ip route add 10.244.2.0/24 via 192.168.100.2
```

Calico BGP 做的是自动化：

```text
Node1 自动学习：
  10.244.2.0/24 via 192.168.100.2

Node2 自动学习：
  10.244.1.0/24 via 192.168.100.1
```

区别是：

```text
静态路由模型：人手工加 route。
Calico BGP：BGP 自动分发 route。
```

### 16.2 Calico BGP 的数据路径

```text
Pod A
10.244.1.2
  |
  | default via 本机网关 / cali veth
  v
Node1
  |
  | 路由表来自 BGP：
  | 10.244.2.0/24 via 192.168.100.2
  v
Underlay Network
  |
  | 原始 Pod IP 包，无封装
  v
Node2
  |
  | 本机路由到 Pod B
  v
Pod B
10.244.2.2
```

Calico BGP 和纯三层模型的数据路径很像。

真正不同的是控制面：

```text
纯三层静态路由：
  人手工配置 route。

Calico BGP：
  calico/node、Felix、BIRD 或 GoBGP 等组件自动维护路由。
```

### 16.3 Calico BGP 里的 ARP

如果 Node1 和 Node2 在同一个二层 underlay：

```text
Node1 ARP Node2 underlay IP：192.168.100.2
```

如果 Node1 和 Node2 中间隔着三层路由器：

```text
Node1 ARP underlay 默认网关 / ToR 路由器
```

重点：

```text
Node1 不会 ARP 远端 Pod IP 10.244.2.2。
```

### 16.4 Calico 和 bridge CNI 的区别

传统 bridge CNI 常见结构：

```text
Pod eth0 --- veth --- cni0 bridge --- host stack
```

典型 Calico Linux dataplane 更常见结构：

```text
Pod eth0 --- veth --- caliXXXX --- host routing table
```

它通常没有 cni0 bridge。

Node 上可能看到类似路由：

```bash
10.244.1.2 dev caliabc123 scope link
10.244.2.0/24 via 192.168.100.2 dev eth0 proto bird
```

也就是说：

```text
本机 Pod：通过 cali veth 直连路由。
远端 Pod：通过 BGP 学到下一跳 Node IP。
```

Calico 是更纯粹的三层模型。

---

## 17. 三种模型对比

| 模型 | 跨节点靠什么 | 是否封装 | Underlay 是否需要知道 PodCIDR | ARP 问谁 | bridge 作用 | iptables 作用 |
| --- | --- | --: | --: | --- | --- | --- |
| 纯三层静态路由 | 手工 route | 否 | 是 | 下一跳 Node IP | 本机 Pod 二层接入 | 通常不 NAT |
| VXLAN overlay | VXLAN tunnel | 是 | 否 | Pod 先问本机网关，Node 再解析 VTEP/underlay | 本机 Pod 接入，跨节点靠 vxlan0 | 通常不 NAT，但可能看到内外层包 |
| Calico BGP | BGP 发布 Pod 路由 | 否 | 是，或 ToR 知道 | 下一跳 Node IP / ToR | 通常无 cni0，走 cali veth + route | 主要做 NetworkPolicy，不负责基本转发 |

---

## 18. 可执行实验一：纯三层跨节点 Pod 网络

第 18 节和第 19 节在同一台 Linux 测试虚拟机中顺序执行。示例使用固定的 namespace 名称和网段，适合从空白测试环境开始。

### 18.1 清理环境

```bash
sudo ip netns del node1 2>/dev/null || true
sudo ip netns del node2 2>/dev/null || true
sudo ip netns del podA  2>/dev/null || true
sudo ip netns del podB  2>/dev/null || true
```

### 18.2 创建 namespace

```bash
sudo ip netns add node1
sudo ip netns add node2
sudo ip netns add podA
sudo ip netns add podB
```

### 18.3 创建 Node1 和 Node2 的 underlay 网络

```bash
sudo ip link add n1-under type veth peer name n2-under

sudo ip link set n1-under netns node1
sudo ip link set n2-under netns node2

sudo ip -n node1 addr add 192.168.100.1/24 dev n1-under
sudo ip -n node2 addr add 192.168.100.2/24 dev n2-under

sudo ip -n node1 link set n1-under up
sudo ip -n node2 link set n2-under up
```

### 18.4 在 Node1 上创建 cni0 和 Pod A

```bash
sudo ip -n node1 link add cni0 type bridge
sudo ip -n node1 addr add 10.244.1.1/24 dev cni0
sudo ip -n node1 link set cni0 up

sudo ip link add podA-eth type veth peer name n1-podA

sudo ip link set podA-eth netns podA
sudo ip link set n1-podA netns node1

sudo ip -n node1 link set n1-podA master cni0
sudo ip -n node1 link set n1-podA up

sudo ip -n podA link set lo up
sudo ip -n podA link set podA-eth name eth0
sudo ip -n podA addr add 10.244.1.2/24 dev eth0
sudo ip -n podA link set eth0 up
sudo ip -n podA route add default via 10.244.1.1
```

### 18.5 在 Node2 上创建 cni0 和 Pod B

```bash
sudo ip -n node2 link add cni0 type bridge
sudo ip -n node2 addr add 10.244.2.1/24 dev cni0
sudo ip -n node2 link set cni0 up

sudo ip link add podB-eth type veth peer name n2-podB

sudo ip link set podB-eth netns podB
sudo ip link set n2-podB netns node2

sudo ip -n node2 link set n2-podB master cni0
sudo ip -n node2 link set n2-podB up

sudo ip -n podB link set lo up
sudo ip -n podB link set podB-eth name eth0
sudo ip -n podB addr add 10.244.2.2/24 dev eth0
sudo ip -n podB link set eth0 up
sudo ip -n podB route add default via 10.244.2.1
```

### 18.6 开启 Node 转发

```bash
sudo ip netns exec node1 sysctl -w net.ipv4.ip_forward=1
sudo ip netns exec node2 sysctl -w net.ipv4.ip_forward=1

sudo ip netns exec node1 sysctl -w net.ipv4.conf.all.rp_filter=0
sudo ip netns exec node2 sysctl -w net.ipv4.conf.all.rp_filter=0
```

### 18.7 添加跨节点 PodCIDR 路由

Node1：

```bash
sudo ip -n node1 route add 10.244.2.0/24 via 192.168.100.2 dev n1-under
```

Node2：

```bash
sudo ip -n node2 route add 10.244.1.0/24 via 192.168.100.1 dev n2-under
```

### 18.8 测试

```bash
sudo ip netns exec podA ping -c 3 10.244.2.2
```

查看 Pod A 的路由判断：

```bash
sudo ip -n podA route get 10.244.2.2
```

预期类似：

```text
10.244.2.2 via 10.244.1.1 dev eth0
```

查看 Node1 的路由判断：

```bash
sudo ip -n node1 route get 10.244.2.2
```

预期类似：

```text
10.244.2.2 via 192.168.100.2 dev n1-under
```

抓包：

```bash
sudo ip netns exec node1 tcpdump -eni n1-under icmp or arp
```

你会看到：

```text
ARP who-has 192.168.100.2
ICMP 10.244.1.2 > 10.244.2.2
```

重点：

```text
underlay 上直接跑 Pod IP 包。
没有 VXLAN。
没有 UDP 4789。
没有外层 IP 头。
```

---

## 19. 可执行实验二：VXLAN Overlay 跨节点 Pod 网络

这个实验可以建立在上一个 namespace 基础上。

先删除纯三层路由：

```bash
sudo ip -n node1 route del 10.244.2.0/24 2>/dev/null || true
sudo ip -n node2 route del 10.244.1.0/24 2>/dev/null || true
```

### 19.1 在 Node1 和 Node2 上创建 VXLAN 设备

Node1：

```bash
sudo ip -n node1 link add vxlan0 type vxlan \
  id 100 \
  local 192.168.100.1 \
  remote 192.168.100.2 \
  dev n1-under \
  dstport 4789

sudo ip -n node1 addr add 10.255.0.1/24 dev vxlan0
sudo ip -n node1 link set vxlan0 up
```

Node2：

```bash
sudo ip -n node2 link add vxlan0 type vxlan \
  id 100 \
  local 192.168.100.2 \
  remote 192.168.100.1 \
  dev n2-under \
  dstport 4789

sudo ip -n node2 addr add 10.255.0.2/24 dev vxlan0
sudo ip -n node2 link set vxlan0 up
```

### 19.2 添加通过 VXLAN 到远端 PodCIDR 的路由

Node1：

```bash
sudo ip -n node1 route add 10.244.2.0/24 via 10.255.0.2 dev vxlan0
```

Node2：

```bash
sudo ip -n node2 route add 10.244.1.0/24 via 10.255.0.1 dev vxlan0
```

### 19.3 测试

```bash
sudo ip netns exec podA ping -c 3 10.244.2.2
```

查看 Node1 路由：

```bash
sudo ip -n node1 route get 10.244.2.2
```

预期类似：

```text
10.244.2.2 via 10.255.0.2 dev vxlan0
```

### 19.4 抓包观察 VXLAN 封装

在 Node1 underlay 上抓：

```bash
sudo ip netns exec node1 tcpdump -eni n1-under udp port 4789
```

你会看到外层 VXLAN 流量：

```text
192.168.100.1 > 192.168.100.2 UDP 4789
```

在 Node1 vxlan0 上抓：

```bash
sudo ip netns exec node1 tcpdump -eni vxlan0 icmp or arp
```

你会看到内层流量：

```text
10.244.1.2 > 10.244.2.2 ICMP echo request
```

在 Node2 cni0 上抓：

```bash
sudo ip netns exec node2 tcpdump -eni cni0 icmp or arp
```

你会看到解封装之后，包被转发给 Pod B：

```text
10.244.1.2 > 10.244.2.2 ICMP echo request
```

---

## 20. 真实 Kubernetes 节点上的观察命令

### 20.1 看路由

```bash
ip route
```

如果看到：

```text
10.x.x.x/24 via <remote-node-ip>
```

可能是纯三层 / BGP 路由模型。

如果看到：

```text
10.x.x.x/24 dev flannel.1
```

可能是 VXLAN 模型。

### 20.2 看 VXLAN 设备

```bash
ip link show type vxlan
```

可能看到：

```text
flannel.1
vxlan.calico
vxlan0
```

### 20.3 看 VXLAN FDB

```bash
bridge fdb show
```

### 20.4 看 Calico 接口

```bash
ip link | grep cali
```

### 20.5 看 iptables

```bash
iptables-save | grep -E 'KUBE-|CALI-|CNI-|FLANNEL'
```

### 20.6 看 conntrack

```bash
conntrack -L | grep 10.244
```

### 20.7 抓 underlay

```bash
tcpdump -eni eth0 host <remote-node-ip>
```

如果看到：

```text
UDP 4789
```

大概率是 VXLAN。

如果看到：

```text
10.244.1.2 > 10.244.2.2
```

直接出现在 underlay 上，大概率是纯三层 / BGP 路由模型。

---

## 21. 最重要的心智模型

跨节点 Pod 网络可以分成两个平面。

### 21.1 数据平面

真正的包怎么走：

```text
Pod A -> Node1 -> Node2 -> Pod B
```

这里关心：

```text
route
ARP
bridge
vxlan
iptables
```

### 21.2 控制平面

路由、隧道、转发表信息怎么来的：

```text
静态 route
flannel 写 route + FDB
Calico BGP 学 route
Cilium eBPF 写 map
云厂商 VPC 路由表
```

很多 CNI 的本质区别不在“包一定完全不一样”，而在：

```text
谁负责把正确的转发表、路由表、邻居表、隧道表写进内核。
```

---

## 22. 最终总结

纯三层路由模型：

```text
Node 之间直接路由 PodCIDR，包不封装，underlay 必须知道 Pod 网段怎么走。
```

VXLAN overlay 模型：

```text
Node 之间只需要 IP 可达，Pod 包被封装进 Node IP 包里，underlay 不需要知道 PodCIDR。
```

Calico BGP 模型：

```text
通过 BGP 自动把 PodCIDR 发布到各个 Node 或 ToR，本质是自动化的纯三层路由。
```

VXLAN 最关键的一句话：

```text
VXLAN = 用已有 underlay Node IP 网络，承载 overlay Pod 网络。
```

更具体一点：

```text
发送端：把 Pod 包封装成 Node IP + UDP 4789 + VXLAN 包。
中间网络：只看 Node IP，正常三层转发。
接收端：识别 VXLAN 包，解封装，还原 Pod 包，交给本机网络栈继续处理。
```
