import { ContractError, FollowUpError, HistoryGapError, InconsistentHistoryError, ReconciliationError } from "@lookthrough/core";

/** What happened and what to do next. */
export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
  if (error instanceof ContractError || error instanceof FollowUpError) return message;
  if (error instanceof HistoryGapError) {
    return /^The evidence/.test(message)
      ? "This evidence file is incomplete for this payout. Get the file that was saved when it was published."
      : "Testnet no longer keeps all the events this needs; it holds about seven days. Load the evidence file under \u201cCheck it yourself\u201d on the payout's page.";
  }
  if (error instanceof InconsistentHistoryError) {
    return "The events add up to an impossible balance, so part of the history is missing. Load this payout's evidence file on its page.";
  }
  if (error instanceof ReconciliationError) {
    return "The replayed balances differ from what the contracts hold now. If tokens are moving, wait a few seconds and try again. If the payout is more than a week old, load its evidence file on the payout page.";
  }
  if (/account not found/i.test(message)) {
    return "This account does not exist on testnet yet. Fund it with Friendbot, then try again.";
  }
  if (/failed to fetch|fetch failed|networkerror|network error|timeout|status code (429|5\d\d)/i.test(message)) {
    return "Testnet did not answer. Check your connection, wait a moment and try again.";
  }
  if (/reject|declin|cancel+ed by|denied/i.test(message)) return "The request was rejected in the wallet. Nothing was sent.";
  return message;
}
