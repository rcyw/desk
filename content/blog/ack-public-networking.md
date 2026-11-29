---
title: '阿里云公网网络与 ACK：公网出入口、NAT 和负载均衡'
description: 追踪公网流量进出 ACK 的路径，理解 EIP、NAT 网关、负载均衡与安全控制如何影响转发和客户端源地址。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - networking
sources:
  - label: '阿里云 EIP 文档'
    url: https://help.aliyun.com/zh/eip/elastic-ip-address
  - label: '阿里云 EIP 网卡可见模式'
    url: https://help.aliyun.com/zh/cadt/user-guide/eip-nic-visibility-mode
  - label: '阿里云公网 NAT 网关 SNAT 与 DNAT'
    url: https://help.aliyun.com/zh/nat-gateway/user-guide/use-internet-nat-gateway-for-public-network-access
  - label: '阿里云 SLB 产品概览'
    url: https://help.aliyun.com/zh/slb/product-overview/slb-overview
  - label: '阿里云 ALB 产品概览'
    url: https://help.aliyun.com/zh/slb/application-load-balancer/what-is-alb
  - label: 'ACK 使用 ALB Ingress 暴露服务'
    url: https://help.aliyun.com/zh/slb/application-load-balancer/use-cases/use-an-alb-ingress-to-expose-services-in-an-ack-cluster
  - label: 'ACK ALB Ingress 配置字典'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/alb-ingress-configuration-dictionary
  - label: 'ACK NLB Service 配置'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/configure-nlb-instances-by-using-annotations
  - label: 'ACK CLB Service Annotation'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/add-annotations-to-the-yaml-file-of-a-service-to-configure-clb-instances
  - label: 'ACK Service 管理与 externalTrafficPolicy'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/service-management/
  - label: 'ACK Terway ENI-Trunking'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/ack-network-fabric-terway-eni-trunking
  - label: '阿里云网络 ACL'
    url: https://help.aliyun.com/zh/vpc/network-acl-overview
  - label: '阿里云云防火墙功能'
    url: https://www.alibabacloud.com/help/zh/cloud-firewall/cloudfirewall/functions-and-features
  - label: '阿里云 NAT 边界防火墙'
    url: https://help.aliyun.com/zh/cloud-firewall/cloudfirewall/nat-firewalls
  - label: '阿里云 CDN 快速接入'
    url: https://help.aliyun.com/zh/cdn/getting-started/quick-access-to-alibaba-cloud-cdn
  - label: '阿里云 WAF 接入概览'
    url: https://help.aliyun.com/zh/waf/web-application-firewall-3-0/overview-8
  - label: '阿里云 SSL 证书'
    url: https://help.aliyun.com/zh/ssl-certificate/what-is-an-ssl-certificate
  - label: '阿里云 PrivateLink'
    url: https://cn.aliyun.com/product/privatelink
  - label: 'RFC 5737 · IPv4 Address Blocks Reserved for Documentation'
    url: https://www.rfc-editor.org/rfc/rfc5737.html
---

> 本文从包路径出发，介绍公网请求如何到达 ACK 中的服务，以及 Pod 如何访问公网。沿途标出 EIP、NAT 网关、负载均衡和安全控制的作用，并说明源地址在哪一段发生变化。

> 关于集群内的 VPC、Flannel、Terway 和 Service 转发，见 [阿里云 ACK 集群网络：从 VPC、CNI 到 Service 包路径](../ack-cluster-networking/)。

> 示例中的公网 IP 采用 RFC 5737 文档地址。具体转发行为取决于地域、产品和 ACK 插件版本，以及集群配置。

## 1. 整体心智模型

云厂商公网网络可以类比 Linux 网络：

| Linux / Kubernetes 概念 | 云厂商概念 | 本质 |
| --- | --- | --- |
| `eth0` 私网 IP | ECS 主私网 IP / ENI IP | 云上机器真实三层地址 |
| `ip route` | VPC 路由表 | 决定包的下一跳 |
| `iptables -t nat SNAT` | NAT Gateway SNAT | 私网访问公网时改源 IP |
| `iptables -t nat DNAT` | NAT Gateway DNAT / EIP 映射 / SLB 转发 | 公网访问私网服务时改目的 IP 或代理转发 |
| `conntrack` | NAT / SLB / 网关会话表 | 记录五元组映射，用于回包还原 |
| `iptables filter` | 安全组 / NACL / 云防火墙 | 访问控制 |
| Nginx / Envoy | ALB / WAF / CDN | 七层代理、TLS、Header、路由、防护 |
| LVS / 四层转发 | CLB / NLB | TCP/UDP 层负载均衡 |

一句话：

> **VPC 是云上的三层私有网络；vSwitch 是子网；ECS / ACK Node / Pod 是端点；路由表决定下一跳；EIP / NAT Gateway / SLB / WAF / CDN 是云厂商托管的公网边界设备；安全组 / NACL / 云防火墙是不同层级的过滤器。**

---

## 2. 公网 IP、EIP、私网 IP

### 2.1 私网 IP

私网 IP 是 ECS、ENI、Pod、Node 在 VPC 里的真实地址。

示例：

```text
ECS eth0: 192.168.1.100
ACK Node: 192.168.1.10
Pod IP:   10.244.1.23   # Flannel 场景
Pod IP:   192.168.2.23  # Terway ENI 场景
```

它类似 Linux 机器上通过 `ip addr show eth0` 看到的地址。

VPC 内通信、SLB 回源、NAT 回包，最终都要落到这些私网 IP 上。

---

### 2.2 公网 IP / EIP

公网 IP 是 Internet 可路由地址。

但注意：

> **公网 IP 不一定真的配置在 ECS 的 Linux 网卡里。**

常见情况下：

