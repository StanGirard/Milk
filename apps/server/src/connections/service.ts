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
  organizationId?: string;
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

  async function recipe(organizationId: string, id: string, db: Pool | PoolClient = pool) {
    if (id === crispyId) return builtin;
    const { rows } = await db.query<Recipe>(
      "SELECT id,name,url,tools FROM milk.connectors WHERE id=$1 AND organization_id=$2", [id, organizationId]);
    return rows[0] ?? fail("NOT_FOUND");
  }

  async function catalog(organizationId: string, db: Pool | PoolClient = pool, ids?: string[]) {
    const { rows } = await db.query<Recipe>(
      "SELECT id,name,tools FROM milk.connectors WHERE organization_id=$2 AND ($1::text[] IS NULL OR id=ANY($1)) ORDER BY id",
      [ids, organizationId]);
    const first = summary(builtin);
    if (!builtin.url) first.available = false;
    return [first, ...rows.map(summary)];
  }

  async function bindings(organizationId: string, actorId: string, db: Pool | PoolClient = pool, ids?: string[]) {
    const { rows } = await db.query<{
      connector: string; updated_at: Date; ciphertext: string; url: string | null;
    }>(`SELECT c.connector,c.updated_at,c.ciphertext,
          CASE WHEN c.connector=$2 THEN $3 ELSE r.url END AS url
        FROM milk.user_connections c LEFT JOIN milk.connectors r ON r.id=c.connector AND r.organization_id=c.organization_id
        WHERE c.organization_id=$5 AND c.user_id=$1 AND ($4::text[] IS NULL OR c.connector=ANY($4)) ORDER BY c.connector`,
        [actorId, builtin.id, builtin.url, ids, organizationId]);
    const connections: UserConnection[] = [];
    const inactive: string[] = [];
    for (const row of rows) {
      if (row.url) {
        try {
          await credentials.open(actorId, row.connector, row.url, row.ciphertext, organizationId);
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

  async function status(organizationId: string, actorId: string, manifest: Manifest, client?: PoolClient): Promise<ConnectionStatus[]> {
    const entries = Object.entries(manifest.connections ?? {});
    if (!entries.length) return [];
    const ids = entries.map(([, item]) => item.connector);
    const available = await catalog(organizationId, client, ids);
    const { connections } = await bindings(organizationId, actorId, client, ids);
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

  async function connect(organizationId: string, actorId: string, id: string, token: string) {
    const { url } = await recipe(organizationId, id);
    if (!url) fail("UNAVAILABLE");
    const ciphertext = await credentials.seal(actorId, id, url, token, organizationId);
    const saved = await pool.query(`
      INSERT INTO milk.user_connections(organization_id,user_id,connector,ciphertext)
      SELECT organization_id,user_id,$2,$3 FROM milk.workspace_members
      WHERE organization_id=$4 AND user_id=$1 AND NOT disabled
      ON CONFLICT (organization_id,user_id,connector) DO UPDATE
        SET ciphertext=excluded.ciphertext,updated_at=now()`, [actorId, id, ciphertext, organizationId]);
    if (!saved.rowCount) fail("FORBIDDEN");
    return { ok: true };
  }

  async function disconnect(organizationId: string, actorId: string, id: string) {
    await pool.query("DELETE FROM milk.user_connections WHERE user_id=$1 AND connector=$2 AND organization_id=$3",
      [actorId, id, organizationId]);
    return { ok: true };
  }

  async function discover(organizationId: string, actorId: string, input: Input<"discover">) {
    const url = endpoint(input.url).href;
    if (input.token && url.includes(input.token)) fail("INVALID_REQUEST");
    const { tools = [] } = await mcp(open, url, input.token);
    const key = JSON.stringify([organizationId, actorId, url]);
    if (reviews.size >= 64) reviews.delete(reviews.keys().next().value!);
    reviews.set(key, { expires: Date.now() + 600000, tools });
    return { tools: tools.map(({ outputSchema, annotations, ...tool }) => tool) };
  }

  async function register(organizationId: string, actorId: string, input: Input<"registerConnector">) {
    const { id, name, tools, token } = input;
    const url = endpoint(input.url).href;
    const [family, version] = id.split("@");
    if (family === "crispy") fail("CONFLICT");
    const previous = family + "@" + (BigInt(version) - 1n);
    if (new Set(tools).size !== tools.length || !name.trim()) fail("INVALID_REQUEST");
    if (token && [name, id, url].some(v => v.includes(token))) fail("INVALID_REQUEST");
    const key = JSON.stringify([organizationId, actorId, url]);
    const review = reviews.get(key);
    if (!review || review.expires < Date.now()) fail("TOOL_CHANGED");
    const current = await mcp(open, url, token);
    const approved = tools.map(tool => {
      const prior = review.tools.find(t => t.name === tool) ?? fail("TOOL_DENIED");
      if (!isDeepStrictEqual(prior, current.tools?.find(t => t.name === tool))) fail("TOOL_CHANGED");
      return prior;
    });
    const saved = await pool.query(`
      INSERT INTO milk.connectors(id,name,url,tools,created_by,organization_id)
      SELECT $1,$2,$3,$4,user_id,organization_id FROM milk.workspace_members
      WHERE organization_id=$8 AND user_id=$5 AND is_admin AND NOT disabled
        AND ($6='1' OR EXISTS (SELECT FROM milk.connectors WHERE organization_id=$8 AND id=$7))
      ON CONFLICT DO NOTHING`, [id, name, url, JSON.stringify(approved), actorId, version, previous, organizationId]);
    if (!saved.rowCount) fail("CONFLICT");
    reviews.delete(key);
    return { id, name, tools };
  }

  async function call(context: CallContext) {
    const { appId, revisionId, environment, actorId, organizationId = "default", call } = context;
    if (!ConnectionCallSchema.safeParse(call).success || Buffer.byteLength(JSON.stringify(call.input)) > 65536) {
      fail("INVALID_REQUEST");
    }
    if (environment === "preview") return preview(pool, context, async id => (await recipe(organizationId, id)).tools);
    if (environment !== "production") fail("PREVIEW_DENIED");
    const { tool, input } = call;
    // Recheck the live pointer, active membership and current binding after
    // remote discovery too. No transaction stays open during network I/O.
    async function access(connector?: string) {
      const { rows } = await pool.query<{ slug: string; manifest: unknown; ciphertext: string | null }>(`
        SELECT a.slug,r.manifest,c.ciphertext FROM milk.apps a
        JOIN milk.revisions r ON r.app_id=a.id AND r.id=a.revision_id
        JOIN milk.workspace_members w ON w.organization_id=a.organization_id AND w.user_id=$3 AND NOT w.disabled
        LEFT JOIN milk.app_members m ON m.app_id=a.id AND m.user_id=w.user_id
        LEFT JOIN milk.user_connections c ON c.organization_id=a.organization_id
          AND c.user_id=w.user_id AND c.connector=$4
        WHERE a.id=$1 AND a.revision_id=$2 AND a.organization_id=$5
          AND (a.organization_access OR a.owner_id=w.user_id OR m.role IN ('editor','viewer'))`,
        [appId, revisionId, actorId, connector ?? null, organizationId]);
      return rows[0] ?? fail("FORBIDDEN");
    }
    const { manifest, slug } = await access();
    const { id, url, tools } = await recipe(organizationId, granted(manifest, slug, call));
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
    const token = await credentials.open(actorId, id, url, ciphertext, organizationId);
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
      // Only server-side service bindings use this adapter. No personal
      // account or discovery credential is reused for a team connection.
      shared: async (organizationId: string, id: string, db?: PoolClient) => {
        const { url, tools } = await recipe(organizationId, id, db);
        if (!url) fail("UNAVAILABLE");
        return {
          url, tools,
          async run(call: ConnectionCall, token: string, recheck: () => Promise<void>) {
            return safe(async () => {
              const approved = tools.find(t => t.name === call.tool) ?? fail("TOOL_DENIED");
              if (!validator(approved.inputSchema)(call.input)) fail("INVALID_REQUEST");
              checkPayload(call.input, token);
              const { output } = await mcp(open, url, token, { call, approved, builtin: id === crispyId, recheck });
              if (output === undefined) fail("INVALID_RESPONSE");
              return id === crispyId ? projectCrispy(output) : output;
            });
          },
        };
      },
      call: (ctx: CallContext) => safe(() => call(ctx)),
      tools: (id: string, organizationId = "default") => safe(async () => structuredClone((await recipe(organizationId, id)).tools)),
      status: (actor: string, manifest: Manifest, client?: PoolClient, organizationId = "default") =>
        safe(() => status(organizationId, actor, manifest, client)),
    },
  };
}
