---
title: 判断与方案
description: 澄清问题、比较方案、推演影响和评估重建的提示词。
lang: zh-CN
publishedAt: '2026-11-24'
updatedAt: '2026-12-18'
sources:
  - label: Khazix · X 原帖
    url: https://x.com/Khazix0918/status/2122268349707219333
  - label: Voxyz · X 原帖
    url: https://x.com/Voxyz_ai/status/2122011755240984607
---

选一条复制到当前对话。

## 从第一性原理修复

```text
从第一性原理出发，找到最本质原因，修复一下。
```

[Khazix · X 原帖](https://x.com/Khazix0918/status/2122268349707219333)

## 改写版：复现问题并验证修复

```text
从第一性原理出发，先复现问题，找出根因并修复。用相同步骤或回归测试验证修复，说明修复前后的结果。
```

## 对齐偏好并比较方案

```text
先问一些不清晰的问题，对齐我的喜好，然后再出3版方案。
```

[Khazix · X 原帖](https://x.com/Khazix0918/status/2122268349707219333)

## 改写版：按需澄清偏好并比较方案

```text
只有当不明确的偏好会实质影响方案时，才先问我。否则说明必要的假设，直接给出 3 版方案并比较各自的取舍。
```

## 重新定义问题

```text
不要默认我提出的问题定义就是正确的。你先分析我真正想解决的底层需求，判断我有没有把症状误认为原因、把手段误认为目标。如果存在更值得解决的问题，直接指出来
```

[Khazix · X 原帖](https://x.com/Khazix0918/status/2122268349707219333)

## 推演二阶和三阶影响

```text
不要只考虑这个改动产生的直接效果。继续推演它的二阶、三阶影响，尤其关注对其他模块、用户行为、系统复杂度和长期维护成本的潜在影响。
```

[Khazix · X 原帖](https://x.com/Khazix0918/status/2122268349707219333)

## 借鉴其他领域的方案

```text
其他领域里有没有类似的方案，用跨领域的方式全面思考，找到最优解。
```

[Khazix · X 原帖](https://x.com/Khazix0918/status/2122268349707219333)

## 从最强反对者的角度审查

```text
先假设你当前认为最合理的方案是错误的。站在最强反对者的角度，寻找能够推翻它的证据、反例和边界情况。然后重新评估方案，看看有没有更好的解法。
```

[Khazix · X 原帖](https://x.com/Khazix0918/status/2122268349707219333)

## 开源侦察兵

```text
不要从零开始编写不熟悉的功能。在 GitHub 上搜索开源项目，比较它们的方法，然后再开始。
```

<details class="prompt-language" lang="en">
<summary>English</summary>

```text
Don't write an unfamiliar feature from scratch. Search GitHub for open-source projects, compare their approaches, then start.
```

</details>

[Voxyz · X 原帖](https://x.com/Voxyz_ai/status/2122011755240984607)

## 重建者

```text
如果你今天从头开始，怀着同样的目标，你仍然需要保留什么？
```

<details class="prompt-language" lang="en">
<summary>English</summary>

```text
If you were starting over today with the same goal, what would you still need to keep?
```

</details>

[Voxyz · X 原帖](https://x.com/Voxyz_ai/status/2122011755240984607)