```text
公网用户访问 EIP: 198.51.100.10
云网络边界做 DNAT / 映射
最终到 ECS 私网 IP: 192.168.1.100
```

所以 ECS 内执行：

```bash
ip addr
```

通常只看到：

```text
192.168.1.100
```

而不是：

```text
198.51.100.10
```

这和 Linux 上做如下 NAT 很像：

```bash
iptables -t nat -A PREROUTING -d 198.51.100.10 -j DNAT --to 192.168.1.100
iptables -t nat -A POSTROUTING -s 192.168.1.100 -j SNAT --to 198.51.100.10
```

云厂商只是把这个 NAT / 映射能力托管化、产品化了。

---

### 2.3 EIP 网卡可见模式

阿里云也有 EIP 网卡可见模式。这个模式下，EIP 可以以操作系统内可见的方式绑定到辅助 ENI 上，EIP 会替换辅助 ENI 原有私网 IP，使 ECS 内通过 `ifconfig` 或 `ip addr show` 可以直接看到该 EIP。

但这个模式不是默认主流模型，并且有适用限制。大多数情况下，仍应按“公网 IP 在云边界，ECS 内部主要看到私网 IP”的模型理解。

---

## 3. 公网入口路径总览

公网入口解决的问题是：

> **公网用户如何访问 VPC 内的 ECS / ACK Node / Pod / Service？**

总路径：

```text
公网用户
  |
  | DNS 解析域名
  v
DNS
  |
  | A / CNAME
  v
CDN，可选
  |
  v
WAF，可选
  |
  v
公网入口组件
  |  EIP / NAT Gateway DNAT / CLB / NLB / ALB
  v
VPC 内资源
  |
  v
ECS / ACK Node / Pod
```

公网入口组件常见几类：

| 入口方式         | 主要层次        | 典型用途                                |
| ---------------- | --------------- | --------------------------------------- |
| ECS 绑定 EIP     | 三/四层映射     | 单机公网暴露                            |
| NAT Gateway DNAT | 三/四层端口映射 | 公网 EIP 映射到 VPC 内 ECS              |
| CLB              | 四层 + 基础七层 | 传统负载均衡，老系统常见                |
| NLB              | 四层            | TCP / UDP / 长连接 / 高并发             |
| ALB              | 七层            | HTTP / HTTPS / Ingress / Host/Path 路由 |
| CDN              | 七层缓存        | 静态资源、边缘加速                      |
| WAF              | 七层安全        | Web 攻击防护                            |

---

### 3.1 公网用户 -> ECS EIP -> ECS 服务

示例：

```text
Client: 203.0.113.10:50000
  |
  | dst = 198.51.100.10:80
  v
阿里云公网边界 / EIP 映射
  |
  | DNAT:
  | dst 198.51.100.10:80 -> 192.168.1.100:80
  v
ECS eth0: 192.168.1.100:80
```

包变化：

```text
进入云之前:
src = 203.0.113.10:50000
dst = 198.51.100.10:80

进入 ECS 前:
src = 203.0.113.10:50000
dst = 192.168.1.100:80
```

心智模型：

```text
EIP 是公网门牌号
ECS 私网 IP 是真实房间号
云边界做 DNAT，把门牌号翻译成房间号
```

---

### 3.2 公网用户 -> 公网 CLB / NLB -> ECS / ACK Service

四层入口：

```text
Client
  |
  | dst = 公网 CLB/NLB IP:80
  v
公网 CLB / NLB
  |
  | 负载均衡选择后端
  v
ECS / ACK Node / Pod
```

可能的包变化：

```text
Client -> LB:
src = 203.0.113.10:50000
dst = 198.51.100.10:80

LB -> Backend:
src = 203.0.113.10:50000 或 LB 侧地址
dst = 192.168.1.100:8080
```

四层 LB 是否保留源 IP，取决于产品能力、监听协议、后端挂载方式、`externalTrafficPolicy`、Proxy Protocol 等。

---

### 3.3 公网用户 -> ALB -> ACK Ingress / Service / Pod

七层入口：

```text
Client
  |
  | HTTPS 请求: Host = api.example.com
  v
公网 ALB
  |
  | TLS 终止
  | HTTP 解析
  | Host / Path / Header 路由
  v
ACK Node / Pod
```

ALB 更像云厂商托管的 Nginx / Envoy / Ingress Gateway。

它不是简单 DNAT，而是七层代理：

```text
ALB 接收 TCP/TLS/HTTP 请求
解析 Host / Path / Header
选择后端服务器组
重新向后端发起连接
```

所以后端看到的 TCP 源 IP 往往是 ALB 侧地址，真实客户端 IP 通常通过 HTTP Header 传递：

```http
X-Forwarded-For: 203.0.113.10
X-Forwarded-Proto: https
X-Forwarded-Host: api.example.com
```

---

## 4. 公网出口路径总览

公网出口解决的问题是：

> **VPC 内无公网 IP 的 ECS / ACK Node / Pod 如何访问 Internet？**

总路径：

```text
Pod / ECS
  |
  | dst = 公网 IP
  v
CNI / Node / ENI
  |
  v
VPC 路由表
  |
  | 0.0.0.0/0 下一跳
  v
NAT Gateway / EIP / 云防火墙
  |
  | SNAT: 私网 IP -> 公网 EIP
  v
Internet
```

公网出口中最关键的是：

```text
谁做 SNAT？
SNAT 前源 IP 是 Pod IP、Node IP，还是 ECS 私网 IP？
SNAT 后公网服务看到的是哪个 EIP？
回包如何根据会话表还原？
```

---

### 4.1 ECS 绑定 EIP，直接访问公网

