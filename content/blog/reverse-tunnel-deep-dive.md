---
title: 反向隧道深入学习
description: 从远端容器访问本地开发服务的例子出发，理解反向隧道的连接方向、协议分层、多路复用和授权边界。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - networking
sources:
  - label: RFC 9293 · Transmission Control Protocol
    url: https://www.rfc-editor.org/rfc/rfc9293.html
    revision: '2022-08'
  - label: RFC 5382 · NAT Behavioral Requirements for TCP
    url: https://www.rfc-editor.org/rfc/rfc5382.html
    revision: '2008-10'
  - label: RFC 6455 · The WebSocket Protocol
    url: https://www.rfc-editor.org/rfc/rfc6455.html
    revision: '2011-12'
  - label: RFC 9113 · HTTP/2
    url: https://www.rfc-editor.org/rfc/rfc9113.html
    revision: '2022-06'
  - label: gRPC · Core concepts, architecture and lifecycle
    url: https://grpc.io/docs/what-is-grpc/core-concepts/
  - label: RFC 9000 · QUIC
    url: https://www.rfc-editor.org/rfc/rfc9000.html
    revision: '2021-05'
  - label: RFC 4254 · The Secure Shell (SSH) Connection Protocol
    url: https://www.rfc-editor.org/rfc/rfc4254.html
    revision: '2006-01'
---

## 文档边界

本文以经授权的远端容器访问本地开发服务为例，介绍反向隧道（Reverse Tunnel）的连接方向、消息语义和工程边界。

## 1. 问题背景

我们讨论的场景是：

- 有一个远端容器镜像。
- 镜像启动后，里面运行一个业务服务。
- 容器内部还运行一个 `tunnel server`。
- 本地机器运行一个 CLI，CLI 内部实现 `tunnel client`。
- 本地 CLI 主动连接远端容器里的 `tunnel server`。
- 容器内业务服务通过环境变量，把访问地址配置成容器内的 `localhost:{tunnelServerPort}`。
- 业务请求先进入容器内的 `tunnel server`。
- `tunnel server` 再通过已经建立好的长连接，把请求转发给本地 CLI。
- 本地 CLI 根据不同 adapter，把请求代理到本地服务、Unix Socket、Kubernetes、Docker、MCP Server 或其他目标。

这个设计是成立的。它的本质是：

> 本地 CLI 主动连接远端 tunnel server，建立一条长期双向数据通道。远端容器内的业务服务访问自己的 `localhost:{port}`，请求被 tunnel server 接住，然后通过已有通道转发给本地 tunnel client。最后由本地 tunnel client 访问本地服务或其他目标，再把响应返回给远端容器。

---

## 2. 整体架构

可以抽象为：

```mermaid
flowchart TD
  subgraph Local["本地机器"]
    Client["Tunnel client（本地 CLI）"]
    Target["本地服务 127.0.0.1:3000"]
  end
  subgraph Remote["远端容器"]
    App["业务服务"]
    Server["Tunnel server"]
  end
  Client -->|主动建立长连接| Server
  App -->|连接 127.0.0.1:18080| Server
  Server -.->|沿已有连接转发业务流量| Client
  Client -->|连接本地目标| Target
```

远端容器内的业务服务以为自己访问的是：

```text
http://127.0.0.1:18080
```

实际上它访问的是容器内的 `tunnel server`。

`tunnel server` 再通过本地 CLI 已经主动建立好的连接，把请求转发到本地机器上的：

```text
127.0.0.1:3000
```

---

## 3. 关键理解：localhost 是不同的

需要特别注意：

```text
远端容器里的 127.0.0.1 ≠ 本地电脑的 127.0.0.1
```

远端容器里的：

```text
127.0.0.1:18080
```

表示的是远端容器自己的 loopback 地址。

本地机器里的：

```text
127.0.0.1:3000
```

表示的是本地机器自己的 loopback 地址。

反向隧道做的事情就是：

```text
远端容器 localhost:18080
    -> tunnel server
    -> 已建立的长连接
    -> 本地 tunnel client
    -> 本地 localhost:3000
```

所以不是远端容器真的直接访问到了你的本地 `localhost`，而是中间有一层 tunnel 转发。

