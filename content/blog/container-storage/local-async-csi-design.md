---
title: 'Local Async CSI 设计：本地卷、异步同步与备份恢复'
description: 一份基于 Kubernetes CSI 的本地卷设计稿，讨论节点拓扑、rclone 异步同步、restic 备份以及节点故障后的恢复流程。
kind: article
lang: zh-CN
publishedAt: '2026-11-29'
topics:
  - linux-systems
sources:
  - label: 'Container Storage Interface Specification v1.12.0'
    url: https://github.com/container-storage-interface/spec/blob/v1.12.0/spec.md
    revision: 'v1.12.0'
  - label: 'Kubernetes StorageClass volume binding mode'
    url: https://kubernetes.io/docs/concepts/storage/storage-classes/#volume-binding-mode
  - label: 'rclone copy'
    url: https://rclone.org/commands/rclone_copy/
  - label: 'rclone sync'
    url: https://rclone.org/commands/rclone_sync/
  - label: 'restic Restoring from backup'
    url: https://restic.readthedocs.io/en/stable/050_restore.html
---

本文是一份架构设计稿，涵盖本地卷的供给与挂载、异步同步、备份恢复和实现阶段。CSI Controller 与 Node 插件的分工可参考 [阿里云云盘 CSI：从 PVC 到 Pod 挂载](../aliyun-cloud-disk-csi/)。

## 1. 项目概述

本项目目标是实现一个基于 Kubernetes CSI 的本地磁盘持久化方案，并结合 rclone 与 restic 提供异步远端同步、历史快照和故障恢复能力。

核心思想：

```text
CSI keeps the data path local; Operator keeps the data survivable.

CSI 保证数据路径走本地，Operator 保证数据尽可能可恢复。
```

也就是说：

- Pod 的实际读写路径走本地磁盘，获得较高性能；
- CSI 负责 PVC/PV 生命周期、volume 元数据、topology、Node 本地目录准备和 bind mount；
- Operator 负责异步执行 rclone 同步、restic 备份、restore 恢复、retention 清理、状态维护；
- 通过 `WaitForFirstConsumer` 和 PV topology / node affinity 保证 Pod 被调度到拥有该本地卷的 Node 上；
- 当 Node 故障时，可以从 OSS/restic snapshot 恢复到另一个 Node 上的新本地卷，并让业务 Pod 使用恢复后的 PVC 继续运行。

本项目不是强一致分布式存储系统，而是一个：

```text
高性能本地持久化
+
异步远端容灾
+
快照恢复
```

的 Kubernetes CSI 存储方案。

---

## 2. 背景与动机

在 Kubernetes 中，常见持久化存储方案包括：

- 云厂商块存储 CSI，例如 EBS、云盘等；
- 网络文件系统，例如 NFS、CephFS、GlusterFS；
- 分布式块存储，例如 Ceph RBD、Longhorn；
- 本地盘方案，例如 local persistent volume、local-path-provisioner。

这些方案各有取舍。

本地盘的优势：

- 性能好；
- 延迟低；
- 实现简单；
- 适合缓存、构建产物、上传目录、边缘节点数据、本地高性能读写场景。

本地盘的问题：

- 数据天然绑定 Node；
- Node 故障时数据不可用；
- 无法天然跨 Node 迁移；
- 不适合强一致多副本场景；
- 不适合天然 ReadWriteMany 共享访问。

本项目尝试在不牺牲本地盘性能路径的前提下，通过异步远端同步和备份恢复能力缓解本地盘的数据风险。

---

## 3. 项目目标

### 3.1 核心目标

1. 实现一个 Kubernetes CSI Driver，将 Node 本地目录作为标准 PVC 暴露给 Pod。
2. 支持 `ReadWriteOnce` 访问模式。
3. 支持 `WaitForFirstConsumer`，确保 PVC 与 Pod 调度拓扑一致。
4. 支持每个 volume 绑定到一个具体 Node。
5. 支持通过 rclone 将本地 volume 数据异步同步到 OSS/S3-compatible backend。
6. 支持通过 restic 对本地 volume 做历史快照备份。
7. 支持从 restic snapshot 恢复数据到新的 PVC/PV，并调度到新的 Node。
8. 提供 CRD 管理 volume、sync policy、backup policy、backup、restore 等对象。
9. 保证 CSI 主路径尽量简单稳定，不把大规模网络同步或 restore 放入 kubelet 的挂载关键路径。

### 3.2 非目标

MVP 阶段不追求：

1. 强一致分布式存储。
2. RPO = 0。
3. 多副本同步写。
4. ReadWriteMany。
5. Block volume。
6. 在线扩容。
7. 跨 Node 同时挂载。
8. 自动秒级故障切换。
9. 对数据库数据目录提供默认应用一致性快照。
10. 完整兼容 Kubernetes VolumeSnapshot API。

---

## 4. 设计原则

### 4.1 CSI 只负责本地数据路径

CSI 的职责应尽量保持清晰：

- 创建 volume 元数据；
- 选择或记录 volume 所属 Node；
- 返回 accessible topology；
- 在 Node 上准备本地目录；
- 将本地目录 bind mount 到 Pod；
- 清理挂载点；
- 汇报 Node 信息。

