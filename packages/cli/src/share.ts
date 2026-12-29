import { routes, SlugSchema } from "../../core/src/index.js";
import { appUrl, request } from "./api.js";
import { CliError, fail } from "./errors.js";
import { manifestFrom } from "./project.js";
import { currentOrigin } from "./workflow.js";

async function anonymous(url: string, method: "HEAD" | "GET") {
  return fetch(url, { method, redirect: "error", credentials: "omit", signal: AbortSignal.timeout(15000) });
}

// Read the live audience as a member, then inspect exactly what a messaging
// client gets without an access token or a password cookie. Never change ACLs.
export async function share(value?: string) {
  const origin = currentOrigin();
  const target = !value || SlugSchema.safeParse(value).success ? undefined : appUrl(value);
  if (target?.previewId) fail("DRAFT_ONLY", "A draft is private. Share a live app slug after publication.");
  if (target && target.origin !== origin) fail("WRONG_SERVER", "Choose a live app on the current Milk server.");
  const slug = target?.slug ?? value ?? manifestFrom().app;
  if (!SlugSchema.safeParse(slug).success) fail("INVALID_URL", "Expected an app slug or live app URL.");
  const { version, public: open, passwordProtected } = await request(origin, "detail", {}, slug);
  if (!version) fail("DRAFT_ONLY", "This app has no published version.");
  const info = { slug, version, url: origin + "/apps/" + slug, settings: origin + "/studio/" + slug + "#acces" };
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
    return { ...info, access: "public", card: { title, description, artwork, image },
      next: "Share the live URL. Messaging services may cache older cards." };
  } catch (reason) {
    if (reason instanceof CliError) throw reason;
    fail("CARD_UNAVAILABLE", "Cannot verify the public link preview. Check " + info.settings);
  }
}
