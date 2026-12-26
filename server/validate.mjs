import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkShape } from "./jsonschema.mjs";
import { JsonProblem, decodeUtf8, parseStrict } from "./json.mjs";
import * as R from "./rules.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const SCHEMA = JSON.parse(readFileSync(join(here, "..", "schema", "recipe.v3.schema.json"), "utf8"));

const SUPPORTED_VERSIONS = [1, 2, 3];
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const finish = (issues) => {
  const seen = new Set();
  const unique = [];
  for (const issue of issues) {
    const key = `${issue.code}\u0000${issue.path}\u0000${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(issue);
  }
  unique.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return { valid: unique.length === 0, issues: unique };
};

const recodeShapeIssue = (issue) => {
  if (/\.(press|wait|read|readList|setFrom)\.target\.role$/.test(issue.path) && issue.code === "malformed" && issue.message === "does not match the expected form") {
    return { ...issue, code: "unsafeScreenStep", message: "an element role is 2 to 30 letters" };
  }
  if (/\.menu\.path$/.test(issue.path) && issue.code === "malformed" && /^(needs at least|allows at most)/.test(issue.message)) {
    return { ...issue, code: "unsafeScreenStep", message: "a menu path has 1 to 6 items" };
  }
  return issue;
};

function versionGate(recipe) {
  const issues = [];
  const version = recipe.schemaVersion;
  const later = (path, need) => issues.push({ code: "unknownField", path, message: `belongs to schema version ${need}, but the recipe declares version ${version}` });
  if (version < 3 && "partial" in recipe) later("partial", 3);
  if (version < 2 && "layout" in recipe) later("layout", 2);
  (recipe.sources ?? []).forEach((source, i) => {
    const at = `sources[${i}]`;
    if (version < 3 && "category" in source) later(`${at}.category`, 3);
    if (version < 3 && "categories" in source) later(`${at}.categories`, 3);
    if (version < 2 && "controls" in source) later(`${at}.controls`, 2);
    if (version < 2 && "extensionStore" in source) later(`${at}.extensionStore`, 2);
    if (version < 2 && source.runsCode === "agentRules") later(`${at}.runsCode`, 2);
    const screen = source.location?.screen;
    for (const listName of ["read", "write"]) {
      (screen?.[listName] ?? []).forEach((step, j) => {
        const kind = Object.keys(step)[0];
        if (version < 3 && kind === "readList") later(`${at}.location.screen.${listName}[${j}].readList`, 3);
        if (version < 2 && (kind === "readControls" || kind === "setControls")) later(`${at}.location.screen.${listName}[${j}].${kind}`, 2);
      });
    }
  });
  (recipe.planRows ?? []).forEach((row, i) => {
    if (version < 2 && "expansion" in row) later(`planRows[${i}].expansion`, 2);
  });
  return issues;
}

function* walkStrings(value, path) {
  if (typeof value === "string") yield [path, value];
  else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) yield* walkStrings(value[i], `${path}[${i}]`);
  } else if (isObject(value)) {
    for (const key of Object.keys(value)) {
      const child = path ? `${path}.${key}` : key;
      if (path.endsWith(".categories") && /^sources\[\d+\]\.categories$/.test(path)) yield [child, key];
      yield* walkStrings(value[key], child);
    }
  }
}

function applyRules(recipe) {
  const issues = [];
  const add = (code, path, message) => issues.push({ code, path, message });
  const version = recipe.schemaVersion;
  const bundleId = recipe.app.bundleIdentifier;
  const instances = recipe.find.instances;
  const instanceName = instances?.name;
  const matching = instances?.matching ?? [];
  const sources = recipe.sources;

  if (!bundleId.includes(".")) add("invalidIdentifier", "app.bundleIdentifier", "a bundle identifier contains a dot");

  const checkPath = (path, at, kind) => {
    if (kind === "allowlist" && (path === "~" || path === "~/")) {
      add("broadAllowlist", at, "this entry covers the whole home folder");
      return;
    }
    let unsafe = false;
    const bad = (message) => {
      unsafe = true;
      add("unsafePath", at, message);
    };
    if (/[^\x20-\x7e]/.test(path)) bad("a path uses only printable ASCII characters");
    const homeRelative = path.startsWith("~/") && path.length > 2;
    const underRoot = kind === "app" && R.APP_ROOTS.some((root) => path.startsWith(root) && path.length > root.length);
    if (!homeRelative && !underRoot) bad(kind === "app" ? "an app path starts with ~/ or an application root" : "a path starts with ~/");
    if (path.includes("//")) bad("a path has no empty component (//)");
    if (/[\\$*?[]/.test(path)) bad("a path has no backslash, $, *, ? or [");
    const components = R.pathComponents(path);
    for (const component of components.slice(1)) {
      if (component === "." || component === "..") bad("a path has no . or .. component");
      if (component.includes("{") || component.includes("}")) {
        if (!R.isPlaceholder(component)) bad("a placeholder fills a whole path component");
        else if (kind === "allowlist" || kind === "under") bad("a placeholder is not allowed here");
        else if (!instanceName || component.slice(1, -1) !== instanceName) bad("a placeholder must be the instance name");
      }
    }
    if ((path.startsWith("~/") || underRoot) && R.touchesCredential(components, matching)) {
      add("credentialPath", at, "this path overlaps a credential location");
    }
    if (kind === "allowlist" && !unsafe && R.isBroadAllowlistEntry(components)) {
      add("broadAllowlist", at, "name one specific location under a config root, not a broad folder");
    }
  };

  recipe.find.appPaths.forEach((path, i) => checkPath(path, `find.appPaths[${i}]`, "app"));
  if (instances) {
    checkPath(instances.under, "find.instances.under", "under");
    instances.matching.forEach((glob, i) => {
      if (R.globMatches(glob, ".") || R.globMatches(glob, "..")) add("unsafePath", `find.instances.matching[${i}]`, "a matching glob must not be able to match . or ..");
    });
  }
  recipe.allowlist.forEach((path, i) => checkPath(path, `allowlist[${i}]`, "allowlist"));

  const keyPathIssues = (text, at) => {
    const parsed = R.parseKeyPath(text, { allowSpaces: version >= 2 });
    if (parsed.error === "count") add("malformed", at, "a key path has at most 8 segments");
    else if (parsed.error) add("invalidIdentifier", at, "a key path segment uses only allowed characters, with * as a whole segment");
    return parsed;
  };

  const byId = new Map();
  sources.forEach((source, i) => {
    if (byId.has(source.id)) add("duplicateID", `sources[${i}].id`, "source ids are unique");
    else byId.set(source.id, source);
  });

  const reads = new Set();
  const capturedAsContent = new Set();
  const capturedAny = new Set();
  for (const c of recipe.capture) {
    capturedAny.add(c.source);
    if (c.method !== "names") capturedAsContent.add(c.source);
  }

  sources.forEach((source, i) => {
    const at = `sources[${i}]`;
    const locKind = Object.keys(source.location)[0];
    const expected = R.FORMAT_LOCATION[source.format];
    if (expected !== locKind) add("badCombination", `${at}.format`, `format ${source.format} goes with a ${expected} location`);
    const keyed = R.KEYED_FORMATS.includes(source.format);

    if (locKind === "file") checkPath(source.location.file.path, `${at}.location.file.path`, "source");
    if (locKind === "directory") {
      checkPath(source.location.directory.path, `${at}.location.directory.path`, "source");
      const dirComponents = R.pathComponents(source.location.directory.path);
      (source.location.directory.include ?? []).forEach((glob, j) => {
        if (R.includeGlobTouchesCredential(dirComponents, glob, matching)) {
          add("credentialPath", `${at}.location.directory.include[${j}]`, "this include glob targets a credential file");
        }
      });
    }
    if (locKind === "preferences" && source.location.preferences.domain.includes("..")) add("invalidIdentifier", `${at}.location.preferences.domain`, "a preferences domain is a plain name");

    for (const listName of ["fields", "secretFields"]) {
      if (!(listName in source)) continue;
      if (!keyed) add("badCombination", `${at}.${listName}`, `${listName} is allowed only for keyed formats`);
      source[listName].forEach((text, j) => keyPathIssues(text, `${at}.${listName}[${j}]`));
    }
    if (source.categories) {
      if (!keyed && source.format !== "fields") add("badCombination", `${at}.categories`, "categories apply only to keyed sources and screen fields");
      for (const pattern of Object.keys(source.categories)) keyPathIssues(pattern, `${at}.categories.${pattern}`);
    }
    if (source.extensionStore && locKind !== "directory") add("badCombination", `${at}.extensionStore`, "an extension store applies to a directory source");

    if (locKind === "screen") {
      const screen = source.location.screen;
      let hasReadControls = false;
      for (const listName of ["read", "write"]) {
        (screen[listName] ?? []).forEach((step, j) => {
          const stepAt = `${at}.location.screen.${listName}[${j}]`;
          const kind = Object.keys(step)[0];
          const wrongList = (listName === "read" && (kind === "setFrom" || kind === "setControls")) || (listName === "write" && (kind === "read" || kind === "readList" || kind === "readControls"));
          if (wrongList) add("unsafeScreenStep", `${stepAt}.${kind}`, `${kind} belongs in the ${listName === "read" ? "write" : "read"} list`);
          if (kind === "keystroke" && !R.isValidKeystroke(step.keystroke.keys)) add("unsafeScreenStep", `${stepAt}.keystroke.keys`, "a keystroke is one to three modifiers (including cmd or ctrl for non-navigation keys) and one key");
          if ((kind === "read" || kind === "readList") && listName === "read") reads.add(step[kind].into);
          if (kind === "readControls" && listName === "read") hasReadControls = true;
          if ((kind === "readControls" || kind === "setControls") && !source.controls) add("badCombination", `${stepAt}.${kind}`, "readControls and setControls only work on a source that lists its controls");
        });
      }
      if (source.controls && !hasReadControls) add("badCombination", `${at}.controls`, "list controls only on a source whose read steps include readControls");
    } else if (source.controls) {
      add("badCombination", `${at}.controls`, "only a screen source can list controls");
    }
  });

  sources.forEach((source, i) => {
    const screen = source.location.screen;
    if (!screen) return;
    (screen.write ?? []).forEach((step, j) => {
      if (step.setFrom && !reads.has(step.setFrom.field)) add("brokenReference", `sources[${i}].location.screen.write[${j}].setFrom.field`, "the field was never read by a read or readList step");
    });
  });

  const isKeyedSource = (source) => R.KEYED_FORMATS.includes(source.format);
  const fitsCapture = (source, method) => {
    const loc = Object.keys(source.location)[0];
    switch (method) {
      case "parse": return isKeyedSource(source);
      case "copy": return ["text", "json", "toml", "plist", "tree", "keyValue"].includes(source.format);
      case "names": return loc === "directory";
      case "copyDatabase": return source.format === "sqlite";
      case "screen": return loc === "screen";
      default: return false;
    }
  };

  recipe.capture.forEach((step, i) => {
    const source = byId.get(step.source);
    if (!source) return add("brokenReference", `capture[${i}].source`, "the source does not exist");
    if (!fitsCapture(source, step.method)) add("badCombination", `capture[${i}].method`, `${step.method} does not fit a ${source.format} source`);
  });

  recipe.diff.forEach((step, i) => {
    const source = byId.get(step.source);
    if ("ignore" in step) {
      if (step.by !== "keys") add("badCombination", `diff[${i}].ignore`, "ignore is allowed only with keys");
      step.ignore.forEach((text, j) => keyPathIssues(text, `diff[${i}].ignore[${j}]`));
    }
    if (!source) return add("brokenReference", `diff[${i}].source`, "the source does not exist");
    const loc = Object.keys(source.location)[0];
    const fits = step.by === "keys" ? isKeyedSource(source) || source.format === "fields" : step.by === "bytes" ? loc === "file" : loc === "directory";
    if (!fits) add("badCombination", `diff[${i}].by`, `${step.by} does not fit a ${source.format} source`);
  });

  const allowComponents = recipe.allowlist.map((path) => R.pathComponents(path));
  const container = ["~", "Library", "Containers", bundleId];
  const prefsFile = (domain) => ["~", "Library", "Preferences", `${domain}.plist`];
  const rowsFor = (id, expansion) => (recipe.planRows ?? []).some((row) => row.source === id && (row.expansion ?? "codeFile") === expansion);

  recipe.apply?.steps.forEach((step, i) => {
    const at = `apply.steps[${i}].source`;
    const source = byId.get(step.source);
    if (!source) return add("brokenReference", at, "the source does not exist");
    const loc = Object.keys(source.location)[0];
    const format = source.format;
    let fits;
    if (step.write === "setKeys") fits = R.KEYED_FORMATS.includes(format) && (loc === "file" || loc === "preferences");
    else if (step.write === "replace") fits = (loc === "file" && format !== "sqlite") || loc === "directory";
    else fits = loc === "screen" && (source.location.screen.write ?? []).length > 0;
    if (!fits) add("badCombination", `apply.steps[${i}].write`, `${step.write} does not fit a ${format} source`);

    if (!capturedAsContent.has(source.id)) add("applyWithoutCapture", at, "a written source is also captured as content, not only by names");

    if (loc !== "screen") {
      let allowed;
      let components = null;
      if (loc === "preferences") {
        const domain = source.location.preferences.domain;
        allowed = domain === bundleId || allowComponents.some((entry) => R.isUnderOrEqual(prefsFile(domain), entry));
      } else {
        components = R.pathComponents(source.location[loc].path);
        allowed = allowComponents.some((entry) => R.isUnderOrEqual(components, entry)) || R.isUnderOrEqual(components, container) || R.isUnderOrEqual(components, prefsFile(bundleId));
      }
      if (!allowed) {
        const licensed = version >= 2 && rowsFor(source.id, "outsideAllowlist") && !(components && R.isWholeTopLevelFolder(components, loc === "directory"));
        if (!licensed) add("outsideAllowlist", at, "the source is written outside the allowlist without an outsideAllowlist plan row");
      }
    }

    if (R.runsCode(source, matching, version) && !rowsFor(source.id, "codeFile")) add("codeFileWithoutPlanRow", at, "writing a code-running source needs a codeFile plan row");
  });

  const rowIds = new Set();
  (recipe.planRows ?? []).forEach((row, i) => {
    if (rowIds.has(row.id)) add("duplicateID", `planRows[${i}].id`, "plan row ids are unique");
    rowIds.add(row.id);
    if (!byId.has(row.source)) add("brokenReference", `planRows[${i}].source`, "the source does not exist");
  });

  if (recipe.layout) {
    const used = new Map();
    const claim = (id, at) => {
      if (used.has(id)) add("duplicateID", at, "layout ids are unique across parts and panels");
      used.set(id, true);
    };
    const roles = new Set();
    recipe.layout.parts.forEach((part, i) => {
      const at = `layout.parts[${i}]`;
      claim(part.id, `${at}.id`);
      if (part.role === "panel") {
        if (!part.edge) add("badCombination", `${at}.edge`, "panel parts must say which edge they sit on");
      } else {
        if (part.edge) add("badCombination", `${at}.edge`, "only a panel part has an edge");
        if (roles.has(part.role)) add("badCombination", `${at}.role`, "every layout role except panel may be used by one part only");
        roles.add(part.role);
      }
      const source = byId.get(part.source);
      if (!source) return add("brokenReference", `${at}.source`, "the source does not exist");
      const hasControls = source.location.screen && source.controls;
      if (!capturedAny.has(source.id) || !(isKeyedSource(source) || hasControls)) {
        return add("badCombination", `${at}.source`, "a layout source is captured and keyed, or a screen source with controls");
      }
      if (hasControls) {
        const keys = source.controls.items.map((item) => item.path.join(" > "));
        if (!keys.includes(part.field)) add("brokenReference", `${at}.field`, "the field is not the key of a listed control");
        return;
      }
      const parsed = keyPathIssues(part.field, `${at}.field`);
      if (!parsed.segments) return;
      if (parsed.segments.some((s) => typeof s === "object")) return add("badCombination", `${at}.field`, "a layout field has no * segment");
      const listed = (source.fields ?? []).map((text) => R.parseKeyPath(text, { allowSpaces: true }).segments).filter(Boolean);
      if (source.fields && !listed.some((entry) => R.keyPathCovers(entry, parsed.segments))) add("brokenReference", `${at}.field`, "the source does not list this field");
      const secrets = (source.secretFields ?? []).map((text) => R.parseKeyPath(text, { allowSpaces: true }).segments).filter(Boolean);
      if (secrets.some((entry) => R.keyPathCovers(entry, parsed.segments))) add("badCombination", `${at}.field`, "layout parts cannot point at fields marked secret");
    });
    (recipe.layout.fixedPanels ?? []).forEach((panel, i) => claim(panel.id, `layout.fixedPanels[${i}].id`));
  }

  for (const [path, text] of walkStrings(recipe, "")) {
    const reason = R.userValueReason(text);
    if (reason) add("userValue", path, `this text looks like a person's data (${reason})`);
  }

  return issues;
}

export function validateRecipe(recipe) {
  if (isObject(recipe) && "schemaVersion" in recipe && !SUPPORTED_VERSIONS.includes(recipe.schemaVersion)) {
    return finish([{ code: "unsupportedSchemaVersion", path: "schemaVersion", message: "schemaVersion must be 1, 2 or 3" }]);
  }
  const shape = checkShape(SCHEMA, recipe).map(recodeShapeIssue);
  if (shape.length > 0) return finish(shape);
  const gated = versionGate(recipe);
  if (gated.length > 0) return finish(gated);
  return finish(applyRules(recipe));
}

const problem = (error) => finish([{ code: "malformed", path: error.path ?? "", message: error.message }]);

export function validateRecipeText(text) {
  try {
    return validateRecipe(parseStrict(text));
  } catch (error) {
    if (error instanceof JsonProblem) return problem(error);
    throw error;
  }
}

export function validateRecipeBytes(bytes) {
  try {
    return validateRecipeText(decodeUtf8(bytes));
  } catch (error) {
    if (error instanceof JsonProblem) return problem(error);
    throw error;
  }
}
