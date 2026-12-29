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

// Carry only the public demo selection through sign-in. A link can open
// the form, but creating a project always requires an explicit submission.
export function demoTemplate(search: string) {
  const name = new URLSearchParams(search).get("modele");
  if (name === "conges" || name === "dejeuner" || name === "stock" || name === "comptoir" || name === "dossiers") return name;
}

export function demoQuery(search: string) {
  const name = demoTemplate(search);
  return name ? "?modele=" + name : "";
}