---

## 4. 为什么叫反向隧道

普通正向代理通常是：

```text
本地应用 -> 代理 -> 远端目标
```

反向隧道的业务访问方向是：

```text
远端环境 -> 隧道 -> 本地服务
```

但是 TCP 连接建立方向仍然是：

```text
本地 tunnel client -> 远端 tunnel server
```

所以它“反向”的地方不是 TCP 连接真的从远端打进本地，而是：

> 业务访问方向是远端访问本地，但底层连接是本地主动建立的。

更准确地说：

```text
反向隧道 = 本地主动出站长连接 + 远端通过这条连接访问本地能力
```

---

## 5. 底层原理一：TCP 是全双工的

TCP 连接建立之后，它不是只能 client 请求、server 响应。

TCP 本质上是一个全双工字节流：

```text
A <====================> B
```

只要连接建立成功：

- A 可以向 B 写数据。
- B 也可以随时向 A 写数据。

所以本地 CLI 主动连接远端 tunnel server：

```text
local tunnel client -> remote tunnel server
```

连接建立之后，远端 tunnel server 可以在这条连接上主动发送数据给本地 tunnel client。

这就是反向隧道成立的第一个底层基础：

```text
连接是本地发起的，但数据可以双向传输。
```

---

## 6. 底层原理二：复用出站连接的网络状态

本地机器一般位于 NAT 后面，例如：

```text
本地机器 192.168.1.10
    |
家庭路由器 / 公司 NAT
    |
公网
    |
远端容器 public.example.com
```

如果远端容器想直接连接你的本地机器，通常是不行的，因为：

- 本地没有公网 IP。
- 本地路由器没有开放端口映射。
- 公司网络可能阻止入站连接。

当网络策略允许出站访问时，本地 CLI 可以主动连接远端：

```text
192.168.1.10:53000 -> public.example.com:443
```

NAT 设备会创建一条映射：

```text
内网 192.168.1.10:53000
    -> 公网出口 IP:62000
    -> public.example.com:443
```

之后远端 tunnel server 返回的数据可以沿着这条已经建立的连接回来：

```text
public.example.com:443
    -> 公网出口 IP:62000
    -> 192.168.1.10:53000
```

所以远端并不是新建连接打进本地，而是复用本地已经主动发起的连接。

本地无需为这条隧道开放公网入站端口，出站连接仍受所在网络的策略约束。

---

## 7. 真实请求路径

假设：

远端容器内业务服务配置：

```bash
API_BASE_URL=http://127.0.0.1:18080
```

本地 CLI 配置：

```yaml
tunnels:
  - name: local-api
    remote_listen: 127.0.0.1:18080
    adapter:
      type: tcp
      target: 127.0.0.1:3000
```

一次请求的路径如下。示例中的 HTTP 请求复用一条已建立并完成映射注册的隧道连接。

```mermaid
sequenceDiagram
  participant App as 容器内业务服务
  participant Server as Tunnel server
  participant Client as 本地 CLI
  participant Target as 本地开发服务
  App->>Server: 建立业务连接，请求 /api/users
  Server->>Client: OPEN（mapping_id、stream_id）
  Client->>Target: 连接 127.0.0.1:3000
  Client-->>Server: OPEN_RESULT（成功）
  Server->>Client: DATA（请求字节）
  Client->>Target: 写入请求
  Target-->>Client: 返回响应
  Client-->>Server: DATA（响应字节）
  Server-->>App: 写回响应
```

---

## 8. tunnel server 不是重新连接本地机器

需要特别注意：

`tunnel server` 并不是重新从公网主动连接本地机器。

错误理解：

```text
tunnel server -> 重新建立 TCP 连接 -> 本地 tunnel client
```

真实情况：

```text
本地 tunnel client 已经主动连接 tunnel server

之后 tunnel server 在这条已有连接中发送：
OPEN stream_id=1001
```

本地 tunnel client 收到这个消息后，自己在本地访问目标服务：

```text
tunnel client -> 127.0.0.1:3000
```

所以可以理解为：

```text
连接建立方向：本地 -> 远端
业务触发方向：远端业务服务 -> tunnel server
控制消息方向：tunnel server -> tunnel client
本地访问动作：tunnel client -> local target
响应返回方向：local target -> tunnel client -> tunnel server -> business app
```

