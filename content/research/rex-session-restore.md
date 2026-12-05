---
title: Rex 换设备和重启服务器后，各能恢复什么？
description: 跟随一台 Linux 开发机上的 Claude Code 和测试分屏，理解 Rex 怎样同步终端画面、在客户端离线后保留任务，以及重启后怎样重建分屏和恢复应用会话。
lang: zh-CN
archiveDate: '2026-12-03'
sourceDate: '2026-12-03'
publishedAt: '2026-12-05'
sources:
  - label: Superlogical · Rex is now available to everyone
    url: https://www.superlogical.com/updates/rex-available-to-everyone
  - label: Rex Docs · What's Rex
    url: https://www.superlogical.com/rex/docs/what-is-rex
  - label: Rex Docs · Session Restore
    url: https://www.superlogical.com/rex/docs/features/session-restore
  - label: Rex Docs · Program Resume Protocol
    url: https://www.superlogical.com/rex/docs/build/program-resume
---

你在 Mac 上让 Claude Code 修改一个 Go 项目的测试，同时在另一个分屏跑 `go test ./...`。关掉 Mac 客户端后，你从 iPad 连回同一台 Linux 开发机，两个分屏都还在，任务可能已经跑完了。若开发机也重启过，分屏看起来仍可能一样，但 Claude Code 要重新启动，再从自己保存的记录打开原来的对话。[远程访问][remote] · [会话恢复][restore]

Rex 是 Superlogical 开发的终端和多路复用器，2026 年 12 月 3 日开放下载。它用 `libghostty` 处理终端画面，由 Rex Server 管理会话、连接和程序恢复。本文沿着上述场景追踪两条路径，并说明脚本与 Agent 怎样定位和操作分屏。资料核对至 2026 年 12 月 5 日。[官方入门][intro] · [公开发布说明][release] · [作者对 libghostty 的说明][author]

## 1. 从一个项目理解 Rex 的五个对象

假设 `devbox` 上有一个 Go 项目 `api-service`。你希望一边与 Agent 对话，一边查看测试和服务日志。这个工作区在 Rex 里可以这样组织。

| 对象 | 在例子中表示什么 | 它负责的事情 |
| --- | --- | --- |
| **Server** | `devbox` 上的 Rex Server | 持有会话，运行终端及其中的程序，保存每个终端的屏幕和历史 |
| **Session** | 名为 `api-service` 的项目会话 | 组织同一项工作涉及的窗口，客户端离开后仍可存在 |
| **Window** | “开发”和“日志”两个标签页 | 每个标签页管理自己的分屏布局 |
| **Block** | 开发页里的 Claude Code 分屏、测试分屏 | 用户与程序可分别定位和操作的对象。当前常规窗口里的可见分屏是终端 |
| **Client** | Mac、iPad 或 `rex` CLI | 向服务器查询状态、发送输入、操作布局，图形客户端还负责本机显示 |

所以，在 Mac 上点击“新建分屏”时，首先要看**当前会话属于哪台 Server**。如果属于 `devbox`，新 shell 就出现在 Linux 上。它读 Linux 的仓库，用 Linux 上安装的 Go 工具链，按远端账号的权限访问文件。一次客户端连接不会把仓库复制到 Mac，也不会把运行中的进程迁移到 iPad。一个客户端可以管理多台 Server，同一台 Server 也可以服务多台设备。[对象与 CLI 定位规则][cli-guide] · [官方架构概览][intro]

Rex 为 Session、Window、Block 和 Client 分配稳定、不复用的 ID，还允许用户设置 label。人在命令行里可以写 `tests`，脚本更适合保存创建操作返回的 Block ID。这样，即使用户切换了焦点、重命名分屏，或者另一个会话里也有叫 `tests` 的分屏，后续步骤仍然能定位原对象。[CLI 目标解析规则][cli-guide]

## 2. 一次远程操作经过哪些组件

下面以 Linux 为例。图中的 Server 和 Terminal Block 是逻辑上的职责划分，不表示它们必须分别运行在独立的操作系统进程中。

