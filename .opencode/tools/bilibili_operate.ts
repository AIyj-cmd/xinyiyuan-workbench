import { tool } from "@opencode-ai/plugin"
import { execFile } from "node:child_process"
import { resolve } from "node:path"
import { promisify } from "node:util"

export default tool({
  description: "对指定 B 站队列任务保存草稿、预演排期、平台定时或立即提交，返回实际回执。",
  args: {
    taskId: tool.schema.string().uuid(),
    mode: tool.schema.enum(["draft", "plan", "schedule", "publish"]),
    scheduledAt: tool.schema.string().optional().describe("北京时间 YYYY-MM-DDTHH:mm"),
    profile: tool.schema.string().regex(/^[\w-]{1,64}$/).optional(),
    expectedAccount: tool.schema.string().min(1).max(160).optional().describe("接单时冻结的工作台绑定 UID 或完整昵称"),
  },
  async execute(params, context) {
    if (context.agent !== "bilibili-operator") throw new Error("此工具仅供 B 站专栏运营员使用。")
    const script = resolve(context.directory, "skills/xyy-publish-bilibili/scripts/operate.mjs")
    // Node provides the same SQLite driver and workbench store as the running service.
    const { stdout } = await promisify(execFile)("node", [script, JSON.stringify(params)], {
      cwd: context.directory, signal: context.abort, timeout: 15 * 60000, maxBuffer: 65536,
    })
    return stdout.trim()
  },
})
