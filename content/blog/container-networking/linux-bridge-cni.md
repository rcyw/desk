---
title: 'Linux Bridge 与 CNI：MAC 学习、FDB 和 ARP 广播'
description: 沿着同节点 Pod 通信的以太网帧，观察 Linux bridge 的 MAC 学习、FDB 查询、ARP 广播与 CNI bridge 插件。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - networking
sources:
  - label: 'Linux Kernel · Ethernet Bridging'
    url: https://docs.kernel.org/networking/bridge.html
  - label: 'iproute2 · bridge(8)'
    url: https://man7.org/linux/man-pages/man8/bridge.8.html
  - label: 'CNI · Specification'
    url: https://www.cni.dev/docs/spec/
  - label: 'CNI Plugins · bridge'
    url: https://www.cni.dev/plugins/current/main/bridge/
  - label: 'Linux man-pages · veth(4)'
    url: https://man7.org/linux/man-pages/man4/veth.4.html
---

> 本文从单节点 Pod 通信切入，解释 Linux bridge 如何学习 MAC、查找 FDB 和转发 ARP 广播，再用命令观察 CNI bridge 插件的行为。整体路径见 [Linux 容器网络：veth、bridge、路由与 iptables](../linux-container-networking/)。

---

## 1. 总体心智模型

前面已经理解了：

```text
route 决定下一跳 IP
ARP 解析下一跳 MAC
iptables 负责 NAT / DNAT / SNAT / MASQUERADE / 过滤
```

本章补上的关键层是：

```text
bridge 根据目的 MAC 决定以太网帧从哪个 port 发出去
```

完整链路可以压缩成：

```text
IP 层：
  route 决定下一跳 IP

ARP 层：
  下一跳 IP -> 下一跳 MAC

Bridge 二层：
  下一跳 MAC -> bridge port / local host stack
```

一句话总结：

> 在 CNI bridge 模型里，Pod 内的 route 决定“问哪个 IP 的 MAC”，ARP 得到“下一跳 MAC”，Linux bridge 的 FDB 决定“这个 MAC 在哪个 veth port 后面”。如果目的 MAC 是 cni0 自己，包就从二层交换路径进入宿主机三层路由路径。

---

## 2. Linux bridge 是什么？

Linux bridge 可以理解成 Linux 内核里的软件二层交换机。

典型 CNI bridge 网络：

```text
                 host network namespace

              +----------------------+
              |        cni0          |
              |   Linux bridge       |
              |  二层交换机 + 本机口  |
              +----+------------+----+
                   |            |
            bridge port    bridge port
              veth-a        veth-b
                   |            |
                   |            |
        +----------+--+     +---+----------+
        |  Pod A ns   |     |   Pod B ns   |
        | eth0        |     | eth0         |
        | 10.244.0.2  |     | 10.244.0.3  |
        +-------------+     +--------------+
```

bridge 处理的是以太网帧：

```text
Ethernet Frame
+----------------+----------------+--------------------+
| dst MAC        | src MAC        | payload            |
| 目的 MAC        | 源 MAC         | ARP / IP / IPv6 ... |
+----------------+----------------+--------------------+
```

所以 bridge 的核心问题不是：

```text
目标 IP 是多少？
```

而是：

```text
目的 MAC 是多少？
这个 MAC 在哪个 port 后面？
```

---

## 3. bridge port 是什么？

bridge port 就是被挂载到 bridge 上的接口。

在 CNI bridge 模型中，通常是 host 端 veth 被挂到 bridge 上：

```bash
ip link set veth-a-host master cni0
ip link set veth-b-host master cni0
```

这表示：

```text
veth-a-host 是 cni0 这台软件交换机上的一个端口
veth-b-host 也是 cni0 这台软件交换机上的一个端口
```

类比物理交换机：

```text
物理交换机:
  port1 ---- server1
  port2 ---- server2

Linux bridge:
  veth-a-host ---- Pod A eth0
  veth-b-host ---- Pod B eth0
```