---

## 9. 两类连接

整个系统里至少有两类连接。

### 9.1 业务连接

远端容器内业务服务连接 tunnel server：

```text
business app -> 127.0.0.1:18080 -> tunnel server
```

这是普通 TCP/HTTP 连接。

### 9.2 隧道连接

本地 tunnel client 主动连接远端 tunnel server：

```text
local tunnel client -> remote tunnel server
```

这可以是：

- TCP
- TLS over TCP
- WebSocket
- gRPC bidirectional stream
- QUIC

真正跨公网的是这条隧道连接。

---

## 10. 两个端口不要混淆

通常需要区分两个端口。

### 10.1 控制连接端口

这个端口给本地 CLI 连接远端 tunnel server。

例如：

```text
remote.example.com:443
```

本地 CLI 执行：

```bash
mycli tunnel connect wss://remote.example.com/tunnel
```

这是：

```text
本地 tunnel client -> 远端 tunnel server
```

### 10.2 容器内业务访问端口

这个端口给远端容器里的业务服务访问。

例如：

```text
127.0.0.1:18080
```

容器内业务服务配置：

```bash
API_BASE_URL=http://127.0.0.1:18080
```

这是：

```text
容器内 business app -> 容器内 tunnel server
```

---

## 11. adapter 的意义

本地 CLI 可以支持不同 adapter。

`tunnel server` 不一定知道最终目标是什么，它只需要知道：

```text
我这里来了一个请求，请转发给 tunnel client 的某个 mapping_id
```

真正怎么处理由本地 tunnel client 决定。

例如：

```yaml
tunnels:
  - name: local-api
    remote_listen: 127.0.0.1:18080
    adapter:
      type: tcp
      target: 127.0.0.1:3000

  - name: local-postgres
    remote_listen: 127.0.0.1:15432
    adapter:
      type: tcp
      target: 127.0.0.1:5432

  - name: local-mock-socket
    remote_listen: 127.0.0.1:18081
    adapter:
      type: unix
      target: /tmp/dev-mock.sock

  - name: mcp-server
    remote_listen: 127.0.0.1:19090
    adapter:
      type: http
      target: http://127.0.0.1:9900
```

抽象模型是：

```text
remote listen address -> tunnel stream -> client adapter -> target
```

所以本地 CLI 是真正的“能力出口”。

远端容器只看到：

```text
127.0.0.1:18080
127.0.0.1:15432
127.0.0.1:18081
```

背后最终能访问什么，由本地 CLI 的 adapter 配置决定。

---

## 12. tunnel 协议的核心模型

一个 tunnel 协议通常需要表达这些动作：

```text
AUTH       认证
REGISTER   注册反向代理规则
REGISTER_RESULT 确认注册结果
OPEN       打开一个逻辑连接
OPEN_RESULT 确认本地目标是否连接成功
DATA       传输数据
EOF        结束单向写入
CLOSE      关闭逻辑连接
PING/PONG  心跳
ERROR      错误通知
```

一个简单流程可能是：

```text
AUTH token=xxx

REGISTER tunnel_id=dev-client
         mapping_id=local-api
         remote_listen=127.0.0.1:18080

OPEN stream_id=1001 mapping_id=local-api

DATA stream_id=1001 payload=...

CLOSE stream_id=1001
```

### 12.1 控制消息与数据消息

可以把 tunnel message 分成两类：

| 类型 | 消息 | 职责 |
| :-- | :-- | :-- |
| 会话与控制 | `AUTH`、`REGISTER`、`REGISTER_RESULT`、`PING`、`PONG`、`ERROR` | 建立身份、声明映射、检查存活状态和报告错误 |
| 逻辑连接 | `OPEN`、`OPEN_RESULT`、`DATA`、`EOF`、`CLOSE` | 建立、传输和关闭一条具体的双向字节流 |

认证可以通过独立的 `AUTH` frame 完成，也可以在处理 `REGISTER` 时校验其中的 token。具体实现还可以结合 TLS 层的双向认证（mTLS）、HTTP header 或短期会话凭证。无论采用哪种方式，都必须先完成认证，再注册 mapping 和开放远端 listener。

