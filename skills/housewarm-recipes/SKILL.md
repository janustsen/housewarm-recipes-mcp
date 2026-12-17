---
name: housewarm-recipes
description: Write, check and edit Housewarm recipes, the JSON files that describe where a Mac app keeps its settings and how to read, compare and write them. Use when the user asks for a recipe for an app, wants to move or sync an app's settings, MCP server list or agent rules between apps, or has a recipe file to validate or fix.
---

# Housewarm recipes

A recipe says **where** an app keeps its settings and **how** to read, compare and write them. It never holds values, secrets or code. The format comes from the Housewarm project (https://housewarm.ai) and is public at https://github.com/janustsen/housewarm-recipe-format.

The `housewarm-recipes` MCP server gives you these tools:

| Tool | Use it to |
|---|---|
| `recipe_examples` | See a worked recipe close to the app you are describing. Start here. |
| `recipe_scaffold` | Draft a valid starting recipe for one settings file, folder or preferences domain. |
| `recipe_validate` | Check a recipe object or file; each issue has a code, a path and a hint. |
| `recipe_write` | Save a recipe. It validates first and refuses anything with issues. |
| `recipe_read` | Open a recipe file with its issues and a summary. |
| `recipe_schema` | Get the JSON Schema. |

## How to write one

1. Find where the app keeps its configuration by looking at its files, `defaults read <domain>` or its settings window. Read key **names** and paths only; never copy a value into a recipe, and never open credential files.
2. Call `recipe_examples` and pick the closest example, or `recipe_scaffold` for a single file.
3. Fill in the recipe:
   - `sources`: one per file, folder, preferences domain or screen flow. Name the keys you carry in `fields`; list secret keys (`env`, `tokens`, `headers`) in `secretFields`.
   - `capture`, `diff`, `apply`: every source that `apply` writes needs a capture that reads its content. Use `parse` and `setKeys` for keyed files, `copy` and `replace` for opaque files and folders.
   - `allowlist`: only the app's own config file or folder (for example `~/.config/<app>`), home-relative, no globs. Broad folders such as `~/Library` are rejected.
   - `category` (and `categories` for fields that belong elsewhere): one of agents, rules, skills, connectors, models, appearance, behaviour, keyboard, content, other.
   - If a source holds something the machine runs (hooks, MCP server entries, shell startup files, extensions), set `runsCode` and add a `planRows` entry that says why the person should confirm it.
   - `note`: units, ranges and quirks, in plain words.
4. Call `recipe_validate`, fix every issue (the hint says how), then `recipe_write`.

## Rules that are never negotiable

- No emails, home paths (`/Users/...`), tokens, keys or long random strings anywhere in the file.
- Paths are `~/...` and concrete: no `..`, no `*`, no `$VARIABLE`.
- Credential locations (`~/.ssh`, `~/.aws`, keychains, browser `Login Data` or `Cookies`, `.env` files) are never a source.
- Screen steps cannot type text.
- Use `schemaVersion: 3`.

The full specification is `SPEC.md` in the format repository; `recipe_validate` applies all of its rules.
