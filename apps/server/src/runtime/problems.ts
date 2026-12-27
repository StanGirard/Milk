import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import { routes, type Actor, type ProblemReport } from "../../../../packages/core/src/index.js";
import { fail, selectRevision, type Scope } from "./access.js";
import { organization } from "./organization.js";

const MAX_DISTINCT = 20;

// Browser errors quote full asset URLs, which contain the caller's asset
// capability. Keep only the path inside the app.
const clean = (text: string, length: number) => text
  .replace(/[^\s"'`()]*\/_milk\/[^/\s]+\//g, "")
  .replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, length);

export async function recordProblem(pool: Pool, scope: Scope, report: ProblemReport) {
  const message = clean(report.message, 300);
  if (!message) return;
  await pool.query(`
    INSERT INTO milk.app_problems AS p (app_id, revision_id, message, file, line)
    SELECT $1, $2, $3, $4, $5
     WHERE (SELECT count(*) FROM milk.app_problems WHERE revision_id = $2) < ${MAX_DISTINCT}
        OR EXISTS (SELECT FROM milk.app_problems
                    WHERE revision_id = $2 AND message = $3 AND file = $4 AND line = $5)
    ON CONFLICT (revision_id, message, file, line)
    DO UPDATE SET count = p.count + 1, last_seen_at = now()`,
  [scope.appId, scope.revisionId, message, clean(report.file ?? "", 100), report.line ?? 0]);
}

export function registerProblems(app: Hono, pool: Pool, requireActor: (c: Context) => Promise<Actor>) {
  app.get(routes.problems.path, async c => {
    c.header("Cache-Control", "private, no-store");
    const actor = await requireActor(c);
    const { role, scope } = await selectRevision(pool, c.req.param("slug"), actor.id, organization(c), null);
    if (role === "viewer") fail(403);
    // The live revision and the previews that can still be opened.
    const { rows } = await pool.query(`
      SELECT p.revision_id, p.message, p.file, p.line, p.count, p.last_seen_at
        FROM milk.app_problems p
        JOIN milk.apps a ON a.id = p.app_id
        JOIN milk.revisions r ON r.app_id = a.id AND r.id = p.revision_id
       WHERE a.id = $1 AND (r.id = a.revision_id OR (r.base_version = a.version AND NOT EXISTS (
         SELECT FROM milk.activations h WHERE h.app_id = a.id AND h.revision_id = r.id)))
       ORDER BY p.last_seen_at DESC, p.message LIMIT 50`, [scope.appId]);
    return c.json(routes.problems.output.parse({ problems: rows.map(row => ({
      revisionId: row.revision_id, message: row.message, count: Number(row.count),
      lastSeenAt: row.last_seen_at.toISOString(),
      ...(row.file && { file: row.file }), ...(row.line && { line: row.line }),
    })) }));
  });
}
