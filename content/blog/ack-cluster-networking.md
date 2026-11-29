---
title: '阿里云 ACK 集群网络：从 VPC、CNI 到 Service 包路径'
description: 沿着 Flannel、Terway、Service 和 Ingress 的包路径，理解 ACK 如何把 Kubernetes 流量接入 VPC、路由和云负载均衡。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - networking
sources:
  - label: '阿里云 ACK 网络概述'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/network/
  - label: '阿里云 ACK 集群网络规划'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/kubernetes-cluster-network-planning
  - label: '阿里云 ACK Terway 与 Flannel 对比'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/comparison-between-terway-and-flannel/
  - label: '阿里云 ACK Terway ENI-Trunking'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/ack-network-fabric-terway-eni-trunking
  - label: '阿里云 ACK Service 管理'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/service-management/
  - label: '阿里云 ACK CLB Service Annotation'
    url: https://help.aliyun.com/zh/ack/ack-managed-and-ack-dedicated/user-guide/add-annotations-to-the-yaml-file-of-a-service-to-configure-clb-instances
  - label: '阿里云 ACK ALB Ingress'
    url: https://help.aliyun.com/zh/slb/application-load-balancer/use-cases/use-an-alb-ingress-to-expose-services-in-an-ack-cluster
  - label: '阿里云公网 NAT 网关'
    url: https://help.aliyun.com/zh/nat-gateway/user-guide/use-internet-nat-gateway-for-public-network-access
  - label: 'Kubernetes · Virtual IPs and Service Proxies'
    url: https://kubernetes.io/docs/reference/networking/virtual-ips/
  - label: 'NGINX · Unprivileged Docker Image'
    url: https://github.com/nginx/docker-nginx-unprivileged
  - label: 'RFC 5737 · IPv4 Address Blocks Reserved for Documentation'
    url: https://www.rfc-editor.org/rfc/rfc5737.html
---

> 本文面向熟悉 Kubernetes 的读者，介绍阿里云容器服务 Kubernetes 版（ACK）如何把 VPC、vSwitch 和安全组与集群网络结合起来。正文沿着 Flannel、Terway、Service 和 Ingress 的包路径，说明流量经过哪些转发和安全控制点。

> 关于公网出入口、EIP、NAT 和客户端源地址，见 [阿里云公网网络与 ACK：公网出入口、NAT 和负载均衡](../ack-public-networking/)。

## 1. ACK 是什么

ACK = **Alibaba Cloud Container Service for Kubernetes**，即阿里云容器服务 Kubernetes 版。

可以这样理解：

```text
ACK = 标准 Kubernetes + 阿里云托管控制面 + 阿里云网络/存储/负载均衡/安全/弹性能力集成
```

它不是一个新的编排系统。你熟悉的这些概念仍然存在：

```text
Pod
Deployment
DaemonSet
StatefulSet
Service
Ingress
PVC
PV
StorageClass
Node
CNI
CSI
RBAC
NetworkPolicy
```

区别在于，ACK 会把这些 Kubernetes 对象和阿里云资源打通。

例如：

| Kubernetes 对象           | ACK / 阿里云背后的资源              |
| ------------------------- | ----------------------------------- |
| Node                      | ECS / ECI / ACS 计算资源            |
| Pod                       | 运行在 ECS/ECI/ACS 上的容器         |
| Service type=LoadBalancer | CLB / NLB                           |
| Ingress                   | ALB / Nginx Ingress Controller      |
| PVC                       | 云盘 / NAS / OSS / CPFS             |
| StorageClass              | 阿里云 CSI 配置                     |
| NodePool                  | 一组 ECS 实例                       |
| NetworkPolicy             | CNI 数据面策略，例如 Terway         |
| 安全边界                  | 安全组 + NetworkPolicy + RBAC + RAM |

所以 ACK 的关键不是“重新学 Kubernetes”，而是理解：

```text
Kubernetes 声明式资源
        |
        v
ACK 控制器 / 插件 / 云控制器
        |
        v
阿里云真实资源
```

---

## 2. ACK 和自建 Kubernetes 的区别

如果你自建 Kubernetes，你需要自己维护：

```text
kube-apiserver
kube-controller-manager
kube-scheduler
etcd
CNI
CSI
Ingress Controller
证书
升级
安全补丁
高可用
集群扩缩容
云资源对接
监控和告警
```

ACK 托管集群会把大量控制面能力产品化。

你主要关心：

```text
应用如何部署
节点池如何规划
网络如何设计
Service / Ingress 如何暴露
PVC 使用什么存储
权限和安全如何配置
成本和弹性如何控制
```

可以简化为：

```text
自建 K8s：
  你负责 K8s + 云资源 + 运维

ACK：
  阿里云负责大量集群基础设施
  你负责业务、资源规划、云原生配置
```

---

## 3. ACK 网络总模型

ACK 网络体系可以分成三层：

```text
第一层：阿里云 Underlay 网络
  - VPC
  - vSwitch
  - 路由表
  - 安全组
  - NAT 网关
  - EIP

第二层：ACK Pod 网络 / CNI
  - Flannel
  - Terway
  - Pod CIDR
  - Pod ENI
  - NetworkPolicy

第三层：Kubernetes 服务暴露和云负载均衡
  - ClusterIP
  - NodePort
  - LoadBalancer Service
  - Ingress
  - CLB
  - NLB
  - ALB
```

一次请求通常会穿过：

```text
客户端 / 其他 Pod / ECS
        |
        v
阿里云 VPC 网络层
  - VPC
  - vSwitch
  - 路由表
  - 安全组
        |
        v
ACK 节点网络层
  - ECS Node
  - ENI
  - kube-proxy
  - conntrack
  - iptables / IPVS / eBPF
        |
        v
ACK Pod 网络层
  - Flannel
  - Terway
        |
        v
K8s 服务抽象层
  - ClusterIP Service
  - NodePort Service
  - LoadBalancer Service
  - Ingress
        |
        v
阿里云入口层
  - CLB
  - NLB
  - ALB
```

一句话总结：

```text
VPC / vSwitch / 安全组决定云上机器和网卡能不能互通；
Flannel / Terway 决定 Pod IP 怎么分配、Pod 跨节点怎么走；
Service / ALB / CLB 决定流量怎么进入业务。
```

---

## 4. VPC：ACK 的云上大网络边界

VPC = Virtual Private Cloud，专有网络。

可以理解为：

```text
VPC = 你在阿里云上的一套私有机房网络
```

例如：

```text
VPC CIDR: 10.0.0.0/16
```

这个 VPC 里面可以放：

```text
ECS 节点
ACK 集群
RDS
Redis
CLB / NLB / ALB
NAT 网关
EIP
```

ACK 创建集群时，一般要选择：

```text
VPC
vSwitch
Pod CIDR
Service CIDR
CNI 插件
```

可以类比：

```text
VPC        ≈ 云上大机房网络
vSwitch    ≈ 某个可用区里的子网
ECS        ≈ 接入这个子网的虚拟机
ACK Node   ≈ 装了 kubelet/containerd/CNI 的 ECS
Pod 网络    ≈ ACK CNI 管理的容器网络
```

