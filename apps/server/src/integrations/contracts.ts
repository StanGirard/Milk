import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { IntegrationSchema, type ActionSignature, type Integration } from "../../../../packages/core/src/index.js";
import { signature } from "../../../../packages/core/src/actions.js";
import type { ApprovedTool } from "../connections/contracts.js";
import type { ServiceContext } from "../services/common.js";
import { actionContract } from "./manage.js";

export function fingerprint(definition: Integration, name: string) {
  // The target includes the immutable version for reviewed MCP tools. A label,
  // key rotation or rearrangement of HTTP fields does not change the contract.
  const data = actionContract(definition, name);
  return data && createHash("sha256").update(data).digest("hex");
}

type Contract = {
  label: string; signature: ActionSignature; tool?: ApprovedTool; fingerprint: string;
  enabled: boolean; approved: boolean; organization: boolean;
};
export type Contracts = Map<string, Contract>;

type Config = Pick<ServiceContext, "mcp">;
type Row = { label: string; definition: unknown; enabled: boolean; app_id: string | null; grants: string[] };

// Used in previews, publication and agent diagnostics. No encrypted material
// or network access is needed to validate a declared action.
export async function contracts(ctx: Config, db: Pool | PoolClient, org: string, appId: string,
  names: string[] = [], lock = false): Promise<Contracts> {
  const result: Contracts = new Map();
  if (!names.length) return result;
  const { rows } = await db.query<Row>(`select i.label,i.app_id,i.definition,i.enabled,
      array(select g.name from milk.api_grants g where g.integration_id=i.id and g.app_id=$2) as grants
    from milk.integrations i where i.organization_id=$1 and (i.app_id is null or i.app_id=$2)
      and exists (select from jsonb_array_elements(i.definition->'actions') a where a->>'name'=any($3))
    order by i.id` + (lock ? " for share of i" : ""), [org, appId, names]);
  const allTools = new Map<string, ApprovedTool[]>();
  for (const row of rows) {
    const definition = IntegrationSchema.parse(row.definition);
    let tools: ApprovedTool[] | undefined;
    if (definition.kind === "mcp") {
      const id = definition.connector;
      if (!allTools.has(id)) {
        const connector = await ctx.mcp?.(org, id, "release" in db ? db : undefined).catch(() => undefined);
        allTools.set(id, connector?.tools ?? []);
      }
      tools = allTools.get(id);
    }
    for (const action of definition.actions) {
      if (!names.includes(action.name)) continue;
      const tool = action.method === "MCP" ? tools?.find(t => t.name === action.tool) : undefined;
      result.set(action.name, {
        label: row.label, signature: signature(definition, action, tool?.inputSchema), tool,
        fingerprint: fingerprint(definition, action.name)!, organization: !row.app_id,
        enabled: row.enabled && (action.method !== "MCP" || !!tool), approved: row.grants.includes(action.name),
      });
    }
  }
  return result;
}

export async function recorded(db: PoolClient, appId: string, revisionId: string) {
  const { rows } = await db.query<{ name: string; fingerprint: string }>(
    "select name,fingerprint from milk.action_contracts where app_id=$1 and revision_id=$2", [appId, revisionId]);
  return new Map(rows.map(r => [r.name, r.fingerprint]));
}

export async function remember(db: PoolClient, appId: string, revisionId: string, known: Contracts) {
  if (!known.size) return;
  await db.query(`insert into milk.action_contracts(app_id,revision_id,name,fingerprint)
    select $1,$2,name,fingerprint from unnest($3::text[],$4::text[]) as contracts(name,fingerprint)
    on conflict do nothing`, [appId, revisionId, [...known.keys()], [...known.values()].map(item => item.fingerprint)]);
}
