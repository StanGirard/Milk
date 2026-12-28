import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, blockers } from "./analyze.js";
import type { Files, Manifest } from "./project.js";

function inspect(page: string, extra: Files = {}) {
  const manifest: Manifest = { app: "acme", frontend: "dist/" };
  const assets = Object.fromEntries(Object.entries({ "index.html": page, ...extra }).map(([p, s]) => [p, Buffer.from(s).toString("base64")]));
  return analyze({ assets, manifest }, { tables: { orders: { visibility: "team", columns: { total: "number" } } } });
}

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
  assert.deepEqual(inspect('<script type=importmap>{"imports":{"x":"./x.js"}}</script><script type=module>import "x"</script>'), []);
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
