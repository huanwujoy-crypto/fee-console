import {priorAggregateUi} from './fee-ratio-aggregate-ui-fixture.mjs';
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { buildFeeCalculationReceipt } from "./fee-receipt-core.mjs";
import { convertEncryptedV3Copy } from "./fee-econ-v3-copy.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const START = "/* fee-ledger-edit-guard:start */";
const END = "/* fee-ledger-edit-guard:end */";
const NOW = Date.parse("2026-09-01T01:00:00Z");
const FIVE_MINUTES = 5 * 60 * 1000;
const plain = value => JSON.parse(JSON.stringify(value));
// Local, read-only cross-worktree preview. CI must test its own checked-out UI.
const uiFile = process.env.FEE_LEDGER_TEST_INDEX || path.join(root, "index.html");
if (process.env.GITHUB_ACTIONS === "true" && process.env.FEE_LEDGER_TEST_INDEX)
  throw new Error("external UI preview is local-only");
assert.ok(path.isAbsolute(uiFile), "the optional synthetic UI preview path must be absolute");
// The support PR tests the exact reviewed next UI before the index-only PR lands.
function performanceCandidate(){
  const bytes=fs.readFileSync(path.join(root,'scripts/fixtures/fee-ratio-six-allocation-ui.json'));
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),'21d9bbddea14fbfaa8092ac1e5cb03059481034cc4c8f30549062fb918085683');
  const fixture=JSON.parse(bytes),sha=text=>crypto.createHash('sha256').update(text).digest('hex');
  let page=priorAggregateUi(fs.readFileSync(uiFile,'utf8'));
  if(sha(page)===fixture.assetNotesNextSha256){for(const r of [...fixture.assetNotesRegions].reverse()){assert.equal(page.split(r.next).length,2);page=page.replace(r.next,()=>r.prior);}assert.equal(sha(page),fixture.assetNotesPriorSha256);}
  if(sha(page)===fixture.notesNextSha256){for(const r of [...fixture.notesRegions].reverse()){assert.equal(page.split(r.next).length,2);page=page.replace(r.next,()=>r.prior);}assert.equal(sha(page),fixture.notesPriorSha256);}
  if(sha(page)===fixture.releaseNextSha256){for(const r of [...fixture.releaseRegions].reverse()){assert.equal(page.split(r.next).length,2);page=page.replace(r.next,()=>r.prior);}assert.equal(sha(page),fixture.releasePriorSha256);}
  if(sha(page)===fixture.performancePriorSha256)for(const region of fixture.performanceRegions){
    assert.equal(page.split(region.prior).length,2);page=page.replace(region.prior,region.next);
  }
  assert.equal(sha(page),fixture.performanceNextSha256);return page;
}
const ledger = () => ({
  v: 4,
  updatedAt: "2026-09-01T00:00:00Z",
  settings: {
    start: "2026-08-01", openingAt: "2026-07-31", mgmt: 2, carry: 20,
    who: "Synthetic test owner", fx: { USD: 1, HKD: 0.1282 }
  },
  accounts: [
    { id: "schwab", name: "Schwab-HK", opening: 60_000 },
    { id: "webull", name: "Webull", opening: 40_000 }
  ],
  months: [],
  fees: []
});

test("a reviewed v3 migration preserves the exact encrypted source and never retries an uncertain write", async t => {
  const html=fs.readFileSync(uiFile,"utf8");
  if(!html.includes('id="ledgerMigrationCheck"')&&!html.includes('async function migrateLegacyLedger('))return;

  await t.test("one confirmed migration writes native v4 and a byte-identical encrypted backup",async()=>{
    const h=await browserHarness(html,{legacy:true,manager:true}),original=h.remote.content;
    await h.run("pullAll(true,{skipShell:true})");
    await h.run("beginLegacyMigration()");
    assert.equal(typeof h.run("_cfmCb"),"function");assert.equal(h.writes().length,0);
    await h.run("_cfmCb()");
    assert.equal(h.writes().length,1);assert.equal(h.writes()[0].method,"PATCH");
    assert.equal(h.remote.backupContent,original);
    assert.equal(JSON.parse(h.remote.content).v,4);assert.equal(h.run("DB.v"),4);
    assert.equal(h.run("DB.fees.length"),0,"blank legacy expense stays only in the backup");
    assert.equal(h.run("DB.editAudit.length"),1);
    assert.equal(h.run('DB.editAudit[0].changes.find(row=>row.field==="legacyEmptyExpenseIds").before[0]'),"fixture-legacy-empty");
    assert.equal(h.run('DB.editAudit[0].changes.find(row=>row.field==="legacyPaymentMetadata").before.length'),0);
    assert.equal(h.run("_legacyMigrationPending"),null);
  });

  await t.test("a key change during migration encryption prevents PATCH",async()=>{
    const h=await browserHarness(html,{legacy:true,manager:true});
    await h.run("pullAll(true,{skipShell:true})");await h.run("beginLegacyMigration()");
    const gate=h.pauseNextEncryption(),action=h.run("_cfmCb()");
    await gate.entered;h.store.set("feeConsole.key",Buffer.alloc(32,9).toString("base64url"));gate.release();
    await action;assert.equal(h.writes().length,0);assert.equal(h.run("_legacyMigrationPending"),null);
  });

  await t.test("changed source revision or pre-existing backup blocks submission",async()=>{
    const changed=await browserHarness(html,{legacy:true,manager:true});
    await changed.run("pullAll(true,{skipShell:true})");await changed.run("beginLegacyMigration()");
    changed.remote.revision="fixture-newer-revision";
    await changed.run("_cfmCb()");assert.equal(changed.writes().length,0);
    const backed=await browserHarness(html,{legacy:true,manager:true});
    backed.remote.backupContent="pre-existing-encrypted-backup";
    await backed.run("pullAll(true,{skipShell:true})");await backed.run("beginLegacyMigration()");
    assert.equal(backed.run("_cfmCb"),null);assert.equal(backed.writes().length,0);
  });

  await t.test("lost acknowledgement checks readback without sending a second PATCH",async()=>{
    const h=await browserHarness(html,{legacy:true,manager:true}),original=h.remote.content;
    await h.run("pullAll(true,{skipShell:true})");await h.run("beginLegacyMigration()");
    h.network.loseWriteResponse=true;await h.run("_cfmCb()");
    assert.equal(h.writes().length,1);assert.ok(h.run("_legacyMigrationPending"));
    await h.run("checkLegacyMigrationOutcome()");
    assert.equal(h.writes().length,1);assert.equal(h.remote.backupContent,original);
    assert.equal(h.run("DB.v"),4);assert.equal(h.run("_legacyMigrationPending"),null);
  });
});
const snapshot = (over = {}) => ({
  revision: "fixture-revision-1", content: "fixture-encrypted-content-1", db: ledger(), ...over
});
const legacyLedger = () => {
  const raw = ledger(); raw.v = 3;
  Object.assign(raw.settings.fx, { CNY: 0.14, EUR: 1.09, SGD: 0.745, GBP: 1.27, JPY: 0.0065 });
  raw.fees = [{ id: "fixture-legacy-empty", type: "exp", date: "2026-08-01", amount: "", ccy: "USD", fx: "", deduct: true, note: "" }];
  return raw;
};

test("a local difference consisting only of an empty expense placeholder is neutral", () => {
  const html = fs.readFileSync(uiFile, "utf8");
  const start = "/* ledger-neutral-diff:start */", end = "/* ledger-neutral-diff:end */";
  const build = html.match(/<meta name="fee-console-build" content="(\d+)\.(\d+)\.(\d+)">/);
  const hasNeutralDiff = build && (Number(build[1]) > 4 ||
    Number(build[1]) === 4 && (Number(build[2]) > 9 || Number(build[2]) === 9 && Number(build[3]) >= 9));
  if (!hasNeutralDiff) {
    assert.equal(html.includes(start), false, "the neutral-diff UI starts with v4.9.9");
    return;
  }
  const block = html.slice(html.indexOf(start) + start.length, html.indexOf(end));
  assert.ok(html.includes(start) && html.includes(end) && block.length > 0);
  const context = vm.createContext({ structuredClone, LG: { canonical: JSON.stringify } });
  vm.runInContext(block + "\nglobalThis.compare=sameLedger;", context);
  const remote = ledger(), local = ledger();
  remote.fees.push({ id: "empty-draft", type: "exp", date: "2026-08-17",
    amount: "", ccy: "USD", fx: "", deduct: true, note: "" });
  assert.equal(context.compare(local, remote), true);
  remote.fees[0].amount = "1.00";
  assert.equal(context.compare(local, remote), false);
  remote.fees[0].amount = "";
  remote.fees[0].note = "intended payment";
  assert.equal(context.compare(local, remote), false);
  remote.fees[0].note = "";
  local.settings.carry = 21;
  assert.equal(context.compare(local, remote), false);
});

function extractBlock(html, start = START, end = END) {
  const starts = html.split(start).length - 1, ends = html.split(end).length - 1;
  if (starts === 0 && ends === 0) return null;
  assert.equal(starts, 1, `exactly one ${start} is required`);
  assert.equal(ends, 1, `exactly one ${end} is required`);
  const from = html.indexOf(start) + start.length, to = html.indexOf(end);
  assert.ok(to > from, "guard markers must be in order");
  return html.slice(from, to);
}

function loadGuard(html) {
  const block = extractBlock(html);
  if (block === null) {
    // Stage 1 is a separate scripts-only PR.  A wholly absent implementation
    // is allowed, but a partial/unmarked migration must never silently pass.
    assert.equal(html.includes("feeLedgerEditGuard"), false,
      "the ledger guard must not be introduced outside its contract markers");
    return null;
  }
  const context = vm.createContext({
    crypto: crypto.webcrypto, TextEncoder, TextDecoder, structuredClone,
    console: { log() {}, warn() {}, error() {} }
  });
  vm.runInContext(block, context, { filename: "index-fee-ledger-edit-guard.js" });
  const guard = context.feeLedgerEditGuard;
  assert.ok(guard && typeof guard === "object", "the inline guard must expose its pure API");
  for (const name of [
    "canonical", "validateLedger", "diffLedger", "sameSnapshot", "createSession",
    "begin", "lock", "touch", "isEditable", "change", "review", "prepareCommit",
    "setPendingContent", "markUnknown", "acceptReadback", "clear"
  ]) assert.equal(typeof guard[name], "function", `missing guard API: ${name}`);
  return { guard, context };
}

function editing(g, source = snapshot()) {
  return g.begin(g.createSession(), source, NOW);
}
function changed(g, source = snapshot()) {
  return g.change(editing(g, source), draft => { draft.settings.mgmt = 2.1; }, NOW + 1000);
}
function reviewed(g, source = snapshot(), reason = "更正管理费率") {
  return g.review(changed(g, source), reason, NOW + 2000);
}
function prepared(g, source = snapshot()) {
  return g.prepareCommit(reviewed(g, source), source, {
    now: NOW + 3000, id: "fixture-edit-1", at: "2026-09-01T01:00:03Z"
  });
}
function bound(g, source = snapshot()) {
  return g.setPendingContent(prepared(g, source), "fixture-encrypted-write-1");
}

