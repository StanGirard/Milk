import type { Transport } from "./transport.js";

const MAX_REPORTS = 10;

function describe(reason: unknown) {
  if (reason instanceof Error) return `${reason.name}: ${reason.message}`;
  return typeof reason === "string" ? reason : "Unhandled rejection without an Error";
}

// Tell Milk about failures nobody else would see. The app's editors read them
// in Milk. Each distinct problem is sent once per page load, so an error in an
// animation loop costs one request.
export function reportProblems(frame: Window, transport: Transport) {
  const sent = new Set<string>();
  function report(message: string, file?: string, line?: number) {
    message = message.slice(0, 1000);
    const key = JSON.stringify([message, file, line]);
    if (!message || sent.size >= MAX_REPORTS || sent.has(key)) return;
    sent.add(key);
    transport.request("app.report", {
      message, ...(file && { file: file.slice(-2000) }), ...(line && { line }),
    }).catch(() => {});
  }

  // Resource failures do not bubble, hence the capture phase.
  frame.addEventListener("error", (event) => {
    if ("message" in event) {
      const { message, filename, lineno } = event;
      // Benign and raised by the browser itself, not by the app's code.
      if (message.startsWith("ResizeObserver loop")) return;
      report(message === "Script error."
        ? 'Script error. Load the script with type="module" to see the details.'
        : message, filename, lineno);
      return;
    }
    const target = (event as Event).target as Partial<Record<"src" | "href", unknown>> | null;
    const url = target?.src || target?.href;
    if (typeof url === "string") report("Cannot load " + url);
  }, true);
  frame.addEventListener("unhandledrejection", (event) => report(describe(event.reason)));
  frame.addEventListener("securitypolicyviolation", (event) => {
    report(`Blocked by the Milk sandbox: ${event.effectiveDirective} ${event.blockedURI}`,
      event.sourceFile, event.lineNumber);
  });
}
