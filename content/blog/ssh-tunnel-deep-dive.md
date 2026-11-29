---
title: 'SSH 隧道深入学习：从 -L/-R/-D 到 Unix Socket、ProxyJump、ControlMaster 与 TUN/TAP'
description: 从本地、远程和动态转发入手，理解 SSH 如何在一条连接上复用 channel，再看 Unix socket、跳板机、连接复用与 TUN/TAP 包隧道。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - networking
sources:
  - label: RFC 4254 · The Secure Shell (SSH) Connection Protocol
    url: https://www.rfc-editor.org/rfc/rfc4254.html
    revision: '2006-01'
  - label: OpenSSH ssh(1)
    url: https://man.openbsd.org/OpenBSD-7.8/ssh.1
    revision: OpenBSD 7.8
  - label: OpenSSH ssh_config(5)
    url: https://man.openbsd.org/OpenBSD-7.8/ssh_config.5
    revision: OpenBSD 7.8
  - label: OpenSSH sshd_config(5)
    url: https://man.openbsd.org/OpenBSD-7.8/sshd_config.5
    revision: OpenBSD 7.8
  - label: OpenSSH · Protocol extensions
    url: https://github.com/openssh/openssh-portable/blob/V_10_2_P1/PROTOCOL
    revision: V_10_2_P1
  - label: iproute2 · ip-address(8)
    url: https://man7.org/linux/man-pages/man8/ip-address.8.html
---

> 面向已经理解 CNI / Linux 网络 / 反向隧道 / Go + gRPC 双向流隧道的人。
>
> 本文目标：把 SSH 隧道从“几个命令参数”理解成一个完整的 **加密长连接 + channel 多路复用 + 多种转发语义** 的通用隧道系统。

## 1. 整体心智模型

你之前自己实现的 Go + gRPC 反向隧道模型大概是：

```text
local tunnel client  ----长期连接---->  remote tunnel server

remote listen port
   |
   | 收到新 TCP 请求
   v
创建 tunnel_id
   |
   | OPEN / DATA / EOF / CLOSE
   v
通过已有长连接送回 local client
   |
   v
local adapter 连接本地服务
```

SSH 隧道非常接近这个模型，只是 SSH 已经把很多通用能力标准化、工程化了。

SSH 的基础结构是：

```text
ssh client  ------------------ SSH TCP connection ------------------> sshd server
              加密 / 认证 / 多路复用 / flow control / channel 管理
```

在 SSH 里面：

| 你自己实现的概念 | SSH 里的对应物 |
| --- | --- |
| 底层 gRPC bidirectional stream | 一条 SSH transport connection，通常是 TCP 22 |
| tunnel_id | SSH channel |
| mapping_id | `-L` / `-R` / `-D` 这类 forwarding 配置 |
| OPEN | `SSH_MSG_CHANNEL_OPEN` |
| DATA | `SSH_MSG_CHANNEL_DATA` |
| EOF | `SSH_MSG_CHANNEL_EOF` |
| CLOSE | `SSH_MSG_CHANNEL_CLOSE` |
| flow control / 背压 | SSH channel window |
| heartbeat | SSH keepalive / ServerAlive / ClientAlive |
| 多 TCP 连接复用 | 多个 SSH channel 复用在一条 SSH 连接中 |

所以 SSH 隧道不是魔法。它本质上是：

```text
一个 TCP 连接里跑 SSH 协议
SSH 协议里再复用多个 channel
每个 channel 对应一个具体的 shell / exec / sftp / TCP forwarding connection
```

也就是说：

```text
一条 SSH TCP 连接
local ssh client  ===================================>  remote sshd
                    加密 / 认证 / 多路复用 / channel

里面可以有很多 channel：

channel A: shell
channel B: sftp
channel C: -L 某个具体 TCP 连接，direct-tcpip
channel D: -R 某个具体 TCP 连接，forwarded-tcpip
channel E: -D 某个 SOCKS 目标连接，direct-tcpip
```

---

## 2. `ssh -L`：Local Forwarding，本地正向转发

### 2.1 命令形式

```bash
ssh -N -L 18080:127.0.0.1:80 user@remote
```

含义：

```text
在本地监听 127.0.0.1:18080
本地有人访问 127.0.0.1:18080 时
通过 SSH 连接转发到 remote 侧
然后由 remote 侧连接 127.0.0.1:80
```

### 2.2 路径图

```text
本地应用
  |
  | TCP connect 127.0.0.1:18080
  v
本地 ssh client 监听端口
  |
  | SSH channel: direct-tcpip
  | 加密封装在 TCP 22 里
  v
remote sshd
  |
  | TCP connect 127.0.0.1:80
  v
remote 上的目标服务
```

### 2.3 和自研 tunnel 对照

`-L` 是：

```text
入口在 local
出口在 remote
```

它不是你之前重点实现的“反向隧道”，而是更普通的“正向隧道”。

典型用途：

```text
我本地访问 localhost:18080
其实是在访问 remote 内网里的 127.0.0.1:80 / 10.x.x.x:8080 / DB 等
```

例如：

```bash
ssh -N -L 15432:127.0.0.1:5432 user@db-bastion
psql -h 127.0.0.1 -p 15432
```

这里：

```text
本地 15432 只是入口
真正连接数据库的是 remote SSH server 那一侧
```

---

## 3. `ssh -R`：Remote Forwarding，远程反向转发

### 3.1 命令形式

```bash
ssh -N -R 18080:127.0.0.1:3000 user@remote
```

含义：

```text
在 remote 上监听 127.0.0.1:18080
remote 上有人访问 127.0.0.1:18080 时
通过已有 SSH 连接把数据带回 local
然后 local ssh client 连接本地 127.0.0.1:3000
```

这就是你之前反向隧道模型的 SSH 成熟版。

### 3.2 路径图

```text
remote 上的访问者
  |
  | TCP connect remote:18080
  v
remote sshd 监听的端口
  |
  | SSH channel: forwarded-tcpip
  | 复用在 local -> remote 的 SSH 长连接里
  v
local ssh client
  |
  | TCP connect 127.0.0.1:3000
  v
local 本地服务
```

