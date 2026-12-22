import type { Snapshot } from "@lookthrough/core";
import { expect, test } from "vitest";
import { ownersCsv } from "./csv";

const owner = (holder: string, held: boolean, ...paths: string[][]) => ({ holder, held, units: 1n, routes: paths.map((path) => ({ path, units: 1n })) });

test("owners as CSV: quoting, no formulas, exact amounts, nested routes", () => {
  const snapshot = {
    totalUnits: 3n,
    owners: [owner("GA", false, [], ["CPOOL", "CVAULT"]), owner("CHELD", true, []), owner("GNOTHING", false, [])],
    intermediaries: [
      { address: "CPOOL", kind: "blend-pool", units: 1n, token: "CT" },
      { address: "CVAULT", kind: "vault", units: 1n, token: "CT" },
    ],
  } as unknown as Snapshot;
  const leaves = [
    { index: 0, holder: "GA", amount: 123456789012345678901n },
    { index: 1, holder: "CHELD", amount: 5n },
  ];
  const csv = ownersCsv({ snapshot, leaves, currency: { decimals: 7, symbol: '=A1,"x"' }, spent: new Set([0]) });
  expect(csv).toBe(
    "\uFEFFowner,held_through,payout,token,status\r\n" +
      'GA,directly; blend-pool CPOOL > vault CVAULT,12345678901234.5678901,"\'=A1,""x""",collected\r\n' +
      'CHELD,directly,0.0000005,"\'=A1,""x""",held\r\n',
  );
  expect(ownersCsv({ snapshot, leaves, currency: { decimals: 0, symbol: "@x" } })).toContain("GA,directly; blend-pool CPOOL > vault CVAULT,123456789012345678901,'@x,unknown\r\n");
});
