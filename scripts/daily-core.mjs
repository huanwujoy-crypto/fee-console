// Pure, dependency-free logic for the daily fee-console data write.
// Kept separate from the CLI so every rule below is unit-testable without
// touching the filesystem, the clock, or the encryption key.
//
// Product positioning (see docs/daily-data-contract.md):
//   This console exists to observe a manager's ability over the long run.
//   * 每日看趋势 — on a weekday one broker may lag the other by a day.
//     That is expected. The point is written, flagged `prov` (暂估), and used
//     for the trend line.
//   * 周末自动校准 — when both brokers have settled, the routine re-runs the
//     trailing days with one valuation date per day and clears the flag.
//     Long-run performance and the SPY / QQQ comparison prefer these
//     calibrated snapshots.
//   * 历史月份自动归档 — a month becomes history by the calendar turning over.
//     There is no settlement button, no confirmation step, nothing to click.
//
// Only obvious errors block a write:
//   1. duplicate / stale cash (a settled movement missing from the balance)
//   2. an internal trade asserted as an external cash flow
//   3. a missing account
//   4. an impossible amount

import { incomeDatePolicy } from './fee-income-date-policy.mjs';
import crypto from "node:crypto";

export const SPLIT_PROVISIONAL = 1;      // USD — above this the day is 暂估
export const SPLIT_IMPOSSIBLE_RATIO = 0.02; // 2% of NAV — above this it is wrong
export const STYLE_SPLIT_EPS = 1;        // USD — complete look-through must reconcile within this
export const MOVE_IMPOSSIBLE = 0.5;      // 50% day-on-day with no external flow
export const MAX_LOOKBACK_DAYS = 10;     // weekend calibration reach
export const BENCH_MAX_SOURCE_LAG_DAYS = 3;
// Points before this date predate per-point benchmark-date evidence.  They are
// retained as reviewed migration history; new SPY/QQQ writes always carry `bd`.
export const BENCH_DATE_EVIDENCE_FROM = "2026-09-10";
export const BENCH_STATE_EVIDENCE_FROM = "2026-09-14";
export const BENCH_STATES = Object.freeze(["session", "closed"]);
export const CASH_EPS = 0.01;

// Business input contract, not a source-authentication certificate. The
// controlled Sharesight reader/producer selects this mode; provider JSON
// cannot opt into it. The same-day report is authoritative, and no opening
// balance or historical cash-reconciliation success is asserted.
export const SHARESIGHT_REFERENCE_SCHEMA='fee-console.sharesight-reference.v1';
export function normalizeSharesightReference(value,{date,acctCash,accounts,sourceDates,splits}={}){
  const keys=['schema','date','currency','cashByAccount','currenciesByAccount','cashHistoryReconstructed','warnings'];
  const exact=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===[...k].sort().join(',');
  if(!exact(value,keys)||value.schema!==SHARESIGHT_REFERENCE_SCHEMA||!isIsoDate(value.date)||value.date!==date
    ||value.currency!=='USD'||value.cashHistoryReconstructed!==false||!exact(value.cashByAccount,ACCOUNTS)
    ||!exact(value.currenciesByAccount,ACCOUNTS)||!Array.isArray(value.warnings)
    ||new Set(value.warnings).size!==value.warnings.length||value.warnings.some(x=>!['AUXILIARY_CASH_BALANCE_DIFF','CATALOG_SCOPE_DIFF','NAV_CHANGE'].includes(x)))throw Error('invalid Sharesight reference contract');
  for(const a of ACCOUNTS){
    const currencies=value.currenciesByAccount[a];
    if(!Number.isFinite(value.cashByAccount[a])||Math.round(value.cashByAccount[a]*100)/100!==value.cashByAccount[a]||!Array.isArray(currencies)||!currencies.length&&value.cashByAccount[a]!==0
      ||new Set(currencies).size!==currencies.length||currencies.some(c=>typeof c!=='string'||!/^[A-Z]{3}$/.test(c))
      ||acctCash&&(!Number.isFinite(acctCash[a])||acctCash[a]!==value.cashByAccount[a])
      ||accounts&&(!Number.isFinite(accounts[a])||accounts[a]<0)
      ||sourceDates&&sourceDates[a]!==date)throw Error('invalid Sharesight reference account');
  }
  if(splits&&(!Number.isFinite(splits.cash)||ACCOUNTS.reduce((n,a)=>n+Math.round(value.cashByAccount[a]*100),0)!==Math.round(splits.cash*100)))throw Error('invalid Sharesight reference cash total');
  return {schema:value.schema,date:value.date,currency:'USD',cashByAccount:{...value.cashByAccount},
    currenciesByAccount:Object.fromEntries(ACCOUNTS.map(a=>[a,[...value.currenciesByAccount[a]].sort()])),cashHistoryReconstructed:false,warnings:[...value.warnings].sort()};
}

export const ACCOUNTS = ["schwab", "webull"];
export const SPLITS = ["cash", "stock", "other"];
// Legacy `stock` is the unchanged non-SGOV securities total, not an asset type.
// Optional historical style look-through:
// growth/value remain a complete pair; optional independent gold joins the stock reconciliation.
export const STYLE_SPLITS = ["growth", "value"];
// Source asset classification is report metadata only. It cannot change NAV,
// cash flows, fee bases or immutable historical growth/value decisions.
export const ASSET_ALLOCATION_MODE = 'sharesight-asset-type-v1';
export const ASSET_ALLOCATION_KEYS = Object.freeze(['equity', 'etf', 'bond', 'cash', 'gold', 'other', 'unclassified']);
export function normalizeAssetAllocation(value, stock) {
  const keys = ['schemaVersion', 'mode', ...ASSET_ALLOCATION_KEYS];
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).sort().join('|') !== keys.sort().join('|')
      || value.schemaVersion !== 1 || value.mode !== ASSET_ALLOCATION_MODE
      || !Number.isFinite(stock) || stock < 0
      || ASSET_ALLOCATION_KEYS.some(k => !Number.isFinite(value[k]) || value[k] < 0)
      || Math.abs(ASSET_ALLOCATION_KEYS.reduce((sum, k) => sum + value[k], 0) - stock) > STYLE_SPLIT_EPS)
    throw new Error('STYLE_ASSET_ALLOCATION');
  return {schemaVersion: 1, mode: ASSET_ALLOCATION_MODE,
    ...Object.fromEntries(ASSET_ALLOCATION_KEYS.map(k => [k, value[k]]))};
}