重点是：**连接建立方向仍然是 local -> remote。**

```bash
ssh -N -R 18080:127.0.0.1:3000 user@remote
```

这条命令启动时，是你的本地机器主动连接 remote 的 sshd：

```text
local:ssh-client  --->  remote:sshd:22
```

但是之后 remote 上访问 `18080` 的请求，可以沿着这条已经建立好的 SSH 连接“回到本地”。

这和你之前的反向隧道完全一样：

```text
你的模型：

local tunnel client  --->  remote tunnel server
remote 监听端口
remote 请求通过已有长连接回到 local adapter

SSH -R：

local ssh client     --->  remote sshd
remote sshd 监听端口
remote 请求通过已有 SSH 连接回到 local ssh client
```

### 3.3 `ssh -R 18080:127.0.0.1:3000 user@remote` 完整请求路径

假设：

```text
local 机器：
  127.0.0.1:3000 运行一个 Web 服务

remote 机器：
  sshd 运行在 22
  sshd 帮我们监听 127.0.0.1:18080
```

启动命令：

```bash
ssh -N -R 18080:127.0.0.1:3000 user@remote
```

阶段 1：建立 SSH 长连接。

```text
local:ssh
  |
  | TCP connect remote:22
  v
remote:sshd

完成：
- TCP 三次握手
- SSH key exchange
- server host key 校验
- 用户认证
- 建立加密连接
```

阶段 2：SSH client 向 sshd 请求 remote listen。

```text
request name: tcpip-forward
bind address: 默认通常是 localhost / 127.0.0.1
bind port: 18080
```

然后 remote 上出现监听：

```bash
remote$ ss -ltnp | grep 18080
LISTEN 0 128 127.0.0.1:18080 ...
```

当 remote 上有人执行：

```bash
remote$ curl http://127.0.0.1:18080
```

路径是：

```text
remote curl
  |
  | TCP connect 127.0.0.1:18080
  v
remote sshd
  |
  | 发现这个端口是 -R 创建的 remote forwarding
  | 打开一个 SSH channel: forwarded-tcpip
  v
local ssh client
  |
  | local ssh client 根据 -R 配置
  | TCP connect 127.0.0.1:3000
  v
local Web 服务
```

数据返回路径反过来：

```text
local Web 服务
  |
  v
local ssh client
  |
  | SSH channel data
  v
remote sshd
  |
  v
remote curl
```

所以这条命令的本质是：

```text
把 remote:18080 暴露成 local:3000 的入口
```

如果想进一步了解反向隧道如何复用出站连接、管理逻辑流和限制可访问的本地服务，可以接着读 [《反向隧道深入学习》](../reverse-tunnel-deep-dive/)。

---

## 4. `ssh -D`：Dynamic Forwarding，本地 SOCKS 代理

### 4.1 命令形式

```bash
ssh -N -D 1080 user@remote
```

含义：

```text
本地 ssh client 监听 127.0.0.1:1080
它不是固定转发到某一个 host:port
而是作为一个 SOCKS4/SOCKS5 代理
应用每次请求告诉它：我要访问 example.com:443
ssh client 再通过 SSH 连接让 remote sshd 去连接 example.com:443
```

### 4.2 路径图

```text
浏览器 / curl / 应用
  |
  | SOCKS5 connect 127.0.0.1:1080
  | 目标：example.com:443
  v
local ssh client SOCKS server
  |
  | SSH channel: direct-tcpip
  v
remote sshd
  |
  | TCP connect example.com:443
  v
example.com
```

### 4.3 和 `-L` 的区别

`-L` 是固定目标：

```bash
ssh -L 18080:10.0.0.5:8080 user@remote
```

```text
本地 18080 永远转到 remote 侧看到的 10.0.0.5:8080
```

`-D` 是动态目标：

```bash
ssh -D 1080 user@remote
```

```text
本地 1080 是 SOCKS 代理
每个请求都可以指定不同目标
```

例如：

```bash
curl --socks5-hostname 127.0.0.1:1080 https://example.com
curl --socks5-hostname 127.0.0.1:1080 https://github.com
curl --socks5-hostname 127.0.0.1:1080 https://internal.service
```

每次都走同一条 SSH 连接，但每个目标会打开不同的 SSH channel。

### 4.4 Remote Dynamic Forwarding

还有一个容易忽略的模式：

```bash
ssh -N -R 1080 user@remote
```

注意这里没有写：

```text
:host:port
```

这时含义是：

```text
remote 上监听 1080
remote 上的应用把它当 SOCKS 代理
目标由 remote 侧 SOCKS client 动态指定
但是最终由 local 侧去连接目标
```

路径：

```text
remote app
  -> remote SOCKS :1080
  -> SSH
  -> local ssh client
  -> arbitrary target
```

这很像你自研反向隧道里的：

```text
remote 侧开一个动态代理入口
local adapter 根据请求目标动态出流量
```

---

## 5. SSH Channel 是什么

你可以把 SSH channel 理解成：

> **SSH 连接内部的一条虚拟子连接。**

一条 SSH TCP 连接长这样：

```text
local:ssh  ================= encrypted TCP connection =================> remote:sshd
```

但这条连接里面可以同时跑很多东西：

```text
channel 0: shell session
channel 1: sftp
channel 2: local forwarding connection A
channel 3: local forwarding connection B
channel 4: remote forwarding connection C
channel 5: X11 forwarding
...
```

逻辑上像这样：

```text
一条 TCP 连接
┌──────────────────────────────────────────────┐
│ SSH encrypted transport                      │
│                                              │
│  ┌─────────────┐  ┌─────────────┐            │
│  │ channel 0   │  │ channel 1   │            │
│  │ shell       │  │ tcp forward │            │
│  └─────────────┘  └─────────────┘            │
│                                              │
│  ┌─────────────┐  ┌─────────────┐            │
│  │ channel 2   │  │ channel 3   │            │
│  │ tcp forward │  │ sftp        │            │
│  └─────────────┘  └─────────────┘            │
└──────────────────────────────────────────────┘
```

这和你之前实现里的 `tunnel_id` 非常像：

```text
tunnel_id = 应用层虚拟连接 ID
SSH channel = SSH 标准协议里的虚拟连接 ID
```