// This is a synthetic browser, not a connection to a browser profile.  All
// localStorage, timers and fetches below are in-memory fixtures.  No real Gist,
// token, private ledger, filesystem browser store or outbound network is used.
async function browserHarness(html, { stored = null, legacy = false, manager = false, hash = "" } = {}) {
  const inline = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].at(-1)?.[1];
  const boot = inline?.indexOf("/* ============ 启动 ============ */");
  assert.ok(boot > 0, "the main inline script must have an explicit startup boundary");
  const build = /name="fee-console-build" content="([^"]+)"/.exec(html)?.[1];
  const committed = legacy ? legacyLedger() : ledger();
  const data = {
    updatedAt: "2026-08-02T21:00:00Z",
    daily: [{ d: "2026-08-01", schwab: 60_000, webull: 40_000 }, { d: "2026-08-02", schwab: 60_100, webull: 40_100 }],
    flowsAuto: [], flowsUnresolved: [],
    status: { asOf: "2026-08-02", provisional: false, calibrated: true, unresolvedCount: 0 }
  };
  const rawKey = new Uint8Array(32).fill(7);
  const key = await crypto.webcrypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt", "decrypt"]);
  const seal = async (db, version = 4) => {
    const iv = crypto.webcrypto.getRandomValues(new Uint8Array(12));
    const ciphertext = new Uint8Array(await crypto.webcrypto.subtle.encrypt(
      { name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(db))
    ));
    const bytes = new Uint8Array(iv.length + ciphertext.length); bytes.set(iv); bytes.set(ciphertext, iv.length);
    return JSON.stringify({ enc: true, v: version, data: Buffer.from(bytes).toString("base64") });
  };
  const initialContent = await seal(committed, legacy ? 3 : 4);
  let receiptEconomic = committed;
  if (legacy) {
    const copy = JSON.parse(convertEncryptedV3Copy(Buffer.from(initialContent), Buffer.from(rawKey), { policyId: "fee-console.legacy-empty-expense.v1" }));
    const encrypted = Buffer.from(copy.data, "base64"), decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(rawKey), encrypted.subarray(0, 12));
    decipher.setAuthTag(encrypted.subarray(-16));
    receiptEconomic = JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(12, -16)), decipher.final()]));
  }
  data.feeCalculationReceipt = buildFeeCalculationReceipt({ data, economicInput: receiptEconomic });
  const store = new Map([
    ["feeConsole.gh.token", "fixture-manager-token"], ["feeConsole.gh.gist", "fixture-gist"],
    ["feeConsole.key", Buffer.from(rawKey).toString("base64url")],
    ["feeConsole.v3.db", JSON.stringify(committed)], ["feeConsole.v3.daily", JSON.stringify(data)]
  ]);
  if (stored) for (const [name, value] of stored) store.set(name, value);
  const requests = [], timers = new Map(), docListeners = new Map(), winListeners = new Map(), bodyListeners = new Map();
  let timerId = 0;
  const add = (map, event, callback) => map.set(event, [...(map.get(event) || []), callback]);
  const elements = new Map();
  const paints = [];
  const element = id => {
    if (!elements.has(id)) {
      const classes = new Set();
      let innerHTML = "";
      elements.set(id, {
        id, dataset: {}, style: {}, replaceChildren(){this.innerHTML="";},
        get innerHTML() { return innerHTML; },
        set innerHTML(value) { innerHTML = value; paints.push({ id, html: String(value) }); },
        textContent: id === "btnRefresh" ? "刷新" : "",
        value: "", disabled: false, checked: false, open: false,
        classList: {
          add: (...names) => names.forEach(name => classes.add(name)),
          remove: (...names) => names.forEach(name => classes.delete(name)),
          contains: name => classes.has(name),
          toggle(name, force) { const wanted = force ?? !classes.has(name); wanted ? classes.add(name) : classes.delete(name); return wanted; }
        },
        querySelectorAll: () => [], querySelector: selector => element(id + " " + selector), setAttribute() {}, removeAttribute() {},
        addEventListener() {}, select() {}, closest: () => null, contains: () => false
      });
    }
    return elements.get(id);
  };
  const document = {
    visibilityState: "visible", activeElement: null, body: { addEventListener: (event, fn) => add(bodyListeners, event, fn) },
    getElementById: element,
    querySelector: selector => selector === 'meta[name="fee-console-build"]' ? { content: build } : null,
    querySelectorAll: () => [], addEventListener: (event, fn) => add(docListeners, event, fn)
  };
  const remote = { revision: "fixture-revision-1", content: initialContent, backupContent: null };
  const network = { loseWriteResponse: false, rejectWrite: false, corruptReadbackAfterWrite: false,
    failGistRead: false, failGistReads: 0, failTokenProbeOnce: false, rejectTokenProbe: false,
    missingGistFile: false, failDaily: false, invalidDaily: false };
  const readGates = new Map();
  const pauseNextRead = kind => {
    let entered, release;
    const enteredPromise = new Promise(resolve => { entered = resolve; });
    const released = new Promise(resolve => { release = resolve; });
    readGates.set(kind, { entered, released });
    return { entered: enteredPromise, release };
  };
  const passReadGate = async kind => {
    const gate = readGates.get(kind); readGates.delete(kind);
    if (gate) { gate.entered(); await gate.released; }
  };
  let encryptionGate = null;
  let decryptionGate = null;
  const pauseNextEncryption = () => {
    let entered, release;
    const enteredPromise = new Promise(resolve => { entered = resolve; });
    const released = new Promise(resolve => { release = resolve; });
    encryptionGate = { entered, released };
    return { entered: enteredPromise, release };
  };
  const pauseNextDecryption = () => {
    let entered, release;
    const enteredPromise = new Promise(resolve => { entered = resolve; });
    const released = new Promise(resolve => { release = resolve; });
    decryptionGate = { entered, released };
    return { entered: enteredPromise, release };
  };
  const pageCrypto = {
    getRandomValues: value => crypto.webcrypto.getRandomValues(value), randomUUID: () => crypto.randomUUID(),
    subtle: {
      importKey: (...args) => crypto.webcrypto.subtle.importKey(...args),
      async digest(...args) { await passReadGate("digest"); return crypto.webcrypto.subtle.digest(...args); },
      async decrypt(...args) {
        const gate = decryptionGate; decryptionGate = null;
        if (gate) { gate.entered(); await gate.released; }
        return crypto.webcrypto.subtle.decrypt(...args);
      },
      async encrypt(...args) {
        const gate = encryptionGate; encryptionGate = null;
        if (gate) { gate.entered(); await gate.released; }
        return crypto.webcrypto.subtle.encrypt(...args);
      }
    }
  };
  const location = {
    href: "https://fixture.invalid/fee-console/", origin: "https://fixture.invalid",
    pathname: "/fee-console/", search: "", hash, reload() {}
  };
  const fetch = async (input, options = {}) => {
    const url = String(input), method = String(options.method || "GET").toUpperCase();
    requests.push({ url, method, authorized: !!options.headers?.Authorization });
    const ok = body => ({ ok: true, status: 200, json: async () => structuredClone(body), text: async () => typeof body === "string" ? body : JSON.stringify(body) });
    if (url.includes("api.github.com/gists/fixture-gist")) {
      if (method === "GET" && (network.failGistRead || network.failGistReads-- > 0)) throw new Error("fixture source unavailable");
      if (method === "PATCH") {
        if (network.rejectWrite) return { ok: false, status: 403, json: async () => ({ message: "fixture rejected" }) };
        const files = JSON.parse(options.body).files;
        remote.content = files["fee-console-db.json"].content;
        if (files["fee-console-db-v3-backup.json"]) remote.backupContent = files["fee-console-db-v3-backup.json"].content;
        remote.revision = "fixture-revision-2";
        if (network.loseWriteResponse) throw new Error("fixture lost acknowledgement");
      } else assert.equal(method, "GET", "test reached an unexpected economic write method");
      const readContent = method === "GET" && remote.revision === "fixture-revision-2" && network.corruptReadbackAfterWrite
        ? "fixture-corrupt-readback" : remote.content;
      const files=network.missingGistFile ? {} : { "fee-console-db.json": { content: readContent, truncated: false } };
      if(remote.backupContent!==null)files["fee-console-db-v3-backup.json"]={content:remote.backupContent,truncated:false};
      const result = ok({ id: "fixture-gist", public:false, owner: manager?{login:"fixture-owner",id:1}:undefined, history: [{ version: remote.revision }], files });
      if (method === "GET") await passReadGate("gist");
      return result;
    }
    if (url.includes("api.github.com/gists?")) {
      assert.equal(method, "GET");
      if (network.failTokenProbeOnce) { network.failTokenProbeOnce = false; throw new Error("fixture network unavailable"); }
      if (network.rejectTokenProbe) return { ok: false, status: 401, json: async () => ({ message: "Bad credentials" }) };
      return ok([{ id: "fixture-gist", files: { "fee-console-db.json": {} } }]);
    }
    if (url === "https://api.github.com/user" && manager) { await passReadGate("user"); if(network.failUser) throw new Error("synthetic identity unavailable"); return ok({login:"fixture-owner",id:network.wrongOwner?2:1}); }
    if (/^(?:data\.json|https:\/\/fixture\.invalid\/fee-console\/data\.json)(?:\?|$)/.test(url)) {
      if (network.failDaily) throw new Error("fixture daily unavailable");
      const result = ok(structuredClone(network.invalidDaily ? { invalid: true } : data));
      await passReadGate("daily"); return result;
    }
    if (url.startsWith("https://fixture.invalid/fee-console/")) { await passReadGate("shell"); return ok(network.remoteHtml||html); }
    throw new Error(`unmocked network request: ${method} ${url}`);
  };
  const sandbox = {
    crypto: pageCrypto, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, structuredClone, URL, URLSearchParams,
    atob: text => Buffer.from(text, "base64").toString("binary"), btoa: text => Buffer.from(text, "binary").toString("base64"),
    console: { log() {}, warn() {}, error() {} }, document, location, fetch,
    navigator: { userAgent: "Synthetic iPhone Safari", standalone: false },
    history: { replaceState() {} },
    localStorage: {
      getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key)
    },
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id), setInterval: () => ++timerId, clearInterval() {},
    DOMParser: class { parseFromString(source) { return { querySelector: () => ({ content: network.changedShell ? build+"-changed" : /name="fee-console-build" content="([^"]+)"/.exec(source)?.[1]||"" }) }; } }
  };
  for (const [, id] of html.matchAll(/\bid="([A-Za-z][\w-]*)"/g)) sandbox[id] = element(id);
  sandbox.window = { addEventListener: (event, fn) => add(winListeners, event, fn) };
  const context = vm.createContext(sandbox);
  vm.runInContext(inline.slice(0, boot), context, { filename: "index-ledger-browser-fixture.js" });
  const run = source => vm.runInContext(source, context);
  const settle = async () => {
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
  };
  const emit = async (target, event, extra = {}) => {
    const listeners = target === "document" ? docListeners : target === "body" ? bodyListeners : winListeners;
    for (const listener of listeners.get(event) || []) await listener({ type: event, ...extra });
    await settle();
  };
  const runTimers = async () => {
    const queued = [...timers.values()]; timers.clear();
    for (const timer of queued) await timer.fn();
    await settle();
  };
  return { context, run, element, document, store, requests, remote, network, seal, emit, settle, runTimers, data, committed, pauseNextEncryption, pauseNextDecryption, pauseNextRead, paints,
    writes: () => requests.filter(request => request.method !== "GET") };
}

test("a shared viewer link ignores a cached manager token on the same browser origin", async () => {
  const html = fs.readFileSync(uiFile, "utf8");
  if (!html.includes("/* viewer-link-auth:v1 */")) {
    assert.doesNotMatch(html, /_readOnlyEntry/, "reject a partial viewer-link auth change");
    return;
  }
  const h = await browserHarness(html, { hash: "#gid=fixture-gist&k=" + Buffer.alloc(32, 7).toString("base64url") });
  assert.equal(h.run("isMgr()"), false);
  assert.equal(h.store.get("feeConsole.gh.token"), "fixture-manager-token", "opening a viewer tab must not erase the manager device's access");
  await h.run("pullAll(true,{skipShell:true})");
  const gist = h.requests.find(request => request.url.endsWith("/gists/fixture-gist"));
  assert.ok(gist);
  assert.equal(gist.authorized, false, "viewer GET must not send a revoked token");
  assert.equal(h.run("_receiptSource.state"), "verified");
  const shared = new URL(h.run("viewLink()"));
  if (html.includes('id="viewerRecovery"')) {
    assert.equal(shared.searchParams.get("view"), "1");
    assert.equal(shared.searchParams.get("v"), /name="fee-console-build" content="([^"]+)"/.exec(html)[1]);
  } else assert.equal(shared.search, "", "the pre-contract viewer link remains unchanged");
  assert.deepEqual([...new URLSearchParams(shared.hash.slice(1)).keys()], ["gid", "k"]);
  assert.deepEqual(h.writes(), []);
});

test("a failed shared viewer read offers a local-only repair and drops only the stale token", async () => {
  const html = fs.readFileSync(uiFile, "utf8");
  if (!html.includes('id="viewerRecovery"')) return;
  const h = await browserHarness(html, { hash: "#gid=fixture-gist&k=" + Buffer.alloc(32, 7).toString("base64url") });
  h.network.failGistRead = true;
  await h.run("pullAll(true,{skipShell:true})");
  assert.equal(h.element("viewerRecovery").style.display, "block");
  assert.match(h.element("viewerRecovery").innerHTML, /修复只读访问/);
  assert.equal(h.store.get("feeConsole.gh.token"), "fixture-manager-token");
  assert.equal(h.run("repairViewerAccess()"), true);
  assert.equal(h.store.has("feeConsole.gh.token"), false);
  assert.equal(h.store.get("feeConsole.gh.gist"), "fixture-gist");
  assert.equal(h.store.get("feeConsole.key"), Buffer.alloc(32, 7).toString("base64url"));
  assert.equal(h.store.has("feeConsole.v3.db"), true);
  assert.equal(h.store.has("feeConsole.v3.daily"), true);
  assert.equal(h.element("viewerRecovery").style.display, "none");
  assert.deepEqual(h.writes(), []);
});