### 12.2 三类标识不要混淆

一个支持多服务、多连接的 tunnel 至少需要区分三个维度：

| 标识 | 生命周期 | 表达的对象 |
| :-- | :-- | :-- |
| `tunnel_id` | 一次注册或逻辑 tunnel 会话 | 哪个 tunnel client 与 server 建立了能力通道 |
| `mapping_id` | 一条长期配置的端口映射 | 远端 listener 应转发到哪个本地目标 |
| `stream_id` | 一次真实 TCP 连接 | 交错到达的 `DATA`、`EOF` 和 `CLOSE` 属于哪条连接 |

例如：

```text
tunnel_id=dev-client
  mapping_id=web
    stream_id=101
    stream_id=102
  mapping_id=admin
    stream_id=103
```

其中 `mapping_id` 决定本地目标，`stream_id` 才是具体连接的多路复用键。不要用同一个 ID 同时承担 session、mapping 和 connection 三种语义。

### 12.3 一条业务连接的完整生命周期

推荐的连接建立顺序是：

```text
client -> server: REGISTER(tunnel_id, mappings, credential)
server -> client: REGISTER_RESULT(ok)

remote app -> server: 建立业务 TCP 连接
server -> client: OPEN(mapping_id, stream_id)
client -> local target: Dial
client -> server: OPEN_RESULT(stream_id, ok)

remote app <-> server <-> DATA(stream_id) <-> client <-> local target

任一方向读到 EOF -> 发送 EOF(stream_id) -> 对端执行 CloseWrite
双方向结束或发生错误 -> CLOSE(stream_id) -> 双端释放状态
```

`OPEN_RESULT` 可以避免 server 在本地目标尚未连接成功时就持续读取并缓存远端数据。失败结果应带有稳定错误原因，并立即清理对应 `stream_id`。

### 12.4 `EOF` 与 `CLOSE` 是不同语义

`EOF` 只表示一个方向不会再发送数据，对端应优先执行 `CloseWrite`，同时保留反方向读取能力；`CLOSE` 才表示整条逻辑连接结束。对于“请求已经发送完、响应仍在返回”的 HTTP 场景，过早把 `EOF` 当成 `CLOSE` 会截断响应。

session 断开时不能安全恢复旧 `stream_id`：双方无法证明哪些字节已经送达、确认或仍在缓冲区。常规策略是关闭全部旧 stream，新 session 重新 `REGISTER`，只接受新的业务连接。

---

## 13. Frame 是不是标准的？

不是。

Tunnel 协议里的 Frame 没有一个统一的“全行业固定标准”。

更准确地说：

> Frame 是否标准，取决于你基于什么底层协议实现 tunnel。

如果你自己基于 TCP 裸写一个 tunnel，那么 `AUTH`、`REGISTER`、`OPEN`、`DATA`、`CLOSE` 这些都是你自己定义的应用层协议。

例如你可以定义：

```go
type FrameType uint8

const (
    FrameAuth FrameType = iota + 1
    FrameRegister
    FrameOpen
    FrameData
    FrameClose
    FramePing
    FramePong
    FrameError
)
```

对应的 frame 可以长这样：

```text
+------------+-----------+------------+---------+
| frame_type | stream_id | length     | payload |
+------------+-----------+------------+---------+
| 1 byte     | 8 bytes   | 4 bytes    | N bytes |
+------------+-----------+------------+---------+
```

这里的 `frame_type` 在你的协议里是固定的，但不是互联网统一标准。

所以结论是：

```text
Tunnel Frame 不是统一标准。
Frame Type 是协议设计者定义的。
但是 OPEN / DATA / CLOSE / PING / ERROR 这些语义是通用模式。
```

---

## 14. 标准协议与自定义 tunnel frame 的关系

如果你基于成熟协议实现 tunnel，那么底层协议自己的 frame 可能是标准的。

但是你在 payload 里定义的 tunnel message 仍然是自定义的。

### 14.1 WebSocket

WebSocket 有标准 frame：

```text
TEXT
BINARY
PING
PONG
CLOSE
```

如果你在 WebSocket Binary payload 里再封装：