区别是你自己需要设计：

```text
OPEN / DATA / EOF / CLOSE / window / backpressure / mapping 管理
```

而 SSH 已经标准化了：

```text
SSH_MSG_CHANNEL_OPEN
SSH_MSG_CHANNEL_DATA
SSH_MSG_CHANNEL_WINDOW_ADJUST
SSH_MSG_CHANNEL_EOF
SSH_MSG_CHANNEL_CLOSE
```

SSH 的 DATA 也不是无限发的。它有 channel window，发送方必须根据 window size 和 maximum packet size 发送数据；window 消耗后，需要对方发送 `SSH_MSG_CHANNEL_WINDOW_ADJUST` 才能继续。

这就是 SSH 内置的 flow control / 背压机制。

---

## 6. `direct-tcpip` 与 `forwarded-tcpip`

这两个名字一开始很绕，但可以用“谁触发 channel 打开”来理解。

### 6.1 `direct-tcpip`

`direct-tcpip` 用于：

```text
本地 forwarding / dynamic forwarding 触发的 TCP 连接
```

也就是：

```bash
ssh -L ...
ssh -D ...
```

例如：

```bash
ssh -N -L 18080:127.0.0.1:80 user@remote
```

当本地有人访问：

```bash
curl http://127.0.0.1:18080
```

本地 ssh client 会对 remote sshd 说：

```text
我要打开一个 channel
类型是 direct-tcpip
请你在 remote 那边连接 127.0.0.1:80
```

所以：

```text
direct-tcpip = 我这边收到连接，我直接要求对端去连某个 TCP 目标
```

### 6.2 `forwarded-tcpip`

`forwarded-tcpip` 用于：

```text
remote forwarding 触发的 TCP 连接
```

也就是：

```bash
ssh -R ...
```

例如：

```bash
ssh -N -R 18080:127.0.0.1:3000 user@remote
```

当 remote 上有人访问：

```bash
curl http://127.0.0.1:18080
```

remote sshd 会对 local ssh client 说：

```text
有一个连接打到了我这里的 remote forward 端口
我要打开一个 channel
类型是 forwarded-tcpip
请你按照之前 -R 的配置处理
```

所以：

```text
forwarded-tcpip = 对端监听的 remote forwarding 端口收到了连接，于是把连接转发回我这边
```

### 6.3 一句话区分

```text
-L / -D 产生 direct-tcpip
-R      产生 forwarded-tcpip
```

更形象一点：

```text
direct-tcpip:
  local ssh client 主动要求 remote sshd 去连接某个目标

forwarded-tcpip:
  remote sshd 因为 remote forwarded port 被访问，
  所以主动打开 channel 把请求送回 local ssh client
```

---

## 7. EOF / CLOSE / Half-close

你之前已经理解：

```text
EOF 不等于 CLOSE
EOF 表示一个方向不再发送数据
CLOSE 表示整个 tunnel/channel 要关闭
```

SSH 也是这个模型。

```text
TCP FIN / CloseWrite
    ≈ SSH_MSG_CHANNEL_EOF

TCP connection close / fd close
    ≈ SSH_MSG_CHANNEL_CLOSE
```

所以你前面实现 Go 反向隧道时强调的 `CloseWrite`，在理解 SSH channel 时仍然非常重要。

一个 channel 可以出现这种状态：

```text
local -> remote 方向 EOF
remote -> local 方向仍然可以 DATA
最终两边都完成后才 CLOSE
```

这对于 HTTP、数据库协议、代理协议、长连接协议都很重要。

---

## 8. SSH 和自研 Go + gRPC 反向隧道的对照

| 能力 | 自研 Go + gRPC 要做 | SSH 已内置 |
| --- | --- | --- |
| 加密 | 需要 TLS / mTLS / token | SSH transport 加密 |
| 身份认证 | token、证书、JWT、mTLS | password / public key / cert |
| 服务端身份校验 | 自己设计 | known_hosts / host key |
| 多路复用 | mapping_id + tunnel_id | SSH channel |
| 流控 | 自己设计窗口或依赖 gRPC/TCP | channel window |
| EOF/CLOSE | 自己定义协议 | 标准 `CHANNEL_EOF` / `CHANNEL_CLOSE` |
| remote port listen | 自己在 tunnel server listen | `ssh -R` |
| local port listen | 自己在 client listen | `ssh -L` |
| SOCKS 代理 | 自己实现 SOCKS | `ssh -D` |
| 日志排查 | 自己加 debug log | `ssh -v/-vv/-vvv` |
| 安全策略 | 自己做 allowlist | `AllowTcpForwarding` / `PermitOpen` / `GatewayPorts` 等 |
| 重连 | 通常仍要自己处理 | SSH 本身不自动恢复 forwarding，需要 autossh/systemd/脚本辅助 |

SSH 不是完全替代你自己的 tunnel。你的 Go + gRPC tunnel 仍然有价值，尤其在这些场景：

```text
1. 需要嵌入到自己的产品协议里
2. 需要自定义 adapter：HTTP、gRPC、Unix socket、K8s API、Agent RPC
3. 需要业务级鉴权、租户隔离、审计、限流
4. 需要服务发现、mapping 动态下发
5. 需要和控制面结合，例如 agent / sandbox / container runtime
6. 需要跨语言 SDK，而不是依赖系统 ssh 命令
```

可以这样理解：

```text
SSH tunnel = 成熟通用工具
自研 tunnel = 产品内核能力
```

---

## 9. Unix Socket Forwarding

### 9.1 Unix Socket Forwarding 是什么

之前讲的 `-L` 是 TCP 版本：

```bash
ssh -N -L 18080:127.0.0.1:8080 user@remote
```

意思是：

```text
local TCP :18080
  -> SSH
  -> remote TCP 127.0.0.1:8080
```

Unix socket forwarding 则是把 socket 文件转发过去，例如：

```text
/var/run/docker.sock
/run/containerd/containerd.sock
/tmp/app.sock
```

它的心智模型是：

```text
local Unix socket / local TCP port
  -> local ssh
  -> SSH encrypted channel
  -> remote sshd
  -> remote Unix socket / remote TCP port
```

