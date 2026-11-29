---
title: '网络包如何逐跳转发：IP、MAC、ARP 与路由'
description: 从一个跨节点请求出发，理解 IP 如何标识端点、路由如何选择下一跳，以及 ARP 和 MAC 如何参与每一跳的转发。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - networking
sources:
  - label: 'RFC 826 · Address Resolution Protocol'
    url: https://www.rfc-editor.org/rfc/rfc826.html
  - label: 'RFC 1812 · Requirements for IPv4 Routers'
    url: https://www.rfc-editor.org/rfc/rfc1812.html
  - label: 'iproute2 · ip-route(8)'
    url: https://man7.org/linux/man-pages/man8/ip-route.8.html
  - label: 'Linux man-pages · veth(4)'
    url: https://man7.org/linux/man-pages/man4/veth.4.html
---

> 本文从一个跨节点请求出发，拆解网络分层、封装和解封装，并解释 IP、MAC、路由和 ARP 在每一跳的分工。

---

## 1. 网络通信的本质

网络通信，本质上是：

> **一个进程想把一段数据，跨机器交给另一个进程。**

例如在 Pod 里执行：

```bash
curl http://10.244.2.20:8080/api
```

表面上看是 Pod A 访问 Pod B，实际上系统内部会经历多层处理：

```text
应用程序
  ↓ HTTP 请求
TCP
  ↓ 解决“发给对方哪个进程”
IP
  ↓ 解决“发给哪台主机 / 哪个网络地址”
Ethernet / MAC
  ↓ 解决“当前这一跳交给哪个网卡”
物理 / 虚拟链路
  ↓ veth / bridge / eth0 / VXLAN / 物理网络
```

可以先记住这个心智模型：

```text
HTTP：你要说什么
TCP/UDP：你要发给对方哪个进程
IP：你要发给哪台主机 / Pod
MAC：这一跳交给哪个网卡
网卡/虚拟设备：真正把 bit 传过去
```

---

## 2. 为什么网络要分层？

一次请求要解决很多问题：

```text
1. 数据格式是什么？例如 HTTP、gRPC、DNS
2. 数据发给对方哪个进程？例如 80、443、8080 端口
3. 对方在哪台机器 / Pod？例如 10.244.2.20
4. 下一跳是谁？例如网关 10.244.1.1
5. 当前二层链路里怎么找到下一跳网卡？例如 ARP 找 MAC
6. 数据怎么通过物理网卡、veth、bridge、隧道真正发送出去？
```

如果所有问题混在一起，系统会非常混乱。

所以网络被拆成很多层：

```text
每一层只解决自己的问题，
上一层不用关心下一层的实现细节。
```

例如：

- HTTP 不需要知道 MAC 地址。
- TCP 不需要知道 bridge 怎么转发。
- IP 不需要知道底层是物理网卡、veth 还是 VXLAN。
- CNI 只需要配置好对应的网络设备、IP、路由、iptables 规则，使这些层可以正常工作。

---

## 3. OSI 七层模型和 Linux/CNI 常用模型

经典 OSI 七层模型：

```text
7. 应用层       HTTP / DNS / gRPC / SSH
6. 表示层       编码、压缩、加密，现代常并入应用层
5. 会话层       会话管理，现代常并入应用层
4. 传输层       TCP / UDP
3. 网络层       IP / ICMP / 路由
2. 数据链路层   Ethernet / MAC / ARP / bridge / VLAN
1. 物理层       网线 / 光纤 / 无线 / 虚拟设备底层
```

在 Linux / Kubernetes / CNI 中，我们更常用这个简化模型：

```text
应用层：HTTP / DNS / gRPC
传输层：TCP / UDP
网络层：IP / route / iptables / conntrack
链路层：MAC / ARP / veth / bridge / VLAN
物理层：eth0 / ens33 / 虚拟网卡 / 物理网卡
```

对 CNI 学习最重要的是：

```text
L2：MAC、ARP、veth、bridge
L3：IP、route、gateway、CIDR
L4：TCP/UDP、port、conntrack
L7：HTTP/gRPC/DNS 等应用协议
```

---

## 4. 一个请求包到底长什么样？

假设：

```text
Pod A: 10.244.1.10
Pod B: 10.244.2.20
服务端口: 8080
```

Pod A 执行：

```bash
curl http://10.244.2.20:8080/api
```