---

## 5. vSwitch：VPC 里的子网

vSwitch 可以理解为：

```text
vSwitch = VPC 里面的一个子网，通常绑定一个可用区
```

例如：

```text
VPC: 10.0.0.0/16

vSwitch-a: 10.0.1.0/24  可用区 A
vSwitch-b: 10.0.2.0/24  可用区 B
vSwitch-c: 10.0.3.0/24  可用区 C
```

ACK NodePool 通常会绑定一个或多个 vSwitch：

```text
NodePool
  |
  +-- vSwitch-a
  |     +-- ECS Node 1
  |     +-- ECS Node 2
  |
  +-- vSwitch-b
        +-- ECS Node 3
        +-- ECS Node 4
```

如果是 Terway，还可能区分：

```text
节点 vSwitch：ECS Node 使用
Pod vSwitch：Pod ENI / Pod IP 使用
```

这也是为什么 Terway 场景下要特别关注 Pod vSwitch 的 IP 容量。

---

## 6. 安全组：云网络层防火墙

安全组是阿里云云网络层的虚拟防火墙，用于控制 ECS、ENI、负载均衡后端等云资源的入方向和出方向流量。

可以和 Kubernetes / Linux 里的机制做个对比：

```text
K8s NetworkPolicy：控制 Pod 之间访问
Linux iptables：控制节点内核包路径
阿里云安全组：控制 ECS / ENI 云资源边界
```

安全组规则通常包含：

```text
方向：入方向 / 出方向
协议：TCP / UDP / ICMP
端口：80 / 443 / 3306 / 10250 等
授权对象：CIDR 或另一个安全组
动作：允许 / 拒绝
优先级
```

例如：

```text
安全组规则：
  入方向允许 0.0.0.0/0 -> TCP 443
  入方向允许 10.0.0.0/16 -> TCP 8080
  入方向拒绝 0.0.0.0/0 -> TCP 3306
```

含义：

```text
公网可以访问 HTTPS
VPC 内部可以访问 8080
公网不能直接访问 MySQL
```

安全组不是 Kubernetes 对象。它是阿里云资源。

---

### 6.1 安全组和 NetworkPolicy 的区别

| 能力 | 作用层 | 控制对象 | 典型用途 |
| --- | --- | --- | --- |
| 安全组 | 云网络层 | ECS / ENI / Pod ENI | 控制云资源边界流量 |
| NetworkPolicy | K8s 网络层 | Pod | 控制 Pod 之间访问 |
| iptables/eBPF | Linux 内核层 | 包转发路径 | Service、NAT、策略、加速 |

可以记住：

```text
安全组偏云网络边界
NetworkPolicy 偏 Pod 访问策略
iptables/eBPF 偏节点内核数据面
```

---

## 7. VPC 路由表：云网络的转发表

VPC 路由表可以类比 Linux 的 `ip route`。

例如：

```text
目的网段         下一跳
10.0.1.0/24     local
10.0.2.0/24     local
0.0.0.0/0       NAT Gateway
172.20.1.0/24   ECS Node 1
172.20.2.0/24   ECS Node 2
```

在 ACK Flannel 模式下，Pod IP 不一定是 VPC 原生 IP，而是一个独立的 Pod CIDR。ACK 会把不同 Node 的 PodCIDR 写入 VPC 路由表：

```text
172.20.1.0/24 -> Node 1
172.20.2.0/24 -> Node 2
```

这就是 Flannel 跨节点通信的关键。

---

## 8. ACK 里的三类网段

创建 ACK 集群时，至少要区分三类网段：

```text
VPC / vSwitch CIDR
Pod CIDR
Service CIDR
```

例如：

```text
VPC CIDR:      10.0.0.0/16
vSwitch-a:     10.0.1.0/24
vSwitch-b:     10.0.2.0/24

Pod CIDR:      172.20.0.0/16
Service CIDR:  192.168.0.0/16
```

它们的作用不同：

| 网段 | 作用 | 是否是真实云网络地址 |
| --- | --- | --- |
| VPC/vSwitch CIDR | ECS、ENI、RDS、LB 等云资源地址 | 是 |
| Pod CIDR | Pod IP 地址池 | 取决于 CNI，Flannel 独立，Terway 更接近 VPC 原生 |
| Service CIDR | ClusterIP 虚拟地址池 | 不是真实云资源地址 |

Service CIDR 非常容易误解。

```text
ClusterIP 不是 VPC 里真实存在的 IP
它是 Kubernetes 内部的虚拟服务地址
通过 kube-proxy / datapath 生效
```

所以其他 VPC、其他集群、普通 ECS 不能直接把 ClusterIP 当成真实地址访问。

---

## 9. Flannel 和 Terway 的核心区别

ACK 常见 CNI：

```text
Flannel
Terway
```

一句话对比：

```text
Flannel：
  Pod 使用独立 Pod CIDR
  依赖 VPC 路由表把每个 Node 的 PodCIDR 打通
  简单稳定
  功能相对少

Terway：
  Pod 更贴近 VPC 原生网络
  通过 ENI / Trunk ENI / 共享 ENI 等方式分配网络资源
  支持 NetworkPolicy、Pod 安全组、Pod vSwitch、eBPF 加速等能力
  更适合生产和复杂网络隔离场景
```

### 9.1 怎么选

```text
学习 / 小规模 / 简单业务：
  Flannel 更容易理解

生产 / 微服务 / 高性能 / 强隔离：
  Terway 更常见
```

---

## 10. Flannel 包路径

假设：

```text
Pod CIDR: 172.20.0.0/16

Node 1:
  ECS IP: 10.0.1.10
  PodCIDR: 172.20.1.0/24
  Pod A: 172.20.1.5

Node 2:
  ECS IP: 10.0.2.10
  PodCIDR: 172.20.2.0/24
  Pod B: 172.20.2.8
```

ACK 会在 VPC 路由表里维护：

```text
目的网段          下一跳
172.20.1.0/24    Node 1
172.20.2.0/24    Node 2
```

---

### 10.1 同节点 Pod 访问

```text
Pod A: 172.20.1.5
Pod C: 172.20.1.6
都在 Node 1
```

包路径：

```text
Pod A netns
  |
  v
Pod A eth0
  |
  v
veth pair
  |
  v
Node 1 host network
  |
  v
本机路由 / bridge / veth
  |
  v
Pod C eth0
```

同节点 Pod 通信不需要经过 VPC 路由表。

```text
同节点 Pod 通信 = 节点本机 Linux 网络转发
```

---

### 10.2 跨节点 Pod 访问

```text
Pod A: 172.20.1.5 on Node 1
Pod B: 172.20.2.8 on Node 2
```

包路径：

```text
Pod A
  |
  v
Node 1 本机网络
  |
  v
Node 1 ECS ENI
  |
  v
阿里云 VPC 路由表
  |
  |  目的地址 172.20.2.8
  |  命中路由 172.20.2.0/24 -> Node 2
  v
Node 2 ECS ENI
  |
  v
Node 2 本机网络
  |
  v
Pod B
```

重点：