```text
ECS 192.168.1.100
  |
  | curl https://ifconfig.me
  v
云网络 EIP 映射
  |
  | SNAT:
  | src 192.168.1.100 -> 198.51.100.10
  v
Internet
```

包变化：

```text
ECS 发出:
src = 192.168.1.100:40000
dst = 192.0.2.53:443

出公网后:
src = 198.51.100.10:xxxxx
dst = 192.0.2.53:443
```

回包：

```text
Internet 返回:
src = 192.0.2.53:443
dst = 198.51.100.10:xxxxx

云边界根据会话表还原:
src = 192.0.2.53:443
dst = 192.168.1.100:40000
```

---

### 4.2 无公网 IP 的 ECS / ACK Node 通过 NAT Gateway 访问公网

```text
ECS / ACK Node / Pod
  |
  | 1. 目的 IP 是公网
  v
VPC 路由表
  |
  | 2. 0.0.0.0/0 下一跳 = NAT Gateway
  v
NAT Gateway
  |
  | 3. SNAT: 私网 IP -> NAT 绑定的 EIP
  v
Internet
```

示例：

```text
ECS: 192.168.1.100
NAT EIP: 198.51.100.10
公网目标: 192.0.2.53:443
```

出方向：

```text
ECS 发包:
src = 192.168.1.100:40000
dst = 192.0.2.53:443

VPC 路由:
0.0.0.0/0 -> NAT Gateway

NAT Gateway SNAT 后:
src = 198.51.100.10:62001
dst = 192.0.2.53:443
```

回方向：

```text
公网返回:
src = 192.0.2.53:443
dst = 198.51.100.10:62001

NAT Gateway 查会话表:
198.51.100.10:62001 -> 192.168.1.100:40000

还原后:
src = 192.0.2.53:443
dst = 192.168.1.100:40000
```

关键点：

```text
NAT Gateway 不会凭空接管所有公网流量
必须有 VPC 路由表把公网目的流量导向 NAT Gateway
```

---

## 5. NAT Gateway：SNAT 与 DNAT

NAT Gateway 本质上是云厂商托管的 NAT 设备，核心能力包括：

```text
SNAT：私网访问公网，改源 IP
DNAT：公网访问私网，改目的 IP
conntrack / session table：记录映射关系，保证回包还原
```

---

### 5.1 SNAT：私网访问公网

```text
私网 ECS / Pod
  -> NAT Gateway
  -> Internet
```

地址变化：

```text
SNAT 前:
src = 192.168.1.100:40000
dst = 192.0.2.53:443

SNAT 后:
src = 198.51.100.10:62001
dst = 192.0.2.53:443
```

类比 Linux：

```bash
iptables -t nat -A POSTROUTING -s 192.168.0.0/16 -j SNAT --to-source 198.51.100.10
```

---

### 5.2 DNAT：公网访问私网服务

```text
公网用户
  |
  | dst = NAT EIP:8080
  v
NAT Gateway
  |
  | DNAT:
  | dst NAT EIP:8080 -> ECS 192.168.1.100:80
  v
ECS
```

地址变化：

```text
公网进入:
src = 203.0.113.10:50000
dst = 198.51.100.10:8080

DNAT 后:
src = 203.0.113.10:50000
dst = 192.168.1.100:80
```

回包：

```text
ECS 返回:
src = 192.168.1.100:80
dst = 203.0.113.10:50000

NAT Gateway 还原:
src = 198.51.100.10:8080
dst = 203.0.113.10:50000
```

---

## 6. DNS、域名、证书、CDN、WAF

### 6.1 DNS 与域名解析

DNS 不转发业务包，它只负责把域名解析为入口地址。

常见记录：

```text
A 记录：域名 -> IPv4 地址
CNAME：域名 -> 另一个域名
```

例如：

```text
api.example.com
  CNAME -> xxx.alb.aliyuncs.com
  A     -> 198.51.100.10
```

---

### 6.2 证书与 TLS 终止

HTTPS 链路可能有多段：

```text
Client --HTTPS--> CDN
CDN    --HTTPS/HTTP--> WAF
WAF    --HTTPS/HTTP--> ALB
ALB    --HTTP/HTTPS--> 后端
```

每一段都可能独立终止 TLS。

证书放在哪里，取决于哪一层负责和客户端建立 HTTPS：

| TLS 终止位置  | 证书配置位置                      |
| ------------- | --------------------------------- |
| CDN           | CDN 证书配置                      |
| WAF           | WAF 证书配置                      |
| ALB           | ALB Listener 证书配置             |
| Nginx Ingress | Nginx Ingress / Kubernetes Secret |
| 应用 Pod      | 应用自身                          |

---

### 6.3 CDN

CDN 的核心作用是边缘缓存和加速。

```text
用户访问域名
  -> DNS CNAME 到 CDN 加速域名
  -> 用户连接最近 CDN 节点
  -> CDN 命中缓存直接返回
  -> 未命中则回源
```

典型路径：

```text
Client
  -> CDN Edge
  -> WAF / ALB / 源站
```

如果命中缓存，流量不会进入源站。

---

### 6.4 WAF

WAF 是 Web 应用防火墙，工作在 HTTP / HTTPS 七层。

它关心：

```text
Host
URL
Header
Cookie
Body
SQL 注入
XSS
CC 攻击
Bot
API 风险
```

它不适合用来理解通用 TCP 防火墙，例如 Redis、MySQL、MQTT、SSH 这类流量。

典型路径：

```text
Client
  -> CDN，可选
  -> WAF
  -> ALB / CLB / 源站
  -> ACK Pod / ECS
```

---

## 7. 安全组、NACL、云防火墙、WAF 的分层位置

可以按层级记：