常用观察命令：

```bash
ip link show type bridge
bridge link show
ip -d link show cni0
```

---

## 4. FDB 是什么？

FDB 是 Forwarding Database，可以理解为 bridge 的 MAC 地址表。

示例：

```text
MAC 地址                         出口 port
------------------------------------------------
aa:aa:aa:aa:aa:aa  ->            veth-a-host
bb:bb:bb:bb:bb:bb  ->            veth-b-host
```

bridge 收到一个以太网帧时，会做两件事：

```text
第一步：看 src MAC
    从哪个 port 收到这个源 MAC，就记录：
    src MAC -> ingress port

第二步：看 dst MAC
    如果 dst MAC 已知，就只转发到对应 port
    如果 dst MAC 未知，就 flooding
    如果 dst MAC 是广播，就 flooding
    如果 dst MAC 是 bridge 自己，就交给 host network stack
```

查看 FDB：

```bash
bridge fdb show br cni0
bridge -s fdb show br cni0
```

FDB 中常见条目类型：

```text
dynamic
  动态学习到的 MAC -> port 映射

permanent / local
  本地接口自身 MAC，或者静态配置项

self
  表示条目属于 bridge 设备自身

master
  表示条目属于 bridge master
```

---

## 5. MAC 学习机制

Linux bridge 会根据收到帧的源 MAC 自动学习。

例如 Pod A 发出一个帧：

```text
src MAC = MAC_A
dst MAC = ff:ff:ff:ff:ff:ff
ingress port = veth-a-host
```

bridge 收到后会学习：

```text
MAC_A -> veth-a-host
```

当 Pod B 回复时：

```text
src MAC = MAC_B
dst MAC = MAC_A
ingress port = veth-b-host
```

bridge 又会学习：

```text
MAC_B -> veth-b-host
```

之后 Pod A 和 Pod B 通信时，bridge 就可以根据 FDB 做已知单播转发。

---

## 6. 广播 flooding

广播帧的目的 MAC 是：

```text
ff:ff:ff:ff:ff:ff
```

ARP Request 就是典型广播帧。

例如 Pod A 想知道 Pod B 的 MAC：

```text
Who has 10.244.0.3? Tell 10.244.0.2
```

以太网帧：

```text
src MAC = MAC_A
dst MAC = ff:ff:ff:ff:ff:ff
```

路径：

```text
Pod A eth0
  |
  | ARP Request
  v
veth-a-host
  |
  v
cni0 bridge
  |
  +--> veth-b-host --> Pod B
  |
  +--> 其他 bridge ports
  |
  +--> local host stack, if relevant
```

注意：

> 广播 flooding 是二层行为，bridge 不需要理解 ARP 的语义，也不需要知道目标 IP 是什么。只要目的 MAC 是广播，就 flood。

---

## 7. 未知单播 flooding

未知单播是指：

```text
dst MAC 是普通单播 MAC
但 bridge 的 FDB 里还不知道这个 MAC 在哪个 port 后面
```

例如：

```text
dst MAC = MAC_B
FDB 中没有 MAC_B -> veth-b-host
```

此时 bridge 不知道应该往哪个 port 发，只能 flood 到除入口 port 以外的其他 port。

路径：

```text
Pod A
  |
  | dst MAC = MAC_B
  v
veth-a-host
  |
  v
cni0 bridge
  |
  +--> veth-b-host  正确目标
  |
  +--> veth-c-host  也会收到，但目的 MAC 不是自己，协议栈通常丢弃
```

为什么平时不容易注意到未知单播 flooding？

因为正常通信前通常会先 ARP：

```text
ARP Request 是广播
ARP Reply 是单播
ARP Reply 回来时 bridge 会顺便学习 MAC_B -> veth-b-host
```

因此真正的数据包通常已经是已知单播。

但有一种情况可能出现未知单播：

```text
Pod A 的 ARP cache 还在
bridge 的 FDB 已经过期
```

