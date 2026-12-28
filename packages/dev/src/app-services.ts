import { randomUUID } from "node:crypto";
import { problem } from "../../../apps/server/src/services/common.js";
import { registerServices as register } from "../../../apps/server/src/services/index.js";

export const simulatedApis = true;

// Only the CLI's local bundle imports this adapter. A dev app never reaches
// Resend or S3, even if an administrator calls a provider route directly.
export const registerServices: typeof register = (app, deps) => {
  const offline = async () => problem(403, "LOCAL_ONLY");
  const handler = register(app, { ...deps, resend: { domains: offline, send: offline }, objects: offline,
    externalApi: offline, mcp: undefined, simulation: true });
  return async (scope, manifest, request) => {
    const simulate = !scope.guestSession && !!manifest.services?.email;
    if (request.op === "email.send" && simulate) return { id: randomUUID(), simulated: true };
    const result = await handler(scope, manifest, request);
    if (request.op !== "services.status" || scope.environment === "preview") return result;
    return {
      storage: result && typeof result === "object" && "storage" in result ? result.storage : "off",
      environment: "development", email: simulate ? "simulated" : "off",
    };
  };
};