```text
WAF：HTTP/HTTPS 七层应用防火墙
云防火墙：云边界 / NAT 边界 / VPC 边界 / 主机边界的集中安全控制
NACL：vSwitch 子网级无状态 ACL
安全组：ECS / ENI 级有状态防火墙
OS iptables：实例内部防火墙
```

---

### 7.1 安全组

作用点：

```text
ECS / ENI 级别
```

特点：

```text
有状态
控制入方向和出方向
同时控制公网和内网流量
```

类比：

```text
云厂商托管版 iptables filter
但它在 ECS 外面、VPC 虚拟网络层生效
```

典型用途：

```text
限制谁能访问 ECS 的 22 / 80 / 443 / 3306
限制 ECS 能访问哪些目的地
```

---

### 7.2 NACL

作用点：

```text
vSwitch / 子网级别
```

特点：

```text
无状态
入方向允许了，出方向回包也要显式允许
```

类比：

```text
安全组更像 stateful iptables:
-m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

NACL 更像纯静态 ACL:
入方向和出方向都要分别写
```

如果入方向允许：

```text
203.0.113.10:50000 -> 192.168.1.10:443
```

出方向也要允许回包：

```text
192.168.1.10:443 -> 203.0.113.10:50000
```

---

### 7.3 云防火墙

云防火墙是集中式云上流量安全控制面。

常见边界：

```text
互联网边界：公网资产入向 / 出向
NAT 边界：私网资源经 NAT Gateway 访问公网
VPC 边界：VPC 与 VPC、本地 IDC、三方云之间
主机边界：ECS 之间
```

NAT 边界防火墙路径：

```text
ECS / Pod
  -> VPC 路由
  -> 云防火墙 ENI / NAT 边界防火墙
  -> NAT Gateway
  -> EIP
  -> Internet
```

它很像 Linux 里把默认路由先导到一台防火墙网关，再由防火墙转发到 NAT 网关。

---

### 7.4 WAF

WAF 工作在七层：

```text
HTTP / HTTPS
```

它拦截的是：

```text
Web 攻击
恶意 URL
异常 Header
SQLi
XSS
CC
Bot
```

它和安全组 / NACL / 云防火墙不是同一层东西。

---

## 8. PrivateLink：不走公网的私有服务入口

PrivateLink 解决的问题是：

> **我想访问另一个 VPC / 云服务 / 伙伴服务，但不想经过公网，也不想做复杂 VPC 对等、CEN、路由打通。**

路径：

```text
消费者 VPC
  -> 终端节点 ENI 私网 IP
  -> 阿里云私有网络
  -> 服务提供方服务
```

PrivateLink 不是普通三层互通。

VPC Peering / CEN 更像：

```text
两张网络路由打通
A 网段能路由到 B 网段
```

PrivateLink 更像：

```text
只暴露一个服务入口
消费者只能访问这个服务
不获得整个服务方 VPC 的路由可达性
```

心智模型：

```text
PrivateLink = 私网版“服务入口”
```

---

## 9. ACK 公网入口路径一：ALB -> NodePort -> kube-proxy -> Pod

这个模型适合 Flannel 或后端通过 NodePort 暴露的场景。

### 9.1 控制面发生什么？

你创建 Kubernetes Ingress：

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: api
spec:
  ingressClassName: alb
  rules:
    - host: api.example.com
      http:
        paths:
          - path: /v1
            pathType: Prefix
            backend:
              service:
                name: api-svc
                port:
                  number: 80
```

云上真正生成：

```text
Ingress
  -> ALB Ingress Controller 监听到
  -> AlbConfig
  -> ALB 实例
  -> Listener 监听端口，例如 80 / 443
  -> 转发规则，例如 Host=api.example.com && Path=/v1
  -> 后端服务器组
  -> NodePort / Pod IP / ECS 后端
```

类比：

```text
你写的是 Service
真正转发靠 kube-proxy iptables / IPVS

你写的是 Ingress
真正公网入口靠 ALB
```

---

### 9.2 假设地址

```text
Client 公网 IP:      203.0.113.10
ALB 公网地址:        198.51.100.10
ALB VPC 内部地址:    192.168.1.200
ACK Node IP:         192.168.1.10
NodePort:            32080
Service ClusterIP:   172.16.0.88
Pod IP:              10.244.1.23
Pod Port:            8080
```

---

### 9.3 Client -> ALB

```text
src = 203.0.113.10:50000
dst = 198.51.100.10:443
Host = api.example.com
Path = /v1/users
```

如果 ALB 做 HTTPS 终止：

```text
Client --HTTPS--> ALB
ALB --HTTP/HTTPS--> 后端
```

ALB 不是简单 DNAT，而是七层代理：

```text
ALB 接收 TCP/TLS/HTTP 请求
解析 Host / Path / Header
选择后端服务器组
重新向后端发起连接
```

---

### 9.4 ALB -> ACK Node NodePort

ALB 选中一个后端 Node：

```text
src = 192.168.1.200:随机端口
dst = 192.168.1.10:32080
```

Node 收到 NodePort 流量后：

```text
PREROUTING
  -> KUBE-SERVICES
  -> KUBE-NODEPORTS
  -> KUBE-SVC-xxxx
  -> KUBE-SEP-yyyy
  -> DNAT 到 PodIP:targetPort
```

DNAT 前后：

```text
进入 Node 时:
src = 192.168.1.200:随机端口
dst = 192.168.1.10:32080

kube-proxy DNAT 后:
src = 192.168.1.200:随机端口
dst = 10.244.1.23:8080
```

如果 Pod 在本节点：

```text
Node eth0
  -> iptables DNAT
  -> cni0 / veth
  -> Pod eth0
```

如果 Pod 在其他节点：

```text
Node1 eth0
  -> iptables DNAT 到远端 PodIP
  -> Flannel / VPC 路由 / 跨节点路径
  -> Node2
  -> Pod
