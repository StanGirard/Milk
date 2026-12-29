import { Worker } from "node:worker_threads";
import { JobSizeSchema, reportByteLimit, ScriptFaultSchema, type ApiCall, type ScriptFault } from "../../../../packages/core/src/index.js";
import { localDay } from "../../../../packages/core/src/api-snapshot.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { isJson, jsonObject } from "../../../../packages/core/src/records.js";
import { scriptIssue } from "../../../../packages/core/src/script.js";
import { checkPayload } from "../connections/contracts.js";
import { problem, ServiceError } from "../services/common.js";

type Json = ApiCall["input"][string];
type Response = { json: string } | { error: "JOB_SIZE" | "JOB_SCRIPT" | "JOB_TIMEOUT"; fault?: unknown; bytes?: number };
export class ReportSizeError extends ServiceError {
  readonly size;
  constructor(bytes: number) {
    super(502, "JOB_SIZE");
    this.size = JobSizeSchema.parse({ bytes, limit: reportByteLimit });
  }
}
export class ScriptError extends ServiceError {
  constructor(readonly fault: ScriptFault) { super(502, "JOB_SCRIPT"); }
}
let active = 0;

// One worker per invocation. A wedged interpreter cannot block the server's
// event loop, outlive the hard deadline, or contaminate the next invocation.
async function isolated(code: string, input: string) {
  if (active >= 4) problem(429, "JOB_BUSY");
  const file = import.meta.url.endsWith(".ts") ? "./script-worker.ts" : "./script-worker.mjs";
  const worker = new Worker(new URL(file, import.meta.url), {
    workerData: { code, input }, env: {}, execArgv: [], stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
  });
  active++;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<Response>(resolve => {
      timer = setTimeout(() => resolve({ error: "JOB_TIMEOUT" }), 3000);
      worker.once("message", resolve);
      worker.once("error", () => resolve({ error: "JOB_SCRIPT" }));
      worker.once("exit", () => resolve({ error: "JOB_SCRIPT" }));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate().finally(() => { active--; });
  }
}

export async function runScript(code: string, date: Date, timezone = "UTC", data: Json = null, rows: Json[] = []) {
  if (scriptIssue(code)) problem(400, "JOB_SCRIPT");
  const input = { data, rows, now: date.toISOString(), today: localDay(date, timezone), timezone };
  if (!isJson(input, 1024 * 1024)) problem(413, "JOB_SOURCE_SIZE");
  const result = await isolated(code, JSON.stringify(input));
  if ("error" in result) {
    if (result.error === "JOB_SIZE" && result.bytes !== undefined) throw new ReportSizeError(result.bytes);
    const fault = ScriptFaultSchema.safeParse(result.fault);
    if (result.error === "JOB_SCRIPT" && fault.success) throw new ScriptError(fault.data);
    problem(502, result.error);
  }
  try {
    const output = jsonObject.parse(JSON.parse(result.json));
    checkPayload(output);
    if (hasArchiveCredential("report.json", result.json)) problem(502, "JOB_RETURN");
    return output;
  } catch { problem(502, "JOB_RETURN"); }
}
