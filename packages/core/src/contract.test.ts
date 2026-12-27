import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ApiErrorSchema, ConnectSchema, DatabaseSchemaSchema, DemoConfigSchema,
  FilesSchema, ManifestSchema, MAX_FILE_BYTES, MAX_FILES, PortRequestSchema,
  PortResponseSchema, ReadySchema, routes, SeedSchema, validateFiles, type Input,
} from "./index.js";

const project: Input<"deploy"> = {
  manifest: {
    app: "mes-notes", frontend: "dist/", design: "DESIGN.md",
    services: { database: { schema: "milk/schema.yaml" } },
    connections: { crispy: { connector: "crispy@1", identity: "viewer", allow: ["crispy_find_tenders"] } },
  },
  source: { "milk.yaml": "YQ==" },
  assets: { "index.html": "Yg==", "empty.css": "" },
};

test("deployment requires safe paths, base64, entry files and consistent preview versions", () => {
  const schema = routes.deploy.input;
  assert.deepEqual(schema.parse(project), project);
  schema.parse({ ...project, version: 1, preview: true });
  for (const invalid of [
    { preview: true }, { version: 1 }, { preview: true, version: 0 },
    { source: {} }, { assets: {} }, { assets: { "index.html": "<html>" } },
  ]) assert.equal(schema.safeParse({ ...project, ...invalid }).success, false);
  for (const path of ["", "../outside", "/root", "a/./b", "a//b", "a\\b", "c:/x", "__proto__"]) {
    assert.equal(FilesSchema.safeParse({ [path]: "" }).success, false);
  }
  assert.throws(() => ManifestSchema.parse({ ...project.manifest, frontend: "../unsafe" }));
  assert.throws(() => ManifestSchema.parse({ ...project.manifest, app: "Not-A-Slug" }));
});

test("tree limits count decoded bytes including padding and cap file count", () => {
  const full = Buffer.alloc(MAX_FILE_BYTES).toString("base64");
  const three = { a: full, b: full, c: "YQ==" };
  assert.ok(validateFiles({ a: full, b: full }, "source"));
  assert.ok(!validateFiles(three, "source"));
  assert.ok(validateFiles(three, "assets"));
  assert.ok(!validateFiles({ a: Buffer.alloc(MAX_FILE_BYTES + 1).toString("base64") }, "assets"));
  const many = Object.fromEntries(Array.from({ length: MAX_FILES + 1 }, (_, i) => [i, ""]));
  assert.ok(!validateFiles(many, "source"));
});

test("generated columns are reserved in schemas and seeds", () => {
  const schema = (key: string) => ({ tables: { notes: { visibility: "personal", columns: { [key]: "text" } } } });
  DatabaseSchemaSchema.parse(schema("texte"));
  SeedSchema.parse({ notes: [{ texte: "Bonjour" }] });
  for (const key of ["id", "created_at", "user_id"]) {
    assert.throws(() => DatabaseSchemaSchema.parse(schema(key)));
    assert.throws(() => SeedSchema.parse({ notes: [{ [key]: "x" }] }));
  }
});

test("port handshake, strict operation arguments and response envelopes", () => {
  ReadySchema.parse({ type: "milk:ready", v: 1 });
  ConnectSchema.parse({ type: "milk:connect", v: 1 });
  assert.throws(() => ConnectSchema.parse({ type: "milk:connect", v: 2 }));
  const id = "1";
  PortRequestSchema.parse({ id, op: "auth.user", args: {} });
  PortRequestSchema.parse({ id, op: "db.query", args: {
    action: "update", table: "notes", values: { texte: "ok" }, filters: [{ column: "id", value: 1 }],
  } });
  PortRequestSchema.parse({ id, op: "connections.call", args: {
    alias: "crispy", tool: "crispy_find_tenders", input: { deadline_within_days: 7 },
  } });
  assert.throws(() => PortRequestSchema.parse({ id, op: "auth.user", args: { userId: "other" } }));
  assert.throws(() => PortRequestSchema.parse({ id, op: "db.query", args: { action: "sql" } }));
  PortResponseSchema.parse({ id, ok: true, data: [] });
  const failure = ApiErrorSchema.parse({ error: { code: "denied", message: "Denied" } });
  PortResponseSchema.parse({ id, ok: false, ...failure });
  assert.throws(() => PortResponseSchema.parse({ id, ok: true, ...failure }));
});

test("empty inventory, member permissions, transient credentials and safe demo defaults", () => {
  routes.apps.output.parse({ apps: [] });
  routes.inventory.output.parse({ apps: [] });
  routes.me.output.parse({ user: null, isAdmin: false });
  routes.grant.input.parse({ role: "editor" });
  assert.throws(() => routes.grant.input.parse({ role: "owner" }));
  assert.throws(() => routes.setMember.input.parse({}));
  assert.throws(() => routes.promote.input.parse({ version: -1 }));
  assert.throws(() => routes.rollback.input.parse({}));
  routes.discover.input.parse({ url: "https://example.org/tools" });
  for (const url of ["http://example.org", "https://user@example.org", "https://example.org/?x=y"]) {
    assert.throws(() => routes.discover.input.parse({ url }));
  }
  assert.throws(() => routes.registerConnector.output.parse({
    id: "demo@1", name: "Demo", tools: ["find"], token: "unexpected",
  }));
  assert.deepEqual(DemoConfigSchema.parse({}), { enabled: false });
  assert.throws(() => DemoConfigSchema.parse({ enabled: true }));
});

test("every exported route matches the public method and path table", async () => {
  const { readFile } = await import("node:fs/promises");
  const docs = await readFile("docs/contract.md", "utf8");
  const documented = docs.split("\n").filter((line) => /^\|\w+\|[A-Z]+ \//.test(line));
  assert.equal(documented.length, Object.keys(routes).length);
  for (const [operation, { method, path }] of Object.entries(routes)) {
    assert.ok(documented.some((line) => line.startsWith(`|${operation}|${method} ${path.slice(4)}|`)), operation);
  }
});
