import type { Hono } from "hono";
import { openClient } from "./network.js";
import { mount, type ConnectionOptions } from "./routes.js";

export type { ConnectionOptions } from "./routes.js";
export type { CallContext } from "./service.js";
export type { ApprovedTool } from "./contracts.js";
export { ConnectionError } from "./errors.js";

export function registerConnections(app: Hono, options: ConnectionOptions) {
  return mount(app, {
    ...options, crispyUrl: options.crispyUrl ?? process.env.MILK_CRISPY_URL,
  }, openClient);
}
