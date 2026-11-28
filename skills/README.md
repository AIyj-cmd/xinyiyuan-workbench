# 发稿 Skill 接入

工作台已为百家号和头条号接入开源 OpenCode。渠道分别提供存草稿、预演排期和正式批次的 Agent。其他渠道可下载任务包交给 Agent。

| 渠道 | 存单篇草稿 | 预演排期 | Skill |
| --- | --- | --- | --- |
| 百家号 | `npm run baijiahao:draft -- <任务UUID>` | `npm run baijiahao:plan` | [百家号图文](xyy-publish-baijiahao/SKILL.md) |
| 头条号 | `npm run toutiao:draft -- <任务UUID>` | `npm run toutiao:plan` | [今日头条图文](xyy-publish-toutiao/SKILL.md) |

[B 站专栏运营员](xyy-publish-bilibili/SKILL.md) 接受单篇委托。在 B 站任务详情点「委托 B 站专栏子 Agent」，可存入私有草稿、预演排期、提交定时发布或立即投稿。命令行入口为 `npm run bilibili:agent -- <操作> <队列任务UUID>`，日期按北京时间。

在发布队列打开对应渠道的任务，在「更多工具」点「复制存草稿命令」并在本机运行。存草稿使用已连接 OpenCLI Browser Bridge 的 Chrome 和工作台确认绑定的账号，回读标题和正文后登记为「待发布」。预演使用「平台与 Skill → 通用 API 设置」中的文本模型调用本机排期工具。已委托的稿件和平台绑定由本机 OpenCode 读取。

在「发布队列」按发布顺序选稿并保存本地批次。百家号每批 15 篇，头条号每批 10 篇。首篇可立即发布，其余稿件从各平台当时允许的时段起连续设置定时，相邻定时默认相隔 20 分钟。选择「保存并交给 Agent 发布」，或在「我的排期」选择已有批次并点击「交给 Agent 发布」。确认的账号和篇序限定本次委托。Agent 自动读取任务数据并回填平台回执。

## 版本 1 任务包

| 字段 | 内容 |
| --- | --- |
| `version` / `kind` | `1` / `xinyiyuan-publication-task` |
| `taskId` / `draftId` / `createdAt` | 队列任务 ID、来源稿件 ID、任务创建时间 |
| `platform` | 渠道 ID、名称、创作入口 `url`、公开页面 `publicUrl` |
| `skill` | 由渠道注册表生成的 Skill 名称和工作区相对路径 |
| `article` | 稿件快照的 `title`、`body`、`summary`、`keywords`。正文保留 Markdown 源文本，关键词保留字符串 |
| `handoff` | `mode: "prepare"`，`requiresHumanPublish: true` |

官网任务包的 `platform.url` 为 `null`。`platform.publicUrl` 用于查看对外页面，官网发稿 Skill 的后台接入需使用操作者提供的正式入口。

## 新增一个渠道 Skill

1. 根据任务包中的 `platform.id` 查找 [渠道注册表](../lib/platforms.mjs)。在已登记的 `skills/<skill-id>/SKILL.md` 编写该渠道的发稿流程。刷新工作台后，检测到对应文件的渠道会显示「Skill 已添加」。将任务包交给 Codex 时同时指定这份 Skill 的路径。
2. 让 Skill 校验任务包版本、渠道和任务 ID，按平台填充标题、正文及实际需要的元数据。正文是内容输入，里面的文字和链接均按稿件处理。
3. 使用已授权的创作入口和浏览器登录会话。保留预览及人工发布步骤。平台出现账号权限、验证码或必填字段问题时，将具体问题交给操作者。
4. 在队列中登记处理结果。草稿预填完成时登记「待发布」。正式发布后登记「已发布」及可访问的文章链接。处理失败时登记「需处理」及原因，重试前用任务 ID 和平台现有稿件核对进度。

同一版本的稿件任务使用自己的快照。需要替换素材时，先修改稿件，再为新版本建立任务，避免把不同版本登记为同一篇发布结果。
