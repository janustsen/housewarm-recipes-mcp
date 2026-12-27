import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync, renameSync, existsSync, lstatSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMA, validateRecipe, validateRecipeBytes } from "./validate.mjs";
import * as R from "./rules.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const examplesDir = join(here, "..", "examples");
const MAX_READ_BYTES = 1024 * 1024;
export const MAX_RECIPE_BYTES = 256 * 1024;

const HINTS = {
  malformed: "Fix the JSON or the value named by the path (type, length, count). See SPEC.md sections 1 and 2.",
  unknownField: "Remove the key, or raise schemaVersion if it belongs to version 2 or 3.",
  unsupportedSchemaVersion: "Use schemaVersion 3 (1 and 2 are read-only legacy shapes).",
  invalidIdentifier: "Identifiers are 1 to 64 ASCII letters, digits, '.', '_' or '-', starting with a letter or digit.",
  duplicateID: "Give each source, plan row and layout part its own id.",
  brokenReference: "Name a source that exists in 'sources', or read a field with 'read'/'readList' before 'setFrom' uses it.",
  badCombination: "Match format, location and verb: keyed formats use parse/setKeys, folders use tree with copy/names/replace, sqlite uses copyDatabase.",
  unsafePath: "Use a home-relative path (~/...) with no '..', '.', glob characters or non-ASCII; put globs in include/exclude.",
  credentialPath: "Credentials are never part of a recipe. Remove the source or narrow the path away from it.",
  userValue: "Describe the app, not the person: remove emails, home paths, tokens and long random strings.",
  unsafeScreenStep: "Keystrokes are 1 to 3 modifiers plus a named key; menu paths have 1 to 6 items; element roles are 2 to 30 letters; no step types text.",
  broadAllowlist: "List the app's own config file or folder (for example ~/.config/<app>), not a broad folder.",
  outsideAllowlist: "Add the location to 'allowlist', or add a planRow with expansion 'outsideAllowlist' (schema 2+).",
  codeFileWithoutPlanRow: "Add a planRows entry for that source explaining why the person should confirm writing it.",
  applyWithoutCapture: "Add a capture step for the source (parse, copy or copyDatabase), not only 'names'.",
};

const withHints = (issues) => issues.map((issue) => ({ ...issue, hint: HINTS[issue.code] }));

export function roots() {
  const configured = process.env.HOUSEWARM_RECIPES_DIR;
  const list = configured ? configured.split(":").filter(Boolean) : [process.cwd()];
  return list.map((root) => {
    const absolute = resolve(root);
    return existsSync(absolute) ? realpathSync(absolute) : absolute;
  });
}

class ToolError extends Error {}

function lstatOrNull(filePath) {
  try {
    return lstatSync(filePath);
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return null;
    throw error;
  }
}

function assertNoSymlinksUnderAllowed(candidate, allowed) {
  const { root: fsRoot } = parse(candidate);
  const segments = relative(fsRoot, candidate).split(/[\\/]/).filter(Boolean);
  let current = fsRoot;
  let insideRoot = allowed.includes(current);
  for (const segment of segments) {
    current = join(current, segment);
    const stat = lstatOrNull(current);
    if (!stat) break;
    if (insideRoot) {
      if (stat.isSymbolicLink()) throw new ToolError("recipe files cannot be symbolic links");
      continue;
    }
    try {
      const real = realpathSync(current);
      if (allowed.includes(real)) insideRoot = true;
    } catch (error) {
      if (error && error.code === "ENOENT") break;
      throw error;
    }
  }
  const leafStat = lstatOrNull(candidate);
  if (leafStat?.isSymbolicLink()) throw new ToolError("recipe files cannot be symbolic links");
}

function resolveInRoots(inputPath, { mustExist }) {
  if (typeof inputPath !== "string" || inputPath.length === 0) throw new ToolError("path is required");
  if (extname(inputPath).toLowerCase() !== ".json") throw new ToolError("recipe files end in .json");
  const allowed = roots();
  const candidates = isAbsolute(inputPath) ? [resolve(inputPath)] : allowed.map((root) => resolve(root, inputPath));
  for (const candidate of candidates) {
    assertNoSymlinksUnderAllowed(candidate, allowed);
    let probe = candidate;
    while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
    const real = realpathSync(probe);
    const tail = relative(probe, candidate);
    const finalPath = tail ? join(real, tail) : real;
    const inside = allowed.some((root) => finalPath === root || finalPath.startsWith(`${root}/`));
    if (!inside) continue;
    if (extname(finalPath).toLowerCase() !== ".json") throw new ToolError("recipe files end in .json");
    const finalStat = lstatOrNull(finalPath);
    if (finalStat?.isSymbolicLink()) throw new ToolError("recipe files cannot be symbolic links");
    if (mustExist && !finalStat) continue;
    return finalPath;
  }
  throw new ToolError(`path must be inside ${allowed.join(" or ")}${mustExist ? " and exist" : ""} (set HOUSEWARM_RECIPES_DIR to change where recipes are read and written)`);
}