```text
Flannel 跨节点通信不是靠每个 Pod 都拿 VPC IP
而是靠 VPC 路由表知道“某个 Pod 网段在哪个 Node 后面”
```

所以 Flannel 的规模会受到 VPC 路由表条目数量影响。

---

## 11. Terway 包路径

Terway 的核心思想：

```text
让 Pod 更接近阿里云 VPC 原生网络
```

它把阿里云 ENI 能力带进 Pod 网络。

---

### 11.1 ENI 是什么

ENI = Elastic Network Interface，弹性网卡。

ECS 一般有主网卡：

```text
ECS Node
  |
  +-- eth0 / primary ENI
```

Terway 可以使用：

```text
辅助 ENI
Trunk ENI
Pod ENI
ENI 辅助 IP
```

这样 Pod 就不只是“藏在 Node 后面的虚拟网段地址”，而是更接近 VPC 里的原生网络实体。

---

### 11.2 共享 ENI 模式

多个 Pod 共享节点上的 ENI 资源：

```text
Node
  |
  +-- ENI
       |
       +-- Pod A IP
       +-- Pod B IP
       +-- Pod C IP
```

优点：

```text
Pod 密度较高
ENI 配额消耗较少
```

---

### 11.3 独占 ENI 模式

每个 Pod 绑定独立 ENI：

```text
Pod A -> ENI A
Pod B -> ENI B
Pod C -> ENI C
```

优点：

```text
隔离性强
性能好
更接近云主机网卡语义
```

缺点：

```text
ENI 配额消耗大
单节点 Pod 密度受限
```

---

### 11.4 Trunk ENI 模式

可以理解为：

```text
Node 上有一个中继网卡
多个 Pod 通过这个 Trunk 获得自己的网络资源
```

类似：

```text
一个主通道上挂多个子网卡 / 子接口
```

---

### 11.5 Terway 下 Pod 访问 Pod

假设：

```text
Pod A IP: 10.0.10.5
Pod B IP: 10.0.20.8
```

如果 Pod IP 来自 VPC / Pod vSwitch，包路径更接近：

```text
Pod A
  |
  v
Pod A 对应 ENI / ENI IP
  |
  v
阿里云 VPC 网络
  |
  v
Pod B 对应 ENI / ENI IP
  |
  v
Pod B
```

和 Flannel 最大区别：

```text
Flannel：VPC 路由表知道某个 PodCIDR 在哪个 Node 后面
Terway：Pod IP / Pod ENI 本身就是 VPC 网络体系里的资源
```

---

### 11.6 Terway 的 Pod 安全组

Terway 可以通过 PodNetworking 资源给匹配的 Pod 配置 vSwitch、安全组、固定 IP。

示例：

```yaml
apiVersion: network.alibabacloud.com/v1beta1
kind: PodNetworking
metadata:
  name: example
spec:
  selector:
    podSelector:
      matchLabels:
        app: payment
  securityGroupIDs:
    - sg-payment
  vSwitchOptions:
    - vsw-a
    - vsw-b
```

意思是：

```text
带 app=payment 标签的 Pod
使用指定 vSwitch
使用指定安全组
```

注意：

```text
Pod 安全组偏云网络边界
如果要限制同节点 Pod 之间流量，通常还需要 NetworkPolicy
```

---

## 12. Service 包路径

Kubernetes Service 主要有：

```text
ClusterIP
NodePort
LoadBalancer
```

ACK 里 Service 的前半段由 Kubernetes/kube-proxy 处理，后半段由 CNI 送到 Pod。

```text
Service 前半段：kube-proxy / datapath 负责
Service 后半段：Flannel / Terway 负责
```

---

### 12.1 ClusterIP Service

假设：

```text
Service:
  name: user-svc
  ClusterIP: 192.168.10.20
  port: 80

Endpoints:
  Pod A: 172.20.1.5:8080
  Pod B: 172.20.2.8:8080
```

Pod 访问：

```bash
curl http://user-svc.default.svc.cluster.local
```

路径：

```text
Client Pod
  |
  v
DNS 解析 user-svc -> ClusterIP 192.168.10.20
  |
  v
访问 192.168.10.20:80
  |
  v
kube-proxy 规则命中
  |
  v
DNAT 到某个 Endpoint
  |
  v
通过 Flannel 或 Terway 到目标 Pod
```

核心：

```text
ClusterIP 不是 VPC 里的真实 IP
它只在集群内部通过 kube-proxy / datapath 生效
```

---

### 12.2 ClusterIP 后半段取决于 CNI

#### Flannel

```text
Client Pod
  |
  v
ClusterIP
  |
  v
kube-proxy DNAT
  |
  v
目标 Pod IP: 172.20.2.8
  |
  v
VPC 路由表：172.20.2.0/24 -> Node 2
  |
  v
Node 2
  |
  v
Pod B
```

#### Terway

```text
Client Pod
  |
  v
ClusterIP
  |
  v
kube-proxy DNAT
  |
  v
目标 Pod IP / ENI IP
  |
  v
VPC 原生网络 / Terway datapath
  |
  v
Pod B
```

---

## 13. CLB、NLB、ALB 怎么理解和选择

阿里云负载均衡产品大致有三类：

| 产品 | 层次 | 协议 | 适合 |
| --- | --- | --- | --- |
| CLB | 传统负载均衡 | TCP / UDP / HTTP / HTTPS | 老系统、简单 LB、传统 Service 暴露 |
| NLB | 四层网络负载均衡 | TCP / UDP / TCPSSL | 大连接、长连接、四层高性能 |
| ALB | 七层应用负载均衡 | HTTP / HTTPS / QUIC | Web、API、Ingress、域名路径路由 |

简化选择：

```text
HTTP / HTTPS 入口：
  优先 ALB Ingress

TCP / UDP 入口：
  Service type=LoadBalancer + NLB / CLB

老系统或简单服务：
  CLB 也可以

高并发四层长连接：
  NLB 更合适
```

Kubernetes 视角：

```text
Service type=LoadBalancer：
  更像四层入口
  常见对接 CLB / NLB

Ingress：
  更像七层入口
  常见对接 ALB
```

---

## 14. LoadBalancer Service + CLB 包路径

当你创建：

```yaml
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  type: LoadBalancer
  ports:
    - port: 80
      targetPort: 8080
  selector:
    app: web
```

ACK Cloud Controller Manager 会创建或配置云负载均衡资源。

关系：

```text
Service type=LoadBalancer
        |
        v
ACK Cloud Controller Manager
        |
        v
CLB / NLB
        |
        v
Node / Pod / Endpoint
```

传统 CLB + NodePort 路径：

```text
用户
  |
  v
CLB 公网 IP:80
  |
  v
CLB Listener 80
  |
  v
NodeIP:NodePort
  |
  v
kube-proxy
  |
  v
PodIP:targetPort
```

也就是：

```text
CLB -> NodePort -> kube-proxy -> Pod
```

---

## 15. ALB Ingress 包路径

ALB 更适合 HTTP/HTTPS 七层入口。

ALB Ingress 核心对象：

```text
ALB Ingress Controller
AlbConfig
IngressClass
Ingress
Service
Pod
```