这时 Pod A 仍然知道 Pod B 的 MAC，因此不会重新 ARP；但 bridge 不知道 MAC_B 在哪个 port，于是第一个单播帧会被 unknown unicast flooding。

---

## 8. 已知单播转发

当 FDB 已经有记录：

```text
MAC_A -> veth-a-host
MAC_B -> veth-b-host
```

Pod A 发给 Pod B：

```text
Ethernet:
  src MAC = MAC_A
  dst MAC = MAC_B

IP:
  src IP = 10.244.0.2
  dst IP = 10.244.0.3
```

bridge 收到后：

```text
查 FDB:
  MAC_B -> veth-b-host
```

于是只从 `veth-b-host` 发出去，不 flood。

路径：

```text
Pod A eth0
  |
  v
veth-a-host
  |
  v
cni0 bridge
  |
  v
veth-b-host
  |
  v
Pod B eth0
```

---

## 9. ARP Request / Reply 如何经过 bridge？

容器内典型路由：

```bash
default via 10.244.0.1 dev eth0
10.244.0.0/24 dev eth0 scope link
```

### 9.1 Pod A 访问同网段 Pod B

假设：

```text
Pod A: 10.244.0.2
Pod B: 10.244.0.3
Gateway/cni0: 10.244.0.1
```

Pod A 访问 Pod B：

```bash
ping 10.244.0.3
```

路由匹配：

```text
10.244.0.3 命中 10.244.0.0/24 dev eth0 scope link
```

含义：

```text
目标在本地二层链路上
直接 ARP 目标 IP：10.244.0.3
```

ARP Request：

```text
Pod A:
  Who has 10.244.0.3? Tell 10.244.0.2

Ethernet:
  src MAC = MAC_A
  dst MAC = ff:ff:ff:ff:ff:ff
```

路径：

```text
Pod A eth0
  -> veth-a-host
  -> cni0
  -> flooding
      -> veth-b-host -> Pod B
      -> 其他 bridge ports
      -> local host stack
```

bridge 学习：

```text
MAC_A -> veth-a-host
```

Pod B 回复 ARP Reply：

```text
Pod B:
  10.244.0.3 is-at MAC_B

Ethernet:
  src MAC = MAC_B
  dst MAC = MAC_A
```

路径：

```text
Pod B eth0
  -> veth-b-host
  -> cni0
  -> 查 FDB: MAC_A -> veth-a-host
  -> veth-a-host
  -> Pod A eth0
```

bridge 学习：

```text
MAC_B -> veth-b-host
```

之后真正的 ICMP 包：

```text
Ethernet:
  src MAC = MAC_A
  dst MAC = MAC_B

IP:
  src IP = 10.244.0.2
  dst IP = 10.244.0.3
```

bridge 直接已知单播转发：

```text
cni0 查 FDB:
  MAC_B -> veth-b-host
```

---

### 9.2 Pod A 访问外部 IP

假设 Pod A 访问：

```bash
ping 8.8.8.8
```

路由匹配：

```text
8.8.8.8 不属于 10.244.0.0/24
命中 default via 10.244.0.1 dev eth0
```

含义：

```text
最终目标不是本地链路
下一跳是 10.244.0.1
因此 ARP 的不是 8.8.8.8
而是 10.244.0.1
```

ARP Request：

```text
Who has 10.244.0.1? Tell 10.244.0.2

Ethernet:
  src MAC = MAC_A
  dst MAC = ff:ff:ff:ff:ff:ff
```

路径：

```text
Pod A eth0
  -> veth-a-host
  -> cni0
  -> flooding
  -> local host stack
```

因为 `10.244.0.1` 是 `cni0` 自己的 IP，所以 host 会回复：

```text
10.244.0.1 is-at MAC_CNI0
```

之后 Pod A 发真正的数据包：

```text
Ethernet:
  src MAC = MAC_A
  dst MAC = MAC_CNI0

IP:
  src IP = 10.244.0.2
  dst IP = 8.8.8.8
```

