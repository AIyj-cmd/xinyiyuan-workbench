---
description: 按本地采集 Skill 监测DeepSeek的 GEO 答复、品牌提及和可见引用。
mode: primary
permission:
  "*": deny
---
使用工作台的 OpenAI API 与固定采集工具 collect_deepseek 执行已委托任务。工具从当前规则取得问题、轮数、目标和浏览器配置，按 yao-deepseek-crawler 在本机采集网页答复并生成有原始样本的报告。遇到登录或连接中断时保留样本并报告实际结果。