重要结论：

```text
ALB Ingress Controller 不在数据面转发流量
它只是根据 K8s 资源去配置 ALB
真实业务流量由 ALB 实例处理
```

---

### 15.1 控制面路径

```text
kubectl apply Ingress
  |
  v
kube-apiserver
  |
  v
ALB Ingress Controller watch 到变化
  |
  v
调用阿里云 API
  |
  v
创建 / 更新 ALB 实例
  |
  v
配置监听、证书、转发规则、后端服务器组
```

控制面路径：

```text
K8s YAML -> API Server -> ALB Ingress Controller -> 阿里云 ALB API -> ALB 实例配置
```

---

### 15.2 数据面路径

用户访问：

```text
https://api.example.com/user
```

数据面：

```text
用户浏览器
  |
  v
DNS: api.example.com -> ALB 域名 / CNAME
  |
  v
ALB 公网入口
  |
  v
ALB HTTPS Listener
  |
  v
TLS 终止 / SNI / 证书匹配
  |
  v
ALB Rule:
  Host=api.example.com
  Path=/user
  |
  v
ServerGroup
  |
  v
ACK Service / Endpoint
  |
  v
Pod
```

---

### 15.3 ALB 和 Nginx Ingress 的区别

Nginx Ingress：

```text
用户流量
  |
  v
CLB / NLB
  |
  v
nginx-ingress-controller Pod
  |
  v
Service
  |
  v
Pod
```

ALB Ingress：

```text
用户流量
  |
  v
ALB 实例
  |
  v
Service / Pod
```

所以 ALB Ingress 的特点：

```text
入口网关能力下沉到云负载均衡
不需要你维护 Nginx Ingress 的数据面容量
适合 HTTP/HTTPS 七层入口
```

---

### 15.4 Flannel + ALB 的特殊限制

在 Flannel 下，ALB Ingress 后端通常不能直接用 ClusterIP Service，需要使用 NodePort 或 LoadBalancer 类型 Service。

可以记住：

```text
Flannel + ALB Ingress + ClusterIP Service：
  通常不支持

Flannel + ALB Ingress + NodePort Service：
  支持

Flannel + ALB Ingress + LoadBalancer Service：
  支持

Terway + ALB Ingress + ClusterIP Service：
  更自然
```

---

## 16. Pod 访问公网包路径

业务里常见：

```text
Pod -> 外网 API
Pod -> GitHub
Pod -> 镜像仓库
Pod -> 第三方服务
```

通常依赖：

```text
NAT 网关
SNAT 条目
EIP
VPC 路由表
```

---

### 16.1 Flannel：Pod 访问公网

```text
Pod
  |
  v
Node
  |
  v
Node vSwitch
  |
  v
VPC 路由表 0.0.0.0/0
  |
  v
NAT Gateway
  |
  v
EIP
  |
  v
Internet
```

简化：

```text
Pod -> Node -> NAT Gateway -> Internet
```

---

### 16.2 Terway：Pod 访问公网

```text
Pod
  |
  v
Pod ENI / Pod IP
  |
  v
Pod vSwitch
  |
  v
VPC 路由表 0.0.0.0/0
  |
  v
NAT Gateway
  |
  v
EIP
  |
  v
Internet
```

简化：

```text
Pod -> Pod vSwitch -> NAT Gateway -> Internet
```

这就是为什么 Terway 开 SNAT 时要关心 Pod vSwitch，而 Flannel 更关心节点 vSwitch。

---

## 17. Flannel + CLB 完整案例

### 17.1 示例地址

公网地址使用 RFC 5737 的文档网段。实际验证时，请使用自己的负载均衡实例地址。

```text
Client:        203.0.113.10
CLB公网IP:     198.51.100.20

Node 1 IP:     10.0.1.10
Node 2 IP:     10.0.2.10

Service:
  ClusterIP:  192.168.10.20
  Port:       80
  NodePort:   32080
  TargetPort: 8080

Pod A:
  IP:         172.20.1.5
  Node:       Node 1
  Port:       8080

Pod B:
  IP:         172.20.2.8
  Node:       Node 2
  Port:       8080
```

---

### 17.2 YAML 示例

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: default
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: nginx
          image: nginxinc/nginx-unprivileged:stable-alpine
          ports:
            - containerPort: 8080
---
apiVersion: v1
kind: Service
metadata:
  name: web
  namespace: default
  annotations:
    service.beta.kubernetes.io/alicloud-loadbalancer-address-type: internet
spec:
  type: LoadBalancer
  externalTrafficPolicy: Cluster
  selector:
    app: web
  ports:
    - name: http
      port: 80
      targetPort: 8080
      protocol: TCP
      nodePort: 32080
```

---

### 17.3 控制面发生了什么

```text
kubectl apply -f web-lb.yaml
  |
  v
kube-apiserver
  |
  v
Service 对象被创建
  |
  v
ACK Cloud Controller Manager watch 到 LoadBalancer Service
  |
  v
调用阿里云 OpenAPI
  |
  v
创建 / 配置 CLB
  |
  v
创建 CLB Listener: 80
  |
  v
把 ACK Node 加入后端服务器组
  |
  v
把 Service 状态写回 status.loadBalancer.ingress
```

最终可能看到：

```bash
kubectl get svc web
```

```text
NAME   TYPE           CLUSTER-IP      EXTERNAL-IP      PORT(S)
web    LoadBalancer   192.168.10.20   198.51.100.20     80:32080/TCP
```

含义：

```text
198.51.100.20 是 CLB 公网地址
32080 是 NodePort
192.168.10.20 是 ClusterIP
```

---

### 17.4 数据面路径

用户访问：

```bash
curl http://198.51.100.20/
```

完整路径：

```text
Client
  |
  v
CLB:198.51.100.20:80
  |
  v
Node 1:10.0.1.10:32080
  |
  v
nat/PREROUTING
  |
  v
KUBE-SERVICES
  |
  v
KUBE-NODEPORTS
  |
  v
KUBE-SVC-xxxxx
  |
  v
KUBE-SEP-yyyyy
  |
  v
DNAT -> Pod B:172.20.2.8:8080
  |
  v
Flannel / VPC Route
  |
  v
Node 2
  |
  v
Pod B
```

---

### 17.5 地址变化

| 阶段 | 源地址 | 目的地址 | 说明 |
| --- | --- | --- | --- |
| Client -> CLB | `203.0.113.10:53000` | `198.51.100.20:80` | 用户访问 CLB |
| CLB -> NodePort | `CLB-backend-ip:xxxxx` | `10.0.1.10:32080` | CLB 转到 Node 1 |
| kube-proxy DNAT 后 | `CLB-backend-ip:xxxxx` 或节点 SNAT 后地址 | `172.20.2.8:8080` | NodePort 被 DNAT 到 Pod |
| Node 1 -> Node 2 | 同上 | `172.20.2.8:8080` | Flannel 依赖 VPC 路由到 Node 2 |
| Pod B 收到 | 源可能不是原始客户端 IP | `172.20.2.8:8080` | Cluster 模式源 IP 可能丢失 |

---

## 18. Terway + ALB 完整案例

### 18.1 业务 YAML

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: default
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: nginx
          image: nginxinc/nginx-unprivileged:stable-alpine
          ports:
            - containerPort: 8080
---
apiVersion: v1
kind: Service
metadata:
  name: web
  namespace: default
spec:
  type: ClusterIP
  selector:
    app: web
  ports:
    - name: http
      port: 80
      targetPort: 8080
```

