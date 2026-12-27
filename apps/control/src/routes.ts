export type AppRoute =
  { panel: "studio"; slug: string } | { panel: "player"; slug: string; previewRevisionId?: string };

export function appRoute(path: string): AppRoute | undefined {
  const match = /^\/(studio|apps)\/([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?:\/preview\/([^/]+))?$/.exec(path);
  if (!match) return;
  const [, area, slug, revision] = match;
  if (slug.length > 63) return;
  if (area === "studio") return revision ? undefined : { panel: "studio", slug };
  if (!revision) return { panel: "player", slug };
  try {
    return { panel: "player", slug, previewRevisionId: decodeURIComponent(revision) };
  } catch {
    // A malformed preview must never fall through to production.
    return;
  }
}