test("stage-one contract allows complete absence but rejects partial or unmarked editor code", () => {
  assert.equal(loadGuard("<!doctype html><html><body>pre-migration shell</body></html>"), null);
  assert.throws(() => loadGuard(`${START}\n`));
  assert.throws(() => loadGuard(`${END}\n`));
  assert.throws(() => loadGuard("globalThis.feeLedgerEditGuard = {};"));
  assert.throws(() => loadGuard(`${START}${END}${START}${END}`));
});

test("the future index-only ledger editor satisfies the frozen pure guard contract", async t => {
  const html = fs.readFileSync(uiFile, "utf8");
  const loaded = loadGuard(html);
  if (!loaded) return;
  const { guard: g, context } = loaded;

  await t.test("reload starts locked without a draft, pending write or restored edit authorization", () => {
    const session = g.createSession();
    assert.equal(session.mode, "locked");
    for (const key of ["draft", "base", "review", "pending"]) assert.equal(session[key], null);
    assert.equal(g.isEditable(session, NOW), false);
    assert.throws(() => g.change(session, d => { d.settings.mgmt = 0; }, NOW));
    assert.throws(() => g.review(session, "改费率", NOW));
  });

  await t.test("unlock requires a complete valid cloud snapshot", () => {
    for (const invalid of [null, {}, snapshot({ revision: "" }), snapshot({ content: "" }), snapshot({ db: null }),
      snapshot({ envelopeVersion: 3 }), snapshot({ db: { ...ledger(), v: 3 } })]) {
      assert.throws(() => editing(g, invalid));
    }
    assert.equal(editing(g).mode, "editing");
  });

  await t.test("edits are isolated copies; committed data and base snapshot remain byte-identical", () => {
    const source = snapshot(), before = JSON.stringify(source), session = changed(g, source);
    assert.equal(session.draft.settings.mgmt, 2.1);
    assert.equal(session.base.db.settings.mgmt, 2);
    assert.equal(JSON.stringify(source), before);
    assert.notEqual(session.draft, source.db);
    assert.notEqual(session.draft.settings, source.db.settings);
  });

  await t.test("cancel removes the draft without changing the committed ledger", () => {
    const source = snapshot(), before = JSON.stringify(source);
    const next = g.clear(changed(g, source));
    assert.equal(next.mode, "locked");
    assert.equal(next.draft, null);
    assert.equal(next.pending, null);
    assert.equal(JSON.stringify(source), before);
  });

  await t.test("invalid text, missing, non-finite and negative amounts cannot silently become zero", () => {
    const source = snapshot(), before = JSON.stringify(source);
    for (const value of ["", " ", "2oops", null, undefined, NaN, Infinity, -1]) {
      const candidate = g.change(editing(g, source), d => { d.accounts[0].opening = value; }, NOW + 1);
      assert.throws(() => g.review(candidate, "检查输入", NOW + 2), `invalid opening ${String(value)}`);
      assert.equal(candidate.draft.accounts[0].opening, value,
        "validation must not repair invalid input into a different ledger value");
      assert.equal(JSON.stringify(source), before);
    }
    const explicitZero = g.change(editing(g), d => { d.accounts[0].opening = 0; }, NOW + 1);
    assert.doesNotThrow(() => g.review(explicitZero, "明确归零", NOW + 2));
  });

  await t.test("strict ledger validation rejects impossible dates, duplicate identities and bad references", () => {
    for (const mutate of [
      d => { d.settings.start = "2026-02-30"; },
      d => { d.settings.mgmt = "2oops"; },
      d => { d.settings.mgmt = 2.12345; },
      d => { d.settings.carry = Infinity; },
      d => { d.settings.carry = "20.00001"; },
      d => { d.settings.fx.HKD = 0; },
      d => { d.accounts[1].id = "schwab"; },
      d => { d.accounts[0].id = "unknown-account"; },
      d => { d.months = [{ ym: "2026-13", flows: [] }]; },
      d => { d.months = [{ ym: "2026-08", flows: [{ id: "x", src: "", date: "2026-08-32", acct: "schwab", amount: 10, note: "test" }] }]; },
      d => { d.months = [{ ym: "2026-08", flows: [{ id: "x", src: "", date: "2026-08-03", acct: "unknown", amount: 10, note: "test" }] }]; },
      d => { d.fees = [{ id: "x", date: "2026-08-03", amount: 20, ccy: "USD", fx: "", note: "one" }, { id: "x", date: "2026-08-04", amount: 30, ccy: "USD", fx: "", note: "two" }]; }
    ]) {
      const candidate = ledger(); mutate(candidate);
      assert.throws(() => g.validateLedger(candidate));
    }
    assert.equal(g.validateLedger(ledger()), true);
  });

  await t.test("idle timeout removes write authority while preserving the draft", () => {
    const session = changed(g), last = session.lastActivity;
    assert.equal(g.isEditable(session, last + FIVE_MINUTES - 1), true);
    assert.equal(g.isEditable(session, last + FIVE_MINUTES), false);
    assert.equal(g.isEditable(session, last - 1), false, "backwards time must not extend editing");
    assert.throws(() => g.change(session, d => { d.settings.mgmt = 0; }, last + FIVE_MINUTES));
    assert.throws(() => g.review(session, "超时修改", last + FIVE_MINUTES));
    assert.equal(session.draft.settings.mgmt, 2.1);
  });

  await t.test("background lock preserves draft/base, invalidates review and requires explicit unlock", () => {
    const session = reviewed(g), locked = g.lock(session);
    assert.equal(locked.mode, "locked");
    assert.equal(locked.review, null);
    assert.equal(locked.draft.settings.mgmt, 2.1);
    assert.deepEqual(plain(locked.base), plain(session.base));
    assert.equal(g.isEditable(locked, NOW + 3000), false);
    const touched = g.touch(locked, NOW + 3000);
    assert.equal(g.isEditable(touched, NOW + 3000), false,
      "a background/resume event must never silently unlock");
    const resumed = g.begin(locked, snapshot(), NOW + 4000);
    assert.equal(resumed.mode, "editing");
    assert.equal(resumed.draft.settings.mgmt, 2.1);
    assert.equal(resumed.review, null);
  });

  await t.test("reopening a preserved draft fails on a changed remote revision or content", () => {
    const locked = g.lock(changed(g));
    assert.throws(() => g.begin(locked, snapshot({ revision: "fixture-revision-2" }), NOW + 4000));
    assert.throws(() => g.begin(locked, snapshot({ content: "fixture-reencrypted-content" }), NOW + 4000));
    assert.equal(locked.draft.settings.mgmt, 2.1);
    const remote = ledger(); remote.settings.mgmt = 2.3;
    const conflicts = plain(g.diffLedger(remote, locked.draft));
    assert.ok(conflicts.some(item => item.before === 2.3 && item.after === 2.1),
      "a rejected conflict must remain inspectable as remote-to-draft differences");
  });

  await t.test("review requires an actual change and a short, meaningful reason", () => {
    assert.throws(() => g.review(editing(g), "没有改动", NOW + 1));
    for (const reason of ["", "  ", "A", "x".repeat(301)]) {
      assert.throws(() => g.review(changed(g), reason, NOW + 2000));
    }
    const next = reviewed(g, snapshot(), "  更正  ");
    assert.equal(next.mode, "review");
    assert.ok(next.review);
    const changes = plain(g.diffLedger(ledger(), next.draft));
    assert.ok(changes.length > 0);
    assert.ok(changes.some(item => item.before === 2 && item.after === 2.1));
  });

  await t.test("any modification after review requires a new review", () => {
    const state = g.change(reviewed(g), d => { d.settings.mgmt = 2.2; }, NOW + 2500);
    assert.equal(state.review, null);
    assert.throws(() => g.prepareCommit(state, snapshot(), {
      now: NOW + 3000, id: "fixture-edit-1", at: "2026-09-01T01:00:03Z"
    }));
  });

  await t.test("save cannot skip review or overwrite a newer/changed cloud snapshot", () => {
    const options = { now: NOW + 3000, id: "fixture-edit-1", at: "2026-09-01T01:00:03Z" };
    assert.throws(() => g.prepareCommit(changed(g), snapshot(), options));
    for (const remote of [snapshot({ revision: "fixture-revision-2" }), snapshot({ content: "fixture-new-content" })]) {
      assert.throws(() => g.prepareCommit(reviewed(g), remote, options));
    }
    assert.equal(g.sameSnapshot(snapshot(), snapshot()), true);
    assert.equal(g.sameSnapshot(snapshot(), snapshot({ revision: "fixture-revision-2" })), false);
    assert.equal(g.sameSnapshot(snapshot(), snapshot({ content: "fixture-new-content" })), false);
  });

  await t.test("prepared save contains a new audited draft and blocks a second submit", () => {
    const source = snapshot(), before = JSON.stringify(source), state = prepared(g, source);
    assert.equal(state.mode, "saving");
    assert.equal(state.pending.id, "fixture-edit-1");
    assert.equal(state.pending.content, null);
    assert.equal(state.pending.db.settings.mgmt, 2.1);
    assert.equal(JSON.stringify(source), before);
    assert.ok(JSON.stringify(state.pending.db).includes("更正管理费率"), "a stored audit reason is required");
    assert.throws(() => g.prepareCommit(state, source, {
      now: NOW + 3500, id: "fixture-edit-2", at: "2026-09-01T01:00:04Z"
    }));
    assert.throws(() => g.change(state, d => { d.settings.mgmt = 0; }, NOW + 3500));
  });

  await t.test("the append-only audit remains an exact prefix and is not an editable draft field", () => {
    const originalAudit = [{
      id: "fixture-earlier-edit", at: "2026-08-31T12:00:00Z", reason: "合成旧记录",
      baseRevision: "fixture-revision-0", changes: [{ field: "settings.who", before: "Before", after: "Synthetic test owner" }]
    }];
    const source = snapshot({ db: { ...ledger(), editAudit: originalAudit } });
    const saved = prepared(g, source).pending.db;
    assert.deepEqual(plain(saved.editAudit.slice(0, originalAudit.length)), originalAudit);
    assert.equal(saved.editAudit.length, originalAudit.length + 1);
    assert.deepEqual(source.db.editAudit, originalAudit, "pre-existing audit must not be mutated by save preparation");
    assert.throws(() => g.prepareCommit(reviewed(g, source), source, {
      now: NOW + 3000, id: "fixture-earlier-edit", at: "2026-09-01T01:00:03Z"
    }), "a new change cannot reuse an existing audit id");
    for (const mutate of [
      d => { d.editAudit = []; d.settings.mgmt = 2.1; },
      d => { d.editAudit[0].reason = "替换旧记录"; d.settings.mgmt = 2.1; },
      d => { d.editAudit.push({ id: "injected" }); d.settings.mgmt = 2.1; }
    ]) {
      assert.throws(() => {
        const draft = g.change(editing(g, source), mutate, NOW + 1000);
        const review = g.review(draft, "检查篡改", NOW + 2000);
        g.prepareCommit(review, source, { now: NOW + 3000, id: "fixture-edit-2", at: "2026-09-01T01:00:03Z" });
      }, "modifying audit history must fail no later than the final write gate");
    }
  });

  await t.test("the outgoing encrypted payload must be bound once before verification", () => {
    const state = prepared(g);
    assert.throws(() => g.setPendingContent(state, ""));
    assert.throws(() => g.setPendingContent(g.createSession(), "cipher"));
    const next = g.setPendingContent(state, "fixture-encrypted-write-1");
    assert.equal(next.pending.content, "fixture-encrypted-write-1");
    assert.throws(() => g.setPendingContent(next, "fixture-different-payload"));
  });

  await t.test("network-unknown preserves the pending write but disallows editing, clearing or retry", () => {
    const state = g.markUnknown(bound(g));
    assert.equal(state.mode, "unknown");
    assert.ok(state.pending);
    assert.equal(g.isEditable(state, NOW + 4000), false);
    assert.throws(() => g.clear(state));
    assert.throws(() => g.change(state, d => { d.settings.mgmt = 0; }, NOW + 4000));
    assert.throws(() => g.prepareCommit(state, snapshot(), {
      now: NOW + 4000, id: "fixture-retry", at: "2026-09-01T01:00:04Z"
    }));
    const locked = g.lock(state);
    assert.equal(locked.mode, "unknown");
    assert.equal(locked.pending.content, state.pending.content);
  });

  await t.test("write response alone is insufficient; exact bytes and decoded ledger must match readback", () => {
    const state = g.markUnknown(bound(g));
    assert.throws(() => g.acceptReadback(state, snapshot({
      revision: "fixture-revision-2", content: "wrong-content", db: plain(state.pending.db)
    })));
    assert.throws(() => g.acceptReadback(state, snapshot({
      revision: "fixture-revision-2", content: state.pending.content, db: ledger()
    })));
    assert.throws(() => g.acceptReadback(g.createSession(), snapshot()));
    const next = g.acceptReadback(state, snapshot({
      revision: "fixture-revision-2", content: state.pending.content, db: plain(state.pending.db)
    }));
    assert.equal(next.mode, "locked");
    for (const key of ["draft", "review", "pending"]) assert.equal(next[key], null);
  });

  await t.test("the old calculation receipt becomes invalid after a verified economic edit", async () => {
    const block = extractBlock(html, "/* fee-receipt-consumer:start */", "/* fee-receipt-consumer:end */");
    assert.ok(block, "the existing receipt consumer remains required");
    vm.runInContext(block, context, { filename: "index-receipt-consumer-for-ledger-guard.js" });
    const data = {
      daily: [{ d: "2026-08-01", schwab: 60_000, webull: 40_000 }, { d: "2026-08-02", schwab: 60_100, webull: 40_100 }],
      flowsAuto: [], flowsUnresolved: [],
      status: { asOf: "2026-08-02", provisional: false, calibrated: true, unresolvedCount: 0 }
    };
    const economicInput = ledger(), receipt = buildFeeCalculationReceipt({ data, economicInput });
    assert.equal((await context.feeReceiptUiModel({ receipt, data, economicInput })).ok, true);
    const savedLedger = plain(bound(g).pending.db);
    const rejected = plain(await context.feeReceiptUiModel({ receipt, data, economicInput: savedLedger }));
    assert.deepEqual(rejected, { ok: false, reason: "calculation receipt pending" });
    assert.equal(data.daily.length, 2, "asset data must remain available when only fee results are invalidated");
  });
});