```text
OPEN / DATA / CLOSE
```

那么这部分还是你的自定义 tunnel 协议。

结构是：

```text
TCP
  └── TLS
      └── WebSocket 标准 Frame
          └── 自定义 Tunnel Message
                ├── AUTH
                ├── REGISTER
                ├── OPEN
                ├── DATA
                └── CLOSE
```

### 14.2 HTTP/2 / gRPC

HTTP/2 有标准 frame：

```text
HEADERS
DATA
SETTINGS
PING
WINDOW_UPDATE
RST_STREAM
GOAWAY
```

如果你用 gRPC bidirectional stream 做 tunnel，那么 HTTP/2 的多路复用、stream、flow control 已经帮你做了很多。

你只需要定义 gRPC message：

```proto
enum FrameType {
  FRAME_TYPE_UNSPECIFIED = 0;
  FRAME_TYPE_AUTH = 1;
  FRAME_TYPE_REGISTER = 2;
  FRAME_TYPE_REGISTER_RESULT = 3;
  FRAME_TYPE_OPEN = 4;
  FRAME_TYPE_OPEN_RESULT = 5;
  FRAME_TYPE_DATA = 6;
  FRAME_TYPE_EOF = 7;
  FRAME_TYPE_CLOSE = 8;
  FRAME_TYPE_ERROR = 9;
  FRAME_TYPE_PING = 10;
  FRAME_TYPE_PONG = 11;
}

message Frame {
  FrameType type = 1;
  string tunnel_id = 2;
  string mapping_id = 3;
  uint64 stream_id = 4;
  bytes payload = 5;
  string error = 6;
}
```

这里：

```text
HTTP/2 Frame 是标准的。
Frame message 是你自定义的。
```

HTTP/2 为 gRPC 调用提供连接级和流级流控，但如果一条 bidirectional RPC 里继续复用多个应用层 `stream_id`，每条逻辑 stream 的窗口、buffer 上限和公平调度仍需 tunnel 协议自己实现。

结构是：

```text
TCP
  └── TLS
      └── HTTP/2 标准 Frame
          └── gRPC Stream
              └── 自定义 Tunnel Frame
```

### 14.3 QUIC

QUIC 本身支持多路复用 stream。

你可以直接使用：

```text
一个远端业务连接 = 一个 QUIC stream
```

这样你可能不需要自己实现完整的 `stream_id` 和 `DATA frame`。

但是你仍然需要定义控制消息，例如：

```text
AUTH
REGISTER
OPEN mapping_id
ERROR
```

结构是：

```text
UDP
  └── QUIC 标准连接/stream
      └── 自定义 Tunnel 控制协议
```

### 14.4 SSH 反向端口转发

经典 SSH 反向端口转发：

```bash
ssh -R 18080:127.0.0.1:3000 user@remote-server
```

含义是：

```text
默认在 remote-server 的回环地址监听 18080。
远端主机访问自己的回环端口 18080 时，流量通过 SSH 连接转回本地。
本地再访问 127.0.0.1:3000。
```

SSH 内部有成熟的 channel 机制，类似：

```text
channel open
channel data
channel close
```

自定义隧道中的逻辑流与 SSH channel 类似，两者都用独立标识区分共用底层连接的业务连接。 [SSH 隧道深入学习](../ssh-tunnel-deep-dive/)

---

## 15. 三层协议模型

可以这样分层理解：

```text
底层传输协议
  TCP / WebSocket / HTTP/2 / QUIC

中间多路复用协议
  HTTP/2 stream / QUIC stream / yamux / smux / 自研 stream frame

上层 tunnel 语义协议
  AUTH / REGISTER / OPEN / DATA / CLOSE / ERROR
```

不同实现方式的层次如下。

### 自研 TCP 协议

```text
TCP
  └── 自定义 Frame 协议
        ├── AUTH
        ├── REGISTER
        ├── OPEN
        ├── DATA
        └── CLOSE
```

### WebSocket

```text
TCP
  └── TLS
      └── WebSocket 标准 Frame
          └── 自定义 Tunnel Message
```

### gRPC

