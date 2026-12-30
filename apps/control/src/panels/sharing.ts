import type { AppMember, Output } from "../../../../packages/core/src/index.js";

export type AccessSources = {
  organization?: boolean;
  visitors?: Output<"publicAccess"> | null;
  directory?: Output<"guests"> | null;
};

// A matching guest address is a separate identity. Only the two Milk grants
// can authorize opening the app as a member.
export function memberAccess(person: { email: string }, direct: AppMember["role"] | undefined, sources: AccessSources) {
  const { organization, visitors, directory } = sources;
  const guest = directory?.guests.some(g => g.email.toLowerCase() === person.email.toLowerCase());
  return {
    role: direct ?? (organization ? "viewer" : undefined),
    organization,
    visitor: visitors === undefined ? "unknown" : !visitors?.shareId ? "off" : visitors.passwordProtected ? "protected" : "public",
    guest: directory === undefined ? "unknown" : !guest ? "off" : directory?.ready ? "enabled" : "paused",
  } as const;
}

export function publishedLink(origin: string, app: { slug: string; version: number }) {
  return app.version > 0 ? origin + "/apps/" + encodeURIComponent(app.slug) : undefined;
}