```mermaid
flowchart TD
    M["Mac 原生客户端"] <--> S["Linux 上的 Rex Server"]
    I["iPad 原生客户端"] <--> S
    A["脚本或 Agent 调用 rex CLI"] <--> S
    S --> B1["开发分屏 · Terminal Block"]
    S --> B2["测试分屏 · Terminal Block"]
    B1 <--> P1["PTY ↔ shell / Claude Code"]
    B2 <--> P2["PTY ↔ go test"]
```

### 2.1 从一次回车看 PTY 的作用

**PTY（pseudo-terminal，伪终端）** 是 Unix 提供的一对相连端点。交互式程序使用其中一端，把它当成正常终端。终端实现使用另一端，向程序送入按键并读取程序写出的字节。PTY 让 shell、编辑器和 Agent CLI 保留正常的交互行为，包括读取键盘输入、获知终端尺寸、移动光标和刷新画面。[Linux pty(7)][pty] · [作者架构演示][video]

以你在远端分屏输入 `go test ./...` 并按回车为例。

1. Mac 上的 Rex 把输入送到远端目标 Block。
2. 终端实现通过对应的 PTY 把输入交给 shell。shell 在 `devbox` 的工作目录里启动 Go 工具。
3. 测试写出普通文本，有些程序还会写出颜色、光标移动等控制序列。终端实现读取这些字节，维护服务端的终端状态，并向连接的客户端分发输出。
4. Mac 更新本地显示。此时关闭整个 Mac 客户端，只会断开它和 Server 的连接。远端 PTY 仍由服务端持有，测试可以继续运行。
5. iPad 接入同一个 Session 和 Block，从服务端取得当前状态，接着显示输出。若测试已经结束，能看到什么取决于分屏是否保留以及仍可读取的终端历史。

这里有一个操作差异值得记住：**关闭客户端**意味着离开这台设备上的视图；**显式关闭远端 Block**会结束该分屏中运行的程序。对于希望命令退出后仍能查看结果的终端，可以在创建时加 `--keep-open`。[Server API 的 `block.close`][api-ref] · [CLI 命令参考][cli-ref]

### 2.2 从 Mac 连到一台 Linux 开发机

以下命令假设 Linux 已安装 Rex，Mac 已有可用的 `rex` CLI，且账号 `alice` 可以通过 SSH 登录 `devbox`。请把主机名和账号替换为实际值。

```bash
# 在 Linux 开发机上，以实际使用 Rex 的账号执行。
# 这一步适用于官方 quickstart 中使用 systemd 的个人服务。
rex server install
```

```bash
# 在 Mac 上确认非交互式 SSH 登录也能找到远端 rex
ssh alice@devbox rex version

# 列出远端会话，然后给这台服务器设置便于记忆的名称
rex -S ssh://alice@devbox ls
rex hosts add devbox ssh://alice@devbox
rex -S devbox ls
```

在 Mac 的图形客户端中，也可以通过 **Add Remote Host** 添加同一个 SSH 地址。在 iPad 上需要能访问该主机并配置相应凭据。如果使用家庭网络或私有开发机，也可以选择文档支持的 Tailscale 接入方式。Linux 和 FreeBSD 上的 Server 默认监听本机 Unix socket，Windows 上的个人服务默认使用命名管道。在 SSH 路径下，远端主机可以只对外提供 SSH 服务。[Linux 安装与快速入门][linux] · [远程访问][remote]

**断线续跑的前提是远端服务真的还活着。** 在使用 systemd 的 Linux 上，最后一个登录会话结束时，用户运行环境可能会被系统回收。官方 quickstart 用 `rex server install` 设置个人服务，远程访问文档另有关于 user lingering 的说明。测试“关闭 Mac 后是否继续运行”时，选择一台会保持开机、不会随 Mac 一起休眠的远端主机，现象最清楚。[Linux 安装][linux] · [服务器模式][modes] · [远程访问][remote]

### 2.3 远程开发的两个配套操作

假设测试报告已写到开发机的 `/tmp/test-report.json`，另有一个调试页面只监听开发机上的 `127.0.0.1:3000`。以下两条命令分别在 Mac 上执行。

