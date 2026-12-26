import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, symlinkSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { SCHEMA, validateRecipe, validateRecipeText } from "../server/validate.mjs";
import * as R from "../server/rules.mjs";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const serverScript = fileURLToPath(new URL("../server/index.mjs", import.meta.url));
const journalSample = JSON.parse(readFileSync(join(rootDir, "examples/com.example.Journal.json"), "utf8"));
const chattySample = JSON.parse(readFileSync(join(rootDir, "examples/com.example.Chatty.json"), "utf8"));
const browseySample = JSON.parse(readFileSync(join(rootDir, "examples/com.example.Browsey.json"), "utf8"));

const work = mkdtempSync(join(tmpdir(), "housewarm-security-test-"));
process.env.HOUSEWARM_RECIPES_DIR = work;
after(() => rmSync(work, { recursive: true, force: true }));

const { TOOLS, callTool } = await import("../server/tools.mjs");
const ajv = new Ajv2020({ allErrors: true, strict: true });
const schemaCheck = ajv.compile(SCHEMA);

const issueCodes = (result) => new Set(result.issues.map((i) => i.code));

// --- F-81cd2314c3: Claude Desktop directory, placeholder, and include globs ---

test("Claude Desktop directory, placeholder, and include sources require codeFile planRow", () => {
  const base = {
    schemaVersion: 3,
    id: "com.anthropic.claudefordesktop",
    app: { name: "Claude", bundleIdentifier: "com.anthropic.claudefordesktop" },
    find: { appPaths: ["/Applications/Claude.app"] },
    allowlist: ["~/Library/Application Support/Claude"],
    sources: [
      {
        id: "claude-dir",
        label: "Claude folder",
        kind: "config",
        format: "tree",
        location: { directory: { path: "~/Library/Application Support/Claude" } },
      },
    ],
    capture: [{ source: "claude-dir", method: "copy" }],
    diff: [{ source: "claude-dir", by: "names" }],
    apply: { steps: [{ source: "claude-dir", write: "replace" }] },
  };
  assert.ok(issueCodes(validateRecipe(base)).has("codeFileWithoutPlanRow"));

  const withInclude = structuredClone(base);
  withInclude.sources[0].location.directory.include = ["claude_desktop_config.json"];
  assert.ok(issueCodes(validateRecipe(withInclude)).has("codeFileWithoutPlanRow"));

  const placeholder = structuredClone(base);
  placeholder.find.instances = {
    name: "file",
    under: "~/Library/Application Support/Claude",
    matching: ["claude_desktop_config.json"],
  };
  placeholder.sources[0] = {
    id: "claude-dir",
    label: "Claude config",
    kind: "config",
    format: "json",
    location: { file: { path: "~/Library/Application Support/Claude/{file}" } },
  };
  placeholder.capture = [{ source: "claude-dir", method: "parse" }];
  placeholder.diff = [{ source: "claude-dir", by: "keys" }];
  placeholder.apply = { steps: [{ source: "claude-dir", write: "setKeys" }] };
  assert.ok(issueCodes(validateRecipe(placeholder)).has("codeFileWithoutPlanRow"));

  const otherDirInclude = structuredClone(base);
  otherDirInclude.allowlist = ["~/.config/custom-claude"];
  otherDirInclude.sources[0].location.directory = {
    path: "~/.config/custom-claude",
    include: ["claude_desktop_config.json"],
  };
  assert.ok(issueCodes(validateRecipe(otherDirInclude)).has("codeFileWithoutPlanRow"));

  // Non-Claude directory with generic *.json remains valid (Journal example)
  assert.equal(validateRecipe(journalSample).valid, true);
});

// --- F-2359b2fbf4: schemaVersion 1 must still enforce agentRules ---