CSI 不应该在 `NodePublishVolume` 或 `NodeStageVolume` 中执行长时间的 rclone sync 或 restic restore。

### 4.2 Operator 负责异步数据保护

Operator 负责：

- 监听自定义 CRD；
- 创建 rclone Job / CronJob；
- 创建 restic backup Job；
- 创建 restic restore Job；
- 管理备份保留策略；
- 更新状态字段；
- 管理失败重试；
- 控制恢复流程。

### 4.3 Pod 启动路径不能被长耗时任务阻塞

Pod 创建过程中，kubelet 会调用 CSI 的 Node 接口完成挂载。如果在这些接口中执行长时间网络 IO，例如：

- 从 OSS 拉取大量数据；
- 执行 restic restore；
- 执行 rclone sync；

就会导致 Pod 长时间停留在 `ContainerCreating`，甚至 kubelet 超时重试。

因此 restore 应该是预恢复流程，而不是 Pod 创建路径的一部分。

### 4.4 恢复优先使用新 PVC

Node 故障或误删恢复时，优先恢复到新的 PVC/PV，而不是原地覆盖旧 PVC。

原因：

- 原地恢复可能和正在运行的 Pod 冲突；
- 可能覆盖新数据；
- 失败后状态复杂；
- 新 PVC 更容易表达恢复后的新拓扑关系。

### 4.5 明确数据一致性边界

本项目只能提供异步数据保护，不保证严格零丢失。

RPO 是可容忍的数据丢失时间，实际能恢复到哪个时间点取决于最近一次可用的镜像或快照。RTO 是故障后恢复到业务可用所允许的时间。

---

## 5. 总体架构

```text
┌──────────────────────────────────────────────┐
│ Kubernetes API Server                         │
│                                              │
│ PVC / PV / Pod / StorageClass                 │
│ LocalAsyncVolume / SyncPolicy / BackupPolicy  │
│ VolumeBackup / VolumeRestore                  │
└───────────────────────┬──────────────────────┘
                        │
                        │ watch / reconcile
                        ↓
┌──────────────────────────────────────────────┐
│ Local Async Operator                          │
│                                              │
│ - 管理 CRD                                    │
│ - 创建 rclone Job / CronJob                   │
│ - 创建 restic backup Job                      │
│ - 创建 restic restore Job                     │
│ - 更新 backup / restore 状态                  │
│ - 管理 retention / prune                      │
└───────────────────────┬──────────────────────┘
                        │
                        │ create jobs on target node
                        ↓
┌──────────────────────────────────────────────┐
│ Node-A                                        │
│                                              │
│ ┌──────────────────────────────────────────┐ │
│ │ CSI Node Plugin DaemonSet                 │ │
│ │ - NodeGetInfo                             │ │
│ │ - NodeStageVolume                         │ │
│ │ - NodePublishVolume                       │ │
│ │ - NodeUnstageVolume                       │ │
│ │ - NodeUnpublishVolume                     │ │
│ └──────────────────────────────────────────┘ │
│                                              │
│ /var/lib/local-async-csi/volumes/<vol>/data   │
│                       ↑                      │
│                       │ bind mount           │
│                       ↓                      │
│                    Pod /data                 │
│                                              │
│ ┌──────────────────────────────────────────┐ │
│ │ rclone/restic Job                         │ │
│ │ - rclone copy/sync to OSS                 │ │
│ │ - restic backup to OSS                    │ │
│ │ - restic restore from OSS                 │ │
│ └──────────────────────────────────────────┘ │
└───────────────────────┬──────────────────────┘
                        │
                        │ async upload / backup / restore
                        ↓
┌──────────────────────────────────────────────┐
│ OSS / S3-compatible Backend                   │
│                                              │
│ mirrors/<volume-id>/latest                    │
│ restic-repos/<volume-id>/                     │
│ deleted/<volume-id>/<timestamp>/              │
└──────────────────────────────────────────────┘
```

---

## 6. 核心组件

### 6.1 CSI Controller Plugin

CSI Controller 以 Deployment 方式运行，负责处理控制面请求。

主要职责：

- `CreateVolume`
- `DeleteVolume`
- `ControllerGetCapabilities`
- 可选：`ValidateVolumeCapabilities`
- 后续可选：`CreateSnapshot` / `DeleteSnapshot`

MVP 阶段不建议实现 CSI `CreateSnapshot`，优先通过自定义 `VolumeBackup` CRD 表达 restic 备份。

### 6.1.1 CreateVolume 职责

`CreateVolume` 不应该直接在某个 Node 上创建目录，因为 Controller Pod 不一定运行在目标 Node 上，也不应该假设能访问目标 Node 的本地磁盘。

它应该做：

1. 生成 volume ID；
2. 根据 `CreateVolumeRequest.AccessibilityRequirements` 选择目标 Node；
3. 创建或更新 `LocalAsyncVolume` CR；
4. 记录 volume 与 PVC、Node、容量、策略之间的关系；
5. 返回 `Volume` 信息和 `accessible_topology`。

