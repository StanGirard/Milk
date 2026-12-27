import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { buildRegistry } from "./build.mjs"
import { deadlines, remaining } from "./src/deadlines.js"

test("both views share an inclusive two-day filter without reordering the input", () => {
  const rows = [4, 2, -1, 0, 1.5, 1].map(days => ({ days }))
  const days = rows => rows.map(row => row.days)
  assert.deepEqual(days(deadlines(rows)), [0, 1, 2, 4])
  assert.deepEqual(days(deadlines(rows, true)), [0, 1, 2])
  assert.deepEqual(days(rows), [4, 2, -1, 0, 1.5, 1])
  assert.deepEqual([0, 1, 2].map(remaining), ["Aujourd’hui", "Demain", "J − 2"])
})

test("each catalog entry ships editable sources at matching relative targets", async t => {
  const output = await mkdtemp(join(tmpdir(), "milk-registry-"))
  t.after(() => rm(output, { recursive: true, force: true }))
  await buildRegistry(output)
  const read = async name => JSON.parse(await readFile(join(output, name + ".json"), "utf8"))
  const catalog = await read("registry")
  assert.equal(catalog.name, "milk")
  assert.deepEqual(catalog.items.map(item => item.name).sort(), ["brief", "connection-state", "deadlines", "triage"])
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
