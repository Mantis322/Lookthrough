import { Account, Keypair, MuxedAccount } from "@stellar/stellar-sdk";
import { expect, test } from "vitest";
import { parseDestination } from "./destination";

test("reads plain and muxed addresses and refuses the rest", () => {
  const g = Keypair.random().publicKey();
  const m = new MuxedAccount(new Account(g, "0"), "7").accountId();
  expect(parseDestination(` ${g} `)).toEqual({ to: g, base: g });
  expect(parseDestination(m)).toEqual({ to: m, base: g });
  for (const bad of ["", "G123", "Wnope", g.slice(0, -1) + (g.endsWith("A") ? "B" : "A")]) expect(() => parseDestination(bad)).toThrow();
});
