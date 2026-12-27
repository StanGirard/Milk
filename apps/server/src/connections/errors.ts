const errors = {
  INVALID_REQUEST: [400, "Invalid connection request"],
  UNSAFE_ENDPOINT: [400, "Expected a public HTTPS MCP endpoint"],
  TOOL_DENIED: [403, "Operation not approved"],
  PREVIEW_DENIED: [403, "Connections are disabled in previews"],
  FORBIDDEN: [403, "Access denied"],
  NOT_FOUND: [404, "Unknown connector"],
  CONFLICT: [409, "Connector already exists"],
  TOOL_CHANGED: [409, "Review the current tool definition"],
  DISCONNECTED: [503, "Connect your account"],
  UNAVAILABLE: [503, "Connection unavailable"],
  INVALID_RESPONSE: [503, "Invalid connector response"],
} as const;

export class ConnectionError extends Error {
  readonly status;
  constructor(readonly code: keyof typeof errors) {
    super(errors[code][1]);
    this.status = errors[code][0];
  }
}

export function fail(code: keyof typeof errors): never {
  throw new ConnectionError(code);
}

// Never propagate DB, schema, network or provider diagnostics.
export async function safe<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    fail("UNAVAILABLE");
  }
}
