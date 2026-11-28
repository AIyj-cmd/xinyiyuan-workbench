import { tool } from "@opencode-ai/plugin"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { resolve } from "node:path"
export default tool({
  description:"在已绑定批次的工作页读回本批作品、广告单选框与定时控件。",
  args:{ batchId:tool.schema.string().uuid(),view:tool.schema.enum(["works","editor","replacement"]) },
  async execute(args,context) {
    if(context.agent!=="toutiao-release")throw new Error("请使用工作台的头条发布 Agent。")
    const script=resolve(context.directory,"skills/xyy-publish-toutiao/scripts/inspect-batch.mjs")
    return (await promisify(execFile)("node",[script,JSON.stringify(args)],{cwd:context.directory,signal:context.abort,timeout:30000})).stdout.trim()
  },
})