伪流程：

```text
CreateVolume(PVC)
  ↓
读取 PVC / StorageClass 参数
  ↓
读取 AccessibilityRequirements
  ↓
选择 target node
  ↓
创建 LocalAsyncVolume CR
  ↓
返回 volume_id + accessible_topology
```

### 6.1.2 DeleteVolume 职责

删除 volume 时需要根据 reclaim policy 决定行为。

推荐 MVP：

- 默认 `Retain`；
- 删除 PVC 不立即删除本地数据；
- 需要通过单独的清理策略或 CRD 删除数据。

`DeleteVolume` 可做：

1. 将 `LocalAsyncVolume.status.phase` 标记为 `Released` 或 `Deleting`；
2. 停止该 volume 的 sync/backup 任务；
3. 根据策略决定是否删除本地目录；
4. 可选：删除远端 mirror；
5. 不建议默认删除 restic repo。

---

### 6.2 CSI Node Plugin

CSI Node Plugin 以 DaemonSet 方式运行在每个 Node 上。

主要职责：

- 汇报当前 Node identity；
- 创建本地目录；
- 校验 volume 是否属于当前 Node；
- 执行 bind mount；
- 清理 bind mount。

### 6.2.1 NodeGetInfo

返回当前 Node 信息和 topology。

示例：

```text
node_id = <node-name>
accessible_topology = {
  "local-async.csi.example.com/node": "<node-name>"
}
```

### 6.2.2 NodeStageVolume

`NodeStageVolume` 用于准备本地 volume。

职责：

1. 获取 `LocalAsyncVolume`；
2. 确认 volume 所属 Node 等于当前 Node；
3. 创建本地目录：

```text
/var/lib/local-async-csi/volumes/<volume-id>/data
/var/lib/local-async-csi/volumes/<volume-id>/meta
/var/lib/local-async-csi/volumes/<volume-id>/locks
```

4. 检查 volume 状态；
5. 如果 volume 正在 restoring，则拒绝挂载；
6. 如果 volume ready，则返回成功。

不建议在 `NodeStageVolume` 中执行 `restic restore`。

以下伪代码对应第 11.4 节方案 B，恢复任务经 hostPath 访问目标目录。方案 A 由 Restore Job 挂载 PVC，需要允许节点完成 staging，并在工作负载准入层阻止业务 Pod 使用未就绪的目标 PVC。

```go
func NodeStageVolume(req *csi.NodeStageVolumeRequest) (*csi.NodeStageVolumeResponse, error) {
    vol := getLocalAsyncVolume(req.VolumeId)

    if vol.Spec.NodeName != currentNodeName {
        return nil, status.Error(codes.FailedPrecondition, "volume is not assigned to this node")
    }

    dataPath := path.Join(basePath, req.VolumeId, "data")
    metaPath := path.Join(basePath, req.VolumeId, "meta")
    lockPath := path.Join(basePath, req.VolumeId, "locks")

    os.MkdirAll(dataPath, 0750)
    os.MkdirAll(metaPath, 0750)
    os.MkdirAll(lockPath, 0750)

    if vol.Status.Phase == "Restoring" {
        return nil, status.Error(codes.FailedPrecondition, "volume restore is not completed")
    }

    if vol.Spec.RestoreFrom != nil && vol.Status.Phase != "Ready" {
        return nil, status.Error(codes.FailedPrecondition, "restored volume is not ready")
    }

    return &csi.NodeStageVolumeResponse{}, nil
}
```

### 6.2.3 NodePublishVolume

`NodePublishVolume` 只负责 bind mount。

示例：

```text
mount --bind \
  /var/lib/local-async-csi/volumes/<volume-id>/data \
  /var/lib/kubelet/pods/<pod-id>/volumes/kubernetes.io~csi/<volume>/mount
```

不应在此执行：

- rclone sync；
- restic backup；
- restic restore；
- 其他长耗时网络 IO。

### 6.2.4 NodeUnpublishVolume

负责解除 bind mount。

```text
umount <target_path>
```

### 6.2.5 NodeUnstageVolume

可做轻量清理。

不建议默认删除本地数据，因为 volume 的生命周期不应该与某个 Pod 的生命周期绑定。

---

### 6.3 Local Async Operator

Operator 是本项目的核心控制器，负责 CSI 之外的数据保护流程。

它监听以下资源：

- `LocalAsyncVolume`
- `SyncPolicy`
- `BackupPolicy`
- `VolumeBackup`
- `VolumeRestore`

主要职责：

1. 根据 SyncPolicy 创建 rclone CronJob 或 Job；
2. 根据 BackupPolicy 创建 restic backup CronJob 或 Job；
3. 根据 VolumeBackup 创建一次性 restic backup Job；
4. 根据 VolumeRestore 创建目标 PVC 和 restic restore Job；
5. 确保 Job 被调度到 volume 所在 Node；
6. 更新 CRD status；
7. 处理失败重试；
8. 管理锁和并发控制；
9. 管理 restic forget/prune/check。

---

## 7. StorageClass 设计

示例：