这时目的 MAC 是 `cni0` 自己，所以这个帧不会继续被 bridge 转发给某个 Pod，而是进入宿主机协议栈。

路径：

```text
Pod A
  |
  | L2: dst MAC = cni0 MAC
  v
cni0 bridge
  |
  | 命中本机 MAC，交给 host IP stack
  v
host route
  |
  | 可能 SNAT / MASQUERADE
  v
host eth0 / ensXX
  |
  v
外部网络
```

---

## 10. cni0 为什么既是 bridge，又能配置网关 IP？

这是 CNI bridge 里最重要的理解点之一。

`cni0` 有两个身份：

```text
身份一：二层 bridge
  像交换机一样转发 Pod 之间的以太网帧

身份二：宿主机上的三层接口
  可以配置 IP，例如 10.244.0.1/24
  可以作为 Pod 的默认网关
```

在 Linux 中，bridge 本身也是一个 `net_device`，因此可以配置 IP：

```bash
ip addr add 10.244.0.1/24 dev cni0
ip link set cni0 up
```

更准确的结构图：

```text
                         host network namespace

                  +-----------------------------+
                  | host IP stack / route table |
                  +--------------^--------------+
                                 |
                         10.244.0.1/24
                                 |
                         +-------+------+
                         |     cni0     |
                         | Linux bridge |
                         +---+------+---+
                             |      |
                          veth-a  veth-b
                             |      |
                          Pod A   Pod B
```

当 Pod 访问同节点 Pod：

```text
cni0 主要表现为二层交换机
```

当 Pod 访问外部网络：

```text
cni0 先作为二层接收点收到发给网关 MAC 的帧
然后作为三层接口把包交给 host IP stack
```

所以：

```text
同一个 cni0：
  既是 bridge device
  又是 host 上的 L3 gateway interface
```

---

## 11. CNI bridge 插件典型配置

一个典型的 CNI bridge 配置：

```json
{
  "cniVersion": "1.0.0",
  "name": "mynet",
  "type": "bridge",
  "bridge": "cni0",
  "isDefaultGateway": true,
  "forceAddress": false,
  "ipMasq": true,
  "hairpinMode": true,
  "ipam": {
    "type": "host-local",
    "subnet": "10.244.0.0/24"
  }
}
```

关键字段解释：

```text
type: bridge
  使用 CNI bridge 插件

bridge: cni0
  使用或创建名为 cni0 的 Linux bridge

isGateway: true
  给 bridge 配置 IP，让它成为网关

isDefaultGateway: true
  不仅让 bridge 成为网关，还把它配置成容器默认路由

ipMasq: true
  容器访问外部网络时，在宿主机上配置 MASQUERADE

hairpinMode: true
  允许从某个 bridge port 进来的流量再从同一个 port 发出去
  常见于 Service / hairpin 访问场景

ipam:
  IP 地址管理插件
  例如 host-local 负责给 Pod 分配 IP
```

---

## 12. CNI bridge 插件 ADD 工作流程

当 kubelet / container runtime 调用 CNI bridge 插件时，会传入类似环境变量：

```text
CNI_COMMAND=ADD
CNI_CONTAINERID=xxx
CNI_NETNS=/proc/xxx/ns/net
CNI_IFNAME=eth0
```

bridge 插件大致执行：

```text
1. 确保 host netns 中存在 cni0
   如果不存在，则创建 Linux bridge

2. 如果 isGateway / isDefaultGateway 为 true
   给 cni0 配置网关 IP
   例如 10.244.0.1/24

3. 调用 IPAM 插件
   例如 host-local
   分配 Pod IP：
     10.244.0.2/24
   返回 gateway：
     10.244.0.1

4. 创建 veth pair
   host 端：vethxxxx
   container 端：eth0

5. 把 container 端移动到 Pod netns
   ip link set eth0 netns <pod-ns>

6. 把 host 端挂到 cni0
   ip link set vethxxxx master cni0

7. 配置 Pod eth0
   ip addr add 10.244.0.2/24 dev eth0
   ip link set eth0 up

8. 配置 Pod 路由
   ip route add default via 10.244.0.1 dev eth0

9. 如果 ipMasq = true
   在宿主机配置 iptables 或 nftables masquerade 规则

10. 返回 CNI Result
```

