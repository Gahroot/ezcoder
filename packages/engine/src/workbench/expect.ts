/** Client-side JSON Schema subset validation, JSON pointers, expectations and `${var}` interpolation. */

export type JsonSchema = Record<string, unknown>;
export interface SchemaIssue {
  path: string;
  message: string;
}

const typeOf = (value: unknown) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
const record = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const num = (value: unknown) => (typeof value === "number" ? value : undefined);

/** Subset: type/properties/required/additionalProperties:false/enum/items/min/max/pattern. */
export function validateJsonSchema(schema: JsonSchema, value: unknown, path = ""): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const at = path || "/";
  const options = Array.isArray(schema.enum) ? schema.enum : undefined;
  if (options && !options.some((option) => deepEqual(option, value)))
    issues.push({ path: at, message: `must be one of ${JSON.stringify(options)}` });
  const actual = typeOf(value);
  const type = typeof schema.type === "string" ? schema.type : undefined;
  if (type) {
    const ok =
      type === actual ||
      (type === "integer" && Number.isInteger(value)) ||
      (type === "number" && actual === "number");
    if (!ok) return [...issues, { path: at, message: `must be ${type}` }];
  }
  if (typeof value === "number") {
    const min = num(schema.minimum);
    const max = num(schema.maximum);
    if (min !== undefined && value < min) issues.push({ path: at, message: `must be >= ${min}` });
    if (max !== undefined && value > max) issues.push({ path: at, message: `must be <= ${max}` });
  }
  if (typeof value === "string") {
    const min = num(schema.minLength);
    const max = num(schema.maxLength);
    if (min !== undefined && value.length < min)
      issues.push({ path: at, message: `must have at least ${min} characters` });
    if (max !== undefined && value.length > max)
      issues.push({ path: at, message: `must have at most ${max} characters` });
    if (typeof schema.pattern === "string") {
      let pattern: RegExp | undefined;
      try {
        pattern = new RegExp(schema.pattern, "u");
      } catch {
        // An app schema we cannot compile is the server's job to enforce.
      }
      if (pattern && !pattern.test(value))
        issues.push({ path: at, message: `must match ${schema.pattern}` });
    }
  }
  if (Array.isArray(value)) {
    const min = num(schema.minItems);
    const max = num(schema.maxItems);
    if (min !== undefined && value.length < min)
      issues.push({ path: at, message: `must have at least ${min} items` });
    if (max !== undefined && value.length > max)
      issues.push({ path: at, message: `must have at most ${max} items` });
    const items = record(schema.items);
    if (items)
      value.forEach((item, i) => issues.push(...validateJsonSchema(items, item, `${path}/${i}`)));
  }
  const object = record(value);
  if (object) {
    const properties = record(schema.properties) ?? {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required)
      if (typeof key === "string" && !Object.hasOwn(object, key))
        issues.push({ path: `${path}/${escape(key)}`, message: "is required" });
    for (const [key, item] of Object.entries(object)) {
      const child = Object.hasOwn(properties, key) ? record(properties[key]) : undefined;
      if (child) issues.push(...validateJsonSchema(child, item, `${path}/${escape(key)}`));
      else if (schema.additionalProperties === false)
        issues.push({ path: `${path}/${escape(key)}`, message: "is not allowed" });
    }
  }
  return issues;
}

const escape = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1");

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeOf(a) !== typeOf(b) || typeof a !== "object" || a === null) return false;
  if (Array.isArray(a))
    return (
      a.length === (b as unknown[]).length && a.every((x, i) => deepEqual(x, (b as unknown[])[i]))
    );
  const ak = Object.keys(a);
  const bo = b as Record<string, unknown>;
  return (
    ak.length === Object.keys(bo).length &&
    ak.every((k) => Object.hasOwn(bo, k) && deepEqual((a as Record<string, unknown>)[k], bo[k]))
  );
}

/** RFC 6901 pointer; a leading `#` (URI fragment form) is accepted, `#` alone is the root. */
export function getPointer(value: unknown, pointer: string): unknown {
  const raw = pointer.startsWith("#") ? pointer.slice(1) : pointer;
  if (raw === "") return value;
  if (!raw.startsWith("/")) throw new Error(`JSON pointer must start with "/": ${pointer}`);
  const fragment = pointer.startsWith("#");
  let current = value;
  for (const part of raw.slice(1).split("/")) {
    const decoded = fragment ? decodeURIComponent(part) : part;
    const key = decoded.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(current) && /^\d+$/.test(key)) current = current[Number(key)];
    else if (record(current) && Object.hasOwn(current as object, key))
      current = (current as Record<string, unknown>)[key];
    else return undefined;
  }
  return current;
}

