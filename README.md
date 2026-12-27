# Housewarm recipes: MCP server and Claude plugin

Read, validate, scaffold and write [Housewarm](https://housewarm.ai) recipes from Claude Code, Claude Desktop or any MCP client.

A **recipe** is a small JSON file that says where an app keeps its settings (a config file, a folder, a preferences domain or a settings window) and how to read, compare and write them. It never contains values, secrets or code, so it is safe to share. Published by the [Housewarm](https://housewarm.ai) project: move settings between Mac apps (coming soon). This plugin works on the open format, published at [janustsen/housewarm-recipe-format](https://github.com/janustsen/housewarm-recipe-format), and does not need the app. It contains no Housewarm application code and has no network access.

## Tools

| Tool | What it does |
|---|---|
| `recipe_validate` | Checks a recipe (object or file) against the schema and every rule of the format: references, paths, allowlist, credential locations, code-running files, user values. Returns issues with a code, a path and a hint for fixing each. |
| `recipe_read` | Opens a recipe file in the recipes directory and returns it with its issues and a summary of its sources and categories. |
| `recipe_write` | Validates and saves v3 recipes as `.json`. Versions 1 and 2 remain readable and validatable. Existing files are replaced only with `overwrite: true`. |
| `recipe_scaffold` | Drafts a valid recipe for one settings file, folder or preferences domain. |
| `recipe_examples` | Lists and returns six worked example recipes. |
| `recipe_schema` | Returns the JSON Schema for a version 3 recipe. |

The plugin also ships a skill, `housewarm-recipes`, that teaches Claude how to write a good recipe.

## Install

**Claude Code** (from this repository as a marketplace):

```
/plugin marketplace add janustsen/housewarm-recipes-mcp
/plugin install housewarm-recipes@housewarm
```

**Claude Desktop** (one file): download `housewarm-recipes-mcp-0.1.0.mcpb` from the [latest release](https://github.com/janustsen/housewarm-recipes-mcp/releases/latest) and open it; you choose the recipes folder.

**Any MCP client** (Cursor, and so on): clone the repository and run the server with Node 20 or later. It has no dependencies to install.

```json
{
  "mcpServers": {
    "housewarm-recipes": {
      "command": "node",
      "args": ["/path/to/housewarm-recipes-mcp/server/index.mjs"],
      "env": { "HOUSEWARM_RECIPES_DIR": "/path/to/your/recipes" }
    }
  }
}
```

## Where recipes are read and written

`recipe_read`, `recipe_write` and `recipe_validate` (with `path`) only touch `.json` files inside the recipes directory: the folder the server was started in, or the folders in `HOUSEWARM_RECIPES_DIR` (a colon-separated list). Paths that leave it, symbolic links and other extensions are refused. The server reads no other files, writes nothing else, and makes no network calls.

## Try it

Ask Claude: *"Write a Housewarm recipe for Ghostty's config file and validate it."* Claude looks up the app's config location, scaffolds a recipe, validates it with `recipe_validate`, fixes the issues and writes it with `recipe_write`.

## Develop

```
npm install      # one dev dependency (Ajv), used only by the tests
npm test         # conformance files, JSON Schema agreement, tool round trip, MCP protocol
```

`schema/`, `examples/` and `conformance/` are copies of the [format repository](https://github.com/janustsen/housewarm-recipe-format); the format is defined there.

## Privacy

The server works on local files you point it at, keeps nothing and sends nothing anywhere.

## Licence

MIT, see [LICENSE](LICENSE). The Housewarm name and app are not part of the licence.