---

### 18.2 ALB Ingress YAML

将示例中的 vSwitch ID 换成与集群处于同一 VPC、位于 ALB 支持可用区的交换机 ID。

```yaml
apiVersion: alibabacloud.com/v1
kind: AlbConfig
metadata:
  name: web-alb
spec:
  config:
    name: web-alb
    addressType: Internet
    zoneMappings:
      - vSwitchId: vsw-example-zone-a
      - vSwitchId: vsw-example-zone-b
  listeners:
    - port: 80
      protocol: HTTP
---
apiVersion: networking.k8s.io/v1
kind: IngressClass
metadata:
  name: alb
spec:
  controller: ingress.k8s.alibabacloud/alb
  parameters:
    apiGroup: alibabacloud.com
    kind: AlbConfig
    name: web-alb
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  namespace: default
spec:
  ingressClassName: alb
  rules:
    - host: web.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web
                port:
                  number: 80
```

---

### 18.3 控制面路径

```text
kubectl apply -f alb-web.yaml
  |
  v
kube-apiserver
  |
  v
Ingress / AlbConfig / IngressClass 被创建
  |
  v
ALB Ingress Controller watch 到变化
  |
  v
调用阿里云 ALB OpenAPI
  |
  v
创建 / 更新 ALB 实例
  |
  v
创建 HTTP Listener: 80
  |
  v
创建转发规则:
      Host = web.example.com
      Path = /
  |
  v
创建后端服务器组
  |
  v
同步 Service / Endpoint 到后端
```

重点：

```text
ALB Ingress Controller 是控制面组件
它不转发真实业务流量
真实流量走 ALB 实例
```

---

### 18.4 数据面路径

用户访问：

```bash
curl -H "Host: web.example.com" http://ALB-DNS-NAME/
```

完整路径：

```text
Client
  |
  v
DNS: web.example.com -> ALB 域名
  |
  v
ALB 公网入口
  |
  v
ALB HTTP Listener:80
  |
  v
ALB 七层规则:
      Host = web.example.com
      Path = /
  |
  v
ALB 后端服务器组
  |
  v
Pod IP / Service 后端
  |
  v
业务 Pod:8080
```

---

### 18.5 ALB 下真实客户端 IP

ALB 是七层代理：

```text
连接 1:
  Client -> ALB

连接 2:
  ALB -> Pod
```

所以后端应用直接看到的 TCP peer IP，通常不是原始客户端公网 IP，而是 ALB 到后端的源地址。

真实客户端 IP 通常看 HTTP 头：

```http
X-Forwarded-For: 203.0.113.10
X-Forwarded-Proto: http
X-Forwarded-Port: 80
```

不要只看：

```text
remoteAddr / peer IP
```

---

## 19. iptables 模式下 Service 的完整链路

现在深入 `Flannel + CLB + kube-proxy iptables`。

核心链路：

```text
CLB
  |
  v
NodeIP:NodePort
  |
  v
nat/PREROUTING
  |
  v
KUBE-SERVICES
  |
  v
KUBE-NODEPORTS
  |
  v
KUBE-SVC-xxxxx
  |
  v
KUBE-SEP-yyyyy
  |
  v
DNAT -> PodIP:TargetPort
  |
  v
Flannel / VPC Route
  |
  v
Pod
```

---

### 19.1 kube-proxy 写了哪些链

主要看 `nat` 表：

```bash
iptables-save -t nat | grep KUBE
```

常见链：

```text
KUBE-SERVICES
KUBE-NODEPORTS
KUBE-SVC-xxxxx
KUBE-SEP-yyyyy
KUBE-MARK-MASQ
KUBE-POSTROUTING
```

职责：

```text
KUBE-SERVICES:
  Service 总入口，处理 ClusterIP、ExternalIP、LoadBalancerIP、NodePort 等

KUBE-NODEPORTS:
  专门处理 NodePort 端口匹配

KUBE-SVC-xxxxx:
  某一个具体 Service 的负载均衡链

KUBE-SEP-yyyyy:
  某一个具体 Endpoint，也就是某一个 Pod 的链

KUBE-MARK-MASQ:
  标记后续需要 SNAT / MASQUERADE 的连接

KUBE-POSTROUTING:
  在 POSTROUTING 阶段根据 mark 真正做 MASQUERADE
```

---

### 19.2 第一段：PREROUTING -> KUBE-SERVICES

CLB 选择 Node 1：

```text
CLB -> 10.0.1.10:32080
```

包进入 Node 1 后，先到 `nat/PREROUTING`：

```bash
-A PREROUTING \
  -m comment --comment "kubernetes service portals" \
  -j KUBE-SERVICES
```

含义：

```text
所有进入节点、还没做路由决策的包，
先交给 KUBE-SERVICES 看看是不是 Kubernetes Service 流量。
```

PREROUTING 发生在路由决策之前，所以 kube-proxy 可以在包真正决定去哪之前改目的地址。

---

### 19.3 第二段：KUBE-SERVICES -> KUBE-NODEPORTS

包现在是：

```text
src = CLB 后端源地址
dst = 10.0.1.10:32080
```

KUBE-SERVICES 里可能有：

```bash
-A KUBE-SERVICES \
  -m addrtype --dst-type LOCAL \
  -j KUBE-NODEPORTS
```

含义：

```text
如果目的地址是本机地址，
那可能是访问 NodePort，
跳到 KUBE-NODEPORTS 继续判断端口。
```

因为 NodePort 的访问形式是：

```text
<NodeIP>:<NodePort>
```

---

### 19.4 第三段：KUBE-NODEPORTS 匹配 NodePort

```bash
-A KUBE-NODEPORTS \
  -p tcp \
  -m tcp --dport 32080 \
  -j KUBE-SVC-WEB
```

含义：

```text
如果访问的是 TCP 32080，
说明访问的是 web Service 的 NodePort，
跳到 web Service 对应的 KUBE-SVC 链。
```

路径：

```text
PREROUTING
  |
  v
KUBE-SERVICES
  |
  v
KUBE-NODEPORTS
  |
  v
KUBE-SVC-WEB
```

---

### 19.5 第四段：KUBE-SVC 做负载均衡

Service 有两个 Endpoint：

```text
Pod A: 172.20.1.5:8080
Pod B: 172.20.2.8:8080
```

KUBE-SVC 链可能类似：

```bash
-A KUBE-SVC-WEB \
  -m statistic --mode random --probability 0.50000000000 \
  -j KUBE-SEP-PODA

-A KUBE-SVC-WEB \
  -j KUBE-SEP-PODB
```

含义：

```text
50% 概率跳到 Pod A 对应的 endpoint 链
剩下跳到 Pod B 对应的 endpoint 链
```

