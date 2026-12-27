export const CATEGORIES = ["agents", "rules", "skills", "connectors", "models", "appearance", "behaviour", "keyboard", "content", "other"];

export const KEYED_FORMATS = ["json", "toml", "plist", "defaults", "keyValue"];

export const FORMAT_LOCATION = {
  json: "file",
  toml: "file",
  plist: "file",
  text: "file",
  keyValue: "file",
  sqlite: "file",
  tree: "directory",
  defaults: "preferences",
  fields: "screen",
};

export const APP_ROOTS = ["/Applications/", "/System/Applications/", "/opt/homebrew/", "/usr/local/"];

export const ALLOWLIST_ROOTS = [[".config"], ["Library", "Application Support"], ["Library", "Preferences"], ["Library", "Containers"], ["Library", "Group Containers"]];

export function defaultCategory(source) {
  if (source?.kind === "content") return "content";
  switch (source?.runsCode) {
    case "agentRules":
      return "rules";
    case "agentConnection":
      return "connectors";
    case "appExtension":
      return "skills";
    default:
      return "other";
  }
}

export const isPlaceholder = (component) => /^\{[^{}]+\}$/.test(component);

export function globMatches(glob, name, { ignoreCase = true } = {}) {
  const g = ignoreCase ? glob.toLowerCase() : glob;
  const n = ignoreCase ? name.toLowerCase() : name;
  let gi = 0;
  let ni = 0;
  let star = -1;
  let mark = 0;
  while (ni < n.length) {
    if (gi < g.length && (g[gi] === "?" || (g[gi] !== "*" && g[gi] === n[ni]))) {
      gi++;
      ni++;
    } else if (gi < g.length && g[gi] === "*") {
      star = gi++;
      mark = ni;
    } else if (star >= 0) {
      gi = star + 1;
      ni = ++mark;
    } else return false;
  }
  while (gi < g.length && g[gi] === "*") gi++;
  return gi === g.length;
}

export function globCanStartWith(glob, prefix) {
  const g = glob.toLowerCase();
  const p = prefix.toLowerCase();
  let gi = 0;
  for (let i = 0; i < p.length; i++) {
    if (gi >= g.length) return false;
    if (g[gi] === "*") return true;
    if (g[gi] !== "?" && g[gi] !== p[i]) return false;
    gi++;
  }
  return true;
}

export function pathComponents(path) {
  if (path === "~") return ["~"];
  let rest;
  let head;
  if (path.startsWith("~/")) {
    head = ["~"];
    rest = path.slice(2);
  } else if (path.startsWith("/")) {
    head = ["/"];
    rest = path.slice(1);
  } else {
    head = [];
    rest = path;
  }
  const parts = rest.split("/");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return [...head, ...parts];
}

const WILD = "*";

function componentMatches(pathComponent, tableComponent, matching) {
  if (tableComponent === WILD) return true;
  if (isPlaceholder(pathComponent)) return matching.some((glob) => globMatches(glob, tableComponent));
  return pathComponent.toLowerCase() === tableComponent.toLowerCase();
}

export function overlapsTable(components, table, matching = []) {
  const n = Math.min(components.length, table.length);
  for (let i = 0; i < n; i++) if (!componentMatches(components[i], table[i], matching)) return false;
  return true;
}

const home = (...parts) => ["~", ...parts];

export const CREDENTIAL_LOCATIONS = [
  home(".ssh"),
  home(".gnupg"),
  home(".aws"),
  home(".netrc"),
  home("Library", "Keychains"),
  home(".config", "gh", "hosts.yml"),
  home(".docker", "config.json"),
  home(".npmrc"),
  home(".git-credentials"),
  home(".kube"),
  home(".pypirc"),
  home(".config", "gcloud"),
  home(".terraform.d", "credentials.tfvars.json"),
];

export const CREDENTIAL_FILE_NAMES = ["Login Data", "Login Data For Account", "Cookies", "Extension Cookies", "Web Data", "logins.json", "key4.db", "cookies.sqlite", ".env"];

