#!/usr/bin/env node
// The capture step of a `publish-api` ratio run: read the Sharesight API once,
// build the private API original and its input, and pin both in the private
// ratio bucket for the publication step that follows in the same job.
//
// Separation: this step holds the two Sharesight values and a storage token.
// It must never see the snapshot manager token, the fee data key or the Gist
// id, and it refuses to start if any of them is present. The publication step
// holds those and never the Sharesight values. The two meet only through the
// two pinned objects and one small file of hashes and object generations.
//
// Every request is a fixed GET (plus the one token exchange and the two
// create-only uploads), never retried, never redirected, never paged. Nothing
// is printed but a fixed stage and a fixed code: no amount, name, identifier,
// URL, header, token or remote text. A success means only that these reads
// answered, the existing builders accepted them and the two objects were
// created. It is not a publication and grants none.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {boundedJson,boundedJsonTransportDiagnostic,BoundedJsonError} from './fee-http-json.mjs';
import {ratioRunAdmission,RATIO_BUCKET,RATIO_CAPTURE_FILE,RATIO_CAPTURE_SCHEMA,validateRatioCapture} from './fee-ratio-cloud-runtime.mjs';
import {createApiRatioSourceCore} from './fee-ratio-api-source.mjs';
import {createApiPerformanceCore} from './fee-ratio-api-performance.mjs';
import {createOfficialRatioSourceCore} from './fee-ratio-official-source.mjs';
import {createAggregateReturnsCore} from './fee-ratio-aggregate-returns.mjs';
import {createRatioSourceCore} from './fee-ratio-source-core.mjs';
import {ALL_TOGETHER_SCOPE_SHA256} from './xuan-ib-sharesight-exposure.mjs';

export {RATIO_CAPTURE_FILE,RATIO_CAPTURE_SCHEMA};
export const RATIO_CAPTURE_STAGES=Object.freeze(['ADMISSION','TOKEN','VIEWS','PORTFOLIOS','GROUPS','CLASSIFICATION','HOLDINGS','TRADES','CASH','PERFORMANCE','BUILD','VERIFY','UPLOAD','COMPLETE']);
// shadow:v1 — the benchmark is fixed in advance; the reading stops early rather than touch the capture's own limits.
export const RATIO_SHADOW_BENCHMARK='SPY.NYSE',RATIO_SHADOW_BUDGET=Object.freeze({days:100,parallel:5,latestStartMs:320000,retryPauseMs:12000,retries:8});
// shadow-plan:v1 — the owner's planned stock mix as a second yardstick, in basis points. QQQ stands in for EQAC and EFA for
// EXUS: the provider has no usable benchmark line for the first and none before 2024 for the second.
export const RATIO_SHADOW_PLAN=Object.freeze([['MXUS.LSE',3960],['USSC.LSE',540],['QQQ.NASDAQ',2000],['EFA.NYSE',2300],['EIMI.LSE',1200]].map(Object.freeze));
// benchmark-name:v1 — the provider answers a large account's chart from a cache that ignores which benchmark was asked,
// so a line is only accepted when the provider's own name for it is the asked benchmark's. Seen on the first real run.
export const RATIO_BENCHMARK_NAMES=Object.freeze({'SPY.NYSE':'S&P 500','MXUS.LSE':'MSCI USA UCITS','USSC.LSE':'MSCI USA Small Cap','QQQ.NASDAQ':'QQQ','EFA.NYSE':'MSCI EAFE','EIMI.LSE':'MSCI EM IMI'});
// The first real run of the account reading stopped for time at 291 of some 390 windows: the capture reached it at about
// 176 s and the optional readings then had to start by 200 s. The capture may now take six minutes and the optional
// readings may start until 320 s; the job around it allows ten.
// account-shadow:v1 — the one account whose every trade is carried into the benchmark and the planned mix. A window of
// `tileDays` days answers with one figure per day, so a busy stretch is read as overlapping windows rather than day by day.
export const RATIO_ACCOUNT_SHADOW='IB-HK',RATIO_ACCOUNT_BUDGET=Object.freeze({days:1500,tileDays:18,parallel:3,retries:8,retryPauseMs:3000,moreWindows:6});
// account-shadow-more:v1 (owner request 2026-11-30) — further accounts read the same way from the same lines, so the page
// can set several accounts and their sum beside what the same money would be worth elsewhere. They only ever add: one
// that cannot be read, or that would cost many more windows, is left out and the first account's reading is unchanged.
export const RATIO_ACCOUNT_SHADOW_MORE=Object.freeze(['ANTARCTICA','UBS']);
export const RATIO_CAPTURE_BUDGET=Object.freeze({requests:1100,cashAccounts:24,overallMs:360000,requestMs:30000,reportBytes:8*1024*1024,objectBytes:5*1024*1024});
export const RATIO_CAPTURE_VIEW='All Together';
export const RATIO_CAPTURE_GROUPS=Object.freeze({asset:'资产类别',income:'小程序收益分类',top:'小程序前五收益',stock:'小程序股票市场收益'});
const API='https://api.sharesight.com';
const PRIVATE=['FEE_CLOUD_SHARESIGHT_CLIENT_ID','FEE_CLOUD_SHARESIGHT_CLIENT_SECRET','RATIO_STORAGE_ACCESS_TOKEN'];
// The publication step's secrets, and anything that could redirect a read or a write.
const FORBIDDEN=['NODE_OPTIONS','NODE_PATH','GH_TOKEN','GITHUB_TOKEN','FEE_DATA_KEY','FEE_ECON_GIST_ID','FEE_ECON_GITHUB_TOKEN','FEE_ECON_FILE','FEE_ECON_V3_FILE','FEE_CLOUD_GITHUB_TOKEN','FEE_RATIO_MANAGER_TOKEN','FEE_REPORT_ACTIONS_TOKEN','IB_MANAGER_BASELINE_SHA256'];
const CLOUD_CREDENTIAL_PATHS=['GOOGLE_APPLICATION_CREDENTIALS','CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE','GOOGLE_GHA_CREDS_PATH'];
const api=createApiRatioSourceCore(),performanceCore=createApiPerformanceCore();
export const RATIO_CAPTURE_CODES=Object.freeze([
  ...['ENVIRONMENT','PLAN','TARGET_DATE','BUDGET','DEADLINE','TRANSPORT','AUTH_RESPONSE','SHAPE','INCOMPLETE','VIEW_IDENTITY','GROUP_IDENTITY','MEMBERS','SCOPE','CASH_ACCOUNTS','ASSOCIATION','OBJECT_SIZE','OBJECT_EXISTS','UPLOAD_UNAUTHORIZED','UPLOAD_FORBIDDEN','UPLOAD_BAD_REQUEST','UPLOAD_NOT_FOUND','UPLOAD_REFUSED','UPLOAD_RESPONSE','FAILED'].map(c=>'RATIO_CAPTURE_'+c),
  ...api.CODES.map(c=>'RATIO_API_SOURCE_'+c),...performanceCore.CODES.map(c=>'RATIO_API_PERFORMANCE_'+c),'RATIO_CLOUD_RUNTIME_REFUSED','RATIO_OFFICIAL_SOURCE_REFUSED']);
