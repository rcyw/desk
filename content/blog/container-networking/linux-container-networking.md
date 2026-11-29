---
title: 'Linux 容器网络：veth、bridge、路由与 iptables'
description: 沿着同节点通信、外网访问和 Service 转发，串起 veth、Linux bridge、路由与 iptables 的分工。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - networking
sources:
  - label: 'Linux man-pages · veth(4)'
    url: https://man7.org/linux/man-pages/man4/veth.4.html
  - label: 'Linux Kernel · Ethernet Bridging'
    url: https://docs.kernel.org/networking/bridge.html
  - label: 'iproute2 · ip-route(8)'
    url: https://man7.org/linux/man-pages/man8/ip-route.8.html
  - label: 'CNI · Specification'
    url: https://www.cni.dev/docs/spec/
  - label: 'CNI Plugins · bridge'
    url: https://www.cni.dev/plugins/current/main/bridge/
  - label: 'Kubernetes · Virtual IPs and Service Proxies'
    url: https://kubernetes.io/docs/reference/networking/virtual-ips/
---

> 如果需要先回顾 IP、MAC、ARP 和下一跳的关系，可以读 [网络包如何逐跳转发：IP、MAC、ARP 与路由](../packet-forwarding-basics/)。

## 1. 核心问题

在早期 Linux 容器网络和 CNI 环境中，经常会看到这样一组经典组合：

```text
veth + bridge + route + iptables
```

它们不是互相替代关系，而是处在 Linux 网络栈的不同层次，共同组成一条完整的容器网络数据路径。

一句话概括：

> veth 负责把容器接入宿主机网络栈，bridge 负责二层转发，route 负责三层选路，iptables 负责 NAT、过滤、端口转发和 Service 转换。

可以进一步理解为：

```text
容器网络通信 = 接口接入 + 二层转发 + 三层路由 + 包规则处理

veth      -> 创建容器和宿主机之间的虚拟网线
bridge    -> 把多个虚拟网线接到一个二层交换机
route     -> 决定目标 IP 应该从哪个接口出去
iptables  -> 对包做 NAT、DNAT、SNAT、过滤、mark
```

---

## 2. 为什么它们需要配合使用？

先看一个典型 CNI bridge 模型：

```text
Pod netns
+----------------------+
| eth0: 10.244.0.2/24  |
+----------+-----------+
           |
           | veth pair
           |
+----------+-----------+
| vethxxxx              |
|                       |
| cni0: 10.244.0.1/24   |
| Linux bridge          |
+----------+------------+
           |
           | route
           |
        eth0
  Node IP: 192.168.1.10
           |
        外部网络
```

在这个模型中：

```text
veth      解决 Pod network namespace 如何接入宿主机的问题
bridge    解决同一节点多个 Pod 如何在二层互通的问题
route     解决目标 IP 应该从哪里出去的问题
iptables  解决 NAT、端口映射、访问控制和 Service 转换的问题
```

---

## 3. 如果没有 veth 会怎样？

容器运行在自己的 network namespace 中，它的网络栈和宿主机隔离。

```text
Host netns            Pod netns
+----------+          +----------+
| eth0     |          |          |
| cni0     |          |          |
+----------+          +----------+
```

如果没有 veth，Pod 里面就没有一条“线”连接到宿主机，Pod 发出的包无法离开自己的 network namespace。

veth 的作用就是在两个 namespace 之间建立一条虚拟链路：

```text
Host netns            Pod netns
+----------+          +----------+
| vethH ---|----------|--- eth0  |
+----------+          +----------+
```

veth pair 像一根虚拟网线：

```text
一端放在宿主机
一端放在容器 netns
从一端发出的包，会从另一端收到
```

所以：

> veth 解决的是“容器怎么接到宿主机网络栈”的问题。

---

## 4. 如果没有 bridge 会怎样？

如果只有一个 Pod，单独用 veth 和 route 也可以构建通信路径。

但如果同一个节点上有多个 Pod：

```text
Pod A eth0 -- vethA
Pod B eth0 -- vethB
Pod C eth0 -- vethC
```

这些 veth 在宿主机上只是几个孤立接口：

```text
Host netns

vethA
vethB
vethC
eth0
```

它们之间没有天然的二层交换关系。

bridge 的作用就是把这些接口“插到同一个虚拟交换机”上：

```text
             Linux bridge: cni0
          +---------------------+
          |                     |
        vethA                 vethB
          |                     |
       Pod A                 Pod B
```

Pod A 发给 Pod B：

```text
Pod A eth0
  ↓
vethA
  ↓
cni0 bridge
  ↓
vethB
  ↓
Pod B eth0
```

所以：