/* 基准（口径 v4.6）：美股收盘、含息。存的是当日原始收盘价 + 当日除息金额，
   两者都写一次就永不重述——这是不用 Yahoo adjclose 的原因。
   cspx / eqac 是 v4.5 及以前的欧洲收盘口径，只读不再写，供历史数据回放。 */
export const BENCH_KEYS = ["spy", "qqq"];
export const BENCH_DIV_KEYS = ["spyd", "qqqd"];
export const BENCH_LEGACY_KEYS = ["cspx", "eqac", "eqqq"];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isIsoDate = s => {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const t = Date.parse(s + "T00:00:00Z");
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
};

const NY_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric", month: "2-digit", day: "2-digit"
});

/** Calendar date in America/New_York for an instant. */
export const nyDate = instant => NY_FMT.format(instant instanceof Date ? instant : new Date(instant));

/** Whole days between two ISO calendar dates (b - a). */
export const dayDiff = (a, b) =>
  Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);

/** Saturday or Sunday in New York terms (the calibration window). */
export const isWeekend = d => {
  const wd = new Date(d + "T00:00:00Z").getUTCDay();
  return wd === 0 || wd === 6;
};

/* ------------------------------------------------------------------ *
 * Validation
 *   errors[]      -> refuse to write
 *   provisional[] -> write it, mark the day 暂估
 * ------------------------------------------------------------------ */

