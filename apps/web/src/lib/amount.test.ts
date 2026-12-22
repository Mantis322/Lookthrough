import { expect, test } from "vitest";
import { formatMoney, formatUnits, parseAmount } from "./amount";

test("parses amounts into exact base units", () => {
  expect(parseAmount("1000", 7)).toBe(10_000_000_000n);
  expect(parseAmount(" 1,000.5 ", 7)).toBe(10_005_000_000n);
  expect(parseAmount("0.0000001", 7)).toBe(1n);
  expect(parseAmount("9007199254740993", 0)).toBe(9007199254740993n);
});

test("refuses anything ambiguous", () => {
  for (const bad of ["", "0", "-1", "1e3", "1,00", "1.000,5", ".5", "1.", "0.00000001", "abc", "9".repeat(60)]) {
    expect(() => parseAmount(bad, 7), bad).toThrow();
  }
});

test("formats without losing digits", () => {
  expect(formatUnits(10_000_000_000n, 7)).toBe("1,000.00");
  expect(formatUnits(1n, 7)).toBe("0.0000001");
  expect(formatUnits(5n, 0)).toBe("5");
  expect(formatMoney(3_000_000_000n, { decimals: 7, symbol: "DUSD" })).toBe("300.00 DUSD");
  expect(formatMoney(15_000_000n, { decimals: 7, symbol: "DUSD" })).toBe("1.50 DUSD");
});
