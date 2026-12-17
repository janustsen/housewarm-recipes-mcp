import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const server = fileURLToPath(new URL("../server/index.mjs", import.meta.url));
const sample = JSON.parse(readFileSync(fileURLToPath(new URL("../examples/com.example.AgentEditor.json", import.meta.url)), "utf8"));

function session(env) {
  const child = spawn(process.execPath, [server], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  let buffer = "";
  const waiting = new Map();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
    }
  });
  let counter = 0;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++counter;
      const timer = setTimeout(() => reject(new Error(`no reply to ${method}`)), 5000);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const notify = (method) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  const close = () => new Promise((resolve) => {
    child.on("exit", resolve);
    child.stdin.end();
  });
  return { request, notify, close };
}

test("the MCP server speaks the protocol over stdio: initialize, list, validate, write, read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "housewarm-recipes-mcp-"));
  const s = session({ HOUSEWARM_RECIPES_DIR: dir });
  try {
    const init = await s.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.equal(init.result.serverInfo.name, "housewarm-recipes");
    s.notify("notifications/initialized");

    const list = await s.request("tools/list", {});
    assert.deepEqual(list.result.tools.map((t) => t.name).sort(), ["recipe_examples", "recipe_read", "recipe_scaffold", "recipe_schema", "recipe_validate", "recipe_write"]);

    const bad = await s.request("tools/call", { name: "recipe_validate", arguments: { recipe: { ...sample, apply: { steps: [{ source: "nope", write: "setKeys" }] } } } });
    assert.equal(bad.result.structuredContent.valid, false);

    const wrote = await s.request("tools/call", { name: "recipe_write", arguments: { path: "mcp.json", recipe: sample } });
    assert.equal(wrote.result.structuredContent.written, true);
    assert.ok(existsSync(join(dir, "mcp.json")));

    const read = await s.request("tools/call", { name: "recipe_read", arguments: { path: "mcp.json" } });
    assert.deepEqual(read.result.structuredContent.recipe, sample);
    assert.equal(read.result.structuredContent.valid, true);

    const unknown = await s.request("nope/method", {});
    assert.equal(unknown.error.code, -32601);
    const ping = await s.request("ping", {});
    assert.deepEqual(ping.result, {});
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
