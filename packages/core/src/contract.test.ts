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

test("record and JSON boundaries return structured errors instead of discarding keys", () => {
  const proto = { ["__proto__"]: "lost" };
  const nested = { payload: [{ child: proto }] };
  const column = { visibility: "personal", columns: { texte: "text" } };
  const call = { alias: "demo", tool: "lookup", input: nested };
  const db = { table: "notes", action: "insert" };
  const invalid = [
    FilesSchema.safeParse({ ["__proto__"]: "YQ==" }),
    ManifestSchema.safeParse({ ...project.manifest, connections: proto }),
    DatabaseSchemaSchema.safeParse({ tables: { ["__proto__"]: column } }),
    DatabaseSchemaSchema.safeParse({ tables: { notes: { ...column, columns: proto } } }),
    SeedSchema.safeParse({ ["__proto__"]: [] }),
    SeedSchema.safeParse({ notes: [proto] }),
    SeedSchema.safeParse({ notes: [nested] }),
    routes.connect.input.safeParse({ credentials: { key: "value", ...proto } }),
    routes.discover.output.safeParse({ tools: [{ name: "find", inputSchema: nested }] }),
    routes.data.output.safeParse({ rows: [nested] }),
    PortRequestSchema.safeParse({ id: "1", op: "connections.call", args: call }),
    PortRequestSchema.safeParse({ id: "1", op: "connections.call", args: { ...call, input: proto } }),
    PortRequestSchema.safeParse({ id: "1", op: "db.query", args: { ...db, values: [nested] } }),
    PortRequestSchema.safeParse({ id: "1", op: "db.query", args: {
      ...db, filters: [{ column: "texte", value: nested }],
    } }),
    PortResponseSchema.safeParse({ id: "1", ok: true, data: [nested] }),
  ];
  for (const result of invalid) {
    assert.equal(result.success, false);
    assert.ok(result.error.issues.length > 0);
  }
});

test("non-JSON port data fails validation without throwing or dropping shared children", () => {
  const parse = (data: unknown) => PortResponseSchema.safeParse({ id: "1", ok: true, data });
  const shared = { ok: true };
  assert.ok(parse([shared, shared]).success);
  const cycle: unknown[] = [];
  cycle.push(cycle);
  let deep: unknown = { ["__proto__"]: false };
  for (let i = 0; i < 10000; i++) deep = [deep];
  for (const value of [cycle, deep, new Date(), undefined, Infinity, new Array(2), { x: undefined }]) {
    assert.equal(parse(value).success, false);
  }
});

test("only connection aliases and tool names reserve then", () => {
  const recipe = { connector: "demo@1", identity: "viewer", allow: ["lookup"] };
  const manifest = (connections: object) => ManifestSchema.safeParse({ ...project.manifest, connections });
  assert.equal(manifest({ then: recipe }).success, false);
  assert.equal(manifest({ demo: { ...recipe, allow: ["then"] } }).success, false);
  for (const args of [{ alias: "then", tool: "lookup" }, { alias: "demo", tool: "then" }]) {
    assert.equal(PortRequestSchema.safeParse({
      id: "1", op: "connections.call", args: { ...args, input: {} },
    }).success, false);
  }
  assert.equal(routes.registerConnector.input.safeParse({
    id: "demo@1", name: "Demo", url: "https://example.org", tools: ["then"],
  }).success, false);
  assert.equal(routes.discover.output.safeParse({ tools: [{ name: "then", inputSchema: {} }] }).success, false);
  DatabaseSchemaSchema.parse({ tables: { then: { visibility: "team", columns: { then: "json" } } } });
  routes.connect.input.parse({ credentials: { then: "value" } });
  const seed = { then: [{ then: { then: [1, null, true, "ok"] } }] };
  assert.deepEqual(SeedSchema.parse(seed), seed);
});

test("port validation visits shared subtrees once and budgets each serialized occurrence", () => {
  let reads = 0;
  let graph: unknown = { get leaf() { reads++; return 1; } };
  for (let i = 0; i < 15; i++) graph = [graph, graph];

  const request = (args: object) => PortRequestSchema.safeParse({ id: "1", op: "db.query", args });
  const validate = () => {
    const row = { payload: graph };
    const filter = { column: "x", value: graph };
    return [
      PortResponseSchema.safeParse({ id: "1", ok: true, data: graph }),
      PortRequestSchema.safeParse({ id: "1", op: "connections.call", args: {
        alias: "demo", tool: "lookup", input: { first: graph, second: graph },
      } }),
      request({ table: "notes", action: "insert", values: [row, row] }),
      request({ table: "notes", action: "select", filters: [filter, filter] }),
    ];
  };
  for (const result of validate()) assert.ok(result.success);
  assert.equal(reads, 4);

  // The same graph is small in memory but exponentially large on the wire.
  for (let i = 0; i < 30; i++) graph = { left: graph, right: graph };
  for (const result of validate()) assert.equal(result.success, false);
  assert.equal(reads, 8);
});

test("port size accounting includes UTF-8, escapes, keys and punctuation across shared rows", () => {
  const parse = (data: unknown) => PortResponseSchema.safeParse({ id: "1", ok: true, data });
  const row = { "é": 'a"b' };
  const count = 1024;
  const rows = Array(count).fill(row);
  // Grow one shared string to hit the exact byte boundary without expanding the graph.
  const limit = 10 * 1024 * 1024;
  const bytesPerRow = Buffer.byteLength(JSON.stringify(row)) + 1;
  row["é"] += "x".repeat(limit / count - bytesPerRow - 1);
  const padding = "x".repeat(count - 4);
  assert.ok(parse([...rows, padding]).success);
  assert.equal(parse([...rows, padding + "x"]).success, false);
  assert.equal(PortRequestSchema.safeParse({ id: "1", op: "db.query", args: {
    table: "notes", action: "insert", values: [...rows, row],
  } }).success, false);
});

test("password changes require two distinct credentials and no actor or session options", () => {
  const schema = routes.changePassword.input;
  const input = { currentPassword: "a".repeat(8), newPassword: "b".repeat(128) };
  assert.ok(schema.safeParse(input).success);
  for (const invalid of [
    { currentPassword: "" }, { newPassword: "b".repeat(7) }, { newPassword: "b".repeat(129) },
    { newPassword: input.currentPassword }, { newPassword: "ａ".repeat(8) },
    { userId: "other" }, { revokeOtherSessions: false },
  ]) assert.equal(schema.safeParse({ ...input, ...invalid }).success, false);
});
