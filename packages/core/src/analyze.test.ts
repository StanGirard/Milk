import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, blockers } from "./analyze.js";
import type { Files, Manifest } from "./project.js";

function inspect(page: string, extra: Files = {}) {
  const manifest: Manifest = { app: "acme", frontend: "dist/" };
  const assets = Object.fromEntries(Object.entries({ "index.html": page, ...extra }).map(([p, s]) => [p, Buffer.from(s).toString("base64")]));
  return analyze({ assets, manifest }, { tables: { orders: { visibility: "team", columns: { total: "number" } } } });
}

test("connected components validate measurements, projections and storage before rendering", () => {
  const sdk = '<script src="/sdk.js"></script>\n';
  const ok = [
    '<milk-metric table="orders" operation="count"></milk-metric>',
    '<milk-metric table="orders" operation="sum" period="7d" column="total" compare></milk-metric>',
    '<milk-trend table="orders" column="total" period="30d" operation="avg" live></milk-trend>',
    '<milk-table table="orders" detail="auto"></milk-table>',
    '<milk-table table="orders" columns="id,total" labels="Réf.|Total" page-size="25"></milk-table>',
  ];
  assert.deepEqual(inspect(sdk + ok.join("")), []);
  for (const [html, code] of [
    ['<milk-metric table="orders" operation="count" column="total">', "INVALID_METRIC"],
    ['<milk-metric table="orders" operation="sum" column="total" compare>', "INVALID_METRIC"],
    ['<milk-metric table="orders" column="total">', "INVALID_METRIC"],
    ['<milk-trend table="orders" column="total" period="7d" points="10">', "INVALID_TREND"],
    ['<milk-table table="orders" columns="total,total">', "INVALID_TABLE"],
    ['<milk-table table="orders" detail="cost">', "INVALID_TABLE"],
    ['<milk-table table="orders" columns="user_id">', "INVALID_TABLE"],
    ['<milk-documents upload>', "INVALID_DOCUMENTS"],
  ]) {
    const error = inspect(sdk + html)[0];
    assert.deepEqual([error.code, error.line, error.severity], [code, 2, "error"]);
  }
});

test("walks reachable static imports once, with browser-relative resolution and accurate lines", () => {
  const findings = inspect('<script type="module" src="./js/a.js?v=1"></script>', {
    "js/a.js": 'export * from "../b.js";\nimport "./gone.js";',
    "b.js": 'import "./js/a.js"\nconst n = ;',
    "unused.js": "const =",
  });
  assert.deepEqual(findings.map(d => [d.file, d.line, d.code]), [
    ["dist/js/a.js", 2, "MISSING_ASSET"], ["dist/b.js", 2, "JS_SYNTAX"],
  ]);
  assert.match(blockers(findings), /dist\/b\.js:2.*JS_SYNTAX/);
  assert.deepEqual(inspect('<script type="module" src="m.js"></script>', { "m.js": 'import "./a.js"', "a.js": 'import "./m.js"' }), []);
  assert.equal(inspect("<div>\n<script>\nconst a = ;</script>")[0]?.line, 3);
  assert.equal(inspect('<script src="/app.js"></script>')[0]?.code, "ABSOLUTE_PATH");
  assert.equal(inspect('<script src="https://cdn.example/a.js?private=abc"></script>')[0]?.message.includes("private"), false);
});

test("ignores inert markup, comments and non-JS script types, never evaluates user code", () => {
  assert.deepEqual(inspect(
    '<!-- <script src="evil.js"></script> --><script type="application/json">{</script>' +
    '<template><script src="template.js"></script></template><script nomodule src="old.js"></script>' +
    '<script type="module">/* import "./no.js" */ throw new Error("never run")</script>'), []);
  assert.equal(inspect('<script type="module">import x from "react"</script>')[0]?.code, "BARE_IMPORT");
  assert.deepEqual(inspect('<script type=importmap>{"imports":{"x":"./x.js"}}</script><script type=module>import "x"</script>', { "x.js": "export {}" }), []);
});

test("schema and sandbox checks are actionable warnings, bounded and never hide blocking errors", () => {
  const findings = inspect('<input name="item"><script type=module>\n' +
    'await window.milk.from("orders").select("total,cost").eq("id","abc");\n' +
    'milk.from("other").insert({text:1}); milk.from("orders").update({user_id:"abc"});\n' +
    'fetch("https://example.test/");localStorage.getItem("value");</script>');
  assert.deepEqual(findings.map(d => d.code).sort(), [
    "BLOCKED_FETCH", "BROWSER_STORAGE", "FIELD_NAME", "MISSING_SDK", "UNKNOWN_COLUMN", "UNKNOWN_COLUMN", "UNKNOWN_TABLE",
  ]);
  assert.equal(blockers(findings), "");
  const many = inspect('<img src="a.png">\n'.repeat(100) + '<script src="gone.js"></script>');
  assert.equal(many.length, 32);
  assert.equal(many[0].severity, "error");
});

