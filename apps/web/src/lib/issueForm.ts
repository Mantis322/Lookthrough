import { Asset, StrKey } from "@stellar/stellar-sdk";

export const SECONDS_PER_LEDGER = 5;
/** ledgers the announcement itself may take to be included */
const MIN_AHEAD = 6;

/** A token contract id, or "CODE:ISSUER" for a classic asset. */
export function parseToken(text: string, passphrase: string): string {
  const clean = text.trim();
  if (StrKey.isValidContract(clean)) return clean;
  if (clean.toUpperCase() === "XLM") return Asset.native().contractId(passphrase);
  const [code = "", issuer = "", extra] = clean.split(":");
  if (extra === undefined && /^[A-Za-z0-9]{1,12}$/.test(code) && StrKey.isValidEd25519PublicKey(issuer)) {
    return new Asset(code, issuer).contractId(passphrase);
  }
  throw new Error("Enter XLM, a token contract id (C…) or a classic asset as CODE:ISSUER.");
}

export interface Schedule {
  recordLedger: number;
  reviewSecs: bigint;
  claimDeadline: bigint;
}

/** `recordAt` and `deadline` are datetime-local values, read in the user's time zone. */
export function parseSchedule(input: { recordAt: string; reviewMinutes: string; deadline: string }, latestLedger: number, nowMs: number): Schedule {
  const record = new Date(input.recordAt).getTime();
  if (!Number.isFinite(record)) throw new FieldError("recordAt", "Choose the record date and time.");
  const ahead = Math.ceil((record - nowMs) / 1000 / SECONDS_PER_LEDGER);
  if (ahead < MIN_AHEAD) throw new FieldError("recordAt", "Choose a time at least one minute from now.");
  if (latestLedger + ahead > 0xffffffff) throw new FieldError("recordAt", "That date is too far away.");
  if (!/^\d{1,6}$/.test(input.reviewMinutes.trim())) throw new FieldError("reviewMinutes", "Enter whole minutes, such as 60.");
  const reviewSecs = Number(input.reviewMinutes) * 60;
  const deadline = new Date(input.deadline).getTime();
  if (!Number.isFinite(deadline)) throw new FieldError("deadline", "Choose the claim deadline.");
  if (deadline <= record + reviewSecs * 1000) throw new FieldError("deadline", "The deadline must be after the record date plus the review time.");
  return { recordLedger: latestLedger + ahead, reviewSecs: BigInt(reviewSecs), claimDeadline: BigInt(Math.floor(deadline / 1000)) };
}

export class FieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

/** Runs one field's parser so its message lands next to that field. */
export function field<T>(name: string, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw new FieldError(name, (error as Error).message);
  }
}