---

## 13. 可执行实验：手动模拟 CNI bridge

建议在 Linux VM 或测试环境中执行，不要在生产机器上执行。

### 13.1 清理环境

```bash
sudo ip netns delete ns-a 2>/dev/null || true
sudo ip netns delete ns-b 2>/dev/null || true
sudo ip link delete br-cni0 2>/dev/null || true
```

---

### 13.2 创建 bridge

```bash
sudo ip link add br-cni0 type bridge
sudo ip addr add 10.244.0.1/24 dev br-cni0
sudo ip link set br-cni0 up
```

观察：

```bash
ip addr show br-cni0
ip -d link show br-cni0
```

你会看到它既是 bridge，又有 IP：

```text
br-cni0: <BROADCAST,MULTICAST,UP,LOWER_UP>
    inet 10.244.0.1/24
```

---

### 13.3 创建两个 network namespace

```bash
sudo ip netns add ns-a
sudo ip netns add ns-b
```

创建 veth pair：

```bash
sudo ip link add veth-a-host type veth peer name eth0 netns ns-a
sudo ip link add veth-b-host type veth peer name eth0 netns ns-b
```

把 host 端挂到 bridge：

```bash
sudo ip link set veth-a-host master br-cni0
sudo ip link set veth-b-host master br-cni0

sudo ip link set veth-a-host up
sudo ip link set veth-b-host up
```

配置 namespace 内 eth0：

```bash
sudo ip netns exec ns-a ip addr add 10.244.0.2/24 dev eth0
sudo ip netns exec ns-a ip link set eth0 up
sudo ip netns exec ns-a ip link set lo up

sudo ip netns exec ns-b ip addr add 10.244.0.3/24 dev eth0
sudo ip netns exec ns-b ip link set eth0 up
sudo ip netns exec ns-b ip link set lo up
```

配置默认路由：

```bash
sudo ip netns exec ns-a ip route add default via 10.244.0.1 dev eth0
sudo ip netns exec ns-b ip route add default via 10.244.0.1 dev eth0
```

查看：

```bash
sudo ip netns exec ns-a ip route
sudo ip netns exec ns-b ip route
```

你应该看到：

```text
default via 10.244.0.1 dev eth0
10.244.0.0/24 dev eth0 proto kernel scope link src 10.244.0.2
```

这就和真实 CNI bridge 模型一致。

---

## 14. 实验一：观察 bridge port

执行：

```bash
bridge link show
```

你会看到类似：

```text
veth-a-host master br-cni0 state forwarding
veth-b-host master br-cni0 state forwarding
```

含义：

```text
veth-a-host 是 br-cni0 的一个 port
veth-b-host 是 br-cni0 的一个 port
```

---

## 15. 实验二：观察 ARP 广播 flooding

清理 ARP cache：

```bash
sudo ip netns exec ns-a ip neigh flush all
sudo ip netns exec ns-b ip neigh flush all
```

终端 1 抓 ARP：

```bash
sudo tcpdump -eni br-cni0 arp
```

终端 2 执行：

```bash
sudo ip netns exec ns-a ping -c 1 10.244.0.3
```

你应该看到：

```text
ARP, Request who-has 10.244.0.3 tell 10.244.0.2
ARP, Reply 10.244.0.3 is-at <MAC_B>
```

解释：

```text
Pod A 要访问 10.244.0.3
命中 10.244.0.0/24 scope link
所以 ARP 10.244.0.3

ARP Request 是广播
bridge flooding 到其他 port

Pod B 收到后 reply
ARP Reply 是单播
bridge 根据 FDB 转回 veth-a-host
```

