import { createHash } from "node:crypto";
import { Parser } from "htmlparser2";
import type { Pool } from "pg";
import { SlugSchema, type Output } from "../../../../packages/core/src/index.js";
import { cover, maxCoverEncoded } from "../publisher/cover.js";
import { selectPublic } from "./public.js";

type Image = NonNullable<ReturnType<typeof cover>>;
type PublicApp = Awaited<ReturnType<typeof selectPublic>>;
type Card = { cover?: boolean; title: string; description: string; color?: string; image?: Image };
type Preview = Card & { file: string; version: number; png?: Promise<Buffer<ArrayBuffer>> };

function compact(value: string | undefined, limit: number) {
  const clean = (value ?? "").replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069\s]+/gu, " ").trim();
  const chars = Array.from(clean);
  return chars.length <= limit ? clean : chars.slice(0, limit - 1).join("").trimEnd() + "…";
}

function localImage(value?: string) {
  const path = value?.trim().replace(/^\.?\//, "");
  return path && path.length <= 240 && /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(?:png|webp)$/.test(path) ? path : undefined;
}

// Only the already-public HTML is eligible. No JavaScript, runtime calls,
// remote images, custom URLs or private manifest descriptions.
export function readHead(html: string, name: string) {
  const tags = new Map<string, string>();
  let readingTitle = false, title = "";
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (tag === "body" || tag === "template") return parser.pause();
      if (tag === "title" && !title) readingTitle = true;
      if (tag !== "meta" || !attrs.content) return;
      const key = (attrs.property || attrs.name || "").toLowerCase();
      if (key && !tags.has(key)) tags.set(key, attrs.content);
    },
    ontext(text) {
      if (readingTitle) title += text;
    },
    onclosetag(tag) {
      if (tag === "title") readingTitle = false;
      if (tag === "head") parser.pause();
    },
  });
  parser.end(html);
  const color = tags.get("theme-color");
  const heading = compact(tags.get("og:title") || tags.get("twitter:title") || title, 110);
  return {
    title: heading || compact(name, 110),
    description: compact(tags.get("og:description") || tags.get("twitter:description") || tags.get("description"), 220),
    color: color && /^#[\da-f]{6}$/i.test(color) ? color : undefined,
    path: localImage(tags.get("og:image")) ?? localImage(tags.get("twitter:image")),
  };
}

async function readCard(pool: Pool, app: PublicApp): Promise<Card> {
  const revision = [app.scope.appId, app.scope.revisionId];
  const { rows: [row] } = await pool.query<{ head: string }>(
    `select left(assets->>'index.html',65536) as head from milk.revisions where app_id=$1 and id=$2`, revision);
  const { path, ...meta } = readHead(Buffer.from(row?.head ?? "", "base64").toString("utf8"), app.name);
  const paths = [...new Set([...(path ? [path] : []), "milk-share.png", "milk-share.webp", "milk-cover.png", "milk-cover.webp"])];
  // Bound both the number of lookups and their payload. Never serve a user
  // supplied path directly and never decompress uploaded pixels.
  const { rows } = await pool.query<{ path: string; bytes: string | null }>(
    `select path, left(r.assets->>path, ${maxCoverEncoded + 1}) as bytes
     from milk.revisions r cross join unnest($3::text[]) with ordinality as files(path, priority)
     where r.app_id=$1 and r.id=$2 order by priority`, [...revision, paths]);
  for (const { path, bytes } of rows) {
    if (!bytes) continue;
    const image = cover(path.endsWith(".png") ? { png: bytes, webp: null } : { png: null, webp: bytes });
    if (image) return { ...meta, image, cover: path === "milk-cover.png" || path === "milk-cover.webp" };
  }
  return meta;
}

function escape(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function metadata(origin: string, slug: string, card?: Preview) {
  const title = escape(card?.title || (SlugSchema.safeParse(slug).success ? slug : "Application"));
  const description = escape(card?.description || (card ? "Ouvrir " + card.title + "." : "Ouvrez ce lien pour accéder à l’application."));
  const tags = [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    '<meta property="og:type" content="website" />',
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
  ];
  if (!card) {
    tags.push('<meta name="robots" content="noindex, noarchive, nosnippet" />', '<meta name="twitter:card" content="summary" />');
  } else {
    const url = escape(origin + "/apps/" + slug);
    const image = escape(origin + "/share/" + slug + "/" + card.file);
    tags.push(`<meta property="og:url" content="${url}" />`,
      `<meta property="og:image" content="${image}" />`,
      `<meta property="og:image:type" content="${card.image?.mime ?? "image/png"}" />`,
      `<meta property="og:image:alt" content="${title}" />`,
      '<meta name="twitter:card" content="summary_large_image" />',
      `<meta name="twitter:image" content="${image}" />`,
      `<meta name="twitter:image:alt" content="${title}" />`);
    if (!card.image || card.image.mime === "image/png") {
      tags.push(`<meta property="og:image:width" content="${card.image?.bytes.readUInt32BE(16) ?? 1200}" />`,
        `<meta property="og:image:height" content="${card.image?.bytes.readUInt32BE(20) ?? 630}" />`);
    }
  }
  return tags.join("\n    ");
}

export function linkPreviews(pool: Pool, origin: string) {
  // At most 24 immutable cards. On every request, including cache hits, use
  // an anonymous visitor with no password proof, cookies or member identity.
  const cache = new Map<string, Promise<Preview>>();
  async function current(slug: string, requested?: string) {
    const app = await selectPublic(pool, slug);
    const { revisionId, publicShare } = app.scope;
    const key = createHash("sha256").update(`v1:${publicShare}:${revisionId}:${app.version}`).digest("hex").slice(0, 32);
    if (requested && requested !== key + ".png" && requested !== key + ".webp") return;
    let pending = cache.get(key);
    if (!pending) {
      pending = readCard(pool, app).then(card => ({
        ...card, version: app.version, file: key + (card.image?.mime === "image/webp" ? ".webp" : ".png"),
      }));
      pending.catch(() => { if (cache.get(key) === pending) cache.delete(key); });
      if (cache.size >= 24) cache.delete(cache.keys().next().value!);
    } else cache.delete(key);
    cache.set(key, pending);
    return pending;
  }
  return {
    async info(slug: string): Promise<Output<"publicCard"> | undefined> {
      const card = await current(slug).catch(() => undefined);
      if (!card) return;
      const { title, version, file } = card;
      return { slug, version, title, description: card.description || "Ouvrir " + title + ".", file,
        artwork: !card.image ? "generated" : card.cover ? "cover" : "custom" };
    },
    async head(slug: string, draft: boolean) {
      const card = draft ? undefined : await current(slug).catch(() => undefined);
      return metadata(origin, slug, card);
    },
    async image(slug: string, file: string): Promise<Image | undefined> {
      if (!/^[\da-f]{32}\.(?:png|webp)$/.test(file)) return;
      const card = await current(slug, file).catch(() => undefined);
      if (!card || card.file !== file) return;
      if (card.image) return card.image;
      card.png ??= import("./share-card.js").then(({ renderCard }) => renderCard(slug, card)).then(bytes => Buffer.from(bytes));
      try {
        return { mime: "image/png", bytes: await card.png };
      } catch {
        delete card.png;
        return;
      }
    },
  };
}