```text
TCP
  └── TLS
      └── HTTP/2 标准 Frame
          └── gRPC Bidirectional Stream
              └── 自定义 TunnelMessage
```

### QUIC

```text
UDP
  └── QUIC 标准连接/Stream
      └── 自定义 Tunnel 控制协议
```

---

## 16. 多路复用：一条连接里跑多个逻辑连接

真实场景里，远端业务服务可能同时发很多请求：

```text
GET /api/users
GET /api/orders
POST /api/login
GET /api/projects
```

为每条业务 TCP 连接单独建立一条隧道连接，会增加握手和连接管理开销。字节流隧道按 TCP 连接分配逻辑流，一条持久 HTTP 连接可以承载多个请求。下例假设这些请求来自不同连接。

所以成熟 tunnel 一般会做多路复用。

也就是：

```text
一条物理连接
  ├── stream 1001
  ├── stream 1002
  ├── stream 1003
  └── stream 1004
```

通过 frame 区分不同逻辑连接：

```text
+---------+-----------+----------+---------+
| type    | stream_id | length   | payload |
+---------+-----------+----------+---------+
```

例如：

```text
OPEN  stream_id=1001 mapping=local-api
DATA  stream_id=1001 payload="GET /api/users HTTP/1.1..."
CLOSE stream_id=1001

OPEN  stream_id=1002 mapping=local-api
DATA  stream_id=1002 payload="GET /api/orders HTTP/1.1..."
CLOSE stream_id=1002
```

`tunnel client` 根据 `stream_id` 把各条业务连接的字节分发到对应的本地连接。

---

## 17. 最小实现可以只转发 TCP 字节流

如果你只是做 TCP tunnel，那么 tunnel server 不需要理解 HTTP。

它只需要：

```text
从 appConn 读字节
封装成 DATA frame
发送给 tunnel client

从 tunnel client 收 DATA frame
写回 appConn
```

因此这些协议都可以通过 TCP tunnel 透传：

```text
HTTP
PostgreSQL
Redis
gRPC
MySQL
自定义 TCP 协议
```

也就是说：

```text
最小 tunnel = 字节搬运 + stream 多路复用
```

如果未来需要 L7 能力，可以在 HTTP adapter 里做：

```text
Header 改写
Host 改写
Path rewrite
鉴权注入
请求日志
流量录制
Mock
限流
审计
```

但是这些不是 tunnel 底层必须能力。

---

## 18. Go 实现视角

以下伪代码只说明收发职责。实际实现需要在控制通道上完成认证，再开放已授权的映射。共享连接由单一接收循环解码并按 stream_id 分发，发送端统一串行写入完整帧。

### 18.1 tunnel server 职责

`tunnel server` 跑在远端容器中，主要负责：

```text
1. 接收本地 tunnel client 的长连接。
2. 鉴权 tunnel client。
3. 接收 REGISTER 请求。
4. 在远端容器内监听 remote_listen 端口。
5. 接收容器内业务服务连接。
6. 为每个业务连接创建 stream_id。
7. 通过 tunnel 连接发送 OPEN / DATA / CLOSE。
8. 把 tunnel client 返回的数据写回业务连接。
```

伪代码：

```go
// 示意：接收已认证的控制连接与注册请求
ctrlConn := receiveAuthorizedRegistration()
go dispatchFramesByStreamID(ctrlConn)

ln, _ := net.Listen("tcp", "127.0.0.1:18080")

for {
    appConn, _ := ln.Accept()

    streamID := newStreamID()
    bindStream(streamID, appConn)

    sendFrame(ctrlConn, Frame{
        Type:      FrameOpen,
        MappingID: "local-api",
        StreamID:  streamID,
    })

    go relayAfterOpenResult(appConn, ctrlConn, streamID)
}
```

### 18.2 tunnel client 职责

`tunnel client` 跑在本地 CLI 中，主要负责：

```text
1. 主动连接远端 tunnel server。
2. 鉴权 tunnel server。
3. 注册 tunnel mapping。
4. 接收 OPEN stream。
5. 根据 mapping_id 找 adapter。
6. 连接本地目标。
7. 在 tunnel stream 和本地连接之间双向复制数据。
8. 处理重连、心跳、日志、权限控制。
```

伪代码：

