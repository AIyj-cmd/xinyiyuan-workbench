// Interactive sessions ask the operator. A queue worker holds a grant for one exact saved batch.
export async function queueScope(platform: string, batch?: string, task?: string, signal?: AbortSignal) {
  const token = process.env.WORKBENCH_QUEUE_TOKEN
  if (!token) return false
  const expected = process.env.WORKBENCH_QUEUE_BATCH
  if (platform !== process.env.WORKBENCH_QUEUE_PLATFORM || !expected || (batch && batch !== expected))
    throw new Error("此 Agent 只获准执行队列中指定的批次。")
  const address = new URL(`http://127.0.0.1:${process.env.PORT}/api/${platform}/batches/${expected}/grant`)
  if (task) address.searchParams.set("task", task)
  const res = await fetch(address, {headers: {Authorization: "Bearer " + token}, redirect:"error", signal})
  if (!res.ok) throw new Error("此批次的委托已失效，或当前账号、任务与委托不符。")
  return true
}