test("the real inline page only writes a synthetic Gist after reviewed save and readback", async t => {
  const html = fs.readFileSync(uiFile, "utf8");
  if (!loadGuard(html)) return;

  await t.test("ledger controls live only in Settings, with exceptional global notices", async () => {
    if (!html.includes("ledger-settings-entry:v1")) {
      assert.equal(html.includes('id="ledgerNotice"'), false, "reject a partial placement migration");
      return;
    }
    assert.equal((html.match(/id="ledgerBar"/g) || []).length, 1);
    assert.equal((html.match(/id="ledgerNotice"/g) || []).length, 1);
    const settings = html.match(/<section class="pane" id="p-set">([\s\S]*?)<\/section>/)?.[1];
    assert.ok(settings?.includes('id="ledgerBar"'), "the only edit controls belong to the Settings pane");
    const beforeTabs = html.slice(0, html.indexOf('<nav class="tabs"'));
    assert.ok(beforeTabs.includes('id="ledgerNotice"'), "exception notice remains outside hidden panes");
    assert.equal(beforeTabs.includes('id="ledgerBar"'), false);
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    h.run("renderLedgerControls()");
    assert.equal(h.element("ledgerNotice").style.display, "none");
    for (const [setup, expected] of [
      ['EDIT.draft=structuredClone(DB)', /草稿未保存/],
      ['EDIT.pending={}', /保存结果待核对/],
      ['EDIT.pending=null;_draftBlocked=true', /草稿暂无法读取/],
      ['_draftBlocked=false;_ledgerConflict=[{field:"settings.mgmt",before:2,after:2.1}]', /账本版本有差异/]
    ]) {
      h.run(setup + ";renderLedgerControls()");
      assert.equal(h.element("ledgerNotice").style.display, "block");
      assert.match(h.element("ledgerNotice").textContent, expected);
      assert.doesNotMatch(h.element("ledgerNotice").innerHTML, /<button|<input/);
      assert.equal(h.run("EDIT.mode"), "locked");
    }
    h.run("EDIT.draft=null;_ledgerConflict=[];renderLedgerControls()");
    assert.equal(h.element("ledgerNotice").style.display, "none");
    assert.equal(h.run("JSON.stringify(DB)"), original);
    assert.deepEqual(h.writes(), []);
  });

  await t.test("read-only viewers can change the selected month without ledger editing", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    h.run('setCfg(K.tok, "")');
    const compact = html.includes("/* month-selection-view:v1 */");
    const selector = h.element(compact ? "monthHistoryMonth" : "monthHistoryYear"); selector.value = compact ? "2026-08" : "2025";
    await h.emit("body", "change", { target: selector });
    assert.equal(h.run(compact ? "_monthHistoryYm" : "_monthHistoryYear"), selector.value);
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.run("JSON.stringify(DB)"), original);
    assert.deepEqual(h.writes(), []);
  });

  await t.test("compact monthly DOM defaults to the latest month, keeps all options and folds calculations", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    const row = ym => ({ ym, from: ym + "-01", to: ym === "2026-09" ? "2026-09-02" : ym + "-28",
      pnl: 1000, fees: 250, mgmt: 50, carry: 200, openT: 100000, closeT: 101000, flowT: 0,
      averageFeeBase: 100500, rG: .01, rD: .0075, excess: 1000, cum: 1000, hwm: 1000, inProgress: ym === "2026-09" });
    h.run(`globalThis.monthFixture=${JSON.stringify({ rows: [row("2025-12"), row("2026-08"), row("2026-09")], bench: [] })}`);
    h.run('globalThis.monthView={state:"verified",asOf:"2026-09-02",managementRatePpm:20000,carryRatePpm:200000,status:{provisional:true}}');
    h.run("renderMonths(monthView,monthFixture)");
    let output = h.element("monthsBox").innerHTML;
    if (!html.includes("/* month-selection-view:v1 */")) {
      assert.equal(html.includes("monthHistoryMonth"), false, "reject an unmarked partial month-selector rollout");
      assert.match(output, /class="month-detail latest" data-ym="2026-09" open/,
        "support-only release preserves the old latest-month expansion");
      assert.match(output, /<details class="month-history" id="monthHistory">/,
        "support-only release preserves the old folded history");
      assert.match(output, /id="monthHistoryYear"/);
      assert.match(output, /<option value="2026" selected>/);
      assert.match(output, /<option value="2025">/);
      assert.equal(h.run("JSON.stringify(DB)"), original); assert.deepEqual(h.writes(), []);
      return;
    }
    assert.match(output, /<option value="2026-09" selected>/);
    assert.equal((output.match(/<option /g) || []).length, 3);
    assert.equal((output.match(/<select /g) || []).length, 1, "do not stack redundant year and month selectors");
    assert.match(output, /毛收益/); assert.match(output, /<span>费用<b>/); assert.match(output, /净收益/);
    assert.match(output, /本回执含暂估数据/); assert.doesNotMatch(output, /暂计费用/);
    assert.doesNotMatch(output, /<details[^>]*\bopen(?:\s|>)/);
    if (html.includes("function monthlyReturnsTable(")) {
      assert.match(output, /class="month-returns"/);
      assert.doesNotMatch(output, /管理费：逐日|Carry：累计毛收益|净收益＝毛收益－管理费－Carry/,
        "the monthly comparison rollout removes the requested formula explanation");
    } else assert.match(output, /Carry：累计毛收益/);
    assert.doesNotMatch(output, /Carry[^<]*累计净收益/);
    const details = h.element("monthCalculation"); details.dataset.ym = "2026-09"; details.open = true;
    h.run("renderMonths(monthView,monthFixture)");
    assert.match(h.element("monthsBox").innerHTML, /id="monthCalculation" data-ym="2026-09" open/,
      "same-month rerenders preserve the user's explicit expansion");
    const selector = h.element("monthHistoryMonth"); selector.value = "2025-12";
    h.run('setCfg(K.tok, "")');
    await h.emit("body", "change", { target: selector });
    h.run("renderMonths(monthView,monthFixture)");
    output = h.element("monthsBox").innerHTML;
    assert.match(output, /<option value="2025-12" selected>/);
    assert.match(output, /<span>费用<b>/); assert.match(output, /本回执含暂估数据/);
    assert.doesNotMatch(output, /暂计费用/, "receipt-wide provisional status cannot classify a historical month's fee");
    assert.doesNotMatch(output, /<details[^>]*\bopen(?:\s|>)/, "switching month starts with its calculations folded");
    assert.equal(h.run("JSON.stringify(DB)"), original); assert.deepEqual(h.writes(), []);
    h.run('monthView.status.provisional=false;renderMonths(monthView,monthFixture)');
    assert.doesNotMatch(h.element("monthsBox").innerHTML, /本回执含暂估数据/);
    h.run('renderMonths({state:"pending",message:"计算回执待更新"},monthFixture)');
    assert.equal(h.element("monthsBox").innerHTML.includes("1000"), false);
    assert.match(h.element("monthsBox").innerHTML, /计算回执待更新/);
  });

  await t.test("monthly comparison displays fixed period returns and keeps selection read-only", async () => {
    if (!html.includes("function monthlyReturnsTable(")) {
      assert.doesNotMatch(html, /class="month-returns"|月度收益率比较/,
        "reject a partial monthly comparison rollout");
      return;
    }
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    const hasIbReturn = html.includes('/* ib-manager-return:receipt-v1 */');
    const withIb = values => hasIbReturn ? [values[0], "待核对未纳入", ...values.slice(1)] : values;
    const cells = output => {
      const table = output.match(/<div class="month-returns"[^>]*>([\s\S]*?)<\/div>/)?.[1];
      assert.ok(table, "the full-history comparison must be rendered outside the folded calculation");
      const headers = [...table.matchAll(/<th\b[^>]*scope="col"[^>]*>([\s\S]*?)<\/th>/g)].map(match => match[1]);
      assert.equal(headers.length, hasIbReturn ? 5 : 4, "one month column and independent return columns");
      const renamed = html.includes('/* return-display-names:manager-jenny-ib:v1 */');
      assert.match(headers[1], renamed ? /管理方.*TWR/ : /组合毛.*TWR/);
      if (hasIbReturn) {
        assert.match(headers[2], renamed ? /Jenny's IB.*TWR.*管理能力/ : /IB.*TWR.*管理能力/);
        const ibCells = [...table.matchAll(/<td data-return-series="ib"[^>]*>([\s\S]*?)<\/td>/g)];
        assert.ok(ibCells.length);for (const cell of ibCells) assert.doesNotMatch(cell[1], /%|0\.00|pos|neg/);
      }
      assert.match(headers[hasIbReturn ? 3 : 2], /S&amp;P 500.*SPY.*税后含息 TWR/);
      assert.match(headers[hasIbReturn ? 4 : 3], /(?:纳指|纳斯达克)100.*QQQ.*税后含息 TWR/);
      assert.doesNotMatch(table, /出资方|Dietz|CSPX|EQAC/);
      const body = table.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1]; assert.ok(body);
      return [...body.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/g)].map(match => ({
        selected: /aria-current="true"/.test(match[1]),
        month: match[2].match(/<th\b[^>]*>([^<]*)/)?.[1],
        values: [...match[2].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)]
          .map(cell => cell[1].replace(/<[^>]*>/g, ""))
      }));
    };
    const row = (ym, rG, rB, over = {}) => ({
      ym, from: ym + "-01", to: ym + "-28", pnl: 1000, fees: 250, mgmt: 50, carry: 200,
      openT: 100000, closeT: 101000, flowT: 0, averageFeeBase: 100500,
      rG, rD: .8765, rB, rIB: .9876, ib: { twr: .9876 }, excess: 1000, cum: 9000, hwm: 9000, inProgress: false, ...over
    });
    const view = asOf => ({ state: "verified", asOf, managementRatePpm: 20000,
      carryRatePpm: 200000, status: { provisional: false } });
    h.run('setCfg(K.tok, "")');
    const stored = [...h.store];
    h.context.monthFixture = { rows: [
      row("2026-08", -.0125, { spy: .025, qqq: -.0375 }),
      row("2026-09", .015, { spy: -.02, qqq: 0 }, { to: "2026-09-17", inProgress: true }),
      row("2026-07", 0, { spy: -.01, qqq: .03 }, { from: "2026-07-07", to: "2026-07-31" })
    ], twrG: .8888, mwrD: .8765, bench: [
      { k: "spy", name: "SPY", twr: .7777 }, { k: "qqq", name: "QQQ", twr: .6666 }
    ] };
    const fixtureBefore = structuredClone(h.context.monthFixture);
    h.context.monthView = view("2026-09-17");
    h.run("renderMonths(monthView,monthFixture)");
    let output = h.element("monthsBox").innerHTML;
    assert.deepEqual(cells(output), [
      { selected: true, month: "2026年9月", values: withIb(["+1.50%", "-2.00%", "0.00%"]) },
      { selected: false, month: "2026年8月", values: withIb(["-1.25%", "+2.50%", "-3.75%"]) },
      { selected: false, month: "2026年7月", values: withIb(["0.00%", "-1.00%", "+3.00%"]) }
    ], "the table reads each month's rG/rB, not cumulative TWR, Dietz, money profit or an arithmetic delta");
    assert.ok(output.indexOf('class="month-returns"') < output.indexOf('<details'),
      "all return rows stay visible when the calculation details are folded");
    assert.doesNotMatch(output, /管理费：逐日|Carry：累计毛收益|净收益＝毛收益－管理费－Carry/);
    const selector = h.element("monthHistoryMonth"); selector.value = "2026-07";
    await h.emit("body", "change", { target: selector });
    h.run("renderMonths(monthView,monthFixture)");
    const selected = cells(h.element("monthsBox").innerHTML);
    assert.equal(selected.length, 3); assert.equal(selected[2].selected, true);
    assert.deepEqual(selected.map(row => row.values), cells(output).map(row => row.values),
      "changing the calculation month does not filter or recalculate return history");
    assert.equal(h.run("_monthHistoryYm"), "2026-07");
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.deepEqual(h.context.monthFixture, fixtureBefore);

    // Non-finite/missing returns remain missing, including old Europe-only rows.
    const invalid = [undefined, null, NaN, Infinity, -Infinity];
    h.context.monthFixture = { rows: invalid.map((value, index) =>
      row(`2026-0${index + 1}`, value, { spy: value, qqq: value }))
      .concat([row("2026-06", .01, undefined), row("2026-07", -.01, { cspx: .321, eqac: .654 })]),
      bench: [{ k: "cspx", name: "CSPX", twr: .321 }, { k: "eqac", name: "EQAC", twr: .654 }] };
    h.context.monthView = view("2026-07-28");
    h.run("renderMonths(monthView,monthFixture)");
    const unavailable = cells(h.element("monthsBox").innerHTML);
    assert.deepEqual(unavailable[0].values, withIb(["-1.00%", "缺失", "缺失"]));
    assert.deepEqual(unavailable[1].values, withIb(["+1.00%", "缺失", "缺失"]));
    for (const missing of unavailable.slice(2)) assert.deepEqual(missing.values, withIb(["缺失", "缺失", "缺失"]));
    assert.doesNotMatch(h.element("monthsBox").innerHTML.match(/<tbody>[\s\S]*?<\/tbody>/)[0], /NaN|Infinity|32\.10%|65\.40%/);

    for (const count of [1, 36, 120]) {
      const rows = Array.from({ length: count }, (_, index) => {
        const date = new Date(Date.UTC(2016, index, 1)), ym = date.toISOString().slice(0, 7);
        const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
        return row(ym, .01, { spy: .02, qqq: .03 }, { from: ym + (index === 0 ? "-07" : "-01"),
          to: index === count - 1 ? ym + "-17" : last, inProgress: index === count - 1 });
      });
      h.context.monthFixture = { rows: [...rows].reverse(), bench: [] };
      h.context.monthView = view(rows.at(-1).to); h.run('_monthHistoryYm="";renderMonths(monthView,monthFixture)');
      output = h.element("monthsBox").innerHTML;
      assert.equal(cells(output).length, count, `${count} months must all remain visible`);
      assert.equal((output.match(/<option /g) || []).length, count);
      assert.deepEqual(cells(output).map(row => row.month), [...rows].reverse().map(row =>
        `${row.ym.slice(0, 4)}年${Number(row.ym.slice(5))}月`));
      assert.match(output, new RegExp(`月截至 ${rows.at(-1).to.slice(5)}`), "the unfinished month names its actual cutoff");
      assert.match(output, new RegExp(`${rows[0].from.slice(5)} 起`), "the first partial month names its actual start");
      assert.equal((output.match(/月截至 /g) || []).length, 1);
      selector.value = rows[0].ym; await h.emit("body", "change", { target: selector });
      h.run("renderMonths(monthView,monthFixture)");
      assert.equal(cells(h.element("monthsBox").innerHTML).length, count);
      assert.equal(cells(h.element("monthsBox").innerHTML).at(-1).selected, true);
    }
    assert.equal(h.run("JSON.stringify(DB)"), original); assert.deepEqual(h.writes(), []);
    assert.deepEqual([...h.store], stored, "rendering and month selection do not persist or rewrite ledger/source data");
    h.run('renderMonths({state:"pending",message:"计算回执待更新"},monthFixture)');
    assert.doesNotMatch(h.element("monthsBox").innerHTML, /month-returns|<table|\d\.\d{2}%/);
    assert.match(h.element("monthsBox").innerHTML, /计算回执待更新/);
  });

  await t.test("monthly return legend follows actual benchmark selection and clears unavailable labels", async () => {
    if (!html.includes('id="chart3Legend"')) {
      assert.equal(html.includes("chart3Legend"), false, "reject a partial dynamic legend rollout");
      assert.match(html, /各月收益率<\/h3><div class="legend">.*SPY·含息 ETF TWR.*QQQ·含息 ETF TWR/,
        "support-only release explicitly preserves the old static legend");
      return;
    }
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    h.run('globalThis.legendView={state:"verified"};globalThis.legendState={rows:[{ym:"2026-08",rG:.03,rB:{spy:.02,qqq:.01,cspx:.04,eqac:.05}}],bench:[]}');
    for (const [from, to, present, absent] of [[0, 2, /SPY.*QQQ/, /CSPX|EQAC/], [2, 4, /CSPX.*EQAC/, /SPY|QQQ/]]) {
      h.run(`legendState.bench=BENCH_ALL.slice(${from},${to});renderChart3(legendView,legendState)`);
      assert.match(h.element("chart3Legend").innerHTML, present);
      assert.doesNotMatch(h.element("chart3Legend").innerHTML, absent);
    }
    h.run('legendState.bench=[];renderChart3(legendView,legendState)');
    assert.match(h.element("chart3Legend").innerHTML,
      html.includes('/* return-display-names:manager-jenny-ib:v1 */') ? /管理方 TWR/ : /本组合/);
    assert.doesNotMatch(h.element("chart3Legend").innerHTML, /SPY|QQQ|CSPX|EQAC/);
    h.run('renderChart3({state:"pending",message:"计算回执待更新"},legendState)');
    assert.equal(h.element("chart3Legend").innerHTML, "");
    assert.match(h.element("chart3").innerHTML, /计算回执待更新/);
    assert.equal(h.run("JSON.stringify(DB)"), original); assert.deepEqual(h.writes(), []);
  });

  await t.test("a delayed verified benchmark render cannot refill balances after source invalidation", async () => {
    const h = await browserHarness(html, { legacy: true });
    await h.run("pullAll(false)");
    h.run('DAILY.daily.unshift({d:"2026-07-31",schwab:60000,webull:40000,spy:100,qqq:100});Object.assign(DAILY.daily[1],{spy:100,qqq:100});Object.assign(DAILY.daily[2],{spy:110,qqq:105})');
    await h.run("render()");
    if (!html.includes("/* benchmark-account-view:start */")) {
      assert.equal(html.includes("benchmarkInputs"), false, "reject an unmarked partial balance rollout");
      assert.match(h.element("kpis").innerHTML, /等待公开出入金明细/);
      assert.doesNotMatch(h.element("kpis").innerHTML, /<table class="bench-table"/,
        "support-only release retains the old no-balance display, not a guessed balance");
      assert.deepEqual(h.writes(), []);
      return;
    }
    assert.match(h.element("kpis").innerHTML, /<span class="scenario">SPY<\/span>/);
    assert.match(h.element("kpis").innerHTML, /<span class="scenario">QQQ<\/span>/);
    assert.match(h.element("kpis").innerHTML, /未扣应计费/);
    const gate = h.pauseNextRead("digest"), oldRender = h.run("render()");
    await gate.entered;
    h.run("invalidateReceiptSource()");
    await h.run("render()");
    assert.doesNotMatch(h.element("kpis").innerHTML, /<table class="bench-table"/);
    gate.release(); await oldRender;
    assert.doesNotMatch(h.element("kpis").innerHTML, /<table class="bench-table"/);
    assert.match(h.element("kpis").innerHTML, /计算回执待更新/);
    assert.deepEqual(h.writes(), []);
  });

  await t.test("render, connect, refresh and resume never POST/PATCH even with manager credentials", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    await h.run("render()");
    h.run("autosave()");
    await h.run("pullAll(true,{skipShell:true})");
    await h.run('connect("fixture-manager-token")');
    await h.run("manualRefresh()");
    h.document.visibilityState = "hidden";
    await h.emit("document", "visibilitychange");
    h.document.visibilityState = "visible";
    await h.emit("document", "visibilitychange");
    await h.emit("window", "pageshow", { persisted: true });
    await h.emit("window", "online");
    await h.run("render()");
    assert.deepEqual(h.writes(), []);
    assert.equal(h.run("JSON.stringify(DB)"), original);
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.match(h.element("ledgerBar").innerHTML, /只读查看.*编辑已锁定/);
  });

  await t.test("the central GitHub write gate rejects all unreviewed mutations before fetch", async () => {
    const h = await browserHarness(html);
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      await assert.rejects(() => h.run(`ghApi("/gists/fixture-gist",{method:${JSON.stringify(method)},body:"{}"})`));
    }
    await assert.rejects(() => h.run("ghPush()"));
    assert.deepEqual(h.writes(), []);
  });

  await t.test("read refresh cannot overwrite a differing local or cloud ledger", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    const newer = ledger(); newer.updatedAt = "2026-09-02T00:00:00Z"; newer.accounts[0].opening = 61_000;
    h.remote.content = await h.seal(newer); h.remote.revision = "fixture-newer-revision";
    const remoteBefore = h.remote.content;
    await h.run("pullAll(true,{skipShell:true})");
    await h.run("render()");
    assert.equal(h.run("JSON.stringify(DB)"), original);
    assert.equal(h.remote.content, remoteBefore);
    assert.deepEqual(h.writes(), []);
    assert.match(h.element("ledgerBar").innerHTML, /不同|差异|复核/);
  });

  await t.test("a legacy v3 read never rewrites an existing local ledger or creates a new Gist", async () => {
    const h = await browserHarness(html), original = h.store.get("feeConsole.v3.db");
    const legacy = { ...ledger(), v: 3 }; legacy.settings.mgmt = 2.3;
    const envelope = JSON.parse(await h.seal(legacy)); envelope.v = 3;
    h.remote.content = JSON.stringify(envelope); h.remote.revision = "fixture-legacy-revision";
    const cloudBytes = h.remote.content;
    await h.run("pullAll(true,{skipShell:true})");
    assert.equal(h.store.get("feeConsole.v3.db"), original);
    assert.equal(h.remote.content, cloudBytes);
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.deepEqual(h.writes(), []);
  });

  await t.test("an outer-v3/inner-v4 mismatch remains readable-only and cannot unlock an editor", async () => {
    const h = await browserHarness(html);
    const envelope = JSON.parse(h.remote.content); envelope.v = 3;
    h.remote.content = JSON.stringify(envelope);
    await h.run("beginLedgerEdit()");
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.run("EDIT.draft"), null);
    await assert.rejects(() => h.run("ghPush()"));
    assert.deepEqual(h.writes(), []);
  });

  await t.test("a verified baseline permits a subsequent legitimate cloud update without writing", async () => {
    const h = await browserHarness(html);
    await h.run("pullAll(true,{skipShell:true})");
    const newer = ledger(); newer.updatedAt = "2026-09-02T00:00:00Z"; newer.settings.mgmt = 2.3;
    h.remote.content = await h.seal(newer); h.remote.revision = "fixture-legitimate-revision";
    await h.run("pullAll(true,{skipShell:true})");
    await h.run("render()");
    assert.equal(h.run("DB.settings.mgmt"), 2.3,
      "a local ledger still matching its last verified cloud baseline must accept a fresh cloud read");
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.deepEqual(h.writes(), []);
    assert.match(h.element("monthsBox").innerHTML, /计算回执待更新/,
      "new economic input must not reuse the old receipt");
  });

  await t.test("an unreadable saved draft blocks editing and is never overwritten or deleted", async () => {
    const h = await browserHarness(html);
    const broken = '{"enc":true,"v":1,"data":"fixture-invalid-cipher"}';
    h.context.__brokenDraft = broken;
    h.run("setCfg(DRAFT_KEY,__brokenDraft)");
    await h.run("restoreDraft()");
    await h.run("beginLedgerEdit()");
    await h.run("persistDraft()");
    assert.equal(h.run("canEdit()"), false);
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.run("EDIT.draft"), null);
    assert.equal(h.run("cfg(DRAFT_KEY)"), broken,
      "an unknown draft is recoverable evidence, not an empty draft to replace");
    assert.deepEqual(h.writes(), []);
  });

  await t.test("immediate editing waits for delayed draft decryption instead of replacing the old draft", async () => {
    const previous = await browserHarness(html);
    await previous.run("beginLedgerEdit()");
    previous.run("changeDraft(d=>{d.settings.mgmt=2.1;})"); await previous.run("_draftWrite");
    const encryptedDraft = previous.run("cfg(DRAFT_KEY)");
    const h = await browserHarness(html, { stored: new Map(previous.store) });
    h.remote.content = previous.remote.content; h.remote.revision = previous.remote.revision;
    const gate = h.pauseNextDecryption();
    const restoring = h.run("restoreDraft()");
    await gate.entered;
    const beginning = h.run("beginLedgerEdit()");
    await h.settle();
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.run("EDIT.draft"), null, "a second editor cannot appear while restoration is unresolved");
    assert.equal(h.run("cfg(DRAFT_KEY)"), encryptedDraft);
    assert.deepEqual(h.writes(), []);
    gate.release();
    await Promise.all([restoring, beginning]); await h.run("_draftWrite");
    assert.equal(h.run("EDIT.mode"), "editing");
    assert.equal(h.run("EDIT.draft.settings.mgmt"), 2.1);
    assert.equal(h.run("DB.settings.mgmt"), 2);
    assert.deepEqual(h.writes(), []);
  });

  await t.test("real input handlers are inert while locked; unlocked input changes only the draft", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    const input = h.element("sMgmt"); input.value = "3.5";
    await h.emit("body", "input", { target: input });
    assert.equal(h.run("JSON.stringify(DB)"), original);
    assert.equal(h.run("EDIT.draft"), null);
    await h.run("beginLedgerEdit()");
    assert.equal(h.run("EDIT.mode"), "editing");
    input.value = "2.1";
    await h.emit("body", "input", { target: input });
    await h.run("_draftWrite");
    assert.equal(h.run("EDIT.draft.settings.mgmt"), "2.1");
    assert.equal(h.run("JSON.stringify(DB)"), original);
    assert.deepEqual(h.writes(), []);
    const storedDraft = h.run("cfg(DRAFT_KEY)");
    assert.equal(JSON.parse(storedDraft).enc, true);
    assert.doesNotMatch(storedDraft, /Synthetic test owner|fixture-manager-token|"settings"/,
      "local draft persistence must be encrypted, not plaintext economic records");
  });

  await t.test("background locks a real draft; resuming must re-read the remote and preserve a conflict", async () => {
    const h = await browserHarness(html);
    await h.run("beginLedgerEdit()");
    h.run("changeDraft(d=>{d.settings.mgmt=2.1;})");
    await h.run("_draftWrite");
    h.document.visibilityState = "hidden";
    await h.emit("document", "visibilitychange");
    await h.run("_draftWrite");
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.run("EDIT.draft.settings.mgmt"), 2.1);
    h.document.visibilityState = "visible";
    const remote = ledger(); remote.settings.mgmt = 2.3;
    h.remote.content = await h.seal(remote); h.remote.revision = "fixture-new-revision";
    const readCount = h.requests.length;
    await h.run("beginLedgerEdit()");
    assert.ok(h.requests.length > readCount, "resume must perform a fresh cloud read");
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.run("EDIT.draft.settings.mgmt"), 2.1);
    assert.equal(h.run("EDIT.review"), null);
    assert.ok(h.run("_ledgerConflict.length") > 0);
    await h.run("render()");
    assert.match(h.element("ledgerBar").innerHTML, /冲突/);
    assert.deepEqual(h.writes(), []);
  });

  await t.test("cancel and discard UI actions do not modify the committed ledger or cloud", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    await h.run("beginLedgerEdit()");
    h.run("changeDraft(d=>{d.settings.mgmt=2.1;})");
    await h.run("_draftWrite");
    await h.emit("body", "click", { target: h.element("ledgerDiscard") });
    h.element("cfmCancel").onclick();
    assert.equal(h.run("EDIT.draft.settings.mgmt"), 2.1);
    await h.emit("body", "click", { target: h.element("ledgerDiscard") });
    h.element("cfmOk").onclick();
    await h.run("_draftWrite");
    assert.equal(h.run("EDIT.draft"), null);
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.run("JSON.stringify(DB)"), original);
    assert.deepEqual(h.writes(), []);
  });

  await t.test("an empty number in the real form stays invalid rather than writing zero", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    await h.run("beginLedgerEdit()");
    const input = h.element("sMgmt"); input.value = "";
    await h.emit("body", "input", { target: input });
    await h.run("_draftWrite");
    h.run("showLedgerReview()"); h.element("ledgerReason").value = "检查空输入";
    h.run("confirmLedgerReview()");
    assert.equal(h.run("EDIT.draft.settings.mgmt"), "");
    assert.equal(h.run("EDIT.review"), null);
    assert.equal(h.run("JSON.stringify(DB)"), original);
    assert.deepEqual(h.writes(), []);
  });

  await t.test("remote change between review and final save preserves the draft without PATCH", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    await h.run("beginLedgerEdit()");
    h.run("changeDraft(d=>{d.settings.mgmt=2.1;})"); await h.run("_draftWrite");
    h.run("showLedgerReview()"); h.element("ledgerReason").value = "合成冲突检查";
    h.run("confirmLedgerReview()");
    const newer = ledger(); newer.settings.mgmt = 2.3;
    h.remote.content = await h.seal(newer); h.remote.revision = "fixture-concurrent-revision";
    await h.run("_cfmCb()"); await h.run("render()");
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.run("EDIT.draft.settings.mgmt"), 2.1);
    assert.equal(h.run("EDIT.review"), null);
    assert.equal(h.run("JSON.stringify(DB)"), original);
    assert.match(h.element("ledgerBar").innerHTML, /冲突/);
    assert.deepEqual(h.writes(), []);
  });

  await t.test("background during encryption sends no PATCH and can safely resume the preserved draft", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    await h.run("beginLedgerEdit()");
    h.run("changeDraft(d=>{d.settings.mgmt=2.1;})"); await h.run("_draftWrite");
    h.run("showLedgerReview()"); h.element("ledgerReason").value = "合成后台检查";
    h.run("confirmLedgerReview()");
    const gate = h.pauseNextEncryption();
    const saving = h.run("_cfmCb()");
    await gate.entered;
    h.document.visibilityState = "hidden";
    await h.emit("document", "visibilitychange");
    gate.release();
    await saving; await h.run("_draftWrite");
    assert.deepEqual(h.writes(), []);
    assert.equal(h.run("JSON.stringify(DB)"), original);
    assert.equal(h.run("EDIT.draft.settings.mgmt"), 2.1);
    assert.equal(h.run("EDIT.pending"), null,
      "a request that was never sent must not strand the draft in an unrecoverable unknown state");
    h.document.visibilityState = "visible";
    await h.run("beginLedgerEdit()");
    assert.equal(h.run("EDIT.mode"), "editing");
    assert.equal(h.run("EDIT.review"), null);
    assert.deepEqual(h.writes(), []);
  });

  await t.test("one reviewed save yields one PATCH, verified cloud readback and a pending old receipt", async () => {
    const h = await browserHarness(html);
    await h.run("beginLedgerEdit()");
    h.run("changeDraft(d=>{d.settings.mgmt=2.1;})");
    await h.run("_draftWrite");
    h.run("showLedgerReview()");
    h.element("ledgerReason").value = "合成测试更正";
    h.run("confirmLedgerReview()");
    assert.equal(h.run("EDIT.mode"), "review");
    assert.deepEqual(h.writes(), [], "review is not yet a write");
    assert.equal(typeof h.run("_cfmCb"), "function", "the final explicit confirmation must be present");
    await h.run("_cfmCb()");
    await h.run("render()");
    assert.equal(h.writes().length, 1);
    assert.equal(h.writes()[0].method, "PATCH");
    assert.equal(h.run("DB.settings.mgmt"), 2.1);
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.run("EDIT.pending"), null);
    assert.equal(h.run("DB.editAudit.at(-1).reason"), "合成测试更正");
    assert.match(h.element("monthsBox").innerHTML, /计算回执待更新/);
    assert.equal(h.data.daily.length, 2);
  });

  await t.test("lost write acknowledgement enters unknown; checking only GETs and accepts exact readback", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    await h.run("beginLedgerEdit()");
    h.run("changeDraft(d=>{d.settings.mgmt=2.1;})");
    await h.run("_draftWrite");
    h.run("showLedgerReview()"); h.element("ledgerReason").value = "合成网络检查";
    h.run("confirmLedgerReview()"); h.network.loseWriteResponse = true;
    await h.run("_cfmCb()");
    assert.equal(h.run("EDIT.mode"), "unknown");
    assert.equal(h.run("JSON.stringify(DB)"), original, "uncertain write must not be presented as a successful local commit");
    assert.equal(h.writes().length, 1);
    await h.run("checkLedgerOutcome()");
    assert.equal(h.writes().length, 1, "outcome check must never resend the PATCH");
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.run("DB.settings.mgmt"), 2.1);
  });

  await t.test("a successful PATCH with unverifiable readback remains unknown until a clean GET", async () => {
    const h = await browserHarness(html), original = h.run("JSON.stringify(DB)");
    await h.run("beginLedgerEdit()");
    h.run("changeDraft(d=>{d.settings.mgmt=2.1;})"); await h.run("_draftWrite");
    h.run("showLedgerReview()"); h.element("ledgerReason").value = "合成读回检查";
    h.run("confirmLedgerReview()"); h.network.corruptReadbackAfterWrite = true;
    await h.run("_cfmCb()");
    assert.equal(h.run("EDIT.mode"), "unknown");
    assert.equal(h.run("JSON.stringify(DB)"), original);
    await h.run("checkLedgerOutcome()");
    assert.equal(h.run("EDIT.mode"), "unknown");
    assert.equal(h.writes().length, 1);
    h.network.corruptReadbackAfterWrite = false;
    await h.run("checkLedgerOutcome()");
    assert.equal(h.run("EDIT.mode"), "locked");
    assert.equal(h.writes().length, 1);
  });
});