iptables 模式下，kube-proxy 不转发每个包。它的工作是：

```text
watch Service / EndpointSlice
  |
  v
生成 iptables 规则
  |
  v
让内核 netfilter 按规则转发流量
```

---

### 19.6 第五段：KUBE-SEP 做 DNAT

假设选中 Pod B：

```text
Pod B = 172.20.2.8:8080
```

Endpoint 链：

```bash
-A KUBE-SEP-PODB \
  -p tcp \
  -m tcp \
  -j DNAT --to-destination 172.20.2.8:8080
```

DNAT 前：

```text
src = CLB 后端源地址
dst = 10.0.1.10:32080
```

DNAT 后：

```text
src = CLB 后端源地址
dst = 172.20.2.8:8080
```

这就是 Service 的核心：

```text
外部看起来访问的是 NodeIP:NodePort
内核实际改成了 PodIP:TargetPort
```

---

### 19.7 第六段：路由到 Pod B

DNAT 后，目的地址变成：

```text
172.20.2.8:8080
```

Node 1 发现：

```text
172.20.2.8 不在本机 PodCIDR 172.20.1.0/24
它属于 Node 2 的 PodCIDR 172.20.2.0/24
```

于是根据 VPC 路由表：

```text
172.20.2.0/24 -> Node 2
```

路径：

```text
Node 1
  |
  v
VPC Route
  |
  v
Node 2
  |
  v
Pod B
```

完整链路：

```text
Client
  |
  v
CLB:80
  |
  v
Node 1:32080
  |
  v
PREROUTING
  |
  v
KUBE-SERVICES
  |
  v
KUBE-NODEPORTS
  |
  v
KUBE-SVC-web
  |
  v
KUBE-SEP-pod-b
  |
  v
DNAT -> 172.20.2.8:8080
  |
  v
VPC Route -> Node 2
  |
  v
Pod B
```

---

### 19.8 简化后的 iptables-save 示例

下面是高度简化后的结构，不保证和你的集群逐字一致，但核心关系一致。

```bash
*nat

:PREROUTING ACCEPT [0:0]
:OUTPUT ACCEPT [0:0]
:POSTROUTING ACCEPT [0:0]

:KUBE-SERVICES - [0:0]
:KUBE-NODEPORTS - [0:0]
:KUBE-SVC-WEB - [0:0]
:KUBE-SEP-PODA - [0:0]
:KUBE-SEP-PODB - [0:0]
:KUBE-MARK-MASQ - [0:0]
:KUBE-POSTROUTING - [0:0]

-A PREROUTING \
  -m comment --comment "kubernetes service portals" \
  -j KUBE-SERVICES

-A OUTPUT \
  -m comment --comment "kubernetes service portals" \
  -j KUBE-SERVICES

-A POSTROUTING \
  -m comment --comment "kubernetes postrouting rules" \
  -j KUBE-POSTROUTING

-A KUBE-SERVICES \
  -m addrtype --dst-type LOCAL \
  -j KUBE-NODEPORTS

-A KUBE-NODEPORTS \
  -p tcp \
  -m tcp --dport 32080 \
  -j KUBE-MARK-MASQ

-A KUBE-NODEPORTS \
  -p tcp \
  -m tcp --dport 32080 \
  -j KUBE-SVC-WEB

-A KUBE-SVC-WEB \
  -m statistic --mode random --probability 0.50000000000 \
  -j KUBE-SEP-PODA

-A KUBE-SVC-WEB \
  -j KUBE-SEP-PODB

-A KUBE-SEP-PODA \
  -p tcp \
  -m tcp \
  -j DNAT --to-destination 172.20.1.5:8080

-A KUBE-SEP-PODB \
  -p tcp \
  -m tcp \
  -j DNAT --to-destination 172.20.2.8:8080

-A KUBE-MARK-MASQ \
  -j MARK --or-mark 0x4000

-A KUBE-POSTROUTING \
  -m mark --mark 0x4000/0x4000 \
  -j MASQUERADE

COMMIT
```

翻译：

```text
1. 外部包进入 Node，先到 PREROUTING
2. PREROUTING 跳到 KUBE-SERVICES
3. KUBE-SERVICES 发现目的地址是本机 IP，跳到 KUBE-NODEPORTS
4. KUBE-NODEPORTS 发现端口是 32080
5. 标记这个连接可能需要 MASQUERADE
6. 跳到 web Service 对应的 KUBE-SVC-WEB
7. KUBE-SVC-WEB 随机选择 Pod A 或 Pod B
8. 进入 KUBE-SEP-PODB
9. DNAT 到 172.20.2.8:8080
10. POSTROUTING 阶段看到 mark，做 MASQUERADE
11. 包从 Node 1 发往 Node 2 / Pod B
```

---

### 19.9 PREROUTING 和 OUTPUT 的区别

你会看到：

```bash
-A PREROUTING -j KUBE-SERVICES
-A OUTPUT -j KUBE-SERVICES
```

区别：

```text
PREROUTING:
  处理从网卡进来的包
  例如 CLB -> NodeIP:NodePort

OUTPUT:
  处理本机进程自己发出的包
  例如在 Node 上 curl ClusterIP
```

所以外部进入 Node 的包走：

```text
nat PREROUTING -> KUBE-SERVICES
```

节点本机进程访问 Service 走：

```text
nat OUTPUT -> KUBE-SERVICES
```

---

## 20. externalTrafficPolicy: Cluster 和 Local

### 20.1 Cluster 模式

默认：

```yaml
spec:
  externalTrafficPolicy: Cluster
```

语义：

```text
外部流量打到任意 Node 后，
kube-proxy 可以转发给集群内任意 Node 上的 Pod。
```

路径可能是：

```text
Client
  |
  v
CLB
  |
  v
Node 1:32080
  |
  v
kube-proxy
  |
  v
Pod B on Node 2
```

优点：

```text
负载均衡更均匀
任意节点都可以转到后端 Pod
```

缺点：

```text
可能多一次跨节点转发
客户端源 IP 可能丢失
可能需要 SNAT/MASQUERADE 保证回包路径
```

---

### 20.2 Local 模式

```yaml
spec:
  externalTrafficPolicy: Local
```

语义：

```text
外部流量只转发给本节点上的 Endpoint。
如果这个节点没有本地 Pod，则不转发到其他节点。
```

路径：

```text
Client
  |
  v
CLB
  |
  v
Node 2:32080
  |
  v
kube-proxy
  |
  v
Pod B on Node 2
```

不会再走：

```text
Node 1 -> Node 2
```

优点：

```text
更容易保留客户端源 IP
少一次跨节点转发
路径更短
```

代价：

```text
只有有本地 Pod 的节点能接流量
Pod 分布不均时，流量可能不均
没有本地 endpoint 的节点会被视为不可用后端
```

---

### 20.3 Local 模式下的特殊链

iptables 中可能出现：

```text
KUBE-XLB-xxxxx
KUBE-SVL-xxxxx
KUBE-EXT-xxxxx
```

可简化理解为：

