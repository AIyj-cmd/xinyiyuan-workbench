import { queueScope } from "./queue-scope"
import { tool } from "@opencode-ai/plugin"
import { batchSizes } from "../../lib/platforms.mjs"
import { runOpenAiTool } from "../../lib/agent-openai.mjs"
import { assertPublishingChildEnabled } from "../../lib/publishing-child-gate.mjs"

export function planTool(platform: "baijiahao" | "toutiao") {
  const name = platform === "baijiahao" ? "百家号" : "头条号"
  const size = batchSizes[platform]
  return tool({
    description: `预演${name} ${size} 篇排期、读取已保存批次，或用 ${size} 个有序稿件 ID 创建本地任务。仅访问本机工作台。`,
    args: {
      batchId: tool.schema.string().uuid().optional().describe("已有排期的批次 UUID"),
      firstAt: tool.schema.string().optional().describe("可选，北京时间 YYYY-MM-DDTHH:mm；留空查看相对间隔"),
      draftIds: tool.schema.array(tool.schema.string().uuid()).length(size).optional().describe(`仅在要求创建本地批次时，按发布顺序给出 ${size} 个不同的稿件库 ID`),
    },
    async execute({ batchId, firstAt, draftIds }, context) {
      if (!process.env.WORKBENCH_QUEUE_TOKEN) assertPublishingChildEnabled(platform + "-plan")
      if (process.env.WORKBENCH_QUEUE_TOKEN) {
        if (!batchId || draftIds || firstAt !== undefined) throw new Error("请读取已委托的原排期。")
        await queueScope(platform, batchId, undefined, context.abort)
      }
      if (batchId && draftIds) throw new Error("读取已有批次和创建新批次只能选一项。")
      const port = Number(process.env.PORT || 4173)
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("工作台端口无效。")
      const endpoint = draftIds ? "batches" : batchId ? "batches/" + batchId : "preview"
      const url = new URL("http://127.0.0.1:" + port + `/api/${platform}/` + endpoint)
      if (!draftIds && firstAt !== undefined) url.searchParams.set("firstAt", firstAt)
      const readPlan = async () => {
        const response = await fetch(url, {
          method: draftIds ? "POST" : "GET", redirect: "error", signal: context.abort,
          ...(draftIds ? {headers: {"Content-Type": "application/json"}, body: JSON.stringify({ draftIds, firstAt })} : {}),
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data.error || "本机工作台无法读取排期。")
        return JSON.stringify(draftIds ? data.batch : data)
      }
      const role = platform + "-plan"
      return runOpenAiTool({
        agent: role, tool: platform + "_plan", description: "读取、预演或创建工作台本地排期",
        task: {platform: name, operation: draftIds ? "创建本地排期" : batchId ? "查看已有排期" : "预演排期", ...(batchId ? {batchId} : {count: draftIds?.length ?? size})},
        signal: context.abort, execute: readPlan,
      })
    },
  })
}