test("warns about sandbox-incompatible controls at authoring time without flagging ordinary buttons", () => {
  const page = '<form onsubmit="save()"><a href="#here">Here</a></form>\n<script type=module>\n' +
    'form.onsubmit = save;\nform.addEventListener("submit", save);\nnavigator.clipboard.writeText("a");\n' +
    'window.confirm("save?");\nlocation.reload();\nnew Worker("worker.js");\n</script>';
  const items = inspect(page);
  assert.deepEqual(items.map(item => [item.code, item.line]), [
    ["BLOCKED_FORM", 1], ["BLOCKED_FORM", 3], ["BLOCKED_FORM", 4], ["BLOCKED_CLIPBOARD", 5],
    ["BLOCKED_DIALOG", 6], ["BLOCKED_NAVIGATION", 7], ["BLOCKED_WORKER", 8],
  ]);
  assert.equal(blockers(items), "");
  assert.deepEqual(inspect('<button type=button>Save</button><script>button.onclick = () => form.reportValidity() && save()</script>'), []);
});

test("catches mismatched imports and re-exports with accurate positions, without guessing at star exports", () => {
  const entry = '<script type=module>\nimport { value as v } from "./public.js";\nimport main, {\n  button\n} from "./ui.js";</script>';
  const items = inspect(entry, {
    "public.js": 'export { missing as value } from "./ui.js";',
    "ui.js": "export const total = 3;",
  });
  assert.deepEqual(items.map(item => [item.file, item.line, item.code]), [
    ["dist/index.html", 3, "MISSING_EXPORT"], ["dist/index.html", 4, "MISSING_EXPORT"],
    ["dist/public.js", 1, "MISSING_EXPORT"],
  ]);
  assert.match(blockers(items), /default export/);
  assert.match(blockers(items), /named export "button"/);
  assert.deepEqual(inspect(entry, {
    "public.js": 'export * from "./ui.js";',
    "ui.js": 'export default class {}\nexport const { named: [button], value = 2 } = obj;',
  }), []);
  assert.deepEqual(inspect(entry, {
    "public.js": 'export * as value from "./ui.js";',
    "ui.js": "export function button() {} export {button as default};",
  }), []);
  assert.deepEqual(inspect('<script type="module">import x from "./via.js";</script>', {
    "via.js": 'export * from "./inner.js"', "inner.js": 'export default 1',
  }).map(item => item.code), ["MISSING_EXPORT"]);
});

test("explains unsupported calls and invalid analytics, writes and permissions to the author", () => {
  const findings = inspect('<script src="/sdk.js"></script><script type=module>\n' +
    'await milk.from("orders").delete();\n' +
    'await milk.from("orders");\n' +
    'await milk.from("orders").insert([{total:"42"}]);\n' +
    'await milk.from("orders").select().range(0,1000);\n' +
    'await milk.from("orders").select().filter("total",42);\n' +
    'await milk.from("orders").aggregate({sum:{op:"sum",column:"value"}},{groupBy:"month"});\n' +
    'await milk.auth.login();\n' +
    'await milk.connections.photos.list();\n' +
    'await milk.from("orders").update({total: 15}).eq("id","abc").single();\n' +
    'const pending = milk.from("orders").delete(); await pending.eq("id","abc");</script>');
  assert.deepEqual(findings.map(d => [d.line, d.code]), [
    [2, "MISSING_FILTER"], [3, "MISSING_QUERY"], [4, "COLUMN_TYPE"], [5, "INVALID_RANGE"],
    [6, "SDK_METHOD"], [7, "UNKNOWN_COLUMN"], [7, "UNKNOWN_COLUMN"], [8, "SDK_METHOD"], [9, "UNDECLARED_TOOL"],
  ]);
  assert.equal(blockers(findings), "");
});

