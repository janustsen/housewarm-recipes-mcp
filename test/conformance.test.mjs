import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { SCHEMA, validateRecipeBytes } from "../server/validate.mjs";

const root = join(fileURLToPath(new URL("..", import.meta.url)));
const dir = (name) => join(root, name);
const files = (name) => readdirSync(dir(name)).filter((f) => f.endsWith(".json")).sort();
const expected = JSON.parse(readFileSync(dir("conformance/expected.json"), "utf8")).invalid;

const ajv = new Ajv2020({ allErrors: true, strict: true });
const schemaCheck = ajv.compile(SCHEMA);

for (const [folder, label] of [["examples", "example"], ["conformance/valid", "valid file"]]) {
  for (const file of files(folder)) {
    test(`${label} ${file} is valid`, () => {
      const bytes = readFileSync(join(dir(folder), file));
      const result = validateRecipeBytes(bytes);
      assert.deepEqual(result.issues, []);
      assert.equal(result.valid, true);
    });
    test(`${label} ${file} matches the JSON Schema (Ajv agrees)`, () => {
      const recipe = JSON.parse(readFileSync(join(dir(folder), file), "utf8"));
      assert.equal(schemaCheck(recipe), true, JSON.stringify(schemaCheck.errors));
    });
  }
}

for (const file of files("conformance/invalid")) {
  const name = file.replace(/\.json$/, "");
  test(`invalid file ${name} is rejected with ${expected[name]?.join(", ")}`, () => {
    assert.ok(expected[name], "expected.json names this file");
    const result = validateRecipeBytes(readFileSync(join(dir("conformance/invalid"), file)));
    assert.equal(result.valid, false);
    const codes = new Set(result.issues.map((issue) => issue.code));
    for (const code of expected[name]) assert.ok(codes.has(code), `missing ${code}; got ${[...codes]}`);
  });
}

test("every expected entry has a file", () => {
  assert.deepEqual(Object.keys(expected).sort(), files("conformance/invalid").map((f) => f.replace(/\.json$/, "")));
});

test("shape failures in the conformance set are also schema failures (Ajv agrees)", () => {
  for (const name of ["unknown-field", "unknown-step-kind", "no-capture-steps", "unsupported-schema-version"]) {
    const recipe = JSON.parse(readFileSync(join(dir("conformance/invalid"), `${name}.json`), "utf8"));
    assert.equal(schemaCheck(recipe), false, name);
  }
});

test("a byte order mark is rejected", () => {
  const body = readFileSync(join(dir("examples"), "com.example.Termix.json"));
  const result = validateRecipeBytes(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]));
  assert.equal(result.valid, false);
  assert.equal(result.issues[0].code, "malformed");
});

test("nesting deeper than 64 levels is rejected without crashing", () => {
  const deep = `${"[".repeat(200)}${"]".repeat(200)}`;
  const result = validateRecipeBytes(Buffer.from(deep));
  assert.equal(result.valid, false);
});

test("an unterminated document does not hang", () => {
  for (const text of ['{"a":[}', '{"a":', '{"a" 1}', '"abc', "[1,,2]"]) {
    assert.equal(validateRecipeBytes(Buffer.from(text)).valid, false, text);
  }
});
