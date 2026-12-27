import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import type { Actor } from "../../../../packages/core/src/index.js";
import { sessionSettings } from "../auth/session.js";
import { registerGoogle } from "./google.js";
import { registerRecovery } from "./recovery.js";
import { registerMail } from "./mail.js";

export interface IdentityOptions {
  pool: Pool;
  publicOrigin: string;
  secret: string;
  requireActor: (c: Context) => Promise<Actor>;
  requireAdmin: (c: Context) => Promise<Actor>;
}

export function registerIdentity(app: Hono, options: IdentityOptions): void {
  sessionSettings(options.publicOrigin, options.secret);
  registerGoogle(app, options);
  registerMail(app, options);
  registerRecovery(app, options);
}