test("raw-v3 source lifecycle never restores stale verified fees after invalidation", async t => {
  const html = fs.readFileSync(uiFile, "utf8");
  const block = extractBlock(html, "/* fee-legacy-policy:start */", "/* fee-legacy-policy:end */");
  if (block === null) {
    // The support PR precedes the index-only PR. Once either marker or lifecycle
    // implementation appears, absence/partial deployment must fail this test.
    assert.equal(/feeLegacyPolicy|_receiptSource|_sourceEpoch/.test(html), false,
      "legacy lifecycle must not exist without the complete shared-policy markers");
    return;
  }
  assert.ok(loadGuard(html));
  for (const name of ["invalidateReceiptSource", "acceptReceiptSource", "ghReadSnapshot", "pullAll", "render"])
    assert.match(html, new RegExp("function " + name + "\\("), "missing lifecycle function " + name);

  const pending = async h => {
    await h.run("render()"); await h.settle();
    assert.match(h.element("monthsBox").innerHTML, /计算回执待更新/);
    assert.match(h.element("balBox").innerHTML, /计算回执待更新/);
    assert.doesNotMatch(h.element("balBox").innerHTML, /应付费用|累计管理费/,
      "pending status must hide the last verified fee figures");
    assert.deepEqual(h.writes(), []);
  };
  const verified = async h => {
    await h.run("render()"); await h.settle();
    assert.equal(h.run('_receiptSource.state'), "verified");
    assert.doesNotMatch(h.element("monthsBox").innerHTML, /计算回执待更新/);
    assert.match(h.element("balBox").innerHTML, /应付费用/);
    assert.deepEqual(h.writes(), []);
  };
  const ready = async () => {
    const h = await browserHarness(html, { legacy: true });
    await h.run("pullAll(true,{skipShell:true})"); await verified(h);
    return h;
  };

  await t.test("cached raw v3 is pending until a real synthetic source read and never becomes an editable v4 source", async () => {
    const h = await browserHarness(html, { legacy: true }), rawBefore = h.store.get("feeConsole.v3.db"), cloudBefore = h.remote.content;
    await pending(h);
    assert.equal(h.run("DB.v"), 4, "only the read-only display projection has v4 shape");
    await h.run("pullAll(true,{skipShell:true})"); await verified(h);
    assert.equal(h.run("DB.fees.length"), 0);
    assert.equal(h.store.get("feeConsole.v3.db"), rawBefore);
    await h.run("beginLedgerEdit()");
    assert.equal(h.run("EDIT.mode"), "locked"); assert.equal(h.run("EDIT.draft"), null);
    await assert.rejects(() => h.run("ghPush()"));
    assert.equal(h.remote.content, cloudBefore); assert.deepEqual(h.writes(), []);
  });

  await t.test("source HTTP failure and missing source file hide previous fees while preserving raw records", async () => {
    for (const flag of ["failGistRead", "missingGistFile"]) {
      const h = await ready(), before = h.store.get("feeConsole.v3.db");
      h.network[flag] = true;
      await h.run("pullAll(true,{skipShell:true})"); await pending(h);
      assert.equal(h.run("_receiptSource.state"), "unverified");
      assert.equal(h.store.get("feeConsole.v3.db"), before);
      h.network[flag] = false;
      await h.run("pullAll(true,{skipShell:true})"); await verified(h);
    }
  });

  await t.test("daily failure or invalid daily shape cannot validate old fee results using a new source read", async () => {
    for (const flag of ["failDaily", "invalidDaily"]) {
      const h = await ready(); h.network[flag] = true;
      await h.run("pullAll(true,{skipShell:true})"); await pending(h);
      assert.equal(h.run("_receiptSource.state"), "unverified");
      h.network[flag] = false;
      await h.run("pullAll(true,{skipShell:true})"); await verified(h);
    }
  });

  await t.test("a now-nonempty expense or new unknown field fails before the old projection can be reused", async () => {
    for (const mutate of [raw => { raw.fees[0].amount = 25; }, raw => { raw.fees[0].amount = "25.00"; },
      raw => { raw.fees[0].unknown = true; }, raw => { raw.fees[0].deduct = "true"; }]) {
      const h = await ready(), before = h.store.get("feeConsole.v3.db"), changed = legacyLedger(); mutate(changed);
      h.remote.content = await h.seal(changed, 3); h.remote.revision = "fixture-changed-legacy";
      await h.run("pullAll(true,{skipShell:true})"); await pending(h);
      assert.equal(h.store.get("feeConsole.v3.db"), before);
      assert.equal(h.run("_receiptSource.state"), "unverified");
    }
  });

  await t.test("same plaintext with new encrypted envelope bytes invalidates the old source-bound receipt", async () => {
    const h = await ready(); h.remote.content = await h.seal(legacyLedger(), 3);
    h.remote.revision = "fixture-reencrypted-source";
    await h.run("pullAll(true,{skipShell:true})"); await pending(h);
    assert.equal(h.run("_receiptSource.state"), "verified", "a readable source is not proof that its old receipt matches");
  });

  await t.test("manual refresh failure keeps old fee results hidden", async () => {
    const h = await ready(); h.network.failDaily = true;
    await h.run("manualRefresh()"); await pending(h);
    assert.equal(h.run("_manualRefreshing"), false);
    assert.equal(h.element("btnRefresh").disabled, false);
  });

  await t.test("an older successful source response cannot refill fees after a newer refresh failed", async () => {
    const h = await ready(), gate = h.pauseNextRead("gist");
    const older = h.run("pullAll(true,{skipShell:true})"); await gate.entered;
    h.network.failGistRead = true;
    await h.run("pullAll(true,{skipShell:true})"); await pending(h);
    gate.release(); await older; await pending(h);
    assert.equal(h.run("_receiptSource.state"), "unverified");
  });

  await t.test("an older failing source response cannot clear a newer successful refresh", async () => {
    const h = await ready(), original = h.remote.content;
    h.remote.content = "fixture-invalid-envelope";
    const gate = h.pauseNextRead("gist"), older = h.run("pullAll(true,{skipShell:true})"); await gate.entered;
    h.remote.content = original;
    await h.run("pullAll(true,{skipShell:true})"); await verified(h);
    gate.release(); await older; await verified(h);
  });

  await t.test("an older daily response cannot revive fees after a newer daily failure", async () => {
    const h = await ready(), gate = h.pauseNextRead("daily");
    const older = h.run("pullAll(true,{skipShell:true})"); await gate.entered;
    h.network.failDaily = true;
    await h.run("pullAll(true,{skipShell:true})"); await pending(h);
    gate.release(); await older; await pending(h);
  });

  await t.test("a delayed verified render cannot overwrite a newer pending render", async () => {
    const h = await ready(), gate = h.pauseNextRead("digest");
    const older = h.run("render()"); await gate.entered;
    h.network.failGistRead = true;
    await h.run("pullAll(true,{skipShell:true})"); await pending(h);
    gate.release(); await older; await pending(h);
  });

  await t.test("Gist or key change during a source read rejects its stale result without changing the new identity", async () => {
    for (const field of ["gid", "key"]) {
      const h = await ready(), gate = h.pauseNextRead("gist");
      const older = h.run("pullAll(true,{skipShell:true})"); await gate.entered;
      h.run(`setCfg(K.${field},"fixture-changed-identity")`);
      gate.release(); await older; await pending(h);
      assert.equal(h.run(`cfg(K.${field})`), "fixture-changed-identity");
      assert.equal(h.run("_receiptSource.state"), "unverified");
    }
  });

  await t.test("removing all source access and switching storage identity hide fees even without a successful next read", async () => {
    const h = await ready();
    h.run('setCfg(K.gid,"");setCfg(K.key,"");setCfg(K.tok,"")');
    await h.run("pullAll(true,{skipShell:true})"); await pending(h);
    const switched = await ready(); switched.network.failGistRead = true;
    switched.run('setCfg(K.gid,"fixture-gist-switched")');
    await switched.emit("window", "storage", { key: "feeConsole.gh.gist" });
    await pending(switched);
    assert.equal(switched.run("EDIT.mode"), "locked");
  });

  await t.test("background and pagehide invalidate the source; resume needs a fresh successful read", async () => {
    const h = await ready(); h.document.visibilityState = "hidden";
    await h.emit("document", "visibilitychange"); await pending(h);
    h.document.visibilityState = "visible"; h.network.failGistRead = true;
    await h.emit("document", "visibilitychange"); await pending(h);
    h.network.failGistRead = false;
    await h.run("pullAll(true,{skipShell:true})"); await verified(h);
    await h.emit("window", "pagehide"); await pending(h);
  });
});