```

这里是否 MASQUERADE，要看 kube-proxy、`externalTrafficPolicy`、Pod 是否在本节点、CNI 以及云上路由能力。

---

### 9.5 Pod 看到的源 IP

在 ALB 七层代理下，Pod 的 TCP 源地址通常不是公网用户 IP，而是 ALB 或负载均衡侧地址。

应用要看真实用户 IP，一般看：

```http
X-Forwarded-For: 203.0.113.10
X-Forwarded-Proto: https
X-Forwarded-Host: api.example.com
```

记住：

```text
四层源 IP：Pod 看到的是 ALB
七层真实用户 IP：看 X-Forwarded-For
```

---

## 10. ACK 公网入口路径二：ALB -> Pod IP

在 Terway 场景下，Pod IP 更接近 VPC 内真实可路由地址。

此时 ALB 后端可以更接近直接挂 Pod IP，而不是只能挂 NodePort。

### 10.1 假设地址

```text
Client:       203.0.113.10
ALB:          198.51.100.10 / 192.168.1.200
Pod IP:       192.168.2.23
Pod Port:     8080
```

注意这里 Pod IP 假设是 VPC 可路由地址，而不是 Flannel overlay 地址。

---

### 10.2 包路径

```text
Client
  -> ALB 公网地址
  -> ALB 七层转发
  -> Pod IP:8080
```

地址变化：

```text
Client -> ALB:
src = 203.0.113.10:50000
dst = 198.51.100.10:443

ALB -> Pod:
src = 192.168.1.200:随机端口
dst = 192.168.2.23:8080
```

这里通常不会走经典 NodePort 链路：

```text
KUBE-NODEPORTS
KUBE-SVC
KUBE-SEP
```

但这不代表完全不经过 Node OS。

Terway ENI-Trunking 数据链路里，Pod 仍然会和宿主机上的 veth pair、Trunk ENI / Member ENI、VLAN ID、VPC 路由产生关系。

心智模型：

```text
ALB 直接选 Pod IP
但 Pod IP 落地仍然需要 Terway 数据面把包送进 Pod netns
```

---

## 11. ACK 公网出口路径一：Flannel Pod -> Node SNAT -> NAT Gateway -> Internet

Flannel / overlay 场景下，Pod 出公网经常有两层 NAT：

```text
Pod IP -> Node IP
Node IP -> NAT EIP
```

### 11.1 假设地址

```text
Pod IP:       10.244.1.23
Node IP:      192.168.1.10
NAT EIP:      198.51.100.10
公网目标:     192.0.2.53:443
```

---

### 11.2 Pod 发包

Pod 内：

```text
src = 10.244.1.23:40000
dst = 192.0.2.53:443
```

Pod 路由：

```text
default via 某个容器网关 dev eth0
```

包离开 Pod：

```text
Pod eth0
  -> veth
  -> Node cni0 / flannel / host network
```

---

### 11.3 Node 上可能做第一次 SNAT

很多 CNI / kube-proxy 场景里，Pod 访问集群外地址会在 Node 上被 MASQUERADE：

```text
SNAT:
src 10.244.1.23 -> 192.168.1.10
```

变成：

```text
src = 192.168.1.10:随机端口
dst = 192.0.2.53:443
```

类比：

```bash
iptables -t nat -A POSTROUTING -s 10.244.0.0/16 ! -d 10.244.0.0/16 -j MASQUERADE
```

---

### 11.4 VPC 路由表把流量送到 NAT Gateway

Node 发出的公网目的流量：

```text
src = 192.168.1.10
dst = 192.0.2.53
```

命中 VPC 路由表：

```text
0.0.0.0/0 -> NAT Gateway
```

---

### 11.5 NAT Gateway 做第二次 SNAT

```text
SNAT:
src 192.168.1.10:40000
  -> 198.51.100.10:62001
```

出公网后：

```text
src = 198.51.100.10:62001
dst = 192.0.2.53:443
```

公网服务看到的源 IP 是 NAT Gateway 绑定的 EIP。

---

### 11.6 回包路径

公网服务返回：

```text
src = 192.0.2.53:443
dst = 198.51.100.10:62001
```

NAT Gateway 查自己的会话表：

```text
198.51.100.10:62001 -> 192.168.1.10:40000
```

还原后送回 Node：

```text
src = 192.0.2.53:443
dst = 192.168.1.10:40000
```

Node 再查自己的 conntrack：

```text
192.168.1.10:40000 -> 10.244.1.23:40000
```

最终回到 Pod：

```text
src = 192.0.2.53:443
dst = 10.244.1.23:40000
```

心智图：

```text
Pod
  src=10.244.1.23
  |
  | Node MASQUERADE
  v
Node
  src=192.168.1.10
  |
  | NAT Gateway SNAT
  v
Internet
  src=198.51.100.10
```

---

## 12. ACK 公网出口路径二：Terway Pod -> NAT Gateway -> Internet

Terway 的关键区别是：

> **Pod 更像 VPC 内的真实网络端点。**

### 12.1 假设地址

```text
Pod IP:       192.168.2.23
NAT EIP:      198.51.100.10
公网目标:     192.0.2.53:443
```

---

### 12.2 Pod 发包

```text
src = 192.168.2.23:40000
dst = 192.0.2.53:443
```

Pod 流量进入 Terway 数据面：

```text
Pod eth0
  -> veth / calixxx
  -> Trunk ENI / Member ENI
  -> VPC 路由
