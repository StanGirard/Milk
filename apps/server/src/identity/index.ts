import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import type { Actor } from "../../../../packages/core/src/index.js";
import { registerGoogle } from "./google.js";
import { registerMail } from "./mail.js";

export interface IdentityOptions {
  pool: Pool;
  publicOrigin: string;
  secret: string;
  requireActor: (c: Context) => Promise<Actor>;
  requireAdmin: (c: Context) => Promise<Actor>;
}

export function registerIdentity(app: Hono, options: IdentityOptions): void {
  const url = new URL(options.publicOrigin);
  if (url.origin !== options.publicOrigin ||
      !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost")) ||
      options.secret.length < 32) throw new Error("Invalid portal configuration");
  registerGoogle(app, options);
  registerMail(app, options);
}