```yaml
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: local-async-csi
provisioner: local-async.csi.example.com
volumeBindingMode: WaitForFirstConsumer
reclaimPolicy: Retain
allowVolumeExpansion: false
parameters:
  basePath: /var/lib/local-async-csi/volumes
  syncPolicy: default-sync
  backupPolicy: default-backup
```

关键点：

```yaml
volumeBindingMode: WaitForFirstConsumer
```

原因：

- 本地 volume 绑定具体 Node；
- PVC 不能在没有 Pod 调度上下文时随意绑定；
- 需要等 Pod 出现后，调度器根据 Pod 约束、Node 资源、volume topology 综合决策；
- CSI Controller 再基于 topology 创建 volume 元数据。

---

## 8. 本地目录布局

每个 volume 在 Node 上的目录建议如下：

```text
/var/lib/local-async-csi/
  volumes/
    <volume-id>/
      data/
      meta/
        volume.json
        sync-state.json
        backup-state.json
        restore-state.json
      locks/
        sync.lock
        backup.lock
        restore.lock
```

说明：

- `data/` 是实际暴露给 Pod 的数据目录；
- `meta/` 存放本地状态文件；
- `locks/` 存放本地锁，用于控制 rclone/restic 并发；
- 只有 `data/` 需要 bind mount 到 Pod；
- `meta/` 和 `locks/` 不应该暴露给业务容器。

---

## 9. 远端 OSS 目录布局

建议远端布局如下：

```text
oss://<bucket>/local-async-csi/
  mirrors/
    <volume-id>/
      latest/
  restic-repos/
    <volume-id>/
  deleted/
    <volume-id>/
      <timestamp>/
```

说明：

- `mirrors/<volume-id>/latest/` 由 rclone 维护，表示最新镜像；
- `restic-repos/<volume-id>/` 是 restic repository；
- `deleted/<volume-id>/<timestamp>/` 可用于 rclone sync 的 backup-dir，防止误删直接传播后不可恢复。

---

## 10. CRD 设计

### 10.1 LocalAsyncVolume

用于记录本地 volume 元数据。

```yaml
apiVersion: storage.example.com/v1alpha1
kind: LocalAsyncVolume
metadata:
  name: pvc-xxxx
spec:
  volumeID: pvc-xxxx
  nodeName: kind-worker
  basePath: /var/lib/local-async-csi/volumes/pvc-xxxx/data
  capacity: 10Gi
  pvcRef:
    namespace: default
    name: data
  syncPolicyRef:
    name: default-sync
  backupPolicyRef:
    name: default-backup
  restoreFrom:
    backupName: data-backup-20260425
    snapshotID: b6f4xxxx
status:
  phase: Ready
  lastSyncTime: '2026-04-28T10:00:00Z'
  lastBackupTime: '2026-04-28T09:00:00Z'
  conditions:
    - type: Ready
      status: 'True'
      reason: VolumeReady
```

建议状态：

```text
Pending
Created
Restoring
Ready
InUse
Released
Deleting
Failed
```

---

### 10.2 SyncPolicy

定义 rclone 同步策略。

```yaml
apiVersion: storage.example.com/v1alpha1
kind: SyncPolicy
metadata:
  name: default-sync
spec:
  enabled: true
  schedule: '*/5 * * * *'
  mode: copy
  remote:
    secretRef: oss-rclone-secret
    remoteName: oss
    bucket: my-bucket
    prefix: local-async-csi/mirrors
  bandwidthLimit: '20M'
  deleteProtection: true
  backupDir: true
status:
  lastRunTime: '2026-04-28T10:00:00Z'
  lastSucceededTime: '2026-04-28T10:00:00Z'
```

`mode` 可选：

```text
copy: 只复制新增或变更文件，不主动删除远端多余文件
sync: 严格让远端镜像等于本地目录，可能传播本地误删
```

建议默认使用 `copy`，对 `sync` 明确标注风险。

---

### 10.3 BackupPolicy

定义 restic 定时备份和保留策略。

```yaml
apiVersion: storage.example.com/v1alpha1
kind: BackupPolicy
metadata:
  name: default-backup
spec:
  enabled: true
  schedule: '0 */6 * * *'
  repository:
    secretRef: restic-oss-secret
    pathTemplate: 'restic-repos/{{ .VolumeID }}'
  retention:
    keepLast: 10
    keepDaily: 7
    keepWeekly: 4
  prune:
    enabled: true
    schedule: '0 3 * * 0'
  check:
    enabled: true
    schedule: '0 4 * * 0'
status:
  lastBackupTime: '2026-04-28T06:00:00Z'
  lastPruneTime: '2026-04-26T03:00:00Z'
```

注意：

- `restic backup` 和 `restic prune` 不应并发；
- prune 可能耗时较长；
- prune 后建议执行 check；
- repository password 必须来自 Secret。

---

### 10.4 VolumeBackup

表示一次备份请求。

