import { readFile } from "node:fs/promises";
import type { Hono } from "hono";
import { FilesSchema, type Files } from "../../../../packages/core/src/index.js";
import { publicFile } from "./representations.js";
import { policy } from "./assets.js";
import { mime, opaqueResource } from "./static.js";

// The front page runs these starters with rows it keeps in memory. They are
// public source files, isolated like any app and never tied to an account.
const demos = new Set(["conges", "dejeuner", "stock", "comptoir"]);

export function registerDemos(app: Hono, origin: string) {
  // Four immutable starter bundles per build. Reuse the validated maps for
  // scripts and styles loaded concurrently with the example markup.
  const bundles = new Map<string, Promise<Files | undefined>>();
  async function bundle(slug: string) {
    if (!bundles.has(slug)) {
      bundles.set(slug, readFile("dist/starters/" + slug + ".json", "utf8")
        .then(text => FilesSchema.parse(JSON.parse(text)))
        .catch(() => { bundles.delete(slug); return undefined; }));
    }
    return bundles.get(slug);
  }
  app.get("/demo/:slug/:file", async c => {
    const { slug, file } = c.req.param();
    const type = mime(file);
    if (!demos.has(slug) || !type || !/^[a-z0-9-]+\.[a-z0-9]+$/.test(file)) return c.notFound();
    const source = await bundle(slug);
    const content = source && Object.hasOwn(source, "web/" + file) ? source["web/" + file] : undefined;
    if (content === undefined) return c.notFound();
    opaqueResource(c);
    c.header("Content-Security-Policy", policy(origin, origin + "/demo/" + slug + "/"));
    c.header("Content-Type", type);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Cache-Control", "public, no-cache");
    return publicFile(c, type, Buffer.from(content, "base64"));
  });
}