> bridge 解决的是“同一节点上的多个 Pod 怎么像接在同一个交换机上一样互通”的问题。

---

## 5. 如果没有 route 会怎样？

bridge 解决的是二层转发问题，但网络通信最终还需要基于目标 IP 做三层决策。

例如 Pod 访问外网：

```text
10.244.0.2 -> 8.8.8.8
```

Pod 内核需要先查路由表：

```bash
ip route
```

Pod 内可能有：

```text
default via 10.244.0.1 dev eth0
10.244.0.0/24 dev eth0 scope link
```

含义是：

```text
访问本子网 10.244.0.0/24，直接从 eth0 出去
访问其他所有地址，走默认网关 10.244.0.1
```

宿主机上也需要路由，例如：

```text
10.244.0.0/24 dev cni0
default via 192.168.1.1 dev eth0
```

否则包到了宿主机之后，宿主机不知道下一跳怎么走。

所以：

> route 解决的是“目标 IP 应该从哪个接口发出去、下一跳是谁”的问题。

---

## 6. 如果没有 iptables 会怎样？

有了 veth、bridge、route 后，很多基础通信其实已经可以工作。

例如同节点 Pod 通信：

```text
Pod A -> bridge -> Pod B
```

这个过程不一定需要 iptables。

但下面这些场景通常需要 iptables 或它的替代方案：

```text
Pod 访问外网，需要 SNAT / MASQUERADE
HostPort，需要 DNAT
NodePort，需要 DNAT
Service VIP，需要转发到后端 Pod
NetworkPolicy，需要过滤
跨网络地址不可路由时，需要 NAT
```

例如 Pod 访问外网：

```text
Pod IP: 10.244.0.2
外网: 8.8.8.8
```

如果没有 iptables MASQUERADE，外部网络看到的源地址是：

```text
10.244.0.2
```

但外部网络一般不知道怎么回到 `10.244.0.2`。

所以需要把源地址改成 Node IP：

```text
原始包：
10.244.0.2 -> 8.8.8.8

NAT 后：
192.168.1.10 -> 8.8.8.8
```

所以：

> iptables 解决的是“包要不要被改写、过滤、伪装、转发到虚拟服务”的问题。

---

## 7. 四者的分层关系

从网络层次上看：

```text
L2 二层：
  veth
  bridge

L3 三层：
  route

L3/L4 包处理：
  iptables
```

更具体地说：

| 组件     | 层次       | 作用                              |
| -------- | ---------- | --------------------------------- |
| veth     | L2/L3 接口 | 连接不同 network namespace        |
| bridge   | L2         | 虚拟交换机，转发以太帧            |
| route    | L3         | 根据目标 IP 选择出口和下一跳      |
| iptables | L3/L4      | NAT、过滤、端口转发、Service 转换 |

---

## 8. veth：虚拟网线

### 8.1 veth 是什么？

veth 可以理解为：

```text
virtual ethernet pair
```

它总是成对出现：

```text
veth0 <------> veth1
```

特点是：

```text
从 veth0 发出的包，会从 veth1 收到
从 veth1 发出的包，会从 veth0 收到
```

它就像一根虚拟网线的两头。

典型用法是：

```text
一端放在宿主机 namespace
一端放在容器 namespace
```

例如：

```text
Host netns                  Container netns
+---------+                 +---------+
| vethxxx | <-------------> | eth0    |
+---------+                 +---------+
```

容器里看到的是 `eth0`，宿主机看到的是 `vethxxx`。

---

### 8.2 veth 解决什么问题？

Linux network namespace 隔离后，每个 namespace 有自己独立的：

```text
网卡列表
IP 地址
路由表
iptables 规则
conntrack 视图
端口空间
```

创建一个新的 netns 后，它默认只有 loopback：

```bash
ip netns add ns1
ip netns exec ns1 ip link
```

你会看到类似：

```text
lo
```

没有 eth0，也没有外部网络连接。

如果要让它和宿主机通信，需要一对 veth。

---

### 8.3 veth 基础命令

创建 network namespace：

```bash
ip netns add ns1
```

创建 veth pair：

```bash
ip link add veth-host type veth peer name veth-ns
```

把一端移动到 namespace：

```bash
ip link set veth-ns netns ns1
```

配置 namespace 内的 veth：

```bash
ip netns exec ns1 ip addr add 10.244.0.2/24 dev veth-ns
ip netns exec ns1 ip link set veth-ns up
ip netns exec ns1 ip link set lo up
```

配置宿主机侧 veth：

```bash
ip addr add 10.244.0.1/24 dev veth-host
ip link set veth-host up
```

测试：

```bash
ip netns exec ns1 ping 10.244.0.1
```

此时：