```yaml
apiVersion: storage.example.com/v1alpha1
kind: VolumeBackup
metadata:
  name: data-backup-20260428-001
spec:
  pvcRef:
    namespace: default
    name: data
  type: restic
  backupPolicyRef:
    name: default-backup
status:
  phase: Succeeded
  volumeID: pvc-xxxx
  nodeName: kind-worker
  resticSnapshotID: b6f4xxxx
  startedAt: '2026-04-28T10:00:00Z'
  completedAt: '2026-04-28T10:03:00Z'
  size: '1.2Gi'
  files: 10234
  message: 'backup completed'
```

建议状态：

```text
Pending
Running
Succeeded
Failed
Deleting
```

---

### 10.5 VolumeRestore

表示一次恢复请求。

```yaml
apiVersion: storage.example.com/v1alpha1
kind: VolumeRestore
metadata:
  name: restore-data-20260428
spec:
  backupRef:
    name: data-backup-20260428-001
  targetPVC:
    namespace: default
    name: restored-data
  targetNodeName: kind-worker-2
  mode: NewPVC
status:
  phase: Succeeded
  sourceSnapshotID: b6f4xxxx
  targetVolumeID: pvc-yyyy
  targetNodeName: kind-worker-2
  startedAt: '2026-04-28T11:00:00Z'
  completedAt: '2026-04-28T11:10:00Z'
  message: 'restore completed'
```

MVP 只支持：

```text
mode: NewPVC
```

后续再考虑：

```text
mode: ExistingPVC
```

---

## 11. 核心流程

### 11.1 PVC 创建与 Pod 挂载流程

```text
用户创建 PVC
  ↓
PVC 使用 StorageClass local-async-csi
  ↓
StorageClass volumeBindingMode = WaitForFirstConsumer
  ↓
PVC 暂不立即绑定
  ↓
用户创建 Pod，引用该 PVC
  ↓
调度器选择合适 Node
  ↓
external-provisioner 调用 CSI Controller CreateVolume
  ↓
CreateVolume 根据 topology 选择/记录 Node
  ↓
创建 LocalAsyncVolume CR
  ↓
返回 accessible_topology
  ↓
PV 创建并绑定 PVC
  ↓
Pod 调度到对应 Node
  ↓
kubelet 调用 NodeStageVolume
  ↓
CSI Node Plugin 创建本地目录
  ↓
kubelet 调用 NodePublishVolume
  ↓
CSI Node Plugin bind mount 到 Pod
  ↓
业务容器启动，读写本地磁盘
```

关键纠正：

- 不是 CSI 提前把盘 mount 好再让 Pod 调度过去；
- 而是 Pod 调度和 PVC binding 协同完成后，kubelet 再调用 CSI Node 接口完成本地挂载；
- topology / node affinity 保证 Pod 和本地 volume 在同一个 Node 上。

---

### 11.2 rclone 异步同步流程

```text
LocalAsyncVolume Ready
  ↓
Operator 发现该 volume 关联 SyncPolicy
  ↓
根据 schedule 创建 rclone CronJob / Job
  ↓
Job 通过 nodeSelector 调度到 volume 所在 Node
  ↓
Job 访问本地 volume data 目录
  ↓
rclone copy/sync 到 OSS mirror 目录
  ↓
更新 LocalAsyncVolume.status.lastSyncTime
```

示例命令：

```bash
rclone copy \
  /var/lib/local-async-csi/volumes/pvc-xxxx/data \
  oss:my-bucket/local-async-csi/mirrors/pvc-xxxx/latest \
  --bwlimit 20M
```

如果使用 `sync`，建议加 `--backup-dir`：

```bash
rclone sync \
  /var/lib/local-async-csi/volumes/pvc-xxxx/data \
  oss:my-bucket/local-async-csi/mirrors/pvc-xxxx/latest \
  --backup-dir oss:my-bucket/local-async-csi/deleted/pvc-xxxx/$(date +%Y%m%d%H%M%S)
```

注意：

- `copy` 更安全；
- `sync` 会传播删除；
- rclone mirror 代表最新状态，不等于历史备份；
- 真正的历史版本依赖 restic snapshot。

---

### 11.3 restic 备份流程

```text
用户创建 VolumeBackup
  或 BackupPolicy 定时触发
  ↓
Operator 找到 PVC 对应的 LocalAsyncVolume
  ↓
确认 volume 所在 Node
  ↓
创建 restic backup Job
  ↓
Job 调度到该 Node
  ↓
Job 读取本地 data 目录
  ↓
执行 restic backup
  ↓
获取 restic snapshot ID
  ↓
更新 VolumeBackup.status
```

示例命令：

```bash
export RESTIC_REPOSITORY=s3:https://oss-endpoint/bucket/restic-repos/pvc-xxxx
export RESTIC_PASSWORD_FILE=/etc/restic/password

restic backup \
  /var/lib/local-async-csi/volumes/pvc-xxxx/data \
  --tag pvc=default/data \
  --tag volume=pvc-xxxx \
  --tag node=kind-worker
```

备份一致性说明：

- restic 是文件级备份；
- 如果应用正在写文件，备份可能不是应用一致的；
- 对静态文件、上传目录、缓存目录较合适；
- 对数据库目录不建议直接备份，需要 preBackup/postBackup hook 或备份数据库 dump。

---

### 11.4 restore 恢复流程

