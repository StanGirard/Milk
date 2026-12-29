import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import {
  DatabaseSchemaSchema, JobSchema, ManifestSchema, RevisionReviewSchema,
  type Diagnostic, type Files, type Job, type Manifest, type RevisionReview,
} from "../../../../packages/core/src/index.js";
import { standardAction, validOutput } from "../../../../packages/core/src/actions.js";
import { analyze, blockers } from "../../../../packages/core/src/analyze.js";
import { validator } from "../connections/contracts.js";
import { revisionSchema } from "../data/validation.js";
import { exchangeReview, fixtureGroup, jobContract } from "../exchanges/contracts.js";
import { contracts, recorded } from "../integrations/contracts.js";
import { authorize, hidden, live, type Access } from "./catalog.js";
import { fail } from "./errors.js";
import type { PublisherDependencies } from "./index.js";
import { changes } from "./releases.js";

type Row = {
  manifest: unknown; db_schema: unknown; file: string | null; fixtures: string | null; diagnostics: Diagnostic[] | null;
  base: number; active: boolean; accepted: boolean; count: number; audience: number; changes: string[];
  opened_at: Date | null; ready_at: Date | null; used_at: Date | null; enabled: string[];
};

async function schedules(db: PoolClient, appId: string, declared: Record<string, Job> = {},
  imports?: NonNullable<Manifest["services"]>["imports"]) {
  const { rows } = await db.query<{ name: string; definition: unknown; enabled: boolean; exchange_id: string | null }>(
    "select name,definition,enabled,exchange_id from milk.jobs where app_id=$1", [appId]);
  const result: RevisionReview["jobs"] = [];
  for (const name of new Set([...Object.keys(declared), ...rows.map(row => row.name)])) {
    const row = rows.find(item => item.name === name);
    const before = row && JobSchema.parse(row.definition);
    const after = Object.hasOwn(declared, name) ? declared[name] : undefined;
    result.push({ name, before, after, status: !after ? "remove" : !row ? "start" :
      !isDeepStrictEqual(before, after) || row.exchange_id !== jobContract(after, imports) ? "restart" : row.enabled ? "active" : "paused" });
  }
  return result;
}

export async function review(db: PoolClient, app: Access, revisionId: string, deps: PublisherDependencies): Promise<RevisionReview> {
  authorize(app.role, "editor");
  const { rows: [row] } = await db.query<Row>(`select r.manifest,r.db_schema,r.diagnostics,r.changes,
      case when r.db_schema is null then r.source->>(r.manifest#>>'{services,database,schema}') end as file,
      case when r.manifest#>'{services,api}' is not null or r.manifest#>'{services,imports}' is not null
        then r.source->>'milk/fixtures.json' end as fixtures,
      r.base_version as base,a.revision_id=r.id as active,
      exists(select from milk.activations h where h.app_id=a.id and h.revision_id=r.id) as accepted,
      (select count(*)::int from milk.open_previews p where p.app_id=a.id and p.id<>r.id) as count,
      (select count(*)::int from milk.workspace_members w where w.organization_id=a.organization_id and not w.disabled
        and (a.organization_access or a.owner_id=w.user_id or exists
        (select from milk.app_members m where m.user_id=w.user_id and m.app_id=a.id))) as audience,
      array(select service from milk.app_services where app_id=a.id and enabled
        and (ciphertext is not null or settings->>'provider'='milk')) as enabled,
      v.opened_at,v.ready_at,v.used_at from milk.apps a join milk.revisions r on r.app_id=a.id
      left join milk.preview_activity v on v.revision_id=r.id
      where a.id=$1 and r.id=$2 and not exists(select from milk.dismissals where revision_id=r.id)`, [app.id, revisionId]);
  if (!row) hidden();
  const state = row.active ? "live" : row.accepted ? "history" : row.base === app.version ? "draft" : "outdated";
  if (app.role !== "owner" && (state === "history" || state === "outdated")) hidden();
  const manifest = ManifestSchema.parse(row.manifest);
  const schema = row.db_schema ? DatabaseSchemaSchema.parse(row.db_schema) : row.file ? revisionSchema(row.file) : null;
  const required = manifest.services?.api ?? [];
  const known = await contracts(deps, db, app.organization_id, app.id, required);
  const original = required.length ? await recorded(db, app.id, revisionId) : new Map<string, string>();
  const fixtures = fixtureGroup(row.fixtures, "$api");
  const actions: RevisionReview["actions"] = required.map(name => {
    const entry = known.get(name);
    const status = deps.simulatedApis ? "simulated" : !entry ? "missing" :
      original.has(name) && original.get(name) !== entry.fingerprint ? "changed" :
      !entry.enabled ? "paused" : !entry.approved ? "denied" : "ready";
    // Keep the revision review readable by older device clients. The
    // connected analyzer below still checks the exact authorized tool.
    const contract = entry ? { ...entry.signature } : standardAction(name);
    if (contract && "mcpTool" in contract) delete contract.mcpTool;
    const output = fixtures && Object.hasOwn(fixtures, name) ? fixtures[name] : undefined;
    const fixture = output === undefined ? "missing" : (contract && !validOutput(contract, output)) ||
      (entry?.tool?.outputSchema && !validator(entry.tool.outputSchema)(output)) ? "invalid" : "ready";
    const url = new URL("/connections", deps.publicOrigin);
    url.search = new URLSearchParams({ app: app.slug, action: name, revision: revisionId }).toString();
    url.hash = "api";
    return { name, status, fixture, contract, label: entry?.label, ...(entry?.organization && { approvalUrl: url.href }) };
  });
  let diagnostics = row.diagnostics;
  // Build diagnostics are immutable. If a previously unknown action becomes
  // available after a draft, check it here just as activation will.
  if (!diagnostics || [...known.keys()].some(name => !original.has(name))) {
    const { rows: [build] } = await db.query<{ assets: Files }>(
      "select assets from milk.revisions where app_id=$1 and id=$2", [app.id, revisionId]);
    diagnostics = analyze({ manifest, assets: build.assets }, schema ?? undefined, [...known.values()].map(item => item.signature));
  }
  const exchanges = await exchangeReview(db, app.id, manifest, row.fixtures, deps.simulatedApis);
  const codeValid = !blockers(diagnostics);
  const canPublish = (state === "draft" || state === "history") && codeValid &&
    actions.every(a => a.status === "ready" || a.status === "simulated") &&
    (!exchanges || exchanges.every(a => a.status === "ready" || a.status === "simulated"));
  const studio = new URL("/studio/" + app.slug, deps.publicOrigin);
  studio.searchParams.set("revision", revisionId);
  const service = (name: "email" | "storage") => !manifest.services?.[name] ? "off" : row.enabled.includes(name) ? "ready" : "disabled";
  return RevisionReviewSchema.parse({
    revisionId, version: app.version, baseVersion: row.base, state, codeValid, diagnostics, schema, canPublish,
    canApprove: app.role === "owner", actions, ...(exchanges && { exchanges }),
    ...(manifest.services?.exports && { exports: manifest.services.exports }),
    jobs: await schedules(db, app.id, manifest.services?.jobs, manifest.services?.imports),
    otherDrafts: row.count, studioUrl: studio.href, audience: row.audience, organization: app.organization_access,
    email: service("email"), storage: service("storage"),
    changes: state === "history" ? changes(await live(db, app), manifest, schema ?? undefined) : row.changes,
    preview: { openedAt: row.opened_at?.toISOString() ?? null, readyAt: row.ready_at?.toISOString() ?? null,
      usedAt: row.used_at?.toISOString() ?? null },
  });
}

