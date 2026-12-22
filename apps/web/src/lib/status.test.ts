import { expect, test } from "vitest";
import { nextStep, paidInFull, statusLabel, statusText, type StatusName } from "./status";

const timing = { recordLedger: 100, claimDeadline: 1_800_000_000n, opensAt: 1_700_000_000n, latestLedger: 90 };

test("every status says what happens next", () => {
  for (const status of Object.keys(statusLabel) as StatusName[]) expect(nextStep(status, timing).length).toBeGreaterThan(20);
  expect(nextStep("AwaitingRecord", timing)).toContain("11 ledgers");
  expect(nextStep("InReview", { ...timing, opensAt: undefined })).toContain("after the review");
});

test("a payout with everything paid says so", () => {
  expect(statusText("Open", { total: 10n, paid: 10n })).toBe("Fully paid");
  expect(statusText("Open", { total: 10n, paid: 9n })).toBe("Open for collection");
  expect(paidInFull("Reclaimed", { total: 10n, paid: 10n })).toBe(false);
});