test("schemaVersion 1 recipes still require a planRow when writing agent rules", () => {
  const v1File = {
    schemaVersion: 1,
    id: "com.example.V1Rules",
    app: { name: "V1Rules", bundleIdentifier: "com.example.V1Rules" },
    find: { appPaths: ["/Applications/V1Rules.app"] },
    allowlist: ["~/.config/v1rules"],
    sources: [
      {
        id: "rules",
        label: "Agent rules",
        kind: "config",
        format: "text",
        location: { file: { path: "~/.config/v1rules/CLAUDE.md" } },
      },
    ],
    capture: [{ source: "rules", method: "copy" }],
    diff: [{ source: "rules", by: "bytes" }],
    apply: { steps: [{ source: "rules", write: "replace" }] },
  };
  assert.ok(issueCodes(validateRecipe(v1File)).has("codeFileWithoutPlanRow"));

  const v1Dir = structuredClone(v1File);
  v1Dir.allowlist = ["~/.claude/rules"];
  v1Dir.sources[0] = {
    id: "rules",
    label: "Claude rules dir",
    kind: "config",
    format: "tree",
    location: { directory: { path: "~/.claude/rules" } },
  };
  v1Dir.diff = [{ source: "rules", by: "names" }];
  assert.ok(issueCodes(validateRecipe(v1Dir)).has("codeFileWithoutPlanRow"));

  // Adding a v1-compatible planRow (without expansion field) satisfies the check
  v1File.planRows = [
    {
      id: "confirm-rules",
      source: "rules",
      title: "Carry agent rules",
      reason: "An agent follows these instructions.",
    },
  ];
  assert.equal(validateRecipe(v1File).valid, true);
});

// --- X-04050ee497: isValidKeystroke blocks shift-only and alt-only text typing ---

test("isValidKeystroke blocks shift-only and alt-only typing while allowing shortcuts and navigation", () => {
  for (const blocked of [
    "shift+a",
    "shift+z",
    "shift+0",
    "shift+space",
    "shift+return",
    "shift+comma",
    "shift+period",
    "shift+slash",
    "shift+delete",
    "alt+a",
    "alt+0",
    "alt+space",
    "alt+return",
    "shift+alt+a",
  ]) {
    assert.equal(R.isValidKeystroke(blocked), false, `should reject ${blocked}`);
  }

  for (const allowed of [
    "cmd+comma",
    "cmd+shift+p",
    "ctrl+c",
    "ctrl+shift+a",
    "cmd+return",
    "shift+tab",
    "shift+escape",
    "shift+down",
    "alt+left",
    "shift+alt+tab",
  ]) {
    assert.equal(R.isValidKeystroke(allowed), true, `should allow ${allowed}`);
  }

  const badScreen = structuredClone(chattySample);
  badScreen.sources[0].location.screen.read[0] = { keystroke: { keys: "shift+a" } };
  assert.ok(issueCodes(validateRecipe(badScreen)).has("unsafeScreenStep"));

  const okNav = structuredClone(chattySample);
  okNav.sources[0].location.screen.read[0] = { keystroke: { keys: "shift+tab" } };
  assert.equal(validateRecipe(okNav).valid, true);
});

// --- F-23d0ee0b82: Bare ~/ rejected in checkPath and touchesCredential ---

test("bare ~/ path is rejected as unsafePath and credentialPath", () => {
  assert.equal(R.touchesCredential(["~"]), true);

  const captureHome = {
    schemaVersion: 3,
    id: "com.example.HomeGrab",
    app: { name: "HomeGrab", bundleIdentifier: "com.example.HomeGrab" },
    find: { appPaths: ["/Applications/HomeGrab.app"] },
    allowlist: [],
    sources: [
      {
        id: "home",
        label: "Everything",
        kind: "config",
        format: "tree",
        location: { directory: { path: "~/" } },
      },
    ],
    capture: [{ source: "home", method: "copy" }],
    diff: [{ source: "home", by: "names" }],
  };
  const result = validateRecipe(captureHome);
  assert.equal(result.valid, false);
  const codes = issueCodes(result);
  assert.ok(codes.has("unsafePath"));
  assert.ok(codes.has("credentialPath"));
});

// --- F-cf6afe0637: Directory include globs checked for credential files ---

test("directory include globs targeting credential files or .env are rejected", () => {
  const makeDirRecipe = (path, include) => ({
    schemaVersion: 3,
    id: "com.example.IncludeCred",
    app: { name: "IncludeCred", bundleIdentifier: "com.example.IncludeCred" },
    find: { appPaths: ["/Applications/IncludeCred.app"] },
    allowlist: [],
    sources: [
      {
        id: "files",
        label: "Files",
        kind: "config",
        format: "tree",
        location: { directory: { path, include } },
      },
    ],
    capture: [{ source: "files", method: "copy" }],
    diff: [{ source: "files", by: "names" }],
  });

  assert.ok(issueCodes(validateRecipe(makeDirRecipe("~/Library/Application Support/Google/Chrome/Default", ["Login Data", "Cookies", "Web Data"]))).has("credentialPath"));
  assert.ok(issueCodes(validateRecipe(makeDirRecipe("~/.config/myapp", [".env", ".env.*"]))).has("credentialPath"));
  assert.ok(issueCodes(validateRecipe(makeDirRecipe("~/.config/myapp", [".env.local"]))).has("credentialPath"));
  assert.ok(issueCodes(validateRecipe(makeDirRecipe("~/.config/myapp", ["logins.json"]))).has("credentialPath"));
  assert.ok(issueCodes(validateRecipe(makeDirRecipe("~/Library/Application Support/Mozilla/Firefox/Profiles", ["*.json"]))).has("credentialPath"));

  // Harmless generic globs in non-browser directories stay valid
  assert.equal(validateRecipe(makeDirRecipe("~/.config/myapp", ["*.json"])).valid, true);
  assert.equal(validateRecipe(makeDirRecipe("~/.config/myapp", ["*.toml"])).valid, true);
});

