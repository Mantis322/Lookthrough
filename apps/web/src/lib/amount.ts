const MAX_I128 = (1n << 127n) - 1n;

/** "1,000.50" to base units, by string only so nothing is ever rounded. */
export function parseAmount(text: string, decimals: number): bigint {
  const clean = text.trim();
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(clean)) throw new Error("Enter a number such as 1000 or 1,000.50.");
  const [whole = "", fraction = ""] = clean.replaceAll(",", "").split(".");
  if (fraction.length > decimals) throw new Error(`Use at most ${decimals} decimal places.`);
  const units = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (units === 0n) throw new Error("The amount must be more than zero.");
  if (units > MAX_I128) throw new Error("The amount is too large.");
  return units;
}

/** Exact decimal string with grouping and at least two places. */
export function formatUnits(units: bigint, decimals: number): string {
  const sign = units < 0n ? "-" : "";
  const digits = (units < 0n ? -units : units).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "").padEnd(Math.min(2, decimals), "0");
  return sign + whole + (fraction && `.${fraction}`);
}

export interface Currency {
  decimals: number;
  symbol: string;
}

/** The token's own symbol, never a currency sign: anyone can issue a token called anything. */
export const formatMoney = (units: bigint, { decimals, symbol }: Currency): string => `${formatUnits(units, decimals)} ${symbol}`;