export function touchesCredential(components, matching = []) {
  if (components.length === 0) return false;
  if (components.length === 1 && components[0] === "~") return true;
  if (CREDENTIAL_LOCATIONS.some((table) => overlapsTable(components, table, matching))) return true;
  const last = components[components.length - 1];
  if (isPlaceholder(last)) {
    return matching.some((glob) => CREDENTIAL_FILE_NAMES.some((name) => globMatches(glob, name)) || globCanStartWith(glob, ".env."));
  }
  const lower = last.toLowerCase();
  return CREDENTIAL_FILE_NAMES.some((name) => name.toLowerCase() === lower) || lower.startsWith(".env.");
}

function isGenericIncludeGlob(glob) {
  const lower = glob.toLowerCase();
  if (lower.endsWith(".env")) return false;
  return /^\*(?:\.[a-z0-9_-]+|\.\*)?$/.test(lower);
}

export function includeGlobTouchesCredential(components, glob, matching = []) {
  if (!isGenericIncludeGlob(glob)) {
    return CREDENTIAL_FILE_NAMES.some((name) => globMatches(glob, name)) || globCanStartWith(glob, ".env.");
  }
  const inBrowserRoot = BROWSER_SUPPORT_ROOTS.some((root) => overlapsTable(components, home(...APPLICATION_SUPPORT, ...root), matching));
  if (!inBrowserRoot) return false;
  return CREDENTIAL_FILE_NAMES.some((name) => globMatches(glob, name));
}

export function isBroadAllowlistEntry(components) {
  const rest = components.slice(1).map((c) => c.toLowerCase());
  if (components[0] !== "~" || rest.length === 0) return true;
  for (const root of ALLOWLIST_ROOTS) {
    const lowerRoot = root.map((c) => c.toLowerCase());
    if (lowerRoot.every((c, i) => rest[i] === c)) return rest.length <= root.length;
  }
  if (rest[0] === "library") return rest.length < 2 || rest[1] === "launchagents" || rest[1] === "keychains";
  return !(rest[0].startsWith(".") && rest[0].length > 1);
}

export function isWholeTopLevelFolder(components, isDirectory) {
  if (components[0] !== "~") return false;
  const rest = components.slice(1).map((c) => c.toLowerCase());
  if (rest.length === 0) return true;
  for (const root of ALLOWLIST_ROOTS) {
    if (root.length === rest.length && root.every((c, i) => c.toLowerCase() === rest[i])) return true;
  }
  return isDirectory && rest.length === 1;
}

export function isUnderOrEqual(components, base) {
  if (base.length > components.length) return false;
  return base.every((c, i) => c.toLowerCase() === components[i].toLowerCase());
}

const SHELL_STARTUP = [
  ".zshrc", ".zprofile", ".zshenv", ".zlogin", ".zlogout", ".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".profile", ".gitconfig", ".tmux.conf", ".vimrc",
].map((name) => home(name)).concat([home(".local", "bin"), home(".zshrc.d"), home(".oh-my-zsh"), home(".emacs.d"), home(".hammerspoon"), home(".config", "git"), home(".config", "fish"), home(".config", "nvim"), home(".config", "nushell"), home(".config", "zsh")]);

const LAUNCH_ITEMS = [home("Library", "LaunchAgents"), ["/", "Library", "LaunchAgents"], ["/", "Library", "LaunchDaemons"]];

const APPLICATION_SUPPORT = ["Library", "Application Support"];
const BROWSER_SUPPORT_ROOTS = [
  ["Google", "Chrome"],
  ["Google", "Chrome Beta"],
  ["Google", "Chrome Canary"],
  ["Chromium"],
  ["BraveSoftware", "Brave-Browser"],
  ["Microsoft Edge"],
  ["Mozilla"],
  ["Arc", "User Data"],
  ["Vivaldi"],
  ["com.operasoftware.Opera"],
];

