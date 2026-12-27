import type { Context } from "hono";

// Read only after requireActor/requireAdmin. Legacy integrations have one workspace.
export function organization(c: Context): string {
  return c.get("milkOrganizationId") ?? "default";
}
