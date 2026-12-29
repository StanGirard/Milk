import type { Input } from "../../../../packages/core/src/index.js";
import { problem } from "../services/common.js";
import type { Session } from "./manage.js";

export async function checkProjects(s: Session, selection: Input<"grantSender">["allowed"]) {
  const ids = selection?.map(p => p.id) ?? [];
  if (ids.length) {
    const { rows } = await s.db.query<{ id: string; owner_id: string }>(
      `select a.id,a.owner_id from milk.apps a join milk.workspace_members w
        on w.organization_id=a.organization_id and w.user_id=a.owner_id and not w.disabled
        where a.organization_id=$1 and a.id=any($2) order by a.id for share of a,w`, [s.org, ids]);
    const owners = new Map(rows.map(app => [app.id, app.owner_id]));
    if (selection?.some(p => owners.get(p.id) !== p.ownerId)) problem(409, "CONFIG_CHANGED");
  }
  return ids;
}