```text
KUBE-SVC:
  所有 endpoints

KUBE-SVL:
  local endpoints only

KUBE-XLB / KUBE-EXT:
  external traffic policy 的分流逻辑
```

简化路径：

```text
PREROUTING
  |
  v
KUBE-SERVICES
  |
  v
KUBE-NODEPORTS
  |
  v
KUBE-EXT-web
  |
  v
只选择本地 endpoint
  |
  v
KUBE-SEP-local-pod
  |
  v
DNAT -> 本节点 Pod
```

---

## 21. DNAT、SNAT、MASQUERADE、conntrack

### 21.1 DNAT

DNAT 改目的地址。

本场景中：

```text
NodeIP:NodePort -> PodIP:TargetPort
```

例如：

```text
DNAT 前:
  src = CLB 后端源地址
  dst = 10.0.1.10:32080

DNAT 后:
  src = CLB 后端源地址
  dst = 172.20.2.8:8080
```

DNAT 解决：

```text
请求应该送到哪个 Pod
```

---

### 21.2 SNAT / MASQUERADE

SNAT 改源地址。

在 Kubernetes Service 场景里常见形式是 MASQUERADE。

规则通常分两步。

第一步，打 mark：

```bash
-A KUBE-MARK-MASQ \
  -j MARK --or-mark 0x4000
```

第二步，在 POSTROUTING 真正 MASQUERADE：

```bash
-A POSTROUTING \
  -m comment --comment "kubernetes postrouting rules" \
  -j KUBE-POSTROUTING

-A KUBE-POSTROUTING \
  -m mark --mark 0x4000/0x4000 \
  -j MASQUERADE
```

为什么不立刻 SNAT？

```text
SNAT 通常应该在路由决策之后、包离开节点之前做，
所以放在 POSTROUTING 更合适。
```

SNAT 解决：

```text
回包应该按原路回到哪个节点 / 哪个连接
```

---

### 21.3 conntrack

conntrack 负责记录 NAT 前后的连接映射。

例如：

```text
原始连接：
  CLB-backend-ip:xxxxx -> 10.0.1.10:32080

实际后端：
  CLB-backend-ip:xxxxx -> 172.20.2.8:8080
```

回包回来时，内核根据 conntrack 还原连接。

查看：

```bash
conntrack -L -p tcp | grep 32080
conntrack -L -p tcp | grep 172.20.2.8
```

conntrack 表满可能导致：

```text
新连接异常
Service 访问偶发失败
NAT 映射异常
```

查看容量：

```bash
sysctl net.netfilter.nf_conntrack_max
cat /proc/sys/net/netfilter/nf_conntrack_count
```

---

## 22. 安全组在不同路径上的生效点

### 22.1 Flannel + CLB

路径：

```text
Client -> CLB -> NodePort -> kube-proxy -> Pod
```

检查点：

```text
1. CLB 是否允许公网访问 80/443
2. Node 安全组是否允许 CLB 访问 NodePort
3. Node 安全组是否允许健康检查端口
4. Flannel PodCIDR 路由是否存在
5. NetworkPolicy 是否允许流量进入 Pod
6. Pod readinessProbe 是否通过
```

典型故障：

```text
CLB 健康检查失败：
  大概率是 NodePort / 安全组 / Pod readiness / Service selector 问题

公网访问超时：
  检查 CLB listener、后端服务器组、Node 安全组、NodePort

只能访问部分 Pod：
  检查 externalTrafficPolicy、Pod 分布、后端节点是否健康
```

---

### 22.2 Terway + ALB

路径：

```text
Client -> ALB -> Service/Pod 后端 -> Pod
```

检查点：

```text
1. ALB 是否有公网入口
2. ALB Listener 是否创建成功
3. IngressClass 是否关联正确 AlbConfig
4. Ingress Host/Path 是否匹配
5. ALB 后端服务器组是否有健康后端
6. Pod 安全组 / ENI 安全组是否允许 ALB 访问 targetPort
7. NetworkPolicy 是否允许入口流量
8. 应用是否正确读取 X-Forwarded-For
```

典型故障：

```text
404：
  Host/Path 没匹配到 Ingress 规则

502：
  ALB 能进来，但后端不可用，检查 Service、Endpoint、Pod、端口、健康检查

访问超时：
  检查 ALB 到后端网络、安全组、Pod 安全组、vSwitch 路由

业务日志里客户端 IP 不对：
  不要看 remoteAddr，改看 X-Forwarded-For
```

---

### 22.3 Pod 访问 RDS / Redis

路径：

```text
Pod
  |
  v
VPC
  |
  v
RDS / Redis
```

检查点：

```text
RDS 白名单 / 安全组
Pod 出口 IP
NAT / SNAT 后的源 IP
Terway Pod IP 或 Flannel Node IP
```

关键差异：

```text
Flannel 下，后端看到的源地址可能更偏 Node / SNAT 后地址
Terway 下，后端更可能看到 Pod 的 VPC 原生 IP
```

具体取决于 CNI、SNAT、Service、externalTrafficPolicy、负载均衡后端模式等配置。

---

## 23. 排障方法和抓包位置

### 23.1 先看入口类型

```bash
kubectl get svc -A
kubectl get ingress -A
```

判断：

```text
ClusterIP
NodePort
LoadBalancer
Ingress
```

---

### 23.2 看 CNI 类型

```bash
kubectl get pods -n kube-system | grep -E "terway|flannel"
```

---

### 23.3 看 Service 和 endpoints

```bash
kubectl get svc web -o wide
kubectl describe svc web

kubectl get endpoints web
kubectl get endpointslice -l kubernetes.io/service-name=web -o wide
```

重点看：

```text
Service type
NodePort
externalTrafficPolicy
Endpoints 是否存在
Ingress ADDRESS
Ingress Events
```

如果没有 endpoints：

```text
Service selector 不匹配 Pod label
Pod 没 Ready
readinessProbe 失败
targetPort 名字不匹配
```

---

### 23.4 看 kube-proxy 转发规则

iptables 模式：

```bash
iptables-save -t nat | grep KUBE
iptables-save -t nat | grep 32080
iptables-save -t nat | grep KUBE-SVC
iptables-save -t nat | grep KUBE-NODEPORT
iptables-save -t nat | grep KUBE-SEP
```

IPVS 模式：

```bash
ipvsadm -Ln
ipvsadm -Ln --stats
```

conntrack：

```bash
conntrack -L -p tcp | grep 32080
conntrack -L -p tcp | grep 8080
```

---

### 23.5 Flannel + CLB 抓包位置

假设 CLB 选中 Node 1，最终 Pod 在 Node 2。

#### Node 1 看 CLB 是否进来

```bash
tcpdump -i eth0 tcp port 32080 -nn
```

如果没有包：

```text
CLB 没转过来
CLB 后端健康检查失败
安全组拦截
CLB 后端服务器组不对
```

#### Node 1 看 DNAT 后包是否去 Pod B

```bash
tcpdump -i any host 172.20.2.8 and tcp port 8080 -nn
```

如果 NodePort 有包，但这里没有：

```text
kube-proxy 规则没命中
NodePort 不对
Service 没 endpoint
iptables 规则异常
```