class CaptureError extends Error{constructor(code){super('RATIO_CAPTURE_'+code);}}
const fail=code=>{throw new CaptureError(code);};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const hkDate=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
const id=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?String(v):typeof v==='string'&&/^[1-9]\d{0,14}$/.test(v)?v:null;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const TOKEN_RE=/^[A-Za-z0-9._~+/=-]{20,16384}$/;
function complete(payload){
  if(!object(payload))fail('SHAPE');
  if(payload.links?.next||payload.pagination?.next_page||payload.meta?.pagination?.next_page||payload.meta?.next_page
    ||payload.next_page||payload.has_more===true||payload.complete===false||payload.restricted===true||payload.limited===true||payload.truncated===true)fail('INCOMPLETE');
  return payload;
}
const listed=(payload,key)=>{complete(payload);if(!Array.isArray(payload[key])||payload[key].length>20000)fail('SHAPE');return payload[key];};
const oneYearBefore=end=>{const y=Number(end.slice(0,4))-1,m=Number(end.slice(5,7)),d=Number(end.slice(8,10));return String(y).padStart(4,'0')+'-'+String(m).padStart(2,'0')+'-'+String(Math.min(d,new Date(Date.UTC(y,m,0)).getUTCDate())).padStart(2,'0');};
const safeCode=error=>{const m=String(error?.message||'');return RATIO_CAPTURE_CODES.includes(m)?m:'RATIO_CAPTURE_FAILED';};
export async function runRatioApiCapture(options={}){
  const state={budgetExceeded:false,deadlineExceeded:false},deadline=new AbortController();
  const result={schema:RATIO_CAPTURE_SCHEMA,status:'REFUSED',stage:'ADMISSION',code:'RATIO_CAPTURE_FAILED',requests:0,planSha256:'0'.repeat(64),mainSha:'0'.repeat(40),runId:'0',bundleId:null,original:null,input:null};
  let timer;
  const expired=new Promise(resolve=>{timer=setTimeout(()=>{state.deadlineExceeded=true;deadline.abort();resolve();},RATIO_CAPTURE_BUDGET.overallMs);});
  const work=captureWork(options,result,state,deadline.signal);
  try{
    if(await Promise.race([work.then(()=>true),expired.then(()=>false)])){if(typeof options.onTransport==='function'&&state.transport)options.onTransport(state.transport);if(typeof options.onShadow==='function'&&state.shadow)options.onShadow(state.shadow);return result;}
    work.catch(()=>{});
    return {...result,status:'REFUSED',code:'RATIO_CAPTURE_DEADLINE',bundleId:null,original:null,input:null};
  }finally{clearTimeout(timer);}
}
// `expectedScopeSha256` exists for offline tests with invented account names; the entry point never sets it.
async function captureWork({env,event,now=new Date(),fetchImpl=globalThis.fetch,clock=()=>Date.now(),sleep=null,expectedScopeSha256=ALL_TOGETHER_SCOPE_SHA256}={},result,state,deadlineSignal){
  const started=clock();
  try{
    // ---- admission: the same owner dispatch, exact main and plan the publication step requires ----
    if(!object(env)||FORBIDDEN.some(k=>env[k]!==undefined)||CLOUD_CREDENTIAL_PATHS.some(k=>env[k]!==undefined&&env[k]!=='')
      ||PRIVATE.some(k=>typeof env[k]!=='string'||!env[k]||env[k].length>16384||/[\r\n\0]/.test(env[k]))||!/^\d{1,20}$/.test(env.GITHUB_RUN_ID||''))fail('ENVIRONMENT');
    const admitted=ratioRunAdmission(env,event,now),plan=admitted.plan;
    if(!admitted.due||plan.mode!=='publish-api')fail('PLAN');
    result.planSha256=sha(Buffer.from(admitted.planText));result.mainSha=env.GITHUB_SHA;result.runId=env.GITHUB_RUN_ID;
    const d=plan.asOf,clockNow=now.getTime(),age=(Date.parse(hkDate(clockNow)+'T00:00:00Z')-Date.parse(d+'T00:00:00Z'))/86400000;
    if(!date(d)||!Number.isFinite(clockNow)||!Number.isInteger(age)||age<0||age>4)fail('TARGET_DATE');

    const request=async(url,init,maxBytes=2*1024*1024,includeBytes=false,statuses=[200])=>{
      if(result.requests>=RATIO_CAPTURE_BUDGET.requests){state.budgetExceeded=true;fail('BUDGET');}
      if(state.deadlineExceeded||deadlineSignal.aborted||clock()-started>RATIO_CAPTURE_BUDGET.overallMs){state.deadlineExceeded=true;fail('DEADLINE');}
      result.requests++;
      return boundedJson(fetchImpl,url,{...init,signal:deadlineSignal},{timeoutMs:RATIO_CAPTURE_BUDGET.requestMs,maxBytes,includeBytes,statuses});
    };
    result.stage='TOKEN';
    const granted=await request(API+'/oauth2/token',{method:'POST',headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'client_credentials',client_id:env.FEE_CLOUD_SHARESIGHT_CLIENT_ID,client_secret:env.FEE_CLOUD_SHARESIGHT_CLIENT_SECRET}).toString()});
    if(!object(granted)||typeof granted.access_token!=='string'||!TOKEN_RE.test(granted.access_token)||String(granted.token_type||'').toLowerCase()!=='bearer')fail('AUTH_RESPONSE');
    let token=granted.access_token;
    const headers=()=>({Accept:'application/json',Authorization:'Bearer '+token,'User-Agent':'fee-console-ratio-capture/1.0'});
    const get=(route,maxBytes)=>request(API+route,{method:'GET',headers:headers()},maxBytes);
    const getExact=async route=>{const got=await request(API+route,{method:'GET',headers:headers()},RATIO_CAPTURE_BUDGET.reportBytes,true);if(!object(got)||!object(got.json)||!(got.bytes instanceof Uint8Array))fail('SHAPE');return {json:complete(got.json),sha256:sha(got.bytes)};};

    result.stage='VIEWS';
    const views=listed(await get('/api/v3/portfolios?consolidated=true'),'portfolios').filter(v=>object(v)&&v.consolidated===true&&v.name===RATIO_CAPTURE_VIEW);
    const viewId=views.length===1?id(views[0].id):null;if(!viewId||views[0].currency_code!=='USD')fail('VIEW_IDENTITY');
    result.stage='PORTFOLIOS';
    const names=new Map();
    for(const p of listed(await get('/api/v2/portfolios.json'),'portfolios')){const pid=object(p)?id(p.id):null;if(pid&&typeof p.name==='string'&&p.name)names.set(pid,p.name);}
    result.stage='GROUPS';
    const groups=listed(await get('/api/v2/groups.json'),'groups'),groupId={};
    for(const [key,name]of Object.entries(RATIO_CAPTURE_GROUPS)){const m=groups.filter(g=>object(g)&&g.name===name);groupId[key]=m.length===1?id(m[0].id):null;if(!groupId[key])fail('GROUP_IDENTITY');}
    const performanceRoute=(group,start,sales)=>`/api/v3/portfolios/${viewId}/performance?consolidated=true&custom_group_id=${groupId[group]}&end_date=${d}&grouping=custom_group&include_limited=true&include_sales=${sales}&report_combined=false&start_date=${start}`;

    result.stage='CLASSIFICATION';
    const classification=await getExact(performanceRoute('asset',d,false));
    if(!object(classification.json.report))fail('SHAPE');
    const report=complete(classification.json.report),capturedAt=new Date(clock()).toISOString();
    // Members are the portfolios the report's own rows carry; the reviewed ten-account scope must match exactly.
    const memberIds=new Set();
    for(const row of [...(Array.isArray(report.holdings)?report.holdings:[]),...(Array.isArray(report.cash_accounts)?report.cash_accounts:[])]){const pid=object(row?.portfolio)?id(row.portfolio.id):null;if(pid)memberIds.add(pid);}
    if(memberIds.size!==10||[...memberIds].some(m=>!names.has(m)))fail('MEMBERS');
    const accounts=[...memberIds].sort().map(m=>({id:m,name:names.get(m)}));
    const scope=list=>sha(JSON.stringify(list.map(s=>s.replaceAll('&amp;','&')).sort()));
    if(scope(accounts.map(a=>a.name))!==expectedScopeSha256)fail('SCOPE');
    const projection=api.project({schema:api.CAPTURE,provider:'Sharesight',view:{id:viewId,name:RATIO_CAPTURE_VIEW},group:{id:groupId.asset,name:RATIO_CAPTURE_GROUPS.asset},asOf:d,capturedAt,accounts,report});
    let allocationRaw=api.toRaw(projection,{reportSha256:classification.sha256});
    // month-end:v1 (owner request 2026-11-29) — the same report once more at the last day of the previous month. It only
    // adds a second reading: a refusal of this one request, or a report the builder does not accept, drops it and leaves
    // the capture exactly as it was without it.
    try{
      const monthEnd=new Date(Date.UTC(Number(d.slice(0,4)),Number(d.slice(5,7))-1,0)).toISOString().slice(0,10);
      const got=await getExact(performanceRoute('asset',monthEnd,false).replace('&end_date='+d+'&','&end_date='+monthEnd+'&'));
      if(!object(got.json.report))fail('SHAPE');
      const prior=api.toRaw(api.project({schema:api.CAPTURE,provider:'Sharesight',view:{id:viewId,name:RATIO_CAPTURE_VIEW},group:{id:groupId.asset,name:RATIO_CAPTURE_GROUPS.asset},asOf:monthEnd,capturedAt:new Date(clock()).toISOString(),accounts,report:complete(got.json.report)}),{reportSha256:got.sha256});
      const candidate={...allocationRaw,monthEnd:{reportSha256:got.sha256,classification:prior.classification}};
      createOfficialRatioSourceCore().build(candidate,{sourceSha256:'0'.repeat(64),sourceBytes:1});
      allocationRaw=candidate;
    }catch(error){
      if(state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted)throw error;
    }

    result.stage='HOLDINGS';
    const holdingRows=[],holdingHashes=[];
    for(const a of accounts){const got=await getExact(`/api/v3/portfolios/${a.id}/holdings?consolidated=false`);holdingHashes.push(got.sha256);for(const h of listed(got.json,'holdings'))holdingRows.push({portfolioId:a.id,holding:{id:h?.id,inception_date:h?.inception_date}});}
    const holdingsCapturedAt=new Date(clock()).toISOString();
    result.stage='TRADES';
    const tradeRows=[],shadowTrades=[];
    for(const a of accounts)for(const t of listed(await get(`/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${d}`,RATIO_CAPTURE_BUDGET.reportBytes),'trades')){tradeRows.push({portfolioId:a.id,trade:{holding_id:t?.holding_id,transaction_date:t?.transaction_date,description_code:t?.description_code,state:t?.state}});shadowTrades.push({portfolioId:a.id,holdingId:id(t?.holding_id),date:t?.transaction_date,kind:t?.description_code,state:t?.state,value:t?.value});}
    result.stage='CASH';
    const cashAccounts=[];
    for(const a of accounts)for(const c of listed(await get(`/api/v2/portfolios/${a.id}/cash_accounts.json`),'cash_accounts')){const cid=object(c)?id(c.id):null;if(!cid)fail('SHAPE');cashAccounts.push({portfolioId:a.id,cashAccountId:cid});}
    if(cashAccounts.length>RATIO_CAPTURE_BUDGET.cashAccounts||new Set(cashAccounts.map(c=>c.cashAccountId)).size!==cashAccounts.length)fail('CASH_ACCOUNTS');
    const cashTransactions=[],cashHashes=[];
    for(const c of cashAccounts){const got=await getExact(`/api/v2/cash_accounts/${c.cashAccountId}/cash_account_transactions.json?to=${d}`);cashHashes.push(got.sha256);for(const t of listed(got.json,'cash_account_transactions'))cashTransactions.push({cashAccountId:c.cashAccountId,dateTime:t?.date_time});}
    const cashCapturedAt=new Date(clock()).toISOString();
    // The all-time window must start no later than anything it covers.
    const starts=[...holdingRows.map(r=>r.holding.inception_date),...cashTransactions.map(t=>typeof t.dateTime==='string'?t.dateTime.slice(0,10):null)].filter(date).sort();
    if(!starts.length)fail('SHAPE');
    const allStartDate=starts[0]<d?starts[0]:d;

    result.stage='PERFORMANCE';
    const reports={},window={all:allStartDate,oneYear:oneYearBefore(d)};
    for(const group of performanceCore.GROUPS)for(const period of performanceCore.PERIODS){
      const got=await getExact(performanceRoute(group,window[period],true));
      if(!object(got.json.report))fail('SHAPE');
      reports[group+'.'+period]={report:complete(got.json.report),sha256:got.sha256};
    }
    // The `top` grouping once more with `report_combined=true`: its extra list gives the provider's own return
    // for one security held in several accounts. It only ever fills a gap, so a refusal of these two requests is
    // not a refusal of the capture: both are dropped and the result is what it was without them.
    try{
      for(const period of performanceCore.PERIODS){
        const got=await getExact(performanceRoute('top',window[period],true).replace('&report_combined=false&','&report_combined=true&'));
        if(!object(got.json.report))fail('SHAPE');
        reports['topCombined.'+period]={report:complete(got.json.report),sha256:got.sha256};
      }
    }catch(error){
      if(state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted)throw error;
      for(const period of performanceCore.PERIODS)delete reports['topCombined.'+period];
    }
    // month-end-returns:v1 (owner request 2026-11-29) — the month-end reading also shows each class's two returns as they
    // stood at that day: the same two reports the latest reading uses, asked once more with the month end as their last
    // day. Four requests. Like the reading it belongs to, it only ever adds.
    if(Object.hasOwn(allocationRaw,'monthEnd'))try{
      const monthEnd=allocationRaw.monthEnd.classification.asOf,list=[];
      for(const [period,start]of [['all',allStartDate<monthEnd?allStartDate:monthEnd],['oneYear',oneYearBefore(monthEnd)]])for(const group of ['asset','stock']){
        const got=await getExact(performanceRoute(group,start,true).replace('&end_date='+d+'&','&end_date='+monthEnd+'&')),r=got.json.report;
        if(!object(r)||!Array.isArray(r.sub_totals)||!Array.isArray(r.holdings)||typeof r.percentages_annualised!=='boolean')fail('SHAPE');
        list.push({group,period,start,annualised:r.percentages_annualised,sha256:got.sha256,
          subTotals:r.sub_totals.map(s=>({name:s?.group_name,pct:typeof s?.total_gain_percent==='number'&&Number.isFinite(s.total_gain_percent)?s.total_gain_percent:null})),
          members:r.holdings.map(h=>({holdingId:id(h?.id),name:h?.group_name}))});
      }
      const withReturns={...allocationRaw,monthEnd:{...allocationRaw.monthEnd,returns:{reports:list}}};
      createOfficialRatioSourceCore().build(withReturns,{sourceSha256:'0'.repeat(64),sourceBytes:1});
      allocationRaw=withReturns;
    }catch(error){
      if(state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted)throw error;
    }
    // shadow:v1 (owner request 2026-11-29) — for each hedge or evergreen fund still held, its own confirmed buys and sells,
    // and the provider's benchmark line from each of those days to the report date. Like the month-end reading it only
    // ever adds: too many days, too little time, a refusal or an unexpected shape drops it and nothing else changes.
    // Why it was kept or dropped is noted as fixed words and counts only, for the log line.
    const shadowNote={status:'DROPPED',reason:'NO_FLOWS',days:0,done:0,plan:null,retries:0,track:null,account:null,accountDays:0,accountMore:0,accountRequests:0,accountRetries:0,rebalance:null};state.shadow=shadowNote;
    // The first real run of the account reading was refused by the provider after some four hundred requests in a row.
    // An optional chart request the provider refuses is therefore asked once more after a pause, while there is still time.
    const pause=typeof sleep==='function'?sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms));
    // A benchmark line does not depend on whose chart carries it, so the member with the fewest rows is asked: its chart is
    // the lightest, and unlike a large account's it is not answered from the provider's cache.
    const weight=new Map(accounts.map(a=>[a.id,0]));
    for(const row of [...report.holdings,...report.cash_accounts]){const pid=object(row?.portfolio)?id(row.portfolio.id):null;if(pid&&weight.has(pid))weight.set(pid,weight.get(pid)+1);}
    const carrier=[...weight].sort((a,b)=>a[1]-b[1]||a[0].localeCompare(b[0]))[0][0];
    const named=(line,code)=>line.length===1&&typeof line[0].label==='string'&&line[0].label.length<=300&&Object.hasOwn(RATIO_BENCHMARK_NAMES,code)&&line[0].label.includes(RATIO_BENCHMARK_NAMES[code]);
    const chart=async route=>{
      try{return await get(route,RATIO_CAPTURE_BUDGET.reportBytes);}
      catch(error){
        if(!(error instanceof BoundedJsonError)||error.code!=='HTTP'||state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted||clock()-started>RATIO_SHADOW_BUDGET.latestStartMs||result.requests>=RATIO_CAPTURE_BUDGET.requests-4)throw error;
        await pause(RATIO_SHADOW_BUDGET.retryPauseMs);
        return get(route,RATIO_CAPTURE_BUDGET.reportBytes);
      }
    };
    // shared-lines:v1 (2026-11-30) — a real run asked some nine hundred windows and ran out of time before the account
    // reading finished. The account reading now goes first, and every close it reads is kept here per benchmark, so a
    // fund day that falls inside those daily windows is answered from them and asks nothing.
    const sharedClose=new Map(),sharedGrowth=new Map();
    // account-shadow:v1 (owner request 2026-11-29) — the fund simulation for one whole account, which answers what its money
    // would be worth elsewhere and is not diluted by later deposits: every confirmed buy, sale and transfer out of the
    // account, netted per day, carried into the benchmark and into each part of the planned mix. It only ever adds.
    //
    // How a line is read. A window answers with its first figure labelled with the start day but standing for the close of
    // the day before, and every later figure for the close of its own day (checked read-only against the provider). Growth
    // from a trade day is therefore the report date's close over the close of the day before the trade. Old, sparse days
    // are asked one window each; the busy recent stretch is read as daily windows, each starting on the last day of the one
    // before, so the close a window cannot give for its own start day is the last figure of the window before it.
    try{
      shadowNote.account='SHAPE';
      const netOf=(name,seen=()=>{})=>{
      const tracked=accounts.find(a=>a.name===name);if(!tracked)fail('SHAPE');
      const net=new Map();
      for(const t of shadowTrades)if(t.portfolioId===tracked.id){
        // A split moves no money. Any other kind of record, an unconfirmed one or a wrongly signed amount drops the reading.
        if(t.kind==='SPLIT'&&t.state==='confirmed')continue;
        const cents=typeof t.value==='number'&&Number.isFinite(t.value)?Math.round(t.value*100):null;
        if(t.state!=='confirmed'||!date(t.date)||t.date>d||cents===null||!Number.isSafeInteger(cents)||cents===0||!(['BUY','OPENING_BALANCE'].includes(t.kind)&&cents>0||['SELL','TRANSFER_OUT'].includes(t.kind)&&cents<0))fail('SHAPE');
        net.set(t.date,(net.get(t.date)||0)+cents);
      }
      const flows=[...net].filter(([,cents])=>cents!==0).map(([day,cents])=>({date:day,cents})).sort((a,b)=>a.date.localeCompare(b.date));
      seen(flows.length);
      if(!flows.length||flows.length>RATIO_ACCOUNT_BUDGET.days||flows.some(f=>!Number.isSafeInteger(f.cents)))fail('SHAPE');
      return flows;
      };
      const flows=netOf(RATIO_ACCOUNT_SHADOW,n=>{shadowNote.accountDays=n;});
      const more=[];
      for(const name of RATIO_ACCOUNT_SHADOW_MORE)try{more.push({account:name,flows:netOf(name)});}catch{}
      const shift=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*86400000).toISOString().slice(0,10),apart=(a,b)=>Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000);
      // A flow on the report date itself grows by nothing and needs no line.
      const L=RATIO_ACCOUNT_BUDGET.tileDays;
      // The cheapest split: the first `index` days one window each, the rest as daily windows up to the report date.
      const layout=wanted=>{
        let split={cost:wanted.length,index:wanted.length};
        for(let i=0;i<wanted.length;i++){const cost=i+Math.ceil((apart(wanted[i],d)+2)/L);if(cost<split.cost)split={cost,index:i};}
        const single=wanted.slice(0,split.index),tiled=wanted.slice(split.index),tiles=[];
        if(tiled.length)for(let s=shift(tiled[0],-2);s<d;){const e=shift(s,L)<d?shift(s,L):d;tiles.push([s,e]);s=e;}
        return {single,tiled,tiles,cost:split.cost};
      };
      const own=flows.map(f=>f.date).filter(x=>x!==d);
      let {single,tiled,tiles,cost}=layout(own);
      // The further accounts' days join the same windows when that costs little more; otherwise they are left out.
      if(more.length){
        const all=[...new Set([...own,...more.flatMap(m=>m.flows.map(f=>f.date))])].filter(x=>x!==d).sort(),wider=layout(all);
        if(wider.cost<=cost+RATIO_ACCOUNT_BUDGET.moreWindows)({single,tiled,tiles}=wider);else more.length=0;
      }
      const codes=[RATIO_SHADOW_BENCHMARK,...RATIO_SHADOW_PLAN.map(p=>p[0])];
      const room=n=>{
        if(clock()-started>RATIO_SHADOW_BUDGET.latestStartMs){stick('TIME');fail('SHAPE');}
        if(result.requests+n>RATIO_CAPTURE_BUDGET.requests-4){stick('BUDGET');fail('SHAPE');}
      };
      // What exactly was wrong with a window is named, so a drop can be told apart in the log: the line was missing or
      // not numbers (LINE), under another benchmark's name (NAME), not over the asked days (DATES), or without prices (FLAT).
      const usable=(got,code,from,to)=>{
        const line=(Array.isArray(got?.lines)?got.lines:[]).filter(l=>object(l)&&l.type==='BENCHMARK'),v=line.length===1&&Array.isArray(line[0].values)?line[0].values:[],at=Array.isArray(got?.dates)?got.dates:[];
        if(v.length<2||!v.every(n=>typeof n==='number'&&Number.isFinite(n)&&n>0))return 'LINE';
        if(!named(line,code))return 'NAME';
        if(at.length!==v.length||!at.every(date)||at[0]!==from||at.at(-1)!==to)return 'DATES';
        // A line that does not move at all over more than ten days, or over its first month, has no prices there.
        const moved=v.findIndex(n=>n!==v[0]);if(moved<0?apart(from,to)>10:apart(at[0],at[moved-1])>30)return 'FLAT';
        return {at,v};
      };
      // Three real runs were dropped at three different windows. Windows are asked several at a time, and the note was a
      // single shared word that a window finishing later overwrote, so the reason shown was never the failing window's
      // own; and a request that failed in transport, rather than answering badly, was not asked again. Now the first
      // reason sticks, and a window that fails either way is asked once more after a short pause: a few times in a run at
      // most, never a third time for one window.
      let stuck=null,again=RATIO_ACCOUNT_BUDGET.retries;
      const stick=reason=>{if(stuck===null)stuck=reason;shadowNote.account=stuck;};
      const ask=async(route,code,from,to)=>{
        shadowNote.accountRequests++;
        try{return usable(await chart(route),code,from,to);}
        catch(error){
          if(state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted)throw error;
          return error instanceof BoundedJsonError&&['HTTP','TYPE','SIZE','BODY','JSON','TIMEOUT','ABORTED','CONFIG'].includes(error.code)?error.code:'OTHER';
        }
      };
      const window=async(code,from,to)=>{
        const route=`/api/v3/portfolios/${carrier}/performance_index_chart?benchmark_code=${code}&consolidated=false&end_date=${to}&grouping=ungrouped&start_date=${from}`;
        let read=await ask(route,code,from,to);
        if(typeof read==='string'&&stuck===null&&again>0&&clock()-started<=RATIO_SHADOW_BUDGET.latestStartMs&&result.requests<RATIO_CAPTURE_BUDGET.requests-4){
          again--;shadowNote.accountRetries++;await pause(RATIO_ACCOUNT_BUDGET.retryPauseMs);
          read=await ask(route,code,from,to);
        }
        if(typeof read==='string'){stick(read);fail('SHAPE');}
        return read;
      };
      const P=RATIO_ACCOUNT_BUDGET.parallel,ppmOf=n=>{const ppm=Math.round(n*1000000);if(!Number.isSafeInteger(ppm)||ppm<1||ppm>1000000000){stick('RANGE');fail('SHAPE');}return ppm;},lines=[],growths=[];
      for(const code of codes){
        const growth=new Map();
        for(let i=0;i<single.length;i+=P){
          const batch=single.slice(i,i+P);room(batch.length);
          for(const [from,w]of await Promise.all(batch.map(async from=>[from,await window(code,from,d)])))growth.set(from,ppmOf(w.v.at(-1)/w.v[0]));
        }
        sharedGrowth.set(code,growth);
        if(tiles.length){
          const read=[];
          for(let i=0;i<tiles.length;i+=P){const batch=tiles.slice(i,i+P);room(batch.length);read.push(...await Promise.all(batch.map(([s,e])=>window(code,s,e))));}
          // Every close from the day before the first window to the report date, in the first window's own units.
          const close=new Map();let scale=null;
          for(const [k,w]of read.entries()){
            const [s,e]=tiles[k];
            // One figure per day, or the window is not the daily one this arithmetic needs.
            if(w.at.length!==apart(s,e)+1||w.at.some((x,i)=>x!==shift(s,i))){stick('DAILY');fail('SHAPE');}
            const base=shift(s,-1);
            if(scale===null){close.set(base,1);scale=1/w.v[0];}
            else{if(!close.has(base)){stick('LINK');fail('SHAPE');}scale=close.get(base)/w.v[0];}
            for(let i=1;i<w.v.length;i++)close.set(w.at[i],w.v[i]*scale);
          }
          if(!close.has(d)){stick('LINK');fail('SHAPE');}
          sharedClose.set(code,close);
          for(const x of tiled){const before=shift(x,-1);if(!close.has(before)){stick('LINK');fail('SHAPE');}growth.set(x,ppmOf(close.get(d)/close.get(before)));}
        }
        growths.push(growth);lines.push({code,growth:flows.map(f=>({from:f.date,ppm:f.date===d?1000000:growth.get(f.date)}))});
        if(lines.at(-1).growth.some(g=>!Number.isSafeInteger(g.ppm)))fail('SHAPE');
      }
      const carried={...allocationRaw,accountShadow:{account:RATIO_ACCOUNT_SHADOW,through:d,flows,lines}};
      stick('BUILD');
      createOfficialRatioSourceCore().build(carried,{sourceSha256:'0'.repeat(64),sourceBytes:1});
      allocationRaw=carried;stuck='KEPT';shadowNote.account='KEPT';
      // account-shadow-more:v1 — each further account from the lines already read; one that does not build is left out.
      const extra=[];
      for(const m of more){
        const item={account:m.account,through:d,flows:m.flows,lines:codes.map((code,k)=>({code,growth:m.flows.map(f=>({from:f.date,ppm:f.date===d?1000000:growths[k].get(f.date)}))}))};
        try{createOfficialRatioSourceCore().build({...allocationRaw,accountShadows:[...extra,item]},{sourceSha256:'0'.repeat(64),sourceBytes:1});extra.push(item);}catch{}
      }
      if(extra.length){allocationRaw={...allocationRaw,accountShadows:extra};shadowNote.accountMore=extra.length;}
    }catch(error){
      if(state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted)throw error;
      if(error instanceof BoundedJsonError&&shadowNote.account==='BENCHMARK')shadowNote.account=['HTTP','TYPE','SIZE','BODY','JSON','TIMEOUT','ABORTED','CONFIG'].includes(error.code)?error.code:'OTHER';
    }
    const one=async(from,code)=>{
      if(from===d)return {from,ppm:1000000};
      // The same arithmetic as a window of its own: the report date's close over the close of the day before.
      // A day the account reading asked as a window of its own is the very same window: it is not asked twice.
      if(Number.isSafeInteger(sharedGrowth.get(code)?.get(from)))return {from,ppm:sharedGrowth.get(code).get(from)};
      const have=sharedClose.get(code),before=new Date(Date.parse(from+'T00:00:00Z')-86400000).toISOString().slice(0,10);
      if(have&&have.has(before)&&have.has(d)){const ppm=Math.round(have.get(d)/have.get(before)*1000000);if(Number.isSafeInteger(ppm)&&ppm>=1&&ppm<=1000000000)return {from,ppm};}
      const got=await chart(`/api/v3/portfolios/${carrier}/performance_index_chart?benchmark_code=${code}&consolidated=false&end_date=${d}&grouping=ungrouped&start_date=${from}`);
      const line=(Array.isArray(got?.lines)?got.lines:[]).filter(l=>object(l)&&l.type==='BENCHMARK'),v=line.length===1&&Array.isArray(line[0].values)?line[0].values:[],at=Array.isArray(got?.dates)?got.dates:[];
      if(!named(line,code))fail('SHAPE');
      if(!v.length||!v.every(n=>typeof n==='number'&&Number.isFinite(n)&&n>0)||at.length!==v.length||!at.every(date))fail('SHAPE');
      // A line that does not move for its first month, or at all over more than ten days, is a benchmark without prices
      // for that stretch. Its growth would silently read as nothing, so the reading is refused instead.
      const moved=v.findIndex(n=>n!==v[0]),apart=(a,b)=>(Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000;
      if(moved<0?apart(from,d)>10:apart(at[0],at[moved-1])>30)fail('SHAPE');
      const ppm=Math.round(v.at(-1)/v[0]*1000000);if(!Number.isSafeInteger(ppm)||ppm<1||ppm>1000000000)fail('SHAPE');
      return {from,ppm};
    };
    try{
      const fundRows=new Map();
      projection.positions.forEach((p,i)=>{if(['对冲基金','常青基金'].includes(p.sharesightCategory)){const hid=id(report.holdings[i]?.id);if(hid)fundRows.set(hid,p.sourceRow);}});
      const byHolding=new Map();
      for(const t of shadowTrades)if(t.holdingId&&fundRows.has(t.holdingId)){const list=byHolding.get(t.holdingId)||[];list.push(t);byHolding.set(t.holdingId,list);}
      const flows=[],days=new Set();
      for(const [hid,list]of byHolding){
        const own=[];
        for(const t of list){
          const cents=typeof t.value==='number'&&Number.isFinite(t.value)?Math.round(t.value*100):null;
          if(t.state!=='confirmed'||!date(t.date)||t.date>d||cents===null||!Number.isSafeInteger(cents)||cents===0||!(['BUY','OPENING_BALANCE'].includes(t.kind)&&cents>0||t.kind==='SELL'&&cents<0)){own.length=0;break;}
          own.push({sourceRow:fundRows.get(hid),date:t.date,cents});
        }
        for(const f of own){flows.push(f);days.add(f.date);}
      }
      shadowNote.days=days.size;
      if(!flows.length)fail('SHAPE');
      if(days.size>RATIO_SHADOW_BUDGET.days){shadowNote.reason='DAYS';fail('SHAPE');}
      shadowNote.reason='BENCHMARK';
      // A real run lost the planned mix to one refused request among some three hundred. A line that fails, in transport
      // or in content, is asked once more after a short pause: a few times in a run at most, never a third time.
      let fundRetries=RATIO_SHADOW_BUDGET.retries;
      const twice=async(from,code)=>{
        try{return await one(from,code);}
        catch(error){
          if(state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted||fundRetries<=0||clock()-started>RATIO_SHADOW_BUDGET.latestStartMs||result.requests>=RATIO_CAPTURE_BUDGET.requests-4)throw error;
          fundRetries--;shadowNote.retries++;await pause(RATIO_ACCOUNT_BUDGET.retryPauseMs);
          return one(from,code);
        }
      };
      const read=async(code,count)=>{
        const out=[],pending=[...days].sort();
        while(pending.length){
          const batch=pending.splice(0,RATIO_SHADOW_BUDGET.parallel);
          // Stop while there is still room for everything that must follow; this never spends the capture's own budget.
          if(clock()-started>RATIO_SHADOW_BUDGET.latestStartMs){shadowNote[count==='done'?'reason':'plan']='TIME';fail('SHAPE');}
          if(result.requests+batch.length>RATIO_CAPTURE_BUDGET.requests-4){shadowNote[count==='done'?'reason':'plan']='BUDGET';fail('SHAPE');}
          out.push(...await Promise.all(batch.map(from=>twice(from,code))));if(count==='done')shadowNote.done=out.length;
        }
        return out;
      };
      const growth=await read(RATIO_SHADOW_BENCHMARK,'done');
      // shadow-scope:v1 (after an independent recheck, 2026-11-29) — the day each compared fund's value was last priced, so
      // the page can say how old the figure set beside a daily benchmark is, and a fund not yet priced since it was bought
      // can be left out. One small request per fund; any trouble leaves the dates out and the reading as it was.
      let priced=[];
      try{
        const instrument=new Map();projection.positions.forEach((p,i)=>{const iid=id(report.holdings[i]?.instrument?.id);if(iid)instrument.set(p.sourceRow,iid);});
        const rows=[...new Set(flows.map(f=>f.sourceRow))].sort((a,b)=>a-b);
        for(let i=0;i<rows.length;i+=RATIO_SHADOW_BUDGET.parallel){
          const batch=rows.slice(i,i+RATIO_SHADOW_BUDGET.parallel);
          if(clock()-started>RATIO_SHADOW_BUDGET.latestStartMs||result.requests+batch.length>RATIO_CAPTURE_BUDGET.requests-4)fail('SHAPE');
          priced.push(...await Promise.all(batch.map(async row=>{
            if(!instrument.has(row))return null;
            const got=await chart(`/api/v3/custom_investment/${instrument.get(row)}/prices?end_date=${d}&per_page=5`);
            const days=(Array.isArray(got?.prices)?got.prices:[]).map(p=>p?.last_traded_on).filter(x=>date(x)&&x<=d).sort();
            return days.length?{sourceRow:row,on:days.at(-1)}:null;
          })));
        }
        priced=priced.filter(Boolean);
      }catch(error){
        if(state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted)throw error;
        priced=[];
      }
      const candidate={...allocationRaw,shadow:{benchmark:RATIO_SHADOW_BENCHMARK,through:d,flows:flows.sort((a,b)=>a.sourceRow-b.sourceRow||a.date.localeCompare(b.date)||a.cents-b.cents),growth,...(priced.length?{prices:priced}:{})}};
      shadowNote.reason='BUILD';
      createOfficialRatioSourceCore().build(candidate,{sourceSha256:'0'.repeat(64),sourceBytes:1});
      allocationRaw=candidate;shadowNote.status='KEPT';shadowNote.reason=null;
      // shadow-plan:v1 — the planned mix is a further reading on top: its own refusal leaves the benchmark reading as it is.
      try{
        shadowNote.plan='BENCHMARK';
        const parts=[];for(const [code,bp]of RATIO_SHADOW_PLAN)parts.push({code,bp,growth:await read(code,'plan')});
        const planned={...allocationRaw,shadow:{...allocationRaw.shadow,plan:{parts}}};
        shadowNote.plan='BUILD';
        createOfficialRatioSourceCore().build(planned,{sourceSha256:'0'.repeat(64),sourceBytes:1});
        allocationRaw=planned;shadowNote.plan='KEPT';
      }catch(error){
        if(state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted)throw error;
        if(error instanceof BoundedJsonError&&shadowNote.plan==='BENCHMARK')shadowNote.plan=['HTTP','TYPE','SIZE','BODY','JSON','TIMEOUT','ABORTED','CONFIG'].includes(error.code)?error.code:'OTHER';
      }
    }catch(error){
      if(state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted)throw error;
      if(error instanceof BoundedJsonError&&shadowNote.reason==='BENCHMARK')shadowNote.reason=['HTTP','TYPE','SIZE','BODY','JSON','TIMEOUT','ABORTED','CONFIG'].includes(error.code)?error.code:'OTHER';
    }
    // plan-rebalance:v1 (owner request 2026-11-30) — the planned mix put back to its fixed parts at the start of each year.
    // Besides each flow's own growth that needs each part's growth from every 1 January since the first flow; most of
    // those days lie inside the windows already read and ask nothing. It only ever adds: without it the mix is held.
    try{
      const firsts=[];
      if(Object.hasOwn(allocationRaw.shadow||{},'plan'))firsts.push(...allocationRaw.shadow.flows.map(f=>f.date));
      for(const a of [allocationRaw.accountShadow,...(allocationRaw.accountShadows||[])])if(a)firsts.push(a.flows[0].date);
      const dates=[];
      if(firsts.length)for(let y=Number(firsts.sort()[0].slice(0,4))+1;y+'-01-01'<=d;y++)dates.push(y+'-01-01');
      if(dates.length){
        shadowNote.rebalance='BENCHMARK';
        const parts=[];
        for(const [code]of RATIO_SHADOW_PLAN){
          const ppm=[];
          for(const from of dates){
            if(clock()-started>RATIO_SHADOW_BUDGET.latestStartMs){shadowNote.rebalance='TIME';fail('SHAPE');}
            if(result.requests>=RATIO_CAPTURE_BUDGET.requests-4){shadowNote.rebalance='BUDGET';fail('SHAPE');}
            ppm.push((await one(from,code)).ppm);
          }
          parts.push({code,ppm});
        }
        const anchored={...allocationRaw,planAnchors:{through:d,dates,parts}};
        shadowNote.rebalance='BUILD';
        createOfficialRatioSourceCore().build(anchored,{sourceSha256:'0'.repeat(64),sourceBytes:1});
        allocationRaw=anchored;shadowNote.rebalance='KEPT';
      }
    }catch(error){
      if(state.deadlineExceeded||state.budgetExceeded||deadlineSignal.aborted)throw error;
      if(error instanceof BoundedJsonError&&shadowNote.rebalance==='BENCHMARK')shadowNote.rebalance=['HTTP','TYPE','SIZE','BODY','JSON','TIMEOUT','ABORTED','CONFIG'].includes(error.code)?error.code:'OTHER';
    }
    // plan-track:v1 was withdrawn on 2026-11-29, the day it was added. The provider's index line of an account is not
    // time-weighted: it is the gain so far over the money put in so far, so later deposits dilute it, and setting it
    // beside a benchmark's plain growth is not a comparison. The owner caught it. Nothing reads that chart any more;
    // the note keeps its field so the log line's shape is unchanged.
    token=null;

    // ---- build with the existing pure builders; nothing is computed here ----
    result.stage='BUILD';
    const official=createOfficialRatioSourceCore(),returns=createAggregateReturnsCore();
    // The ranking does not depend on the original's hash, so the targets can be taken before the original exists.
    const provisional=official.build(allocationRaw,{sourceSha256:'0'.repeat(64),sourceBytes:1}).input;
    // A joined row is asked for whole first, then as its own security where the provider totals nothing for it.
    const performance=returns.settleTop(provisional.exposure,topTargets=>performanceCore.build({schema:performanceCore.CAPTURE,asOf:d,allStartDate,accounts,reports,
      holdings:{sha256:sha(holdingHashes.join('|')),capturedAt:holdingsCapturedAt,rows:holdingRows},trades:{rows:tradeRows},
      cash:{sha256:sha(cashHashes.join('|')),capturedAt:cashCapturedAt,accounts:cashAccounts,transactions:cashTransactions}},{topTargets}));
    const raw={schemaVersion:'sharesight-private-performance-v1',accounts:[...allocationRaw.accounts],allocation:allocationRaw,performance,performanceCapturedAt:new Date(clock()).toISOString()};
    const originalBytes=Buffer.from(JSON.stringify(raw));
    const allocation=official.build(allocationRaw,{sourceSha256:sha(originalBytes),sourceBytes:originalBytes.length}).input;
    const inputBytes=Buffer.from(JSON.stringify({...allocation,schema:'fee-console.ratio-sources.v3',performance}));
    if(originalBytes.length>RATIO_CAPTURE_BUDGET.objectBytes||inputBytes.length>RATIO_CAPTURE_BUDGET.objectBytes)fail('OBJECT_SIZE');

    // ---- the same association check the publication step will repeat ----
    result.stage='VERIFY';
    try{createRatioSourceCore(scope).verifyBrowserSourceAssociations(JSON.parse(originalBytes),JSON.parse(inputBytes),{scopeHash:expectedScopeSha256,now:new Date(clock())});}catch{fail('ASSOCIATION');}

    // ---- pin both objects, create-only ----
    result.stage='UPLOAD';
    const bundleId=sha(Buffer.concat([originalBytes,inputBytes])),prefix='inputs/'+bundleId+'/';
    const upload=async(name,bytes)=>{
      // Create-only: a precondition failure means an object of this exact content already exists.
      const created=await request('https://storage.googleapis.com/upload/storage/v1/b/'+RATIO_BUCKET+'/o?uploadType=media&name='+encodeURIComponent(name)+'&ifGenerationMatch=0',
        {method:'POST',headers:{Authorization:'Bearer '+env.RATIO_STORAGE_ACCESS_TOKEN,'Content-Type':'application/json'},body:bytes},65536,false,[200,400,401,403,404,412]);
      // A refusal is named by the service's own numeric code only; its message is never read.
      if(object(created)&&Object.hasOwn(created,'error')){const n=created.error?.code;fail(n===412?'OBJECT_EXISTS':n===401?'UPLOAD_UNAUTHORIZED':n===403?'UPLOAD_FORBIDDEN':n===400?'UPLOAD_BAD_REQUEST':n===404?'UPLOAD_NOT_FOUND':'UPLOAD_REFUSED');}
      if(!object(created)||created.bucket!==RATIO_BUCKET||created.name!==name||typeof created.generation!=='string'||!/^[1-9][0-9]{0,29}$/.test(created.generation)||Number(created.size)!==bytes.length)fail('UPLOAD_RESPONSE');
      return {name,generation:created.generation,sha256:sha(bytes)};
    };
    const original=await upload(prefix+'original.json',originalBytes),input=await upload(prefix+'input.json',inputBytes);
    originalBytes.fill(0);inputBytes.fill(0);
    Object.assign(result,{status:'CAPTURED',stage:'COMPLETE',code:null,bundleId,original,input});
    return result;
  }catch(error){
    // Only fixed codes. No message, URL, status text, header or body reaches the result.
    result.status='REFUSED';result.bundleId=null;result.original=null;result.input=null;
    const bounded=error instanceof BoundedJsonError;
    result.code=state.budgetExceeded?'RATIO_CAPTURE_BUDGET':state.deadlineExceeded?'RATIO_CAPTURE_DEADLINE':bounded?'RATIO_CAPTURE_TRANSPORT':safeCode(error);
    // Value-free facts of this helper's own error class, for the log line only.
    if(bounded&&!state.budgetExceeded&&!state.deadlineExceeded){const d=boundedJsonTransportDiagnostic(error);state.transport={phase:d?.phase||'RESPONSE',category:d?.category||'REJECTED',kind:['HTTP','TYPE','SIZE','BODY','JSON','TIMEOUT','ABORTED','CONFIG'].includes(error.code)?error.code:'OTHER'};}
    return result;
  }
}

