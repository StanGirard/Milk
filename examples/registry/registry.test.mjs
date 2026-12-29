import assert from "node:assert/strict"
import { copyFile, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { summarize } from "./src/pivot.js"
import { tickStep } from "./src/comparison.js"
import { dateRange } from "./src/dashboard.js"
import { tablePage } from "./src/data-table.js"
import { buildGallery, buildRegistry } from "./build.mjs"
import { deadlines, remaining } from "./src/deadlines.js"

test("both views share an inclusive two-day filter without reordering the input", () => {
  const rows = [4, 2, -1, 0, 1.5, 1].map(days => ({ days }))
  const days = rows => rows.map(row => row.days)
  assert.deepEqual(days(deadlines(rows)), [0, 1, 2, 4])
  assert.deepEqual(days(deadlines(rows, true)), [0, 1, 2])
  assert.deepEqual(days(rows), [4, 2, -1, 0, 1.5, 1])
  assert.deepEqual([0, 1, 2].map(remaining), ["Aujourd’hui", "Demain", "J − 2"])
})

test("pivot keeps repeated values, zeroes and missing pairs distinct across both axes", () => {
  const rows = Object.freeze([
    { row: "Nord", column: "Mai", value: 4 }, { row: "Nord", column: "Mai", value: 0 },
    { row: "Sud", column: "Juin", value: 0 }, { row: "__proto__", column: "Mai", value: 11 },
  ].map(row => Object.freeze(row)))
  const report = summarize(rows)
  assert.deepEqual(report.total, { count: 4, sum: 15 })
  assert.deepEqual(report.cells.get("Nord").get("Mai"), { count: 2, sum: 4 })
  assert.equal(report.cells.get("Nord").has("Juin"), false)
  assert.deepEqual(report.cells.get("Sud").get("Juin"), { count: 1, sum: 0 })
  const transpose = summarize(rows, true)
  assert.deepEqual(transpose.vertical, report.horizontal)
  assert.deepEqual(transpose.cells.get("Mai").get("Nord"), report.cells.get("Nord").get("Mai"))
  for (const value of [-1, NaN, "4", null, Infinity]) assert.throws(() => summarize([{ ...rows[0], value }]), RangeError)
  assert.throws(() => summarize([{ ...rows[0], row: " " }]), RangeError)
})

test("period chart scales and sources match the packaged starter", async () => {
  for (const peak of [0, 0.003, .42, 59, 123, 123_987_000]) {
    const step = tickStep(peak)
    assert.ok(step > 0 && step * 4 >= peak)
  }
  assert.throws(() => tickStep(-1))
  assert.throws(() => tickStep(Infinity))
  for (const suffix of ["js", "css"]) {
    assert.equal(await readFile(new URL("src/comparison." + suffix, import.meta.url), "utf8"),
      await readFile(new URL("../comptoir/web/comparison." + suffix, import.meta.url), "utf8"))
  }
})

test("the editable dynamic form matches the starter", async () => {
  for (const suffix of ["js", "css"]) {
    assert.equal(await readFile(new URL("src/record-form." + suffix, import.meta.url), "utf8"),
      await readFile(new URL("../dossiers/web/milk-ui/record-form." + suffix, import.meta.url), "utf8"))
  }
})

test("each catalog entry ships editable sources at matching relative targets", async t => {
  const output = await mkdtemp(join(tmpdir(), "milk-registry-"))
  t.after(() => rm(output, { recursive: true, force: true }))
  await buildRegistry(output)
  const read = async name => JSON.parse(await readFile(join(output, name + ".json"), "utf8"))
  const catalog = await read("registry")
  assert.equal(catalog.name, "milk")
  assert.deepEqual(catalog.items.map(item => item.name).sort(), [
    "agent-chat", "brief", "comparison", "connection-state", "dashboard", "data-table",
    "deadlines", "file-explorer", "kanban", "media-library", "pivot", "record-form", "triage"
  ])
  for (const entry of catalog.items) {
    const item = await read(entry.name)
    assert.equal(item.name, entry.name)
    const isView = ["brief", "triage"].includes(entry.name)
    assert.deepEqual(item.registryDependencies ?? [], isView ? ["@milk/deadlines"] : [])
    const extensions = entry.name === "deadlines" ? ["js"] : ["js", "css"]
    assert.deepEqual(
      item.files.map(file => file.target).sort(),
      extensions.map(ext => `src/milk-ui/${entry.name}.${ext}`).sort()
    )
    for (const file of item.files) {
      assert.equal(file.target, file.path.replace(/^src\//, "src/milk-ui/"))
      assert.ok(file.content.trim())
      assert.equal(file.content, await readFile(new URL(file.path, import.meta.url), "utf8"))
    }
  }
})

test("rebuild removes only obsolete generated items inside the registry", async t => {
  const root = await mkdtemp(join(tmpdir(), "milk-rebuild-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const output = join(root, "registry")
  await mkdir(join(root, "src"))
  for (const path of ["build.mjs", "src/deadlines.js"]) {
    await copyFile(new URL(path, import.meta.url), join(root, path))
  }
  const { buildRegistry: build } = await import(pathToFileURL(join(root, "build.mjs")))
  const catalog = JSON.parse(await readFile(new URL("registry.json", import.meta.url), "utf8"))
  const entry = catalog.items.find(item => item.name === "deadlines")
  const setItems = async names => {
    catalog.items = names.map(name => ({ ...entry, name }))
    await writeFile(join(root, "registry.json"), JSON.stringify(catalog))
  }

  await setItems(["old", "removed", "replaced", "link", "kept"])
  await build(output)
  const unrelated = join(output, "custom.json")
  const replaced = join(output, "replaced.json")
  const link = join(output, "link.json")
  await writeFile(unrelated, "{}")
  await writeFile(replaced, '{"name":"replaced"}')
  const target = join(root, "target.json")
  await copyFile(link, target)
  await rm(link)
  await symlink(target, link)

  // Even a matching item outside the output is never a cleanup candidate.
  const outside = join(root, "outside.json")
  const generated = JSON.parse(await readFile(target, "utf8"))
  await writeFile(outside, JSON.stringify({ ...generated, name: "../outside" }))
  catalog.items.push({ ...entry, name: "../outside" })
  await writeFile(join(output, "registry.json"), JSON.stringify(catalog))

  await setItems(["new", "kept"])
  await build(output)
  await build(output)
  for (const name of ["old", "removed"]) {
    await assert.rejects(readFile(join(output, name + ".json")), { code: "ENOENT" })
  }
  for (const name of ["new", "kept"]) {
    assert.equal(JSON.parse(await readFile(join(output, name + ".json"))).name, name)
  }
  assert.equal(await readFile(unrelated, "utf8"), "{}")
  assert.equal(await readFile(replaced, "utf8"), '{"name":"replaced"}')
  assert.equal(await readlink(link), target)
  assert.equal(JSON.parse(await readFile(outside, "utf8")).name, "../outside")
})

test("the gallery is a self-contained static directory separate from the JSON catalog", async t => {
  const root = await mkdtemp(join(tmpdir(), "milk-gallery-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await buildGallery(root)
  const html = await readFile(join(root, "index.html"), "utf8")
  const js = await readFile(join(root, "gallery.js"), "utf8")
  assert.match(await readFile(join(root, "LICENSE"), "utf8"), /2026 Milk contributors/)
  for (const [, path] of [...html.matchAll(/(?:href|src)="([^"#]+)"/g), ...js.matchAll(/from "([^"]+)"/g)]) {
    assert.match(path, /^\.\//)
    assert.equal(await readFile(join(root, path), "utf8"), await readFile(new URL(path, import.meta.url), "utf8"))
  }
  await assert.rejects(readFile(join(root, "registry.json")), { code: "ENOENT" })
})

test("pagination follows filtering and numeric sorting, ignoring undisplayed fields", () => {
  const rows = Object.freeze([
    { name: "Lille", days: 11 }, { name: "Dijon", days: 1, note: "Lille" },
    { name: "LILLE", days: 2 }, { name: "Lille", days: 1.5 }
  ])
  const page = (descending, index) => tablePage(rows, ["name", "days"], " lille ", "days", descending, index, 2)
  assert.deepEqual(page(false, 0), { total: 3, items: [rows[3], rows[2]] })
  assert.deepEqual(page(false, 1).items, [rows[0]])
  assert.deepEqual(page(true, 0).items, [rows[0], rows[2]])
  assert.equal(tablePage(rows, ["name"], "absent", null, false, 0, 2).total, 0)
})

test("a date range ends at the newest point and includes only the requested calendar days", () => {
  const points = Object.freeze(["2024-03-01", "2024-02-23", "2024-02-24"].map(date => ({ date })))
  assert.deepEqual(dateRange(points, 7), [points[2], points[0]])
  assert.deepEqual(dateRange(points, 14), [points[1], points[2], points[0]])
  assert.deepEqual(dateRange([], 30), [])
})
