import { execFile } from "node:child_process"
import path from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)

type JobResult = Record<string, unknown>

/**
 * 跑一次后台脚本并取它最后一行 JSON。
 * 读报解析只在 Python 里实现一份，网页按钮与定时器共用同一套逻辑。
 */
export async function runJob(moduleName: "reading" | "monitor", args: string[]): Promise<JobResult> {
  const python = process.env.JOBS_PYTHON || "python3"
  const cwd = process.env.JOBS_DIR || path.join(process.cwd(), "..", "jobs")
  try {
    const { stdout } = await run(python, ["-m", `app.${moduleName}`, ...args], {
      cwd,
      timeout: 120_000,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
      maxBuffer: 4 * 1024 * 1024,
    })
    const line = stdout.trim().split("\n").filter(Boolean).pop() ?? "{}"
    return JSON.parse(line) as JobResult
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, note: `脚本失败：${detail}` }
  }
}