export function validateInputs(input) {
  const errors = [], provisional = [], benchmarkErrors = [];
  const {
    date, accounts = {}, splits = {}, styleSplits = {}, sourceDates = {}, bench = {}, benchDiv = {},
    benchDate = null, benchState = null, calibrated = false, now
  } = input;

  if (!isIsoDate(date)) {
    errors.push(`--date must be a valid ISO calendar date (got ${JSON.stringify(date)})`);
    return { errors, provisional, benchmarkErrors, benchmarkState: null, total: NaN, splitTotal: NaN, splitDelta: NaN };
  }

  // The clock only guards against nonsense, not against a one-day broker lag.
  const today = nyDate(now);
  const age = dayDiff(date, today);
  if (age < 0) errors.push(`--date ${date} is in the future for New York (today is ${today})`);
  else if (age > MAX_LOOKBACK_DAYS) {
    errors.push(`--date ${date} is ${age} days behind the New York date ${today}; ` +
      `the calibration window is ${MAX_LOOKBACK_DAYS} days`);
  }

  // Missing account -> block. A lagging account -> 暂估.
  for (const a of ACCOUNTS) {
    const v = accounts[a];
    if (v === undefined || v === null) { errors.push(`missing --${a}`); continue; }
    if (!Number.isFinite(v)) errors.push(`--${a} must be a finite number`);
    else if (!(v > 0)) errors.push(`--${a} must be greater than 0`);

    const src = sourceDates[a];
    if (src === undefined || src === null || src === "") {
      provisional.push(`${a}: no source valuation date supplied`);
    } else if (!isIsoDate(src)) {
      errors.push(`--src-${a} must be a valid ISO calendar date`);
    } else if (src !== date) {
      const lag = dayDiff(src, date);
      if (lag < 0 || lag > 3) errors.push(`--src-${a}=${src} is not a plausible lag behind ${date}`);
      else provisional.push(`${a}: valued on ${src}, ${lag} day(s) behind ${date}`);
    }
  }

  for (const s of SPLITS) {
    const v = splits[s];
    if (v === undefined || v === null) { errors.push(`missing --${s} (pass 0 when the bucket is empty)`); continue; }
    if (!Number.isFinite(v)) errors.push(`--${s} must be a finite number`);
    // Cash may be negative: an account with a margin balance owes cash. The
    // split still has to reconcile to the account totals below.
    else if (v < 0 && s !== "cash") errors.push(`--${s} must be zero or greater`);
  }

  const stylePresent = STYLE_SPLITS.filter(s => styleSplits[s] !== undefined && styleSplits[s] !== null);
  if (stylePresent.length === 1) {
    errors.push("--growth and --value must be supplied together");
  } else if (stylePresent.length === STYLE_SPLITS.length) {
    for (const s of STYLE_SPLITS) {
      const v = styleSplits[s];
      if (!Number.isFinite(v)) errors.push(`--${s} must be a finite number`);
      else if (v < 0) errors.push(`--${s} must be zero or greater`);
    }
    const gold = styleSplits.gold ?? 0;
    if (!Number.isFinite(gold) || gold < 0) errors.push("--gold must be a finite number of zero or greater");
    const styleTotal = STYLE_SPLITS.reduce((sum, s) => sum + styleSplits[s], gold);
    if (Number.isFinite(styleTotal) && Number.isFinite(splits.stock) &&
        Math.abs(styleTotal - splits.stock) > STYLE_SPLIT_EPS) {
      errors.push(`growth/value split is incomplete: growth+value+gold differs from stock by ` +
        `${(splits.stock - styleTotal).toFixed(2)} (> ${STYLE_SPLIT_EPS.toFixed(2)})`);
    }
  }

  if (styleSplits.gold !== undefined && stylePresent.length !== STYLE_SPLITS.length) {
    errors.push("--gold requires a complete growth/value split");
  }

  for (const [k, v] of Object.entries(bench)) {
    if (![...BENCH_KEYS, ...BENCH_LEGACY_KEYS].includes(k)) benchmarkErrors.push(`unknown benchmark field --${k}`);
    else if (!Number.isFinite(v) || !(v > 0)) benchmarkErrors.push(`--${k} must be a number greater than 0`);
  }
  const hasNewBench = BENCH_KEYS.some(k => bench[k] !== undefined);
  const hasLegacyBench = BENCH_LEGACY_KEYS.some(k => bench[k] !== undefined);
  let benchmarkState = null;
  if (benchState !== null && benchState !== undefined && !BENCH_STATES.includes(benchState)) {
    benchmarkErrors.push(`--bench-state must be one of ${BENCH_STATES.join(" or ")}`);
  }
  if (benchState !== null && benchState !== undefined && !hasNewBench) benchmarkErrors.push("--bench-state requires a SPY/QQQ price pair");
  if (hasNewBench && BENCH_KEYS.some(k => bench[k] === undefined)) {
    benchmarkErrors.push(`benchmark prices must be supplied as a pair: ${BENCH_KEYS.join(" and ")}`);
  }
  if (hasLegacyBench && !(["cspx", "eqac"].every(k => bench[k] !== undefined))) {
    benchmarkErrors.push("legacy benchmark prices must be supplied as a pair: cspx and eqac");
  }
  if (hasNewBench && hasLegacyBench) benchmarkErrors.push("do not mix SPY/QQQ and legacy benchmark inputs in one run");
  if (hasLegacyBench && date >= BENCH_DATE_EVIDENCE_FROM) {
    benchmarkErrors.push(`legacy benchmark inputs are retired on and after ${BENCH_DATE_EVIDENCE_FROM}`);
  }
  // 除息金额绝大多数日子是 0，所以下界是 0 而不是 >0；负数一定是取数错误。
  for (const [k, v] of Object.entries(benchDiv)) {
    if (!BENCH_DIV_KEYS.includes(k)) benchmarkErrors.push(`unknown benchmark dividend field --${k}`);
    else if (!Number.isFinite(v) || v < 0) benchmarkErrors.push(`--${k} must be a number of zero or greater`);
    else if (bench[k.slice(0, -1)] === undefined) {
      benchmarkErrors.push(`--${k} needs its price --${k.slice(0, -1)} on the same day`);
    }
  }
  if (Object.keys(bench).length) {
    if (!benchDate) benchmarkErrors.push("--src-bench is required when benchmark prices are supplied");
    else if (!isIsoDate(benchDate)) benchmarkErrors.push("--src-bench must be a valid ISO calendar date");
    else {
      const lag = dayDiff(benchDate, date);
      if (lag < 0) benchmarkErrors.push(`--src-bench=${benchDate} cannot be after --date=${date}`);
      else if (lag > BENCH_MAX_SOURCE_LAG_DAYS) {
        benchmarkErrors.push(`--src-bench=${benchDate} is not a plausible lag behind ${date}`);
        provisional.push(`benchmark source is ${lag} day(s) behind ${date}; benchmark omitted`);
      } else if (hasNewBench && lag === 0) {
        if (benchState && benchState !== "session") benchmarkErrors.push("same-date benchmark evidence must use --bench-state=session");
        else benchmarkState = "session";
      } else if (hasNewBench) {
        if (benchState !== "closed") benchmarkErrors.push("carried benchmark prices require explicit --bench-state=closed evidence");
        else benchmarkState = "closed";
        provisional.push(`benchmark priced on ${benchDate}, ${lag} day(s) behind ${date}`);
      } else if (lag > 0) {
        provisional.push(`benchmark priced on ${benchDate}, ${lag} day(s) behind ${date}`);
      }
      if (lag !== 0 && Object.values(benchDiv).some(v => Number(v) > 0)) {
        benchmarkErrors.push("benchmark dividends cannot be repeated on a carried-forward price date");
      }
    }
  }

  const total = ACCOUNTS.reduce((s, a) => s + (Number.isFinite(accounts[a]) ? accounts[a] : NaN), 0);
  const splitTotal = SPLITS.reduce((s, k) => s + (Number.isFinite(splits[k]) ? splits[k] : NaN), 0);
  const splitDelta = total - splitTotal;

  if (Number.isFinite(total) && Number.isFinite(splitTotal)) {
    const abs = Math.abs(splitDelta);
    if (abs > Math.abs(total) * SPLIT_IMPOSSIBLE_RATIO) {
      errors.push(`split is impossible: cash+stock+other differs from schwab+webull by ` +
        `${splitDelta.toFixed(2)} (> ${(SPLIT_IMPOSSIBLE_RATIO * 100).toFixed(0)}% of the total)`);
    } else if (abs > SPLIT_PROVISIONAL) {
      provisional.push(`split off by ${splitDelta.toFixed(2)}`);
    }
  }

  if (calibrated && provisional.length === 0 && isWeekend(nyDate(now)) === false) {
    // A calibrated run outside the weekend is fine; nothing to say.
  }

  return { errors, provisional, benchmarkErrors, benchmarkState, total, splitTotal, splitDelta };
}

/**
 * Duplicate / stale cash: a movement settled in the account on the target day
 * but the reported balance still shows the pre-movement figure. This is the
 * exact shape of the 2026-08-18 Webull error.
 */
