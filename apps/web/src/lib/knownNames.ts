import type { Names } from "../components/names";

const KEY = "lookthrough-names";

/** Names this browser learned from its own sandbox runs; chain data has none. */
export function knownNames(): Names {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Names;
  } catch {
    return {};
  }
}

export function rememberNames(names: Names): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...knownNames(), ...names }));
  } catch {
    // without storage the addresses are shown as they are
  }
}