// paid-list:v1 (owner request 2026-12-30) — the whole page, from the sealed ledger to the card: a payment dated after the statement.
for (const viewer of [false, true]) test(`a payment made after the statement is listed as waiting and taken off the month-end estimate (${viewer ? "read-only link" : "manager"})`, async () => {
  const html = fs.readFileSync(uiFile, "utf8");
  const h = await browserHarness(html, viewer ? { hash: "#gid=fixture-gist&k=" + Buffer.alloc(32, 7).toString("base64url") } : {});
  h.context.Date = class extends Date { constructor(...args) { super(...(args.length ? args : ["2026-08-05T04:00:00Z"])); } static now() { return Date.parse("2026-08-05T04:00:00Z"); } };
  const read = id => h.element(id).innerHTML.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), amount = (id, label) => Number(new RegExp(label + " (−?)\\$([\\d,.]+)").exec(read(id))[2].replace(/,/g, ""));
  await h.run("pullAll(true,{skipShell:true})"); await h.run("render()"); await h.settle();
  assert.equal(h.run("isMgr()"), !viewer); assert.equal(h.run("_receiptSource.state"), "verified");
  assert.match(h.element("balBox").innerHTML, /<div class="line"><span>减：已付款<\/span><span>−\$0\.00<\/span><\/div>/, "no payment: the plain line"); assert.doesNotMatch(read("balForecast"), /待计入/);
  const due = amount("balBox", "应付费用"), end = amount("balForecast", "2026-08-31 应付约");
  h.remote.content = await h.seal({ ...h.committed, fees: [{ id: "later-payment", type: "pay", date: "2026-08-05", amount: 100, ccy: "USD", fx: "", note: "synthetic later payment" }] });
  await h.run("pullAll(true,{skipShell:true})"); await h.run("render()"); await h.settle();
  assert.equal(h.run("_receiptSource.state"), "verified"); assert.equal(h.run("DB.fees.length"), 1);
  assert.match(read("balBox"), /减：已付款 明细 −\$0\.00 2026-08-05 待计入 \$100\.00 synthetic later payment 应付费用 \$[\d,.]+ 另有 1 笔 \$100\.00 待计入，下次更新后扣减$/);
  assert.equal(amount("balBox", "应付费用"), due, "the verified figure itself does not move");
  assert.match(read("balForecast"), /减：待计入的付款 −\$100 2026-08-31 应付约/); assert.ok(Math.abs(end - amount("balForecast", "2026-08-31 应付约") - 100) <= 1);
  assert.ok(read("briefBox").includes("持平到月底约 " + /应付约 (\S+)/.exec(read("balForecast"))[1]), "the brief states the same month-end figure");
  assert.deepEqual(h.writes(), []);
});