export function checkCashLedger({ date, acctCash = {}, prevAcctCash = {}, movements = [], sourceReference=null }) {
  if(sourceReference!==null){
    normalizeSharesightReference(sourceReference,{date,acctCash});
    if(movements.some(m=>!m||m.date!==date||!ACCOUNTS.includes(m.acct)||!Number.isFinite(m.amount)))return ['invalid Sharesight reference movement'];
    return [];
  }
  const errors = [];
  for (const a of ACCOUNTS) {
    const sameDay = movements.filter(m =>
      m.acct === a && m.date === date && m.evidence !== "external_asset_transfer"
    );
    if (!sameDay.length) continue;
    const now = acctCash[a], before = prevAcctCash[a];
    if (!Number.isFinite(now) || !Number.isFinite(before)) {
      errors.push(`--acct-cash-${a} and --prev-acct-cash-${a} are required: ` +
        `${sameDay.length} cash movement(s) settled in ${a} on ${date}`);
      continue;
    }
    const moved = sameDay.reduce((s, m) => s + m.amount, 0);
    const expected = before + moved;
    if (Math.abs(now - expected) > CASH_EPS) {
      errors.push(`duplicate/stale cash in ${a} on ${date}: balance ${now.toFixed(2)} ignores ` +
        `${sameDay.length} settled movement(s) totalling ${moved.toFixed(2)} ` +
        `(expected ${expected.toFixed(2)} from ${before.toFixed(2)})`);
    }
  }
  return errors;
}

/** An impossible day-on-day jump with no external money to explain it. */
export function checkMove(prev, point, externalAccts = new Set()) {
  const errors = [];
  if (!prev) return errors;
  for (const a of ACCOUNTS) {
    const p = prev[a], n = point[a];
    if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(n)) continue;
    if (externalAccts.has(a)) continue;
    const move = Math.abs(n - p) / p;
    if (move > MOVE_IMPOSSIBLE) {
      errors.push(`${a} moved ${(move * 100).toFixed(1)}% versus ${prev.d} with no external flow; ` +
        `refusing an impossible amount`);
    }
  }
  return errors;
}

/* ------------------------------------------------------------------ *
 * Cash-movement classification — evidence first, type last.
 * ------------------------------------------------------------------ */

const TRADE_DESC_RE = [
  /\b(?:buy|sell)\s+trade\b/i,
  /\b(?:bought|sold)\b/i,
  /\b(?:buy|sell|sale|purchase)\b[^\n]{0,40}?\d+(?:\.\d+)?\s*(?:shares?\s*)?@\s*(?:USD|HKD|\$)?\s*\d/i,
  /\b\d+(?:\.\d+)?\s*(?:shares?\s*)?@\s*(?:USD|HKD|\$)?\s*\d/i
];
const TRADE_ID_RE = /-(?:BUY|SELL)-/i;

const EXTERNAL_DESC_RE = [
  /\b(?:wire|ach|eft)\b/i,
  /\b(?:incoming|outgoing)\s+(?:transfer|payment)\b/i,
  /\bexternal\s+(?:transfer|deposit|withdrawal)\b/i,
  /\b(?:bank|counterparty)\s+transfer\b/i
];

/** True when the record carries structural proof that it is a trade. */
export function hasTradeEvidence(raw) {
  const desc = typeof raw.desc === "string" ? raw.desc : "";
  const type = typeof raw.type === "string" ? raw.type : "";
  const fid = typeof raw.foreignIdentifier === "string" ? raw.foreignIdentifier : "";
  if (raw.tradeId != null || raw.holdingId != null) return "linked to a Sharesight trade/holding id";
  if (TRADE_ID_RE.test(fid)) return "foreignIdentifier encodes a BUY/SELL execution";
  if (/^(?:buy|sell)\s*trade$/i.test(type.trim())) return `transaction type ${type}`;
  if (TRADE_DESC_RE.some(re => re.test(desc))) return "description matches a trade execution";
  if (Number.isFinite(raw.holdingDelta) && raw.holdingDelta !== 0) return "same-day holding quantity changed";
  return null;
}

/**
 * Immutable identity for a Sharesight in-kind transfer.  Free-form fields such
 * as desc, externalRef and a caller-supplied id are deliberately excluded:
 * scheduled runs may reword them, while the three Sharesight object ids name
 * the same business event across runs.
 */
export function inKindBusinessKey(raw) {
  if (raw.evidence !== "external_asset_transfer") return "";
  const objectId = value => {
    const text = value == null ? "" : String(value).trim();
    if (!/^\d+$/.test(text)) return "";
    const normalized = BigInt(text).toString();
    return normalized === "0" ? "" : normalized;
  };
  const sourceTradeId = objectId(raw.sourceTradeId);
  const tradeId = objectId(raw.tradeId);
  const holdingId = objectId(raw.holdingId);
  if (!sourceTradeId || !tradeId || !holdingId) return "";
  return `sharesight:${sourceTradeId}->${tradeId};holding:${holdingId}`;
}

export function notificationIncomeFlowAudit(raw) {
  if(raw.evidence!=='internal_income_owner_notification')return null;
  try {
    const audit=incomeDatePolicy.normalize(raw.incomeDateAudit,raw.date),s=audit.proof.scope;
    if(!incomeDatePolicy.isNotification(audit.proof)||raw.acct!=='webull'||raw.type!=='DEPOSIT'||raw.incomeRole!=='dividend_net'
      ||raw.incomeDateVerified!==false||raw.cashPostingDate!==raw.date||raw.sourcePortfolioId!==s.portfolioId
      ||raw.sourceHoldingId!==s.holdingId||raw.sourcePayoutId!==s.payoutId||raw.sourceCashAccountId!==s.cashAccountId
      ||raw.sourceCashRecordId!==s.cashRecordIds[0]||raw.tradeId!=null||(raw.holdingId!=null&&raw.holdingId!==s.holdingId)
      ||incomeDatePolicy.cashCents(raw.amount)!==audit.proof.amounts.netCashCents)return null;
    return audit;
  } catch { return null; }
}