推荐恢复到新 PVC。以下以第一个消费者是 Restore Job 为例。使用 `WaitForFirstConsumer` 时，Restore Job 先进入调度，触发目标卷供给。业务 Pod 则需等数据恢复并标记为 `Ready` 后再挂载。

```text
用户创建 VolumeRestore
  ↓
Operator 读取 backupRef
  ↓
找到 resticSnapshotID
  ↓
选择目标 Node
  ↓
创建目标 PVC
  ↓
Operator 创建使用该 PVC 的 restic restore Job
  ↓
scheduler 根据 Job 的节点约束选出目标 Node
  ↓
CSI CreateVolume 创建新的 LocalAsyncVolume，初始状态为 Restoring
  ↓
PVC 绑定后，Job 在目标 Node 挂载并使用该卷
  ↓
restic restore 到新 volume data 目录
  ↓
写入 restore-complete 标记
  ↓
更新 LocalAsyncVolume.status.phase = Ready
  ↓
更新 VolumeRestore.status.phase = Succeeded
  ↓
业务 Pod 使用新 PVC 启动
```

restore Job 可以有两种访问目标目录的方式。

### 方案 A：Restore Job 挂载目标 PVC

优点：

- Kubernetes-native；
- 不直接暴露 hostPath；
- 权限模型较清晰。

缺点：

- Restore Job 本身也会触发 CSI mount；
- 需要有工作负载准入机制，确保 `Restoring` 期间只有 Operator 创建的 Restore Job 可以使用该 PVC。节点级的 `NodeStageVolume` 不能区分共享同一卷的各个 Pod。

### 方案 B：Restore Job 使用 hostPath

优点：

- 实现简单；
- 更适合 MVP；
- 不依赖目标 PVC 已经被普通 Pod 挂载。

缺点：

- 抽象性较差；
- 安全性较弱；
- 需要更严格的 nodeSelector 和路径控制。

MVP 也可以采用方案 B，但需要单独安排目标卷供给。只挂载 hostPath 的 Job 不会触发采用 `WaitForFirstConsumer` 的目标 PVC 绑定。

---

### 11.5 Node 故障恢复流程

```text
Node-A 故障
  ↓
原 LocalAsyncVolume 不可访问
  ↓
管理员或控制器创建 VolumeRestore
  ↓
选择 Node-B 作为 targetNodeName
  ↓
在 Node-B 供给新的 PVC/PV
  ↓
从选定的可用 restic snapshot 恢复数据到新卷
  ↓
业务 Deployment/Pod 改用新 PVC
  ↓
Pod 被调度到 Node-B
  ↓
业务恢复
```

注意：

- 不是旧 PVC 自动无缝漂移到 Node-B；
- 本地盘天然绑定 Node；
- 更清晰的方式是恢复为新 PVC/PV；
- 如果要自动化切换，需要额外设计 workload patch 或应用层切换逻辑。

---

## 12. 一致性与可靠性模型

### 12.1 RPO

同步和备份频率决定了能够尝试达到的 RPO。

例如：

```text
rclone 每 5 分钟 copy 一次
restic 每 1 小时 backup 一次
```

这里的 5 分钟和 1 小时是任务调度间隔。评估实际数据丢失窗口时，应确认故障前最后一次可用同步或快照覆盖的数据时间点，并考虑任务耗时、失败和漏跑。

### 12.2 RTO

评估 RTO 时，应计算从故障发生到业务重新可用的整段时间，包括：

- 故障检测和启动恢复的时间；
- 数据量大小；
- OSS 下载速度；
- restic restore 速度；
- Kubernetes 创建 PVC/PV/Pod 时间；
- 调度是否顺利；
- 工作负载切换和恢复验证的时间。

### 12.3 一致性等级

默认一致性：

```text
文件级、异步、近似一致
```

不默认保证：

```text
块级一致
应用一致
事务一致
零丢失
```

---

## 13. 并发与锁设计

每个 volume 应有独立锁：

```text
sync.lock
backup.lock
restore.lock
prune.lock
```

建议规则：

```text
rclone copy 可以和 Pod 写入并发，但结果是弱一致
restic backup 可以和 Pod 写入并发，但结果是弱一致
restore 不应该和业务 Pod 写入并发
restore 期间 volume 状态必须是 Restoring
prune 不应和 backup 并发
delete volume 前应停止 sync/backup/restore job
```

MVP 约束：

```text
sync/backup 是 best-effort 异步任务
restore 只允许恢复到新 PVC
restore 期间不允许业务 Pod 使用目标 volume
不承诺应用一致性
```

---

## 14. 安全设计

### 14.1 Secret 管理

rclone 配置、OSS AK/SK、restic password 应通过 Kubernetes Secret 注入 Job。

示例：

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: restic-oss-secret
type: Opaque
stringData:
  RESTIC_PASSWORD: 'change-me'
  AWS_ACCESS_KEY_ID: 'xxx'
  AWS_SECRET_ACCESS_KEY: 'yyy'
