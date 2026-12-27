import { endpoint } from "../connections/network.js";

export type Config = ReturnType<typeof configuration>;

export function configuration(env: NodeJS.ProcessEnv) {
  const publicOrigin = env.PUBLIC_ORIGIN;
  const origin = publicOrigin && URL.parse(publicOrigin);
  if (!origin || origin.origin !== publicOrigin ||
      !(origin.protocol === "https:" || (origin.protocol === "http:" && origin.hostname === "localhost"))) {
    throw new Error("Invalid PUBLIC_ORIGIN");
  }

  const databaseUrl = env.DATABASE_URL;
  const db = databaseUrl && URL.parse(databaseUrl);
  if (!db || !["postgres:", "postgresql:"].includes(db.protocol) ||
      !db.hostname || !db.username || db.pathname.length < 2 || db.hash) {
    throw new Error("Invalid DATABASE_URL");
  }
  const port = Number(env.PORT ?? 3000);
  if (String(port) !== (env.PORT ?? "3000") || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid PORT");
  }
  const secret = env.MILK_SECRET;
  if (!secret || secret.trim().length < 32) throw new Error("Invalid MILK_SECRET");
  const bootstrapToken = env.MILK_BOOTSTRAP_TOKEN || undefined;
  if (bootstrapToken && (bootstrapToken === secret || bootstrapToken.trim().length < 32)) {
    throw new Error("Invalid MILK_BOOTSTRAP_TOKEN");
  }
  const crispyUrl = env.MILK_CRISPY_URL || undefined;
  if (crispyUrl) endpoint(crispyUrl);
  const postgrestBin = env.POSTGREST_BIN || "postgrest";
  return { publicOrigin, databaseUrl, port, secret, bootstrapToken, crispyUrl, postgrestBin };
}
