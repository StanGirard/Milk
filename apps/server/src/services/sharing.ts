import { createHash } from "node:crypto";
import type { Context } from "hono";
import type { PoolClient } from "pg";
import {
  ResourceQuery, type Input, type ResourceAccess, type ResourceProject,
} from "../../../../packages/core/src/index.js";
import { expireGuests } from "../guests/session.js";
import { problem } from "./common.js";

const resources = {
  sender: { table: "team_senders", column: "sender_id", service: "email", key: "senderId", order: "from" },
  bucket: { table: "team_buckets", column: "bucket_id", service: "storage", key: "bucketId", order: "bucket" },
} as const;
type Kind = keyof typeof resources;
type Row = {
  id: string; settings: unknown; stamp: string; allowed: string[] | null; linked: string[]; attempts: number;
};

// Identifiers below only come from the two fixed resource descriptions.
// The settings selector and runtime credential lookup use the same grants.
export function permitted(kind: Kind, project: string) {
  return `(t.all_apps or exists(select from milk.service_grants g
    where g.${resources[kind].column}=t.id and g.app_id=${project}))`;
}

export function visible(kind: Kind, actor: string) {
  return `(t.all_apps or exists(select from milk.service_grants g join milk.apps a on a.id=g.app_id
    where g.${resources[kind].column}=t.id and a.owner_id=${actor}))`;
}

function columns(kind: Kind) {
  const { column, key, service } = resources[kind];
  return `t.id,t.settings,t.updated_at::text as stamp,
    case when not t.all_apps then array(select g.app_id from milk.service_grants g
      where g.${column}=t.id order by g.app_id) end as allowed,
    array(select s.app_id from milk.app_services s where s.service='${service}'
      and s.ciphertext is not null and s.settings->>'${key}'=t.id::text order by s.app_id) as linked`;
}

// The confirmation describes the exact set of affected projects. An app
// linked in another tab must not be disconnected by an outdated decision.
function access({ id, stamp, allowed, linked }: Row): ResourceAccess {
  const revision = createHash("sha256").update(JSON.stringify([id, stamp, allowed, linked])).digest("hex");
  return { revision, allowed, linked };
}

export async function listResources(c: Context, db: PoolClient, kind: Kind, org: string, actor: string, admin: boolean) {
  const query = ResourceQuery.safeParse(c.req.query());
  if (!query.success) problem(400, "INVALID_REQUEST");
  const { app, manage } = query.data;
  if (manage && !admin) problem(403, "FORBIDDEN");
  let appId: string | null = null;
  if (app) {
    const { rows: [project] } = await db.query<{ id: string }>(
      "select id from milk.apps where organization_id=$1 and slug=$2 and owner_id=$3", [org, app, actor]);
    if (!project) problem(404, "NOT_FOUND");
    appId = project.id;
  }
  const { table, order } = resources[kind];
  const attempts = kind === "sender" && admin ? `(select coalesce(sum(attempts),0)::int from milk.mail_events e
    where e.sender_id=t.id and e.created_at>=now()-interval '24 hours')` : "0";
  const { rows } = await db.query<Row>(`select ${manage || admin ? columns(kind) : "t.id,t.settings"},${attempts} as attempts
    from milk.${table} t where t.organization_id=$1 and
      case when $2::text is not null then ${permitted(kind, "$2")}
      else $3::boolean or ${visible(kind, "$4")} end order by t.settings->>'${order}'`, [org, appId, admin, actor]);
  const projects = manage ? (await db.query<ResourceProject>(`select a.id,a.slug,a.name,a.owner_id as "ownerId",
    u.name as "ownerName" from milk.apps a join public."user" u on a.owner_id=u.id
    where a.organization_id=$1 order by a.slug`, [org])).rows : undefined;
  return { projects, items: rows.map(row => ({
    id: row.id, settings: row.settings, attempts: row.attempts,
    details: { ...(admin && { uses: row.linked.length }), ...(manage && { access: access(row) }) },
  })) };
}

type Selection = Input<"grantSender">["allowed"];
export async function setAccess(db: PoolClient, kind: Kind, org: string, id: string,
  allowed: Selection, revision?: string) {
  const { table, column, key, service } = resources[kind];
  const lock = await db.query(`select from milk.${table} where organization_id=$1 and id=$2 for update`, [org, id]);
  if (!lock.rowCount) problem(404, kind === "sender" ? "SENDER_MISSING" : "BUCKET_MISSING");
  const ids = allowed?.map(p => p.id) ?? [];
  // A concurrent link must take a NOWAIT share lock on the resource. Lock
  // projects in one order so simultaneous policy edits don't deadlock.
  const { rows } = await db.query<{ id: string; owner_id: string }>(`select a.id,a.owner_id from milk.apps a
    where a.organization_id=$1 and (a.id=any($2::text[]) or exists(select from milk.app_services s
      where s.app_id=a.id and s.service='${service}' and s.ciphertext is not null and s.settings->>'${key}'=$3))
    order by a.id for update`, [org, ids, id]);
  const owners = new Map(rows.map(row => [row.id, row.owner_id]));
  if (allowed?.some(p => owners.get(p.id) !== p.ownerId)) problem(409, "CONFIG_CHANGED");
  const { rows: [current] } = await db.query<Row>(`select ${columns(kind)} from milk.${table} t where t.id=$1`, [id]);
  if (revision !== undefined && revision !== access(current).revision) problem(409, "CONFIG_CHANGED");
  await db.query(`update milk.${table} set all_apps=$2,updated_at=clock_timestamp() where id=$1`, [id, allowed === null]);
  await db.query(`delete from milk.service_grants where ${column}=$1`, [id]);
  if (allowed === null) return;
  await db.query(`insert into milk.service_grants(organization_id,${column},app_id)
    select $1,$2,unnest($3::text[])`, [org, id, ids]);
  const removed = current.linked.filter(appId => !ids.includes(appId));
  if (!removed.length) return;
  if (kind === "sender") {
    const { rows: revoked } = await db.query<{ app_id: string }>(`delete from milk.app_services
      where app_id=any($1::text[]) and service='email' and settings->>'senderId'=$2 returning app_id`, [removed, id]);
    for (const app of revoked) await expireGuests(db, app.app_id);
  } else {
    // Preserve the destination and file index. Switching to another bucket
    // while files exist would make their physical location ambiguous.
    await db.query(`update milk.app_services set enabled=false,ciphertext=null,updated_at=now()
      where app_id=any($1::text[]) and service='storage' and settings->>'bucketId'=$2`, [removed, id]);
  }
}
