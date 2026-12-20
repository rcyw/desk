---
title: gVisor 的 Sentry 如何冻结任务、保存内核对象，再让应用在内存页加载完之前继续运行？
description: 从 Python 智能体的第 17 步追踪一次快照与恢复，分析线程如何续跑、文件描述符如何保持共享偏移，以及访问尚未载入的内存页时谁在等待。
kind: article
lang: zh-CN
publishedAt: '2026-12-20'
topics:
  - agent-infrastructure
  - linux-systems
sources:
  - label: gvisor/gvisor
    url: https://github.com/gvisor/gvisor
    revision: f18b604f65bef122a6eb850be6fdf8d05abed73d
  - label: agent-substrate/substrate
    url: https://github.com/agent-substrate/substrate
    revision: 5235b2433431e820cd4995e7c78d8d8dba67e72e
---

[gVisor 源码基线 f18b604f65be](https://github.com/gvisor/gvisor/tree/f18b604f65bef122a6eb850be6fdf8d05abed73d) · [Substrate 调用端 5235b24](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/kodata/internal_flags.json#L20-L28) · [保存入口](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/state/state.go#L121-L205) · [恢复入口](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/restore.go#L378-L596) · [页加载器](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L1833-L1949)

[上一篇](../agent-substrate-gvisor-checkpoint-restore/)跟到 `ateworker-gvisor` 调用 `runsc checkpoint` 和 `runsc restore`。这次从命令行再向下走一层，跟到真正停住应用线程、把对象写成字节、把字节重新映射进应用地址空间的地方。

假设一个 Python Agent 已经执行到第 17 步。它有两个线程，一个正在计算，一个阻塞在读操作上。它通过 `dup` 得到两个共享文件偏移量的描述符，还持有一块很大的匿名内存。恢复后第一个请求只需要访问其中几页。

**如果只保存这块内存，恢复后谁知道线程该从哪条指令继续执行？如果只保存线程和文件描述符，Python 堆里的对象又从哪里来？如果所有页都要读完才能启动，`-background` 节省的是什么时间？**

以下沿同一个例子回答。重点是 Linux 上的完整内存快照，以 systrap 为平台示例。上游代码固定在 Go 模块 `gvisor.dev/gvisor@v0.0.0-20261220001645-f18b604f65be`。Substrate 侧只用于核对调用约定，未取得实际集群中 runsc 的构建信息，两份提交不能当作同一生产构建的证明。文中行号链接均指向具体提交。

## 一、先分清三种状态

| 状态 | 第 17 步的例子 | 谁负责恢复 |
| --- | --- | --- |
| 应用可见的内核状态 | 线程、架构寄存器、虚拟地址映射、两个 FD 指向同一打开文件 | Sentry 的 Kernel、Task、MM、VFS 和 pkg/state |
| 应用与内核管理的数据页 | Python 堆、用户栈、匿名映射、由 MemoryFile 承载的文件数据 | pgalloc.MemoryFile 与页加载器 |
| 新宿主环境的运行资源 | Go goroutine、平台执行上下文、实际宿主 FD、挂载与外部资源 | runsc/boot、平台实现和各对象的恢复钩子 |

这里最容易混淆的是两套地址。Python 对象指针位于应用虚拟地址空间，恢复时需要让应用原来的地址重新看到正确内容。Sentry 内部的 Go 指针则可以变成新的地址，只要重建出来的对象引用关系正确。

```mermaid
flowchart TD
    A["Python Agent"] --> T["线程及寄存器"]
    A --> F["FD 3 与 FD 7"]
    A --> M["用户虚拟地址"]
    T --> K["Sentry 对象图"]
    F --> K
    M --> V["VMA 与 PMA"]
    V --> K
    V --> P["MemoryFile 区间"]
    K --> C["checkpoint.img"]
    P --> D["pages_meta.img"]
    P --> B["pages.img"]
    R["新宿主资源"] --> N["恢复后的 Sentry"]
    C --> N
    D --> N
    B --> N
```

图里画的是未压缩、页数据独立保存的常见路径。[文件名定义](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/state/checkpointfiles/checkpointfiles.go#L22-L37) 直接标明了三者职责。开启压缩、使用独立文件系统分组或者切换版本时，要重新核对布局。

## 二、一次 checkpoint 如何进入 Sentry

`runsc` 命令行进程负责整理参数、文件和控制请求。真正遍历 TaskSet 的代码在已经托管应用的 Sentry 里。对于同一沙箱里的多个应用容器，保存共享内核一次即可。

```mermaid
sequenceDiagram
    participant W as Worker
    participant R as runsc
    participant B as Sentry 控制入口
    participant K as Kernel
    participant P as MemoryFile
    W->>R: checkpoint 指定沙箱和目录
    R->>R: 解析选项并准备输出文件
    R->>B: Checkpoint 控制请求
    B->>B: Loader.save 与 preSave
    B->>K: Pause 和 ReceiveTaskStates
    K-->>B: 任务已停且平台状态已收齐
    B->>K: SaveTo
    par 独立页文件
        K->>P: 扫描并写入选中区间
    and 内核对象
        K->>K: 编码 CPU 特征和内核对象图
    end
    P-->>K: 写入完成或失败
    K-->>B: 保存结果
    B->>K: 按 Resume 选项继续或终止
    B-->>R: 返回控制调用结果
```

| 源码入口 | 阅读重点 |
| --- | --- |
| [Checkpoint.Execute](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/cmd/checkpoint.go#L73-L137) | `leave-running` 转换为 Resume，另有压缩、零页和状态引擎选项 |
| [Sandbox.Checkpoint](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/sandbox/sandbox.go#L2319-L2404) | 组织快照选项，决定有无独立页文件，准备控制调用 |
| [containerManager.Checkpoint](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/controller.go#L348-L355) | 进入 Sentry 并交给 Loader |
| [Loader.save](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/restore.go#L890-L977) | 在新保存前处理正在进行的恢复、资源和配置 |
| [control.Save](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/control/state.go#L212-L241) | 执行 preSave 后进入 SaveOpts.Save |
| [SaveOpts.Save](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/state/state.go#L121-L205) | 停 Task、处理 watchdog、打开状态流、决定保存后的行为 |

### 不加 leave-running，保存失败后原进程一定还在吗？

不能保证。默认 `-leave-running=false`。读 [SaveOpts.Save 的尾部](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/state/state.go#L189-L205) 要留意两个分支是分开的。先根据 err 记录成功或失败，再根据 Resume 决定 `BeforeResume` 或 `k.Kill`。走到该尾部，即使写入失败也可能进入 Kill。更早的校验错误则可能还没停过任务。

开头的 `defer k.Unpause()` 负责配对解除外部停止。即便已经发出 Kill，也需要让停住的执行路径有机会处理退出。不能仅凭看到 Unpause 就认定应用会继续服务。

## 三、冻结的第一步，给所有任务发出停止请求

在 Sentry 里，一个 Task 代表一条应用执行线程。处于运行中的 Task 通常有一个 Go goroutine 驱动其状态机。要在另一台机器恢复执行，Sentry 需要一个能用数据表示的停靠位置。

[Kernel.Pause](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L2003-L2009) 很短，适合逐行看。

```go
func (k *Kernel) Pause() {
	k.extMu.Lock()
	k.tasks.BeginExternalStop()
	k.extMu.Unlock()
	k.tasks.runningGoroutines.Wait()
	k.tasks.aioGoroutines.Wait()
}
```

1. `extMu` 保护外部控制操作。调用 `BeginExternalStop` 时持锁，等待全体停下之前已经释放它。
2. `runningGoroutines.Wait()` 等待计入运行状态的任务 goroutine 退出运行区。停住的 goroutine 仍然存在。
3. `aioGoroutines.Wait()` 还要等待内核跟踪的异步 I/O 执行路径。这里的计数不能用来判断所有外部系统都已完成写入。

[TaskSet.BeginExternalStop](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/task_stop.go#L196-L212) 在 TaskSet 锁内增加停止计数，逐个在信号处理锁下调用 `beginStopLocked`，随后触发 `t.interrupt()`。停止计数支持多个停止原因共存。一次解除外部停止不能顺带清除其他仍有效的停止原因。

**如果扫描 TaskSet 时，另一个线程恰好在创建新线程呢？** [新任务初始化](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/task_start.go#L461-L474) 会继承 `ts.stopCount`。创建和遍历围绕同一个 TaskSet 状态协调，晚加入的线程也要遵守已有的停止请求。

### 3.1 用户态忙循环和阻塞线程怎样感知请求？

```go
func (t *Task) interrupt() {
	t.interruptSelf()
	t.p.Interrupt()
}

// interruptSelf is like Interrupt, but can only be called by the task
// goroutine.
func (t *Task) interruptSelf() {
	select {
	case t.interruptChan <- struct{}{}:
	default:
	}
	// platform.Context.Interrupt() is unnecessary since a task goroutine
	// calling interruptSelf() cannot also be blocked in
	// platform.Context.Switch().
}
```

[Task.interrupt](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/task_block.go#L301-L316) 同时走两条路。`interruptSelf` 向带缓冲的通道做非阻塞通知，让可中断的 Sentry 等待路径有机会返回。`t.p.Interrupt()` 则面向平台执行上下文，让正在跑应用代码的线程有机会退出平台执行、回到 Task 状态机。

以 systrap 为例，[platformContext.Interrupt](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/platform/systrap/systrap.go#L230-L243) 通过中断转发机制通知共享上下文，[sharedContext.NotifyInterrupt](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/platform/systrap/shared_context.go#L167-L176) 调用 `interruptStub`。如果线程当时处于无法立即中断的内核操作中，暂停仍要等它走到可停的位置。这也是为什么暂停延迟不能只按线程数量估算。

```mermaid
sequenceDiagram
    participant K as Kernel.Pause
    participant S as TaskSet
    participant A as 线程 A
    participant B as 线程 B
    K->>S: BeginExternalStop
    S->>S: stopCount 增加
    S->>A: interruptChan 与平台中断
    S->>B: interruptChan 与平台中断
    par A 在用户态计算
        A->>A: 从平台执行返回
        A->>A: doStop 退出运行计数并等待
    and B 正在可中断等待
        B->>B: 处理唤醒并返回状态机
        B->>B: doStop 退出运行计数并等待
    end
    K->>K: 等待运行计数和 AIO 计数归零
    K->>S: PullFullState
```

### 3.2 真正停下来的位置是 Task.doStop

[Task.run 主循环](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/task_run.go#L59-L114) 每轮先执行 `t.doStop()`，随后执行 `t.runState = t.runState.execute(t)`。把 runState 当作“下一段要执行的内核逻辑”来理解，用户态指令位置由架构状态另行记录。

```go
func (t *Task) doStop() {
	if t.stopCount.Load() == 0 {
		return
	}
	t.p.PrepareStop()
	t.accountTaskGoroutineEnter(TaskGoroutineStopped)
	defer t.accountTaskGoroutineLeave(TaskGoroutineStopped)
	t.tg.signalHandlers.mu.Lock()
	defer t.tg.signalHandlers.mu.Unlock()
	t.tg.pidns.owner.runningGoroutines.Add(-1)
	defer t.tg.pidns.owner.runningGoroutines.Add(1)
	t.goroutineStopped.Add(-1)
	defer t.goroutineStopped.Add(1)
	for t.stopCount.RacyLoad() > 0 {
		t.endStopCond.Wait()
	}
}
```

真正等待发生在 `endStopCond.Wait()`。它在等待时释放关联锁，醒来后重新获取锁，并检查停止计数是否仍大于零。进入等待前先从运行计数中扣除自身，返回时通过 defer 加回。因此 Kernel 可以等到运行计数为零，而每个暂时停住的 goroutine 仍保留在原 Sentry 中。

```mermaid
stateDiagram-v2
    [*] --> Execute
    Execute --> Check: 当前 runState 返回
    Check --> Execute: 无停止请求
    Check --> Stopped: stopCount 大于零
    Stopped --> Stopped: 仍有其他停止原因
    Stopped --> Execute: 原实例解除停止
    Execute --> Exited: runState 为空
    Exited --> [*]
```

这是原实例的状态机。恢复到新 Sentry 时会重新启动 goroutine，后文会看到 `Task.afterLoad` 和 `Task.Start` 如何配合。

## 四、所有线程都停了，为什么还不能马上写快照？

### 4.1 把平台暂存的寄存器收回来

[ReceiveTaskStates](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L2021-L2025) 转入 [TaskSet.PullFullState](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/task_stop.go#L213-L228)。对于仍有 MemoryManager 的 Task，将当前地址空间和 `t.Arch()` 传给平台。部分架构状态可能仍在平台侧，平时每次执行切换都完整拷贝成本较高。

systrap 的 [PullFullState](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/platform/systrap/systrap.go#L158-L174) 先检查 `needToPullFullState`。如果需要，[subprocess.PullFullState](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/platform/systrap/subprocess.go#L1150-L1157) 从共享上下文调用 `saveFPState`。这是一个具体例子，说明只观察 Task goroutine 已停止，并不能推出所有寄存器相关内容都已回到可序列化结构里。

### 4.2 收敛会继续改变状态的内核活动

[quiescePausedAnd](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L763-L781) 在外部互斥锁保护下暂停 fdnotifier、暂停时间相关更新，并发起和等待主 MemoryFile 的回收工作。随后 [saveToLocked](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L854-L887) 使不可直接保存的映射失效，调用 VFS.PrepareSave，收集私有 MemoryFile，按文件系统快照分组过滤。

| 条件                   | 如果漏掉，可能发生什么                     |
| ---------------------- | ------------------------------------------ |
| 应用线程停在状态机边界 | 页数据和保存的寄存器对应不同执行时刻       |
| 平台完整状态已收齐     | 计算恢复时缺少必要的浮点或其他架构状态     |
| 定时器与通知受控       | 保存期间有内核事件继续改变待编码对象       |
| VFS 和内存回收完成准备 | 输出包含无法在目标节点重建的临时映射或引用 |

根网络命名空间有协议栈时，代码还会在 [保存 Kernel 图前暂停该栈](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L918-L936)。这个范围只覆盖 gVisor 能控制的状态。外部服务是否已经接受了第 17 步的 HTTP 写操作，仍要由业务调用记录确认。

## 五、Sentry 怎样把内核对象变成可恢复的数据？

先做个最小实验。应用先打开文件，再执行 `dup(3)` 得到另一个描述符，假设为 7。通过 FD 3 读取两个字节后，FD 7 的下一次读取应该从第三个字节开始。即使两个描述符都保存了相同的文件名和初始偏移，若恢复时各自独立 open，第一次读取后就会产生差异。

```mermaid
flowchart TD
    T["Task"] --> F["FDTable"]
    F --> A["FD 3 与本地标记"]
    F --> B["FD 7 与本地标记"]
    A --> O["同一个 FileDescription"]
    B --> O
    O --> P["共享偏移量"]
    O --> I["文件实现与挂载引用"]
```

### 5.1 FDTable 先把实现结构变成逻辑结构

```go
func (f *FDTable) saveDescriptorTable() map[int32]descriptor {
	m := make(map[int32]descriptor)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.forEach(context.Background(), func(fd int32, file *vfs.FileDescription, flags FDFlags) bool {
		m[fd] = descriptor{
			file:  file,
			flags: flags,
		}
		return true
	})
	return m
}
```

[保存与加载函数](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/fd_table.go#L90-L124) 把描述符表转成 `map[int32]descriptor`。每一项仍带有指向 `vfs.FileDescription` 的指针，以及自己的 FD flags。加载时重新初始化表，按编号填回并恢复位图。描述符编号、每项标记和底层共享对象是三类不同的信息。

例如下面只是关系示意，实际磁盘格式为二进制。

```json
{
  "fdTable": {
    "3": { "fileRef": 42, "closeOnExec": false },
    "7": { "fileRef": 42, "closeOnExec": true }
  },
  "objects": {
    "42": { "kind": "FileDescription", "offset": 2 }
  }
}
```

这里假设对 FD 7 另行设置了 close-on-exec。恢复时 42 对应一个新对象，两项都引用它。旧 Go 堆的地址不需要在新进程重现。

### 5.2 pkg/state 的图编码器如何处理共享和环？

该提交的 [runsc 配置](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/config/flags.go#L202-L207) 默认选择 graph，也支持 wire。[Loader 初始化](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/loader.go#L676-L681) 应用配置，[Kernel.SaveTo](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L839-L850) 允许单次覆盖。下面重点跟 graph，不能把这一实现套用到所有历史版 gVisor。

- [state.Save 和 Load](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/state/state.go#L92-L154) 在保存时选择引擎，在加载时读取头部判断对应格式。
- [graphEncodeState.save](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/state/graph_encode_stream_unsafe.go#L232-L260) 为根对象建记录、索引并入队。处理队列时继续发现可达对象。[编码过程](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/state/graph_encode_stream_unsafe.go#L31-L69) 记录对象间的引用。目标可以位于对象内部，因此需要对象身份和偏移，光记录结构体的值不够。
- 解码先读类型、对象和引用目标，再填充对象，最后执行回调。这样两个 FD 可以指向同一实例，相互引用的对象也可以先拥有身份，再补齐字段。

```go
func (ds *graphDecodeState) load(root unsafe.Pointer, ti *typeInfo) {
	d := &ds.in
	if magic := d.uint32(); magic != streamMagic {
		Failf("invalid stream: bad magic %#x", magic)
	}
	if f := d.uint64(); f != schemaFingerprint() {
		Failf("the state was saved by a binary with different types (fingerprint %#x, want %#x)", f, schemaFingerprint())
	}
	ds.readTypes()
	ds.readObjects(root, ti)
	ds.readTargets()
	ds.decodeObjects()
	setHints(ti, len(d.b), len(ds.targets))
	if d.pos != len(d.b) {
		Failf("%d bytes of trailing data", len(d.b)-d.pos)
	}
	ds.runCallbacks()
}
```

[readObjects 和 readTargets](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/state/graph_decode_unsafe.go#L266-L389) 给出了目标地址如何在恢复进程中重新确定。这里还会检查流标识及 schema fingerprint。即使 CPU 完全相同，类型结构不兼容也可能使加载失败。

**对象引用成环和初始化依赖成环要分开看。** A 和 B 互相持有指针，只要预先分配好对象就能连接。若 A 的初始化回调必须等 B 完成，而 B 又必须等 A 完成，就没有可执行的先后顺序。可对照 [回调调度](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/state/graph_decode_callbacks_unsafe.go#L198-L266)、[依赖环测试](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/state/graph_decode_callbacks_test.go#L106-L136) 和 [回调顺序测试](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/state/graph_decode_callbacks_test.go#L253-L276)。

### 5.3 为什么 Go goroutine 的宿主栈无需写进快照？

[Task.runState](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/task.go#L80-L84) 属于需要保留的逻辑状态。`interruptChan`、`endStopCond`、`platform.Context` 等字段则标记为 `state:"nosave"`。恢复后的处理很直观：

```go
func (t *Task) afterLoad(gocontext.Context) {
	t.updateInfoLocked()
	t.interruptChan = make(chan struct{}, 1)
	t.setGostate(TaskGoroutineNonexistent)
	if t.stop != nil {
		t.stopCount = atomicbitops.FromInt32(1)
	}
	t.endStopCond.L = &t.tg.signalHandlers.mu
	t.rseqPreempted = true
	t.futexWaiter = futex.NewWaiter()
	t.p = t.k.Platform.NewContext(t.AsyncContext())
}
```

[Task.afterLoad](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/task.go#L774-L785) 重建通道、条件变量关联、futex waiter 和平台上下文，把 goroutine 状态设为不存在。后续 [Kernel.Start](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L1680-L1712) 恢复时间相关工作、遍历 Task，[Task.Start](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/task_start.go#L585-L599) 跳过 runState 已为空的任务，其余执行 `go t.run(...)`。

这里有两个“栈”。应用用户栈里存放 Python 和原生代码的数据，它所依赖的内存必须恢复。Sentry 用于驱动 Task 的 Go 调用栈则可以由新的 goroutine 重新建立。应用从之前的状态继续，不需要旧宿主线程仍然存在。

## 六、三个文件怎样配合，为什么内存页要单独存？

以未压缩的完整快照为例。该提交的 [默认压缩级别](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/state/statefile/statefile.go#L96-L104) 为 none。[本地文件准备逻辑](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/sandbox/sandbox.go#L2446-L2485) 在此条件下建立独立的元数据和页面文件。压缩路径将页数据放在顺序流里，不能直接沿用下文的独立页文件恢复机制。

| 文件 | 关键内容 | 恢复时的作用 |
| --- | --- | --- |
| `checkpoint.img` | statefile 包装、CPU 特征、Kernel 对象图等 | 重建应用线程与内核对象之间的关系 |
| `pages_meta.img` | MemoryFile 的分配和记账区间、块属性、私有 MemoryFile 身份等 | 确定哪些区间需要读取以及目标位置 |
| `pages.img` | 被选中保存的区间按顺序排列的字节 | 向新 MemoryFile 填充实际数据 |

这些文件描述同一次快照。把另一代快照中“同名且大小相同”的文件换进来，不能保证区间和内容仍然对应。

### 6.1 保存时有两层并行

```mermaid
flowchart TD
    A["冻结完成与 VFS 准备"] --> B{"独立页元数据流？"}
    B -->|有| C["并行保存 MemoryFile"]
    B -->|有| D["保存 CPU 特征与 Kernel 图"]
    C --> E["扫描区间并生成元数据"]
    E --> F["异步提交页写入"]
    D --> G["按配置保存独立文件系统分组"]
    F --> H["汇合并检查写入结果"]
    G --> H
    B -->|无| I["对象与内存顺序写入同一流"]
    I --> J["本次保存结束"]
    H --> J
```

第一层在 [Kernel.saveToLocked](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L887-L969)。判断 `pagesMetadata != nil` 后，启动 goroutine 保存 MemoryFile，同时主路径先保存 `k.featureSet`，再执行 `state.Save(ctx, stateFile, k)`。存在独立的文件系统分组时，还会调用 `fsSaveLocked`。独立输出流允许不同工作重叠，最终仍有等待和错误检查。

第二层在 [Kernel.saveMemoryFiles](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L990-L1050)。若有 pagesFile，先启动异步写入器。主 MemoryFile 先写，然后 [按 ResourceID 记录和保存私有 MemoryFile](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L788-L804)。写入缓存队列与后续扫描可以重叠，最终调用 `MemoryFilesDone` 并等待写入结束。

**异步保存和异步恢复的区别**在这里最清楚。保存时多个写入工作重叠，但应用仍处于停止期。恢复时则允许应用在部分页仍在后台读取时开始运行。这条保存路径没有展示让运行中应用持续修改内存的多轮预拷贝迁移。

### 6.2 MemoryFile 和应用虚拟地址之间隔着什么？

以匿名映射为例。应用访问虚拟地址，MemoryManager 先处理 VMA，再处理 PMA。VMA 表示这段虚拟地址是否合法、允许哪些访问。PMA 描述当前的后备文件和偏移映射。对于本文的匿名页，后备文件可以是 `pgalloc.MemoryFile`。PMA 这个名字里的 physical 不能直接解释为宿主机物理页帧号。

```mermaid
flowchart TD
    A["应用虚拟地址"] --> V["VMA 校验范围与权限"]
    V --> P["PMA 查找后备文件与偏移"]
    P --> M["MemoryFile 中的 FileRange"]
    M --> H["该区间在新宿主的内存后备"]
    M --> U["尚未就绪的 unloaded 区间"]
    U --> O["pages.img 中的来源偏移"]
    O --> H
    H --> S["通过平台建立可访问映射"]
```

实现可沿 [HandleUserFault](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/mm/syscalls.go#L38-L77)、[mapASLocked](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/mm/address_space.go#L78-L150) 和 [systrap.MapFile](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/platform/systrap/subprocess.go#L1117-L1138) 交叉阅读。一个应用虚拟地址、一个 MemoryFile offset、一个 pages.img offset 是三个不同的坐标。

## 七、MemoryFile.SaveTo 如何决定写哪些页？

[入口](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L190-L228) 先调用 `AwaitLoadAll`，确认上一轮异步加载没有留下尚未得到的页面，等待内存释放工作并检查待驱逐状态，然后按需注册数据源。接下来是整段代码的核心问题：哪些区间真的需要占用快照空间？

### 7.1 三种常见情况

| 扫描前的情况 | 保存动作 |
| --- | --- |
| 已知 committed，且不要求排除已提交零页 | 可直接保留该区间，省去逐页比较 |
| 已知 committed，要求排除已提交零页 | 按页与零页比较，更新记账，并保存需要保留的部分 |
| 尚不能确定是否有内容 | 在支持时利用宿主文件的数据区间信息跳过空洞，其余区间扫描判断 |

源码重点是 [逐页比较](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L406-L441)、[空洞与已知区间分支](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L445-L499)、[宿主文件探测](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L595-L649)。`knownCommitted` 是 MemoryFile 的记账信息，不能当作“从上个快照以来写脏”的标志。排除零页能缩小输出，但不能据此宣称已经实现按代次增量快照。

**读一个零页也可能增加内存占用。** 若原本尚未分配实际后备页，扫描动作本身可能使页面被提交。[源码](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L269-L302) 因此会批量处理扫描过程中暂时提交的零页。`decommitZeroPages` 又受保存后是否退出以及是否能识别宿主文件数据区间影响。

该版本 [CLI 的 exclude-committed-zero-pages 默认开启](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/cmd/checkpoint.go#L73-L79)，但 [保存私有 MemoryFile 前会将该选项改为 false](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L1027-L1036)。所以“所有全零页一定不会写进任何文件”过于绝对。

### 7.2 元数据具体写了什么？

[pgalloc.proto](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/pgalloc.proto#L19-L55) 包含文件区间、记账区间、known_committed、chunk、unfree 和 unwaste 等信息。对一个 MemoryFile，[SaveTo](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L530-L553) 导出元数据并写入长度和 protobuf 内容。

```go
pb := f.exportMetadataProto()
data, err := proto.Marshal(pb)
if err != nil {
	return fmt.Errorf("failed to marshal metadata: %w", err)
}
var lengthBuf [8]byte
binary.LittleEndian.PutUint64(lengthBuf[:], uint64(len(data)))
if _, err := w.Write(lengthBuf[:]); err != nil {
	return fmt.Errorf("failed to write metadata length: %w", err)
}
if _, err := w.Write(data); err != nil {
	return fmt.Errorf("failed to write metadata: %w", err)
}
log.Infof("MemoryFile(%p): saved metadata in %s", f, time.Duration(gohacks.Nanotime()-timeMetadataStart))
```

这里的 8 字节小端长度描述紧随其后的**这一个元数据消息**。整个 `pages_meta.img` 还有其他记录，不能把文件整体直接当成单一 protobuf 解析。

异步写入时还会核对 `queuedPageBytes` 与 `knownCommittedBytes`。如果第一份 MemoryFile 的元数据说有 12 KiB，写入器实际只排入 8 KiB，下一份 MemoryFile 的起点就会偏移 4 KiB。源码在 [保存阶段直接拒绝这种不一致](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L530-L533)。

### 7.3 用 8 页算一次实际偏移

假设页大小是 4 KiB，主 MemoryFile 在这个示例里从 `pages.img` 偏移 0 开始。第 0、3、4 页需要保存，其他页在本次扫描后可以省略。采用从零开始的编号，区间右端不包含在内。

| MemoryFile 页 | MemoryFile 字节范围 | 本次要写吗 | pages.img 字节范围 |
| ------------- | ------------------- | ---------- | ------------------ |
| 0             | [0, 4096)           | 是         | [0, 4096)          |
| 1、2          | [4096, 12288)       | 否         | 无                 |
| 3             | [12288, 16384)      | 是         | [4096, 8192)       |
| 4             | [16384, 20480)      | 是         | [8192, 12288)      |
| 5、6、7       | [20480, 32768)      | 否         | 无                 |

结果是 32 KiB 的演示范围对应 12 KiB 页载荷，不计元数据和其他文件。第 3、4 页可以合并成一个连续目标区间。若下一份私有 MemoryFile 紧随其后，起始偏移就是 12288。这里的数字用来演算区间关系，未测量真实快照压缩率。

在一个已选中的连续区间内：

```text
imageOffset = segmentImageStart + (memoryFileOffset - segmentMemoryStart)
```

第 4 页内偏移 123 的字节位于 MemoryFile 的 `16507`，对应 `4096 + (16507 - 12288) = 8315`。这正是恢复时必须先读元数据的原因。[LoadFrom 的区间登记](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L1272-L1299) 给每个目标区间分配来源 offset，再把 `PagesFileOffset` 按实际长度推进。

## 八、恢复多个容器时，是谁真正触发了整份内核恢复？

上一篇里，Worker 对 `_sandbox`、`app`、`helper` 分别执行 create 和 restore。乍看像重复加载了三遍镜像。上游的 [restoreContainerInfo](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/restore.go#L330-L365) 解开了这个疑问。

```go
log.Infof("Restored container %d of %d", len(r.containers), r.totalContainers)
r.timer.Reached(fmt.Sprintf("restore cont %d/%d", len(r.containers), r.totalContainers))

// Non-container-specific restore work:

if len(r.containers) == r.totalContainers {
	// Trigger the restore if this is the last container.
	if err := r.restore(l); err != nil {
		return false, err
	}
	return true, nil
}
return false, nil
```

每个容器带来本次运行需要的资源和标识。恢复器累计容器信息，当 `len(r.containers) == r.totalContainers` 才在这个分支触发整体 `r.restore(l)`。重复容器名也会被检查。具体计数方式要结合沙箱是否有根容器来看，不能直接把 CLI 调用次数代入 totalContainers。

```mermaid
sequenceDiagram
    participant R as runsc
    participant B as containerManager
    participant L as restorer
    participant M as AsyncMFLoader
    participant K as Kernel
    R->>B: 交付状态流与页文件
    B->>M: 提前启动主 MemoryFile 加载
    R->>L: 逐个登记容器环境与 FD
    L->>L: 核对所需容器已到齐
    L->>M: KickoffPrivate 提供私有文件映射
    L->>K: LoadFrom 恢复对象图
    K->>M: WaitMainMFStart
    K-->>L: 时间与 VFS 等恢复完成
    alt 允许后台读页
        L->>M: WaitMetadata 后 Unthrottle
    else 需要全部页
        L->>M: Wait
    end
    L->>B: onStart
    L->>L: postRestore 继续收尾
```

[containerManager.Restore](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/controller.go#L395-L450) 还会校验创建沙箱时是否已提供独立文件系统恢复文件，与此次请求的 SplitFSRestore 是否一致。仅保留顶层内存页文件，而丢失快照依赖的 rootfs 或 fs 分组，可能使恢复在应用运行前就失败。

## 九、恢复时的三道等待条件

[NewAsyncMFLoader](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel_restore.go#L380-L452) 先启动页加载器，再让主 MemoryFile 读取元数据。私有 MemoryFile 的目标在挂载环境准备后才明确，[KickoffPrivate](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/restore.go#L532-L547) 此时把映射交给后台 goroutine。主文件和私有文件共用一份带有 PagesFileOffset 的 LoadOpts，读取顺序必须与写入端相符。

| 等待点 | 完成条件 | 仍可能没有结束的事 |
| --- | --- | --- |
| `WaitMainMFStart()` | 主 MemoryFile 的 LoadFrom 已返回，异步读页已经建立或已报告失败 | 私有文件元数据、实际页读取 |
| `WaitMetadata()` | 主文件和相关私有文件的元数据读取工作结束，检查错误 | 剩余页面仍可在后台读取 |
| `Wait()` | 元数据和页加载工作都完成，并检查最后的加载错误 | 其他 postRestore 工作可能尚未完成 |

准确实现见 [三个等待函数](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel_restore.go#L475-L497)。`WaitMainMFStart` 这个名字容易让人误解为“goroutine 已经创建”。它要等主文件 LoadFrom 返回。[Kernel.LoadFrom](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L1132-L1199) 先读 CPU feature set、校验宿主兼容性、加载 Kernel 对象图，随后在时间相关恢复可能写主 MemoryFile 之前进行同步。VFS 还需要完成自身恢复。

### 9.1 background 改变了哪一个等待点？

```go
if r.asyncMFLoader != nil {
	if r.background {
		if err := r.asyncMFLoader.WaitMetadata(); err != nil {
			return err
		}
		r.timer.Reached("MF metadata loaded")
		// The kernel is restored; load the remaining pages at full speed.
		r.asyncMFLoader.Unthrottle()
	} else {
		if err := r.asyncMFLoader.Wait(); err != nil {
			return err
		}
		r.timer.Reached("MFs loaded")
	}
}
```

[决定启动时机的代码](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/restore.go#L580-L595) 非常直接。允许后台读页时，先等元数据，再解除对未被请求页面的读速限制。关闭 background 时，这里等到全部页加载完成。两种模式都可以在前面的准备阶段并发加载，区别在于启动前要求完成多少。

| 配置             | 作用                                                 |
| ---------------- | ---------------------------------------------------- |
| `-background`    | 独立页文件可用时，允许部分读页晚于恢复命令的关键路径 |
| `-detach`        | 控制 CLI 是否继续等待应用退出                        |
| `-leave-running` | 保存完成后原实例是否继续运行，属于 checkpoint 选项   |
| `-compression`   | 影响快照布局，压缩流不能走同一条独立页后台加载路径   |

对照 [restore 选项](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/cmd/restore.go#L52-L90)、[恢复命令退出逻辑](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/cmd/restore.go#L201-L229) 以及 [Substrate 的 Worker 参数](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/kodata/internal_flags.json#L20-L28)。调用端同时传入 background 与 detach，两个参数控制不同的等待行为。

## 十、应用访问了一页还没加载的数据，会读到错误的零吗？

把例子缩小到一个字节。Python 正在访问前面的第 4 页，Sentry 已知道数据来自 `pages.img` 的 [8192, 12288)，但读取还没完成。此时若直接把刚分配的空白后备文件映射给应用，它可能读到零并产生错误结果。

gVisor 在交出适合访问的映射之前设置了等待条件。以 systrap 的普通用户缺页路径为例：

```mermaid
sequenceDiagram
    participant A as 应用线程
    participant K as Task 与 MM
    participant S as systrap
    participant M as MemoryFile
    participant L as 页加载器
    A->>K: 发生用户地址缺页
    K->>K: 校验 VMA 并获得 PMA
    K->>S: MapFile 请求映射
    S->>M: DataFD 请求后备区间
    alt 区间仍未就绪
        M->>L: 登记 waiter 并按需提高优先级
        L->>L: 读取目标字节并检查完成长度
        L-->>M: 所需范围全部完成后唤醒
    else 区间已经就绪
        M->>M: 快速通过
    end
    M-->>S: 返回可用 FD 或错误
    S-->>K: 建立映射或返回失败
    K-->>A: 成功时继续执行
```

| 跟踪顺序 | 真正调用的代码 |
| --- | --- |
| 1 | [Task 处理 fault](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/task_run.go#L302-L323) 调用 MemoryManager.HandleUserFault |
| 2 | [HandleUserFault](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/mm/syscalls.go#L38-L77) 对齐地址、检查 VMA 权限、取得 PMA，再调用 mapASLocked |
| 3 | [mapASLocked](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/mm/address_space.go#L78-L150) 决定实际映射范围并调用 AddressSpace.MapFile |
| 4 | [systrap.subprocess.MapFile](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/platform/systrap/subprocess.go#L1117-L1138) 先调用 `f.DataFD(fr)` |
| 5 | [MemoryFile.DataFD](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/pgalloc.go#L2031-L2041) 在异步加载期间调用 `awaitLoad(fr)` |
| 6 | [awaitLoad](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L1623-L1688) 判断区间，必要时等待加载器通知 |

这条链路定位的是 Sentry 对后备文件的访问控制。不能据此把它描述成“靠宿主 userfaultfd 捕获每次页面读取”。而且即使没有应用缺页，Sentry 内部若通过 [MapInternal](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/pgalloc.go#L1641-L1661) 访问相同的后备区域，也会触发等待。

### 10.1 请求一个字节，为什么等待范围可能更大？

[HandleUserFault](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/mm/syscalls.go#L38-L45) 最初请求一个页的范围。到 [mapASLocked](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/mm/address_space.go#L64-L110) 时，默认映射策略可能扩大范围。平台有自己的 MapUnit 时优先采用它。此版本 [systrap.MapUnit](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/platform/systrap/systrap.go#L378-L383) 返回 0；若当前后备为正在异步加载的 MemoryFile，就使用 `asyncLoadMapUnit = 32 << 20` 的对齐窗口，再与实际 PMA 等约束结合。

所以不能把 32 MiB 直接当成每次磁盘读取大小，也不能保证每次缺页只等 4 KiB。它是这条分支下限制过度映射的窗口。若一个很大的 PMA 默认整体映射，第一次访问可能等待远超热点的数据，导致后台加载失去收益。

## 十一、深入 awaitLoad，两个线程同时等一页怎么办？

`asyncMemoryFileLoad` 维护每份 MemoryFile 的未就绪区间集合 `unloaded`。同一个页文件的整体调度由 `AsyncPagesFileLoad` 负责。把一次业务请求、一次等待和一次底层 I/O 分开看，才能理解并发时为何不需要重复读取。

### 11.1 快速路径和优先队列

[awaitLoad](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L1623-L1688) 先判断 `fr.End <= minUnloaded`。如果访问完全在最早未完成位置之前，就直接返回。反过来，范围超过该值仅表示需要进一步检查，因为后台可能已优先完成更靠后的区间。

其余请求先向下和向上对齐到整页，再在锁内与 unloaded 求交。核心代码如下。

```go
w.pending = 0
amfl.unloaded.MutateRange(fr, func(ulseg aplUnloadedIterator) bool {
	ul := ulseg.ValuePtr()
	ulFR := ulseg.Range()
	ullen := ulFR.Length()
	if len(ul.waiters) == 0 {
		apfl.bytesWaited += ullen
		if !ul.started {
			apfl.priority.PushBack(aplFileRange{amfl, ulFR})
		}
		if logAwaitedLoads {
			log.Infof("MemoryFile(%p): prioritize %v", amfl.f, ulFR)
		}
	}
	ul.waiters = append(ul.waiters, w)
	w.pending += ullen
	return true
})
pending := w.pending != 0
```

只有该区间此前没有 waiter，且读取还未开始，才会放进 priority 队列。已在读取的区间可以直接挂入新的等待者。`w.pending` 统计本次请求**尚缺少的字节数**。真正睡眠前会释放调度锁，避免加载器无法获得锁来完成请求。

```mermaid
flowchart TD
    A["请求 FileRange"] --> B{"完全早于 minUnloaded？"}
    B -->|是| R["直接返回"]
    B -->|否| C["页对齐并锁内检查"]
    C --> D{"存在未加载交集？"}
    D -->|否| R
    D -->|是| E{"首个等待者且尚未读？"}
    E -->|是| F["加入 priority"]
    E -->|否| G["挂到已有区间"]
    F --> H["登记 waiter 并累计 pending"]
    G --> H
    H --> I["释放锁后等待"]
    I --> J["完成通知或错误唤醒"]
```

图中省略了进入时已有 I/O 错误的分支。源码会区分目标范围是否已就绪。若它还依赖已经无法完成的读取，返回错误。

### 11.2 让两个请求重叠一页

沿用第七节的 4 KiB 页，假设读取已按下面的范围拆分，A 等第 3、4 页，B 只等第 4 页。下面演示一种可能的完成顺序，真实加载器也可合并为一次读取。

| 时刻        | 第 3 页 | 第 4 页   | A.pending | B.pending |
| ----------- | ------- | --------- | --------: | --------: |
| A 到达      | A 等待  | A 等待    |      8192 |    未登记 |
| B 到达      | A 等待  | A、B 等待 |      8192 |      4096 |
| 第 4 页完成 | A 等待  | 已就绪    |      4096 | 0，唤醒 B |
| 第 3 页完成 | 已就绪  | 已就绪    | 0，唤醒 A |    已返回 |

[完成处理](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L2101-L2168) 遍历已读取区间，对其关联的每个等待者扣减对应字节数。只有 pending 到零才能通过正常完成路径唤醒。随后更新最早未完成位置。元数据插入已结束且集合为空时，清除该 MemoryFile 的异步加载指针，之后的访问无需再进入这套检查。

### 11.3 没人访问的冷页会一直不读吗？

通常会被后台主动加载。这里同时存在两种策略：

1. [优先队列](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L1963-L2003) 处理已经有人等待的区间。大范围请求未一次排完时，调度器可以把剩余部分轮转到队尾。
2. [后台填充](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L2004-L2058) 用剩余队列容量加载无人等待的区间。先加入的 MemoryFile 优先，所以通常先覆盖应用主内存，再覆盖后续私有文件。对尚未被请求的数据，加载器还持有临时页引用，避免并发释放使在途读取失去目标。

background 启动初期会限制无人等待的读取，避免后台吞吐挤占恢复关键路径。[Unthrottle](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L1589-L1598) 解除这个限制后，剩余冷页可用更高并发继续读取。应用提前用到的页受到优先照顾，但已提交的 I/O 不会因为新请求出现就瞬间完成。

因此这套机制可以概括为 **后台主动加载，按需提升优先级，访问前确认目标区间就绪**。它既能提前启动，也会持续消耗存储带宽。

## 十二、启动成功后，后台读失败会怎么样？

[完成循环](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L2101-L2116) 检查每个请求实际读取长度与预期长度。若 `c.N != op.total`，加载器记录错误并设置 EIO。[失败清理](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L1833-L1899) 处理等待者及引用。缺失的已保存数据不能被当作原本就是零的页面。

[postRestore](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/restore.go#L711-L778) 并行观察 `control.PostRestore` 和加载器的最终结果。即使应用钩子一直没有完成，也能发现页加载失败。失败处理调用 `onRestoreFailed`，向沙箱发送 SIGKILL 并检查停止状态。

```mermaid
flowchart TD
    A["启动条件满足"] --> B["应用可以运行"]
    A --> C["后台 postRestore"]
    C --> D["检查应用及内核恢复钩子"]
    C --> E["等待剩余 MemoryFile 页"]
    D --> F{"两路都成功？"}
    E --> F
    F -->|是| G["onRestoreDone"]
    F -->|任一路失败| H["onRestoreFailed 并终止沙箱"]
    G --> I["等待恢复者得到成功"]
    H --> J["等待恢复者得到错误"]
```

最值得精读的是 [TestAsyncLoadShortRead](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore_test.go#L535-L565)。测试构造只够两页再加一个字节的输入，断言加载失败返回 EIO，并检查报告错误后是否还意外持有页引用。它直接覆盖了数据截断这种可能在启动后才暴露的故障。

### 12.1 四个时间点，分别能证明什么？

| 事件 | 证明什么 | 仍需额外确认 |
| --- | --- | --- |
| MemoryFile 元数据就绪 | 已完成相关区间登记 | 页面内容是否全部载入 |
| 应用启动，探针通过 | 探针覆盖的路径可用 | 未访问工作集和后台错误 |
| `runsc wait -restore` 成功 | 该沙箱恢复等待路径已完成且未报告恢复错误 | 分离的文件系统恢复、外部服务及业务状态 |
| 第一个真实工具调用完成 | 本次业务访问的关键工作集可用 | 稳态性能和其余冷区间 |

对应 [WaitRestore 控制入口](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/controller.go#L784-L791)、[Loader.waitRestoreLocked](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/loader.go#L2320-L2339) 与 [恢复完成通知](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/restore.go#L754-L778)。探针通过和全部页完成之间没有固定先后顺序。小快照可能先读完，大快照可能先响应请求。

### 12.2 刚恢复就再次 checkpoint 呢？

[Loader.save](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/restore.go#L927-L937) 在保存前等待进行中的恢复。[MemoryFile.SaveTo](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L189-L205) 也会执行 `AwaitLoadAll`。如果 Agent 恢复以后只执行一个很短的动作就再次保存，上一代尚未完成的工作可能进入本次保存等待时间。对高频 rollout 分支，仅测单次 restore 返回时间容易高估收益。

## 十三、用两个 Python 实验验证推论，再核对上游测试

### 实验 A：两个描述符、共享偏移和内存状态

在测试容器中使用可写的 `/tmp`。以下程序启动后输出一行，之后等待同一测试容器内的触发文件。它不依赖跨恢复保留终端连接。每次实验使用全新的测试环境，避免上次留下的触发文件影响结果。

```python
import json
import os
from pathlib import Path
import time
import uuid

base = Path(os.getenv("PROBE_DIR", "/tmp"))
token = uuid.uuid4().hex
data = base / ("fd-probe-" + token)
data.write_bytes(b"abcdef")
a = os.open(data, os.O_RDONLY)
b = os.dup(a)
assert os.read(a, 2) == b"ab"
marker = base / ("continue-" + token)
step = 17
print(json.dumps({"token": token, "step": step, "touch": str(marker)}), flush=True)

while not marker.exists():
    time.sleep(0.05)

left = os.read(b, 2)
right = os.read(a, 2)
assert (left, right) == (b"cd", b"ef")
print(json.dumps({"token": token, "step": step + 1,
                  "reads": [left.decode(), right.decode()]}), flush=True)
os.close(a)
os.close(b)
marker.unlink()
data.unlink()
```

1. 用 `python3 -u probe.py` 启动，记录第一次输出的 token 和触发路径。不要预先创建触发文件。
2. 通过原有控制面做完整 MEMORY 挂起及恢复。确认没有降级到 ROOTFS 或 VOLUMES。把程序放在可继续采集日志的测试工作负载里。
3. 在恢复后的同一容器内，按第一行输出路径执行 `touch`。例如设置变量 `MARKER` 为该路径，再执行 `touch "$MARKER"`。
4. 预期看到相同 token、step 18 和顺序为 cd、ef 的 reads。如果出现新的启动记录及新 token，说明应用入口又被执行。若偏移没有共享，第二次读取可能重复返回 cd。

这里特意把触发放到恢复之后，避免用“过了多少秒”推断程序是否继续。该程序验证的是这一组应用语义。即便通过，也不能推出所有 TCP 连接、外部文件或设备状态均可恢复。

### 实验 B：不跑 runsc，也能验证稀疏偏移和等待计数

下面用 Python 重现第七节和第十一节的算术。它是教学模型，不解析真实 gVisor 文件，也不模拟 Linux 调度。

```python
P = 4096
pages = {i: bytes([i + 1]) * P for i in (0, 3, 4)}
packed = b"".join(pages[i] for i in sorted(pages))
segments = [(0, P, 0), (3 * P, 5 * P, P)]

def read_byte(logical):
    for begin, end, offset in segments:
        if begin <= logical < end:
            return packed[offset + logical - begin]
    return 0

assert len(packed) == 12288
assert read_byte(4 * P + 123) == packed[8315] == 5
assert read_byte(2 * P) == 0

waiting = {3: ["A"], 4: ["A", "B"]}
pending = {"A": 2 * P, "B": P}
woken = []
for page in (4, 3):
    for name in waiting.pop(page):
        pending[name] -= P
        if pending[name] == 0:
            woken.append(name)
assert woken == ["B", "A"]
print(len(packed), woken)
```

### 实验 C：在上游仓库检查真实实现

在满足 gVisor 构建要求的 Linux 环境中，切换到本文固定提交后，可执行对应 Bazel 目标。以下示例将过滤器分开，避免把某个包没有匹配测试当成覆盖成功。

```bash
bazel test //pkg/state:state_test \
  --test_filter='TestGraphDependencyCycle|TestGraphCallbackOrder' \
  --test_output=errors

bazel test //pkg/sentry/pgalloc:pgalloc_test \
  --test_filter='TestSaveToPreservesContents|TestAsyncSaveToPreservesContents|TestAsyncLoadShortRead|TestSharedBytesDiscountsAsyncLoadTempRef' \
  --test_output=errors

bazel test //pkg/sentry/kernel:kernel_test \
  --test_filter='TestAsyncMFLoaderStartupError' \
  --test_output=errors
```

对应 [状态图回调测试](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/state/graph_decode_callbacks_test.go#L106-L136)、[页保存与异步保存测试](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore_test.go#L217-L366)、[短读失败测试](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore_test.go#L535-L565)、[临时引用测试](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore_test.go#L583-L601) 和 [加载器启动错误测试](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel_restore_test.go#L38-L52)。

**本文验证范围**：实验 A 在本地 Linux 进程中用临时目录运行，验证正常执行时的 token、计数和共享偏移；实验 B 验证偏移与唤醒顺序。没有实际执行 gVisor 沙箱迁移或上述 Bazel 测试，文中快照行为依据固定版本源码与上游测试用例分析。

## 十四、面向 Agentic RL 的性能实验应该怎么做？

假设要从第 17 步派生多条 rollout。每条分支先执行一次很短的 shell 命令，再跑编译和单测。后台恢复可能让第一条命令更早返回，同时把一部分延迟留给编译过程。对比时要保持运行时、快照、CPU 与内存配额一致，并记录缓存是否已预热。

| 实验组 | 控制变量 | 想回答的问题 |
| --- | --- | --- |
| A | 同一未压缩快照，background 关闭与开启 | 提前启动节省多少等待，首次工具调用承担多少延迟 |
| B | 先触碰少量热点页，再全量扫描工作集 | 预取能否赶上业务实际访问 |
| C | 单 Actor 与多 Actor 同时恢复 | 并发读页是否挤占节点存储带宽 |
| D | 恢复后立即再次挂起，与等全部加载完成后挂起 | 上一轮剩余工作是否转移到下次 checkpoint |
| E | 本地缓存命中与新节点远端下载 | 节点准备、Sentry 加载分别占多大比例 |

建议按同一个时钟记录下列时间点。用一次实验标识关联 Actor UID、snapshot UUID、节点、实际保真度、runsc 版本和配置，不要按日志输出先后推断跨节点时差。

```mermaid
flowchart TD
    A["发起 Resume"] --> B["atelet 准备完成"]
    B --> C["Sentry 恢复内核与页元数据"]
    C --> D["启动应用"]
    C --> E["加载剩余页面"]
    D --> F["探针通过"]
    F --> G["首次真实工具调用结束"]
    E --> H["全部页完成"]
    G --> I["记录下一次保存耗时"]
    H --> I
```

### 可直接搜索的日志

| 日志片段 | 对应的观测量 |
| --- | --- |
| [Sandbox save started, pausing all tasks](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/state/state.go#L137-L146) | 停止任务阶段的起点 |
| [Kernel save took](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel.go#L930-L936) | Kernel 对象图保存耗时，不能当作完整挂起耗时 |
| [save scanning took](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L513-L526) | 已分配字节、零页、空洞、非零页与扫描时间 |
| [Async page saving in progress](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L984-L1003) | 异步写吞吐与队列满的时间 |
| [All MemoryFile metadata has been loaded](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/kernel/kernel_restore.go#L439-L450) | 相关元数据读取完成 |
| [Async page loading completed](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L2076-L2088) | 加载字节、吞吐、等待者数及等待时间 |
| [Restore successful](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/runsc/boot/restore.go#L767-L778) | 恢复收尾完成 |

两个线程同时阻塞 10 ms，累计线程等待时间可能接近 20 ms，而至少一个线程正在等待的墙钟区间只有约 10 ms。源码分别更新 `durWaitedTotal` 和 `durWaitedOne`，见 [等待统计](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/pgalloc/save_restore.go#L2131-L2151)。此外 `bytesWaited` 在区间第一次出现等待者时增加，不能当作所有线程读字节数之和。

最终建议同时报告**首次可用延迟、首个真实工具调用延迟、全部后台恢复耗时、下一次保存耗时**的 P50 和 P95。把四项分开，才能判断优化对完整 rollout 的实际效果。若节点在启动 runsc 前已经下载完整快照，本地后台读页也不会自动缩短那一段远端下载。

## 十五、回到第 17 步

- **线程为什么还能继续？** Task 在状态机边界停住，平台补齐架构状态。恢复时新 goroutine 用保存的 runState 驱动执行，应用栈和堆由地址映射与数据页恢复。
- **两个 FD 为什么仍共享偏移？** 描述符表保存两个独立条目，对象图保留它们对同一个 FileDescription 的引用。
- **为什么不用先读完全部内存？** 加载器先登记区间和来源偏移，后台持续填充。应用或 Sentry 真正请求某个尚未就绪的范围时，等待者可以提升其优先级，并在数据完整后继续。
- **何时才能确认恢复成功？** 探针提供局部可用性证据。后台恢复结果、独立文件系统恢复和业务状态仍要分别核验。

如果继续沿这条链路阅读，建议从 [MemoryManager.HandleUserFault](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/mm/syscalls.go#L38-L77) 开始，跟到 [systrap.MapFile](https://github.com/gvisor/gvisor/blob/f18b604f65bef122a6eb850be6fdf8d05abed73d/pkg/sentry/platform/systrap/subprocess.go#L1117-L1138)，把同一条匿名页访问在首次分配、写时复制和快照恢复三种情况下走过的路径放在一起比较。这样可以进一步解释为什么同样是一次缺页，延迟来源会完全不同。
