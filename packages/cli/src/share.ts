import { routes, SlugSchema } from "../../core/src/index.js";
import { appUrl, request } from "./api.js";
import { CliError, fail } from "./errors.js";
import { manifestFrom } from "./project.js";
import { currentOrigin } from "./workflow.js";

async function anonymous(url: string, method: "HEAD" | "GET") {
  return fetch(url, { method, redirect: "error", credentials: "omit", signal: AbortSignal.timeout(15000) });
}

async function targetApp(origin: string, value?: string): Promise<{ slug: string; alias?: string }> {
  if (value === undefined) return { slug: manifestFrom().app };
  if (SlugSchema.safeParse(value).success) return { slug: value };
  // The token is always sent to the configured server. Do not visit an
  // arbitrary input URL, follow redirects or pass user query strings on.
  const alias = /^https:\/\/([a-z0-9.-]{1,247})\/?$/i.exec(value);
  if (alias) {
    const host = alias[1].toLowerCase();
    const { slug } = await request(origin, "resolveAppLink", { host });
    return { slug, alias: "https://" + host };
  }
  const central = /^(https?:\/\/[^?#\s]+\/apps\/[a-z0-9-]+\/?)(?:\?(?:v=[1-9]\d{0,14}|visiteur))?#?$/.exec(value);
  const target = appUrl(central?.[1] ?? value);
  if (target.previewId) fail("DRAFT_ONLY", "A draft is private. Share a live app slug after publication.");
  if (target.origin !== origin) fail("WRONG_SERVER", "Choose a live app on the current Milk server.");
  return { slug: target.slug };
}

// Read the live audience as a member, then inspect exactly what a messaging
// client gets without an access token or a password cookie. Never change ACLs.
export async function share(value?: string) {
  const origin = currentOrigin();
  const { slug, alias } = await targetApp(origin, value);
  if (!SlugSchema.safeParse(slug).success) fail("INVALID_URL", "Expected an app slug or live app URL.");
  const { version, public: open, passwordProtected } = await request(origin, "detail", {}, slug);
  if (!version) fail("DRAFT_ONLY", "This app has no published version.");
  const info = { slug, version, alias, url: origin + "/apps/" + slug, settings: origin + "/studio/" + slug + "#acces" };
  if (!open || passwordProtected) {
    return { ...info, access: passwordProtected ? "password" : "private", card: null,
      next: "A private or password-protected link only reveals its slug. Access is unchanged." };
  }
  try {
    const response = await anonymous(origin + routes.publicCard.path.replace(":slug", slug), "GET");
    if (!response.ok) fail("CARD_UNAVAILABLE", "Cannot read the public link preview. Check " + info.settings);
    const data = routes.publicCard.output.parse(await response.json());
    if (data.version !== version || data.slug !== slug) fail("VERSION_CONFLICT", "The public version changed. Check again.");
    const image = origin + "/share/" + slug + "/" + data.file;
    const picture = await anonymous(image, "HEAD");
    const type = "image/" + data.file.split(".")[1];
    if (!picture.ok || picture.headers.get("content-type") !== type || !(Number(picture.headers.get("content-length")) > 0)) {
      fail("IMAGE_UNAVAILABLE", "Cannot verify the public preview image. Check " + info.settings);
    }
    const { title, description, artwork } = data;
    return { ...info, access: "public", freshUrl: info.url + "?v=" + version, card: { title, description, artwork, image },
      next: "If a messenger caches an older image, share the fresh link. Both links always open the live app." };
  } catch (reason) {
    if (reason instanceof CliError) throw reason;
    fail("CARD_UNAVAILABLE", "Cannot verify the public link preview. Check " + info.settings);
  }
}