```text
ns1:  10.244.0.2/24
host: 10.244.0.1/24
```

这就是最小的容器网络雏形。

---

### 8.4 veth 的关键理解

veth 本身不是路由器，也不是交换机。

它只是连接两个 namespace 的一条虚拟链路。

```text
veth 只负责“连上”
不负责“多个容器之间交换”
不负责“去外网怎么走”
不负责“NAT”
```

所以 veth 是最底层的接入组件。

---

### 8.5 veth 现在还在用吗？

还在大量使用。

典型使用者包括：

```text
Docker bridge 网络
containerd + CNI bridge
Kubernetes Pod 网络
kind / minikube
Flannel
Calico 非 eBPF 场景
Cilium 默认场景
```

即使一些高级 CNI 使用 eBPF，也通常仍然需要某种方式把 Pod 的 network namespace 接入宿主机网络栈。

最常见的方式仍然是 veth。

当然也有替代方案：

```text
macvlan
ipvlan
SR-IOV VF
host network
DPDK userspace device
tun/tap
```

但最通用、最常见的仍然是 veth。

---

## 9. bridge：Linux 虚拟交换机

### 9.1 bridge 是什么？

Linux bridge 可以理解为：

> Linux 内核里的一个二层交换机。

它工作在二层，以 MAC 地址为核心。

物理交换机模型：

```text
          switch
        /   |   \
      host1 host2 host3
```

Linux bridge 模型：

```text
          cni0 bridge
        /     |      \
     vethA  vethB   vethC
       |      |       |
     PodA   PodB    PodC
```

---

### 9.2 bridge 的核心能力

Linux bridge 主要做几件事：

```text
1. 把多个接口加入同一个二层广播域
2. 学习 MAC 地址在哪个端口后面
3. 根据目标 MAC 转发以太帧
4. 对未知目标 MAC 做 flooding
5. 转发 ARP、IPv4、IPv6 等二层帧
```

例如 Pod A 和 Pod B 在同一网段：

```text
Pod A: 10.244.0.2
Pod B: 10.244.0.3
```

Pod A 访问 Pod B。

第一步是 ARP：

```text
Pod A: 谁是 10.244.0.3？
```

ARP 是二层广播：

```text
ff:ff:ff:ff:ff:ff
```

bridge 会把这个广播转发到其他端口：

```text
Pod A eth0
  ↓
vethA
  ↓
cni0 bridge
  ↓
vethB / vethC ...
```

Pod B 回复：

```text
10.244.0.3 是我，我的 MAC 是 xx:xx:xx
```

之后 Pod A 就可以直接发以太帧给 Pod B 的 MAC。

bridge 学到：

```text
Pod A MAC 在 vethA
Pod B MAC 在 vethB
```

后续单播包就可以直接转发，不需要广播。

---

### 9.3 bridge 和普通网卡的区别

bridge 本身既像交换机，也可以有自己的 IP。

例如：

```bash
ip addr add 10.244.0.1/24 dev cni0
```

这时 `cni0` 既是：

```text
一个二层 bridge
也是 Pod 的默认网关 IP
```

典型 CNI bridge 模式中：

```text
Pod eth0: 10.244.0.2/24
default via 10.244.0.1

cni0: 10.244.0.1/24
```

Pod 访问外部地址：

```text
Pod 发现目标不是本子网
  ↓
发给默认网关 10.244.0.1
  ↓
实际二层目标 MAC 是 cni0 的 MAC
  ↓
包进入宿主机网络栈
  ↓
宿主机查 route
```

所以 cni0 不只是“交换机”，它通常还承担 Pod 网段的网关角色。

---

### 9.4 bridge 常用命令

创建 bridge：

```bash
ip link add cni0 type bridge
ip link set cni0 up
```

给 bridge 配 IP：

```bash
ip addr add 10.244.0.1/24 dev cni0
```

创建 veth：

```bash
ip link add veth-a type veth peer name eth0-a
```

把宿主机侧 veth 接入 bridge：

```bash
ip link set veth-a master cni0
ip link set veth-a up
```

查看 bridge：

```bash
ip link show type bridge
```

查看 bridge 上挂了哪些端口：

```bash
bridge link
```

查看 MAC 学习表：

```bash
bridge fdb show
```

可能看到类似：

```text
aa:bb:cc:dd:ee:ff dev veth-a master cni0
```

表示这个 MAC 在 `veth-a` 后面。

---

### 9.5 bridge 现在还在用吗？

还在用。

典型场景：

```text
Docker 默认 bridge 网络 docker0
CNI bridge 插件 cni0
Flannel 默认 bridge 接入
kind 节点内部容器网络
虚拟机宿主机桥接网络
KVM/libvirt virbr0
本地实验环境
边缘节点简单容器网络
```