export async function discard(db: PoolClient, app: Access, actor: string, id: string, version: number) {
  authorize(app.role, "owner");
  if (app.version !== version) fail(409, "VERSION_CONFLICT", "Refresh this project.");
  const added = await db.query(`insert into milk.dismissals(app_id,revision_id)
    select r.app_id,r.id from milk.revisions r where app_id=$1 and id=$2 and not exists
    (select from milk.activations where app_id=$1 and revision_id=$2) on conflict do nothing`, [app.id, id]);
  if (!added.rowCount) fail(409, "VERSION_CONFLICT", "Only an unpublished draft can be discarded.");
  if (!version && app.revision_id === id) {
    const remaining = await db.query(`update milk.apps a set draft_id=r.id,name=coalesce(r.manifest->>'name',a.slug),
      description=coalesce(r.manifest->>'description',''),updated_at=now() from (
        select id,manifest from milk.revisions where app_id=$1 and id in
        (select id from milk.open_previews where app_id=$1) order by created_at desc,id limit 1
      ) r where a.id=$1`, [app.id]);
    if (!remaining.rowCount) fail(409, "LAST_DRAFT", "Keep a draft or delete this unpublished project.");
  }
  await db.query("update milk.environments set retired_at=now() where app_id=$1 and environment='preview' and revision_id=$2", [app.id, id]);
  await db.query("delete from milk.files where app_id=$1 and preview_id=$2", [app.id, id]);
  await db.query("insert into milk.audit(app_id,actor_id,action,details) values ($1,$2,'draft.discard',$3)",
    [app.id, actor, { revisionId: id }]);
  return { ok: true };
}

export async function observe(db: PoolClient, app: Access, id: string, event: "opened" | "ready" | "used") {
  authorize(app.role, "editor");
  const column = { opened: "opened_at", ready: "ready_at", used: "used_at" }[event];
  const result = await db.query(`insert into milk.preview_activity(app_id,revision_id,${column})
    select app_id,id,now() from milk.open_previews where app_id=$1 and id=$2
    on conflict(revision_id) do update set ${column}=now()`, [app.id, id]);
  if (!result.rowCount) hidden();
  return { ok: true };
}