export function classifyFlow(raw,{reference=false}={}) {
  if(reference===true&&Number.isFinite(raw.amount)&&raw.amount===0)return {kind:'internal',reason:'Sharesight reports zero cash movement'};
  const desc = typeof raw.desc === "string" ? raw.desc : "";
  const type = typeof raw.type === "string" ? raw.type : "";
  const trade = hasTradeEvidence(raw);
  const externalRef = typeof raw.externalRef === "string" ? raw.externalRef.trim() : "";
  const businessKey = inKindBusinessKey(raw);
  if(incomeDatePolicy.isNotification(raw.incomeDateAudit?.proof)&&raw.evidence!=='internal_income_owner_notification')
    return {kind:'unresolved',effective:false,reason:'notification-date audit requires its own income evidence authority'};
  if(raw.evidence==='internal_income_owner_notification')return notificationIncomeFlowAudit(raw)
    ? {kind:'internal',reason:'owner notification-date convention; broker cash date unverified'}
    : {kind:'unresolved',effective:false,reason:'notification-date dividend evidence is incomplete or inconsistent'};

  // A verified in-kind transfer is the one case where a linked trade is also
  // external to the managed composite. Require both sides to agree on market
  // date, instrument and quantity before it can take effect.
  if (raw.evidence === "external_asset_transfer") {
    const normalizeInstrument = value => typeof value === "string"
      ? value.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
    const sourceInstrument = normalizeInstrument(raw.sourceInstrument);
    const destinationInstrument = normalizeInstrument(raw.destinationInstrument);
    const sourceQuantity = Number(raw.sourceQuantity);
    const destinationQuantity = Number(raw.destinationQuantity);
    const quantitiesMatch = Number.isFinite(sourceQuantity) && Number.isFinite(destinationQuantity)
      && sourceQuantity !== 0 && Math.abs(Math.abs(sourceQuantity) - Math.abs(destinationQuantity)) < 1e-8
      && Number.isFinite(raw.holdingDelta)
      && Math.abs(Math.abs(raw.holdingDelta) - Math.abs(destinationQuantity)) < 1e-8;
    const paired = raw.sourceTradeId != null && raw.tradeId != null
      && String(raw.sourceTradeId) !== String(raw.tradeId)
      && raw.holdingId != null
      && raw.sourceDate === raw.date && raw.destinationDate === raw.date
      && sourceInstrument !== "" && sourceInstrument === destinationInstrument
      && quantitiesMatch;
    if (!businessKey || !paired) {
      return { kind: "unresolved", effective: false,
        reason: "external asset transfer lacks paired source/destination trade evidence" };
    }
    return { kind: "external", effective: true,
      reason: `verified external asset transfer ${businessKey}` };
  }

  if (['internal_income','internal_income_pending_date','internal_income_estimated'].includes(raw.evidence)) {
    const valid = raw.acct === 'webull' && Number.isSafeInteger(raw.sourcePayoutId) && raw.sourcePayoutId > 0
      && raw.cashPostingDate === raw.date
      && ((raw.incomeRole === 'dividend' && raw.type === 'DEPOSIT' && raw.amount > 0)
        || (raw.incomeRole === 'collection_fee' && raw.type === 'FEE' && raw.amount < 0));
    if(valid && raw.evidence==='internal_income_estimated' && raw.incomeDateVerified===false) {
      try { const audit=incomeDatePolicy.normalize(raw.incomeDateAudit,raw.date);
        if(audit.proof.scope.payoutId===raw.sourcePayoutId && audit.proof.scope.cashAccountId===raw.sourceCashAccountId && audit.proof.scope.cashRecordIds.includes(raw.sourceCashRecordId))
          return {kind:'internal',reason:'owner-estimated dividend cash date; awaiting official record'};
      } catch {}
    }
    if (valid && raw.evidence === 'internal_income'  && raw.incomeDateVerified === true)
      return {kind:'internal',reason:'verified dividend payout and cash-posting evidence'};
    if(reference===true&&valid&&raw.currency==='USD'&&raw.evidence==='internal_income_pending_date'&&raw.incomeDateVerified===false
      &&raw.sourcePortfolioId===1350094&&['sourceHoldingId','sourceCashRecordId','sourceCashAccountId'].every(k=>Number.isSafeInteger(raw[k])&&raw[k]>0)
      &&raw.tradeId==null&&(raw.holdingId==null||raw.holdingId===raw.sourceHoldingId))
      return {kind:'internal',reason:'confirmed Sharesight income; Sharesight cash date, broker date unverified'};
    return {kind:'unresolved',effective:false,reason:valid
      ? 'verified dividend cash/collection fee awaits cash-posting date evidence'
      : 'dividend cash evidence is incomplete or inconsistent'};
  }
  if (raw.evidence === "internal_trade") return { kind: "internal", reason: "explicit evidence: internal_trade" };
  if (raw.evidence === "external_transfer") {
    if (trade) {
      return { kind: "misfiled", reason: `asserted as an external transfer but ${trade}` };
    }
    if (externalRef) {
      return { kind: "external", effective: false, reason: `explicit evidence with reference ${externalRef}` };
    }
    return { kind: "unresolved", reason: "evidence=external_transfer but no externalRef supplied" };
  }

  if (trade) return { kind: "internal", reason: trade };

  if(reference===true&&type==='FEE'&&Number.isFinite(raw.amount))return {kind:'internal',reason:'Sharesight native fee; no investor capital movement'};
  // Broker interest (credit interest received, margin interest charged) is portfolio return, like a native fee.
  if(reference===true&&(type==='INTEREST_PAYMENT'||type==='INTEREST_CHARGED')&&Number.isFinite(raw.amount))return {kind:'internal',reason:'Sharesight native interest; no investor capital movement'};

  if (EXTERNAL_DESC_RE.some(re => re.test(desc))) {
    return { kind: "external", effective: false, reason: "description shows an external transfer" };
  }
  if (/^(?:deposit|withdrawal)$/i.test(type.trim())) {
    return { kind: "unresolved", reason: `bare ${type.toUpperCase()} with no trade or transfer evidence` };
  }
  return { kind: "unresolved", reason: "no evidence either way" };
}