### 9.2 典型场景：转发 remote Docker socket

假设 remote 上有：

```text
/var/run/docker.sock
```

你想在本地访问 remote Docker daemon：

```bash
ssh -N \
  -L /tmp/remote-docker.sock:/var/run/docker.sock \
  user@remote
```

路径是：

```text
local docker client
  |
  | Unix socket connect /tmp/remote-docker.sock
  v
local ssh
  |
  | SSH secure channel
  v
remote sshd
  |
  | Unix socket connect /var/run/docker.sock
  v
remote dockerd
```

然后本地执行：

```bash
docker -H unix:///tmp/remote-docker.sock ps
```

你会看到 remote 机器上的容器。

注意：**Docker socket 权限非常大**。能访问 `/var/run/docker.sock` 基本等价于能控制 remote 上的 Docker daemon，进一步通常能获得很高的主机权限。

### 9.3 Unix socket 到 TCP 的组合

Unix socket forwarding 不一定只能 socket 到 socket，也可以组合。

#### local Unix socket -> remote TCP

```bash
ssh -N \
  -L /tmp/remote-web.sock:127.0.0.1:8080 \
  user@remote
```

路径：

```text
local /tmp/remote-web.sock
  -> SSH
  -> remote 127.0.0.1:8080
```

#### local TCP -> remote Unix socket

```bash
ssh -N \
  -L 18080:/tmp/app.sock \
  user@remote
```

路径：

```text
local 127.0.0.1:18080
  -> SSH
  -> remote /tmp/app.sock
```

这个在调试只暴露 Unix socket 的服务时很有用，例如某些 daemon、sidecar、container runtime、内部 agent。

### 9.4 Remote Unix Socket Forwarding

`-R` 也支持 Unix socket。

例如：

```bash
ssh -N \
  -R /tmp/local-app.sock:/tmp/app.sock \
  user@remote
```

路径：

```text
remote app
  |
  | connect /tmp/local-app.sock
  v
remote sshd
  |
  | SSH secure channel
  v
local ssh
  |
  | connect /tmp/app.sock
  v
local app
```

这其实就是 Unix socket 版本的反向隧道。

和你之前自研 gRPC 反向隧道对照：

```text
你自研：
  remote listen port
    -> tunnel server
    -> gRPC stream
    -> local tunnel client
    -> local adapter

SSH Unix socket -R：
  remote listen socket
    -> remote sshd
    -> SSH channel
    -> local ssh client
    -> local Unix socket
```

### 9.5 Unix Socket Forwarding 的权限控制

sshd 侧有专门配置：

```text
AllowStreamLocalForwarding
StreamLocalBindUnlink
StreamLocalBindMask
```

常见报错：

```text
bind: Address already in use
cannot bind to path /tmp/xxx.sock
```

排查：

```bash
ls -l /tmp/remote-docker.sock
rm -f /tmp/remote-docker.sock

ssh -N \
  -o StreamLocalBindUnlink=yes \
  -L /tmp/remote-docker.sock:/var/run/docker.sock \
  user@remote
```

### 9.6 Unix Socket Forwarding 实验

remote 上准备一个 Unix socket 服务：

```bash
remote$ rm -f /tmp/echo.sock
remote$ socat -v UNIX-LISTEN:/tmp/echo.sock,fork EXEC:'/bin/cat'
```

local 上建立转发：

```bash
local$ rm -f /tmp/remote-echo.sock
local$ ssh -N -vvv \
  -L /tmp/remote-echo.sock:/tmp/echo.sock \
  user@remote
```

local 访问：

```bash
local$ printf 'hello over ssh unix socket\n' | socat - UNIX-CONNECT:/tmp/remote-echo.sock
```

观察：

```bash
local$ ls -l /tmp/remote-echo.sock
local$ lsof -U | grep remote-echo
remote$ lsof -U | grep echo.sock
```

抓包时你不会看到 `/tmp/echo.sock` 本身的网络包，因为 Unix socket 不走 IP 网络。跨机器那一段只能看到 SSH TCP 连接：

```bash
local$ sudo tcpdump -i any -nn 'tcp port 22'
```

---

## 10. ProxyJump / `-W`

### 10.1 先理解跳板机问题

假设你有：

```text
local laptop
  |
  | 可以访问
  v
bastion / jump host
  |
  | 可以访问
  v
private node: 10.0.1.23
```

local 不能直接访问 `10.0.1.23:22`，但是 bastion 可以。

传统方式是：

```bash
local$ ssh user@bastion
bastion$ ssh root@10.0.1.23
```

这叫“先登录跳板机，再从跳板机登录目标机器”。

更好的方式是：

```bash
local$ ssh -J user@bastion root@10.0.1.23
```

### 10.2 ProxyJump 的路径

命令：

```bash
ssh -J user@bastion root@10.0.1.23
```

逻辑路径：

```text
local ssh
  |
  | SSH connection 1
  v
bastion sshd
  |
  | bastion 侧 TCP connect 10.0.1.23:22
  v
target sshd
```

关键点：

> local 最终仍然是在和 target sshd 做 SSH 协议，只是中间 TCP 连接被 bastion 帮忙转发了。

不是说 bastion 替你登录了 target，而是：

```text
bastion 只是 TCP relay / tunnel 中继
```

这和你自己实现的 tunnel 很像：

```text
local ssh client
  -> bastion sshd
  -> target sshd

其中 bastion 的角色类似 tunnel server / relay
```

### 10.3 `-W host:port` 是什么

`-W` 是更底层的积木。

命令：

```bash
ssh user@bastion -W 10.0.1.23:22
```

含义：

```text
把当前 ssh client 的 stdin/stdout
通过 SSH secure channel
直接转发到 bastion 机器看到的 10.0.1.23:22
```

路径：

```text
local stdin/stdout
  -> local ssh
  -> SSH channel
  -> bastion sshd
  -> TCP connect 10.0.1.23:22
```

它没有本地监听端口，也没有 shell。它就是把当前进程的 stdin/stdout 变成一条 TCP 隧道。

### 10.4 `ProxyCommand + -W`

以前常见配置是：

