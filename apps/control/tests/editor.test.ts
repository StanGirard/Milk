import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { chartLayout, chartMarkup } from "../src/panels/editor/graphs.js";
import { metricFormatter, parseTrend } from "../../../packages/core/src/trends.js";
import { offlineCss } from "../src/panels/editor/canvas.js";
import {
  apply, colorKey, inspect, label, localFile, locate, styleKey, textKey,
} from "../src/panels/editor/design.js";
import {
  changed, changesToSend, encode, readText, record, start, travel, withBreaks, type Files,
} from "../src/panels/editor/project.js";

const index = "client/web/index.html";
const css = "client/web/css/site.css";

function outline(files: Files, editable = Object.keys(files)) {
  const page = inspect(index, files, new Set(editable));
  assert.ok(page);
  return page;
}

test("edit exact HTML ranges including entities, typography, comments and repeated text", () => {
  const prefix = '<!doctype html>\r\n<html lang="fr"><head><title>Non sélectionné</title></head><body><!-- & -->\r\n';
  const suffix = '<p hidden>Essai</p><script>"texte"</script><div><template>Invisible</template></div></body></html>';
  const before = '<h1>\r\n  🥛 Équipe &amp; associé&#101;s <span>!</span></h1><p>Merci</p><p>Merci</p>';
  const files = { [index]: prefix + before + suffix };
  const page = outline(files);
  assert.deepEqual(page.fields.map(f => f.text), ["🥛 Équipe & associées", "!", "Merci", "Merci"]);
  const [heading, , first, second] = page.fields;
  const visual = {
    [textKey(heading)]: 'Lait & <b>beurre</b>',
    [textKey(first)]: "",
    [textKey(second)]: "Ok",
    [styleKey(heading, "font-size")]: "28px",
  };
  assert.equal(label(first, visual), "");
  assert.equal(apply(page, files, visual)[index],
    prefix + '<h1 style="font-size: 28px;">\r\n  Lait &amp; &lt;b&gt;beurre&lt;/b&gt; <span>!</span></h1><p></p><p>Ok</p>' + suffix);
  assert.deepEqual(changed(files, apply(page, files, { [textKey(heading)]: heading.text })), {});
});

test("the HTML shortcut selects the right occurrence after changing the page", () => {
  const files = { [index]: "\ufeff<style>body { color: #abc }</style>\r\n<h1>Titre</h1><p>Merci</p><p>Merci</p>" };
  const page = outline(files);
  const [title, , selected] = page.fields;
  const visual = {
    [textKey(title)]: "Le <titre> & ses collègues",
    [colorKey("#aabbcc")]: "#214ec9",
    [styleKey(selected, "text-align")]: "center",
    [textKey(selected)]: "Boîtes & colis",
  };
  const content = apply(page, files, visual)[index];
  const range = locate(page, visual, selected);
  assert.equal(content.slice(range.start, range.end), "Boîtes &amp; colis");
  assert.ok(range.start > content.indexOf("Merci"));
});

test("styles target exactly one opening tag, preserve other attributes and update rather than compound", () => {
  for (const attr of ["style=color:red", 'style="color:red"', "STYLE  =  'color:red'"]) {
    const source = { [index]: "<p title='style=foo > bar' " + attr + ' id="title">Bonjour <em>Milk</em> !</p>' };
    const page = outline(source);
    const [opening, , end] = page.fields;
    const updated = apply(page, source, {
      [styleKey(opening, "color")]: "#334455",
      [styleKey(end, "font-weight")]: "700",
      [styleKey(end, "margin-bottom")]: "12px",
      [styleKey(end, "font-size")]: "12px; color: red",
    });
    assert.equal(updated[index], '<p title=\'style=foo > bar\' style="color:#334455; font-weight: 700; margin-bottom: 12px;" id="title">Bonjour <em>Milk</em> !</p>');
    const again = outline(updated);
    assert.equal(apply(again, updated, { [styleKey(again.fields[0], "color")]: "#113355" })[index],
      updated[index].replace("#334455", "#113355"));
  }
});

test("group palette declarations across linked and inline styles without replacing unrelated bytes", () => {
  const html = '<head><link rel="stylesheet" href="./css/site.css?v=2"><style>p{color:#abc}</style></head>';
  const rules = ':root { --ink: #AaBbCc; } /* div { color: #abc; } */\n' +
    '#abc { content: "a; color: #abc;"; background-color: #ABC; background: url("#abc"); }';
  const untouched = "client/web/private.css";
  const source = { [index]: html + "<p>Exemple #abc</p>", [css]: rules, [untouched]: rules };
  const page = outline(source);
  assert.equal(page.colors.size, 1);
  assert.equal(page.colors.get("#aabbcc")?.count, 3);
  const updated = apply(page, source, { [colorKey("#aabbcc")]: "#010203", "text-0": "Autre" });
  assert.equal(updated[css], rules.replace("#AaBbCc", "#010203").replace("#ABC", "#010203"));
  assert.equal(updated[index], html.replace("#abc", "#010203") + "<p>Autre</p>");
  assert.equal(updated[untouched], source[untouched]);
  const locked = outline(source, [index]);
  assert.equal(apply(locked, source, { [colorKey("#aabbcc")]: "#010203" })[css], rules);
  assert.deepEqual(locked.sheets.map(s => s.path), [index]);
  assert.equal(inspect(index, source, new Set()), undefined);
});

