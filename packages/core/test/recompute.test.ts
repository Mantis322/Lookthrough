import { rpc } from "@stellar/stellar-sdk";
import { expect, test, vi } from "vitest";
import { recompute, type Distribution } from "../src/client.js";
import { testnet } from "../src/config.js";
import { HistoryGapError } from "../src/types.js";
import { ASSET } from "./helpers.js";

test("a forgotten record ledger fails at once, without scanning events", async () => {
  const health = vi.spyOn(rpc.Server.prototype, "getHealth").mockResolvedValue({ oldestLedger: 500 } as rpc.Api.GetHealthResponse);
  const events = vi.spyOn(rpc.Server.prototype, "getEvents");
  const distribution = { asset: ASSET, recordLedger: 499, parent: null } as Distribution;
  await expect(recompute({ config: testnet, distribution })).rejects.toThrow(HistoryGapError);
  expect(health).toHaveBeenCalledOnce();
  expect(events).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});