```ssh-config
Host private-node
  HostName 10.0.1.23
  User root
  ProxyCommand ssh user@bastion -W %h:%p
```

然后：

```bash
ssh private-node
```

展开后大概是：

```text
ssh private-node
  |
  | 启动 ProxyCommand
  v
ssh user@bastion -W 10.0.1.23:22
  |
  | 把 stdin/stdout 接到 target:22
  v
target sshd
```

`%h` 是目标 host，`%p` 是目标 port。

现在 `ProxyJump` 更简洁：

```ssh-config
Host private-node
  HostName 10.0.1.23
  User root
  ProxyJump user@bastion
```

然后直接：

```bash
ssh private-node
```

### 10.5 多级跳板

命令：

```bash
ssh -J user@jump1,user@jump2 root@10.0.2.33
```

路径：

```text
local
  -> jump1
  -> jump2
  -> target 10.0.2.33:22
```

可以类比：

```text
local ssh client
  -> tunnel relay 1
  -> tunnel relay 2
  -> final ssh server
```

你之前学反向隧道时关注的是：

```text
连接建立方向 local -> remote
数据可以双向
```

ProxyJump 关注的是另一个问题：

```text
我到不了 target，但 jump host 到得了 target
所以把 target:22 这条 TCP 连接通过 jump host 转出来
```

### 10.6 ProxyJump 实验

假设：

```text
local 可以 ssh bastion
bastion 可以 ssh target
local 不能直连 target
```

先验证：

```bash
local$ ssh user@bastion hostname
local$ ssh root@target hostname
# 这条可能失败，因为 local 不能直连 target

local$ ssh user@bastion 'ssh root@target hostname'
# 这条可以，但属于先登录 bastion 再登录 target
```

使用 ProxyJump：

```bash
local$ ssh -vvv -J user@bastion root@target hostname
```

重点观察日志里的：

```text
Setting implicit ProxyCommand
-W
Authenticated to target
```

在 bastion 上观察连接：

```bash
bastion$ ss -tnp | grep ':22'
```

你会看到 bastion 同时有：

```text
local -> bastion:sshd
bastion -> target:22
```

这证明 bastion 是中继点。

---

## 11. ControlMaster：SSH 连接复用

### 11.1 ControlMaster 解决什么问题

正常情况下你执行：

```bash
ssh remote hostname
ssh remote uptime
ssh remote date
scp file remote:/tmp/
```

每一次都会经历：

```text
TCP connect
SSH version exchange
key exchange
host key verify
user authentication
open session channel
execute command
close
```

ControlMaster 的目标是：

> 第一次建立一条 SSH master connection，后续多个 `ssh/scp/sftp` 命令复用这条连接。

### 11.2 两层复用，不要混淆

你之前已经理解：

```text
SSH connection 内部可以复用多个 channel
```

ControlMaster 是更外面一层：

```text
多个 ssh 命令进程
  -> 本地 control socket
  -> 一个 master ssh 进程
  -> 一条 SSH TCP connection
  -> 多个 SSH channel
```

图：

```text
ssh remote hostname
ssh remote uptime
scp a.txt remote:/tmp/
        |
        v
~/.ssh/control socket
        |
        v
master ssh process
        |
        v
one TCP connection to remote:22
        |
        v
channel 1: exec hostname
channel 2: exec uptime
channel 3: sftp/scp
```

所以这里有两层概念：

```text
SSH channel multiplexing：
  协议层复用

ControlMaster：
  OpenSSH 客户端进程层复用
```

### 11.3 基础配置

编辑：

```bash
vim ~/.ssh/config
```

加入：

```ssh-config
Host myremote
  HostName remote.example.com
  User root

  ControlMaster auto
  ControlPath ~/.ssh/cm-%r@%h:%p
  ControlPersist 10m
```

含义：

```text
ControlMaster auto：
  如果已有 master，就复用；没有就创建新连接

ControlPath：
  本地 control socket 路径

ControlPersist 10m：
  最后一个会话退出后，master 继续后台保留 10 分钟
```

更推荐：

```bash
mkdir -p ~/.ssh/cm
chmod 700 ~/.ssh/cm
```

配置：

```ssh-config
Host myremote
  HostName remote.example.com
  User root
  ControlMaster auto
  ControlPath ~/.ssh/cm/%C
  ControlPersist 10m
```

### 11.4 实验：观察复用效果

第一次：

```bash
time ssh myremote hostname
```

第二次：

```bash
time ssh myremote uptime
```

第二次通常明显更快，因为不需要重新 key exchange 和认证。

查看 control socket：

```bash
ls -l ~/.ssh/cm/
```

查看 master 状态：

```bash
ssh -O check myremote
```

关闭 master：

```bash
ssh -O exit myremote
```

停止接受新复用，但已有连接继续：

```bash
ssh -O stop myremote
```

### 11.5 动态添加 forwarding

有了 master 后，可以后续动态添加端口转发。

先建立 master：

```bash
ssh -MNf myremote
```

参数含义：

```text
-M：master mode
-N：不执行远程命令
-f：认证后转入后台
```

然后动态添加本地转发：

```bash
ssh -O forward -L 18080:127.0.0.1:8080 myremote
```

取消：

```bash
ssh -O cancel -L 18080:127.0.0.1:8080 myremote
```

这非常像你自研 tunnel 里的：

```text
AddMapping
RemoveMapping
```

区别是：

```text
自研 tunnel：
  你自己实现控制面 API

OpenSSH：
  通过 control socket + ssh -O 操作 master process
```

### 11.6 ControlMaster 的注意点

#### 注意 1：master 的身份会被复用

后续命令走的是 master 的连接身份。

比如 master 是：

```bash
ssh root@remote
```

后续复用时就是 root 那条连接。

#### 注意 2：Agent / X11 forwarding 跟 master 绑定

如果第一次 master 没有启用某些 forwarding，后续某个命令临时加参数时，可能不是你以为的效果。

#### 注意 3：control socket 是本地敏感资源

```bash
ls -l ~/.ssh/cm/
```

目录权限建议：

```bash
chmod 700 ~/.ssh/cm
```

因为本地能访问 control socket 的用户，可能可以借用已有 master 连接。

