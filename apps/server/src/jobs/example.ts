import { identifier, type Input, type Output } from "../../../../packages/core/src/index.js";
import { hasArchiveCredential } from "../../../../packages/core/src/credential.js";
import { checkPayload } from "../connections/contracts.js";
import { ServiceError } from "../services/common.js";
import { ReportSizeError, runScript, ScriptError } from "./script.js";

// Synthetic input only. This function has no database, provider or vault
// capability. A sample is never a successful check of a deployed revision.
export async function scriptExample(input: Input<"scriptExample">, diagnostics = false): Promise<Output<"scriptExample">> {
  const { timezone, code, data = null, rows = [] } = input;
  try {
    new Intl.DateTimeFormat("fr-FR", { timeZone: timezone });
    checkPayload([data, rows]);
    if (hasArchiveCredential("job.js", code) || hasArchiveCredential("example.json", JSON.stringify([data, rows]))) {
      return { ok: false, error: "JOB_INPUT" };
    }
  } catch { return { ok: false, error: "JOB_INPUT" }; }
  try {
    const values = await runScript(code, new Date(), timezone, data, rows);
    const entries = Object.entries(values);
    if (!entries.length || entries.length > 24 ||
        entries.some(([name, value]) => value == null || !identifier.safeParse(name).success)) return { ok: false, error: "JOB_RETURN" };
    return { ok: true, values };
  } catch (reason) {
    if (diagnostics && reason instanceof ReportSizeError) return { ok: false, error: "JOB_SIZE", size: reason.size };
    if (reason instanceof ScriptError) return { ok: false, error: "JOB_SCRIPT", fault: reason.fault };
    if (reason instanceof ServiceError && (reason.code === "JOB_TIMEOUT" || reason.code === "JOB_SIZE" ||
        reason.code === "JOB_BUSY" || reason.code === "JOB_RETURN")) return { ok: false, error: reason.code };
    return { ok: false, error: "JOB_SCRIPT" };
  }
}
