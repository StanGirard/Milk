import { readFile } from "node:fs/promises";
import type { Hono } from "hono";
import { FilesSchema } from "../../../../packages/core/src/index.js";
import { policy } from "./assets.js";
import { mime, opaqueResource } from "./static.js";

// The front page runs these starters with rows it keeps in memory. They are
// public source files, isolated like any app and never tied to an account.
const demos = new Set(["conges", "dejeuner", "stock", "comptoir"]);

export function registerDemos(app: Hono, origin: string) {
  app.get("/demo/:slug/:file", async c => {
    const { slug, file } = c.req.param();
    const type = mime(file);
    if (!demos.has(slug) || !type || !/^[a-z0-9-]+\.[a-z0-9]+$/.test(file)) return c.notFound();
    const source = await readFile("dist/starters/" + slug + ".json", "utf8")
      .then(text => FilesSchema.parse(JSON.parse(text)), () => undefined);
    const content = source && Object.hasOwn(source, "web/" + file) ? source["web/" + file] : undefined;
    if (content === undefined) return c.notFound();
    opaqueResource(c);
    c.header("Content-Security-Policy", policy(origin, origin + "/demo/" + slug + "/"));
    c.header("Content-Type", type);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Cache-Control", "public, no-cache");
    return c.body(Buffer.from(content, "base64"));
  });
}
