import assert from "node:assert/strict";
import test from "node:test";
import { readRenewalQuota } from "../src/lib/students/overview.ts";
import { inboxWindow } from "../src/lib/notifications/inbox-window.ts";

test("first dues use the business date and remain distinct from paid coverage", () => {
  const base = { active: true, today: "2026-12-12", first_due_on: "2026-12-10" };
  for (const period_id of [null, "open-period"]) {
    const snapshot = { ...base, period_id, state: period_id ? "open" : "offered" };
    assert.deepEqual(readRenewalQuota(snapshot), { quota: "overdue", dueOn: base.first_due_on, balance: null });
    for (const first_due_on of [base.today, "2026-12-13"]) {
      assert.equal(readRenewalQuota({ ...snapshot, first_due_on }).quota, "pending");
    }
  }
  assert.equal(readRenewalQuota({ ...base, active: false }).quota, "inactive");
  assert.equal(readRenewalQuota({ ...base, state: "review_required" }).quota, "review");
  assert.equal(readRenewalQuota({ ...base, first_due_on: null }).quota, "missing");
  const covered = readRenewalQuota({ ...base, expires_on: base.today, days_remaining: 0 });
  assert.equal(covered.quota, "paid");
  assert.equal(covered.dueOn, base.today);
});

test("inbox windows expose every notice once with one lookahead row", () => {
  for (const invalid of [undefined, ["2"], "-1", "0", "2.3", "1e6", "9999999999999"]) {
    assert.equal(inboxWindow(invalid).page, 1);
  }
  for (const count of [0, 49, 50, 51, 100, 101]) {
    const notices = Array.from({ length: count }, (_, i) => i);
    const visible = [];
    for (let page = 1; page <= 4; page++) {
      const { from, to, size } = inboxWindow(String(page));
      const rows = notices.slice(from, to + 1);
      visible.push(...rows.slice(0, size));
      if (rows.length <= size) break;
    }
    assert.deepEqual(visible, notices);
  }
});