test("receipt refresh distinguishes real in-flight reads from final validation failures", async t => {
  const html = fs.readFileSync(uiFile, "utf8");
  if (!html.includes("/* fee-receipt-loading:v1 */")) {
    // The test-only maintenance PR must land before its separate index-only PR.
    assert.doesNotMatch(html, /source\.state===\"loading\"|feeView\.state===\"loading\"/,
      "reject an unmarked partial loading-state rollout");
    return;
  }
  const fixture = async (legacy = true, sourceHtml = html) => {
    const h = await browserHarness(sourceHtml, { legacy });
    h.context.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : ["2026-08-03T04:00:00Z"])); }
      static now() { return Date.parse("2026-08-03T04:00:00Z"); }
    };
    return h;
  };
  const noRedPaint = h => assert.equal(h.paints.some(p => p.id === "gateBox" && /class="gate"|数据待复核/.test(p.html)), false,
    "no intermediate DOM paint may mislabel an in-flight read as a failed validation");
  const loading = async h => {
    await h.settle();
    assert.match(h.element("gateBox").innerHTML, /role="status".*正在读取并核验/);
    assert.match(h.element("balBox").innerHTML, /正在读取并核验/);
    assert.doesNotMatch(h.element("balBox").innerHTML, /应付费用|累计管理费|\$[\d,]+/,
      "loading never preserves payable figures from a previous receipt");
    assert.doesNotMatch(h.element("monthsBox").innerHTML, /管理费|Carry|\$[\d,]+/);
    noRedPaint(h);
  };
  const complete = async h => {
    await h.run("render()"); await h.settle();
    assert.equal(h.element("gateBox").innerHTML, "");
    assert.match(h.element("balBox").innerHTML, /应付费用/);
    assert.doesNotMatch(h.element("balBox").innerHTML, /正在读取并核验|计算回执待更新/);
    assert.deepEqual(h.writes(), []);
  };
  const failure = async h => {
    await h.run("render()"); await h.settle();
    assert.match(h.element("gateBox").innerHTML, /数据待复核.*暂不给出可付款金额/);
    assert.match(h.element("balBox").innerHTML, /计算回执待更新/);
    assert.doesNotMatch(h.element("balBox").innerHTML, /应付费用|累计管理费|\$[\d,]+/);
    assert.doesNotMatch(h.element("gateBox").innerHTML, /正在读取并核验/);
    assert.deepEqual(h.writes(), []);
  };
  const ready = async () => {
    const h = await fixture(); await h.run("pullAll(true,{skipShell:true})"); await complete(h);
    h.paints.length = 0;
    return h;
  };

  await t.test("the prior unverified-during-read behavior reproduces the observed red flash", async () => {
    const priorBehavior = html.replace('state:loading?"loading":"unverified"', 'state:"unverified"');
    assert.notEqual(priorBehavior, html, "the mutation must actually restore the former read-start behavior");
    const h = await fixture(true, priorBehavior), daily = h.pauseNextRead("daily");
    const refresh = h.run("pullAll(true,{skipShell:true})");
    await daily.entered; await h.settle();
    assert.throws(() => noRedPaint(h), /intermediate DOM paint/,
      "the no-red-paint check must detect the known regression rather than pass vacuously");
    daily.release(); await refresh; await complete(h);
  });

  for (const legacy of [false, true]) await t.test(`${legacy ? "raw-v3" : "native-v4"} startup stays neutral through delayed data, source and receipt verification`, async () => {
    const h = await fixture(legacy), before = h.store.get("feeConsole.v3.db"), original = h.remote.content;
    const daily = h.pauseNextRead("daily"), gist = h.pauseNextRead("gist");
    // Execute the production startup ordering, including its initial render.
    const startup = h.run("render();setSync('');pullAll(true,{skipShell:true})");
    await daily.entered; await loading(h);
    daily.release(); await gist.entered; await loading(h);
    const digest = h.pauseNextRead("digest"); gist.release(); await digest.entered; await loading(h);
    digest.release(); await startup; await complete(h); noRedPaint(h);
    assert.equal(h.store.get("feeConsole.v3.db"), before);
    assert.equal(h.remote.content, original); assert.equal(h.run("EDIT.mode"), "locked");
  });

  await t.test("manual refresh immediately removes old fees, shows neutral loading, then restores only a validated receipt", async () => {
    const h = await ready(), before = h.store.get("feeConsole.v3.db");
    const daily = h.pauseNextRead("daily"), gist = h.pauseNextRead("gist"), refresh = h.run("manualRefresh()");
    await daily.entered; await loading(h); assert.equal(h.element("btnRefresh").disabled, true);
    daily.release(); await gist.entered; await loading(h);
    gist.release(); await refresh; await complete(h); noRedPaint(h);
    assert.equal(h.element("btnRefresh").disabled, false);
    assert.equal(h.store.get("feeConsole.v3.db"), before);
  });

  await t.test("a manager-link connection uses loading and a rejected empty-token request does not get stuck there", async () => {
    const h = await fixture(), daily = h.pauseNextRead("daily");
    const connect = h.run('render();setSync("");connect("fixture-manager-token")');
    await daily.entered; await loading(h); daily.release(); await connect; await complete(h); noRedPaint(h);
    await h.run('connect("")'); await failure(h);
    assert.notEqual(h.run("_receiptSource.state"), "loading");
  });

  await t.test("a cold manager launch keeps the token through one transient probe failure and recovers without red error paint", async () => {
    const key = Buffer.alloc(32, 7).toString("base64url");
    const h = await browserHarness(html, { manager: true,
      hash: `#tok=fixture-manager-token&gid=fixture-gist&k=${key}` });
    h.context.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : ["2026-08-03T04:00:00Z"])); }
      static now() { return Date.parse("2026-08-03T04:00:00Z"); }
    };
    h.network.failTokenProbeOnce = true;
    const startup = h.run("startInitialRead()");
    await h.settle(); await loading(h);
    assert.equal(h.store.get("feeConsole.gh.token"), "fixture-manager-token",
      "a network error must not be mislabeled as an invalid manager token");
    await h.runTimers(); await startup; await complete(h); noRedPaint(h);
  });

  await t.test("an old shared entry with a revoked token falls back to verified anonymous read-only access", async () => {
    const key = Buffer.alloc(32, 7).toString("base64url");
    const h = await browserHarness(html, { manager: true,
      hash: `#tok=revoked-manager-token&gid=fixture-gist&k=${key}` });
    h.context.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : ["2026-08-03T04:00:00Z"])); }
      static now() { return Date.parse("2026-08-03T04:00:00Z"); }
    };
    h.network.rejectTokenProbe = true;
    await h.run("startInitialRead()"); await complete(h); noRedPaint(h);
    assert.equal(h.store.has("feeConsole.gh.token"), false);
    assert.equal(h.run("isMgr()"), false);
    const gistReads = h.requests.filter(request => request.url.endsWith("/gists/fixture-gist"));
    assert.equal(gistReads.length, 1);
    assert.equal(gistReads[0].authorized, false, "fallback must never resend the revoked token");
  });

  await t.test("foreground and online events during cold start coalesce behind the in-flight read", async () => {
    const key = Buffer.alloc(32, 7).toString("base64url");
    const h = await browserHarness(html, { manager: true,
      hash: `#tok=fixture-manager-token&gid=fixture-gist&k=${key}` });
    h.context.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : ["2026-08-03T04:00:00Z"])); }
      static now() { return Date.parse("2026-08-03T04:00:00Z"); }
    };
    // Distinguish the new independent presentation preload from the ledger
    // initialization. Both must coalesce; neither is a second ledger pull.
    h.run("this.syntheticRatioReads=0;if(typeof readCurrentRatioSnapshot==='function'){const original=readCurrentRatioSnapshot;readCurrentRatioSnapshot=(...args)=>{this.syntheticRatioReads++;return original(...args);};}");
    const daily = h.pauseNextRead("daily"), startup = h.run("startInitialRead()");
    await daily.entered; await loading(h);
    const foreground = h.run("requestAutomaticPull()"), online = h.run("requestAutomaticPull()");
    daily.release(); await Promise.all([startup, foreground, online]);
    await complete(h); noRedPaint(h);
    assert.equal(h.requests.filter(request => request.url.endsWith("/gists/fixture-gist")).length, 1+h.context.syntheticRatioReads,
      "startup lifecycle events must not cancel or duplicate the verified Gist read");
    assert.ok(h.context.syntheticRatioReads<=1,"at most one independent ratio preload");
  });

  await t.test("final source failure and a mismatched receipt remain red and fail closed, then recover on a fresh read", async () => {
    for (const fail of [h => { h.network.failGistRead = true; }, h => { h.data.feeCalculationReceipt.receiptId = "a".repeat(64); }]) {
      const h = await ready(), before = h.store.get("feeConsole.v3.db"), originalReceipt = structuredClone(h.data.feeCalculationReceipt);
      fail(h);
      const daily = h.pauseNextRead("daily"), refresh = h.run("pullAll(true,{skipShell:true})");
      await daily.entered; await loading(h); daily.release(); await refresh; await failure(h);
      assert.equal(h.store.get("feeConsole.v3.db"), before);
      h.network.failGistRead = false; h.data.feeCalculationReceipt = originalReceipt;
      h.paints.length = 0; await h.run("pullAll(true,{skipShell:true})"); await complete(h); noRedPaint(h);
    }
  });

  await t.test("daily fetch failure, missing access and manual-refresh failure exit loading instead of hiding the error", async () => {
    for (const setup of [h => { h.network.failDaily = true; }, h => { h.run('setCfg(K.gid,"");setCfg(K.key,"");setCfg(K.tok,"")'); }]) {
      const h = await ready(); setup(h);
      await h.run("pullAll(true,{skipShell:true})"); await failure(h);
      assert.notEqual(h.run("_receiptSource.state"), "loading");
    }
    const h = await ready(); h.network.failDaily = true;
    await h.run("manualRefresh()"); await failure(h);
    assert.equal(h.element("btnRefresh").disabled, false);
  });

  await t.test("an older success cannot overwrite a newer refresh failure or leave a misleading loading state", async () => {
    const h = await ready(), gist = h.pauseNextRead("gist"), older = h.run("pullAll(true,{skipShell:true})");
    await gist.entered; await loading(h);
    h.network.failGistRead = true;
    await h.run("pullAll(true,{skipShell:true})"); await failure(h);
    gist.release(); await older; await failure(h);
  });

  await t.test("an older failed source cannot flash red after a newer successful refresh", async () => {
    const h = await ready(), original = h.remote.content; h.remote.content = "invalid-fixture-envelope";
    const gist = h.pauseNextRead("gist"), older = h.run("pullAll(true,{skipShell:true})");
    await gist.entered; await loading(h);
    h.remote.content = original;
    await h.run("pullAll(true,{skipShell:true})"); await complete(h);
    gist.release(); await older; await complete(h); noRedPaint(h);
  });

  await t.test("pagehide invalidation still hides fees and resume displays loading only until a real successful read", async () => {
    const h = await ready(); await h.emit("window", "pagehide"); await failure(h);
    h.paints.length = 0;
    const gist = h.pauseNextRead("gist"), resume = h.emit("window", "pageshow", { persisted: true });
    await gist.entered; await loading(h); gist.release(); await resume;
    // Browser events intentionally do not await their async read callback.
    // setImmediate-only spins can exhaust 100 iterations before native crypto
    // returns on a busy CI runner. Yield real time, bounded to about one second;
    // the unchanged assertion below still requires an actual verified receipt.
    for (let i = 0; i < 100 && h.run('_receiptSource.state === "loading"'); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
      await h.settle();
    }
    assert.equal(h.run("_receiptSource.state"), "verified");
    await complete(h); noRedPaint(h);
  });
});