```

---

### 12.3 VPC 看到的源 IP 可能就是 Pod IP

Flannel 里 VPC 很多时候看到的是：

```text
src = Node IP
```

Terway 里 VPC 更可能看到：

```text
src = Pod IP
```

所以 Terway 更容易做：

```text
Pod 级安全组
Pod 级 vSwitch
Pod 级固定 IP
Pod 级出入口管控
```

---

### 12.4 NAT Gateway 对 Pod IP 做 SNAT

如果 SNAT 条目覆盖了 Pod 所在 vSwitch 或 Pod CIDR：

```text
SNAT:
src 192.168.2.23:40000
  -> 198.51.100.10:62001
```

出公网后：

```text
src = 198.51.100.10:62001
dst = 192.0.2.53:443
```

回包：

```text
src = 192.0.2.53:443
dst = 198.51.100.10:62001
```

NAT Gateway 查会话表：

```text
198.51.100.10:62001 -> 192.168.2.23:40000
```

然后通过 VPC / Terway 数据面回到 Pod。

---

## 13. ALB / CLB / NLB 在 ACK 中的区别

ACK 对外暴露服务，常见三种模型：

```text
模型一：Service type=LoadBalancer + CLB
模型二：Service type=LoadBalancer + NLB
模型三：Ingress + ALB
```

粗略记忆：

```text
ALB = 云厂商托管版 Nginx / Envoy / Ingress Gateway
NLB = 云厂商托管版高性能四层 LB / LVS
CLB = 传统负载均衡，四层 + 基础七层
```

---

### 13.1 ALB

适合：

```text
HTTP
HTTPS
QUIC
gRPC 七层路由
Ingress
Host / Path / Header 路由
TLS 终止
WAF 集成
```

包路径：

```text
Client
  -> DNS
  -> ALB 公网 VIP:443
  -> TLS 终止
  -> HTTP 解析
  -> Host / Path 路由
  -> 后端 Pod / Service
```

ALB 按 HTTP 请求内容分发：

```text
api.example.com/user   -> user-service
api.example.com/order  -> order-service
admin.example.com      -> admin-service
```

---

### 13.2 NLB

适合：

```text
TCP 长连接
UDP
MQTT
IoT
游戏
音视频
高并发连接
四层透明转发
需要 Proxy Protocol
```

NLB 不关心 HTTP Host / Path。

它主要看四层五元组：

```text
srcIP, srcPort, dstIP, dstPort, protocol
```

包路径：

```text
Client TCP/UDP
  -> NLB
  -> backend Pod / Node
```

---

### 13.3 CLB

适合：

```text
老系统
历史 ACK 集群
已有 CLB 资源复用
基础 TCP/UDP/HTTP/HTTPS 暴露
兼容旧 Annotation
```

包路径：

```text
Client
  -> CLB
  -> NodePort / Pod ENI
  -> Pod
```

新业务一般可以这样选：

```text
HTTP/HTTPS 七层入口 -> 优先 ALB
TCP/UDP 四层入口    -> 优先 NLB
传统兼容场景        -> CLB
```

---

## 14. Service type=LoadBalancer 与 Ingress 的本质区别

### 14.1 Service type=LoadBalancer

你写：

```yaml
apiVersion: v1
kind: Service
metadata:
  name: nginx
spec:
  type: LoadBalancer
  ports:
    - port: 80
      targetPort: 8080
  selector:
    app: nginx
```

Kubernetes 语义是：

```text
请云厂商给我创建一个外部负载均衡入口
```

ACK Cloud Controller Manager 会把这个 Service 转换成云上负载均衡资源。

心智模型：

```text
Service type=LoadBalancer
  |
  | ACK CCM 调谐
  v
CLB 或 NLB
  |
  v
NodePort / Pod ENI / Pod IP
```

适合四层服务暴露。

---

### 14.2 Ingress

你写：

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: api
spec:
  ingressClassName: alb
  rules:
    - host: api.example.com
      http:
        paths:
          - path: /v1
            pathType: Prefix
            backend:
              service:
                name: api-svc
                port:
                  number: 80
```

实际云上：

```text
Ingress
  -> ALB Ingress Controller
  -> ALB 实例
  -> Listener
  -> Rule
  -> ServerGroup
  -> Pod / Node / Service 后端
```

适合七层 HTTP / HTTPS 路由。

---

## 15. externalTrafficPolicy：Cluster 与 Local

`externalTrafficPolicy` 是 Service 字段：

```yaml
spec:
  type: LoadBalancer
  externalTrafficPolicy: Cluster
```

或者：

```yaml
spec:
  type: LoadBalancer
  externalTrafficPolicy: Local
```

它决定外部流量进入 Kubernetes 后的转发方式。

---

### 15.1 Cluster 模式

核心：

```text
负载均衡后端可以挂所有 Node
任何 Node 收到请求后，都可以通过 kube-proxy 转发到任意 Pod
```

路径：

```text
Client
  -> CLB/NLB
  -> Node1:NodePort
  -> kube-proxy
  -> Pod 可能在 Node1，也可能在 Node2
```

如果 Pod 在 Node2：

```text
Client
  -> LB
  -> Node1
  -> Node1 kube-proxy DNAT
  -> 跨节点转发
  -> Node2 Pod
```

这时经常需要 SNAT / MASQUERADE，原因是：

```text
请求路径经过 Node1
回包也最好经过 Node1
否则 LB / conntrack / kube-proxy 状态可能对不上
```

Cluster 模式特点：

```text
可用性优先
后端范围大
可能跨节点转发
通常不保留真实源 IP
```

---

### 15.2 Local 模式

核心：

```text
负载均衡只把请求打到有本 Service 后端 Pod 的 Node
Node 收到请求后，只转给本机 Pod
```

路径：

```text
Client
  -> CLB/NLB
  -> Node with local Pod
  -> kube-proxy
  -> local Pod
```

不会出现：

```text
LB -> Node1 -> Node2 Pod
```

所以它更容易保留源 IP。

