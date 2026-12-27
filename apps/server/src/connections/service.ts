import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import {
  ConnectionCallSchema, type ConnectionCall, type ConnectionStatus,
  type Connector, type Input, type Manifest, type UserConnection,
} from "../../../../packages/core/src/index.js";
import {
  checkPayload, crispy, crispyId, projectCrispy, validator, type ApprovedTool,
} from "./contracts.js";
import { fail, safe } from "./errors.js";
import { mcp, type OpenClient } from "./mcp.js";
import { endpoint } from "./network.js";
import { granted, preview } from "./preview.js";
import { vault } from "./vault.js";

interface Recipe {
  id: string;
  name: string;
  url: string;
  tools: ApprovedTool[];
}

export interface CallContext {
  appId: string;
  revisionId: string;
  environment: "production" | "preview";
  actorId: string;
  call: ConnectionCall;
}

function summary({ id, name, tools }: Recipe): Connector {
  return { id, name, tools: tools.map(tool => tool.name) };
}

export function service(pool: Pool, secret: string, open: OpenClient, crispyUrl?: string) {
  const credentials = vault(secret);
  const builtin: Recipe = {
    id: crispyId, name: "Crispy", url: crispyUrl ? endpoint(crispyUrl).href : "", tools: [crispy],
  };
  const reviews = new Map<string, { expires: number; tools: ApprovedTool[] }>();

  async function recipe(id: string) {
    if (id === crispyId) return builtin;
    const { rows } = await pool.query<Recipe>(
      "SELECT id,name,url,tools FROM milk.connectors WHERE id=$1", [id]);
    return rows[0] ?? fail("NOT_FOUND");
  }

  async function catalog(db: Pool | PoolClient = pool, ids?: string[]) {
    const { rows } = await db.query<Recipe>(
      "SELECT id,name,tools FROM milk.connectors WHERE ($1::text[] IS NULL OR id=ANY($1)) ORDER BY id",
      [ids]);
    const first = summary(builtin);
    if (!builtin.url) first.available = false;
    return [first, ...rows.map(summary)];
  }

  async function bindings(actorId: string, db: Pool | PoolClient = pool, ids?: string[]) {
    const { rows } = await db.query<{
      connector: string; updated_at: Date; ciphertext: string; url: string | null;
    }>(`SELECT c.connector,c.updated_at,c.ciphertext,
          CASE WHEN c.connector=$2 THEN $3 ELSE r.url END AS url
        FROM milk.user_connections c LEFT JOIN milk.connectors r ON r.id=c.connector
        WHERE c.user_id=$1 AND ($4::text[] IS NULL OR c.connector=ANY($4)) ORDER BY c.connector`,
        [actorId, builtin.id, builtin.url, ids]);
    const connections: UserConnection[] = [];
    const inactive: string[] = [];
    for (const row of rows) {
      if (row.url) {
        try {
          await credentials.open(actorId, row.connector, row.url, row.ciphertext);
          connections.push({ connector: row.connector, updatedAt: row.updated_at.toISOString() });
          continue;
        } catch {
          // A rotated application secret or endpoint requires reconnecting.
        }
      }
      inactive.push(row.connector);
    }
    return inactive.length ? { connections, inactive } : { connections };
  }

  async function status(actorId: string, manifest: Manifest, client?: PoolClient): Promise<ConnectionStatus[]> {
    const entries = Object.entries(manifest.connections ?? {});
    if (!entries.length) return [];
    const ids = entries.map(([, item]) => item.connector);
    const available = await catalog(client, ids);
    const { connections } = await bindings(actorId, client, ids);
    return entries.map(([alias, { connector, allow }]) => {
      const item = available.find(c => c.id === connector);
      const valid = item && allow.every(tool => item.tools.includes(tool));
      return {
        alias, connector, allow,
        status: !valid ? "error" : item.available === false ? "disabled" :
          connections.some(c => c.connector === connector) ? "ready" : "disconnected",
      };
    });
  }

  async function connect(actorId: string, id: string, token: string) {
    const { url } = await recipe(id);
    if (!url) fail("UNAVAILABLE");
    const ciphertext = await credentials.seal(actorId, id, url, token);
    const saved = await pool.query(`
      INSERT INTO milk.user_connections(user_id,connector,ciphertext)
      SELECT user_id,$2,$3 FROM milk.workspace_members WHERE user_id=$1 AND NOT disabled
      ON CONFLICT (user_id,connector) DO UPDATE
        SET ciphertext=excluded.ciphertext,updated_at=now()`, [actorId, id, ciphertext]);
    if (!saved.rowCount) fail("FORBIDDEN");
    return { ok: true };
  }

  async function disconnect(actorId: string, id: string) {
    await pool.query("DELETE FROM milk.user_connections WHERE user_id=$1 AND connector=$2", [actorId, id]);
    return { ok: true };
  }

  async function discover(actorId: string, input: Input<"discover">) {
    const url = endpoint(input.url).href;
    if (input.token && url.includes(input.token)) fail("INVALID_REQUEST");
    const { tools = [] } = await mcp(open, url, input.token);
    const key = JSON.stringify([actorId, url]);
    if (reviews.size >= 64) reviews.delete(reviews.keys().next().value!);
    reviews.set(key, { expires: Date.now() + 600000, tools });
    return { tools: tools.map(({ outputSchema, annotations, ...tool }) => tool) };
  }

  async function register(actorId: string, input: Input<"registerConnector">) {
    const { id, name, tools, token } = input;
    const url = endpoint(input.url).href;
    const [family, version] = id.split("@");
    if (family === "crispy") fail("CONFLICT");
    const previous = family + "@" + (BigInt(version) - 1n);
    if (new Set(tools).size !== tools.length || !name.trim()) fail("INVALID_REQUEST");
    if (token && [name, id, url].some(v => v.includes(token))) fail("INVALID_REQUEST");
    const key = JSON.stringify([actorId, url]);
    const review = reviews.get(key);
    if (!review || review.expires < Date.now()) fail("TOOL_CHANGED");
    const current = await mcp(open, url, token);
    const approved = tools.map(tool => {
      const prior = review.tools.find(t => t.name === tool) ?? fail("TOOL_DENIED");
      if (!isDeepStrictEqual(prior, current.tools?.find(t => t.name === tool))) fail("TOOL_CHANGED");
      return prior;
    });
    const saved = await pool.query(`
      INSERT INTO milk.connectors(id,name,url,tools,created_by)
      SELECT $1,$2,$3,$4,user_id FROM milk.workspace_members
      WHERE user_id=$5 AND is_admin AND NOT disabled
        AND ($6='1' OR EXISTS (SELECT FROM milk.connectors WHERE id=$7))
      ON CONFLICT DO NOTHING`, [id, name, url, JSON.stringify(approved), actorId, version, previous]);
    if (!saved.rowCount) fail("CONFLICT");
    reviews.delete(key);
    return { id, name, tools };
  }

  async function call(context: CallContext) {
    const { appId, revisionId, environment, actorId, call } = context;
    if (!ConnectionCallSchema.safeParse(call).success || Buffer.byteLength(JSON.stringify(call.input)) > 65536) {
      fail("INVALID_REQUEST");
    }
    if (environment === "preview") return preview(pool, context, async id => (await recipe(id)).tools);
    if (environment !== "production") fail("PREVIEW_DENIED");
    const { tool, input } = call;
    // Recheck the live pointer, active membership and current binding after
    // remote discovery too. No transaction stays open during network I/O.
    async function access(connector?: string) {
      const { rows } = await pool.query<{ slug: string; manifest: unknown; ciphertext: string | null }>(`
        SELECT a.slug,r.manifest,c.ciphertext FROM milk.apps a
        JOIN milk.revisions r ON r.app_id=a.id AND r.id=a.revision_id
        JOIN milk.workspace_members w ON w.user_id=$3 AND NOT w.disabled
        LEFT JOIN milk.app_members m ON m.app_id=a.id AND m.user_id=w.user_id
        LEFT JOIN milk.user_connections c ON c.user_id=w.user_id AND c.connector=$4
        WHERE a.id=$1 AND a.revision_id=$2 AND (a.owner_id=w.user_id OR m.role IN ('editor','viewer'))`,
        [appId, revisionId, actorId, connector ?? null]);
      return rows[0] ?? fail("FORBIDDEN");
    }
    const { manifest, slug } = await access();
    const { id, url, tools } = await recipe(granted(manifest, slug, call));
    const approved = tools.find(t => t.name === tool) ?? fail("TOOL_DENIED");
    if (!validator(approved.inputSchema)(input)) fail("INVALID_REQUEST");
    try {
      checkPayload(input);
    } catch {
      fail("INVALID_REQUEST");
    }
    const { ciphertext } = await access(id);
    if (!ciphertext) fail("DISCONNECTED");
    if (!url) fail("UNAVAILABLE");
    const token = await credentials.open(actorId, id, url, ciphertext);
    if (JSON.stringify(input).includes(token)) fail("INVALID_REQUEST");
    const recheck = async () => {
      if ((await access(id)).ciphertext !== ciphertext) fail("DISCONNECTED");
    };
    const { output } = await mcp(open, url, token, { call, approved, builtin: id === crispyId, recheck });
    if (output === undefined) fail("INVALID_RESPONSE");
    await recheck();
    return id === crispyId ? projectCrispy(output) : output;
  }

  return {
    catalog, bindings, discover, register, connect, disconnect,
    runtime: {
      call: (ctx: CallContext) => safe(() => call(ctx)),
      tools: (id: string) => safe(async () => structuredClone((await recipe(id)).tools)),
      status: (actor: string, manifest: Manifest, client?: PoolClient) =>
        safe(() => status(actor, manifest, client)),
    },
  };
}
