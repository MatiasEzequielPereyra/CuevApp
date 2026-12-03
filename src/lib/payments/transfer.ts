import type { RenewalSnapshot } from "./membership";

export type TransferDestination = {
  version: number;
  holder: string;
  alias: string;
  account: string | null;
  institution: string | null;
  enabled: boolean;
};

export type TransferQuote = {
  owner: string;
  cents: string;
  period: string | null;
  previous: string | null;
  due: string;
  destination: TransferDestination;
};

export function transferAmount(snapshot: RenewalSnapshot | null): string | null {
  if (!snapshot?.active || !snapshot.enabled || snapshot.receipts?.some(receipt => receipt.state === "pending")) return null;
  const amount = snapshot.state === "open" ? snapshot.balance : snapshot.state === "offered" ? snapshot.price : null;
  return amount && /^[1-9]\d{0,11}$/.test(amount) ? amount : null;
}

export function transferFingerprint(quote: TransferQuote) {
  return JSON.stringify([quote.owner, quote.period, quote.previous, quote.cents, quote.due, quote.destination.version]);
}
