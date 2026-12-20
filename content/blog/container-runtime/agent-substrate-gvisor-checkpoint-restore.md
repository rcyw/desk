---
title: Agent Substrate 如何恢复 gVisor 沙箱？从第 17 步看进程、补丁和轨迹能否保留
description: 从 CheckpointWorkload 追到 RestoreWorkload，区分内存、根文件系统和持久卷三种恢复级别，用 Python 探针验证进程是否接着运行。
kind: article
lang: zh-CN
publishedAt: '2026-12-20'
topics:
  - agent-infrastructure
sources:
  - label: agent-substrate/substrate
    url: https://github.com/agent-substrate/substrate
    revision: 5235b2433431e820cd4995e7c78d8d8dba67e72e
---

[项目仓库](https://github.com/agent-substrate/substrate) · [源码基线 5235b24](https://github.com/agent-substrate/substrate/tree/5235b2433431e820cd4995e7c78d8d8dba67e72e) · [CheckpointWorkload](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L823-L1053) · [RestoreWorkload](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1098-L1321)

[上一篇](../agent-substrate-run-workload/)追踪了 `RunWorkload()` 如何在 Worker Pod 中启动共享沙箱 `_sandbox` 和两个应用容器。本文把主容器称为 `app`，辅助容器仍叫 `helper`。现在，编程智能体刚执行完第 17 步。

`app` 的 Python 进程在内存里记着 `step = 17`，刚往镜像可写层写了一个补丁，还把轨迹放在 `/workspace`。现在挂起 Actor，释放 Worker 容量。一小时后恢复，**下一步会从 18 开始吗？补丁和轨迹还在吗？**

暂时不要看 PID。先确认三件事：**当初保存了什么、现在哪份副本可读、本次实际请求恢复什么。** 这三个问题分别由不同代码回答。

## 一、用三个观测点理解快照

假设 `/opt/probe` 是普通容器根文件系统中的可写目录，`/workspace` 单独挂载 Substrate 的 durable-dir 卷。应用启动时不自动从文件恢复计数器，也不覆盖测试文件。下面描述恢复成功且卷映射保持一致时的预期。

| 本次实际恢复级别 | 进程内的 step | /opt/probe/fix.patch | /workspace/trace.jsonl | 下次执行 |
| --- | --- | --- | --- | --- |
| MEMORY | 保留 17 | 保留 | 保留 | 原进程状态继续，下一步 18 |
| ROOTFS | 重新初始化 | 保留 | 保留 | 重新执行应用入口 |
| VOLUMES | 重新初始化 | 来自当前镜像，旧改动不保留 | 保留 | 用当前模板重启应用 |
| 无快照，冷启动 | 重新初始化 | 来自当前镜像 | 没有来自本次快照的内容 | 进入 RunWorkload |

这张表只讨论 gVisor Worker 管理的状态。外部数据库、已经发出的 HTTP 请求、其他服务持有的锁和客户端连接需要分开验证。`VOLUMES` 在这里特指代码枚举到的 durable-dir 挂载，不能由这个名字推断所有 CSI 卷都会复制。

```mermaid
flowchart TD
    A["第 17 步的 Actor"] --> M["进程与内存"]
    A --> R["容器根文件系统改动"]
    A --> V["durable-dir 数据"]
    M --> X["MEMORY"]
    R --> Y["ROOTFS"]
    V --> Z["VOLUMES"]
    Z -->|也包含| Y
    Y -->|也包含| X
```

读图时沿箭头向下看。例如 MEMORY 同时接收进程状态和 ROOTFS 包含的内容。实现依据是 [三条保存分支](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L921-L1001)、[文件系统目标构造](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/fscheckpoint.go#L30-L68) 和 [恢复时的命令选择](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1221-L1287)。

## 二、从 SuspendActor 到再次接收请求

每一层都有自己的完成条件。Worker 返回文件清单时，控制面还不能宣告 Actor 已经安全地迁到另一台机器。

```mermaid
sequenceDiagram
    participant C as ateapi
    participant N as atelet
    participant W as ateworker-gvisor
    participant R as runsc
    participant O as 对象存储
    C->>C: 标记 SUSPENDING 并分配快照代次
    C->>N: Checkpoint
    N->>W: CheckpointWorkload
    W->>W: 撤销网络转发并隔离写入
    W->>R: checkpoint 或 fscheckpoint
    R-->>W: 生成文件并停止沙箱
    W->>W: 清理旧实例并记录完成标记
    W-->>N: 文件清单和持久卷子集
    alt 同步挂起
        N->>O: 上传数据后上传清单
        N->>N: 提交远端状态并尝试保留本地副本
    else 异步挂起
        N->>N: 提交本地副本
        Note over N,O: 后台上传可晚于挂起返回
    end
    N-->>C: ActorSnapshotState
    C->>C: 提交 SUSPENDED 并释放 Worker 分配
    C->>C: 再次唤醒时选 Worker 和恢复级别
    C->>N: Restore
    N->>W: RestoreWorkload
    W->>R: create 后执行 restore 或 start
    W->>W: 探针通过后启用入口
    W-->>N: WorkerEpoch
    N-->>C: WorkerEpoch
    C->>C: 校验进程代次并提交 RUNNING
```

图中恢复阶段的节点和 Worker 允许变化。`atecontroller` 负责的 Worker 池与此次 Actor 状态操作分开观察。上图中找不到为该 Actor 重新创建 Deployment 的步骤。恢复时需要有满足约束的 Worker 容量。

| 层次 | 关键入口 | 判断完成的依据 |
| --- | --- | --- |
| 控制面 | [SuspendActor](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_suspend.go#L78-L138) / [ResumeActor](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L57-L149) | Actor 的版本、状态、分配和快照记录 |
| 节点 | [Checkpoint](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1006-L1218) / [Restore](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1651-L1935) | 可用的本地或远端副本、运行时资产、OCI Bundle |
| Worker | [CheckpointWorkload](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L823-L1053) / [RestoreWorkload](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1098-L1321) | 沙箱、网络、文件列表、探针和会话 |
| 运行时 | [runsc 命令封装](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L185-L258) | 命令的输入输出与退出结果 |

## 三、先写状态，再停进程

假设 Actor 当前的 `LastAssignedGeneration` 是 41。第一次挂起会创建第 42 代，记录快照名、上传 URI、模板 UID、首选保真度和当前分配的运行时信息。此时远端副本状态是 `PENDING`。重试进入 `SUSPENDING` 时会跳过再次分配。

```go
	storedActor, err := w.store.UpdateActor(ctx, actorRef, store.PreconditionFrom(actor), func(toUpdate *ateapi.Actor) error {
		toUpdate.Status.State = ateapi.ActorState_ACTOR_STATE_SUSPENDING
		// Increment last_assigned_generation for the new Suspend request and create
		// a snapshot for that generation with a pending durable copy. Both modes
		// record where the snapshot is uploaded, so the mode can change on a retry.
		gen := toUpdate.Status.LastAssignedGeneration + 1
		toUpdate.Status.LastAssignedGeneration = gen

		snap := newDurableSnapshot(
			gen,
			ateapi.SnapshotOwner_SNAPSHOT_OWNER_ACTOR,
			actorTemplate.GetSnapshotConfig().GetPreferredFidelity(),
			actorTemplate.GetMetadata().GetUid(),
			uri.Name(),
			uri.String(),
			ateapi.SnapshotStorageState_SNAPSHOT_STORAGE_STATE_PENDING,
		)
		snap.SandboxRuntime = proto.CloneOf(toUpdate.GetStatus().GetWorkerAssignment().GetSandboxRuntime())
		toUpdate.Status.Snapshots = append(toUpdate.Status.Snapshots, snap)
```

节选自 [ensureMarkedSuspending](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_suspend.go#L168-L219)。先分配身份的好处是，即便调用方丢了 RPC 响应，下一次仍可指向同一次挂起。这里有四个容易混淆的标识。

| 标识 | 回答的问题 |
| --- | --- |
| Actor UID | 是哪个 Actor，是否与同名重建的对象混淆 |
| Snapshot UUID 和 Generation | 是哪一次保存，同一 Actor 多份记录之间如何排序 |
| Activation UID | 这次恢复对应哪一次激活 |
| WorkerEpoch | 完成恢复的 Worker 进程是否仍是控制面注册的那一代 |

[最终提交](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_suspend.go#L377-L417) 会先把 atelet 返回的状态应用到副本，再带版本前置条件调用 `UpdateActorAndRelease`。若快照状态冲突或能力记录无法接受，代码会走崩溃处理。这时原沙箱可能已经销毁，简单再执行一次保存无法修复事实冲突。

**释放 Worker 分配与解除节点绑定是两件事。** 即使释放了执行容量，持有本地快照的节点还可能继续与 Actor 关联。下次恢复可以优先使用本地文件。

## 四、逐段走读 CheckpointWorkload()

| 行号 | 代码动作 | 为什么这样排 |
| --- | --- | --- |
| [823–849](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L823-L849) | 校验请求、保真度、runsc 路径，按 Actor UID 加锁，检查完成标记 | 先串行化，再决定是否需要碰运行中的沙箱 |
| [851–873](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L851-L873) | 注册计时，Deactivate，读取最终资源数据 | 沙箱退出后原 cgroup 可能已经消失 |
| [880–920](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L880-L920) | 清空上次残片，建权限 0700 的目录，准备清理回调 | 避免把两次输出混成一份 |
| [921–1001](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L921-L1001) | 找沙箱进程句柄，按保真度构造闭包 | 目标集合与命令在这里确定 |
| [1002–1025](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1002-L1025) | 等待写入名额，暂停内存管理，计算缓存预算，执行隔离保存 | 多个 Actor 同时保存时控制节点压力 |
| [1030–1053](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1030-L1053) | 枚举文件、发起回写、记录完成标记、返回响应 | 给 atelet 确定的文件集合 |

### 4.1 客户端超时以后，操作还会继续吗？

[atelet](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1091-L1102) 进入关键区后使用 `context.WithoutCancel`，在调用方原截止时间和 `now + checkpointTimeout` 中选更晚者。Worker 的 [CheckpointContext](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/checkpoint.go#L26-L37) 则移除直接取消传播，同时保留它收到的 deadline。

```go
func CheckpointContext(ctx context.Context) (context.Context, context.CancelFunc) {
	detached := context.WithoutCancel(ctx)
	if deadline, ok := ctx.Deadline(); ok {
		return context.WithDeadline(detached, deadline)
	}
	return context.WithCancel(detached)
}
```

例如调用方只愿意等 5 秒，假设节点配置的超时是 60 秒，客户端第 5 秒返回超时，原操作仍可能在第 12 秒完成。这里的数字是推演。排查时应先按快照 UUID 查询是否已提交，再决定如何重试。

### 4.2 为什么正常挂起不会被当成崩溃？

[MEMORY 分支](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L977-L998) 在命令执行前设置 `hosted.stopping`。命令报错时把它恢复成 false，因为此时 Actor 仍可能被视为运行中。另两条分支采用同一原则。

```mermaid
sequenceDiagram
    participant C as CheckpointWorkload
    participant R as runsc
    participant W as watchSandbox
    C->>C: 持有 Actor 锁并设置 stopping
    C->>R: 保存并停止沙箱
    R-->>W: 观察到进程退出
    W->>W: 等待同一把 Actor 锁
    alt 保存成功
        C->>C: 尝试 terminate 和 unhost
    else 保存命令失败
        C->>C: 清除 stopping 标记
    end
    C->>C: 释放锁
    W->>W: 检查 hosted 对象身份和 stopping
```

[watchSandbox 的判断](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/crash.go#L60-L80) 同时要求当前托管对象仍是观察时的对象，且没有主动停止。这样旧实例的退出通知晚到时，就不会误伤同 UID 的新激活。Worker 优先使用已固定的沙箱进程句柄，缺失时尝试从 pidfile 打开。等待退出的上限为 [10 秒](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/sandboxexit.go#L35-L36)，[超时记录警告](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1055-L1067)，不会单凭这一点把已成功的保存命令判为失败。

## 五、两个容器为什么只调用一次 checkpoint？

设 `app` 把名为 `work` 的 durable-dir 挂到 `/workspace`，`helper` 把同一卷挂到 `/data`。Worker 为每个应用构造一个根文件系统目标，并且为每个挂载点生成一个卷目标。

```go
func rootfsFSCheckpointPaths(containers []*ateworkerpb.Container) []string {
	paths := make([]string, 0, len(containers))
	for _, c := range containers {
		paths = append(paths, fmt.Sprintf("%s/=%s:/", resources.RootfsCheckpointSubdir, c.GetName()))
	}
	return paths
}

func durableFSCheckpointPaths(containers []*ateworkerpb.Container) []string {
	var paths []string
	for _, c := range containers {
		for _, m := range c.GetDurableDirVolumeMounts() {
			paths = append(paths, fmt.Sprintf("%s/=%s:%s", resources.FSCheckpointSubdir, c.GetName(), m.GetMountPath()))
		}
	}
	return paths
}
```

| 目标字符串           | 含义                    |
| -------------------- | ----------------------- |
| `rootfs/=app:/`      | app 的根文件系统目标    |
| `rootfs/=helper:/`   | helper 的根文件系统目标 |
| `fs/=app:/workspace` | app 看到的共享卷        |
| `fs/=helper:/data`   | helper 看到的同一个卷   |

等号左侧指定输出分组，右侧是容器名和容器内路径。[源码注释](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/fscheckpoint.go#L43-L56) 明确说明，多个挂载点全部传入，runsc 保存时按底层 `vfs.Filesystem` 去重。按卷名提前删掉第二个路径可能漏掉实际先建立共享 tmpfs 的挂载。

下面是同一个请求在三种级别下的**互斥命令示意**。为便于阅读，省去配置注入的全局和子命令参数，不要针对活跃 Actor 手动依次执行。

```bash
# VOLUMES
runsc -root "$STATE" fscheckpoint -image-path "$OUT" \
  -path 'fs/=app:/workspace' -path 'fs/=helper:/data' _sandbox

# ROOTFS
runsc -root "$STATE" fscheckpoint -image-path "$OUT" \
  -path 'rootfs/=app:/' -path 'rootfs/=helper:/' \
  -path 'fs/=app:/workspace' -path 'fs/=helper:/data' _sandbox

# MEMORY
runsc -root "$STATE" checkpoint -image-path "$OUT" \
  -fs-checkpoint-paths 'rootfs/=app:/' \
  -fs-checkpoint-paths 'rootfs/=helper:/' \
  -fs-checkpoint-paths 'fs/=app:/workspace' \
  -fs-checkpoint-paths 'fs/=helper:/data' _sandbox
```

三种命令的最后一个参数都是 `_sandbox`。应用名作为路径选择器出现，保存动作由共享沙箱承接。VOLUMES 没有任何 durable-dir 目标时，[该 Worker 明确报错](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L937-L947)。ROOTFS 和 MEMORY 仍有应用根文件系统目标。

对照 [buildArgs](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L57-L76)、[checkpointArgs](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L185-L192)、[fsCheckpointArgs](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L210-L217) 及 [参数单测](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc_test.go#L260-L286)。这里研究的是该项目配套的 runsc 调用约定，未对其他发行版的同名二进制做兼容性验证。

## 六、为什么保存内存时要移动 Sentry？

设 Worker Pod 同时托管多个 Actor。其中一个已经使用 3 GiB 内存。保存时，原进程状态仍占用内存，写入 `pages.img` 的新脏页也会占用宿主机页缓存。两者会在一段时间内重叠。把快照文件存到磁盘，并不意味着写入过程只消耗磁盘空间。

[ckptcgroup.go](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/ckptcgroup.go#L38-L98) 把写快照的 Sentry 进程移到同级的临时 cgroup。这里移动的是负责模拟应用运行环境的宿主进程。旧的内存记账不会跟着 PID 整体搬家，设计关注的是**后续写入产生的新缓存页**。

```mermaid
flowchart TD
    P["Worker Pod 的内存边界"] --> A["uid-_sandbox"]
    P --> B["uid-_ckpt"]
    P --> C["其他 Actor"]
    A --> D["已有内存记账"]
    A -.->|迁移 Sentry PID| B
    B --> E["新增快照脏页"]
    E --> F["回写或本地恢复复用"]
    F --> G["文件解除链接或缓存回收"]
```

### 6.1 逐项对应 Linux 接口

1. 从沙箱 pidfile 读取 PID，再核对原叶子 cgroup 的 `cgroup.procs`，防止操作不属于该沙箱的进程。
2. 创建同级 `<uid>-_ckpt`，尽力复制 `cpu.max`。代码设置的是 `memory.high`，临时组仍受父级资源边界约束。
3. 把 Sentry PID 写入临时组的 `cgroup.procs`，随后调用保存闭包。隔离失败会记录 `Checkpointing without page cache isolation`，继续尝试保存。
4. 成功后尝试终止并清理旧工作负载，删除临时组。若删除失败，尝试将仍留在组里的 Sentry 移回并重试删除。Worker 重启时还有清扫空临时组的路径。

源码见 [PID 检查与迁移](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/ckptcgroup.go#L112-L157)、[清理与失败处理](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/ckptcgroup.go#L176-L233) 和 [只移动 Sentry 的测试](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/ckptcgroup_test.go#L106-L134)。

### 6.2 直接算一遍 memory.high

```go
func (s *AteWorkerService) checkpointCacheLimit(hosted *hostedActor, actorUID string) (high, borrowed int64) {
	used, err := cgroup.ActorLeafMemory(ocispec.GVisorCgroupLeaf(actorUID, ocispec.SandboxID))
	if err != nil {
		return checkpointWriteHeadroom, 0
	}
	borrowed = s.borrow.Take(used)
	if borrowed >= used {
		return 0, borrowed
	}
	var booked int64
	if hosted != nil {
		booked = hosted.memoryBytes
	}
	return max(checkpointWriteHeadroom, booked-used) + borrowed, borrowed
}
```

[预算实现](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/memory.go#L24-L83) 中，`booked` 是给 Actor 预订的内存，`used` 来自原叶子组，`borrowed` 是 Worker 允许临时借出的量。最小写入余量是 16 MiB。以下数字是演算值。

| booked         | used  | borrowed | 临时组 memory.high                     |
| -------------- | ----- | -------- | -------------------------------------- |
| 4 GiB          | 3 GiB | 512 MiB  | max(16 MiB, 1 GiB) + 512 MiB = 1.5 GiB |
| 4 GiB          | 4 GiB | 0        | 16 MiB                                 |
| 4 GiB          | 3 GiB | 3 GiB    | 函数返回 0，写入 cgroup 时转成 `max`   |
| 读取 used 失败 | 未知  | 0        | 16 MiB                                 |

`memory.high` 是回收与节流阈值。第一行不能推出快照文件最多 1.5 GiB，也不能推出整个 Pod 只会多使用 1.5 GiB。借足时放宽阈值，是为了避免过小的脏页预算拖慢写入。

### 6.3 返回 RPC 时，数据是否都已经落盘？

[主函数](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1002-L1043) 中有两个不同的释放时刻。`checkpointIsolated` 返回就归还并发写入名额。借来的内存预算通常交给 [StartWriteback](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/snapshotcache/snapshotcache.go#L126-L135) 的完成回调归还。后者打开文件，后台观察脏页写出或文件解除链接；若启动失败，调用处归还预算并记录警告。

部分借用或未借用时立即开始回写。借足且额度大于零时，[checkpointFlush](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/memory.go#L74-L84) 可以使用 `s.borrow.Tight`，在支持相应缓存统计的内核上让热页先留在内存中。用户很快唤醒同一 Actor 时，读快照可能命中页缓存。

因此要分别观察 runsc 耗时、后台回写和对象存储上传时间。三者结束时间不同，单看 Worker RPC 延迟无法推算远端可恢复时间。

## 七、保存结束后，目录里到底有什么？

下图按 [TestListSnapshotFilesWithFSSubdir](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/fscheckpoint_test.go#L100-L123) 构造。单测写的是占位字节，只能证明枚举逻辑支持这种布局。实际文件以本次 runsc 输出为准。

```mermaid
flowchart TD
    D["checkpointDir"] --> M["顶层运行时文件"]
    D --> R["rootfs/"]
    D --> V["fs/"]
    D --> K[".checkpoint-done.json"]
    M --> A["checkpoint.img、pages.img、pages_meta.img"]
    R --> B["fscheckpoint.pb、multitar.img 和页文件"]
    V --> C["fscheckpoint.pb、multitar.img 和页文件"]
    A --> S["SnapshotFiles"]
    B --> S
    C --> S
    C --> T["DataSnapshotFiles"]
```

| 路径 | 消费者和用途 |
| --- | --- |
| `checkpoint.img`、`pages.img`、`pages_meta.img` | MEMORY 的运行时状态、页数据和相关元信息示例。Worker 将目录传给 runsc，由运行时解释格式 |
| `rootfs/fscheckpoint.pb` | 指示可恢复根文件系统分组，ROOTFS 和 MEMORY 恢复时必须存在 |
| `fs/fscheckpoint.pb` | 指示存在 durable-dir 文件系统分组，Worker 按存在性添加参数 |
| `.checkpoint-done.json` | Worker 的本地重试记录，生成时本次文件列表已经确定 |
| `manifest.json` | atelet 发布的本地或远端快照清单，和 runsc 分组中的 protobuf 文件职责不同 |

[listSnapshotFiles](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1072-L1096) 只检查顶层、`fs/`、`rootfs/` 的直接普通文件，再按名称排序。[durableSnapshotFiles](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/fscheckpoint.go#L61-L69) 只保留父目录恰为 `fs` 的文件。[校验器](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/resources/snapshotfiles.go#L24-L46) 拒绝越界、非规范、重复及不支持的路径。

**一个值得注意的性能细节。** 有 `DataSnapshotFiles` 子集，不代表每次 VOLUMES 恢复都只下载这部分。[该版本远端下载调用](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1832-L1843) 传入的是 `sandboxRec.SnapshotFiles`。Worker 后续选择哪个分组，与传输阶段究竟读了多少字节应分别测量。

## 八、保存失败时，旧进程还能继续吗？

答案取决于失败发生在哪一步。最关键的代码在 [checkpointIsolated](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/ckptcgroup.go#L176-L220) 的 defer 和错误分支。

```go
	if err := checkpoint(ctx); err != nil {
		if rerr := ckptCgroup.restore(); rerr != nil {
			slog.WarnContext(ctx, "Failed to move the sentry back into its sandbox leaf; terminating workload",
				slog.String("actorUID", actorUID), slog.Any("err", rerr))
		} else {
			terminateOnExit = false
		}
		return err
	}
	return nil
```

这里的 `ckptCgroup.restore()` 只负责把宿主 Sentry PID 移回原 cgroup。它不读取快照，也不会复活已经退出的应用。

```mermaid
flowchart TD
    A["执行 checkpoint 回调"] --> B{"命令成功？"}
    B -->|是| C["尝试 terminate 并解除托管"]
    C --> D["枚举文件与写完成标记"]
    B -->|否| E{"回迁是否报错？"}
    E -->|否| F["跳过主动终止"]
    E -->|是| G["尝试终止避免错误记账"]
    F --> H["返回错误并核实实例存活"]
    G --> H
    D --> I{"清单可返回？"}
    I -->|是| J["atelet 接手"]
    I -->|否| K["旧沙箱可能已经退出"]
```

原进程已退出时，[回迁函数也可能返回 nil](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/ckptcgroup.go#L146-L157)。因此“跳过主动终止”不能作为仍在服务的证据。调用前网络已经 Deactivate，失败分支还要核对隧道、当前托管关系和控制面状态。

| 故障点 | 当时可确定的事实 | 排查动作 |
| --- | --- | --- |
| 等写入名额超时 | 尚未执行保存闭包，但已尝试停用网络 | 查排队时间与通道容量 |
| runsc 报错 | stopping 被复位，旧实例可能存活也可能已退出 | 看原 Sentry、退出观察器和回迁日志 |
| 保存成功后枚举失败 | 清理回调已执行过 | 保留现场目录，检查旧快照和当前清单 |
| 完成标记写失败 | Worker 记录警告，仍可能返回成功 | 不要假定丢响应后一定能复用 |
| 上传中断 | 不能仅凭几个对象存在就认定上传完成 | 查最后发布的 manifest 和 tracker 记录 |

## 九、丢了一次 RPC 响应，会不会重复保存？

沿用第 42 代的例子。假设 runsc 已成功停止沙箱，Worker 发出的响应丢失。如果每次重试都清空目录再执行命令，会同时失去活进程和刚保存的数据。实现分三层处理。

```mermaid
flowchart TD
    A["重复的 Suspend 请求"] --> B{"已 SUSPENDED？"}
    B -->|是| C["返回当前 Actor"]
    B -->|否| D["沿用 SUSPENDING 中的快照身份"]
    D --> E{"atelet 已提交该快照？"}
    E -->|是| F["复用状态并按条件补清理"]
    E -->|否| G{"Worker 已无 hosted Actor？"}
    G -->|是| H{"本地完成标记有效？"}
    H -->|是| I["重放文件清单"]
    H -->|否| J["进入正常保存路径"]
    G -->|否| J
```

### Worker 的完成标记

[RecordCheckpoint](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/checkpoint.go#L42-L73) 先写 `.checkpoint-done.json.tmp` 再 rename。记录 BootID、保真度、全量文件、数据文件及可选能力信息。[ReuseCheckpoint](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/checkpoint.go#L79-L120) 检查启动代次、保真度、文件集合关系和每项是否仍是普通文件。VOLUMES 要求两份列表一致，其他级别要求还有卷数据之外的内容。

这条路径没有逐文件校验内容哈希，也不能从一次 rename 推出整份快照已经断电安全。它的作用是重放本次输出。入口还要求 [lookupActor 返回 nil](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L840-L845)，避免用旧完成标记覆盖当前运行实例。

### atelet 与控制面的重试

[已提交分支](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1067-L1089) 会直接返回 tracker 状态。只有 `NotStartedSince` 成立才补做清理，否则目录可能已归属另一次激活。若重试改成同步模式，[committedCheckpointState](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1226-L1244) 能尝试提升已有的本地快照。

控制面若已经处于 [SUSPENDED](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_suspend.go#L104-L123)，再次 Suspend 会直接返回。**对已挂起 Actor 重发一次同步 Suspend，不能当作强制上传接口。** 这与仍在处理中的同一代 Checkpoint 重试是两种情况。

## 十、atelet 怎样把目录变成一份可恢复的快照？

[默认模式](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_suspend.go#L54-L68) 是异步挂起。这里的“异步”主要改变上传时机，两种模式都要先等 Worker 生成本次快照。

| 阶段 | DEFERRED | IMMEDIATE |
| --- | --- | --- |
| 首先发布 | 先建本地副本 | 先传远端文件与清单 |
| tracker 提交 | CommitLocal | CommitDurable |
| 额外工作 | 后台上传 | 尝试再保留本地副本，失败记警告 |
| 正常返回时的含义 | 可有本地副本而远端仍在等待 | 本次远端上传已完成 |

对应 [Checkpoint 的分支](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1177-L1218)、[本地发布](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1327-L1404)、[远端发布](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1440-L1456)。

```mermaid
flowchart TD
    A["Worker 的输出目录"] --> B["本地 staging 目录"]
    A --> C["对象存储前缀"]
    B --> D["逐文件建立硬链接"]
    D --> E["写含 BootID 的 manifest.json"]
    E --> F["rename 到本地快照目录"]
    C --> G["先上传 SnapshotFiles"]
    G --> H["清空 BootID 后发布 manifest.json"]
    F --> I["本地副本可用"]
    H --> J["远端副本完整发布"]
```

**本地为什么用硬链接？** `root.Link(src, dst)` 让两个目录项指向同一 inode。删除 Worker 暂存路径后，只要本地快照路径仍在，文件就还在。这个步骤要求两边能够硬链接，部署时要检查是否跨文件系统。硬链接也没有复制出独立可写的数据块，消费者必须避免原地改写共享文件。

**远端为什么最后传 manifest？** 上传多个对象没有一个统一的目录 rename。消费者先找清单，才能区分“部分数据已到达”和“生产者已经发布文件集合”。远端清单还会清空本次启动的 BootID，供其他节点使用。

**旧快照何时删？** [cleanUpAfterCheckpoint](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1252-L1294) 等新快照提交后才清扫旧副本。后台上传仍在使用或将要重试的旧副本也可能保留。之后卸载外部卷，并按是否保留本地副本决定重置目录还是移除除状态外的文件。

一个故障推演：节点 A 本地提交第 42 代后，Actor 已挂起，远端还没上传完。此时节点重启，即使磁盘路径仍然存在，[BootID 检查](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1621-L1639) 也可能拒绝旧副本。如果远端清单还不存在，这次恢复就可能失败。对于必须跨节点保留的评测分支，需要核实远端完成状态。

## 十一、恢复时究竟选哪份快照、用哪个级别？

控制面先用 [snapshotToResume](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L690-L697) 选择具有 locality 或远端状态为 COMPLETED 的最新快照。没有选中快照时，[ensureAteletRestored](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L829-L858) 构造 RunRequest 走冷启动。有选中记录却无法读取其数据时，不应把读取错误理解为允许无声冷启动。

接下来，真正决定第 17 步能否续跑的是这段代码。

```go
	requiredRuntime := requiredSnapshotRuntime(snap, actorTemplate)
	runtimeIncompatible := requiredRuntime != nil && !hardware.Matches(assignment.GetSandboxRuntime(), requiredRuntime)

	fidelity := fidelityToAtelet(snap.GetFidelity())
	switch {
	case templateReplaced(snap, actorTemplate):
		fidelity = ateletpb.SnapshotFidelity_SNAPSHOT_FIDELITY_VOLUMES
	case runtimeIncompatible:
		logRuntimeFallback(ctx, actorRef, assignment, requiredRuntime)
		fidelity = ateletpb.SnapshotFidelity_SNAPSHOT_FIDELITY_ROOTFS
	}
	tele.WireFidelity = ateattr.SnapshotFidelityValue(fidelity)
```

[完整上下文](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L863-L909) 把本次发送的级别记为 `WireFidelity`。假设三次都以一份 MEMORY 快照为起点：

| 条件 | 实际请求 | 原因 |
| --- | --- | --- |
| 原模板、运行时兼容 | MEMORY | 可以尝试恢复进程状态 |
| 原模板、调度允许放宽且分配的运行时不兼容 | ROOTFS | 沿用文件系统，应用入口重新执行 |
| 快照记录的模板 UID 非空且与当前模板 UID 不同 | VOLUMES | 使用当前模板，只恢复持久目录数据 |

[templateReplaced](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L192-L197) 比较 UID。没有记录 UID 的旧快照视作匹配。修改模板某个字段与模板被删除后同名重建，不能直接划等号。

```mermaid
flowchart TD
    A["选中的快照"] --> B{"模板 UID 已替换？"}
    B -->|是| V["VOLUMES"]
    B -->|否| C{"保存的是 MEMORY？"}
    C -->|否| F["沿用保存级别"]
    C -->|是| D{"分配的运行时满足要求？"}
    D -->|是| M["MEMORY"]
    D -->|否且已允许放宽| R["ROOTFS"]
    M --> H["create 后 restore"]
    R --> S["create 后 start"]
    V --> S
    F --> S
```

图中以已经得到合法分配为前提。[调度约束](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L664-L687) 与 [canRelaxRuntime](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L717-L738) 会考虑节点绑定、快照位置及上传状态。共享存储能让另一台机器读到文件，但不能保证该机器具备恢复原进程的条件。即使恢复级别低到 VOLUMES，仍受 [sandbox class](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L699-L714) 约束。

### 运行时兼容是否只比较版本号？

[hardware.Matches](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/hardware/hardware.go#L301-L307) 委托给 [Requirement.Matches](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/hardware/hardware.go#L116-L157)。有运行时要求时先看 sandbox class，再看兼容信息的 schema。快照声明的普通属性要在 Worker 上存在且相等，CPU feature 则要求快照位集是 Worker 位集的子集。

例如用四位掩码做示意，快照需要 `0101`，Worker 提供 `1101` 则 CPU 条件满足，提供 `0100` 则缺少最低位。其他属性仍需通过。这也解释了为何迁到配置看似更高的机器，仍有可能无法恢复内存。

降级决策在发送 Restore RPC 前发生。不能据此推断 runsc 遇到损坏的 MEMORY 文件后会自动依次尝试 ROOTFS 和 VOLUMES。

## 十二、atelet 如何准备恢复现场？

```mermaid
flowchart TD
    A["读取目标快照的本地清单"] --> B{"BootID 和文件校验通过？"}
    B -->|是| C["直接使用本地目录"]
    B -->|否| D["从对象存储读取清单"]
    D --> E{"清单可读？"}
    E -->|否| X["返回错误"]
    E -->|是| F["准备远端文件下载"]
    F --> G["下载或复用共享缓存"]
    F --> H["准备运行时资产和 OCI Bundle"]
    C --> H
    C --> I["保留原目录"]
    G --> J["等待两路准备完成"]
    H --> J
    I --> J
    J --> K["调用 RestoreWorkload"]
```

1. **优先本地。** [读取路径](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1772-L1798) 校验清单、节点 BootID 和文件。命中后 `directLocal = true`，直接把本地快照目录交给 Worker。
2. **再看远端。** 若本地无效，尝试获取远端 manifest。即使控制面还显示 PENDING，[请求仍携带 URI](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L894-L902)，因为实际上传可能已经完成，状态报告仍在路上。两边都没有时，节点会返回明确的 NotFound。
3. **并行准备。** [errgroup](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1823-L1868) 一路处理下载，另一路准备运行时资产、注册系统信息卷并准备 OCI Bundle。本地命中直接跳过下载。远端共享缓存资格由控制面声明，不能把所有远端读都当作缓存命中。
4. **交付 Worker。** [RestoreWorkloadRequest](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1913-L1928) 传入运行时路径、资源、容器、网络与目录。特别注意 `PreserveRestoreDir: directLocal`，它会改变恢复完成后的文件清理方式。

从性能上看，远端准备阶段更适合近似为 `读取清单 + max(下载, 运行时资产与 Bundle 准备)`，再加后续串行开销。直接相加两条并发链路会高估关键路径。

## 十三、逐段走读 RestoreWorkload()

### 13.1 先重建宿主机侧的环境

[1098–1154 行](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1098-L1154) 要求有效 Worker epoch，锁住 Actor，清扫残留的沙箱叶子 cgroup，重置 runsc 状态目录和 pidfile 目录，停用旧网络转发。读取快照用的是 `GetRestoreDir()`，要和这些被重置的目录区分开。

[1162–1214 行](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1162-L1214) 准备出口，调用 `hostActor`，按当前资源与容器配置构造 runsc，等待借用预算允许继续，启用出口，最后构造文件系统恢复参数。进程可能在恢复后立即访问外部服务，所以出口在应用运行前就要准备好。

恢复失败时，已注册的 defer 使用独立的 30 秒清理上下文，尝试停用网络、清理容器并解除托管。如果内存管理器记录了 kill，还会包装错误。清理是尽力执行，排障时需检查每一步的警告。

### 13.2 文件系统恢复参数到底传给谁？

[fsRestoreArgs](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/fscheckpoint.go#L77-L101) 先根据级别决定检查哪些目录。只有对应 `fscheckpoint.pb` 存在才追加 `--fs-restore-image-path`。对于 ROOTFS 或 MEMORY，缺少根文件系统清单会报错。`fs/` 清单不存在时跳过，其他 stat 错误仍向上传递。

| 恢复请求 | rootfs 分组 | fs 分组    | 顶层进程状态 |
| -------- | ----------- | ---------- | ------------ |
| MEMORY   | 必须        | 存在则加载 | restore 使用 |
| ROOTFS   | 必须        | 存在则加载 | 不使用       |
| VOLUMES  | 不检查      | 存在则加载 | 不使用       |

这些目录参数传给 **`_sandbox` 的 create**。后续应用容器调用 `cmdCreate(..., ac.GetName(), nil)`，不会再把整组目录传一遍。

### 13.3 MEMORY 为什么还要先 create？

```go
	case ateworkerpb.SnapshotFidelity_SNAPSHOT_FIDELITY_MEMORY:
		// Create and restore the sandbox (restores process state and filesystem checkpoint bundles)
		err := rcmd.cmdCreate(ctx, pw, ocispec.SandboxID, restoreArgs)
		timing.sandboxCreate = lap(&tLast)
		if err != nil {
			return nil, fmt.Errorf("while creating the sandbox: %w", err)
		}
		s.pinSandbox(ctx, hosted, req.GetActorDirs())
		s.throttleSandboxMemory(ctx, hosted)
		err = rcmd.cmdRestore(ctx, pw, ocispec.SandboxID, checkpointDir)
		timing.sandboxRestore = lap(&tLast)
		if err != nil {
			return nil, fmt.Errorf("while restoring the sandbox: %w", err)
		}
```

[沙箱分支](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1221-L1251) 先建立本次运行需要的容器对象，固定沙箱进程并应用内存管理，再决定启动新入口还是恢复原进程状态。`-no-root-container` 只传给 `_sandbox`，它负责承载多个应用容器。

随后 [逐个恢复应用](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1255-L1287)，建立日志管道、[重新组合 RootFS 并写入网络相关文件](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/rootfs.go#L30-L36)、创建容器，再按保真度调用 start 或 restore。快照目录无法替代当前 OCI Bundle、镜像和宿主机网络配置。

下面假设两个分组都存在，列出 MEMORY 路径的核心参数。变量表示由 Worker 解析出的路径，使用与源码一致的参数顺序，省略动态配置和日志重定向。

```bash
runsc -root "$STATE" create -no-root-container \
  -bundle "$SANDBOX_BUNDLE" -pid-file "$SANDBOX_PID" \
  --fs-restore-image-path "$IN/rootfs" \
  --fs-restore-image-path "$IN/fs" _sandbox

runsc -root "$STATE" restore -no-root-container \
  -bundle "$SANDBOX_BUNDLE" -image-path "$IN" \
  -pid-file "$SANDBOX_PID" _sandbox

runsc -root "$STATE" create -bundle "$APP_BUNDLE" -pid-file "$APP_PID" app
runsc -root "$STATE" restore -bundle "$APP_BUNDLE" \
  -image-path "$IN" -pid-file "$APP_PID" app

runsc -root "$STATE" create -bundle "$HELPER_BUNDLE" -pid-file "$HELPER_PID" helper
runsc -root "$STATE" restore -bundle "$HELPER_BUNDLE" \
  -image-path "$IN" -pid-file "$HELPER_PID" helper
```

对照 [noRootContainerArgs](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L101-L108)、[createArgs](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L138-L147) 和 [cmdRestore](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L234-L258)。三个 restore 都指向同一个目录，不能据此推断整个内存镜像会完整加载三遍。

| 两个应用容器 | 保存主命令 | 恢复或启动主命令 |
| --- | --- | --- |
| 冷启动 | 无 | 3 次 create，3 次 start |
| VOLUMES / ROOTFS | 1 次 fscheckpoint | 3 次 create，3 次 start，沙箱 create 可携带文件系统参数 |
| MEMORY | 1 次 checkpoint | 3 次 create，3 次 restore |

表中只统计成功主路径，未计日志、wait、清理和重试。推广到 N 个应用容器，恢复阶段有 `2 × (N + 1)` 次主要调用。容器循环是串行的，探针出现在循环之后。

## 十四、入口可用时，所有内存页都加载完了吗？

[RestoreWorkload 尾部](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1289-L1320) 把用户可见的就绪和后台缓存回收分开。全部已配置的唤醒探针通过后，先启用入口，再处理缓存，登记会话、初始统计和退出监控，返回 WorkerEpoch。

```mermaid
flowchart TD
    A["所有容器完成主命令"] --> B{"唤醒探针通过？"}
    B -->|否| X["清理本次恢复"]
    B -->|是| C["ActivateIngress"]
    C --> D["检查快照数据文件"]
    D --> E["登记会话并返回 WorkerEpoch"]
    E --> F{"与注册代次一致？"}
    F -->|是| G["提交 RUNNING"]
    F -->|否| H["拒绝本次提交"]
    D --> I{"需保留或存在其他硬链接？"}
    I -->|是| J["后台等待恢复再驱逐缓存"]
    I -->|否| K["解除临时文件链接"]
```

[dropActorCheckpointCacheAsync](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/ckptcgroup.go#L235-L278) 选择 `.img` 和 `.tar` 文件。没有目标时直接返回。理解其余分支只需区分目录项、已打开的文件描述符与页缓存。

- **临时目录且没有别的硬链接。** 直接解除目标文件链接。运行时已经打开的文件仍可经 FD 读取，最后一个引用释放后才能彻底回收。此分支不必先执行 wait。
- **需要保留目录或存在其他链接。** 后台等待恢复完成，尝试驱逐干净页。若目录无需保留，再解除当前路径链接。等待失败会跳过驱逐，按目录保留策略处理临时路径。

[等待回调](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L1299-L1313) 在 MEMORY 下先执行 `runsc wait -restore _sandbox`。如果传过文件系统恢复参数，还按 [fsRestoreContainers](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/fscheckpoint.go#L110-L134) 选择应用执行 `wait -fsrestore`。ROOTFS 和 MEMORY 选择全部应用。VOLUMES 按卷名记录首个拥有者，例子中 app 在前、helper 只共享同一卷，则只等 app。对照 [wait 封装](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc.go#L348-L356)。

**为什么刚恢复的第一次测试会慢？** 即使探针已经能访问，业务首次读取大量工作集或访问冷文件时，仍可能与恢复后台工作争用 I/O。要测量这项影响，应把恢复 RPC、首个真实请求和稳定后的同类请求分开计时。

最后，[控制面比较 WorkerEpoch](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L967-L982)。返回值小于已注册值意味着 Worker 已被替换，返回可重试错误；大于已注册值视为内部异常。相等才进入带版本前置条件的 RUNNING 更新，同时写入激活 UID 和 Worker 地址。

## 十五、如何验证进程真的接着跑了？

下面的小程序把内存标识、根文件系统和持久卷分开。每次执行入口都生成随机 token。只有显式 POST 到 `/seed` 才写文件，启动时不会回填内存。这样即使新进程碰巧复用了旧 PID，也能识别重启。

### 15.1 测试工作负载

将以下代码作为测试镜像中的 `probe.py`。预先创建可写的 `/opt/probe`，确认它属于应用根文件系统；把独立的 durable-dir 卷挂到 `/workspace`。使用空测试目录，`/seed` 会覆盖同名文件。默认只监听回环地址，可从容器内发起请求。若使用 Actor 网络探针，应在隔离测试环境中绑定可达地址，并限制访问。

```python
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json, os, uuid

root = Path(os.getenv("PROBE_ROOT", "/opt/probe")) / "fix.patch"
volume = Path(os.getenv("PROBE_VOLUME", "/workspace")) / "trace.jsonl"
token = uuid.uuid4().hex
step = 0

class Probe(BaseHTTPRequestHandler):
    def report(self):
        data = dict(token=token, step=step,
                    root=root.read_text() if root.exists() else None,
                    volume=volume.read_text() if volume.exists() else None)
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path != "/state":
            return self.send_error(404)
        self.report()

    def do_POST(self):
        global step
        if self.path == "/seed":
            root.write_text(token)
            volume.write_text(json.dumps({"step": 17, "token": token}) + "\n")
            step = 17
        elif self.path == "/next":
            step += 1
        else:
            return self.send_error(404)
        self.report()

HTTPServer((os.getenv("PROBE_BIND", "127.0.0.1"),
            int(os.getenv("PROBE_PORT", "8080"))), Probe).serve_forever()
```

### 15.2 每一轮都从独立的测试 Actor 开始

```bash
# 在应用容器内执行，或将 BASE 设为已获授权的测试入口
BASE=http://127.0.0.1:8080
curl -fsS -X POST "$BASE/seed"
curl -fsS "$BASE/state"

# 此处通过控制面完成 SuspendActor 和 ResumeActor。
# 重新连接到恢复后的实例，只读状态，不要再次 seed。
curl -fsS "$BASE/state"
curl -fsS -X POST "$BASE/next"
```

假设保存前 token 为 A，新进程 token 为 B。文件列只展示其中保存的 token。

| 本次结果         | 内存 token | GET step | root | volume | POST next |
| ---------------- | ---------- | -------: | ---- | ------ | --------: |
| 进程续跑         | A          |       17 | A    | A      |        18 |
| 从根文件系统重启 | B          |        0 | A    | A      |         1 |
| 仅从卷重启       | B          |        0 | null | A      |         1 |
| 完全新环境       | B          |        0 | null | null   |         1 |

建议先用兼容运行时、相同模板、同步挂起分别验证三种实际级别，再引入异步上传和跨节点变量。保存前后同时记录 Actor UID、快照 UUID、模板 UID、WorkerEpoch、节点、实际请求级别和输出。若请求超时，先 GET 查询，避免重复执行会推进计数的 POST。

**验证范围。** 本文在普通 Linux 进程上运行了该程序，核对了 17 到 18 的计数、重启后两份文件保留，以及移除根层测试文件后只保留卷文件的结果。这里用临时目录模拟两类路径，未执行真实 gVisor 内存快照。表中 MEMORY 续跑仍需在目标集群验证。

### 15.3 仓库里哪些单测值得先跑？

在已检出该提交且满足仓库 Go 工具链及依赖要求的 Linux 环境中执行。下面给出复现入口，本次未运行这些仓库测试。

```bash
go test ./internal/ateworker -run 'Test(RecordAndReuseCheckpoint|ReuseCheckpointDataSnapshotFilesByFidelity|CheckpointContext)$' -count=1 -v

go test ./cmd/ateworker-gvisor -run 'Test(CheckpointArgs|FsCheckpointArgs|RestoreArgs|FSRestoreArgs|FSRestoreContainers|ListSnapshotFilesWithFSSubdir)$' -count=1 -v

go test ./cmd/ateworker-gvisor -run 'Test(CheckpointIsolated|IsolateCheckpointCacheMovesOnlyTheSentry|DropStagedRestoreFiles|DropSharedRestoreFilesAfterEviction|EvictPreservedRestoreDir)$' -count=1 -v
```

测试入口分别是 [完成标记与上下文](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/internal/ateworker/checkpoint_test.go#L31-L139)、[参数生成](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/runsc_test.go#L260-L407)、[文件系统恢复](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/fscheckpoint_test.go#L147-L280)、[回迁分支](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/ckptcgroup_test.go#L216-L390) 和 [缓存清理](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/ckptcgroup_test.go#L435-L535)。单测适合验证分支选择，不能代替真实内核下的内存压力测试。

## 十六、生产排障顺序

| 现象 | 先核对什么 | 再看哪里 |
| --- | --- | --- |
| 挂起很慢 | Worker 写入排队、命令耗时、teardown | [Checkpoint timing breakdown](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/main.go#L851-L861)，再对比节点上传时间 |
| 同节点恢复突然需要下载 | 本地目录与启动代次 | [readLocalSnapshot](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1621-L1639) 的 BootID、文件完整性 |
| 进程重启但代码修改还在 | 保存与实际恢复级别 | [runtimeIncompatible](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L867-L881) 与运行时属性 |
| 轨迹还在但系统安装包消失 | 是否只恢复卷 | [模板 UID 判断](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L192-L197)，确认安装位置属于哪个挂载 |
| Worker 恢复成功却仍未 RUNNING | Worker 是否刚重启 | [注册 epoch 校验](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateapi/internal/controlapi/workflow_resume.go#L967-L982) |
| 恢复后内存压力迟迟不降 | 文件硬链接数、保留标记和 wait 结果 | [临时文件与缓存处理](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/ateworker-gvisor/ckptcgroup.go#L243-L278) |
| 一直重试后变成 Internal | 同一 Actor 和快照连续的 Worker Unavailable 次数 | [错误分类](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L1982-L1998) 和 [失败计数](https://github.com/agent-substrate/substrate/blob/5235b2433431e820cd4995e7c78d8d8dba67e72e/cmd/atelet/main.go#L2041-L2065) |

最后一项有具体阈值。该版本中同一 Actor、同一快照连续出现可计数的 Worker 恢复失败，第三次会转为 Internal。取消和截止时间中断不能简单当作又一次 Worker Unavailable。此机制位于 atelet，不能解释成每次 RPC 内部无条件执行三次 runsc。

## 十七、回到 Agentic RL，如何从第 17 步创建可信的分支？

假设想让两个模型从同一工作区继续改代码。先明确实验要比较什么。如果想比较模型处理同一份代码的能力，ROOTFS 或设计良好的持久卷可能已经足够。如果还要继承 Python REPL 中的变量和正在运行的服务进程，就必须核实实际获得了 MEMORY 语义。

```mermaid
sequenceDiagram
    participant H as Harness
    participant A as Actor
    participant S as 快照服务
    participant T as 轨迹存储
    H->>A: 完成第 17 步工具调用
    A-->>H: 返回结果与工作区摘要
    H->>T: 记录对话和已提交工具调用 ID
    H->>S: 请求挂起并记录快照身份
    S-->>H: 返回副本状态
    H->>H: 核对恢复要求与副本可用性
    H->>A: 恢复后读取状态探针
    A-->>H: 返回内存和文件标识
    H->>T: 关联恢复证据与分支 ID
    H->>A: 发出第 18 步动作
```

这是 Harness 设计建议。图中展示一条分支的验证过程，普通 Suspend/Resume 生命周期本身并不能证明支持从同一快照并发克隆多个独立 Actor。

- **保存前选好边界。** 第 17 步已返回工具结果且轨迹已经提交，再发起挂起。若远端写操作已生效但响应尚未记录，恢复后重放可能造成重复副作用。
- **把环境和控制器状态关联起来。** 快照 UUID 对应一份环境状态。Harness 另存消息历史、模型配置、工具调用 ID、随机种子、工作区摘要和 verifier 版本。运行在 Actor 之外的状态不会自动进入该沙箱的内存文件。
- **恢复后先验收，再采样。** 需要进程连续性的实验若出现新 token，应标记为文件系统重启或拒绝这条样本。不要把它和真正的内存续跑放进同一组计算成功率。
- **验证分支隔离。** 若另用支持从快照派生实例的机制，先让分支 A 写入唯一文件，再从分支 B 读取，确认可写层和持久卷没有串扰。对象存储中共享只读基础文件，不代表所有可写路径都已隔离。

现在可以回答开头的问题。**第 18 步能否沿用原进程，取决于本次实际恢复路径和观察到的进程状态。** 轨迹文件存在只能证明数据保留。要确认进程连续、代码改动可见、轨迹可追溯，需要分别验证内存、根文件系统和持久卷。

下一层值得继续追踪的是 runsc 接收 `checkpoint` 与 `restore` 之后，Sentry 怎样冻结任务、保存内核对象和页数据，以及恢复时如何把页加载与应用执行重叠。本文的源码证据止于 Substrate 调用边界，没有从文件名推断内部二进制布局。
