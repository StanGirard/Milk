import { copyFile, lstat, mkdir, readFile, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { fileURLToPath } from "node:url"

const source = fileURLToPath(new URL(".", import.meta.url))

async function readGenerated(path) {
  try {
    if ((await lstat(path)).isFile()) return JSON.parse(await readFile(path, "utf8"))
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error
  }
}

async function removeStaleItems(output, catalog) {
  const previous = await readGenerated(join(output, "registry.json"))
  if (previous?.name !== catalog.name || !Array.isArray(previous.items)) return

  const keep = new Set(["registry", ...catalog.items.map(item => item.name)])
  for (const entry of previous.items) {
    const name = entry?.name
    if (typeof name !== "string" || !/^[a-z0-9-]+$/.test(name) || keep.has(name)) continue

    // A previous target may have been replaced. Only remove a generated item
    // whose metadata still matches the old index after stripping embedded sources.
    const path = join(output, name + ".json")
    const item = await readGenerated(path)
    if (!Array.isArray(item?.files) || !item.files.length) continue
    if (!item.files.every(file => typeof file?.content === "string")) continue
    const files = item.files.map(({ content, ...file }) => file)
    if (isDeepStrictEqual({ ...item, files }, entry)) await unlink(path)
  }
}

export async function buildRegistry(output) {
  const catalog = JSON.parse(await readFile(join(source, "registry.json"), "utf8"))
  await mkdir(output, { recursive: true })
  const write = (name, data) =>
    writeFile(join(output, name + ".json"), JSON.stringify(data, null, 2) + "\n")

  for (const item of catalog.items) {
    const files = []
    for (const file of item.files) {
      const content = await readFile(join(source, file.path), "utf8")
      files.push({ ...file, content })
    }
    await write(item.name, { ...item, files })
  }
  await removeStaleItems(output, catalog)
  await write("registry", catalog)
}

export async function buildGallery(output) {
  const catalog = JSON.parse(await readFile(join(source, "registry.json"), "utf8"))
  await mkdir(join(output, "src"), { recursive: true })
  const assets = catalog.items.flatMap(item => item.files.map(file => file.path))
  for (const path of ["LICENSE", "index.html", "gallery.css", "gallery.js", ...assets]) {
    await copyFile(join(source, path), join(output, path))
  }
}

if (import.meta.main) {
  await buildGallery(fileURLToPath(new URL("../../dist/web/registry/", import.meta.url)))
  await buildRegistry(fileURLToPath(new URL("../../dist/registry/", import.meta.url)))
}
