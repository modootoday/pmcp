import type { Receipt } from "../types.js";

export const READ_WINDOW_MS = 24 * 60 * 60 * 1000;

const shortKey = (key: string) => (key.startsWith("@") ? key : key.slice(0, 8));

// One line under a sent message: who has it and who acknowledged it.
export function receiptLine(receipts: readonly Receipt[]): string {
  if (receipts.length === 0) return "  receipts: none yet";
  const parts = receipts.map((receipt) => {
    if (receipt.ackedAt)
      return `${shortKey(receipt.key)} acked ${receipt.ackedAt}`;
    return `${shortKey(receipt.key)} delivered ${receipt.deliveredAt}`;
  });
  return `  receipts: ${parts.join("; ")}`;
}

// An acknowledged message leaves the plain inbox; this keeps it findable after a compaction.
export function readHint(count: number): string | undefined {
  if (count === 0) return undefined;
  return `${count} read in the last 24h: pmcp sessions inbox --history`;
}
