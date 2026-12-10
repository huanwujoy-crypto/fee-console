#!/usr/bin/env node

// Fixed, GET-only Sharesight source used by the fee-console cloud producer.
// It deliberately exposes no arbitrary URL, method, portfolio, or date range.

import crypto from "node:crypto";
import { AsyncLocalStorage } from 'node:async_hooks';
import { types } from 'node:util';
import { boundedJson, BoundedJsonError, boundedJsonTransportDiagnostic } from './fee-http-json.mjs';
import {managedTransferCandidates,buildManagedTransferProof,consumeManagedTransferProof,validateManagedTransferIdentities} from './fee-sharesight-transfers.mjs';
import {validateManagementRegistry} from './fee-management-exemption.mjs';
import {SHARESIGHT_REFERENCE_SCHEMA,normalizeSharesightReference,classifyFlow} from './daily-core.mjs';

import {SOURCE_CAPTURE_UNSTABLE_CODES,lexicalRecordsSha256,lexicalRecordEquivalent} from './fee-source-lexical.mjs';
import {isSharesightDeclaredTradeCash,isTradePointerCash,resolveFundRecordsTradeCashEvidence} from './fee-trade-cash-evidence.mjs';
export {isControlledWebullNetProceeds} from './fee-trade-cash-evidence.mjs';

const API = "https://api.sharesight.com";
const TOKEN_URL = `${API}/oauth2/token`;
const PORTFOLIOS_URL = `${API}/api/v2/portfolios.json`;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN_RE = /^[A-Za-z0-9._~+/=-]{20,16384}$/;
const MAX_BODY = 2 * 1024 * 1024;
const NUMBER_TEXT = Symbol('Sharesight number text');
const sourceCaptureContext = new AsyncLocalStorage();
const MAX_CAPTURE_BYTES = 32 * 1024 * 1024, MAX_CAPTURE_RECORDS = 2048;

export const CLOUD_ACCOUNTS = Object.freeze({
  schwab: Object.freeze({ name: "Schwab-HK", portfolioId: 936249 }),
  webull: Object.freeze({ name: "Webull", portfolioId: 1350094 }),
});

const fail = code => { throw new Error(`FEE_CLOUD_${code}`); };
// The ordinary FEE_CLOUD_SOURCE_UNSTABLE message and every allowlist stay
// unchanged. The shared fixed capture location is carried by error identity
// only, so a forged, cloned or proxied error reports UNCLASSIFIED.
export const FEE_CLOUD_CAPTURE_UNSTABLE_CODES=SOURCE_CAPTURE_UNSTABLE_CODES;
const captureUnstableByError=new WeakMap();
export const feeCloudCaptureUnstableDiagnostic=error=>captureUnstableByError.get(error)||'UNCLASSIFIED';
const failCaptureUnstable=site=>{
  const failure=new Error('FEE_CLOUD_SOURCE_UNSTABLE');
  captureUnstableByError.set(failure,SOURCE_CAPTURE_UNSTABLE_CODES.includes(site)?site:'UNCLASSIFIED');
  throw failure;
};
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const finite = value => typeof value === "number" && Number.isFinite(value);
const round2 = value => Math.round((value + Number.EPSILON) * 100) / 100;
const stable = value => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (object(value)) return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
};
const sha256 = value => crypto.createHash("sha256").update(stable(value)).digest("hex");

// Evidence is an explicit, private-memory result, never a log or an artifact.
// Copy non-secret business arguments without invoking getters or proxy traps.
function captureArgument(value) {
  const active=new Set();let nodes=0,bytes=0;
  const copy=(v,depth)=>{
    if(++nodes>100000||depth>64)fail('CONFIG');
    if(v===null||typeof v==='boolean')return v;
    if(typeof v==='string'){bytes+=Buffer.byteLength(v);if(bytes>MAX_CAPTURE_BYTES)fail('CONFIG');return v;}
    if(typeof v==='number'){if(!Number.isFinite(v)||Object.is(v,-0))fail('CONFIG');return v;}
    if(typeof v!=='object'||types.isProxy(v)||active.has(v))fail('CONFIG');
    const array=Array.isArray(v),proto=Object.getPrototypeOf(v);
    if(array?proto!==Array.prototype:proto!==Object.prototype&&proto!==null)fail('CONFIG');
    const ds=Object.getOwnPropertyDescriptors(v),keys=Reflect.ownKeys(ds);
    if(keys.some(k=>typeof k!=='string'||['__proto__','constructor','prototype'].includes(k)))fail('CONFIG');
    active.add(v);let out;
    if(array){const n=ds.length?.value;if(!Number.isSafeInteger(n)||n<0||n>100000||keys.length!==n+1)fail('CONFIG');out=[];for(let i=0;i<n;i++){const d=ds[i];if(!d||!Object.hasOwn(d,'value')||!d.enumerable)fail('CONFIG');out.push(copy(d.value,depth+1));}}
    else{out={};for(const k of keys.sort()){const d=ds[k];if(!Object.hasOwn(d,'value')||!d.enumerable)fail('CONFIG');out[k]=copy(d.value,depth+1);}}
    active.delete(v);return out;
  };
  return copy(value,0);
}
function freezeCapture(value){if(value&&typeof value==='object'){for(const v of Object.values(value))freezeCapture(v);Object.freeze(value);}return value;}
function captureRecord(context,url,init,response) {
  const u=new URL(url);
  if(u.origin!==API||u.username||u.password||u.hash||init.method!=='GET'||init.body!==undefined)fail('ROUTE_BLOCKED');
  const query={};
  for(const [k,v]of [...u.searchParams].sort(([a],[b])=>a<b?-1:a>b?1:0)){if(Object.hasOwn(query,k)||!['consolidated','end_date','grouping','include_limited','include_sales','report_combined','start_date','date','from','to'].includes(k))fail('ROUTE_BLOCKED');query[k]=v;}
  const body=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(response.bytes);
  const bearer=init.headers?.Authorization?.replace(/^Bearer /,'');
  const secrets=[bearer,...context.secrets].filter(v=>typeof v==='string'&&v.length);
  const seen=[JSON.parse(body)];let nodes=0;
  while(seen.length){const v=seen.pop();if(++nodes>100000)fail('RESPONSE_SIZE');if(typeof v==='string'&&secrets.some(s=>v===s||s.length>=8&&v.includes(s)))fail('RESPONSE_CREDENTIAL');if(v&&typeof v==='object'){if(Object.keys(v).some(k=>secrets.some(s=>s.length>=8&&k.includes(s))))fail('RESPONSE_CREDENTIAL');seen.push(...Object.values(v));}}
  if(secrets.some(s=>s.length>=8&&body.includes(s)))fail('RESPONSE_CREDENTIAL');
  context.bytes+=response.bytes.length;
  if(context.bytes>MAX_CAPTURE_BYTES||context.records.length>=MAX_CAPTURE_RECORDS)fail('RESPONSE_SIZE');
  context.records.push({method:'GET',path:u.pathname,query,body,sha256:crypto.createHash('sha256').update(response.bytes).digest('hex')});
  return body;
}

function rows(payload, key) {
  assertComplete(payload);
  const result = object(payload) ? payload[key] : payload;
  if (!Array.isArray(result) || result.some(row => !object(row))) fail("SCHEMA");
  const ids = result.map(row => id(row.id));
  if (new Set(ids).size !== ids.length) fail('SOURCE_DUPLICATE');
  return result;
}

function assertComplete(payload) {
  if (!object(payload)) return;
  if (payload.links?.next || payload.pagination?.next_page || payload.meta?.pagination?.next_page || payload.meta?.next_page
      || payload.next_page || payload.has_more === true || payload.complete === false
      || payload.restricted === true || payload.limited === true || payload.truncated === true) fail('SOURCE_INCOMPLETE');
}