Local 模式特点：

```text
源 IP 保留优先
只转发到本机 Pod
后端 Node 数更少
如果节点没有 Pod，不能作为后端接流量
```

坑点：

```text
如果某个 Node 上没有后端 Pod
这个 Node 就不能接这个 Service 的外部流量
```

---

### 15.3 Flannel 下 Cluster / Local 的差异

#### Flannel + Cluster

```text
Client
  -> CLB/NLB 公网 IP
  -> 任意 Node:NodePort
  -> kube-proxy DNAT
  -> 任意 Pod
```

重点：

```text
所有 Node 都可以作为 LB 后端
Pod 可能不在接流量的 Node 上
可能需要 SNAT 保证回包路径
真实客户端 IP 通常不好保留
```

#### Flannel + Local

```text
Client
  -> CLB/NLB 公网 IP
  -> 有 Pod 的 Node:NodePort
  -> kube-proxy DNAT
  -> 本机 Pod
```

重点：

```text
LB 后端只挂有 Pod 的节点
不跨节点转发
更容易保留客户端源 IP
```

---

### 15.4 Terway 下 Cluster / Local 的差异

Terway 里 Pod 更像 VPC 内真实网络端点。

路径可能变成：

```text
Client
  -> CLB/NLB
  -> Pod IP:PodPort
```

而不是：

```text
Client
  -> CLB/NLB
  -> NodePort
  -> kube-proxy
  -> Pod
```

这也是 Terway 更适合：

```text
Pod 级别安全组
Pod 级别固定 IP
Pod 级别访问控制
Pod 级别负载均衡后端
```

---

## 16. X-Forwarded-For 与 Proxy Protocol

真实源 IP 获取方式取决于入口层次。

---

### 16.1 X-Forwarded-For

适合：

```text
HTTP
HTTPS
ALB
七层 CLB
Nginx Ingress
WAF
CDN
```

它在 HTTP Header 里：

```http
X-Forwarded-For: 203.0.113.10, 203.0.113.20
X-Forwarded-Proto: https
X-Forwarded-Host: api.example.com
```

心智模型：

```text
TCP remote addr 可能是代理 IP
真实用户 IP 放在 HTTP Header 里
```

注意：

```text
不要无脑信任用户自己伪造的 X-Forwarded-For
只信任来自 CDN / WAF / ALB / Ingress 的代理链路
```

---

### 16.2 Proxy Protocol

适合：

```text
TCP
NLB
CLB 四层监听
Nginx stream
数据库代理
MQTT
非 HTTP 协议
```

它不是 HTTP Header，而是在 TCP 连接最前面塞一段源地址元信息。

Proxy Protocol v1 示例：

```text
PROXY TCP4 203.0.113.10 192.168.1.10 50000 443\r\n
```

后面才是真正的业务数据。

所以后端服务必须支持 Proxy Protocol，否则会把这一段当成业务数据，导致协议解析失败。

对比：

```text
X-Forwarded-For:
  HTTP 层告诉后端真实客户端 IP

Proxy Protocol:
  TCP 连接刚建立时告诉后端真实客户端 IP
```

选择：

```text
HTTP 服务：
  优先 X-Forwarded-For

TCP / MQTT / Redis proxy / 自定义协议：
  使用 Proxy Protocol
```

---

## 17. Nginx Ingress + CLB/NLB 与 ALB Ingress 的区别

### 17.1 Nginx Ingress + CLB/NLB

路径：

```text
Client
  -> CLB/NLB
  -> nginx-ingress-controller Pod
  -> Kubernetes Service
  -> 业务 Pod
```

真正做七层路由的是：

```text
集群里的 Nginx Ingress Controller Pod
```

CLB/NLB 只是把流量送到 Nginx。

所以要排障两层：

```text
CLB/NLB 到 Nginx 是否通？
Nginx 到业务 Service 是否通？
```

优点：

```text
通用 Kubernetes 生态
多云/本地迁移友好
Nginx 行为可控
```

缺点：

```text
多一层代理
Nginx Controller 也需要运维
性能、扩容、证书、WAF 集成要自己设计
```

---

### 17.2 ALB Ingress

路径：

```text
Client
  -> ALB
  -> 业务后端
```

真正做七层路由的是：

```text
云上的 ALB
```

不是集群里的 Nginx Pod。

优点：

```text
少一层 Nginx 代理
云上托管七层转发
天然集成云证书、WAF、访问控制、高级路由
```

缺点：

```text
强依赖云厂商能力
本地或多云迁移时语义不如 Nginx Ingress 通用
```

---

## 18. 典型排障路径

### 18.1 公网入口不通

按顺序看：

```text
1. DNS 是否解析到正确入口？
2. CDN 是否命中缓存，未命中是否能回源？
3. WAF 是否拦截 HTTP 请求？
4. 云防火墙互联网边界是否拦截入向流量？
5. ALB / CLB / NLB Listener 是否存在？
6. ALB Rule / Ingress Host / Path 是否匹配？
7. 后端服务器组是否健康？
8. LB 到 ECS / Pod 的安全组是否放行？
9. NACL 入方向和出方向是否都允许？
10. ACK Service / EndpointSlice 是否正常？
11. kube-proxy DNAT 链路是否正常？
12. Pod 是否监听正确端口？
13. 应用是否依赖 X-Forwarded-For / Host / TLS / SNI？
```

常用命令：

```bash
kubectl get ingress
kubectl describe ingress <name>
kubectl get svc
kubectl describe svc <name>
kubectl get endpointslice
kubectl get pod -o wide
iptables-save -t nat | grep KUBE
ss -lntp
curl -v http://<pod-ip>:<port>
tcpdump -i eth0 -nn host <client-or-lb-ip>
```

---