```

### 14.2 Pod 权限

CSI Node Plugin 通常需要 privileged 权限和 hostPath 访问 kubelet/plugin 目录。

rclone/restic Job 如果使用 hostPath，也需要谨慎授权：

- 限制只能访问指定 basePath；
- Job 必须调度到目标 Node；
- 避免暴露整个宿主机文件系统。

### 14.3 数据加密

restic 默认适合用于加密备份仓库。

rclone mirror 如果需要加密，可以考虑：

- 使用 rclone crypt remote；
- 或依赖 OSS 服务端加密；
- 或仅将 rclone 作为非敏感 mirror，真正备份依赖 restic。

---

## 15. 可观测性

建议暴露以下指标：

### CSI 指标

```text
csi_create_volume_total
csi_create_volume_errors_total
csi_node_publish_total
csi_node_publish_errors_total
csi_node_stage_total
csi_node_stage_errors_total
```

### Operator 指标

```text
local_async_volume_total
local_async_volume_phase
volume_backup_total
volume_backup_duration_seconds
volume_backup_errors_total
volume_restore_total
volume_restore_duration_seconds
volume_restore_errors_total
rclone_sync_duration_seconds
rclone_sync_errors_total
restic_prune_duration_seconds
```

### CRD Status

所有关键资源都应有：

```text
status.phase
status.conditions
status.lastTransitionTime
status.message
status.reason
```

---

## 16. MVP 实现路径

### 阶段 1：纯本地 CSI

目标：Pod 可以通过 PVC 使用本地目录。

实现内容：

- CSI Identity Server；
- CSI Controller Server；
- CSI Node Server；
- `CreateVolume`；
- `DeleteVolume`；
- `NodeGetInfo`；
- `NodeStageVolume`；
- `NodePublishVolume`；
- `NodeUnpublishVolume`；
- StorageClass；
- external-provisioner；
- node-driver-registrar。

验收：

```bash
kubectl apply -f storageclass.yaml
kubectl apply -f pvc.yaml
kubectl apply -f pod.yaml
kubectl exec pod -- sh -c 'echo hello > /data/a.txt'
kubectl delete pod
kubectl apply -f pod.yaml
kubectl exec pod -- cat /data/a.txt
```

---

### 阶段 2：加入 topology 与 WaitForFirstConsumer

目标：volume 与 Node 绑定，Pod 能被调度回正确 Node。

实现内容：

- `NodeGetInfo` 返回 topology；
- `CreateVolume` 返回 accessible topology；
- StorageClass 使用 `WaitForFirstConsumer`；
- 生成 PV node affinity；
- 创建 `LocalAsyncVolume` CRD 记录 nodeName。

验收：

```bash
kubectl get pv -o yaml
kubectl get localasyncvolume -A
```

检查：

- PV 是否包含 node affinity/topology；
- Pod 是否调度到 volume 所在 Node；
- 换 Node 后是否无法错误挂载。

---

### 阶段 3：实现 LocalAsyncVolume CRD 与基础 Operator

目标：将 volume 元数据从 CSI 内部状态转移到 Kubernetes CRD。

实现内容：

- `LocalAsyncVolume` CRD；
- Operator watch LocalAsyncVolume；
- 状态更新；
- phase 管理；
- 本地目录状态同步。

验收：

```bash
kubectl get localasyncvolume
kubectl describe localasyncvolume <name>
```

---

### 阶段 4：加入 rclone SyncPolicy

目标：本地 volume 自动异步同步到 OSS。

实现内容：

- `SyncPolicy` CRD；
- rclone Secret；
- Operator 创建 rclone Job/CronJob；
- Job 调度到 volume 所在 Node；
- 支持 `copy` 模式；
- 可选支持 `sync + backup-dir` 模式；
- 更新 lastSyncTime 和 status。

验收：

```bash
kubectl apply -f syncpolicy.yaml
kubectl get jobs
kubectl logs job/<rclone-job>
rclone ls oss:bucket/local-async-csi/mirrors/<volume-id>/latest
```

---

### 阶段 5：加入 restic VolumeBackup

目标：可以手动触发 restic 备份并生成 snapshot ID。

实现内容：

- `BackupPolicy` CRD；
- `VolumeBackup` CRD；
- restic Secret；
- Operator 创建 restic backup Job；
- 解析 snapshot ID；
- 更新 VolumeBackup status。

验收：

```bash
kubectl apply -f volumebackup.yaml
kubectl get volumebackup
kubectl describe volumebackup <name>
restic snapshots
```

---

### 阶段 6：加入定时 BackupPolicy

目标：支持定时 restic backup 和 retention。

实现内容：

- BackupPolicy schedule；
- CronJob 生成 VolumeBackup 或直接 Job；
- restic forget；
- restic prune；
- restic check；
- 防止 backup/prune 并发。

验收：

```bash
kubectl get volumebackup
kubectl get jobs
kubectl logs job/<restic-backup-job>
```

---

### 阶段 7：实现 VolumeRestore 到新 PVC

目标：从 restic snapshot 恢复到新的 PVC。

实现内容：

- `VolumeRestore` CRD；
- Operator 创建目标 PVC；
- 按第 11.4 节所选方案协调供给与调度，在目标节点准备本地卷；
- 新 LocalAsyncVolume phase = Restoring；
- restore Job 独占目标卷并执行 restic restore；
- 完成后 phase = Ready；
- 业务 Pod 使用新 PVC。

验收：

```bash
kubectl apply -f volumerestore.yaml
kubectl get volumerestore
kubectl get pvc
kubectl apply -f restored-pod.yaml
kubectl exec restored-pod -- ls /data
```

---

### 阶段 8：故障恢复演练

目标：验证 Node 故障后可恢复。

演练流程：

```text
1. 创建 PVC 和 Pod
2. 写入测试数据
3. 等待 restic backup 成功
4. 模拟 Node-A 故障
5. 创建 VolumeRestore，targetNodeName = Node-B
6. 从 snapshot 恢复到新 PVC
7. 启动新 Pod 使用新 PVC
8. 验证数据存在
```

验收重点：

- 恢复数据完整；
- Pod 调度到 Node-B；
- 原 Node-A 不可用时仍可恢复；
- 明确最近一次 backup 后写入的数据可能丢失。

---

## 17. 后续增强方向

### 17.1 支持 Kubernetes VolumeSnapshot API

后续可以将：

```text
Kubernetes VolumeSnapshot
```

映射为：

```text
restic snapshot
```

但必须文档说明：

```text
这是文件级 restic snapshot，不是底层存储瞬时快照。
```

### 17.2 支持应用一致性 Hook

为 VolumeBackup 增加：

```yaml
spec:
  hooks:
    preBackup:
      exec:
        command: ['sh', '-c', '...']
    postBackup:
      exec:
        command: ['sh', '-c', '...']
