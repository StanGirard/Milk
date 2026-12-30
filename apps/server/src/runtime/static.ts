import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { getSessionCookie } from "better-auth/cookies";
import type { Context, Hono } from "hono";
import { html } from "hono/html";
import type { Pool } from "pg";
import { routes } from "../../../../packages/core/src/index.js";
import { requireBrowser } from "../auth/http.js";
import { fail } from "./access.js";
import { linkPreviews } from "./link-preview.js";
import { encoding, publicFile } from "./representations.js";

const types = new Map(Object.entries({
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8", json: "application/json",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", avif: "image/avif", svg: "image/svg+xml", ico: "image/x-icon",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  mp3: "audio/mpeg", mp4: "video/mp4", webm: "video/webm", ogg: "audio/ogg",
  wasm: "application/wasm", csv: "text/csv; charset=utf-8",
  txt: "text/plain; charset=utf-8", md: "text/markdown; charset=utf-8",
}));

export function mime(path: string) {
  return types.get(/\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? "");
}

export function opaqueResource(c: Context) {
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Cross-Origin-Resource-Policy", "cross-origin");
  c.header("Access-Control-Allow-Credentials", undefined);
}

// Only fixed paths and allowlisted segments under the deployment root.
async function read(path: string) {
  try {
    if (await realpath(path) === resolve(path)) return await readFile(path);
  } catch {
    return;
  }
}

async function sendFile(c: Context, path: string, type = mime(path)) {
  const bytes = type && await read(path);
  if (!bytes) return c.notFound();
  c.header("Content-Type", type);
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Cache-Control", "public, no-cache");
  if (path === "dist/sdk.js" || path.startsWith("dist/registry/") || path.startsWith("examples/registry/")) {
    return publicFile(c, type, bytes);
  }
  return c.body(bytes);
}

// Link previews need absolute addresses, which only the server knows.
async function shell(c: Context, origin?: string, previews?: ReturnType<typeof linkPreviews>) {
  const response = await sendFile(c, "dist/web/index.html");
  if (!response.ok || !origin) return response;
  const slug = c.req.param("slug");
  if (previews && slug && c.req.path.startsWith("/apps/")) {
    const head = await previews.head(slug, c.req.param("revisionId") !== undefined);
    c.header("Cache-Control", "private, no-store");
    // Replace only our own built template, before inserting any app text.
    // Link bots often stop after the first few KB and do not execute the SPA.
    return c.body((await response.text())
      .replace(/\s*<meta (?:name|property)="(?:description|og:[^"]+|twitter:[^"]+)"[^>]*>/g, "")
      .replace(/\s*<title>[^<]*<\/title>/, "")
      .replace(/<meta charset="utf-8"\s*\/?>/, match => match + "\n    " + head));
  }
  const image = html`<meta property="og:image" content="${new URL(origin).origin}/preview.jpg" />`;
  return c.body((await response.text()).replace("</head>", () => image + "\n  </head>"));
}

// A credential is only a reason to use the usual portal shell. The API still
// authenticates it. The public document contains no request or session data.
async function home(c: Context, origin: string) {
  if (c.req.header("Authorization") !== undefined || getSessionCookie(c.req.raw)) return;
  const page = await read("dist/web/home.html");
  if (!page) return;
  const address = String(html`${new URL(origin).origin}`);
  const body = page.toString().replaceAll("__MILK_ORIGIN__", () => address);
  const type = "text/html; charset=utf-8";
  c.header("Content-Type", type);
  return publicFile(c, type, Buffer.from(body));
}

export function registerStatic(app: Hono, origin?: string, pool?: Pool, signup = false) {
  const previews = pool && origin ? linkPreviews(pool, new URL(origin).origin) : undefined;
  app.get(routes.publicCard.path, async c => {
    c.header("Cache-Control", "private, no-store");
    if (!origin || !previews) fail(404);
    requireBrowser(c, origin);
    const info = await previews.info(c.req.param("slug"));
    if (!info) fail(404);
    return c.json(info);
  });
  app.get("/share/:slug/:file", async c => {
    c.header("Cache-Control", "private, no-store");
    c.header("X-Content-Type-Options", "nosniff");
    const image = await previews?.image(c.req.param("slug"), c.req.param("file"));
    if (!image) return c.body(null, 404);
    c.header("Content-Type", image.mime);
    c.header("Content-Length", String(image.bytes.length));
    return c.body(image.bytes);
  });
  app.get("/sdk.js", c => {
    opaqueResource(c);
    return sendFile(c, "dist/sdk.js");
  });
  for (const file of ["milk-cli.tgz", "milk-vite.tgz"]) {
    app.get("/downloads/" + file, c => {
      c.header("Content-Disposition", 'attachment; filename="' + file + '"');
      return sendFile(c, "dist/" + file, "application/gzip");
    });
  }
  app.get("/r/:item", c => {
    const name = c.req.param("item");
    if (!/^[a-z0-9-]+\.json$/.test(name)) return c.notFound();
    return sendFile(c, "dist/registry/" + name);
  });
  app.get("/registry", c => c.redirect("/registry/", 308));
  app.get("/registry/*", c => {
    const path = new URL(c.req.url).pathname.slice("/registry/".length) || "index.html";
    if (path === "LICENSE") return sendFile(c, "examples/registry/LICENSE", "text/plain; charset=utf-8");
    if (!/^(index\.html|gallery\.(css|js)|src\/[a-z0-9-]+\.(js|css)|assets\/(?:[\w-]+\/)*[\w-]+\.(png|jpe?g|svg|webp|woff2?))$/.test(path)) {
      return c.notFound();
    }
    return sendFile(c, "examples/registry/" + path);
  });
  app.get("/assets/*", async c => {
    const path = new URL(c.req.url).pathname;
    if (!/^\/assets\/(?:[\w-]+\/)*[\w-]+\.[\w]+$/.test(path)) return c.notFound();
    const file = "dist/web" + path;
    const brotli = encoding(c.req.header("Accept-Encoding"), true);
    const packed = brotli ? await sendFile(c, file + ".br", mime(path)) : undefined;
    const response = packed?.ok ? packed : await sendFile(c, file);
    if (!response.ok) return response;
    if (packed?.ok) response.headers.set("Content-Encoding", "br");
    response.headers.set("Vary", "Accept-Encoding");
    // The build puts a hash of the content in every name.
    response.headers.set("Cache-Control", "public, max-age=31536000, immutable");
    return response;
  });
  app.get("/", async c => {
    const landing = signup && origin ? await home(c, origin) : undefined;
    const response = landing ?? await shell(c, origin, previews);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Vary", "Cookie, Authorization, Accept-Encoding");
    return response;
  });
  for (const path of ["/login", "/register", "/join", "/reset", "/members", "/tokens", "/connections", "/variables",
    "/acces/:slug", "/studio/:slug", "/apps/:slug", "/apps/:slug/preview/:revisionId"]) {
    app.get(path, c => shell(c, origin, previews));
    app.get(path + "/", c => shell(c, origin, previews));
  }
  app.get("/preview.jpg", c => sendFile(c, "dist/web/preview.jpg"));
}

// People who mistype an address get a page. Programs keep the JSON error.
export async function missingPage(c: Context) {
  if (c.req.method !== "GET" || !c.req.header("Accept")?.includes("text/html") ||
      /^\/(?:api|assets|demo|downloads|r|registry|share|_milk)\//.test(c.req.path)) return;
  // Reads the file itself, because sendFile() ends here when it is missing.
  const page = await read("dist/web/index.html");
  if (page) return c.html(page.toString(), 404, { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache" });
}
