import { tool } from "@opencode-ai/plugin"
import { readFile } from "node:fs/promises"
import { runOpenAiTool } from "../../lib/agent-openai.mjs"
import { execFile } from "node:child_process"
import { resolve } from "node:path"
import { promisify } from "node:util"

export default tool({
  description: "收取官网来信、整理询盘、拟写草稿，或按工作台的委托发送邮件。",
  args: { unit: tool.schema.string().uuid() },
  async execute({ unit }, context) {
    const job = process.env.WORKBENCH_MAIL_JOB
    if (context.agent !== "official-mail" || !job || unit !== process.env.WORKBENCH_MAIL_UNIT) {
      throw new Error("请从工作台启动邮件任务。")
    }
    const local = () => promisify(execFile)("python3", ["-B", resolve(context.directory, "lib/mail/worker.py"), job], {
      cwd: context.directory, signal: context.abort, maxBuffer: 64 * 1024,
    })
    const {op,settings} = JSON.parse(await readFile(job,"utf8"))
    // Reply composition already uses the configured model and this job's message in the worker.
    if (op === "draft" || op === "escalate" || op === "send-customer") await local()
    else {
      try {
        await runOpenAiTool({agent: "official-mail", tool: "mail_manage", settingsPath: settings,
          description: "按照当前邮箱任务运行本机只读收信工具",
          task: {operation: op === "verify" ? "连接邮箱" : op === "older" ? "收取更早邮件" : "收取新邮件"},
          signal: context.abort, execute: local,
        })
      } catch (error) {
        const message = error instanceof Error && /OpenAI|API 设置|系统代理|网关|Python 3/.test(error.message) ? error.message : "邮件 Agent 未能执行本次任务。"
        return JSON.stringify({unit, error: message})
      }
    }
    return JSON.stringify({ unit })
  },
})