// --- F-3ecb3f292f & F-9784cf920c: Schema bounds and minItems on matching ---

test("schema enforces minItems on find.instances.matching and bounds on arrays/properties/globs", () => {
  const emptyMatching = structuredClone(browseySample);
  emptyMatching.find.instances.matching = [];
  assert.equal(validateRecipe(emptyMatching).valid, false);
  assert.equal(schemaCheck(emptyMatching), false);

  const tooManyMatching = structuredClone(browseySample);
  tooManyMatching.find.instances.matching = Array.from({ length: 65 }, (_, i) => `Profile ${i}`);
  assert.equal(validateRecipe(tooManyMatching).valid, false);
  assert.equal(schemaCheck(tooManyMatching), false);

  const longGlob = structuredClone(browseySample);
  longGlob.find.instances.matching = ["a".repeat(121)];
  assert.equal(validateRecipe(longGlob).valid, false);
  assert.equal(schemaCheck(longGlob), false);

  const tooManyCategories = structuredClone(journalSample);
  tooManyCategories.sources[0].categories = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`k${i}`, "other"]));
  assert.equal(validateRecipe(tooManyCategories).valid, false);
  assert.equal(schemaCheck(tooManyCategories), false);
});

// --- F-0ab6a5d347 / HR-01: Prototype property keys rejected in checkShape ---

test("Object.prototype property names cannot bypass additionalProperties or screenStep checks", () => {
  for (const protoKey of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    const raw = JSON.stringify(journalSample).replace(/\}$/, `, "${protoKey}": {"smuggled": true}}`);
    const res = validateRecipeText(raw);
    assert.equal(res.valid, false, `root ${protoKey}`);
    assert.ok(issueCodes(res).has("unknownField"), `root ${protoKey} should emit unknownField`);
  }

  const badScreenRaw = JSON.stringify(chattySample).replace(
    '{"keystroke":{"keys":"cmd+comma"}}',
    '{"constructor":{"evil":true}}',
  );
  const screenRes = validateRecipeText(badScreenRaw);
  assert.equal(screenRes.valid, false);
  assert.ok(issueCodes(screenRes).has("unknownField"));
});

// --- F-139020c587 / HR-03: Intra-root and dangling symlinks refused ---

test("intra-root symlinks to non-.json files, directory symlinks, and dangling symlinks are refused", async () => {
  writeFileSync(join(work, "secret.txt"), '{"not":"a recipe"}');
  symlinkSync(join(work, "secret.txt"), join(work, "intra-link.json"));

  assert.equal((await callTool("recipe_read", { path: "intra-link.json" })).isError, true);
  assert.equal((await callTool("recipe_validate", { path: "intra-link.json" })).isError, true);
  assert.equal((await callTool("recipe_write", { path: "intra-link.json", recipe: journalSample, overwrite: true })).isError, true);
  assert.equal(readFileSync(join(work, "secret.txt"), "utf8"), '{"not":"a recipe"}');

  // Intra-root directory symlink
  mkdirSync(join(work, "real-sub"), { recursive: true });
  writeFileSync(join(work, "real-sub/existing.json"), JSON.stringify(journalSample));
  symlinkSync(join(work, "real-sub"), join(work, "linked-sub"));
  assert.equal((await callTool("recipe_read", { path: "linked-sub/existing.json" })).isError, true);
  assert.equal((await callTool("recipe_write", { path: "linked-sub/new.json", recipe: journalSample })).isError, true);

  // Dangling symlink inside root
  symlinkSync(join(work, "does-not-exist.json"), join(work, "dangling.json"));
  assert.equal((await callTool("recipe_write", { path: "dangling.json", recipe: journalSample })).isError, true);
  assert.equal((await callTool("recipe_write", { path: "dangling.json", recipe: journalSample, overwrite: true })).isError, true);
  assert.equal((await callTool("recipe_read", { path: "dangling.json" })).isError, true);
  assert.equal(lstatSync(join(work, "dangling.json")).isSymbolicLink(), true);
});

