import { queueScope } from "./queue-scope"
import { tool } from "@opencode-ai/plugin"
import { batchSizes } from "../../lib/platforms.mjs"
import { execFile } from "node:child_process"
import { resolve } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)
export function progressTool(platform: "baijiahao" | "toutiao") {
  const name = platform === "baijiahao" ? "百家号" : "头条号"
  const size = batchSizes[platform]
  return tool({
    description: "正式运行专用。核验账号、按已保存批次的实际篇数登记提交意图和回执。",
    args: {
      batchId: tool.schema.string().uuid(),
      action: tool.schema.enum(["authorize","status","reserve","read-receipt","confirm","open-draft","prepare-editor","schedule-slot","set-schedule","tabs","inspect","choose","fill-time","submit","confirm-dialog"]),
      profile: tool.schema.string().regex(/^[\w-]{1,64}$/).optional(),
      position: tool.schema.number().int().min(1).max(size).optional(),
      observedTitle: tool.schema.string().optional(),
      receiptState: tool.schema.enum(["submitted","published","scheduled"]).optional(),
      platformAt: tool.schema.string().optional().describe("从平台读到的北京时间 YYYY-MM-DDTHH:mm"),
      tab: tool.schema.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional().describe("当前批次官方标签页标识"),
      ref: tool.schema.string().regex(/^\d+$/).optional().describe("inspect 返回的定时控件编号"),
      value: tool.schema.string().max(32).optional().describe("当前篇计划的日期、时间或两者"),
      ticket: tool.schema.string().uuid().optional().describe("本篇 reserve 或 submit 刚返回的一次性凭据"),
    },
    async execute(args, context) {
      if (context.agent !== platform + "-release") throw new Error("请在单独的正式发布 Agent 中操作。")
      const delegated = await queueScope(platform, args.batchId, undefined, context.abort)
      if (args.action === "authorize" && !delegated) {
        await context.ask({permission:platform + "_batch_submit",patterns:[args.batchId],always:[],metadata:{
          batchId: args.batchId, action:`向${name}提交本批首篇并为后续稿件设置定时发布`,
        }})
      }
      const script = resolve(context.directory, `skills/xyy-publish-${platform}/scripts/release-progress.mjs`)
      try {
        const {stdout} = await run("node", [script, JSON.stringify({...args,record:args.action==="read-receipt",session:context.sessionID})], {
          cwd:context.directory, signal:context.abort, timeout:120000,
        })
        return stdout.trim()
      } catch (error) {
        throw new Error((error as {stderr?:string}).stderr?.trim() || "本篇的发布结果尚未返回。")
      }
    },
  })
}