应用层生成的 HTTP 请求大概是：

```http
GET /api HTTP/1.1
Host: 10.244.2.20:8080
User-Agent: curl/...
Accept: */*
```

这只是应用层数据。

它会被一层层封装：

```text
Ethernet Frame
└── IP Packet
    └── TCP Segment
        └── HTTP Data
```

展开后大概是：

```text
[ Ethernet Header ]
  src MAC = 当前发送网卡的 MAC
  dst MAC = 下一跳网卡的 MAC

[ IP Header ]
  src IP = 10.244.1.10
  dst IP = 10.244.2.20

[ TCP Header ]
  src Port = 随机端口，例如 39152
  dst Port = 8080

[ HTTP Payload ]
  GET /api HTTP/1.1
```

所以一个网络包不是只有 HTTP，也不是只有 IP，而是多层结构叠在一起。

---

## 5. 应用程序如何把 HTTP 请求交给内核？

`curl` 是用户态进程，它不会自己手写 TCP/IP 包。

它会调用 socket API：

```c
socket()
connect()
send()
recv()
```

可以理解成：

```text
curl 对 Linux 内核说：

我要创建一个 TCP 连接，
目标是 10.244.2.20:8080，
然后我要发送这段 HTTP 数据。
```

边界在这里：

```text
用户态 curl
  ↓ socket 系统调用
Linux 内核网络协议栈
```

从这里开始，TCP/IP 封装主要由 Linux 内核完成。

---

## 6. TCP 层：解决“发给哪个进程”

内核拿到 HTTP 数据后，TCP 会加 TCP Header。

```text
[TCP Header]
  src port = 39152
  dst port = 8080
  seq      = 序列号
  ack      = 确认号
  flags    = SYN / ACK / PSH 等
  window   = 接收窗口
  checksum = 校验值

[HTTP Data]
  GET /api HTTP/1.1 ...
```

整体叫：

```text
TCP Segment
```

TCP 解决的是：

```text
可靠、有连接、有顺序的字节流传输。
```

TCP 里面有：

```text
三次握手
ACK 确认
重传
流量控制
拥塞控制
连接状态
```

### 为什么需要端口？

IP 只能定位到一台主机或一个 Pod。

例如：

```text
10.244.2.20
```

只能说明目标是这个 Pod。

但是 Pod 里可能有多个进程：

```text
nginx:   80
app:     8080
metrics: 9090
debug:   6060
```

所以需要端口：

```text
10.244.2.20:8080
```

完整意思是：

```text
目标是 10.244.2.20 这个 Pod 上监听 8080 的进程。
```

所以：

```text
IP 负责找主机 / Pod
Port 负责找进程
```

---

## 7. UDP 层：简单、无连接的报文发送

UDP 和 TCP 同属于传输层，但语义更简单。

UDP 解决的是：

```text
简单、无连接、不保证可靠的报文发送。
```

常见使用场景：

```text
DNS
QUIC
VXLAN
部分实时音视频协议
```

UDP 不做 TCP 那样的连接状态、可靠传输、顺序保证。

---

## 8. IP 层：解决“最终发给哪台主机 / Pod”

TCP 封装完成后，内核继续加 IP Header：

```text
[IP Header]
  src IP   = 10.244.1.10
  dst IP   = 10.244.2.20
  protocol = TCP
  ttl      = 64
  checksum = ...

[TCP Header]
  src port = 39152
  dst port = 8080

[HTTP Data]
  GET /api HTTP/1.1 ...
```

整体叫：

```text
IP Packet
```

IP 层解决的问题是：

```text
这个包最终要送到哪个 IP？
```

例如：

```text
src IP = 10.244.1.10
dst IP = 10.244.2.20
```

表示：

```text
这个包从 Pod A 发出，最终要到 Pod B。
```

这里的关键词是：**最终**。

IP 地址通常描述的是端到端通信双方。

---

## 9. route 路由表：解决“从哪个接口出去，下一跳是谁”

内核知道目标 IP 是：

```text
10.244.2.20
```

但还不知道：

```text
应该从哪个网卡出去？
如果不能直达，下一跳是谁？
```

所以要查路由表。

Pod 里常见路由：

```bash
ip route
```

可能输出：

```text
10.244.1.0/24 dev eth0 scope link
default via 10.244.1.1 dev eth0
```

这两条非常关键。

---