```bash
# 把远端报告取回当前目录
rex cp devbox:/tmp/test-report.json ./test-report.json

# 在本机 127.0.0.1:8080 接收连接，转给开发机的 127.0.0.1:3000
rex -S devbox forward new -L 127.0.0.1:8080:127.0.0.1:3000
```

第二条命令会在前台维持转发。浏览器访问本机 8080 端口，就可以查看远端页面。转发程序在网络恢复后可以重连并使用同一组转发 Block，断线时已经打开的 TCP 连接会重置。因此，“转发配置恢复”和“浏览器原来的 TCP 连接存活”也需要分开理解。[CLI 的文件复制与转发说明][cli-ref]

## 3. 为什么另一台设备能迅速画出「同一个终端」

如果终端只会逐行打印日志，保存文本行似乎就够了。但 Neovim、交互式调试器和 Agent TUI 可以把光标移回屏幕顶部，把一段文字覆盖掉，再切换到另一块屏幕。读取最后几十行输出，未必能知道**现在屏幕上究竟有什么**。Rex 需要解决两个问题：新接入的客户端如何取得正确起点，以及之后如何与程序保持同步。[作者架构演示][video] · [libghostty 的终端快照设计][ghost-snapshot]

### 3.1 首次接入，先传当前可见状态

按作者公开演示的设计，客户端先收到足以绘制当前视口的终端状态，例如可见内容、行列数、光标与相关模式。收到 ready 标记后，用户就能看到屏幕、输入或选择文本。较早的滚动历史在后台从近到远补齐。即使原终端刷过大量内容，新用户也无需等全部历史加载完才能敲下第一个键。[作者架构演示][video] · [libghostty 快照与渐进恢复][ghost-snapshot]

这里的“快照”保存的是**终端模拟器的状态**。它回答的是“如何在另一台机器上画出这块终端，并正确解释下一批输出字节”。它不包含 Neovim、Go 编译器或 Claude 进程的堆、栈和打开的网络连接。[libghostty 快照格式][ghost-snapshot] · [程序恢复协议][resume-protocol]

### 3.2 持续同步，分发程序写给 PTY 的字节

初始状态建立后，终端实现把后续 PTY 输出分发给客户端。服务端维护权威终端状态，各客户端的终端模拟器也解释同一串字节，更新本地画面。假设程序输出“把光标移到第 3 行并重画这一行”，Mac 和 iPad 都能在已有状态上执行这个操作。来自不同客户端的输入则汇总到服务端，最终作用于同一份远端程序。[作者架构演示][video]

这套机制解释了两个看起来相反、实际可以同时成立的现象。

- **滚动位置可以不同。** Mac 可以向上翻一百行找错误，iPad 继续显示最新输出。文本选择和本地视口可以各自维护。
- **程序感知的终端尺寸需要唯一。** Mac 希望显示 160 列，iPad 可能只希望 80 列，但运行中的全屏程序要根据一个确定的行列数排版。Rex 通过 Block 的 _owner_ 决定采用哪位客户端的尺寸偏好。这里的所有权处理显示参数冲突，用户身份与访问权限另由连接和服务端账号配置处理。

如果从 `SSH + tmux` 迁移过来，两者都能让远端工作跨断线保留。常见的 tmux 用法由外层终端显示 tmux 组织的窗口与分屏。Rex 的原生客户端知道具体有哪些 Block，每个终端视图可以独立接收对应的数据流，并利用本机界面处理布局、滚动与选择。引入 `libghostty` 的价值就在这里：每台显示设备都可以运行能解释终端协议的模拟器。[tmux 使用文档][tmux] · [作者架构演示][video] · [Rex 的 `session.own_block`][api-ref]

### 3.3 控制会话与传输输出如何分工

| 客户端要做的事 | 公开接口 | 具体含义 |
| --- | --- | --- |
| 加入会话、了解布局 | `session.attach`、`session.bootstrap`、`session.view` | 获得会话中的窗口、布局、Block 等结构，并能接收后续变化 |
| 对某个终端输入 | `block.event` 或相应的终端输入方法 | 向指定 Block 发送按键、粘贴等操作 |
| 持续接收一个 Block 的输出 | `data.connect` 和 `/api/data` | 已加入会话的客户端取得一次性票据，再建立对应的数据 WebSocket |
| 读取当前屏幕和保留的历史 | `rex capture`，底层有终端 `format` 方法 | 对于脚本或 Agent，可以直接获得文本，无需自己实现终端模拟器 |

