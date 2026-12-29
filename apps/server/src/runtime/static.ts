import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { Context, Hono } from "hono";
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
async function shell(c: Context, origin?: string) {
  const response = await sendFile(c, "dist/web/index.html");
  if (!response.ok || !origin) return response;
  const image = `<meta property="og:image" content="${new URL(origin).origin}/preview.jpg" />`;
  return c.body((await response.text()).replace("</head>", () => image + "\n  </head>"));
}

export function registerStatic(app: Hono, origin?: string) {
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
  for (const path of ["/", "/login", "/register", "/join", "/reset", "/members", "/tokens", "/connections", "/variables",
    "/acces/:slug", "/studio/:slug", "/apps/:slug", "/apps/:slug/preview/:revisionId"]) {
    app.get(path, c => shell(c, origin));
    if (path !== "/") app.get(path + "/", c => shell(c, origin));
  }
  app.get("/preview.jpg", c => sendFile(c, "dist/web/preview.jpg"));
}

// People who mistype an address get a page. Programs keep the JSON error.
export async function missingPage(c: Context) {
  if (c.req.method !== "GET" || !c.req.header("Accept")?.includes("text/html") ||
      /^\/(?:api|assets|demo|downloads|r|registry|_milk)\//.test(c.req.path)) return;
  // Reads the file itself, because sendFile() ends here when it is missing.
  const page = await read("dist/web/index.html");
  if (page) return c.html(page.toString(), 404, { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache" });
}