### 9.1 直连路由

```text
10.244.1.0/24 dev eth0 scope link
```

意思是：

```text
如果目标 IP 属于 10.244.1.0/24，
认为它就在 eth0 这个二层链路上，
直接从 eth0 发出去。
```

例如访问：

```text
10.244.1.20
```

Pod 会认为目标在本地二层链路上，于是直接 ARP 目标 IP：

```text
Who has 10.244.1.20?
```

---

### 9.2 默认路由

```text
default via 10.244.1.1 dev eth0
```

意思是：

```text
如果没有更具体的路由匹配，
就把包先交给 10.244.1.1 这个网关，
从 eth0 发出去。
```

例如访问：

```text
10.244.2.20
8.8.8.8
172.217.0.0
```

Pod 会先 ARP 网关：

```text
Who has 10.244.1.1?
```

而不是直接 ARP 最终目标。

所以 route 和 ARP 的关系是：

```text
route 先决定下一跳是谁；
ARP 再解析下一跳的 MAC 地址。
```

---

## 10. 为什么需要 MAC 地址？

最关键的一句话：

> **IP 负责跨网络的逻辑寻址，MAC 负责当前二层链路上的实际投递。**

可以类比快递：

```text
IP 地址：最终收件地址，例如北京某大楼某房间
MAC 地址：当前快递站里，下一位接手快递的小哥
```

IP 是最终目的地，但每一跳真正交给谁，需要 MAC。

---

### 10.1 IP 是最终目标

例如：

```text
src IP = 10.244.1.10
dst IP = 10.244.2.20
```

这表示：

```text
这个包最终要从 Pod A 到 Pod B。
```

在没有 NAT 的情况下，这两个 IP 在转发过程中通常不变。

---

### 10.2 MAC 是当前这一跳目标

假设 Pod A 访问 Pod B：

```text
src IP = 10.244.1.10
dst IP = 10.244.2.20
```

但 Pod A 查路由后发现：

```text
目标不在本地网段，
需要先交给网关 10.244.1.1。
```

那么它需要知道：

```text
10.244.1.1 的 MAC 地址是多少？
```

于是发 ARP：

```text
Who has 10.244.1.1?
```

拿到网关 MAC 后，Pod A 发出的包可能是：

```text
Ethernet:
  src MAC = Pod A eth0 的 MAC
  dst MAC = 网关 10.244.1.1 的 MAC

IP:
  src IP = 10.244.1.10
  dst IP = 10.244.2.20
```

重点：

```text
dst MAC = 网关的 MAC
dst IP  = 最终 Pod B 的 IP
```

这就是很多人最容易混淆的地方。

---

## 11. 为什么有 IP 还需要 MAC？

因为 IP 和 MAC 解决的问题不同。

### 11.1 MAC 只适合同一个二层网络

MAC 更像是：

```text
同一个局域网 / bridge / 交换机里的网卡地址。
```

例如：

```text
Pod eth0 <-> veth <-> bridge
```

或者：

```text
Node1 eth0 <-> 物理交换机 <-> Node2 eth0
```

在这些二层链路里，MAC 地址用于本地转发。

但是跨网络时，MAC 不具备全局路由能力。

---

### 11.2 IP 可以跨网络路由

IP 地址可以表达网络归属：

```text
10.244.1.10 属于 Node1 的 Pod 网段
10.244.2.20 属于 Node2 的 Pod 网段
```

宿主机可以根据目标 IP 查路由：

```text
10.244.2.0/24 via 192.168.1.12 dev eth0
```

意思是：

```text
去 10.244.2.0/24 这个 Pod 网段，
下一跳是 Node2 的宿主机 IP 192.168.1.12，
从 eth0 发出去。
```

所以：

```text
MAC：解决当前链路上怎么交付
IP：解决跨网络怎么寻址和路由
```

---

## 12. ARP 是干什么的？

ARP 解决的问题是：

> **我知道下一跳 IP，但不知道它的 MAC，怎么办？**

例如 Pod 要访问外部地址：

```bash
curl 8.8.8.8
```

Pod 查路由后发现：

```text
8.8.8.8 不在本地网段，
要先发给网关 10.244.1.1。
```

但是 Ethernet 帧必须填写目标 MAC：

```text
dst MAC = ?
```

于是 Pod 发 ARP 广播：

```text
Who has 10.244.1.1?
```

