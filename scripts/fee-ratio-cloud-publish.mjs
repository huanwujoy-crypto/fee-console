import {createAggregateReturnsCore} from './fee-ratio-aggregate-returns.mjs';
// Pure publication orchestration. Fixed-service IO is supplied explicitly;
// tests use memory-only fakes. The runtime owns credentials and bounded transport.
import crypto from 'node:crypto';
import {createLegacyPolicy} from './fee-legacy-policy.mjs';
import {createOfficialRatioSourceCore} from './fee-ratio-official-source.mjs';
import {createFeeCompanyExposureCore} from './fee-ratio-company-exposure.mjs';
import {createRankedExposureCore} from './xuan-ib-sharesight-exposure.mjs';
import {createFeeRatioCore} from './fee-ratio-management.mjs';
import {createRatioSourceCore} from './fee-ratio-source-core.mjs';
import {createRatioSnapshotCore} from './fee-ratio-snapshot.mjs';
import {buildRatioModel} from './fee-ratio-packet.mjs';
import {feePublicationFailureCode,validateFeeHandoff} from './fee-ratio-fee-publication.mjs';

export const RATIO_CLOUD_FILE='fee-console-ratio-snapshot.json';
const MAX=5*1024*1024;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const refuse=()=>{throw Error('RATIO_CLOUD_REFUSED');};
const parse=b=>createLegacyPolicy().parseExactJson(b);
function bytes(value){
  if(!(value instanceof Uint8Array)||value.byteLength<1||value.byteLength>MAX)refuse();
  return Buffer.from(value);
}
function pinnedObject(spec,prefix,file){
  if(!exact(spec,['name','generation','sha256'])||spec.name!==prefix+file||typeof spec.generation!=='string'||!/^\d{1,30}$/.test(spec.generation)||/^0+$/.test(spec.generation)||!hex(spec.sha256))refuse();
}
// `fee` is the coordinator's handoff of the already published fee report this
// ratio follows (fee main, accounting cutoff, data/health byte hashes). It is
// an identity to verify, never a date the ratio source must match: every
// official source keeps its own real date. The round binding is the capture
// itself: the pinned original's frozen earliest capture must not precede the
// handed-over, hash-verified fee health's checkedAt (a lower bound of that fee
// production). This keeps "fee first, then ratio" for the handed fee. It does
// not prove the handed fee is this round's: an older fee that is still live may
// be handed over explicitly, so the coordinator must check that the handoff is
// the round's approved fee target before dispatch. A capture mtime is also not
// proof of a new official export.
//
// Owner decision (2026-11-14): the handoff is optional. A plan with `fee: null`
// publishes the ratio on its own: nothing of the snapshot, its signature or the
// page depends on the fee report, and each keeps its own real source date. The
// three fee stages below then do not run. A plan that carries a handoff is
// verified exactly as before; a malformed handoff is never treated as absent.
const feeOf=plan=>plan.fee===null||validateFeeHandoff(plan.fee);
export function validateRatioCloudPlan(plan){
  // `publish-api`: the capture step of the same run reads the Sharesight API and
  // pins the two objects itself, so the plan names only the data date and the
  // fee handoff. The runtime completes it from that step's own result.
  if(plan?.mode==='publish-api'){
    if(!exact(plan,['mode','previousBodySha256','asOf','fee'])||!hex(plan.previousBodySha256)||typeof plan.asOf!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(plan.asOf)||new Date(plan.asOf+'T00:00:00Z').toISOString().slice(0,10)!==plan.asOf||!feeOf(plan))refuse();
    return;
  }
  if(!exact(plan,['mode','previousBodySha256','bundleId','original','input','library','fee'])||!['verify-current','publish'].includes(plan.mode)||!hex(plan.previousBodySha256))refuse();
  if(plan.mode==='verify-current'){
    if([plan.bundleId,plan.original,plan.input,plan.library,plan.fee].some(v=>v!==null))refuse();
    return;
  }
  if(!feeOf(plan))refuse();
  // `library: null` in a publish plan declares a Sharesight API source: there
  // is no Library file. The pinned original must then be an API original, and
  // a Library-bound plan can never carry one (checked against the bytes below).
  if(!hex(plan.bundleId)||plan.library!==null&&(!exact(plan.library,['fileId','version'])||!/^libfile_[a-f0-9]{32}$/.test(plan.library.fileId)||!Number.isSafeInteger(plan.library.version)||plan.library.version<0))refuse();
  const prefix='inputs/'+plan.bundleId+'/';
  pinnedObject(plan.original,prefix,'original.json');pinnedObject(plan.input,prefix,'input.json');
}

