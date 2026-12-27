import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const source = fileURLToPath(new URL(".", import.meta.url))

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
  await write("registry", catalog)
}

if (import.meta.main) {
  await buildRegistry(fileURLToPath(new URL("../../dist/registry/", import.meta.url)))
}