网关回复：

```text
10.244.1.1 is at aa:bb:cc:dd:ee:ff
```

然后 Pod 才能真正发包。

注意：

```text
ARP 查的是下一跳的 MAC，
不一定是最终目标 IP 的 MAC。
```

---

## 13. Ethernet 层：真正封装二层帧

当 route 和 ARP 都完成后，内核终于可以封装 Ethernet Header。

例如 Pod A 发出的帧：

```text
[Ethernet Header]
  src MAC = Pod A eth0 的 MAC
  dst MAC = 网关 10.244.1.1 的 MAC
  type    = IPv4

[IP Header]
  src IP = 10.244.1.10
  dst IP = 10.244.2.20

[TCP Header]
  src port = 39152
  dst port = 8080

[HTTP Data]
  GET /api HTTP/1.1 ...
```

核心点：

```text
dst MAC = 下一跳的 MAC
dst IP  = 最终目标的 IP
```

也就是说：

```text
MAC 是一跳一跳变的；
IP 是端到端看的。
```

---

## 14. 封装和解封装

发送方是一层层加头：

```text
HTTP Data
  ↓ 加 TCP Header
TCP Segment
  ↓ 加 IP Header
IP Packet
  ↓ 加 Ethernet Header
Ethernet Frame
```

接收方是一层层拆头：

```text
Ethernet Frame
  ↓ 去掉 Ethernet Header
IP Packet
  ↓ 去掉 IP Header
TCP Segment
  ↓ 去掉 TCP Header
HTTP Data
  ↓ 交给应用程序
```

所以：

```text
发送：一层层打包
接收：一层层拆包
```

---

## 15. 一个 Pod 请求从 eth0 发出去的完整过程

Pod A 执行：

```bash
curl http://10.244.2.20:8080/api
```

内部过程可以概括为：

```text
curl
  │
  │  HTTP: GET /api
  ↓
TCP
  │
  │  src port=39152, dst port=8080
  ↓
IP
  │
  │  src IP=10.244.1.10, dst IP=10.244.2.20
  ↓
Route
  │
  │  decide: via 10.244.1.1 dev eth0
  ↓
ARP
  │
  │  resolve: 10.244.1.1 -> aa:bb:cc:dd:ee:ff
  ↓
Ethernet
  │
  │  src MAC=Pod eth0 MAC, dst MAC=Gateway MAC
  ↓
veth / bridge / host / physical network
```

---

## 16. Pod 网络中的 veth 和宿主机视角

在 Pod 里看到：

```text
eth0
10.244.1.10
default via 10.244.1.1
```

但这个 eth0 其实是 veth pair 的一端：

```text
Pod network namespace
┌─────────────────────────┐
│ curl                    │
│   ↓                     │
│ eth0 10.244.1.10        │
└──────────┬──────────────┘
           │ veth pair
           │
Host network namespace
┌──────────┴──────────────┐
│ vethxxxx                │
│   ↓                     │
│ cni0 bridge             │
│   ↓                     │
│ host route / eth0       │
└─────────────────────────┘
```

从 Pod 视角看：

```text
我只是从 eth0 发包。
```

从宿主机视角看：

```text
这个包是从某个 veth peer 进来的。
```

---

## 17. 跨节点 Pod 网络：MAC 和 IP 如何逐跳变化

现在定义一个跨节点场景：

```text
Node1:
  node IP: 192.168.1.11
  Pod A:   10.244.1.10

Node2:
  node IP: 192.168.1.12
  Pod B:   10.244.2.20
```

Pod A 访问：

```bash
curl http://10.244.2.20:8080
```

先假设这是普通三层路由型 CNI：

- 不考虑 VXLAN。
- 不考虑 Service。
- 不考虑 NAT。

---

## 18. 第一跳：Pod A -> Node1 网关

Pod A 里路由：

```text
10.244.1.0/24 dev eth0 scope link
default via 10.244.1.1 dev eth0
```

目标：

```text
10.244.2.20
```

它不属于：

```text
10.244.1.0/24
```

所以匹配默认路由：

```text
default via 10.244.1.1 dev eth0
```

Pod A 得出：

```text
目标 IP 是 10.244.2.20，
但我先把包交给网关 10.244.1.1。
```

于是 ARP 网关：

```text
Who has 10.244.1.1?
```

假设网关 MAC 是：