但是在大规模 Kubernetes 生产网络中，bridge 不一定总是核心转发路径。

不同 CNI 有不同设计：

```text
Flannel bridge + VXLAN:
  节点内用 bridge，跨节点用 VXLAN

Calico:
  很多模式不依赖 Linux bridge，而是 veth + route

Cilium:
  可使用 veth + eBPF datapath，不一定依赖传统 bridge

SR-IOV:
  Pod 直接拿 VF，绕开 bridge/veth

ipvlan/macvlan:
  也可以减少 bridge 使用
```

所以 bridge 仍然重要，但不是唯一方案。

---

## 10. route：三层选路

### 10.1 route 是什么？

route 指的是 Linux 路由表。

现在主要用 `ip route` 命令管理。

它解决的问题是：

> 给定一个目标 IP，包应该从哪个接口出去？下一跳是谁？

例如：

```bash
ip route
```

可能看到：

```text
default via 192.168.1.1 dev eth0
10.244.0.0/24 dev cni0 proto kernel scope link src 10.244.0.1
192.168.1.0/24 dev eth0 proto kernel scope link src 192.168.1.10
```

含义：

```text
访问 10.244.0.0/24：
  从 cni0 出去

访问 192.168.1.0/24：
  从 eth0 出去

其他所有目标：
  走默认网关 192.168.1.1，从 eth0 出去
```

---

### 10.2 路由表怎么匹配？

Linux 路由匹配核心原则是：

> 最长前缀匹配。

例如路由表：

```text
10.244.0.0/16 dev flannel.1
10.244.0.0/24 dev cni0
default via 192.168.1.1 dev eth0
```

目标地址：

```text
10.244.0.8
```

匹配结果：

```text
10.244.0.0/24 比 10.244.0.0/16 更具体
```

所以选择：

```text
10.244.0.0/24 dev cni0
```

目标地址：

```text
10.244.2.5
```

匹配结果：

```text
10.244.0.0/16
```

所以选择：

```text
10.244.0.0/16 dev flannel.1
```

目标地址：

```text
8.8.8.8
```

没有更具体路由，就走：

```text
default via 192.168.1.1 dev eth0
```

---

### 10.3 route 在容器网络中的作用

容器网络中，至少有两套路由：

```text
Pod namespace 里的路由
Host namespace 里的路由
```

Pod 内：

```bash
ip netns exec ns1 ip route
```

可能是：

```text
default via 10.244.0.1 dev eth0
10.244.0.0/24 dev eth0 scope link
```

意思是：

```text
访问同网段 Pod，直接从 eth0 出去
访问其他地址，交给网关 10.244.0.1
```

Host 上：

```bash
ip route
```

可能是：

```text
10.244.0.0/24 dev cni0
10.244.1.0/24 via 192.168.1.11 dev eth0
default via 192.168.1.1 dev eth0
```

意思是：

```text
本节点 Pod 网段走 cni0
其他节点 Pod 网段走对应 Node
外网走默认网关
```

---

### 10.4 跨节点 Pod 通信为什么 route 很关键？

假设：

```text
Node1:
  Node IP: 192.168.1.10
  PodCIDR: 10.244.1.0/24

Node2:
  Node IP: 192.168.1.11
  PodCIDR: 10.244.2.0/24
```

Pod A 在 Node1：

```text
10.244.1.2
```

Pod B 在 Node2：

```text
10.244.2.3
```

Pod A 访问 Pod B：

```text
10.244.1.2 -> 10.244.2.3
```

Node1 必须知道：

```text
10.244.2.0/24 应该发给 Node2
```

所以 Node1 上需要类似路由：

```bash
ip route add 10.244.2.0/24 via 192.168.1.11 dev eth0
```

这就是 host-gw 模型的核心。

如果是 VXLAN 模型，则可能是：

```bash
ip route add 10.244.2.0/24 dev flannel.1
```

如果是 Calico BGP，则这些路由可能由 BGP 自动下发：

```text
10.244.2.0/24 via 192.168.1.11 dev eth0 proto bird
```

所以 CNI 的很多核心其实是：

> 自动为每个节点维护正确的 PodCIDR 路由。

---

### 10.5 route 和 iptables 的关系

route 决定包往哪里走。

iptables 可以在路由前后修改包。

它们经常配合：

```text
PREROUTING DNAT
  ↓
路由判断
  ↓
FORWARD
  ↓
POSTROUTING SNAT
```

举例：NodePort。

原始包：

```text
client -> NodeIP:30080
```

iptables 在 PREROUTING 做 DNAT：

```text
client -> PodIP:8080
```

然后 route 再判断：