test("visual edits preserve the exact markup of a dynamic exchange card", () => {
  const card = '<milk-exchange name="ventes" data-label="Ventes &amp; achats">\r\n' +
    '  <script type="module">const title = "Rapport";</script>\r\n' +
    '  <style>p{color:#abc}</style><p>Rapport</p>\r\n</milk-exchange>';
  const files = { [index]: '<style>p{color:#abc}</style><main><p>Rapport</p>' + card + "</main>" };
  const page = outline(files);
  assert.deepEqual(page.fields.map(f => f.text), ["Rapport"]);
  assert.equal(page.colors.get("#aabbcc")?.count, 1);
  const updated = apply(page, files, { [textKey(page.fields[0])]: "Résumé", [colorKey("#aabbcc")]: "#334455" });
  assert.equal(updated[index], '<style>p{color:#334455}</style><main><p>Résumé</p>' + card + "</main>");
});

test("resolve relative references within the served directory and keep source bytes outside it private", () => {
  assert.equal(localFile(index, "./css/site.css?version=1#palette"), css);
  for (const path of ["../milk.yaml", "%2e%2e/foo", "https://example.test/a", "/a", "//example.test",
    "file:a", "bad%zz", "x%00.jpg", "..%5csecret", "a/%2Ftest", "./", "#id"]) {
    assert.equal(localFile(index, path), undefined, path);
  }
  assert.equal(inspect(index, { [index]: "<section>".repeat(10000) + "Text" }, new Set([index])), undefined);
});

test("the visual canvas renders local SVG gradients without loading page resources", () => {
  assert.equal(offlineCss("fill: url(#sky); color:#132735"), "fill: url(#sky); color:#132735");
  const source = '@import "style.css"; p { background-image: url("photo.jpg"); }';
  assert.equal(offlineCss(source), '@milk-disabled "style.css"; p { background-image: milk-disabled-url("photo.jpg"); }');
  assert.equal(offlineCss('image-set("photo.jpg" 2x)'), 'milk-disabled-image-set("photo.jpg" 2x)');
});

test("UTF-8, BOM and CRLF survive an edit, with only modified text sent", () => {
  const text = "\ufeffLait 🥛\r\n" + "É".repeat(90000);
  const files = { [index]: encode(text), "example.webp": "AQ==", binary: "/w==", empty: "" };
  const original = readText(files);
  assert.deepEqual({ ...original }, { [index]: text, empty: "" });
  const result = withBreaks(original[index], "A\nB\n");
  assert.equal(result, "\ufeffA\r\nB\r\n");
  assert.deepEqual(changesToSend(changed(original, { ...original, [index]: result })), { [index]: encode(result) });
});

test("undo groups keystrokes, keeps separate controls distinct and clears redo after a new change", () => {
  const input = (value: string) => ({ code: {}, visual: { "text-0": value } });
  const a = record(start, input("N"), "title", 100);
  const b = record(a, input("Noël"), "title", 200);
  const c = record(b, { code: { [index]: "Changed" }, visual: {} }, "file", 250);
  const back = travel(c, "undo");
  assert.deepEqual(back.present.contents, input("Noël"));
  assert.equal(travel(back, "undo").present, start.present);
  assert.deepEqual(travel(back, "redo").present.contents, c.present.contents);
  assert.equal(record(back, input("Bonjour"), "title", 260).future.length, 0);
});

test("all eight Milk starters expose a heading and palette while retaining JS modules and database files", () => {
  for (const name of ["comptoir", "conges", "dejeuner", "pistes", "point-du-matin", "signal", "stock", "tresorerie"]) {
    const path = "examples/" + name + "/web/";
    const source = Object.fromEntries(readdirSync(path).filter(file => /\.(js|html|css)$/.test(file))
      .map(file => ["client/web/" + file, readFileSync(path + file, "utf8")]));
    source["milk.yaml"] = readFileSync(path + "../milk.yaml", "utf8");
    const page = outline(source);
    const heading = page.fields.find(field => field.tag === "h1");
    assert.ok(heading, name);
    assert.ok(page.colors.size, name);
    const next = apply(page, source, { [textKey(heading)]: "Mon équipe", [styleKey(heading, "color")]: "#214ec9" });
    assert.match(next[index], /<h1[^>]*color: #214ec9;[^>]*>Mon équipe/);
    assert.deepEqual(Object.keys(changed(source, next)), [index]);
  }
});


test("the chart tool round-trips a title as text and leaves customized or inert HTML alone", () => {
  const reading = parseTrend({ table: "historique", column: "valeur", label: '8 < 9 & "texte" > 7', format: "cents" });
  assert.ok(reading);
  const markup = chartMarkup(reading);
  assert.match(markup, /8 &lt; 9 &amp; &quot;texte&quot; &gt; 7/);
  const before = '<script src="/sdk.js"></script><body><main>';
  const manual = markup.replace("<milk-trend ", '<milk-trend class="custom" ');
  const html = before + "<template>" + markup + "</template>" + manual + markup + "</main></body>";
  const { top, bottom, plots, sdk } = chartLayout(html);
  assert.equal(sdk, true);
  assert.equal(top, before.length);
  assert.equal(bottom, html.indexOf("</main>"));
  assert.equal(plots.length, 1);
  assert.deepEqual(plots[0].spec, reading);
  assert.equal(html.slice(plots[0].start, plots[0].end), markup);
  assert.equal(plots[0].end, bottom);
  assert.equal(chartLayout("<template>" + before + "</main></body></template>").sdk, false);
  assert.equal(parseTrend({ table: "historique", column: "valeur", points: "0" }), undefined);
  assert.equal(parseTrend({ table: "historique", column: "valeur", tone: "unavailable" }), undefined);
  assert.match(metricFormatter("cents")(720), /^7,20\s€$/);
  assert.match(metricFormatter("percent")(12), /^12\s%$/);
});