```go
// 示意：建立 TLS 连接并验证服务端身份
tunnelConn := connectTLS("remote.example.com:443")

sendFrame(tunnelConn, Frame{
    Type:  FrameAuth,
    Token: token,
})

sendFrame(tunnelConn, Frame{
    Type:         FrameRegister,
    TunnelID:     "dev-client",
    Mappings: []Mapping{{
        ID:         "local-api",
        RemoteAddr: "127.0.0.1:18080",
        LocalAddr:  "127.0.0.1:3000",
    }},
})

for {
    frame := readFrame(tunnelConn)

    switch frame.Type {
    case FrameOpen:
        localConn, _ := net.Dial("tcp", "127.0.0.1:3000")
        bindStream(frame.StreamID, localConn)
        go copyLocalConnToTunnel(localConn, tunnelConn, frame.StreamID)

    case FrameData:
        localConn := getLocalConn(frame.StreamID)
        localConn.Write(frame.Payload)

    case FrameClose:
        closeLocalConn(frame.StreamID)

    case FrameError:
        handleError(frame)
    }
}
```

底层本质就是：

```text
accept socket
connect socket
read bytes
write bytes
frame multiplexing
```

---

## 19. 工程实现需要处理的问题

### 19.1 认证

`tunnel client` 和 `tunnel server` 必须互相认证。

可以使用：

```text
Token
mTLS
签名请求
短期凭证
一次性会话码
```

### 19.2 授权

不要让远端随便指定本地目标。

危险设计：

```text
server -> client: OPEN target=127.0.0.1:22
server -> client: OPEN target=/var/run/docker.sock
server -> client: OPEN target=169.254.169.254
```

更安全的设计：

```text
server -> client: OPEN mapping_id=local-api
client 根据本地配置决定 local-api 到底对应什么目标
```

也就是说：

```text
远端只需要知道 mapping_id，不需要知道真实 local target。
```

### 19.3 心跳

长连接可能被 NAT、防火墙、LB 清理。

需要：

```text
PING
PONG
TCP keepalive
应用层 heartbeat
```

### 19.4 重连

本地 CLI 断线后要重新连接。

重连后需要重新注册：

```text
REGISTER local-api
REGISTER local-db
REGISTER local-mock-socket
```

旧 stream 应该全部关闭。

### 19.5 流控和背压

如果远端请求很快，本地服务很慢，不能无限缓存。

需要：

```text
buffer 限制
窗口大小
写阻塞
暂停读取
WINDOW_UPDATE
```

否则可能内存暴涨。

### 19.6 半关闭

TCP 有半关闭语义：

```text
我不再写了，但我还可以继续读。
```

例如请求体发完了，但还要等响应。

你的 tunnel 协议最好能表达：

```text
FIN_WRITE
CLOSE_READ
CLOSE_STREAM
RESET_STREAM
```

否则有些协议可能表现异常。

### 19.7 日志和审计

建议记录：

```text
谁连接了 tunnel server
注册了哪些 tunnel mapping
访问了哪个 mapping_id
每次连接开始和结束时间
传输了多少字节
失败原因
```

---

## 20. 安全边界

这个能力很强，也很危险。

因为本地 CLI 可以访问本地资源，所以远端容器理论上可能通过 tunnel 间接访问：

```text
127.0.0.1:22
127.0.0.1:5432
127.0.0.1:6379
/var/run/docker.sock
公司内网服务
云厂商 metadata 地址
本地文件服务
```

建议默认限制：

```text
1. tunnel client 必须认证 tunnel server。
2. tunnel server 必须认证 tunnel client。
3. 每个 tunnel mapping 必须显式声明。
4. 默认禁止访问任意地址。
5. adapter 必须有 allowlist。
6. 不要默认允许访问 169.254.169.254。
7. 不要默认允许访问 /var/run/docker.sock。
8. 远端监听地址默认绑定 127.0.0.1，不要绑定 0.0.0.0。
9. 支持 token 过期和会话撤销。
10. 记录访问日志。
```

尤其是远端容器内的监听端口应该默认绑定：

```text
127.0.0.1:18080
```

不要默认绑定：

```text
0.0.0.0:18080
```