查看 FDB：

```bash
bridge fdb show br br-cni0
```

你应该可以看到 ns-a / ns-b 对应 MAC 被学习到了。

---

## 16. 实验三：观察访问网关 cni0

清理 ns-a 的邻居表：

```bash
sudo ip netns exec ns-a ip neigh flush all
```

抓 ARP：

```bash
sudo tcpdump -eni br-cni0 arp
```

执行：

```bash
sudo ip netns exec ns-a ping -c 1 10.244.0.1
```

你应该看到：

```text
ARP, Request who-has 10.244.0.1 tell 10.244.0.2
ARP, Reply 10.244.0.1 is-at <MAC_BR_CNI0>
```

重点：

```text
10.244.0.1 不是某个 Pod 的 IP
它是 br-cni0 这个 bridge device 自己的 IP

所以 ARP Request 虽然经过 bridge flooding
但最终由宿主机协议栈代表 br-cni0 回答
```

查看 ns-a 的邻居表：

```bash
sudo ip netns exec ns-a ip neigh show
```

你会看到：

```text
10.244.0.1 dev eth0 lladdr <MAC_BR_CNI0> REACHABLE
```

---

## 17. 实验四：Pod 访问外部网络路径

开启宿主机转发：

```bash
sudo sysctl -w net.ipv4.ip_forward=1
```

添加 MASQUERADE：

```bash
sudo iptables -t nat -A POSTROUTING -s 10.244.0.0/24 ! -o br-cni0 -j MASQUERADE
```

然后在 ns-a 中访问外部：

```bash
sudo ip netns exec ns-a ping -c 3 8.8.8.8
```

如果测试 VM 本身可以访问外网，这里应该能通。

路径：

```text
ns-a eth0
  |
  | dst IP = 8.8.8.8
  | dst MAC = br-cni0 MAC
  v
br-cni0
  |
  | 交给 host IP stack
  v
host route
  |
  | POSTROUTING MASQUERADE
  v
host 外网网卡
```

可以同时抓两个点：

```bash
sudo tcpdump -eni br-cni0 icmp
sudo tcpdump -eni eth0 icmp
```

如果宿主机外网网卡不是 `eth0`，先执行：

```bash
ip route get 8.8.8.8
```

看实际出口接口。

---

## 18. 实验五：观察未知单播 flooding

这个实验用于证明：

```text
ARP cache 和 bridge FDB 是两套独立缓存
```

创建第三个 namespace：

```bash
sudo ip netns add ns-c
sudo ip link add veth-c-host type veth peer name eth0 netns ns-c
sudo ip link set veth-c-host master br-cni0
sudo ip link set veth-c-host up
sudo ip netns exec ns-c ip addr add 10.244.0.4/24 dev eth0
sudo ip netns exec ns-c ip link set eth0 up
sudo ip netns exec ns-c ip link set lo up
```

获取 ns-b 的 MAC：

```bash
MAC_B=$(sudo ip netns exec ns-b cat /sys/class/net/eth0/address)
echo $MAC_B
```

在 ns-a 里手动写死 10.244.0.3 的邻居项：

```bash
sudo ip netns exec ns-a ip neigh replace 10.244.0.3 lladdr $MAC_B dev eth0 nud permanent
```

清除 bridge 在目标端口上学到的动态 FDB 条目：

```bash
sudo bridge fdb flush dev veth-b-host master dynamic
```

在 ns-c 中抓包：

```bash
sudo ip netns exec ns-c tcpdump -eni eth0 icmp
```

然后 ns-a ping ns-b：

```bash
sudo ip netns exec ns-a ping -c 1 10.244.0.3
```

如果环境支持，可能会在 ns-c 看到目的 MAC 不是自己的 ICMP 帧。

这说明：

```text
ns-a 知道 10.244.0.3 的 MAC
所以它不需要 ARP

但 bridge 不知道 MAC_B 在哪个 port
所以第一个单播帧被 unknown unicast flooding
```