/** Stable, idempotent identifier for a cash record. */
export function flowId(raw) {
  const businessKey = inKindBusinessKey(raw);
  const income=notificationIncomeFlowAudit(raw);
  const canon = income ? `internal_income ${income.eventKey}` : businessKey ? `external_asset_transfer ${businessKey}` : [
    raw.date ?? "",
    raw.acct ?? "",
    typeof raw.amount === "number" ? raw.amount.toFixed(2) : String(raw.amount ?? ""),
    raw.foreignIdentifier ?? "",
    raw.desc ?? ""
  ].join(" ");
  return crypto.createHash("sha256").update(canon).digest("hex").slice(0, 16);
}

/** Fixed, value-free error for a caller id reused with different economics. */
export const FLOW_ID_ECONOMIC_CONFLICT = "FLOW_ID_ECONOMIC_CONFLICT";

const flowAmountCents = value => {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : null;
};

/**
 * Within the persisted flowsAuto / flowsUnresolved rows (and rows this batch
 * has already added to them), a flow id names one economic event: date,
 * account and amount in cents.  A replay with the same economics is
 * idempotent, and the description, reason or effective state may legitimately
 * be revised, but such an id must never stand for a different date, account or
 * amount.  Checked before any auto/unresolved mutation.  Records classified
 * internal are not stored, so this does not make ids unique across them.
 */
const sameIdEconomicConflict = (rows, id, raw) => {
  const cents = flowAmountCents(raw.amount);
  return rows.some(row => row && row.id === id && (row.date !== raw.date || row.acct !== raw.acct
    || cents === null || flowAmountCents(row.amount) !== cents));
};

/**
 * Sort incoming records. A `misfiled` record — an internal trade dressed up as
 * an external transfer — is an obvious error and aborts the write.
 */
export function reconcileFlows(existingAuto, existingUnresolved, incoming,{reference=false}={}) {
  const auto = existingAuto.filter(Boolean).map(f => ({ ...f }));
  const unresolved = existingUnresolved.filter(Boolean).map(f => ({ ...f }));
  const autoIds = new Set(auto.map(f => f.id));
  const unresolvedIds = new Set(unresolved.map(f => f.id));
  const errors = [];
  let added = 0, promoted = 0, flagged = 0;

  for (const raw of incoming) {
    const { kind, reason, effective = false } = classifyFlow(raw,{reference});
    const businessKey = inKindBusinessKey(raw);
    // A verified in-kind transfer always uses the immutable source identity.
    // Never trust a free-form id supplied by a scheduled prompt for this case.
    const id = (businessKey || notificationIncomeFlowAudit(raw)) ? flowId(raw)
      : (raw.id != null && raw.id !== "" ? String(raw.id) : flowId(raw));
    if (kind === "misfiled") { errors.push(`flow ${raw.date} ${raw.acct}: ${reason}`); continue; }
    // A verified in-kind key keeps its own stricter immutable-event check below.
    if (!businessKey && (autoIds.has(id) || unresolvedIds.has(id)) && sameIdEconomicConflict([...auto, ...unresolved], id, raw)) {
      errors.push(FLOW_ID_ECONOMIC_CONFLICT); continue;
    }
    if (kind === "internal") {
      if(raw.evidence==='internal_income_owner_notification'&&autoIds.has(id)) {
        errors.push('notification income conflicts with an existing external flow');continue;
      }
      if(raw.evidence==='internal_income_owner_notification'&&unresolvedIds.has(id)) {
        const pending=unresolved.filter(row=>row.id===id),fields=['sourcePortfolioId','sourceHoldingId','sourcePayoutId','sourceCashAccountId','sourceCashRecordId'];
        if(pending.length!==1||pending[0].date!==raw.date||pending[0].acct!==raw.acct
          ||incomeDatePolicy.cashCents(pending[0].amount)!==incomeDatePolicy.cashCents(raw.amount)
          ||fields.some(key=>Object.hasOwn(pending[0],key)&&pending[0][key]!==raw[key])) {
          errors.push('notification income conflicts with an existing unresolved flow');continue;
        }
      }
      if (['internal_income','internal_income_estimated','internal_income_owner_notification'].includes(raw.evidence) && unresolvedIds.has(id)) {
        const i=unresolved.findIndex(row=>row.id===id);if(i>=0)unresolved.splice(i,1);
        unresolvedIds.delete(id);promoted++;
      }
      continue;
    }

    const record = { id, date: raw.date, acct: raw.acct, amount: raw.amount,
      desc: typeof raw.desc === "string" ? raw.desc : "", reason,
      effective: effective === true,
      ...(businessKey ? {
        businessKey,
        sourceTradeId: raw.sourceTradeId,
        tradeId: raw.tradeId,
        holdingId: raw.holdingId
      } : {}) };

    if (kind === "external") {
      if (businessKey && effective) {
        // De-duplicate by the business event even if an older producer chose a
        // different record id.  Distinct complete keys remain distinct events.
        const existing = auto.filter(f => f && f.businessKey === businessKey);
        if (existing.length) {
          const previous = existing[0];
          if (existing.length !== 1 || previous.effective !== true
              || ["date", "acct", "sourceTradeId", "tradeId", "holdingId", "reason"]
                .some(field => previous[field] !== record[field])
              || !Number.isFinite(Number(previous.amount))
              || Number(previous.amount) !== Number(record.amount)) {
            errors.push(`flow ${raw.date} ${raw.acct}: immutable in-kind event conflicts with its persisted economics; repair required before writing`);
          }
          continue;
        }

        // Legacy verified rows did not persist their immutable source ids.  A
        // same-tuple match is therefore ambiguous: fail closed rather than add
        // a fourth copy or silently merge two genuine equal-value transfers.
        const sameTupleLegacy = auto.filter(f => f && f.effective === true
          && f.date === raw.date && f.acct === raw.acct
          && Number.isFinite(Number(f.amount))
          && Math.abs(Number(f.amount) - Number(raw.amount)) < 0.005
          && /^verified external asset transfer\b/.test(String(f.reason || ""))
          && !f.businessKey);
        if (sameTupleLegacy.length) {
          errors.push(`flow ${raw.date} ${raw.acct}: ambiguous legacy in-kind transfer; source ids must be repaired before writing`);
          continue;
        }
      }
      if (autoIds.has(id)) {
        const i = auto.findIndex(f => f.id === id);
        if (effective && i >= 0 && auto[i].effective !== true) {
          auto[i] = record;
          promoted++;
        }
        continue;
      }
      if (unresolvedIds.has(id)) {
        const i = unresolved.findIndex(f => f.id === id);
        if (i >= 0) unresolved.splice(i, 1);
        unresolvedIds.delete(id);
        promoted++;
      }
      auto.push(record); autoIds.add(id); added++;
    } else {
      if (unresolvedIds.has(id) || autoIds.has(id)) continue;
      unresolved.push(record); unresolvedIds.add(id); flagged++;
    }
  }
  return { auto, unresolved, added, promoted, flagged, errors };
}

