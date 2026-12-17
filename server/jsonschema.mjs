// A small evaluator for the JSON Schema keywords that schema/recipe.v3.schema.json uses.
// It exists so the plugin has no runtime dependencies; the schema file stays the single source of the shape rules.

const pointer = (root, ref) => {
  if (!ref.startsWith("#/")) throw new Error(`unsupported $ref ${ref}`);
  return ref
    .slice(2)
    .split("/")
    .reduce((node, part) => node[part.replace(/~1/g, "/").replace(/~0/g, "~")], root);
};

const typeOf = (value) => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (Number.isInteger(value)) return "integer";
  return typeof value;
};

const formatPath = (segments) => {
  let out = "";
  for (const segment of segments) {
    if (typeof segment === "number") out += `[${segment}]`;
    else out += out ? `.${segment}` : segment;
  }
  return out;
};

export function checkShape(root, value) {
  const errors = [];

  const visit = (schema, data, path, refName) => {
    if (schema.$ref) {
      visit(pointer(root, schema.$ref), data, path, schema.$ref.split("/").pop());
      return;
    }
    const here = formatPath(path);
    const fail = (code, message) => errors.push({ code, path: here, message });

    if (schema.type) {
      const actual = typeOf(data);
      const ok = schema.type === actual || (schema.type === "number" && actual === "integer");
      if (!ok) {
        fail("malformed", `expected ${schema.type}, found ${actual}`);
        return;
      }
    }
    if (schema.enum && !schema.enum.some((item) => item === data)) {
      fail("malformed", `value is not one of ${schema.enum.join(", ")}`);
      return;
    }
    if (typeof data === "string") {
      if (schema.minLength !== undefined && [...data].length < schema.minLength) fail("malformed", `shorter than ${schema.minLength} characters`);
      if (schema.maxLength !== undefined && [...data].length > schema.maxLength) fail("malformed", `longer than ${schema.maxLength} characters`);
      if (schema.pattern && !new RegExp(schema.pattern, "u").test(data)) {
        fail(refName === "identifier" ? "invalidIdentifier" : "malformed", refName === "identifier" ? "not a valid identifier" : "does not match the expected form");
      }
    }
    if (Array.isArray(data)) {
      if (schema.minItems !== undefined && data.length < schema.minItems) fail("malformed", `needs at least ${schema.minItems} items`);
      if (schema.maxItems !== undefined && data.length > schema.maxItems) fail("malformed", `allows at most ${schema.maxItems} items`);
      if (schema.items) data.forEach((item, index) => visit(schema.items, item, [...path, index]));
    }
    if (data !== null && typeof data === "object" && !Array.isArray(data)) {
      const keys = Object.keys(data);
      if (schema.minProperties !== undefined && keys.length < schema.minProperties) fail("malformed", `needs at least ${schema.minProperties} keys`);
      if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) fail("malformed", `allows at most ${schema.maxProperties} keys`);
      for (const key of schema.required ?? []) {
        if (!(key in data)) errors.push({ code: "malformed", path: formatPath([...path, key]), message: "required field is missing" });
      }
      const properties = schema.properties ?? {};
      for (const key of keys) {
        if (key in properties) visit(properties[key], data[key], [...path, key]);
        else if (schema.additionalProperties === false) {
          errors.push({ code: "unknownField", path: formatPath([...path, key]), message: "field is not in the recipe schema" });
        } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
          visit(schema.additionalProperties, data[key], [...path, key]);
        }
      }
    }
  };

  visit(root, value, [], "");
  return errors;
}