---

## 12. `ssh -w`：TUN/TAP 包隧道

### 12.1 先区分：`-L/-R/-D` 和 `-w`

前面的转发都是 stream：

```text
TCP stream
Unix socket stream
stdio stream
```

`ssh -w` 是网络设备级别：

```text
IP packet / Ethernet frame
  -> tun/tap device
  -> ssh
  -> remote sshd
  -> tun/tap device
  -> routing / bridge
```

`-w local_tun[:remote_tun]` 会请求 client 和 server 之间的 tunnel device forwarding。

### 12.2 TUN 和 TAP 的区别

```text
TUN：
  三层设备
  处理 IP packet
  像点对点三层隧道

TAP：
  二层设备
  处理 Ethernet frame
  可以承载 ARP、MAC、广播
  更像虚拟网卡接入二层网络
```

对于 CNI / Linux 网络学习来说，这个对照很关键：

```text
ssh -L/-R/-D：
  应用层端口转发，不参与内核路由表作为网卡

ssh -w Tunnel point-to-point：
  创建 tun 设备，内核路由可以把某个网段的 IP 包送进 tun

ssh -w Tunnel ethernet：
  创建 tap 设备，可以和 bridge 结合，承载二层帧
```

### 12.3 `ssh -w` 的整体路径

假设 local 创建 `tun0`，remote 创建 `tun0`：

```text
local process
  |
  | 访问 10.99.0.2
  v
local route table
  |
  | route says: 10.99.0.0/24 dev tun0
  v
local tun0
  |
  | IP packet 被 ssh 读取
  v
local ssh
  |
  | SSH encrypted connection
  v
remote sshd
  |
  | IP packet 写入 remote tun0
  v
remote kernel routing
  |
  v
remote network / process
```

这里和 `-L` 最大区别是：

```text
-L：
  应用主动连接 127.0.0.1:18080
  ssh 负责转发这个 TCP stream

-w：
  应用访问某个 IP
  Linux route 决定包进 tun0
  ssh 负责搬运 IP packet
```

所以 `ssh -w` 更接近 VPN，而不是端口转发。

### 12.4 服务端配置

remote 的 `/etc/ssh/sshd_config` 需要允许：

```text
PermitTunnel yes
```

或者更严格：

```text
PermitTunnel point-to-point
```

修改后：

```bash
sudo systemctl reload sshd
# 或
sudo systemctl reload ssh
```

不同发行版服务名可能是 `sshd` 或 `ssh`。

### 12.5 Linux 上的简单 TUN 实验

假设：

```text
local 机器：192.168.1.10
remote 机器：192.168.1.20
SSH 可以从 local 连接 remote
```

目标：

```text
local tun0:  10.255.0.1/30
remote tun0: 10.255.0.2/30
```

#### remote 配置 sshd

remote：

```bash
sudo vim /etc/ssh/sshd_config
```

加入或修改：

```text
PermitTunnel point-to-point
```

reload：

```bash
sudo systemctl reload sshd || sudo systemctl reload ssh
```

#### local 建立 tunnel

local：

```bash
sudo ssh -fN -w 0:0 \
  -o Tunnel=point-to-point \
  -o ExitOnForwardFailure=yes \
  user@remote
```

这里：

```text
-w 0:0：
  local 用 tun0
  remote 用 tun0

Tunnel=point-to-point：
  三层 TUN 模式

-fN：
  SSH 在后台运行，只保持隧道，不执行远端命令
```

#### 配置 local tun0

local：

```bash
sudo ip addr add 10.255.0.1 peer 10.255.0.2/30 dev tun0
sudo ip link set tun0 up
```

#### 配置 remote tun0

remote：

```bash
sudo ip addr add 10.255.0.2 peer 10.255.0.1/30 dev tun0
sudo ip link set tun0 up
```

#### 测试

local：

```bash
ping 10.255.0.2
```

remote：

```bash
ping 10.255.0.1
```

观察路由：

```bash
ip addr show tun0
ip route
```

抓包：

```bash
sudo tcpdump -i tun0 -nn
sudo tcpdump -i any -nn 'tcp port 22'
```

你会看到两层现象：

```text
tun0 上：
  ICMP 10.255.0.1 <-> 10.255.0.2

真实物理网卡上：
  只有 local <-> remote 的 SSH TCP:22 加密流量
```

这就是典型隧道现象：

```text
内层包：
  10.255.0.1 -> 10.255.0.2 ICMP

外层包：
  local_ip -> remote_ip TCP 22
```

### 12.6 扩展成跨网段路由

假设 remote 后面还有一个网段：

```text
remote 内网：10.10.0.0/24
remote tun0：10.255.0.2
local tun0：10.255.0.1
```

local 上加路由：

```bash
sudo ip route add 10.10.0.0/24 via 10.255.0.2 dev tun0
```

remote 上需要打开转发：

```bash
sudo sysctl -w net.ipv4.ip_forward=1
```

如果 remote 内网机器不知道怎么回 local 的流量，有两个选择。

#### 方案 A：内网网关加回程路由

在 remote 内网网关上加：

```bash
ip route add 10.255.0.0/30 via <remote机器内网IP>
```

#### 方案 B：remote 做 SNAT

remote：

```bash
sudo iptables -t nat -A POSTROUTING \
  -s 10.255.0.0/30 \
  -d 10.10.0.0/24 \
  -j MASQUERADE
```

路径：

```text
local process
  -> route 10.10.0.0/24 via tun0
  -> ssh -w
  -> remote tun0
  -> remote routing
  -> remote 内网
```

这个时候，你就真正把 SSH 当成一个临时 VPN 了。

### 12.7 TAP / ethernet 模式怎么理解

TAP 是二层模式。

配置方向：

```bash
sudo ssh -fN -w 0:0 \
  -o Tunnel=ethernet \
  user@remote
```

心智模型：

```text
local tap0
  |
  | Ethernet frame
  v
SSH
  |
  v
remote tap0
```

TAP 可以进入 bridge：

```bash
sudo ip link add br0 type bridge
sudo ip link set tap0 master br0
sudo ip link set br0 up
sudo ip link set tap0 up
```

