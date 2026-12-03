// Read-only acquisition of one encrypted secret Gist by its exact ID.
// No credential lookup, decryption, source write, logging, or automatic execution.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const OWNER = "huanwujoy-crypto";
const FILE = "fee-console-db.json";
const MAX_BODY = 2 * 1024 * 1024;
const MAX_FILE = 1024 * 1024;
const snapshotCapabilities = new WeakMap();
const CODES = new Set([
  "SOURCE_LOCATOR", "SOURCE_OPTIONS", "SOURCE_AUTH_CONFIG", "SOURCE_AUTH",
  "SOURCE_NETWORK", "SOURCE_TIMEOUT",
  "SOURCE_HTTP", "SOURCE_FORBIDDEN", "SOURCE_REDIRECT", "SOURCE_RESPONSE",
  "SOURCE_IDENTITY", "SOURCE_TRUNCATED", "SOURCE_FILE", "SOURCE_ENVELOPE",
  "SOURCE_REVISION", "SOURCE_ETAG", "SOURCE_CHANGED", "SOURCE_STORAGE", "SOURCE_CLOSED",
]);
const diagnosticFailures = new WeakMap();
export const ECONOMIC_SOURCE_DIAGNOSTIC_CODES = Object.freeze([
  'UNKNOWN', ...CODES,
  'PAIR_REVISION', 'PAIR_BYTES', 'PAIR_ETAG', 'PAIR_MULTIPLE',
  'FROZEN_REVISION', 'FROZEN_BYTES', 'FROZEN_ETAG', 'FROZEN_MULTIPLE',
  'LOCAL_DIRECTORY', 'LOCAL_FILE', 'LOCAL_MODE', 'LOCAL_BYTES', 'LOCAL_IO',
]);
const DIAGNOSTIC_CODES = new Set(ECONOMIC_SOURCE_DIAGNOSTIC_CODES);
// Identity-only lookup: never inspect a caller's properties, prototype, or text.
// Public SourceFetchError construction does not confer diagnostic provenance.
export const economicSourceDiagnosticCode = error => diagnosticFailures.get(error) || 'UNKNOWN';

export class SourceFetchError extends Error {
  constructor(code) {
    const safe = CODES.has(code) ? code : "SOURCE_RESPONSE";
    super(safe);
    this.name = "SourceFetchError";
    this.code = safe;
  }
}
const sourceError = (code, diagnostic = code) => {
  const error = new SourceFetchError(code);
  diagnosticFailures.set(error, DIAGNOSTIC_CODES.has(diagnostic) ? diagnostic : 'UNKNOWN');
  return error;
};
const fail = (code, diagnostic = code) => { throw sourceError(code, diagnostic); };
const storageDiagnostic = error => {
  const diagnostic = economicSourceDiagnosticCode(error);
  return diagnostic === 'UNKNOWN' ? 'LOCAL_IO' : diagnostic;
};
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const sourceFailureCode = error => error instanceof SourceFetchError && CODES.has(error.code)
  ? error.code : "SOURCE_RESPONSE";

// Factory identity only: no duck typing, caller getters or proxy traps. This
// does not replace checkCurrent or establish that a closed instance is usable.
export const verifyEconomicSnapshot = snapshot => snapshotCapabilities.has(snapshot);
// Private-runtime ciphertext access for an adapter that already holds this
// exact factory instance. Requires a successful real checkCurrent first.
export function readEconomicSnapshotBytes(snapshot) {
  const capability = snapshotCapabilities.get(snapshot);
  if (!capability) fail('SOURCE_OPTIONS');
  return capability.readBytes();
}

async function readBody(response) {
  if (!response.body || typeof response.body.getReader !== "function") fail("SOURCE_RESPONSE");
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_BODY) fail("SOURCE_RESPONSE");
      chunks.push(Buffer.from(next.value));
    }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
    catch { fail("SOURCE_RESPONSE"); }
  } finally {
    // Do not wait indefinitely for an uncooperative stream to acknowledge cancel.
    Promise.resolve(reader.cancel()).catch(() => {});
    reader.releaseLock();
  }
}