```text
PodIP 在本节点？
  走 cni0

PodIP 在其他节点？
  走 eth0 / tunnel / vxlan
```

所以：

```text
iptables 改目标地址
route 根据改完后的目标地址选路
```

这就是为什么它们必须一起理解。

---

### 10.6 route 现在还在用吗？

当然还在，而且越来越重要。

现代网络中，路由是最基础的能力。

即使不用 iptables，也绕不开 route。

大量现代 CNI 都在强化 route：

```text
Calico BGP:
  用 BGP 分发 Pod 路由

Flannel host-gw:
  用 host route 转发 Pod 流量

云厂商 VPC CNI:
  Pod IP 直接进入 VPC 路由体系

Cilium:
  eBPF 加速数据路径，但仍离不开基础路由/隧道

SR-IOV:
  Pod 直接进入 Underlay 网络，更依赖路由规划
```

所以 route 不是过时技术，而是网络的基础。

---

## 11. 最小实验：veth + route

这个实验不依赖 Kubernetes，只用 Linux 命令模拟一个 Pod 接入宿主机网络。

第 11 节和第 12 节各自从干净的 Linux 测试虚拟机开始。两组实验使用相同的 namespace 名称和网段，并会修改测试机的转发与 NAT 配置。

### 11.1 创建 namespace

```bash
ip netns add ns1
ip netns exec ns1 ip link set lo up
```

### 11.2 创建 veth pair

```bash
ip link add veth-host type veth peer name veth-ns
ip link set veth-ns netns ns1
```

### 11.3 配置 IP

宿主机侧：

```bash
ip addr add 10.244.0.1/24 dev veth-host
ip link set veth-host up
```

namespace 侧：

```bash
ip netns exec ns1 ip addr add 10.244.0.2/24 dev veth-ns
ip netns exec ns1 ip link set veth-ns up
```

### 11.4 测试连通性

```bash
ip netns exec ns1 ping 10.244.0.1
```

这里仅靠 veth + route 就能 ping 通宿主机侧 IP。

### 11.5 加默认路由和 NAT

让 ns1 访问外部地址，需要默认路由：

```bash
ip netns exec ns1 ip route add default via 10.244.0.1
```

开启宿主机转发：

```bash
sysctl -w net.ipv4.ip_forward=1
```

如果外部网络不知道怎么返回 `10.244.0.2`，还需要 NAT：

```bash
iptables -t nat -A POSTROUTING \
  -s 10.244.0.0/24 \
  ! -d 10.244.0.0/24 \
  -j MASQUERADE
```

测试：

```bash
ip netns exec ns1 ping 8.8.8.8
```

这个实验说明：

```text
veth 让 namespace 连到宿主机
route 让 namespace 知道默认网关
ip_forward 允许宿主机转发
iptables MASQUERADE 解决外部回包问题
```

---

## 12. 扩展实验：veth + bridge + route + iptables

如果有两个 namespace：

```text
ns1: 10.244.0.2
ns2: 10.244.0.3
```

可以使用 bridge 把它们接入同一个二层网络。

### 12.1 创建 bridge

```bash
ip link add cni0 type bridge
ip addr add 10.244.0.1/24 dev cni0
ip link set cni0 up
```

### 12.2 创建 ns1

```bash
ip netns add ns1
ip link add veth1-host type veth peer name eth0
ip link set eth0 netns ns1

ip link set veth1-host master cni0
ip link set veth1-host up

ip netns exec ns1 ip addr add 10.244.0.2/24 dev eth0
ip netns exec ns1 ip link set eth0 up
ip netns exec ns1 ip link set lo up
ip netns exec ns1 ip route add default via 10.244.0.1
```

### 12.3 创建 ns2

```bash
ip netns add ns2
ip link add veth2-host type veth peer name eth0
ip link set eth0 netns ns2

ip link set veth2-host master cni0
ip link set veth2-host up

ip netns exec ns2 ip addr add 10.244.0.3/24 dev eth0
ip netns exec ns2 ip link set eth0 up
ip netns exec ns2 ip link set lo up
ip netns exec ns2 ip route add default via 10.244.0.1
```

### 12.4 测试同节点 Pod 通信

```bash
ip netns exec ns1 ping 10.244.0.3
```

路径是：

```text
ns1 eth0
  ↓
veth1-host
  ↓
cni0 bridge
  ↓
veth2-host
  ↓
ns2 eth0
```

这个过程主要依赖：

```text
veth
bridge
ARP
二层转发
```

不一定需要 iptables。

### 12.5 测试外网通信

开启转发：

```bash
sysctl -w net.ipv4.ip_forward=1
```

加 NAT：