### 18.2 公网出口不通

按顺序看：

```text
1. Pod / ECS 默认路由是否正确？
2. Node 是否对 Pod 出集群流量做了 MASQUERADE？
3. VPC 路由表是否有 0.0.0.0/0 -> NAT Gateway？
4. NAT Gateway 是否绑定 EIP？
5. SNAT 条目是否覆盖该 ECS / vSwitch / Pod CIDR？
6. 安全组出方向是否允许？
7. NACL 出入方向是否都允许？
8. 云防火墙 NAT 边界是否拦截？
9. 对端公网服务是否限制了源 EIP 白名单？
10. NAT 端口是否耗尽？
```

常用命令：

```bash
kubectl exec -it <pod> -- ip route
kubectl exec -it <pod> -- curl -v https://ifconfig.me
ip route
iptables-save -t nat | grep -E 'MASQ|POSTROUTING'
conntrack -L | grep <pod-ip>
tcpdump -i any -nn host <public-ip>
```

第三方服务白名单要加的是：

```text
NAT Gateway 绑定的 EIP
```

不是：

```text
Pod IP
Node IP
Service IP
```

---

### 18.3 拿不到真实客户端 IP

先判断入口类型：

```text
ALB / WAF / CDN:
  看 X-Forwarded-For

NLB / CLB 四层:
  看 externalTrafficPolicy 是否 Local
  看是否开启 Proxy Protocol
```

如果是：

```text
Service externalTrafficPolicy: Cluster
```

真实客户端 IP 很可能丢失。

---

### 18.4 externalTrafficPolicy=Local 后部分节点不通

原因：

```text
Local 模式只接收本地有后端 Pod 的节点流量
没有 local endpoint 的节点不会转发到远端 Pod
```

检查：

```bash
kubectl get pod -o wide
kubectl get endpointslice
kubectl describe svc <svc>
```

确认：

```text
LB 后端节点
和
Pod 实际所在节点
```

是否匹配。

---

### 18.5 集群内访问 LoadBalancer IP 不稳定

实践建议：

```text
集群内访问服务：
  用 ClusterIP / service.namespace.svc.cluster.local

集群外访问服务：
  用 LoadBalancer IP / 域名
```

不要在集群内强依赖公网/内网 LB IP 访问自身服务，否则容易遇到 hairpin、kube-proxy、externalTrafficPolicy、CNI 行为差异。

---

## 19. 最终心智模型总结

### 19.1 公网入口

```text
Client
  |
  | DNS
  v
CDN，可选
  |
  v
WAF，可选
  |
  v
云防火墙互联网边界，可选
  |
  v
ALB / CLB / NLB / EIP / NAT DNAT
  |
  v
NACL，可选
  |
  v
安全组
  |
  v
ACK Node / Pod ENI
  |
  v
kube-proxy / CNI
  |
  v
Pod
```

入口常见 NAT / 代理位置：

```text
EIP -> ECS:
  云边界 DNAT / SNAT 映射

NAT Gateway DNAT:
  DNAT + 会话表

CLB/NLB:
  四层转发，可能源 IP 透传或 Proxy Protocol

ALB/WAF/CDN:
  七层代理，真实源 IP 通过 X-Forwarded-For
```

---

### 19.2 公网出口

```text
Pod / ECS
  |
  v
CNI / Node / ENI
  |
  v
VPC 路由表
  |
  v
云防火墙 NAT 边界，可选
  |
  v
NAT Gateway
  |
  | SNAT 私网 IP -> EIP
  v
Internet
```

出口常见 NAT 位置：

```text
ECS 绑定 EIP:
  SNAT: ECS 私网 IP -> EIP

ECS / Pod 走 NAT Gateway:
  SNAT: 私网 IP -> NAT EIP

Flannel Pod:
  可能先 SNAT: Pod IP -> Node IP
  再 SNAT: Node IP -> NAT EIP

Terway Pod:
  可能直接 SNAT: Pod IP -> NAT EIP
```

---

### 19.3 ALB / CLB / NLB 选择

| 场景 | 推荐入口 | 核心原因 |
| --- | --- | --- |
| HTTP / HTTPS Web API | ALB Ingress | 七层路由、TLS、Host/Path、云原生 Ingress |
| gRPC | ALB 或 NLB | 七层 gRPC 用 ALB；纯四层透传用 NLB |
| TCP 长连接 | NLB | 四层高并发、低延迟 |
| UDP | NLB | UDP 入口 |
| MQTT / IoT | NLB | 长连接、四层入口 |
| 老 ACK / 传统 Service | CLB | 历史兼容 |
| 已有 Nginx Ingress 体系 | CLB/NLB + Nginx Ingress | 保持现有 Ingress Controller |
| 需要 WAF + HTTP 路由 | ALB + WAF | 七层防护和路由更自然 |
| 需要真实源 IP，四层协议 | NLB/CLB + Local + Proxy Protocol | 非 HTTP 协议不能用 XFF |

---

### 19.4 最核心的一句话

> **入口看“公网请求如何被代理、转发、DNAT 到私网服务”；出口看“私网源地址如何经过路由和 SNAT 变成公网 EIP”。ALB/WAF/CDN 更像七层代理，CLB/NLB 更像四层转发，NAT Gateway 更像云上的集中式 iptables SNAT/DNAT，安全组/NACL/云防火墙则分别在实例级、子网级、边界级做过滤。**

再针对 ACK：

> **CLB/NLB 更像“把连接送进集群”；ALB 更像“在云上直接理解 HTTP 请求并路由”；externalTrafficPolicy 决定四层入口进入 Kubernetes 后是“全节点可转发”还是“只走本地 Pod”；X-Forwarded-For 是七层真实 IP，Proxy Protocol 是四层真实 IP。**
