import { runOpenAiTool } from "../../lib/agent-openai.mjs"
import { tool } from "@opencode-ai/plugin"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { resolve } from "node:path"
import { queueScope } from "./queue-scope"

export const publishTool = (platform: "baijiahao" | "toutiao", name: string) => tool({
  description: `执行工作台已委托的${name}批次，首篇立即提交，其余连续设置平台定时，保存当前发布页返回的成功回执。`,
  args: { batchId: tool.schema.string().uuid() },
  async execute({ batchId }, context) {
    if (context.agent !== platform + "-release" || !await queueScope(platform, batchId, undefined, context.abort))
      throw new Error("请通过工作台发布队列委托指定批次。")
    try {
      const script = resolve(context.directory, `skills/xyy-publish-${platform}/scripts/publish-batch.mjs`)
      const execute = () => promisify(execFile)("node", [script, JSON.stringify({batchId,session:context.sessionID})], {
        cwd:context.directory, signal:context.abort, timeout:45 * 60000,
      })
      // Codex has already selected this tool for this exact queue grant.
      const { stdout } = process.env.WORKBENCH_CODEX_SELECTED_BATCH === batchId ? await execute() : await runOpenAiTool({
        agent: platform + "-release", tool: platform + "_publish", description: "在已绑定平台执行委托的发布批次",
        task: {platform: name, count: Number(process.env.WORKBENCH_QUEUE_SIZE), operation: "首篇直接提交，其余按已保存排期连续设置平台定时"},
        signal: context.abort,
        execute,
      })
      return stdout.trim()
    } catch (error) {
      const lines = (error as {stderr?:string}).stderr?.split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("(node:") && !line.startsWith("(Use ")) || []
      const position = lines.findIndex(line => /^第 \d+ 篇/.test(line))
      return JSON.stringify({error:lines.slice(Math.max(0,position)).join(" ").slice(0,700) || (error instanceof Error && /OpenAI|API 设置|系统代理|网关|Python 3/.test(error.message) ? error.message.slice(0, 300) : "工作台 Agent 已中断，请查看本批回执。")})
    }
  },
})
