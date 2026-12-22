import { useSyncExternalStore } from "react";

export interface Location {
  /** path segments, "#/d/3" is ["d", "3"] */
  segments: string[];
  query: URLSearchParams;
}

export function parseHash(hash: string): Location {
  const [path = "", query = ""] = hash.replace(/^#/, "").split("?", 2);
  return { segments: path.split("/").filter(Boolean), query: new URLSearchParams(query) };
}

/** Distribution ids are u64 and start at 1. */
export function parseId(text: string | null | undefined): bigint | undefined {
  if (!text || !/^[1-9][0-9]{0,19}$/.test(text)) return undefined;
  const id = BigInt(text);
  return id < 1n << 64n ? id : undefined;
}

const subscribe = (notify: () => void) => {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
};

export function useLocation(): Location {
  return parseHash(useSyncExternalStore(subscribe, () => window.location.hash));
}