例如，新分屏出现时，客户端需要更新的是布局。新分屏里的日志每秒刷一百行时，需要持续更新的是这个终端的数据流。API 将两种变化分别表达。开发自己的集成时，`rex api list`、`rex api describe session.new_split`、`rex api call server.version` 可以直接查询所连服务器支持的方法、参数和版本。[Server API 指南][api-guide] · [Server API 方法参考][api-ref]

## 4. “恢复”到底恢复了哪一层

这是理解 Rex 最重要的边界。用同一个场景比较三种情况，观察对象是否还活着，比单看界面是否相似更可靠。

| 发生的事情 | 运行中的进程 | 重新打开时能得到什么 |
| --- | --- | --- |
| Mac 客户端退出，或网络短暂中断；远端 Server 持续运行 | 原 shell、Claude、测试进程按各自逻辑继续执行 | 重新接入同一会话，取得当前屏幕和仍保留的历史。任务可能已在离线期间结束 |
| 远端 Server 重启，或 Linux 重启后 Server 再启动 | 之前的终端子进程已结束 | Rex 重建保存的 Session、标签页、分屏和标签。分屏中的程序能恢复到哪一步，由恢复规则和程序自身能力决定 |
| 用户显式关闭某个 Block | 该 Block 中的程序随关闭而结束 | 这是结束该分屏的操作。离开设备但想保留任务时，应断开客户端连接 |

官方文档只在客户端重连情形下明确承诺服务端保有终端屏幕和历史。对于服务器重启，应分别检查**布局是否重建、程序是否重启、应用是否找回自身状态**。看到原来的标签名，无法证明原进程仍在执行。[Session Restore][restore] · [Block 生命周期][api-ref]

```mermaid
sequenceDiagram
    participant User as Mac 或 iPad 客户端
    participant Server as Rex Server
    participant Claude as Claude Code
    alt 只有客户端断开
        Claude-->>Server: 继续输出
        User->>Server: 重新接入原会话
        Server-->>User: 当前屏幕和保留的历史
    else Rex Server 重启
        Server->>Server: 重建会话和分屏
        opt 程序支持恢复且规则允许
            Server->>Claude: 启动新进程并传入对话标识
            Claude->>Claude: 读取保存的对话
        end
        User->>Server: 接入重建后的会话
        Server-->>User: 显示当前分屏
    end
```

### 4.1 为什么 Claude Code 可以回到同一段对话

这里有两个完全不同的标识。Rex 的 **Block ID** 标识“在哪个终端”；Claude 的 **Conversation ID** 标识“打开哪段对话”。应用或 hook 可以通过 **Program Resume Protocol（OSC 7577）** 告诉终端，若以后需要恢复，应执行哪条命令。以 Claude Code 为例，简化后的信息可以这样理解。

```text
Rex 中的位置     api-service 会话的开发分屏
工作目录        /home/alice/src/api-service
恢复命令        claude --resume <conversation-id> --model opus
```

Rex 验证上报信息，并依据当前的信任规则判断程序、参数、目录等是否允许。重启后，它在相应分屏里启动一个新的 Claude 进程，由 Claude 使用 Conversation ID 读取已保存的对话。能回到同一段聊天，依靠的是应用级持久化。原来的内存、网络请求和被中断的工具调用，都不能仅凭这条命令还原到中断瞬间。[程序恢复协议][resume-protocol] · [Claude Code 恢复条件][restore] · [信任与检测规则][rules]

### 4.2 一个分屏在服务器重启后有三种去向

1. **程序上报了恢复命令，且通过信任规则。** Rex 按允许的参数重新启动它。官方的 Claude Code 集成需要相应 hook、信任规则和受支持的 shell。
2. **程序未主动上报，但管理员或用户配置了匹配的 `detect` 规则。** 例如识别之前运行的某条 `ssh` 命令并重新执行。此时得到的是新 SSH 连接，应用能接回多少远端工作，取决于对端。
3. **两条路径都不适用。** 一般会回到原工作目录里的新 shell。普通 `go test` 或编译任务不会仅因布局恢复而从中断位置继续。