```bash
iptables -t nat -A POSTROUTING \
  -s 10.244.0.0/24 \
  ! -d 10.244.0.0/24 \
  -j MASQUERADE
```

测试：

```bash
ip netns exec ns1 ping 8.8.8.8
```

这个过程依赖：

```text
veth      ns1 接到 host
bridge    ns1 接到 cni0
route     ns1 默认路由 + host 默认路由
iptables  出口 MASQUERADE
```

---

## 13. 三者分别是“命令”还是“内核对象”？

这里需要区分概念：

```text
veth    不是命令，是 Linux 虚拟网卡类型
bridge  既可以指 Linux bridge 内核对象，也可以指 bridge 命令
route   指路由表/路由规则，常用 ip route 命令管理
```

现在常用的管理命令主要来自 `iproute2` 工具集：

```text
ip link       管理网卡、veth、bridge
ip addr       管理 IP 地址
ip route      管理路由
ip rule       管理策略路由
bridge        查看/管理 bridge、FDB、VLAN
```

老命令包括：

```text
ifconfig
route
brctl
```

但现在更推荐：

```text
ip
bridge
```

例如：

```bash
ip link add cni0 type bridge
ip link add veth0 type veth peer name veth1
ip route add default via 192.168.1.1
bridge fdb show
```

---

## 14. 完整数据路径：Pod 访问外网

假设：

```text
Pod: 10.244.0.2
Gateway/cni0: 10.244.0.1
Node eth0: 192.168.1.10
外网: 8.8.8.8
```

Pod 内路由：

```text
default via 10.244.0.1 dev eth0
```

Host 路由：

```text
10.244.0.0/24 dev cni0
default via 192.168.1.1 dev eth0
```

iptables：

```text
POSTROUTING -s 10.244.0.0/24 -j MASQUERADE
```

访问流程：

```text
1. Pod 应用发包
   10.244.0.2 -> 8.8.8.8

2. Pod 查路由
   目标不是 10.244.0.0/24
   走 default via 10.244.0.1

3. Pod 通过 ARP 找到 cni0 MAC

4. 包从 Pod eth0 发出

5. 通过 veth pair 到宿主机 veth

6. 进入 cni0 bridge

7. 因为目标 MAC 是 cni0，包进入宿主机三层协议栈

8. 宿主机查路由
   8.8.8.8 走 default via 192.168.1.1 dev eth0

9. POSTROUTING 执行 MASQUERADE
   源地址从 10.244.0.2 改成 192.168.1.10

10. 包从 eth0 发出
```

返回包：

```text
1. 8.8.8.8 -> 192.168.1.10

2. conntrack 发现这是之前 NAT 连接的返回包

3. 还原目标地址：
   192.168.1.10 -> 10.244.0.2

4. 路由到 cni0

5. bridge 转发到对应 veth

6. Pod 收到：
   8.8.8.8 -> 10.244.0.2
```

这个链路里：

```text
veth:
  负责 Pod 和 Host 之间的虚拟连接

bridge:
  负责 Pod 接入二层网络

route:
  负责 Pod 和 Host 的三层路径选择

iptables:
  负责源地址伪装和连接回包还原
```

---

## 15. 完整数据路径：Pod 访问同节点 Pod

假设：

```text
Pod A: 10.244.0.2
Pod B: 10.244.0.3
bridge: cni0
```

Pod A 路由：

```text
10.244.0.0/24 dev eth0
default via 10.244.0.1
```

Pod A 访问 Pod B：

```text
10.244.0.2 -> 10.244.0.3
```

流程：

```text
1. Pod A 查路由
   10.244.0.3 在本地网段 10.244.0.0/24
   直接从 eth0 发出

2. Pod A ARP：
   谁是 10.244.0.3？

3. ARP 广播通过 vethA 到 cni0 bridge

4. bridge flooding 给其他端口

5. Pod B 收到 ARP 并回复

6. Pod A 得到 Pod B MAC

7. Pod A 发二层单播帧

8. bridge 根据 FDB 转发到 vethB

9. Pod B 收到包
```

这里不需要 iptables NAT。

主要依赖：

```text
veth + bridge + ARP
```

route 也参与了，因为 Pod A 要先判断目标在本地网段。

---

## 16. 完整数据路径：Pod 访问 Service

这个场景能体现四者一起参与。

假设：

```text
Pod A:       10.244.0.2
Service VIP: 10.96.0.10:80
Backend Pod: 10.244.0.3:8080
```

Pod A 访问：

```bash
curl 10.96.0.10:80
```

流程：