// source-refusal-code:v1 (2026-11-28). A refusal while the pinned source is prepared names which fixed check
// stopped it, as 'SOURCE:<code>'. The codes are constants: no amount, name, date or source text is carried.
const EXPOSURE_CODES=Object.freeze(['CLASS_TOTALS','DATE','DUPLICATE_EXPOSURE','OBSERVED_TIME_BASIS','RANKED_API_DIRECT','RANKED_CLASSES','RANKED_COVERAGE','RANKED_ETF','RANKED_KEYS','RANKED_ROW','RANKED_SCHEMA','RANKED_SOURCE','RANKED_TOTAL','RANKED_TOTAL_DATE','RESIDUAL','SCOPE']);
export const RATIO_SOURCE_CODES=Object.freeze(['PINNED','ASSOCIATION','EXPOSURE',...EXPOSURE_CODES.map(c=>'EXPOSURE_'+c),'MODEL','SIZE','ORIGINAL','CANDIDATE','AUTHENTICATE','VERIFY']);
const MODEL_BYTES=2*1024*1024;

export function createRatioCloudPublisher({exposureCore=createRankedExposureCore()}={}){
  const ratio=createFeeRatioCore(exposureCore,crypto.webcrypto);
  const snapshot=createRatioSnapshotCore(ratio,exposureCore,createRatioSourceCore,parse,crypto.webcrypto);
  const profile=()=>ratio.digest([createAggregateReturnsCore.toString(),createOfficialRatioSourceCore.toString(),createFeeCompanyExposureCore.toString(),createRatioSnapshotCore.toString(),createRatioSourceCore.toString(),createFeeRatioCore.toString(),createRankedExposureCore.toString()]);
  function destination(v,identity){
    if(!exact(v,['id','ownerId','authenticatedUserId','public','revision','recipientBytes','snapshotBytes'])||v.id!==identity.gistId||v.ownerId!==identity.ownerId||v.authenticatedUserId!==identity.ownerId||v.public!==false||typeof v.revision!=='string'||!/^[a-f0-9]{40,64}$/.test(v.revision))refuse();
    return {...v,recipientBytes:bytes(v.recipientBytes),snapshotBytes:bytes(v.snapshotBytes)};
  }
  async function current(raw,manager,expected,now){
    const recipient=await ratio.validateRecipient(parse(raw.recipientBytes));
    if(ratio.canonical(recipient)!==ratio.canonical(manager.recipient))refuse();
    const packet=parse(raw.snapshotBytes);
    // Owner request 2026-12-22: the manager key is derived from the manager token, so a renewed token is a new
    // key. Once the owner has registered the new recipient (checked just above), a stored snapshot still sealed
    // to the earlier recipient of this same store can no longer be opened by anyone. It is then only named by
    // its body hash and the next snapshot starts a new chain at version 1; nothing of it is trusted or carried.
    const sealedTo=packet?.body?.recipientId;
    if(hex(sealedTo)&&sealedTo!==manager.recipient.recipientId&&packet.body.scopeId===manager.recipient.scopeId){
      const id=await ratio.digest(packet.body);
      if(!hex(id)||expected!==null&&id!==expected)refuse();
      return {packet:null,result:{watermark:{id,sourceDate:null}},rekey:true};
    }
    const result=await snapshot.verify(packet,manager,{now});
    if(expected!==null&&result.watermark.id!==expected)refuse();
    return {packet,result};
  }
  async function prepare({plan,originalBytes,inputBytes,manager,previous,now,mark=()=>{}}){
    mark('PINNED');
    const raw=parse(originalBytes),input=parse(inputBytes);
    if(sha(originalBytes)!==plan.original.sha256||sha(inputBytes)!==plan.input.sha256||!((raw.schemaVersion==='sharesight-private-full-v2'&&input.schema==='fee-console.ratio-sources.v2')||(raw.schemaVersion==='sharesight-private-performance-v1'&&input.schema==='fee-console.ratio-sources.v3')||(raw.schemaVersion==='sharesight-api-full-v1'&&input.schema==='fee-console.ratio-sources.v2')))refuse();
    const apiSource=(raw.allocation??raw).schemaVersion==='sharesight-api-full-v1';if(apiSource!==(plan.library===null))refuse();
    // Exact approved Library identity and version are bound to the uploaded
    // object's hash/generation by the future transport. A hash is not consent.
    const source=createRatioSourceCore(accounts=>sha(JSON.stringify(accounts.map(s=>s.replaceAll('&amp;','&')).sort())));
    mark('ASSOCIATION');
    const facts=source.verifyBrowserSourceAssociations(raw,input,{scopeHash:exposureCore.ALL_TOGETHER_SCOPE_SHA256,now});
    // The ranking's own format check, on its own so that its fixed code can be named.
    mark('EXPOSURE');
    try{exposureCore.buildRankedExposureView(input.exposure);}catch(error){const code=/^SHARESIGHT_EXPOSURE_([A-Z_]+)$/.exec(typeof error?.message==='string'?error.message:'')?.[1];if(EXPOSURE_CODES.includes(code))mark('EXPOSURE_'+code);throw error;}
    mark('MODEL');
    const model=await buildRatioModel(input,{kind:'snapshot',targetDate:input.exposure.summary.asOf,feeAccountingThrough:null,now,viewCore:ratio,previewOnly:true});
    const {companyExposure,sourceDates,classificationSummary,performance,...association}=facts;
    const capturedAt=Date.parse(association.observedAt);if(!Number.isFinite(capturedAt))refuse();
    model.book.browserEvidence={...model.book.browserEvidence,integrity:apiSource?'verified-original-api-association':'verified-original-library-association',associationId:await ratio.digest([plan.original.sha256,plan.input.sha256,plan.library,manager.recipient.scopeId]),managerScopeId:manager.recipient.scopeId,...(apiSource?{}:{sourceVersion:plan.library.version}),migrationPending:association.migrationPending,classificationDeltaCents:association.classificationDeltaCents,exposureDeltaCents:association.exposureDeltaCents};
    if(companyExposure!==undefined)model.companyExposure=companyExposure;model.sourceDates=sourceDates;model.classificationSummary=classificationSummary;if(performance)model.performance=performance;
    mark('SIZE');if(Buffer.byteLength(ratio.canonical(model))>MODEL_BYTES)refuse();
    mark('ORIGINAL');
    const proof=await snapshot.verifyOriginal({originalBytes,inputBytes,model,recipient:manager.recipient,sourceSha256:plan.original.sha256,inputSha256:plan.input.sha256,...(apiSource?{}:{libraryVersion:plan.library.version}),now});
    if(previous&&previous.body.source.sourceSha256===proof.evidence.sourceSha256&&previous.body.source.inputSha256===proof.evidence.inputSha256) return {sameSource:true};
    mark('CANDIDATE');
    const candidate=await snapshot.candidate({model,recipient:manager.recipient,proof,previous,now});
    mark('AUTHENTICATE');
    const signed=await snapshot.authenticate(candidate,proof,manager,{previous,profileSha256:await profile(),now});
    mark('VERIFY');
    await snapshot.verify(signed,manager,{now});
    return {sameSource:false,signed,capturedAt};
  }

  // Caller holds the approved fixed-destination capability. In this local
  // candidate there is deliberately no way to obtain one from an environment.
  // All transport operations must be bounded, no-retry and fixed-service.
  // `followCurrent` is only for the scheduled run, which has no operator to
  // name the previous body: `{asOf}` makes the just-read, fully verified
  // current snapshot the previous one. Every later lock still uses that exact
  // hash, so a snapshot that changes during the run is refused as before. A
  // current snapshot already at or beyond `asOf` is left as it is.
  async function run({plan,identity,manager,io,clock=()=>new Date(),followCurrent=null}){
    const receipt={schema:'fee-console.ratio-cloud-safe-result.v1',status:'REFUSED',stage:'PLAN',claim:'NOT_ATTEMPTED',patchAttempts:0,bodySha256:null,contentSha256:null,cleanup:'NOT_RUN'};
    let claimed=false,sourceRead=false,originalBytes=null,inputBytes=null;
    let selectedPlan;
    const time=()=>{const at=clock();if(!(at instanceof Date)||!Number.isFinite(at.getTime()))refuse();return at;};
    // A proof must be the one just returned: same handoff, not from the future.
    const feeProof=proof=>{
      const verified=Date.parse(proof?.verifiedAt);
      if(!proof||typeof proof!=='object'||proof.feeMainSha!==plan.fee.mainSha||proof.accountingThrough!==plan.fee.accountingThrough
        ||proof.dataSha256!==plan.fee.dataSha256||proof.healthSha256!==plan.fee.healthSha256
        ||!Number.isFinite(verified)||verified>time().getTime()+300000)refuse();
      return proof;
    };
    const read=async()=>destination(await io.readDestination(RATIO_CLOUD_FILE),identity);
    const readFee=async input=>{try{return await io.verifyFeePublication(input);}catch(error){
      receipt.stage+=':'+feePublicationFailureCode(error);refuse();
    }};
    try{await (async()=>{
      validateRatioCloudPlan(plan);plan=structuredClone(plan);selectedPlan=plan;identity=structuredClone(identity);
      if(followCurrent!==null&&(!exact(followCurrent,['asOf'])||typeof followCurrent.asOf!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(followCurrent.asOf)||plan.mode!=='publish'||plan.fee!==null||plan.library!==null))refuse();
      if(!exact(identity,['gistId','ownerId'])||typeof identity.gistId!=='string'||!/^(?:[a-f0-9]{20}|[a-f0-9]{32})$/.test(identity.gistId)||!Number.isSafeInteger(identity.ownerId)||identity.ownerId<=0)refuse();
      receipt.stage='CURRENT';
      const before=await read(),prior=await current(before,manager,followCurrent?null:plan.previousBodySha256,time());
      receipt.bodySha256=prior.result.watermark.id;
      if(followCurrent){
        if(!hex(prior.result.watermark.id))refuse();
        if(!prior.rekey){
          if(typeof prior.result.watermark.sourceDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(prior.result.watermark.sourceDate))refuse();
          if(prior.result.watermark.sourceDate>=followCurrent.asOf){receipt.status='VERIFIED_CURRENT_NO_WRITE';return;}
        }
        plan.previousBodySha256=prior.result.watermark.id;
      }
      if(plan.mode==='verify-current'){if(prior.rekey)refuse();receipt.status='VERIFIED_CURRENT_NO_WRITE';return;}
      receipt.stage='INPUT';sourceRead=true;
      const get=async spec=>{
        const got=await io.readInput(structuredClone(spec));
        if(!exact(got,['generation','bytes'])||got.generation!==spec.generation)refuse();
        const b=bytes(got.bytes);if(sha(b)!==spec.sha256){b.fill(0);refuse();}return b;
      };
      originalBytes=await get(plan.original);inputBytes=await get(plan.input);
      receipt.stage='SOURCE';
      const prepared=await prepare({plan,originalBytes,inputBytes,manager,previous:prior.packet,now:time(),mark:code=>{receipt.stage='SOURCE:'+code;}});
      receipt.stage='SOURCE';
      if(prepared.sameSource){receipt.status='UNCHANGED_SOURCE_NO_WRITE';return;}
      // A successful producer job or candidate is not a published fee report.
      // The fixed runtime verifies the handed-over fee publication on the
      // pinned and live main and on Pages, validates the real fee/Jenny
      // receipts in memory, and returns a process-local proof. The ratio keeps
      // its own source dates; the fee cutoff comes only from the handoff.
      // Without a handoff the ratio is published independently and none of the
      // fee stages runs; no fee report is read at all.
      let firstFee=null;
      if(plan.fee!==null){
        receipt.stage='FEE_READBACK';
        if(typeof io.verifyFeePublication!=='function')refuse();
        firstFee=feeProof(await readFee({handoff:structuredClone(plan.fee)}));
        // Same-round capture, decided before any claim can be consumed.
        receipt.stage='SOURCE_ROUND';
        const roundStart=Date.parse(firstFee.healthCheckedAt);
        if(!Number.isFinite(roundStart)||prepared.capturedAt<roundStart)refuse();
      }
      const raw=Buffer.from(JSON.stringify(prepared.signed));
      receipt.bodySha256=await ratio.digest(prepared.signed.body);receipt.contentSha256=sha(raw);
      // The claim key binds the input pair and previous accepted body, not a
      // mutable run ID, main SHA or object generation that could reset it.
      const claimKey=await ratio.digest([plan.previousBodySha256,plan.original.sha256,plan.input.sha256]);
      receipt.stage='CLAIM';receipt.claim='UNKNOWN';
      const claim=await io.claimOnce('claims/'+claimKey+'.json',{bodySha256:receipt.bodySha256,contentSha256:receipt.contentSha256},{ifGenerationMatch:0});
      if(claim!=='CREATED'){receipt.claim=claim==='EXISTS'?'EXISTS':'UNKNOWN';refuse();}
      receipt.claim='OWNED';claimed=true;
      receipt.stage='PREWRITE';
      const check=await read();
      if(check.revision!==before.revision||!check.snapshotBytes.equals(before.snapshotBytes)||!check.recipientBytes.equals(before.recipientBytes))refuse();
      await current(check,manager,plan.previousBodySha256,time());
      if(time().getTime()>Date.parse(prepared.signed.body.source.expiresAt))refuse();
      if(firstFee!==null){
        receipt.stage='FEE_RECHECK';
        // Re-read the same final publication; a changed main/report, a stale
        // receipt, or an unavailable Pages readback cannot release this claim.
        // Never wait here for another producer job while holding its concurrency
        // group, and never generate a fee report to satisfy this prerequisite.
        feeProof(await readFee({handoff:structuredClone(plan.fee),previousProof:firstFee}));
      }
      if(time().getTime()>Date.parse(prepared.signed.body.source.expiresAt))refuse();
      receipt.stage='WRITE_INTENT';
      // An atomic durable safe receipt must exist before the only PATCH.
      await io.saveReceipt(structuredClone(receipt));
      if(time().getTime()>Date.parse(prepared.signed.body.source.expiresAt))refuse();
      receipt.stage='READBACK';receipt.patchAttempts=1;
      try{await io.patchSnapshot({files:{[RATIO_CLOUD_FILE]:{content:raw.toString('utf8')}}});}catch{/* Request outcome may be unknown. Never resend. */}
      try{
        const back=await read();
        if(!back.snapshotBytes.equals(raw)||!back.recipientBytes.equals(before.recipientBytes))refuse();
        await current(back,manager,receipt.bodySha256,time());
        receipt.status='PUBLISHED_CONFIRMED';receipt.stage='COMPLETE';
      }catch{receipt.status='WRITE_UNCONFIRMED';}
      raw.fill(0);
    })();}catch{
      if(receipt.patchAttempts)receipt.status='WRITE_UNCONFIRMED';
      else if(receipt.stage==='FEE_READBACK'||receipt.stage.startsWith('FEE_READBACK:'))receipt.status='WAITING_FEE_READBACK_NO_WRITE';
      // No exception message, stack, URL, token, body or account reaches output.
    }
    return finish();

    async function finish(){
      originalBytes?.fill(0);inputBytes?.fill(0);
      try{
        await io.cleanupLocal();
        if(claimed)await io.deleteInputs([selectedPlan.original,selectedPlan.input].map(x=>structuredClone(x)));
        receipt.cleanup=claimed?'LOCAL_AND_PINNED_INPUTS':'LOCAL_ONLY';
      }catch{receipt.cleanup='INCOMPLETE';}
      // Unknown/failed claims never delete another execution's source objects.
      if(!sourceRead&&receipt.cleanup==='LOCAL_ONLY')receipt.cleanup='NO_INPUTS_READ';
      try{await io.saveReceipt(structuredClone(receipt));}catch{throw Error('RATIO_CLOUD_SAFE_RECEIPT_UNSAVED');}
      return Object.freeze({...receipt});
    }
  }
  return {run};
}