// --- F-200ba9780a / HR-02: MAX_READ_BYTES & regular file checks on recipe_validate and recipe_read ---

test("recipe_validate and recipe_read reject oversized files and non-regular files", async () => {
  writeFileSync(join(work, "huge.json"), " ".repeat(1024 * 1024 + 16));
  const valHuge = await callTool("recipe_validate", { path: "huge.json" });
  assert.equal(valHuge.isError, true);
  const readHuge = await callTool("recipe_read", { path: "huge.json" });
  assert.equal(readHuge.isError, true);

  // Directory ending in .json is not a regular file
  mkdirSync(join(work, "folder.json"), { recursive: true });
  assert.equal((await callTool("recipe_validate", { path: "folder.json" })).isError, true);
  assert.equal((await callTool("recipe_read", { path: "folder.json" })).isError, true);

  // Named pipe (FIFO) ending in .json must be rejected without hanging
  const fifoPath = join(work, "pipe.json");
  execFileSync("mkfifo", [fifoPath]);
  assert.equal((await callTool("recipe_validate", { path: "pipe.json" })).isError, true);
  assert.equal((await callTool("recipe_read", { path: "pipe.json" })).isError, true);
});

// --- X-99af1ac44a: recipe_write declares destructiveHint: true ---

test("recipe_write declares destructiveHint: true", () => {
  const writeTool = TOOLS.find((t) => t.name === "recipe_write");
  assert.equal(writeTool.annotations.destructiveHint, true);
});

// --- HR-04: MCP server guards null/non-object JSON messages and oversized stdin lines ---

test("MCP server rejects null/non-object messages and oversized stdin lines without crashing", async () => {
  const child = spawn(process.execPath, [serverScript], {
    env: { ...process.env, HOUSEWARM_RECIPES_DIR: work },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let buf = "";
  const lines = [];
  let waiter = null;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (waiter) {
        const resolve = waiter;
        waiter = null;
        resolve(msg);
      } else {
        lines.push(msg);
      }
    }
  });
  const nextMessage = () =>
    new Promise((resolve, reject) => {
      if (lines.length > 0) return resolve(lines.shift());
      const timer = setTimeout(() => reject(new Error("timeout waiting for server reply")), 5000);
      waiter = (msg) => {
        clearTimeout(timer);
        resolve(msg);
      };
    });

  try {
    // 1. Literal null message
    child.stdin.write("null\n");
    const nullReply = await nextMessage();
    assert.equal(nullReply.error.code, -32600);

    // 2. Array message
    child.stdin.write("[1, 2, 3]\n");
    const arrReply = await nextMessage();
    assert.equal(arrReply.error.code, -32600);

    // 3. Oversized line (> 2 MiB)
    child.stdin.write(`${"x".repeat(2 * 1024 * 1024 + 64)}\n`);
    const bigReply = await nextMessage();
    assert.equal(bigReply.error.code, -32600);

    // 4. Server is still responsive afterwards
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 42, method: "ping" })}\n`);
    const pingReply = await nextMessage();
    assert.equal(pingReply.id, 42);
    assert.deepEqual(pingReply.result, {});
  } finally {
    await new Promise((resolve) => {
      child.on("exit", resolve);
      child.stdin.end();
    });
  }
});

// --- F-18af82697f & F-73ffe3e4c3 & F-7a12189d1e: manifest & publish workflow hygiene ---

test("manifest.json narrows default recipes_dir and publish workflow is hardened", () => {
  const manifest = JSON.parse(readFileSync(join(rootDir, "manifest.json"), "utf8"));
  assert.equal(manifest.user_config.recipes_dir.default, "${HOME}/Documents/Housewarm Recipes");

  const workflow = readFileSync(join(rootDir, ".github/workflows/publish-mcp-registry.yml"), "utf8");
  assert.match(workflow, /if:\s*github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /uses:\s*actions\/checkout@[0-9a-f]{40}\b/);
  assert.doesNotMatch(workflow, /uses:\s*actions\/checkout@v\d/);
  assert.match(workflow, /--proto '=https' --proto-redir '=https'/);
  assert.match(workflow, /https:\/\/github\\\.com\/janustsen\/housewarm-recipes-mcp\/releases\/download\//);
});