export function saveRatioCapture(file,value){
  const safe=validateRatioCapture(value);
  if(!RATIO_CAPTURE_STAGES.includes(safe.stage)||!(safe.code===null||RATIO_CAPTURE_CODES.includes(safe.code))||safe.requests>RATIO_CAPTURE_BUDGET.requests)throw Error('RATIO_CAPTURE_RESULT_REFUSED');
  const tmp=file+'.pending';fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(safe)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,file);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  (async()=>{
    try{
      if(process.argv.length!==3||process.argv[2]!=='--capture'||!process.env.RUNNER_TEMP||!path.isAbsolute(process.env.RUNNER_TEMP))throw Error();
      const eventBytes=fs.readFileSync(process.env.GITHUB_EVENT_PATH);if(eventBytes.length>1024*1024)throw Error();
      let transport=null,shadow=null;
      const result=await runRatioApiCapture({env:process.env,event:JSON.parse(eventBytes),onTransport:t=>{transport=t;},onShadow:t=>{shadow=t;}});
      saveRatioCapture(path.join(process.env.RUNNER_TEMP,RATIO_CAPTURE_FILE),result);
      // The log carries the stage and code only; hashes and generations stay in the runner's private file.
      console.log(JSON.stringify({schema:result.schema,status:result.status,stage:result.stage,code:result.code,requests:result.requests,transport,shadow}));
      process.exitCode=result.status==='CAPTURED'?0:1;
    }catch{console.error('RATIO_CAPTURE_ENTRY_REFUSED');process.exitCode=1;}
  })();
}
