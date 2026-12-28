import type { Memberships, Organization } from "./organizations.js";

export const organizationId = /^[a-zA-Z0-9_-]+$/;
export const organizationName = /^[^\p{C}\p{Zl}\p{Zp}]+$/u;
export const maxOrganizationName = 120;

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === "object" && !!value && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
}

function organization(item: unknown): Organization {
  if (record(item, ["id", "name", "isAdmin"]) && typeof item.id === "string" && organizationId.test(item.id)
    && typeof item.name === "string" && typeof item.isAdmin === "boolean") {
    const name = item.name.trim();
    if (name.length <= maxOrganizationName && organizationName.test(name)) return { id: item.id, name, isAdmin: item.isAdmin };
  }
  throw new Error("Invalid organization");
}

// The portal needs this one response on every authenticated page. Keep it
// independent of the full API bundle. Parity is checked against MembershipsSchema.
export function parseMemberships(value: unknown): Memberships {
  if (!record(value, ["organizations", "current", "destination", "loginProvider"]) ||
    !Array.isArray(value.organizations)) throw new Error("Invalid memberships");
  const organizations = value.organizations.map(organization);
  const { current, destination, loginProvider } = value;
  if (typeof current !== "string" || !organizations.some(org => org.id === current) ||
    (destination !== undefined && (typeof destination !== "string" || !organizations.some(org => org.id === destination))) ||
    (loginProvider !== undefined && loginProvider !== "google")) throw new Error("Invalid selection");
  return { organizations, current, ...(destination && { destination }), ...(loginProvider && { loginProvider }) };
}