```text
gw-mac
```

Pod A 发出的帧：

```text
Ethernet:
  src MAC = podA-mac
  dst MAC = gw-mac

IP:
  src IP = 10.244.1.10
  dst IP = 10.244.2.20

TCP:
  src port = 39152
  dst port = 8080
```

重点：

```text
dst MAC = 网关 MAC
dst IP  = Pod B IP
```

Pod A 没有直接把目标 MAC 写成 Pod B 的 MAC，因为 Pod B 不在它当前的二层链路里。

---

## 19. Node1 收到包后做什么？

Node1 收到包后，看 IP Header：

```text
dst IP = 10.244.2.20
```

然后查自己的路由表。

Node1 上可能有路由：

```text
10.244.2.0/24 via 192.168.1.12 dev eth0
```

意思是：

```text
去 10.244.2.0/24 这个 Pod 网段，
下一跳是 Node2 的宿主机 IP 192.168.1.12，
从 Node1 的 eth0 发出去。
```

Node1 得出：

```text
下一跳 IP = 192.168.1.12
出接口   = eth0
```

然后 Node1 ARP：

```text
Who has 192.168.1.12?
```

假设得到：

```text
Node2 eth0 MAC = node2-mac
```

于是 Node1 重新封装一个新的 Ethernet Header。

---

## 20. 第二跳：Node1 -> Node2

Node1 从 eth0 发出的帧：

```text
Ethernet:
  src MAC = node1-mac
  dst MAC = node2-mac

IP:
  src IP = 10.244.1.10
  dst IP = 10.244.2.20

TCP:
  src port = 39152
  dst port = 8080
```

与上一跳相比：

```text
MAC 变了
IP 没变
```

上一跳：

```text
src MAC = podA-mac
dst MAC = gw-mac
```

这一跳：

```text
src MAC = node1-mac
dst MAC = node2-mac
```

但是 IP 仍然是：

```text
src IP = 10.244.1.10
dst IP = 10.244.2.20
```

---

## 21. Node2 收到包后做什么？

Node2 的 eth0 收到这个 Ethernet Frame：

```text
dst MAC = node2-mac
```

发现是发给自己的，于是收下。

然后去掉 Ethernet Header，看到 IP 包：

```text
dst IP = 10.244.2.20
```

Node2 查路由，发现：

```text
10.244.2.0/24 dev cni0
```

或者类似路由，表示：

```text
10.244.2.20 是本机 Pod 网段里的地址，
应该从 cni0 / veth 发给 Pod B。
```

Node2 接下来需要知道：

```text
Pod B 的 MAC 是多少？
```

如果 neighbor 表里没有，就 ARP：

```text
Who has 10.244.2.20?
```

Pod B 回复：

```text
10.244.2.20 is at podB-mac
```

---

## 22. 第三跳：Node2 -> Pod B

Node2 发给 Pod B 的 Ethernet Frame：

```text
Ethernet:
  src MAC = node2-cni0-or-veth-mac
  dst MAC = podB-mac

IP:
  src IP = 10.244.1.10
  dst IP = 10.244.2.20

TCP:
  src port = 39152
  dst port = 8080
```

再次注意：

```text
MAC 又变了
IP 还是没变
```

Pod B 收到后看到：

```text
dst IP = 10.244.2.20
```

这是自己的 IP。

再看 TCP：

```text
dst port = 8080
```

于是交给监听 8080 的进程。

---

## 23. 跨节点三跳总结表

假设没有 NAT，完整路径如下：

| 跳数 | 链路 | 源 MAC | 目标 MAC | 源 IP | 目标 IP |
| --- | --- | --- | --- | --- | --- |
| 第 1 跳 | Pod A -> Node1 网关 | Pod A MAC | 网关 MAC | 10.244.1.10 | 10.244.2.20 |
| 第 2 跳 | Node1 -> Node2 | Node1 eth0 MAC | Node2 eth0 MAC | 10.244.1.10 | 10.244.2.20 |
| 第 3 跳 | Node2 -> Pod B | Node2 cni0/veth MAC | Pod B MAC | 10.244.1.10 | 10.244.2.20 |

核心结论：

```text
MAC：每一跳变化
IP：没有 NAT 时端到端不变
```

---

## 24. 为什么 MAC 每一跳会变化？

因为 MAC 只在当前二层链路里有意义。

这条路径里存在多个二层链路：