/* ------------------------------------------------------------------ *
 * Point assembly
 * ------------------------------------------------------------------ */

/**
 * `prov` is only written when the day is an approximation, so a calibrated
 * weekend rewrite produces a clean point and a small diff.
 */
export function buildPoint({ date, accounts, splits, styleSplits = {}, assetAllocation, topHoldings, riskBook, bench = {}, benchDiv = {}, benchDate = null, benchState = null, provisional = [], calibrated = false }) {
  const point = { d: date };
  for (const a of ACCOUNTS) point[a] = accounts[a];
  for (const s of SPLITS) point[s] = splits[s];
  for (const s of [...STYLE_SPLITS, "gold"]) if (styleSplits[s] !== undefined) point[s] = styleSplits[s];
  if (assetAllocation !== undefined) point.assetAllocation = normalizeAssetAllocation(assetAllocation, splits.stock);
  if (Array.isArray(topHoldings)) point.topHoldings = topHoldings.map(row => ({ ticker: row.ticker, value: row.value }));
  // Reporting only (the page's risk simulator); never an input to any calculation.
  if (riskBook && typeof riskBook === 'object') point.riskBook = structuredClone(riskBook);
  for (const k of [...BENCH_KEYS, ...BENCH_LEGACY_KEYS]) if (bench[k] !== undefined) point[k] = bench[k];
  if (BENCH_KEYS.every(k => bench[k] !== undefined) && isIsoDate(benchDate)) {
    point.bd = benchDate;
    if (BENCH_STATES.includes(benchState)) point.bstate = benchState;
  }
  // 只在真有除息时落字段：绝大多数日子为 0，写进去会让 samePoint 与每日 diff 变噪。
  for (const k of BENCH_DIV_KEYS) if (Number(benchDiv[k]) > 0) point[k] = benchDiv[k];
  const prov = !calibrated && provisional.length > 0;
  if (prov) point.prov = 1;
  return point;
}

/**
 * Validate persisted SPY/QQQ date evidence without inventing a market calendar.
 * A repeated `bd` is a non-trading carry and therefore must repeat the same
 * prices.  Missing `bd` remains readable only as legacy input; every new write
 * produced by buildPoint carries it.
 */