export const EXPECT_OPS = ["==", "!=", "exists", "contains", ">", "<", "length=="] as const;
export type ExpectOp = (typeof EXPECT_OPS)[number];
export interface Expectation {
  pointer: string;
  op: ExpectOp;
  value?: unknown;
}
export interface ExpectationResult {
  expect: string;
  ok: boolean;
  actual?: unknown;
}

/** `'<json-pointer> <op> <json>'`, e.g. `/items length== 2`, `/user/email exists`. */
export function parseExpectation(text: string): Expectation {
  const match = /^\s*(\S+)\s+(==|!=|exists|contains|>|<|length==)(?:\s+([\s\S]+?))?\s*$/.exec(text);
  if (!match) throw new Error(`Bad expectation "${text}". Use '<json-pointer> <op> <json>'.`);
  const [, pointer, op, operand] = match as unknown as [string, string, ExpectOp, string?];
  if (pointer !== "#" && !pointer.replace(/^#/, "").startsWith("/"))
    throw new Error(
      `Bad expectation "${text}": the pointer must start with "/" (or "#" for the root).`,
    );
  if (op === "exists") {
    if (operand !== undefined) throw new Error(`"exists" takes no value: ${text}`);
    return { pointer, op };
  }
  if (operand === undefined) throw new Error(`"${op}" needs a JSON value: ${text}`);
  let value: unknown;
  try {
    value = JSON.parse(operand);
  } catch {
    throw new Error(`Expectation value must be JSON (quote strings): ${text}`);
  }
  if ((op === ">" || op === "<" || op === "length==") && typeof value !== "number")
    throw new Error(`"${op}" needs a number: ${text}`);
  return { pointer, op, value };
}

export function checkExpectation(subject: unknown, expectation: Expectation): boolean {
  const actual = getPointer(subject, expectation.pointer);
  const value = expectation.value;
  switch (expectation.op) {
    case "==":
      return deepEqual(actual, value);
    case "!=":
      return !deepEqual(actual, value);
    case "exists":
      return actual !== undefined;
    case "contains":
      if (typeof actual === "string") return typeof value === "string" && actual.includes(value);
      if (Array.isArray(actual)) return actual.some((item) => deepEqual(item, value));
      return (
        typeof value === "string" && !!record(actual) && Object.hasOwn(actual as object, value)
      );
    case ">":
      return typeof actual === "number" && actual > (value as number);
    case "<":
      return typeof actual === "number" && actual < (value as number);
    case "length==":
      return (typeof actual === "string" || Array.isArray(actual)) && actual.length === value;
  }
}

const clipActual = (value: unknown) => {
  const text = JSON.stringify(value);
  return text !== undefined && text.length > 300 ? `${text.slice(0, 300)}…` : value;
};

export function evaluateExpectations(subject: unknown, texts: string[]): ExpectationResult[] {
  return texts.map((text) => {
    const expectation = parseExpectation(text);
    const ok = checkExpectation(subject, expectation);
    return ok
      ? { expect: text, ok }
      : { expect: text, ok, actual: clipActual(getPointer(subject, expectation.pointer)) };
  });
}

/**
 * `${name}`, `${name.a.0}` or `${name/a/0}` read saved workflow vars. A string that is exactly one
 * placeholder keeps the value's JSON type; placeholders inside text are stringified.
 */
export function interpolate(value: unknown, vars: Record<string, unknown>): unknown {
  if (typeof value === "string") {
    const read = (expr: string) => {
      const [, name, rest] = /^([\w-]+)(.*)$/.exec(expr.trim()) ?? [];
      if (!name || !Object.hasOwn(vars, name))
        throw new Error(`Unknown workflow variable: ${expr}`);
      const pointer = rest!.startsWith("/")
        ? rest!
        : rest!
            .split(".")
            .filter(Boolean)
            .map((part) => `/${escape(part)}`)
            .join("");
      const result = getPointer(vars[name], pointer);
      if (result === undefined) throw new Error(`Workflow variable ${expr} is undefined.`);
      return result;
    };
    const whole = /^\$\{([^}]+)\}$/.exec(value);
    if (whole) return read(whole[1]!);
    return value.replace(/\$\{([^}]+)\}/g, (_match, expr: string) => {
      const result = read(expr);
      return typeof result === "string" ? result : JSON.stringify(result);
    });
  }
  if (Array.isArray(value)) return value.map((item) => interpolate(item, vars));
  const object = record(value);
  if (object)
    return Object.fromEntries(Object.entries(object).map(([k, v]) => [k, interpolate(v, vars)]));
  return value;
}
