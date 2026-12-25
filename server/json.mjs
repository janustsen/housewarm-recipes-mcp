export class JsonProblem extends Error {
  constructor(message, path = "") {
    super(message);
    this.name = "JsonProblem";
    this.path = path;
  }
}

const MAX_DEPTH = 64;

export function decodeUtf8(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.length >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf) {
    throw new JsonProblem("the file starts with a UTF-8 byte order mark, which is not allowed");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(view);
  } catch {
    throw new JsonProblem("the file is not valid UTF-8");
  }
}

export const formatPath = (segments) => {
  let out = "";
  for (const segment of segments) {
    if (typeof segment === "number") out += `[${segment}]`;
    else out += out ? `.${segment}` : segment;
  }
  return out;
};

export function parseStrict(text) {
  if (typeof text !== "string") throw new JsonProblem("expected text");
  if (text.charCodeAt(0) === 0xfeff) throw new JsonProblem("the text starts with a byte order mark, which is not allowed");

  let pos = 0;
  const fail = (message) => {
    let line = 1;
    let column = 1;
    for (let i = 0; i < pos && i < text.length; i++) {
      if (text[i] === "\n") {
        line++;
        column = 1;
      } else column++;
    }
    throw new JsonProblem(`${message} (line ${line}, column ${column})`);
  };

  const skipSpace = () => {
    while (pos < text.length) {
      const c = text[pos];
      if (c === " " || c === "\t" || c === "\n" || c === "\r") pos++;
      else break;
    }
  };

  const parseString = () => {
    pos++;
    let out = "";
    for (;;) {
      if (pos >= text.length) fail("string is not closed");
      const c = text[pos];
      const code = text.charCodeAt(pos);
      if (c === '"') {
        pos++;
        return out;
      }
      if (code < 0x20) fail("raw control character inside a string");
      if (c === "\\") {
        pos++;
        const e = text[pos];
        switch (e) {
          case '"': out += '"'; break;
          case "\\": out += "\\"; break;
          case "/": out += "/"; break;
          case "b": out += "\b"; break;
          case "f": out += "\f"; break;
          case "n": out += "\n"; break;
          case "r": out += "\r"; break;
          case "t": out += "\t"; break;
          case "u": {
            const hex = text.slice(pos + 1, pos + 5);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("bad \\u escape");
            out += String.fromCharCode(parseInt(hex, 16));
            pos += 4;
            break;
          }
          default:
            fail("bad escape sequence");
        }
        pos++;
        continue;
      }
      out += c;
      pos++;
    }
  };

  const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;

  const parseValue = (depth, path) => {
    skipSpace();
    if (pos >= text.length) fail("unexpected end of text");
    const c = text[pos];
    if (c === "{") {
      if (depth + 1 > MAX_DEPTH) throw new JsonProblem(`nesting is deeper than ${MAX_DEPTH} levels`);
      pos++;
      const obj = {};
      const seen = new Set();
      skipSpace();
      if (text[pos] === "}") {
        pos++;
        return obj;
      }
      for (;;) {
        skipSpace();
        if (text[pos] !== '"') fail("expected an object key in double quotes");
        const key = parseString();
        if (seen.has(key)) throw new JsonProblem(`key "${key}" is repeated in the same object`, formatPath([...path, key]));
        seen.add(key);
        skipSpace();
        if (text[pos] !== ":") fail("expected ':' after the key");
        pos++;
        const value = parseValue(depth + 1, [...path, key]);
        Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
        skipSpace();
        if (text[pos] === ",") {
          pos++;
          continue;
        }
        if (text[pos] === "}") {
          pos++;
          return obj;
        }
        fail("expected ',' or '}'");
      }
    }
    if (c === "[") {
      if (depth + 1 > MAX_DEPTH) throw new JsonProblem(`nesting is deeper than ${MAX_DEPTH} levels`);
      pos++;
      const arr = [];
      skipSpace();
      if (text[pos] === "]") {
        pos++;
        return arr;
      }
      for (;;) {
        arr.push(parseValue(depth + 1, [...path, arr.length]));
        skipSpace();
        if (text[pos] === ",") {
          pos++;
          continue;
        }
        if (text[pos] === "]") {
          pos++;
          return arr;
        }
        fail("expected ',' or ']'");
      }
    }
    if (c === '"') return parseString();
    if (text.startsWith("true", pos)) {
      pos += 4;
      return true;
    }
    if (text.startsWith("false", pos)) {
      pos += 5;
      return false;
    }
    if (text.startsWith("null", pos)) {
      pos += 4;
      return null;
    }
    NUMBER.lastIndex = pos;
    const m = NUMBER.exec(text);
    if (m) {
      pos += m[0].length;
      return Number(m[0]);
    }
    fail("unexpected character");
  };

  const value = parseValue(0, []);
  skipSpace();
  if (pos < text.length) fail("unexpected content after the document");
  return value;
}