新进程默认使用新终端的环境。规则可以显式保留某些环境变量，例如应用的配置目录；交互时临时设置的 shell 变量或任意 `export` 不会自动全部回来。恢复开启时，Linux 个人服务通常将会话快照放在 `~/.local/state/rex/servers/<id>/snapshot`，设置了 `XDG_STATE_HOME` 则随之变化。这个目录名中的 `snapshot` 也不代表其中有整台机器的内存镜像。[Session Restore][restore] · [规则配置][rules] · [Server 更新日志][changelog]

**能让 Agent 使用 Rex，和能在重启后恢复这个 Agent，需要分别核对。** 截至核对日期，Claude Code 的集成能够上报恢复信息。官方矩阵中，Codex、OpenCode 等已有信任规则，但默认尚无相应恢复上报。因此 Codex 可以操作分屏，也可以在 Server 持续运行时从另一台设备接手；这两点不能推导出“服务器重启后默认恢复 Codex 对话”。[Agent 支持范围][agents] · [程序恢复矩阵][restore]

## 5. Coding Agent 如何可靠地操作终端

把任务换成一句具体指令：“在你旁边运行这个仓库的 Go 测试，等它跑完，告诉我哪处失败。” 对 Agent 来说，这里面有四个独立动作：确定位置、启动命令、等待结束、读取结果。Rex 为它们提供了明确的接口。

| 问题 | Rex 中的依据 |
| --- | --- |
| “你旁边”是哪台机器、哪个终端？ | `REX_SERVER` 表示服务器地址，`REX_BLOCK` 表示 Agent 所在 Block。可以显式指定会话、窗口和分屏 |
| 怎样创建测试任务？ | `rex split` 在旁边创建终端，`rex run` 默认在新标签页创建终端；两者都可直接启动命令 |
| 用户切换标签页后怎样找回测试？ | 保存创建操作返回的 Block ID |
| 怎样知道测试是否结束？ | `rex wait` 等待终端子进程退出，正常收到退出报告时返回其退出码 |
| 怎样看失败原因？ | `rex capture` 获取该终端的屏幕和仍保留的滚动历史；程序也可以自行生成结构化测试报告 |

执行 `rex skill setup` 后，Rex 会为已识别的 Agent 安装使用说明。在当前支持矩阵里，Claude Code 和 Codex 还可以使用启动 hook 获取 Rex 上下文，OpenCode 和 Pi 支持 skill。Agent 即使脱离图形界面也能通过 CLI 操作终端。如果要求它切换某台 Mac 上正在显示的会话、修改客户端设置等，还需要那台客户端在线并允许 Remote Control。[Agent 设置][agents] · [CLI 定位规则][cli-guide]

### 5.1 可复用的 Bash 示例：运行测试、保存退出码、读回屏幕

以下示例适合保存为 Bash 脚本，在 **Rex 的终端内、Go 项目根目录下**运行。执行所在机器需要安装 `rex`、`go` 和 `jq`。示例根据官方命令参考整理，此次未在真实 Rex 实例上联机执行。

```bash
#!/usr/bin/env bash
set -eu

# 把下面的新分屏留给测试。测试退出后保留屏幕，当前输入焦点保持原位。
created=$(rex split --split=below --focus=false --keep-open \
  --cwd "$PWD" --json -- go test ./...)
block=$(printf '%s\n' "$created" | jq -er '.block_ids[0]')

# 失败的测试也需要读取输出，先保存 wait 的状态再继续。
status=0
rex wait "$block" || status=$?

rex capture -b "$block" --trim
printf '\nwait exit status: %d\n' "$status"
exit "$status"
```

这个示例把 `go test` 作为新终端的启动命令，因此等到的是**测试子进程**。如果先创建一个长期运行的交互式 shell，再用 `rex send` 往里面键入 `go test ./...`，Block 的直接子进程仍是那个 shell。此时用 `rex wait` 等它，等待对象就变了。对于已经存在的交互式 REPL、数据库客户端或 Agent 对话框，`rex send --submit` 则很合适，因为目的正是给**现有程序**提交输入。[CLI 的 run、send、wait 语义][cli-ref] · [官方 Shell 脚本示例][shell]

