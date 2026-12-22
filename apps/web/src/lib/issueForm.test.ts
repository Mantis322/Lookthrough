import { expect, test } from "vitest";
import { parseSchedule, parseToken } from "./issueForm";

const now = new Date("2026-12-22T10:00").getTime();
const good = { recordAt: "2026-12-22T11:00", reviewMinutes: "60", deadline: "2027-01-22T10:00" };

test("turns dates into a ledger and unix seconds", () => {
  const s = parseSchedule(good, 1000, now);
  expect(s.recordLedger).toBe(1000 + 720);
  expect(s.reviewSecs).toBe(3600n);
  expect(s.claimDeadline).toBe(BigInt(new Date(good.deadline).getTime() / 1000));
});

test("refuses a past record date and a deadline inside the review", () => {
  expect(() => parseSchedule({ ...good, recordAt: "2026-12-22T09:00" }, 1, now)).toThrow(/minute/);
  expect(() => parseSchedule({ ...good, deadline: "2026-12-22T11:30" }, 1, now)).toThrow(/after the record date/);
  expect(() => parseSchedule({ ...good, reviewMinutes: "1.5" }, 1, now)).toThrow(/whole minutes/);
});

test("accepts contract ids and classic assets only", () => {
  const passphrase = "Test SDF Network ; September 2015";
  expect(parseToken("USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5", passphrase)).toMatch(/^C[A-Z2-7]{55}$/);
  expect(() => parseToken("USDC", passphrase)).toThrow();
});