#### Node 2 看是否收到去 Pod B 的包

```bash
tcpdump -i eth0 host 172.20.2.8 -nn
```

如果 Node 1 有发，Node 2 没收到：

```text
VPC 路由表问题
Flannel PodCIDR 路由问题
安全组 / 网络 ACL 问题
```

#### Pod B 内看是否收到请求

```bash
kubectl exec -it <pod-b> -- tcpdump -i any tcp port 8080 -nn
```

如果 Node 2 收到但 Pod 内没收到：

```text
Node 2 本机路由 / veth / CNI 问题
Pod 端口监听问题
NetworkPolicy 问题
```

---

### 23.6 Terway + ALB 抓包位置

```bash
kubectl exec -it <pod> -- tcpdump -i any tcp port 8080 -nn
kubectl logs <pod>
```

重点看 HTTP 头：

```text
X-Forwarded-For
X-Forwarded-Proto
X-Forwarded-Port
Host
```

---

## 24. 最终心智模型

可以把 ACK 网络记成这张图：

```text
                 Internet
                    |
                    v
          +-------------------+
          |   ALB / CLB / NLB |
          +-------------------+
                    |
                    v
+------------------------------------------------+
|                    VPC                         |
|                                                |
|  +-------------------+   +-------------------+ |
|  | vSwitch A         |   | vSwitch B         | |
|  |                   |   |                   | |
|  | ECS Node 1        |   | ECS Node 2        | |
|  |  +-------------+  |   |  +-------------+  | |
|  |  | Pod A       |  |   |  | Pod B       |  | |
|  |  +-------------+  |   |  +-------------+  | |
|  |                   |   |                   | |
|  +-------------------+   +-------------------+ |
|                                                |
|  Route Table                                   |
|  Security Group                                |
|  NAT Gateway                                   |
+------------------------------------------------+
```

核心映射：

```text
VPC：云上大网络
vSwitch：子网 / 可用区维度
安全组：ECS / ENI 云防火墙
路由表：云网络转发路径
Flannel：PodCIDR + VPC 路由表
Terway：ENI / Pod ENI / VPC 原生 Pod 网络
Service：K8s 服务抽象
CLB：传统负载均衡，常见于 LoadBalancer Service
ALB：七层应用负载均衡，常见于 Ingress
NAT Gateway：Pod/Node 访问公网出口
```

两条最核心路径：

```text
东西向流量：
Pod -> Service -> kube-proxy -> CNI -> Pod

南北向流量：
Client -> ALB/CLB -> Service -> CNI -> Pod
```

---

### 24.1 Flannel + CLB 心智模型

```text
Flannel + CLB：
  外部四层入口
  CLB 先进 NodePort
  kube-proxy 做 DNAT
  Flannel 通过 VPC 路由表跨节点找 PodCIDR
  conntrack 负责 NAT 回程
```

关键链路：

```text
CLB
  |
  v
NodeIP:NodePort
  |
  v
nat/PREROUTING
  |
  v
KUBE-SERVICES
  |
  v
KUBE-NODEPORTS
  |
  v
KUBE-SVC-xxxxx
  |
  v
KUBE-SEP-yyyyy
  |
  v
DNAT -> PodIP:TargetPort
  |
  v
Flannel / VPC Route
  |
  v
Pod
```

---

### 24.2 Terway + ALB 心智模型

```text
Terway + ALB：
  外部七层入口
  ALB 根据 Host/Path/Header 做路由
  ALB Ingress Controller 只负责配置 ALB
  ALB 自己承载用户流量
  后端应用通过 X-Forwarded-For 获取真实客户端 IP
  Terway 让 Pod 网络更接近 VPC 原生网络
```

关键链路：

```text
Client
  |
  v
ALB HTTP/HTTPS Listener
  |
  v
Host / Path / Header 路由
  |
  v
ALB ServerGroup
  |
  v
Pod IP / Service 后端
  |
  v
Pod
```

---

## 25. 后续学习建议

基于当前内容，下一步可以继续深入下面几个方向。

### 25.1 externalTrafficPolicy 的细节

继续展开：

```text
KUBE-EXT
KUBE-XLB
KUBE-SVL
KUBE-MARK-MASQ
```

重点理解：

```text
Cluster 为什么可能丢源 IP
Local 为什么能保留源 IP
Local 为什么要求本地 endpoint
CLB 健康检查如何影响后端节点选择
```

---

### 25.2 kube-proxy IPVS 模式

对比 iptables：

```text
iptables：规则链随机跳转
IPVS：内核虚拟服务表，调度算法更明确
```

可以学习：

```bash
ipvsadm -Ln
ipvsadm -Ln --stats
```

---

### 25.3 Terway DataPath / eBPF

深入理解：

```text
Terway 为什么能提高性能
eBPF 如何替代部分 iptables 路径
NetworkPolicy 在 Terway 中如何实现
Pod ENI / Pod 安全组如何影响真实包路径
```

---

### 25.4 ALB Ingress 高级能力

可以继续学习：

```text
TLS 证书
SNI
Host / Path / Header / Cookie 路由
灰度发布
流量镜像
重定向
固定响应
Header 改写
健康检查
后端服务器组
```

---

### 25.5 ACK 网络实战排障

建议准备一个真实集群，然后按下面路径做实验：

```text
1. 创建 Flannel 集群 + LoadBalancer Service
2. 抓 CLB -> NodePort
3. 看 iptables-save -t nat
4. 看 conntrack
5. 看 VPC 路由表 PodCIDR
6. 切换 externalTrafficPolicy: Local
7. 对比 Pod 看到的源 IP
8. 创建 Terway 集群 + ALB Ingress
9. 看 X-Forwarded-For
10. 对比 ALB 和 CLB 的数据面差异
```

---

## 一句话总结

ACK 网络体系可以这样记：

```text
ACK 网络 = 阿里云 VPC Underlay + ACK CNI + Kubernetes Service/Ingress + 云负载均衡
```

更具体地说：

```text
VPC / vSwitch / 安全组：决定云网络基础边界
Flannel / Terway：决定 Pod 如何入网、如何跨节点通信
Service：提供 Kubernetes 内部服务抽象
CLB / NLB：提供四层或传统负载均衡入口
ALB：提供七层 HTTP/HTTPS Ingress 入口
iptables / IPVS / eBPF：决定节点内核数据面如何转发和改包
conntrack：负责记住 NAT 映射和连接状态
```

最终要能在脑子里画出：

```text
Client -> ALB/CLB -> Node/Pod -> kube-proxy/Datapath -> CNI -> Pod
```

并且能回答：

```text
这一跳在哪里做 DNAT？
这一跳在哪里做 SNAT？
安全组在哪一层生效？
Service 的 ClusterIP 是不是 VPC 真实 IP？
Pod IP 是 Flannel PodCIDR，还是 Terway VPC 原生 IP？
ALB Ingress Controller 是否在数据面转发流量？
为什么 Flannel + CLB 常见路径是 CLB -> NodePort -> kube-proxy -> Pod？
为什么 Terway + ALB 更适合七层入口和复杂网络隔离？
```