test("blocking scripts cannot call the SDK before it executes, callbacks and modules may load later", () => {
  const sdk = '<script src="/sdk.js"></script>';
  const call = 'window.milk.auth.getUser()';
  assert.match(blockers(inspect("<script>" + call + "</script>" + sdk)), /SDK_ORDER/);
  assert.match(blockers(inspect('<script defer src="/sdk.js"></script><script src="run.js"></script>', { "run.js": call })), /SDK_ORDER/);
  assert.deepEqual(inspect('<script type="module">' + call + "</script>" + sdk), []);
  assert.deepEqual(inspect("<script>addEventListener('load', () => " + call + ")</script>" + sdk), []);
  assert.deepEqual(inspect(sdk + "<script>" + call + "</script>"), []);
  assert.deepEqual(inspect("<script>const milk = {}; milk.other()</script>" + sdk), []);
  assert.deepEqual(inspect('<script src="/sdk.js" defer></script><script defer src="a.js"></script>', { "a.js": call }), []);
  assert.equal(inspect('<script async src="/sdk.js"></script><script>' + call + "</script>")[0]?.severity, "warning");
});

test("import maps preserve checks for unaliased modules, mapped packages and scoped paths", () => {
  const main = '<script type=module>import { missing } from "./mod.js"</script>';
  const files = { "mod.js": "export const other = 1", "good.js": "export const missing = 1" };
  const page = (map: object) => '<script type=importmap>' + JSON.stringify(map) + '</script>';
  assert.match(blockers(inspect(page({}) + main, files)), /MISSING_EXPORT/);
  assert.match(blockers(inspect(page({ imports: { dep: "./mod.js" } }) + main.replace("./mod.js", "dep"), files)), /MISSING_EXPORT/);
  assert.match(blockers(inspect(page({}) + main.replace("./mod.js", "unknown"), files)), /BARE_IMPORT/);
  assert.deepEqual(inspect(page({ imports: { "./mod.js": "./good.js" } }) + main, files), []);
  assert.deepEqual(inspect(page({ imports: { dep: "./mod.js" }, scopes: { "./nested/": { dep: "./good.js" } } }) +
    '<script type=module src="nested/main.js"></script>', { ...files, "nested/main.js": 'import { missing } from "dep"' }), []);
  assert.match(blockers(inspect('<script type=importmap>[</script>')), /INVALID_IMPORT_MAP/);
});

test("report tables block known browser mutations and keep reads available", () => {
  const manifest: Manifest = { app: "acme", frontend: "dist/" };
  const schema = { tables: { history: { visibility: "report", columns: { minor: "number" } } } } as const;
  const scan = (operation: string) => {
    const source = '<script src="/sdk.js"></script><script>milk.from("history").' + operation + '</script>';
    return analyze({ assets: { "index.html": Buffer.from(source).toString("base64") }, manifest }, schema);
  };
  for (const write of ['update({ minor: 2 }).eq("minor", 1)', 'insert({ minor: 2 })',
    'delete().eq("minor", 1)', 'increment("minor", 2, { id: "x" })']) {
    assert.match(blockers(scan(write)), /READ_ONLY_REPORT/);
  }
  assert.equal(blockers(scan("select()")), "");
  const risky = scan('select().order("created_at", { ascending: false }).limit(1)');
  assert.deepEqual(risky.map(d => [d.code, d.severity]), [["REPORT_PAGING", "warning"]]);
  assert.match(risky[0].message, /range\(0, 0\)/);
  assert.deepEqual(scan('select().eq("user_id", "job/sales").order("created_at", { ascending: false }).range(0, 0)'), []);
});

test("increments check literal appended rows against the destination schema", () => {
  const schema = { tables: {
    items: { visibility: "team", columns: { quantity: "number", name: "text" } },
    movements: { visibility: "personal", columns: { change: "number", label: "text" } },
    reports: { visibility: "report", columns: { change: "number" } },
  } } as const;
  const scan = (append: string, source = '"items"', column = "quantity") => {
    const code = '<script src="/sdk.js"></script><script>\n' +
      'milk.from(' + source + ').increment("' + column + '", -1, { id, append: ' + append + ' }).select("quantity");</script>';
    return analyze({ assets: { "index.html": Buffer.from(code).toString("base64") },
      manifest: { app: "acme", frontend: "web" } }, schema);
  };
  assert.deepEqual(scan('{table:"movements", values:{ change:-1, label:null }}'), []);
  assert.deepEqual(scan('{table:target, values:{ change:delta }}'), []);
  assert.deepEqual(scan('{table:"reports", ...destination}'), []);
  assert.deepEqual(scan('{table:"reports", [field]:target, values:row}'), []);
  assert.deepEqual(scan('entry'), []);
  assert.match(blockers(scan('{...destination, table:"reports", values:row}', "source")), /READ_ONLY_REPORT/);
  const [missing] = scan('{table:"missing", values:row}');
  assert.equal(missing.code, "UNKNOWN_TABLE");
  assert.match(missing.message, /missing.*append\.table/);
  const issues = scan('{table:"movements", values:{quantity:1, user_id:"u", change:"one"}}', '"items"', "name");
  assert.deepEqual(issues.map(({ code, line }) => [code, line]), [
    ["UNKNOWN_COLUMN", 2], ["UNKNOWN_COLUMN", 2], ["COLUMN_TYPE", 2], ["NUMBER_REQUIRED", 2],
  ]);
  assert.match(issues[0].message, /movements\.quantity/);
  assert.match(issues[1].message, /movements\.user_id/);
  assert.match(issues[2].message, /movements\.change/);
  assert.match(issues[3].message, /items\.name/);
});