function inspect(body, response, id) {
  if (!object(body) || body.id !== id || !object(body.owner)
      || body.owner.login !== OWNER || body.public !== false) fail("SOURCE_IDENTITY");
  if (body.truncated !== false) fail("SOURCE_TRUNCATED");
  const file = object(body.files) && Object.hasOwn(body.files, FILE) ? body.files[FILE] : null;
  if (!object(file) || file.filename !== FILE || typeof file.content !== "string") fail("SOURCE_FILE");
  if (file.truncated !== false) fail("SOURCE_TRUNCATED");
  const bytes = Buffer.from(file.content, "utf8");
  if (bytes.length === 0 || bytes.length > MAX_FILE || file.size !== bytes.length) fail("SOURCE_FILE");
  let envelope;
  try { envelope = JSON.parse(file.content); } catch { fail("SOURCE_ENVELOPE"); }
  if (!object(envelope) || Object.keys(envelope).sort().join(",") !== "data,enc,v"
      || envelope.enc !== true || ![3, 4].includes(envelope.v)
      || typeof envelope.data !== "string" || envelope.data.length % 4 !== 0
      || !/^[A-Za-z0-9+/]*={0,2}$/.test(envelope.data)) {
    fail("SOURCE_ENVELOPE");
  }
  // After the shape check, this is a flat object with only primitive values and
  // base64 data. Count its decoded key tokens so JSON.parse cannot hide duplicates.
  let keyTokens;
  try { keyTokens = [...file.content.matchAll(/"((?:\\.|[^"\\])*)"\s*:/g)].map(match => JSON.parse(`"${match[1]}"`)); }
  catch { fail("SOURCE_ENVELOPE"); }
  if (keyTokens.length !== 3 || new Set(keyTokens).size !== 3) fail("SOURCE_ENVELOPE");
  const sealed = Buffer.from(envelope.data, "base64");
  if (sealed.length < 29 || sealed.toString("base64") !== envelope.data) fail("SOURCE_ENVELOPE");
  const revision = body.history?.[0]?.version;
  if (typeof revision !== "string" || !/^[a-f0-9]{40,64}$/i.test(revision)) fail("SOURCE_REVISION");
  const etag = response.headers.get("etag");
  if (typeof etag !== "string" || !/^(?:W\/)?"[^"\x00-\x20\x7f]{1,512}"$/.test(etag)) fail("SOURCE_ETAG");
  const recipient = body.files['fee-console-ratio-recipient.json'];
  // Optional public-key metadata is not part of fee availability. Only the
  // explicit ratio operation insists on a present, stable, exact registration.
  const managerRecipientRaw = object(recipient) && recipient.filename === 'fee-console-ratio-recipient.json'
    && recipient.truncated === false && typeof recipient.content === 'string'
    && Buffer.byteLength(recipient.content) <= 4096 && recipient.size === Buffer.byteLength(recipient.content)
    ? recipient.content : null;
  const fund = body.files['fee-console-fund.json'];
  // Existing private fund file only; never follow raw_url or accept another Gist.
  // Invalid/absent optional data cannot grant a transfer identity exception.
  const fundProfileRaw=object(fund)&&fund.filename==='fee-console-fund.json'&&fund.truncated===false
    &&typeof fund.content==='string'&&Buffer.byteLength(fund.content)<=MAX_FILE
    &&fund.size===Buffer.byteLength(fund.content)?fund.content:null;
  return { bytes, revision, etag, envelopeVersion: envelope.v, managerRecipientRaw, fundProfileRaw };
}