之后一旦 ns-b 有回包，bridge 学习到：

```text
MAC_B -> veth-b-host
```

再发就会变成已知单播。

---

## 19. 四类典型包路径总结

### 19.1 Pod A 访问同节点 Pod B

```text
Pod A route:
  10.244.0.3 -> scope link

Pod A ARP:
  who-has 10.244.0.3

bridge:
  ARP Request broadcast flooding
  ARP Reply 学习 MAC_B
  后续已知单播转发
```

路径：

```text
Pod A eth0
  -> veth-a-host
  -> cni0
  -> veth-b-host
  -> Pod B eth0
```

---

### 19.2 Pod A 访问网关 10.244.0.1

```text
Pod A ARP:
  who-has 10.244.0.1

bridge:
  收到广播
  交给本机协议栈

host:
  br-cni0 回 ARP Reply
```

路径：

```text
Pod A eth0
  -> veth-a-host
  -> cni0
  -> host local stack
```

---

### 19.3 Pod A 访问外部 IP

```text
Pod A route:
  default via 10.244.0.1

Pod A ARP:
  who-has 10.244.0.1

Pod A data packet:
  dst IP = 外部 IP
  dst MAC = br-cni0 MAC

host:
  收到发给 br-cni0 MAC 的帧
  做三层路由
  可能做 MASQUERADE
```

路径：

```text
Pod A
  -> veth-a-host
  -> cni0
  -> host IP stack
  -> host 外网网卡
  -> 外部网络
```

---

### 19.4 Pod A 访问跨节点 Pod

这取决于具体 CNI 实现。

如果是简单 bridge + host route 模式：

```text
Pod A:
  目标 Pod IP 不在本机 10.244.0.0/24
  走 default gateway cni0

host:
  查路由表
  根据目标 PodCIDR 找到对端 Node
  可能直接路由
  可能 overlay 封装
  可能 BGP
```

所以跨节点时，`cni0` 只是本节点 Pod 进入宿主机三层网络的入口。

---

## 20. 三张核心表

### 20.1 路由决定 ARP 谁

```text
目标 IP                 命中路由                         ARP 谁
---------------------------------------------------------------------------
10.244.0.3              10.244.0.0/24 scope link          ARP 10.244.0.3
8.8.8.8                 default via 10.244.0.1            ARP 10.244.0.1
```

---

### 20.2 ARP 决定以太网目的 MAC

```text
ARP 结果                         以太网 dst MAC
--------------------------------------------------------
10.244.0.3 is-at MAC_B           dst MAC = MAC_B
10.244.0.1 is-at MAC_CNI0        dst MAC = MAC_CNI0
```

---

### 20.3 bridge 根据目的 MAC 决定转发动作

```text
dst MAC                           bridge 动作
--------------------------------------------------------------
ff:ff:ff:ff:ff:ff                 广播 flooding
未知单播 MAC                       unknown unicast flooding
已知 Pod MAC                       转发到对应 veth port
cni0 自己的 MAC                    交给 host network stack
```

最终总模型：

```
IP 层：
  route 决定下一跳 IP

ARP 层：
  下一跳 IP -> 下一跳 MAC

Bridge 二层：
  下一跳 MAC -> bridge port / local host stack
```

一句话总结：

> 在 CNI bridge 模型里，Pod 内的 route 决定“问哪个 IP 的 MAC”，ARP 得到“下一跳 MAC”，Linux bridge 的 FDB 决定“这个 MAC 在哪个 veth port 后面”。如果目的 MAC 是 cni0 自己，包就从二层交换路径进入宿主机三层路由路径。

---

## 21. 下一步

在 [跨节点 Pod 网络：直接路由、VXLAN 与 Calico BGP](../cross-node-pod-networking/) 中继续跟踪 Pod A 访问另一节点上的 Pod B，观察直接路由和 VXLAN 两种路径如何把包送到目标节点。