function readRecipeFile(file) {
  const stat = statSync(file);
  if (!stat.isFile()) throw new ToolError("recipe path must be a regular file");
  if (stat.size > MAX_READ_BYTES) throw new ToolError("file is larger than 1 MiB");
  return readFileSync(file);
}

const text = (value) => JSON.stringify(value, null, 2);

const summarize = (recipe) => ({
  id: recipe.id,
  app: recipe.app.name,
  bundleIdentifier: recipe.app.bundleIdentifier,
  schemaVersion: recipe.schemaVersion,
  writable: Boolean(recipe.apply),
  sources: recipe.sources.map((source) => ({
    id: source.id,
    label: source.label,
    kind: source.kind,
    format: source.format,
    category: source.category ?? R.defaultCategory(source),
    runsCode: source.runsCode ?? null,
  })),
});

function listExamples() {
  return readdirSync(examplesDir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => {
      const recipe = JSON.parse(readFileSync(join(examplesDir, file), "utf8"));
      return { name: basename(file, ".json"), app: recipe.app.name, sources: recipe.sources.map((s) => `${s.id} (${s.format})`) };
    });
}

function scaffold(args) {
  const { appName, bundleIdentifier, format, path, domain, fields, category, writable = true, appPaths } = args;
  if (!appName || !bundleIdentifier || !format) throw new ToolError("appName, bundleIdentifier and format are required");
  const keyed = R.KEYED_FORMATS.includes(format);
  const location =
    format === "defaults"
      ? { preferences: { domain: domain ?? bundleIdentifier } }
      : format === "tree"
        ? { directory: { path } }
        : { file: { path } };
  if (format !== "defaults" && !path) throw new ToolError("path is required for every format except defaults");
  const source = {
    id: format === "tree" ? "files" : "config",
    label: `${appName} ${format === "tree" ? "files" : "settings"}`,
    kind: "config",
    format,
    location,
    ...(keyed && Array.isArray(fields) && fields.length > 0 ? { fields } : {}),
    category: category ?? "other",
  };
  const recipe = {
    schemaVersion: 3,
    id: bundleIdentifier,
    app: { name: appName, bundleIdentifier },
    find: { appPaths: appPaths ?? [`/Applications/${appName}.app`] },
    allowlist: path && !String(path).includes("{") ? [path] : [],
    sources: [source],
    capture: [{ source: source.id, method: keyed ? "parse" : "copy" }],
    diff: [{ source: source.id, by: format === "tree" ? "names" : keyed ? "keys" : "bytes" }],
  };
  if (writable && format !== "sqlite") {
    recipe.apply = { steps: [{ source: source.id, write: keyed ? "setKeys" : "replace" }] };
    if (R.runsCode(source, [], 3)) {
      recipe.planRows = [
        {
          id: `${source.id}-runs-code`,
          source: source.id,
          title: `Carry ${source.label}`,
          reason: "The machine runs this file, so the person confirms writing it.",
        },
      ];
    }
  }
  return { recipe, ...validateRecipe(recipe) };
}