正常情况下，退出码和屏幕各回答一个问题：退出码告诉你命令是否成功，屏幕帮助你解释原因。若 Rex 失联、Block 提前消失，或服务端未取得子进程退出状态，`rex wait` 本身也会报告错误。因此把它接到 CI 或评测平台时，应分别记录 Rex 调用是否成功、测试进程是否报告退出，以及测试产物。一次连接故障不应直接被记录为代码测试失败。[CLI 退出码与错误条件][cli-ref]

### 5.2 “程序还在工作”与“程序在等人批准”怎样分辨

两种情况都可能长时间没有新输出。支持 **Program Status Protocol（OSC 7501）** 的程序可以通过终端控制序列告诉 Rex 自己处于 `idle`、`working`、`blocked`、`done` 或 `error`。这里的 OSC 是终端协议中的一类控制序列，应用可以通过现有的终端输出通道发送它。比如一个已生成计划、正在等待批准的 Terraform 流程，可以报告 `state=blocked`、`kind=permission` 并附带说明。这个例子表达的是协议能力，具体工具是否自动上报取决于它的集成。[Program Status Protocol][status-protocol]

Rex 会把状态显示在标签页和会话选择器里，并可以发出 `terminal.program_status_changed` 事件。脚本可使用 `rex events --json` 读取实时事件，Lua 程序可通过 `rex.on(...)` 订阅关注的事件。这让人能在一组并行任务里先处理真正需要介入的那个。快捷键、按键模式、自定义动作与恢复规则则可以集中写入 `init.lua`。[状态协议与界面行为][status-protocol] · [Lua 事件][lua-events] · [配置文件][config]

| 信号 | 能回答的问题 | 适合依赖它的场景 |
| --- | --- | --- |
| OSC 7501 的 `blocked` 或 `done` | 程序如何描述自己的当前业务状态？ | 展示待处理任务、提醒使用者、触发 UI 或脚本动作 |
| OSC 7577 的恢复记录 | 服务重启后，程序希望用哪组参数继续？ | 在信任规则许可下重建编辑器或 Agent 的应用会话 |
| 测试子进程退出码 | 这一次测试命令怎样退出？ | 执行结果与故障分类 |
| 独立 verifier 的结果 | 这次修改是否满足题目或业务验收条件？ | 评测判定、统计通过率、计算 reward |

## 6. Rex 能观察到多少？以 Agent 轨迹为例

`rex capture` 对排查错误很有用，但它读到的是**一个终端当前能提供的内容**。官方文档给出每个终端约 **64 MiB** 的滚动历史，长任务输出超过保留量后，最早的内容会被淘汰。许多编辑器、分页器和 Agent TUI 使用 alternate screen（备用屏幕），这种屏幕没有通常的 scrollback。程序正在使用它时，捕获得到的是当前画面。聊天应用可能拥有完整会话历史，但这些数据由应用自己管理。[Shell 脚本与屏幕捕获][shell]

举个例子：一个 Agent 在分屏里连续调用 30 次工具，最后一屏只显示总结。即使 `rex capture` 成功，也不能据此重建第 7 次调用的完整参数、工具返回值或模型上下文。类似地，程序上报 `done` 只表明它认为某项工作完成了，未必代表隐藏测试通过。

如果将 Rex 用在 Agent Harness 或 Agentic RL 的环境里，可以把四种数据分别保留。这是从 Rex 接口边界推导出的工程分工。

| 要保留的材料 | 更合适的来源 |
| --- | --- |
| 人看到的终端及现场操作情况 | Rex 的终端视图、capture、事件 |
| 每轮模型输入输出、工具调用参数与结果 | Agent Harness 或模型调用层的结构化 trace |
| 可复查的完整测试结果与长日志 | 测试框架生成的报告、直接写入文件的日志 |
| 任务通过与否、reward | 在规定环境中独立运行的 verifier |