```text
1. Pod A 查路由
   10.96.0.10 不在 10.244.0.0/24
   走 default via 10.244.0.1

2. 包从 Pod A eth0 发出

3. 经过 veth pair 到 host

4. 进入 host 网络栈

5. iptables nat PREROUTING / OUTPUT 中的 Service 规则命中

6. DNAT:
   10.96.0.10:80 -> 10.244.0.3:8080

7. 路由重新判断
   10.244.0.3 在 cni0 网段

8. 通过 bridge 转发到 Pod B

9. Pod B 收到实际目标为 10.244.0.3:8080 的包
```

这里：

```text
veth:
  Pod A/Pod B 和 Host 的连接

bridge:
  本节点 Pod 之间二层转发

route:
  判断 Service VIP 走网关，DNAT 后判断 Backend Pod 从 cni0 走

iptables:
  把 Service VIP 转换成真实 Backend Pod
```

所以 Service 场景下，四者都非常关键。

---

## 17. 没有其中任何一个会怎样？

### 17.1 没有 veth

```text
Pod 没有网络出口
Pod netns 和 Host netns 不连通
```

结果是：

```text
容器像一个孤岛
```

### 17.2 没有 bridge

```text
多个 Pod 的 veth 无法自然组成同一个二层网络
同节点 Pod 之间通信复杂
每个 Pod 都需要独立路由配置
```

当然可以不用 bridge，用纯路由模型。

例如 Calico 常见模式：

```text
Pod veth 直接通过 host route 转发
```

所以 bridge 不是绝对必须，但在 bridge CNI 模型里非常关键。

### 17.3 没有 route

```text
内核不知道目标 IP 从哪里出去
默认网关不存在
跨网段访问失败
跨节点访问失败
外网访问失败
```

route 是三层网络的基础，几乎不可缺。

### 17.4 没有 iptables

基础二层/三层通信可能还能工作。

例如：

```text
同节点同网段 Pod 互通
有路由的跨节点 Pod 互通
```

但这些会受影响：

```text
Pod 出公网
HostPort
NodePort
Service VIP
NetworkPolicy
SNAT/DNAT
访问控制
```

如果不用 iptables，就需要其他东西替代：

```text
nftables
IPVS
eBPF
云厂商 VPC 路由/NAT
硬件网关
```

---

## 18. 现代网络还在使用这几个吗？

答案是：

> veth、bridge、route 仍然非常常用；iptables 使用减少，但没有完全消失。

### 18.1 veth 的现状

veth 仍然是容器网络最常见的接入方式。

常见于：

```text
Docker
containerd
Kubernetes
CNI bridge
Flannel
Calico
Cilium
kind
```

它没有过时。

### 18.2 bridge 的现状

bridge 仍然常用，但在 Kubernetes 生产 CNI 中不是唯一选择。

还在使用的场景：

```text
Docker docker0
CNI bridge 插件
Flannel 默认 bridge 接入
KVM/libvirt
本地容器实验
开发测试环境
```

减少使用的场景：

```text
Calico 路由模式
Cilium eBPF 模式
SR-IOV
云厂商 VPC CNI
ipvlan/macvlan 模式
```

所以 bridge 是经典模型，但不是所有现代 CNI 都依赖 bridge。

### 18.3 route 的现状

route 永远是核心。

现代 CNI 甚至更强调路由。

例如：

```text
Calico:
  BGP 路由分发 PodCIDR

Flannel host-gw:
  直接用 host route 转发 Pod 流量

云厂商 VPC CNI:
  Pod IP 直接进入 VPC 路由体系

Cilium:
  eBPF 加速数据路径，但仍离不开基础路由/隧道
```

所以 route 是不会过时的基础机制。

### 18.4 iptables 的现状

iptables 仍然存在，但很多系统在减少核心路径依赖。

常见替代：

```text
nftables:
  替代传统 iptables 规则系统

IPVS:
  替代 kube-proxy iptables Service 负载均衡

eBPF:
  替代 kube-proxy、NetworkPolicy、部分 NAT/转发逻辑
```

但是现实环境里，iptables 依然经常看到：

```text
Docker 默认网络
Kubernetes kube-proxy iptables 模式
CNI hostport
Pod 出公网 MASQUERADE
老系统防火墙
云厂商 agent
NetworkPolicy 插件
```

所以不是“不使用 iptables”，而是：

```text
减少在大规模核心数据路径上用大量 iptables 规则堆叠
```

---

## 19. 经典 CNI 模型与现代 CNI 模型对比

### 19.1 经典 bridge CNI

```text
Pod
  ↓ veth
Linux bridge cni0
  ↓ route
Host eth0
  ↓ iptables MASQ
外部网络
```

特点：

```text
简单
通用
容易理解
适合学习和小规模场景
```

### 19.2 Flannel VXLAN