但是它比 TUN 更复杂，因为二层有：

```text
MAC
ARP
广播
桥接环路
MTU
安全边界
```

对于当前 CNI 学习路径，建议先重点掌握 TUN：

```text
route -> tun0 -> ssh -> remote tun0 -> route
```

TAP 可以等你把 Linux bridge / VXLAN / VLAN / veth 再串起来后再深入。

---

## 13. 完整实验与排查方法

### 13.1 实验一：观察 `ssh -L`

remote 上启动服务：

```bash
remote$ python3 -m http.server 8000 --bind 127.0.0.1
remote$ curl http://127.0.0.1:8000
```

local 上建立 local forwarding：

```bash
local$ ssh -N -vvv -L 18080:127.0.0.1:8000 user@remote
```

另开 local 终端：

```bash
local$ curl http://127.0.0.1:18080
```

local 上看监听：

```bash
ss -ltnp | grep 18080
lsof -iTCP:18080 -sTCP:LISTEN -n -P
```

你会看到监听者是本地的 `ssh` 进程。

local 上抓包：

```bash
sudo tcpdump -i any -nn 'tcp port 18080 or tcp port 22'
```

你会看到两类流量：

```text
1. 本地 curl -> 127.0.0.1:18080
2. local ssh -> remote:22
```

但你不会在 local 上看到直接访问 remote:8000，因为 remote:8000 是由 remote sshd 在 remote 机器上连接的。

remote 上抓包：

```bash
sudo tcpdump -i lo -nn 'tcp port 8000'
```

你会看到：

```text
remote sshd -> 127.0.0.1:8000
```

这证明 `-L` 的出口在 remote 侧。

### 13.2 实验二：观察 `ssh -R`

local 上启动服务：

```bash
local$ python3 -m http.server 3000 --bind 127.0.0.1
local$ curl http://127.0.0.1:3000
```

local 上建立 remote forwarding：

```bash
local$ ssh -N -vvv -R 18080:127.0.0.1:3000 user@remote
```

remote 上看监听：

```bash
remote$ ss -ltnp | grep 18080
```

通常你会看到：

```text
LISTEN 0 128 127.0.0.1:18080 ...
```

remote 上访问：

```bash
remote$ curl http://127.0.0.1:18080
```

路径是：

```text
remote curl
  -> remote sshd:18080
  -> SSH channel forwarded-tcpip
  -> local ssh client
  -> local 127.0.0.1:3000
```

local 上观察连接：

```bash
local$ ss -tnp | grep 3000
```

你会看到 local ssh 进程连接了本地服务：

```text
127.0.0.1:xxxxx -> 127.0.0.1:3000
```

抓包验证：

```bash
local$ sudo tcpdump -i lo -nn 'tcp port 3000'
remote$ sudo tcpdump -i lo -nn 'tcp port 18080'
remote$ sudo tcpdump -i any -nn 'tcp port 22'
```

你会看到：

```text
remote:18080 是明文 HTTP 请求入口
remote<->local 的跨机器链路只有 SSH:22 加密流量
local:3000 是明文 HTTP 服务访问
```

也就是说，SSH 隧道包了中间那一段。

### 13.3 实验三：观察 `ssh -D`

local 启动 SOCKS 代理：

```bash
ssh -N -vvv -D 1080 user@remote
```

使用 curl 走 SOCKS：

```bash
curl --socks5-hostname 127.0.0.1:1080 https://example.com
```

建议用 `--socks5-hostname`，这样 DNS 解析也尽量交给 SOCKS 远端路径处理，而不是本地提前解析。

观察本地监听：

```bash
ss -ltnp | grep 1080
```

你会看到本地 `ssh` 监听 `1080`。

抓包：

```bash
local$ sudo tcpdump -i any -nn 'tcp port 1080 or tcp port 22'
remote$ sudo tcpdump -i any -nn 'tcp port 443'
```

你会看到：

```text
local app -> local ssh:1080 是 SOCKS 请求
local ssh -> remote:sshd:22 是加密 SSH
remote sshd -> example.com:443 是真实目标连接
```

### 13.4 常用排查命令

看本地监听：

```bash
ss -ltnp
lsof -iTCP -sTCP:LISTEN -n -P
```

定位：

```text
-L / -D：监听一般在 local ssh 进程
-R：监听一般在 remote sshd 进程
```

看已建立连接：

```bash
ss -tnp
lsof -iTCP -sTCP:ESTABLISHED -n -P
```

重点看：

```text
谁连接了谁？
是 ssh 进程连目标服务？
还是 sshd 进程连目标服务？
```

这能直接判断出口在哪一侧。

看 SSH debug 日志：

```bash
ssh -N -vvv -L 18080:127.0.0.1:8000 user@remote
ssh -N -vvv -R 18080:127.0.0.1:3000 user@remote
ssh -N -vvv -D 1080 user@remote
```

重点搜索这些日志：

```text
Local forwarding listening
Remote connections from
channel
direct-tcpip
forwarded-tcpip
open confirm
connect failed
administratively prohibited
```

看 sshd 配置：

```bash
sudo sshd -T | grep -i forwarding
sudo sshd -T | grep -i gatewayports
sudo sshd -T | grep -i permitopen
```

重点配置：

```text
AllowTcpForwarding
GatewayPorts
PermitOpen
PermitListen
DisableForwarding
AllowStreamLocalForwarding
PermitTunnel
```

### 13.5 常见错误一：remote 上外部机器访问不了 `-R` 端口

你执行：

```bash
ssh -N -R 18080:127.0.0.1:3000 user@remote
```

然后在 remote 本机：

```bash
curl http://127.0.0.1:18080
```

可以。

但是其他机器访问：

```bash
curl http://remote_ip:18080
```

不行。

原因通常是：

```text
remote forwarding 默认只监听 127.0.0.1
```

你需要：

```bash
ssh -N -R 0.0.0.0:18080:127.0.0.1:3000 user@remote
```

并且 remote 的 sshd_config 需要允许：

```text
GatewayPorts clientspecified
```

或者：

```text
GatewayPorts yes
```

然后重启 sshd。

### 13.6 常见错误二：`open failed: administratively prohibited`

常见原因：

