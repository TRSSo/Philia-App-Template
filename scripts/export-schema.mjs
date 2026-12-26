import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import YAML from "yaml"
import { Project } from "../lib/app.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, "..")
const ymlPath = path.join(rootDir, "philia.yml")
const mode = process.argv.includes("--sync") ? "sync" : "check"

const raw = fs.readFileSync(ymlPath, "utf8")
const manifest = YAML.parse(raw)
const generatedSchema = Project.getConfigSchema("Template")

if (mode === "sync") {
  manifest.schema = generatedSchema
  fs.writeFileSync(ymlPath, YAML.stringify(manifest, { lineWidth: 0 }), "utf8")
  console.log(`Synced schema in ${path.relative(rootDir, ymlPath)} from Project.getConfigSchema()`)
} else {
  for (const requiredKey of ["name", "type", "role", "runtime", "entry", "schema"]) {
    assert.ok(manifest?.[requiredKey], `philia.yml missing required field: ${requiredKey}`)
  }
  assert.equal(manifest.type, "app")
  assert.equal(manifest.role, "app")
  assert.equal(manifest.runtime, "typescript")
  assert.equal(manifest.entry, "./lib/app.js")
  assert.equal(
    manifest.schema?.$schema,
    "https://json-schema.org/draft/2020-12/schema",
    "philia.yml schema must declare Draft 2020-12",
  )
  assert.deepEqual(
    manifest.schema,
    generatedSchema,
    "philia.yml schema is out of sync with Project.getConfigSchema(); run with --sync to update",
  )
  console.log("philia.yml Draft 2020-12 schema check passed")
}
