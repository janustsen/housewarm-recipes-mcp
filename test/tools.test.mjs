import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const work = mkdtempSync(join(tmpdir(), "housewarm-recipes-test-"));
process.env.HOUSEWARM_RECIPES_DIR = work;
after(() => rmSync(work, { recursive: true, force: true }));

const { callTool } = await import("../server/tools.mjs");
const sample = JSON.parse(readFileSync(fileURLToPath(new URL("../examples/com.example.Journal.json", import.meta.url)), "utf8"));
const structured = (response) => response.structuredContent;

test("round trip: write a sample recipe, read it back, and it validates against the schema and the rules", async () => {
  const written = await callTool("recipe_write", { path: "recipes/com.example.Journal.json", recipe: sample });
  assert.equal(written.isError, undefined);
  assert.equal(structured(written).written, true);

  const onDisk = readFileSync(join(work, "recipes/com.example.Journal.json"), "utf8");
  assert.ok(onDisk.endsWith("}\n"));
  assert.deepEqual(JSON.parse(onDisk), sample);

  const read = structured(await callTool("recipe_read", { path: "recipes/com.example.Journal.json" }));
  assert.equal(read.valid, true);
  assert.deepEqual(read.recipe, sample);
  assert.equal(read.summary.sources.length, 3);
  assert.equal(read.summary.writable, true);

  const validated = structured(await callTool("recipe_validate", { path: "recipes/com.example.Journal.json" }));
  assert.equal(validated.valid, true);
});

test("an invalid recipe is not written and comes back with issues and hints", async () => {
  const bad = structuredClone(sample);
  bad.sources[0].note = "Sign in as someone@example.com first.";
  const response = structured(await callTool("recipe_write", { path: "bad.json", recipe: bad }));
  assert.equal(response.written, false);
  assert.equal(response.issues[0].code, "userValue");
  assert.ok(response.issues[0].hint.length > 0);
  assert.equal(existsSync(join(work, "bad.json")), false);
});

for (const fixture of ["v1-minimal", "v2-dashboard-layout"]) {
  test(`${fixture} stays readable but cannot be created or used for overwrite`, async () => {
    const path = `${fixture}.json`;
    const bytes = readFileSync(new URL(`../conformance/valid/${path}`, import.meta.url));
    const recipe = JSON.parse(bytes);
    assert.equal(structured(await callTool("recipe_validate", { recipe })).valid, true);

    const result = structured(await callTool("recipe_write", { path, recipe }));
    assert.equal(result.written, false);
    assert.equal(result.valid, false);
    assert.equal(result.issues[0].code, "unsupportedSchemaVersion");
    assert.equal(result.issues[0].path, "schemaVersion");
    assert.match(result.issues[0].hint, /schemaVersion 3/);
    assert.equal(existsSync(join(work, path)), false);

    writeFileSync(join(work, path), bytes);
    assert.equal(structured(await callTool("recipe_read", { path })).valid, true);
    const changed = { ...recipe, id: "com.example.Changed" };
    const overwrite = structured(await callTool("recipe_write", { path, recipe: changed, overwrite: true }));
    assert.equal(overwrite.written, false);
    assert.deepEqual(readFileSync(join(work, path)), bytes);
  });
}

test("v3 writes still enforce credential, plan row and keystroke rules", async () => {
  for (const [fixture, code] of [
    ["credential-path", "credentialPath"],
    ["code-file-no-plan-row-agent-connection", "codeFileWithoutPlanRow"],
    ["literal-keystroke", "unsafeScreenStep"],
  ]) {
    const path = `${fixture}.json`;
    const recipe = JSON.parse(readFileSync(new URL(`../conformance/invalid/${path}`, import.meta.url)));
    const result = structured(await callTool("recipe_write", { path, recipe }));
    assert.equal(result.written, false);
    assert.ok(result.issues.some((issue) => issue.code === code), fixture);
    assert.equal(existsSync(join(work, path)), false);
  }
});

test("an existing file is only replaced with overwrite", async () => {
  const again = await callTool("recipe_write", { path: "recipes/com.example.Journal.json", recipe: sample });
  assert.equal(again.isError, true);
  const forced = await callTool("recipe_write", { path: "recipes/com.example.Journal.json", recipe: sample, overwrite: true });
  assert.equal(forced.isError, undefined);
});

test("paths outside the recipes directory, wrong extensions and symlinks are refused", async () => {
  for (const path of ["../escape.json", "/etc/hosts.json", "notes.txt"]) {
    const response = await callTool("recipe_write", { path, recipe: sample });
    assert.equal(response.isError, true, path);
  }
  const outside = mkdtempSync(join(tmpdir(), "housewarm-recipes-outside-"));
  try {
    writeFileSync(join(outside, "target.json"), "{}");
    symlinkSync(outside, join(work, "linked"));
    const viaDirLink = await callTool("recipe_write", { path: "linked/new.json", recipe: sample });
    assert.equal(viaDirLink.isError, true);
    symlinkSync(join(outside, "target.json"), join(work, "link.json"));
    const viaFileLink = await callTool("recipe_read", { path: "link.json" });
    assert.equal(viaFileLink.isError, true);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

test("reading a file that is not a recipe reports issues instead of failing", async () => {
  writeFileSync(join(work, "junk.json"), '{"schemaVersion": 3,');
  const read = structured(await callTool("recipe_read", { path: "junk.json" }));
  assert.equal(read.valid, false);
  assert.equal(read.issues[0].code, "malformed");
  assert.equal(read.summary, null);
});

test("scaffold drafts a valid recipe, adds a plan row for a code-running file, and names a missing path", async () => {
  const draft = structured(await callTool("recipe_scaffold", { appName: "Demo", bundleIdentifier: "com.example.Demo", format: "json", path: "~/.config/demo/settings.json", fields: ["theme"], category: "appearance" }));
  assert.equal(draft.valid, true, JSON.stringify(draft.issues));
  assert.equal(draft.recipe.apply.steps[0].write, "setKeys");

  const code = structured(await callTool("recipe_scaffold", { appName: "Shell", bundleIdentifier: "com.example.Shell", format: "text", path: "~/.zshrc" }));
  assert.equal(code.valid, true, JSON.stringify(code.issues));
  assert.equal(code.recipe.planRows.length, 1);
  assert.equal(code.recipe.planRows[0].source, "config");

  const missing = await callTool("recipe_scaffold", { appName: "Demo", bundleIdentifier: "com.example.Demo", format: "json" });
  assert.equal(missing.isError, true);

  const prefs = structured(await callTool("recipe_scaffold", { appName: "Demo", bundleIdentifier: "com.example.Demo", format: "defaults", fields: ["Sidebar Visible"] }));
  assert.equal(prefs.valid, true, JSON.stringify(prefs.issues));
});

test("examples and schema tools return what they bundle", async () => {
  const list = structured(await callTool("recipe_examples", {}));
  assert.equal(list.examples.length, 6);
  const one = structured(await callTool("recipe_examples", { name: "com.example.Termix" }));
  assert.equal(one.recipe.id, "com.example.Termix");
  assert.equal((await callTool("recipe_examples", { name: "../x" })).isError, true);
  assert.equal(structured(await callTool("recipe_schema", {})).title, "Housewarm recipe, schema version 3");
});

test("a recipe passed as an object is validated without touching disk", async () => {
  const ok = structured(await callTool("recipe_validate", { recipe: sample }));
  assert.equal(ok.valid, true);
  const broken = structured(await callTool("recipe_validate", { recipe: { schemaVersion: 9 } }));
  assert.equal(broken.issues[0].code, "unsupportedSchemaVersion");
});
