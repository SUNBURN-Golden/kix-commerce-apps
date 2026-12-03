import { canonicalStringify, compareCodePoints } from "#kix-sdk-0/jsonschema";
import { isRecord } from "./record.js";
import type { ResaleReadWatermark } from "./resale-market-reads.js";
import { ProtocolError } from "./types.js";

export type Schema = {
  $ref?: string;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  allOf?: Schema[];
  oneOf?: Schema[];
  if?: Schema;
  then?: Schema;
  else?: Schema;
  not?: Schema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  items?: Schema;
  maxItems?: number;
};

const jsonType = (value: unknown) => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

export function sameReadWatermark(left: ResaleReadWatermark, right: ResaleReadWatermark): boolean {
  const keys = ["source", "generation", "journal_entries", "logical_time_ms", "token"] as const;
  return keys.every(key => left[key] === right[key]);
}

/** Validates the OpenAPI read schema vocabulary, including conditional watermark fields. */
export function matchesReadSchema(value: unknown, schema: Schema, components: Record<string, Schema> = {}): boolean {
  const check = (child: Schema) => matchesReadSchema(value, child, components);
  if (schema.$ref !== undefined) {
    const name = /^#\/components\/schemas\/(\w+)$/.exec(schema.$ref)?.[1];
    const referenced = name && Object.hasOwn(components, name) ? components[name] : undefined;
    if (!referenced || !check(referenced)) return false;
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type && ![schema.type].flat().some(type =>
    type === "integer" ? Number.isInteger(value) : type === jsonType(value))) return false;
  if (schema.allOf && !schema.allOf.every(check)) return false;
  if (schema.oneOf && schema.oneOf.filter(check).length !== 1) return false;
  if (schema.not && check(schema.not)) return false;
  if (schema.if) {
    const condition = check(schema.if) ? schema.then : schema.else;
    if (condition && !check(condition)) return false;
  }
  if (isRecord(value)) {
    if (schema.required?.some(key => !Object.hasOwn(value, key))) return false;
    return Object.entries(value).every(([key, child]) => {
      const property = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
      return property ? matchesReadSchema(child, property, components) : schema.additionalProperties !== false;
    });
  }
  if (typeof value === "string") {
    // In Unicode mode this range matches only unpaired surrogates.
    const length = [...value].length;
    return !/[\uD800-\uDFFF]/u.test(value) && length >= (schema.minLength ?? 0) && length <= (schema.maxLength ?? Infinity) &&
      (schema.pattern === undefined || new RegExp(schema.pattern, "u").test(value));
  }
  if (typeof value === "number") return value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
  if (Array.isArray(value)) {
    const { items } = schema;
    return value.length <= (schema.maxItems ?? Infinity) && (!items || value.every(child => matchesReadSchema(child, items, components)));
  }
  return true;
}

export function hasSurroundingWhitespace(id: string): boolean {
  const first = id.charCodeAt(0);
  const last = id.charCodeAt(id.length - 1);
  // The producer's str.strip() also treats the four C0 separators as whitespace.
  return /^\p{White_Space}|\p{White_Space}$/u.test(id) ||
    (first >= 0x1c && first <= 0x1f) || (last >= 0x1c && last <= 0x1f);
}

function serializeReadInput(value: unknown): string {
  if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)) {
    // The read gate expects integer JSON tokens and hashes their full decimal form.
    return BigInt(value).toString();
  }
  if (isRecord(value)) {
    const fields = Object.keys(value).sort(compareCodePoints).map(key =>
      `${JSON.stringify(key)}:${serializeReadInput(value[key])}`);
    return `{${fields.join(",")}}`;
  }
  return canonicalStringify(value);
}

/** Detach and validate the same input before a local observation or a loopback exchange. */
export function parseReadInput<T>(value: T, schema: Schema, components?: Record<string, Schema>): { input: T; serialized: string } {
  try {
    const serialized = serializeReadInput(value);
    const input = JSON.parse(serialized);
    if (!matchesReadSchema(input, schema, components)) throw new Error("schema");
    const { actor, listing_id, right_id, holder_role, operation_id, trace_id, subject } = input;
    if ([actor, listing_id, right_id, holder_role, operation_id, trace_id, ...Object.values(subject ?? {})]
      .some(id => id !== undefined && hasSurroundingWhitespace(id))) throw new Error("identifier");
    return { input, serialized };
  } catch {
    throw new ProtocolError("Resale read input differs from the published request schema.", "READ_REQUEST_INVALID");
  }
}