```text
Pod
  ↓ veth
cni0 bridge
  ↓ route
flannel.1 VXLAN
  ↓ eth0
其他 Node
```

iptables 主要做：

```text
Pod 出公网 MASQ
部分转发规则
```

### 19.3 Calico 路由模式

```text
Pod
  ↓ veth
Host route
  ↓ eth0
其他 Node
```

特点：

```text
不一定需要 bridge
强调三层路由
可用 BGP 分发 Pod 路由
```

iptables 传统上用于：

```text
NetworkPolicy
SNAT/MASQ
```

### 19.4 Cilium eBPF 模式

```text
Pod
  ↓ veth
eBPF datapath
  ↓ route / tunnel / direct routing
其他 Pod / Service
```

特点：

```text
减少 iptables
可替代 kube-proxy
用 BPF map 做 Service 后端查询
可观测性强
```

但仍可能有：

```text
veth
route
tunnel device
部分兼容规则
```

### 19.5 云厂商 VPC CNI

一些云厂商 CNI 会让 Pod 直接拿 VPC IP：

```text
Pod IP 属于 VPC 网段
```

路径可能是：

```text
Pod
  ↓ veth / ENI / ipvlan / SR-IOV
VPC 网络
```

特点：

```text
Pod IP 在云网络中可路由
减少 NAT
更接近真实云主机网络
```

这种模型中：

```text
route 仍然非常关键
iptables 依赖可能减少
bridge 不一定需要
veth 也可能被其他设备模型替代
```

---

## 20. 最重要的心智模型

### 20.1 veth 是“线”

```text
Pod netns 和 Host netns 之间的虚拟网线
```

没有它，容器 network namespace 是孤立的。

### 20.2 bridge 是“交换机”

```text
把多个 Pod 的虚拟网线插到同一个二层网络
```

没有它，同节点 Pod 的二层互通不自然。

### 20.3 route 是“地图”

```text
告诉内核去某个目标 IP 应该从哪里走
```

没有它，跨网段、跨节点、外网通信都不知道下一跳。

### 20.4 iptables 是“检查站/改包器”

```text
决定包能不能过、要不要改地址、要不要伪装、要不要转发到服务后端
```

没有它，NAT、HostPort、NodePort、Service、NetworkPolicy 会缺能力，除非使用其他替代方案。

---

## 21. 一张总图

```text
Pod A netns
+-----------------------------+
| app                         |
|   ↓                         |
| eth0 10.244.0.2             |
+---|-------------------------+
    |
    | veth pair：虚拟网线
    |
+---|-------------------------+
| vethA                       |
|                             |
| cni0 bridge：虚拟交换机       |
|   |                         |
|   +--- vethB --- Pod B       |
|                             |
| route table：三层选路         |
|   10.244.0.0/24 dev cni0    |
|   default via eth0          |
|                             |
| iptables：NAT/过滤/转发       |
|   PREROUTING DNAT           |
|   FORWARD filter            |
|   POSTROUTING MASQUERADE    |
|                             |
| eth0 192.168.1.10           |
+-----------------------------+
    |
 外部网络
```

这张图里：

```text
veth 让 Pod 的包进入宿主机
bridge 让多个 Pod 在二层互通
route 决定包往 cni0、eth0、vxlan 还是其他节点走
iptables 在关键路径上修改或过滤包
```

---

## 22. 总结

`veth + bridge + route + iptables` 是早期 Linux 容器网络最经典的组合。

它们分别解决不同问题：

```text
veth:
  解决 namespace 接入问题

bridge:
  解决同节点多容器二层互通问题

route:
  解决三层 IP 选路问题

iptables:
  解决 NAT、端口映射、Service 转发、访问控制问题
```

它们之所以经常一起出现，是因为容器网络需要完整的数据路径：

```text
容器要有网卡
网卡要接入宿主机
多个容器要能互通
跨网段要能路由
出外网要能 NAT
访问 Service 要能 DNAT
访问策略要能过滤
```

所以经典模型就是：

```text
veth + bridge + route + iptables
```

现代网络不是完全抛弃这些东西，而是重新分工：

```text
veth:
  仍然常用

bridge:
  仍然常用，但可被纯路由、ipvlan、SR-IOV 等替代

route:
  始终核心，甚至越来越重要

iptables:
  仍然存在，但在大规模核心路径上逐渐被 nftables、IPVS、eBPF 替代
```

最终可以这样记：

> veth 负责接入，bridge 负责交换，route 负责选路，iptables 负责改包和管控。

## 下一步

用 [iptables 与 Netfilter：包处理路径、NAT 与 conntrack](../iptables-netfilter/) 继续追踪数据包经过哪些规则链，以及地址如何被转换。