```text
Pod A eth0 <-> Node1 veth/cni0
Node1 eth0 <-> 物理交换机 <-> Node2 eth0
Node2 cni0/veth <-> Pod B eth0
```

每个链路中的本地交付对象不同：

```text
第一段：Pod A 要交给 Node1 网关
第二段：Node1 要交给 Node2
第三段：Node2 要交给 Pod B
```

所以 MAC 必须变化。

---

## 25. 为什么 IP 通常不变？

因为 IP 表示端到端通信双方。

这个请求的语义是：

```text
Pod A 访问 Pod B
```

所以 IP 层表达为：

```text
10.244.1.10 -> 10.244.2.20
```

中间的 Node1、Node2 只是转发设备，不是最终通信双方。

所以在没有 NAT 的情况下，它们不应该修改源 IP 和目标 IP。

---

## 26. 回包过程

Pod B 返回响应时，方向反过来：

```text
Pod B -> Pod A
```

IP 变成：

```text
src IP = 10.244.2.20
dst IP = 10.244.1.10
```

TCP 变成：

```text
src port = 8080
dst port = 39152
```

回包路径大概是：

```text
Pod B
  ↓
Node2
  ↓
Node1
  ↓
Pod A
```

每一跳仍然会重新封装 Ethernet Header。

核心仍然是：

```text
MAC 逐跳变化；
IP 在没有 NAT 时保持端到端语义。
```

---

## 27. 同节点 Pod 通信场景

再看一个更简单的场景：

```text
Node1:
  Pod A: 10.244.1.10
  Pod B: 10.244.1.20
```

Pod A 访问：

```bash
curl http://10.244.1.20:8080
```

Pod A 路由：

```text
10.244.1.0/24 dev eth0 scope link
default via 10.244.1.1 dev eth0
```

目标：

```text
10.244.1.20
```

匹配直连路由：

```text
10.244.1.0/24 dev eth0 scope link
```

所以 Pod A 认为：

```text
10.244.1.20 就在当前二层链路上。
```

于是它会直接 ARP：

```text
Who has 10.244.1.20?
```

而不是 ARP 网关。

然后发出的帧：

```text
Ethernet:
  src MAC = Pod A MAC
  dst MAC = Pod B MAC

IP:
  src IP = 10.244.1.10
  dst IP = 10.244.1.20
```

路径可能是：

```text
Pod A eth0
  ↓
veth
  ↓
cni0 bridge
  ↓
veth
  ↓
Pod B eth0
```

在同一个二层 bridge 下，bridge 根据 MAC 表转发帧。

---

## 28. 同节点和跨节点的核心区别

### 同节点同网段

```text
Pod A 直接 ARP Pod B
```

因为目标 IP 被认为在本地二层链路上。

```text
dst MAC = Pod B MAC
dst IP  = Pod B IP
```

### 跨节点不同网段

```text
Pod A ARP 网关
Node1 ARP Node2
Node2 ARP Pod B
```

因为目标不在 Pod A 的本地二层链路上。

Pod A 发出时：

```text
dst MAC = 网关 MAC
dst IP  = Pod B IP
```

---

## 29. iptables 在哪一层？

iptables 主要工作在：

```text
L3 / L4
```

也就是：

```text
IP
TCP/UDP port
连接状态 conntrack
```

它常见关心这些字段：

```text
src IP
dst IP
src port
dst port
protocol
conntrack state
mark
```

例如 Kubernetes Service：

```text
Service IP: 10.96.0.10:80
Pod IP:     10.244.2.20:8080
```

iptables 可以做 DNAT：

```text
10.96.0.10:80  ->  10.244.2.20:8080
```

也可以做 SNAT / MASQUERADE：

```text
源 IP 改成宿主机 IP 或其他出口 IP
```

但是 iptables 通常不关心 HTTP 里的：

```text
GET /api/users
User-Agent
Cookie
```

这些是 L7 层内容。

---

## 30. Pod 发出的包和 iptables 链路位置感

当 Pod 发出的包进入宿主机网络栈时，iptables 可以在关键 hook 点处理它：

```text
PREROUTING
INPUT
FORWARD
OUTPUT
POSTROUTING
```

对于 Pod 发往外部或跨节点 Pod 的包，常见路径是：

