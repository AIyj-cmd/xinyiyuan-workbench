import { queueScope } from "./queue-scope"
import { assertPublishingChildEnabled } from "../../lib/publishing-child-gate.mjs"
import { runOpenAiTool } from "../../lib/agent-openai.mjs"
import { tool } from "@opencode-ai/plugin"
import { execFile } from "node:child_process"
import { resolve } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)

export function draftTool(platform: "baijiahao" | "toutiao") {
  const name = platform === "baijiahao" ? "百家号" : "头条号"
  return tool({
    description: `将一个工作台${name}任务存入已绑定账号的草稿箱，回读标题和正文。`,
    args: {
      taskId: tool.schema.string().uuid().describe("工作台队列任务 UUID"),
      profile: tool.schema.string().regex(/^[\w-]{1,64}$/).optional().describe("可选的 OpenCLI Chrome 配置标识"),
    },
    async execute({ taskId, profile }, context) {
      assertPublishingChildEnabled(platform + "-draft")
      await queueScope(platform, undefined, taskId, context.abort)
      const runner = resolve(context.directory, `skills/xyy-publish-${platform}/scripts/save-draft.mjs`)
      try {
        const { stdout } = await runOpenAiTool({
          agent: platform + "-draft", tool: platform + "_draft", description: "将委托的单篇稿件保存至平台草稿箱",
          task: {platform: name, operation: "仅保存当前草稿"}, signal: context.abort,
          execute: () => run("node", [runner, taskId, ...(profile ? [profile] : [])], {
            cwd: context.directory, timeout: 300000, signal: context.abort, maxBuffer: 32768,
          }),
        })
        return stdout.trim()
      } catch (error) {
        const detail = error as { stderr?: string }
        return JSON.stringify({ status: "needs_attention", message: detail.stderr?.trim().slice(0, 700) || (error instanceof Error ? error.message.slice(0, 300) : "执行中断，草稿状态待核对。") })
      }
    },
  })
}