export function previousCalendarDate(targetDate) {
  date(targetDate);
  return new Date(Date.parse(`${targetDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

// Independent of cache contents. Holidays remain pending until a reviewed
// calendar contract supplies positive closed-session evidence.
export function expectedTargetDate(now = new Date()) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) fail('DATE');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map(part => [part.type, part.value]));
  let target = `${parts.year}-${parts.month}-${parts.day}`;
  if (Number(parts.hour) * 60 + Number(parts.minute) < 16 * 60 + 15) target = previousCalendarDate(target);
  while ([0, 6].includes(new Date(`${target}T00:00:00Z`).getUTCDay())) target = previousCalendarDate(target);
  return target;
}

function id(value) {
  const number = typeof value === "string" && /^[1-9]\d{0,14}$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || number <= 0) fail("IDENTITY");
  return number;
}

function date(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)
      || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) fail("DATE");
  return value;
}

function amount(value) {
  if (!finite(value) || Math.abs(value) > 1e12) fail("AMOUNT");
  return round2(value);
}

function exactTicker(value) {
  if (typeof value !== "string" || !/^[A-Z0-9][A-Z0-9./^-]{0,31}$/.test(value)) fail("HOLDING");
  return value;
}

function holdingIdentity(row) {
  const instrument = row.instrument;
  if (!object(instrument) || typeof instrument.market_code !== 'string'
      || !instrument.market_code || instrument.market_code.length > 32
      || typeof instrument.code !== 'string' || !instrument.code.trim()
      || instrument.code.length > 128 || /[\u0000-\u001f\u007f]/.test(instrument.code)
      || !/^[A-Z]{3}$/.test(instrument.currency_code || '')
      || row.instrument_currency?.code !== instrument.currency_code) fail('HOLDING_IDENTITY');
  return { instrumentId: id(instrument.id), instrumentCode: instrument.code,
    market: instrument.market_code, currency: instrument.currency_code };
}

function sameHoldingInstrument(trade, identity) {
  const instrument = trade.instrument;
  return object(instrument) && id(instrument.id) === identity.instrumentId
    && instrument.code === identity.instrumentCode && instrument.market_code === identity.market
    && instrument.currency_code === identity.currency;
}

// Bounded JSON has already validated the document. A parallel parse preserves
// numeric tokens without relying on Number or runtime-specific reviver context.
// String tokens are kept intact, including escaped quotes and numeric text.
export function parseSourceJson(text) {
  let json, raw;
  const tokens = /"(?:[^"\\]|\\[\s\S])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  try {
    json = JSON.parse(text);
    raw = JSON.parse(text.replace(tokens, token => token.startsWith('"') ? token : JSON.stringify(token)));
  } catch { throw new BoundedJsonError('JSON'); }
  const retain = (row, rawRow, keys) => {
    if (object(row)) {
      if (!object(rawRow) || (typeof row.id === 'number'
        ? Number(rawRow.id) !== row.id : rawRow.id !== row.id)) throw new BoundedJsonError('JSON');
      const numbers = {};
      for (const key of keys) if (typeof row[key] === 'number') {
        const lexeme = rawRow[key];
        if (typeof lexeme !== 'string' || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(lexeme)
            || Number(lexeme) !== row[key]) throw new BoundedJsonError('JSON');
        numbers[key] = lexeme;
      }
      Object.defineProperty(row, NUMBER_TEXT, { value: numbers });
    }
  };
  const retainRows = (list, rawList, keys) => {
    if (!Array.isArray(list)) return;
    if (!Array.isArray(rawList) || rawList.length !== list.length) throw new BoundedJsonError('JSON');
    for (const [index, row] of list.entries()) retain(row, rawList[index], keys);
  };
  const retainPayload = (payload, rawPayload) => {
    retainRows(object(payload) ? payload.trades : payload, object(rawPayload) ? rawPayload.trades : rawPayload,
      ['quantity', 'price', 'value', 'brokerage', 'balance', 'balance_in_portfolio_currency']);
    if (object(payload)) retainRows(payload.cash_accounts, rawPayload.cash_accounts,
      ['balance', 'balance_in_portfolio_currency']);
    if (object(payload)) retainRows(payload.cash_account_transactions, rawPayload.cash_account_transactions,
      ['amount', 'balance']);
    // The native payout endpoint returns a flat record. Retain its original
    // money tokens so a date proof cannot hide subcent differences by rounding.
    if (object(payload) && Object.hasOwn(payload, 'paid_on')) {
      retain(payload, rawPayload,['gross_amount','resident_withholding_tax','amount','tax_credit',
        'id','portfolio_id','holding_id','company_event_id']);
      if(object(payload.company_event))retain(payload.company_event,rawPayload.company_event,['id']);
    }
    if (object(payload?.report)) {
      retain(payload.report, rawPayload.report, ['value']);
      retainRows(payload.report.holdings, rawPayload.report.holdings, ['quantity', 'value']);
      retainRows(payload.report.cash_accounts, rawPayload.report.cash_accounts, ['value']);
    }
  };
  retainPayload(json, raw);
  if (object(json?.data)) retainPayload(json.data, raw.data);
  return json;
}
export const parseTradeJson = parseSourceJson;

export function exactNumberText(row, key, code = 'HOLDING_TERMINAL_PRECISION') {
  const text = row[NUMBER_TEXT]?.[key];
  if (!finite(row[key]) || typeof text !== 'string') fail(code);
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match || text.length > 128) fail(code);
  let digits = (match[2] + (match[3] || '')).replace(/^0+/, '');
  if (!digits) return '0';
  let exponent = Number(match[4] || 0) - (match[3] || '').length;
  if (!Number.isSafeInteger(exponent)) fail(code);
  const zeros = /0+$/.exec(digits)?.[0].length || 0;
  digits = digits.slice(0, digits.length - zeros); exponent += zeros;
  return `${match[1]}${digits}e${exponent}`;
}

// The cash-list contract supplies two-decimal original- and portfolio-currency
// balances. Compare original money tokens, never a USD tolerance or rounded FX.
export function cashCents(row, key) {
  const text = exactNumberText(row, key, 'CASH_PRECISION');
  if (text === '0') return 0n;
  const match = /^(-?)(\d+)e(-?\d+)$/.exec(text), exponent = Number(match?.[3]);
  if (!match || exponent < -2 || exponent > 12) fail('CASH_PRECISION');
  const value = BigInt(match[2]) * 10n ** BigInt(exponent + 2) * (match[1] ? -1n : 1n);
  if (value < -100000000000000n || value > 100000000000000n) fail('AMOUNT');
  return value;
}

function originalPositiveInteger(row,key){
  const value=id(row[key]),text=exactNumberText(row,key,'IDENTITY');
  const match=/^(\d+)e(-?\d+)$/.exec(text),exponent=Number(match?.[2]);
  if(!match||exponent<0||exponent>15||BigInt(match[1])*10n**BigInt(exponent)!==BigInt(value))fail('IDENTITY');
}

function datedCashList(payload, expected, targetDate,reference=false) {
  const list = rows(payload, 'cash_accounts');
  for (const row of list) {
    if (id(row.portfolio_id) !== expected.portfolioId || row.portfolio_currency !== 'USD'
        || !/^[A-Z]{3}$/.test(row.currency || '') || row.date !== targetDate) fail('CASH_IDENTITY');
    if(reference){amount(row.balance);amount(row.balance_in_portfolio_currency);}
    else {cashCents(row, 'balance'); cashCents(row, 'balance_in_portfolio_currency');
      if (row.currency === 'USD' && cashCents(row, 'balance') !== cashCents(row, 'balance_in_portfolio_currency')) fail('CASH_REPORT_BALANCE');}
  }
  return list;
}

function quantityUnits(trade) {
  const value = trade.quantity;
  if (!finite(value) || value <= 0 || value > 1e12) fail('HOLDING_HISTORY_UNSUPPORTED');
  if (typeof trade[NUMBER_TEXT]?.quantity !== 'string') fail('HOLDING_HISTORY_UNSUPPORTED');
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(trade[NUMBER_TEXT].quantity);
  if (!match) fail('HOLDING_HISTORY_UNSUPPORTED');
  const fraction = match[2] || '', power = 18 + Number(match[3] || 0) - fraction.length;
  if (power < 0 || power > 30) fail('HOLDING_HISTORY_UNSUPPORTED');
  const units = BigInt(match[1] + fraction) * 10n ** BigInt(power);
  if (units <= 0n || units > 10n ** 30n) fail('HOLDING_HISTORY_UNSUPPORTED');
  return units;
}

// The undated holdings endpoint is an identity catalog, including sold positions.
// A complete report including sold positions supplies end-date quantity/value.
// History remains an identity/event audit; a BUY/SELL sum is not the terminal
// quantity authority, especially after corporate actions or stored decimal tails.
function catalogStartDate(listing, targetDate) {
  return listing.map(row => date(row.inception_date)).filter(d => d <= targetDate).sort()[0] || targetDate;
}

function terminalCoverageFailure(expected, targetDate, reason) {
  // Only fixed public aliases, the requested date and a fixed category may reach
  // the existing safe diagnostic channel. Never append IDs, tickers or amounts.
  const account = Object.entries(CLOUD_ACCOUNTS).find(([, known]) =>
    known.portfolioId === expected.portfolioId && known.name === expected.name)?.[0].toUpperCase() || 'UNKNOWN';
  fail(`HOLDING_TERMINAL_COVERAGE_${account}_${date(targetDate).replaceAll('-', '')}_${reason}`);
}

export function catalogScopeEvidence(listing, report, historyPayload, targetTrades, expected, targetDate, terminalPayload) {
  const reportRows = rows(report.holdings || [], 'holdings');
  const byId = new Map(listing.map(row => [id(row.id), row]));
  const reportIds = new Set(reportRows.map(row => id(row.id)));
  // An undated catalog can contain securities first acquired after this report.
  // A future inception alone is not authority to discard a dated position or
  // trade. Require complete target-bounded history with no such event as well.
  const future = listing.filter(row => typeof row.inception_date === 'string'
    && date(row.inception_date) > targetDate);
  const futureIds = new Set(future.map(row => id(row.id)));
  if (future.some(row => reportIds.has(id(row.id)))) fail('HOLDING_CATALOG_DATE_CONFLICT');
  const extra = listing.filter(row => !reportIds.has(id(row.id)) && !futureIds.has(id(row.id)));
  const identities = listing.map(row => ({ holdingId: id(row.id), ...holdingIdentity(row) }))
    .sort((a, b) => a.holdingId - b.holdingId);
  if (!extra.length && !future.length) return { identities, closed: [] };
  const fromDate = catalogStartDate(listing, targetDate);
  const terminal = terminalPayload?.report;
  assertComplete(terminalPayload); assertComplete(terminal);
  if (!object(terminal) || id(terminal.portfolio_id) !== expected.portfolioId
      || date(terminal.start_date) !== fromDate || date(terminal.end_date) !== targetDate
      || terminal.include_sales !== true || terminal.portfolio_tz_name !== 'America/New_York'
      || terminal.currency?.code !== 'USD' || terminal.grouping !== 'investment_type') fail('HOLDING_TERMINAL_REQUIRED');
  const terminalRows = rows(terminal.holdings, 'holdings');
  const historyRows = () => {
    if (!historyPayload) fail('HOLDING_HISTORY_REQUIRED');
    const history = rows(historyPayload, 'trades');
    for (const trade of history) {
      if (id(trade.portfolio_id) !== expected.portfolioId || !byId.has(id(trade.holding_id))
          || date(trade.transaction_date) > targetDate || trade.state !== 'confirmed') fail('HOLDING_HISTORY_IDENTITY');
    }
    return history;
  };
  const futureHistory = future.length ? historyRows() : null;
  if (futureHistory?.some(trade => futureIds.has(id(trade.holding_id)))) fail('HOLDING_CATALOG_DATE_CONFLICT');
  if (terminalRows.some(row => !byId.has(id(row.id)))) {
    terminalCoverageFailure(expected, targetDate, 'UNKNOWN_ID');
  }
  const applicable = listing.filter(row => !futureIds.has(id(row.id)));
  if (terminalRows.filter(row => !futureIds.has(id(row.id))).length !== applicable.length) {
    terminalCoverageFailure(expected, targetDate, 'MISSING_ID');
  }
  const terminalById = new Map(terminalRows.map(row => [id(row.id), row]));
  const terminalProof = terminalRows.map(row => {
    const listed = byId.get(id(row.id));
    if (row.valid_position !== true || id(row.portfolio?.id) !== expected.portfolioId
        || row.portfolio?.name !== expected.name || stable(holdingIdentity(row)) !== stable(holdingIdentity(listed))
        || (row.inception_date != null && row.inception_date !== listed.inception_date)) fail('HOLDING_TERMINAL_IDENTITY');
    const quantity = exactNumberText(row, 'quantity'), value = exactNumberText(row, 'value');
    const active = reportRows.find(active => id(active.id) === id(row.id));
    if (active) {
      if (quantity !== exactNumberText(active, 'quantity') || value !== exactNumberText(active, 'value')) {
        fail('HOLDING_TERMINAL_CURRENT');
      }
    } else if (quantity !== '0' || value !== '0' || row.number_of_unconfirmed_transactions !== 0) {
      fail('HOLDING_TERMINAL_OPEN');
    }
    return { holdingId: id(row.id), ...holdingIdentity(row), quantity, value };
  }).sort((a, b) => a.holdingId - b.holdingId);
  if (exactNumberText(terminal, 'value') !== exactNumberText(report, 'value')) fail('HOLDING_TERMINAL_CURRENT');
  const cashProof = source => rows(source.cash_accounts || [], 'cash_accounts').map(row => {
    if (id(row.portfolio?.id) !== expected.portfolioId || row.portfolio?.name !== expected.name
        || typeof row.currency?.code !== 'string') fail('HOLDING_TERMINAL_IDENTITY');
    return { id: id(row.id), currency: row.currency.code, value: exactNumberText(row, 'value') };
  }).sort((a, b) => a.id - b.id);
  const terminalCash = cashProof(terminal);
  if (stable(terminalCash) !== stable(cashProof(report))) fail('HOLDING_TERMINAL_CURRENT');
  const history = futureHistory || historyRows();
  if (history.filter(trade => trade.transaction_date === targetDate).length !== targetTrades.length) {
    fail('HOLDING_HISTORY_CURRENT');
  }
  const historyById = new Map(history.map(trade => [id(trade.id), trade]));
  for (const trade of targetTrades) {
    const full = historyById.get(id(trade.id));
    if (!full || ['portfolio_id', 'holding_id', 'transaction_date', 'description_code', 'quantity', 'state', 'company_event_id']
      .some(key => full[key] !== trade[key])
      || !sameHoldingInstrument(full, holdingIdentity(byId.get(id(trade.holding_id))))
      || !sameHoldingInstrument(trade, holdingIdentity(byId.get(id(trade.holding_id))))) {
      fail('HOLDING_HISTORY_CURRENT');
    }
    if (quantityUnits(full) !== quantityUnits(trade)) {
      fail('HOLDING_HISTORY_CURRENT');
    }
  }
  const closed = extra.map(row => {
    const identity = holdingIdentity(row), inception = date(row.inception_date);
    const trades = history.filter(trade => id(trade.holding_id) === id(row.id));
    const latestDate = trades.reduce((last, trade) => trade.transaction_date > last ? trade.transaction_date : last, inception);
    if (!trades.length || !trades.some(trade => trade.transaction_date === latestDate && trade.description_code === 'SELL')
        || trades.reduce((first, trade) => trade.transaction_date < first
      ? trade.transaction_date : first, targetDate) !== inception) fail('HOLDING_HISTORY_INCEPTION');
    let buySellContributionUnits = 0n;
    let openingBalances = 0;
    const proof = trades.map(trade => {
      if (!sameHoldingInstrument(trade, identity) || !['BUY', 'SELL', 'OPENING_BALANCE', 'SPLIT'].includes(trade.description_code)
          || !Object.hasOwn(trade, 'company_event_id')
          || (trade.description_code === 'SPLIT' && trade.company_event_id === null)) fail('HOLDING_HISTORY_UNSUPPORTED');
      const companyEventId = trade.company_event_id === null ? null : id(trade.company_event_id);
      if (trade.description_code === 'OPENING_BALANCE'
          && (trade.transaction_date !== inception || ++openingBalances > 1)) fail('HOLDING_HISTORY_INCEPTION');
      const units = quantityUnits(trade), delta = trade.description_code === 'SELL' ? -units : units;
      if (trade.description_code !== 'SPLIT') buySellContributionUnits += delta;
      return { id: id(trade.id), portfolioId: expected.portfolioId, holdingId: id(row.id), ...identity,
        date: trade.transaction_date, type: trade.description_code, quantityUnits: units.toString(), companyEventId, confirmed: true };
    });
    return { holdingId: id(row.id), inception, terminalQuantity: exactNumberText(terminalById.get(id(row.id)), 'quantity'),
      terminalValue: exactNumberText(terminalById.get(id(row.id)), 'value'),
      buySellContributionUnits: buySellContributionUnits.toString(), trades: proof.sort((a, b) => a.id - b.id) };
  });
  return { identities, terminal: { fromDate, targetDate, includeSales: true, holdings: terminalProof,
    cash: terminalCash, total: exactNumberText(terminal, 'value') }, closed: closed.sort((a, b) => a.holdingId - b.holdingId),
    ...(future.length ? {notYetHeld: future.map(row => ({holdingId: id(row.id), inception: row.inception_date}))
      .sort((a, b) => a.holdingId - b.holdingId)} : {}) };
}

import { dividendCashKey, legacyDividendCashKey, fundRecordsDividendCashKey, payoutPointerCashKey, resolveDividendCashEvidence, resolveSharesightReferenceIncomeEvidence, validateSharesightReferenceIncomeEvidence } from './fee-income-evidence.mjs';
import { notificationIncomeAudits } from './fee-income-date-policy.mjs';

function verifyBenchmarkIdentity(cache) {
  if (!object(cache) || cache.v !== 1 || !object(cache.benchmarks)) fail('BENCHMARK_SCHEMA');
  for (const [key, symbol, exchange] of [['spy','SPY','NYSEArca'],['qqq','QQQ','NasdaqGS']]) {
    const b = cache.benchmarks[key];
    if (!object(b) || b.symbol !== symbol || b.currency !== 'USD' || b.exchange !== exchange
        || !Array.isArray(b.series)) fail('BENCHMARK_IDENTITY');
  }
}
export function selectBenchmark(cache, targetDate) {
  verifyBenchmarkIdentity(cache);
  const selected = {};
  for (const key of ["spy", "qqq"]) {
    const series = cache.benchmarks[key]?.series;
    if (!Array.isArray(series)) fail("BENCHMARK_SCHEMA");
    const matches = series.filter(row => object(row) && row.d === targetDate);
    if (matches.length !== 1 || !finite(matches[0].p) || matches[0].p <= 0
        || (matches[0].div !== undefined && (!finite(matches[0].div) || matches[0].div < 0))) {
      fail("BENCHMARK_PENDING");
    }
    selected[key] = round2(matches[0].p);
    selected[`${key}d`] = round2(matches[0].div || 0);
  }
  return selected;
}

export function latestCommonBenchmarkDate(cache) {
  verifyBenchmarkIdentity(cache);
  const dates = ["spy", "qqq"].map(key => new Set((cache.benchmarks[key]?.series || [])
    .filter(row => object(row) && DATE_RE.test(String(row.d)) && finite(row.p) && row.p > 0)
    .map(row => row.d)));
  const common = [...dates[0]].filter(day => dates[1].has(day)).sort();
  if (!common.length) fail("BENCHMARK_PENDING");
  return common.at(-1);
}

function assertCashChain(transactions, previousCash, currentCash) {
  const cents = value => Math.round(amount(value) * 100);
  const groups = new Map();
  for (const row of transactions) {
    const timestamp = Date.parse(row.date_time);
    if (!groups.has(timestamp)) groups.set(timestamp, []);
    groups.get(timestamp).push(row);
  }
  let balance = cents(previousCash);
  for (const timestamp of [...groups.keys()].sort((a,b) => a-b)) {
    const rows = groups.get(timestamp), edges = new Map();
    for (const row of rows) {
      const after = cents(row.balance), before = after - cents(row.amount);
      if (!edges.has(before)) edges.set(before, new Map());
      const outgoing = edges.get(before);
      outgoing.set(after, (outgoing.get(after) || 0) + 1);
    }
    let remaining = rows.length;
    while (remaining) {
      const outgoing = edges.get(balance);
      if (!outgoing?.size) fail('CASH_CHAIN');
      // Zero movements and identical edges are indistinguishable for cash
      // ordering. Distinct possible next balances are not guessed from IDs.
      if (outgoing.has(balance)) {
        remaining -= outgoing.get(balance); outgoing.delete(balance);
        if (!remaining) break;
      }
      if (outgoing.size !== 1) fail(outgoing.size ? 'CASH_CHAIN_AMBIGUOUS' : 'CASH_CHAIN');
      const after = outgoing.keys().next().value, count = outgoing.get(after);
      if (count === 1) outgoing.delete(after); else outgoing.set(after, count - 1);
      balance = after; remaining--;
    }
  }
  if (Math.abs(balance - cents(currentCash)) > 1) fail('CASH_BALANCE_STALE');
}

function ledgerRecord(row, cashId, portfolioId, targetDate) {
  const timestamp = Date.parse(row.date_time), sourceDate = date(String(row.date_time || '').slice(0, 10));
  if (typeof row.date_time !== 'string' || !Number.isFinite(timestamp) || sourceDate > targetDate
      || id(row.cash_account_id) !== cashId) fail('CASH_TRANSACTION_IDENTITY');
  if (row.links?.portfolio !== undefined
      && row.links.portfolio !== `${API}/api/v2/portfolios/${portfolioId}`) fail('CASH_TRANSACTION_IDENTITY');
  for (const key of ['description', 'foreign_identifier'])
    if (row[key] != null && typeof row[key] !== 'string') fail('CASH_TRANSACTION_IDENTITY');
  const type = row.cash_account_transaction_type?.name;
  if (type != null && typeof type !== 'string') fail('CASH_TRANSACTION_IDENTITY');
  return { id: id(row.id), cashAccountId: cashId, sourceDate, dateTime: row.date_time, timestamp,
    amountCents: String(cashCents(row, 'amount')), balanceCents: String(cashCents(row, 'balance')),
    tradeId: row.trade_id == null ? null : id(row.trade_id),
    holdingId: row.holding_id == null ? null : id(row.holding_id),
    payoutId: row.payout_id == null ? null : id(row.payout_id),
    description: row.description ?? null, foreignIdentifier: row.foreign_identifier ?? null,
    type: type ?? null };
}

// The predecessor group alone must establish its terminal. A multi-balance
// closed cycle has no independent start, so neither today's first row nor its
// closing balance may select a terminal. An open Euler path has one terminal.
function independentLedgerTerminal(group) {
  const degrees = new Map(), neighbours = new Map(), outgoing = new Map();
  const add = node => {
    if (!degrees.has(node)) { degrees.set(node, 0); neighbours.set(node, new Set()); outgoing.set(node, []); }
  };
  for (const row of group) {
    const after = row.balanceCents, before = String(BigInt(after) - BigInt(row.amountCents));
    add(before); add(after);
    degrees.set(before, degrees.get(before) + 1); degrees.set(after, degrees.get(after) - 1);
    neighbours.get(before).add(after); neighbours.get(after).add(before); outgoing.get(before).push(after);
  }
  const starts = [...degrees].filter(([, d]) => d === 1), ends = [...degrees].filter(([, d]) => d === -1);
  let start, terminal;
  if ([...degrees.values()].every(d => d === 0)) {
    if (degrees.size !== 1) fail('CASH_ANCHOR_AMBIGUOUS');
    start = terminal = degrees.keys().next().value;
  } else {
    if (starts.length !== 1 || ends.length !== 1 || [...degrees.values()].some(d => Math.abs(d) > 1)) fail('CASH_ANCHOR_CHAIN');
    start = starts[0][0]; terminal = ends[0][0];
  }
  const seen = new Set(), pending = [start];
  while (pending.length) {
    const node = pending.pop();
    if (seen.has(node)) continue;
    seen.add(node); for (const next of neighbours.get(node)) if (!seen.has(next)) pending.push(next);
  }
  if (seen.size !== degrees.size) fail('CASH_ANCHOR_CHAIN');
  const stack = [start], path = [];
  while (stack.length) {
    const edges = outgoing.get(stack.at(-1));
    if (edges.length) stack.push(edges.pop()); else path.push(stack.pop());
  }
  if (path.length !== group.length + 1 || path[0] !== terminal || path.at(-1) !== start) fail('CASH_ANCHOR_CHAIN');
  return terminal;
}

function cashLedgerProof(historyPayload, targetPayload, cashId, portfolioId, targetDate) {
  if (!object(historyPayload)) fail('CASH_HISTORY_EVIDENCE');
  const canonical = payload => rows(payload, 'cash_account_transactions')
    .map(row => ledgerRecord(row, cashId, portfolioId, targetDate));
  const history = canonical(historyPayload).sort((a,b) => a.timestamp - b.timestamp || a.id - b.id);
  const target = canonical(targetPayload).sort((a,b) => a.id - b.id);
  const listedTarget = history.filter(row => row.sourceDate === targetDate).sort((a,b) => a.id - b.id);
  if (target.some(row => row.sourceDate !== targetDate) || stable(target) !== stable(listedTarget)) fail('CASH_HISTORY_TARGET');
  const targetIds = new Set(target.map(row => row.id));
  const split = history.length - target.length, prior = history.slice(0, split);
  if (history.slice(split).some(row => !targetIds.has(row.id)) || prior.some(row => targetIds.has(row.id))) fail('CASH_HISTORY_BOUNDARY');
  if (!prior.length) fail('CASH_ANCHOR_MISSING');
  const anchorTime = prior.at(-1).timestamp;
  if (target.length && anchorTime >= Math.min(...target.map(row => row.timestamp))) fail('CASH_HISTORY_BOUNDARY');
  const anchorGroup = prior.filter(row => row.timestamp === anchorTime);
  const openingCents = independentLedgerTerminal(anchorGroup);
  return { authority: 'sharesight.cash-ledger-predecessor.v1', targetDate, query: { to: targetDate },
    historyCount: history.length, historyFingerprint: sha256(history),
    cashAccountId: cashId, portfolioId, currency: 'USD', openingCents,
    anchor: anchorGroup, target };
}

function normalizePortfolio(account, performancePayload, holdingsPayload, cashPayload, cashTransactions, tradesPayload, targetDate, incomePayouts = {}, incomeDateEvidence = {}, previousPerformance, holdingHistory, terminalPerformance, previousCashPayload, cashLedgerHistory, cashSettings,reference=false) {
  const expected = CLOUD_ACCOUNTS[account];
  const report = performancePayload?.report;
  const referenceWarnings=[];
  assertComplete(performancePayload); assertComplete(report);
  if (!object(report) || id(report.portfolio_id) !== expected.portfolioId
      || date(report.start_date) !== targetDate || date(report.end_date) !== targetDate
      || report.currency?.code !== "USD" || report.include_sales !== false
      || report.portfolio_tz_name !== 'America/New_York') fail("PERFORMANCE_IDENTITY");
  if(reference&&(!Array.isArray(report.holdings)||!Array.isArray(report.cash_accounts)))fail('SOURCE_MISSING');
  const listing = rows(holdingsPayload, "holdings");
  const listedIds = new Set(listing.map(row => {
    if (id(row.portfolio?.id) !== expected.portfolioId || row.portfolio?.name !== expected.name
        || row.valid_position !== true) fail("HOLDING_IDENTITY");
    return id(row.id);
  }));
  const holdings = rows(report.holdings || [], "holdings").map(row => {
    const holdingId = id(row.id), ticker = exactTicker(row.instrument?.code);
    if (!listedIds.has(holdingId) || row.valid_position !== true
        || id(row.portfolio?.id) !== expected.portfolioId || row.portfolio?.name !== expected.name
        || row.instrument_currency?.code !== "USD") fail("HOLDING_IDENTITY");
    const listed = listing.find(item => id(item.id) === holdingId);
    if (stable(holdingIdentity(row)) !== stable(holdingIdentity(listed))) fail('HOLDING_IDENTITY');
    return { holdingId, ticker, valueUsd: amount(row.value), sourceInstrument: holdingIdentity(row),
      // Keep only the dated report's native asset type. Missing metadata is
      // explicitly unclassified, not inferred from ticker or security name.
      sourceAssetType: typeof row.instrument?.friendly_instrument_description_code === 'string'
        && row.instrument.friendly_instrument_description_code.length <= 128
        ? row.instrument.friendly_instrument_description_code : null };
  }).sort((a, b) => a.holdingId - b.holdingId);
  const catalogEvidence = reference?{authority:'sharesight.same-day-report.v1',reportHoldingIds:holdings.map(h=>h.holdingId),catalogHoldingIds:[...listedIds].sort((a,b)=>a-b)}:catalogScopeEvidence(listing, report,
    holdingHistory, rows(tradesPayload, 'trades'), expected, targetDate, terminalPerformance);
  if(reference&&listing.length!==holdings.length)referenceWarnings.push('CATALOG_SCOPE_DIFF');
  const cashRows = rows(report.cash_accounts || [], "cash_accounts").map(row => {
    if (id(row.portfolio?.id) !== expected.portfolioId || row.portfolio?.name !== expected.name
        || typeof row.currency?.code !== "string") fail("CASH_CURRENCY");
    return { id: id(row.id), currency: row.currency.code, valueUsd: amount(row.value) };
  }).sort((a, b) => a.id - b.id);
  const listedCash = datedCashList(cashPayload, expected, targetDate,reference);
  const listedCashById = new Map(listedCash.map(row => [id(row.id), row]));
  for (const row of cashRows) {
    const listed = listedCashById.get(row.id);
    if (!listed || id(listed.portfolio_id) !== expected.portfolioId || listed.portfolio_currency !== "USD"
        || listed.currency !== row.currency) {
      fail("CASH_IDENTITY");
    }
    const differs=Math.abs(row.valueUsd - listed.balance_in_portfolio_currency)>0.01
      ||row.currency==='USD'&&Math.abs(listed.balance-listed.balance_in_portfolio_currency)>0.01;
    if(differs){if(reference)referenceWarnings.push('AUXILIARY_CASH_BALANCE_DIFF');else fail('CASH_REPORT_BALANCE');}
  }
  if (listedCash.length !== cashRows.length || Object.keys(cashTransactions).length !== listedCash.length
      || listedCash.some(row => !Object.hasOwn(cashTransactions, String(id(row.id))))) fail('CASH_IDENTITY');
  for (const payload of Object.values(cashTransactions)) rows(payload, 'cash_account_transactions');
  if(!reference){
  const usdIds = listedCash.filter(row => row.currency === 'USD').map(row => String(id(row.id)));
  if (!object(cashLedgerHistory) || Object.keys(cashLedgerHistory).length !== usdIds.length
      || usdIds.some(key => !Object.hasOwn(cashLedgerHistory, key))) fail('CASH_HISTORY_EVIDENCE');
  }
  let incomeEvidence;
  try {
    if(reference&&account==='webull')for(const row of Object.values(cashTransactions).flatMap(p=>rows(p,'cash_account_transactions'))){
      const pointer=payoutPointerCashKey(row);
      if(!pointer)continue;
      cashCents(row,'amount');
      const payout=incomePayouts[pointer.payoutId];
      if(payout){
        for(const key of ['gross_amount','resident_withholding_tax','amount','tax_credit'])cashCents(payout,key);
        for(const key of ['id','portfolio_id','holding_id'])originalPositiveInteger(payout,key);
      }
    }
    if(reference)for(const row of Object.values(cashTransactions).flatMap(p=>rows(p,'cash_account_transactions'))){
      const selected=fundRecordsDividendCashKey(row.description);
      if(!selected)continue;
      cashCents(row,'amount');
      const payout=incomePayouts[selected.payoutId];
      if(payout){
        for(const key of ['gross_amount','resident_withholding_tax','amount','tax_credit'])cashCents(payout,key);
        for(const key of ['id','portfolio_id','holding_id','company_event_id'])originalPositiveInteger(payout,key);
        if(payout.company_event!=null)originalPositiveInteger(payout.company_event,'id');
      }
    }
    if(account==='webull')for(const audit of notificationIncomeAudits(incomeDateEvidence,targetDate)) {
      const cashId=audit.proof.scope.cashAccountId,listed=listedCash.filter(row=>id(row.id)===cashId);
      const reported=rows(report.cash_accounts||[],'cash_accounts').filter(row=>id(row.id)===cashId);
      if(listed.length!==1||reported.length!==1||id(listed[0].portfolio_id)!==expected.portfolioId
        ||listed[0].currency!=='USD'||listed[0].portfolio_currency!=='USD'||reported[0].currency?.code!=='USD')
        throw new Error('notification cash account identity');
    }
    incomeEvidence = resolveDividendCashEvidence({account,portfolioId:expected.portfolioId,targetDate,holdings,
    cashRows:Object.values(cashTransactions).flatMap(p => rows(p,'cash_account_transactions')),
    payouts:incomePayouts,dateEvidence:incomeDateEvidence});
    if(reference){
      const referenceContext={account,portfolioId:expected.portfolioId,targetDate,
        cashRows:Object.values(cashTransactions).flatMap(p=>rows(p,'cash_account_transactions')),payouts:incomePayouts,
        cashCurrencies:Object.fromEntries(listedCash.map(c=>[id(c.id),c.currency]))};
      incomeEvidence=validateSharesightReferenceIncomeEvidence({...referenceContext,evidence:incomeEvidence});
      const referenceIncome=resolveSharesightReferenceIncomeEvidence(referenceContext);
      for(const [record,evidence]of referenceIncome)if(!incomeEvidence.has(record))incomeEvidence.set(record,evidence);
    }
  } catch { fail('INCOME_EVIDENCE'); }
  const trades = rows(tradesPayload, "trades");
  if (trades.some(row => id(row.portfolio_id) !== expected.portfolioId || row.transaction_date !== targetDate
      || row.state !== 'confirmed')) fail('TRADE_IDENTITY');
  // The compact Fund Records key alone is not trade evidence. Resolve it
  // against the complete same-read trade/cash sets before assigning a role.
  const fundRecordsTradeEvidence=reference?resolveFundRecordsTradeCashEvidence({
    account,portfolioId:expected.portfolioId,targetDate,trades,
    cashRows:Object.values(cashTransactions).flatMap(p=>rows(p,'cash_account_transactions')),
    cashCurrencies:Object.fromEntries(listedCash.map(c=>[id(c.id),c.currency]))
  }):new Map();
  for(const row of Object.values(cashTransactions).flatMap(p=>rows(p,'cash_account_transactions'))){
    if(!fundRecordsTradeEvidence.has(row.id))continue;
    cashCents(row,'amount');
    const pointer=/\bTrade([1-9]\d{0,14});/.exec(row.description)?.[1];
    const trade=trades.find(t=>String(t.id)===pointer);
    for(const key of ['value','brokerage'])cashCents(trade,key);
    // Number-based matching may not erase precision from the original JSON.
    const canonical=parseSourceJson(JSON.stringify({trades:[{id:trade.id,quantity:trade.quantity,price:trade.price}]})).trades[0];
    for(const key of ['quantity','price'])if(exactNumberText(trade,key)!==exactNumberText(canonical,key))fail('CASH_PRECISION');
  }
  const flows = [];
  const seenTransactions = new Set();
  let movementTotal = 0;
  for (const [cashIdText, payload] of Object.entries(cashTransactions)) {
    const cashId = id(cashIdText), cashAccount = listedCashById.get(cashId);
    if (!cashAccount || !reference&&cashAccount.currency !== "USD") {
      if (rows(payload, "cash_account_transactions").length) fail("NON_USD_MOVEMENT");
      continue;
    }
    const transactionRows = rows(payload, "cash_account_transactions");
    if (transactionRows.some(row => !Number.isFinite(Date.parse(row.date_time)) || !reference&&!finite(row.balance))) fail('CASH_TRANSACTION_IDENTITY');
    for (const row of transactionRows) {
      if (seenTransactions.has(id(row.id))) fail('SOURCE_DUPLICATE');
      seenTransactions.add(id(row.id));
      const movementDate = date(String(row.date_time || "").slice(0, 10));
      if (movementDate !== targetDate || id(row.cash_account_id) !== cashId) fail("CASH_TRANSACTION_IDENTITY");
      const movement = amount(row.amount);
      if(reference&&movement===0&&(row.amount!==0||exactNumberText(row,'amount','AMOUNT')!=='0'))fail('AMOUNT');
      movementTotal += movement;
      const description = typeof row.description === "string" ? row.description.slice(0, 300) : "";
      const foreignIdentifier = typeof row.foreign_identifier === "string" ? row.foreign_identifier : "";
      const legacyControlledWebullPrincipal = account === "webull"
        && /^(?:DEPOSIT|WITHDRAWAL)$/i.test(String(row.cash_account_transaction_type?.name || ""))
        && /^webullhk-10205226-email-[a-f0-9]{32}-cash$/.test(foreignIdentifier)
        && /^Webull [A-Z0-9./^-]+ (?:BUY|SELL) securities principal; NOT external funding; webullhk-10205226-email-[a-f0-9]{32}-cash$/.test(description);
      const flow={
        date: targetDate, acct: account, amount: movement,
        ...(reference?{currency:cashAccount.currency,payoutPointerPresent:row.payout_id!=null}:{}),
        desc: description,
        type: typeof row.cash_account_transaction_type?.name === "string" ? row.cash_account_transaction_type.name : "",
        tradeId: row.trade_id == null ? null : id(row.trade_id),
        holdingId: row.holding_id == null ? null : id(row.holding_id),
        foreignIdentifier,
        ...(legacyControlledWebullPrincipal || isSharesightDeclaredTradeCash({account,portfolioId:expected.portfolioId,row,targetDate})
          || isTradePointerCash({account,portfolioId:expected.portfolioId,row,targetDate,trades,cashRows:Object.values(cashTransactions).flatMap(p=>rows(p,'cash_account_transactions'))}) ? { evidence: "internal_trade" } : {}),
        ...(fundRecordsTradeEvidence.get(row.id) || {}),
        ...(incomeEvidence.get(row.id) || {}),
      };
      if(reference&&cashAccount.currency!=='USD'&&classifyFlow(flow,{reference:true}).kind!=='internal')fail('NON_USD_EXTERNAL_FLOW');
      flows.push(flow);
    }
  }
  const total = amount(report.value);
  const cash = round2(cashRows.reduce((sum, row) => sum + row.valueUsd, 0));
  const other = round2(holdings.filter(row => row.ticker === "SGOV").reduce((sum, row) => sum + row.valueUsd, 0));
  const equity = holdings.filter(row => row.ticker !== "SGOV");
  const stock = round2(equity.reduce((sum, row) => sum + row.valueUsd, 0));
  if (Math.abs(total - cash - other - stock) > 1) fail("TOTAL_RECONCILIATION");
  let previousCash = null;
  const cashEvidence = reference?listedCash.map(row=>({cashAccountId:id(row.id),currency:row.currency,date:row.date,
    authority:'sharesight.same-day-report.v1',nativeBalance:row.balance,
    reportValueUsd:cashRows.find(x=>x.id===row.id).valueUsd})):listedCash.map(row => ({ cashAccountId: id(row.id), currency: row.currency,
    date: row.date, balanceCents: String(cashCents(row, 'balance')),
    valueUsdCents: String(cashCents(row, 'balance_in_portfolio_currency')) })).sort((a,b) => a.cashAccountId-b.cashAccountId);
  if(!reference)  {
    assertComplete(previousPerformance); assertComplete(previousPerformance?.report);
    const prior = previousPerformance?.report;
    if (!object(prior) || id(prior.portfolio_id) !== expected.portfolioId
        || prior.end_date !== previousCalendarDate(targetDate) || prior.currency?.code !== 'USD') fail('CASH_PREVIOUS_EVIDENCE');
    const priorRows = rows(prior.cash_accounts, 'cash_accounts');
    if (priorRows.length !== cashRows.length) fail('CASH_PREVIOUS_EVIDENCE');
    const requiresDatedPrior = cashRows.some(row => row.currency !== 'USD');
    if (requiresDatedPrior && !previousCashPayload) fail('CASH_PREVIOUS_EVIDENCE');
    const priorListed = requiresDatedPrior
      ? datedCashList(previousCashPayload, expected, previousCalendarDate(targetDate)) : [];
    if (requiresDatedPrior && (priorListed.length !== listedCash.length
        || priorListed.some(row => !listedCashById.has(id(row.id))))) fail('CASH_PREVIOUS_EVIDENCE');
    previousCash = 0;
    for (const row of priorRows) {
      const current = cashRows.find(c => c.id === id(row.id));
      if (!current || current.currency !== row.currency?.code || id(row.portfolio?.id) !== expected.portfolioId
          || row.portfolio?.name !== expected.name) fail('CASH_PREVIOUS_EVIDENCE');
      if (current.currency === 'USD') {
        const proof = cashLedgerProof(cashLedgerHistory[String(current.id)], cashTransactions[String(current.id)],
          current.id, expected.portfolioId, targetDate);
        const opening = Number(BigInt(proof.openingCents)) / 100;
        previousCash += opening;
        const moved = rows(cashTransactions[String(current.id)], 'cash_account_transactions').reduce((sum, t) => sum + amount(t.amount), 0);
        if (Math.abs(opening + moved - current.valueUsd) > 0.01) fail('CASH_RECONCILIATION');
        assertCashChain(rows(cashTransactions[String(current.id)], 'cash_account_transactions'), opening, current.valueUsd);
        const evidence = cashEvidence.find(item => item.cashAccountId === current.id);
        evidence.ledger = proof;
        evidence.priorReport = { date: prior.end_date, valueUsdCents: String(cashCents(row, 'value')) };
      }
      if (requiresDatedPrior) {
        const before = priorListed.find(item => id(item.id) === current.id), now = listedCashById.get(current.id);
        if (!before || before.currency !== current.currency
            || Math.abs(amount(row.value) - before.balance_in_portfolio_currency) > 0.01) fail('CASH_PREVIOUS_EVIDENCE');
        if (current.currency !== 'USD' && cashCents(before, 'balance') !== cashCents(now, 'balance')) fail('NON_USD_BALANCE_CHANGED');
        const evidence = cashEvidence.find(item => item.cashAccountId === current.id);
        evidence.previous = { date: before.date, balanceCents: String(cashCents(before, 'balance')),
          valueUsdCents: String(cashCents(before, 'balance_in_portfolio_currency')) };
      }
    }
    previousCash = round2(previousCash);
    const usdCash = round2(cashRows.filter(row => row.currency === 'USD').reduce((sum, row) => sum + row.valueUsd, 0));
    if (Math.abs(previousCash + movementTotal - usdCash) > 0.01) fail('CASH_RECONCILIATION');
  }
  return {
    account, portfolioId: expected.portfolioId, sourceDate: targetDate, total, cash, other, stock,
    holdings: equity,
    flows: flows.sort((a, b) => stable(a).localeCompare(stable(b))),
    ...(reference?{referenceCash:cash,referenceCurrencies:[...new Set(cashRows.map(r=>r.currency))].sort(),referenceWarnings:[...new Set(referenceWarnings)]}:{}),
    cashCheck: !reference&&flows.length ? { current: round2(cashRows.filter(row => row.currency === 'USD').reduce((sum, row) => sum + row.valueUsd, 0)), previous: previousCash } : null,
    catalogEvidence, cashEvidence, cashSettings,
  };
}

export function monthlyGiftEvidence(trade) {
  const marker = /^Webull HK monthly promotional gifted ([A-Z0-9][A-Z0-9./^-]{0,31}) shares, not a cash purchase: (\d+(?:\.\d+)?) share acquired for USD 0, brokerage USD 0, no cash movement\. Award date (\d{4}-\d{2}-\d{2}) per account holder confirmation of first-day-of-month gifts\./.exec(String(trade.comments || ''));
  return !!marker && trade.description_code === 'BUY' && trade.state === 'confirmed'
    && trade.price === 0 && trade.value === 0 && trade.brokerage === 0
    && marker[1] === trade.instrument?.code && marker[3] === String(trade.transaction_date).slice(0,10)
    && marker[3].endsWith('-01') && Number(marker[2]) === trade.quantity;
}

export function managementSourceInput(raw, targetDate) {
  if (!raw.webull?.managementTrades) return undefined;
  if (raw.webull.managementTrades.links?.next
      || raw.webull.managementTrades.pagination?.next_page
      || raw.webull.managementTrades.meta?.pagination?.next_page) fail('MANAGEMENT_HISTORY_INCOMPLETE');
  const pid = CLOUD_ACCOUNTS.webull.portfolioId;
  const holdings = rows(raw.webull.performance.report.holdings || [], 'holdings').map(h => ({
    account:'webull', portfolioId:pid, holdingId:id(h.id), ticker:exactTicker(h.instrument?.code),
    sourceDate:targetDate, quantity:h.quantity, valueUsd:amount(h.value),
  }));
  const trades = rows(raw.webull.managementTrades, 'trades').map(t => ({
    id:id(t.id), portfolioId:id(t.portfolio_id), holdingId:id(t.holding_id),
    date:String(t.transaction_date || '').slice(0,10), type:t.description_code,
    quantity:t.quantity, confirmed:t.state === 'confirmed',
    zeroPrice:t.price === 0,
    monthlyGiftEvidence:monthlyGiftEvidence(t),
    giftEvidence:typeof t.comments === 'string' && /(?:promotional gifted|gifted|gift)\b/i.test(t.comments),
  }));
  return {schemaVersion:1,date:targetDate,holdings,trades,historyComplete:true,proposals:[]};
}

export function normalizeRead(raw, targetDate, benchmark,{sourceMode='legacy-reconstruction'}={}) {
  date(targetDate);
  if(!['legacy-reconstruction','sharesight-reference'].includes(sourceMode))fail('SOURCE_MODE');
  const reference=sourceMode==='sharesight-reference';
  const portfolios = [];
  for (const account of Object.keys(CLOUD_ACCOUNTS)) {
    const source = raw[account];
    if (!object(source)) fail("SOURCE_MISSING");
    portfolios.push(normalizePortfolio(account, source.performance, source.holdings, source.cashAccounts,
      source.cashTransactions, source.trades, targetDate, source.incomePayouts, source.incomeDateEvidence,
      source.previousPerformance, source.holdingHistory || (account === 'webull' ? source.managementTrades : undefined),
      source.terminalPerformance, source.previousCashAccounts, source.cashLedgerHistory, source.cashSettings,reference));
  }
  const accounts = Object.fromEntries(portfolios.map(p => [p.account, p.total]));
  const splits = {
    cash: round2(portfolios.reduce((sum, p) => sum + p.cash, 0)),
    stock: round2(portfolios.reduce((sum, p) => sum + p.stock, 0)),
    other: round2(portfolios.reduce((sum, p) => sum + p.other, 0)),
  };
  const sourceDates = Object.fromEntries(portfolios.map(p => [p.account, p.sourceDate]));
  const styleInput = { schemaVersion: 2, mode: 'sharesight-asset-type-v1', date: targetDate, portfolios: portfolios.map(p => ({
    account: p.account, portfolioId: p.portfolioId, sourceDate: p.sourceDate,
    stockTotalUsd: p.stock, holdings: p.holdings,
  })), proposals: [] };
  const flows = portfolios.flatMap(p => [...p.flows,...(raw[p.account].managedTransferProof?consumeManagedTransferProof(raw[p.account].managedTransferProof,p.account,targetDate):[])]);
  const acctCash = {}, prevAcctCash = {};
  for (const p of portfolios) if (p.cashCheck) {
    acctCash[p.account] = p.cashCheck.current;
    prevAcctCash[p.account] = p.cashCheck.previous;
  }
  const sourceReference=reference?normalizeSharesightReference({schema:SHARESIGHT_REFERENCE_SCHEMA,date:targetDate,currency:'USD',
    cashByAccount:Object.fromEntries(portfolios.map(p=>[p.account,p.referenceCash])),
    currenciesByAccount:Object.fromEntries(portfolios.map(p=>[p.account,p.referenceCurrencies])),cashHistoryReconstructed:false,
    warnings:[...new Set(portfolios.flatMap(p=>p.referenceWarnings))]}, {date:targetDate,accounts,sourceDates,splits}):null;
  if(reference)Object.assign(acctCash,sourceReference.cashByAccount);
  const managementInput = managementSourceInput(raw, targetDate);
  const normalized = { targetDate, accounts, splits, sourceDates, styleInput, flows, acctCash, prevAcctCash,
    ...(managementInput ? {managementInput} : {}),
    ...(sourceReference?{sourceReference}:{}),
    benchmark: { ...benchmark, sourceDate: targetDate, state: "session" } };
  return { ...normalized, sourceFingerprint: sha256({ ...normalized, sourcePolicy:'sharesight-records-v1',
    catalogEvidence: portfolios.map(p => ({ account: p.account, ...p.catalogEvidence })),
    cashEvidence: portfolios.map(p => ({ account: p.account, balances: p.cashEvidence, settings: p.cashSettings })) }) };
}

// Fixed route categories for a failed Sharesight read: derived from the
// already allowlisted path shape, never from an id, query or URL text.
export const SOURCE_TRANSPORT_ROUTES = Object.freeze(['TOKEN', 'PORTFOLIOS', 'PERFORMANCE', 'HOLDINGS', 'TRADES',
  'CASH_ACCOUNTS', 'CASH_TRANSACTIONS', 'PAYOUT', 'PEER_PERFORMANCE', 'PEER_HOLDINGS', 'PEER_TRADES',
  'PEER_CASH_ACCOUNTS', 'OTHER']);
const sourceTransportByError = new WeakMap();
export const feeSourceTransportDiagnostic = error => error instanceof Error ? sourceTransportByError.get(error) || null : null;
function sourceTransportRoute(url, peer) {
  if (url === TOKEN_URL) return 'TOKEN';
  if (url === PORTFOLIOS_URL) return 'PORTFOLIOS';
  let pathname = '';
  try { pathname = new URL(url).pathname; } catch { return 'OTHER'; }
  if (pathname.endsWith('/cash_account_transactions.json')) return 'CASH_TRANSACTIONS';
  if (/^\/api\/v2\/payouts\/[1-9]\d{0,14}\.json$/.test(pathname)) return 'PAYOUT';
  const kind = pathname.endsWith('/performance') ? 'PERFORMANCE' : pathname.endsWith('/holdings') ? 'HOLDINGS'
    : pathname.endsWith('/trades.json') ? 'TRADES' : pathname.endsWith('/cash_accounts.json') ? 'CASH_ACCOUNTS' : null;
  return kind ? (peer ? 'PEER_' + kind : kind) : 'OTHER';
}
// Same message and failure as fail(code); only adds the value-free category.
function failTransport(code, url, peer, error) {
  const transport = boundedJsonTransportDiagnostic(error);
  const diagnostic = Object.freeze({ route: sourceTransportRoute(url, peer),
    phase: transport ? transport.phase : error instanceof BoundedJsonError ? 'UNKNOWN' : 'LOCAL',
    category: transport ? transport.category : error instanceof BoundedJsonError ? 'OTHER' : 'NON_TRANSPORT' });
  const failure = new Error(`FEE_CLOUD_${code}`);
  sourceTransportByError.set(failure, diagnostic);
  throw failure;
}

class FixedHttp {
  constructor(fetchImpl, { timeoutMs = 20_000,onSourceResponse=null } = {}) {
    if (typeof fetchImpl !== "function" || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30_000) {
      fail("CONFIG");
    }
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.peerPortfolioId=null;
    if(onSourceResponse!==null&&typeof onSourceResponse!=='function')fail('CONFIG');this.onSourceResponse=onSourceResponse;
  }
  registerIbPeer(row){if(row?.name!=='IB-HK'||row.currency_code!=='USD')fail('PORTFOLIO_IDENTITY');const peer=id(row.id);if(this.peerPortfolioId!==null&&this.peerPortfolioId!==peer)fail('PORTFOLIO_IDENTITY');this.peerPortfolioId=peer;}
  async json(url, init) {
    const peer=this.peerPortfolioId,p=new URL(url),peerRoute=peer&&p.origin===API&&(p.pathname===`/api/v3/portfolios/${peer}/performance`||p.pathname===`/api/v3/portfolios/${peer}/holdings`||p.pathname===`/api/v3/portfolios/${peer}/trades.json`||p.pathname===`/api/v2/portfolios/${peer}/cash_accounts.json`);
    const allowed = peerRoute || url === TOKEN_URL || url === PORTFOLIOS_URL
      || /^https:\/\/api\.sharesight\.com\/api\/v2\/payouts\/[1-9]\d{0,14}\.json$/.test(url)
      || /^https:\/\/api\.sharesight\.com\/api\/v3\/portfolios\/(?:936249|1350094)\/(?:performance|holdings|trades\.json)(?:\?.*)?$/.test(url)
      || /^https:\/\/api\.sharesight\.com\/api\/v2\/portfolios\/(?:936249|1350094)\/cash_accounts\.json\?date=\d{4}-\d{2}-\d{2}$/.test(url)
      || /^https:\/\/api\.sharesight\.com\/api\/v2\/cash_accounts\/[1-9]\d{0,14}\/cash_account_transactions\.json\?.*$/.test(url);
    if (!allowed) fail("ROUTE_BLOCKED");
    try {
      const path = new URL(url).pathname;
      const isPrecisionSource = path.endsWith('/trades.json') || path.endsWith('/performance') || path.endsWith('/cash_accounts.json')
        || path.endsWith('/cash_account_transactions.json') || /^\/api\/v2\/payouts\/[1-9]\d{0,14}\.json$/.test(path);
      const capture=sourceCaptureContext.getStore();
      const captureThis=capture?.http===this&&url!==TOKEN_URL;
      const includeBytes=isPrecisionSource||captureThis||!capture?.currentCheck&&this.onSourceResponse&&url!==TOKEN_URL;
      const response = await boundedJson(this.fetchImpl, url, init, {
        timeoutMs: this.timeoutMs, maxBytes: MAX_BODY, requireJsonType: true, includeBytes: !!includeBytes,
      });
      const capturedBody=captureThis?captureRecord(capture,url,init,response):null;
      if(!capture?.currentCheck&&this.onSourceResponse&&url!==TOKEN_URL){const bearer=init?.headers?.Authorization?.replace(/^Bearer /,'');if(bearer&&response.bytes.includes(Buffer.from(bearer)))fail('RESPONSE_CREDENTIAL');await this.onSourceResponse(response.bytes);}
      return isPrecisionSource ? parseSourceJson(capturedBody??new TextDecoder('utf-8', { fatal: true }).decode(response.bytes)) : includeBytes?response.json:response;
    } catch (error) {
      const code = error instanceof BoundedJsonError ? error.code : 'NETWORK';
      if (['NETWORK', 'TIMEOUT', 'ABORTED'].includes(code)) failTransport(url === TOKEN_URL ? 'AUTH_UNAVAILABLE' : 'SOURCE_UNAVAILABLE', url, !!peerRoute, error);
      if (code === 'HTTP') fail(url === TOKEN_URL ? 'AUTH_REJECTED' : 'HTTP_REJECTED');
      fail(`RESPONSE_${code}`);
    }
  }
}

const FIXED_HTTP_JSON=FixedHttp.prototype.json;

export class SharesightCloudReader {
  #capturing=false;#capturedReads=new WeakMap();#ownedHttp;#ordinaryReads=0;
  constructor({ clientId, clientSecret, fetchImpl = globalThis.fetch, timeoutMs, incomeDateEvidence = {},reconcileInKind=false,onSourceResponse=null,managedTransferIdentities=null,managementExemptionRegistry,sourceMode='legacy-reconstruction' } = {}) {
    if(!['legacy-reconstruction','sharesight-reference'].includes(sourceMode))fail('SOURCE_MODE');this.sourceMode=sourceMode;
    if(typeof reconcileInKind!=='boolean')fail('CONFIG');this.reconcileInKind=reconcileInKind;
    this.managedTransferIdentities=managedTransferIdentities==null?null:structuredClone(validateManagedTransferIdentities(managedTransferIdentities));
    this.managementExemptionRegistry=validateManagementRegistry(managementExemptionRegistry);
    if(this.managedTransferIdentities&&!reconcileInKind)fail('CONFIG');
    this.incomeDateEvidence=incomeDateEvidence;
    if (![clientId, clientSecret].every(value => typeof value === "string" && value.length >= 1 && value.length <= 8192
        && !/[\r\n\0]/.test(value))) fail("CREDENTIALS");
    this.clientId = clientId; this.clientSecret = clientSecret;
    this.http = new FixedHttp(fetchImpl, { timeoutMs,onSourceResponse });
    this.#ownedHttp=this.http;
  }
  #captureGuard(){if(this.#capturing&&sourceCaptureContext.getStore()?.reader!==this)fail('CONFIG');}
  #captureArguments(targetDate,benchmark){
    const names=['sourceMode','incomeDateEvidence','reconcileInKind','managedTransferIdentities','managementExemptionRegistry'];
    const config={};for(const name of names){const d=Object.getOwnPropertyDescriptor(this,name);if(!d||!Object.hasOwn(d,'value'))fail('CONFIG');config[name]=d.value??null;}
    return captureArgument({targetDate,benchmark,config});
  }
  #captureTransport(){
    const data=(o,k)=>{const d=Object.getOwnPropertyDescriptor(o,k);if(!d||!Object.hasOwn(d,'value'))fail('CONFIG');return d.value;};
    const http=data(this,'http');if(http!==this.#ownedHttp)fail('CONFIG');
    for(const [o,k,expected] of [[http,'json',FIXED_HTTP_JSON],[this,'readOnce',SharesightCloudReader.prototype.readOnce],[this,'get',SharesightCloudReader.prototype.get],[this,'token',SharesightCloudReader.prototype.token]]){
      const d=Object.getOwnPropertyDescriptor(o,k);if(d&&(!Object.hasOwn(d,'value')||d.value!==expected))fail('CONFIG');
    }
    return [http,data(http,'fetchImpl'),data(http,'timeoutMs'),data(http,'onSourceResponse'),data(this,'clientId'),data(this,'clientSecret')];
  }
  #capturePeer(){const d=Object.getOwnPropertyDescriptor(this.#ownedHttp,'peerPortfolioId');if(!d||!Object.hasOwn(d,'value'))fail('CONFIG');return d.value;}
  verifyCapturedRead(result){const state=this.#capturedReads.get(result);return !!state&&!state.revoked;}
  // Private policy capability for the same-process coordinator. The digest
  // covers only the five actual business settings in #captureArguments; it
  // excludes credentials, transport, target and benchmark (bound separately).
  // This is not a synchronization, source-freshness or publication receipt.
  getPolicyBinding(captured){
    if(arguments.length>1||!this||typeof this!=='object'||types.isProxy(this)||!(#capturedReads in this))fail('CONFIG');
    if(this.#capturing||this.#ordinaryReads)fail('CONFIG');
    const config=this.#captureArguments(null,null).config;
    if(!['legacy-reconstruction','sharesight-reference'].includes(config.sourceMode)||typeof config.reconcileInKind!=='boolean')fail('CONFIG');
    const configurationSha256=sha256(config);
    if(captured!==undefined){
      const state=this.#capturedReads.get(captured);
      if(!state||state.revoked||configurationSha256!==sha256(state.arguments.config))fail('CONFIG');
    }
    return freezeCapture({schema:'fee-console.sync-policy-profile.v1',sourceMode:config.sourceMode,
      configuration:{feeReaderConfigurationSha256:configurationSha256}});
  }
  // A fresh byte comparison, not a second business calculation or a new grant.
  // The only routes are private records from this instance's original capture.
  // OAuth remains internal; response observers are suppressed during this check.
  async checkCapturedReadCurrent(result){
    const state=this.#capturedReads.get(result);
    if(!state||state.revoked||this.#capturing||this.#ordinaryReads)fail('CONFIG');
    this.#capturing=true;
    const secrets=[];
    try{
      const transport=()=>{const now=this.#captureTransport();if(now.some((v,i)=>v!==state.transport[i])||this.#capturePeer()!==state.peerPortfolioId||sha256(this.#captureArguments(state.arguments.targetDate,state.arguments.benchmark))!==state.argumentsHash)fail('CONFIG');};
      transport();secrets.push(state.transport[4],state.transport[5]);
      const context={reader:this,http:this.#ownedHttp,records:[],bytes:0,secrets,currentCheck:true};
      await sourceCaptureContext.run(context,async()=>{
        const auth=await FIXED_HTTP_JSON.call(this.#ownedHttp,TOKEN_URL,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'client_credentials',client_id:state.transport[4],client_secret:state.transport[5]}).toString()});
        if(!object(auth)||typeof auth.access_token!=='string'||!TOKEN_RE.test(auth.access_token)||String(auth.token_type||'').toLowerCase()!=='bearer')fail('AUTH_RESPONSE');
        const token=auth.access_token;
        for(const record of state.records){
          transport();
          const u=new URL(record.path,API);for(const [k,v]of Object.entries(record.query))u.searchParams.append(k,v);
          await FIXED_HTTP_JSON.call(this.#ownedHttp,u.href,{method:'GET',headers:{Accept:'application/json',Authorization:'Bearer '+token,'User-Agent':'fee-console-cloud-reader/1.0'}});
          // Identical bytes, or a strict lexical equivalent of the original record.
          const current=context.records.at(-1);
          if(stable(current)!==stable(record)&&!lexicalRecordEquivalent(current,record))fail('SOURCE_UNSTABLE');
        }
      });
      transport();
      if(context.records.length!==state.records.length||sha256(context.records)!==state.sourceSha256&&lexicalRecordsSha256(context.records)!==state.sourceLexicalSha256)fail('SOURCE_UNSTABLE');
      return true;
    }catch{state.revoked=true;fail('SOURCE_UNSTABLE');}
    finally{secrets.length=0;this.#capturing=false;}
  }
  consumeCapturedRead(result,targetDate,benchmark){
    const state=this.#capturedReads.get(result);
    if(!state||state.revoked||state.consumed||this.#capturing||state.argumentsHash!==sha256(this.#captureArguments(targetDate,benchmark)))fail('CONFIG');
    state.consumed=true;return result.input;
  }
  async token() {
    this.#captureGuard();
    const body = new URLSearchParams({ grant_type: "client_credentials", client_id: this.clientId,
      client_secret: this.clientSecret }).toString();
    const payload = await this.http.json(TOKEN_URL, { method: "POST", headers: {
      Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded",
    }, body });
    if (!object(payload) || typeof payload.access_token !== "string" || !TOKEN_RE.test(payload.access_token)
        || String(payload.token_type || "").toLowerCase() !== "bearer") fail("AUTH_RESPONSE");
    return payload.access_token;
  }
  async get(url, token) {
    this.#captureGuard();
    return this.http.json(url, { method: "GET", headers: { Accept: "application/json",
      Authorization: `Bearer ${token}`, "User-Agent": "fee-console-cloud-reader/1.0" } });
  }
  async readOnce(targetDate) {
    this.#captureGuard();
    const ordinary=sourceCaptureContext.getStore()?.reader!==this;if(ordinary)this.#ordinaryReads++;
    try{
    date(targetDate);
    const token = await this.token();
    const portfolioPayload = await this.get(PORTFOLIOS_URL, token);
    const listed = rows(portfolioPayload, "portfolios");
    const raw = {};
    for (const [account, expected] of Object.entries(CLOUD_ACCOUNTS)) {
      const matches = listed.filter(row => id(row.id) === expected.portfolioId && row.name === expected.name);
      if (matches.length !== 1 || matches[0].currency_code !== "USD") fail("PORTFOLIO_IDENTITY");
      const base3 = `${API}/api/v3/portfolios/${expected.portfolioId}`;
      const performanceUrl = `${base3}/performance?consolidated=false&end_date=${targetDate}&grouping=investment_type&include_limited=false&include_sales=false&report_combined=false&start_date=${targetDate}`;
      const tradesUrl = `${base3}/trades.json?consolidated=false&end_date=${targetDate}&start_date=${targetDate}`;
      const [performancePayload, holdingsPayload, cashAccountsPayload, tradesPayload] = await Promise.all([
        this.get(performanceUrl, token), this.get(`${base3}/holdings?consolidated=false`, token),
        this.get(`${API}/api/v2/portfolios/${expected.portfolioId}/cash_accounts.json?date=${targetDate}`, token),
        this.get(tradesUrl, token),
      ]);
      const cashAccounts = rows(cashAccountsPayload, "cash_accounts");
      const cashTransactions = {}, cashLedgerHistory = {};
      for (const cash of cashAccounts) {
        const cashId = id(cash.id);
        cashTransactions[cashId] = await this.get(`${API}/api/v2/cash_accounts/${cashId}/cash_account_transactions.json?from=${targetDate}&to=${targetDate}`, token);
        if (this.sourceMode!=='sharesight-reference'&&cash.currency === 'USD') cashLedgerHistory[cashId] = await this.get(
          `${API}/api/v2/cash_accounts/${cashId}/cash_account_transactions.json?to=${targetDate}`, token);
      }
      const priorDate = previousCalendarDate(targetDate);
      const scopedIdentities=this.managedTransferIdentities?.date===targetDate&&this.managedTransferIdentities.account===account?this.managedTransferIdentities:null;
      const transferNeeded=this.reconcileInKind&&managedTransferCandidates({trades:tradesPayload},scopedIdentities).length>0;
      const previousPerformance = this.sourceMode!=='sharesight-reference'||transferNeeded?await this.get(
        `${base3}/performance?consolidated=false&end_date=${priorDate}&grouping=investment_type&include_limited=false&include_sales=false&report_combined=false&start_date=${priorDate}`, token):undefined;
      const previousCashAccounts = this.sourceMode!=='sharesight-reference'&&cashAccounts.some(cash => cash.currency !== 'USD')
        ? await this.get(`${API}/api/v2/portfolios/${expected.portfolioId}/cash_accounts.json?date=${priorDate}`, token) : undefined;
      const incomePayouts = {};
      if (account === 'webull') {
        const cashRecords=Object.values(cashTransactions).flatMap(p=>rows(p,'cash_account_transactions'));
        const keys=cashRecords.map(row=>{
          const legacy=this.sourceMode==='sharesight-reference'&&row.cash_account_transaction_type?.name==='DEPOSIT'?legacyDividendCashKey(row.description):null;
          const fundRecords=this.sourceMode==='sharesight-reference'?fundRecordsDividendCashKey(row.description):null;
          const pointer=this.sourceMode==='sharesight-reference'?payoutPointerCashKey(row):null;
          return dividendCashKey(row.description)||(legacy?.role==='gross'?legacy:null)||fundRecords||pointer;
        }).filter(Boolean);
        let audits;
        try { audits=notificationIncomeAudits(this.incomeDateEvidence,targetDate); } catch { fail('INCOME_EVIDENCE'); }
        for (const payoutId of new Set([...keys.map(k=>k.payoutId),...audits.map(a=>a.proof.scope.payoutId)]))
          incomePayouts[payoutId]=await this.get(`${API}/api/v2/payouts/${payoutId}.json`,token);
      }
      // Entire Webull history, not just today's trades, is required to bound
      // owner-authorized gift lots and retain a chargeable paid-lot balance.
      const datedHoldingIds = new Set(rows(performancePayload?.report?.holdings || [], 'holdings').map(row => id(row.id)));
      const needsHistory = this.sourceMode!=='sharesight-reference'&&rows(holdingsPayload, 'holdings').some(row => !datedHoldingIds.has(id(row.id)));
      const needsGiftHistory=account==='webull'&&(this.sourceMode!=='sharesight-reference'||this.managementExemptionRegistry?.entries.some(e=>e.account==='webull'&&e.effectiveFrom<=targetDate));
      const holdingHistory = needsGiftHistory || needsHistory
        ? await this.get(`${base3}/trades.json?consolidated=false&end_date=${targetDate}`, token) : undefined;
      const managementTrades = needsGiftHistory ? holdingHistory : undefined;
      const fromDate = needsHistory ? catalogStartDate(rows(holdingsPayload, 'holdings'), targetDate) : undefined;
      const terminalPerformance = needsHistory ? await this.get(
        `${base3}/performance?consolidated=false&end_date=${targetDate}&grouping=investment_type&include_limited=false&include_sales=true&report_combined=false&start_date=${fromDate}`, token) : undefined;
      const cashSettings = Object.fromEntries(['tz_name', 'apply_cash_account_adjustments', 'account_for_delayed_cash_transactions',
        'buy_trade_settlement_delay', 'sell_trade_settlement_delay'].map(key => [key, matches[0][key] ?? null]));
      raw[account] = { cashLedgerHistory, cashSettings, incomePayouts, incomeDateEvidence:account==='webull'?this.incomeDateEvidence:{}, ...(managementTrades ? {managementTrades} : {}), ...(previousPerformance ? {previousPerformance} : {}), performance: performancePayload, holdings: holdingsPayload,
        cashAccounts: cashAccountsPayload, cashTransactions, trades: tradesPayload,
        ...(previousCashAccounts ? { previousCashAccounts } : {}),
        ...(holdingHistory ? { holdingHistory } : {}), ...(terminalPerformance ? { terminalPerformance } : {}) };
    }
    if(this.reconcileInKind){
      const identitiesFor=account=>this.managedTransferIdentities?.date===targetDate&&this.managedTransferIdentities.account===account?this.managedTransferIdentities:null;
      const needed=Object.entries(raw).filter(([account,p])=>managedTransferCandidates(p,identitiesFor(account)).length);let peer=null,peerPortfolio=null;
      if(needed.some(([account])=>!identitiesFor(account)))throw Error('FEE_NONCASH_IDENTIFIED_SCOPE');
      if(needed.length){
        const matches=listed.filter(p=>p.name==='IB-HK'&&p.currency_code==='USD');if(matches.length!==1)fail('NONCASH_PEER_REQUIRED');this.http.registerIbPeer(matches[0]);peerPortfolio={name:'IB-HK',id:matches[0].id};
        const base=`${API}/api/v3/portfolios/${peerPortfolio.id}`,query=d=>`consolidated=false&end_date=${d}&grouping=investment_type&include_limited=false&include_sales=false&report_combined=false&start_date=${d}`;
        const performance=await this.get(base+'/performance?'+query(targetDate),token),previousPerformance=await this.get(base+'/performance?'+query(previousCalendarDate(targetDate)),token),trades=await this.get(base+`/trades.json?consolidated=false&end_date=${targetDate}&start_date=${targetDate}`,token),cashAccounts=await this.get(`${API}/api/v2/portfolios/${peerPortfolio.id}/cash_accounts.json?date=${targetDate}`,token),cashTransactions={};
        for(const c of rows(cashAccounts,'cash_accounts')){if(c.portfolio_id!==peerPortfolio.id)fail('CASH_IDENTITY');const cashId=id(c.id);cashTransactions[cashId]=await this.get(`${API}/api/v2/cash_accounts/${cashId}/cash_account_transactions.json?from=${targetDate}&to=${targetDate}`,token);}
        peer={performance,previousPerformance,trades,cashTransactions};
      }
      for(const [account,p]of Object.entries(raw))p.managedTransferProof=buildManagedTransferProof({account,portfolio:{name:CLOUD_ACCOUNTS[account].name,id:CLOUD_ACCOUNTS[account].portfolioId},raw:p,peerPortfolio,peer,targetDate,identifiedTransfers:identitiesFor(account),managementExemptionRegistry:this.managementExemptionRegistry,referenceSource:this.sourceMode==='sharesight-reference'});
    }
    return raw;
    }finally{if(ordinary)this.#ordinaryReads--;}
  }
  async readStable(targetDate, benchmark) {
    this.#captureGuard();
    this.#ordinaryReads++;
    try{
    const first = normalizeRead(await this.readOnce(targetDate), targetDate, benchmark,{sourceMode:this.sourceMode});
    const second = normalizeRead(await this.readOnce(targetDate), targetDate, benchmark,{sourceMode:this.sourceMode});
    if (stable(first) !== stable(second)) fail("SOURCE_UNSTABLE");
    return first;
    }finally{this.#ordinaryReads--;}
  }
  // Explicit opt-in only. The old readStable return value and ordinary path
  // are unchanged. A JSON copy of this result cannot authorize later reuse.
  async readStableWithEvidence(targetDate,benchmark){
    this.#captureGuard();if(this.#capturing||this.#ordinaryReads)fail('CONFIG');
    if(this.http!==this.#ownedHttp||this.http.json!==FixedHttp.prototype.json||this.readOnce!==SharesightCloudReader.prototype.readOnce||this.get!==SharesightCloudReader.prototype.get||this.token!==SharesightCloudReader.prototype.token)fail('CONFIG');
    const argumentsCopy=this.#captureArguments(targetDate,benchmark),argumentsHash=sha256(argumentsCopy),transport=this.#captureTransport();
    const captures=[],secrets=[this.clientId,this.clientSecret];this.#capturing=true;
    try{
      const inputs=[];
      for(const attempt of [1,2]){
        const context={reader:this,http:this.http,records:[],bytes:0,secrets};
        const input=await sourceCaptureContext.run(context,async()=>normalizeRead(await SharesightCloudReader.prototype.readOnce.call(this,targetDate),targetDate,argumentsCopy.benchmark,{sourceMode:argumentsCopy.config.sourceMode}));
        if(!context.records.length)fail('SOURCE_INCOMPLETE');
        const order=r=>r.path+'\0'+stable(r.query)+'\0'+r.body;
        const records=context.records.sort((a,b)=>order(a)<order(b)?-1:order(a)>order(b)?1:0),digest=sha256(records);
        captures.push({attempt,records,sha256:digest});inputs.push(input);
      }
      // Same shared rule as the IB capture: the normalized business re-read must
      // match exactly; differing raw bytes are accepted only when the batches are
      // strictly lexically equivalent. The first round's records stay the proof.
      if(stable(inputs[0])!==stable(inputs[1]))failCaptureUnstable('FINGERPRINT');
      const lexicalSha256=lexicalRecordsSha256(captures[0].records);
      if(captures[0].sha256!==captures[1].sha256&&lexicalSha256!==lexicalRecordsSha256(captures[1].records))failCaptureUnstable('RECORDS');
      if(argumentsHash!==sha256(this.#captureArguments(targetDate,benchmark)))failCaptureUnstable('UNCLASSIFIED');
      const result=freezeCapture({input:inputs[0],evidence:{schema:'fee-console.sharesight-capture.v1',provider:'Sharesight',targetDate,captures,sourceSha256:captures[0].sha256}});
      if(this.#captureTransport().some((v,i)=>v!==transport[i]))failCaptureUnstable('TRANSPORT');
      this.#capturedReads.set(result,{argumentsHash,arguments:freezeCapture(argumentsCopy),transport,peerPortfolioId:this.#capturePeer(),records:captures[0].records,sourceSha256:captures[0].sha256,sourceLexicalSha256:lexicalSha256,consumed:false,revoked:false});return result;
    }finally{secrets.length=0;this.#capturing=false;}
  }
  // Field acceptance only, not an IB TWR receipt or a baseline/coverage grant.
  // Uses the same credential, fixed GET client and name-bound peer discovery.
  async readIbEvidenceWindow(fromDate,targetDate){
    this.#captureGuard();
    this.#ordinaryReads++;
    try{
    date(fromDate);date(targetDate);const span=(Date.parse(targetDate)-Date.parse(fromDate))/86400000;if(span<0||span>7)fail('DATE');
    const token=await this.token(),listing=rows(await this.get(PORTFOLIOS_URL,token),'portfolios'),matches=listing.filter(p=>p.name==='IB-HK'&&p.currency_code==='USD');
    if(matches.length!==1)fail('PORTFOLIO_IDENTITY');this.http.registerIbPeer(matches[0]);const portfolio={id:id(matches[0].id),name:'IB-HK',currency:'USD'},base=`${API}/api/v3/portfolios/${portfolio.id}`;
    const catalog=await this.get(base+'/holdings?consolidated=false',token),trades=await this.get(base+`/trades.json?consolidated=false&end_date=${targetDate}&start_date=${fromDate}`,token),days=[];
    for(let d=previousCalendarDate(fromDate);d<=targetDate;d=new Date(Date.parse(d+'T00:00:00Z')+86400000).toISOString().slice(0,10)){
      const performance=await this.get(base+`/performance?consolidated=false&end_date=${d}&grouping=investment_type&include_limited=false&include_sales=false&report_combined=false&start_date=${d}`,token),cashAccounts=await this.get(`${API}/api/v2/portfolios/${portfolio.id}/cash_accounts.json?date=${d}`,token),cashTransactions={};
      for(const c of rows(cashAccounts,'cash_accounts')){if(c.portfolio_id!==portfolio.id)fail('CASH_IDENTITY');const n=id(c.id);cashTransactions[n]=await this.get(`${API}/api/v2/cash_accounts/${n}/cash_account_transactions.json?from=${d}&to=${d}`,token);}
      days.push({date:d,performance,cashAccounts,cashTransactions});
    }
    return {portfolio,catalog,trades,days};
    }finally{this.#ordinaryReads--;}
  }
}