```

用于数据库 flush、lock、dump、unlock。

### 17.3 支持原地恢复

谨慎支持：

```text
mode: ExistingPVC
```

前提：

- PVC 没有被 Pod 使用；
- 用户确认覆盖；
- restore 前自动备份当前数据；
- 失败可回滚。

### 17.4 支持配额与容量检查

可以增加：

- Node 本地磁盘容量感知；
- 每个 volume 限额；
- 创建前检查可用空间；
- 定期上报使用量。

### 17.5 支持自动故障恢复控制器

未来可做：

```text
检测 Node NotReady
  ↓
找到受影响 LocalAsyncVolume
  ↓
自动创建 VolumeRestore
  ↓
恢复到其他 Node
  ↓
Patch workload 使用新 PVC
```

这部分复杂度较高，建议后期再做。

---

## 18. 适用场景与不适用场景

### 18.1 适用场景

```text
上传文件目录
模型缓存
构建缓存
图片/附件目录
边缘节点数据目录
开发测试环境
中小型应用本地数据目录
对性能敏感但可接受分钟级 RPO 的业务
```

### 18.2 不适用场景

```text
强一致数据库主存储
要求 RPO = 0 的核心交易系统
要求多副本同步写的系统
要求 RWX 的共享文件系统
要求跨 Node 同时读写
要求秒级自动故障切换
```

---

## 19. 核心风险清单

| 风险 | 说明 | 缓解方式 |
| --- | --- | --- |
| Node 故障导致最近数据丢失 | 最近一次同步/备份后的数据可能丢失 | 缩短 sync/backup 周期，明确 RPO |
| rclone sync 传播误删 | 本地删除会同步删除远端 mirror | 默认 copy，sync 使用 backup-dir |
| restic 备份非应用一致 | 应用写入中可能产生不一致快照 | 支持 hooks，数据库使用 dump |
| Pod 调度错误 | Pod 被调度到没有数据的 Node | WaitForFirstConsumer + topology + node affinity |
| restore 阻塞 Pod 创建 | 在 NodeStageVolume 中 restore 会阻塞 kubelet | 使用 VolumeRestore 预恢复流程 |
| prune 与 backup 冲突 | restic repo 锁冲突 | per-volume lock，禁止并发 |
| hostPath 权限过大 | restore/sync job 可能访问宿主机路径 | 限制 basePath，最小权限 |
| 原地恢复覆盖数据 | ExistingPVC restore 风险高 | MVP 只支持 NewPVC |

---

## 20. 总结

本项目的关键价值是：

```text
用 CSI 将本地目录包装为 Kubernetes 标准 PVC，
让业务以标准 Kubernetes 存储方式使用本地高性能磁盘；
再通过 Operator 结合 rclone 与 restic，
提供异步远端镜像、历史快照和故障恢复能力。
```

最终形成的系统边界是：

```text
CSI：
  负责本地 volume 的创建、标识、topology、挂载和生命周期基础管理。

Operator：
  负责 rclone sync、restic backup、restore、retention、prune、check 和状态编排。

OSS：
  负责保存远端最新镜像和 restic 历史备份仓库。
```

该方案的核心 trade-off：

```text
获得本地盘性能
+
获得一定程度的数据可恢复能力
-
不保证强一致
-
不保证零数据丢失
-
故障恢复需要显式 restore 流程
```

因此，它应该被定位为：

```text
面向高性能本地读写场景的异步容灾型 CSI Driver，
而不是强一致分布式存储系统。
```