export const TOOLS = [
  {
    name: "recipe_validate",
    description:
      "Check a Housewarm recipe (schema version 3, and 1 and 2) against the schema and every rule in the format: references, paths, allowlist, credential locations, code-running files, user values. Pass the recipe as an object, or the path of a recipe file. Returns valid plus a list of issues with code, path, message and a hint.",
    inputSchema: {
      type: "object",
      properties: {
        recipe: { type: "object", description: "The recipe as a JSON object." },
        path: { type: "string", description: "Path of a recipe .json file inside the recipes directory." },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run(args) {
      if (args.recipe !== undefined) {
        const result = validateRecipe(args.recipe);
        return { valid: result.valid, issues: withHints(result.issues) };
      }
      const file = resolveInRoots(args.path, { mustExist: true });
      const result = validateRecipeBytes(readRecipeFile(file));
      return { valid: result.valid, path: file, issues: withHints(result.issues) };
    },
  },
  {
    name: "recipe_read",
    description:
      "Read a recipe file from the recipes directory. Returns the parsed recipe, whether it is valid, its issues, and a short summary of its sources and categories. A file that cannot be parsed is reported as an issue, not an error.",
    inputSchema: {
      type: "object",
      required: ["path"],
      properties: { path: { type: "string", description: "Path of a recipe .json file, relative to the recipes directory." } },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run(args) {
      const file = resolveInRoots(args.path, { mustExist: true });
      const bytes = readRecipeFile(file);
      const result = validateRecipeBytes(bytes);
      let recipe = null;
      try {
        recipe = JSON.parse(bytes.toString("utf8"));
      } catch {
        recipe = null;
      }
      const usable = recipe && typeof recipe === "object" && recipe.app && Array.isArray(recipe.sources) && result.valid;
      return { path: file, valid: result.valid, issues: withHints(result.issues), recipe, summary: usable ? summarize(recipe) : null };
    },
  },
  {
    name: "recipe_write",
    description:
      "Write a schema version 3 recipe to a .json file in the recipes directory. The recipe is validated first and nothing is written if it has any issue. Existing files are only replaced when overwrite is true. The file is written as 2-space JSON with a trailing newline, atomically.",
    inputSchema: {
      type: "object",
      required: ["path", "recipe"],
      properties: {
        path: { type: "string", description: "Destination .json path inside the recipes directory. Library files are named <bundle identifier>.json." },
        recipe: { type: "object", required: ["schemaVersion"], properties: { schemaVersion: { const: 3 } } },
        overwrite: { type: "boolean", description: "Replace an existing file. Default false." },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    run(args) {
      const result = validateRecipe(args.recipe);
      if (!result.valid) return { written: false, valid: false, issues: withHints(result.issues) };
      if (args.recipe.schemaVersion !== 3) {
        const issue = { code: "unsupportedSchemaVersion", path: "schemaVersion", message: "recipe_write requires schemaVersion 3" };
        return { written: false, valid: false, issues: withHints([issue]) };
      }
      const file = resolveInRoots(args.path, { mustExist: false });
      if (existsSync(file) && args.overwrite !== true) throw new ToolError(`${file} exists; pass overwrite: true to replace it`);
      const body = `${JSON.stringify(args.recipe, null, 2)}\n`;
      if (Buffer.byteLength(body) > MAX_RECIPE_BYTES) throw new ToolError("recipe is larger than 256 KiB");
      mkdirSync(dirname(file), { recursive: true });
      const staging = `${file}.${process.pid}.tmp`;
      writeFileSync(staging, body, { flag: "wx" });
      renameSync(staging, file);
      return { written: true, valid: true, path: file, bytes: Buffer.byteLength(body), summary: summarize(args.recipe) };
    },
  },
  {
    name: "recipe_scaffold",
    description:
      "Draft a valid starting recipe for one source of an app: a settings file, a folder, or a preferences domain. Returns the draft and its validation result. The draft has no field list unless you pass fields; add notes, categories and more sources, then validate and write it.",
    inputSchema: {
      type: "object",
      required: ["appName", "bundleIdentifier", "format"],
      properties: {
        appName: { type: "string" },
        bundleIdentifier: { type: "string", description: "Reverse-DNS identifier, for example com.example.App." },
        format: { type: "string", enum: ["json", "toml", "plist", "keyValue", "text", "tree", "defaults"] },
        path: { type: "string", description: "Home-relative path of the file or folder, for example ~/.config/app/settings.json." },
        domain: { type: "string", description: "Preferences domain, for format defaults. Defaults to the bundle identifier." },
        fields: { type: "array", items: { type: "string" }, description: "Key paths to carry (keyed formats)." },
        category: { type: "string", enum: R.CATEGORIES },
        appPaths: { type: "array", items: { type: "string" } },
        writable: { type: "boolean", description: "Add an apply step. Default true." },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: scaffold,
  },
  {
    name: "recipe_examples",
    description: "List the bundled worked example recipes, or return one by name. The examples cover a key-value config, JSON settings with secrets and agent rules, a browser with profiles, a preferences domain with controls and a layout, an MCP server list, and a screen flow.",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "Example name from the list. Omit to list." } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run(args) {
      if (!args.name) return { examples: listExamples() };
      if (!/^[A-Za-z0-9._-]+$/.test(args.name)) throw new ToolError("unknown example");
      const file = join(examplesDir, `${args.name}.json`);
      if (!existsSync(file)) throw new ToolError(`unknown example ${args.name}`);
      return { name: args.name, recipe: JSON.parse(readFileSync(file, "utf8")) };
    },
  },
  {
    name: "recipe_schema",
    description: "Return the JSON Schema (draft 2020-12) for a version 3 recipe. It checks shape only; recipe_validate also applies the rules of the format.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: () => SCHEMA,
  },
];

export async function callTool(name, args) {
  const tool = TOOLS.find((item) => item.name === name);
  if (!tool) return { isError: true, content: [{ type: "text", text: `Unknown tool ${name}` }] };
  try {
    const result = await tool.run(args ?? {});
    return { content: [{ type: "text", text: text(result) }], structuredContent: result };
  } catch (error) {
    if (error instanceof ToolError) return { isError: true, content: [{ type: "text", text: error.message }] };
    return { isError: true, content: [{ type: "text", text: `Unexpected error: ${error.message}` }] };
  }
}
