#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS, callTool } from "./tools.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));

const SUPPORTED_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function handle(message) {
  const { id, method, params } = message;
  const isRequest = id !== undefined && id !== null;
  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      reply(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(asked) ? asked : SUPPORTED_PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "housewarm-recipes", title: "Housewarm recipes", version },
        instructions:
          "Read, validate, scaffold and write Housewarm recipes (schema version 3). Validate every recipe before writing it. A recipe describes where an app keeps its settings; it never contains values, secrets or code.",
      });
      return;
    }
    case "ping":
      if (isRequest) reply(id, {});
      return;
    case "tools/list":
      reply(id, { tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) });
      return;
    case "tools/call":
      reply(id, await callTool(params?.name, params?.arguments));
      return;
    default:
      if (isRequest) fail(id, -32601, `Method not found: ${method}`);
  }
}

const MAX_LINE_BYTES = 2 * 1024 * 1024;
let buffer = "";
let discarding = false;
let pending = Promise.resolve();
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  if (discarding) {
    const nl = chunk.indexOf("\n");
    if (nl < 0) return;
    chunk = chunk.slice(nl + 1);
    discarding = false;
  }
  if (Buffer.byteLength(buffer, "utf8") + Buffer.byteLength(chunk, "utf8") > MAX_LINE_BYTES && !chunk.includes("\n")) {
    buffer = "";
    discarding = true;
    fail(null, -32600, "Request too large");
    return;
  }
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const raw = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\n");
    if (Buffer.byteLength(raw, "utf8") > MAX_LINE_BYTES) {
      fail(null, -32600, "Request too large");
      continue;
    }
    const line = raw.trim();
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      fail(null, -32700, "Parse error");
      continue;
    }
    if (message === null || typeof message !== "object" || Array.isArray(message)) {
      fail(null, -32600, "Invalid Request");
      continue;
    }
    pending = pending.then(() => handle(message)).catch((error) => {
      if (message.id !== undefined && message.id !== null) fail(message.id, -32603, `Internal error: ${error.message}`);
    });
  }
  if (Buffer.byteLength(buffer, "utf8") > MAX_LINE_BYTES) {
    buffer = "";
    discarding = true;
    fail(null, -32600, "Request too large");
  }
});
process.stdin.on("end", () => pending.then(() => process.exit(0)));