否则外部用户也可能访问这个 tunnel 入口。

---

## 21. 推荐实现路线

如果目标是快速做出稳定可用版本，不建议第一版从裸 TCP 自研所有细节。

推荐第一版：

```text
gRPC bidirectional stream + 自定义 TunnelMessage
```

原因：

```text
1. HTTP/2 已经提供传输层 stream 和基础 flow control，减少裸 TCP framing 工作。
2. gRPC 方便定义 protobuf message。
3. 双向流天然适合 tunnel control channel。
4. TLS、认证、负载均衡、可观测性更容易接入。
5. Go 生态支持成熟。
```

第一版协议可以很简单：

```proto
syntax = "proto3";

package tunnel.v1;

service TunnelService {
  rpc Connect(stream TunnelFrame) returns (stream TunnelFrame);
}

enum FrameType {
  FRAME_TYPE_UNSPECIFIED = 0;
  FRAME_TYPE_AUTH = 1;
  FRAME_TYPE_REGISTER = 2;
  FRAME_TYPE_REGISTER_RESULT = 3;
  FRAME_TYPE_OPEN = 4;
  FRAME_TYPE_OPEN_RESULT = 5;
  FRAME_TYPE_DATA = 6;
  FRAME_TYPE_EOF = 7;
  FRAME_TYPE_CLOSE = 8;
  FRAME_TYPE_ERROR = 9;
  FRAME_TYPE_PING = 10;
  FRAME_TYPE_PONG = 11;
}

message Mapping {
  string id = 1;
  string remote_listen = 2;
}

message TunnelFrame {
  FrameType type = 1;
  string tunnel_id = 2;
  string mapping_id = 3;
  uint64 stream_id = 4;
  bytes payload = 5;
  string error = 6;
  bool ok = 7;
  repeated Mapping mappings = 8;
}
```

后续如果需要更高性能或更底层控制，可以考虑：

```text
QUIC stream
WebSocket binary tunnel
yamux/smux over TCP
自研 TCP multiplexing protocol
```

---

## 22. 适合的业务场景

这种反向隧道适合：

```text
远端 sandbox 访问本地开发服务
远端 AI agent 访问本地 MCP server
远端容器访问本地 mock server
远端任务访问本地数据库
远端 webhook 回调到本地
远端环境访问本地 IDE / browser devtools
本地 CLI 给远端容器临时提供能力
远端容器访问本地 Kubernetes 上下文
受控容器访问明确授权的开发服务
```

在有明确授权的 AI sandbox 场景中，可以只映射一个开发用 MCP 服务：

```text
远端 AI sandbox 容器
  -> 访问 http://127.0.0.1:18080
  -> tunnel server
  -> 本地 CLI
  -> 已授权的本地开发用 MCP server
```

---

## 23. 最终总结

反向隧道的底层原理是：

> 利用本地客户端在网络策略允许时发起的一条长期全双工连接，复用既有的出站连接；远端 server 在收到远端业务连接后，把每个业务连接映射成一个逻辑 stream，通过这条长连接发送给本地 client；本地 client 再连接真实目标，并在真实目标连接和 tunnel stream 之间双向搬运字节。

可以记成：

```text
反向隧道
= 本地主动出站长连接
+ TCP 全双工
+ 逻辑 stream 多路复用
+ 远端监听端口
+ 本地 adapter 转发
```

最关键的理解是：

```text
远端容器访问自己的 localhost
    -> tunnel server 捕获请求
    -> 通过本地 CLI 主动建立的长连接转发
    -> 本地 CLI 访问本地 localhost 或其他目标
    -> 响应沿原路返回
```

Frame 协议方面需要记住：

```text
WebSocket / HTTP/2 / QUIC / SSH 各自定义了协议层的消息、帧或通道。
你自己 tunnel 里的 AUTH / REGISTER / OPEN / DATA / CLOSE 是应用层自定义协议。
它们在你的系统里固定，但不是全行业统一标准。
```

对于你的场景，推荐第一版实现：

```text
gRPC bidirectional stream + 自定义 TunnelFrame + 本地 adapter allowlist
```

这样既能快速实现，又能保留后续演进到 QUIC、yamux/smux 或自研高性能协议的空间。
