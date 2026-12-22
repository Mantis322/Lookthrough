import { compareStrings } from "./allocate.js";

/** JSON with sorted keys, no whitespace and bigints as decimal strings. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v === "bigint") return v.toString();
    if (typeof v !== "object" || v === null || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => compareStrings(a, b)));
  });
}