const APP_EXTENSIONS = [
  home(".vscode", "extensions"),
  home(...APPLICATION_SUPPORT, "iTerm2", "Scripts"),
  home(...APPLICATION_SUPPORT, "iTerm2", "DynamicProfiles"),
  home(".config", "zed", "tasks.json"),
  home(...APPLICATION_SUPPORT, "Code", "User", "tasks.json"),
  home(...APPLICATION_SUPPORT, "Google", "Chrome", WILD, "Extensions"),
  ...BROWSER_SUPPORT_ROOTS.map((root) => home(...APPLICATION_SUPPORT, ...root, "NativeMessagingHosts")),
];

const AGENT_CONNECTIONS = [
  home(".claude.json"),
  home(".claude", "settings.json"),
  home(".claude", "settings.local.json"),
  home(".claude", "hooks"),
  home(".claude", "commands"),
  home(".claude", "plugins"),
  home(".claude", "agents"),
  home(".claude", "skills"),
  home(...APPLICATION_SUPPORT, "Claude", "claude_desktop_config.json"),
  home(".codex", "config.toml"),
  home(".codex", "hooks.json"),
  home(".codex", "prompts"),
  home(".cursor", "mcp.json"),
  home(".cursor", "hooks.json"),
  home(".gemini", "settings.json"),
  home(".mcp.json"),
];

const LOGIN_HOOK = [home("Library", "Preferences", "com.apple.loginwindow.plist")];

const AGENT_RULES_DIRECTORIES = [home(".claude", "rules"), home(".cursor", "rules"), home(".codex", "rules")];

const RULES_FILE_STEMS = ["AGENTS", "CLAUDE", "GEMINI"];
const RULES_FILE_VARIANTS = ["", ".local", ".override"];
export const AGENT_RULES_FILE_NAMES = [
  ...RULES_FILE_STEMS.flatMap((stem) => RULES_FILE_VARIANTS.map((variant) => `${stem}${variant}.md`)),
  "AGENT.md",
  "QWEN.md",
  "CRUSH.md",
  "copilot-instructions.md",
  ".cursorrules",
  ".windsurfrules",
  ".clinerules",
  ".goosehints",
];

const hasName = (name, list) => list.some((item) => item.toLowerCase() === name.toLowerCase());

function sourcePath(source) {
  const location = source?.location ?? {};
  if (location.file && typeof location.file.path === "string") return { path: location.file.path, kind: "file" };
  if (location.directory && typeof location.directory.path === "string") return { path: location.directory.path, kind: "directory", include: location.directory.include };
  return null;
}

const CLAUDE_DESKTOP_CONFIG = "claude_desktop_config.json";

export function codeKind(source, instanceMatching = [], schemaVersion = 3) {
  if (source?.runsCode) return source.runsCode;
  const location = source?.location ?? {};
  if (location.preferences && typeof location.preferences.domain === "string" && location.preferences.domain.toLowerCase() === "com.apple.loginwindow") return "launchItem";
  const where = sourcePath(source);
  if (!where) return null;
  const components = pathComponents(where.path);
  const last = components[components.length - 1] ?? "";
  const hit = (tables) => tables.some((table) => overlapsTable(components, table, instanceMatching));
  if (hit(SHELL_STARTUP)) return "shellStartup";
  if (hit(LAUNCH_ITEMS)) return "launchItem";
  if (hit(LOGIN_HOOK)) return "launchItem";
  if (hit(APP_EXTENSIONS) || components.some((c) => c.toLowerCase() === "nativemessaginghosts")) return "appExtension";
  if (
    hit(AGENT_CONNECTIONS) ||
    last.toLowerCase() === CLAUDE_DESKTOP_CONFIG ||
    (where.kind === "file" && isPlaceholder(last) && instanceMatching.some((glob) => globMatches(glob, CLAUDE_DESKTOP_CONFIG))) ||
    (where.kind === "directory" && Array.isArray(where.include) && where.include.some((glob) => !isGenericIncludeGlob(glob) && globMatches(glob, CLAUDE_DESKTOP_CONFIG)))
  ) {
    return "agentConnection";
  }
  if (hit(AGENT_RULES_DIRECTORIES)) return "agentRules";
  if (where.kind === "file") {
    if (isPlaceholder(last)) {
      if (instanceMatching.some((glob) => AGENT_RULES_FILE_NAMES.some((name) => globMatches(glob, name)))) return "agentRules";
    } else if (hasName(last, AGENT_RULES_FILE_NAMES)) return "agentRules";
  } else if (Array.isArray(where.include) && where.include.some((glob) => AGENT_RULES_FILE_NAMES.some((name) => globMatches(glob, name)))) {
    return "agentRules";
  }
  return null;
}