```text
Pod eth0
  ↓
veth peer
  ↓
宿主机收到包
  ↓
PREROUTING
  ↓
路由判断
  ↓
FORWARD
  ↓
POSTROUTING
  ↓
宿主机 eth0 / vxlan / 其他设备发出
```

iptables 可以在这个过程中做：

```text
DNAT
SNAT / MASQUERADE
filter
mark
conntrack
```

---

## 31. CNI 主要解决哪些层的问题？

CNI 插件本质上是在给容器准备网络环境。

它主要处理：

```text
L2：创建 veth、bridge、设置 MAC、保证 ARP 可达
L3：分配 IP、配置 route、gateway
L4：有些插件配置端口映射、HostPort
iptables：配置 NAT、MASQUERADE、DNAT 等规则
```

经典 bridge CNI 大概做：

```text
1. 创建 veth pair
2. 一端放进 Pod network namespace，命名为 eth0
3. 一端留在宿主机，挂到 cni0 bridge
4. 给 Pod eth0 分配 IP
5. 配置 Pod 内路由
6. 配置宿主机侧路由 / bridge
7. 必要时配置 iptables MASQUERADE
```

所以你之前学过的：

```text
veth + bridge + route + iptables
```

本质就是：

```text
L2 + L3 + NAT/防火墙
```

---

## 32. 不同 CNI 的本质差异

CNI 要保证：

```text
1. Pod 有 eth0
2. Pod 有 IP
3. Pod 有正确路由
4. Pod 能 ARP 到该 ARP 的对象
5. 宿主机知道 Pod 网段怎么转发
6. 跨节点时 Node 之间知道怎么到达对方 Pod 网段
```

不同 CNI 的差异主要在“跨节点如何到达目标 Pod 网段”：

```text
bridge CNI：
  主要解决单机 Pod 二层互通

host-local IPAM：
  负责给 Pod 分配 IP

flannel host-gw：
  用宿主机路由把不同 Node 的 Pod 网段连起来

flannel vxlan：
  用 VXLAN 隧道把跨节点二层帧封装起来

Calico：
  常用三层路由 / BGP 思路分发 Pod 网段路由

Cilium：
  用 eBPF 在内核数据路径上做转发、Service、策略等
```

---

## 33. 快递类比总结

可以把整个网络通信类比成快递：

```text
HTTP 数据：
  快递里面的内容

TCP 端口：
  收件人具体房间号 / 部门号

IP 地址：
  最终收件地址，例如某城市某大楼

MAC 地址：
  当前快递站下一位接手快递的小哥

路由表：
  快递分拣规则，决定下一站去哪里

ARP：
  我知道下一站是谁，但我要问一下它的本地交接编号是多少

veth / bridge / eth0：
  快递传送带、站点、运输车辆

iptables：
  中途根据规则改地址、过滤、打标、记录连接状态
```

---

## 34. 最核心的一句话

> **应用层产生数据，传输层用端口找到进程，网络层用 IP 找到目标主机 / Pod，路由决定下一跳，ARP 找到下一跳 MAC，链路层用 MAC 在当前二层链路里交付。**

对应到 Pod 网络：

```text
curl 只负责生成 HTTP 请求；
TCP 负责把请求交给目标端口；
IP 负责把包送到目标 Pod IP；
route 决定下一跳和出接口；
ARP 找到下一跳 MAC；
Ethernet 把包交给当前链路上的下一跳；
veth / bridge / 宿主机网络继续把包转发出去。
```

---

## 35. 当前阶段必须牢牢记住的结论

```text
1. HTTP 解决“应用想表达什么”
2. TCP/UDP 解决“发给哪个进程”
3. IP 解决“最终发给哪个主机 / Pod”
4. route 解决“下一跳是谁，从哪个接口出去”
5. ARP 解决“下一跳 IP 对应哪个 MAC”
6. Ethernet / MAC 解决“当前二层链路里交给哪个网卡”
7. veth / bridge 是 Linux 中实现容器网络的虚拟二层设备
8. iptables 主要处理 L3/L4：IP、端口、协议、连接状态、NAT
9. MAC 通常逐跳变化
10. 没有 NAT 时，IP 保持端到端不变
```

---

## 36. 下一步

看清单个包的逐跳去向后，可以继续读 [Linux 容器网络：veth、bridge、路由与 iptables](../linux-container-networking/)，观察这些机制如何在单台宿主机上组成完整的数据路径。