```text
1. sshd 禁止 forwarding
2. AllowTcpForwarding no
3. PermitOpen 限制了目标
4. PermitListen 限制了监听
5. 用户权限或 Match block 限制
```

排查：

```bash
sudo sshd -T | grep -Ei 'allowtcpforwarding|permitopen|permitlisten|disableforwarding|gatewayports'
```

### 13.7 常见错误三：目标服务只监听了错误地址

例如你以为 local 有服务：

```text
127.0.0.1:3000
```

但实际服务监听在：

```text
0.0.0.0:3000
```

这个通常没问题，因为 `127.0.0.1` 也能访问。

但如果服务只监听在容器 IP、Pod IP、某个特定网卡 IP，就可能不通。

检查：

```bash
ss -ltnp | grep 3000
```

确认：

```text
LISTEN 127.0.0.1:3000
LISTEN 0.0.0.0:3000
LISTEN [::]:3000
```

---

## 14. 能力总览表

### 14.1 基础 forwarding

| 能力 | 命令 | 入口 | 出口 | Channel 类型 |
| --- | --- | --- | --- | --- |
| 本地端口转发 | `ssh -L` | local | remote | `direct-tcpip` |
| 远程端口转发 | `ssh -R` | remote | local | `forwarded-tcpip` |
| 本地 SOCKS | `ssh -D` | local SOCKS | remote 动态目标 | `direct-tcpip` |
| 远程 SOCKS | `ssh -R port` | remote SOCKS | local 动态目标 | `forwarded-tcpip` 相关 |

### 14.2 高级 forwarding

| 能力 | 命令 / 配置 | 本质 |
| --- | --- | --- |
| Unix socket 转发 | `-L local_socket:remote_socket` / `-R remote_socket:local_socket` | 转发 Unix domain socket stream |
| 跳板机 | `ssh -J` / `ProxyJump` | SSH over forwarding |
| stdio 转发 | `ssh -W host:port` | stdin/stdout 变成 TCP tunnel |
| 连接复用 | `ControlMaster` / `ControlPersist` | 多个 ssh 复用一个 master 连接 |
| 动态管理 | `ssh -O forward/cancel/check/exit` | 操作已有 master 连接 |
| TUN/TAP | `ssh -w` / `Tunnel yes` | L3/L2 tunnel |
| X11 转发 | `ssh -X` / `ssh -Y` | GUI channel forwarding |
| Agent 转发 | `ssh -A` | 转发 ssh-agent socket |
| keepalive | `ServerAliveInterval` | 协议层保活 |
| 策略限制 | `AllowTcpForwarding` / `PermitOpen` / `GatewayPorts` | server 侧安全控制 |

### 14.3 Stream 隧道 vs Packet 隧道

| 能力 | 入口 | 出口 | 转发对象 | 是否影响 Linux 路由 |
| --- | --- | --- | --- | --- |
| `-L` | local TCP | remote TCP / socket | 字节流 | 否 |
| `-R` | remote TCP | local TCP / socket | 字节流 | 否 |
| `-D` | local SOCKS | remote 动态 TCP | 字节流 | 否 |
| Unix socket forwarding | TCP 或 Unix socket | TCP 或 Unix socket | 字节流 | 否 |
| ProxyJump | SSH client | target sshd | SSH 连接流 | 否 |
| `-W` | stdin/stdout | host:port | 字节流 | 否 |
| ControlMaster | 本地 control socket | 复用原 SSH 连接 | SSH session/channel | 否 |
| `ssh -w` TUN | tun 设备 | tun 设备 | IP 包 | 是 |
| `ssh -w` TAP | tap 设备 | tap 设备 | Ethernet 帧 | 是，二层/bridge 相关 |

最核心区别：

```text
Unix socket / ProxyJump / -W / ControlMaster：
  都还是“流”的世界

ssh -w：
  进入“包”的世界
```

---

## 15. 最终总结

一开始可以把 SSH 隧道理解成：

```text
SSH 隧道 = -L / -R / -D
```

学完整套能力后，应该升级成：

```text
SSH 隧道 = SSH connection protocol 提供的 channel 多路复用能力，
在它之上实现 TCP forwarding、Unix socket forwarding、SOCKS proxy、
X11 forwarding、agent forwarding、stdio forwarding，甚至 TUN/TAP packet tunnel。
```

最重要的几句话：

```text
-L：入口在 local，出口在 remote
-R：入口在 remote，出口在 local
-D：入口在 local SOCKS，出口在 remote，目标动态决定

Unix socket forwarding：
  把 TCP port 的转发能力扩展到 Unix domain socket

ProxyJump / -W：
  把“访问目标 SSH server 的 TCP 连接”通过跳板机转过去

ControlMaster：
  多个 ssh/scp/sftp 命令复用一个 SSH master connection

ssh -w：
  不再只是转发 TCP 字节流，而是转发 IP 包或以太网帧
```

和你自研 Go + gRPC tunnel 对照：

```text
SSH 已经内置：
  加密
  认证
  channel 多路复用
  flow control
  EOF/CLOSE
  TCP forwarding
  Unix socket forwarding
  SOCKS
  jump host
  control socket
  keepalive
  server policy

你自研 tunnel 更适合：
  产品级控制面
  动态 mapping 下发
  多租户鉴权
  adapter 插件
  gRPC / HTTP aware routing
  容器 / sandbox / agent 集成
  tracing / metrics / audit
```

如果你未来要继续深入，可以按这个顺序：

```text
第一步：动手实验 -L / -R / -D
第二步：Unix socket forwarding，尤其是 Docker/containerd socket
第三步：ProxyJump / -W，理解跳板机本质
第四步：ControlMaster，理解 OpenSSH 工程化复用
第五步：ssh -w TUN，进入 route / tun / iptables / packet tunnel
第六步：对照 WireGuard / VXLAN / CNI overlay
```

最终心智模型：

```text
-L/-R/-D 是 TCP 流隧道
Unix socket forwarding 是本地 IPC 流隧道
ProxyJump/-W 是 SSH 登录链路隧道
ControlMaster 是 SSH 连接复用
ssh -w 是真正进入内核路由体系的包隧道
```