export function runsCode(source, instanceMatching = [], schemaVersion = 3) {
  return codeKind(source, instanceMatching, schemaVersion) !== null;
}

export const KEYSTROKE_MODIFIERS = ["cmd", "shift", "alt", "ctrl"];
export const KEYSTROKE_NAMED_KEYS = ["return", "escape", "tab", "space", "delete", "up", "down", "left", "right", "comma", "period", "slash"];
const KEYSTROKE_NAVIGATION_KEYS = ["escape", "tab", "up", "down", "left", "right"];

export function isValidKeystroke(keys) {
  if (typeof keys !== "string") return false;
  const parts = keys.split("+");
  const key = parts.pop();
  if (parts.length < 1 || parts.length > 3) return false;
  if (!(KEYSTROKE_NAMED_KEYS.includes(key) || /^[a-z0-9]$/.test(key))) return false;
  if (new Set(parts).size !== parts.length) return false;
  if (!parts.every((mod) => KEYSTROKE_MODIFIERS.includes(mod))) return false;
  if (!KEYSTROKE_NAVIGATION_KEYS.includes(key) && !parts.includes("cmd") && !parts.includes("ctrl")) return false;
  return true;
}

export function parseKeyPath(text, { allowSpaces = true } = {}) {
  const segments = [];
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      if (text[i + 1] !== ".") return { error: "chars" };
      current += ".";
      i++;
    } else if (c === ".") {
      segments.push(current);
      current = "";
    } else current += c;
  }
  segments.push(current);
  const out = [];
  const nameRule = allowSpaces ? /^[A-Za-z0-9_.-]+(?: [A-Za-z0-9_.-]+)*$/ : /^[A-Za-z0-9_.-]+$/;
  for (const segment of segments) {
    if (segment === "*") {
      out.push({ wild: true });
      continue;
    }
    if (!nameRule.test(segment)) return { error: "chars" };
    out.push(segment);
  }
  if (out.length > 8) return { error: "count" };
  return { segments: out };
}

export function keyPathCovers(listed, field) {
  if (listed.length > field.length) return false;
  return listed.every((seg, i) => (typeof seg === "object" ? true : seg === field[i]));
}

const HEX_RUN = /[0-9a-fA-F]{32,}/;
const PATTERNS = [
  [/\/Users\/|\/home\/|\/Volumes\/|\/private\//, "a home or volume path"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/, "an email address"],
  [/gh[pous]_[A-Za-z0-9]{20,}|github_pat_/, "a GitHub token"],
  [/sk-[A-Za-z0-9_-]{16,}/, "an API key"],
  [/AKIA[A-Z0-9]{16}/, "an AWS access key"],
  [/xox[abprs]-/, "a Slack token"],
  [/AIza[A-Za-z0-9_-]{30,}/, "a Google API key"],
  [/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/, "a JSON Web Token"],
  [/-----BEGIN/, "a PEM header"],
  [/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/, "a UUID"],
];

const entropy = (text) => {
  const counts = new Map();
  for (const c of text) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
};

export function userValueReason(text) {
  if (Buffer.byteLength(text, "utf8") > 600) return "longer than 600 bytes";
  for (const [pattern, reason] of PATTERNS) if (pattern.test(text)) return reason;
  if (HEX_RUN.test(text)) return "32 or more hexadecimal characters in a row";
  for (const run of text.match(/[A-Za-z0-9+=_]{24,}/g) ?? []) {
    if (!/[A-Za-z]/.test(run)) continue;
    if ((run.match(/[0-9]+/g) ?? []).length < 2) continue;
    if (entropy(run) >= 3.5) return "a long random-looking string";
  }
  return null;
}