async function readOnce(id, token, options) {
  const url = `https://api.github.com/gists/${id}`;
  const controller = new AbortController();
  let timer;
  const operation = (async () => {
    const response = await options.fetchImpl(url, {
      method: "GET", redirect: "manual", credentials: "omit", cache: "no-store",
      referrerPolicy: "no-referrer", signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!response || response.redirected || response.type === "opaqueredirect"
        || (response.status >= 300 && response.status < 400 && response.status !== 304)) fail("SOURCE_REDIRECT");
    if (response.status === 401) fail("SOURCE_AUTH");
    if (response.status === 403) fail("SOURCE_FORBIDDEN");
    if (response.status !== 200) fail("SOURCE_HTTP");
    if (response.url && response.url !== url) fail("SOURCE_REDIRECT");
    return inspect(await readBody(response), response, id);
  })();
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(sourceError("SOURCE_TIMEOUT"));
    }, options.timeoutMs);
  });
  try { return await Promise.race([operation, deadline]); }
  catch (error) {
    if (error instanceof SourceFetchError) throw sourceError(sourceFailureCode(error), economicSourceDiagnosticCode(error));
    fail(controller.signal.aborted ? "SOURCE_TIMEOUT" : "SOURCE_NETWORK");
  } finally { clearTimeout(timer); }
}

async function readWithRetry(id, token, options) {
  for (let attempt = 0; attempt < options.attempts; attempt++) {
    try { return await readOnce(id, token, options); }
    catch (error) {
      if (!["SOURCE_NETWORK", "SOURCE_TIMEOUT"].includes(sourceFailureCode(error))
          || attempt + 1 === options.attempts) throw error;
    }
  }
}
function same(a, b) {
  // inspect() already requires valid single ETags. Only the optional weak
  // marker may differ, and only with identical revision and full source bytes.
  return a.revision === b.revision && a.bytes.equals(b.bytes)
    && (a.etag === b.etag || a.etag === `W/${b.etag}` || b.etag === `W/${a.etag}`);
}
function changeDiagnostic(a, b, phase) {
  // Called only after the unchanged acceptance predicate rejected. Compare
  // already-held bytes/metadata; no extra source access or value is exposed.
  const changed = [];
  if (a.revision !== b.revision) changed.push('REVISION');
  if (!a.bytes.equals(b.bytes)) changed.push('BYTES');
  if (!(a.etag === b.etag || a.etag === `W/${b.etag}` || b.etag === `W/${a.etag}`)) changed.push('ETAG');
  return `${phase}_${changed.length === 1 ? changed[0] : 'MULTIPLE'}`;
}
async function stableRead(id, token, options) {
  const first = await readWithRetry(id, token, options), second = await readWithRetry(id, token, options);
  if (!same(first, second)) fail("SOURCE_CHANGED", changeDiagnostic(first, second, 'PAIR'));
  return {...first,managerRecipientStable:first.managerRecipientRaw===second.managerRecipientRaw,
    fundProfileStable:first.fundProfileRaw===second.fundProfileRaw};
}