## 7. 放进 Sandbox 架构时，Rex 位于哪一层

Vercel Labs 的实验项目 **rex-cloud** 是一个已经公开的组合案例。它在 Vercel Sandbox 中启动 Rex Server，在 Mac 上暴露一个私有 Unix socket，再由本地后台进程通过 Sandbox 已认证的 WebSocket 接到云端 Rex socket。对 Mac 上的 Rex 来说，云环境表现为又一台可连接的主机，程序真正运行在 Sandbox 内。[rex-cloud 项目及连接方式][rex-cloud]

| 在该项目中执行的操作 | 实际改变的资源 | 对工作的影响 |
| --- | --- | --- |
| `disconnect` | 当前 Mac 与云端的连接 | 云端机器和程序可以继续运行 |
| `stop` | 云端 Sandbox 的运行状态 | 运行中的命令结束，项目保留磁盘。按这个实验项目的文档，再次启动后能找回布局，会进入新 shell，旧进程和滚动历史不保留 |

于是三层职责很清楚。**Sandbox** 提供隔离环境、文件系统与机器生命周期；**Rex** 在环境中提供可持续接入的交互终端；**Harness** 决定让 Agent 执行什么、怎样保存轨迹、何时调用 verifier。给一台机器装 Rex，程序仍按服务端账号权限运行。需要给互不信任的任务分配独立环境时，隔离边界要由底层环境提供。[rex-cloud 生命周期][rex-cloud] · [Rex 的个人、共享与登录服务模式][modes]

这一点也能从产品内部结构看出来。作者在发布讨论中说明，通用 Rex Server 核心处理的是 Block 及其组织和连接；PTY 和 VT（虚拟终端）属于终端 Block 的实现。用户文档说“Server 运行 shell”是在描述整体产品，作者说“核心不理解 PTY”是在描述内部边界。两者可以同时成立。公开的 CLI 还给出了终端以外的例子：`rex cp` 借助临时文件系统 Block 传输文件，`rex forward` 用 tunnel Block 承载转发。Rex 产品整体源码未公开，内部设计以作者演示和公开说明为依据；第三方集成的实现不能当作 Rex 核心源码。[作者的发布讨论][hn] · [CLI 命令参考][cli-ref]

## 8. 三个可以亲手验证的观察

### 实验 A：换设备后，是不是原来的 shell？

在远端 Rex 会话的一个交互式 Bash 或 Zsh 分屏里执行以下两行。变量只在这个 shell 内赋值，不要写进启动文件。

```bash
rex_probe="rex-$(date +%s)-$$"
printf 'host=%s pid=%s block=%s probe=%s\n' "$(hostname)" "$$" "$REX_BLOCK" "$rex_probe"
```

记录输出，退出 **Mac 客户端**，保留远端分屏。然后从另一台设备接入同一账号、同一 Server 和同一 Block，**只重复第二行**。如果 host、Block ID、shell PID 与刚才设置的变量值都一致，符合“重新接回原 shell”的机制。相比只看标签名，这能区分“布局看起来相同”与“进程里的临时状态还在”。[会话恢复][restore] · [Block 环境变量][cli-guide]

### 实验 B：换一个观察位置，会不会产生另一份测试？

在 Rex 的 Go 项目终端执行第 5.1 节的脚本。在另一台设备上打开同一个测试 Block，观察同一次执行。如果测试太快结束，`--keep-open` 会保留输出。分别在两台设备上滚动、选择文本，观察本地视口与远端程序状态的关系。若需要可长期归档的测试证据，可同时让测试框架写出报告，再与终端捕获比较。[Shell 脚本示例][shell] · [作者架构演示][video]

### 实验 C：检查一个程序将如何恢复

官方提供了只读查询，可以查看终端保存了哪条恢复记录。若从目标终端中的 shell 调用，可以使用该终端的 `REX_BLOCK`；如果前台正在运行 Claude，则在同一 Session 的另一分屏中，显式传入 **Claude 所在的 Block ID**。否则查到的是另一个终端。

```bash
# 把 TARGET_BLOCK_ID 改为目标终端的实际 Block ID
rex block call -b TARGET_BLOCK_ID program_resume_records
```

