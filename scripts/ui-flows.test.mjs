/**
 * Regression tests for the UI flow de-duplication block in index.html.
 *
 * A single business event can reach effectiveFlows() twice: once as a manager
 * confirmation stored in the private Gist (DB.months[].flows) and once as a
 * back-end verified record in data.json (DAILY.flowsAuto). Confirmations
 * written by v4.4+ carry `src` and de-duplicate by id; older confirmations
 * have no `src` and can only be matched on evidence.
 *
 * 2026-08-22 incident: the 2026-08-20 BRK/B in-kind transfer (+387,550.80 into
 * Webull) was counted twice, turning a +23,082.17 month-to-date gross gain into
 * -364,468.63. These tests pin the fix and the cases it must NOT collapse.
 *
 * The block is extracted from index.html so the page stays a single file.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

const START = "/* flow-dedupe:start";
const END = "/* flow-dedupe:end */";
const from = html.indexOf(START);
const to = html.indexOf(END);
assert.ok(from >= 0 && to > from, "index.html must carry the flow-dedupe block");
assert.equal(html.indexOf(START, from + 1), -1, "the flow-dedupe block must appear once");
const block = html.slice(from, to);

// Same helper the page uses, so the extracted block behaves identically.
const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
const effectiveFlows = (months, flowsAuto) =>
  new Function("DB", "DAILY", "num", `${block}\nreturn effectiveFlows();`)(
    { months }, { flowsAuto }, num
  );
const sum = flows => Number(flows.reduce((s, f) => s + num(f.amount), 0).toFixed(2));
const month = (ym, flows) => [{ ym, flows }];

const TRANSFER = 387550.80;
const AUTO_BRKB = {
  id: "6f1c9a2b7d4e8503",
  date: "2026-08-20",
  acct: "webull",
  amount: TRANSFER,
  desc: "verified external asset transfer BRK/B 780 from IB-HK (FOP; notification 2026-08-21 HKT)",
  reason: "verified external asset transfer ib-hk-webull-brkb-20260820-780-v1",
  effective: true
};
const legacyBrkb = (over = {}) => ({
  id: "man-1", src: "", date: "2026-08-20", acct: "webull", amount: TRANSFER,
  note: "BRK/B 780 股自 IB-HK 实物转入", ...over
});

test("legacy confirmation without src absorbs the matching verified auto flow", () => {
  const flows = effectiveFlows(month("2026-08", [legacyBrkb()]), [AUTO_BRKB]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
  assert.equal(flows[0].id, "man-1");
});

test("legacy confirmation with an empty note still matches on date, account and amount", () => {
  const flows = effectiveFlows(month("2026-08", [legacyBrkb({ note: "" })]), [AUTO_BRKB]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
});

test("the existing src link keeps de-duplicating", () => {
  const linked = legacyBrkb({ id: "man-2", src: AUTO_BRKB.id, note: "" });
  const flows = effectiveFlows(month("2026-08", [linked]), [AUTO_BRKB]);
  assert.equal(flows.length, 1);
  assert.equal(flows[0].id, "man-2");
});

test("a verified auto flow with no confirmation at all still counts once", () => {
  const flows = effectiveFlows([], [AUTO_BRKB]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
  assert.equal(flows[0].automatic, true);
});

test("month-to-date gross gain is right once the event is counted once", () => {
  const closing = 1105447.13;   // Schwab-HK 599,842.58 + Webull 505,604.55 (2026-08-21)
  const opening = 694814.16;    // 2026-07-31 starting basis
  const once = effectiveFlows(month("2026-08", [legacyBrkb()]), [AUTO_BRKB]);
  assert.equal(Number((closing - opening - sum(once)).toFixed(2)), 23082.17);
  // What the double count produced before the fix, kept as the failure signature.
  assert.equal(Number((closing - opening - TRANSFER * 2).toFixed(2)), -364468.63);
});

test("two genuine same-day, same-account transfers of equal size stay two", () => {
  const manualA = { id: "m-a", src: "", date: "2026-08-20", acct: "schwab", amount: 10000, note: "wire ref 1001" };
  const manualB = { id: "m-b", src: "", date: "2026-08-20", acct: "schwab", amount: 10000, note: "wire ref 1002" };
  const autoA = { id: "auto-a", date: "2026-08-20", acct: "schwab", amount: 10000, desc: "external transfer wire ref 1001", reason: "verified external asset transfer wire-1001", effective: true };
  const autoB = { id: "auto-b", date: "2026-08-20", acct: "schwab", amount: 10000, desc: "external transfer wire ref 1002", reason: "verified external asset transfer wire-1002", effective: true };
  const flows = effectiveFlows(month("2026-08", [manualA, manualB]), [autoA, autoB]);
  assert.equal(flows.length, 2);
  assert.equal(sum(flows), 20000);
});

test("one confirmation cannot swallow two distinct verified flows", () => {
  const autoB = { ...AUTO_BRKB, id: "second-auto", reason: "verified external asset transfer ib-hk-webull-brkb-20260820-780-second" };
  const flows = effectiveFlows(month("2026-08", [legacyBrkb({ note: "" })]), [AUTO_BRKB, autoB]);
  assert.equal(flows.length, 2);
  assert.equal(sum(flows), Number((TRANSFER * 2).toFixed(2)));
});

test("contradicting instrument evidence on the same day is not merged", () => {
  const manual = legacyBrkb({ note: "AAPL 100 股自券商转入" });
  const auto = { ...AUTO_BRKB, desc: "verified external asset transfer BRK/B 780 from IB-HK" };
  const flows = effectiveFlows(month("2026-08", [manual]), [auto]);
  assert.equal(flows.length, 2);
});

test("a legacy wrong account still merges on same-day instrument and quantity evidence", () => {
  const manual = legacyBrkb({ acct: "schwab" });
  const flows = effectiveFlows(month("2026-08", [manual]), [AUTO_BRKB]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
  assert.equal(flows[0].id, "man-1");
});

test("different accounts without matching instrument and quantity stay separate", () => {
  const manual = legacyBrkb({ acct: "schwab", note: "external cash transfer" });
  const flows = effectiveFlows(month("2026-08", [manual]), [AUTO_BRKB]);
  assert.equal(flows.length, 2);
});

test("a rehashed verified auto record counts once", () => {
  const rehashed = {
    ...AUTO_BRKB,
    id: "rehashed-auto",
    desc: "verified BRK/B 780 transfer from IB-HK into Webull"
  };
  const flows = effectiveFlows([], [AUTO_BRKB, rehashed]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
});

test("a rehashed verified auto record on the adjacent notification day counts once", () => {
  const notificationDay = {
    ...AUTO_BRKB,
    id: "notification-day-auto",
    date: "2026-08-21",
    desc: "BRK/B 780 shares received from IB-HK"
  };
  const flows = effectiveFlows([], [AUTO_BRKB, notificationDay]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
});

test("verified auto records with different references remain separate", () => {
  const autoA = { ...AUTO_BRKB, id: "wire-a", amount: 10000, desc: "external wire reference 1001", reason: "verified external asset transfer wire-1001" };
  const autoB = { ...AUTO_BRKB, id: "wire-b", amount: 10000, desc: "external wire reference 1002", reason: "verified external asset transfer wire-1002" };
  const flows = effectiveFlows([], [autoA, autoB]);
  assert.equal(flows.length, 2);
  assert.equal(sum(flows), 20000);
});

test("verified auto records with different instruments remain separate", () => {
  const brkb = { ...AUTO_BRKB, id: "asset-brkb", amount: 10000, desc: "BRK/B 20", reason: "verified external asset transfer ib-webull-brkb-20" };
  const aapl = { ...AUTO_BRKB, id: "asset-aapl", amount: 10000, desc: "AAPL 20", reason: "verified external asset transfer ib-webull-aapl-20" };
  const flows = effectiveFlows([], [brkb, aapl]);
  assert.equal(flows.length, 2);
  assert.equal(sum(flows), 20000);
});

test("a different amount beyond the cent tolerance is never merged", () => {
  const flows = effectiveFlows(month("2026-08", [legacyBrkb({ amount: TRANSFER + 0.02 })]), [AUTO_BRKB]);
  assert.equal(flows.length, 2);
});

test("a sub-cent rounding difference is still the same event", () => {
  const flows = effectiveFlows(month("2026-08", [legacyBrkb({ amount: TRANSFER + 0.004 })]), [AUTO_BRKB]);
  assert.equal(flows.length, 1);
});

test("dates two days apart are never merged", () => {
  const flows = effectiveFlows(month("2026-08", [legacyBrkb({ date: "2026-08-18" })]), [AUTO_BRKB]);
  assert.equal(flows.length, 2);
});

test("an adjacent-day confirmation merges only on shared evidence", () => {
  const withEvidence = effectiveFlows(month("2026-08", [legacyBrkb({ date: "2026-08-21" })]), [AUTO_BRKB]);
  assert.equal(withEvidence.length, 1, "notification-date booking of the same transfer");
  const withoutEvidence = effectiveFlows(
    month("2026-08", [legacyBrkb({ date: "2026-08-21", note: "" })]), [AUTO_BRKB]
  );
  assert.equal(withoutEvidence.length, 2, "no evidence across days stays two events");
});

test("non-effective auto records never reach the calculation", () => {
  const pending = { ...AUTO_BRKB, id: "pending", effective: false };
  const flows = effectiveFlows([], [pending]);
  assert.equal(flows.length, 0);
});

test("unrelated confirmations in the same month are untouched", () => {
  const other = { id: "m-x", src: "", date: "2026-08-05", acct: "schwab", amount: 2500, note: "现金转入" };
  const flows = effectiveFlows(month("2026-08", [other, legacyBrkb()]), [AUTO_BRKB]);
  assert.equal(flows.length, 2);
  assert.equal(sum(flows), Number((TRANSFER + 2500).toFixed(2)));
});

/* ---------------------------------------------------------------------------
 * 2026-08-22 hardening: identifying a flow by its event means the account field
 * is no longer part of the key, so the pairing runs in two rounds (same account
 * first, then across accounts) and the cross-account round demands positive
 * evidence. Same `reason` (it embeds the stable externalRef) is one event;
 * a different `reason` is two, whatever the descriptions happen to say.
 * ------------------------------------------------------------------------- */

const autoAt = over => ({ ...AUTO_BRKB, ...over });

test("a wrong-account legacy confirmation still nets to a single transfer", () => {
  const flows = effectiveFlows(month("2026-08", [legacyBrkb({ acct: "schwab" })]), [AUTO_BRKB]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
});

test("crossing accounts without any evidence never merges, even on the same day", () => {
  const manual = legacyBrkb({ acct: "schwab", note: "现金转入" });
  const flows = effectiveFlows(month("2026-08", [manual]), [autoAt({ desc: "external cash transfer" })]);
  assert.equal(flows.length, 2);
  assert.equal(sum(flows), Number((TRANSFER * 2).toFixed(2)));
});

test("crossing accounts merges on a shared quantity alone", () => {
  const manual = legacyBrkb({ acct: "schwab", note: "实物转入 780" });
  const flows = effectiveFlows(month("2026-08", [manual]), [autoAt({ desc: "verified transfer 780 units" })]);
  assert.equal(flows.length, 1);
});

test("crossing accounts merges on a shared instrument alone", () => {
  const manual = legacyBrkb({ acct: "schwab", note: "BRKB 实物转入" });
  const flows = effectiveFlows(month("2026-08", [manual]), [autoAt({ desc: "verified transfer BRKB in kind" })]);
  assert.equal(flows.length, 1);
});

test("a shared instrument with a contradicting quantity is a conflict, not a match", () => {
  const manual = legacyBrkb({ acct: "schwab", note: "BRK/B 500 股自 IB-HK 实物转入" });
  const flows = effectiveFlows(month("2026-08", [manual]), [AUTO_BRKB]);
  assert.equal(flows.length, 2);
});

test("crossing accounts on the adjacent day still merges when the evidence matches", () => {
  const manual = legacyBrkb({ acct: "schwab", date: "2026-08-21" });
  const flows = effectiveFlows(month("2026-08", [manual]), [AUTO_BRKB]);
  assert.equal(flows.length, 1);
});

test("crossing accounts on the adjacent day without evidence stays two", () => {
  const manual = legacyBrkb({ acct: "schwab", date: "2026-08-21", note: "" });
  const flows = effectiveFlows(month("2026-08", [manual]), [AUTO_BRKB]);
  assert.equal(flows.length, 2);
});

test("the same-account candidate is consumed before the cross-account one", () => {
  const right = legacyBrkb({ id: "m-right", acct: "webull" });
  const wrong = legacyBrkb({ id: "m-wrong", acct: "schwab" });
  const flows = effectiveFlows(month("2026-08", [wrong, right]), [AUTO_BRKB]);
  assert.equal(flows.length, 2, "one auto can only retire one confirmation");
  assert.deepEqual(flows.map(f => f.id).sort(), ["m-right", "m-wrong"]);
});

test("the same business event rehashed into two auto records counts once", () => {
  const rehashed = autoAt({ id: "rehashed-same-event" });   // 同一 reason = 同一业务事件
  const flows = effectiveFlows([], [AUTO_BRKB, rehashed]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
});

test("two auto records with contradicting evidence are two events", () => {
  const other = autoAt({ id: "auto-aapl", desc: "verified external asset transfer AAPL 100 from IB-HK", reason: "verified external asset transfer ib-hk-webull-aapl-20260820-100" });
  const flows = effectiveFlows([], [AUTO_BRKB, other]);
  assert.equal(flows.length, 2);
});

test("auto-to-auto collapsing does not swallow a genuine third event", () => {
  const rehashed = autoAt({ id: "rehashed" });               // 同一 reason = 同一业务事件
  const genuine = autoAt({ id: "genuine-second", acct: "schwab", desc: "verified external asset transfer AAPL 100", reason: "verified external asset transfer ib-schwab-aapl-20260820-100" });
  const flows = effectiveFlows([], [AUTO_BRKB, rehashed, genuine]);
  assert.equal(flows.length, 2);
  assert.equal(sum(flows), Number((TRANSFER * 2).toFixed(2)));
});

test("an explicit src link wins even when the account disagrees", () => {
  const linked = legacyBrkb({ id: "m-src", src: AUTO_BRKB.id, acct: "schwab", note: "" });
  const flows = effectiveFlows(month("2026-08", [linked]), [AUTO_BRKB]);
  assert.equal(flows.length, 1);
  assert.equal(flows[0].id, "m-src");
});

test("an explicit src link wins even when the amount disagrees", () => {
  const linked = legacyBrkb({ id: "m-src2", src: AUTO_BRKB.id, amount: TRANSFER - 1000 });
  const flows = effectiveFlows(month("2026-08", [linked]), [AUTO_BRKB]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), Number((TRANSFER - 1000).toFixed(2)));
});

test("a src pointing at a record that is not in the feed still counts once", () => {
  const orphan = legacyBrkb({ id: "m-orphan", src: "no-such-auto-id" });
  const flows = effectiveFlows(month("2026-08", [orphan]), []);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
});

test("the cent tolerance is exclusive at its boundary", () => {
  const inside = effectiveFlows(month("2026-08", [legacyBrkb({ amount: TRANSFER + 0.004 })]), [AUTO_BRKB]);
  const outside = effectiveFlows(month("2026-08", [legacyBrkb({ amount: TRANSFER + 0.006 })]), [AUTO_BRKB]);
  assert.equal(inside.length, 1);
  assert.equal(outside.length, 2);
});

test("outbound flows de-duplicate the same way inbound ones do", () => {
  const manual = { id: "m-out", src: "", date: "2026-08-20", acct: "webull", amount: -50000, note: "提现 50000" };
  const auto = { id: "a-out", date: "2026-08-20", acct: "webull", amount: -50000, desc: "verified outbound wire 50000", effective: true };
  const flows = effectiveFlows(month("2026-08", [manual]), [auto]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), -50000);
});

test("an inflow and an outflow of the same size are never the same event", () => {
  const manual = { id: "m-in", src: "", date: "2026-08-20", acct: "webull", amount: 50000, note: "入金" };
  const auto = { id: "a-out", date: "2026-08-20", acct: "webull", amount: -50000, desc: "outbound", effective: true };
  const flows = effectiveFlows(month("2026-08", [manual]), [auto]);
  assert.equal(flows.length, 2);
  assert.equal(sum(flows), 0);
});

test("a malformed date never merges and never throws", () => {
  const manual = legacyBrkb({ date: "not-a-date" });
  const flows = effectiveFlows(month("2026-08", [manual]), [AUTO_BRKB]);
  assert.equal(flows.length, 2);
});

test("stop-word-only notes on the same account still merge", () => {
  const manual = legacyBrkb({ note: "cash transfer" });
  const flows = effectiveFlows(month("2026-08", [manual]), [autoAt({ desc: "external transfer" })]);
  assert.equal(flows.length, 1);
});

test("a month of mixed events keeps every distinct one exactly once", () => {
  const manuals = [
    legacyBrkb({ id: "m-brkb", acct: "schwab" }),
    { id: "m-cash", src: "", date: "2026-08-05", acct: "schwab", amount: 2500, note: "现金转入" }
  ];
  const autos = [
    AUTO_BRKB,
    { id: "auto-wire", date: "2026-08-12", acct: "webull", amount: 7500, desc: "verified inbound wire 7500", reason: "verified external asset transfer wire-20260812-7500", effective: true },
    { id: "auto-pending", date: "2026-08-13", acct: "webull", amount: 999, desc: "not verified", effective: false }
  ];
  const flows = effectiveFlows(month("2026-08", manuals), autos);
  assert.equal(flows.length, 3, "BRK/B once, the 2,500 cash-in, and the 7,500 wire");
  assert.equal(sum(flows), Number((TRANSFER + 2500 + 7500).toFixed(2)));
});

/* ---------------------------------------------------------------------------
 * 2026-08-23: the residual double count. `effectiveFlows` used to drop an auto
 * record the moment a confirmation absorbed it, so a second copy of the SAME
 * business event had nothing left to compare against and was counted again —
 * the shape of the 2026-08-20 incident, one layer deeper.
 *
 * Identity now comes from `reason`, which carries the stable externalRef
 * (scripts/daily-core.mjs classifyFlow builds it for every effective record).
 * `id` is a hash over date|acct|amount|foreignIdentifier|desc, so the same
 * event re-hashed after a description change gives two ids and one reason,
 * while two different transfers always give two reasons. These cases pin that,
 * and pin that records with no reason keep the pre-existing behaviour exactly.
 * ------------------------------------------------------------------------- */

const REF = "ib-hk-webull-brkb-20260820-780-v1";
const withReason = (over = {}) => ({ ...AUTO_BRKB, reason: `verified external asset transfer ${REF}`, ...over });
const noReason = (over = {}) => {
  const rec = { ...AUTO_BRKB, ...over };
  delete rec.reason;
  return rec;
};

test("a confirmation plus two copies of one event counts the event once", () => {
  const copy = withReason({ id: "rehash-b", desc: "BRK/B 780 received from IB-HK" });
  const flows = effectiveFlows(month("2026-08", [legacyBrkb()]), [withReason(), copy]);
  assert.equal(flows.length, 1, "the confirmation absorbs the event; the copy is not a second one");
  assert.equal(sum(flows), TRANSFER);
});

test("an src-linked confirmation plus two copies of one event counts the event once", () => {
  const linked = legacyBrkb({ id: "man-src", src: AUTO_BRKB.id, note: "" });
  const copy = withReason({ id: "rehash-c", desc: "BRK/B 780 received from IB-HK" });
  const flows = effectiveFlows(month("2026-08", [linked]), [withReason(), copy]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
});

test("three copies of one event still count once", () => {
  const flows = effectiveFlows([], [
    withReason({ id: "c1" }),
    withReason({ id: "c2", desc: "BRK/B 780 in kind" }),
    withReason({ id: "c3", date: "2026-08-21", desc: "BRK/B 780 received" })
  ]);
  assert.equal(flows.length, 1);
  assert.equal(sum(flows), TRANSFER);
});

test("two references stay two events even when the descriptions are identical", () => {
  const a = withReason({ id: "ref-a", amount: 10000, reason: "verified external asset transfer wire-A" });
  const b = withReason({ id: "ref-b", amount: 10000, reason: "verified external asset transfer wire-B" });
  const flows = effectiveFlows([], [a, b]);
  assert.equal(flows.length, 2, "identical descriptions must not merge two different references");
  assert.equal(sum(flows), 20000);
});

test("a confirmation cannot hide a second reference behind an identical description", () => {
  const a = withReason({ id: "ref-a", amount: 10000, reason: "verified external asset transfer wire-A" });
  const b = withReason({ id: "ref-b", amount: 10000, reason: "verified external asset transfer wire-B" });
  const manual = { id: "man-w", src: "", date: "2026-08-20", acct: "webull", amount: 10000, note: "" };
  const flows = effectiveFlows(month("2026-08", [manual]), [a, b]);
  assert.equal(flows.length, 2);
  assert.equal(sum(flows), 20000);
});

test("two references in two accounts stay two events", () => {
  const a = withReason({ id: "acct-a", acct: "schwab", amount: 10000, reason: "verified external asset transfer ref-S" });
  const b = withReason({ id: "acct-b", acct: "webull", amount: 10000, reason: "verified external asset transfer ref-W" });
  const flows = effectiveFlows([], [a, b]);
  assert.equal(flows.length, 2);
  assert.equal(sum(flows), 20000);
});

test("a pending copy of an effective event never adds a second count", () => {
  const pending = withReason({ id: "pending-copy", effective: false });
  assert.equal(effectiveFlows([], [withReason(), pending]).length, 1);
  assert.equal(effectiveFlows([], [pending, withReason()]).length, 1);
  assert.equal(effectiveFlows([], [pending]).length, 0);
});

test("records with no reason keep the previous behaviour when a confirmation covers one", () => {
  const manual = { id: "man-n", src: "", date: "2026-08-20", acct: "webull", amount: 10000, note: "" };
  const a = noReason({ id: "nr-a", amount: 10000, desc: "" });
  const b = noReason({ id: "nr-b", amount: 10000, desc: "" });
  const flows = effectiveFlows(month("2026-08", [manual]), [a, b]);
  assert.equal(flows.length, 2, "the confirmation retires one; the other is still its own event");
  assert.equal(sum(flows), 20000);
});

test("records with no reason still collapse against what was already kept", () => {
  const a = noReason({ id: "nr-a", amount: 10000, desc: "" });
  const b = noReason({ id: "nr-b", amount: 10000, desc: "" });
  const flows = effectiveFlows([], [a, b]);
  assert.equal(flows.length, 1, "unchanged from before the reason key existed");
});

test("an empty reason string is treated as no reason at all", () => {
  const a = withReason({ id: "blank-a", amount: 10000, reason: "   ", desc: "wire 1001" });
  const b = withReason({ id: "blank-b", amount: 10000, reason: "", desc: "wire 1002" });
  const flows = effectiveFlows([], [a, b]);
  assert.equal(flows.length, 2, "distinct descriptions still separate them under the fallback");
});

test("the surviving flow carries its reason forward", () => {
  const flows = effectiveFlows([], [withReason()]);
  assert.equal(flows.length, 1);
  assert.equal(flows[0].reason, `verified external asset transfer ${REF}`);
});

test("a mixed month with copies, references and a confirmation stays whole", () => {
  const manual = legacyBrkb({ id: "m-brkb" });
  const autos = [
    withReason({ id: "brkb-1" }),
    withReason({ id: "brkb-2", desc: "BRK/B 780 received from IB-HK" }),
    withReason({ id: "wire-1", date: "2026-08-12", amount: 7500, desc: "inbound wire", reason: "verified external asset transfer wire-0812" }),
    withReason({ id: "wire-2", date: "2026-08-12", amount: 7500, desc: "inbound wire", reason: "verified external asset transfer wire-0812-second" }),
    withReason({ id: "later", date: "2026-08-13", amount: 999, effective: false, reason: "verified external asset transfer pending" })
  ];
  const flows = effectiveFlows(month("2026-08", [manual]), autos);
  assert.equal(flows.length, 3, "BRK/B once, and the two same-day wires separately");
  assert.equal(sum(flows), Number((TRANSFER + 7500 + 7500).toFixed(2)));
});


// Source asset-type allocation is display metadata. Exercise the exact page
// region with synthetic values, independently of the fee/flow engines above.
const assetStart = "/* asset-allocation-view:start */";
const assetEnd = "/* asset-allocation-view:end */";
// Exact reviewed new block runs in both deployment stages. The old page
// remains pinned as the old contract; it is never claimed to render this UI.
const reviewedAssetBlock = "\n// Reporting only. Never reinterpret the legacy `stock` total as ordinary shares\n// or feed this projection into NAV, returns, cash flows or fee calculations.\nfunction assetAllocationProjection(lp){\n  if(!lp||!Object.hasOwn(lp,\"assetAllocation\"))return {state:\"legacy\"};\n  const value=lp.assetAllocation,keys=[\"equity\",\"etf\",\"bond\",\"cash\",\"gold\",\"other\",\"unclassified\"];\n  const expected=[\"schemaVersion\",\"mode\",...keys].sort().join(\",\");\n  if(!value||typeof value!==\"object\"||Array.isArray(value)\n    ||Object.keys(value).sort().join(\",\")!==expected||value.schemaVersion!==1||value.mode!==\"sharesight-asset-type-v1\"\n    ||!Number.isFinite(lp.stock)||lp.stock<0||keys.some(k=>!Number.isFinite(value[k])||value[k]<0)\n    ||Math.abs(keys.reduce((sum,k)=>sum+value[k],0)-lp.stock)>1)return {state:\"unavailable\"};\n  return {state:\"ready\",value};\n}\nfunction assetMixView(lp,nav){\n  if(!lp||(lp.cash==null&&lp.stock==null&&lp.other==null))return \"\";\n  const mixV={cash:num(lp.cash),stock:num(lp.stock),other:num(lp.other)};\n  const mixSum=mixV.cash+mixV.stock+mixV.other,allocation=assetAllocationProjection(lp);\n  const cell=(label,value)=>`<div><div class=\"k\">${label}</div><div class=\"v\">${usd(value,0)}<span class=\"p\">${nav>0?(value/nav*100).toFixed(0)+\"%\":\"—\"}</span></div></div>`;\n  let cells,note=\"\";\n  if(allocation.state===\"ready\"){\n    const a=allocation.value;\n    cells=cell(\"现金及其它\",mixV.cash+mixV.other+a.cash)+cell(\"股票\",a.equity);\n    for(const [key,label] of [[\"etf\",\"ETF\"],[\"bond\",\"债券\"],[\"gold\",\"黄金\"],[\"other\",\"其他证券\"],[\"unclassified\",\"待分类证券\"]])\n      if(a[key]>0)cells+=cell(label,a[key]);\n    if(a.unclassified>0)note=\"待分类证券已计入总资产；仅证券类型待确认，不改变资金流或费用计算口径。\";\n  }else if(allocation.state===\"unavailable\"){\n    // Never fall back to stale growth/value fields when new metadata is invalid.\n    cells=cell(\"现金及其它\",mixV.cash+mixV.other)+cell(\"证券（分类待核实）\",mixV.stock);\n    note=\"证券类型拆分暂不可用；不替代总资产与费用回执核验。\";\n  }else{\n    const growth=lp.growth,value=lp.value,gold=lp.gold==null?0:Number(lp.gold);\n    const ready=growth!=null&&value!=null&&Number.isFinite(Number(growth))&&Number.isFinite(Number(value))\n      &&Number(growth)>=0&&Number(value)>=0&&Number.isFinite(gold)&&gold>=0\n      &&Math.abs(Number(growth)+Number(value)+gold-mixV.stock)<=1;\n    cells=cell(\"现金及其它\",mixV.cash+mixV.other)+(ready?cell(\"历史成长/价值合计\",Number(growth)+Number(value))+(gold>0?cell(\"黄金\",gold):\"\"):cell(\"证券（未拆分）\",mixV.stock));\n    note=ready?\"历史分类原样保留；成长/价值合计不等同于按 Sharesight 类型确认的个股。\":\"尚无经核实的证券类型拆分\";\n  }\n  return `<div class=\"mix two\">${cells}</div>${note?`<div class=\"note\">${note}</div>`:\"\"}${Math.abs(mixSum-nav)>1?`<div class=\"note\">拆分合计 ${usd(mixSum,0)}，与总资产相差 ${usd(mixSum-nav,0)}</div>`:\"\"}`;\n}\n";
const pageSha = page => createHash("sha256").update(page).digest("hex");
function assetBlockForReviewedStage(page) {
  const digest=pageSha(page);
  if(digest==="eada672f9928fcb20dc4ab5b98a6b000a8a73dc5ce66edfbddfba0663b722c3c"){
    assert.equal(page.includes(assetStart),false);
    assert.equal(page.includes(assetEnd),false);
    return reviewedAssetBlock;
  }
  // Owner decision 2026-11-17: no per-page hash list. The block boundaries asserted below are the check.
  assert.equal(page.split(assetStart).length,2);
  assert.equal(page.split(assetEnd).length,2);
  const actual=page.split(assetStart)[1].split(assetEnd)[0];
  assert.equal(actual,reviewedAssetBlock,"live new block must equal the reviewed fixture");
  return actual;
}
const assetBlock=assetBlockForReviewedStage(html);
test("asset allocation staged fixture rejects unreviewed page bytes",()=>{
  assert.equal(pageSha(reviewedAssetBlock),"282a469dbb8fdc3a9c748ce2c8303b629f992078d5fce8decac498fb609f95ea");
});
const { assetAllocationProjection, assetMixView } = new Function("num", "usd",
  `${assetBlock}\nreturn {assetAllocationProjection,assetMixView};`)(num, value => `$${value}`);
const assetPoint = overrides => ({
  d:"2026-10-29", cash:10, other:5, stock:100,
  assetAllocation:{schemaVersion:1,mode:"sharesight-asset-type-v1",
    equity:40,etf:20,bond:10,cash:5,gold:10,other:10,unclassified:5}, ...overrides
});

test("asset-type view renders ordinary shares as stocks, never all securities", () => {
  const point=assetPoint(), before=JSON.stringify(point);
  const view=assetMixView(point,115);
  assert.match(view,/股票<\/div><div class="v">\$40/);
  assert.match(view,/ETF<\/div><div class="v">\$20/);
  assert.match(view,/债券<\/div><div class="v">\$10/);
  assert.match(view,/黄金<\/div><div class="v">\$10/);
  assert.match(view,/其他证券<\/div><div class="v">\$10/);
  assert.match(view,/待分类证券<\/div><div class="v">\$5/);
  assert.match(view,/现金及其它<\/div><div class="v">\$20/);
  assert.doesNotMatch(view,/成长股|价值股|股票<\/div><div class="v">\$100/);
  assert.equal(JSON.stringify(point),before,"rendering must not mutate daily data");
});

test("asset-type projection takes precedence over stale legacy styles", () => {
  const point=assetPoint({growth:100,value:0,gold:999});
  assert.equal(assetAllocationProjection(point).state,"ready");
  const view=assetMixView(point,115);
  assert.doesNotMatch(view,/历史成长|\$999|\$100/);
  assert.match(view,/股票<\/div><div class="v">\$40/);
});

test("legacy styles remain read-only merged history, not source-verified stocks", () => {
  const point={cash:10,other:5,stock:100,growth:60,value:30,gold:10};
  const before=JSON.stringify(point),view=assetMixView(point,115);
  assert.equal(assetAllocationProjection(point).state,"legacy");
  assert.match(view,/历史成长\/价值合计<\/div><div class="v">\$90/);
  assert.match(view,/黄金<\/div><div class="v">\$10/);
  assert.doesNotMatch(view,/股票<\/div>/);
  assert.equal(JSON.stringify(point),before);
});

test("missing source types retain the complete unclassified value and NAV denominator", () => {
  const point=assetPoint();
  for(const key of ["equity","etf","bond","cash","gold","other"])point.assetAllocation[key]=0;
  point.assetAllocation.unclassified=100;
  const view=assetMixView(point,115);
  assert.match(view,/股票<\/div><div class="v">\$0/);
  assert.match(view,/待分类证券<\/div><div class="v">\$100<span class="p">87%/);
  assert.match(view,/已计入总资产/);
});

test("malformed new allocation is disclosed, never coerced or replaced by legacy fields", () => {
  const invalid=[null,[],{}, {...assetPoint().assetAllocation,mode:"other"},
    {...assetPoint().assetAllocation,schemaVersion:2},
    {...assetPoint().assetAllocation,extra:0}];
  for(const bad of ["40","",null,NaN,Infinity,-1])invalid.push({...assetPoint().assetAllocation,equity:bad});
  invalid.push({...assetPoint().assetAllocation,equity:42});
  for(const allocation of invalid){
    const point=assetPoint({assetAllocation:allocation,growth:100,value:0});
    assert.equal(assetAllocationProjection(point).state,"unavailable");
    const view=assetMixView(point,115);
    assert.match(view,/证券（分类待核实）<\/div><div class="v">\$100/);
    assert.match(view,/证券类型拆分暂不可用/);
    assert.doesNotMatch(view,/历史成长|股票<\/div>/);
  }
  const point=assetPoint({stock:"100"});
  assert.equal(assetAllocationProjection(point).state,"unavailable");
});

test("asset-allocation UI respects the existing one-dollar total tolerance", () => {
  const point=assetPoint();point.assetAllocation.equity=41;
  assert.equal(assetAllocationProjection(point).state,"ready");
  point.assetAllocation.equity=41.01;
  assert.equal(assetAllocationProjection(point).state,"unavailable");
});

const reviewedHealthBlock="function health(feeView,st){\n  if(feeView.state===\"loading\")return {hold:true,holdReasons:[],loading:true};\n  const hold=[];\n  if(feeView.state!==\"verified\")hold.push(feeView.message);\n  const unresolved=(DAILY.flowsUnresolved||[]).length;\n  const lp=st.lastPt;\n  if(!lp)hold.push(\"尚无每日数据\");\n  else{\n    const age=Math.round((Date.parse(todayStr()+\"T00:00:00Z\")-Date.parse(lp.d+\"T00:00:00Z\"))/86400000);\n    if(age>10)hold.push(\"每日数据已停更 \"+age+\" 天（最新 \"+lp.d+\"）\");\n    const ms=num(lp.cash)+num(lp.stock)+num(lp.other);\n    if(ms>0&&Math.abs(ms-st.nav)>st.nav*0.02)hold.push(\"资产拆分与账户总额相差过大\");\n    // Asset types are report metadata, not an additional payable-fee gate.\n    // Keep the legacy validation for old points only; malformed new metadata\n    // is disclosed in the allocation card without hiding verified fee inputs.\n    if(!Object.hasOwn(lp,\"assetAllocation\")){\n      const styleFields=[lp.growth,lp.value].filter(v=>v!=null&&v!==\"\");\n      const gold=lp.gold==null?0:Number(lp.gold);\n      if(!Number.isFinite(gold)||gold<0||(lp.gold!=null&&styleFields.length!==2))hold.push(\"黄金分类金额无效或证券分类不完整\");\n      if(styleFields.length===1)hold.push(\"历史成长 / 价值拆分只有一项，暂按证券未拆分显示\");\n      else if(styleFields.length===2&&Math.abs(num(lp.growth)+num(lp.value)+gold-num(lp.stock))>1)\n        hold.push(\"历史成长 + 价值 + 黄金与证券总额不一致，暂按证券未拆分显示\");\n    }\n  }\n  if(unresolved>0)hold.push(unresolved+\" 笔资金变动尚未判定内部交易或外部出入金\");\n  return {hold:hold.length>0,holdReasons:hold};}\n";
const actualHealthBlock=html.slice(html.indexOf("function health(feeView,st){"),html.indexOf("/* ============ 渲染 ============ */"));
const oldPageStage=pageSha(html)==="eada672f9928fcb20dc4ab5b98a6b000a8a73dc5ce66edfbddfba0663b722c3c";
if(!oldPageStage)assert.equal(actualHealthBlock,reviewedHealthBlock);
const healthBlock=oldPageStage?reviewedHealthBlock:actualHealthBlock;
test("old page remains explicitly legacy during support-only deployment",()=>{
  if(oldPageStage){
    const oldHealth=new Function("DAILY","num","todayStr",`${actualHealthBlock}\nreturn health(arguments[3],arguments[4]);`);
    assert.equal(oldHealth({flowsUnresolved:[]},num,()=>"2026-10-29",{state:"verified"},{lastPt:assetPoint({growth:100}),nav:115}).hold,true);
  }else assert.equal(actualHealthBlock,reviewedHealthBlock);
});
const uiHealth=(point,{verified=true,unresolved=[]}={})=>new Function("DAILY","num","todayStr",
  `${healthBlock}\nreturn health(arguments[3],arguments[4]);`)({flowsUnresolved:unresolved},num,()=>"2026-10-29",
    {state:verified?"verified":"unavailable",message:"receipt unverified"},{lastPt:point,nav:115});

test("new type metadata does not reintroduce growth/value fee holds", () => {
  assert.equal(uiHealth(assetPoint({growth:100})).hold,false);
  assert.equal(uiHealth(assetPoint({assetAllocation:null,growth:100})).hold,false);
  assert.equal(uiHealth(assetPoint(),{verified:false}).hold,true,"receipt gate remains");
  assert.equal(uiHealth(assetPoint(),{unresolved:[{}]}).hold,true,"external flow gate remains");
  assert.equal(uiHealth(assetPoint({stock:200})).hold,true,"NAV consistency gate remains");
  assert.equal(uiHealth({d:"2026-10-29",cash:10,other:5,stock:100,growth:100}).hold,true,"legacy behavior remains");
});

test("overview jump chips point at existing sections and never touch the address fragment", () => {
  const nav = html.match(/<nav class="home-jump"[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(nav, "the overview has its jump row");
  const targets = [...nav[1].matchAll(/<button type="button" data-jump="([\w-]+)"(?: aria-current="true")?>([^<]+)<\/button>/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(targets, [["kpis", "总览"], ["returnsCard", "收益"], ["trendDetails", "走势"], ["monthsBox", "月度"], ["balBox", "应付"]]);
  // The returns card is written by both the verified and the pending branch of one template.
  for (const [id] of targets) assert.equal(html.split(`id="${id}"`).length, id === "returnsCard" ? 3 : 2, id);
  assert.match(html, /<button data-p="p-home" class="on">管理人<\/button>/);
  assert.match(html, /id="ratioTab" hidden>资产配置<\/button>/);
  // The lit chip follows the scroll position; it reads layout only and never navigates.
  const spy = html.slice(html.indexOf("function syncJumpChips(){"), html.indexOf("/* ratio-presentation:v1:end */"));
  assert.match(spy, /aria-current/);
  // The risk card sits below the returns card, so its chip is added after 收益 and the spy picks by position, not chip order.
  assert.match(spy, /top<=line&&top>=best/);
  // The risk card offers one gain preset beside the loss presets.
  assert.match(html, /\[-10,-20,-30,-50,10,0\]\.map\(v=>`<button type="button" data-risk-shock="\$\{v\}">\$\{v===0\?"复位":\(v>0\?"\+":""\)\+v\+"%"\}/);
  assert.match(html, /chip\.textContent="风险";jump\.querySelector\('\[data-jump="trendDetails"\]'\)\?\.before\(chip\)/);
  assert.doesNotMatch(spy, /location|history\.|\.hash/);
  // Changing tab starts the new tab at its top instead of at the previous tab's scroll position.
  assert.match(html, /s\.id===b\.dataset\.p\)\);globalThis\.scrollTo\?\.\(0,0\);renderRatioManagement\(\);/);
  // The access key travels in the fragment, so the chips scroll by script instead of linking to "#section".
  assert.doesNotMatch(nav[1], /href=/);
  const start = html.indexOf("// Overview: a chip scrolls to its section."), end = html.indexOf("/* ratio-presentation:v1:end */", start);
  assert.ok(start > 0 && end > start);
  const handler = html.slice(start, end);
  assert.match(handler, /scrollIntoView\(/);
  assert.doesNotMatch(handler, /location|history\.|\.hash/);
  assert.match(html, /<details class="trend" id="trendDetails" open>/);
});

// note-tidy:v1 — the asset-allocation notes are reworded on display only.
const noteTidySource = html.slice(html.indexOf("const RATIO_NOTE_RULES=["), html.indexOf("/* ratio-presentation:v1:end */"));
const { simplifyRatioNoteText, tidyRatioNotes } = new Function(`${noteTidySource}\nreturn {simplifyRatioNoteText,tidyRatioNotes};`)();

test("known note sentences are reworded and keep their own figures and dates", () => {
  assert.equal(simplifyRatioNoteText("组合参考目标：35%（占总资产）；各策略的参考目标未设置。"), "本类参考目标：不超过总资产 35%。");
  assert.equal(simplifyRatioNoteText("组合参考目标：0%（占总资产）；各策略的参考目标未设置。"), "本类参考目标：占总资产 0%。");
  // What the reader sees is this wording, not the renderer's: the two fund classes' targets are ceilings (owner decision 2026-12-24).
  assert.equal(simplifyRatioNoteText("参考目标合计100%。其余任何原文"), "参考目标合计 100%。市值下方括号是与目标的差额：正数表示低于目标，负数表示高于目标；只作比较，不是买卖指令。对冲基金和常青基金的目标是上限：低于它只表示还有空间，不用补足。");
  assert.equal(simplifyRatioNoteText("按 Sharesight 原始持仓名称首字段分类。上方百分比分母仅为常青基金市值，不叠加穿透。"), "按 Sharesight 持仓名称的第一段分类；百分比是占常青基金市值的比例。");
  assert.equal(simplifyRatioNoteText("本类合计 USD 1,540.25 · 占比合计100.00%。明细按账户及市值降序列出，同分类、同账户、年月后完整名称相同的持仓合并合计；不同账户和不同份额名称分别列出。"), "本类合计 USD 1,540.25；同一账户里同名的持仓合并显示。");
  assert.equal(simplifyRatioNoteText("黄金（GLD）：USD 12.50；已计入所属分类，不另加总。"), "黄金（GLD）：USD 12.50，已计入所属分类。");
  assert.equal(simplifyRatioNoteText("Sharesight IB-HK 账面现金：USD 6.00"), "IB-HK 现金：USD 6.00");
  assert.equal(simplifyRatioNoteText("账面现金池：USD 12.00"), "现金合计：USD 12.00");
  assert.equal(simplifyRatioNoteText("生成 2026-11-10T10:00:00.000Z · 管理费账务截至 2026-11-09，两者日期不同"), "生成于 2026-11-10 10:00（UTC） · 管理费账务截至 2026-11-09，两者日期不同");
  assert.equal(simplifyRatioNoteText("比例管理 · 周报 · 报告目标 2026-11-10 · 非实时"), "资产配置 · 周报 · 报告目标 2026-11-10 · 非实时");
  assert.equal(simplifyRatioNoteText("总资产收益含 2 项程序取值模拟基准；资产配置已排除它们，口径不同。"), "总资产的收益率含 2 项只作对照的模拟基准；市值和占比已不含它们。");
  assert.equal(simplifyRatioNoteText("API 响应接收 2026-11-10T09:00:00.000Z。报表总额与逐行合计相差 0.03 USD，按逐行合计列示。"), "报表总额与逐行相加相差 0.03 USD，本页按逐行相加。");
  assert.equal(simplifyRatioNoteText("现金类资产：BIL USD 10.00 · SGOV USD 5.00；不默认出售。"), "现金类资产：BIL USD 10.00 · SGOV USD 5.00。");
});

test("repeated or empty note sentences are left out, and a warning is never hidden", () => {
  for (const dropped of [
    "EXUS · EIMI · USSC：补仓金额未计算。USSC 的10%仅为原补仓预算参考，不是持仓目标。",
    "成交后投影未计算；没有完整订单证据时，内部风控保持未知。",
    "现金类资产：本次完整分类来源未见非零项；不默认出售。",
    "API 响应接收 2026-11-10T09:00:00.000Z。报表总额与逐行合计相差 0.00 USD，按逐行合计列示。",
    "2026-11-10 持仓与现金取自同一份Sharesight API分类报表；不含ETF穿透。",
    "预算／资本承诺未核实，未生成可执行补仓金额。",
    "按Sharesight现有记录显示；不新增或重复任何转仓和认购。",
    "持仓估值 2026-11-10；读取 2026-11-10T09:00:00.000Z；时间依据 Sharesight API 响应接收时间。",
  ]) assert.equal(simplifyRatioNoteText(dropped), "", dropped);
  // The warnings that can follow the boilerplate survive it.
  assert.equal(simplifyRatioNoteText("预算／资本承诺未核实，未生成可执行补仓金额。完整来源尚未通过本机核验。来源转仓尚未核销，保留原账面持仓。"), "完整来源尚未通过本机核验。来源转仓尚未核销，保留原账面持仓。");
  // Anything not on the list is shown exactly as published.
  for (const kept of [
    "来源：Sharesight 官方 API（合并视图 All Together 分类报表） · 资产分类截至 2026-11-10。原始全量证据尚未接入本机核验，仅供私密预览，不能作为正式发布来源。",
    "A new warning nobody has listed yet.",
    "总资产收益含 2 项程序取值模拟基准；此历史快照的资产总额保留原口径。",
  ]) assert.equal(simplifyRatioNoteText(kept), null, kept);
});

test("tidying the report rewrites listed lines, keeps unknown ones and marks an annualised value", () => {
  class N {
    constructor(tag, cls = "", text = "") { this.tagName = tag; this.className = cls; this.children = []; this.parentNode = null; this.own = text; this.attrs = {}; }
    get classList() { const n = this; return { contains: c => n.className.split(" ").includes(c), add: c => { n.className = (n.className + " " + c).trim(); } }; }
    get textContent() { return this.children.length ? this.children.map(c => c.textContent).join("") : this.own; }
    set textContent(v) { for (const c of this.children) c.parentNode = null; this.children = []; this.own = String(v); }
    append(...nodes) { for (const n of nodes) { n.parentNode = this; this.children.push(n); } return this; }
    remove() { const p = this.parentNode; if (p) p.children = p.children.filter(c => c !== this); this.parentNode = null; }
    setAttribute(k, v) { this.attrs[k] = v; }
    is(token) { return token.startsWith(".") ? this.classList.contains(token.slice(1)) : this.tagName === token.toUpperCase(); }
    all() { return this.children.flatMap(c => [c, ...c.all()]); }
    querySelectorAll(selector) {
      const tokens = selector.split(" ");
      return this.all().filter(n => { if (!n.is(tokens.at(-1))) return false; let up = n.parentNode; for (const t of tokens.slice(0, -1).reverse()) { while (up && up !== this && !up.is(t)) up = up.parentNode; if (!up || up === this) return false; up = up.parentNode; } return true; });
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }
  const line = text => new N("P").append(new N("SPAN", "ratio-note-number", "4.1"), new N("SPAN", "ratio-note-text", text));
  const fold = (title, ...lines) => new N("DETAILS", "ratio-explanation").append(new N("SUMMARY", "", title), ...lines);
  const cash = fold("说明 4 · 现金与补仓参考说明", line("Sharesight IB-HK 账面现金：USD 6.00"), line("成交后投影未计算；没有完整订单证据时，内部风控保持未知。"), line("A new warning nobody has listed yet."));
  const emptied = fold("说明 3 · 覆盖范围、残余与缺项", line("没有完整订单来源，不生成成交后投影或可执行预算；不恢复券商／Flex／邮件读取。"));
  const badge = new N("SMALL", "", "年化"), other = new N("SMALL", "", "未满一年");
  const returns = new N("SPAN", "ratio-return-compact-line").append(new N("STRONG", "", "8.25%"), badge, other);
  const evergreen = new N("SECTION", "ratio-fund-distribution").append(new N("H2", "", "常青基金"), new N("SPAN", "ratio-distribution-name", "二级"), new N("SECTION", "ratio-distribution-category").append(new N("H3", "", "二级 · 12.50%")));
  const hedge = new N("SECTION", "ratio-fund-distribution").append(new N("H2", "", "对冲基金"), new N("SPAN", "ratio-distribution-name", "二级"));
  const report = new N("DIV", "ratio-report").append(returns, evergreen, hedge, emptied, cash);
  tidyRatioNotes(report);
  assert.deepEqual(cash.children.map(c => c.textContent), ["现金", "•IB-HK 现金：USD 6.00", "•A new warning nobody has listed yet."]);
  assert.equal(emptied.parentNode, null, "a fold left with no lines is removed");
  assert.equal(badge.textContent, "*"); assert.equal(badge.attrs.title, "年化收益率"); assert.equal(other.textContent, "未满一年");
  assert.equal(returns.children[0].textContent, "8.25%", "the value itself is untouched");
  assert.equal(evergreen.children[1].textContent, "私募二级 Secondary"); assert.equal(evergreen.children[2].children[0].textContent, "私募二级 Secondary · 12.50%");
  assert.equal(hedge.children[1].textContent, "二级", "only the evergreen module is renamed");
});

test("a history that lies within one year names that year on the first chip", () => {
  const returnWindows = new Function(`${html.slice(html.indexOf("function returnWindows(st){"), html.indexOf("/* compact-comparison-tables:end */"))}\nreturn returnWindows;`)();
  const months = list => ({ rows: list.map(ym => ({ ym })) });
  assert.deepEqual(returnWindows(months(["2026-07", "2026-08", "2026-09", "2026-10", "2026-11"])).map(w => w.label), ["全部（2026 年）", "近3个月", "11 月"]);
  assert.deepEqual(returnWindows(months(["2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04"])).map(w => w.label), ["全部", "2026 年", "近3个月", "4 月"]);
  // year-named:v1 — the newest receipt decides, not the day it is read: in January it is still last year's December.
  assert.deepEqual(returnWindows(months(["2025-11", "2025-12", ...Array.from({ length: 12 }, (_, i) => "2026-" + String(i + 1).padStart(2, "0"))])).map(w => w.label), ["全部", "2026 年", "近3个月", "12 月"]);
  assert.match(html, /\.return-windows button\[aria-selected="true"\]\{background:var\(--chip\);border-color:var\(--series-1\)/);
});

// settings-jump:v1 — the settings page has its own chip row; chips of sections that are not on the page are dropped.
test("the settings page jump row names existing cards and hides chips of absent sections", () => {
  const section = html.slice(html.indexOf('<section class="pane" id="p-set">'), html.indexOf("</section>", html.indexOf('<section class="pane" id="p-set">')));
  const nav = section.match(/^<section class="pane" id="p-set">\n  <nav class="home-jump" aria-label="设置页快速跳转" data-jump-auto>([\s\S]*?)<\/nav>/);
  assert.ok(nav, "the settings page opens with its jump row");
  const targets = [...nav[1].matchAll(/<button type="button" data-jump="([\w-]+)"(?: aria-current="true")?>([^<]+)<\/button>/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(targets, [["setFeeCard", "付款"], ["setLedgerCard", "账本"], ["setShareCard", "共享"], ["fundProfileAdminCard", "基金"], ["fundDocsCard", "文件"], ["setRulesCard", "费率"], ["setFlowsCard", "出入金"], ["setDataCard", "数据"]]);
  // Every target is exactly one card of this page, in the same order as the chips.
  let at = 0;
  for (const [id] of targets) {
    assert.equal(html.split('id="' + id + '"').length, 2, id);
    const found = section.indexOf('<div class="card" id="' + id + '"', at);
    assert.ok(found > at, id + " is a card of the settings page, after the previous one"); at = found;
  }
  assert.doesNotMatch(nav[1], /href=/);
  assert.match(html, /#p-home>\.card,#p-set>\.card,\.ratio-report>section\.card\{scroll-margin-top:/);
  const spy = html.slice(html.indexOf("function syncJumpChips(){"), html.indexOf("/* ratio-presentation:v1:end */"));
  assert.match(spy, /if\(bar\.hasAttribute\('data-jump-auto'\)\)for\(const chip of every\)\{const hide=!shown\(chip\);if\(chip\.hidden!==hide\)chip\.hidden=hide;\}/);
  assert.match(spy, /const chips=every\.filter\(chip=>!chip\.hidden\);if\(!chips\.length\)continue;/);
  // Switching tab refreshes the row at once instead of waiting for the first scroll.
  assert.match(html, /globalThis\.scrollTo\?\.\(0,0\);renderRatioManagement\(\);try\{syncJumpChips\(\);\}catch\{\}\}\);/);
});

// alloc-target:v1 — the allocation overview draws the reference targets as a second bar from the text already shown.
test("the allocation overview pairs the current bar with a reference-target bar without recalculating", () => {
  const style = html.slice(html.indexOf("function styleRatioReport("), html.indexOf("/* ratio-presentation:v1:end */"));
  const block = style.slice(style.indexOf("// alloc-target:v1"), style.indexOf("// stock-bars:v1"));
  assert.ok(block.length > 200, "the target bar is built inside the reviewed presentation layer");
  // Targets are read from the printed "current／target" text of each row, and a row without a usable target drops the whole bar.
  assert.match(block, /querySelector\('\.ratio-overview-weights'\)\?\.textContent\|\|''\)\.split\('／'\)\[1\]\)\)/);
  assert.match(block, /targets\.every\(n=>Number\.isFinite\(n\)&&n>=0\)&&targets\.some\(n=>n>0\)/);
  assert.match(block, /now\.textContent='当前';aim\.textContent='参考目标';/);
  assert.match(block, /segment\.setAttribute\('style','flex:'\+targets\[i\]\+' 0 0'\)/);
  // It only adds elements beside the table; no amount, share, ranking or source value is written.
  assert.doesNotMatch(block, /toFixed|Math\.|valueCents|totalCents|innerHTML/);
  // Owner feedback 2026-11-19: one class must look the same colour in both bars, so the target bar is not faded.
  assert.match(html, /\.ratio-alloc-target\{margin-bottom:10px\}/);assert.doesNotMatch(html, /\.ratio-alloc-target\{[^}]*opacity/);
});

// stock-bars:v2 — the stock table carries no target any more, so it gets one bar, read from its printed share column.
test("the stock-class table gets one bar of current shares without recalculating", () => {
  const style = html.slice(html.indexOf("function styleRatioReport("), html.indexOf("/* ratio-presentation:v1:end */"));
  const block = style.slice(style.indexOf("// stock-bars:v2"), style.indexOf("const noteNumbers="));
  assert.ok(block.length > 200);
  assert.match(block, /report\.querySelector\('\.ratio-stock-table'\)/);
  assert.match(block, /stockRows\.map\(row=>Number\.parseFloat\(String\(row\.cells\[2\]\?\.textContent\|\|''\)\)\)/);
  // Every row must carry a share and the bar needs something to show; otherwise the table is left as it was.
  assert.match(block, /stockShares\.every\(n=>Number\.isFinite\(n\)&&n>=0\)&&stockShares\.some\(n=>n>0\)/);
  assert.doesNotMatch(block, /参考目标|ratio-alloc-target/);
  assert.doesNotMatch(block, /toFixed|Math\.|valueCents|totalCents|innerHTML/);
});

// units-hint:v1 — the hint under the six-class title is shortened on display so it does not wrap to a stray last line.
test("the six-class hint is shortened on display only, and only when it is the known sentence", () => {
  const tidy = html.slice(html.indexOf("function tidyRatioNotes("), html.indexOf("/* ratio-presentation:v1:end */"));
  assert.match(tidy, /for\(const hint of Array\.from\(report\.querySelectorAll\('\.ratio-overview-units'\)\)\)if\(hint\.textContent==='分类下方为当前占比／参考目标；市值下方括号为目标差额。'\)hint\.textContent='小字为当前／目标占比，括号为目标差额。';/);
  // The renderer keeps publishing its own sentence; only the presentation layer rewords it.
  assert.equal(html.split("分类下方为当前占比／参考目标；市值下方括号为目标差额。").length, 3);
  assert.match(html, /<p class="ratio-overview-units">分类下方为当前占比／参考目标；市值下方括号为目标差额。<\/p>/);
});

// lots-layout:v1 — owner feedback 2026-11-20 on the real page: the "N 笔" row sat under a tall gap, and the
// first-purchase date wrapped on some lots and not on others.
test("a fund's lots open close under its name and every lot puts its first-purchase date on its own line", () => {
  assert.match(html, /#p-ratio \.ratio-holding-lots\{margin-top:-4px\}#p-ratio \.ratio-holding-lots summary\{cursor:pointer;color:var\(--ink-2\);min-height:28px\}/);
  assert.match(html, /\.ratio-holding-lots \.ratio-holding-yield\{flex:1 0 100%\}\.ratio-holding-lots \.ratio-holding-yield-since\{flex-basis:100%\}/);
  // A fund held in one lot keeps its single flowing line.
  assert.doesNotMatch(html, /\.ratio-fund-holding>\.ratio-holding-yield \.ratio-holding-yield-since\{flex-basis/);
});

// holding-dividers:v1 — owner request 2026-11-20: tell products and lots apart in the holdings list.
// Three levels, each lighter than the one above: platform (solid, already there), product (dashed), lot (dotted).
test("the holdings list separates platforms, products and lots with three distinct rules", () => {
  assert.match(html, /\.ratio-distribution-account\{padding:6px 0;border-top:1px solid var\(--grid\)\}/);
  assert.match(html, /\.ratio-fund-holding\+\.ratio-fund-holding\{border-top:1px dashed var\(--grid\);margin-top:2px;padding-top:6px\}/);
  assert.match(html, /\.ratio-holding-lots li\+li\{border-top:1px dotted var\(--grid\);margin-top:3px;padding-top:5px\}/);
});

// fee-in-settings:v1 — owner request 2026-11-20: the payments tab is gone; its card opens the Settings page.
test("payments live in Settings with the same controls, and no payments tab or pane remains", () => {
  assert.equal(html.includes('id="p-fee"'), false);
  assert.equal(html.includes('data-p="p-fee"'), false);
  const tabs = html.slice(html.indexOf('<nav class="tabs" id="tabs"'), html.indexOf("</nav>", html.indexOf('<nav class="tabs" id="tabs"')));
  assert.deepEqual([...tabs.matchAll(/<button data-p="([\w-]+)"/g)].map(m => m[1]).filter(p => p !== "p-ratio"), ["p-home", "p-investors", "p-set"]);
  const section = html.slice(html.indexOf('<section class="pane" id="p-set">'), html.indexOf("</section>", html.indexOf('<section class="pane" id="p-set">')));
  const card = section.slice(section.indexOf('<div class="card" id="setFeeCard">'), section.indexOf('<div class="card" id="setLedgerCard">'));
  for (const id of ["feeProgress", "tblFee", "btnAddFee", "btnAddFeeDue"]) {
    assert.equal(html.split('id="' + id + '"').length, 2, id);
    assert.ok(card.includes('id="' + id + '"'), id + " is inside the payments card");
  }
  // A reader who is not the manager is still moved off the Settings page.
  assert.match(html, /if\(!isMgr\(\)&&\["p-set"\]\.some\(/);
});

// evergreen-desk:v1 — owner request 2026-11-20: a working page for the evergreen funds with an owner-set status.
const evergreenBlock = html.slice(html.indexOf("/* evergreen-desk:v1:start */"), html.indexOf("/* evergreen-desk:v1:end */"));
async function evergreenBox(saved) {
  const vm = await import("node:vm");
  const memory = new Map(saved ? [["feeConsole.evergreen.labels.v1", JSON.stringify(saved)]] : []);
  const box = { store: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); } }, todayStr: () => "2026-11-20" };
  vm.createContext(box);
  vm.runInContext(evergreenBlock + ";globalThis.t={evergreenLabelClean,evergreenDeskModel,evergreenDeskView,evergreenClassStrip,evergreenLabels,evergreenLabelSet,EVERGREEN_STATES};", box);
  return { t: box.t, memory };
}
const evergreenRows = [
  { key: "P|Fund <A>", name: "Fund <A>", platform: "P", strategy: "S1", amount: "USD 100.00", lots: 3, figuresHtml: '<ul class="evergreen-lots"><li>x</li></ul>' },
  { key: "P|Fund B", name: "Fund B", platform: "P", strategy: "S2", amount: "USD 99.00", lots: 1, figuresHtml: "" },
  { key: "Q|Fund C", name: "Fund C", platform: "Q", strategy: "S1", amount: "USD 98.00", lots: 1, figuresHtml: '<span class="ratio-holding-yield">y</span>' },
];
test("the evergreen page has its own tab on the verified allocation pane and is display only", () => {
  assert.ok(evergreenBlock.length > 1000, "index.html carries the evergreen-desk block");
  const tabs = html.slice(html.indexOf('<nav class="tabs" id="tabs"'), html.indexOf("</nav>", html.indexOf('<nav class="tabs" id="tabs"')));
  assert.match(tabs, /<button data-p="p-ratio" class="mgr" id="evergreenTab" data-view="evergreen" hidden>基金<\/button>\n  <button data-p="p-ratio" class="mgr" id="ratioTab" hidden>资产配置<\/button>/);
  // The new tab is shown and hidden by the same permission as the allocation tab, never by the manager flag alone.
  assert.match(html, /const evergreen=document\.getElementById\('evergreenTab'\);if\(evergreen\)\{evergreen\.hidden=!allowed;evergreen\.style\.display=allowed\?'':'none';\}\n  document\.querySelectorAll\('#tabs button\.mgr'\)\.forEach\(b=>\{if\(b!==tab&&b!==evergreen\)b\.style\.display=isMgr\(\)\?'':'none';\}\);/);
  assert.match(html, /if\(b\.dataset\.p==="p-ratio"&&\(!ratioAuthorized\(\)\|\|b\.classList\.contains\("on"\)\)\)return;if\(b\.dataset\.p==="p-ratio"&&typeof setRatioView==='function'\)setRatioView\(b\.dataset\.view\);/);
  // One view at a time, by style only: the report stays in the page and nothing is fetched or decrypted again for it.
  assert.match(html, /#p-ratio\[data-view="evergreen"\] \.ratio-report>\*:not\(\.evergreen-desk\),[^{]*#p-ratio:not\(\[data-view="evergreen"\]\) \.evergreen-desk\{display:none\}/);
  // It rereads printed text and never computes, fetches or decrypts.
  assert.doesNotMatch(evergreenBlock, /toFixed|Math\.|valueCents|totalCents|parseFloat|Number\(|fetch\(|ghApi|ratioCore|deriveManager|crypto/);
  assert.match(html, /function styleRatioReport\(root\)\{\n  try\{renderEvergreenDesk\(root\);\}catch\{\}\n/);
});
test("evergreen labels are cleaned, counted and shown without touching any amount", async () => {
  const { t } = await evergreenBox();
  assert.deepEqual(JSON.parse(JSON.stringify(t.evergreenLabelClean({ state: "sell-now", note: "x".repeat(400), reviewBy: "soon", updatedAt: "2026-11-20", extra: 1 }))),
    { state: "", note: "x".repeat(300), reviewBy: "", updatedAt: "2026-11-20", decided: "" });
  assert.deepEqual(JSON.parse(JSON.stringify(t.evergreenLabelClean(null))), { state: "", note: "", reviewBy: "", updatedAt: "", decided: "" });
  const labels = { "P|Fund <A>": { state: "watch", note: "wait <b>", reviewBy: "2026-11-01", updatedAt: "2026-10-01" }, "Q|Fund C": { state: "hold", reviewBy: "2026-12-31" } };
  const model = t.evergreenDeskModel(evergreenRows, labels, "2026-11-20");
  assert.deepEqual(JSON.parse(JSON.stringify(model.counts)), { all: 3, none: 1, pending: 0, hold: 1, watch: 1, prepare: 0, partial: 0, redeeming: 0 });
  // Owner request 2026-11-24: 部分赎回 joins the states, and the review date is gone: a stored one marks nothing.
  assert.deepEqual(plain(t.EVERGREEN_STATES), [["hold", "持有"], ["watch", "观察"], ["prepare", "准备赎回"], ["partial", "部分赎回"], ["redeeming", "赎回中"]]);
  assert.equal(model.platforms, 2); assert.equal("overdue" in model, false);
  assert.deepEqual(model.funds.map(x => [x.stateName, "overdue" in x]), [["观察", false], ["未标记", false], ["持有", false]]);
  const view = t.evergreenDeskView(model, "all", new Set(["P|Fund B"]));
  // class-strip:v1 — the class's own rows of the six-class table stand under the class switch, moved as they are.
  {
    const tr = (name, adjust, html) => ({ classList: { contains: c => adjust && c === "ratio-adjust-row" }, cells: [{ textContent: name }], outerHTML: html });
    const rows = [tr("股票市场", false, "<tr>S</tr>"), tr("对冲基金", false, "<tr>H</tr>"), tr("", true, "<tr>H2</tr>"), tr("常青基金", false, "<tr>E</tr>"), tr("", true, "<tr>E2</tr>"), tr("现金防御类", false, "<tr>C</tr>")];
    const sect = (title, mean, mean3, now, left) => ({ querySelector: q => q === "h2" ? { textContent: title } : mean ? { getAttribute: k => k === "data-trend-mean" ? mean : k === "data-trend-mean3" ? mean3 : k === "data-trend-now" ? now || "" : k === "data-trend-left" ? left || null : "2024-03" } : null });
    const report = { querySelector: q => q.includes("ratio-month-switch") ? { textContent: "最新 2026-01-02" } : { tBodies: [{ rows }] }, querySelectorAll: () => [sect("常青基金分布", "1,234,567", "2,345,678", "3,456,789"), sect("对冲基金分布", "")] };
    const strip = t.evergreenClassStrip(report, "hedge");
    assert.ok(strip.includes("<tbody><tr>H</tr><tr>H2</tr></tbody>") && strip.includes("截至 2026-01-02 · ") && !strip.includes("<tr>E</tr>"));
    // class-mean:v1 — the class's average money invested, where the monthly record carries it; no line without it.
    const meanStrip = t.evergreenClassStrip(report, "evergreen");
    assert.ok(meanStrip.includes('<tbody><tr>E</tr><tr>E2</tr><tr class="ratio-adjust-row"><td colspan="3"><span class="ratio-adjust"><span>在投本金</span><b>现在 3,456,789</b><b>近三年平均 2,345,678</b><b>2024-03 起平均 1,234,567</b></span></td></tr></tbody>') && meanStrip.includes("<li><b>在投本金</b>"));
    // left-out:v1 — what the figure does not carry is said by name among the notes, and nothing is said without it.
    {const withLeft = t.evergreenClassStrip({ ...report, querySelectorAll: () => [sect("常青基金分布", "1,234,567", "2,345,678", "3,456,789", "甲 <x> USD 1,234"), sect("对冲基金分布", "")] }, "evergreen"), line = "<li><b>未计入</b><span>甲 &lt;x&gt; USD 1,234，还不能和标普比</span></li>";
      assert.ok(withLeft.includes(line) && withLeft.replace(line, "") === meanStrip && !meanStrip.includes("未计入"));}
    // Three years or less of record: one figure only.
    assert.ok(t.evergreenClassStrip({ ...report, querySelectorAll: () => [sect("常青基金分布", "1,234,567", "")] }, "evergreen").includes("<span>在投本金</span><b>2024-03 起平均 1,234,567</b></span>"));
    assert.ok(!strip.includes("在投本金"));
    assert.ok(t.evergreenClassStrip(report, "all").includes("<tbody><tr>H</tr><tr>H2</tr><tr>E</tr><tr>E2</tr><tr class="));
    assert.equal(t.evergreenClassStrip({ querySelector: () => null }, "all"), "");
    assert.ok(t.evergreenDeskView(model, "all", new Set(), "all", "status", "", null, strip).includes("个平台</p>" + strip));
    assert.equal(view.includes("evergreen-class-strip"), false);
    // The strip always shows the latest rows: the rule that hides them under the month-end reading does not reach it.
    assert.ok(html.includes("#p-ratio .ratio-report .evergreen-class-strip .ratio-overview-table tbody{display:table-row-group}"));
  }
  assert.match(view, /3 只基金 · 2 个平台<\/p>/); assert.equal(/复核/.test(view), false); assert.equal(view.includes("data-evergreen-review"), false);
  // Only states in use get a filter chip; names and notes are escaped; figures come through as the report printed them.
  assert.deepEqual([...view.matchAll(/data-evergreen-filter="(\w+)" aria-pressed="(\w+)">([^<]+)</g)].map(m => m.slice(1)), [["all", "true", "全部 3"], ["none", "false", "未标记 1"], ["hold", "false", "持有 1"], ["watch", "false", "观察 1"]]);
  assert.ok(view.includes("<strong>Fund &lt;A&gt;</strong>")); assert.equal(view.includes("<b>"), false);
  // The note is a full-width box of up to 300 characters.
  assert.ok(view.includes('<textarea class="evergreen-note" data-evergreen-note maxlength="300" rows="2" placeholder="例如：等下一份季报">wait &lt;b&gt;</textarea>'));
  // fund-tabs:v1 — a sheet shows one tab at a time; the first is 状态, and 评估 appears only for a fund that has one.
  const tabsOf = v => [...v.matchAll(/data-evergreen-tab="(\w+)" aria-pressed="(\w+)">([^<]+)</g)].slice(0, 6).map(m => m.slice(1).join(" "));
  assert.deepEqual(tabsOf(view), ["status true 状态", "position false 持仓", "terms false 条款", "profile false 概况", "mix false 分布", "news false 动态"]);
  assert.equal((view.match(/data-evergreen-panel="status"/g) || []).length, 3); assert.equal(view.includes('<ul class="evergreen-lots">'), false);
  // state-confirm:v1 — a marked fund asks before its status changes or is cleared; an unmarked fund, another fund, and a tap on nothing new ask nothing.
  const asked = (key, to) => t.evergreenDeskView(model, "all", new Set(), "all", "status", "", { key, to });
  assert.equal(view.includes("evergreen-state-ask"), false);
  assert.ok(asked("P|Fund <A>", "hold").includes('<p class="evergreen-state-ask" role="alert"><span>把“观察”改为“持有”？</span><button type="button" data-evergreen-state-yes>确认修改</button><button type="button" data-evergreen-state-no>不改</button></p><label class="f">'));
  assert.ok(asked("P|Fund <A>", "").includes("<span>取消“观察”标记？</span>")); assert.equal((asked("Q|Fund C", "watch").match(/evergreen-state-ask/g) || []).length, 1);
  assert.equal(asked("P|Fund <A>", "watch").includes("evergreen-state-ask"), false); assert.equal(asked("P|Fund B", "hold").includes("evergreen-state-ask"), false);
  assert.match(html, /if\(state&&marked\)\{_evergreenStateAsk=\{key,to\};_evergreenOpen\.add\(key\);again\(\);return;\}/);
  const position = t.evergreenDeskView(model, "all", new Set(), "all", "position");
  assert.equal((position.match(/data-evergreen-panel="position"/g) || []).length, 3); assert.equal(position.includes("data-evergreen-state"), false);
  assert.ok(position.includes('<ul class="evergreen-lots"><li>x</li></ul>')); assert.ok(position.includes('<span class="ratio-holding-yield">y</span>'));
  assert.ok(position.includes("此快照未包含这只基金的收益率。")); assert.ok(view.includes("P · S1 · 3 笔"));
  assert.ok(t.evergreenDeskView(model, "all", new Set(), "all", "terms").includes("尚未录入条款。在页面底部“条款包”里导入后显示。"));
  assert.equal(tabsOf(t.evergreenDeskView(model, "all", new Set(), "all", "assessment"))[0], "status true 状态", "a tab the fund lacks falls back to 状态");
  model.funds[0].assessmentHtml = "<i>report</i>";
  const assessed = t.evergreenDeskView(model, "all", new Set(), "all", "assessment");
  assert.ok(assessed.includes('data-evergreen-tab="assessment" aria-pressed="true">评估<')); assert.ok(assessed.includes('data-evergreen-panel="assessment"><i>report</i>'));
  delete model.funds[0].assessmentHtml;
  assert.ok(t.evergreenDeskView(model, "all", new Set(), "all", "status", "<aside>cash</aside>").includes("<aside>cash</aside><div class=\"evergreen-filter\" role=\"group\" aria-label=\"按状态筛选\">"));
  assert.match(html, /if\(tabButton\)\{_evergreenTab=tabButton\.getAttribute\('data-evergreen-tab'\);/);
  assert.match(view, /<details class="evergreen-fund" data-evergreen-key="P\|Fund B" open>/);
  assert.equal((view.match(/<details class="evergreen-fund"/g) || []).length, 3);
  assert.ok(view.includes('data-state="watch">观察<')); assert.ok(view.includes("本页不提供买卖或赎回建议"));
  for (const amount of ["USD 100.00", "USD 99.00", "USD 98.00"]) assert.ok(view.includes(amount));
  // A filter narrows the list; an empty snapshot says so.
  const watch = t.evergreenDeskView(model, "watch", new Set());
  assert.equal((watch.match(/<details class="evergreen-fund"/g) || []).length, 1); assert.ok(watch.includes("Fund &lt;A&gt;"));
  assert.ok(t.evergreenDeskView(model, "prepare", new Set()).includes("这个状态下没有基金。"));
  {
    // by-strategy:v1 — set out by strategy, the largest strategy first, the order within one as it was given; one strategy alone gets no line.
    const fund = (name, strategy, kind) => ({ key: name, name, platform: "P", strategy, kind, amount: "USD 1.00", label: {}, stateName: "未标记" });
    const many = { funds: [fund("a1", "甲", "evergreen"), fund("b1", "乙 <x>", "evergreen"), fund("b2", "乙 <x>", "evergreen"), fund("h1", "甲", "hedge")], counts: { all: 4 }, week: null };
    const out = t.evergreenDeskView(many, "all", new Set()), at = s => out.indexOf(s);
    assert.ok(out.includes('<h3 class="evergreen-group"><span>常青 · 乙 &lt;x&gt; · 2 只</span></h3>') && out.includes('<span>常青 · 甲 · 1 只</span>') && out.includes('<span>对冲 · 甲 · 1 只</span>'));
    assert.ok(at('data-evergreen-key="b1"') < at('data-evergreen-key="b2"') && at("乙 &lt;x&gt; · 2 只") < at('data-evergreen-key="b1"'));
    assert.equal(out.split('class="evergreen-group"').length, 4);
    assert.ok(!t.evergreenDeskView({ ...many, funds: [many.funds[1], many.funds[2]] }, "all", new Set()).includes("evergreen-group"));
    assert.ok(t.evergreenDeskView(many, "all", new Set(), "evergreen").includes('<span>甲 · 1 只</span>'));
    assert.match(html, /const groups=\[\.\.\.packs\.values\(\)\]\.sort\(\(a,b\)=>b\.cents-a\.cents\);/);
  }
  assert.ok(t.evergreenDeskView(t.evergreenDeskModel([], {}, "2026-11-20"), "all", new Set()).includes("此快照未包含常青基金或对冲基金的持仓明细。"));
});
test("an evergreen label is saved on this device only, dated, and survives a damaged store", async () => {
  const { t, memory } = await evergreenBox();
  assert.equal(t.evergreenLabelSet("P|Fund B", { state: "prepare" }), true);
  assert.equal(t.evergreenLabelSet("P|Fund B", { note: "see Q4 report" }), true);
  assert.deepEqual(JSON.parse(memory.get("feeConsole.evergreen.labels.v1")), { "P|Fund B": { state: "prepare", note: "see Q4 report", reviewBy: "", updatedAt: "2026-11-20", decided: "" } });
  assert.equal(memory.size, 1);
  const damaged = await evergreenBox(); damaged.memory.set("feeConsole.evergreen.labels.v1", "{not json");
  assert.deepEqual(JSON.parse(JSON.stringify(damaged.t.evergreenLabels())), {});
  const list = await evergreenBox([1, 2]); assert.deepEqual(JSON.parse(JSON.stringify(list.t.evergreenLabels())), {});
  // The label never leaves the device: the block has no draft, ledger or publish call.
  assert.doesNotMatch(evergreenBlock, /changeDraft|EDIT\.|saveLedger|publish|gist/i);
});

// evergreen-calendar:v1 — owner request 2026-11-20, second step: terms per fund, a redemption calendar per purchase lot,
// a liquidity ladder, and a terms pack to carry terms and labels between people and devices.
const calendarBlock = html.slice(html.indexOf("/* evergreen-calendar:v1:start */"), html.indexOf("/* evergreen-calendar:v1:end */"));
const profileBlock = html.slice(html.indexOf("/* evergreen-profile:v1:start */"), html.indexOf("/* evergreen-profile:v1:end */"));
async function calendarBox(saved = {}) {
  const vm = await import("node:vm");
  const memory = new Map(Object.entries(saved).map(([k, v]) => [k, JSON.stringify(v)]));
  const box = { store: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); }, removeItem: k => { memory.delete(k); } }, todayStr: () => "2026-11-20", URL };
  vm.createContext(box);
  vm.runInContext(profileBlock + "\n" + calendarBlock + "\n" + evergreenBlock + ";globalThis.c={evergreenBySize,evergreenProfileClean,evergreenReadingClean,evergreenProfiles,evergreenReading,evergreenProfileParts,evergreenProfileView,evergreenCompareView,evergreenOverviewView,evergreenOverviewDesk,evergreenOverview,evergreenSizeWords,evergreenSizeRead,evergreenSizeTrend,evergreenSizeWide,evergreenInvestedBars,evergreenClassStrip,evergreenLotYear,evergreenLessonsClean,evergreenLessonsView,evergreenLessons,evergreenCompareSlots,evergreenCompareSources,evergreenHurdleBoxes,evergreenHurdlePlace,evergreenReadingView,evergreenUrl,evergreenPackApply,evergreenTermsClean,evergreenTerms,evergreenAddMonths,evergreenAddDays,evergreenDaysBetween,evergreenDealingDay,evergreenLotPlan,evergreenAhead,evergreenAheadView,evergreenCents,evergreenUsd,evergreenQuarter,evergreenWeek,evergreenPending,evergreenShares,evergreenAssessmentView,evergreenTermsView,evergreenPackBuild,evergreenPackRead,evergreenPackView};", box);
  return { c: box.c, memory };
}
const plain = v => JSON.parse(JSON.stringify(v));
test("evergreen terms keep only well-formed values and calendar arithmetic is exact", async () => {
  const { c } = await calendarBox();
  assert.deepEqual(plain(c.evergreenTermsClean({ frequency: "weekly", noticeDays: 45.5, lockupMonths: -1, softLockMonths: 24, earlyFeePct: 5, gatePct: 101, mgmtPct: "1.25", source: "  Prospectus  ", asOf: "2026-5-20", note: "x".repeat(400), secret: 1 })),
    { softLockMonths: 24, earlyFeePct: 5, source: "Prospectus", note: "x".repeat(300) });
  assert.deepEqual(plain(c.evergreenTermsClean([1])), {}); assert.deepEqual(plain(c.evergreenTermsClean(null)), {});
  assert.equal(c.evergreenAddMonths("2024-08-31", 6), "2025-02-28"); assert.equal(c.evergreenAddMonths("2024-01-31", 1), "2024-02-29");
  assert.equal(c.evergreenAddMonths("2026-10-28", 12), "2027-10-28"); assert.equal(c.evergreenAddMonths("2026-02-30", 1), "");
  assert.equal(c.evergreenAddDays("2026-12-31", 45), "2027-02-14"); assert.equal(c.evergreenAddDays("2027-03-31", -90), "2026-12-31");
  assert.equal(c.evergreenDaysBetween("2026-11-20", "2026-12-31"), 41); assert.equal(c.evergreenDaysBetween("x", "2026-12-31"), null);
  for (const [from, frequency, want] of [["2026-11-20", "monthly", "2026-11-30"], ["2026-11-30", "monthly", "2026-11-30"], ["2026-12-01", "monthly", "2026-12-31"], ["2027-02-01", "monthly", "2027-02-28"],
    ["2026-11-20", "quarterly", "2026-12-31"], ["2027-01-01", "quarterly", "2027-03-31"], ["2027-03-31", "quarterly", "2027-03-31"],
    ["2026-11-20", "semiannual", "2026-12-31"], ["2027-01-01", "semiannual", "2027-06-30"], ["2027-01-01", "annual", "2027-12-31"]])
    assert.equal(c.evergreenDealingDay(from, frequency), want, from + " " + frequency);
  assert.equal(c.evergreenDealingDay("2026-11-20", "weekly"), "");
  assert.equal(c.evergreenCents("USD 702,583.16"), 70258316); assert.equal(c.evergreenCents("USD 0.05"), 5); assert.equal(c.evergreenCents("USD 100"), null);
  assert.equal(c.evergreenCents("EUR 100.00"), null); assert.equal(c.evergreenCents("USD 1,23.45"), null); assert.equal(c.evergreenCents(""), null);
  assert.equal(c.evergreenUsd(70258316), "USD 702,583"); assert.equal(c.evergreenUsd(19900), "USD 199"); assert.equal(c.evergreenQuarter("2027-05-15"), "2027 Q2");
});
test("each purchase lot gets its own lock, fee and deadline", async () => {
  const { c } = await calendarBox(), today = "2026-11-20";
  const quarterly = { frequency: "quarterly", noticeDays: 45, lockupMonths: 0, softLockMonths: 24, earlyFeePct: 5, settlementDays: 30 };
  // Bought long ago: free. The first quarter-end at least 45 days away is 2027-03-31.
  assert.deepEqual(plain(c.evergreenLotPlan("2024-08-31", quarterly, today)), { status: "free", hardUnlock: "2024-08-31", softEnd: "2026-08-31", dealing: "2027-03-31", notice: "2027-02-14", cash: "2027-04-30", daysToNotice: 86, freeDealing: "2027-03-31", freeNotice: "2027-02-14", freeCash: "2027-04-30" });
  // Bought this year: redeemable with the early fee; the first fee-free dealing day is after the 24 months.
  const young = c.evergreenLotPlan("2026-05-27", quarterly, today);
  assert.equal(young.status, "fee"); assert.equal(young.dealing, "2027-03-31"); assert.equal(young.softEnd, "2028-05-27"); assert.equal(young.freeDealing, "2028-06-30"); assert.equal(young.freeNotice, "2028-05-16");
  // A hard lock-up: nothing before the lock ends, and the notice is counted back from that dealing day.
  const locked = c.evergreenLotPlan("2026-10-28", { frequency: "monthly", noticeDays: 10, lockupMonths: 12, settlementDays: 20 }, today);
  assert.equal(locked.status, "locked"); assert.equal(locked.hardUnlock, "2027-10-28"); assert.equal(locked.dealing, "2027-10-31"); assert.equal(locked.notice, "2027-10-21"); assert.equal(locked.cash, "2027-11-20");
  // A soft lock without a fee percentage is not called a fee.
  assert.equal(c.evergreenLotPlan("2026-05-27", { ...quarterly, earlyFeePct: undefined }, today).status, "free");
  // Missing pieces are named, never guessed.
  // redeem-ahead:v1 — the coming year's notice deadlines by month; monthly funds apart; funds with the same days share a line.
  {
    const termsBy = { q1: { frequency: "quarterly", noticeDays: 45, settlementDays: 30, gatePct: 5 }, q2: { frequency: "quarterly", noticeDays: 45, settlementDays: 30, gatePct: 5 }, m1: { frequency: "monthly", noticeDays: 10 }, lk: { frequency: "quarterly", noticeDays: 10, lockupMonths: 12, softLockMonths: 24, earlyFeePct: 2 }, x1: { frequency: "quarterly" } };
    const list = [{ key: "q1", name: "甲 <b>", lotList: [{ date: "2024-01-01" }] }, { key: "q2", name: "乙", lotList: [] }, { key: "m1", name: "月", lotList: [{ date: "2020-01-01" }] }, { key: "lk", name: "锁", lotList: [{ date: "2026-06-01" }, { date: "2025-05-01" }] }, { key: "x1", name: "缺" }, { key: "none", name: "无" }];
    const cal = plain(c.evergreenAhead(list, termsBy, "2026-12-08", 12));
    assert.deepEqual([cal.funds, cal.soon, cal.missing], [4, 2, ["缺", "无"]]);
    assert.deepEqual(cal.months.map(m => m.ym), ["2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06", "2027-07", "2027-08", "2027-09", "2027-10", "2027-11"]);
    // 45 days ahead of 03-31 is 02-14: the two quarterly funds share that line; the December line is the locked fund's and the monthly fund's.
    assert.deepEqual(cal.months[2].rows, [{ notice: "2027-02-14", dealing: "2027-03-31", cash: "2027-04-30", gate: "5", status: "free", soon: false, names: ["甲 <b>", "乙"] }]);
    assert.deepEqual(cal.months[0], { ym: "2026-12", count: 1, monthlyCount: 1, first: "2026-12-21", rows: [{ notice: "2026-12-21", dealing: "2026-12-31", cash: "", gate: "", status: "part", soon: true, names: ["锁"] }], monthly: [{ notice: "2026-12-21", dealing: "2026-12-31", cash: "", gate: "", status: "free", soon: true, names: ["月"] }] });
    // Past the lock-up but inside the charged period it says so; past both it is free.
    assert.deepEqual(cal.months.flatMap(m => m.rows.filter(r => r.names[0] === "锁").map(r => r.dealing + " " + r.status)), ["2026-12-31 part", "2027-03-31 part", "2027-06-30 fee", "2027-09-30 fee"]);
    assert.deepEqual(plain(c.evergreenAhead(list, termsBy, "bad", 12)), { months: [], missing: [], soon: 0, funds: 0 }); assert.deepEqual(plain(c.evergreenAhead(null, null, "2026-12-08")).months, []);
    const view = c.evergreenAheadView(cal, { open: false, month: null });
    assert.ok(view.startsWith('<details class="fund-actual-list evergreen-ahead"><summary>赎回日程 · 未来 12 个月 · 14 天内截止 2 只</summary><details class="evergreen-ahead-month" data-evergreen-ahead-month="2026-12" open><summary><span>2026-12</span><span>最早截止 12-21</span><span>1 只 · 每月 1 只</span></summary>'));
    assert.ok(view.includes('<tr data-soon="true"><td>12-21</td><th scope="row">锁<small>部分锁定</small></th><td>12-31</td><td>未知</td><td>-</td></tr><tr class="evergreen-overview-group"><th colspan="5" scope="colgroup">每月可赎 · 1 只</th></tr><tr data-soon="true"><td>12-21</td><th scope="row">月</th>'));
    assert.ok(view.includes('<tr><td>02-14</td><th scope="row">甲 &lt;b&gt;、乙</th><td>03-31</td><td>04-30</td><td>5%</td></tr>') && view.includes("条款不足，排不进日程：缺、无。") && view.includes("以基金文件和平台通知为准") && !view.includes("data-evergreen-ahead-only"));
    const picked = c.evergreenAheadView(cal, { open: true, month: "2027-02", only: "partial", picks: [["prepare", "准备赎回", "1"], ["partial", "部分赎回", "2"]], marks: { "乙": "部分赎回" }, out: ["走 <i>"] });
    assert.ok(picked.startsWith('<details class="fund-actual-list evergreen-ahead" open>') && picked.includes('data-evergreen-ahead-month="2027-02" open>') && !picked.includes('data-evergreen-ahead-month="2026-12" open>') && picked.includes('<button type="button" data-evergreen-ahead-only="" aria-pressed="false">全部</button><button type="button" data-evergreen-ahead-only="prepare" aria-pressed="false">准备赎回 1</button><button type="button" data-evergreen-ahead-only="partial" aria-pressed="true">部分赎回 2</button>'));
    // ahead-states:v1 — a fund's own label follows its name; the funds already being redeemed are named below, not scheduled.
    assert.ok(picked.includes('甲 &lt;b&gt;、乙<i class="evergreen-ahead-mark">部分赎回</i></th>') && picked.includes("已在赎回中、不再列出（见“已申请”）：走 &lt;i&gt;。") && !view.includes("evergreen-ahead-mark") && !view.includes("已在赎回中、不再列出"));
    assert.ok(c.evergreenAheadView({ months: [], missing: [], soon: 0, funds: 0 }, { out: ["走"] }).includes("没有可推算的截止日。"));
    assert.ok(html.includes("_evergreenAheadOnly=aheadOnly.getAttribute('data-evergreen-ahead-only')||'';") && html.includes("only:aheadPick,picks:aheadPicks,marks:aheadMarks,out:aheadOut})"));
    assert.equal(c.evergreenAheadView({ months: [], missing: [], soon: 0, funds: 0 }, {}), ""); assert.equal(c.evergreenAheadView(null), "");
    // Wiring: in the redemption part, the month open stays open, and the funds already being redeemed are left out.
    assert.ok(html.includes("const brief=evergreenBriefView(evergreenBriefItems(") && html.includes("desk.innerHTML=brief+head.html+evergreenDeskView(model,") && html.includes("desk.innerHTML=brief+head.html+hold;") && html.includes("const aheadPool=model.funds.filter(f=>f.label?.state!=='redeeming'),") && html.includes("else if(has('evergreen-ahead-month')){"));
  }
  assert.equal(c.evergreenLotPlan("2024-08-31", { frequency: "quarterly" }, today).status, "no-terms");
  assert.equal(c.evergreenLotPlan("2024-08-31", null, today).status, "no-terms");
  assert.equal(c.evergreenLotPlan("", quarterly, today).status, "no-date"); assert.equal(c.evergreenLotPlan("2024-13-01", quarterly, today).status, "no-date");
  // The deadline can be today, never in the past.
  const edge = c.evergreenLotPlan("2020-01-01", { frequency: "quarterly", noticeDays: 41 }, today);
  assert.equal(edge.dealing, "2026-12-31"); assert.equal(edge.notice, "2026-11-20"); assert.equal(edge.daysToNotice, 0);
});
const calendarRows = [
  { key: "P|A", name: "A <x>", platform: "P", strategy: "S", amount: "USD 100.00", lotList: [{ amount: "USD 60.00", date: "2024-08-31" }, { amount: "USD 30.00", date: "2026-05-27" }, { amount: "USD 10.00", date: "2026-10-01" }] },
  { key: "P|B", name: "B", platform: "P", strategy: "S", amount: "USD 99.00", lotList: [{ amount: "USD 99.00", date: "2024-04-02" }] },
  { key: "P|C", name: "C", platform: "P", strategy: "S", amount: "USD 98.00", lotList: [{ amount: "USD 98.00", date: "2026-10-28" }] },
  { key: "P|D", name: "D", platform: "P", strategy: "S", amount: "USD 96.00", lotList: [{ amount: "USD 96.00", date: "2023-01-10" }] },
  { key: "P|E", name: "E", platform: "P", strategy: "S", amount: "USD 50.00", lotList: [{ amount: "USD 50.00", date: "" }] },
];
const calendarTerms = {
  "P|A": { frequency: "quarterly", noticeDays: 45, softLockMonths: 24, earlyFeePct: 5, gatePct: 5, settlementDays: 30, mgmtPct: 1.25, perfPct: 12.5, hurdlePct: 5, source: "Prospectus <b>", asOf: "2026-05-20" },
  "P|B": { frequency: "quarterly", noticeDays: 90, settlementDays: 45 },
  "P|C": { frequency: "monthly", noticeDays: 10, lockupMonths: 12, settlementDays: 20 },
  "P|E": { frequency: "quarterly", noticeDays: 45 },
};
// pending-week:v1 (owner request 2026-11-21): the calendar card is gone; a fund is pending when a lot can be filed
// this week without an early-redemption fee, until the owner chooses a status for that deadline.
test("the week being planned runs Monday to Sunday and becomes next week at the weekend", async () => {
  const { c } = await calendarBox();
  assert.deepEqual(plain(c.evergreenWeek("2026-11-18")), { monday: "2026-11-16", friday: "2026-11-20", from: "2026-11-18", to: "2026-11-22" });
  assert.deepEqual(plain(c.evergreenWeek("2026-11-16")), { monday: "2026-11-16", friday: "2026-11-20", from: "2026-11-16", to: "2026-11-22" });
  assert.deepEqual(plain(c.evergreenWeek("2026-11-21")), { monday: "2026-11-23", friday: "2026-11-27", from: "2026-11-23", to: "2026-11-29" });
  assert.deepEqual(plain(c.evergreenWeek("2026-11-22")), { monday: "2026-11-23", friday: "2026-11-27", from: "2026-11-23", to: "2026-11-29" });
  assert.equal(c.evergreenWeek("soon"), null);
});
test("a fund is pending only for lots that can be filed this week without an early-redemption fee", async () => {
  const { c } = await calendarBox();
  // B: quarterly, 90 days' notice, no fee period. Its deadline for 2027-03-31 is 2026-12-31, a Thursday.
  assert.deepEqual(plain(c.evergreenPending(calendarRows[1], calendarTerms["P|B"], "2026-12-28")), { notice: "2026-12-31", dealing: "2027-03-31", cash: "2027-05-15", lots: 1, amounts: ["USD 99.00"], skipped: 0 });
  assert.equal(c.evergreenPending(calendarRows[1], calendarTerms["P|B"], "2026-12-20"), null, "the week before, nothing is due");
  assert.deepEqual(plain(c.evergreenPending(calendarRows[1], calendarTerms["P|B"], "2026-12-26")).notice, "2026-12-31", "on Saturday the coming week counts");
  // A: 45 days' notice for 2027-03-31 falls on 2027-02-14, a Sunday of the week of 02-08. Only the lot past its
  // 24-month fee period counts; the two newer lots are left out and counted as skipped.
  assert.deepEqual(plain(c.evergreenPending(calendarRows[0], calendarTerms["P|A"], "2027-02-09")), { notice: "2027-02-14", dealing: "2027-03-31", cash: "2027-04-30", lots: 1, amounts: ["USD 60.00"], skipped: 2 });
  // A fund whose every lot is inside the fee period, one with no terms and one with no purchase date are never pending.
  assert.equal(c.evergreenPending({ lotList: [{ amount: "USD 30.00", date: "2026-05-27" }] }, calendarTerms["P|A"], "2027-02-09"), null);
  assert.equal(c.evergreenPending(calendarRows[3], undefined, "2026-12-28"), null); assert.equal(c.evergreenPending(calendarRows[4], calendarTerms["P|E"], "2027-02-09"), null);
  // The desk lists pending funds first, counts them, and drops one once a status is chosen for that deadline.
  const { t: d } = await evergreenBox(), week = plain(c.evergreenWeek("2026-12-28")), due = { "P|B": plain(c.evergreenPending(calendarRows[1], calendarTerms["P|B"], "2026-12-28")) };
  const model = d.evergreenDeskModel(calendarRows, {}, "2026-12-28", week, due);
  assert.equal(model.funds[0].key, "P|B"); assert.equal(model.counts.pending, 1);
  const view = d.evergreenDeskView(model, "pending", new Set(["P|B"]));
  for (const text of ['data-evergreen-filter="pending" aria-pressed="true">待处理 1</button>', '<span class="evergreen-pill" data-state="pending">待处理</span>', 'data-evergreen-due="2026-12-31"', "12-28 至 01-01 这一周：<strong>1 只待处理</strong>",
    "<strong>本周可申请赎回</strong><p>通知截止 <b>2026-12-31</b> → 赎回日 2027-03-31 → 约 2027-05-15 到账</p><p>1 笔：USD 99.00</p>", "选定任一状态后，这只基金本期不再列为待处理"]) assert.ok(view.includes(text), text);
  assert.equal((view.match(/class="evergreen-fund"/g) || []).length, 1);
  const decided = d.evergreenDeskModel(calendarRows, { "P|B": { state: "hold", decided: "2026-12-31" } }, "2026-12-28", week, due);
  assert.equal(decided.counts.pending, 0); assert.ok(d.evergreenDeskView(decided, "all", new Set()).includes("这一周：没有待处理的基金"));
  assert.equal(d.evergreenDeskModel(calendarRows, { "P|B": { state: "hold", decided: "2026-09-30" } }, "2026-12-28", week, due).counts.pending, 1, "a choice made for an earlier deadline does not cover this one");
  // Choosing a status records the deadline it answers; clearing it brings the fund back.
  assert.ok(html.includes("...(to?dueFor?{decided:dueFor}:{}:{decided:''})"));
  assert.doesNotMatch(html, /evergreenCalendarModel|evergreenCalendarView|<h2>赎回日历<\/h2>|_evergreenLaterOpen/);
  assert.ok(html.includes("for(const row of rows){const p=evergreenPending(row,terms[row.key],today);if(p)due[row.key]=p;}"));
});
test("a fund's sheet shows its terms, each lot's status and the source, escaped", async () => {
  const { c } = await calendarBox(), view = c.evergreenTermsView(calendarRows[0], calendarTerms["P|A"], "2026-11-20");
  for (const text of ["<dt>赎回频率</dt><dd>每季度</dd>", "<dt>通知期</dt><dd>提前 45 天</dd>", "<dt>提前赎回费</dt><dd>买入后 24 个月内 5%</dd>", "<dt>每期赎回上限</dt><dd>基金净值的 5%</dd>",
    "<dt>到账</dt><dd>赎回日后约 30 天</dd>", "<dt>管理费</dt><dd>1.25%</dd>", "<dt>业绩报酬</dt><dd>12.5%（门槛 5%）</dd>", "出处：Prospectus &lt;b&gt; · 截至 2026-05-20",
    '<strong data-status="free">可赎回</strong>', '<strong data-status="fee">可赎回，2028-05-27 前有提前赎回费</strong>', "免费用最早 2028-06-30（通知截止 2028-05-16）", "USD 60.00 · 买入 2024-08-31"])
    assert.ok(view.includes(text), text);
  assert.ok(view.includes("<dt>锁定期</dt><dd>-</dd>"), "field-frame:v1: a term that was not given is a dash"); assert.ok(view.includes("<dt>服务费</dt><dd>-</dd>"));
  assert.equal(view.includes("<b>"), false);
  assert.ok(c.evergreenTermsView(calendarRows[2], calendarTerms["P|C"], "2026-11-20").includes('<strong data-status="locked">锁定至 2027-10-28</strong>'));
  assert.ok(c.evergreenTermsView(calendarRows[4], calendarTerms["P|E"], "2026-11-20").includes("缺少买入日期"));
  { const none = c.evergreenTermsView(calendarRows[3], undefined, "2026-11-20"); assert.equal((none.match(/<dd>-<\/dd>/g) || []).length, 10); assert.ok(none.includes("条款不足，无法推算")); }
});
test("the terms pack carries names, dates, terms and labels but no amount, and is read back strictly", async () => {
  const { c } = await calendarBox();
  const pack = c.evergreenPackBuild(calendarRows, calendarTerms, { "P|B": { state: "watch", note: "n", reviewBy: "2027-01-01", updatedAt: "2026-11-20" } }, "2026-11-20"), text = JSON.stringify(pack);
  assert.equal(pack.schema, "fee-console.evergreen-pack.v1"); assert.equal(pack.funds.length, 5);
  assert.deepEqual(plain(pack.funds[0]), { key: "P|A", name: "A <x>", platform: "P", strategy: "S", purchases: ["2024-08-31", "2026-05-27", "2026-10-01"], terms: calendarTerms["P|A"], label: { state: "", note: "", reviewBy: "", updatedAt: "", decided: "" } });
  assert.deepEqual(plain(pack.funds[3].terms), {}); assert.deepEqual(plain(pack.funds[4].purchases), []);
  assert.equal(/USD|\d+\.\d{2}"/.test(JSON.stringify(pack.funds.map(x => ({ ...x, terms: {} })))), false, "no printed amount leaves in the pack");
  const read = c.evergreenPackRead(text);
  assert.equal(read.ok, true); assert.equal(read.funds, 5); assert.deepEqual(plain(read.terms), calendarTerms);
  assert.deepEqual(plain(read.labels), { "P|B": { state: "watch", note: "n", reviewBy: "2027-01-01", updatedAt: "2026-11-20", decided: "" } });
  // Edited values are cleaned on the way in; unknown keys are dropped.
  const edited = c.evergreenPackRead(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [{ key: "P|D", terms: { frequency: "annual", noticeDays: 95, earlyFeePct: 500, password: "x" }, label: { state: "sell" } }] }));
  assert.deepEqual(plain(edited.terms), { "P|D": { frequency: "annual", noticeDays: 95 } }); assert.deepEqual(plain(edited.labels), {});
  for (const bad of ["", "{", "[]", '{"schema":"other","funds":[]}', '{"schema":"fee-console.evergreen-pack.v1"}', '{"schema":"fee-console.evergreen-pack.v1","funds":[{"terms":{}}]}', '{"schema":"fee-console.evergreen-pack.v1","funds":[null]}'])
    assert.equal(c.evergreenPackRead(bad).ok, false, bad);
  const view = c.evergreenPackView(true, "已导入 <1>");
  assert.match(view, /<details class="evergreen-pack" open>/); assert.ok(view.includes("不含金额")); assert.ok(view.includes("已导入 &lt;1&gt;"));
  assert.ok(view.includes('data-evergreen-pack="export"')); assert.ok(view.includes('data-evergreen-pack="import"'));
});
test("terms stay on the device, and the overview carries no evergreen line (owner request 2026-11-20)", async () => {
  const { c, memory } = await calendarBox({ "feeConsole.evergreen.terms.v1": { "P|A": { frequency: "quarterly", noticeDays: 45, junk: 1 }, "P|Z": { junk: 1 }, "P|Y": "x" } });
  assert.deepEqual(plain(c.evergreenTerms()), { "P|A": { frequency: "quarterly", noticeDays: 45 } });
  memory.set("feeConsole.evergreen.terms.v1", "{broken"); assert.deepEqual(plain(c.evergreenTerms()), {});
  // The evergreen page keeps its deadlines to itself: no saved date, no line and no jump on the overview.
  assert.doesNotMatch(html, /EVERGREEN_BRIEF_KEY|evergreenBriefSave|feeConsole\.evergreen\.brief|data-jump="evergreenTab"|jump:"evergreenTab"/);
  { const vm = await import("node:vm"), box = {}; vm.createContext(box);
    vm.runInContext("const esc=v=>String(v??'');const usd=(v,d)=>'USD '+Number(v).toFixed(d);" + html.slice(html.indexOf("/* day-brief:start */"), html.indexOf("/* day-brief:end */")) + ";globalThis.I=dayBriefItems;", box);
    assert.deepEqual(plain(box.I({ evergreen: { notice: "2026-12-31", days: 41 } })), []); }
  // Nothing here reaches the ledger, a draft, a publication or the network.
  assert.doesNotMatch(calendarBlock, /changeDraft|EDIT\.|saveLedger|publish|gist|fetch\(|ghApi|ratioCore|deriveManager/i);
  // The desk feeds the calendar the printed lot amounts and first-purchase dates.
  assert.match(html, /const lotList=lots\?Array\.from\(lots\.querySelectorAll\('li'\)\)\.map\(x=>\(\{amount:x\.querySelector\('\.ratio-holding-lot-amount'\)\?\.textContent\|\|'',date:since\(x\),year:read\(x,1\)\}\)\):\[\{amount,date:since\(single\)\}\];/);
});
// dealing-offset:v1 — real terms 2026-11-20: two funds deal on a month-end other than the quarter's last one.
test("a dealing day can sit a whole number of months before or after the period end", async () => {
  const { c } = await calendarBox();
  // The month before each quarter-end: February, May, August, November.
  for (const [from, want] of [["2026-11-20", "2026-11-30"], ["2026-12-01", "2027-02-28"], ["2027-02-28", "2027-02-28"], ["2027-03-01", "2027-05-31"], ["2028-01-15", "2028-02-29"]])
    assert.equal(c.evergreenDealingDay(from, "quarterly", -1), want, from);
  // Two months before, i.e. the first month of each quarter: January, April, July, October.
  for (const [from, want] of [["2026-11-20", "2027-01-31"], ["2027-01-31", "2027-01-31"], ["2027-02-01", "2027-04-30"], ["2026-10-31", "2026-10-31"]])
    assert.equal(c.evergreenDealingDay(from, "quarterly", -2), want, from);
  assert.equal(c.evergreenDealingDay("2026-11-20", "quarterly", 1), "2027-01-31"); assert.equal(c.evergreenDealingDay("2026-11-20", "annual", -1), "2026-11-30");
  // No offset, or a malformed one, is the plain period end as before.
  for (const offset of [undefined, 0, 1.5, "x", null]) assert.equal(c.evergreenDealingDay("2026-11-20", "quarterly", offset), "2026-12-31");
  assert.deepEqual(plain(c.evergreenTermsClean({ frequency: "quarterly", dealingOffsetMonths: -1 })), { frequency: "quarterly", dealingOffsetMonths: -1 });
  for (const bad of [0, 12, -12, 0.5, "1"]) assert.deepEqual(plain(c.evergreenTermsClean({ dealingOffsetMonths: bad })), {});
  // The lot plan and the sheet follow it: notice counted back from the moved dealing day.
  const terms = { frequency: "quarterly", noticeDays: 14, dealingOffsetMonths: -1, softLockMonths: 12, earlyFeePct: 2, settlementDays: 10 };
  const plan = c.evergreenLotPlan("2024-04-01", terms, "2026-11-20");
  assert.equal(plan.dealing, "2027-02-28"); assert.equal(plan.notice, "2027-02-14"); assert.equal(plan.cash, "2027-03-10"); assert.equal(plan.status, "free");
  assert.equal(c.evergreenLotPlan("2024-04-01", terms, "2026-11-10").dealing, "2026-11-30");
  const view = c.evergreenTermsView({ lotList: [{ amount: "USD 1.00", date: "2024-04-01" }] }, terms, "2026-11-20");
  assert.ok(view.includes("<dt>赎回日</dt><dd>期末前 1 个月的月底</dd>")); assert.ok(view.includes("通知截止 2027-02-14 → 赎回日 2027-02-28"));
  assert.ok(c.evergreenTermsView({ lotList: [] }, { frequency: "quarterly" }, "2026-11-20").includes("<dt>赎回日</dt><dd>-</dd>"));
});
test("fields on the evergreen page are 16px so an iPhone does not enlarge the page when one is tapped", () => {
  assert.match(html, /\.evergreen-sheet input\{font-size:16px\}\.evergreen-pack-text\{width:100%;margin-top:8px;font:16px\/1\.4 ui-monospace,Menlo,monospace;/);
});

// pack-auto-import:v1 — owner's real use 2026-11-20: a pasted pack waited for a second tap and was lost twice.
test("a pasted valid terms pack is imported at once; anything else waits for the button", async () => {
  assert.match(html, /document\.addEventListener\('input',event=>\{\n  const area=event\.target\?\.closest\?\.\('\[data-evergreen-pack-text\]'\);if\(!area\)return;\n  const text=area\.value;if\(!evergreenPackRead\(text\)\.ok\)return;\n  _evergreenPackOpen=true;_evergreenPackMessage=evergreenPackApply\(text\);renderEvergreenDesk\(document\.getElementById\('ratioContent'\)\);\n\}\);/);
  const { c } = await calendarBox();
  // The same strict reader decides: a half-typed or foreign text is not a pack, so nothing is imported for it.
  for (const partial of ["{", '{"schema":"fee-console.evergreen-pack.v1","funds":[', "hello", '{"schema":"other","funds":[]}']) assert.equal(c.evergreenPackRead(partial).ok, false);
  assert.equal(c.evergreenPackRead('{"schema":"fee-console.evergreen-pack.v1","funds":[{"key":"P|A","terms":{"frequency":"quarterly","noticeDays":30}}]}').ok, true);
  const view = c.evergreenPackView(true, "");
  assert.ok(view.includes("粘贴进有效的条款包会自动导入，不用再点按钮")); assert.ok(view.includes('placeholder="把填好的条款包文本粘贴在这里，会自动导入"'));
  assert.ok(view.includes('data-evergreen-pack="import"'), "the button stays for text typed by hand");
});

// evergreen-profile:v1 — owner request 2026-11-20, third step: what each fund is, dated updates, the owner's own
// document links, and a reading list. Everything arrives in the pack and is cleaned on the way in.
const profileFund = {
  key: "P|A",
  profile: { asOf: "2026-04-30", source: "Fact Sheet <b>", summary: "投资全球<私募>股权。", size: "US$6.9bn", junk: 1, manager: "Manager <M>", inception: "2024-01", returnYtd: 4.2, return1y: "9", returnSi: 5000000,
    strategy: [{ name: "Buyout", pct: 62.5 }, { name: "Secondaries", pct: 6 }, { name: "", pct: 5 }, { name: "No pct" }, { name: "Bad", pct: 250 }],
    sector: "x", region: [{ name: "North America", pct: 74 }], holdings: Array.from({ length: 14 }, (_, i) => ({ name: "H" + i, pct: i })) },
  links: [{ title: "Prospectus", url: "https://drive.google.com/file/d/abc/view" }, { title: "Script", url: "javascript:alert(1)" }, { title: "Plain", url: "http://example.com/a" },
    { title: "Quote", url: 'https://example.com/"onclick="x' }, { title: "", url: "https://example.com/ok" }, { title: "Local", url: "https://localhost/x" }],
  assessment: { date: "2026-11-21", sections: [{ title: "流动性", text: "上季赎回申请<全额>兑付。" }, { title: "", text: "x" }, { title: "No text" }], sources: ["季报 <p3>", "", 5] },
  updates: [{ date: "2026-03-01", text: "old" }, { date: "2026-09-30", text: "赎回申请超过上限，按比例兑付。", source: "季报 <p3>" }, { date: "soon", text: "x" }, { date: "2026-06-01", text: "" },
    { date: "2026-05-01", text: "mid" }, { date: "2026-01-01", text: "oldest" }],
};
test("a fund's profile keeps only well-formed values and shows one fixed frame of fields, dashes where empty", async () => {
  const { c } = await calendarBox(), clean = plain(c.evergreenProfileClean(profileFund));
  assert.deepEqual(Object.keys(clean), ["source", "summary", "size", "manager", "inception", "asOf", "returnYtd", "strategy", "region", "holdings", "updates", "assessment"]);
  assert.deepEqual(clean.assessment, { date: "2026-11-21", sections: [{ title: "流动性", text: "上季赎回申请<全额>兑付。" }], sources: ["季报 <p3>"] });
  assert.equal(c.evergreenProfileClean({ assessment: { date: "soon", sections: [{ title: "a", text: "b" }] } }).assessment, undefined);
  assert.deepEqual(clean.strategy, [{ name: "Buyout", pct: 62.5 }, { name: "Secondaries", pct: 6 }, { name: "No pct" }, { name: "Bad" }]);
  assert.equal(clean.holdings.length, 10);
  assert.deepEqual(clean.updates.map(u => u.date), ["2026-09-30", "2026-05-01", "2026-03-01"]);
  for (const bad of ["javascript:alert(1)", "http://example.com", "https://localhost/x", "https://example.com/a b", 'https://example.com/"', "https://example.com/<x>", "//example.com", "", null, 5, "https://" + "a".repeat(600) + ".com"])
    assert.equal(c.evergreenUrl(bad), "", String(bad).slice(0, 30));
  assert.equal(c.evergreenUrl("https://www.reuters.com/commentary/breakingviews/x-2026-09-23/"), "https://www.reuters.com/commentary/breakingviews/x-2026-09-23/");
  // manager-peers:v1 — a fund's manager beside comparable managers: named columns, labelled rows, folded until tapped.
  {const peers = { columns: ["Alpha", "Beta <b>", "Gamma"], own: "Alpha", asOf: "2026-11-25", note: "三家同类。", source: "synthetic", junk: 1, rows: [{ label: "总部", values: ["甲地", "乙地", "丙地", "多余"] }, { label: "规模", values: ["1", "", 7] }, { label: "", values: ["x", "y", "z"] }, { label: "空行", values: ["", "", ""] }] };
    const got = plain(c.evergreenProfileClean({ profile: { peers } }));
    assert.deepEqual(got, { peers: { columns: ["Alpha", "Beta <b>", "Gamma"], rows: [{ label: "总部", values: ["甲地", "乙地", "丙地"] }, { label: "规模", values: ["1", "", ""] }], note: "三家同类。", source: "synthetic", own: "Alpha", asOf: "2026-11-25" } });
    for (const bad of [{ columns: ["only"], rows: peers.rows }, { columns: ["a", ""], rows: peers.rows }, { columns: ["a", "b"], rows: [] }, [1], "x"]) assert.deepEqual(plain(c.evergreenProfileClean({ profile: { peers: bad } })), {});
    assert.equal(c.evergreenProfileClean({ profile: { peers: { ...peers, asOf: "soon" } } }).peers.asOf, undefined);
    const parts = c.evergreenProfileParts(c.evergreenProfileClean({ profile: { summary: "s", peers } }));
    assert.ok(parts.peers.startsWith('<details class="evergreen-peers"><summary>管理人对比 · Alpha／Beta &lt;b&gt;／Gamma</summary><p class="evergreen-summary">三家同类。</p><table><thead><tr><th></th><th data-own="true">Alpha</th><th>Beta &lt;b&gt;</th><th>Gamma</th></tr></thead>'));
    assert.ok(parts.peers.includes('<tr><th>规模</th><td data-own="true">1</td><td>-</td><td>-</td></tr>')); assert.ok(parts.peers.endsWith('<p class="evergreen-meta">整理于 2026-11-25 · synthetic</p></details>'));
    assert.equal(c.evergreenProfileParts(c.evergreenProfileClean({ profile: { summary: "s" } })).peers, ""); assert.ok(c.evergreenProfileView(c.evergreenProfileClean({ profile: { summary: "s", peers } })).includes('</dl><details class="evergreen-peers">'));
    assert.match(html, /profile:x=>\(x\.profile\?\.summary\|\|'<p class="evergreen-meta">-<\/p>'\)\+\(x\.profile\?\.peers\|\|''\)\+\(x\.profile\?\.meta\|\|''\),/);}
  {
    // own-compare:v1 — synthetic figures only.
    const compare = { since: "2024-04", months: 30, lots: 3, sells: 1, fundPct: 6.5, spPct: 12.3, cashPct: 4, totalPct: 15, spTotalPct: 30, year1Pct: -1.5, drawdownPct: -3.2, downMonths: 4, countedMonths: 29, redeem: "申请 9% <b>", unmet: "作废", asOf: "2026-10-31", junk: 1 };
    const got = plain(c.evergreenProfileClean({ profile: { compare } })).compare;
    assert.equal(got.junk, undefined); assert.equal(got.fundPct, 6.5); assert.equal(got.redeem, "申请 9% <b>");
    for (const bad of [{ ...compare, since: "soon" }, { ...compare, asOf: "x" }, { ...compare, months: 0 }, { ...compare, fundPct: "6", totalPct: undefined }, [1], "x"]) assert.equal(c.evergreenProfileClean({ profile: { compare: bad } }).compare, undefined);
    assert.equal(c.evergreenProfileClean({ profile: { compare: { ...compare, drawdownPct: 5 } } }).compare.drawdownPct, undefined);
    const fresh = { since: "2026-04", months: 6, lots: 1, totalPct: 8, spTotalPct: 6, asOf: "2026-09-30" };
    const ahead = { ...compare, fundPct: 14, spPct: 12 };
    const html2 = c.evergreenCompareView([{ kind: "evergreen", name: "新基金", compare: fresh }, { kind: "evergreen", name: "领先", compare: ahead }, { kind: "evergreen", name: "落后 <x>", compare: got }, { kind: "hedge", name: "对冲", compare: got }, { kind: "evergreen", name: "无数据" }]);
    assert.ok(html2.startsWith('<details class="evergreen-peers evergreen-compare" open><summary>对照标普 · 3 只'));
    assert.ok(html2.indexOf("落后 &lt;x&gt;") < html2.indexOf("领先") && html2.indexOf("领先") < html2.indexOf("新基金"), "furthest behind first, short holdings last");
    assert.ok(html2.includes('<tr data-own="true"><th scope="row">落后 &lt;x&gt;<br><small>2024-04 起 · 3 买 1 卖</small></th><td>+6.5%</td><td>+12.3%</td><td>+4%</td><td>-1.5%</td></tr>'));
    assert.ok(html2.includes("<td>+8% 累计</td><td>+6% 累计</td><td>-</td><td>-</td>"));
    assert.ok(html2.includes("<td>-3.2%</td><td>4／29</td><td>申请 9% &lt;b&gt;</td></tr>") && !html2.includes("未兑付"));
    assert.ok(!html2.includes("对冲") && !html2.includes("无数据") && html2.includes("净值截至 2026-10-31") && html2.includes("不构成投资建议"));
    assert.ok(html2.includes('<table class="evergreen-compare-risk"><thead><tr><th>基金</th><th>最大回撤</th>') && html.includes("#p-ratio .evergreen-compare-risk th:nth-child(4){width:30%}"), "the redemption column gets the room");
    {
      // compare-one:v1 — the report's own readings, drawn by the views that drew them, with the pack's notes under them.
      const sources = [{ cls: "常青基金", ratesHtml: "<table id=r1></table>", gapHtml: "<table id=g1></table>" }, { cls: "对冲基金", ratesHtml: "<table id=r2></table>", gapHtml: "" }, { cls: "", ratesHtml: "x" }, { cls: "对冲基金" }];
      const one = c.evergreenCompareView([{ kind: "evergreen", name: "落后", compare: got }], sources);
      // compare-desk:v1 — one class on show, one line of words, the other class's place for the hurdle card kept out of sight.
      sources[0].noteHtml = "<details id=n1></details>";
      assert.ok(one.startsWith('<div class="evergreen-compare"><div class="evergreen-filter evergreen-compare-kind" role="group" aria-label="按类别"><button type="button" data-evergreen-compare="常青基金" aria-pressed="true">常青基金</button><button type="button" data-evergreen-compare="对冲基金" aria-pressed="false">对冲基金</button></div><p class="evergreen-meta">模拟：同样的钱，同一天买卖标普 500。随发布更新，不构成投资建议。</p><table id=r1></table><details class="fund-actual-list"><summary>金额差额 · 逐只 · 美元</summary><h4 class="evergreen-compare-part">现持有</h4><table id=g1></table></details>'));
      // overview-tab:v1 — the table of all funds has left the comparison for a part of its own.
      assert.ok(!one.includes("基金一览") && !html.includes("+evergreenOverviewView(funds,x.risks,shown,ui?.tab,ui?.open,x.returns)"));
      // sold-gap:v1, gap-trend:v1 — the sold funds stand apart under their own heading, and the monthly picture comes first, open.
      const more = c.evergreenCompareView([], [{ ...sources[0], soldHtml: "<table id=s1></table>", trendHtml: "<svg id=t1></svg>" }]);
      // trend-notes:v1 — what the four figures of a month are, as short labelled lines under the chart.
      assert.ok(more.includes('<div class="ratio-gap-trend"><svg id=t1></svg></div><ul class="evergreen-notes"><li><b>累计</b><span>基金现在的价值加已收回的钱，减去同一笔钱同一天买标普现在值多少。含已清仓。</span></li><li><b>当月</b><span>这个月里多了或少了多少，从上月底算到本月底；最新一点算到图右端那天。</span></li><li><b>在投</b>') && more.includes('<li><b>最新一点</b><span>标普算到图右端那天，基金停在最近一次净值。没有新净值时，变化来自标普。</span></li><li><b>怎么看</b><span>点图上任一月看数字。</span></li></ul></details>'));
      assert.ok(more.includes('<details class="fund-actual-list evergreen-compare-trend" open><summary>金额差额 · 按月走势 · 美元</summary><div class="ratio-gap-trend"><svg id=t1></svg></div>') && more.includes('<h4 class="evergreen-compare-part">现持有</h4><table id=g1></table><h4 class="evergreen-compare-part">已清仓</h4><table id=s1></table></details>'));
      assert.ok(more.indexOf("按月走势") < more.indexOf("逐只") && !more.includes("基金一览"));
      // left-out:v1 (owner request 2026-12-29) — money the comparison does not carry is said by name and amount among the chart's notes, after 在投; nothing is said without it.
      {const left = c.evergreenCompareView([], [{ ...sources[0], soldHtml: "<table id=s1></table>", trendHtml: "<svg id=t1></svg>", left: "甲 <x> USD 1,234" }]), line = '<li><b>未计入</b><span>甲 &lt;x&gt; USD 1,234。还不能和标普比，例如预付款、买入后还没有新净值；能比了，再从买入那天补算。</span></li>';
        assert.ok(left.includes("是成本不是市值。</span></li>" + line + "<li><b>最新一点</b>") && left.replace(line, "") === more && !more.includes("未计入"));}
      // fund-overview:v1 — one table, three sets of columns; the words come ready and a gap is a dash.
      const fund = { kind: "evergreen", name: "甲 <x>", compare: got, overview: { frequency: "每季度", notice: "提前 90 天", lock: "锁定 12 个月", fee: "24 个月内有费", end: "2027-03-31", lots: "3 笔中 1 笔已过" }, facts: { size: "Total Fund Net Asset Value: USD 3bn (2025-12-31)", inception: "2021-05 (R USD)", positions: "120（2026-05-22）" } };
      const view = (tab, open) => c.evergreenOverviewView([fund, { kind: "hedge", name: "别类" }, { kind: "evergreen", name: "空" }], [{ name: "甲 <x>", draw: -4.2, down: 3, steps: 20, held: true, from: "2024-08-31", to: "2026-10-31", spyDraw: -19.3, worst: -2.1, spyWorst: -9.2, vol: 4.5, spyVol: 15.8, swingMonths: 20, capture: 30, captureMonths: 7 }, { name: "走了", draw: -9.5, down: 7, steps: 30, held: false, from: "2022-03-04", to: "2024-05-31", spyDraw: -8 }], "常青基金", tab, open);
      assert.ok(view("terms").includes('<tr><th scope="row">甲 &lt;x&gt;</th><td>每季度<small>提前 90 天</small></td><td>锁定 12 个月<small>24 个月内有费</small></td><td>2027-03-31<small>3 笔中 1 笔已过</small></td><td>申请 9% &lt;b&gt;</td></tr><tr><th scope="row">空</th><td>-</td><td>-</td><td>-</td><td>-</td></tr></tbody>') && view("terms").includes("<th>赎回频率</th><th>锁定／费用期</th><th>到期日</th><th>赎回情况</th>") && view("terms").includes("赎回情况为人工整理"));
      assert.ok(view("facts").includes('<th>规模</th><th>成立</th><th>持仓数</th>') && view("facts").includes("<td>USD 3bn</td><td>2021-05</td><td>120</td>") && view("facts").includes('evergreen-overview-table evergreen-overview-facts">') && html.includes("#p-ratio table.evergreen-overview-terms td:nth-child(4){white-space:nowrap;") && view("facts").includes('aria-pressed="true">概况'));
      // overview-mix:v1 — the two largest of each published mix, for evergreen funds only; a gap is a dash.
      {const mixed = { ...fund, mix: { strategy: [{ name: "Buyout <b>", pct: 52 }, { name: "Core", pct: 13 }, { name: "Growth", pct: 10 }], sector: [{ name: "软件" }], region: undefined } };
        const m = c.evergreenOverviewView([mixed, { kind: "evergreen", name: "空" }], [], "常青基金", "mix");
        assert.ok(m.includes('aria-pressed="true">策略</button>') && m.includes("<th>策略</th><th>行业</th><th>地区</th>") && m.includes('evergreen-overview-table evergreen-overview-mix">'));
        assert.ok(m.includes('<td>Buyout &lt;b&gt; 52%<small>Core 13%</small></td><td>软件</td><td>-</td></tr><tr><th scope="row">空</th><td>-</td><td>-</td><td>-</td></tr>') && !m.includes("Growth"));
        assert.ok(m.includes("<li><b>怎么读</b><span>每格是占比最大的两项") && m.indexOf(">概况</button>") < m.indexOf(">策略</button>") && m.indexOf(">策略</button>") < m.indexOf(">风险</button>"));
        // overview-focus:v1 — the hand-written line sits under its fund, in the strategy set only; without one nothing is added.
        const f2 = c.evergreenOverviewView([{ ...mixed, mix: { ...mixed.mix, focus: "全球均衡 <b>" } }, { kind: "evergreen", name: "空" }], [], "常青基金", "mix");
        assert.ok(f2.includes('<td>-</td></tr><tr class="evergreen-overview-focus"><td colspan="4">全球均衡 &lt;b&gt;</td></tr><tr><th scope="row">空</th>') && f2.includes('<tr data-focus="true"><th scope="row">甲') && !m.includes("evergreen-overview-focus") && m.includes("<li><b>灰底一行</b>"));
        assert.ok(!c.evergreenOverviewView([{ ...mixed, mix: { ...mixed.mix, focus: "全球均衡" } }], [], "常青基金", "facts").includes("全球均衡") && c.evergreenProfileClean({ profile: { focus: " 定位 " + "长".repeat(60) } }).focus.length === 40);
        const h = c.evergreenOverviewView([{ kind: "hedge", name: "别类", mix: mixed.mix }], [], "对冲基金", "mix");
        assert.ok(!h.includes(">策略</button>") && h.includes('aria-pressed="true">条款') && html.includes("#p-ratio table.evergreen-overview-mix th:nth-child(n+2){width:26%}") && html.includes(".evergreen-notes li{display:grid;"));}
      // fund-swing:v1 — each figure with the benchmark's over the same months beneath it; the span of months under the name; no redemption words.
      assert.ok(view("risk").includes('<th>最大回撤</th><th>最差单月</th><th>年化波动</th><th>跟跌比例</th>') && view("risk").includes('<tr><th scope="row">甲 &lt;x&gt;<br><small>2024-08 起</small></th><td>-4.2%<small>标普 -19.3%</small></td><td>-2.1%<small>标普 -9.2%</small></td><td>4.5%<small>标普 15.8%</small></td><td>30%<small>标普跌 7 月</small></td></tr><tr><th scope="row">空</th><td>-</td><td>-</td><td>-</td><td>-</td></tr><tr><th scope="row">走了<br><small>已清仓 · 22-03—24-05</small></th><td>-9.5%<small>标普 -8%</small></td><td>-</td><td>-</td><td>-</td></tr></tbody>'));
      assert.ok(!view("risk").includes("申请 9%") && !view("risk").includes("3／20") && view("risk").includes('<ul class="evergreen-notes"><li><b>期间</b><span>自首次买入起，按月末净值；小字为同期标普。') && view("risk").includes("<li><b>跟跌比例</b><span>标普下跌的月份里，基金跟着跌了多少。") && !view("risk").includes('<p class="evergreen-meta">') && html.includes("#p-ratio table.evergreen-overview-risk th:nth-child(n+2){width:19%}"));
      assert.ok(!view("risk").includes("别类") && !view("risk").includes("未兑付") && view("x").includes('aria-pressed="true">条款') && view("risk", true).startsWith('<details class="fund-actual-list evergreen-compare-notes evergreen-overview" open><summary>基金一览 · 2 只'));
      assert.equal(c.evergreenOverviewView([{ kind: "hedge", name: "别类" }], [], "常青基金", "terms"), "");
      // overview-returns:v1 — a fourth set of columns: target, own yearly rate, gap; the sold funds follow; no reading is a dash.
      const claimed = { ...fund, amount: "USD 100.00", own: { all: { value: "8.19%", note: "年化" }, year: { value: "7.94%", note: "年化" } }, claims: { target: { value: "净 12–15%", note: "宣传册 · 2026" }, record: { value: "14.8%", note: "2018-01 起 · 底层综合 · 模拟 · 月报" } } };
      const gains = c.evergreenOverviewView([claimed, { kind: "evergreen", name: "空" }, { kind: "evergreen", name: "新", claims: { si: 7.9, since: "2023-02-01（R）" } }, { kind: "evergreen", name: "多", lots: 2, own: null }], [], "常青基金", "returns", true, [{ name: "多", held: true, targetPct: 10.5, to: "2026-09-30", target: "10.5%", ref: "全球股票", own: "+12.0%", since: "2023-05 起", gap: "+1.5", ok: true, young: false }, { name: "甲 <x>", held: true, targetPct: 10.5, to: "2026-10-31", target: "10.5%", ref: "全球股票", own: "+9.1%", since: "2024-04 起", gap: "−1.4", ok: false, young: false }, { name: "新", held: true, targetPct: 10.5, to: "2026-11-30", target: "10.5%", ref: "全球股票", own: "", since: "2026-05 起", gap: "", ok: null, young: true }, { name: "走了", held: false, target: "9.0%", ref: "高收益债", own: "+11.0%", since: "2023-01 起", gap: "+2.0", ok: true, young: false }]);
      assert.ok(gains.includes('<th>目标</th><th>全部</th><th>近一年</th><th>底层历史</th>') && gains.includes('aria-pressed="true">收益</button>') && gains.includes('<tr><th scope="row">甲 &lt;x&gt;<br><small>100.00</small></th><td>10.5%<small>门槛 · 全球股票</small><small class="evergreen-claim">宣传 净 12–15%</small></td><td class="risk-bad">8.19%<small>2024-04 起</small><small>估值 10-31</small></td><td>-1.5%<small>净值至 10-31</small></td><td>14.8%<small>2018-01 起 · 底层综合</small></td></tr><tr><th scope="row">空</th><td>-</td><td>-</td><td>-</td><td>-</td></tr><tr><th scope="row">新</th><td>10.5%<small>门槛 · 全球股票</small></td><td>-<small>未满一年</small><small>估值 11-30</small></td><td>-</td><td>7.9%<small>2023-02-01 起 · 基金自报</small></td></tr><tr><th scope="row">多</th><td>10.5%<small>门槛 · 全球股票</small></td><td class="risk-ok">+12.0%<small>2023-05 起</small><small>多笔合并</small><small>估值 09-30</small></td><td>-</td><td>-</td></tr><tr><th scope="row">走了<br><small>已清仓</small></th><td>9.0%<small>门槛 · 高收益债</small></td><td class="risk-ok">+11.0%<small>2023-01 起</small></td><td>-</td><td>-</td></tr></tbody>') && gains.includes("可能含模拟期"));
      // valued-on:v1 — the day of a held fund's latest value joins the line that says when it was first bought; the page and its script copy carry the same words.
      {const copy = fs.readFileSync(path.join(root, "scripts", "fee-ratio-management.mjs"), "utf8"), words = "html.includes('ratio-holding-yield-since')&&html.endsWith('</span></span>')?html.slice(0,-14)+' · 估值 '+esc(on)+'</span></span>':html;";
        assert.ok(html.includes(words) && copy.includes(words) && html.includes("valued(returnsCore.renderHolding(x.item),x.lot)") && copy.includes("valued(returnsCore.renderHolding(returnsCore.selectHolding(performance,h.lots[0])),h.lots[0])"));}
      assert.ok(!view("risk").includes("目标") && view("terms").includes('aria-pressed="false">收益</button>') && html.includes("evergreenOverviewDesk(model.funds,sources,_evergreenCompareKind,_evergreenOverviewTab)") && html.includes("out.push({cls,ratesHtml,gapHtml,risks,returns,noteHtml,soldHtml,trendHtml,sides,figures,asOf,...(left?{left}:{})});"));
      // two-sides:v1 — the pack's hand-written list for the class on show: cleaned on the way in, laid out as it came, judged by nobody here.
      const lessons = c.evergreenLessonsClean([{ cls: "常青基金", asOf: "2026-12-08", lead: "一句 <b>", barsTitle: "年化", bars: [{ label: "我们", text: "5.0%", width: 50, own: true }, { label: "指数", text: "10.0%", width: 100 }, { label: "坏", text: "x", width: 101 }, { text: "无名" }],
        points: [{ claim: "更稳", mark: "half", general: "研究说", ours: "我们见" }, { claim: "更高", mark: "no", ours: "没有" }, { claim: "乱", mark: "maybe", general: "g" }, { claim: "", general: "g" }, { claim: "空" }], open: ["还要多久", 3, ""] }, { cls: "别的", points: [{ claim: "a", general: "b" }] }, { cls: "对冲基金", points: [] }, null]);
      assert.equal(lessons.length, 1); assert.deepEqual(lessons[0].points.map(q => q.mark), ["half", "no", "half"]); assert.deepEqual(lessons[0].bars.map(b => b.width), [50, 100, 0]); assert.deepEqual(plain(lessons[0].open), ["还要多久"]);
      const sides = c.evergreenLessonsView(lessons, "常青基金", true);
      assert.ok(sides.startsWith('<details class="fund-actual-list evergreen-lessons" open><summary>两面看 · 3 个说法：0 支持 · 2 一半 · 1 不支持</summary><p class="evergreen-lessons-lead">一句 &lt;b&gt;</p><div class="evergreen-lessons-bars"><h4>年化</h4><div data-own="true"><span>我们</span><span class="evergreen-mix-track"><i style="width:50%"></i></span><b>5.0%</b></div>'));
      assert.ok(sides.includes('<li data-mark="no"><div><strong>更高</strong><i>数据不支持</i></div><p><span>我们</span>没有</p></li>') && sides.includes('<h4>还没有答案</h4><ul class="evergreen-lessons-open"><li>还要多久</li></ul>') && sides.includes("人工整理于 2026-12-08") && sides.includes("不构成投资建议"));
      // who-buys:v1 — the kinds of investor and the studies leaned on are optional, folded, and change the closing line only when present.
      assert.ok(!sides.includes("谁在买") && !sides.includes("依据 ·") && sides.includes("未逐条重新查证"));
      const fuller = c.evergreenLessonsView(c.evergreenLessonsClean([{ cls: "常青基金", points: [{ claim: "更稳", general: "g" }], who: [{ name: "机构 <a>", share: "约一成", aim: "多赚", edge: "有团队", result: "头部做到" }, { name: "个人", result: "更难" }, { name: "空" }, { aim: "无名" }], sources: ["某研究 2015", "", 7] }]), "常青基金");
      assert.ok(fuller.includes('<details class="evergreen-lessons-who"><summary>谁在买，图什么 · 2 类投资者</summary><ul class="evergreen-lessons-list"><li><div><strong>机构 &lt;a&gt;</strong><small>约一成</small></div><p><span>目标</span>多赚</p><p><span>条件</span>有团队</p><p><span>结果</span>头部做到</p></li><li><div><strong>个人</strong></div><p><span>结果</span>更难</p></li></ul></details><ul class="evergreen-lessons-list"><li data-mark="half">'));
      assert.ok(fuller.includes('<summary>依据 · 1 项来源</summary><ul class="evergreen-lessons-open evergreen-lessons-sources"><li>某研究 2015</li></ul></details>') && !fuller.includes("未逐条重新查证"));
      assert.equal(c.evergreenLessonsView(lessons, "对冲基金", true), ""); assert.equal(c.evergreenLessonsView(undefined, "常青基金"), ""); assert.ok(!c.evergreenLessonsView(lessons, "常青基金").includes(" open>"));
      const withSides = c.evergreenCompareView([], [{ cls: "常青基金", ratesHtml: "<table id=r1></table>" }], "常青基金", { lessons });
      assert.ok(withSides.indexOf("两面看") > 0 && withSides.indexOf("两面看") < withSides.indexOf("id=r1") && !c.evergreenCompareView([], [{ cls: "常青基金", ratesHtml: "<table id=r1></table>" }], "常青基金").includes("两面看"));
      // third-side:v1 — PE/VC keeps a list of its own beside the other two; a class the page does not know is still dropped, and each class shows only its own.
      const three = c.evergreenLessonsClean([{ cls: "常青基金", points: [{ claim: "甲说", general: "g" }] }, { cls: "别的", points: [{ claim: "丁说", general: "g" }] }, { cls: "对冲基金", points: [{ claim: "乙说", general: "g" }] }, { cls: "PE/VC", lead: "丙句", points: [{ claim: "丙说", mark: "no", general: "g", ours: "o" }] }]);
      assert.deepEqual(plain(three.map(x => x.cls)), ["常青基金", "对冲基金", "PE/VC"]);
      const pevcSides = c.evergreenCompareView([], [{ cls: "常青基金", ratesHtml: "<table id=r1></table>" }, { cls: "PE/VC", ratesHtml: "<table id=r3></table>" }], "PE/VC", { lessons: three });
      assert.ok(pevcSides.includes("两面看 · 1 个说法：0 支持 · 0 一半 · 1 不支持") && pevcSides.indexOf("丙说") > 0 && pevcSides.indexOf("丙说") < pevcSides.indexOf("id=r3") && !pevcSides.includes("甲说") && !pevcSides.includes("id=r1"));
      // By strategy, the largest first, with the sold funds as a last group; the size reads the same way for every fund.
      const packed = tab => c.evergreenOverviewView([{ kind: "evergreen", name: "小", strategy: "乙类", amount: "USD 100.00" }, { kind: "evergreen", name: "大", strategy: "甲类", amount: "USD 900.00" }, { kind: "evergreen", name: "无", amount: "USD 1.00" }], [{ name: "走了", draw: -9.5, down: 7, steps: 30, held: false }], "常青基金", tab);
      assert.ok(packed("terms").includes('<tbody><tr class="evergreen-overview-group"><th colspan="5" scope="colgroup">甲类 · 1 只</th></tr><tr><th scope="row">大</th>') && packed("facts").includes('<th colspan="4" scope="colgroup">甲类 · 1 只</th>') && packed("terms").indexOf("乙类 · 1 只") < packed("terms").indexOf("未分类 · 1 只") && !packed("terms").includes("已清仓"));
      assert.ok(packed("risk").includes('<tr class="evergreen-overview-group"><th colspan="5" scope="colgroup">已清仓 · 1 只</th></tr><tr><th scope="row">走了</th><td>-9.5%</td>') && html.includes("tr.evergreen-overview-group th{text-align:left;"));
      assert.deepEqual(["Net assets US$964,527,237 (2023-12-31)", "c.€1.6 billion", "Total Fund Net Asset Value $1,469.8M", "USD 12.4bn", "美元67.1亿", "$6.9B", "HK$ 850 million", "67.1亿美元（2026-09）", "$45m", "USD 2,350亿", "about 300", "很大", ""].map(c.evergreenSizeWords), ["9.6 亿美元", "16.0 亿欧元", "14.7 亿美元", "124 亿美元", "67.1 亿美元", "69.0 亿美元", "8.5 亿港元", "67.1 亿美元", "4,500 万美元", "2,350 亿美元", "", "", ""]);
      // size-read:v1 — a bracket in the middle of the words is passed over; a currency named only in a bracket still counts.
      assert.deepEqual(["NAV (USD) $1.23B", "1.23B (USD)", "Net assets US$2,850,000千（2025-06-30）"].map(c.evergreenSizeWords), ["12.3 亿美元", "12.3 亿美元", "28.5 亿美元"]);
      // size-trend:v1 — the latest size against the one about a year before; smaller than the record before it is marked.
      assert.deepEqual({ ...c.evergreenSizeTrend([{ asOf: "2025-09-30", text: "$5.0B" }, { asOf: "2025-12-31", text: "$6.0B" }, { asOf: "2026-03-31", text: "$7.9B" }, { asOf: "2026-09-30", text: "$7.5B" }]) }, { from: "2025-09", to: "2026-09", pct: 50, down: true, words: "+50%" });
      assert.deepEqual({ ...c.evergreenSizeTrend([{ asOf: "2024-01-31", text: "$1B" }, { asOf: "2026-09-30", text: "$0.9B" }, { asOf: "bad", text: "$9B" }, { asOf: "2026-06-30", text: "€5bn" }]) }, { from: "2024-01", to: "2026-09", pct: -10, down: true, words: "−10%" });
      assert.equal(c.evergreenSizeTrend([{ asOf: "2026-09-30", text: "$7.5B" }]), null); assert.equal(c.evergreenSizeTrend(undefined), null);
      const trended = c.evergreenOverviewView([{ kind: "evergreen", name: "x", facts: { size: "75.0 亿美元", trend: { from: "2025-09", words: "−4%", down: true } } }, { kind: "evergreen", name: "y", facts: { size: "1.0 亿美元", trend: { from: "2025-06", words: "+12%", down: false } } }], [], "常青基金", "facts");
      assert.ok(trended.includes('<td>75.0 亿美元<small class="risk-bad">较 2025-09 −4% · 在缩小</small></td>') && trended.includes("<td>1.0 亿美元<small>较 2025-06 +12%</small></td>") && trended.includes("<li><b>在缩小</b>"));
      assert.deepEqual(JSON.parse(JSON.stringify(c.evergreenProfileClean({ profile: { sizes: [{ asOf: "2026-03-31", text: "$2B" }, { asOf: "x", text: "$1B" }, { asOf: "2025-12-31", text: "$1B" }, { asOf: "2026-06-30" }] } }))), { sizes: [{ asOf: "2025-12-31", text: "$1B" }, { asOf: "2026-03-31", text: "$2B" }] });
      assert.ok(c.evergreenProfileParts({ size: "$2B", sizes: [{ asOf: "2025-12-31", text: "$1B" }, { asOf: "2026-03-31", text: "$2B" }] }, null, "evergreen").summary.includes("2025-12 10.0 亿美元 → 2026-03 20.0 亿美元"));
      // size-wide:v1 — a wider, named size beside the fund's own: its latest figure and its own change, on a line of its own.
      const wideClean = JSON.parse(JSON.stringify(c.evergreenProfileClean({ profile: { sizesWide: { label: "整个产品", list: [{ asOf: "2026-06-30", text: "$20B" }, { asOf: "bad", text: "$1B" }, { asOf: "2025-06-30", text: "$10B" }] } } })));
      assert.deepEqual(wideClean, { sizesWide: { label: "整个产品", list: [{ asOf: "2025-06-30", text: "$10B" }, { asOf: "2026-06-30", text: "$20B" }] } });
      assert.deepEqual(JSON.parse(JSON.stringify(c.evergreenProfileClean({ profile: { sizesWide: { list: [{ asOf: "2026-06-30", text: "$20B" }] } } }))), {});
      assert.deepEqual(JSON.parse(JSON.stringify(c.evergreenSizeWide(wideClean.sizesWide))), { label: "整个产品", size: "200 亿美元", trend: { from: "2025-06", to: "2026-06", pct: 100, down: false, words: "+100%" } });
      // year-to-value:v1 — the last year counted back from the fund's latest value wins over the provider's figure to today.
      const yearRow = [{ name: "x", held: true, own: "9.9%", since: "24-04 起", target: "8%", ref: "全球股票", to: "2026-10-31" }];
      const yearTo = c.evergreenOverviewView([{ kind: "evergreen", name: "x", lots: 1, compare: { year1Pct: 9.9, asOf: "2026-10-31" }, own: { all: { value: "11.20%", note: "年化" }, year: { value: "9.11%", note: "年化" } } }], [], "常青基金", "returns", true, yearRow);
      assert.ok(yearTo.includes("<td>9.9%<small>净值至 10-31</small></td>") && !yearTo.includes("9.11%") && yearTo.includes("<li><b>近一年</b>"));
      assert.ok(c.evergreenOverviewView([{ kind: "evergreen", name: "x", lots: 1, compare: { asOf: "2026-10-31" }, own: { all: { value: "11.20%", note: "年化" }, year: { value: "9.11%", note: "年化" } } }], [], "常青基金", "returns", true, yearRow).includes("<td>9.11%</td>"));
      assert.ok(c.evergreenOverviewView([{ kind: "evergreen", name: "x", lots: 1, compare: { year1Pct: 9, asOf: "2026-09-30" } }], [], "常青基金", "returns", true, yearRow).includes("<td>9.0%<small>净值至 09-30</small></td>"));
      // mix-share:v1 (owner request 2026-12-29) — a share with two decimals keeps its % on the same line at phone width.
      assert.ok(html.includes(".evergreen-mix li{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) 52px;") && /\.evergreen-mix b\{[^}]*white-space:nowrap\}/.test(html));
      // invested-bars:v1 — four bars in the order of time, in ten-thousands, the widest full; the two latest carry their change
      // from the three-year mean, and what is left after the redemptions is now less the share the class's value falls by.
      const bars = c.evergreenInvestedBars("2024-03", "1,000,000", "2,000,000", "1,500,000", "3,000,000.00", "2,000,000.00");
      assert.ok(bars.startsWith('<div class="evergreen-invested"><p>在投本金 · 万美元 · 百分比为较近三年平均</p><div><span>2024-03 起平均</span><span class="evergreen-mix-track"><i style="width:50%"></i></span><b>100</b></div><div><span>近三年平均</span><span class="evergreen-mix-track"><i style="width:100%"></i></span><b>200</b></div>'));
      assert.ok(bars.includes('<div data-bar="now"><span>现在</span><span class="evergreen-mix-track"><i style="width:75%"></i></span><b>150<small>−25%</small></b></div><div data-bar="est"><span>赎回到账后（估）</span><span class="evergreen-mix-track"><i style="width:50%"></i></span><b>100<small>−50%</small></b></div></div>'));
      // No redemption line, a short record, or no record at all: fewer bars, no percentages, or nothing.
      assert.ok(!c.evergreenInvestedBars("2024-03", "1,000,000", "2,000,000", "1,500,000", "3,000,000.00", "").includes("赎回到账后"));
      assert.ok(!/近三年|<small>/.test(c.evergreenInvestedBars("2024-03", "1,000,000", "", "1,500,000", "3,000,000.00", "2,000,000.00")));
      assert.equal(c.evergreenInvestedBars("2024-03", "", "", "", "", ""), "");
      {
        const tr = (name, cls, html, cells, bs) => ({ classList: { contains: k => cls.includes(k) }, cells: cells || [{ textContent: name }], outerHTML: html, querySelectorAll: () => bs || [] });
        const rows = [tr("常青基金", [], "<tr>E</tr>", [{ textContent: "常青基金" }, { textContent: "3,000,000.00(-1.00)" }]), tr("", ["ratio-adjust-row", "ratio-arrival-row"], "<tr>E2</tr>", null, [{ textContent: "9.00%" }, { textContent: "2,000,000.00" }])];
        const attrs = { "data-trend-mean": "1,000,000", "data-trend-mean3": "2,000,000", "data-trend-now": "1,500,000", "data-trend-since": "2024-03" };
        const report = { querySelector: q => q.includes("ratio-month-switch") ? null : { tBodies: [{ rows }] }, querySelectorAll: () => [{ querySelector: q => q === "h2" ? { textContent: "常青基金分布" } : { getAttribute: k => attrs[k] } }] };
        const strip = c.evergreenClassStrip(report, "evergreen");
        assert.ok(strip.includes('<tbody><tr>E</tr><tr>E2</tr><tr class="ratio-adjust-row"><td colspan="3">' + bars + '</td></tr></tbody>') && strip.includes("到账后为估算"));
      }
      assert.equal(c.evergreenSizeWide(undefined), null); assert.equal(c.evergreenSizeWide({ label: "美国版", list: [{ asOf: "2026-06-30", text: "很大" }] }), null);
      const wided = c.evergreenOverviewView([{ kind: "evergreen", name: "x", facts: { size: "5.0 亿美元", wide: { label: "美国版", size: "18.5 亿美元", trend: { from: "2025-09", words: "−3%", down: true } } } }, { kind: "evergreen", name: "y", facts: { size: "", wide: { label: "整个产品", size: "200 亿美元", trend: null } } }], [], "常青基金", "facts");
      assert.ok(wided.includes('<td>5.0 亿美元<small class="risk-bad">美国版 18.5 亿美元 · 较 2025-09 −3% · 在缩小</small></td>') && wided.includes("<td>-<small>整个产品 200 亿美元</small></td>") && wided.includes("<li><b>整个产品／美国版</b>"));
      assert.ok(c.evergreenProfileParts(wideClean, null, "evergreen").summary.includes("整个产品规模") && c.evergreenProfileParts(wideClean, null, "evergreen").summary.includes("2025-06 100 亿美元 → 2026-06 200 亿美元"));
      // lot-year:v1 — several purchases: the last year of the earliest purchase held a full year, said to be so.
      assert.deepEqual({ ...c.evergreenLotYear([{ date: "2026-06-01", year: { value: "3.00%" } }, { date: "2025-07-01", year: { value: "11.50%" } }, { date: "2024-04-02", year: { value: "12.10%" } }], "2026-12-13") }, { value: "12.10%", note: "满一年的一笔" });
      assert.equal(c.evergreenLotYear([{ date: "2026-06-01", year: { value: "3.00%" } }, { date: "2025-01-01", year: null }], "2026-12-13"), null);
      assert.ok(c.evergreenOverviewView([{ kind: "evergreen", name: "多", lots: 3, own: { all: null, year: { value: "12.10%", note: "满一年的一笔" } } }], [], "常青基金", "returns", true, [{ name: "多", held: true, own: "9.9%", since: "24-04 起", target: "8%", ref: "全球股票", to: "2026-10-31" }]).includes("<td>12.10%<small>满一年的一笔</small></td>"));
      // A long size is cut to its figure: the words before the currency or the number go, other scripts are left alone.
      const size = text => c.evergreenOverviewView([{ kind: "evergreen", name: "x", facts: { size: text } }], [], "常青基金", "facts").match(/<\/th><td>(.*?)<\/td>/)[1];
      assert.deepEqual(["Net assets US$964,527,237 (2023-12-31)", "c.€1.6 billion", "Total Fund Net Asset Value $1,469.8M", "USD 12.4bn", "美元67.1亿", "$6.9B", ""].map(size), ["US$964,527,237", "€1.6 billion", "$1,469.8M", "USD 12.4bn", "美元67.1亿", "$6.9B", "-"]);
      assert.ok(c.evergreenOverviewView([{ kind: "evergreen", name: "旧", compare: got }], [], "常青基金", "risk").includes("<td>-3.2%</td><td>-</td><td>-</td><td>-</td></tr>"));
      // Its words: how often, how long a purchase is held or charged, and when the last purchase is past that.
      const lots = [{ date: "2025-01-15" }, { date: "2026-06-30" }, { date: "bad" }];
      assert.deepEqual({ ...c.evergreenOverview({ lotList: lots }, { frequency: "quarterly", noticeDays: 90, lockupMonths: 12, softLockMonths: 24 }, "2027-02-01") }, { frequency: "每季度", notice: "提前 90 天", lock: "锁定 12 个月", fee: "24 个月内有费", end: "2028-06-30", lots: "2 笔中 1 笔已过" });
      assert.deepEqual({ ...c.evergreenOverview({ lotList: lots }, { softLockMonths: 12 }, "2027-07-01") }, { frequency: "", notice: "", lock: "12 个月内有费", fee: "", end: "已过", lots: "" });
      assert.deepEqual({ ...c.evergreenOverview({ lotList: lots }, { lockupMonths: 0 }, "2027-07-01") }, { frequency: "", notice: "", lock: "无", fee: "", end: "随时", lots: "" });
      assert.deepEqual({ ...c.evergreenOverview({}, undefined, "2027-07-01") }, { frequency: "", notice: "", lock: "", fee: "", end: "", lots: "" });
      assert.ok(!one.includes("净值近 12 月") && !one.includes("替身") && !one.includes("影子") && !one.includes("原来分在几处"));
      const two = c.evergreenCompareView([{ kind: "evergreen", name: "落后", compare: got }], sources, "对冲基金");
      assert.ok(two.includes('aria-pressed="true">对冲基金</button>') && two.includes("<table id=r2></table>") && !two.includes("id=r1") && !two.includes("基金一览") && !two.includes("金额差额"));
      assert.ok(two.endsWith('<div class="evergreen-compare-hurdle" data-compare-class="常青基金" hidden></div><div class="evergreen-compare-hurdle" data-compare-class="对冲基金"></div></div>'));
      assert.ok(c.evergreenCompareView([], sources, "没有").endsWith('<div class="evergreen-compare-hurdle" data-compare-class="对冲基金" hidden></div><details id=n1></details></div>'));
      assert.ok(!c.evergreenCompareView([], [sources[0]]).includes("evergreen-compare-kind"));
      // price-risk:v1 — the report's own fall and falling months take the table; the pack keeps the words; the longest series of a name stands.
      const risky = [{ ...sources[0], risks: [{ name: "落后", draw: -4.25, down: 3, steps: 20, held: true }, { name: "落后", draw: -1, down: 1, steps: 6, held: true }, { name: "走了 <x>", draw: -9.5, down: 7, steps: 30, held: false }, { name: "", draw: -1, down: 0, steps: 5 }] }];
      const auto = c.evergreenOverviewDesk([{ kind: "evergreen", name: "落后", compare: got }], risky, "", "risk");
      // overview-tab:v1 — its own class switch appears only with both classes, and an empty list is nothing.
      assert.ok(!auto.includes("evergreen-compare-kind") && auto.startsWith('<div class="evergreen-compare evergreen-overview-desk"><details class="fund-actual-list evergreen-compare-notes evergreen-overview" open>'));
      const both = c.evergreenOverviewDesk([{ kind: "evergreen", name: "常" }, { kind: "hedge", name: "冲" }], [{ cls: "对冲基金", risks: [], returns: [{ name: "冲", held: true, target: "8.1%", ref: "四成股票＋六成现金", own: "+5.0%", since: "2024-01 起", gap: "−3.1", ok: false, young: false }] }], "对冲基金", "returns");
      assert.ok(both.includes('data-evergreen-compare="对冲基金" aria-pressed="true">对冲基金</button>') && both.includes('<th scope="row">冲</th><td>8.1%<small>门槛 · 四成股票＋六成现金</small></td><td class="risk-bad">+5.0%<small>2024-01 起</small></td><td>-</td><td>-</td>') && !both.includes(">常</th>"));
      assert.equal(c.evergreenOverviewDesk([], [], ""), "") ; assert.ok(c.evergreenOverviewDesk([{ kind: "hedge", name: "x" }], null, "常青基金").includes('<summary>基金一览 · 1 只</summary>'));
      assert.ok(auto.includes("<summary>基金一览 · 1 只</summary>") && !auto.includes("<td>-3.2%</td>") && !auto.includes("回撤与赎回"));
      assert.ok(auto.includes('<tr><th scope="row">落后</th><td>-4.25%</td><td>-</td><td>-</td><td>-</td></tr><tr><th scope="row">走了 &lt;x&gt;<br><small>已清仓</small></th><td>-9.5%</td><td>-</td><td>-</td><td>-</td></tr></tbody>'));
      assert.ok(c.evergreenOverviewDesk([{ kind: "evergreen", name: "落后", compare: got }], risky, "", "terms").includes("<td>申请 9% &lt;b&gt;</td></tr>"), "fund-swing:v1 — the redemption words are with the terms");
      assert.ok(c.evergreenOverviewDesk([{ kind: "evergreen", name: "落后" }], risky, "", "risk").includes("小字为同期标普") && c.evergreenOverviewDesk([{ kind: "evergreen", name: "落后" }], risky, "", "risk").includes("基金管理人估值，波动偏小"));
      assert.ok(!c.evergreenCompareView([], sources).includes("evergreen-compare-notes")); assert.equal(c.evergreenCompareView([], [{ cls: "常青基金" }]), "");
      // The reader hides the report's own table once, leaves a line where it was, and survives a page that has neither.
      const made = []; const shadow = { hidden: false, querySelector: q => q === "table.ratio-shadow-table" ? { outerHTML: "<table>T</table>" } : q === "p.ratio-shadow-sum" ? { outerHTML: "<p>S</p>" } : null, insertAdjacentHTML: (where, text) => made.push(where + text) };
      const section = { querySelector: q => q === "h2" ? { textContent: "常青基金分布" } : q === "details.ratio-shadow" ? shadow : null };
      const report = { querySelectorAll: () => [section, { querySelector: q => q === "h2" ? { textContent: "别的" } : null }] };
      assert.deepEqual(plain(c.evergreenCompareSources(report)), [{ cls: "常青基金", ratesHtml: "", gapHtml: "<p>S</p><table>T</table>", risks: [], returns: [], noteHtml: "", soldHtml: "", trendHtml: "", sides: null, figures: null, asOf: "" }]);
      assert.equal(shadow.hidden, true); assert.equal(made.length, 1); assert.ok(made[0].startsWith("afterend") && made[0].includes("已并入「基金」页的「业绩对照」"));
      c.evergreenCompareSources(report); assert.equal(made.length, 1);
      {const axis = left => ({ querySelector: q => q.startsWith(".ratio-gap-trend-axis") ? { getAttribute: k => k === "data-trend-left" ? left : k === "data-trend-day" ? "2026-01-02" : null } : section.querySelector(q) }), read = left => plain(c.evergreenCompareSources({ querySelectorAll: () => [axis(left)] }))[0];
        assert.deepEqual([read("乙 USD 9").left, read("乙 USD 9").asOf, "left" in read(null)], ["乙 USD 9", "2026-01-02", false]);}
      assert.deepEqual(plain(c.evergreenCompareSources(null)), []);
      assert.ok(!html.includes("data-hurdle-mode"));
      // The hurdle card is carried to its class's place in the report, or back to its own section where there is none.
      const moved = [], place = name => ({ name, append: b => { moved.push(name); b.parentNode = name; }, getAttribute: () => "对冲基金", querySelector: () => ({ textContent: "对冲基金分布" }) });
      const slot = place("slot"), homeSection = place("home"), box = { parentNode: null, getAttribute: () => "对冲基金" };
      const rep2 = { querySelectorAll: q => q === ".ratio-fund-distribution" ? [homeSection] : [box] };
      c.evergreenHurdlePlace(rep2, { querySelectorAll: () => [slot] }, c.evergreenHurdleBoxes(rep2)); assert.deepEqual(moved, ["slot"]);
      c.evergreenHurdlePlace(rep2, { querySelectorAll: () => [] }, [box]); assert.deepEqual(moved, ["slot", "home"]);
      c.evergreenHurdlePlace(null, null, [box]); assert.deepEqual(plain(c.evergreenHurdleBoxes(null)), []);
      assert.match(html, /if\(head\.section==='cash'\)\{desk\.innerHTML=brief\+head\.html\+hold;evergreenHurdlePlace\(report,desk,hurdles\);/);
      assert.match(html, /if\(head\.section==='compare'\)\{desk\.innerHTML=brief\+head\.html\+\(evergreenCompareView\(model\.funds,sources,_evergreenCompareKind,\{tab:_evergreenOverviewTab,open:_evergreenOverviewOpen,lessons:evergreenLessons\(\),lessonsOpen:_evergreenLessonsOpen,market:typeof marketStored==='function'\?marketStored\(\):null\}\)\|\|/);
      assert.equal(c.evergreenCompareSlots([{ cls: "a<" }, null, { cls: "" }], "x"), '<div class="evergreen-compare-hurdle" data-compare-class="a&lt;" hidden></div>'); assert.equal(c.evergreenCompareSlots(null), "");
    }
    assert.equal(c.evergreenCompareView([{ kind: "evergreen", name: "a" }]), ""); assert.equal(c.evergreenCompareView(null), "");
    assert.match(html, /fund\.compare=profiles\[fund\.key\]\?\.compare;/); assert.match(html, /_evergreenTab,'',_evergreenStateAsk,evergreenClassStrip\(report,_evergreenKind\)\)\+hold\+evergreenReadingView/);
  }
  assert.deepEqual(plain(c.evergreenProfileClean({})), {});
  // overview-claims:v1 — a target and a record are kept as a short figure and a line of source; anything else is dropped.
  assert.deepEqual(plain(c.evergreenProfileClean({ profile: { target: { value: " 净 12% ", note: "宣传册" }, record: { value: "", note: "x" } } })), { target: { value: "净 12%", note: "宣传册" } }); assert.deepEqual(plain(c.evergreenProfileClean({ profile: { target: ["9%"], record: { value: "14.8%" } } })), { record: { value: "14.8%" } });
  assert.ok(c.evergreenProfileView(c.evergreenProfileClean({ profile: { target: { value: "净 12%", note: "宣传册 <b>" } } })).includes("<dt>宣传目标</dt><dd>净 12%（宣传册 &lt;b&gt;）</dd><div><dt>历史收益</dt><dd>-</dd>") || c.evergreenProfileView(c.evergreenProfileClean({ profile: { target: { value: "净 12%", note: "宣传册 <b>" } } })).includes("<dt>宣传目标</dt><dd>净 12%（宣传册 &lt;b&gt;）</dd></div><div><dt>历史收益</dt><dd>-</dd>")); assert.deepEqual(plain(c.evergreenProfileClean(null)), {}); assert.deepEqual(plain(c.evergreenProfileClean({ profile: [1] })), {});
  const view = c.evergreenProfileView(c.evergreenProfileClean(profileFund));
  for (const text of ["<h3>基金概况</h3>", '<p class="evergreen-summary">投资全球&lt;私募&gt;股权。</p>', "<dt>管理人</dt><dd>Manager &lt;M&gt;</dd>", "<dt>成立时间</dt><dd>2024-01</dd>", "<dt>基金规模</dt><dd>US$6.9bn</dd>",
    "<dt>持仓数量</dt><dd>-</dd>", "<dt>杠杆</dt><dd>-</dd>", "<dt>2026 年初至 04-30</dt><dd>4.2%</dd>", "<dt>近一年</dt><dd>-</dd>", "<dt>成立以来年化</dt><dd>-</dd>", "<h4>策略分布</h4>", '<i style="width:62.5%"></i></span><b>62.5%</b>', "<li><span>No pct</span></li>",
    '<h4>行业分布</h4><p class="evergreen-meta">-</p>', "<h4>地区分布</h4>", "<h4>主要持仓</h4>", "资料截至 2026-04-30 · Fact Sheet &lt;b&gt;", "<h3>最新动态</h3>", "<b>2026-09-30</b><span>赎回申请超过上限，按比例兑付。</span><small>季报 &lt;p3&gt;</small>"])
    assert.ok(view.includes(text), text);
  assert.equal(view.includes("javascript:"), false); assert.equal(view.includes("<p3>"), false);
  // field-frame:v1 (owner request 2026-11-21): a fund with nothing filled shows the same frame, all dashes, and filed documents are not linked.
  const empty = c.evergreenProfileView(undefined);
  assert.equal(empty, c.evergreenProfileView({})); assert.equal((empty.match(/<dd>-<\/dd>/g) || []).length, 10); assert.equal((empty.match(/<p class="evergreen-meta">-<\/p>/g) || []).length, 5);
  assert.ok(empty.includes('<p class="evergreen-summary">-</p>')); assert.equal(view.includes("<h3>文件</h3>"), false); assert.equal(view.includes("<a "), false);
  for (const label of ["管理人", "成立时间", "基金规模", "持仓数量", "杠杆", "年初以来", "近一年", "成立以来年化", "策略分布", "行业分布", "地区分布", "主要持仓", "最新动态"]) assert.ok(empty.includes(label), label);
  // The assessment for a pending fund: dated, escaped, with its sources, and it says it is not a recommendation.
  const report = c.evergreenAssessmentView(c.evergreenProfileClean(profileFund));
  for (const text of ['<details class="evergreen-assessment" open><summary>评估报告 · 2026-11-21</summary>', "<h4>流动性</h4><p>上季赎回申请&lt;全额&gt;兑付。</p>", "<h4>依据</h4><ul><li>季报 &lt;p3&gt;</li></ul>", "不是买卖或赎回建议"]) assert.ok(report.includes(text), text);
  assert.equal(c.evergreenAssessmentView({}), ""); assert.equal(c.evergreenAssessmentView(undefined), "");
});
test("the reading list is cleaned, newest first, and says it is about the product type, not a holding", async () => {
  const { c } = await calendarBox();
  const list = plain(c.evergreenReadingClean([
    { title: "Old piece", source: "FT", date: "2026-03-01", url: "https://www.ft.com/content/x", takeaway: "t", tags: ["估值", "赎回限额", "x".repeat(20), "a", "b"] },
    { title: "Buyout barons' forever funds", source: "Reuters Breakingviews", date: "2026-09-23", url: "https://www.reuters.com/commentary/breakingviews/y/", takeaway: "<要点>" },
    { title: "No link", url: "ftp://x" }, { title: "", url: "https://example.com/a" }, null]));
  assert.deepEqual(list.map(x => x.title), ["Buyout barons' forever funds", "Old piece"]);
  assert.deepEqual(list[1].tags, ["估值", "赎回限额", "x".repeat(12), "a"]); assert.deepEqual(list[0].tags, []);
  const view = c.evergreenReadingView(list);
  assert.ok(view.includes("<h2>阅读清单</h2>")); assert.ok(view.includes("不针对你的任何一只持仓"));
  assert.ok(view.includes('<a href="https://www.reuters.com/commentary/breakingviews/y/" target="_blank" rel="noopener noreferrer">Buyout barons&#39; forever funds</a><small>Reuters Breakingviews · 2026-09-23</small><p>&lt;要点&gt;</p>'));
  assert.ok(view.includes('<span class="evergreen-tags"><i>估值</i><i>赎回限额</i>'));
  assert.equal(c.evergreenReadingView([]), ""); assert.deepEqual(plain(c.evergreenReadingClean("x")), []);
});
test("one pack may carry terms, profiles, labels and the reading list, and the page says which arrived", async () => {
  const { c, memory } = await calendarBox();
  const text = JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [profileFund, { key: "P|B", terms: { frequency: "quarterly", noticeDays: 30 } }, { key: "P|C", label: { state: "redeeming", note: "等回款" } }],
    reading: [{ title: "T", url: "https://example.com/t", date: "2026-09-23" }] });
  const read = c.evergreenPackRead(text);
  assert.equal(read.ok, true); assert.deepEqual(Object.keys(plain(read.profiles)), ["P|A"]); assert.deepEqual(Object.keys(plain(read.terms)), ["P|B"]); assert.deepEqual(Object.keys(plain(read.labels)), ["P|C"]); assert.equal(read.reading.length, 1);
  assert.equal(c.evergreenPackApply(text), "已导入 0 只基金的条款、1 只基金的资料、1 只基金的状态、阅读清单 1 篇；另有 1 只的名称与当前持仓对不上，已保存但不会显示。");
  assert.deepEqual(Object.keys(plain(c.evergreenProfiles())), ["P|A"]); assert.equal(c.evergreenReading().length, 1);
  assert.equal(JSON.parse(memory.get("feeConsole.evergreen.profile.v1"))["P|A"].links, undefined); assert.equal(c.evergreenProfiles()["P|A"].assessment.date, "2026-11-21");
  // A labels-only pack no longer claims to have imported terms, and an empty one says so.
  assert.equal(c.evergreenPackApply(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [{ key: "P|C", label: { state: "hold" } }] })), "已导入 1 只基金的状态。");
  assert.equal(c.evergreenPackApply(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [{ key: "P|C" }] })), "文本里没有可导入的内容。");
  // A later pack for one fund leaves the others and the reading list as they were.
  c.evergreenPackApply(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [{ key: "P|Z", profile: { summary: "z" } }] }));
  assert.deepEqual(Object.keys(plain(c.evergreenProfiles())).sort(), ["P|A", "P|Z"]); assert.equal(c.evergreenReading().length, 1);
  // year-named:v1 — a return goes with the date of its sheet. A sheet of a new date that leaves one out takes the old figure away,
  // so last year's return never stands under the new year; within one date a pack may still change a single field.
  const sheet = profile => c.evergreenPackApply(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [{ key: "P|Y", profile }] })), kept = () => plain(c.evergreenProfiles()["P|Y"]);
  sheet({ asOf: "2025-12-31", returnYtd: 5, return1y: 6, returnSi: 7, size: "$1B" }); sheet({ asOf: "2025-12-31", size: "$2B" }); sheet({ summary: "s" });
  assert.deepEqual(kept(), { asOf: "2025-12-31", returnYtd: 5, return1y: 6, returnSi: 7, size: "$2B", summary: "s" });
  sheet({ asOf: "2026-01-31", returnYtd: null, return1y: 8 });
  assert.deepEqual(kept(), { asOf: "2026-01-31", return1y: 8, size: "$2B", summary: "s" }); assert.ok(c.evergreenProfileView(kept()).includes("<dt>年初以来</dt><dd>-</dd>"));
  // two-sides:v1 — the pack may also carry the hand-written two-sides list; a later pack without one leaves it alone.
  assert.equal(c.evergreenPackApply(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [], lessons: [{ cls: "对冲基金", points: [{ claim: "更稳", general: "g" }] }] })), "已导入 两面要点 1 类。");
  c.evergreenPackApply(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [{ key: "P|Z", profile: { summary: "z" } }] }));
  assert.equal(c.evergreenPackRead(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [], lessons: ["常青基金", "对冲基金", "PE/VC"].map(cls => ({ cls, points: [{ claim: "更稳", general: "g" }] })) })).lessons.length, 3);
  assert.equal(c.evergreenLessons()[0].cls, "对冲基金"); assert.equal(c.evergreenPackBuild([], {}, {}, "2026-12-08", {}, [], c.evergreenLessons()).lessons.length, 1);
  // The export carries profiles and the reading list back out, still without any amount.
  const out = c.evergreenPackBuild([{ key: "P|A", name: "A", platform: "P", strategy: "S", amount: "USD 123.45", lotList: [] }], {}, {}, "2026-11-20", c.evergreenProfiles(), c.evergreenReading());
  assert.equal(out.funds[0].profile.size, "US$6.9bn"); assert.equal(out.funds[0].links, undefined); assert.equal(out.funds[0].assessment.sections.length, 1); assert.equal(out.funds[0].profile.assessment, undefined); assert.equal(out.funds[0].updates.length, 3); assert.equal(out.reading.length, 1);
  assert.equal(JSON.stringify(out).includes("123.45"), false);
  // Damaged storage reads as empty.
  memory.set("feeConsole.evergreen.profile.v1", "[1]"); memory.set("feeConsole.evergreen.reading.v1", "{broken");
  assert.deepEqual(plain(c.evergreenProfiles()), {}); assert.deepEqual(plain(c.evergreenReading()), []);
});
test("profiles and the reading list stay on the device, are shown in the sheet and page, and fetch nothing", () => {
  assert.ok(profileBlock.length > 1000);
  assert.doesNotMatch(profileBlock, /changeDraft|EDIT\.|saveLedger|writeRemote|ghRead|fetch\(|ghApi|ratioCore|deriveManager|XMLHttpRequest|innerHTML/i);
  assert.ok(html.includes("profile:x=>(x.profile?.summary||'<p class=\"evergreen-meta\">-</p>')+(x.profile?.peers||'')+(x.profile?.meta||''),"));
  assert.match(html, /fund\.profile=evergreenProfileParts\(profiles\[fund\.key\],fund\.own,fund\.kind\);/);
  assert.match(html, /evergreenDeskView\(model,_evergreenFilter,_evergreenOpen,_evergreenKind,_evergreenTab,'',_evergreenStateAsk,evergreenClassStrip\(report,_evergreenKind\)\)\+hold\+evergreenReadingView\(evergreenReading\(\)\)\+evergreenRemoteView\(evergreenStored\(EVERGREEN_REMOTE_KEY,\{\}\)\)\+\(typeof evergreenSyncView==='function'\?evergreenSyncView\(evergreenSyncStamps\(\),_evergreenSyncNote\):''\)\+evergreenPackView\(/);
  // Every link the block writes opens in a new tab without handing the page to it.
  assert.equal((profileBlock.match(/<a href=/g) || []).length, 1); assert.equal((profileBlock.match(/target="_blank" rel="noopener noreferrer"/g) || []).length, 1);
  assert.match(html, /fund\.assessmentHtml=evergreenAssessmentView\(profiles\[fund\.key\]\);/); assert.ok(html.includes("assessment:x=>x.assessmentHtml||''};"));
});

// evergreen-remote:v1 (owner request 2026-11-21): fund facts sealed on the owner's computer are opened by the device's
// own key, cleaned by the pack reader and merged; nobody else can read them and they never carry a status label.
test("a sealed evergreen pack opens only with the device key, merges field by field and never sets a label", async () => {
  const vm = await import("node:vm"), subtle = globalThis.crypto.subtle;
  // What the owner's computer does before storing the file: an ephemeral X25519 key, HKDF-SHA256 and AES-256-GCM,
  // bound to the recipient and the time. It needs only the public recipient record.
  const sealEvergreenPack = async (text, r, generatedAt) => {
    const b64 = b => Buffer.from(b).toString("base64url"), eph = await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
    const peer = await subtle.importKey("raw", Buffer.from(r.publicKey, "base64url"), { name: "X25519" }, false, []);
    const shared = await subtle.deriveBits({ name: "X25519", public: peer }, eph.privateKey, 256), salt = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
    const info = new TextEncoder().encode(["fee-console/evergreen-pack/v1", r.scopeId, r.recipientId, generatedAt].join("|"));
    const key = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info }, await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]), { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    return JSON.stringify({ schema: "fee-console.evergreen-sealed.v1", algorithm: "X25519-HKDF-SHA256-AES256GCM", scopeId: r.scopeId, recipientId: r.recipientId, generatedAt, ephemeralPublicKey: b64(await subtle.exportKey("raw", eph.publicKey)),
      salt: b64(salt), iv: b64(iv), ciphertext: b64(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: info }, key, new TextEncoder().encode(text))) });
  };
  const pair = await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]), other = await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  const recipient = { schema: "r", algorithm: "X25519-HKDF-SHA256-AES256GCM", scopeId: "a".repeat(64), recipientId: "b".repeat(64), publicKey: Buffer.from(await subtle.exportKey("raw", pair.publicKey)).toString("base64url") };
  const pack = JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [{ key: "P|A", profile: { manager: "新管理人" }, terms: { noticeDays: 30 } }] });
  const sealed = await sealEvergreenPack(pack, recipient, "2026-11-22T02:00:00.000Z");
  assert.equal(sealed.includes("新管理人"), false); assert.equal(sealed.includes("P|A"), false);
  const memory = new Map([["feeConsole.evergreen.profile.v1", JSON.stringify({ "P|A": { summary: "原有简介", manager: "旧" } })], ["feeConsole.evergreen.terms.v1", JSON.stringify({ "P|A": { frequency: "quarterly", noticeDays: 45 } })],
    ["feeConsole.evergreen.labels.v1", JSON.stringify({ "P|A": { state: "watch" } })]]);
  const box = { URL, TextEncoder, TextDecoder, Uint8Array, crypto: globalThis.crypto, store: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: k => memory.delete(k) } }; vm.createContext(box);
  const remoteBlock = html.slice(html.indexOf("/* evergreen-remote:v1:start */"), html.indexOf("/* evergreen-remote:v1:end */"));
  vm.runInContext('const todayStr=()=>"2026-11-22";' + profileBlock + "\n" + calendarBlock + "\n" + evergreenBlock + "\n" + remoteBlock + ";globalThis.r={evergreenRemoteOpen,evergreenRemoteTake,evergreenRemoteView,evergreenPackApply};", box);
  const opened = await box.r.evergreenRemoteOpen(sealed, pair.privateKey, recipient);
  assert.equal(opened.text, pack); assert.equal(opened.generatedAt, "2026-11-22T02:00:00.000Z");
  // Another key, another recipient, a changed time or a flipped byte all refuse.
  await assert.rejects(box.r.evergreenRemoteOpen(sealed, other.privateKey, recipient));
  await assert.rejects(box.r.evergreenRemoteOpen(sealed, pair.privateKey, { ...recipient, recipientId: "c".repeat(64) }));
  await assert.rejects(box.r.evergreenRemoteOpen(sealed.replace("02:00:00", "03:00:00"), pair.privateKey, recipient));
  await assert.rejects(box.r.evergreenRemoteOpen(JSON.stringify({ ...JSON.parse(sealed), extra: 1 }), pair.privateKey, recipient)); await assert.rejects(box.r.evergreenRemoteOpen("{}", pair.privateKey, recipient));
  // Taking it merges into what the fund already has, leaves the owner's label alone, and happens once.
  assert.equal(await box.r.evergreenRemoteTake({ content: sealed }, pair.privateKey, recipient), true);
  assert.deepEqual(JSON.parse(memory.get("feeConsole.evergreen.profile.v1"))["P|A"], { summary: "原有简介", manager: "新管理人" });
  assert.deepEqual(JSON.parse(memory.get("feeConsole.evergreen.terms.v1"))["P|A"], { frequency: "quarterly", noticeDays: 30 });
  assert.deepEqual(JSON.parse(memory.get("feeConsole.evergreen.labels.v1")), { "P|A": { state: "watch" } });
  assert.deepEqual(JSON.parse(memory.get("feeConsole.evergreen.remote.v1")), { generatedAt: "2026-11-22T02:00:00.000Z", reads: 8 });
  assert.equal(await box.r.evergreenRemoteTake({ content: sealed }, pair.privateKey, recipient), false, "the same pack is not taken twice");
  // pack-reads:v1 — a device whose earlier page took this pack, and dropped what it did not know, takes it once more; an older pack still waits outside.
  for (const mark of [{}, { reads: 1 }, { reads: 2 }, { reads: 4 }, { reads: 5 }, { reads: 6 }, { reads: 7 }]) { memory.set("feeConsole.evergreen.remote.v1", JSON.stringify({ generatedAt: "2026-11-22T02:00:00.000Z", ...mark })); assert.equal(await box.r.evergreenRemoteTake({ content: sealed }, pair.privateKey, recipient), true); assert.equal(await box.r.evergreenRemoteTake({ content: sealed }, pair.privateKey, recipient), false); }
  assert.equal(await box.r.evergreenRemoteTake({ content: await sealEvergreenPack(pack, recipient, "2026-11-21T02:00:00.000Z") }, pair.privateKey, recipient), false, "an older pack is ignored");
  for (const bad of [null, { truncated: true, content: sealed }, { content: 5 }, { content: "{broken" }]) assert.equal(await box.r.evergreenRemoteTake(bad, pair.privateKey, recipient), false);
  assert.ok(box.r.evergreenRemoteView({ generatedAt: "2026-11-22T02:00:00.000Z" }).includes("基金资料自动更新于 2026-11-22")); assert.equal(box.r.evergreenRemoteView({}), ""); assert.equal(box.r.evergreenRemoteView({ generatedAt: "<b>" }), "");
  // A sealed pack that carries a label anyway has it dropped.
  assert.equal(await box.r.evergreenRemoteTake({ content: await sealEvergreenPack(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [{ key: "P|A", profile: { leverage: "无" }, label: { state: "redeeming" } }] }), recipient, "2026-11-23T02:00:00.000Z") }, pair.privateKey, recipient), true);
  assert.deepEqual(JSON.parse(memory.get("feeConsole.evergreen.labels.v1")), { "P|A": { state: "watch" } });
  // A pasted pack merges the same way, and may still carry labels.
  assert.equal(box.r.evergreenPackApply(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [{ key: "P|A", profile: { size: "$1B" }, label: { state: "hold" } }] })), "已导入 1 只基金的资料、1 只基金的状态。");
  assert.deepEqual(JSON.parse(memory.get("feeConsole.evergreen.profile.v1"))["P|A"], { summary: "原有简介", size: "$1B", manager: "新管理人", leverage: "无" });
  // The block only reads: it writes nothing remote and is reached from the snapshot read without being awaited.
  assert.doesNotMatch(remoteBlock, /atob|fetch\(|ghApi|PATCH|XMLHttpRequest|innerHTML|saveLedger|EDIT\./);
  assert.ok(html.includes("try{evergreenRemoteTake(gist.files[EVERGREEN_REMOTE_FILE],manager.privateKey,manager.recipient).catch(()=>{});}catch{}"));
});

// pack-reads:v2 (2027-01-02) — a page drops what it does not know of a pack and does not read the same pack twice. A page that
// has learnt a new part therefore has to ask for the pack again, or the part stays away on every device that had read it: that
// happened once. What is kept is decided by the functions named here. When one of them changes, raise EVERGREEN_PACK_READS and
// ADD a line with the new mark; a line that is here already is never rewritten, because devices have read packs under it.
test("pack-reads:v2 — a page that keeps something else of a pack asks for the same pack once more", () => {
  const kept = ["evergreenPackRead", "evergreenTermsClean", "evergreenProfileClean", "evergreenMix", "evergreenReadingClean", "evergreenLessonsClean", "evergreenLessonsPic", "evergreenLessonsLive", "pevcClean", "marketClean"];
  const cut = name => { const i = html.indexOf("\nfunction " + name + "("), j = html.indexOf("\n}\n", i); assert.ok(i > 0 && j > i, name); return html.slice(i + 1, j + 2); };
  const code = kept.map(cut).join("\n").replace(/^\s*\/\/.*$/gm, ""), now = createHash("sha256").update(code).digest("hex").slice(0, 16), reads = Number(html.match(/const EVERGREEN_PACK_READS=(\d+);/)[1]);
  const known = { 5: "ebf8f9cbe79d5bf7", 6: "9aee5ad163ca1f53", 7: "7358ec190d35e840", 8: "2bbf2b057099abb5" };
  assert.equal(Math.max(...Object.keys(known).map(Number)), reads, "the newest mark has its line"); assert.equal(new Set(Object.values(known)).size, Object.keys(known).length);
  assert.equal(known[reads], now, "what the page keeps of a pack has changed: raise EVERGREEN_PACK_READS and add a line for the new mark");
  // Every function that cleans a part of the pack is among them.
  for (const [, name] of cut("evergreenPackRead").matchAll(/\b(\w+Clean)\(/g)) assert.ok(kept.includes(name) || name === "evergreenLabelClean", name);
});
// own-figures:v1 (owner request 2026-11-21): the page works out each fund's share of the evergreen total from the
// printed amounts, and where a fund has published no return the owner's own Sharesight figure stands in, marked.
test("each fund shows its share of the evergreen total, and the owner's own return fills an unpublished one", async () => {
  const { c } = await calendarBox(), { t: d } = await evergreenBox();
  const rows = [{ key: "P|A", amount: "USD 600.00" }, { key: "P|B", amount: "USD 300.00" }, { key: "P|C", amount: "USD 100.00" }];
  assert.deepEqual(plain(c.evergreenShares(rows)), { "P|A": "60.0%", "P|B": "30.0%", "P|C": "10.0%" });
  assert.deepEqual(plain(c.evergreenShares([{ key: "P|A", amount: "USD 1.00" }, { key: "P|B", amount: "USD 2.00" }])), { "P|A": "33.3%", "P|B": "66.7%" });
  // One unreadable amount, no rows or a zero total: no share at all rather than a wrong one.
  assert.deepEqual(plain(c.evergreenShares([...rows, { key: "P|D", amount: "未取得" }])), {}); assert.deepEqual(plain(c.evergreenShares([])), {}); assert.deepEqual(plain(c.evergreenShares([{ key: "P|A", amount: "USD 0.00" }])), {});
  const model = d.evergreenDeskModel([{ key: "P|A", name: "A", platform: "P", strategy: "S", amount: "USD 600.00", lots: 1, lotList: [] }], {}, "2026-11-21");
  model.funds[0].share = "60.0%";
  const view = d.evergreenDeskView(model, "all", new Set(["P|A"]));
  assert.ok(view.includes("<small>P · S · 占常青 60.0%</small>")); assert.ok(d.evergreenDeskView(model, "all", new Set(["P|A"]), "all", "position").includes("<span>P · S · 占常青合计 60.0%</span><span>USD 600.00</span>"));
  model.funds[0].share = ""; assert.equal(d.evergreenDeskView(model, "all", new Set()).includes("占常青"), false);
  // The frame: a published return wins; otherwise the owner's own figure, marked as theirs; otherwise a dash.
  const own = { all: { value: "8.19%", note: "年化" }, year: { value: "7.94%", note: "" } };
  const filled = c.evergreenProfileView({}, own);
  assert.ok(filled.includes("<dt>近一年</dt><dd>7.94%（你的）</dd>")); assert.ok(filled.includes("<dt>成立以来年化</dt><dd>8.19%（你的，自买入，年化）</dd>")); assert.ok(filled.includes("<dt>年初以来</dt><dd>-</dd>"));
  // year-named:v1 (owner request 2026-12-25) — the sheet's own year and last day; without a date it says so and names no year.
  assert.ok(c.evergreenProfileView({ asOf: "2025-12-31", returnYtd: -1.5 }).includes("<dt>2025 年初至 12-31</dt><dd>-1.5%</dd>")); assert.ok(c.evergreenProfileView({ returnYtd: 0 }).includes("<dt>年初以来（日期未填）</dt><dd>0%</dd>")); assert.ok(c.evergreenProfileView({ asOf: "2025-12-31" }).includes("<dt>年初以来</dt><dd>-</dd>"));
  // Nothing the page prints by itself may lean on the year it is read in; notes in the source may.
  assert.deepEqual(html.split("\n").filter(l => !/^\s*(\/\/|\/\*)/.test(l) && /今年|去年|明年|前年/.test(l)).map(l => l.trim().slice(0, 80)), []);
  const published = c.evergreenProfileView({ return1y: 18.2, returnSi: 17.1 }, own);
  assert.ok(published.includes("<dt>近一年</dt><dd>18.2%</dd>")); assert.ok(published.includes("<dt>成立以来年化</dt><dd>17.1%</dd>")); assert.equal(published.includes("你的）"), false);
  const young = c.evergreenProfileView({}, { all: { value: "4.91%", note: "未满一年" }, year: null });
  assert.ok(young.includes("<dt>成立以来年化</dt><dd>4.91%（你的，自买入，未满一年）</dd>")); assert.ok(young.includes("<dt>近一年</dt><dd>-</dd>"));
  assert.ok(c.evergreenProfileView({}, null).includes("<dt>成立以来年化</dt><dd>-</dd>"), "several lots have no single figure");
  assert.ok(filled.includes("标“你的”的来自 Sharesight，按你自己的买入计算"));
  // The desk reads the two printed figures of a single-lot fund as text and passes them on; nothing is recalculated.
  assert.ok(html.includes("own:lots?(lotYear?{all:null,year:lotYear}:null):{all:figure(0),year:figure(1)}")); assert.ok(html.includes("fund.share=shares[fund.key]||'';"));
});

// fund-desk:v1 (owner request 2026-11-21): hedge funds join the evergreen funds on one page, renamed 基金.
test("hedge funds share the page with evergreen funds: one switch, counts and shares within each class", async () => {
  const { c } = await calendarBox(), { t: d } = await evergreenBox();
  const rows = [
    { key: "P|E1", kind: "evergreen", name: "E1", platform: "P", strategy: "私募股权", amount: "USD 600.00", lots: 1, lotList: [] },
    { key: "P|E2", kind: "evergreen", name: "E2", platform: "Q", strategy: "基础设施", amount: "USD 400.00", lots: 1, lotList: [] },
    { key: "P|H1", kind: "hedge", name: "H1", platform: "P", strategy: "多策略", amount: "USD 250.00", lots: 1, lotList: [] },
    { key: "P|H2", kind: "hedge", name: "H2", platform: "P", strategy: "宏观", amount: "USD 750.00", lots: 1, lotList: [] }];
  // A share is of the fund's own class, and one class with an unreadable amount does not blank the other.
  assert.deepEqual(plain(c.evergreenShares(rows)), { "P|E1": "60.0%", "P|E2": "40.0%", "P|H1": "25.0%", "P|H2": "75.0%" });
  assert.deepEqual(plain(c.evergreenShares([...rows, { key: "P|H3", kind: "hedge", amount: "未取得" }])), { "P|E1": "60.0%", "P|E2": "40.0%" });
  const shares = c.evergreenShares(rows), model = d.evergreenDeskModel(rows, { "P|H1": { state: "watch" } }, "2026-11-21");
  // fund-order:v1 — the largest holding first; equal and unreadable amounts keep the report's order, unreadable last; pending funds are still lifted to the top.
  { const row = (key, amount) => ({ key, name: key, platform: "P", strategy: "S", amount, lots: 1, lotList: [] });
    const list = [row("a", "USD 600.00"), row("x", ""), row("b", "USD 1,200,000.50"), row("c", "USD 9,000.00"), row("d", "USD 9,000.00")];
    const sized = c.evergreenBySize(list), keys = l => l.map(x => x.key).join(",");
    assert.equal(keys(sized), "b,c,d,a,x"); assert.equal(keys(list), "a,x,b,c,d"); assert.equal(keys(c.evergreenBySize(null)), "");
    assert.equal(keys(d.evergreenDeskModel(sized, {}, "2026-11-21").funds), "b,c,d,a,x");
    assert.equal(keys(d.evergreenDeskModel(sized, {}, "2026-11-21", null, { a: { notice: "2026-11-27" } }).funds), "a,b,c,d,x");
    assert.ok(html.includes("const rows=evergreenBySize(evergreenRows(report)),today=todayStr()")); }
  for (const fund of model.funds) fund.share = shares[fund.key];
  const kinds = view => [...view.matchAll(/data-evergreen-kind="(\w+)" aria-pressed="(\w+)">([^<]+)</g)].map(m => m.slice(1));
  const chips = view => [...view.matchAll(/data-evergreen-filter="(\w+)" aria-pressed="\w+">([^<]+)</g)].map(m => m[2]);
  const all = d.evergreenDeskView(model, "all", new Set(), "all");
  assert.ok(!all.includes("<h2>基金管理</h2>")); assert.ok(all.includes("4 只基金 · 2 个平台"));
  assert.deepEqual(kinds(all), [["all", "true", "全部 4"], ["evergreen", "false", "常青 2"], ["hedge", "false", "对冲 2"]]);
  assert.deepEqual(chips(all), ["全部 4", "未标记 3", "观察 1"]);
  assert.ok(all.includes("<small>P · 常青 · 私募股权 · 占常青 60.0%</small>")); assert.ok(all.includes("<small>P · 对冲 · 宏观 · 占对冲 75.0%</small>"));
  // The hedge view counts and lists hedge funds only, and drops the class word from each row.
  const hedge = d.evergreenDeskView(model, "all", new Set(["P|H2"]), "hedge");
  assert.deepEqual(kinds(hedge).map(k => k[1]), ["false", "false", "true"]); assert.deepEqual(chips(hedge), ["全部 2", "未标记 1", "观察 1"]);
  assert.ok(hedge.includes("2 只基金 · 1 个平台")); assert.equal((hedge.match(/class="evergreen-fund"/g) || []).length, 2); assert.equal(hedge.includes("E1"), false);
  assert.ok(hedge.includes("<small>P · 宏观 · 占对冲 75.0%</small>")); assert.ok(d.evergreenDeskView(model, "all", new Set(["P|H2"]), "hedge", "position").includes("<span>P · 宏观 · 占对冲合计 75.0%</span>"));
  // With one class only there is no switch, and an unknown class word falls back to everything.
  const only = d.evergreenDeskView(d.evergreenDeskModel(rows.slice(0, 2), {}, "2026-11-21"), "all", new Set(), "hedge");
  assert.deepEqual(kinds(only), []); assert.equal((only.match(/class="evergreen-fund"/g) || []).length, 2);
  assert.deepEqual(kinds(d.evergreenDeskView(model, "all", new Set(), "<x>")).map(k => k[1]), ["true", "false", "false"]);
  // A hedge fund's frame carries four more rows; an evergreen fund's does not.
  const frame = c.evergreenProfileView(c.evergreenProfileClean({ profile: { netExposure: "净多 35%", grossExposure: "180%", volatility: "6.2%", maxDrawdown: "-8.4% <x>", junk: 1 } }), null, "hedge");
  for (const text of ["<dt>净敞口</dt><dd>净多 35%</dd>", "<dt>总敞口</dt><dd>180%</dd>", "<dt>年化波动</dt><dd>6.2%</dd>", "<dt>最大回撤</dt><dd>-8.4% &lt;x&gt;</dd>"]) assert.ok(frame.includes(text), text);
  assert.equal((c.evergreenProfileView(undefined, null, "hedge").match(/<dd>-<\/dd>/g) || []).length, 14); assert.equal(c.evergreenProfileView(undefined, null, "evergreen").includes("净敞口"), false);
  // The page reads both printed sections, switching class resets the status filter, and the pack says which class a fund is.
  assert.ok(html.includes("kind=title.startsWith('常青基金')?'evergreen':title.startsWith('对冲基金')?'hedge':'';"));
  assert.ok(html.includes("if(kindButton){_evergreenKind=kindButton.getAttribute('data-evergreen-kind');_evergreenFilter='all';again();return;}"));
  assert.equal(c.evergreenPackBuild(rows, {}, {}, "2026-11-21").funds[2].kind, "hedge");
});

test("the verified manager lands on 资产配置 once, and only the manager sees the name 资产管理", () => {
  // The markup carries no name, so no role is painted the other's name before the script starts.
  assert.match(html, /<title>投资管理费<\/title>/); assert.match(html, /<h1 id="appTitle">&nbsp;<\/h1>/);
  assert.ok(html.includes('try{const appTitle=document.getElementById("appTitle");if(appTitle)appTitle.textContent=isMgr()?"\\u00a0":"投资管理费";}catch(_){}'));
  // The name follows verification, not the mere presence of a token, and is left alone while the check runs.
  assert.ok(html.includes('{const settling=isMgr()&&!ratioAuthorized()&&(!_navigationReady||source.state==="loading"),appName=ratioAuthorized()?"资产管理":"投资管理费",appTitle=document.getElementById("appTitle");if(!settling){if(appTitle)appTitle.textContent=appName;'));
  // A print job borrows the document title; the name never overwrites it.
  assert.ok(html.includes('if(document.title==="资产管理"||document.title==="投资管理费")document.title=appName;}}'));
  // The report card is hidden until the source is verified, so a first open or a refresh never shows it as pending.
  assert.ok(html.includes('if(source.state==="verified")renderReportPublication(reportView);else{const reportBox=document.getElementById("reportPublicationBox");if(reportBox)reportBox.hidden=true;}'));
  // The landing waits for the same authorisation as the tab itself, happens once, and yields to any tab press.
  assert.ok(html.includes('let _managerLanding=true;\n'));assert.ok(html.includes('const keep=loading||away;return allowed?null:onRatio&&keep?view:keep?held:null;}\n// ratio-renew:v1'));
  // ratio-renew:v1 — shortly before the ten-minute lock the page runs the ordinary full read again, so an open manager view is re-verified instead of cleared.
  {const delay=new Function(html.match(/function ratioRenewDelay\([^\n]+/)[0]+';return ratioRenewDelay')();
    assert.equal(delay(1000,1000,600000),570000);assert.equal(delay(1000,301000,600000),270000);
    assert.equal(delay(1000,599000,600000),60000);assert.equal(delay(1000,9999999,600000),60000);   // never more often than once a minute
    assert.equal(delay(undefined,1000,600000),null);
    assert.ok(html.includes('if(document.visibilityState!=="visible"||!ratioAuthorized()||!document.getElementById("p-ratio").classList.contains("on")||EDIT.draft||EDIT.pending||_ledgerBusy||_manualRefreshing)return;'));
    assert.ok(html.includes('Promise.resolve(requestAutomaticPull()).then('));
    const kick=html.indexOf('if(!allowed){clearRatioManagement();notice.textContent='),plan=html.indexOf('  scheduleRatioRenewal();\n  if(!pane.classList.contains("on"))');assert.ok(kick>0&&plan>kick);   // only an authorised manager is renewed
  }
  assert.ok(html.includes('if(allowed&&_managerLanding){_managerLanding=false;if(document.getElementById("p-home").classList.contains("on")){const first=document.getElementById("evergreenTab");setRatioView("evergreen");document.querySelectorAll("#tabs button").forEach(b=>b.classList.toggle("on",b===first));'));
  assert.ok(html.includes('const b=e.target.closest("button[data-p]");if(!b)return;_managerLanding=false;_ratioReturn=null;_ratioAway=false;'));
  // refresh-return:v1 — a refresh that moves the manager off the pane brings them back to the same view once it verifies.
  {const note=new Function(html.match(/function ratioReturnNote\([^\n]+/)[0]+';return ratioReturnNote')();
    assert.equal(note(false,true,true,'evergreen',null),'evergreen');assert.equal(note(false,true,true,'all',null),'all');
    assert.equal(note(false,false,true,'all','evergreen'),'evergreen');   // already moved to 投资人, still reading
    assert.equal(note(false,false,false,'all','evergreen'),null);          // the read failed
    assert.equal(note(false,true,false,'all',null),null);                  // lost access without a read under way
    assert.equal(note(true,true,false,'all','evergreen'),null);
    // away-return:v1 — leaving the page withdraws access with no read under way; the note is kept until the read on return begins.
    assert.equal(note(false,true,false,'evergreen',null,true),'evergreen');assert.equal(note(false,false,false,'all','evergreen',true),'evergreen');
    assert.equal(note(false,false,false,'all',null,true),null);            // was not on the pane when leaving
    assert.equal(note(true,true,false,'all','evergreen',true),null);
    assert.ok(html.includes('{const loading=isMgr()&&_receiptSource.state==="loading";if(loading)_ratioAway=false;_ratioReturn=ratioReturnNote(allowed,pane.classList.contains("on"),loading,_ratioView,_ratioReturn,_ratioAway);}'));
    assert.ok(html.includes('else{_ratioAway=isMgr();invalidateReceiptSource();lockLedger("已离开页面，编辑锁定；草稿保留");}'));
    assert.ok(html.includes('window.addEventListener("pagehide",()=>{_ratioAway=isMgr();invalidateReceiptSource();lockLedger();});'));
    assert.ok(html.includes('if(allowed&&_ratioReturn){const view=_ratioReturn,back=view==="evergreen"?document.getElementById("evergreenTab"):tab;_ratioReturn=null;if(document.getElementById("p-investors").classList.contains("on")){setRatioView(view);'));
    const at=html.indexOf('if(allowed&&_ratioReturn){'),set=html.indexOf('_ratioReturn=ratioReturnNote(allowed,'),kick=html.indexOf('if(!allowed){clearRatioManagement();notice.textContent=');assert.ok(at>0&&at<set&&set<kick);}
  // landing-wait:v1 — until access is settled the page shows only the waiting line: every pane follows it as a sibling and is hidden while it is visible.
  assert.ok(html.includes('#navigationStatus:not([hidden])~section.pane{display:none}'));
  assert.ok(html.includes('<p id="navigationStatus" class="hint" role="status">取数中，请稍候…</p>'));
  {const at=html.indexOf('<p id="navigationStatus"'),panes=[...html.matchAll(/\n<section class="pane[^"]*" id="(p-[a-z]+)"/g)];
    assert.deepEqual(panes.map(m=>m[1]).sort(),['p-home','p-investors','p-ratio','p-set']);assert.ok(at>0&&panes.every(m=>m.index>at));
    assert.ok(html.includes('tabs.hidden=pending;tabs.classList.remove(\'hidden\');if(status)status.hidden=!pending;'));}
  assert.match(html, /<button data-p="p-home" class="on">管理人<\/button>/);
});

// evergreen-redeem:v1 (owner request 2026-11-24): the owner's filed redemption requests, and from them a forecast of
// when the cash arrives. Requests and amounts stay on the device.
const redeemBlock = html.slice(html.indexOf("/* evergreen-redeem:v1:start */"), html.indexOf("/* evergreen-redeem:v1:end */"));
const arrivalBlock = html.slice(html.indexOf("/* cash-arrival:start */"), html.indexOf("/* cash-arrival:end */"));
async function redeemBox(saved = {}, more = "") {
  const vm = await import("node:vm");
  const memory = new Map(Object.entries(saved).map(([k, v]) => [k, JSON.stringify(v)]));
  const box = { store: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); } }, todayStr: () => "2026-11-24", URL };
  vm.createContext(box);
  vm.runInContext(profileBlock + "\n" + calendarBlock + "\n" + redeemBlock + "\n" + evergreenBlock + "\n" + more + ";globalThis.r={evergreenRedeemClean,evergreenRedeems,evergreenCounted,evergreenCountWords,evergreenRedeemMore,evergreenWorkday,evergreenRedeemPlan,evergreenCashModel,evergreenCashBy,evergreenCashText,evergreenCashView,evergreenRedeemView,evergreenRedeemSave,evergreenRedeemEdit,evergreenRedeemWindow,evergreenApplyDue,evergreenApplyAhead,evergreenSettled,evergreenDeskModel,evergreenDeskView,evergreenPackBuild,evergreenLabels,evergreenTerms,evergreenRedeemAuto,evergreenPaidSales,evergreenSoldMarks,evergreenExitTags,evergreenExits,evergreenOverviewView,evergreenBriefItems,evergreenBriefView};", box);
  return { r: box.r, memory };
}
// fund-brief:v1 (owner request 2026-12-18): 今日要点 at the top of 基金管理, each line read off a model the page builds.
test("fund-brief:v1 — the fund page's 今日要点 lists this week's funds, this month's arrivals, overdue and unentered requests", async () => {
  const { r } = await redeemBox();
  const funds = [{ name: "A", pending: { notice: "2026-12-19" } }, { name: "B", apply: { by: "2026-12-17", state: "missed" } }, { name: "C" }];
  const cash = { items: [{ name: "D", date: "2026-12-05", late: "2026-12-10", cents: 100000, overdue: true }, { name: "E", date: "2026-12-22", late: "2026-12-30", cents: 250000, est: true }, { name: "F", date: "2026-12-28", late: "2027-01-05", cents: null }, { name: "G", date: "2027-01-15", late: "2027-01-20", cents: 50000 }], missing: ["H"], held: [] };
  const items = JSON.parse(JSON.stringify(r.evergreenBriefItems({ funds, cash, soon: 3, today: "2026-12-18" })));
  assert.deepEqual(items.map(i => i.lab), ["待处理", "截止", "逾期", "本月到账", "未登记"]);
  assert.equal(items[0].head, "2 只本周要处理"); assert.equal(items[0].tail, "1 只已过申请截止"); assert.equal(items[0].tone, "bad");
  assert.equal(items[2].head, "1 笔已过最晚到账日"); assert.equal(items[2].alert, true);
  assert.equal(items[3].head, "2 笔约 USD 2,500（含估算），另 1 笔金额未填"); assert.equal(items[3].tail, "下一笔 12-22 E");
  assert.equal(items[4].go, "redeeming");
  const quiet = JSON.parse(JSON.stringify(r.evergreenBriefItems({ funds: [{ name: "C" }], cash: { items: [{ name: "G", date: "2027-01-15", late: "2027-01-20", cents: 50000 }], missing: [], held: [] }, soon: 0, today: "2026-12-18" })));
  assert.deepEqual(quiet.map(i => [i.lab, i.head, i.tail || ""]), [["待处理", "本周没有要申请赎回的基金", ""], ["本月到账", "本月没有待到账的赎回", "下一笔 01-15 G"]]);
  const html = r.evergreenBriefView(items, "2026-12-18");
  assert.match(html, /<h2>今日要点 · 12-18<\/h2>/);
  assert.match(html, /data-evergreen-brief="filed"/);
  assert.equal(r.evergreenBriefView([], "2026-12-18"), "");
});
// settled-week:v1 (owner request 2026-12-26): a deadline that asks nothing more of the owner does not list the fund as 待处理.
test("settled-week:v1 — a fund asked for in full, or planned for a later day, is not put forward for this week's deadline", async () => {
  const { r } = await redeemBox(), terms = { frequency: "monthly", noticeDays: 31, settlementDays: 45 }, due = { notice: "2026-12-31", dealing: "2027-01-31" }, today = "2026-12-28";
  const settled = (state, records, day = due) => r.evergreenSettled(state, records, terms, day, today);
  // Marked 赎回中: nothing is left to file, whether or not the request is entered, in shares or whole, for this day or an earlier one.
  assert.equal(settled("redeeming", undefined), true); assert.equal(settled("redeeming", []), true);
  assert.equal(settled("redeeming", [{ id: "a", requested: "2026-12-08", dealing: "2027-03-31", shares: 7, estCents: 100 }]), true);
  assert.equal(settled("redeeming", [{ id: "a", dealing: "2026-12-31", shares: 7 }]), true);
  // Not where a request must be filed again, nor where only part of one was taken and nothing newer covers the day.
  assert.equal(settled("redeeming", [{ id: "a", requested: "2026-11-01", dealing: "2026-12-31", hold: true }]), false);
  const part = { id: "a", requested: "2026-11-01", dealing: "2026-12-31", shares: 7, acceptedPct: 13 };
  assert.equal(settled("redeeming", [part]), false); assert.equal(settled("redeeming", [part], { notice: "2026-11-30", dealing: "2026-12-31" }), true, "the day the request itself was filed for");
  assert.equal(settled("redeeming", [part, { id: "b", requested: "2026-12-28", shares: 6 }]), true, "a newer request, its day worked out from the terms");
  // All paid and the fund still held: a remainder is left to ask for, unless what is left is a tail held back for the audit.
  assert.equal(settled("redeeming", [{ id: "a", dealing: "2026-11-30", receivedOn: "2026-12-14" }]), false); assert.equal(settled("redeeming", [{ id: "a", dealing: "2026-11-30", received: true }]), false);
  assert.equal(settled("redeeming", [{ id: "a", dealing: "2026-11-30", receivedOn: "2026-12-14", tailPct: 5 }]), true);
  // A filed request for the whole holding settles it under another status too; one marked 部分赎回 or asked for in shares does not.
  const whole = { id: "a", requested: "2026-10-03", dealing: "2026-12-31" };
  for (const state of ["hold", "watch", "prepare", ""]) assert.equal(settled(state, [whole]), true, state);
  assert.equal(settled("partial", [whole]), false); assert.equal(settled("hold", [{ ...whole, shares: 7 }]), false); assert.equal(settled("hold", [{ ...whole, estCents: 100 }]), false); assert.equal(settled("hold", []), false); assert.equal(settled("", undefined), false);
  // A plan for a later day has answered this deadline; one for this day, for an earlier one or with no day has not.
  assert.equal(settled("prepare", [{ id: "a", openFrom: "2027-01-06" }]), true); assert.equal(settled("hold", [{ id: "a", dealing: "2027-06-30", estCents: 100 }]), true);
  for (const plan of [{ openFrom: "2026-12-31" }, { openFrom: "2026-12-20", applyBy: "2027-01-20" }, { dealing: "2027-01-31" }, {}]) assert.equal(settled("prepare", [{ id: "a", ...plan }]), false, JSON.stringify(plan));
  // Wiring: what has been paid is filled in first, then the settled deadlines are dropped, then the list is made.
  const at = text => { const i = html.indexOf(text); assert.ok(i > 0, text); return i; };
  assert.ok(at("const auto=evergreenRedeemAuto(list,sales.get(row.platform+'|'+row.code))") < at("for(const key of Object.keys(due))if(evergreenSettled(evergreenLabelClean(labels[key]).state,redeems[key],terms[key],due[key],today))delete due[key];"));
  assert.ok(at("due[key],today))delete due[key];") < at("const model=evergreenDeskModel(rows,labels,today,evergreenWeek(today),due),"));
});
// plan-ahead:v1 (owner request 2026-12-26): a planned request is announced on the fund page before its first day.
test("plan-ahead:v1 — 今日要点 names a planned request from two weeks before its first day until that day", async () => {
  const { r } = await redeemBox(), terms = { frequency: "monthly", noticeDays: 31, settlementDays: 45 }, plan = { id: "a", openFrom: "2027-01-06", dealing: "2027-02-28" };
  const ahead = (records, today) => plain(r.evergreenApplyAhead(records, terms, 1000000, "hedge", today, { planned: true, lots: [{ date: "2024-01-31" }] }));
  assert.deepEqual(ahead([plan], "2026-12-26"), { from: "2027-01-06", wait: 11, all: true }); assert.deepEqual(ahead([plan], "2026-12-23"), { from: "2027-01-06", wait: 14, all: true });
  assert.equal(ahead([plan], "2026-12-22"), null, "more than two weeks off"); assert.equal(ahead([plan], "2027-01-06"), null, "on the day it is 可申请 instead");
  assert.equal(r.evergreenApplyDue([plan], terms, 1000000, "hedge", "2027-01-06", { planned: true }).state, "open");
  assert.equal(ahead([{ ...plan, requested: "2026-12-26" }], "2026-12-26"), null); assert.equal(ahead([{ ...plan, hold: true }], "2026-12-26"), null); assert.equal(ahead([{ id: "a" }], "2026-12-26"), null); assert.equal(ahead(undefined, "2026-12-26"), null);
  assert.deepEqual(ahead([plan, { id: "b", openFrom: "2027-01-02", shares: 7 }], "2026-12-26"), { from: "2027-01-02", wait: 7, all: false });
  const cash = { items: [], missing: [], held: [] }, lines = (funds, today) => plain(r.evergreenBriefItems({ funds, cash, soon: 0, today })).map(i => [i.lab, i.head, i.tail || "", i.go]).slice(0, -1);
  const A = { name: "A", label: { state: "prepare" }, ahead: { from: "2027-01-06", wait: 11, all: true } }, B = { name: "B", ahead: { from: "2027-01-08", wait: 13, all: false } };
  assert.deepEqual(lines([A], "2026-12-26"), [["提醒", "01-06 全额赎回 A", "还有 11 天", "prepare"], ["待处理", "本周没有要申请赎回的基金", "", "pending"]]);
  assert.deepEqual(lines([B, A], "2026-12-26")[0], ["提醒", "01-06 全额赎回 A", "还有 11 天，另有 1 只", "prepare"]);
  assert.deepEqual(lines([B], "2026-12-26")[0], ["提醒", "01-08 申请赎回 B", "还有 13 天", "all"], "a fund under another status opens the whole list");
  // In the week of the planned day the quiet line does not say there is nothing to file; with a deadline that week, 待处理 comes first.
  assert.deepEqual(lines([{ ...A, ahead: { ...A.ahead, wait: 2 } }], "2027-01-04")[1][1], "本周没有其他要申请赎回的基金");
  assert.deepEqual(lines([A, { name: "C", pending: { notice: "2026-12-31" } }], "2026-12-26").map(i => [i[0], i[2]]), [["待处理", "最早 12-31 C"], ["提醒", "还有 11 天"]]);
  // On and after the day the fund is under 待处理 and named with its last day.
  assert.deepEqual(lines([{ name: "A", apply: { state: "open", from: "2027-01-06", by: "2027-01-28", left: 22 } }], "2027-01-06"), [["待处理", "1 只本周要处理", "A 已可申请，截止 01-28", "pending"]]);
  // Wiring: each fund carries its next planned request, and the line opens the list it names.
  assert.ok(html.includes("fund.ahead=evergreenApplyAhead(redeems[fund.key],terms[fund.key],evergreenCents(fund.amount),fund.kind,today,evergreenRedeemMore(fund));"));
  assert.ok(html.includes("_evergreenFilter=go==='redeeming'||go==='prepare'||go==='all'?go:'pending';"));
});
// redeem-paid:v1 (owner request 2026-12-16): a filed request is marked paid from the sales and cash Sharesight shows.
test("redeem-paid:v1 — a filed request is filled in as paid once a later sale of the fund reached cash", async () => {
  const { r } = await redeemBox();
  const sales = [{ trade: "2026-11-30", cents: 10030688, paid: "2026-12-14" }, { trade: "2026-09-30", cents: 500000, paid: "2026-10-20" }, { trade: "2026-12-10", cents: 7000, paid: "" }];
  // The older sale came before the request and serves nothing; the next one is this request's, with the day and the amount.
  const one = r.evergreenRedeemAuto([{ id: "a", requested: "2026-11-01", cashBy: "2026-12-14", estCents: 9967000 }], sales);
  assert.equal(one.changed, true); assert.deepEqual(plain(one.list), [{ id: "a", requested: "2026-11-01", cashBy: "2026-12-14", estCents: 9967000, receivedOn: "2026-12-14", gotCents: 10030688, auto: true }]);
  // Oldest request first; one already marked by the owner keeps its entry and uses up its sale; a sale with no cash changes nothing.
  const two = r.evergreenRedeemAuto([{ id: "b", requested: "2026-12-01" }, { id: "a", requested: "2026-11-01", receivedOn: "2026-12-15" }], sales);
  assert.equal(two.changed, false); assert.deepEqual(plain(two.list), [{ id: "b", requested: "2026-12-01" }, { id: "a", requested: "2026-11-01", receivedOn: "2026-12-15" }]);
  // A plan, a request on hold, or no sale after the request: nothing is filled in.
  for (const list of [[{ id: "p" }], [{ id: "h", requested: "2026-11-01", hold: true }], [{ id: "late", requested: "2026-12-11" }]]) assert.equal(r.evergreenRedeemAuto(list, sales).changed, false);
  // With no request day: a week before the dealing day, else 60 days before the payment day the platform gave.
  assert.equal(plain(r.evergreenRedeemAuto([{ id: "d", dealing: "2026-11-30", cashBy: "2026-12-14" }], sales).list)[0].receivedOn, "2026-12-14");
  assert.equal(plain(r.evergreenRedeemAuto([{ id: "c", cashBy: "2026-12-14" }], sales).list)[0].receivedOn, "2026-12-14");
  assert.equal(r.evergreenRedeemAuto([{ id: "d", dealing: "2026-12-09" }], sales).changed, false);
  assert.equal(r.evergreenRedeemAuto([{ id: "a", requested: "2026-11-01" }], undefined).changed, false);
  // The page's own hidden list is read by account and fund code.
  const li = (attrs) => ({ getAttribute: k => attrs[k] ?? null });
  const got = r.evergreenPaidSales({ querySelectorAll: () => [li({ "data-account": "UBS", "data-code": "X-1", "data-trade": "2026-11-30", "data-cents": "10030688", "data-paid": "2026-12-14" }), li({ "data-account": "UBS", "data-code": "X-1", "data-trade": "2026-12-10", "data-cents": "7000" })] });
  assert.deepEqual(plain(got.get("UBS|X-1")), [{ trade: "2026-11-30", cents: 10030688, paid: "2026-12-14" }, { trade: "2026-12-10", cents: 7000, paid: "" }]);
  // What was filled in is kept, says where it came from, and shows the amount that arrived.
  assert.deepEqual(plain(r.evergreenRedeemClean({ id: "a", receivedOn: "2026-12-14", gotCents: 10030688, auto: true })), { id: "a", receivedOn: "2026-12-14", gotCents: 10030688, auto: true });
  assert.deepEqual(plain(r.evergreenRedeemClean({ id: "a", gotCents: -1, auto: "yes" })), { id: "a" });
  const view = r.evergreenRedeemView({ key: "UBS|Fund", name: "Fund", kind: "evergreen", amount: "USD 500,000.00", label: { state: "partial" }, lotList: [] }, [one.list[0]], {}, "2026-12-16", {});
  assert.match(view, /按 Sharesight 自动回填/); assert.match(view, /100,307|100,306/);
  // The forecast leaves it out.
  assert.equal(r.evergreenCashModel([{ key: "UBS|Fund", name: "Fund", kind: "evergreen", amount: "USD 500,000.00", label: { state: "partial" } }], { "UBS|Fund": one.list }, {}, "2026-12-16").items.length, 0);
});
// sold-waiting:v1 (owner request 2026-12-30): a sale Sharesight shows before its money arrived. Synthetic figures only.
test("sold-waiting:v1 — a request whose sale is recorded and whose cash is not is marked for reading and never saved", async () => {
  const { r } = await redeemBox(), sales = [{ trade: "2026-11-30", cents: 9800000, paid: "" }, { trade: "2026-12-31", cents: 40000, paid: "" }];
  const auto = plain(r.evergreenRedeemAuto([{ id: "a", requested: "2026-11-01", estCents: 10000000 }, { id: "b", requested: "2026-12-01", estCents: 5000000 }, { id: "c", requested: "2027-01-05" }], sales));
  assert.deepEqual([auto.changed, auto.sold], [false, { a: 9800000, b: 40000 }]); assert.ok(auto.list.every(x => !x.receivedOn && !Object.hasOwn(x, "sold")), "the requests themselves are as they were");
  assert.deepEqual(plain(r.evergreenRedeemAuto([{ id: "a", requested: "2026-11-01", receivedOn: "2026-12-14" }], sales).sold), {}, "one already received waits for nothing");
  // On the page: read off its own hidden list by account and code, set on a copy.
  const li = (code, trade, cents) => ({ getAttribute: k => ({ "data-account": "P", "data-code": code, "data-trade": trade, "data-cents": String(cents) })[k] ?? null }), report = { querySelectorAll: () => [li("X-1", "2026-11-30", 9800000), li("X-1", "2026-12-31", 40000)] };
  const kept = { "P|A": [{ id: "a", requested: "2026-11-01", estCents: 10000000, tailPct: 10 }, { id: "b", requested: "2026-12-01", estCents: 5000000 }], "P|B": [{ id: "z", requested: "2026-11-01" }] }, was = JSON.stringify(kept), rows = [{ key: "P|A", platform: "P", code: "X-1" }, { key: "P|B", platform: "P" }];
  const marked = plain(r.evergreenSoldMarks(report, rows, kept)); assert.equal(JSON.stringify(kept), was, "what was handed in is not changed");
  assert.deepEqual([marked["P|A"].map(x => x.sold), marked["P|B"]], [[9800000, 40000], kept["P|B"]]); assert.deepEqual(plain(r.evergreenSoldMarks({ querySelectorAll: () => [] }, rows, kept)), kept);
  assert.deepEqual(plain(r.evergreenRedeemClean(marked["P|A"][0])), { id: "a", requested: "2026-11-01", estCents: 10000000, tailPct: 10 }, "saving a request drops the mark");
  // In the forecast the first payment is sold and waiting, the holdback is not; a sale far smaller than the request is not that request's.
  const fund = { key: "P|A", name: "A", kind: "hedge", amount: "USD 300,000.00", label: { state: "partial" }, lotList: [] }, model = plain(r.evergreenCashModel([fund], marked, { "P|A": { frequency: "monthly", noticeDays: 30, settlementDays: 30 } }, "2027-01-04"));
  assert.deepEqual([...model.items, ...model.undated].filter(x => x.sold).map(x => [x.cents, x.est]), [[9000000, true]]); assert.equal([...model.items, ...model.undated].length, 3);
  for (const [est, sold] of [[10000000, true], [19600000, true], [19600001, false], [4900000, true], [4899999, false]]) { const one = plain(r.evergreenCashModel([fund], { "P|A": [{ id: "a", requested: "2026-11-01", estCents: est, sold: 9800000 }] }, {}, "2027-01-04")); assert.equal(Boolean([...one.items, ...one.undated][0].sold), sold, String(est)); }
  assert.ok(r.evergreenCashView(model, "2027-01-04", "", { open: true }).includes(" · 已卖出，等到账")); assert.ok(html.includes("const redeems=evergreenSoldMarks(report,rows,evergreenRedeems()),labels=evergreenLabels();"));
});
// exit-tags:v1 (owner request 2026-12-30): how much of a fund is on its way out, beside its name. Synthetic figures only.
test("exit-tags:v1 — a fund on its way out carries one or two small labels, the asked-for part filled and the planned part dashed", async () => {
  const { r } = await redeemBox({}, "const esc=v=>String(v??''),usd=v=>String(v);" + arrivalBlock), words = (...a) => plain(r.evergreenExitTags(...a)).map(t => (t.includes('data-state="prepare"') ? "~" : "") + t.replace(/<[^>]+>/g, ""));
  assert.deepEqual(plain(r.evergreenExitTags({ filed: 6000 }, 10000, "partial", true)), ['<span class="exit-tag" data-state="redeeming">赎回中 60%</span>']);
  assert.deepEqual(words({ planned: 4800 }, 10000, "prepare", true), ["~计划 48%"]);
  assert.deepEqual(words({ filed: 1300, planned: 8700 }, 10000, "prepare", true), ["赎回中 13%", "~计划 其余"], "together all of it: the second is the rest");
  assert.deepEqual(words({ filed: 1000, planned: 2000 }, 10000, "prepare", true), ["赎回中 10%", "~计划 20%"]);
  assert.deepEqual([words({ filed: 9950 }, 10000, "redeeming", true), words({ planned: 10000 }, 10000, "prepare", true)], [["赎回中 全部"], ["~计划 全部"]]);
  // Never 0% or 100% beside a part: at least 1, at most 99.
  assert.deepEqual([words({ filed: 1 }, 100000, "partial", true), words({ filed: 9895 }, 10000, "partial", true)], [["赎回中 1%"], ["赎回中 99%"]]);
  // An amount not known gives the word alone, and nothing is then called the rest or all.
  assert.deepEqual([words({ filed: null }, 10000, "redeeming", true), words({ filed: null, planned: 9900 }, 10000, "prepare", true), words({ filed: 5000 }, null, "partial", true)], [["赎回中"], ["赎回中", "~计划 99%"], ["赎回中"]]);
  // No request entered: the owner's own status says it; requests all paid or on hold: no label.
  assert.deepEqual(["redeeming", "partial", "prepare", "hold", "watch", ""].map(s => words(undefined, 10000, s, false).join()), ["赎回中", "赎回中", "~计划", "", "", ""]); assert.deepEqual(words(undefined, 10000, "partial", true), []);
  // From the requests to the labels: the same payments the forecast lists, a fund with nothing to say left out.
  const fund = (name, state, amount) => ({ key: "P|" + name, name, kind: "evergreen", strategy: "基建", amount, label: { state }, lotList: [] });
  const funds = [fund("A", "prepare", "USD 1,000.00"), fund("B", "partial", "USD 500.00"), fund("C", "hold", "USD 700.00"), fund("D", "redeeming", "USD 900.00"), fund("E", "partial", "USD 800.00")];
  const redeems = { "P|A": [{ id: "1", requested: "2026-11-01", estCents: 13000 }, { id: "2", estCents: 87000 }], "P|B": [{ id: "3", requested: "2026-11-01", estCents: 30000 }], "P|E": [{ id: "4", requested: "2026-10-01", estCents: 30000, receivedOn: "2026-11-20" }] };
  const exits = () => r.evergreenExits(funds, redeems, r.evergreenCashModel(funds, redeems, {}, "2026-11-24")), tags = plain(exits());
  assert.deepEqual(Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, v.map(t => t.replace(/<[^>]+>/g, ""))])), { "P|A": ["赎回中 13%", "计划 其余"], "P|B": ["赎回中 60%"], "P|D": ["赎回中"] });
  redeems["P|A"].pop(); assert.deepEqual(plain(exits())["P|A"].map(t => t.replace(/<[^>]+>/g, "")), ["赎回中 13%"], "a request taken away takes its label with it");
  assert.deepEqual(plain((await redeemBox()).r.evergreenExits(funds, redeems, { items: [] })), {}, "without the arrival block there are none");
  // In 基金一览 · 收益 they stand under the fund's name and value, and the notes say what they mean only where one is shown.
  const table = list => r.evergreenOverviewView(list, [], "常青基金", "returns", true, []), bare = table(funds), shown = table(funds.map(f => ({ ...f, exit: tags[f.key] || [] })));
  assert.ok(shown.includes('<th scope="row">A<br><small>1,000.00</small><br><span class="exit-tag" data-state="redeeming">赎回中 13%</span><br><span class="exit-tag" data-state="prepare">计划 其余</span></th>') && shown.includes('<th scope="row">C<br><small>700.00</small></th>'));
  assert.ok(shown.includes("<li><b>金额</b><span>基金名下面是当前市值，美元。</span></li><li><b>赎回中</b><span>已申请、钱还没到。数字是占目前市值的比例，例如「60%」是退六成，其余继续持有。</span></li><li><b>计划</b><span>还没申请（虚线框）。</span></li><li><b>全部</b>"));
  assert.ok(!bare.includes("exit-tag") && !bare.includes("<b>赎回中</b>") && !bare.includes("<b>计划</b>") && shown.replace(/<br><span class="exit-tag"[^>]*>[^<]*<\/span>/g, "").replace(/<li><b>(赎回中|计划)<\/b><span>[^<]*<\/span><\/li>/g, "") === bare, "nothing else in the table changes");
  const planOnly = table([{ ...funds[0], exit: ['<span class="exit-tag" data-state="prepare">计划 全部</span>'] }]); assert.ok(planOnly.includes("<b>计划</b>") && !planOnly.includes("<b>赎回中</b>"));
  for (const tab of ["terms", "profile", "strategy", "risk"]) assert.ok(!r.evergreenOverviewView(funds.map(f => ({ ...f, exit: tags[f.key] || [] })), [], "常青基金", tab, true, []).includes("exit-tag"), tab);
  // The dashed one is a plan and the filled one a request, in both places from one rule.
  assert.match(html, /\.exit-tag\[data-state="prepare"\]\{background:transparent;border:1px dashed/); assert.match(html, /tags=evergreenExits\(desk,redeems,model\);/);
});
test("a redemption request keeps only well-formed values and stays outside the terms pack", async () => {
  const { r, memory } = await redeemBox();
  assert.ok(redeemBlock.length > 3000); assert.ok(html.indexOf("/* evergreen-calendar:v1:end */") < html.indexOf("/* evergreen-redeem:v1:start */") && html.indexOf("/* evergreen-redeem:v1:end */") < html.indexOf("/* evergreen-desk:v1:start */"));
  assert.doesNotMatch(redeemBlock, /changeDraft|EDIT\.|saveLedger|writeRemote|ghRead|fetch\(|ghApi|ratioCore|deriveManager|XMLHttpRequest|innerHTML|gist/i);
  assert.deepEqual(plain(r.evergreenRedeemClean({ id: "a1", requested: "2026-11-10", dealing: "2026-02-30", cashBy: "soon", tailBy: "2027-04-30", receivedOn: "", cents: 12345, acceptedPct: 100, tailPct: 60, extra: 1 })), { id: "a1", requested: "2026-11-10", tailBy: "2027-04-30", cents: 12345 });
  assert.deepEqual(plain(r.evergreenRedeemClean({ id: "A 1", cents: -5, acceptedPct: 62.5, tailPct: 10 })), { acceptedPct: 62.5, tailPct: 10 });
  assert.deepEqual(plain(r.evergreenRedeemClean([1])), {}); assert.deepEqual(plain(r.evergreenRedeemClean(null)), {});
  assert.equal(r.evergreenRedeemSave("P|A", [{ id: "a1", requested: "2026-11-10", cents: 500000 }, { id: "bad" }]), true);
  assert.deepEqual(plain(r.evergreenRedeems()), { "P|A": [{ id: "a1", requested: "2026-11-10", cents: 500000 }, { id: "bad" }] }, "a request whose date nobody has confirmed is still a request");
  assert.deepEqual(plain(r.evergreenRedeemClean({ id: "s1", shares: 77, estCents: 10000000, note: "  订单待处理  ", received: true, hold: "yes" })), { id: "s1", shares: 77, estCents: 10000000, note: "订单待处理", received: true });
  assert.deepEqual(plain(r.evergreenRedeemClean({ id: "s2", shares: -1, estCents: 1.5, note: 7, received: 1, hold: true })), { id: "s2", hold: true });
  assert.equal(r.evergreenRedeemSave("P|A", []), true); assert.deepEqual(plain(r.evergreenRedeems()), {}); assert.equal(memory.get("feeConsole.evergreen.redeem.v1"), "{}");
  memory.set("feeConsole.evergreen.redeem.v1", "{not json"); assert.deepEqual(plain(r.evergreenRedeems()), {});
  memory.set("feeConsole.evergreen.redeem.v1", "[1]"); assert.deepEqual(plain(r.evergreenRedeems()), {});
  // The form's edits: an empty or malformed entry clears the field; an amount is kept in whole cents.
  const rec = { id: "a1", requested: "2026-11-10", cents: 500000 };
  assert.deepEqual(plain(r.evergreenRedeemEdit(rec, "cents", "1234.567")), { id: "a1", requested: "2026-11-10", cents: 123457 });
  assert.deepEqual(plain(r.evergreenRedeemEdit(rec, "cents", "")), { id: "a1", requested: "2026-11-10" }); assert.deepEqual(plain(r.evergreenRedeemEdit(rec, "cents", "abc")), { id: "a1", requested: "2026-11-10" });
  assert.deepEqual(plain(r.evergreenRedeemEdit(rec, "acceptedPct", "60")), { id: "a1", requested: "2026-11-10", cents: 500000, acceptedPct: 60 });
  assert.deepEqual(plain(r.evergreenRedeemEdit(rec, "cashBy", "2027-02-03")), { id: "a1", requested: "2026-11-10", cashBy: "2027-02-03", cents: 500000 });
  assert.equal(r.evergreenRedeemEdit(rec, "requested", "").requested, undefined);
  // simple-form:v1 — the one amount box: the amount applied for, unless the request is in shares or already an estimate.
  assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1" }, "amount", "1234.567")), { id: "a1", cents: 123457 }); assert.deepEqual(plain(r.evergreenRedeemEdit(rec, "amount", "")), { id: "a1", requested: "2026-11-10" });
  assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1", shares: 7 }, "amount", "900")), { id: "a1", shares: 7, estCents: 90000 }); assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1", estCents: 5 }, "amount", "900")), { id: "a1", estCents: 90000 });
  assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1", shares: 7, cents: 100 }, "amount", "900")), { id: "a1", shares: 7, cents: 90000 }); assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1", shares: 7, estCents: 5 }, "amount", "abc")), { id: "a1", shares: 7 });
  assert.deepEqual(plain(r.evergreenRedeemEdit(rec, "est", "1")), { id: "a1", requested: "2026-11-10", estCents: 500000 }); assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1", estCents: 500000 }, "est", "")), { id: "a1", cents: 500000 });
  assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1" }, "est", "1")), { id: "a1" }); assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1", dealing: "2026-11-25", hold: true }, "dealing", "")), { id: "a1", hold: true });
  assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1" }, "shares", "60.468")), { id: "a1", shares: 60.468 }); assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1" }, "estCents", "11185.77")), { id: "a1", estCents: 1118577 });
  assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1" }, "note", " 订单 1 ")), { id: "a1", note: "订单 1" }); assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1" }, "hold", "1")), { id: "a1", hold: true }); assert.deepEqual(plain(r.evergreenRedeemEdit({ id: "a1", hold: true, received: true }, "hold", "")), { id: "a1", received: true });
  assert.match(html, /input\.type==='checkbox'\?\(input\.checked\?'1':''\):input\.value\);/);
  // The pack the owner hands to others never carries a request or an amount.
  memory.set("feeConsole.evergreen.redeem.v1", JSON.stringify({ "P|A": [rec] }));
  const pack = JSON.stringify(r.evergreenPackBuild([{ key: "P|A", name: "A", platform: "P", strategy: "S", amount: "USD 9.00", lotList: [] }], {}, {}, "2026-11-24", {}, []));
  assert.equal(/cents|500000|redeem|requested/.test(pack), false);
});
test("a fund marked 准备赎回 carries a plan: timed at the earliest fee-free dealing day, counted, and always shown as a plan", async () => {
  // redeem-plan:v1 — synthetic figures only.
  const { r } = await redeemBox(), today = "2026-11-24", q = { frequency: "quarterly", noticeDays: 28, softLockMonths: 24, earlyFeePct: 5 };
  const lots = [{ amount: "USD 6,000.00", date: "2025-02-10" }, { amount: "USD 4,000.00", date: "2026-01-15" }];
  const plan = (rec, terms, more) => plain(r.evergreenRedeemPlan({ id: "a", ...rec }, terms, 1000000, "evergreen", today, more));
  // Oldest purchase is fee-free from 10 Feb 2027: the first quarter end after that. No settlement term, so the usual 45 days.
  const p = plan({ estCents: 500000 }, q, { planned: true, lots });
  assert.equal(p.dealing, "2027-03-31"); assert.equal(p.noticeBy, "2027-03-03"); assert.equal(p.stage, "plan"); assert.equal(p.planned, true); assert.equal(p.dealingBasis, "terms");
  assert.deepEqual(p.tranches.map(t => [t.label, t.cents, t.date, t.basis, t.planned, t.est]), [["首笔", 500000, "2027-05-17", "typical", true, true]]);
  // No purchase dates: the next dealing day reachable with notice from today.
  assert.equal(plan({}, q, { planned: true }).dealing, "2026-12-31");
  // An entered dealing day wins and it is still a plan; no cycle in the terms leaves the date open rather than guessed.
  const set = plan({ dealing: "2027-06-30", cents: 250000 }, q, { planned: true, lots }); assert.equal(set.dealing, "2027-06-30"); assert.equal(set.stage, "plan"); assert.equal(set.tranches[0].planned, true); assert.equal(set.noticeBy, "2027-06-02");
  const open = plan({ cents: 250000 }, {}, { planned: true, lots }); assert.equal(open.dealing, ""); assert.equal(open.stage, "plan"); assert.equal(open.tranches[0].date, "");
  // Once a filing date is recorded, or without the 准备赎回 mark, nothing is treated as a plan.
  const filed = plan({ requested: "2026-11-10" }, q, { planned: true, lots }); assert.equal(filed.planned, undefined); assert.equal(filed.stage, "waiting"); assert.equal(filed.tranches[0].planned, undefined);
  const plainOne = plan({ estCents: 500000 }, q, undefined); assert.equal(plainOne.dealing, ""); assert.equal(plainOne.stage, "filed"); assert.equal(plan({ hold: true }, q, { planned: true, lots }).stage, "hold");
  // The forecast counts it and says so.
  const fund = state => ({ key: "P|A", name: "A", kind: "evergreen", amount: "USD 10,000.00", label: { state }, lotList: lots });
  const m = r.evergreenCashModel([fund("prepare")], { "P|A": [{ id: "a", estCents: 500000 }] }, { "P|A": q }, today);
  assert.equal(m.planned, 1); assert.equal(m.total, 500000); assert.equal(m.items[0].date, "2027-05-17"); assert.equal(m.items[0].planned, true); assert.equal(m.undated.length, 0);
  assert.equal(r.evergreenCashModel([fund("partial")], { "P|A": [{ id: "a", estCents: 500000 }] }, { "P|A": q }, today).planned, 0);
  const card = r.evergreenCashView(m, today, "", { open: true }); assert.ok(card.includes("计划，尚未申请")); assert.ok(card.includes("1 笔为计划（尚未申请，已计入合计）"));
  assert.ok(r.evergreenCashText(m, today).includes("A 首笔（计划，尚未申请）"));
  // The form: offered for 准备赎回, adds a plan without a filing date, and labels the steps accordingly.
  const empty = r.evergreenRedeemView(fund("prepare"), [], q, today); assert.ok(empty.includes('data-evergreen-redeem-add="plan">登记一笔计划赎回</button>')); assert.ok(empty.includes("尚未申请的计划"));
  const view = r.evergreenRedeemView(fund("prepare"), [{ id: "a", estCents: 500000 }], q, today);
  assert.ok(view.includes("计划 · 约 27-05-17 到账")); assert.ok(view.includes(">计划中</span>")); assert.ok(view.includes("<small>最迟申请</small><b>27-03-03</b>")); assert.equal(view.includes("<small>申请</small>"), false); assert.ok(view.includes(" · 计划</small>"));
  assert.ok(html.includes("list.push(add.getAttribute('data-evergreen-redeem-add')==='plan'?{id}:{id,requested:todayStr()});"));
});
test("a request's dealing day and payments follow what the platform said, else the terms, else a usual figure, and say which", async () => {
  const { r } = await redeemBox(), q = { frequency: "quarterly", noticeDays: 45, settlementDays: 30 }, plan = (rec, terms, cents, kind, today = "2026-11-24") => plain(r.evergreenRedeemPlan({ id: "a", ...rec }, terms, cents, kind, today));
  assert.equal(r.evergreenWorkday("2027-01-30"), "2027-02-01"); assert.equal(r.evergreenWorkday("2027-01-31"), "2027-02-01"); assert.equal(r.evergreenWorkday("2027-01-29"), "2027-01-29"); assert.equal(r.evergreenWorkday("x"), "");
  // Filed 10 November with 45 days' notice: the 31 December dealing day; 30 days later is a Saturday, so the Monday.
  assert.deepEqual(plan({ requested: "2026-11-10" }, q, 1000000), { dealing: "2026-12-31", dealingBasis: "terms", noticeBy: "2026-11-16", total: 1000000, est: false, stage: "waiting",
    tranches: [{ label: "首笔", cents: 1000000, date: "2027-02-01", early: "2027-02-01", late: "2027-02-16", basis: "terms" }] });
  // Filed after that deadline: the next quarter.
  const next = plan({ requested: "2026-11-20" }, q, 1000000); assert.deepEqual([next.dealing, next.noticeBy, next.tranches[0].date], ["2027-03-31", "2027-02-14", "2027-04-30"]);
  // Scaled back to 60% with a tenth of that held back: three payments that add up to the request, the unconfirmed part one period on.
  const cut = plan({ requested: "2026-11-10", cents: 500000, acceptedPct: 60, tailPct: 10 }, q, 1000000, "evergreen", "2027-01-05");
  assert.equal(cut.stage, "priced"); assert.equal(cut.total, 500000);
  assert.deepEqual(cut.tranches.map(t => [t.label, t.cents, t.date, t.late, t.basis]), [["首笔", 270000, "2027-02-01", "2027-02-16", "terms"], ["尾款", 30000, "2027-04-30", "2027-06-29", "audit"], ["顺延部分", 200000, "2027-04-30", "2027-06-14", "rollover"]]);
  assert.equal(cut.tranches.reduce((a, t) => a + t.cents, 0), 500000);
  assert.deepEqual(plan({ requested: "2026-11-10", tailPct: 10, tailBy: "2027-03-06" }, q, 1000).tranches[1], { label: "尾款", cents: 100, date: "2027-03-08", early: "2027-03-08", late: "2027-03-13", basis: "platform" });
  // No settlement term: a usual number of days (45 evergreen, 30 hedge) with a wide range, marked as an estimate; an unreadable holding has no amount.
  assert.deepEqual(plan({ requested: "2026-11-10" }, { frequency: "quarterly", noticeDays: 45 }, null).tranches, [{ label: "首笔", cents: null, date: "2027-02-15", early: "2027-01-25", late: "2027-04-01", basis: "typical" }]);
  assert.deepEqual(plan({ requested: "2026-11-10" }, { frequency: "monthly", noticeDays: 30 }, 1000, "hedge").tranches, [{ label: "首笔", cents: 1000, date: "2027-02-01", early: "2027-01-15", late: "2027-03-18", basis: "typical" }]);
  // No terms at all and nothing from the platform: no date is invented.
  assert.deepEqual(plan({ requested: "2026-11-10" }, undefined, 1000), { dealing: "", dealingBasis: "", noticeBy: "", total: 1000, est: false, stage: "filed", tranches: [{ label: "首笔", cents: 1000, date: "", early: "", late: "", basis: "unknown" }] });
  assert.deepEqual(plan({ requested: "2026-11-10", acceptedPct: 50 }, undefined, 1000).tranches.map(t => [t.label, t.cents, t.basis]), [["首笔", 500, "unknown"], ["顺延部分", 500, "unknown"]]);
  // What the platform said wins over the terms; a received payment is marked; one past its latest date asks for a check.
  const told = plan({ requested: "2026-11-10", dealing: "2026-12-31", cashBy: "2027-02-03", receivedOn: "2027-02-04" }, q, 1000, "evergreen", "2027-03-01");
  assert.deepEqual([told.dealingBasis, told.noticeBy, told.stage], ["entered", "", "received"]); assert.deepEqual(told.tranches, [{ label: "首笔", cents: 1000, date: "2027-02-03", early: "2027-02-03", late: "2027-02-08", basis: "platform", received: "2027-02-04" }]);
  assert.equal(plan({ requested: "2026-11-10" }, q, 1000, "evergreen", "2027-02-17").stage, "late"); assert.equal(plan({ requested: "2026-11-10" }, q, 1000, "evergreen", "2027-02-16").stage, "priced");
  // redeem-facts:v1 — a request in shares takes its reference estimate, marked as one, and never the holding's value; with no estimate it has no amount.
  assert.deepEqual(plan({ shares: 77, estCents: 10000000, dealing: "2026-11-30", cashBy: "2026-12-14" }, q, 99999999), { dealing: "2026-11-30", dealingBasis: "entered", noticeBy: "", total: 10000000, est: true, stage: "waiting",
    tranches: [{ label: "首笔", cents: 10000000, date: "2026-12-14", early: "2026-12-14", late: "2026-12-19", basis: "platform", est: true }] }, "no request date is needed when the platform gave the dates");
  assert.equal(plan({ shares: 52.711 }, q, 99999999).total, null); assert.equal(plan({ requested: "2026-11-10", cents: 500, estCents: 900 }, q, 99999999).total, 500); assert.equal(plan({ requested: "2026-11-10", cents: 500, estCents: 900 }, q, 1).est, false);
  // No request date and no dealing day: nothing is derived.
  assert.deepEqual(plan({ cents: 25000000 }, q, 1).tranches, [{ label: "首笔", cents: 25000000, date: "", early: "", late: "", basis: "unknown" }]); assert.equal(plan({ cents: 25000000 }, q, 1).stage, "filed");
  // Reported as received with no booking date: marked received, and no date is made up for it.
  const got = plan({ shares: 7.757, estCents: 1118577, received: true }, undefined, 1); assert.equal(got.stage, "received"); assert.deepEqual(got.tranches, [{ label: "首笔", cents: 1118577, date: "", early: "", late: "", basis: "unknown", est: true, received: "日期待核" }]);
  // On hold: kept, with no payment at all.
  assert.deepEqual(plan({ shares: 52.711, hold: true, requested: "2026-11-10" }, q, 1), { dealing: "2026-12-31", dealingBasis: "terms", noticeBy: "", total: null, est: false, stage: "hold", tranches: [] });
  assert.doesNotMatch(redeemBlock, /建议赎回|应当赎回|应该赎回/);
});
test("the arrival forecast lists what is still to come by date, totals by month, and answers how much by a given day", async () => {
  const { r } = await redeemBox(), q = { frequency: "quarterly", noticeDays: 45, settlementDays: 30 }, today = "2026-11-24";
  const fund = (key, state, amount, extra = {}) => ({ key, name: key.split("|")[1], platform: "P", kind: "evergreen", amount, label: { state }, lotList: [], ...extra });
  const funds = [fund("P|A <x>", "redeeming", "USD 10,000.00"), fund("P|B", "partial", "USD 5,000.00"), fund("P|C", "redeeming", "USD 1.00"), fund("P|D", "prepare", "USD 800.00", { lotList: [{ amount: "USD 300.00", date: "2020-01-15" }, { amount: "USD 500.00", date: "2026-10-01" }] }),
    fund("P|E", "redeeming", "未取得"), fund("P|F", "hold", "USD 7.00"), fund("P|G", "redeeming", "USD 9.00")];
  const redeems = { "P|A <x>": [{ id: "a", requested: "2026-11-10" }], "P|B": [{ id: "b", requested: "2026-11-20", cents: 200000 }, { id: "c", requested: "2026-08-01", cents: 100000, cashBy: "2026-11-02", receivedOn: "2026-11-03" }],
    "P|E": [{ id: "e", requested: "2026-11-10" }], "P|G": [{ id: "g", requested: "2026-06-01", cashBy: "2026-11-02" }] };
  const terms = { "P|A <x>": q, "P|B": q, "P|D": { ...q, softLockMonths: 12, earlyFeePct: 2 } }, model = plain(r.evergreenCashModel(funds, redeems, terms, today));
  assert.deepEqual(model.items.map(x => [x.date, x.name, x.cents, x.basis, x.overdue]), [["2026-11-02", "G", 900, "platform", true], ["2027-02-01", "A <x>", 1000000, "terms", false], ["2027-04-30", "B", 200000, "terms", false]], "a received payment is left out");
  assert.deepEqual(model.undated.map(x => [x.name, x.cents, x.basis]), [["E", null, "unknown"]]); assert.deepEqual(model.missing, ["C"]);
  // 准备赎回: only the lots past their fee period, as a what-if that no total includes.
  assert.deepEqual(model.whatIf, [{ name: "D", notice: "2027-02-14", dealing: "2027-03-31", cash: "2027-04-30", settled: true, lots: 1, cents: 30000 }]);
  assert.deepEqual(model.months, [{ ym: "2026-11", cents: 900, count: 1, blank: 0, running: 900 }, { ym: "2027-02", cents: 1000000, count: 1, blank: 0, running: 1000900 }, { ym: "2027-04", cents: 200000, count: 1, blank: 0, running: 1200900 }]);
  assert.equal(model.total, 1200900); assert.equal(model.blank, 1);
  // By a day: expected counts a payment by its expected date, the cautious figure by its latest.
  assert.deepEqual(plain(r.evergreenCashBy(model, "2027-02-10")), { by: "2027-02-10", expected: 1000900, safe: 900, later: 2 });
  assert.deepEqual(plain(r.evergreenCashBy(model, "2027-06-30")), { by: "2027-06-30", expected: 1200900, safe: 1200900, later: 1 }); assert.equal(r.evergreenCashBy(model, ""), null);
  // compact-desk:v1 — closed until tapped, with the total and the next payment in its one line; inside, one tab at a time.
  const closed = r.evergreenCashView(model, today, "");
  assert.ok(closed.startsWith('<details class="evergreen-cash"><summary>赎回到账预测 · 3 笔 · USD 12,009<small>下一笔 02-01</small></summary>'), "the overdue payment is not the next one");
  assert.ok(closed.includes("<strong>还没登记：</strong>C</p>"));
  const tabsOf = v => [...v.matchAll(/data-evergreen-cash-tab="(\w+)" aria-pressed="(\w+)">([^<]+)</g)].map(m => m.slice(1).join(" "));
  assert.deepEqual(tabsOf(closed), ["cash true 回款 4", "whatif false 如果申请 1", "by false 截至某日"]); assert.ok(closed.includes('data-evergreen-cash-panel="cash"')); assert.equal(closed.includes("data-evergreen-cash-by"), false);
  // 回款: the months, each folded over its own payments; only the month that was opened is open.
  assert.ok(closed.includes('<div class="evergreen-within" role="group" aria-label="累计到账（USD）"><p>累计到账（USD）</p><span><small>30 天内</small><b>9</b></span><span><small>90 天内</small><b>10,009</b></span><span><small>180 天内</small><b>12,009</b></span></div>')); assert.ok(html.includes('.evergreen-within{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));')); assert.equal((closed.match(/<details class="evergreen-month"/g) || []).length, 4); assert.equal(closed.includes('class="evergreen-month" data-evergreen-month="2027-02" open'), false);
  const view = r.evergreenCashView(model, today, "", { open: true, tab: "cash", month: "2027-02" });
  assert.ok(view.startsWith('<details class="evergreen-cash" open>')); assert.ok(view.includes('<details class="evergreen-month" data-evergreen-month="2027-02" open><summary><span class="evergreen-ladder-quarter">2027-02</span>')); assert.equal((view.match(/evergreen-month" data-evergreen-month="[^"]+" open/g) || []).length, 1);
  assert.ok(view.includes('<span class="evergreen-ladder-amount">USD 10,000<small>累计 USD 10,009</small></span></summary><ul class="evergreen-cash-list"><li data-basis="terms"><span class="evergreen-cash-date">02-01</span><span class="evergreen-cash-what"><strong>A &lt;x&gt; · 首笔</strong><small>按条款 · 最晚 02-16</small>'));
  assert.equal(view.includes("<x>"), false); assert.ok(view.includes('<li data-basis="platform" data-overdue="true">')); assert.ok(view.includes("<b>已过最晚日期，请核对</b>"));
  assert.ok(view.includes('data-evergreen-month="undated"><summary><span class="evergreen-ladder-quarter">日期待定</span><span></span><span class="evergreen-ladder-amount">1 笔</span>')); assert.ok(view.includes('<span class="evergreen-cash-date">待定</span>')); assert.ok(view.includes("金额未填")); assert.ok(view.includes("1 笔金额未知。"));
  assert.ok(view.includes("data-evergreen-cash-copy>复制到账计划</button>"));
  const byTab = r.evergreenCashView(model, today, "2027-02-10", { open: true, tab: "by" });
  assert.deepEqual(tabsOf(byTab).map(t => t.split(" ")[1]), ["false", "false", "true"]); assert.equal(byTab.includes("evergreen-month"), false);
  assert.ok(byTab.includes('data-evergreen-cash-by type="date" value="2027-02-10"')); assert.ok(byTab.includes("到 2027-02-10：预计 <b>USD 10,009</b>，保守 <b>USD 9</b>（每笔都按最晚日期）；之后还有 2 笔"));
  assert.ok(r.evergreenCashView(model, today, "", { tab: "by" }).includes("选一个日期：预计按每笔的预计到账日算，保守按最晚日期算。"));
  const ifTab = r.evergreenCashView(model, today, "", { tab: "whatif" });
  assert.ok(ifTab.includes("通知截止 02-14 → 赎回日 2027-03-31 · 1 笔已过费用期")); assert.ok(ifTab.includes("不计入合计。")); assert.equal(tabsOf(r.evergreenCashView(model, today, "", { tab: "nope" }))[0], "cash true 回款 4", "an unknown tab falls back to the first");
  assert.ok(view.includes("方向性估计，以平台通知为准。"));
  assert.equal(r.evergreenCashView(plain(r.evergreenCashModel([fund("P|F", "hold", "USD 7.00")], {}, {}, today)), today, ""), "", "nothing filed and nothing marked: no card");
  assert.deepEqual(model.held, []); assert.equal(model.est, 0);
  // redeem-facts:v1 — an estimate is counted and marked; a payment reported received leaves the forecast; a request on hold is listed apart and never totalled.
  const real = plain(r.evergreenCashModel([fund("P|S", "partial", "USD 9,999.00"), fund("P|O <o>", "partial", "USD 9,999.00")], { "P|S": [{ id: "s1", shares: 77, estCents: 10000000, dealing: "2026-11-30", cashBy: "2026-12-14" }],
    "P|O <o>": [{ id: "o1", shares: 7.757, estCents: 1118577, received: true }, { id: "o2", shares: 52.711, hold: true, note: "需重提 <b>" }] }, {}, today));
  assert.deepEqual(real.items.map(x => [x.name, x.cents, x.est, x.date]), [["S", 10000000, true, "2026-12-14"]]); assert.deepEqual(real.undated, []); assert.deepEqual(real.held, [{ name: "O <o>", cents: null, est: false, note: "需重提 <b>" }]); assert.equal(real.total, 10000000); assert.equal(real.est, 1);
  const realView = r.evergreenCashView(real, today, "", { open: true, month: "2026-12" }), heldView = r.evergreenCashView(real, today, "", { tab: "held" });
  assert.ok(realView.includes("1 笔为参考估算。")); assert.ok(realView.includes('USD 100,000<small>估</small>')); assert.ok(realView.includes('data-evergreen-cash-tab="held" aria-pressed="false">待处理 1<'));
  assert.ok(heldView.includes('data-evergreen-cash-panel="held"')); assert.ok(heldView.includes("<strong>O &lt;o&gt;</strong><small>需重提 &lt;b&gt;</small>")); assert.ok(heldView.includes("未排期，不计入合计。")); assert.equal(heldView.includes("<b>"), false, "a note is escaped");
  assert.ok(r.evergreenCashText(real, today).endsWith("合计 USD 100,000（其中 1 笔为参考估算）\n待处理（未排期，不计入合计）：O <o> 金额未填"));
  const onlyHeld = plain(r.evergreenCashModel([fund("P|O", "partial", "USD 1.00")], { "P|O": [{ id: "o2", hold: true }] }, {}, today)), heldOnly = r.evergreenCashView(onlyHeld, today, "");
  assert.ok(heldOnly.startsWith('<details class="evergreen-cash"><summary>赎回到账预测 · 1 笔待处理</summary>')); assert.ok(heldOnly.includes('data-evergreen-cash-panel="held"')); assert.equal(heldOnly.includes("data-evergreen-cash-tab"), false, "one tab needs no switch");
  const text = r.evergreenCashText(model, today);
  assert.ok(text.startsWith("赎回到账计划（2026-11-24 整理，方向性估计，以平台通知为准）\n2026-11-02 G 首笔 USD 9（最早 2026-11-02，最晚 2026-11-07，平台通知）\n")); assert.ok(text.endsWith("日期待定 E 首笔 金额未填\n合计 USD 12,009（另有 1 笔金额未知）"));
});
test("a plan can carry the platform's booking window: the page reminds from its first day and never files or relabels by itself", async () => {
  // redeem-window:v1 — synthetic figures only.
  const { r } = await redeemBox(), q = { frequency: "quarterly", noticeDays: 28 }, win = (rec, today, by) => plain(r.evergreenRedeemWindow(rec, today, by));
  assert.deepEqual(plain(r.evergreenRedeemClean({ id: "a", openFrom: "2026-12-04", applyBy: "2026-12-16" })), { id: "a", openFrom: "2026-12-04", applyBy: "2026-12-16" });
  assert.deepEqual(plain(r.evergreenRedeemClean({ id: "a", openFrom: "2026-02-30", applyBy: 7 })), { id: "a" });
  const rec = { id: "a", openFrom: "2026-12-04", applyBy: "2026-12-16" };
  assert.deepEqual(win(rec, "2026-11-25"), { from: "2026-12-04", by: "2026-12-16", state: "before", wait: 9 });
  assert.deepEqual(win(rec, "2026-12-04"), { from: "2026-12-04", by: "2026-12-16", state: "open", left: 12 });
  assert.deepEqual(win(rec, "2026-12-13"), { from: "2026-12-04", by: "2026-12-16", state: "last", left: 3 });
  assert.deepEqual(win(rec, "2026-12-16"), { from: "2026-12-04", by: "2026-12-16", state: "last", left: 0 });
  assert.deepEqual(win(rec, "2026-12-17"), { from: "2026-12-04", by: "2026-12-16", state: "missed" });
  // Only an entered date makes a window; the last day falls back to the terms' notice deadline; a start alone has no end.
  assert.equal(win({ id: "a" }, "2026-12-04", "2026-12-20"), null);
  assert.deepEqual(win({ id: "a", openFrom: "2026-12-04" }, "2026-12-05", "2026-12-20"), { from: "2026-12-04", by: "2026-12-20", state: "open", left: 15 });
  assert.deepEqual(win({ id: "a", openFrom: "2026-12-04" }, "2026-12-05", ""), { from: "2026-12-04", by: "", state: "open" });
  // Filed, on hold or already paid: nothing left to remind about.
  for (const more of [{ requested: "2026-12-05" }, { hold: true }, { received: true }, { receivedOn: "2027-01-05" }]) assert.equal(win({ ...rec, ...more }, "2026-12-06"), null);
  const plan = (record, today) => plain(r.evergreenRedeemPlan(record, q, 1000000, "evergreen", today, { planned: true }));
  assert.equal(plan({ id: "a" }, "2026-12-06").window, undefined); assert.equal(plan(rec, "2026-12-06").window.state, "open"); assert.equal(plan({ ...rec, requested: "2026-12-05" }, "2026-12-06").window, undefined);
  const fund = state => ({ key: "P|A", name: "A", kind: "evergreen", amount: "USD 10,000.00", label: { state } });
  // Before the window: one quiet line and no button.
  const before = r.evergreenRedeemView(fund("prepare"), [rec], q, "2026-11-25");
  assert.ok(before.includes('<p class="evergreen-meta" data-window="before">12-04 起可申请，截止 12-16 · 还有 9 天。</p>')); assert.equal(before.includes("data-evergreen-redeem-filed"), false); assert.ok(before.includes(">计划中</span>"));
  assert.ok(before.includes("<small>可申请</small><b>26-12-04</b>")); assert.ok(before.includes("<small>最迟申请</small><b>26-12-16</b>"));
  // Open: the request opens itself, says how long is left and offers the tap, which asks once more and names the status.
  const open = r.evergreenRedeemView(fund("prepare"), [rec], q, "2026-12-06");
  assert.ok(open.includes('data-redeem-id="a" open>')); assert.ok(open.includes('data-state="pending">可申请</span>'));
  assert.ok(open.includes('<div class="evergreen-due evergreen-window" data-window="open"><strong>申请窗口已开</strong><p>截止 <b>2026-12-16</b> · 还剩 10 天</p>')); assert.ok(open.includes("data-evergreen-redeem-filed>我已提交</button>")); assert.ok(open.includes("本页不会替你提交，也不会自己改状态"));
  assert.ok(r.evergreenRedeemView(fund("prepare"), [rec], q, "2026-12-06", { filed: "a" }).includes("data-evergreen-redeem-filed>再点一次确认：申请日记为今天，状态改为“赎回中”</button>"));
  assert.ok(r.evergreenRedeemView(fund("prepare"), [{ ...rec, shares: 7 }], q, "2026-12-06", { filed: "a" }).includes("状态改为“部分赎回”</button>"));
  assert.ok(r.evergreenRedeemView(fund("prepare"), [rec], q, "2026-12-16").includes('data-window="last"><strong>申请窗口已开</strong><p>截止 <b>2026-12-16</b> · 今天截止</p>'));
  const missed = r.evergreenRedeemView(fund("prepare"), [rec], q, "2026-12-17"); assert.ok(missed.includes('data-window="missed"><strong>申请截止日已过</strong>')); assert.ok(missed.includes('data-state="pending">已过截止</span>')); assert.ok(missed.includes("data-evergreen-redeem-filed>我已提交</button>"));
  // The two dates are asked for only while nothing is filed.
  assert.ok(open.includes('<span>可申请起</span><input data-evergreen-redeem="openFrom" type="date" value="2026-12-04">')); assert.ok(open.includes('<span>申请截止</span><input data-evergreen-redeem="applyBy" type="date" value="2026-12-16">'));
  const filed = r.evergreenRedeemView(fund("redeeming"), [{ ...rec, requested: "2026-12-06" }], q, "2026-12-06"); assert.equal(/openFrom|applyBy|evergreen-window|data-window/.test(filed), false);
  assert.deepEqual(plain(r.evergreenRedeemEdit(rec, "requested", "2026-12-06")), { id: "a", requested: "2026-12-06", openFrom: "2026-12-04", applyBy: "2026-12-16" }); assert.deepEqual(plain(r.evergreenRedeemEdit(rec, "applyBy", "")), { id: "a", openFrom: "2026-12-04" });
  // The fund list: a fund whose window is open counts as 待处理 and says 可申请; one still waiting does not.
  assert.equal(r.evergreenApplyDue([rec], q, 1000000, "evergreen", "2026-11-25", { planned: true }), null);
  assert.deepEqual(plain(r.evergreenApplyDue([{ id: "b", openFrom: "2026-12-01", applyBy: "2026-12-20" }, rec], q, 1000000, "evergreen", "2026-12-06", { planned: true })), { from: "2026-12-04", by: "2026-12-16", state: "open", left: 10 });
  const row = { key: "P|A", name: "A", platform: "P", strategy: "S", amount: "USD 9.00", lots: 1, kind: "evergreen" }, model = r.evergreenDeskModel([row, { ...row, key: "P|B", name: "B" }], { "P|A": { state: "prepare" }, "P|B": { state: "hold" } }, "2026-12-06");
  model.funds[0].apply = { from: "2026-12-04", by: "2026-12-16", state: "open", left: 10 };
  const desk = r.evergreenDeskView(model, "pending", new Set(), "all", "status", "");
  assert.ok(desk.includes('data-evergreen-filter="pending" aria-pressed="true">待处理 1</button>')); assert.ok(desk.includes('<span class="evergreen-pill" data-state="pending">可申请</span>')); assert.equal(desk.includes('data-evergreen-key="P|B"'), false);
  // Wiring: the tap asks twice, records today as the filing date and sets the status the owner was shown; nothing else writes a status.
  assert.match(html, /if\(_evergreenRedeemFiled!==id\)\{_evergreenRedeemFiled=id;again\(key\);return;\}/);
  assert.match(html, /list\[at\]=evergreenRedeemEdit\(list\[at\],'requested',todayStr\(\)\);\n\s*if\(!evergreenRedeemSave\(key,list\)\|\|!evergreenLabelSet\(key,\{state:part\?'partial':'redeeming'\}\)\)/);
  assert.equal((redeemBlock.match(/evergreenLabelSet\(/g) || []).length, 1, "only the owner's tap sets a status from this block");
  assert.match(html, /fund\.apply=evergreenApplyDue\(redeems\[fund\.key\],terms\[fund\.key\],evergreenCents\(fund\.amount\),fund\.kind,today,evergreenRedeemMore\(fund\)\);/);
});
test("a fund marked 赎回中 or 部分赎回 gets the request form in its 状态 tab, with the steps and each payment", async () => {
  const { r } = await redeemBox(), q = { frequency: "quarterly", noticeDays: 45, settlementDays: 30 }, today = "2026-11-24";
  const fund = state => ({ key: "P|A", name: "A", kind: "evergreen", amount: "USD 10,000.00", label: { state } });
  assert.equal(r.evergreenRedeemView(fund("hold"), [], q, today), ""); assert.equal(r.evergreenRedeemView(fund("watch"), undefined, q, today), "");
  for (const state of ["redeeming", "partial"]) { const empty = r.evergreenRedeemView(fund(state), [], q, today); assert.ok(empty.startsWith("<h3>赎回登记</h3>")); assert.ok(empty.includes('data-evergreen-redeem-add="filed">登记一笔赎回申请</button>')); assert.equal(empty.includes("evergreen-redeem-fields"), false); }
  const view = r.evergreenRedeemView(fund("hold"), [{ id: "a1", requested: "2026-11-10", cents: 250000, tailPct: 10 }], q, today);
  // compact-desk:v1 — a request is one line until tapped: what, roughly when, and where it stands. Its fields wait under 修改.
  assert.ok(view.includes('<details class="evergreen-redeem" data-redeem-id="a1"><summary class="evergreen-redeem-head"><span class="evergreen-fund-main"><strong>第 1 笔 · USD 2,500</strong><small>约 27-02-01 到账</small></span><span class="evergreen-pill" data-state="redeeming">等赎回日</span></summary>'), "a request is still shown after the state is changed, closed");
  assert.ok(view.includes("<details class=\"evergreen-redeem-edit\" data-evergreen-redeem-edit><summary>修改</summary>"));
  const opened = r.evergreenRedeemView(fund("hold"), [{ id: "a1", requested: "2026-11-10" }], q, today, { open: new Set(["a1"]), edit: "", ask: "" }); assert.ok(opened.includes('data-redeem-id="a1" open>')); assert.equal(opened.includes("data-evergreen-redeem-edit open"), false);
  const editing = r.evergreenRedeemView(fund("hold"), [{ id: "a1", requested: "2026-11-10" }], q, today, { open: new Set(), edit: "a1", ask: "a1" }); assert.ok(editing.includes('data-redeem-id="a1" open>')); assert.ok(editing.includes("data-evergreen-redeem-edit open>")); assert.ok(editing.includes("data-evergreen-redeem-del>再点一次确认删除</button>"));
  assert.deepEqual([...view.matchAll(/<li( data-done="true")?><small>([^<]+)<\/small><b>([^<]+)<\/b><\/li>/g)].map(m => [m[2], m[3], Boolean(m[1])]), [["申请", "26-11-10", true], ["通知截止", "26-11-16", true], ["赎回日", "26-12-31", false], ["预计到账", "27-02-01", false]]);
  assert.deepEqual([...view.matchAll(/data-evergreen-redeem="(\w+)" type="(\w+)" value="([^"]*)"/g)].map(m => m.slice(1)), [["shares", "number", ""], ["amount", "number", "2500"], ["requested", "date", "2026-11-10"], ["dealing", "date", ""], ["cashBy", "date", ""], ["acceptedPct", "number", ""], ["tailPct", "number", "10"], ["tailBy", "date", ""], ["receivedOn", "date", ""]]);
  assert.ok(view.includes("<strong>尾款</strong><small>审计后，估 · 最晚 06-29</small>")); assert.ok(view.includes("data-evergreen-redeem-del>删除这笔</button>")); assert.ok(view.includes("加密同步到你的其它管理人设备。"));
  const whole = r.evergreenRedeemView(fund("redeeming"), [{ id: "a1", requested: "2026-11-10" }], undefined, today);
  assert.ok(whole.includes("<strong>第 1 笔 · 全部</strong><small>到账日待定</small>")); assert.ok(whole.includes('data-state="redeeming">日期待定</span>')); assert.ok(whole.includes('placeholder="全部"')); assert.ok(whole.includes("<b>待定</b>"));
  const estOnly = r.evergreenRedeemView(fund("partial"), [{ id: "e1", requested: "2026-11-10", estCents: 5000000 }], q, today);
  assert.ok(estOnly.includes("<strong>第 1 笔 · 约 USD 50,000</strong>"), "est-head:v1: an estimate alone is not 全部"); assert.equal(estOnly.includes("第 1 笔 · 全部"), false);
  const facts = r.evergreenRedeemView(fund("partial"), [{ id: "s1", shares: 77, estCents: 10000000, dealing: "2026-11-30", cashBy: "2026-12-14", note: "订单 <待处理>" }, { id: "s2", shares: 52.711, hold: true }, { id: "s3", shares: 7.757, estCents: 1118577, received: true }], q, today);
  assert.ok(facts.includes("<strong>第 1 笔 · 77 份（约 USD 100,000）</strong><small>约 26-12-14 到账</small>")); assert.ok(facts.includes('<p class="evergreen-meta">订单 &lt;待处理&gt;</p>')); assert.ok(facts.includes('<small>申请</small><b>待定</b>'));
  assert.ok(facts.includes('USD 100,000<small>估</small>')); assert.ok(facts.includes('<strong>第 2 笔 · 52.711 份</strong></span><span class="evergreen-pill" data-state="watch">待处理</span>'), "on hold: no arrival line");
  assert.ok(facts.includes('<span class="evergreen-cash-date">已到账</span><span class="evergreen-cash-what"><strong>首笔</strong><small>日期待核</small>')); assert.ok(facts.includes('data-evergreen-redeem="hold" type="checkbox" checked>暂不排期（需重提或待核实）')); assert.ok(facts.includes('data-evergreen-redeem="received" type="checkbox" checked>首笔已到账，日期待核'));
  assert.equal((facts.match(/type="checkbox" checked/g) || []).length, 4);
  // simple-form:v1 — one amount box and an estimate tick instead of four boxes; each date on its own line, with 清除 only
  // beside a date that is filled; what a platform confirmation supplies is folded and says how much of it is filled.
  assert.equal(/data-evergreen-redeem="(cents|estCents)"/.test(view + facts), false);
  assert.ok(view.includes('金额 USD（留空＝全部）<input data-evergreen-redeem="amount" type="number" value="2500"')); assert.ok(view.includes('data-evergreen-redeem="est" type="checkbox">金额是估算值'));
  assert.ok(facts.includes('金额 USD（估算）<input data-evergreen-redeem="amount" type="number" value="100000"')); assert.ok(facts.includes('data-evergreen-redeem="est" type="checkbox" checked>金额是估算值'));
  assert.equal(whole.includes('data-evergreen-redeem="est"'), false, "no amount, no estimate tick");
  assert.ok(view.includes('<div class="evergreen-day"><label><span>申请日</span><input data-evergreen-redeem="requested" type="date" value="2026-11-10"></label><button class="btn" type="button" data-evergreen-redeem-clear="requested" aria-label="清除申请日">清除</button></div>'));
  assert.ok(view.includes('<div class="evergreen-day"><label><span>赎回日</span><input data-evergreen-redeem="dealing" type="date" value=""></label></div>'), "an empty date has nothing to clear");
  assert.deepEqual([...facts.matchAll(/data-evergreen-redeem-clear="(\w+)"/g)].map(m => m[1]), ["dealing", "cashBy"]);
  assert.ok(view.includes('<details class="evergreen-redeem-more" data-evergreen-redeem-more><summary>平台确认后再填 · 已填 1 项</summary>')); assert.ok(whole.includes("data-evergreen-redeem-more><summary>平台确认后再填</summary>"));
  assert.ok(r.evergreenRedeemView(fund("hold"), [{ id: "a1" }], q, today, { open: new Set(), edit: "a1", ask: "", more: "a1" }).includes("data-evergreen-redeem-more open>"));
  assert.match(html, /clear=event\.target\?\.closest\?\.\('\[data-evergreen-redeem-clear\]'\)/); assert.match(html, /list\[at\]=evergreenRedeemEdit\(list\[at\],clear\.getAttribute\('data-evergreen-redeem-clear'\),''\);/);
  assert.match(html, /else if\(has\('evergreen-redeem-more'\)\)\{[^\n]*_evergreenRedeemMore=id;/); assert.match(html, /\.evergreen-day input\{-webkit-appearance:none;appearance:none;display:block;width:100%;min-width:0;max-width:100%;/); assert.ok(facts.includes('data-evergreen-redeem="note" type="text" maxlength="300" value="订单 &lt;待处理&gt;"'));
  assert.equal(r.evergreenRedeemView(fund("redeeming"), Array.from({ length: 6 }, (_, i) => ({ id: "x" + i, requested: "2026-11-10" })), q, today).includes("data-evergreen-redeem-add"), false, "six requests a fund at most");
  // Wiring: the desk hands each fund its form and puts the forecast above the list; fields are 16px so an iPhone does not zoom.
  assert.match(html, /fund\.redeemHtml=evergreenRedeemView\(fund,redeems\[fund\.key\],terms\[fund\.key\],today,\{open:_evergreenRedeemOpen,edit:_evergreenRedeemEdit,ask:_evergreenRedeemAsk,more:_evergreenRedeemMore,filed:_evergreenRedeemFiled\}\);/);
  assert.match(html, /const cash=evergreenCashModel\(model\.funds,redeems,terms,today\),exits=evergreenExits\(model\.funds,redeems,cash\);for\(const fund of model\.funds\)fund\.exit=exits\[fund\.key\]\|\|\[\];/);
  assert.match(html, /const cashHtml=evergreenCashView\(cash,today,_evergreenCashBy,\{open:true,tab:_evergreenCashTab,month:_evergreenCashMonth\}\);/);
  // cash-section:v1 — the forecast is its own section beside the fund list; one is shown at a time and the fund list no longer carries the card.
  {const view=new Function(html.match(/const EVERGREEN_SECTIONS=[^\n]+\nfunction evergreenSectionView[\s\S]*?\n}\n/)[0]+';return evergreenSectionView')();
    const funds=view('funds','<details class="evergreen-cash" open></details>'),cash=view('cash','<details class="evergreen-cash" open></details>'),empty=view('cash',''),odd=view('zzz','x');
    assert.equal(funds.section,'funds');assert.equal(odd.section,'funds');assert.equal(cash.section,'cash');
    // compare-desk:v1 — the comparison is the third part, to the right of the forecast.
    {const third=view('compare','x');assert.equal(third.section,'compare');assert.ok(third.html.endsWith('data-evergreen-section="cash" aria-pressed="false">回款</button><button type="button" data-evergreen-section="compare" aria-pressed="true">业绩对照</button></div>'));assert.ok(html.includes("if(compareKind){_evergreenCompareKind=compareKind.getAttribute('data-evergreen-compare');again();return;}"));}
    assert.ok(funds.html.includes('data-evergreen-section="funds" aria-pressed="true">基金管理</button><button type="button" data-evergreen-section="overview" aria-pressed="false">基金一览</button><button type="button" data-evergreen-section="cash"'));assert.equal(view('overview','x').section,'overview');assert.ok(html.includes('.evergreen-section{display:grid;grid-template-columns:repeat(4,1fr);'));assert.ok(funds.html.includes('data-evergreen-section="cash" aria-pressed="false">回款</button>'));
    assert.ok(!funds.html.includes('evergreen-cash"'));assert.ok(cash.html.includes('<details class="evergreen-cash" open>'));assert.ok(cash.html.includes('aria-pressed="true">回款</button>'));
    assert.ok(empty.html.includes('还没有赎回登记'));
    assert.ok(html.includes("const head=evergreenSectionView(_evergreenSection,flowHtml,aheadAll.soon);desk.setAttribute('data-evergreen-part',head.section);\n  if(head.section==='cash'){desk.innerHTML=brief+head.html+hold;evergreenHurdlePlace(report,desk,hurdles);_evergreenRows=rows;return;}"));
    // redeem-section:v1 — the part is named 赎回 and holds both ends: what can be filed first, what has been filed second; its button counts the near deadlines.
    assert.ok(view('funds','x',3).html.includes('data-evergreen-section="cash" aria-pressed="false">回款 · 3</button>')&&!view('funds','x',0).html.includes(' · '));
    {const flow=new Function(html.match(/function evergreenFlowView[\s\S]*?\n}\n/)[0]+';return evergreenFlowView')();
      const four='<button type="button" data-evergreen-flow="future" aria-pressed="false">未来回款</button><button type="button" data-evergreen-flow="ahead" aria-pressed="true">可申请</button><button type="button" data-evergreen-flow="filed" aria-pressed="false">已申请</button><button type="button" data-evergreen-flow="pevc" aria-pressed="false">PE/VC 分配</button></div>';
      assert.ok(flow('ahead','<i id=a></i>','<i id=c></i>').startsWith('<div class="evergreen-filter evergreen-flow" role="group" aria-label="回款的哪一段">'+four+'<i id=a></i>'));
      assert.ok(flow('filed','<i id=a></i>','<i id=c></i>').endsWith('aria-pressed="false">PE/VC 分配</button></div><i id=c></i>')&&flow('filed','A','C').includes('aria-pressed="true">已申请</button>'));
      // future-cash:v1 — all of it together comes first and is what the part opens on; the near deadlines are counted on the view that lists them.
      for(const part of ['future','zzz',undefined])assert.ok(flow(part,'A','C','P','<i id=f></i>').includes('data-evergreen-flow="future" aria-pressed="true">未来回款</button>')&&flow(part,'A','C','P','<i id=f></i>').endsWith('</div><i id=f></i>'));
      assert.ok(flow('future','A','C','P','').includes('还没有可估的回款')&&html.includes(",_evergreenFlow='future',"));
      assert.ok(flow('ahead','A','C','P','F',2).includes('aria-pressed="true">可申请 · 2</button>')&&!flow('ahead','A','C','P','F',0).includes(' · ')&&html.includes("today),_futureOpen):'',aheadAll.soon);"));
      // pevc-desk:v1 — the third view shows what it is given, or says the figures have not arrived yet.
      assert.ok(flow('pevc','A','C','<i id=p></i>').endsWith('aria-pressed="true">PE/VC 分配</button></div><i id=p></i>')&&flow('pevc','A','C','').includes('还没有 PE/VC 的出资与分配资料'));
      assert.ok(html.includes("cashHtml,_evergreenFlow==='pevc'&&typeof pevcDesk==='function'?pevcDesk(today):'',\n    _evergreenFlow==='future'&&typeof futureCashView==='function'?futureCashView(futureCashModel(cash,typeof pevcModel==='function'?pevcModel(pevcStored(),today)?.look:null,today),_futureOpen):'',"));
      assert.ok(flow('filed','A','').includes('还没有赎回登记')&&flow('ahead','','C').includes('没有可推算的截止日'));
      assert.ok(html.includes("if(flow){_evergreenFlow=flow.getAttribute('data-evergreen-flow');again();return;}")&&html.includes("const flowHtml=evergreenFlowView(_evergreenFlow,evergreenAheadView("));}
    assert.ok(html.includes("if(part){_evergreenSection=part.getAttribute('data-evergreen-section');again();return;}"));
    assert.ok(html.includes('.evergreen-desk>.evergreen-section+h2{display:none}'));
    // The card must not carry the attribute the buttons are found by, or every tap inside it would switch section.
    assert.ok(!html.includes("setAttribute('data-evergreen-section'"));}
  assert.match(html, /if\(has\('evergreen-cash'\)\)_evergreenCashOpen=el\.open;/); assert.match(html, /if\(cashTab\)\{_evergreenCashTab=cashTab\.getAttribute\('data-evergreen-cash-tab'\);_evergreenCashOpen=true;again\(''\);return;\}/);
  assert.match(html, /\.evergreen-cash input,\.evergreen-redeem input\{font-size:16px\}/); assert.match(html, /\.evergreen-note\{[^}]*width:100%[^}]*font-size:16px/);
});

// evergreen-sync:v1 (owner request 2026-11-24): the owner's marks and redemption requests follow the owner between
// manager devices: sealed to the manager's key, stored as one file in the private store, merged mark by mark.
const remoteBlockForSync = html.slice(html.indexOf("/* evergreen-remote:v1:start */"), html.indexOf("/* evergreen-remote:v1:end */"));
const syncBlock = html.slice(html.indexOf("/* evergreen-sync:v1:start */"), html.indexOf("/* evergreen-sync:v1:end */"));
async function syncBox(saved = {}) {
  const vm = await import("node:vm");
  const memory = new Map(Object.entries(saved).map(([k, v]) => [k, JSON.stringify(v)]));
  const box = { URL, TextEncoder, TextDecoder, Uint8Array, crypto: globalThis.crypto, store: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); } }, todayStr: () => "2026-11-24" };
  vm.createContext(box);
  vm.runInContext(profileBlock + "\n" + calendarBlock + "\n" + redeemBlock + "\n" + evergreenBlock + "\n" + remoteBlockForSync + "\n" + syncBlock
    + ";globalThis.s={evergreenSyncStamps,evergreenSyncDoc,evergreenSyncClean,evergreenSyncMerge,evergreenSyncText,evergreenSyncLocal,evergreenSyncApply,evergreenSyncTouch,evergreenSyncQuiet,evergreenNotesSeal,evergreenNotesText,evergreenRemoteOpen,evergreenRemoteBytes,evergreenSyncRead,evergreenSyncTake,evergreenSyncView,evergreenLabelSet,evergreenRedeemSave,evergreenLabels,evergreenRedeems,EVERGREEN_NOTES_KIND};", box);
  return { s: box.s, memory };
}
test("the owner's marks are sealed to the manager's key: only that key opens them, and never as a terms pack", async () => {
  const { s } = await syncBox(), subtle = globalThis.crypto.subtle;
  assert.ok(syncBlock.length > 3000); assert.doesNotMatch(syncBlock, /fetch\(|XMLHttpRequest|innerHTML|saveLedger|changeDraft|writeRemoteFundBundle|GH_FILE\b/);
  const pair = await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]), other = await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  const recipient = { schema: "r", algorithm: "X25519-HKDF-SHA256-AES256GCM", scopeId: "a".repeat(64), recipientId: "b".repeat(64), publicKey: Buffer.from(await subtle.exportKey("raw", pair.publicKey)).toString("base64url") };
  for (const bytes of [[], [0], [255, 254], [1, 2, 3], [250, 251, 252, 253, 254, 255, 0]]) assert.equal(s.evergreenNotesText(Uint8Array.from(bytes)), Buffer.from(bytes).toString("base64url"));
  const text = JSON.stringify({ schema: "fee-console.evergreen-notes.v1", labels: { "P|基金甲": { state: "redeeming", note: "等回款" } }, redeems: { "P|基金甲": { items: [{ id: "a1", requested: "2026-11-10", cents: 12345600 }], gone: {} } } });
  const sealed = await s.evergreenNotesSeal(text, recipient, "2026-11-24T03:00:00.000Z"), envelope = JSON.parse(sealed);
  assert.deepEqual(Object.keys(envelope).sort(), ["algorithm", "ciphertext", "ephemeralPublicKey", "generatedAt", "iv", "recipientId", "salt", "schema", "scopeId"]);
  assert.equal(envelope.schema, "fee-console.evergreen-notes-sealed.v1"); for (const secret of ["基金甲", "等回款", "12345600", "redeeming", "requested"]) assert.equal(sealed.includes(secret), false);
  assert.notEqual(sealed, await s.evergreenNotesSeal(text, recipient, "2026-11-24T03:00:00.000Z"), "a fresh key, salt and nonce every time");
  assert.equal((await s.evergreenRemoteOpen(sealed, pair.privateKey, recipient, globalThis.crypto, s.EVERGREEN_NOTES_KIND)).text, text);
  await assert.rejects(s.evergreenRemoteOpen(sealed, other.privateKey, recipient, globalThis.crypto, s.EVERGREEN_NOTES_KIND), "another key");
  await assert.rejects(s.evergreenRemoteOpen(sealed, pair.privateKey, recipient), "the pack reader refuses a notes file");
  await assert.rejects(s.evergreenRemoteOpen(sealed, pair.privateKey, { ...recipient, recipientId: "c".repeat(64) }, globalThis.crypto, s.EVERGREEN_NOTES_KIND));
  await assert.rejects(s.evergreenRemoteOpen(JSON.stringify({ ...envelope, generatedAt: "2026-11-24T03:00:01.000Z" }), pair.privateKey, recipient, globalThis.crypto, s.EVERGREEN_NOTES_KIND), "the time is bound");
  for (const bad of [[text, { ...recipient, publicKey: "x" }, "2026-11-24T03:00:00.000Z"], [text, { ...recipient, scopeId: "z" }, "2026-11-24T03:00:00.000Z"], [text, recipient, "2026-11-24"], ["", recipient, "2026-11-24T03:00:00.000Z"]]) await assert.rejects(s.evergreenNotesSeal(...bad));
  // A stored file this device cannot open counts as empty rather than as an error.
  assert.deepEqual(plain(await s.evergreenSyncRead({ content: sealed }, pair.privateKey, recipient)), { schema: "fee-console.evergreen-notes.v1", labels: { "P|基金甲": { state: "redeeming", note: "等回款", reviewBy: "", updatedAt: "", decided: "", at: 0 } }, redeems: { "P|基金甲": { items: [{ id: "a1", requested: "2026-11-10", cents: 12345600, at: 0 }], gone: {} } } });
  assert.equal(await s.evergreenSyncRead({ content: sealed }, other.privateKey, recipient), null); assert.equal(await s.evergreenSyncRead({ content: sealed, truncated: true }, pair.privateKey, recipient), null); assert.equal(await s.evergreenSyncRead(undefined, pair.privateKey, recipient), null);
});
test("every change is timed; two devices merge mark by mark, the later change wins and a deleted request stays deleted", async () => {
  const { s, memory } = await syncBox({ "feeConsole.evergreen.labels.v1": { "P|Old": { state: "watch", note: "before sync" } } });
  assert.deepEqual(plain(s.evergreenSyncStamps()), { labels: {}, redeems: {}, gone: {}, dirty: false, syncedAt: "" });
  // Marks made before syncing existed travel too, with no time.
  assert.deepEqual(plain(s.evergreenSyncLocal().labels), { "P|Old": { state: "watch", note: "before sync", reviewBy: "", updatedAt: "", decided: "", at: 0 } });
  s.evergreenSyncTouch({ labels: ["P|A"] }, 1000);
  assert.equal(s.evergreenRedeemSave("P|A", [{ id: "a1", requested: "2026-11-10" }, { id: "a2", requested: "2026-11-12", cents: 500 }]), true);
  const first = plain(s.evergreenSyncStamps()); assert.equal(first.dirty, true); assert.equal(first.labels["P|A"], 1000); assert.deepEqual(Object.keys(first.redeems["P|A"]), ["a1", "a2"]);
  s.evergreenSyncTouch({ redeem: { key: "P|A", before: [{ id: "a1", requested: "2026-11-10" }, { id: "a2", requested: "2026-11-12", cents: 500 }], after: [{ id: "a1", requested: "2026-11-10" }] } }, 5000);
  const second = plain(s.evergreenSyncStamps()); assert.deepEqual(second.gone, { "P|A": { a2: 5000 } }); assert.equal(second.redeems["P|A"].a1, first.redeems["P|A"].a1, "an unchanged request keeps its time"); assert.equal("a2" in second.redeems["P|A"], false);
  assert.equal(s.evergreenLabelSet("P|B", { state: "hold" }), true); assert.ok(s.evergreenSyncStamps().labels["P|B"] > 5000);
  // Cleaning a stored document.
  assert.equal(s.evergreenSyncClean({ schema: "other" }), null); assert.equal(s.evergreenSyncClean(null), null);
  assert.deepEqual(plain(s.evergreenSyncClean({ schema: "fee-console.evergreen-notes.v1", labels: { "P|A": { state: "nope", note: 5, at: -1 }, "": { state: "hold" } }, redeems: { "P|A": { items: [{ id: "ok", requested: "2026-11-10", at: 7, extra: 1 }, { id: "BAD", requested: "2026-11-10" }, { requested: "2026-11-10" }], gone: { ok2: 9, "BAD ID": 9, zero: 0 } }, "P|E": { items: [], gone: {} } }, extra: 1 })),
    { schema: "fee-console.evergreen-notes.v1", labels: { "P|A": { state: "", note: "", reviewBy: "", updatedAt: "", decided: "", at: 0 } }, redeems: { "P|A": { items: [{ id: "ok", requested: "2026-11-10", at: 7 }], gone: { ok2: 9 } } } });
  const label = (state, at, note = "") => ({ state, note, reviewBy: "", updatedAt: "", decided: "", at }), doc = (labels, redeems = {}) => ({ schema: "fee-console.evergreen-notes.v1", labels, redeems });
  const rec = (id, at, cents) => ({ id, requested: "2026-11-10", ...(cents ? { cents } : {}), at });
  const mine = doc({ "P|A": label("hold", 10), "P|B": label("watch", 30), "P|C": label("", 0), "P|D": label("hold", 5) }, { "P|A": { items: [rec("x", 10, 100), rec("y", 20)], gone: {} }, "P|B": { items: [rec("k", 3)], gone: {} } });
  const theirs = doc({ "P|A": label("redeeming", 20), "P|B": label("hold", 10), "P|C": label("partial", 0), "P|E": label("prepare", 1) }, { "P|A": { items: [rec("x", 15, 999), rec("z", 5)], gone: { y: 25 } }, "P|B": { items: [], gone: { k: 3 } } });
  const merged = plain(s.evergreenSyncMerge(mine, theirs));
  assert.deepEqual(Object.fromEntries(Object.entries(merged.labels).map(([k, l]) => [k, l.state + "@" + l.at])), { "P|A": "redeeming@20", "P|B": "watch@30", "P|C": "partial@0", "P|D": "hold@5", "P|E": "prepare@1" });
  assert.deepEqual(merged.redeems["P|A"], { items: [rec("x", 15, 999), rec("z", 5)], gone: { y: 25 } }, "the later edit of x wins and y, deleted after its last change, stays deleted");
  assert.deepEqual(merged.redeems["P|B"], { items: [], gone: { k: 3 } }, "a deletion at the same time as the last change wins");
  // Whichever device merges, the result is the same, so two devices settle instead of overwriting each other for ever.
  assert.equal(s.evergreenSyncText(s.evergreenSyncMerge(theirs, mine)), s.evergreenSyncText(merged)); assert.equal(s.evergreenSyncText(s.evergreenSyncMerge(merged, theirs)), s.evergreenSyncText(merged)); assert.equal(s.evergreenSyncText(s.evergreenSyncMerge(merged, mine)), s.evergreenSyncText(merged));
  const tie = [doc({ "P|T": label("hold", 0, "a") }, { "P|T": { items: [rec("t", 0, 1)], gone: {} } }), doc({ "P|T": label("watch", 0, "b") }, { "P|T": { items: [rec("t", 0, 2)], gone: {} } })];
  assert.equal(s.evergreenSyncText(s.evergreenSyncMerge(tie[0], tie[1])), s.evergreenSyncText(s.evergreenSyncMerge(tie[1], tie[0])));
  // A request edited after it was deleted elsewhere comes back; key order never makes two documents differ.
  assert.deepEqual(plain(s.evergreenSyncMerge(doc({}, { "P|A": { items: [rec("y", 30)], gone: {} } }), theirs)).redeems["P|A"].items.map(r => r.id), ["x", "y", "z"]);
  assert.equal(s.evergreenSyncText({ b: 1, a: { d: 1, c: [2, 1] } }), '{"a":{"c":[2,1],"d":1},"b":1}');
  // Applying a merged document replaces what the device holds, times included.
  assert.equal(s.evergreenSyncApply(s.evergreenSyncMerge(mine, theirs), { dirty: false, syncedAt: "2026-11-24T03:00:00.000Z" }), true);
  assert.equal(JSON.parse(memory.get("feeConsole.evergreen.labels.v1"))["P|A"].state, "redeeming"); assert.equal("at" in JSON.parse(memory.get("feeConsole.evergreen.labels.v1"))["P|A"], false);
  assert.deepEqual(plain(s.evergreenRedeems()), { "P|A": [{ id: "x", requested: "2026-11-10", cents: 999 }, { id: "z", requested: "2026-11-10" }] });
  assert.deepEqual(plain(s.evergreenSyncStamps()), { labels: { "P|A": 20, "P|B": 30, "P|D": 5, "P|E": 1 }, redeems: { "P|A": { x: 15, z: 5 } }, gone: { "P|A": { y: 25 }, "P|B": { k: 3 } }, dirty: false, syncedAt: "2026-11-24T03:00:00.000Z" });
  assert.equal(s.evergreenSyncText(s.evergreenSyncLocal()), s.evergreenSyncText(merged), "what was applied reads back as the same document");
});
test("another device's changes arrive with the authenticated read, and this device's unsent ones are flagged", async () => {
  const subtle = globalThis.crypto.subtle, pair = await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  const recipient = { schema: "r", algorithm: "X25519-HKDF-SHA256-AES256GCM", scopeId: "a".repeat(64), recipientId: "b".repeat(64), publicKey: Buffer.from(await subtle.exportKey("raw", pair.publicKey)).toString("base64url") };
  const { s, memory } = await syncBox({ "feeConsole.evergreen.labels.v1": { "P|A": { state: "hold" } }, "feeConsole.evergreen.sync.v1": { labels: { "P|A": 10 } } });
  const remote = { schema: "fee-console.evergreen-notes.v1", labels: { "P|A": { state: "partial", note: "手机上改的", at: 99 } }, redeems: { "P|A": { items: [{ id: "m1", requested: "2026-11-20", cents: 30000, at: 99 }], gone: {} } } };
  const file = { content: await s.evergreenNotesSeal(JSON.stringify(remote), recipient, "2026-11-24T03:00:00.000Z") };
  assert.equal(await s.evergreenSyncTake(file, pair.privateKey, recipient), true);
  assert.equal(s.evergreenLabels()["P|A"].state, "partial"); assert.deepEqual(plain(s.evergreenRedeems()), { "P|A": [{ id: "m1", requested: "2026-11-20", cents: 30000 }] });
  let stamps = plain(s.evergreenSyncStamps()); assert.equal(stamps.dirty, false); assert.match(stamps.syncedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(await s.evergreenSyncTake(file, pair.privateKey, recipient), false, "nothing new the second time");
  // A change made here after that is newer than the store: kept, and flagged to be sent.
  assert.equal(s.evergreenLabelSet("P|A", { state: "redeeming" }), true); assert.equal(await s.evergreenSyncTake(file, pair.privateKey, recipient), false);
  assert.equal(s.evergreenLabels()["P|A"].state, "redeeming"); assert.equal(s.evergreenSyncStamps().dirty, true);
  // No file yet, or one this device cannot open: nothing is lost, and what the device holds is flagged to be sent.
  const fresh = await syncBox({ "feeConsole.evergreen.labels.v1": { "P|Z": { state: "watch" } } });
  assert.equal(await fresh.s.evergreenSyncTake(undefined, pair.privateKey, recipient), false); assert.equal(fresh.s.evergreenLabels()["P|Z"].state, "watch"); assert.equal(fresh.s.evergreenSyncStamps().dirty, true);
  assert.equal(await fresh.s.evergreenSyncTake({ content: "{broken" }, pair.privateKey, recipient), false); assert.equal(fresh.s.evergreenLabels()["P|Z"].state, "watch");
  const empty = await syncBox(); assert.equal(await empty.s.evergreenSyncTake(undefined, pair.privateKey, recipient), false); assert.equal(empty.s.evergreenSyncStamps().dirty, false, "an empty device has nothing to send");
  assert.ok(s.evergreenSyncView({ dirty: true, syncedAt: "" }, "稍后自动同步").includes('data-evergreen-sync="pending">状态、备注和赎回登记有改动待同步（稍后自动同步）'));
  assert.ok(s.evergreenSyncView({ dirty: false, syncedAt: "2026-11-24T03:00:00.000Z" }, "").includes("已同步到你的私有存储（2026-11-24 11:00 香港时间）；加密保存，只有管理人设备能打开。"));
  assert.ok(s.evergreenSyncView({ dirty: false, syncedAt: "" }, "").includes("会自动同步到你的私有存储"));
});
test("the sync writes one file through the reviewed gate, never around the daily automatic publication", async () => {
  const { s } = await syncBox(), at = (h, m) => new Date(Date.UTC(2026, 10, 24, h - 8, m));
  // Hong Kong 07:45–09:00 and 22:40–23:15 are quiet.
  for (const [h, m, quiet] of [[7, 44, false], [7, 45, true], [8, 0, true], [8, 59, true], [9, 0, false], [12, 0, false], [22, 39, false], [22, 40, true], [22, 56, true], [23, 14, true], [23, 15, false], [0, 0, false]]) assert.equal(s.evergreenSyncQuiet(at(h, m)), quiet, h + ":" + m);
  assert.match(syncBlock, /if\(!ratioAuthorized\(\)\|\|EDIT\.draft\|\|EDIT\.pending\|\|_ledgerBusy\|\|_ratioRecipientWrite\|\|_ratioSnapshotWrite\)return 'later';\n  if\(evergreenSyncQuiet\(new Date\(\)\)\)return 'quiet';/);
  assert.match(syncBlock, /if\(!await verifyRatioCapabilityNow\(\)\)throw Error\('EVERGREEN_SYNC_REFUSED'\);check\(\);\n    const gist=ratioSnapshotGist\(await ghApi\('\/gists\/'\+gid\)\);check\(\);/);
  assert.match(syncBlock, /if\(registered===null\|\|ratioCore\.canonical\(ratioSnapshotParse\(registered\)\)!==ratioCore\.canonical\(manager\.recipient\)\)throw Error\('EVERGREEN_SYNC_REFUSED'\);/);
  assert.equal((syncBlock.match(/ghApi\(/g) || []).length, 2, "one read and one write");
  assert.match(syncBlock, /await ghApi\('\/gists\/'\+gid,\{method:'PATCH',body:JSON\.stringify\(\{files:\{\[EVERGREEN_NOTES_FILE\]:\{content:raw\}\}\}\),reviewedEvergreenNotes:op\}\);\}finally\{if\(_evergreenNotesWrite===op\)_evergreenNotesWrite=null;\}/);
  assert.match(html, /try\{evergreenSyncTake\(gist\.files\[EVERGREEN_NOTES_FILE\],manager\.privateKey,manager\.recipient\)\.catch\(\(\)=>\{\}\);\}catch\{\}/);
  assert.match(html, /if\(typeof evergreenSyncTouch==='function'\)evergreenSyncTouch\(\{labels:\[key\]\}\);/); assert.match(html, /evergreenSyncTouch\(\{redeem:\{key,before,after:evergreenRedeems\(\)\[key\]\|\|\[\]\}\}\);/);
  assert.match(html, /const EVERGREEN_NOTES_FILE='fee-console-evergreen-notes\.json'/);
});
test('the fund-marks sync may PATCH only its own file with the exact sealed text it registered, as a verified manager with no ledger work open',async()=>{
  const vm=await import('node:vm'),unifiedUiSource=html,a=unifiedUiSource.indexOf('async function ghApi('),b=unifiedUiSource.indexOf('\n}',a)+2,raw='{"syntheticSealedNotes":true}',gid='0'.repeat(32),op={gid,token:'invented-token',epoch:1,raw};
  let calls=0,authorized=true;const values={gid,tok:'invented-token'},ctx={_ledgerBusy:false,_draftBlocked:false,EDIT:{},_fundRemoteWrite:null,_legacyMigrationPending:null,_ratioRecipientWrite:null,_ratioSnapshotWrite:null,_evergreenNotesWrite:op,_sourceEpoch:1,RATIO_RECIPIENT_FILE:'fee-console-ratio-recipient.json',RATIO_SNAPSHOT_FILE:'fee-console-ratio-snapshot.json',EVERGREEN_NOTES_FILE:'fee-console-evergreen-notes.json',ratioAuthorized:()=>authorized,managerDocumentsAuthorized:()=>true,cfg:k=>values[k]||'',K:{gid:'gid',tok:'tok'},Object,JSON,Error,String,Boolean,fetch:async(url,o)=>{calls++;assert.equal(url,'https://api.github.com/gists/'+gid);assert.equal(o.reviewedEvergreenNotes,undefined);assert.deepEqual(Object.keys(JSON.parse(o.body).files),['fee-console-evergreen-notes.json']);return {ok:true,status:200,json:async()=>({})};}};
  vm.createContext(ctx);vm.runInContext(unifiedUiSource.slice(a,b)+'\nthis.run=ghApi;',ctx);
  const body=JSON.stringify({files:{'fee-console-evergreen-notes.json':{content:raw}}}),file=name=>JSON.stringify({files:{[name]:{content:raw}}});
  await ctx.run('/gists/'+gid,{method:'PATCH',body,reviewedEvergreenNotes:op});assert.equal(calls,1);
  for(const opt of [{method:'PATCH',body},{method:'PATCH',body,reviewedEvergreenNotes:{...op}},{method:'PATCH',body:file('data.json'),reviewedEvergreenNotes:op},{method:'PATCH',body:file('fee-console-ratio-snapshot.json'),reviewedEvergreenNotes:op},{method:'PATCH',body:file('fee-console-evergreen-pack.json'),reviewedEvergreenNotes:op},
    {method:'PATCH',body:JSON.stringify({files:{'fee-console-evergreen-notes.json':{content:raw},'data.json':{content:raw}}}),reviewedEvergreenNotes:op},{method:'PATCH',body:JSON.stringify({files:{'fee-console-evergreen-notes.json':{content:raw+' '}}}),reviewedEvergreenNotes:op},{method:'PATCH',body,headers:{},reviewedEvergreenNotes:op},{method:'DELETE',body,reviewedEvergreenNotes:op},{method:'POST',body,reviewedEvergreenNotes:op},
    {method:'PATCH',body,reviewedRatioSnapshot:op},{method:'PATCH',body,reviewedFund:op}])await assert.rejects(ctx.run('/gists/'+gid,opt));
  await assert.rejects(ctx.run('/gists/'+'1'.repeat(32),{method:'PATCH',body,reviewedEvergreenNotes:op}));
  for(const change of [()=>{ctx.EDIT.draft={};},()=>{ctx.EDIT.pending={};},()=>{ctx._ledgerBusy=true;},()=>{authorized=false;},()=>{ctx._sourceEpoch=2;},()=>{values.tok='another-token';},()=>{ctx._evergreenNotesWrite=null;}]){
    ctx.EDIT={};ctx._ledgerBusy=false;authorized=true;ctx._sourceEpoch=1;values.tok='invented-token';ctx._evergreenNotesWrite=op;change();await assert.rejects(ctx.run('/gists/'+gid,{method:'PATCH',body,reviewedEvergreenNotes:op}));}
  assert.equal(calls,1);
});
test("two manager devices sharing one private store settle on the same marks, and nothing is written when it must not be", async () => {
  const vm = await import("node:vm"), subtle = globalThis.crypto.subtle, pair = await subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  const recipient = { schema: "r", algorithm: "X25519-HKDF-SHA256-AES256GCM", scopeId: "a".repeat(64), recipientId: "b".repeat(64), publicKey: Buffer.from(await subtle.exportKey("raw", pair.publicKey)).toString("base64url") };
  const gist = { files: { "fee-console-ratio-recipient.json": { content: JSON.stringify(recipient) } } }, log = [];
  let hour = 12, clock = Date.UTC(2026, 10, 24, 4, 0, 0);
  class At extends Date { constructor(...a) { if (a.length) super(...a); else super(Date.UTC(2026, 10, 24, hour - 8, 0, 0)); } static now() { return clock += 1000; } }
  const device = async () => {
    const memory = new Map(), box = { URL, TextEncoder, TextDecoder, Uint8Array, crypto: globalThis.crypto, Date: At, store: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); } }, todayStr: () => "2026-11-24",
      EDIT: {}, _ledgerBusy: false, _ratioRecipientWrite: null, _ratioSnapshotWrite: null, _sourceEpoch: 1, authorized: true, K: { gid: "gid", key: "key", tok: "tok" }, cfg: k => ({ gid: "0".repeat(32), key: "k", tok: "t" })[k],
      RATIO_RECIPIENT_FILE: "fee-console-ratio-recipient.json", ratioIdentity: () => "owner", verifyRatioCapabilityNow: async () => true, ratioSnapshotGist: g => g, ratioSnapshotFile: (g, n) => g.files?.[n]?.content ?? null, ratioSnapshotParse: JSON.parse,
      ratioCore: { deriveSnapshotManager: async () => ({ privateKey: pair.privateKey, recipient }), canonical: v => JSON.stringify(v) } };
    box.ratioAuthorized = () => box.authorized;
    box.ghApi = async (path, opt = {}) => { assert.equal(path, "/gists/" + "0".repeat(32)); log.push(opt.method || "GET");
      if (opt.method === "PATCH") { assert.equal(opt.reviewedEvergreenNotes, box.registered()); const files = JSON.parse(opt.body).files; assert.deepEqual(Object.keys(files), ["fee-console-evergreen-notes.json"]); gist.files["fee-console-evergreen-notes.json"] = { content: files["fee-console-evergreen-notes.json"].content }; return {}; }
      return JSON.parse(JSON.stringify(gist)); };
    vm.createContext(box);
    vm.runInContext(profileBlock + "\n" + calendarBlock + "\n" + redeemBlock + "\n" + evergreenBlock + "\n" + remoteBlockForSync + "\n" + syncBlock + ";globalThis.registered=()=>_evergreenNotesWrite;globalThis.d={evergreenSyncPush,evergreenSyncTake,evergreenLabelSet,evergreenRedeemSave,evergreenLabels,evergreenRedeems,evergreenSyncStamps,evergreenSyncLocal,evergreenSyncText};", box);
    return { box, d: box.d, take: () => box.d.evergreenSyncTake(gist.files["fee-console-evergreen-notes.json"], pair.privateKey, recipient) };
  };
  const phone = await device(), laptop = await device();
  // Nothing to say and nothing stored: a read, no write.
  assert.equal(await laptop.d.evergreenSyncPush(), "done"); assert.deepEqual(log, ["GET"]); assert.equal("fee-console-evergreen-notes.json" in gist.files, false);
  phone.d.evergreenLabelSet("P|A", { state: "partial", note: "先赎一半" }); phone.d.evergreenRedeemSave("P|A", [{ id: "p1", requested: "2026-11-10", cents: 5000000 }]);
  // Refused without touching the network: ledger work open, another write under way, not a verified manager, or the quiet hours.
  for (const [set, unset, want] of [[b => { b.EDIT.draft = {}; }, b => { b.EDIT = {}; }, "later"], [b => { b._ledgerBusy = true; }, b => { b._ledgerBusy = false; }, "later"], [b => { b._ratioSnapshotWrite = {}; }, b => { b._ratioSnapshotWrite = null; }, "later"], [b => { b.authorized = false; }, b => { b.authorized = true; }, "later"], [() => { hour = 8; }, () => { hour = 12; }, "quiet"], [() => { hour = 23; }, () => { hour = 12; }, "quiet"]]) {
    set(phone.box); assert.equal(await phone.d.evergreenSyncPush(), want); unset(phone.box); }
  assert.deepEqual(log, ["GET"]); assert.equal(phone.d.evergreenSyncStamps().dirty, true);
  assert.equal(await phone.d.evergreenSyncPush(), "done"); assert.deepEqual(log, ["GET", "GET", "PATCH"]); assert.equal(phone.d.evergreenSyncStamps().dirty, false); assert.equal(phone.box.registered(), null);
  const stored = gist.files["fee-console-evergreen-notes.json"].content; for (const secret of ["P|A", "先赎一半", "5000000", "partial"]) assert.equal(stored.includes(secret), false);
  assert.equal(await phone.d.evergreenSyncPush(), "done"); assert.deepEqual(log.slice(3), ["GET"], "already stored: no second write"); assert.equal(gist.files["fee-console-evergreen-notes.json"].content, stored);
  // The laptop opens the page: the phone's marks arrive. It then changes one thing and deletes nothing.
  assert.equal(await laptop.take(), true); assert.equal(laptop.d.evergreenLabels()["P|A"].note, "先赎一半"); assert.deepEqual(plain(laptop.d.evergreenRedeems()), { "P|A": [{ id: "p1", requested: "2026-11-10", cents: 5000000 }] }); assert.equal(laptop.d.evergreenSyncStamps().dirty, false);
  laptop.d.evergreenRedeemSave("P|A", [{ id: "p1", requested: "2026-11-10", cents: 5000000, cashBy: "2027-02-03" }]); laptop.d.evergreenLabelSet("P|B", { state: "watch" });
  // Meanwhile the phone adds a second request and changes its note; neither device has seen the other's change.
  phone.d.evergreenRedeemSave("P|A", [{ id: "p1", requested: "2026-11-10", cents: 5000000 }, { id: "p2", requested: "2026-11-20", cents: 100000 }]); phone.d.evergreenLabelSet("P|A", { note: "两笔" });
  assert.equal(await laptop.d.evergreenSyncPush(), "done"); assert.equal(await phone.d.evergreenSyncPush(), "done"); assert.equal(await laptop.take(), true);
  const want = { "P|A": [{ id: "p1", requested: "2026-11-10", cashBy: "2027-02-03", cents: 5000000 }, { id: "p2", requested: "2026-11-20", cents: 100000 }] };
  for (const x of [phone, laptop]) { assert.deepEqual(plain(x.d.evergreenRedeems()), want); assert.equal(x.d.evergreenLabels()["P|A"].note, "两笔"); assert.equal(x.d.evergreenLabels()["P|B"].state, "watch"); }
  assert.equal(phone.d.evergreenSyncText(phone.d.evergreenSyncLocal()), laptop.d.evergreenSyncText(laptop.d.evergreenSyncLocal()));
  // A deletion on one device removes the request on the other and does not come back.
  laptop.d.evergreenRedeemSave("P|A", [want["P|A"][0]]); assert.equal(await laptop.d.evergreenSyncPush(), "done"); assert.equal(await phone.take(), true); assert.deepEqual(plain(phone.d.evergreenRedeems()["P|A"].map(r => r.id)), ["p1"]);
  assert.equal(await phone.d.evergreenSyncPush(), "done"); assert.equal(await laptop.take(), false); assert.deepEqual(plain(laptop.d.evergreenRedeems()["P|A"].map(r => r.id)), ["p1"]);
  // A failed write leaves the marks on the device, still flagged.
  phone.d.evergreenLabelSet("P|C", { state: "hold" }); phone.box.ghApi = async () => { throw Error("offline"); };
  assert.equal(await phone.d.evergreenSyncPush(), "failed"); assert.equal(phone.d.evergreenLabels()["P|C"].state, "hold"); assert.equal(phone.d.evergreenSyncStamps().dirty, true); assert.equal(phone.box.registered(), null);
});

test('a PE/VC exit is shared among the classes below their reference target, in proportion to the shortfall',async()=>{
  const fs=await import('node:fs'),vm=await import('node:vm');
  const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8'),box={};vm.createContext(box);
  vm.runInContext("const esc=v=>String(v??'').replace(/[&<>\"']/g,c=>'&#'+c.charCodeAt(0)+';');const usd=(v,d=2)=>(v<0?'-$':'$')+Math.abs(Number(v)).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});",box);
  vm.runInContext(html.slice(html.indexOf('/* pe-exit:start */'),html.indexOf('/* pe-exit:end */'))+';globalThis.P=peExitPlan;globalThis.V=peExitView;globalThis.S=peExitShare;',box);
  // Synthetic: total 1,000.00. PE/VC 400 (target 0); A 100 of 300 (short 200); B 250 of 300 (short 50); C 250 of 200 (over); D 0 of 200 (short 200).
  const rows=[['PE/VC',40000,0],['A',10000,30],['B',25000,30],['C',25000,20],['D',0,20]],plan=box.P(rows,9000),by=Object.fromEntries(plan.parts.map(p=>[p.label,p]));
  // 90.00 over shortfalls of 200 : 50 : 200 is 40 : 10 : 40. The class above its target takes nothing.
  assert.deepEqual(plan.parts.map(p=>[p.label,p.add]),[['A',4000],['B',1000],['C',0],['D',4000]]);
  assert.deepEqual([plan.total,plan.exit,plan.placed,plan.unplaced,plan.from.before,plan.from.after],[100000,9000,9000,0,40000,31000]);
  const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-9,x+' vs '+y);near(by.A.beforePct,10);near(by.A.afterPct,14);near(plan.from.afterPct,31);assert.equal(by.C.afterPct,by.C.beforePct);
  // The whole holding fills every shortfall exactly (the shortfalls are what PE/VC and the class above target hold beyond target, so PE/VC alone never overfills).
  const all=box.P(rows,Number.MAX_SAFE_INTEGER);assert.equal(all.exit,40000);assert.equal(all.parts.reduce((n,p)=>n+p.add,0),40000);assert.ok(all.parts.every(p=>p.add<=p.gap));assert.equal(all.unplaced,0);
  // A class below zero (a loan beyond the cash held) is simply further below its target; a total that is not positive has no plan.
  const debt=box.P([['PE/VC',40000,0],['A',70000,60],['Cash',-10000,40]],Number.MAX_SAFE_INTEGER),cash=debt.parts.find(p=>p.label==='Cash');
  assert.deepEqual([debt.total,cash.gap,cash.add,debt.parts.find(p=>p.label==='A').add],[100000,50000,40000,0]);assert.ok(cash.beforePct<0&&cash.afterPct>0);
  assert.equal(box.P([['PE/VC',100,0],['Cash',-100,100]],50),null);
  // Cents are never lost or invented: an amount that does not divide evenly still adds up, and no class passes its shortfall.
  for(const x of [1,2,3,7,3333,39999]){const q=box.P(rows,x);assert.equal(q.parts.reduce((n,p)=>n+p.add,0),x);assert.ok(q.parts.every(p=>Number.isInteger(p.add)&&p.add>=0&&p.add<=p.gap));}
  assert.equal(box.P(rows,-5).exit,0);assert.equal(box.P(rows,0).parts.every(p=>p.add===0),true);
  // With every other class at or above target there is nowhere to place it, and the plan says so instead of guessing.
  const full=box.P([['PE/VC',10000,10],['A',60000,60],['B',30000,30]],5000);assert.deepEqual([full.placed,full.unplaced],[0,5000]);assert.match(box.V(full),/没有低于参考目标的类别/);assert.match(box.V(full),/超出各类缺口，未分配/);
  // No plan without a PE/VC holding, with targets that do not total 100, or with malformed rows.
  for(const bad of [null,[],[['A',1,50],['B',1,50]],[['PE/VC',0,0],['A',100,100]],[['PE/VC',100,0],['A',100,90]],[['PE/VC',1.5,0],['A',100,100]],[['PE/VC',100,0],['',100,100]],[['PE/VC',100,0],['A',-100,100]],[['PE/VC',100,0],['A',-101,100]]])assert.equal(box.P(bad,10),null);
  // The view: an amount field, the share buttons, one line per class that receives, the classes that do not, and what is left.
  const view=box.V(plan),text=view.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
  assert.match(view,/<input id="peExitAmount" type="text" inputmode="numeric" autocomplete="off" value="90"/);assert.doesNotMatch(view,/type="range"/);
  assert.match(text,/A 10\.0% → 14\.0%／目标 30% \+\$40 /);assert.match(text,/D 0\.0% → 4\.0%／目标 20% \+\$40 /);assert.doesNotMatch(text,/C \d/);
  assert.match(text,/不分配：C（已达到或高于参考目标）。/);assert.match(text,/PE\/VC 剩余 40\.0% → 31\.0%／目标 0% \$310 /);assert.match(text,/PE\/VC 现有 \$400，输入超过这个数按全部计。/);assert.match(text,/不是买卖建议/);
  // A share button is marked only when the amount is exactly that share of the holding.
  assert.equal(box.S(plan),null);assert.equal((view.match(/aria-pressed/g)||[]).length,0);
  // Owner 2026-11-28: the buttons are 1%, 3%, 5% and 10% of the holding, and the tool opens at 3%.
  const three=box.P(rows,1200);assert.equal(box.S(three),3);assert.match(box.V(three),/data-pe-exit-share="3" aria-pressed="true"/);assert.equal((box.V(three).match(/aria-pressed/g)||[]).length,1);
  assert.deepEqual([...box.V(three).matchAll(/data-pe-exit-share="(\d+)"[^>]*>([^<]+)</g)].map(m=>[m[1],m[2]]),[['1','1%'],['3','3%'],['5','5%'],['10','10%']]);
  assert.equal(box.S(box.P(rows,4000)),10);assert.equal(box.S(box.P(rows,10000)),null);assert.equal(box.S(all),null);
  assert.match(html,/const PE_EXIT_SHARES=\[1,3,5,10\],PE_EXIT_DEFAULT=3;/);assert.match(html,/peExitView\(peExitPlan\(rows,Math\.round\(full\.from\.before\*PE_EXIT_DEFAULT\/100\)\)\)/);
  // Nothing entered is a prompt, not a list of classes that "receive nothing".
  const zero=box.V(box.P(rows,0));assert.match(zero,/点一个比例，或输入退出金额/);assert.doesNotMatch(zero,/不分配：|没有低于参考目标的类别|PE\/VC 剩余/);
  // The tool is its own full-width block: the code that turns the card's plain DIVs into tiles leaves it alone.
  assert.match(html,/!n\.classList\.contains\('ratio-total-summary'\)&&!n\.classList\.contains\('ratio-exit-plan'\)&&!n\.classList\.contains\('ratio-month-switch'\)\)\)\{\n    item\.classList\.add\('kpi'\);/);
  // Wiring: the renderer hands over labels, cent values and targets only; the page mounts the calculator once and stores nothing.
  assert.match(html,/const exitPlanData=asset&&assetGaps&&asset\.groups\.some\(g=>g\.name==='PE\/VC'&&g\.valueCents>0\)/);assert.match(html,/if\(typeof peExitMount==='function'\)peExitMount\(root\);/);
  const blockText=html.slice(html.indexOf('/* pe-exit:start */'),html.indexOf('/* pe-exit:end */'));assert.doesNotMatch(blockText,/localStorage|fetch\(|sessionStorage/);
  // pe-exit-fold:v1 (owner request 2026-12-02) — rarely needed, so the whole calculator is one folded line, closed to start.
  const folded=box.V(box.P(rows,1200));assert.match(folded,/^<details class="pe-exit-fold"><summary><span>PE\/VC 退出后，钱分到哪<\/span><b>演算<\/b><\/summary>/);assert.match(folded,/<\/details><\/details>$/);assert.doesNotMatch(folded,/<details[^>]* open/);
});

// pevc-desk:v1 (owner request 2026-12-09) — the PE/VC funds' money paid in and back, their multiples and rate, and four
// views. Every figure here is made up.
test("pevc-desk:v1 — PE/VC paid in, back, multiples, rate and four views", async () => {
  const vm = await import("node:vm");
  const block = html.slice(html.indexOf("/* pevc-desk:v1:start */"), html.indexOf("/* pevc-desk:v1:end */"));
  assert.ok(block.length > 3000, "index.html carries the pevc-desk block");
  assert.doesNotMatch(block, /fetch\(|ghApi|localStorage|XMLHttpRequest|publish|gist|innerHTML/i, "the block only reads what the pack left and draws it");
  const box = {}; vm.createContext(box);
  vm.runInContext(block + ";globalThis.p={pevcClean,pevcModel,pevcView,pevcXirr,pevcWan,pevcCompareModel};", box);
  const p = box.p;
  const raw = { asOf: "2026-12-09", funds: [
    { key: "A", name: "2018-01-Alpha<b>", account: "ACC", flows: [["2018-01-10", 10000000, "c"], ["2022-06-30", 6000000, "d"], ["2024-06-30", 5000000, "r"], ["2025-01-01", -5, "d"], ["bad", 1, "c"], ["2025-02-01", 100, "x"]], nav: [["2025-12-31", 4000000], ["2018-01-10", 10000000], ["2023-12-01", 9000000]] },
    { key: "B", name: "2023-05-Beta", said: " 明年上半年<i>分配 ", saidOn: "2026-12-04", flows: [["2023-05-01", 5000000, "c"], ["2024-05-01", 5000000, "c"]], nav: [["2024-05-01", 10000000], ["2026-06-30", 12000000]] },
    { key: "C", name: "EB-5", kind: "fixed", said: "到期还本", saidOn: "bad", flows: [["2024-01-25", 8950000, "c"]], nav: [["2024-01-25", 8000000]] },
    { key: "D", name: "no calls", flows: [["2024-01-01", 100, "d"]], nav: [] },
    { key: "A", name: "duplicate", flows: [["2020-01-01", 1, "c"]] }] };
  const data = p.pevcClean(raw);
  assert.deepEqual(plain(data.funds.map(f => f.key)), ["A", "B", "C"]); assert.equal(data.funds[0].name, "2018-01-Alphab");
  assert.equal(data.funds[0].flows.length, 3); assert.deepEqual(plain(data.funds[0].nav.map(x => x[0])), ["2018-01-10", "2023-12-01", "2025-12-31"], "sorted by day");
  assert.equal(p.pevcClean({ asOf: "x", funds: [] }), null); assert.equal(p.pevcClean([]), null); assert.equal(p.pevcClean({ asOf: "2026-12-09", funds: [] }), null);
  // The rate: 100 in and 121 back two years later is 10% a year; all in, or all out, has none.
  assert.ok(Math.abs(p.pevcXirr([["2020-01-01", -10000], ["2022-01-01", 12100]]) - 0.1) < 0.002); assert.equal(p.pevcXirr([["2020-01-01", -1]]), null);
  const m = p.pevcModel(data, "2026-12-09");
  assert.deepEqual([m.paid, m.back, m.nav], [28950000, 11000000, 24000000]);
  const [a, b, c] = m.funds; assert.ok(Math.abs(a.dpi - 1.1) < 1e-9 && Math.abs(a.tvpi - 1.5) < 1e-9 && Math.abs(b.tvpi - 1.2) < 1e-9 && b.dpi === 0);
  assert.equal(a.short, "Alphab"); assert.equal(c.short, "EB-5"); assert.equal(a.end, "2025-12-31", "the value counts on the day it was read");
  assert.deepEqual(plain(m.returned), ["Alphab"]); assert.deepEqual([m.some, m.none], [0, 2]); assert.equal(m.look, null, "no list, nothing expected");
  assert.deepEqual(plain(m.years.map(r => [r.y, r.calls, r.back])), [["2018", 10000000, 0], ["2019", 0, 0], ["2020", 0, 0], ["2021", 0, 0], ["2022", 0, 6000000], ["2023", 5000000, 0], ["2024", 13950000, 5000000], ["2025", 0, 0], ["2026", 0, 0]]);
  // pevc-rate:v1 — without the index line every fund is counted to the latest day any of them has; with it, the funds page
  // shows the comparison's own rates; a value read on the day of the only call is no change, not a near-total loss.
  assert.equal(m.rateOn, "2026-06-30"); assert.ok(Math.abs(a.irr - p.pevcXirr([["2018-01-10", -10000000], ["2022-06-30", 6000000], ["2024-06-30", 5000000], ["2026-06-30", 4000000]])) < 1e-12);
  assert.equal(p.pevcXirr([["2020-03-01", -100], ["2020-03-01", 100]]), null);
  const lined = p.pevcClean({ ...raw, bench: [["2017-12-31", 1000000], ["2024-12-31", 1800000], ["2026-12-04", 2000000]], funds: [...raw.funds.slice(0, 3), { key: "E", name: "still at cost", flows: [["2020-03-01", 7000000, "c"]], nav: [["2020-03-01", 7000000]] }, { key: "F", name: "after the line", flows: [["2026-12-08", 5000000, "c"]], nav: [["2026-12-08", 5000000]] }] });
  const one = p.pevcModel(lined, "2026-12-09"), two = p.pevcCompareModel(lined);
  assert.equal(one.irr, two.own); assert.equal(one.rateOn, "2026-12-04"); for (const f of two.funds) assert.equal(one.funds.find(x => x.key === f.key).irr, f.own);
  assert.ok(Math.abs(one.funds.find(x => x.key === "E").irr) < 1e-9); assert.equal(one.funds.find(x => x.key === "F").irr, null);
  assert.ok(p.pevcView(one, { tab: "funds" }).includes("都算到 2026-12-04，和「业绩对照」是同一个数") && !p.pevcView(one, { tab: "funds" }).includes("-99.0%"));
  // A rate that rounds to nothing has no sign; any other loss keeps its own.
  const rated = irr => p.pevcView({ ...one, funds: one.funds.map(f => f.key === "E" ? { ...f, irr } : f) }, { tab: "funds" });
  assert.ok(rated(-0.0004).includes("年化 0.0%") && !rated(-0.0004).includes("-0.0%") && rated(-0.0123).includes("年化 -1.2%"));
  const noteCode = html.slice(html.indexOf("function pevcRateNoteMount(root){"), html.indexOf("function peExitMount(root){")), items = [1, 2, 3, 4, 5], title = { textContent: "" };
  const list = { children: items, querySelector: () => items.find(x => x.className) || null, append: x => items.push(x) }, root = { querySelector: () => ({ querySelector: x => x === "ol" ? list : title }) };
  const noteBox = { document: { createElement: () => ({}) }, pevcStored: () => 1, pevcCompareModel: () => null }; vm.createContext(noteBox); vm.runInContext(noteCode, noteBox);
  noteBox.pevcRateNoteMount(root); assert.equal(items.length, 5, "no figures, no line");
  noteBox.pevcCompareModel = () => ({ own: 0.1234, end: "2030-01-31" }); noteBox.pevcRateNoteMount(root); noteBox.pevcRateNoteMount(root);
  assert.equal(items.length, 6); assert.equal(title.textContent, "收益率怎么读（6 条）"); assert.ok(items[5].textContent.includes("按现金流算约 12.3%（截至 2030-01-31）") && items[5].textContent.endsWith("差在派回来的钱：Sharesight 当它一直放着、不再增值，按现金流则从派回那天起不再计。"));
  assert.ok(html.includes("if(typeof pevcRateNoteMount==='function')pevcRateNoteMount(root);"));
  // Four views, one at a time; nothing it was given is drawn unescaped.
  assert.ok(p.pevcView(null).includes("还没有 PE/VC 的出资与分配资料"));
  // Without a list of holdings: the years gone by as they were, nothing about the months ahead, and no pace to choose.
  const pace0 = p.pevcView(m, { tab: "pace" });
  assert.ok(pace0.includes('<div class="ratio-gap-trend pevc-trend">') && (pace0.match(/data-trend-words=/g) || []).length === 8 && (pace0.match(/<rect class="up" x="[\d.]+" y="[\d.]+" width="[\d.]+" height="[\d.]+" rx="2"/g) || []).length === 8, "eight years; the one just begun has no money in it yet");
  assert.ok(!/data-pevc-how|class="sure"|class="may"|预测（|回本第|年回本/.test(pace0) && pace0.includes("<b>未来 12 个月</b>：还没有公司资料，先不估。还差 18 万回本。"));
  assert.ok(pace0.includes("<span>已收回</span><b>11 万</b>") && pace0.includes("<span>现值</span><b>24 万</b>") && pace0.includes("DPI 0.38x · TVPI 1.21x") && pace0.includes('data-pevc-tab="pace" aria-pressed="true">节奏</button>'));
  const funds = p.pevcView(m, { tab: "funds", open: new Set(["B"]) });
  assert.equal((funds.match(/<details class="pevc-fund"/g) || []).length, 3); assert.ok(funds.includes('data-pevc-fund="B" open>') && !funds.includes('data-pevc-fund="A" open'));
  assert.ok(funds.indexOf('data-pevc-fund="A"') < funds.indexOf('data-pevc-fund="B"') && funds.indexOf('data-pevc-fund="B"') < funds.indexOf('data-pevc-fund="C"'), "by year of first call");
  assert.ok(funds.includes("<b>1.50x</b>") && !funds.includes("未来 12 个月约") && funds.includes("<span>本金返还</span>") && funds.includes("+USD 50,000"));
  const byMultiple = p.pevcView(m, { tab: "funds", sort: "tvpi" }); assert.ok(byMultiple.indexOf('data-pevc-fund="A"') < byMultiple.indexOf('data-pevc-fund="B"') && byMultiple.includes('data-pevc-sort="tvpi" aria-pressed="true"'));
  const fore = p.pevcView(m, { tab: "forecast" });
  assert.ok(fore.includes("还没有每只基金的公司资料") && !fore.includes("<table") && !fore.includes("怎么算的"));
  // pevc-said:v1 — the manager's own line about money coming back: cleaned, dated when the date is one, shown with the fund.
  assert.ok(!Object.hasOwn(data.funds[0], "said") && data.funds[1].said === "明年上半年i分配" && data.funds[1].saidOn === "2026-12-04" && data.funds[2].saidOn === "");
  assert.equal((funds.match(/class="pevc-line pevc-said"/g) || []).length, 2); assert.ok(funds.includes('<p class="pevc-line pevc-said"><b>管理人口径</b>（2026-12-04）：明年上半年i分配</p>') && funds.includes("<b>管理人口径</b>：到期还本</p>"));
  const log = p.pevcView(m, { tab: "log", year: null });
  assert.ok(log.includes('data-pevc-year="2024" open>') && !log.includes('data-pevc-year="2022" open') && log.indexOf('"2024"') < log.indexOf('"2018"'));
  assert.ok(!p.pevcView(m, { tab: "log", year: "" }).includes(" open>"), "a year closed by hand stays closed");
  // The pack carries the figures in; they replace the last reading whole, and the page says they arrived.
  const memory = new Map(), store = { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); }, removeItem: k => { memory.delete(k); } };
  const pbox = { store, todayStr: () => "2026-12-09", URL }; vm.createContext(pbox);
  vm.runInContext(profileBlock + "\n" + calendarBlock + "\n" + block + "\n" + evergreenBlock + ";globalThis.q={evergreenPackRead,evergreenPackApply,pevcStored,pevcDesk};", pbox);
  const text = JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [], pevc: raw });
  assert.equal(pbox.q.evergreenPackRead(text).pevc.funds.length, 3);
  assert.equal(pbox.q.evergreenPackApply(text), "已导入 PE/VC 出资与分配 3 只。");
  assert.equal(pbox.q.pevcStored().funds.length, 3); assert.ok(pbox.q.pevcDesk("2026-12-09").includes('<div class="pevc">'));
  assert.equal(pbox.q.evergreenPackApply(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [] })), "文本里没有可导入的内容。"); assert.equal(pbox.q.pevcStored().funds.length, 3, "a pack without the figures leaves them");
  assert.equal(pbox.q.evergreenPackRead(JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [], pevc: { asOf: "2026-12-09", funds: [{ key: "X", name: "x", flows: [] }] } })).pevc, null);
});
// pevc-look:v1 (owner request 2027-01-01) — the funds read down to what they hold: five steps towards cash, and what may come
// back within twelve months. Every name and figure here is made up.
const lookBox = async () => {
  const vm = await import("node:vm"), block = html.slice(html.indexOf("/* pevc-desk:v1:start */"), html.indexOf("/* future-cash:v1:end */")), box = {}; vm.createContext(box);
  vm.runInContext(block + ";globalThis.p={pevcClean,pevcModel,pevcView,pevcPriced,pevcNear,pevcSpan,futureCashModel,futureCashView,PEVC_STEPS};", box);
  return box.p;
};
const W = 1e6, lookRaw = () => ({ asOf: "2030-01-05", funds: [
  { key: "A", name: "2022-03-Alpha", flows: [["2022-03-01", 500 * W, "c"], ["2027-06-30", 15 * W, "d"], ["2029-06-30", 120 * W, "d"], ["2030-01-01", 7 * W, "d"], ["2030-01-08", 30 * W, "d"]], nav: [["2029-12-31", 600 * W]] },
  { key: "B", name: "2023-05-Beta", flows: [["2023-05-01", 300 * W, "c"], ["2028-05-01", 20 * W, "i"]], nav: [["2029-12-31", 200 * W]] },
  { key: "C", name: "2024-01-Gamma", flows: [["2024-01-01", 100 * W, "c"]], nav: [["2029-12-31", 100 * W]] },
  { key: "Z", name: "2024-02-Zero", flows: [["2024-02-01", 100 * W, "c"]], nav: [["2029-12-31", 0]] }],
  look: { on: "2030-01-01", priced: "2029-12-31", range: [40 * W, 160 * W], test: { year: "2029", est: 90 * W, old: 50 * W }, notes: [["Acme", "2029 年 11 月已卖出"], ["bad"], 5], when: [["2030-02", "Acme 2 月分"], ["2030-13-1", "坏日期"]],
    funds: [{ key: "A", short: "甲", on: "2029-09-30", rows: [["其余", 5, null, 8 * W, "没有计划"], ["Crux", 4, 100 * W, 10 * W, "要上市"], ["Bolt", 2, 40 * W, 20 * W, "已上市"], ["Acme", 1, 60 * W, 42 * W, "已卖出"]] },
      { key: "B", short: "乙", on: "2029-06-30", rows: [["Dune、Echo 等", 3, null, 20 * W, "每季派钱"]] }] } });
const wholeDay = d => '<span class="whole-day">' + d + "</span>"; // a day is never broken over two lines
test("pevc-look:v1 — every fund's value stands on one of five steps, and only the twelve months ahead are estimated", async () => {
  const p = await lookBox(), today = "2030-01-10", raw = lookRaw(), data = p.pevcClean(raw), m = p.pevcModel(data, today), L = m.look, sum = (l, k) => l.reduce((n, x) => n + x[k], 0);
  // The steps add up to what the funds are worth, whatever the list names: the row without a share is what is left, and a fund without a list stands on the last step.
  assert.deepEqual(plain(L.steps.map(s => [s.nav / W, s.soon / W])), [[60, 42], [40, 20], [200, 20], [100, 10], [500, 8]]); assert.equal(sum(L.steps, "nav"), m.nav); assert.deepEqual(plain(L.blank), ["Gamma"]);
  assert.deepEqual([L.est / W, L.got / W, L.rest / W], [100, 30, 70], "what came back after the list's own day is taken off; what came that day was known to it"); assert.deepEqual([L.from, L.to, L.days], ["2029-06-30", "2029-09-30", 9]);
  assert.deepEqual(plain(L.own.A.rows.map(r => [r.name, r.step, r.nav / W, r.soon / W])), [["Acme", 1, 60, 42], ["Bolt", 2, 40, 20], ["Crux", 4, 100, 10], ["其余", 5, 400, 8]], "nearest to cash first"); assert.equal(L.own.A.soon / W, 80); assert.ok(!Object.hasOwn(L.own, "Z") && !Object.hasOwn(L.own, "C"));
  // A list that names more than the fund is now worth is scaled down to it, and still adds up to the cent.
  for (const worth of [100 * W, 33333333, 1]) { const less = lookRaw(); less.funds[0].nav = [["2029-12-31", worth]]; const own = p.pevcModel(p.pevcClean(less), today).look.own.A; assert.equal(sum(own.rows, "nav"), worth); assert.ok(own.rows.every(r => r.nav >= 0 && r.soon >= 0 && r.soon <= r.nav), String(worth)); assert.equal(own.soon, sum(own.rows, "soon")); }
  assert.equal(p.pevcModel(p.pevcClean((() => { const less = lookRaw(); less.funds[0].nav = [["2029-12-31", 100 * W]]; return less; })()), today).look.own.A.rows[0].nav, 30 * W, "60 of 200 named, now worth 100");
  // One holding in several funds is one line, the largest fund first; the longer sentence wins over the fund's own few words, else the largest fund's.
  const two = lookRaw(); two.look.funds[1].rows = [["Crux", 4, 150 * W, 30 * W, "大的那只说的"], ["Dune、Echo 等", 3, null, 2 * W, ""]];
  const crux = p.pevcModel(p.pevcClean(two), today).look.steps[3].rows; assert.deepEqual(plain(crux.map(r => [r.name, r.nav / W, r.soon / W, r.note, r.funds.map(x => x[0])])), [["Crux", 250, 40, "大的那只说的", ["乙", "甲"]]]); assert.equal(L.steps[0].rows[0].note, "2029 年 11 月已卖出"); assert.equal(L.steps[2].rows[0].name, "乙", "a fund that pays out every quarter stands under its own name");
  // A list out of shape is no list: the fund goes to the last step and is named; without a day, or a year old, nothing is estimated at all.
  const A = raw.look.funds[0].rows, broken = [A.slice(1), [...A, ["再一行", 5, null, 0, ""]], [["Acme", 0, 1, 1, ""], A[0]], [["Acme", 6, 1, 1, ""], A[0]], [["Acme", 1.5, 1, 1, ""], A[0]], [["Acme", 1, -1, 1, ""], A[0]], [["Acme", 1, 1, -1, ""], A[0]], [["Acme", 1, 1, null, ""], A[0]], [["", 1, 1, 1, ""], A[0]], [["Acme", 1, "1", 1, ""], A[0]], [null, A[0]], [], "x", Array.from({ length: 21 }, (_, i) => ["第" + i, 1, i ? 1 : null, 0, ""])];
  for (const rows of broken) { const bad = lookRaw(); bad.look.funds[0].rows = rows; const l = p.pevcModel(p.pevcClean(bad), today).look; assert.deepEqual([plain(l.blank), l.est / W, sum(l.steps, "nav") / W], [["Alpha", "Gamma"], 20, 900], JSON.stringify(rows)?.slice(0, 60)); }
  const not = patch => { const bad = lookRaw(); Object.assign(bad.look, patch); return p.pevcClean(bad); };
  for (const patch of [{ on: "x" }, { on: undefined }, { funds: [] }, { funds: {} }, { funds: [{ key: "没有这只", rows: A }] }]) assert.equal(Object.hasOwn(not(patch), "look"), false, JSON.stringify(patch)?.slice(0, 60));
  assert.equal(not({ funds: [raw.look.funds[0], { ...raw.look.funds[0], short: "再来" }] }).look.funds.length, 1, "one list a fund");
  for (const patch of [{ range: [2, 1] }, { range: [1] }, { range: "x" }, { range: [-1, 2] }]) assert.equal(not(patch).look.range, null); for (const patch of [{ test: { year: "29", est: 1, old: 1 } }, { test: { year: "2029", est: -1, old: 1 } }, { test: null }]) assert.equal(not(patch).look.test, null);
  assert.deepEqual(plain(data.look.notes), [["Acme", "2029 年 11 月已卖出"]]); assert.deepEqual(plain(data.look.when), [["2030-02", "Acme 2 月分"]]); assert.equal(p.pevcClean({ ...raw, look: undefined }).look, undefined);
  const at = day => p.pevcModel(data, day); assert.equal(at("2031-01-01").look.days, 365); assert.equal(at("2031-01-02").look, null); assert.ok(p.pevcView(at("2031-01-02"), { tab: "forecast" }).includes("超过一年没更新"));
  const foot = day => p.pevcView(at(day), { tab: "log" }); assert.ok(!foot("2030-05-01").includes("清单已") && foot("2030-05-02").includes('（<b class="risk-bad">清单已 121 天没更新</b>）'));
  // Estimates in round figures, and the range to the nearest ten with what has come taken off.
  assert.deepEqual([0, 49999, 50000, 940000, 9949999, 9950000, 10 * W, 1234 * W].map(c => p.pevcNear(c)), ["0 万", "0 万", "0.1 万", "0.9 万", "9.9 万", "10 万", "10 万", "1,234 万"]); assert.equal(p.pevcNear(5 * W, ""), "5.0");
  assert.deepEqual([p.pevcSpan([44 * W, 156 * W]), p.pevcSpan([44 * W, 156 * W], 30 * W), p.pevcSpan([44 * W, 156 * W], 100 * W), p.pevcSpan([44 * W, 156 * W], 200 * W), p.pevcSpan(null)], ["40–160 万", "10–130 万", "0–60 万", "", ""]);
});
test("pevc-look:v1 — the steps, the years and each fund's own holdings as they are drawn", async () => {
  const p = await lookBox(), today = "2030-01-10", raw = lookRaw(), m = p.pevcModel(p.pevcClean(raw), today), view = (tab, more) => p.pevcView(m, { tab, ...more }), count = (s, r) => (s.match(r) || []).length;
  assert.ok(view("pace").includes('<b>未来 12 个月</b>（2030-01-01 起）：约 100 万，多半在 <span class="whole-day">40–160 万</span>之间，已收到 30 万。还差 808 万回本。'));
  const fore = view("forecast", { steps: new Set(["1", "5"]) });
  assert.equal(count(fore, /<details class="pevc-step s\d" data-pevc-step="\d"/g), 5); assert.equal(count(fore, /data-pevc-step="\d" open>/g), 2); assert.ok(/data-pevc-step="1" open>/.test(fore) && /data-pevc-step="5" open>/.test(fore) && !/data-pevc-step="\d" open>/.test(view("forecast")));
  assert.ok(fore.includes("已卖出，等基金分<small>Acme</small></span><span>60 万</span><b>42 万</b>") && fore.includes("还没有计划<small>没上市，也没说何时退出</small></span><span>500 万</span><b>8.0 万</b>") && fore.includes("<span>合计</span><span>900 万</span><span>100 万</span>"));
  assert.ok(fore.includes("<b>Acme</b><small>甲</small><em>2029 年 11 月已卖出</em></span><i>60 万</i><i class=\"soon\">42 万</i>") && fore.includes("<b>乙</b><em>按过去 12 个月的派法</em>") && fore.includes("其中 Gamma 还没有公司资料，先放在这里，12 个月内按 0 算。"));
  assert.equal(count(fore, /<span class="s\d" style="flex:[\d.]+"><\/span>/g), 5); assert.ok(!/NaN|undefined|null|Infinity/.test(fore));
  // How it is worked out: each step's own share, and the one check against a year that has happened — read from the flows, not from the pack.
  assert.ok(fore.includes("怎么算的（5 条）") && fore.includes("已卖出 70%，已上市 50%，每季派钱 10%，可能 10%，没有计划 2%") && fore.includes("只用 2028 年的资料倒算 2029 年，估 90 万，真实 120 万；原来的算法是 50 万。") && fore.includes("按 " + wholeDay("2029-12-31") + " 股价") && fore.includes("这份清单的日期是 " + wholeDay("2030-01-01") + "。"));
  const bare = lookRaw(); delete bare.look.test; delete bare.look.range; delete bare.look.priced; const less = p.pevcModel(p.pevcClean(bare), today), plainFore = p.pevcView(less, { tab: "forecast" }); assert.ok(plainFore.includes("怎么算的（4 条）") && !plainFore.includes("验证过一次") && !plainFore.includes("范围是") && plainFore.includes("按最近股价") && p.pevcView(less, { tab: "pace" }).includes("约 100 万，已收到 30 万。"));
  // A step with many holdings shows the first five and adds up the rest; six are all shown. Its own line names the two largest short names.
  const many = n => { const l = lookRaw(); l.look.funds[0].rows = [["其余", 5, null, 0, ""], ...Array.from({ length: n }, (_, i) => [i ? "公司" + i : "名字特别特别长的一家公司呀", 4, (20 - i) * W, W, "标签" + i])]; return p.pevcView(p.pevcModel(p.pevcClean(l), today), { tab: "forecast" }); }, part = s => s.slice(s.indexOf('data-pevc-step="4"'), s.indexOf('data-pevc-step="5"'));
  assert.equal(count(part(many(6)), /<li>/g), 6); assert.ok(!part(many(6)).includes("另外")); assert.equal(count(part(many(7)), /<li>/g), 5); assert.ok(part(many(7)).includes('<li class="rest"><span>另外 2 项</span><i>29 万</i><i class="soon">2.0 万</i></li>') && part(many(7)).includes("<small>公司1、公司2 等 7 项</small>") && part(many(3)).includes("<small>公司1、公司2 等 3 项</small>"));
  // The years: what came back, then one bar for the months ahead with its range; a year just begun only once money has moved in it.
  const pace = view("pace"), years = pace.slice(pace.indexOf('<div class="pevc-years">'), pace.indexOf("</svg>"));
  assert.equal(count(years, /<rect class="up"/g), 9); assert.ok(years.includes(">至今</text>") && years.includes('<rect class="sure"') && years.includes('<rect class="may"') && years.includes('<path class="wh"') && years.includes('>40–160</text>') && years.includes(">120</text>"));
  assert.ok(pace.includes("已卖出、已上市、每季派的，约 82 万") && pace.includes("其余，约 18 万") && pace.includes("2027 年以来最少 15 万（2027），最多 120 万（2029）。"), "the year begun is in no extreme");
  const tiny = lookRaw(); tiny.funds[0].flows[3][1] = tiny.funds[0].flows[4][1] = W; assert.ok(p.pevcView(p.pevcModel(p.pevcClean(tiny), today), { tab: "pace" }).includes("2027 年以来最少 15 万（2027），最多 120 万（2029）。"), "nor when it has the least so far");
  const before = lookRaw(); before.funds[0].flows = before.funds[0].flows.filter(f => f[0] < "2030"); const quiet = p.pevcView(p.pevcModel(p.pevcClean(before), today), { tab: "pace" }); assert.ok(!quiet.includes("至今") && (quiet.match(/<rect class="up" x="[\d.]+" y="[\d.]+" width="[\d.]+" height="[\d.]+" rx="2"/g) || []).length === 8 && (quiet.match(/data-trend-words=/g) || []).length === 8);
  assert.ok(!pace.includes("预测") || !pace.slice(pace.indexOf("pevc-trend")).includes("预测"), "the picture of calls and returns only shows what has happened");
  // Each fund: what it holds, nearest to cash first, green where it is sold or listed; a fund without a list says so, one worth nothing does not.
  const funds = view("funds", { open: new Set(["A"]) }), one = funds.slice(funds.indexOf('data-pevc-fund="A"'), funds.indexOf('data-pevc-fund="B"')); assert.ok(one.includes("<b>未来 12 个月约 80 万</b>") && one.includes('<b>Acme</b><em class="pevc-tag" data-near="true">已卖出</em>') && one.includes('<b>Crux</b><em class="pevc-tag">要上市</em>') && one.includes("<b>其余</b>") && one.includes("公司资料：2029-09-30 的基金报告。") && one.indexOf("Acme") < one.indexOf("Bolt") && one.indexOf("Bolt") < one.indexOf("Crux"));
  assert.equal(count(funds, /还没有公司资料/g), 1); assert.ok(funds.slice(funds.indexOf('data-pevc-fund="C"'), funds.indexOf('data-pevc-fund="Z"')).includes("还没有公司资料") && funds.includes("DPI、TVPI、年化怎么算（2 条）") && view("log").includes("公司资料来自 2029-06-30 到 2029-09-30 的基金报告"));
  // Nothing it was given is drawn unescaped, and what the owner opened stays open when the page is drawn again.
  const odd = lookRaw(); odd.look.funds[0].rows[3] = ['A&B "x"', 1, 60 * W, 42 * W, "<i>签</i>"]; const safe = p.pevcView(p.pevcModel(p.pevcClean(odd), today), { tab: "forecast" }); assert.ok(safe.includes("<b>A&amp;B &quot;x&quot;</b>") && !safe.includes("<i>签"));
  assert.ok(html.includes("if(el.open)_pevcSteps.add(step);else _pevcSteps.delete(step);") && html.includes("open:_pevcOpen,steps:_pevcSteps,year:_pevcYear"));
});
// future-cash:v1 (owner request 2027-01-01) — redemptions asked for, redemptions planned and the PE/VC estimate on one line of
// time. Every name and figure here is made up.
test("future-cash:v1 — twelve months of money coming back in four stretches, each kind apart", async () => {
  const p = await lookBox(), item = (date, cents, more) => ({ name: "Fund", label: "首笔", date, cents, late: date, overdue: false, ...more }), sum = (l, k) => l.reduce((n, x) => n + x[k], 0);
  const cash = { items: [item("2030-10-02", 3 * W, { name: "旧的", overdue: true }), item("2031-01-31", 5 * W, { name: "A<b>&" }), item("2031-02-01", 40 * W, { planned: true, label: "尾款" }), item("2031-04-30", 60 * W), item("2031-07-31", null), item("2031-10-31", 2 * W), item("2031-11-01", 9 * W)], undated: [{ name: "U", label: "首笔", cents: 7 * W, date: "" }], held: [{ name: "H", cents: null }], missing: ["没登记的"] };
  const look = { rest: 100 * W + 3, range: [40 * W, 160 * W], got: 30 * W, when: [["2030-11", "本月的事"], ["2030-11-19", "昨天的事"], ["2030-11-20", "当天的事"], ["2031-05", "<i>五月</i>"], ["2032-01", "太远"]] }, m = p.futureCashModel(cash, look, "2030-11-20");
  // Four stretches of three calendar months from this one, over the new year; a payment past its day waits in the first, one after the twelve months is only named.
  assert.deepEqual(plain(m.parts.map(x => [x.from, x.to])), [["2030-11", "2031-01"], ["2031-02", "2031-04"], ["2031-05", "2031-07"], ["2031-08", "2031-10"]]);
  assert.deepEqual(plain(m.parts.map(x => [x.filed / W, x.planned / W, x.blank])), [[8, 0, 0], [60, 40, 0], [0, 0, 1], [2, 0, 0]]); assert.deepEqual(plain(m.later.map(x => x.date)), ["2031-11-01"]);
  // The estimate is spread evenly and to the cent; the three kinds and the stretches come to the same total.
  assert.deepEqual(plain(m.parts.map(x => x.pevc)), [25 * W, 25 * W, 25 * W, 25 * W + 3]); assert.equal(m.pevc, look.rest); assert.equal(m.total, m.filed + m.planned + m.pevc); assert.equal(m.total, sum(m.parts, "total")); assert.equal(m.parts[3].running, m.total);
  assert.deepEqual(plain(m.parts.map(x => x.when)), [["本月的事", "当天的事"], [], ["<i>五月</i>"], []], "a day gone by is not worth watching for any more");
  for (const [today, want] of [["2030-01-31", ["2030-01", "2030-03", "2030-10", "2030-12"]], ["2030-12-01", ["2030-12", "2031-02", "2031-09", "2031-11"]], ["2030-10-15", ["2030-10", "2030-12", "2031-07", "2031-09"]]]) { const q = p.futureCashModel(null, null, today).parts; assert.deepEqual([q[0].from, q[0].to, q[3].from, q[3].to], want); }
  const shown = p.futureCashView(m, new Set(["2031-02"]));
  assert.ok(shown.includes("未来 12 个月大约收回 <b>210 万</b>美元</p>") && shown.includes("2030 年 11 月到 2031 年 10 月，一半以上集中在 2–4 月。"));
  assert.equal((shown.match(/<details class="future-part"/g) || []).length, 4); assert.ok(shown.includes('data-future-part="2031-02" open>') && !shown.includes('data-future-part="2030-11" open') && shown.includes("<span>11–1 月<small>2030/31 年</small></span>") && shown.includes("<span>2–4 月<small>2031 年</small></span>"));
  assert.ok(shown.includes('data-evergreen-flow="filed"><span><i class="filed"></i>已申请赎回</span><b>70 万</b><small>有日期</small>') && shown.includes('<i class="planned"></i>计划赎回</span><b>40 万</b><small>还没申请</small>') && shown.includes('data-evergreen-flow="pevc" data-pevc-tab="forecast"><span><i class="pevc"></i>PE/VC</span><b>约 100 万</b><small>多半 10–130 万</small>'));
  assert.ok(shown.includes("<span>02-01</span><span>Fund · 尾款<em>计划</em></span><b>40</b>") && shown.includes("旧的<em>已过最晚日期，请核对</em>") && shown.includes("<b>金额未填</b>") && shown.includes("A&lt;b&gt;&amp;") && shown.includes("留意：&lt;i&gt;五月&lt;/i&gt;"));
  assert.ok(shown.includes("另有 3 笔不在里面：日期待定 7.0 万，待处理 金额未填，2031 年 11 月 9.0 万。1 笔金额未填，没有算进合计。没登记的 标了在赎回，但还没有登记，也不在里面。")); assert.ok(!/NaN|undefined|null|Infinity/.test(shown));
  const wide = [...shown.matchAll(/<span class="future-track" aria-hidden="true">(.*?)<\/span>/g)].map(x => [...x[1].matchAll(/width:([\d.]+)%/g)].reduce((n, w) => n + Number(w[1]), 0)); assert.ok(Math.abs(Math.max(...wide) - 100) < 0.2 && wide.every(w => w <= 100.2), "the longest stretch fills the line");
  // Without the PE/VC list the page says so; with nothing at all it leaves the words to the caller. An even year has no stretch to point at.
  const none = p.futureCashView(p.futureCashModel(cash, null, "2030-11-20"), new Set()); assert.ok(none.includes("<b>110 万</b>美元（不含 PE/VC）") && none.includes("<b>-</b><small>还没有公司资料</small>") && !none.includes("PE/VC，按平均摊") && none.includes("这三个月没有登记的回款。") === false);
  assert.ok(p.futureCashView(p.futureCashModel({ items: [item("2031-04-30", W)] }, null, "2030-11-20")).includes("这三个月没有登记的回款。")); assert.equal(p.futureCashView(p.futureCashModel({ items: [], undated: [], held: [], missing: [] }, null, "2030-11-20")), ""); assert.ok(!p.futureCashView(p.futureCashModel({ items: [] }, look, "2030-11-20")).includes("一半以上"));
  const split = (...c) => p.futureCashView(p.futureCashModel({ items: c.map((v, i) => item(["2030-11-25", "2031-02-10", "2031-05-10"][i], v * W)) }, null, "2030-11-20")); assert.ok(!split(40, 30, 30).includes("一半以上") && !split(50, 50).includes("一半以上") && split(20, 51, 29).includes("，一半以上集中在 2–4 月。"));
  assert.ok(html.includes("if(el.open)_futureOpen.add(part);else _futureOpen.delete(part);"));
});
// pevc-pace:v1 (owner request 2027-01-02) — the PE/VC estimate laid out by the months the list gives it. Every figure here is made up.
test("pevc-pace:v1 — what is still to come goes to the months it is expected in, and the total stays the same", async () => {
  const p = await lookBox(), twelve = [0, 0, 3, 3, 0, 3, 10, 10, 10, 20, 20, 21].map(v => v * W), sum = (l, k) => l.reduce((n, x) => n + x[k], 0);
  const look = more => ({ on: "2030-02-14", rest: 100 * W, range: [40 * W, 160 * W], got: 0, when: [], pace: twelve, ...more }), at = (day, more) => p.futureCashModel(null, look(more), day), each = m => plain(m.parts.map(x => x.pevc / W));
  // From the list's own month the four stretches are the list's own quarters.
  assert.deepEqual(each(at("2030-02-14")), [3, 6, 30, 61]); assert.deepEqual([at("2030-02-28").paced, at("2030-02-28").until], [true, ""]);
  // Later on, months gone by drop out and what is still to come moves to the months ahead; months after the list's twelve have nothing, and the page says how far the list goes.
  const april = at("2030-04-01"); assert.deepEqual(each(april), [6, 23, 50, 21]); assert.deepEqual(each(at("2030-04-01", { rest: 50 * W, got: 50 * W })), [3, 11.5, 25, 10.5], "what has come is taken off everywhere alike"); assert.equal(april.until, "2031-01");
  const august = at("2030-08-20", { rest: 91 * W }); assert.deepEqual(each(august), [30, 61, 0, 0]);
  assert.deepEqual(each(at("2031-01-31", { rest: 21 * W })), [21, 0, 0, 0], "the last of the twelve months"); assert.equal(at("2031-01-31").until, "2031-01");
  // Nothing is gained or lost by laying it out, whatever the cents; the odd ones go to the largest stretch.
  for (const rest of [0, 1, 7, 100 * W + 3, 99999999, 12345678901]) for (const day of ["2030-02-14", "2030-03-31", "2030-06-15", "2030-11-20"]) { const m = at(day, { rest }); assert.equal(sum(m.parts, "pevc"), rest, day + " " + rest); assert.ok(m.parts.every(x => Number.isSafeInteger(x.pevc) && x.pevc >= 0)); assert.equal(m.total, rest); }
  const odd = at("2030-02-14", { rest: 10, pace: [1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0] }); assert.deepEqual(plain(odd.parts.map(x => x.pevc)), [3, 3, 4, 0], "none of it in a stretch where nothing is expected");
  // Without the months, or once they are all gone by, it is spread evenly as before, and said so.
  for (const [day, more] of [["2030-02-14", { pace: null }], ["2030-02-14", { pace: undefined }], ["2031-02-01", {}]]) { const m = at(day, more); assert.deepEqual(each(m), [25, 25, 25, 25]); assert.deepEqual([m.paced, m.until], [false, ""]); assert.ok(p.futureCashView(m, new Set()).includes("PE/VC，按平均摊") && p.futureCashView(m, new Set()).includes("PE/VC 没有确切日期，先平均摊到每一段，实际常常集中在一两笔。不含")); }
  const now = p.futureCashView(at("2030-02-14"), new Set()), later = p.futureCashView(august, new Set()); assert.ok(now.includes("PE/VC，估计</span><b>约 61</b>") && !now.includes("平均摊到每一段") && now.includes("按每家大概几月能分来放，说不准的平均摊，实际常常集中在一两笔。不含") && later.includes("集中在一两笔。这份估计只到 2031 年 1 月。不含") && (later.match(/PE\/VC，估计/g) || []).length === 2 && !/NaN|undefined|null|Infinity/.test(now + later));
  // What the pack may give: twelve whole amounts, not all nothing. Anything else is as if it had given none.
  const given = patch => { const raw = lookRaw(); Object.assign(raw.look, patch); return p.pevcClean(raw).look; }; assert.deepEqual(plain(given({ pace: twelve }).pace), twelve);
  for (const pace of [undefined, null, "x", {}, twelve.slice(1), [...twelve, 1], Array(12).fill(0), [...twelve.slice(1), -1], [...twelve.slice(1), 1.5], [...twelve.slice(1), "1"], [...twelve.slice(1), null]]) assert.equal(given({ pace }).pace, null, JSON.stringify(pace)?.slice(0, 50));
  // From the pack to the page: the list's months reach the four stretches, less what has come since.
  const whole = lookRaw(); whole.look.pace = [40, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 60].map(v => v * W); const L = p.pevcModel(p.pevcClean(whole), "2030-01-10").look; assert.deepEqual(each(p.futureCashModel(null, L, "2030-01-10")), [28, 0, 0, 42]);
  // The day the way of estimating was changed is named beside the one check it has had, and only there.
  const how = patch => { const raw = lookRaw(); Object.assign(raw.look, patch); return p.pevcView(p.pevcModel(p.pevcClean(raw), "2030-01-10"), { tab: "forecast" }); };
  assert.ok(how({ changed: "2030-01-01" }).includes("原来的算法是 50 万。" + wholeDay("2030-01-01") + " 又改过算法，改的部分还没有检验。只有这一年可以检验")); for (const changed of [undefined, "", "x", 5, "<b>"]) assert.ok(how({ changed }).includes("原来的算法是 50 万。只有这一年可以检验"), String(changed)); assert.ok(!how({ changed: "2030-01-01", test: null }).includes("又改过算法"));
  assert.ok(how({}).includes("的比例。刚上市的按最新股价，再看何时解禁、管理人以往上市后多久才分。平均下来："));
});
// pevc-ways:v1 (owner request 2027-01-02) — under a holding, how its figure comes about: what it is worth now, how much of that
// may arrive from each fund, and why that much. Every name and figure here is made up.
const waysRaw = () => ({ asOf: "2030-01-05", funds: [["A", "Alpha", 600], ["B", "Beta", 200], ["C", "Gamma", 100]].map(([key, name, v]) => ({ key, name: "2022-03-" + name, flows: [["2022-03-01", 500 * W, "c"]], nav: [["2029-12-31", v * W]] })),
  look: { on: "2030-01-01", priced: "2029-12-31", notes: [["Crux", "刚上市"]], when: [], funds: [
    { key: "A", short: "甲", on: "2029-09-30", rows: [["其余", 5, null, 8 * W, "没有计划"], ["Crux", 4, 40 * W, 50.3 * W, "要上市"], ["Acme", 1, 60 * W, 42 * W, "已卖出"]], ways: [[null, ""], [100650000, "照以前的分法"], [null, "已卖出，会分"]] },
    { key: "B", short: "乙", on: "2029-09-30", rows: [["其余", 5, null, 0, "没有计划"], ["Crux", 4, 20 * W, 1014000, "要上市"]], ways: [[null, ""], [50.7 * W, "从没分过"]] },
    { key: "C", short: "丙", on: "2029-09-30", rows: [["Dune 等", 3, null, 9 * W, "每季派钱"], ["Crux", 4, 10 * W, 412000, "要上市"]], ways: [[null, "过去派的钱"], [20550000, "从没分过"]] }],
    how: [{ name: "Crux", price: "每股从 2 涨到 5", odds: "十次里约五次不到 40 万", cases: { key: "A", legs: [["甲分出股票", "以前用了 2 到 9 个月"], ["中间卖掉，转给你", "估 1 到 3 个月"]], parts: [97, 80, 69, 4, 0], best: "最快 2030 年中到齐", worst: "最慢 2031 年底到齐" } }] } });
test("pevc-ways:v1 — what a list may say of each row, and what is then added up", async () => {
  const p = await lookBox(), today = "2030-01-10", raw = waysRaw(), data = p.pevcClean(raw), L = p.pevcModel(data, today).look, without = waysRaw(); for (const f of without.look.funds) delete f.ways; delete without.look.how;
  // It comes through as it was written, and once more when the page reads its own copy; a list that says nothing of it is as it was.
  assert.deepEqual(plain(data.look.funds), raw.look.funds); assert.deepEqual(plain(data.look.how), raw.look.how); assert.deepEqual(plain(p.pevcClean(plain(data))), plain(data));
  const bare = p.pevcClean(without), B = p.pevcModel(bare, today).look; assert.ok(bare.look.funds.every(f => !Object.hasOwn(f, "ways"))); assert.deepEqual(plain(bare.look.how), []);
  // The steps still add up to the book. What a holding is worth now stands beside its share, and what may arrive is held to that, not to the share.
  assert.deepEqual(plain(L.steps.map(s => s.nav / W)), [60, 0, 90, 70, 680]); assert.deepEqual(plain(L.steps.map(s => s.worth / W)), [60, 0, 90, 171.9, 680]); assert.deepEqual(plain(L.steps.map(s => s.soon)), [42 * W, 0, 9 * W, 51726000, 8 * W]);
  assert.deepEqual(plain(B.steps.map(s => [s.nav, s.worth])), plain(L.steps.map(s => [s.nav, s.nav])), "without it a holding is worth its share"); assert.equal(B.steps[3].soon, 40 * W + 1014000 + 412000, "and no more than the share may arrive");
  const crux = L.steps[3].rows[0]; assert.deepEqual(plain([crux.nav, crux.worth, crux.told, crux.how.price]), [70 * W, 171900000, true, "每股从 2 涨到 5"]); assert.deepEqual(plain(crux.funds.map(x => [x[0], x[2].key, x[2].on, x[2].worth, x[2].soon, x[2].why])), [["甲", "A", "2029-09-30", 100650000, 50300000, "照以前的分法"], ["乙", "B", "2029-09-30", 50700000, 1014000, "从没分过"], ["丙", "C", "2029-09-30", 20550000, 412000, "从没分过"]]);
  assert.deepEqual([B.steps[3].rows[0].told, L.steps[0].rows[0].how], [false, null]);
  // A fund worth less than its list names is scaled down as a whole, so the part that may arrive stays the same part.
  const less = waysRaw(); less.funds[0].nav = [["2029-12-31", 50 * W]]; const half = p.pevcModel(p.pevcClean(less), today).look.own.A.rows.find(r => r.name === "Crux"); assert.deepEqual([half.nav, half.worth, half.soon], [20 * W, 50325000, 25150000]);
  // A fund that is on no list stands on the last step with what it is worth, there as well.
  const more = waysRaw(); more.funds.push({ ...more.funds[2], key: "D", name: "2022-03-Delta", nav: [["2029-12-31", 50 * W]] }); const last = p.pevcModel(p.pevcClean(more), today).look; assert.deepEqual(plain([last.blank, last.steps[4].nav, last.steps[4].worth]), [["Delta"], 730 * W, 730 * W]);
  // For every row or for none: whatever is not sound takes the fund's explanations away, and nothing else of it.
  const ways = raw.look.funds[0].ways, broken = [[], "x", {}, null, ways.slice(1), [...ways, [null, ""]], [ways[0], null, ways[2]], [ways[0], "x", ways[2]], ...[50300000 - 1, -1, 1.5, "1", undefined, NaN].map(v => [ways[0], [v, "照以前的分法"], ways[2]]), ...[null, 5, undefined].map(v => [ways[0], [100 * W, v], ways[2]])];
  for (const bad of broken) { const one = waysRaw(); one.look.funds[0].ways = bad; const got = p.pevcClean(one).look.funds[0]; assert.ok(!Object.hasOwn(got, "ways") && got.rows.length === 3, JSON.stringify(bad)?.slice(0, 80)); assert.equal(p.pevcModel(p.pevcClean(one), today).look.steps[3].rows[0].told, false, "one fund of three says nothing, so the holding does not open"); }
  const long = waysRaw(); long.look.funds[0].ways[1][1] = "<b>" + "长".repeat(80); assert.equal(p.pevcClean(long).look.funds[0].ways[1][1], "b" + "长".repeat(59));
  // pevc-legs:v1 (owner request 2027-01-02) — the way the money goes and its cases are all sound or not shown, and so is the table
  // that lists carried before; the words beside them stay. A note without a name belongs to nothing.
  const good = raw.look.how[0].cases, off = patch => { const one = waysRaw(); one.look.how[0].cases = patch; return p.pevcClean(one).look.how[0]; };
  for (const patch of [null, "x", {}, { ...good, key: "Z" }, { key: "A", cols: ["1 个月", "3 个月"], rows: [["像 Ajax", "一次分完", [100, 50]]], note: "" }, ...[undefined, "x", [], [null], ["x"], [["", "估 1 到 3 个月"]], [[5, "x"]], Array(4).fill(good.legs[0])].map(legs => ({ ...good, legs })), ...[undefined, "x", [], [50], Array(13).fill(50), [100, 101], [100, -1], [100, 1.5], [100, "1"], [100, null]].map(parts => ({ ...good, parts }))]) { const got = off(patch); assert.deepEqual([got.cases, got.price, got.odds], [null, "每股从 2 涨到 5", "十次里约五次不到 40 万"], JSON.stringify(patch)?.slice(0, 80)); }
  // One leg will do, and twelve cases; they are put in order, the time a leg takes may be missing, and no word runs on.
  assert.deepEqual(plain(off({ key: "A", legs: [["甲分出股票"]], parts: [0, 50, 100, 7] }).cases), { key: "A", legs: [["甲分出股票", ""]], parts: [100, 50, 7, 0], best: "", worst: "" }); assert.equal(off({ ...good, parts: Array(12).fill(50), legs: Array(3).fill(good.legs[0]) }).cases.legs.length, 3);
  const wordy = off({ ...good, legs: [["长".repeat(40), "<i>" + "长".repeat(40)]], best: "长".repeat(40), worst: "长".repeat(40) }).cases; assert.deepEqual(plain([wordy.legs[0], wordy.best, wordy.worst]), [["长".repeat(16), "i" + "长".repeat(15)], "长".repeat(16), "长".repeat(16)]);
  for (const how of ["x", null, {}, [null, 5, "x", {}, { price: "没有名字" }]]) { const one = waysRaw(); one.look.how = how; assert.deepEqual(plain(p.pevcClean(one).look.how), []); }
});
test("pevc-ways:v1 — a holding opens on how its figure comes about, as it is drawn", async () => {
  const p = await lookBox(), today = "2030-01-10", show = (raw, folds = [], steps = ["1", "2", "3", "4"]) => p.pevcView(p.pevcModel(p.pevcClean(raw), today), { tab: "forecast", steps: new Set(steps), folds: new Set(folds) }), count = (s, r) => (s.match(r) || []).length;
  const fore = show(waysRaw(), ["4|Crux"]), from = (s, key) => { const i = s.indexOf('data-pevc-co="' + key + '"'); assert.ok(i > 0, key); return s.slice(i, s.indexOf("</details>", i)); }, crux = from(fore, "4|Crux"), body = crux.slice(crux.indexOf('<div class="pevc-way">'));
  // Shut, the line itself says what the share has become, so that the one figure is not taken for a part of the other.
  assert.ok(crux.startsWith('data-pevc-co="4|Crux" open>') && crux.includes("<em>按 2029-12-31 股价，值 172 万，约 30% 在 12 个月内到手。刚上市</em></span><i>70 万</i><i class=\"soon\">52 万</i>")); assert.ok(!from(fore, "1|Acme").includes("股价，值") && !/data-pevc-co="1\|Acme" open/.test(fore)); assert.equal(count(fore, / class="pevc-co-fold"/g), 3);
  // First what it is worth now against the report, then fund by fund, then why. What is added up keeps one decimal, and so comes to the round total.
  const order = ["现在值多少", wholeDay("2029-09-30") + "</small></span>", "<b>70 万</b>", "2029-12-31</small></span>", "<b>172 万</b>", "每股从 2 涨到 5", "12 个月内，几成能到手", "甲<small>值 100.7 万", "<em>50%</em><b>50 万</b>", "乙<small>值 50.7 万", "<em>2%</em><b>1.0 万</b>", "丙<small>值 20.6 万", "<em>2%</em><b>0.4 万</b>", "合计<small>值 172 万", "<em>30.1%</em><b>52 万</b>", "几成怎么来的", "<b>甲 估 50%</b>：照以前的分法</p><div class=\"pevc-way-legs\"><span>甲分出股票<small>以前用了 2 到 9 个月</small></span><span>中间卖掉，转给你<small>估 1 到 3 个月</small></span></div><p>快慢搭配出 5 种，12 个月内能到手：</p>", 'aria-label="全部、八成、七成、很少、0；平均 50%"', '<u style="bottom:50%"><b>平均 50%</b></u>', "<span>全部</span><span>八成</span><span>七成</span><span>很少</span><span>0</span></div>", "<span>最快 2030 年中到齐</span><span>最慢 2031 年底到齐</span></p>", "<b>乙、丙 估 2%</b>：从没分过", "<b>这是平均数</b>，不是一定到手的数。十次里约五次不到 40 万。"];
  let at = -1; for (const t of order) { const i = body.indexOf(t, at + 1); assert.ok(i > at, t); at = i; }
  assert.deepEqual([...body.matchAll(/<i class="(was|all|got)" style="width:([\d.]+)%">/g)].map(x => x[1] + x[2]), ["was40.7", "all100", "all100", "got50", "all50.4", "got1", "all20.4", "got0.4"]);
  // pevc-legs:v1 (owner request 2027-01-02) — one column for each case, as high as what it brings, under the one fund it speaks of; the line
  // across them is that fund's own part, the same figure as above it, and its label keeps clear of the words once it stands high.
  const cups = s => [...s.matchAll(/<i style="height:(\d+)%">/g)].map(x => Number(x[1])), drawn = patch => { const one = waysRaw(); patch(one.look.how[0].cases, one.look.funds); return from(show(one), "4|Crux"); }; assert.deepEqual(cups(body), [97, 80, 69, 4, 0]); assert.equal(count(body, /pevc-way-cups/g), 1);
  assert.ok(drawn(c => { c.parts = [100, 95, 94, 15, 14, 5, 4, 0]; }).includes('aria-label="全部、全部、九成、两成、一成、一成、很少、0；平均 50%"')); const high = drawn((c, f) => { f[0].rows[1][3] = 80 * W; }); assert.ok(high.includes('<em>79.5%</em>') && high.includes('<u class="low" style="bottom:79.5%"><b>平均 79.5%</b></u>')); assert.ok(drawn((c, f) => { f[0].ways[1][0] = 100 * W; f[0].rows[1][3] = 70 * W; }).includes('<u style="bottom:70%">'));
  assert.ok(!drawn(c => { c.best = c.worst = ""; }).includes("pevc-way-ends") && drawn(c => { c.worst = ""; }).includes("<span>最快 2030 年中到齐</span><span></span></p>") && drawn(c => { c.legs = [["甲分出股票", ""]]; }).includes('<div class="pevc-way-legs"><span>甲分出股票</span></div>'));
  const second = drawn(c => { c.key = "B"; }); assert.ok(second.includes("<b>乙、丙 估 2%</b>：从没分过</p><div class=\"pevc-way-legs\">") && second.includes('<u style="bottom:2%"><b>平均 2%</b></u>')); const other = waysRaw(); other.look.how[0].name = "Acme"; other.look.how[0].cases.key = "B"; const alone = from(show(other), "1|Acme"); assert.ok(alone.includes("<b>估 70%</b>") && !/pevc-way-(t|legs|cups)/.test(alone), "a fund that does not hold it has nothing to tell of it");
  // A plain holding: one line, one reason, and that it may be all or nothing; a fund that pays every quarter says so instead.
  const acme = from(fore, "1|Acme"); assert.ok(acme.includes("甲<small>值 60 万</small>") && acme.includes("<em>70%</em><b>42 万</b>") && acme.includes("<p><b>估 70%</b>：已卖出，会分</p>") && acme.includes("<b>这是平均数</b>：可能整笔到手，也可能一分没有。") && !/pevc-way-t|合计|还在路上/.test(acme)); const dune = from(fore, "3|丙"); assert.ok(dune.includes("<p><b>估 10%</b>：过去派的钱</p>") && dune.includes("按过去一年的派法往后推，每季有多有少。") && !dune.includes("平均数"));
  // Each step's own part is counted on what its holdings are worth now, like the lines under it: 51.7 of 171.9, not of 70.
  assert.ok(fore.includes("已卖出 70%，已上市 -，每季派钱 10%，可能 30%，没有计划 1%")); assert.ok(fore.includes("再点一家看怎么算。「12 个月内」＝现在值多少 × 估计几成能到手"));
  // A price that has fallen, one that has gone to nothing, reports of two dates, and no day for the price.
  const fell = waysRaw(); fell.look.funds.forEach((f, i) => { const at = f.rows.findIndex(r => r[0] === "Crux"); f.rows[at][3] = [5 * W, 0, 0][i]; f.ways[at][0] = [20 * W, 10 * W, 5 * W][i]; }); fell.look.funds[2].on = "2029-06-30"; fell.look.priced = "x"; const low = from(show(fell), "4|Crux"); assert.ok(low.includes("按最近股价，值 35 万，约 14% 在 12 个月内到手") && low.includes("最早 " + wholeDay("2029-06-30")) && low.includes('class="was" style="width:100%"') && low.includes('class="all" style="width:50%"'));
  const gone = waysRaw(); gone.look.funds.forEach(f => { const at = f.rows.findIndex(r => r[0] === "Crux"); f.rows[at][3] = 0; f.ways[at][0] = 0; }); const zero = show(gone); assert.ok(from(zero, "4|Crux").includes("股价，值 0 万，约 0% 在 12 个月内到手") && !zero.includes("pevc-way-cups"));
  // The same reason with another part that may arrive is another line; and where one fund of a holding says nothing, neither does the line, for the sum would be half a one.
  const apart = waysRaw(); apart.look.funds[2].rows[1][3] = 4110000; assert.ok(from(show(apart), "4|Crux").includes("<p><b>乙 估 2%</b>：从没分过</p><p><b>丙 估 20%</b>：从没分过</p>")); const half = waysRaw(); delete half.look.funds[1].ways; const part = show(half); assert.ok(!part.includes("股价，值") && !part.includes('data-pevc-co="4|Crux"') && part.includes("<em>刚上市</em>"));
  // Without the explanations nothing opens, and the page reads as before.
  const bare = waysRaw(); for (const f of bare.look.funds) delete f.ways; delete bare.look.how; const old = show(bare, ["4|Crux"]); assert.ok(!old.includes("pevc-way") && !old.includes("pevc-co-fold") && old.includes("<li><span class=\"pevc-co-name\"><b>Crux</b><small>甲、乙、丙</small><em>刚上市</em></span>") && old.includes("「12 个月内」＝份额按这一步的经验比例打折"));
  // The line that adds up the smaller holdings opens on them, each of which opens in its turn.
  const many = waysRaw(); many.look.funds[0].rows = [["其余", 5, null, 0, ""], ...Array.from({ length: 8 }, (_, i) => ["公司" + i, 4, (20 - i) * W, W, "标签"])]; many.look.funds[0].ways = many.look.funds[0].rows.map((r, i) => [null, i ? "理由" + i : ""]); many.look.funds.length = 1; many.look.how = [];
  const shut = show(many), wide = show(many, ["4|", "4|公司7"]); assert.ok(/<li class="pevc-co-folds rest"><details class="pevc-co-fold" data-pevc-co="4\|"><summary><span>另外 3 项<\/span><i>42 万<\/i><i class="soon">3.0 万<\/i><\/summary><ul class="pevc-co">/.test(shut) && /data-pevc-co="4\|" open>/.test(wide) && /data-pevc-co="4\|公司7" open>/.test(wide)); assert.equal(count(shut, /data-pevc-co="4\|公司\d"/g), 8);
  // A fund's own list says the same of what its holding is worth now. Nothing is drawn unescaped, and nothing is left without a figure.
  const own = p.pevcView(p.pevcModel(p.pevcClean(waysRaw()), today), { tab: "funds", open: new Set(["A"]) }); assert.ok(own.includes('要上市</em><em>按 2029-12-31 股价，值 101 万，约 50% 在 12 个月内到手</em></span><i>40 万</i><i class="soon">50 万</i>')); assert.equal(count(own, /股价，值/g), 3);
  const odd = waysRaw(), bad = 'A&B "x"'; for (const f of odd.look.funds) { f.short = bad + f.short; for (const r of f.rows) if (r[0] === "Crux") r[0] = bad; f.ways.forEach(w => { if (w[1]) w[1] = bad; }); } odd.look.how[0] = { name: bad, price: bad, odds: bad, cases: { key: "A", legs: [[bad, bad]], parts: [60, 40], best: bad, worst: bad } }; const safe = show(odd, ['4|A&B "x"']); assert.ok(!safe.includes(bad) && !safe.includes('B "') && safe.includes('data-pevc-co="4|A&amp;B &quot;x&quot;" open>') && safe.includes("pevc-way-cups") && safe.includes("<span>A&amp;B &quot;x&quot;<small>A&amp;B &quot;x&quot;</small></span>"));
  for (const v of [fore, low, zero, old, shut, wide, own, safe]) assert.ok(!/NaN|undefined|null|Infinity|\[object/.test(v)); assert.equal(count(fore, /<details/g), count(fore, /<\/details>/g)); assert.equal(count(wide, /<li/g), count(wide, /<\/li>/g));
  assert.ok(html.includes("if(el.open)_pevcFolds.add(co);else _pevcFolds.delete(co);") && html.includes("folds:_pevcFolds")); // what the owner opened stays open when the page is drawn again
});
// pevc-price:v1 (owner request 2027-01-02) — a list priced again every week: on which price each holding stands, and how the
// estimate has moved since the one before. Every name and figure here is made up.
const pricedRaw = () => { const raw = waysRaw(), L = raw.look, [a, b, c] = L.funds; a.by = [["fund", "2029-09-30"], ["px", "2029-12-31"], ["deal", ""]]; b.by = [["fund", "2029-11-30"], ["px", "2029-12-31"]]; c.by = [["fund", "2029-10-31"], ["px", "2029-12-31"]];
  return Object.assign(L, { at: "2030-01-08", moved: { from: "2030-01-01", was: 100 * W, rows: [["Crux", 12226000, "股价涨了"], ["丙", -1500000, "派的钱少了一点"]] } }), raw; };
test("pevc-price:v1 — the price each holding stands on, and the difference from the list before", async () => {
  const p = await lookBox(), today = "2030-01-10", raw = pricedRaw(), data = p.pevcClean(raw), L = p.pevcModel(data, today).look;
  // It comes through as it was written, and once more when the page reads its own copy; a list without it says nothing of it, and is otherwise the same.
  assert.deepEqual(plain(data.look.funds), raw.look.funds); assert.deepEqual(plain([data.look.at, data.look.moved]), ["2030-01-08", raw.look.moved]); assert.deepEqual(plain(p.pevcClean(plain(data))), plain(data));
  const old = p.pevcClean(waysRaw()); assert.ok(old.look.funds.every(f => !Object.hasOwn(f, "by"))); assert.deepEqual([old.look.at, old.look.moved], ["", null]); assert.deepEqual(plain(p.pevcModel(old, today).look.steps.map(s => [s.nav, s.worth, s.soon])), plain(L.steps.map(s => [s.nav, s.worth, s.soon])), "no amount depends on it");
  // For every row of a fund or for none, each a kind the page has a word for and a day, or no day; the rest of the fund stays.
  const by = raw.look.funds[0].by, broken = [[], "x", {}, null, by.slice(1), [...by, by[0]], [by[0], null, by[2]], [by[0], "px", by[2]], ...[["rumour", "2029-12-31"], ["toString", "2029-12-31"], [["px"], "2029-12-31"], ["px"], ["px", null], ["px", "昨天"], ["px", "2029-13-01"], ["px", 20291231]].map(v => [by[0], v, by[2]])];
  for (const bad of broken) { const one = pricedRaw(); one.look.funds[0].by = bad; const got = p.pevcClean(one).look.funds; assert.ok(!Object.hasOwn(got[0], "by") && got[0].rows.length === 3 && got[0].ways.length === 3 && got[1].by.length === 2, JSON.stringify(bad)?.slice(0, 80)); }
  // The difference is whole or it is not told: from a day, a sum before, and one to twelve parts that each have a name, an amount and a reason.
  const row = raw.look.moved.rows[0], off = patch => { const one = pricedRaw(); one.look.moved = patch; return p.pevcClean(one).look.moved; }, good = raw.look.moved;
  for (const patch of [null, "x", [], {}, { ...good, from: "x" }, { ...good, from: undefined }, ...[-1, 1.5, "1", null].map(was => ({ ...good, was })), ...[undefined, "x", [], [null], ["x"], [["", 1, "原因"]], [["Crux", "1", "原因"]], [["Crux", 1.5, "原因"]], [["Crux", 1, ""]], [["Crux", 1]], [row, null], [["Crux", 2e14, "原因"]], Array(13).fill(row)].map(rows => ({ ...good, rows }))]) assert.equal(off(patch), null, JSON.stringify(patch)?.slice(0, 90));
  assert.equal(off({ ...good, rows: Array(12).fill(row) }).rows.length, 12); assert.deepEqual(plain(off({ ...good, rows: [["<b>" + "长".repeat(40), 1, "<i>" + "长".repeat(60)]] }).rows[0]), ["b" + "长".repeat(23), 1, "i" + "长".repeat(39)]); for (const at of [undefined, "x", 5]) { const one = pricedRaw(); one.look.at = at; assert.equal(p.pevcClean(one).look.at, ""); }
  // And it is said only while the parts come to the difference: not when one is a cent out, nor once a fund is worth less than its list names.
  assert.deepEqual(plain(L.moved), good); assert.equal(good.was + good.rows.reduce((n, r) => n + r[1], 0), L.est); const cent = pricedRaw(); cent.look.moved.was++; assert.equal(p.pevcModel(p.pevcClean(cent), today).look.moved, null);
  const less = pricedRaw(); less.funds[0].nav = [["2029-12-31", 50 * W]]; const fell = p.pevcModel(p.pevcClean(less), today).look; assert.ok(fell.est < L.est && fell.moved === null);
  // In words: the price with its day; the earliest, where the funds differ; the one most of it stands on, where they go by several; and nothing where one fund does not say.
  const say = (...l) => p.pevcPriced(l.map(([kind, day, worth = 1]) => ({ by: kind ? [kind, day] : null, worth })));
  assert.deepEqual([say(["px", "2029-12-31"]), say(["round", "2029-12-16"]), say(["deal", ""]), say(["deal", "2029-12-01"]), say(["fund", "2029-09-30"]), say(["fund", ""])], ["按 2029-12-31 股价", "按 2029-12-16 新一轮融资价", "按成交价", "按 2029-12-01 成交价", "按基金 2029-09-30 的估值", "按基金的估值"]);
  assert.deepEqual([say(["px", "2029-12-31"], ["px", "2029-12-31", 9]), say(["px", "2029-12-31"], ["px", "2029-11-30", 9]), say(["fund", "2029-11-30", 9], ["fund", "2029-09-30"], ["fund", "2029-09-30"]), say(["fund", "2029-09-30", 2], ["px", "2029-12-31", 3]), say(["fund", "2029-09-30", 3], ["px", "2029-12-31", 2])], ["按 2029-12-31 股价", "按最早 2029-11-30 股价", "按基金最近的估值（最早 2029-09-30）", "按 2029-12-31 股价为主", "按基金 2029-09-30 的估值为主"]);
  assert.deepEqual([say(), say(["px", "2029-12-31"], [null])], ["", ""]);
});
test("pevc-price:v1 — more or less than last time comes first, and each holding says whose price it is, as they are drawn", async () => {
  const p = await lookBox(), today = "2030-01-10", show = (raw, folds = [], tab = "forecast") => p.pevcView(p.pevcModel(p.pevcClean(raw), today), { tab, steps: new Set(["1", "2", "3", "4"]), folds: new Set(folds), open: new Set(["A", "B", "C"]) }), fore = show(pricedRaw()), body = '<ul><li><span><b>Crux</b><small>股价涨了</small></span><i>+12.2 万</i></li><li><span><b>丙</b><small>派的钱少了一点</small></span><i class="down">−1.5 万</i></li></ul><p class="evergreen-meta">上次是 2030-01-01。<span class="whole-day">已上市的按 2029-12-31 收盘价。</span></p></details><p class="pevc-title">PE/VC 里的钱，走到哪一步了</p>';
  // One line until it is tapped, above everything else of the forecast; a list that has nothing to compare with, or whose parts do not add up, has no such line.
  assert.ok(fore.includes('<details class="pevc-moved"><summary><span>比上次多 10.7 万</span><small>100 → 111 万</small></summary>' + body)); assert.ok(show(pricedRaw(), ["moved"]).includes('<details class="pevc-moved" open><summary>')); assert.ok(!show(waysRaw(), ["moved"]).includes("pevc-moved") && !show(waysRaw()).includes("比上次"));
  const than = (was, rows) => { const one = pricedRaw(); Object.assign(one.look.moved, { was, rows }); const s = show(one); return s.slice(s.indexOf("<span>比上次"), s.indexOf("</ul>")); }, est = 110726000;
  assert.ok(than(120 * W, [["Crux", est - 120 * W, "股价跌了"]]).startsWith("<span>比上次少 9.3 万</span><small>120 → 111 万</small></summary><ul>")); assert.ok(than(est - 49999, [["Crux", 49999, "几乎没动"]]).startsWith("<span>比上次没变</span><small>111 → 111 万</small>")); assert.ok(than(est - 49999, [["Crux", 2 * W, "涨了"], ["丙", 49999 - 2 * W, "少了"]]).includes("<i>+2.0 万</i>"), "the same in all, yet two have moved"); assert.ok(than(est - 50000, [["Crux", 50000, "涨了一点"]]).includes("比上次多 0.1 万")); assert.ok(than(est - 2 * W, [["Crux", 2 * W + 40000, "涨了"], ["丙", -40000, "几乎没动"]]).includes('<i class="down">0</i>'));
  const blind = pricedRaw(); blind.look.priced = ""; assert.ok(show(blind).includes('上次是 2030-01-01。</p></details>'));
  // Each line begins with the price it stands on, whether or not that has changed what it is worth; a fund that pays every quarter says both.
  assert.ok(fore.includes("<b>Crux</b><small>甲、乙、丙</small><em>按 2029-12-31 股价，值 172 万，约 30% 在 12 个月内到手。刚上市</em>") && fore.includes("<b>Acme</b><small>甲</small><em>按成交价。已卖出</em>") && fore.includes("<b>丙</b><em>按基金 2029-10-31 的估值、过去 12 个月的派法</em>"));
  const shut = pricedRaw(); for (const f of shut.look.funds) delete f.ways; assert.ok(show(shut).includes("<b>Crux</b><small>甲、乙、丙</small><em>按 2029-12-31 股价。刚上市</em>"), "also where the line does not open");
  // Opened, the second bar is named for the price it stands on: a new round has its own day, and a share price the list's.
  const way = raw => { const s = show(raw, ["4|Crux"]), i = s.indexOf('data-pevc-co="4|Crux"'); return s.slice(i, s.indexOf("</details>", i)); }, round = pricedRaw(); round.look.funds.forEach(f => { f.by[f.rows.findIndex(r => r[0] === "Crux")] = ["round", "2029-12-16"]; });
  assert.ok(way(pricedRaw()).includes("<span>按股价<small>2029-12-31</small></span>") && way(round).includes("<span>按新融资价<small>2029-12-16</small></span>") && way(round).includes("<em>按 2029-12-16 新一轮融资价，值 172 万，") && way(waysRaw()).includes("<span>按股价<small>2029-12-31</small></span>")); const first = pricedRaw(); first.look.funds[0].by[1] = ["fund", "2029-09-30"]; assert.ok(way(first).includes("<span>按股价<small>2029-12-31</small></span>"), "a fund that has no newer price does not name it");
  // In a fund's own list only what goes by another price than its report says so, and a report since overtaken by a valuation says that at the foot.
  const own = show(pricedRaw(), [], "funds"), of = key => { const i = own.indexOf('data-pevc-fund="' + key + '"'); return own.slice(i, own.indexOf("</details>", i)); };
  assert.ok(of("A").includes("<em>按成交价</em>") && of("A").includes("<em>按 2029-12-31 股价，值 101 万，约 50% 在 12 个月内到手</em>") && !of("A").includes("按基金 ") && of("A").includes("公司资料：2029-09-30 的基金报告。") && of("B").includes("公司资料：2029-09-30 的基金报告，金额跟着 2029-11-30 的基金估值调过。") && of("C").includes("金额跟着 2029-10-31 的基金估值调过")); assert.ok(!show(waysRaw(), [], "funds").includes("调过"));
  const early = pricedRaw(); for (const f of early.look.funds) f.by = f.by.map(x => x[0] === "fund" ? ["fund", "2029-03-31"] : x); assert.ok(!show(early, [], "funds").includes("调过") && show(early, [], "funds").includes("公司资料：2029-09-30 的基金报告。"), "a valuation older than the report has not overtaken it");
  // How it is worked out says when the prices are taken again; an older list still says what it said.
  assert.ok(fore.includes("每周换价：已上市的按最近收盘价；没上市的有正式新价才改，如新一轮融资，传闻不算；基金有新估值也跟着调。最近一次 " + wholeDay("2030-01-08") + "。名单和比例约每季核对一次，这份是 " + wholeDay("2030-01-01") + "。") && fore.includes("；基金后来又估过一次的，跟着调。「还没有计划」")); const was = show(waysRaw()); assert.ok(was.includes("新的季报、分配通知、上市消息到了就改。这份清单的日期是 " + wholeDay("2030-01-01") + "。") && !was.includes("跟着调"));
  const odd = pricedRaw(); odd.look.moved.rows[0] = ['A&B "x"', 12226000, 'C&D "y"']; const safe = show(odd, ["moved"]); assert.ok(safe.includes("<b>A&amp;B &quot;x&quot;</b><small>C&amp;D &quot;y&quot;</small>")); for (const v of [fore, own, safe, show(shut), show(blind)]) assert.ok(!/NaN|undefined|null|Infinity|\[object/.test(v));
  assert.ok(html.includes("if(el.open)_pevcFolds.add('moved');else _pevcFolds.delete('moved');") && html.includes("pevcMovedView(L,folds.has('moved'))")); // what the owner opened stays open when the page is drawn again
});
// nav-priced:v1 (owner request 2027-01-02) — a request made in shares is worth those shares at the fund's latest value, worked out
// again with every publication. Every name and figure here is made up.
test("nav-priced:v1 — a request in shares follows the fund's latest value, and nothing else does", async () => {
  const { r } = await redeemBox(), more = { units: 8000, priced: "2029-12-31" }, plan = (record, extra = more, cents = 10 * W) => plain(r.evergreenRedeemPlan({ id: "a", cashBy: "2030-02-15", ...record }, {}, cents, "evergreen", "2030-01-10", extra)), kept = x => [x.total, x.est, x.tranches.some(t => Object.hasOwn(t, "count"))];
  // 3,000 of 8,000 units of a holding worth 100,000, whatever was guessed the day it was typed; and the next publication moves it.
  const live = plan({ shares: 3000, estCents: 3333333 }); assert.deepEqual(kept(live), [3750000, true, true]); assert.deepEqual(live.tranches.map(t => [t.label, t.cents, t.est, t.count]), [["首笔", 3750000, true, { shares: 3000, on: "2029-12-31", pct: 100 }]]);
  assert.equal(plan({ shares: 3000 }).total, 3750000, "no guess is needed"); assert.equal(plan({ shares: 3000, estCents: 3333333 }, more, 12 * W).total, 4500000); assert.equal(plan({ shares: 3000, estCents: 3333333, hold: true }).total, 3750000);
  // Where the units or the value are not known the guess stands, or nothing does. An amount the platform confirmed, a payment received, and a request with no shares are left as they are.
  for (const extra of [null, {}, { units: 0 }, { units: -8000 }, { units: NaN }, { units: null }]) { assert.deepEqual(kept(plan({ shares: 3000, estCents: 3333333 }, extra)), [3333333, true, false], JSON.stringify(extra)); assert.equal(plan({ shares: 3000 }, extra).total, null); }
  for (const cents of [null, 0, 10 * W + 0.5]) assert.equal(plan({ shares: 3000, estCents: 3333333 }, more, cents).total, 3333333);
  assert.deepEqual([{ shares: 3000, cents: 3600000 }, { shares: 3000, estCents: 3333333, receivedOn: "2030-01-05" }, { shares: 3000, estCents: 3333333, received: true }, { estCents: 3333333 }, { cents: 3600000 }, {}].map(x => kept(plan(x))), [[3600000, false, false], [3333333, true, false], [3333333, true, false], [3333333, true, false], [3600000, false, false], [10 * W, false, false]]);
  // Taken in part, with a part held back: three payments out of the one sum, each saying what part of it it is.
  const cut = plan({ shares: 3000, dealing: "2029-12-31", acceptedPct: 40, tailPct: 5 }); assert.deepEqual(cut.tranches.map(t => [t.label, t.cents, t.count.pct]), [["首笔", 1425000, 38], ["尾款", 75000, 2], ["顺延部分", 2250000, 60]]); assert.deepEqual(plan({ shares: 3000, dealing: "2029-12-31", tailPct: 5 }).tranches.map(t => t.count.pct), [95, 5]);
  // Requests for all of it between them never come to more than it is worth, so none is cut short further on.
  for (const cents of [10000001, 9999999, 33333333, 5]) { const sum = [2500.5, 1750.25, 3749.25].reduce((n, shares) => n + (plan({ shares }, more, cents).total || 0), 0); assert.ok(sum <= cents && sum >= cents - 3, cents + " " + sum); } assert.equal(plan({ shares: 8000 }, more, 33333333).total, 33333333);
  // In words, and read off the report's own line: no units, no words.
  const words = r.evergreenCountWords; assert.deepEqual([words({ shares: 3000, on: "2029-12-31", pct: 100 }), words({ shares: 4321.98765, on: "", pct: 100 }), words({ shares: 0.5, on: "2029-12-31", pct: 31.635 }), words(undefined)], ["3,000 份 × 2029-12-31 净值", "4,321.9877 份 × 最新净值", "0.5 份 × 2029-12-31 净值 × 31.6%", ""]);
  const line = at => plain(r.evergreenCounted({ getAttribute: k => at[k] ?? null })); assert.deepEqual([line({ "data-units": "4321.506", "data-priced": "2029-12-31" }), line({ "data-units": "8", "data-priced": "昨天" }), line({ "data-units": "8" }), line({}), line({ "data-units": "x" }), line({ "data-units": "-8" }), plain(r.evergreenCounted({})), plain(r.evergreenCounted(null))], [{ units: 4321.506, priced: "2029-12-31" }, { units: 8, priced: "" }, { units: 8, priced: "" }, {}, {}, {}, {}, {}]);
  assert.deepEqual([{ label: { state: "prepare" }, lotList: [1], units: 8 }, { label: { state: "partial" }, units: 8, priced: "2029-12-31" }, { lotList: [] }, null].map(f => plain(r.evergreenRedeemMore(f))), [{ planned: true, lots: [1], units: 8, priced: "" }, { planned: false, units: 8, priced: "2029-12-31" }, { planned: false, lots: [] }, { planned: false }]);
  assert.ok(html.includes("...(typeof evergreenCounted==='function'?evergreenCounted(li):{}),lots:lotList.length,lotList,figuresHtml")); assert.equal((html.match(/evergreenRedeemMore\((?:f|fund)\)\)/g) || []).length, 4, "every place that works a request out knows the same of its fund");
});
test("nav-priced:v1 — the payments, the fund's own sheet, the twelve months and the labels all read that one amount", async () => {
  const { r } = await redeemBox({}, arrivalBlock), p = await lookBox(), today = "2030-01-10", fund = (key, state, extra) => ({ key, name: key, platform: "P", kind: "hedge", strategy: "S", amount: "USD 100,000.00", label: { state }, lotList: [], lots: 1, ...extra }), counted = { units: 8000, priced: "2029-12-31" };
  const funds = [fund("A", "partial", counted), fund("B", "prepare", counted), fund("C", "partial")], redeems = { A: [{ id: "a", requested: "2030-01-02", shares: 3000, estCents: 3333333, cashBy: "2030-02-15" }, { id: "z", shares: 5000, requested: "2030-01-03", cashBy: "2030-05-15" }], B: [{ id: "b", shares: 2000, dealing: "2030-06-30", cashBy: "2030-08-15" }], C: [{ id: "c", shares: 3000, estCents: 3333333, requested: "2030-01-02", cashBy: "2030-02-15" }] };
  const cash = r.evergreenCashModel(funds, redeems, {}, today), rows = plain(cash.items).map(x => [x.key, x.date, x.cents, x.est, x.count?.shares ?? null]); assert.deepEqual(rows, [["A", "2030-02-15", 3750000, true, 3000], ["C", "2030-02-15", 3333333, true, null], ["A", "2030-05-15", 6250000, true, 5000], ["B", "2030-08-15", 2500000, true, 2000]]); assert.equal(cash.total, 15833333);
  // The list of payments: what each rests on stands under it, and only where it was worked out so.
  const view = (c, month) => r.evergreenCashView(c, today, "", { open: true, tab: "cash", month }), open = view(cash, "2030-02"); assert.equal((open.match(/ 份 <span class="whole-day">× /g) || []).length, 3); assert.ok(open.includes("<strong>A · 首笔</strong><small>平台通知 · 最晚 02-20</small><small>3,000 份 <span class=\"whole-day\">× 2029-12-31 净值</span></small></span><span class=\"evergreen-cash-amount\">USD 37,500<small>估</small></span>") && open.includes("<strong>C · 首笔</strong><small>平台通知 · 最晚 02-20</small></span><span class=\"evergreen-cash-amount\">USD 33,333<small>估</small></span>") && open.includes("写着份数的，金额按最新净值每天重算。"));
  const plainCash = r.evergreenCashModel([funds[2]], { C: redeems.C }, {}, today); assert.ok(!view(plainCash, "2030-02").includes("每天重算")); const noDay = r.evergreenCashModel([funds[0]], { A: [{ id: "a", requested: "2030-01-02", shares: 3000 }] }, {}, today); assert.deepEqual([noDay.items.length, noDay.undated.length], [0, 1]); assert.ok(view(noDay, "2030-02").includes("每天重算"), "also of a payment that has no day yet"); const copy = r.evergreenCashText(cash, today); assert.ok(copy.includes("2030-02-15 A 首笔 USD 37,500（估，3,000 份 × 2029-12-31 净值）（最早 ") && copy.includes("2030-02-15 C 首笔 USD 33,333（估）（最早 "));
  // The fund's own sheet: the same amount in the line that heads the request and in its payment, and a word on when to type one.
  const sheet = (f, list) => r.evergreenRedeemView(f, list, {}, today, { open: new Set(), edit: "" }), own = sheet(funds[0], redeems.A); assert.ok(own.includes("<strong>第 1 笔 · 3,000 份（约 USD 37,500）</strong>") && own.includes("<small>3,000 份 <span class=\"whole-day\">× 2029-12-31 净值</span></small></span><span class=\"evergreen-cash-amount\">USD 37,500<small>估</small></span>") && own.includes("<strong>第 2 笔 · 5,000 份（约 USD 62,500）</strong>")); assert.equal((own.match(/填了份数，金额按最新净值自动算，不用填。平台给了正式金额再填，并取消“金额是估算值”。/g) || []).length, 2);
  const other = sheet(funds[2], redeems.C); assert.ok(other.includes("<strong>第 1 笔 · 3,000 份（约 USD 33,333）</strong>") && !other.includes("自动算") && !other.includes("净值</span>")); assert.ok(sheet(funds[2], [{ id: "c", shares: 3000, requested: "2030-01-02" }]).includes("<strong>第 1 笔 · 3,000 份</strong>")); const sure = sheet(funds[0], [{ id: "a", requested: "2030-01-02", shares: 3000, cents: 3600000, cashBy: "2030-02-15" }]); assert.ok(sure.includes("第 1 笔 · USD 36,000</strong>") && !sure.includes("自动算"));
  // The twelve months count the same cents, and the label beside the fund is the same part of it.
  const m = p.futureCashModel(cash, null, today); assert.deepEqual([m.filed, m.planned], [13333333, 2500000]); assert.equal(m.total, cash.total); assert.deepEqual(plain(r.evergreenExits(funds, redeems, cash)), { A: ['<span class="exit-tag" data-state="redeeming">赎回中 全部</span>'], B: ['<span class="exit-tag" data-state="prepare">计划 25%</span>'], C: ['<span class="exit-tag" data-state="redeeming">赎回中 33%</span>'] });
});
test("future-cash:v1 — the same days and amounts as 已申请, from the page's own forecast", async () => {
  const vm = await import("node:vm"), p = await lookBox(), box = { URL, todayStr: () => "2030-01-10" }; vm.createContext(box); vm.runInContext(profileBlock + "\n" + calendarBlock + "\n" + redeemBlock + "\n" + evergreenBlock + ";globalThis.r={evergreenCashModel};", box);
  const fund = (key, state) => ({ key, name: key, kind: "hedge", amount: "USD 90,000.00", label: { state }, lotList: [] }), redeems = { A: [{ id: "a", cents: 4000000, requested: "2030-01-02", dealing: "2030-03-31", cashBy: "2030-04-30", tailPct: 5, tailBy: "2032-04-30" }], B: [{ id: "b", estCents: 2500000, dealing: "2030-06-30", cashBy: "2030-08-15" }], C: [{ id: "c", cents: 1000000, requested: "2030-01-02" }] };
  const cash = box.r.evergreenCashModel([fund("A", "partial"), fund("B", "prepare"), fund("C", "partial")], redeems, {}, "2030-01-10"), m = p.futureCashModel(cash, null, "2030-01-10");
  assert.deepEqual([m.filed, m.planned, sumCents(m.later), sumCents(m.undated)], [3800000, 2500000, 200000, 1000000]); assert.equal(m.total + sumCents(m.later), cash.total, "nothing is lost or counted twice"); assert.deepEqual(plain(m.parts.map(x => x.total)), [0, 3800000, 2500000, 0]);
});
const sumCents = l => l.reduce((n, x) => n + (x.cents || 0), 0);
test("plan-line:v1 — everything held beside the same money kept to the plan, from 100 and year by year", async () => {
  const vm = await import("node:vm");
  const block = html.slice(html.indexOf("/* pevc-desk:v1:start */"), html.indexOf("/* pevc-desk:v1:end */"));
  const box = {}; vm.createContext(box);
  vm.runInContext(block + ";globalThis.p={pevcClean,pevcPlanModel,pevcPlanView,pevcCompareModel,PLAN_LINE};", box);
  const p = box.p, months = [], bench = [];
  for (let y = 2022, m = 12, i = 0; i < 26; i++, m === 12 ? (m = 1, y++) : m++) { const d = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); months.push(d); bench.push([d, Math.round(1000000 * Math.pow(1.01, i) * (i === 5 ? 0.9 : 1))]); }
  const n = months.length, flat = v => Array(n).fill(v);
  // The whole: 1,000,000 that gains 5,000 a month and pays 1,000 a month; 100,000 more is bought in month 3.
  const value = months.map((_, i) => 100000000 + 500000 * i + (i >= 3 ? 10000000 : 0)), gain = months.map((_, i) => 500000 * i), payout = months.map((_, i) => 100000 * i);
  // Hedge funds swing: +2% and −1% in turn on 200,000; evergreen has too little in it to count.
  const hv = [20000000], hg = [0]; for (let i = 1; i < n; i++) { const g = Math.round(hv[i - 1] * (i % 2 ? 0.02 : -0.01)); hv.push(hv[i - 1] + g); hg.push(hg[i - 1] + g); }
  const whole = { months, value, gain, payout, hedge: { value: hv, gain: hg, payout: flat(0) }, evergreen: { value: flat(500000), gain: flat(0), payout: flat(0) } };
  const raw = { asOf: "2025-01-31", bench, whole, funds: [{ key: "A", name: "a", flows: [["2023-01-31", 100, "c"]], nav: [] }] };
  const data = p.pevcClean(raw); assert.equal(data.whole.months.length, 26);
  // asset-targets:2026-12 — the plan is kept to the page's own targets, so the two cannot drift apart.
  const aims = Object.fromEntries([...html.match(/const ASSET_TARGETS=\{([^}]*)\}/)[1].matchAll(/'([^']+)':(\d+)/g)].map(x => [x[1], Number(x[2])]));
  assert.deepEqual(plain(p.PLAN_LINE.shares), ["现金类", "对冲基金", "常青基金", "股票市场"].map(k => aims[k])); assert.equal(aims["PE/VC"] + aims["主题投资"], 0);
  for (const bad of [{ ...whole, months: months.slice(0, 12) }, { ...whole, value: value.slice(1) }, { ...whole, gain: gain.map(v => v + 0.5) }, { ...whole, hedge: null }, { ...whole, months: [...months].reverse() }, { ...whole, value: [0, ...value.slice(1)] }])
    assert.ok(!Object.hasOwn(p.pevcClean({ ...raw, whole: bad }), "whole"), "a malformed reading is left out and the rest is kept");
  assert.equal(p.pevcPlanModel(p.pevcClean({ ...raw, bench: undefined })), null); assert.equal(p.pevcPlanView(null), "");
  const m = p.pevcPlanModel(data);
  assert.equal(m.actual[0], m.plan[0]); assert.equal(m.indexA[0], 100); assert.deepEqual(plain(m.actual), value);
  // Month 1 of the actual: 6,000 earned on 1,000,000 with nothing added.
  assert.ok(Math.abs(m.indexA[1] - 100.6) < 1e-9); assert.equal(m.put[3] - m.put[2], 10000000 - 100000); assert.equal(m.put[1], -100000);
  // Month 1 of the plan: a twentieth at 3% a year, two twentieths at 8% a year with the hedge one 1.5 points above its own mean, seventeen twentieths up 1%.
  const d = 31 / 365, cash = Math.pow(1.03, d) - 1, fund = Math.pow(1.08, d) - 1, mean = (13 * 0.02 - 12 * 0.01) / 25;
  assert.ok(Math.abs(m.indexP[1] / 100 - 1 - (0.05 * cash + 0.05 * (fund + 0.02 - mean) + 0.05 * fund + 0.85 * 0.01)) < 1e-9);
  assert.deepEqual(plain(m.fundMonths), [25, 0]);
  // The index fell 10% in month 5 against its trend: the plan's line shows it, the steady actual does not.
  assert.ok(m.indexP[5] < m.indexP[4] && m.fallP < -0.05 && m.fallA === 0 && m.swingP > m.swingA);
  assert.deepEqual(plain(m.byYear.map(y => [y.year, y.part])), [["2023", false], ["2024", false], ["2025", true]]);
  assert.ok(Math.abs((1 + m.byYear[0].actual) * (1 + m.byYear[1].actual) * (1 + m.byYear[2].actual) - m.indexA[25] / 100) < 1e-9);
  assert.equal(m.gap, m.actual[25] - m.plan[25]);
  const view = p.pevcPlanView(data);
  assert.ok(view.startsWith('<details class="ratio-shadow ratio-plan-line" open><summary>全部资产 对 计划组合（模拟）</summary>'));
  assert.equal((view.match(/data-trend-words=/g) || []).length, 26); assert.equal((view.match(/<polyline /g) || []).length, 2);
  assert.ok(view.includes("现金类 5%（年 3%）＋对冲基金 5%＋常青基金 5%（各年 8%）＋标普 500 85%，不调回（新钱按比例投入）。自 2022-12 起") && view.includes("<span>最大回撤</span>") && view.includes("<td>2025<small>不满一年</small></td>") && view.includes("怎么读（11 条）") && view.includes("对冲 25 个月、常青 0 个月有数") && view.includes("不是投资建议"));
  assert.doesNotMatch(view, /NaN|undefined|Infinity/);
  // plan-read:v2 — the reading under the chart: four short lines, amounts in 万.
  assert.ok(view.includes('<p class="ratio-gap-trend-read" data-trend-read>2025-01-31（起点 100）\n涨到　实际 ') && view.includes('\n当月　实际 ') && /\n金额　实际 [\d,]+ 万 · 计划 [\d,]+ 万 · 90\/10 [\d,]+ 万\n差额　对计划 [+−]?[\d.,]+ 万（当月 [+−]?[\d.,]+ 万）\n　　　对 90\/10 [+−]?[\d.,]+ 万<\/p>/.test(view) && view.includes('绿柱＝实际多，红柱＝实际少') && view.includes('<span>2022-12</span><span><i class="key-actual"></i>实际　<i class="key-plan"></i>按计划　下：累计差额</span><span>2025-01-31</span>') && view.includes('<li><b>下方柱子</b>'));
  // plan-sp:v1 — the same money all in the S&P 500: its index is the benchmark's own, its amount takes the same flows.
  assert.ok(Math.abs(m.indexS[25] / 100 - bench[25][1] / bench[0][1]) < 1e-9 && m.spx.length === 26 && m.gapS === m.actual[25] - m.spx[25] && m.fallS < -0.05);
  // ninety-ten:v1 — the same money a tenth in cash and nine tenths in the index, followed here month by month on its own.
  assert.deepEqual(plain(p.PLAN_LINE.tenth), [10, 0, 0, 90]);
  let idle = 10000000, invested = 90000000, line = 100;
  for (let k = 1; k < 26; k++) {
    const rc = Math.pow(1.03, (Date.parse(months[k]) - Date.parse(months[k - 1])) / 86400000 / 365) - 1, rs = bench[k][1] / bench[k - 1][1] - 1, net = m.put[k] - m.put[k - 1];
    line *= (idle * (1 + rc) + invested * (1 + rs)) / (idle + invested); idle = idle * (1 + rc) + net * 0.1 * (1 + rc / 2); invested = invested * (1 + rs) + net * 0.9 * (1 + rs / 2);
    assert.ok(Math.abs(m.tenth[k] - idle - invested) < 1 && Math.abs(m.indexT[k] - line) < 1e-6, months[k]);
  }
  assert.ok(idle / (idle + invested) < 0.1, "the tenth is not set back"); assert.equal(m.gapT, m.actual[25] - m.tenth[25]);
  assert.ok(m.fallS < m.fallT && m.fallT < 0 && m.swingT < m.swingS && m.tenth[25] < m.spx[25], "with a tenth in cash it falls less, swings less and, in a rising market, ends lower");
  // It stands beside the plan; the index alone is one line of the notes, worked out from the same months.
  const shown = view.slice(0, view.indexOf("怎么读（11 条）")), told = view.slice(shown.length), signed = v => (v >= 0 ? "+" : "−") + (Math.abs(v) * 100).toFixed(1) + "%";
  assert.ok(shown.includes('<p class="ratio-shadow-sum">小字 90/10：九成标普 500＋一成现金，算法同上。</p>'));
  assert.equal((shown.match(/<small>90\/10 [+−]?[\d.,]+(?:%| 万)<\/small>/g) || []).length, 4); assert.doesNotMatch(shown, /对标普|标普 [+−]?[\d.,]+(?:%| 万| ·)/);
  assert.equal((told.match(/<li>/g) || []).length, 11); assert.ok(told.includes("<li><b>标普 90/10</b>") && told.includes("「巴菲特遗嘱」") && told.includes("短期国债") && told.includes("<li><b>CSPX</b>") && told.includes("2018 至 2026 年"));
  assert.ok(told.includes("<li><b>全放标普</b><span>一分现金不留的话：资金加权年化 " + signed(m.moneyS) + "，最大回撤 " + signed(m.fallS) + "，金额差额 " + (m.gapS < 0 ? "−" : "+")));
  assert.ok(html.includes(".ratio-plan-line .ratio-gap-trend-chips{flex-wrap:wrap}.ratio-plan-line .ratio-gap-trend-chips>div{flex:1 1 auto;padding:5px 1px}"), "a long amount widens its own box, and a box that does not fit goes to the next row, instead of being cut");
  // plan-cspx:v1 — with the fund's own line in the pack the plan, 90/10 and the index share follow it, under its name.
  const line2 = months.map((_, i) => Math.round(1e8 * Math.pow(1.0104, i) * (i === 5 ? 0.9 : 1))), pack2 = { ...raw, whole: { ...whole, cspx: line2 } }, data2 = p.pevcClean(pack2);
  assert.deepEqual(plain(data2.whole.cspx), line2); assert.ok(!Object.hasOwn(data.whole, "cspx"));
  for (const bad of [line2.slice(1), line2.map(v => v + 0.5), [0, ...line2.slice(1)], line2.map(String), "x", null, line2.map(() => 1e13)]) assert.deepEqual(plain(p.pevcClean({ ...raw, whole: { ...whole, cspx: bad } })), plain(data), "a damaged line is left out and the rest is kept");
  const m2 = p.pevcPlanModel(data2), near = (x, y) => assert.ok(Math.abs(x - y) < 1e-9, x + " " + y);
  assert.deepEqual([m.fund, m2.fund], [false, true]); assert.deepEqual(plain(m2.actual), plain(m.actual)); assert.deepEqual(plain(m2.indexA), plain(m.indexA)); assert.deepEqual(plain(m2.put), plain(m.put));
  near(m2.indexP[1] / 100 - 1, 0.05 * cash + 0.05 * (fund + 0.02 - mean) + 0.05 * fund + 0.85 * 0.0104); near(m2.indexT[1] / 100 - 1, 0.1 * cash + 0.9 * 0.0104); near(m2.indexS[25] / 100, line2[25] / line2[0]);
  assert.ok(m2.gap < m.gap && m2.gapT < m.gapT && m2.gapS < m.gapS, "dividends put back in: the same money would have come further");
  // The figures of the PE/VC funds stay beside the index as the other pages have it, and the chart needs no such line any more.
  assert.deepEqual(plain(p.pevcCompareModel(data2)), plain(p.pevcCompareModel(data))); assert.deepEqual(plain(p.pevcPlanModel(p.pevcClean({ ...pack2, bench: undefined }))), plain(m2));
  const view2 = p.pevcPlanView(data2), shown2 = view2.slice(0, view2.indexOf("怎么读（12 条）")), told2 = view2.slice(shown2.length); assert.doesNotMatch(view2, /NaN|undefined|Infinity/);
  assert.ok(shown2.includes("（各年 8%）＋CSPX 85%，不调回") && shown2.includes("小字 90/10：九成 CSPX＋一成现金，算法同上。</p>") && !shown2.includes("标普"), "one name in the picture");
  assert.deepEqual([...told2.matchAll(/<li><b>([^<]+)<\/b>/g)].map(x => x[1]), ["资金加权年化", "两条线", "实际", "按计划", "同样的钱", "90/10", "全放 CSPX", "CSPX", "别处的标普", "下方柱子", "假设", "注意"]);
  assert.ok(told2.includes("股息扣 15% 税后自动再投资") && told2.includes("没有用它在伦敦的价格") && told2.includes("每年约低 0.5 个百分点") && told2.includes("资金加权年化 " + signed(m2.moneyS) + "，最大回撤 " + signed(m2.fallS)) && told2.includes("「巴菲特遗嘱」（2013 年致股东信），原文是九成标普 500 基金、一成短期国债。"));
  // From 1,000 万 on an amount has no tenth, or the fourth box would not fit a narrow phone; below that it keeps it.
  const times = (x, k) => ({ value: x.value.map(v => v * k), gain: x.gain.map(v => v * k), payout: x.payout.map(v => v * k) }), large = p.pevcPlanView(p.pevcClean({ ...pack2, whole: { ...pack2.whole, ...times(whole, 200), hedge: times(whole.hedge, 200), evergreen: times(whole.evergreen, 200) } }));
  assert.ok(/<small>90\/10 −\d,\d{3} 万<\/small>/.test(large) && / 对 90\/10 −\d,\d{3} 万/.test(large.replace(/　/g, " ")) && /对计划 [+−]\d{1,3}\.\d 万/.test(large)); assert.doesNotMatch(large, /\d,\d{3}\.\d 万/);
  // money-rate:v1 — the yearly rate beside the amounts is counted by money. Worked out here on its own: with every sum moved in the
  // middle of its month and left to grow at that rate, what went in comes to exactly what is there at the end.
  const at = d => Date.parse(d + "T00:00:00Z") / 864e5, grown = (model, r) => { let all = 0; for (let k = 0; k < n; k++) { const mid = k ? Math.floor((at(months[k]) + at(months[k - 1])) / 2) : at(months[0]), sum = k ? model.put[k] - model.put[k - 1] : model.actual[0]; all += sum * Math.pow(1 + r, (at(months[n - 1]) - mid) / 365.25); } return all; };
  for (const model of [m, m2]) for (const [rate, end] of [[model.moneyA, model.actual], [model.moneyP, model.plan], [model.moneyT, model.tenth], [model.moneyS, model.spx]]) assert.ok(rate > -1 && Math.abs(grown(model, rate) / end[n - 1] - 1) < 1e-9, rate + "");
  // A steady gain gives one rate either way; money that came in before the better months makes the one by money the higher, and the lines keep theirs.
  assert.ok(Math.abs(m.moneyA - m.rateA) < 0.002);
  const lateData = (() => { const v = [100000000], g = [0]; for (let k = 1; k < n; k++) { const up = Math.round(v[k - 1] * (k > 13 ? 0.01 : 0)); v.push(v[k - 1] + up + (k === 13 ? 900000000 : 0)); g.push(g[k - 1] + up); } return p.pevcClean({ ...pack2, whole: { ...pack2.whole, value: v, gain: g, payout: flat(0), cspx: months.map((_, k) => Math.round(1e8 * (k > 13 ? Math.pow(1.02, k - 13) : 1))) } }); })(), late = p.pevcPlanModel(lateData);
  assert.ok(late.moneyA > late.rateA + 0.03 && late.moneyA > 0.1 && Math.abs(late.indexA[n - 1] / 100 - Math.pow(1.01, 12)) < 1e-6, late.moneyA + " " + late.rateA);
  for (const [money, lines] of [[late.moneyA, late.rateA], [late.moneyP, late.rateP], [late.moneyT, late.rateT], [late.moneyS, late.rateS]]) assert.ok(money > lines + 0.02 && signed(money) !== signed(lines), "the two ways are far apart here, so what the page shows can only be one of them");
  const rateBox = (x, name) => x.match(new RegExp("<div><span>" + name + "</span><b>([^<]*)</b><small>计划 ([^<]*)</small><small>90/10 ([^<]*)</small></div>"))?.slice(1);
  for (const [v, model] of [[view, m], [view2, m2], [p.pevcPlanView(lateData), late]]) {
    assert.deepEqual(rateBox(v, "资金加权年化"), [model.moneyA, model.moneyP, model.moneyT].map(signed)); assert.ok(!v.includes("<span>年化</span>"), "one name, one way of counting");
    assert.ok(v.includes("每年分量一样重。这样算每年：实际 " + signed(model.rateA) + "，计划 " + signed(model.rateP) + "，90/10 " + signed(model.rateT) + "。</span>") && v.includes("不含现金余额、融资和 EB-5。"));
  }
  assert.ok(p.pevcPlanView(lateData).includes("一分现金不留的话：资金加权年化 " + signed(late.moneyS) + "，最大回撤 "));
  // Nothing left at the end has no rate by money: a dash, not a nought.
  const gone = p.pevcPlanModel(p.pevcClean({ ...pack2, whole: { ...pack2.whole, value: value.map((v, i) => i === n - 1 ? 0 : v), gain: gain.map((v, i) => i === n - 1 ? v - value[n - 1] : v), payout: flat(0) } }));
  assert.equal(gone.moneyA, null); assert.equal(rateBox(p.pevcPlanView(p.pevcClean({ ...pack2, whole: { ...pack2.whole, value: value.map((v, i) => i === n - 1 ? 0 : v), gain: gain.map((v, i) => i === n - 1 ? v - value[n - 1] : v), payout: flat(0) } })), "资金加权年化")[0], "-");
  // plan-hold:v1 — no year-end reset to the plan's shares.
  assert.ok(!block.includes("part=share.map(v=>v*all)") && block.includes("plan-hold:v1"));
  assert.ok(html.includes("if(typeof planLineMount==='function')planLineMount(root);") && html.includes("const card=root?.querySelector?.('section.ratio-compare');if(!card||card.querySelector('.ratio-plan-line'))return;"));
});
test("sides-view:v1 — 两面看 as a picture: a line for each side, a column for every fund, the claims sorted by how well they stand", async () => {
  const vm = await import("node:vm");
  const cut = name => html.slice(html.indexOf("/* " + name + ":v1:start */"), html.indexOf("/* " + name + ":v1:end */")), sidesBlock = cut("sides-view"), heard = {};
  assert.ok(sidesBlock.length > 1000 && !/fetch\(|saveLedger|innerHTML|localStorage|store\b/.test(sidesBlock), "it draws from what it is given and keeps nothing"); assert.doesNotMatch(sidesBlock, /\(\?<[=!]/, "an older iPhone cannot read a page with a look-behind in it");
  const box = { document: { addEventListener: (kind, fn) => { heard[kind] = fn; } } }; vm.createContext(box);
  vm.runInContext(profileBlock + "\n" + cut("pevc-desk") + "\n" + sidesBlock + ";globalThis.c={pevcClean,pevcCompareSource,evergreenLessonsClean,evergreenLessonsView,sidesFromRates,sidesFromPevc,sidesPicture,sidesSmall,open:()=>_sidesOpen};", box);
  const c = box.c, sound = text => assert.doesNotMatch(text, /NaN|Infinity|undefined|null/);
  // The rows the tables list, asked the same questions one by one: no answer where there is no benchmark or too short a record.
  const row = (name, held, own, spy, gap, draw, steps) => ({ name, held, from: "2020-01-02", own, spy, gap, draw, spyDraw: -6, steps });
  const model = { cls: "对冲基金", held: [row("甲<b>", true, 12.04, 10, 3, -4, 24), row("乙", true, -0.04, 9, -2, -9, 12), row("丙", true, 5, 9, null, -1, 5)], sold: [row("丁", false, 4, 9.5, 0, -6, 6)] };
  const rates = c.sidesFromRates(model);
  assert.deepEqual(plain(rates.asks), ["赚了钱", "跌得比标普少", "跑赢同风险基准"]); assert.equal(rates.note, "每列一笔基金，满一年的共 4 笔；淡的是已清仓的");
  assert.deepEqual(plain(rates.funds.map(f => f.marks)), [[true, true, true], [false, false, false], [true, null, null], [true, true, true]]);
  assert.equal(rates.funds[1].words, "乙 · 2020-01 起\n年化 0.0%，标普 9.0%，每年少 9.0 点"); assert.ok(rates.funds[3].words.startsWith("丁（已清仓） · 2020-01 起\n"));
  const evergreen = c.sidesFromRates({ ...model, cls: "常青基金", sold: [] });
  assert.deepEqual(plain(evergreen.asks), ["赚了钱", "账面跌得比标普少"]); assert.equal(evergreen.note, "每列一笔基金，满一年的共 3 笔"); assert.equal(evergreen.funds[0].marks.length, 2);
  // One column a fund, the furthest ahead first, in every line; each line says how many of those with an answer.
  const picture = c.sidesPicture(rates); sound(picture);
  // The fund page's own rule for paragraphs is the stronger one, so these three name the page themselves.
  assert.match(html, /#p-ratio \.sides-ask\{[^}]*font-size:13px;color:var\(--ink-1\)/); assert.match(html, /#p-ratio \.sides-card-say\{[^}]*font-size:15px;font-weight:600;color:var\(--ink-1\)/); assert.ok(html.includes("#p-ratio .sides-pic[data-sides-now] .sides-read{color:var(--ink-1)}"));
  assert.deepEqual([...picture.matchAll(/<p class="sides-ask"><span>([^<]+)<\/span><b>(\d+)<small> \/ (\d+) 笔/g)].map(m => m.slice(1).join(" ")), ["赚了钱 3 4", "跌得比标普少 2 3", "跑赢同风险基准 2 3", "跑赢标普 1 4"]);
  assert.deepEqual([...picture.matchAll(/<circle class="([a-z ]+)"/g)].map(m => m[1]), ["yes", "yes", "yes sold", "no", "yes", "none", "yes sold", "no", "yes", "none", "yes sold", "no"]);
  assert.deepEqual([...picture.matchAll(/<path class="([a-z ]+)"/g)].map(m => m[1]), ["up", "down", "down sold", "down"]);
  assert.ok(picture.includes("甲&lt;b&gt;") && !picture.includes("甲<b>") && picture.includes('aria-label="跑赢标普：4 笔里 1 笔；最好的每年多 2.0 点，最差的每年少 9.0 点"') && picture.includes(">标普</text>"));
  assert.equal(c.sidesPicture(null), ""); assert.equal(c.sidesPicture({ ...rates, funds: rates.funds.slice(0, 2) }), "", "two funds make no picture");
  const flat = gaps => c.sidesPicture({ unit: "只", note: "n", asks: [], funds: gaps.map((gap, i) => ({ name: "f" + i, sold: false, gap, far: "x", marks: [], words: "w" })) });
  for (const gaps of [[0, 0, 0], [3, 2, 1], [-1, -2, -3]]) sound(flat(gaps)); assert.ok(!flat([3, 2, 1]).includes("标普</text>"), "no label over a bar");
  // PE/VC by money, from the figures its own table is made of.
  const bench = [["2020-12-31", 1000000], ["2021-12-31", 1500000], ["2022-12-31", 2000000]], fund = (key, paid, back, nav) => ({ key, name: "2020-12-" + key, flows: [["2020-12-31", paid, "c"], ...(back ? [["2021-12-31", back, "d"]] : [])], nav: [["2022-12-31", nav]] });
  const source = c.pevcCompareSource(c.pevcClean({ asOf: "2022-12-31", bench, funds: [fund("Aa", 50000000, 60000000, 40000000), fund("Bb", 50000000, 0, 50000000), fund("Cc", 50000000, 0, 30000000)] }));
  assert.deepEqual(plain(source.sides.asks), ["账面没亏本", "本金已收回"]); assert.deepEqual(plain(source.sides.funds.map(f => f.marks)), [[true, true], [true, false], [false, false]]);
  assert.equal(source.sides.funds[0].words, "Aa · 2020-12 起\n投 50 万，收回 60 万，现值 40 万，比标普多 20 万"); assert.equal(source.sides.note, "每列一只基金，共 3 只，算到 2022-12-31");
  assert.ok(c.sidesPicture(source.sides).includes("<span>跑赢标普</span><b>1<small> / 3 只</small></b>"));
  // The short words are optional and bounded; a list written before them keeps its shape and its old look.
  const old = [{ cls: "常青基金", lead: "旧句", points: [{ claim: "更稳", general: "g" }] }], long = "长".repeat(60);
  assert.deepEqual(Object.keys(c.evergreenLessonsClean(old)[0].points[0]), ["claim", "mark", "general", "ours"]); assert.ok(!Object.hasOwn(c.evergreenLessonsClean(old)[0], "good"));
  assert.ok(c.evergreenLessonsView(c.evergreenLessonsClean(old), "常青基金", true, "<i id=pic></i>").startsWith('<details class="fund-actual-list evergreen-lessons" open><summary>两面看 · 1 个说法'));
  const cleaned = c.evergreenLessonsClean([{ cls: "常青基金", asOf: "2030-01-02", lead: "全句", good: long, bad: "慢 <b>", other: 1, barsTitle: "年化", bars: [{ label: "我们", text: "5%", width: 50, own: true }, { label: "指数", text: "10%", width: 100 }], open: ["还要多久"], sources: ["某研究"],
    points: [{ claim: "回报更高吗", mark: "no", general: "研究甲", ours: "记录甲", tag: "回报更高", say: "只有一半" }, { claim: "稳不稳", mark: "half", general: "研究乙", ours: "记录乙", tag: long, say: long, pic: { title: "t", rows: [{ label: "低", text: "−1", width: -50, own: true }, { label: "高", text: "2", width: 100 }, { label: "坏", text: "x", width: 101 }] } }, { claim: "多不多", mark: "half", general: "研究丙", pic: { dots: [{ label: "中", hit: 2, of: 3 }, { label: "坏", hit: 4, of: 3 }] } }, { claim: "快不快", mark: "half", general: "研究丁", pic: { line: { from: "起", to: "到", at: [{ x: 40, text: "中途", own: true }, { x: 140, text: "坏" }] } } }, { claim: "空图", mark: "half", general: "研究戊", pic: { rows: "x" } }],
    who: [{ name: "机构投资者", aim: "求多", edge: "有人", result: "打平", tag: "机构", aimTag: "多赚", edgeTag: "有团队", resultTag: "打平", own: true }] }]);
  const x = cleaned[0]; assert.deepEqual([x.good.length, x.points[1].tag.length, x.points[1].say.length], [18, 10, 24]); assert.ok(!Object.hasOwn(x, "other") && !Object.hasOwn(x.points[4], "pic") && !Object.hasOwn(x.points[2], "say"));
  assert.deepEqual(plain(x.points[1].pic.rows.map(r => r.width)), [-50, 100, 0]); assert.equal(x.points[2].pic.dots.length, 1); assert.equal(x.points[3].pic.line.at.length, 1);
  // First the two sides, then the picture, then the claims folded under a line that already shows their marks.
  const view = c.evergreenLessonsView(cleaned, "常青基金", false, "<i id=pic></i>"); sound(view);
  assert.ok(view.startsWith('<section class="sides" data-sides-class="常青基金"><h3>两面看</h3>') && view.includes("<strong><span>慢 &lt;b&gt;</span></strong>") && !view.includes("慢 <b>"));
  assert.ok(view.indexOf("另一面") < view.indexOf("id=pic") && view.indexOf("id=pic") < view.indexOf("常听到的 5 个说法") && view.includes('aria-label="0 个站得住，4 个对一半，1 个站不住"') && !view.includes("evergreen-lessons\" open"));
  assert.equal((view.match(/data-sides-card="[^"]+" hidden/g) || []).length, 8, "five claims, the investors, the questions and the sources, all closed at first");
  assert.ok(view.includes("</svg>站得住</span><div class=\"sides-chips\"><span>没有</span></div>") && view.indexOf(">稳不稳<") < 0 && view.indexOf('data-sides-open="c1"') < view.indexOf('data-sides-open="c0"'), "the half-true before the untrue");
  for (const words of ["研究甲", "记录甲", "研究乙", "记录乙", "研究丙", "研究丁", "研究戊", "求多", "有人", "打平", "还要多久", "某研究", "全句", "2030-01-02", "不构成投资建议"]) assert.ok(view.includes(words), "nothing written is lost: " + words);
  assert.ok(view.includes('<h5>年化</h5><div class="sides-bar" data-own="true"><span>我们</span><span class="sides-track"><i style="left:0%;width:50%"></i></span><b>5%</b></div>'), "the list's own bars stand behind its first claim");
  // Bars on one scale either side of nought, dots for so many out of so many, places along a line.
  assert.ok(view.includes('<i data-below="true" style="left:0%;width:33.3%"></i><u style="left:33.3%"></u>') && view.includes('<i style="left:33.3%;width:66.7%"></i><u style="left:33.3%"></u>'));
  assert.ok(view.includes('<circle class="on" cx="6" cy="6" r="4.5"/><circle class="on" cx="18" cy="6" r="4.5"/><circle class="off" cx="30" cy="6" r="4"/></svg></span><b>2<small> / 3</small></b>') && view.includes('<b style="left:40%">中途</b>') && view.includes("<span>起</span><span>到</span>")); assert.equal(c.sidesSmall(null), "");
  const small = rows => c.sidesSmall(c.evergreenLessonsClean([{ cls: "常青基金", lead: "x", points: [{ claim: "a", general: "g", pic: { rows } }] }])[0].points[0].pic);
  assert.ok(small([{ label: "兑到", text: "51", width: 51 }]).includes('style="left:0%;width:51%"'), "half of what was asked for fills half the line");
  assert.ok(small([{ label: "头一年" }, { label: "甲", text: "9", width: 9 }]).startsWith('<div class="sides-small"><h5>头一年</h5><div class="sides-bar"><span>甲</span>') && small([{ label: "只有字" }]) === "", "a row without a figure heads the rows under it");
  assert.ok(view.includes('<tr data-own="true"><th scope="row">机构</th><td>多赚</td><td>有团队</td><td>打平</td></tr>'));
  // A tap opens one card and closes the others; it is still open when the page is drawn again, for that class only.
  const el = attrs => ({ attrs, hidden: true, getAttribute: k => attrs[k] ?? null, setAttribute(k, v) { attrs[k] = v; } });
  const buttons = ["c0", "c1"].map(id => el({ "data-sides-open": id, "aria-expanded": "false" })), cards = ["c0", "c1"].map(id => el({ "data-sides-card": id }));
  const root = { ...el({ "data-sides-class": "常青基金" }), querySelectorAll: q => q.includes("open") ? buttons : cards };
  for (const b of buttons) b.closest = q => q === ".sides" ? root : null;
  const press = b => heard.click({ target: { closest: q => q === "[data-sides-open]" ? b : null } });
  press(buttons[1]); assert.deepEqual([c.open(), cards.map(k => k.hidden), buttons.map(b => b.attrs["aria-expanded"])], ["常青基金|c1", [true, false], ["false", "true"]]);
  const again = c.evergreenLessonsView(cleaned, "常青基金", true, ""); assert.ok(again.includes('data-sides-open="c1" aria-expanded="true"') && again.includes('data-sides-card="c1"><p') && again.includes('data-sides-card="c0" hidden'));
  assert.ok(!c.evergreenLessonsView(cleaned.map(l => ({ ...l, cls: "PE/VC" })), "PE/VC", true, "").includes('aria-expanded="true"'));
  press(buttons[1]); assert.deepEqual([c.open(), cards.every(k => k.hidden)], ["", true]);
  // A finger or a mouse along the picture names the column it is over, and stops at the ends.
  const read = { textContent: "" }, band = el({ width: "20" }), pic = { ...el({ "data-sides-words": '["一","二","三"]' }), querySelector: () => read, querySelectorAll: () => [band] };
  const svg = { getBoundingClientRect: () => ({ left: 10, width: 300 }), closest: () => pic }, target = { closest: q => q === ".sides-pic svg" ? svg : null };
  heard.click({ target, clientX: 160 }); assert.deepEqual([read.textContent, band.attrs.x, band.attrs.visibility], ["二", "20", "visible"]);
  heard.pointermove({ target, clientX: -50 }); assert.equal(read.textContent, "一"); heard.touchmove({ target, touches: [{ clientX: 999 }] }); assert.deepEqual([read.textContent, band.attrs.x], ["三", "40"]);
  heard.pointermove({ target: { closest: () => null }, clientX: 160 }); assert.equal(read.textContent, "三", "elsewhere on the page it does nothing");
  // The page hands it the figures its tables are drawn from.
  assert.ok(html.includes("evergreenLessonsView(ui?.lessons,shown,ui?.lessonsOpen,typeof sidesPicture==='function'?sidesPicture(x.sides):'',x.figures)") && html.includes("sides=typeof sidesFromRates==='function'?sidesFromRates(m):null;"));
});
// stale-note:v1, sides-live:v1 (owner request 2026-12-25) — every comparison names the day it runs to and says so once that day
// is more than ten days back; a claim takes the figures the tables under it already have. Every figure here is made up.
test("stale-note:v1, sides-live:v1 — a comparison names its day and says when it is old, and its claims take the tables' figures", async () => {
  const vm = await import("node:vm"), cut = name => html.slice(html.indexOf("/* " + name + ":v1:start */"), html.indexOf("/* " + name + ":v1:end */"));
  let today = "2030-03-11"; const box = { URL, todayStr: () => today, store: { getItem: () => null, setItem() {}, removeItem() {} }, document: { addEventListener() {} } }; vm.createContext(box);
  vm.runInContext([profileBlock, calendarBlock, cut("pevc-desk"), cut("sides-view"), evergreenBlock].join("\n") + ";globalThis.c={staleNote,evergreenCompareView,evergreenCompareSources,evergreenLessonsClean,evergreenLessonsView,pevcClean,pevcModel,pevcView,pevcPlanView,pevcCompareSource,sidesFigures,sidesFill};", box);
  const c = box.c, old = '<b class="risk-bad whole-day">已 11 天没更新</b>', day = d => '<span class="whole-day">' + d + "</span>";
  // A week between two packs and a long weekend stay inside ten days; no day, a wrong one or one still to come says nothing.
  assert.deepEqual(["2030-03-01", "2030-02-28", "", null, "x", "2030-04-01"].map(d => c.staleNote(d)), ["", old, "", "", "", ""]); assert.match(html, /\.ratio-gap-trend-axis>span,\.whole-day\{white-space:nowrap\}/);
  const line = s => c.evergreenCompareView([], [{ cls: "常青基金", ratesHtml: "<i></i>", ...s }]).match(/<p class="evergreen-meta">模拟：(.*?)<\/p>/)[1], begins = "同样的钱，同一天买卖标普 500。";
  assert.equal(line({ asOf: "2030-03-01" }), begins + "算到 " + day("2030-03-01") + "，每个交易日更新。不构成投资建议。"); assert.equal(line({}), begins + "随发布更新，不构成投资建议。");
  assert.equal(line({ asOf: "2030-02-28", weekly: true }), begins + "算到 " + day("2030-02-28") + "，每周更新，" + old + "。不构成投资建议。");
  // The day comes with the report's own picture of the months.
  const axis = { getAttribute: k => ({ "data-trend-day": "2030-03-01", "data-trend-gap": "−1 万" })[k] ?? null }, section = { querySelector: q => q === "h2" ? { textContent: "对冲基金分布" } : q === ".ratio-gap-trend-axis[data-trend-day]" ? axis : q === ".ratio-gap-trend" ? { innerHTML: "<svg></svg>" } : q === "details.ratio-shadow" ? { hidden: true, querySelector: k => k.startsWith("table") ? { outerHTML: "<table></table>" } : null } : null };
  assert.equal(c.evergreenCompareSources({ querySelectorAll: () => [section] })[0].asOf, "2030-03-01");
  // The plan's picture and the page of money paid in and back say it too, and the PE/VC comparison is a weekly one.
  const months = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2029, i + 1, 0)).toISOString().slice(0, 10)), flat = v => months.map(() => v), part = v => ({ value: flat(v), gain: flat(0), payout: flat(0) });
  const data = c.pevcClean({ asOf: months.at(-1), bench: months.map((d, i) => [d, 1000000 + i * 10000]), whole: { months, ...part(50000000), hedge: part(1000000), evergreen: part(1000000) }, funds: [{ key: "A", name: "2029-01-Aa", flows: [[months[0], 5000000, "c"]], nav: [[months.at(-1), 6000000]] }] });
  assert.equal(months.at(-1), "2030-02-28"); assert.deepEqual([c.pevcCompareSource(data).asOf, c.pevcCompareSource(data).weekly], ["2030-02-28", true]);
  const plan = () => c.pevcPlanView(data), money = () => c.pevcView(c.pevcModel(data, today), { tab: "pace" });
  assert.ok(plan().includes("自 2029-01 起，算到 " + day("2030-02-28") + "，" + old + "。同样的钱同月进出。") && money().includes("截至 2030-02-28（" + old + "） · 出资、收回和现值来自")); today = "2030-03-10"; assert.ok(!plan().includes("没更新") && !money().includes("没更新") && money().includes("截至 2030-02-28 · 出资、收回和现值来自"));
  // Which words stand for a figure, and what must hold: optional, and a list with one entry out of shape is no list.
  const clean = q => plain(c.evergreenLessonsClean([{ cls: "对冲基金", good: "好", bad: "坏", lead: "句", points: [{ claim: "高吗", mark: "half", general: "g", ...q }] }])[0].points[0]), live = [["10 笔", "count"], ["5.0%", "own"], ["10.0%", "same"]], holds = [["own", "<", "same"], ["own", ">", "cash", 1.2], ["low", "<", 0]];
  assert.deepEqual([clean({ live, holds }).live, clean({ live, holds }).holds], [live, holds]); assert.ok(!Object.hasOwn(clean({}), "live") && !Object.hasOwn(clean({}), "holds"));
  for (const bad of [[...live, ["1", "other"]], [...live, ["5.0%", "spy"]], [["长".repeat(21), "own"]], [["", "own"]], [["5.0%"]], Array.from({ length: 7 }, (_, i) => ["第" + i, "own"]), "x", [null]]) assert.ok(!Object.hasOwn(clean({ live: bad }), "live"), JSON.stringify(bad));
  for (const bad of [[["own", "=", "spy"]], [["own", "<"]], [["other", "<", 1]], [["own", "<", "other"]], [["own", "<", "spy", "2"]], [...holds, holds[0]], {}]) assert.ok(!Object.hasOwn(clean({ holds: bad }), "holds"), JSON.stringify(bad));
  // The tables' figures by name and in their own words: the class with its sold funds, and the furthest apart of the longer held.
  const model = { cls: "对冲基金", groups: [{ label: "现持有", count: 8, own: 9, spy: 9, pct: 9 }, { label: "含已清仓", count: 12, own: 6.04, spy: 12.06, pct: 5.5 }], held: [{ beta: -0.04 }, { beta: 0.3 }], sold: [{ beta: 1.24 }, { beta: null }] }, f = c.sidesFigures(model, 4, "2030-03-01", "−1 万");
  assert.deepEqual(plain(f.text), { count: "12 笔", own: "6.0%", spy: "12.1%", same: "5.5%", cash: "4.0%", low: "0.0", high: "1.2", day: "2030-03-01", gap: "−1 万" }); assert.deepEqual([f.value.own, f.value.low], [6.04, -0.04]);
  assert.ok(Object.hasOwn(c.sidesFigures({ ...model, cls: "常青基金" }, 4, "", "").text, "world") && !Object.hasOwn(c.sidesFigures({ ...model, cls: "常青基金" }, 4, "", "").text, "day")); assert.equal(c.sidesFigures({ ...model, groups: [] }, 4, "", ""), null);
  // All of a claim's figures or none of them, never part of a longer number, and the bars drawn again to the new ones.
  const claim = { claim: "高吗", mark: "half", general: "g", ours: "10 笔年化 5.0%，不是 15.0%；同风险 10.0%，110.0% 不变", live, holds, pic: { title: "年化", rows: [{ label: "我们", text: "5.0%", width: 50, own: true }, { label: "同风险", text: "10.0%", width: 100 }] } };
  const filled = c.sidesFill(claim, f); assert.equal(filled.ours, "12 笔年化 6.0%，不是 15.0%；同风险 5.5%，110.0% 不变"); assert.deepEqual(plain(filled.pic.rows.map(r => [r.text, r.width])), [["6.0%", 100], ["5.5%", 92]]); assert.equal(claim.pic.rows[0].width, 50, "the pack's own words are left as they are");
  const short = { value: { own: 6 }, text: { own: "6.0%" } }; for (const some of [short, null, undefined]) { const kept = c.sidesFill(claim, some); assert.deepEqual([kept.ours, kept.pic, kept.moved], [claim.ours, claim.pic, false]); }
  assert.deepEqual(plain(c.sidesFill({ ...claim, live: [["−0.5", "low"], ["1.0", "high"]], ours: "从 −0.5 到 1.0", pic: { rows: [{ label: "低", text: "−0.5", width: -50 }, { label: "高", text: "1.0", width: 100 }] } }, { value: {}, text: { low: "−0.6", high: "1.2" } })).pic.rows.map(r => r.width), [-50, 100]);
  // A sentence whose condition no longer holds is not shown as if it did; with the figures the pack was written to, it stands.
  assert.equal(filled.moved, true); assert.equal(c.sidesFill(claim, { value: { own: 5, same: 10, cash: 4, low: -1 }, text: f.text }).moved, false); assert.equal(c.sidesFill({ ...claim, holds: [["own", "<", "same", 0.5]] }, { value: { own: 5, same: 10 }, text: f.text }).moved, true);
  const list = c.evergreenLessonsClean([{ cls: "对冲基金", asOf: "2030-01-02", lead: "句", good: "好", bad: "坏", points: [{ ...claim, say: "只有一半" }, { claim: "稳吗", mark: "half", general: "g", ours: "o", say: "还算稳" }] }]), view = figures => c.evergreenLessonsView(list, "对冲基金", true, "", figures);
  assert.ok(view(f).includes("<span>数字变了，这句判断待重写。</span>") && view(f).includes(">高吗 · 待重写</button>") && !view(f).includes("只有一半") && view(f).includes("<span>还算稳</span>") && view(f).includes("和下面表格相同的数字直接取自表格，其余不随数据更新。"));
  assert.ok(view(null).includes("<span>只有一半</span>") && !view(null).includes("待重写") && view(null).includes("说法为人工整理（2030-01-02），不随数据更新。") && view(null).includes("10 笔年化 5.0%"));
  assert.ok(c.evergreenLessonsView(list.map(l => ({ ...l, cls: "PE/VC" })), "PE/VC", true, "").includes("说法为人工整理（2030-01-02）；我们自己的数字每周更新。")); assert.doesNotMatch(view(f) + view(null), /NaN|Infinity|undefined|null/);
  assert.ok(html.includes("figures=typeof sidesFigures==='function'?sidesFigures(m,a.cash,asOf,axis?.getAttribute('data-trend-gap')||''):null;"), "the figures come from the model its tables are drawn from");
});
test("market-view:v1 — the private markets beside the S&P 500: three spans a row, then the good funds of a kind beside the poor ones", async () => {
  const vm = await import("node:vm"), heard = {}, memory = new Map();
  const cut = name => html.slice(html.indexOf("/* " + name + ":v1:start */"), html.indexOf("/* " + name + ":v1:end */")), block = cut("market-view");
  assert.ok(block.length > 1000 && !/fetch\(|saveLedger|innerHTML|localStorage|setItem/.test(block), "it draws from what it is given and writes nothing"); assert.doesNotMatch(block, /\(\?<[=!]/, "an older iPhone cannot read a page with a look-behind in it");
  const box = { URL, todayStr: () => "2030-07-01", store: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); }, removeItem: k => { memory.delete(k); } }, document: { addEventListener: (kind, fn) => { (heard[kind] ??= []).push(fn); }, getElementById: () => null } }; vm.createContext(box);
  vm.runInContext([profileBlock, calendarBlock, cut("sides-view"), block, evergreenBlock].join("\n") + ";globalThis.c={marketClean,marketStored,marketView,marketSpread,evergreenCompareView,evergreenPackRead,evergreenPackApply,open:_marketOpen};", box);
  const c = box.c, sound = text => assert.doesNotMatch(text, /NaN|Infinity|undefined|null/);
  const raw = { asOf: "2030-06-30", lead: "甲<b>领先；近 5 年落后", base: [1000, 1049, 1100], other: 1, groups: [
    { name: "第一类", earn: "赚甲", kinds: "子一、子二", rows: [
      { name: "子一", scope: "某国 · 已扣费", r: [500, 1250, 1195], facts: [["指数", "某指数"], ["没有字", ""], "x"], other: 1 },
      { name: "子二", scope: "某国 · 未扣费", r: [1044, null, 1104] }, { name: "子一", r: [1, 2, 3] }] },
    { name: "第二类", rows: [{ name: "子三", scope: "全球", to: "2029-12-31", base: [900, 900, 900], r: [-200, 700, 805], rough: [2, 7] },
      { name: "缺标普", to: "2029-12-31", r: [1, 2, 3] }, { name: "缺日期", base: [1, 2, 3], r: [1, 2, 3] }, { name: "有小数", r: [1.5, 2, 3] }, { name: "少一个", r: [1, 2] }, { name: "全没有", r: [null, null, null] }] },
    { name: "空的一类", rows: [] }],
    spread: { title: "好坏差多少", note: "说明", base: 1049, rows: [{ name: "子一", low: -300, mid: 400, high: 1500 }, { name: "子三", low: 200, high: 800 }, { name: "倒过来", low: 9, high: 1 }, { name: "点在外面", low: 1, mid: 9, high: 5 }] },
    notes: [["要点", "一句话"], ["没有字", ""]], sources: [{ text: "某报告", url: "https://example.com/a.pdf" }, { text: "坏链接", url: "javascript:alert(1)" }] };
  // What does not hold together is left out: a second row of one name, half a benchmark, a part of a hundredth, a link that is not one.
  const x = c.marketClean(raw);
  assert.deepEqual(plain(x.groups.map(g => [g.name, g.rows.map(r => r.name)])), [["第一类", ["子一", "子二"]], ["第二类", ["子三"]]]);
  assert.deepEqual(plain(x.groups[0].rows[0]), { name: "子一", scope: "某国 · 已扣费", r: [500, 1250, 1195], rough: [], facts: [["指数", "某指数"]] }); assert.deepEqual(plain(x.groups[1].rows[0].rough), [2]);
  assert.deepEqual([x.spread.rows.map(r => r.name).join(), x.notes.length, x.sources.length, Object.hasOwn(x, "other")], ["子一,子三", 1, 1, false]);
  for (const bad of [null, [], "x", {}, { ...raw, asOf: "2030" }, { ...raw, base: [1000, null, 1100] }, { ...raw, groups: [] }]) assert.equal(c.marketClean(bad), null);
  assert.ok(!Object.hasOwn(c.marketClean({ ...raw, spread: undefined }), "spread")); assert.deepEqual(plain(c.marketClean(plain(x))), plain(x), "clean once, clean always");
  // By hand, in tenths as printed: the S&P 500 at 10.0, 10.5 and 11.0. First row 5.0, 12.5, 12.0, so 5.0 less, 2.0 more, 1.0 more; second 10.4, none, 11.0;
  // third beside its own 9.0: 11.0 less, 2.0 less, 0.9 less. One scale from 11.0 below to 2.0 above: 13.0 wide, the line at 84.6%.
  const view = c.marketView(x), row = name => { const i = view.indexOf('data-market-fold="k|' + name + '"'); return view.slice(i, view.indexOf("</details>", i)); }; sound(view);
  const cells = name => [...row(name).matchAll(/<span class="market-cell"><b>(.*?)<\/b>(?:<span class="market-bar">(?:<i data-side="(\w+)" style="left:([\d.]+)%;width:([\d.]+)%"><\/i>)?<u style="left:([\d.]+)%"><\/u><\/span>)?<\/span>/g)].map(m => m.slice(1).filter(v => v !== undefined).join(" "));
  assert.deepEqual(cells("子一"), ["5.0% down 46.2 38.5 84.6", "12.5% up 84.6 15.4 84.6", "12.0% up 84.6 7.7 84.6"]);
  assert.deepEqual(cells("子二"), ["10.4% level 84.6 3.1 84.6", "-", "11.0% 84.6"]); assert.deepEqual(cells("子三"), ["−2.0% down 0 84.6 84.6", "7.0% down 69.2 15.4 84.6", "<small>约 </small>8.1% level 77.7 6.9 84.6"]);
  assert.ok(row("子一").includes("每年平均，近 5 年少 5.0 点，近 10 年多 2.0 点，近 15 年多 1.0 点。</span>") && row("子二").includes("每年平均，近 5 年多 0.4 点，近 15 年一样。</span>") && row("子三").includes("近 15 年少 0.9 点。标普同期 9.0%、9.0%、9.0%。") && row("子三").includes("<small>到 2029-12</small>"));
  assert.ok(row("子一").includes('aria-label="子一：近 5 年 5.0%，比标普少 5.0 点；近 10 年 12.5%，比标普多 2.0 点；近 15 年 12.0%，比标普多 1.0 点"') && row("子一").includes("<li><b>指数</b><span>某指数</span></li>"));
  assert.ok(view.includes('<div class="market-lead"><span>甲&lt;b&gt;领先；</span><span>近 5 年落后</span></div>') && !view.includes("甲<b>") && view.includes("<b>第一类</b><span>赚甲 · 子一、子二</span>") && view.includes("<b>第二类</b><span></span>"));
  assert.ok(view.includes('<b>标普 500</b><small>含股息</small></span><span class="market-cell"><b>10.0%</b></span><span class="market-cell"><b>10.5%</b></span><span class="market-cell"><b>11.0%</b></span>'));
  assert.ok(view.includes("看数字要注意 · 1 条") && view.includes('<li><a href="https://example.com/a.pdf" target="_blank" rel="noopener noreferrer">某报告</a></li>') && view.includes("截至 2030-06-30，人工整理") && view.includes("不构成投资建议") && !view.includes(" open"));
  assert.equal(c.marketView(null), ""); sound(c.marketView(c.marketClean({ ...raw, groups: [{ name: "同", rows: [{ name: "一样", r: raw.base }] }], spread: undefined, notes: undefined, sources: undefined, lead: undefined })));
  // The middle half of the funds, 3.0 below nought to 15.0, on a line 18.0 long: nought at 16.7%, the S&P 500 at 75%, green past it, the middle fund at 38.9%.
  const spread = c.marketSpread(x.spread); assert.ok(view.includes(spread)); assert.equal(c.marketSpread(undefined), "");
  assert.ok(spread.includes('<i style="left:0%;width:75%"></i><i data-side="up" style="left:75%;width:25%"></i><u style="left:75%"></u><em style="left:38.9%"></em></span><b>−3.0～15.0%</b>') && spread.includes('<b style="left:16.7%">0</b><b style="left:75%">标普 10.5%</b>'));
  assert.ok(spread.includes('<i style="left:27.8%;width:33.3%"></i><u style="left:75%"></u></span><b>2.0～8.0%</b>'), "a kind whose better quarter starts under the line has no green"); assert.ok(spread.includes('aria-label="好坏差多少：子一 −3.0% 到 15.0%，正中间 4.0%；子三 2.0% 到 8.0%；标普 10.5%"'));
  // The page's own mark before a folded row would take the first column of the row, opened or not.
  assert.ok(html.includes("#p-ratio .market-kind>summary::before,#p-ratio .market-kind[open]>summary::before{content:none}"));
  // One more button beside the classes held, last, and only when the pack has brought the part; the hurdle cards keep their places.
  const sources = ["常青基金", "对冲基金"].map(cls => ({ cls, ratesHtml: "<i>读数" + cls + "</i>" })), desk = (cls, market) => c.evergreenCompareView([], sources, cls, { market }), kinds = text => [...text.matchAll(/data-evergreen-compare="([^"]+)" aria-pressed="(\w+)"/g)].map(m => m[1] + " " + m[2]);
  assert.deepEqual(kinds(desk("私募市场", x)), ["常青基金 false", "对冲基金 false", "私募市场 true"]); assert.ok(desk("私募市场", x).includes(view) && !desk("私募市场", x).includes("读数") && !desk("私募市场", x).includes("模拟："));
  assert.equal((desk("私募市场", x).match(/class="evergreen-compare-hurdle" data-compare-class="[^"]+" hidden/g) || []).length, 2);
  assert.deepEqual(kinds(desk("对冲基金", x)), ["常青基金 false", "对冲基金 true", "私募市场 false"]); assert.ok(!desk("对冲基金", x).includes('class="market"')); assert.deepEqual(kinds(desk("私募市场", null)), ["常青基金 true", "对冲基金 false"]);
  assert.deepEqual(kinds(c.evergreenCompareView([], sources.slice(0, 1), "", { market: x })), ["常青基金 true", "私募市场 false"]); assert.equal(c.evergreenCompareView([], [], "私募市场", { market: x }), "");
  // It arrives in the pack, whole; a later pack without it leaves it alone, and a damaged one brings nothing.
  const pack = more => JSON.stringify({ schema: "fee-console.evergreen-pack.v1", funds: [], ...more });
  assert.equal(c.evergreenPackApply(pack({ market: raw })), "已导入 私募市场 3 类。"); assert.deepEqual(plain(c.marketStored()), plain(x));
  c.evergreenPackApply(pack({ reading: [{ title: "T", url: "https://example.com/t" }] })); assert.equal(c.marketStored().groups.length, 2); assert.equal(c.evergreenPackApply(pack({ market: { groups: 1 } })), "文本里没有可导入的内容。");
  memory.set("feeConsole.evergreen.market.v1", "[1]"); assert.equal(c.marketStored(), null); memory.delete("feeConsole.evergreen.market.v1"); assert.equal(c.marketStored(), null);
  assert.ok(html.includes("lessonsOpen:_evergreenLessonsOpen,market:typeof marketStored==='function'?marketStored():null})"));
  // What is opened is still open when the page is drawn again.
  const toggle = (id, open) => { for (const fn of heard.toggle) fn({ target: { open, classList: { contains: () => false }, getAttribute: k => k === "data-market-fold" ? id : null } }); };
  toggle("k|子一", true); toggle("sources", true); toggle(null, true); assert.deepEqual([...c.open], ["k|子一", "sources"]);
  const again = c.marketView(x); assert.ok(again.includes('data-market-fold="k|子一" open>') && again.includes('data-market-fold="sources" open>') && again.includes('data-market-fold="k|子三">')); toggle("k|子一", false); assert.equal(c.open.has("k|子一"), false);
});
test("pevc-compare:v1 — the PE/VC funds beside the same money in the S&P 500, month by month and fund by fund", async () => {
  const vm = await import("node:vm");
  const block = html.slice(html.indexOf("/* pevc-desk:v1:start */"), html.indexOf("/* pevc-desk:v1:end */"));
  const box = {}; vm.createContext(box);
  vm.runInContext(block + ";globalThis.p={pevcClean,pevcBenchAt,pevcCompareModel,pevcCompareSource};", box);
  const p = box.p, bench = [["2020-12-31", 1000000], ["2021-12-31", 1500000], ["2021-06-30", 1200000], ["2022-12-31", 2000000], ["2022-12-31", 9], ["bad", 5], ["2023-01-31", 0]];
  const raw = { asOf: "2022-12-31", bench, funds: [
    { key: "A", name: "2020-12-Alpha<b>", account: "ACC", flows: [["2020-12-31", 10000000, "c"], ["2021-12-31", 3000000, "d"]], nav: [["2021-12-31", 9000000], ["2022-12-31", 15000000]] },
    { key: "B", name: "2021-06-Beta", flows: [["2021-06-30", 6000000, "c"]], nav: [] }] };
  const data = p.pevcClean(raw);
  assert.deepEqual(plain(data.bench), [["2020-12-31", 1000000], ["2021-06-30", 1200000], ["2021-12-31", 1500000], ["2022-12-31", 2000000]], "sorted, one a day, whole and positive");
  assert.ok(!Object.hasOwn(p.pevcClean({ ...raw, bench: undefined }), "bench") && !Object.hasOwn(p.pevcClean({ ...raw, bench: [["2020-12-31", 1]] }), "bench"), "a pack without the index is read as before");
  assert.equal(p.pevcBenchAt(data.bench, "2019-01-01"), 1000000); assert.equal(p.pevcBenchAt(data.bench, "2030-01-01"), 2000000);
  assert.ok(Math.abs(p.pevcBenchAt(data.bench, "2022-07-01") - 1750000) < 1500, "between two month ends, in proportion to the days");
  const m = p.pevcCompareModel(data);
  // A: 100,000 at 1.0 is 10 units; 30,000 out at 1.5 is 2 units; 8 units at 2.0 are 160,000 beside a value of 150,000.
  const [a, b] = m.funds; assert.deepEqual([a.paid, a.back, a.nav, a.shadow, a.gap], [10000000, 3000000, 15000000, 16000000, -1000000]); assert.equal(a.short, "Alphab");
  assert.deepEqual([b.nav, b.shadow, b.gap, b.valued], [0, 10000000, -10000000, ""]);
  assert.deepEqual([m.paid, m.back, m.nav, m.shadow, m.gap], [16000000, 3000000, 15000000, 26000000, -11000000]);
  assert.ok(m.own !== null && m.sp !== null && m.sp > m.own);
  // Month ends: A alone at cost, then B joins at cost; at the end B, never valued, still stands at what was paid in.
  assert.deepEqual(plain(m.trend), { days: ["2020-12-31", "2021-06-30", "2021-12-31", "2022-12-31"], gapCents: [0, -2000000, -4500000, -5000000], netCents: [10000000, 16000000, 13000000, 13000000] });
  assert.equal(p.pevcCompareModel(p.pevcClean({ ...raw, bench: undefined })), null); assert.equal(p.pevcCompareSource(null), null);
  const s = p.pevcCompareSource(data);
  assert.equal(s.cls, "PE/VC"); assert.equal((s.ratesHtml.match(/data-trend-words=/g) || []).length, 4);
  assert.ok(s.ratesHtml.includes("<span>本类年化</span>") && s.ratesHtml.includes("<span>投标普年化</span>") && s.ratesHtml.includes('<b class="risk-bad">−11 万</b>') && s.ratesHtml.includes("估值滞后"));
  assert.ok(s.gapHtml.includes("2 只：投入合计 USD 160,000，已收回 USD 30,000，现值 USD 150,000；同样的钱投标普现在剩 USD 260,000。"));
  assert.ok(s.gapHtml.indexOf("Beta") < s.gapHtml.indexOf("Alphab") && s.gapHtml.includes('<td class="risk-bad">−10,000</td>') && s.gapHtml.includes("<tfoot><tr><td>合计</td><td>150,000</td><td>260,000</td>"), "the furthest behind first");
  assert.ok(!/<b>|Alpha</.test(s.gapHtml.replace(/<\/?(p|table|thead|tbody|tfoot|tr|th|td|small)[^>]*>/g, "")), "names are escaped");
  assert.ok(s.noteHtml.includes("怎么读（8 条）") && s.noteHtml.includes("与总览不同") && s.noteHtml.includes("与「另列」不同") && s.noteHtml.includes("算到 2022-12-31") && s.noteHtml.includes("不是投资建议"));
  assert.ok(html.includes("const third=parts.length&&typeof pevcCompareSource==='function'&&typeof pevcStored==='function'?pevcCompareSource(pevcStored()):null;if(third)parts.push(third);"), "the comparison part takes it as one more class");
});

// pevc-valued:v1 (owner request 2027-01-02) — made-up funds and figures only.
test("pevc-valued:v1 — a price moved along with money paid in or back is not a new valuation", async () => {
  const vm = await import("node:vm");
  const block = html.slice(html.indexOf("/* pevc-desk:v1:start */"), html.indexOf("/* pevc-desk:v1:end */")), box = {}; vm.createContext(box);
  vm.runInContext(block + ";globalThis.p={pevcClean,pevcModel,pevcView,pevcCompareModel,pevcCompareSource,pevcValued};", box);
  const p = box.p, W = 1e6, at = (flows, navs) => plain(p.pevcValued(flows, navs)), put = (on, put = 0, back = 0, cost = false) => ({ on, put, back, cost });
  // Money in on top of an older valuation; money back taken off one; two in a row, both kinds of money back.
  assert.deepEqual(at([["2030-10-22", 9 * W, "c"]], [["2030-06-30", 50 * W], ["2030-10-22", 59 * W]]), put("2030-06-30", 9 * W));
  assert.deepEqual(at([["2030-11-15", 3 * W, "d"]], [["2030-09-30", 50 * W], ["2030-11-15", 47 * W]]), put("2030-09-30", 0, 3 * W));
  assert.deepEqual(at([["2030-08-05", 2 * W, "r"], ["2030-09-09", 5 * W, "i"], ["2030-10-02", W, "c"]], [["2030-06-30", 50 * W], ["2030-08-05", 48 * W], ["2030-09-09", 43 * W], ["2030-10-02", 44 * W]]), put("2030-06-30", W, 7 * W));
  // In and back on one day by the same amount: the value stands still, and it is still not a valuation.
  assert.deepEqual(at([["2030-08-01", 2 * W, "c"], ["2030-08-01", 2 * W, "r"]], [["2030-06-30", 50 * W], ["2030-08-01", 50 * W]]), put("2030-06-30", 2 * W, 2 * W));
  // A real valuation ends the walk back, also one that falls on a day money moved, and one that says what the last one said.
  assert.deepEqual(at([["2030-12-31", 7 * W, "c"]], [["2030-06-30", 50 * W], ["2030-12-31", 60 * W]]), put("2030-12-31"));
  assert.deepEqual(at([], [["2030-06-30", 50 * W], ["2030-09-30", 50 * W]]), put("2030-09-30"));
  assert.deepEqual(at([["2030-08-01", 2 * W, "c"], ["2030-10-22", 9 * W, "c"]], [["2030-06-30", 50 * W], ["2030-08-01", 52 * W], ["2030-09-30", 55 * W], ["2030-10-22", 64 * W]]), put("2030-09-30", 9 * W), "only what moved since that valuation");
  // Money on the very day of the older valuation is already in it. Units times price are out by cents; a dollar is the limit.
  assert.deepEqual(at([["2030-06-30", 4 * W, "c"], ["2030-10-22", 9 * W, "c"]], [["2030-03-31", 40 * W], ["2030-06-30", 50 * W], ["2030-10-22", 59 * W]]), put("2030-06-30", 9 * W));
  for (const [off, on] of [[100, "2030-06-30"], [-100, "2030-06-30"], [101, "2030-10-22"], [-101, "2030-10-22"]]) assert.equal(at([["2030-10-22", 9 * W, "c"]], [["2030-06-30", 50 * W], ["2030-10-22", 59 * W + off]]).on, on, String(off));
  // Still at what was paid in, over one payment or more, less what came back: never valued, and no day is named. Sold or paid out to nothing there is no valuation to name; written down to nothing there is.
  assert.deepEqual(at([["2030-02-01", 5 * W, "c"]], [["2030-02-01", 5 * W]]), put("", 0, 0, true)); assert.deepEqual(at([["2030-02-01", 5 * W, "c"]], []), put(""));
  assert.deepEqual(at([["2030-02-01", 5 * W, "c"], ["2030-02-01", W, "r"], ["2030-05-01", 3 * W, "c"], ["2030-08-01", 2 * W, "d"]], [["2030-02-01", 4 * W], ["2030-05-01", 7 * W], ["2030-08-01", 5 * W]]), put("", 0, 3 * W, true));
  for (const [off, cost] of [[100, true], [-100, true], [101, false], [-101, false]]) assert.deepEqual(at([["2030-02-01", 5 * W, "c"]], [["2030-02-01", 5 * W + off]]), put(cost ? "" : "2030-02-01", 0, 0, cost), String(off));
  assert.deepEqual(at([["2030-02-01", 5 * W, "c"]], [["2030-02-01", 5 * W], ["2030-06-30", 5 * W]]), put("2030-06-30"), "a valuation that says the cost is one");
  for (const [paid, kind] of [[6 * W, "d"], [8 * W, "s"]]) assert.deepEqual(at([["2030-02-01", 5 * W, "c"], ["2030-11-15", paid, kind]], [["2030-09-30", 6 * W], ["2030-11-15", 0]]), put(""));
  assert.deepEqual(at([["2030-02-01", 5 * W, "c"], ["2030-03-01", W, "d"]], [["2030-09-30", 6 * W], ["2030-12-31", 0]]), put("2030-12-31")); assert.deepEqual(at([["2030-02-01", 5 * W, "c"], ["2030-02-01", 5 * W, "s"]], [["2030-02-01", 0]]), put(""));
  // Both places that name the day say the real one; nothing else about the funds moves.
  const raw = { asOf: "2030-12-31", bench: [["2028-12-31", 1000000], ["2030-12-31", 1500000]], funds: [
    { key: "A", name: "2029-01-Alpha", account: "ACC", flows: [["2029-01-05", 50 * W, "c"], ["2030-10-22", 9.5 * W, "c"]], nav: [["2030-06-30", 55 * W], ["2030-10-22", 64.5 * W]] },
    { key: "B", name: "2029-02-Beta", flows: [["2029-02-05", 40 * W, "c"], ["2030-11-15", 6 * W, "d"]], nav: [["2030-09-30", 44 * W], ["2030-11-15", 38 * W]] },
    { key: "C", name: "2029-03-Gamma", flows: [["2029-03-05", 30 * W, "c"], ["2030-10-10", 4 * W, "c"], ["2030-11-11", W, "d"]], nav: [["2030-09-30", 33 * W], ["2030-10-10", 37 * W], ["2030-11-11", 36 * W]] },
    { key: "D", name: "2029-04-Delta", flows: [["2029-04-05", 20 * W, "c"]], nav: [["2030-09-30", 21 * W]] },
    { key: "E", name: "2029-05-Epsilon", flows: [["2029-05-05", 10 * W, "c"]], nav: [] },
    { key: "F", name: "2029-06-Zeta", flows: [["2029-06-05", 10 * W, "c"], ["2030-10-28", 12 * W, "s"]], nav: [["2030-09-30", 11 * W], ["2030-10-28", 0]] },
    { key: "G", name: "2029-07-Eta", flows: [["2029-07-05", 10 * W, "c"], ["2030-10-29", W, "d"]], nav: [["2029-07-05", 10 * W], ["2030-10-29", 9 * W]] },
    { key: "H", name: "2029-08-Theta", flows: [["2029-08-05", 10 * W, "c"]], nav: [["2029-08-05", 10 * W]] }] };
  const m = p.pevcModel(p.pevcClean(raw), "2030-12-31"), funds = p.pevcView(m, { tab: "funds" }), line = (name, until) => funds.slice(funds.indexOf("<strong>" + name), until ? funds.indexOf("<strong>" + until) : undefined).replace(/<[^>]+>/g, "");
  assert.match(line("Alpha", "Beta"), /现值 64\.5 万 · 年化 [\d.-]+%现值按 2030-06-30 的估值，加上之后投入的 9\.5 万还没有收回/);
  assert.match(line("Beta", "Gamma"), /现值 38 万 · 年化 [\d.-]+%现值按 2030-09-30 的估值，减去之后收回的 6 万收回 1 笔/);
  assert.match(line("Gamma", "Delta"), /现值 36 万 · 年化 [\d.-]+%现值按 2030-09-30 的估值，加上之后投入的 4 万，减去之后收回的 1 万收回 1 笔/);
  assert.match(line("Delta", "Epsilon"), /现值 21 万 · 年化 [\d.-]+%现值按 2030-09-30 的估值还没有收回/);
  assert.match(line("Eta", "Theta"), /现值 9 万 · 年化 [\d.-]+%现值按成本，减去之后收回的 1 万，还没有估值记录收回 1 笔/); assert.match(line("Theta"), /现值 10 万 · 年化 [\d.-]+%现值按成本，还没有估值记录还没有收回/);
  for (const [name, next] of [["Epsilon", "Zeta"], ["Zeta", "Eta"]]) assert.ok(line(name, next).includes("现值 0 万 · 年化 ") && !line(name, next).includes("现值按"), name);
  assert.ok(funds.includes('<p class="pevc-line">现值按 <span class="whole-day">2030-06-30</span> 的估值，加上之后投入的 <span class="whole-day">9.5 万</span></p>') && (funds.match(/<span class="whole-day">年化 /g) || []).length === 8, "a day or an amount is never split over two lines");
  assert.deepEqual([m.nav, m.rateOn, plain(m.funds.map(f => f.end))], [178.5 * W, "2030-12-31", ["2030-10-22", "2030-11-15", "2030-11-11", "2030-09-30", "2029-05-05", "2030-10-28", "2030-10-29", "2029-08-05"]], "the value, and the day the rate runs to, are as they were");
  assert.ok(funds.includes("现值＝最近一次估值，加减之后投入、收回的钱。所以 DPI"));
  const two = p.pevcCompareModel(p.pevcClean(raw)); assert.deepEqual(plain(two.funds.map(f => f.valued)), ["2030-06-30", "2030-09-30", "2030-09-30", "2030-09-30", "", "", "", ""]);
  const table = p.pevcCompareSource(p.pevcClean(raw)).gapHtml, row = name => table.slice(table.indexOf("<td>" + name), table.indexOf("</tr>", table.indexOf("<td>" + name))).replace(/<\/?span[^>]*>/g, "");
  assert.ok(row("Alpha").includes("投入 595,000 · 收回 0 · 估值 2030-06</small>") && row("Beta").includes("收回 60,000 · 估值 2030-09</small>") && row("Delta").includes("· 估值 2030-09</small>") && !row("Epsilon").includes("估值") && !row("Zeta").includes("估值"));
  assert.equal((table.match(/ · <span class="whole-day">估值 2030-\d\d<\/span><\/small>/g) || []).length, 4, "the month stays on one line");
  for (const name of ["Eta", "Theta"]) assert.ok(row(name).includes(" · 按成本</small>") && !row(name).includes("估值"), name); assert.equal((table.match(/按成本/g) || []).length, 2);
});

// between-days:v1 (owner request 2026-12-31) — made-up figures only.
test("the PE/VC chart keeps the index's dividends as cash: a month long over does not move with today's market", async () => {
  const vm = await import("node:vm");
  const block = html.slice(html.indexOf("/* pevc-desk:v1:start */"), html.indexOf("/* pevc-desk:v1:end */")), box = {}; vm.createContext(box);
  vm.runInContext(block + ";globalThis.p={pevcClean,pevcBenchParts,pevcBenchWorth,pevcCompareModel};", box);
  // One share of the index: its price at five month ends, and what it had paid out by each of them. The last price is today's.
  const p = box.p, days = ["2020-12-31", "2021-06-30", "2021-12-31", "2022-06-30", "2022-12-30"], paid = [0, 3, 6, 9, 12];
  const line = today => { const price = [100, 120, 150, 110, today]; return days.map((d, i) => { const cash = Math.round((paid[4] - paid[i]) / price[i] * 1e6); return [d, Math.round(1e12 / (today / price[i] * 1e6 + cash)), cash]; }); };
  const funds = [
    { key: "A", name: "2020-12-Alpha", flows: [["2020-12-31", 10000000, "c"], ["2021-12-31", 3000000, "d"]], nav: [["2021-12-31", 9000000], ["2022-12-30", 15000000]] },
    { key: "B", name: "2021-06-Beta", flows: [["2021-06-30", 6000000, "c"]], nav: [["2022-06-30", 5000000]] }];
  const read = bench => p.pevcClean({ asOf: "2022-12-30", funds, bench }), model = bench => p.pevcCompareModel(read(bench)), near = (x, y, words) => assert.ok(Math.abs(x - y) <= 40, words + " " + x + " " + y);
  const grew = (i, j, today) => { const price = [100, 120, 150, 110, today]; return (price[j] + paid[j] - paid[i]) / price[i]; };
  const side = (j, today) => 10000000 * grew(0, j, today) + (j >= 1 ? 6000000 * grew(1, j, today) : 0) - (j >= 2 ? 3000000 * grew(2, j, today) : 0), value = [10000000, 16000000, 15000000, 14000000, 20000000];
  const now = model(line(160)), later = model(line(176));
  for (const [m, today] of [[now, 160], [later, 176]]) { m.trend.gapCents.forEach((g, j) => near(g, value[j] - side(j, today), days[j])); near(m.shadow, side(4, today), "what is left"); near(m.funds[0].shadow, 10000000 * grew(0, 4, today) - 3000000 * grew(2, 4, today), "one fund"); }
  assert.deepEqual(plain(later.trend.days), days); for (const j of [0, 1, 2, 3]) near(later.trend.gapCents[j], now.trend.gapCents[j], "moved with today " + days[j]); assert.ok(now.trend.gapCents[4] - later.trend.gapCents[4] > 1000000);
  // A pack from before it has only the levels: their quotient, which moves those months, is what it gives, as it did.
  const bare = today => line(today).map(x => x.slice(0, 2)), old = model(bare(160)), L = line(160).map(x => x[1]);
  old.trend.gapCents.forEach((g, j) => near(g, value[j] - 10000000 * L[j] / L[0] - (j >= 1 ? 6000000 * L[j] / L[1] : 0) + (j >= 2 ? 3000000 * L[j] / L[2] : 0), "as before " + days[j]));
  assert.ok(Math.abs(old.trend.gapCents[2] - now.trend.gapCents[2]) > 50000 && Math.abs(model(bare(176)).trend.gapCents[2] - old.trend.gapCents[2]) > 10000);
  // Every row has its dividend part or none is used; a part as large as the figure itself is not one.
  assert.deepEqual(plain(read(line(160)).bench), line(160));
  for (const bad of [undefined, null, -1, 0.5, "7", 1e12]) assert.deepEqual(plain(read(line(160).map((x, i) => i === 1 ? [x[0], x[1], bad] : x)).bench), bare(160));
  // Between two month ends both parts are taken in proportion to the days, and one unit is one unit on its own day.
  const mid = read(line(160)).bench, [price, cash] = p.pevcBenchParts(mid, "2021-03-31"), first = p.pevcBenchParts(mid, days[0]), next = p.pevcBenchParts(mid, days[1]);
  assert.ok(price < first[0] && price > next[0] && cash < first[1] && cash > next[1]); assert.ok(Math.abs(p.pevcBenchWorth(mid, "2021-03-31", price, cash) - 1) < 1e-12);
});

// fee-rows:v1 (owner request 2026-12-19) — each payment reads as one line with its state; the boxes show only while editing.
test("payment records read as one line each, with what is counted and what waits", () => {
  const cut = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return html.slice(i, j); };
  const els = {}, document = { getElementById: id => els[id] || (els[id] = { innerHTML: "", hidden: false, textContent: "" }) };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const money = sign => (v, d = 2) => (v == null || !isFinite(v)) ? "—" : (v < 0 ? "-" + sign : sign) + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const DB = { settings: { fx: { HKD: 0.125 } }, fees: [
    { id: "a", date: "2026-10-01", amount: 200, ccy: "USD", note: "first <b>" },
    { id: "b", date: "2026-12-19", amount: 12.5, ccy: "USD", note: "" },
    { id: "c", date: "2026-12-20", amount: 80, ccy: "HKD", note: "later" }] };
  const renderFees = new Function("document", "esc", "fmt", "usd", "CCY", "editDB",
    cut("/* paid-list:start */", "/* paid-list:end */") + cut("function feeProgressModel(", "/* fee-progress:end */") + cut("let _feeDueFill=null;", "function renderFlows(){") + ";return renderFees;")(document, esc, money(""), money("$"), ["USD", "HKD"], () => DB);
  renderFees({ state: "verified", asOf: "2026-12-18" }, null, { accrued: 300, paid: 200, due: 100 }, { hold: false });
  const out = els.tblFee.innerHTML;
  assert.ok(out.includes('<span class="fee-date">2026-10-01</span><b class="fee-amt">$200.00</b><span class="fee-tag">已计入</span>'));
  assert.ok(out.includes('<div class="fee-note">first &lt;b&gt;</div>'), "the note is shown whole and escaped");
  assert.ok(out.includes('<span class="fee-date">2026-12-19</span><b class="fee-amt">$12.50</b><span class="fee-tag wait">待计入</span>'));
  assert.ok(out.includes('<b class="fee-amt">HKD 80.00</b><span class="fee-tag wait">待计入</span>'));
  assert.ok(out.includes("<div><span>已计入 · 截至 2026-12-18</span><b>1 笔 · $200.00</b></div><div><span>待计入 · 下次每日更新</span><b>2 笔 · $22.50</b></div>"));
  assert.equal((out.match(/data-k="(?:date|amount|ccy|note)"/g) || []).length, 12, "every input is still there for editing");
  // fee-rest:v1 (owner request 2026-12-31) — the one-tap entry leaves out what is already entered and only waits for the next statement.
  const button = () => [els.btnAddFeeDue.hidden, els.btnAddFeeDue.textContent], first = { state: "verified", asOf: "2026-12-18" }; assert.deepEqual(button(), [false, "按还需付 $77.50 新增"]);
  renderFees(first, null, { accrued: 300, paid: 277.5, due: 22.5 }, { hold: false }); assert.deepEqual(button(), [true, ""], "what waits covers all of it");
  renderFees({ state: "verified", asOf: "2026-12-20" }, null, { accrued: 300, paid: 222.5, due: 77.5 }, { hold: false }); assert.deepEqual(button(), [false, "按应付 $77.50 新增"], "nothing waits any more");
  DB.fees[2].ccy = "SGD"; renderFees({ state: "verified", asOf: "2026-12-18" }, null, { accrued: 300, paid: 200, due: 100 }, { hold: true });
  assert.ok(els.tblFee.innerHTML.includes("<b>2 笔</b>") && els.tblFee.innerHTML.includes('<div><span>应付费用</span><b class="hold">暂不可用</b></div>'), "no sum without a rate; a hold is still said");
  renderFees(first, null, { accrued: 300, paid: 200, due: 100 }, { hold: false }); assert.deepEqual(button(), [true, ""], "no draft while a waiting amount has no rate");
  renderFees({ state: "pending", message: "计算回执待更新" }, null, null, { hold: false });
  assert.ok(els.tblFee.innerHTML.includes("<div><span>已登记 3 笔</span><b>计算回执待更新</b></div>") && !els.tblFee.innerHTML.includes("fee-tag"), "no state is claimed without a receipt");
  assert.ok(html.includes('#setFeeCard:not(.editing) .feeCard .fr{display:none}') && html.includes('document.getElementById("setFeeCard")?.classList.toggle("editing",active);'));
});

// paid-list:v1 (owner request 2026-12-30) — the paid line of the payable card opens into its payments. Made-up figures only.
test("the paid figure opens into its payments, and one not yet in the statement is named as waiting", () => {
  const cut = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return html.slice(i, j); };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const money = sign => (v, d = 2) => (v == null || !isFinite(v)) ? "—" : (v < 0 ? "-" + sign : sign) + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const els = {}, document = { getElementById: id => els[id] || (id === "balBox" ? els[id] = { innerHTML: "" } : null) };
  const DB = { settings: { fx: { HKD: 0.125 } }, fees: [
    { id: "pay-one", date: "2026-03-02", amount: 200, ccy: "USD", fx: "", note: "first <b>" },
    { id: "pay-two", date: "2026-05-14", amount: 12.5, ccy: "USD", fx: "", note: "" },
    { id: "pay-tri", date: "2026-05-14", amount: 80, ccy: "HKD", fx: "", note: "same day" },
    { id: "pay-for", date: "2026-05-20", amount: 40, ccy: "HKD", fx: 0.25, note: "" }] };
  const profile = { investors: [{ id: "A", name: "Ann & Co" }, { id: "B", name: "Bo" }] };
  const core = { ok: true, effectiveTransfers: [{ paymentId: "pay-one", fromInvestorId: "B", toInvestorId: "A", transferredShares: 4321 }, { paymentId: "pay-for", fromInvestorId: "B", toInvestorId: "Z", transferredShares: 7 }] };
  const page = new Function("document", "esc", "fmt", "usd", "DB", "fundInvestorCore", cut("/* paid-list:start */", "/* pe-exit:start */") + ";return {paidListModel,paidListView,paidWaitView,paidListRead,renderBal};")(document, esc, money(""), money("$"), DB, { validateProfile: () => core });
  const feeView = { state: "verified", asOf: "2026-05-14", message: "" }, B = { mgmt: 100, carry: 400, paid: 222.5, due: 277.5, n: 5 }, text = s => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  // Newest first; of two on one day the later entry first. A payment dated on the statement's own day is in it.
  const m = page.paidListRead(feeView, B, profile);
  assert.deepEqual(m.rows.map(r => [r.date, r.shown, r.wait]), [["2026-05-20", "HKD 40.00", true], ["2026-05-14", "HKD 80.00", false], ["2026-05-14", "$12.50", false], ["2026-03-02", "$200.00", false]]);
  assert.deepEqual(m.waiting, [{ date: "2026-05-20", usd: 10 }], "the payment's own rate comes before the setting"); assert.equal(m.waitingUsd, 10); assert.equal(m.rows[1].usd, 10);
  page.renderBal(feeView, null, B, { hold: false }, m);
  const out = els.balBox.innerHTML;
  assert.equal(text(out), "累计管理费（5 个月） $100.00 累计 Carry $400.00 减：已付款 明细 −$222.50 2026-05-20 待计入 HKD 40.00 补偿份额：Bo 转 7 股给 Z 2026-05-14 已计入 HKD 80.00 same day 2026-05-14 已计入 $12.50 2026-03-02 已计入 $200.00 first &lt;b&gt; 补偿份额：Bo 转 4,321 股给 Ann &amp; Co 应付费用 $277.50 另有 1 笔 $10.00 待计入，下次更新后扣减");
  assert.ok(out.includes('<details class="bal-paid" id="balPaid"><summary class="line">') && out.includes('<span class="fee-tag wait">待计入</span>') && !/<(?:input|select|button)/.test(out), "folded at first, and nothing here can be changed");
  // Left open, it is still open after a redraw, one that passed through the reading state included.
  els.balPaid = { open: true }; page.renderBal({ state: "loading", message: "正在读取并核验…" }, null, null, null, null); assert.equal(els.balBox.innerHTML, '<div class="receipt-pending">正在读取并核验…</div>');
  delete els.balPaid; page.renderBal(feeView, null, B, { hold: false }, m); assert.ok(els.balBox.innerHTML.includes('<details class="bal-paid" id="balPaid" open>'));
  els.balPaid = { open: false }; page.renderBal(feeView, null, B, { hold: true }, m); assert.ok(els.balBox.innerHTML.includes('id="balPaid"><summary') && els.balBox.innerHTML.includes('<span class="hold">暂不可用</span>'));
  // All in the statement: nothing waits. No payment at all, or no verified statement: the plain line, as before.
  const all = page.paidListRead({ ...feeView, asOf: "2026-05-20" }, B, null); assert.deepEqual([all.waiting, all.waitingUsd, page.paidWaitView(all)], [[], 0, ""]); assert.ok(all.rows.every(r => r.shares === null && !r.wait));
  for (const [view, b] of [[{ ...feeView, state: "pending" }, B], [feeView, null]]) assert.equal(page.paidListRead(view, b, profile), null);
  for (const bad of [null, {}, { fees: [], asOf: "2026-05-14" }, { fees: DB.fees, asOf: "x" }, { fees: DB.fees }]) assert.equal(page.paidListModel(bad), null);
  assert.equal(page.paidListView(null, 0), '<div class="line"><span>减：已付款</span><span>−$0.00</span></div>'); assert.equal(page.paidWaitView(null), "");
  // A profile that does not check out gives no shares; a waiting amount without a rate gives no sum.
  core.ok = false; assert.ok(page.paidListRead(feeView, B, profile).rows.every(r => r.shares === null));
  const bare = page.paidListModel({ fees: [...DB.fees, { id: "pay-fiv", date: "2026-06-03", amount: 5, ccy: "SGD", fx: "", note: "" }], asOf: "2026-05-14", rates: DB.settings.fx });
  assert.equal(bare.waitingUsd, null); assert.equal(text(page.paidWaitView(bare)), "另有 2 笔待计入，下次更新后扣减");
  // The card and the month-end estimate are given one reading, and it is the saved ledger, never a draft.
  assert.ok(html.includes("paidList=paidListRead(feeView,B,fundProfile?.profile);") && html.includes("renderBal(feeView,st,B,G,paidList);renderBalForecast(feeView,st,B,G,paidList);") && !cut("/* paid-list:start */", "/* pe-exit:start */").includes("editDB"));
  assert.ok(html.includes(".res .bal-paid>summary{cursor:pointer;list-style:none;padding:11px 0;margin:-6px 0}"), "a finger-sized row that is no taller than its neighbours");
});

// keep-state:v1 and position-two:v1 (owner request 2026-12-21).
test("a pending fund can be settled as it is, and the holding states the overview's own two figures", async () => {
  const vm = await import("node:vm"), memory = new Map();
  const box = { store: { getItem: k => memory.get(k) ?? null, setItem: (k, v) => { memory.set(k, v); } }, todayStr: () => "2026-12-21" };
  vm.createContext(box);
  vm.runInContext(evergreenBlock + ";globalThis.t={evergreenDeskModel,evergreenDeskView,evergreenOwnTwo,evergreenOverviewView,evergreenLabelSet,evergreenLabels};", box);
  const t = box.t, plain = v => JSON.parse(JSON.stringify(v));
  const rows = [{ key: "P|A", kind: "hedge", name: "A", platform: "P", strategy: "S", amount: "USD 10.00", lots: 1, figuresHtml: '<span class="ratio-holding-yield">raw</span>' },
    { key: "P|B", kind: "hedge", name: "B", platform: "P", strategy: "S", amount: "USD 9.00", lots: 2, figuresHtml: '<ul class="evergreen-lots"><li>lot</li></ul>' }];
  const due = { "P|A": { notice: "2026-12-24", dealing: "2027-03-31", cash: "2027-04-30", lots: 1, amounts: ["USD 10.00"], skipped: 0 }, "P|B": { notice: "2026-12-24", dealing: "2027-03-31", cash: "2027-04-30", lots: 1, amounts: ["USD 9.00"], skipped: 0 } };
  const week = { monday: "2026-12-21", friday: "2026-12-25", from: "2026-12-21", to: "2026-12-27" };
  const model = t.evergreenDeskModel(rows, { "P|A": { state: "hold" } }, "2026-12-21", week, due), view = t.evergreenDeskView(model, "pending", new Set(["P|A", "P|B"]));
  assert.equal(model.counts.pending, 2);
  assert.equal((view.match(/data-evergreen-keep/g) || []).length, 1, "only a fund that already carries a status is offered it");
  assert.ok(view.includes('<p><button type="button" class="btn evergreen-keep" data-evergreen-keep>本期维持“持有”不变</button></p><p class="evergreen-meta">按上面的按钮，或在下面改选状态，这只基金本期不再列为待处理。</p>'));
  assert.ok(view.includes("在下面选定任一状态后，这只基金本期不再列为待处理。"), "an unmarked fund keeps the old line");
  // What the tap stores: the deadline alone; the status and the note stay.
  assert.ok(html.includes("if(keep){const fund=fundOf(keep),key=fund?.getAttribute('data-evergreen-key'),dueFor=fund?.getAttribute('data-evergreen-due');if(!key||!dueFor)return;") && html.includes("if(!evergreenLabelSet(key,{decided:dueFor})){toast('本机无法保存标记');return;}"));
  t.evergreenLabelSet("P|A", { state: "hold", note: "n" }); t.evergreenLabelSet("P|A", { decided: "2026-12-24" });
  const kept = plain(t.evergreenLabels())["P|A"]; assert.equal(kept.state, "hold"); assert.equal(kept.note, "n"); assert.equal(kept.decided, "2026-12-24");
  assert.equal(t.evergreenDeskModel(rows, plain(t.evergreenLabels()), "2026-12-21", week, due).counts.pending, 1);
  // The two figures are the overview's own cells, word for word.
  const cases = [
    [{ kind: "hedge", name: "A", lots: 1, own: { all: { value: "8.10%", note: "年化" }, year: { value: "5.00%", note: "年化" } } }, { name: "A", held: true, since: "2023-01-05 起", to: "2026-11-30", own: "7.9%", target: "7%", ref: "x" }],
    [{ kind: "hedge", name: "B", lots: 2, own: null, compare: { year1Pct: 9, asOf: "2026-10-31" } }, { name: "B", held: true, since: "2022-03-01 起", to: "2026-10-31", own: "6.4%", target: "7%", ref: "x" }],
    [{ kind: "hedge", name: "C", lots: 1, own: null }, { name: "C", held: true, young: true, since: "2026-06-01 起", to: "2026-11-30", own: "", target: "7%", ref: "x" }],
    [{ kind: "hedge", name: "D", lots: 1, own: { all: { value: "3.00%", note: "累计" }, year: null } }, undefined]];
  const cells = html => [...html.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(m => m[1].replace(/<small[^>]*>/g, "|").replace(/<\/small>/g, "").replace(/<[^>]+>/g, ""));
  for (const [f, r] of cases) {
    const two = plain(t.evergreenOwnTwo(f, r)), table = t.evergreenOverviewView([f], [], "对冲基金", "returns", true, r ? [r] : []);
    const row = cells(table.slice(table.indexOf("<tbody>"))), flat = c => c ? [c.value, ...c.notes].join("|") : "-";
    assert.equal(flat(two.all), row[1], f.name + " 全部"); assert.equal(flat(two.year), row[2], f.name + " 近一年");
  }
  // The panel: two boxes; one purchase shows no second copy, several keep their own lines.
  model.funds[0].two = plain(t.evergreenOwnTwo(cases[0][0], cases[0][1])); model.funds[1].two = plain(t.evergreenOwnTwo(cases[1][0], cases[1][1]));
  const position = t.evergreenDeskView(model, "all", new Set(["P|A", "P|B"]), "all", "position");
  assert.ok(position.includes('<div class="evergreen-two"><div><small>全部</small><b>8.10%</b><small>2023-01-05 起</small><small>估值 11-30</small></div><div><small>近一年</small><b>5.00%</b></div></div><p class="evergreen-meta">与「基金一览 → 收益」是同一组数。</p></div>'));
  assert.ok(position.includes('<div><small>全部</small><b>6.4%</b><small>2022-03-01 起</small><small>多笔合并</small><small>估值 10-31</small></div><div><small>近一年</small><b>9.0%</b><small>净值至 10-31</small></div></div><p class="evergreen-meta">与「基金一览 → 收益」是同一组数。</p><h3>各笔买入</h3><ul class="evergreen-lots"><li>lot</li></ul></div>'));
  assert.equal(position.includes("raw"), false);
});
