import type { userClient } from "@/lib/product-auth/server";
import type { Receipt } from "@/lib/receipts/contracts";

export type RenewalHistory = {
  id: string;
  cents: string;
  balance: string;
  due_on: string;
  expires_on: string | null;
  last_paid_on: string | null;
  receipts?: Receipt[];
  state: "open" | "settled" | "reopened" | "review_required";
};

export type RenewalSnapshot = {
  state: "offered" | "open" | "price_missing" | "inactive" | "review_required";
  enabled: boolean;
  active: boolean;
  today: string;
  price?: string | null;
  balance?: string | null;
  due_on?: string;
  first_due_on?: string | null;
  first_due_revision?: number | null;
  first_due_history?: { revision: number; due_on: string; previous_due?: string | null; reason: string; recorded_at: string }[] | null;
  period_id?: string | null;
  expected_previous?: string | null;
  covered_period_id?: string | null;
  expires_on?: string | null;
  days_remaining?: number | null;
  receipts?: Receipt[];
  history?: RenewalHistory[];
  reconciliation?: { period_id: string; paid_on: string; starts_on: string; expires_on: string; decision: "preserve_granted_coverage" | "derive_from_confirmed_payment"; fingerprint: string } | null;
};

export type RenewalMetrics = { current: number; expiring: number; overdue: number };
export type UpcomingDue = { id: string; first_name: string; last_name: string; due_on: string; kind: "first_due" | "membership" };

export type TransitionPreview = {
  state: "adoptable";
  enabled: boolean;
  period_id: string;
  fingerprint: string;
  paid_on: string;
  expires_on: string;
} | {
  state: "no_period" | "inactive" | "enrolled" | "pending_receipt" | "reversed"
    | "multiple_periods" | "adjusted_due" | "unpaid" | "unsettled_balance" | "ambiguous_date";
};

export function renewalInterfaceEnabled() {
  return process.env.CUEVA_MEMBERSHIP_RENEWAL_ENABLED === "1";
}

export async function readRenewal(client: Awaited<ReturnType<typeof userClient>>, student: string | null) {
  if (!renewalInterfaceEnabled()) return { snapshot: null, unavailable: false };
  const { data, error } = await client.rpc("cueva_membership_cycle_snapshot", { p_student: student });
  if (error) return { snapshot: null, unavailable: error.code !== "PGRST202" };
  return { snapshot: data as RenewalSnapshot | null, unavailable: false };
}

export async function readTransition(client: Awaited<ReturnType<typeof userClient>>, student: string) {
  const { data, error } = await client.rpc("cueva_membership_legacy_preview", { p_student: student });
  return error ? null : data as TransitionPreview | null;
}