function economicVersionBinding(id, snapshot) {
  const schema = 'fee-console.economic-source-version.v1';
  // Match same(): preserve revision spelling and the opaque ETag exactly,
  // ignoring only its optional weak marker. Bind the exact encrypted file
  // bytes, not a parsed/re-serialized envelope. Neither preimage nor locator
  // leaves this closure; credentials are deliberately absent from the digest.
  const preimage = JSON.stringify({ schema, locator: id,
    contentSha256: createHash('sha256').update(snapshot.bytes).digest('hex'),
    revision: snapshot.revision, etag: snapshot.etag.replace(/^W\//, '') });
  return Object.freeze({ schema, sha256: createHash('sha256').update(preimage).digest('hex') });
}

function checkedRoot(requested) {
  if (typeof requested !== "string" || !path.isAbsolute(requested)) fail("SOURCE_STORAGE", 'LOCAL_DIRECTORY');
  let root;
  try {
    root = fs.realpathSync(requested);
    if (!fs.statSync(root).isDirectory()) fail("SOURCE_STORAGE", 'LOCAL_DIRECTORY');
    for (let at = root; ; at = path.dirname(at)) {
      if (fs.existsSync(path.join(at, ".git"))) fail("SOURCE_STORAGE", 'LOCAL_DIRECTORY');
      if (at === path.dirname(at)) break;
    }
  } catch (error) { fail("SOURCE_STORAGE", storageDiagnostic(error)); }
  return root;
}

/**
 * Locator comes ONLY from FEE_ECON_GIST_ID. A PAT is optional; secret-Gist GET
 * works by exact ID. The encrypted payload still needs the separate local key.
 * Pass mock fetchImpl for synthetic tests. No fallback credentials or anonymous retry.
 * sourcePath is private runtime metadata, not a notification or public log field.
 * checkCurrent performs two new remote reads plus a local ciphertext integrity check.
 * getVersionBinding returns only the fixed acquisition-version digest after a
 * local integrity check. It does not assert remote freshness or fetch data.
 * A failed checkCurrent/integrity check permanently revokes this new binding
 * capability; successful rechecks never advance it to a different version.
 * This verifies acquisition/stability, NOT decryption, source business authority, or fees.
 */
export async function fetchEconomicSnapshot(options = {}) {
  if (!object(options) || Object.keys(options).some(key => !["fetchImpl", "tempRoot", "timeoutMs", "attempts"].includes(key))) {
    fail("SOURCE_OPTIONS");
  }
  const opts = { fetchImpl: globalThis.fetch, tempRoot: os.tmpdir(), timeoutMs: 10_000, attempts: 2, ...options };
  if (typeof opts.fetchImpl !== "function" || !Number.isInteger(opts.timeoutMs)
      || opts.timeoutMs < 1 || opts.timeoutMs > 10_000 || ![1, 2].includes(opts.attempts)) fail("SOURCE_OPTIONS");
  const id = process.env.FEE_ECON_GIST_ID;
  if (typeof id !== "string" || !/^(?:[a-f0-9]{20}|[a-f0-9]{32})$/.test(id)) fail("SOURCE_LOCATOR");
  let token = process.env.FEE_ECON_GITHUB_TOKEN;
  // An anonymous read shares GitHub's small hourly allowance with every other caller on the same address, which a hosted
  // runner cannot control (2026-12-03: two production attempts refused with 403). The workflow therefore hands over a
  // dedicated token that carries no permission at all: it only identifies the caller. A repository secret that is not
  // set arrives as empty text, which is the same as no token and keeps the anonymous read.
  if (token === "") token = undefined;
  // If the dedicated read token is configured, reject malformed values.
  // Never fall back to gh auth or a manager write token.
  if (token !== undefined && !/^github_pat_[A-Za-z0-9_]{20,255}$/.test(token)) fail("SOURCE_AUTH_CONFIG");
  const root = checkedRoot(opts.tempRoot);
  const expected = await stableRead(id, token, opts);
  const versionBinding = economicVersionBinding(id, expected);
  let versionUsable = true, versionChecksPending = 0, versionChecked = false;
  let directory, sourcePath, directoryIdentity, closed = false;
  const checkedDirectory = () => {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== directory
        || stat.dev !== directoryIdentity.dev || stat.ino !== directoryIdentity.ino) fail("SOURCE_STORAGE", 'LOCAL_DIRECTORY');
    return stat;
  };
  const cleanup = () => {
    if (closed) return;
    try {
      if (directory && fs.existsSync(directory)) checkedDirectory();
      if (sourcePath && fs.existsSync(sourcePath)) fs.unlinkSync(sourcePath);
      if (directory && fs.existsSync(directory)) fs.rmdirSync(directory);
      closed = true;
      token = undefined;
    } catch (error) { fail("SOURCE_STORAGE", storageDiagnostic(error)); }
  };
  try {
    directory = fs.mkdtempSync(path.join(root, "fee-economic-source-"));
    directoryIdentity = fs.lstatSync(directory);
    fs.chmodSync(directory, 0o700);
    sourcePath = path.join(directory, "encrypted-source.json");
    fs.writeFileSync(sourcePath, expected.bytes, { flag: "wx", mode: 0o600 });
    fs.chmodSync(sourcePath, 0o600);
  } catch (error) {
    try { cleanup(); } catch { /* Preserve a fixed storage error only. */ }
    fail("SOURCE_STORAGE", storageDiagnostic(error));
  }
  const verifyLocal = () => {
    if (closed) fail("SOURCE_CLOSED");
    try {
      const parent = checkedDirectory(), stat = fs.lstatSync(sourcePath);
      if (!stat.isFile() || stat.isSymbolicLink()) fail("SOURCE_STORAGE", 'LOCAL_FILE');
      if ((stat.mode & 0o777) !== 0o600 || (parent.mode & 0o777) !== 0o700) fail("SOURCE_STORAGE", 'LOCAL_MODE');
      if (!fs.readFileSync(sourcePath).equals(expected.bytes)) fail("SOURCE_STORAGE", 'LOCAL_BYTES');
    } catch (error) { fail("SOURCE_STORAGE", storageDiagnostic(error)); }
  };
  try { verifyLocal(); } catch (error) { try { cleanup(); } catch {} throw error; }
  const snapshot = {
    sourcePath,
    envelopeVersion: expected.envelopeVersion,
    managerRecipientRaw: expected.managerRecipientStable ? expected.managerRecipientRaw : null,
    fundProfileRaw: expected.fundProfileStable ? expected.fundProfileRaw : null,
    fundProfileStable: expected.fundProfileStable,
    fundProfileMatchesGist(value){return !closed&&typeof value==='string'&&value===id;},
    async checkCurrent(options = {}) {
      versionChecksPending++;
      try {
      if (!object(options) || Object.keys(options).some(k => !['requireManagerRecipient','requireFundProfile'].includes(k))
          || ['requireManagerRecipient','requireFundProfile'].some(k=>options[k]!==undefined&&options[k]!==true)) fail('SOURCE_CHANGED');
      verifyLocal();
      const current = await stableRead(id, token, opts);
      if (!same(expected, current)) fail("SOURCE_CHANGED", changeDiagnostic(expected, current, 'FROZEN'));
      if (options.requireManagerRecipient && (!expected.managerRecipientStable || !current.managerRecipientStable
          || !expected.managerRecipientRaw || expected.managerRecipientRaw !== current.managerRecipientRaw)) fail('SOURCE_CHANGED');
      if(options.requireFundProfile&&(!expected.fundProfileStable||!current.fundProfileStable
          ||!expected.fundProfileRaw||expected.fundProfileRaw!==current.fundProfileRaw))fail('SOURCE_CHANGED');
      verifyLocal();
      versionChecked = true;
      return true;
      } catch (error) {
        versionUsable = false;
        throw error;
      } finally { versionChecksPending--; }
    },
    cleanup,
  };
  // Non-enumerable preserves the legacy enumerable/serialized result shape.
  // This is an instance-bound closure, not caller-supplied version metadata.
  Object.defineProperty(snapshot, 'getVersionBinding', { value() {
    if (closed) fail('SOURCE_CLOSED');
    if (!versionUsable || versionChecksPending) fail('SOURCE_CHANGED');
    try { verifyLocal(); } catch (error) { versionUsable = false; throw error; }
    return versionBinding;
  } });
  const frozenSnapshot = Object.freeze(snapshot);
  snapshotCapabilities.set(frozenSnapshot, { readBytes() {
    frozenSnapshot.getVersionBinding();
    if (!versionChecked) fail('SOURCE_CHANGED');
    // Never expose expected.bytes itself; mutating this copy cannot alter the
    // pinned source, later integrity checks or the fixed version binding.
    return Buffer.from(expected.bytes);
  } });
  return frozenSnapshot;
}