test("expected API methods keep a proposed Slack notification tied to the selected provider", () => {
  const script = '<script src="/sdk.js"></script><script>milk.api.call("alerts", {text: "Bilan"}, {method:"SLACK"})</script>';
  const files = { "index.html": Buffer.from(script).toString("base64") };
  const manifest: Manifest = { app: "acme", frontend: "web", services: { api: ["alerts"] } };
  const check = (method: "SLACK" | "POST") => analyze({ manifest, assets: files }, undefined, [
    { name: "alerts", method, fields: ["text"] },
  ]);
  assert.equal(check("POST")[0]?.code, "API_METHOD");
  assert.deepEqual(check("SLACK"), []);
});

test("cross-app checks validate fixed recipes, schedules, interactive fields and stable keys", () => {
  const config = { source: "other", operation: "op", contract: "194e5859-0327-4e31-bdc8-a22f7b02f268" };
  const manifest: Manifest = { app: "acme", frontend: "dist", services: {
    imports: {
      send: { ...config, type: "insert", interactive: true, scheduled: false, fields: { count: "number" } },
      count: { ...config, type: "metric", interactive: true, scheduled: false },
      background: { ...config, type: "metric", interactive: false, scheduled: true },
    },
    exports: {
      bad: { table: "history", type: "insert", fields: ["amount"] },
      good: { table: "history", type: "metric", aggregate: "sum", column: "amount" },
    },
    jobs: { wrong: { cron: "0 0 * * *", action: { type: "app_snapshot", app: "count", table: "history", column: "amount" } } },
  } };
  const assets = { "index.html": Buffer.from(`<script src="/sdk.js"></script><script type="module">
milk.apps.call("count");
milk.apps.call("send", { count }, { idempotencyKey: submission });
milk.apps.call("send", fields, options);
milk.apps.call("other");
milk.apps.call("background");
milk.apps.call("send", { count: 4 });
milk.apps.call("send", { count: true }, { idempotencyKey: submission });
milk.apps.call("send", {}, { idempotencyKey: submission });
milk.apps.call("count", { table: "other" });
milk.apps.call("send", { count: 1 }, { idempotencyKey: "" });
milk.apps.call("send", fields);
</script>`).toString("base64") };
  const issues = analyze({ manifest, assets }, { tables: { history: { visibility: "report", columns: { amount: "number" } } } });
  assert.deepEqual(issues.map(({ line, code }) => [line, code]), [
    [1, "INVALID_EXPORT"], [1, "INVALID_JOB"], [5, "UNDECLARED_APP"],
    ...[6, 7, 8, 9, 10, 11, 12].map(line => [line, "APP_INPUT"]),
  ]);
  assert.ok(issues.every(issue => issue.severity === "error"));
});


test("a Milk trend checks its numeric binding at the HTML line, without evaluating any app code", () => {
  const script = '<script src="/sdk.js"></script>\n';
  const tag = '<milk-trend table="orders" column="total" label="Ventes" format="cents" points="7"></milk-trend>';
  assert.deepEqual(inspect(script + tag), []);
  assert.equal(inspect(tag)[0].code, "MISSING_SDK");
  for (const invalid of [tag.replace("total", "missing"), tag.replace("orders", "clients"),
    tag.replace("cents", "unknown"), tag.replace("7", "91"), tag.replace("total", "id")]) {
    const findings = inspect(script + invalid);
    assert.deepEqual(findings.map(d => [d.severity, d.code, d.line]), [["error", "INVALID_TREND", 2]]);
    assert.deepEqual(inspect("<template>" + invalid + "</template>"), []);
  }
});