test('independent startup downloads overlap while source and owner acceptance still wait',async()=>{
 const page=performanceCandidate(),h=await browserHarness(page,{manager:true});
 const gates=['shell','daily','gist','user'].map(kind=>h.pauseNextRead(kind));
 const pending=h.run('pullAll(true)');
 await Promise.all(gates.map(g=>g.entered));
 assert.equal(h.run('_receiptSource.state'),'loading');assert.equal(h.run('ratioAuthorized()'),false);
 assert.equal(h.run('_managerCapability.state'),'unverified');assert.deepEqual(h.writes(),[]);
 gates[3].release();gates[2].release();await h.settle();
 assert.equal(h.run('_receiptSource.state'),'loading');assert.equal(h.run('ratioAuthorized()'),false);
 gates[0].release();await h.settle();assert.equal(h.run('_receiptSource.state'),'loading');
 gates[1].release();await pending;
 assert.equal(h.run('_receiptSource.state'),'verified');assert.equal(h.run('ratioAuthorized()'),true);
 assert.equal(h.requests.filter(r=>r.url==='https://api.github.com/user').length,1);
 assert.equal(h.requests.filter(r=>r.url.endsWith('/gists/fixture-gist')).length,2,'one ledger read plus the existing authorized ratio preload');
 assert.deepEqual(h.writes(),[]);
});
test('parallel read failure, shell update or identity mismatch never unlocks private ratio',async t=>{
 for(const kind of ['failDaily','failGistRead','failUser','wrongOwner','changedShell'])await t.test(kind,async()=>{
  const h=await browserHarness(performanceCandidate(),{manager:true});h.network[kind]=true;
  await h.run('pullAll(true)');await h.settle();
  assert.equal(h.run('ratioAuthorized()'),false);assert.deepEqual(h.writes(),[]);
  if(kind!=='changedShell')assert.notEqual(h.run('_receiptSource.state+"/"+_managerCapability.state'),'verified/verified');
 });
});
test('stale parallel reads cannot commit after source changes and cannot extend owner proof lifetime',async t=>{
 await t.test('source switch',async()=>{
  const h=await browserHarness(performanceCandidate(),{manager:true}),gate=h.pauseNextRead('daily');
  const pending=h.run('pullAll(true,{skipShell:true})');await gate.entered;
  h.run('invalidateReceiptSource()');gate.release();await pending;await h.settle();
  assert.equal(h.run('_receiptSource.state'),'unverified');assert.equal(h.run('ratioAuthorized()'),false);assert.deepEqual(h.writes(),[]);
 });
 for(const age of [-1,600001])await t.test('proof age '+age,async()=>{
  const h=await browserHarness(performanceCandidate(),{manager:true}),gate=h.pauseNextRead('gist');
  let now=Date.now();h.context.Date=class extends Date{static now(){return now;}};
  const pending=h.run('pullAll(true,{skipShell:true})');await gate.entered;await h.settle();now+=age;gate.release();await pending;
  assert.equal(h.run('ratioAuthorized()'),false);assert.deepEqual(h.writes(),[]);
 });
});

test('a deployed shell release reloads old windows and preserves their access fragment',async t=>{
 const fixture=JSON.parse(fs.readFileSync(path.join(root,'scripts/fixtures/fee-ratio-six-allocation-ui.json'),'utf8'));
 let page=priorAggregateUi(fs.readFileSync(uiFile,'utf8')),sha=s=>crypto.createHash('sha256').update(s).digest('hex');
 if(sha(page)===fixture.releasePriorSha256)for(const r of fixture.releaseRegions){assert.equal(page.split(r.prior).length,2);page=page.replace(r.prior,()=>r.next);}
 if(sha(page)===fixture.notesPriorSha256)for(const r of fixture.notesRegions){assert.equal(page.split(r.prior).length,2);page=page.replace(r.prior,()=>r.next);}
 if(sha(page)===fixture.assetNotesPriorSha256)for(const r of fixture.assetNotesRegions){assert.equal(page.split(r.prior).length,2);page=page.replace(r.prior,()=>r.next);}
 assert.equal(sha(page),fixture.assetNotesNextSha256);
 let prior=page;for(const r of [...fixture.assetNotesRegions].reverse()){assert.equal(prior.split(r.next).length,2);prior=prior.replace(r.next,()=>r.prior);}
 assert.equal(sha(prior),fixture.assetNotesPriorSha256);
 assert.notEqual(/name="fee-console-build" content="([^"]+)"/.exec(page)[1],/name="fee-console-build" content="([^"]+)"/.exec(prior)[1]);
 for(const call of ['ensureLatestShell()','manualRefresh()'])for(const next of [false,true])await t.test(call+' / '+(next?'new release':'unchanged release'),async()=>{
  const h=await browserHarness(prior,{manager:true}),fragment='#synthetic-access-fragment';let reloads=0,target='';
  h.context.location.href='https://fixture.invalid/fee-console/?view=1'+fragment;h.context.location.hash=fragment;
  h.context.location.reload=()=>{reloads++;};h.context.history.replaceState=(a,b,url)=>{target=url;};h.network.remoteHtml=next?page:prior;
  await h.run(call);assert.equal(reloads,next?1:0);assert.deepEqual(h.writes(),[]);
  if(next){assert.ok(target.includes('_shell=4.9.39'));assert.ok(target.endsWith(fragment));assert.ok(target.includes('view=1'));}
 });
 await t.test('an unsaved draft still prevents an automatic reload',async()=>{
  const h=await browserHarness(prior,{manager:true});let reloads=0;h.context.location.reload=()=>{reloads++;};h.network.remoteHtml=page;
  h.run('EDIT.draft={synthetic:true}');await h.run('ensureLatestShell()');assert.equal(reloads,0);assert.deepEqual(h.writes(),[]);
 });
});
