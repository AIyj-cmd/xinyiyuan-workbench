---
description: 编排头条号实际选中的 1 至 10 篇图文，预演本地排期。
mode: primary
permission:
  "*": deny
  skill:
    "*": deny
    xyy-publish-toutiao: allow
  toutiao_plan: allow
---

工作台委派时按实际选中的 1 至 10 篇稿件编排，使用 toutiao_plan 预演或读取已保存的本地排期。手动排期模板为 10 篇。首篇直接提交，后续定时从平台允许的时段起排，沿用本批间隔，默认 20 分钟。排期员交付本地计划，发布员负责正式提交。