export function validateBenchmarkTimeline(points = []) {
  const errors = [];
  let priorBd = null, priorPointDate = null, gapSincePrior = false;
  const pricesByBd = new Map();
  for (const point of [...points].sort((a, b) => String(a?.d || "").localeCompare(String(b?.d || "")))) {
    if (!point || !isIsoDate(point.d)) continue;
    if (priorBd && priorPointDate && dayDiff(priorPointDate, point.d) > 1) gapSincePrior = true;
    priorPointDate = point.d;
    const present = BENCH_KEYS.filter(k => point[k] !== undefined);
    const hasPair = present.length === BENCH_KEYS.length;
    if (!hasPair && priorBd) gapSincePrior = true;
    if (present.length && !hasPair) {
      errors.push(`${point.d}: persisted benchmark prices must remain a SPY/QQQ pair`);
    }
    for (const divKey of BENCH_DIV_KEYS) {
      if (point[divKey] !== undefined && point[divKey] !== null
          && point[divKey.slice(0, -1)] === undefined) {
        errors.push(`${point.d}: persisted ${divKey} has no paired price`);
      }
    }
    if (point.bd === undefined) {
      if (point.bstate !== undefined) errors.push(`${point.d}: persisted bstate requires bd and a SPY/QQQ pair`);
      if (hasPair && point.d >= BENCH_DATE_EVIDENCE_FROM) {
        errors.push(`${point.d}: persisted SPY/QQQ prices require bd`);
      } else if (hasPair) {
        priorBd = point.d;
        pricesByBd.set(point.d, BENCH_KEYS.map(k => point[k]));
        gapSincePrior = false;
      }
      continue;
    }
    if (!hasPair) {
      errors.push(`${point.d}: persisted bd requires a SPY/QQQ pair`);
      continue;
    }
    if (!isIsoDate(point.bd)) {
      errors.push(`${point.d}: persisted bd must be an ISO calendar date`);
      continue;
    }
    const lag = dayDiff(point.bd, point.d);
    if (lag < 0) errors.push(`${point.d}: persisted bd ${point.bd} is in the future`);
    else if (lag > BENCH_MAX_SOURCE_LAG_DAYS) {
      errors.push(`${point.d}: persisted bd ${point.bd} is too far behind`);
    }
    const legacyStateAllowed = point.bstate === undefined && point.d < BENCH_STATE_EVIDENCE_FROM
      && (lag === 0 || isWeekend(point.d));
    if (!BENCH_STATES.includes(point.bstate) && !legacyStateAllowed) {
      errors.push(`${point.d}: persisted SPY/QQQ prices require bstate=session or bstate=closed`);
    } else if (point.bstate === "session" && lag !== 0) {
      errors.push(`${point.d}: persisted session evidence must use the same benchmark date`);
    } else if (point.bstate === "closed" && !(lag > 0)) {
      errors.push(`${point.d}: persisted closed evidence must carry an earlier benchmark date`);
    }
    if (priorBd && point.bd < priorBd) {
      errors.push(`${point.d}: persisted bd ${point.bd} regresses behind ${priorBd}`);
    }
    const closed = point.bstate === "closed" || (legacyStateAllowed && lag > 0);
    if (closed && (gapSincePrior || !priorBd || point.bd !== priorBd || !pricesByBd.has(point.bd))) {
      errors.push(`${point.d}: persisted closed evidence is not anchored to the prior proven session`);
    }
    const prices = BENCH_KEYS.map(k => point[k]);
    const priorPrices = pricesByBd.get(point.bd);
    if (priorPrices && !prices.every((value, index) => Object.is(value, priorPrices[index]))) {
      errors.push(`${point.d}: repeated bd ${point.bd} changed a persisted benchmark price`);
    } else if (!priorPrices) pricesByBd.set(point.bd, prices);
    if (point.bd !== point.d && BENCH_DIV_KEYS.some(k => Number(point[k]) > 0)) {
      errors.push(`${point.d}: carried benchmark date ${point.bd} repeats a dividend`);
    }
    if (point.bstate === "session" || (legacyStateAllowed && lag === 0)) gapSincePrior = false;
    priorBd = point.bd;
  }
  return errors;
}

const sameStructuredValue = (a, b) => {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length
      && a.every((value, index) => sameStructuredValue(value, b[index]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    return ka.length === kb.length && ka.every((key, index) => key === kb[index])
      && ka.every(key => sameStructuredValue(a[key], b[key]));
  }
  return false;
};

export const samePoint = (a, b) => {
  if (!a || !b) return false;
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i])
    && ka.every(k => sameStructuredValue(a[k], b[k]));
};

const round2 = n => {
  const r = Number(n.toFixed(2));
  return Object.is(r, -0) ? 0 : r;
};

/**
 * Status block consumed by the UI. `hold` means "do not show a payable
 * figure"; `provisional` only means "label it 暂估".
 */
export function buildStatus({ date, splitDelta, unresolved, provisional, calibrated }) {
  const notes = provisional.slice();
  if (unresolved.length > 0) notes.push(`${unresolved.length} unclassified cash movement(s)`);
  return {
    asOf: date,
    calibrated: !!calibrated,
    provisional: !calibrated && notes.length > 0,
    splitDelta: round2(splitDelta),
    unresolvedCount: unresolved.length,
    notes
  };
};

/** A historical rewrite must not replace the latest day's source/calibration status. */
export function buildLatestStatus({ daily, previousStatus, previousUnresolved, ...input }) {
  if (!daily.length || daily.some(point => !isIsoDate(point?.d))
      || new Set(daily.map(point => point.d)).size !== daily.length) {
    throw new Error("daily dates must be valid and unique before building status");
  }
  const latest = daily.reduce((a, b) => a.d > b.d ? a : b);
  if (latest.d === input.date) return buildStatus(input);

  // Only the current status retains calibration and full source-date notes.
  // Absence of point.prov alone does not prove that a day was calibrated.
  const reject = () => { throw new Error("historical rewrite requires a consistent latest-day status"); };
  if (!previousStatus || previousStatus.asOf !== latest.d
      || typeof previousStatus.calibrated !== "boolean"
      || !Array.isArray(previousStatus.notes)
      || previousStatus.notes.some(note => typeof note !== "string")
      || previousStatus.unresolvedCount !== previousUnresolved.length
      || ACCOUNTS.some(a => !Number.isFinite(latest[a]) || latest[a] <= 0)
      || SPLITS.some(s => !Number.isFinite(latest[s]) || (latest[s] < 0 && s !== "cash"))
      || (latest.prov !== undefined && latest.prov !== 1)) reject();
  const splitDelta = ACCOUNTS.reduce((sum, a) => sum + latest[a], 0)
    - SPLITS.reduce((sum, s) => sum + latest[s], 0);
  if (!Number.isFinite(splitDelta)) reject();
  const provisional = previousStatus.notes.slice();
  if (previousUnresolved.length > 0
      && provisional.pop() !== `${previousUnresolved.length} unclassified cash movement(s)`) reject();
  const latestInput = { date: latest.d, splitDelta, provisional, calibrated: previousStatus.calibrated };
  if (!!latest.prov !== (!latestInput.calibrated && provisional.length > 0)
      || !sameStatus(previousStatus, buildStatus({ ...latestInput, unresolved: previousUnresolved }))) reject();
  // Unresolved movements describe the entire ledger, not just the rewritten day.
  return buildStatus({ ...latestInput, unresolved: input.unresolved });
}

export const sameStatus = (a, b) => {
  if (!a || !b) return false;
  return a.asOf === b.asOf
    && a.calibrated === b.calibrated
    && a.provisional === b.provisional
    && Object.is(a.splitDelta, b.splitDelta)
    && a.unresolvedCount === b.unresolvedCount
    && JSON.stringify(a.notes || []) === JSON.stringify(b.notes || []);
};