查看 `program`、`cwd`、`chosen`、`trusted` 和被接受的 `command`。一条带有 `claude --resume …` 的可信记录，说明 Rex 手里有“如何重新启动它”的信息。空列表则表示没有当前可用的上报记录，例如从未上报或上报程序已经退出。这个查询能观察恢复机制，无需为了验证它去重启一台仍有任务的开发机。[Session Restore 的调试说明][restore]

## 9. 阅读资料与验证边界

截至 2026 年 12 月 5 日，官方已公开提供 macOS 客户端、iPhone/iPad 客户端，以及 Linux、FreeBSD、Windows 的服务端。Windows 图形客户端仍在 alpha 测试，Linux 图形客户端仍在开发。Rex 可以自托管，官方发布说明称其免费且使用无需 Superlogical 账号。具体平台支持应以对应版本的安装页为准。[发布公告][release] · [安装与平台支持][install]

这份文档中的对象模型、命令、协议和兼容矩阵来自公开文档，终端同步设计来自作者架构演示。示例给出的是可复现步骤和预期现象，没有把它们当作本次上机实测结果。若实际部署版本与网页说明有差异，可以先看 `rex api call server.version`，再以所连 Server 返回的 API 定义为准。[Server API 指南][api-guide]

| 想深入的主题 | 优先阅读 |
| --- | --- |
| 产品定位、安装、远程连接 | [What’s Rex][intro]、[Installation][install]、[Remote Access][remote] |
| PTY、终端模拟器、快照同步 | [Linux pty(7)][pty]、[作者架构演示][video]、[libghostty Snapshots][ghost-snapshot] |
| 会话重建、程序恢复、信任规则 | [Session Restore][restore]、[Program Resume Protocol][resume-protocol]、[Resume Rules][rules] |
| Agent 集成和状态上报 | [Agents][agents]、[Program Status Protocol][status-protocol]、[Lua Events][lua-events] |
| 编写脚本或自定义客户端 | [Shell Scripting][shell]、[CLI Commands][cli-ref]、[Server API Methods][api-ref] |
| 与云端执行环境组合 | [Vercel Labs rex-cloud][rex-cloud] |

[intro]: https://www.superlogical.com/rex/docs/what-is-rex
[release]: https://www.superlogical.com/updates/rex-available-to-everyone
[author]: https://mitchellh.com/writing/superlogical
[install]: https://www.superlogical.com/rex/docs/installation
[remote]: https://www.superlogical.com/rex/docs/linux/remote-access
[linux]: https://www.superlogical.com/rex/docs/linux/installation
[modes]: https://www.superlogical.com/rex/docs/linux/server-modes
[cli-guide]: https://www.superlogical.com/rex/docs/automate/cli
[cli-ref]: https://www.superlogical.com/rex/docs/reference/cli
[api-guide]: https://www.superlogical.com/rex/docs/automate/server-api
[api-ref]: https://www.superlogical.com/rex/docs/reference/api
[shell]: https://www.superlogical.com/rex/docs/automate/shell-scripting
[agents]: https://www.superlogical.com/rex/docs/automate/agent-skill
[restore]: https://www.superlogical.com/rex/docs/features/session-restore
[rules]: https://www.superlogical.com/rex/docs/customize/resume-rules
[resume-protocol]: https://www.superlogical.com/rex/docs/build/program-resume
[status-protocol]: https://www.superlogical.com/rex/docs/build/program-status
[lua-events]: https://www.superlogical.com/rex/docs/automate/lua-events
[config]: https://www.superlogical.com/rex/docs/customize/config
[changelog]: https://www.superlogical.com/rex/changelog?platform=server
[ghost-snapshot]: https://lib.ghostty.org/vt/guide-snapshots.html
[video]: https://www.youtube.com/watch?v=Y6nFMmUPzXM
[hn]: https://news.ycombinator.com/item?id=50750082
[pty]: https://man7.org/linux/man-pages/man7/pty.7.html
[tmux]: https://github.com/tmux/tmux/wiki/Getting-Started
[rex-cloud]: https://github.com/vercel-labs/rex-cloud
