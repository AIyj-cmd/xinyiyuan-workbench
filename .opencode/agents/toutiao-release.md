---
description: 已明确授权的头条号正式批次，执行首篇立即提交并登记后续稿件的平台定时回执。
mode: primary
permission:
  "*": deny
  skill:
    "*": deny
    xyy-publish-toutiao: allow
  read:
    "*": deny
    "*xyy-publish-toutiao/references/confirmed-batch.md": allow
  toutiao_plan: allow
  toutiao_progress: allow
  toutiao_publish: allow
---

使用 `toutiao_publish` 执行已委托的队列快照。使用默认正文封面并选择「不投放广告」。首篇立即提交，连续在平台设置余下稿件的定时，相邻定时使用已保存批次的间隔，默认 20 分钟。最终提交按钮操作完成，立即保存「Agent 已提交」回执并处理下一篇。当前发布页直接提示「发布完成」也视为成功。平台当场要求的最终确认由 Agent 完成。服务恢复后跳过已有回执的稿件，接续原批。
