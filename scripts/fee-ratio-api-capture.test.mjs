// Synthetic identifiers, names, amounts and credentials only. Every request
// below is answered by an in-memory stub; the real network is never reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {runRatioApiCapture,RATIO_CAPTURE_BUDGET,RATIO_SHADOW_PLAN,RATIO_TRACK_ACCOUNT,RATIO_BENCHMARK_NAMES,RATIO_CAPTURE_CODES,RATIO_CAPTURE_STAGES,RATIO_CAPTURE_GROUPS,RATIO_CAPTURE_VIEW} from './fee-ratio-api-capture.mjs';
import {RATIO_SCHEDULE_CRON,RATIO_SCHEDULE_PREVIOUS,executeRatioCloud,validateRatioCapture,RATIO_BUCKET,RATIO_OWNER} from './fee-ratio-cloud-runtime.mjs';
import {validateRatioCloudPlan} from './fee-ratio-cloud-publish.mjs';
import {createRatioSourceCore} from './fee-ratio-source-core.mjs';
import {syntheticCapture} from './fee-ratio-api-source.test.mjs';
globalThis.fetch=async()=>{throw Error('OFFLINE_TEST_NETWORK_FORBIDDEN');};

const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const MAIN='a'.repeat(40),D='2026-11-10',NOW=new Date('2026-11-10T10:00:00.000Z'),API='https://api.sharesight.com',RUN='4242';
const SECRET='synthetic-client-secret-not-real',CLIENT='synthetic-client-id-not-real',TOKEN='synthetic-access-token-not-real-0123456789',STORAGE='synthetic-storage-token-not-real-0123456789';
const FEE={mainSha:'e'.repeat(40),accountingThrough:'2026-11-07',dataSha256:'1'.repeat(64),healthSha256:'2'.repeat(64)};
const PLAN=(extra={})=>({mode:'publish-api',previousBodySha256:'b'.repeat(64),asOf:D,fee:{...FEE},...extra});
// The shared synthetic report covers six of its ten members; give the other four a cash row so the report itself names all ten.
const base=()=>{const c=syntheticCapture();c.view.name=RATIO_CAPTURE_VIEW;c.group.name=c.report.custom_group.name=RATIO_CAPTURE_GROUPS.asset;const seen=new Set([...c.report.holdings,...c.report.cash_accounts].map(r=>r.portfolio.id));
  c.accounts.filter(a=>!seen.has(a.id)).forEach((a,i)=>{c.report.cash_accounts.push({...c.report.cash_accounts[0],id:7100+i,key:7100+i,value:6,portfolio:{id:a.id,consolidated:false,name:a.name}});c.report.value=Math.round(c.report.value*100+600)/100;});return c;};
const accounts=base().accounts,scopeSha=sha(JSON.stringify(accounts.map(a=>a.name).sort()));
const dispatch=(plan=PLAN(),extra={})=>{
  const text=JSON.stringify(plan),event={sender:{id:RATIO_OWNER},repository:{full_name:'huanwujoy-crypto/fee-console'},inputs:{ratio_main:MAIN,ratio_plan:text}};
  const env={GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ATTEMPT:'1',GITHUB_REF:'refs/heads/main',GITHUB_REPOSITORY:'huanwujoy-crypto/fee-console',GITHUB_ACTOR_ID:String(RATIO_OWNER),GITHUB_SHA:MAIN,GITHUB_RUN_ID:RUN,RATIO_PLAN:text,
    FEE_CLOUD_SHARESIGHT_CLIENT_ID:CLIENT,FEE_CLOUD_SHARESIGHT_CLIENT_SECRET:SECRET,RATIO_STORAGE_ACCESS_TOKEN:STORAGE,...extra};
  return {event,env};
};
const GROUP_IDS={asset:880,income:881,top:882,stock:883},STOCK=['美国底仓','美国科技','非美发达','新兴市场'],FUNDS=['VC/PE','对冲基金','常青基金'];
const GROUPING={asset:g=>g,income:g=>FUNDS.includes(g)?'Bucket '+FUNDS.indexOf(g):'Bucket other',top:()=>'Bucket all',stock:g=>STOCK.includes(g)?'Bucket equities':'Bucket rest'};
const route=(group,start,sales)=>`${API}/api/v3/portfolios/39000/performance?consolidated=true&custom_group_id=${GROUP_IDS[group]}&end_date=${D}&grouping=custom_group&include_limited=true&include_sales=${sales}&report_combined=false&start_date=${start}`;
function performanceReport(group,start,annualised){
  const r=base().report,asset=new Map(r.holdings.map(h=>[h.id,h.group_name]));
  r.start_date=start;r.include_sales=true;r.percentages_annualised=annualised;r.total_gain=321.5;r.total_gain_percent=4.25;r.custom_group={id:GROUP_IDS[group],name:RATIO_CAPTURE_GROUPS[group]};
  r.holdings=r.holdings.map((h,i)=>({...h,group_name:GROUPING[group](asset.get(h.id)),total_gain:10+i,total_gain_percent:1+i/8}));
  r.sub_totals=[...new Set(r.holdings.map(h=>h.group_name))].map((group_name,n)=>({group_id:9,group_name,value:50+n,total_gain:5+n,total_gain_percent:2+n/4}));
  r.cash_accounts=r.cash_accounts.map(c=>({...c,total_gain:null,total_gain_percent:null}));
  return r;
}
// The `top` grouping once more with report_combined=true: the same report plus one merged row per security.
const combinedRoute=start=>route('top',start,true).replace('&report_combined=false&','&report_combined=true&');
function combinedReport(start,annualised){
  const r=performanceReport('top',start,annualised),merged=new Map();
  for(const h of r.holdings){const k=h.instrument.market_code+'|'+h.instrument.code,old=merged.get(k)||{instrument:{...h.instrument},portfolios:[],value:0,total_gain_percent:(annualised?30:3)+merged.size/8,id:null};
    old.portfolios.push({id:h.portfolio.id,name:h.portfolio.name});old.value+=h.value;merged.set(k,old);}
  r.report_combined=true;r.combined_holdings=[...merged.values()];return r;
}
const MONTH_END='2026-10-31';
// benchmark-name:v1 — what the provider calls each benchmark; a line under another name is refused.
const LABEL={'SPY.NYSE':'Synthetic Trust - S&P 500 ETF','MXUS.LSE':'Synthetic plc - MSCI USA UCITS ETF','USSC.LSE':'Synthetic - MSCI USA Small Cap Value Weighted UCITS ETF','QQQ.NASDAQ':'Synthetic QQQ Trust','EFA.NYSE':'Synthetic - MSCI EAFE ETF','EIMI.LSE':'Synthetic - Core MSCI EM IMI UCITS ETF'};
function monthEndReport(report){const r=structuredClone(report);for(const k of ['start_date','end_date'])if(Object.hasOwn(r,k))r[k]=MONTH_END;r.holdings[0].value=Math.round(r.holdings[0].value*100+100)/100;r.value=Math.round(r.value*100+100)/100;return r;}
function routes(edit=()=>{}){
  const b=base(),holdingsOf=a=>b.report.holdings.filter(h=>h.portfolio.id===a.id),cashOf=a=>b.report.cash_accounts.filter(c=>c.portfolio.id===a.id);
  const r=new Map([
    [API+'/oauth2/token',{access_token:TOKEN,token_type:'Bearer'}],
    [API+'/api/v3/portfolios?consolidated=true',{portfolios:[{id:39000,name:RATIO_CAPTURE_VIEW,consolidated:true,currency_code:'USD'}]}],
    [API+'/api/v2/portfolios.json',{portfolios:[...accounts,{id:777,name:'Invented outsider'}]}],
    [API+'/api/v2/groups.json',{groups:Object.entries(RATIO_CAPTURE_GROUPS).map(([k,name])=>({id:GROUP_IDS[k],name}))}],
    [route('asset',D,false),{report:b.report}],
    // month-end:v1 — the same report at the last day of the previous month, with one holding worth 1.00 more than today.
    [route('asset',MONTH_END,false).replace('&end_date='+D+'&','&end_date='+MONTH_END+'&'),{report:monthEndReport(b.report)}],
    ...accounts.map(a=>[`${API}/api/v3/portfolios/${a.id}/holdings?consolidated=false`,{holdings:holdingsOf(a).map(h=>({id:h.id,inception_date:'2020-03-04'}))}]),
    ...accounts.map(a=>[`${API}/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${D}`,{trades:holdingsOf(a).map((h,i)=>({id:h.id*10,holding_id:h.id,transaction_date:'2020-03-04',description_code:i===0?'OPENING_BALANCE':'BUY',state:'confirmed'}))}]),
    ...accounts.map(a=>[`${API}/api/v2/portfolios/${a.id}/cash_accounts.json`,{cash_accounts:cashOf(a).map(c=>({id:c.id,name:c.name}))}]),
    ...b.report.cash_accounts.map(c=>[`${API}/api/v2/cash_accounts/${c.id}/cash_account_transactions.json?to=${D}`,{cash_account_transactions:[{id:c.id*10,date_time:'2019-05-06T00:00:00.000Z',amount:6}]}]),
    ...Object.keys(GROUP_IDS).flatMap(g=>[[route(g,'2019-05-06',true),{report:performanceReport(g,'2019-05-06',true)}],[route(g,'2025-11-10',true),{report:performanceReport(g,'2025-11-10',false)}]]),
    [combinedRoute('2019-05-06'),{report:combinedReport('2019-05-06',true)}],[combinedRoute('2025-11-10'),{report:combinedReport('2025-11-10',false)}]]);
  edit(r,b);return r;
}
const UPLOAD='https://storage.googleapis.com/upload/storage/v1/b/'+RATIO_BUCKET+'/o?uploadType=media&name=';
function stub(map,{exists=false,refuse=null,busy=null}={}){
  const calls=[],objects=new Map();let generation=100;
  const reply=(url,value,status=200)=>{const body=new TextEncoder().encode(JSON.stringify(value));let sent=false;
    return {url,status,redirected:false,ok:status===200,headers:{get:k=>k.toLowerCase()==='content-type'?'application/json':null},body:{getReader(){return {read:async()=>sent?{done:true}:(sent=true,{done:false,value:body}),cancel:async()=>{},releaseLock(){}};}}};};
  const fetchImpl=async(url,init)=>{
    calls.push({url,method:init.method,auth:init.headers.Authorization||null,redirect:init.redirect});
    if(url.startsWith(UPLOAD)){
      const name=decodeURIComponent(url.slice(UPLOAD.length).split('&')[0]);
      if(!url.endsWith('&ifGenerationMatch=0')||init.method!=='POST')throw new TypeError('unexpected upload');
      if(exists)return reply(url,{error:{code:412}},412);
      if(refuse)return reply(url,{error:{code:refuse,message:'Invented remote text with account 1234567'}},refuse);
      objects.set(name,Buffer.from(init.body));return reply(url,{bucket:RATIO_BUCKET,name,generation:String(++generation),size:String(init.body.length)});
    }
    if(!map.has(url))throw new TypeError('unexpected synthetic route');
    // A route listed as busy answers 429 that many times before it answers.
    if(busy?.get(url)>0){busy.set(url,busy.get(url)-1);return reply(url,{error:'Invented busy text'},429);}
    return reply(url,map.get(url));
  };
  return {fetchImpl,calls,objects};
}
const run=async(map=routes(),{plan,env,stubOptions,scope=scopeSha}={})=>{
  const s=stub(map,stubOptions),d=dispatch(plan,env),pauses=[];let shadow=null;
  const result=await runRatioApiCapture({env:d.env,event:d.event,now:NOW,clock:()=>NOW.getTime(),fetchImpl:s.fetchImpl,onShadow:n=>{shadow=n;},sleep:async ms=>{pauses.push(ms);},...(scope===null?{}:{expectedScopeSha256:scope})});
  return {result,shadow,pauses,...s,...d};
};
const leakFree=result=>{const text=JSON.stringify(result);for(const secret of [SECRET,CLIENT,TOKEN,STORAGE,'Synthetic','IB-HK','TQQQ','39000','2020-03-04'])assert.equal(text.includes(secret),false,secret);};

test('one capture reads fixed routes, builds an API original with performance and pins both objects create-only',async()=>{
  const {result,calls,objects}=await run();
  assert.deepEqual([result.status,result.stage,result.code],['CAPTURED','COMPLETE',null]);
  // token + 3 discovery + classification + 10 holdings + 10 trades + 10 cash lists + one ledger per cash account + 8 reports + 2 combined reports + 2 uploads
  // …and, since month-end:v1, the classification once more at the previous month end
  // …and, since plan-track:v1, the tracked account's own line for its first window (refused here: this fixture has none)
  const expected=1+3+1+1+10+10+10+base().report.cash_accounts.length+8+2+1+2;assert.equal(result.requests,expected);assert.equal(calls.length,expected);
  assert.deepEqual(calls.filter(c=>c.method!=='GET').map(c=>[c.method,c.url.split('?')[0]]),[['POST',API+'/oauth2/token'],['POST',UPLOAD.split('?')[0]],['POST',UPLOAD.split('?')[0]]]);
  assert.equal(calls.every(c=>c.redirect==='error'),true);
  // The Sharesight token never goes to storage, and the storage token never goes to Sharesight.
  assert.equal(calls.filter(c=>c.url.startsWith(API)).every(c=>c.auth===null||c.auth==='Bearer '+TOKEN),true);assert.equal(calls.filter(c=>c.url.startsWith(UPLOAD)).every(c=>c.auth==='Bearer '+STORAGE),true);
  const original=objects.get(result.original.name),input=objects.get(result.input.name);
  assert.deepEqual([result.original.sha256,result.input.sha256,result.bundleId],[sha(original),sha(input),sha(Buffer.concat([original,input]))]);
  assert.match(result.original.name,/^inputs\/[a-f0-9]{64}\/original\.json$/);assert.equal(objects.size,2);
  const raw=JSON.parse(original),prepared=JSON.parse(input);
  assert.deepEqual([raw.schemaVersion,raw.allocation.schemaVersion,raw.allocation.source.transport,raw.performance.transport,prepared.schema],['sharesight-private-performance-v1','sharesight-api-full-v1','official-api','official-api','fee-console.ratio-sources.v3']);
  assert.deepEqual(raw.performance.reports.map(r=>[r.period,r.startDate,r.endDate]),[['all','2019-05-06',D],['oneYear','2025-11-10',D]]);
  assert.equal(raw.performance.topHoldings.targets.length,21);assert.deepEqual(raw.performance.topHoldings.targets.filter(t=>t.category==='二级市场ETF').map(t=>[t.name.includes('TQQQ')||t.members[0].securityCode==='TQQQ',t.basis]),[[true,'direct-holdings-only']]);assert.equal(raw.performance.inceptionEvidence.members.some(m=>m.dateKind==='holding-opening-balance'),true);
  assert.equal(prepared.book.sourceSha256,sha(original));
  // month-end:v1 — the second reading is in the original as its own rows and in the input as six totals only.
  {const now=prepared.classification.assetAllocation,then=now.monthEnd;
    assert.deepEqual(Object.keys(raw.allocation.monthEnd).sort(),['classification','reportSha256']);assert.equal(raw.allocation.monthEnd.classification.asOf,MONTH_END);
    assert.deepEqual(Object.keys(then).sort(),['asOf','totalCents','valueCents']);assert.equal(then.asOf,MONTH_END);assert.equal(then.totalCents,now.totalCents+100);
    assert.equal(then.valueCents.length,6);assert.equal(then.valueCents.reduce((n,v)=>n+v,0),then.totalCents);assert.equal(then.valueCents.filter((v,i)=>v!==now.groups[i].valueCents).length,1);}
  // What it pinned passes the same association check the publication step repeats.
  const facts=createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  assert.deepEqual(facts.sourceDates,{classification:D,exposure:D,performance:D});
  assert.doesNotMatch(original.toString(),/libfile_|workbook|xlsx|mtime/i);
  // The result is hashes and generations only, bound to this plan, main and run.
  leakFree(result);validateRatioCapture(result,{planSha256:result.planSha256,mainSha:MAIN,runId:RUN});
  assert.throws(()=>validateRatioCapture(result,{planSha256:result.planSha256,mainSha:MAIN,runId:'1'}));assert.throws(()=>validateRatioCapture({...result,extra:1}));assert.throws(()=>validateRatioCapture({...result,original:{...result.original,name:'inputs/x/original.json'}}));
});

test('the capture step refuses any publication secret, a different plan mode, a stale date and the real scope mismatch before a request',async()=>{
  for(const key of ['FEE_RATIO_MANAGER_TOKEN','FEE_DATA_KEY','FEE_ECON_GIST_ID','GITHUB_TOKEN','GH_TOKEN','NODE_OPTIONS']){const r=await run(routes(),{env:{[key]:'x'}});assert.deepEqual([r.result.status,r.result.stage,r.result.code,r.calls.length],['REFUSED','ADMISSION','RATIO_CAPTURE_ENVIRONMENT',0],key);}
  for(const env of [{GOOGLE_APPLICATION_CREDENTIALS:'/tmp/x'},{RATIO_STORAGE_ACCESS_TOKEN:''},{FEE_CLOUD_SHARESIGHT_CLIENT_SECRET:undefined},{GITHUB_RUN_ID:'x'}]){const r=await run(routes(),{env});assert.equal(r.result.code,'RATIO_CAPTURE_ENVIRONMENT');assert.equal(r.calls.length,0);}
  const verify=await run(routes(),{plan:{mode:'verify-current',previousBodySha256:'b'.repeat(64),bundleId:null,original:null,input:null,library:null,fee:null}});
  assert.deepEqual([verify.result.code,verify.calls.length],['RATIO_CAPTURE_PLAN',0]);
  for(const asOf of ['2026-11-05','2026-11-11']){const r=await run(routes(),{plan:PLAN({asOf})});assert.deepEqual([r.result.code,r.calls.length],['RATIO_CAPTURE_TARGET_DATE',0],asOf);}
  const other=await run(routes(),{env:{GITHUB_ACTOR_ID:'1'}});assert.deepEqual([other.result.code,other.calls.length],['RATIO_CLOUD_RUNTIME_REFUSED',0]);
  // Invented account names never match the reviewed ten-account scope: without the test override it stops at the first report.
  const scope=await run(routes(),{scope:null});assert.deepEqual([scope.result.stage,scope.result.code,scope.objects.size],['CLASSIFICATION','RATIO_CAPTURE_SCOPE',0]);
  for(const plan of [{...PLAN(),library:null},{...PLAN(),asOf:'2026-02-30'},{...PLAN(),fee:{}},{...PLAN(),fee:false},{mode:'publish-api',previousBodySha256:'b'.repeat(64),asOf:D}])assert.throws(()=>validateRatioCloudPlan(plan),/RATIO_CLOUD_REFUSED/);
  // The handoff is optional; the key is not.
  validateRatioCloudPlan({...PLAN(),fee:null});
  validateRatioCloudPlan(PLAN());
});

test('each stage stops with its own fixed code, never retries, and never uploads a partial result',async()=>{
  const cases=[
    [r=>r.set(API+'/oauth2/token',{access_token:'short',token_type:'Bearer'}),'TOKEN','RATIO_CAPTURE_AUTH_RESPONSE'],
    [r=>{r.get(API+'/api/v3/portfolios?consolidated=true').portfolios[0].name='Renamed';},'VIEWS','RATIO_CAPTURE_VIEW_IDENTITY'],
    [r=>{r.get(API+'/api/v2/groups.json').groups.pop();},'GROUPS','RATIO_CAPTURE_GROUP_IDENTITY'],
    [r=>{r.get(route('asset',D,false)).report.limited=true;},'CLASSIFICATION','RATIO_CAPTURE_INCOMPLETE'],
    [r=>{r.get(route('asset',D,false)).report.holdings[0].value=10.005;},'CLASSIFICATION','RATIO_API_SOURCE_HOLDING_VALUE'],
    [r=>{r.get(API+'/api/v2/portfolios.json').portfolios.shift();},'CLASSIFICATION','RATIO_CAPTURE_MEMBERS'],
    [r=>{r.delete(`${API}/api/v3/portfolios/${accounts[3].id}/holdings?consolidated=false`);},'HOLDINGS','RATIO_CAPTURE_TRANSPORT'],
    [r=>{r.get(`${API}/api/v3/portfolios/${accounts[0].id}/trades.json?consolidated=false&end_date=${D}`).links={next:'x'};},'TRADES','RATIO_CAPTURE_INCOMPLETE'],
    [r=>{r.get(`${API}/api/v2/portfolios/${accounts[0].id}/cash_accounts.json`).cash_accounts.push({name:'no id'});},'CASH','RATIO_CAPTURE_SHAPE'],
    [r=>{r.set(route('income','2019-05-06',true),{report:null});},'PERFORMANCE','RATIO_CAPTURE_SHAPE'],
    // A stock grouping whose sub-total is not exactly the four stock classes.
    [r=>{for(const s of ['2019-05-06','2025-11-10']){const rep=r.get(route('stock',s,true)).report;rep.holdings.find(h=>h.group_name==='Bucket rest'&&h.instrument.code==='TQQQ').group_name='Bucket equities';}},'BUILD','RATIO_API_PERFORMANCE_STOCK'],
    // A listed first-buy date that is not the earliest confirmed record.
    [r=>{r.get(`${API}/api/v3/portfolios/${accounts[0].id}/trades.json?consolidated=false&end_date=${D}`).trades[0].transaction_date='2020-01-01';},'BUILD','RATIO_API_PERFORMANCE_INCEPTION']];
  for(const [edit,stage,code]of cases){
    const {result,objects,calls}=await run(routes(edit));
    assert.deepEqual([result.status,result.stage,result.code,result.bundleId,objects.size],['REFUSED',stage,code,null,0],code);assert.ok(RATIO_CAPTURE_CODES.includes(result.code));
    assert.equal(new Set(calls.map(c=>c.url)).size,calls.length,'no request is repeated');leakFree(result);
  }
  const exists=await run(routes(),{stubOptions:{exists:true}});
  assert.deepEqual([exists.result.status,exists.result.stage,exists.result.code,exists.result.original],['REFUSED','UPLOAD','RATIO_CAPTURE_OBJECT_EXISTS',null]);
  // A refused upload is named by the service's numeric code only; an unlisted status is a transport refusal with value-free facts.
  for(const [status,code]of [[401,'UPLOAD_UNAUTHORIZED'],[403,'UPLOAD_FORBIDDEN'],[400,'UPLOAD_BAD_REQUEST'],[404,'UPLOAD_NOT_FOUND']]){
    const r=await run(routes(),{stubOptions:{refuse:status}});assert.deepEqual([r.result.status,r.result.stage,r.result.code,r.objects.size],['REFUSED','UPLOAD','RATIO_CAPTURE_'+code,0]);leakFree(r.result);assert.equal(JSON.stringify(r.result).includes('remote text'),false);
  }
  const odd=stub(routes(),{refuse:500}),d=dispatch();let seen=null;
  const failed=await runRatioApiCapture({env:d.env,event:d.event,now:NOW,clock:()=>NOW.getTime(),fetchImpl:odd.fetchImpl,expectedScopeSha256:scopeSha,onTransport:t=>{seen=t;}});
  assert.deepEqual([failed.stage,failed.code],['UPLOAD','RATIO_CAPTURE_TRANSPORT']);assert.deepEqual(Object.keys(seen).sort(),['category','kind','phase']);assert.equal(seen.kind,'HTTP');
  assert.equal(new Set(RATIO_CAPTURE_CODES).size,RATIO_CAPTURE_CODES.length);assert.equal(RATIO_CAPTURE_STAGES.at(-1),'COMPLETE');assert.equal(RATIO_CAPTURE_BUDGET.requests>=1+3+1+30+RATIO_CAPTURE_BUDGET.cashAccounts+8+2,true);
  const source=fs.readFileSync(new URL('./fee-ratio-api-capture.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(source,/child_process|method:'(?:PUT|PATCH|DELETE)'|gist\.github|api\.github/);assert.equal((source.match(/method:'POST'/g)||[]).length,2,'the token exchange and the create-only upload');
});

test('the combined reports fill the return of a security held in several accounts; without them the capture is what it was',async()=>{
  const top=(objects,result)=>JSON.parse(objects.get(result.original.name)).performance.topHoldings;
  const got=await run(),t=top(got.objects,got.result);
  // GOOG is held in two member accounts and has no bucket of its own in the `top` grouping.
  const target=t.targets.find(x=>x.category==='二级市场'&&x.members.length===2);assert.ok(target);
  for(const [n,start,annualised] of [[0,'2019-05-06',true],[1,'2025-11-10',false]]){
    const row=t.reports[n].rows.find(r=>r.target.name===target.name);
    assert.equal(row.sourceSheet,'report.combined_holdings');assert.equal(row.memberEvidence.length,2);
    assert.equal(row.returnPct,combinedReport(start,annualised).combined_holdings.find(h=>h.portfolios.length===2).total_gain_percent);
    assert.equal(t.reports[n].additionalSources.length,1);assert.match(t.reports[n].additionalSources[0].locator,/topCombined/);
  }
  // The two requests are refused, missing or malformed: the capture still completes, with that one figure left empty as before.
  for(const edit of [m=>{m.delete(combinedRoute('2019-05-06'));m.delete(combinedRoute('2025-11-10'));},m=>{m.delete(combinedRoute('2025-11-10'));},m=>{m.set(combinedRoute('2019-05-06'),{report:null});},
    m=>{for(const s of ['2019-05-06','2025-11-10'])m.set(combinedRoute(s),{report:{...combinedReport(s,s==='2019-05-06'),combined_holdings:undefined}});}]){
    const plain=await run(routes(edit));assert.deepEqual([plain.result.status,plain.result.stage,plain.result.code],['CAPTURED','COMPLETE',null]);
    const p=top(plain.objects,plain.result);
    for(const n of [0,1]){assert.equal(p.reports[n].rows.some(r=>r.target.name===target.name),false);assert.ok(p.reports[n].unavailable.some(u=>u.target.name===target.name));
      assert.equal(JSON.stringify(p.reports[n]).includes('topCombined'),false);}
  }
});
test('a scheduled capture needs no operator plan and binds its result to the derived plan of that run',async()=>{
  const at=new Date('2026-11-11T01:00:05.000Z'),s=stub(routes()),d=dispatch();
  const env={...d.env,GITHUB_EVENT_NAME:'schedule',RATIO_PLAN:'',FEE_RATIO_AUTO_ENABLED:'true',RATIO_SCHEDULE:RATIO_SCHEDULE_CRON,FEE_REPORT_MARKETS:'NYSE,NASDAQ,LSE'};delete env.GITHUB_ACTOR_ID;
  const event={schedule:RATIO_SCHEDULE_CRON};
  const result=await runRatioApiCapture({env,event,now:at,clock:()=>at.getTime(),fetchImpl:s.fetchImpl,expectedScopeSha256:scopeSha});
  assert.deepEqual([result.status,result.stage,result.code],['CAPTURED','COMPLETE',null]);
  // The same derived plan the publication step computes: the previous Hong Kong date, no handoff, the placeholder previous body.
  const derived=JSON.stringify({mode:'publish-api',previousBodySha256:RATIO_SCHEDULE_PREVIOUS,asOf:D,fee:null});
  assert.equal(result.planSha256,sha(Buffer.from(derived)));assert.equal(result.mainSha,MAIN);assert.equal(result.runId,RUN);
  // Not opted in, another slot, or a day without a session: refused at admission before any request.
  for(const [e,ev,t] of [[{...env,FEE_RATIO_AUTO_ENABLED:'false'},event,at],[env,{schedule:'30 3 * * *'},at],[{...env,RATIO_SCHEDULE:'30 3 * * *'},event,at],[env,event,new Date('2026-11-09T01:00:00.000Z')],[{...env,RATIO_PLAN:JSON.stringify(PLAN())},event,at]]){
    const quiet=stub(routes()),r=await runRatioApiCapture({env:e,event:ev,now:t,clock:()=>t.getTime(),fetchImpl:quiet.fetchImpl,expectedScopeSha256:scopeSha});
    assert.equal(r.status,'REFUSED');assert.equal(r.requests,0);assert.equal(quiet.calls.length,0);assert.equal(quiet.objects.size,0);
  }
});
test('the publication step completes a publish-api plan only from the same run\'s capture and then follows the ordinary publish path',async()=>{
  const {result:capture}=await run(),d=dispatch();
  const env={...d.env,GITHUB_TOKEN:'synthetic-repository-token-not-real-123',FEE_ECON_GIST_ID:'0'.repeat(32),FEE_DATA_KEY:Buffer.alloc(32,7).toString('base64url'),FEE_RATIO_MANAGER_TOKEN:'synthetic-manager-token-not-real-123',RATIO_STORAGE_ACCESS_TOKEN:STORAGE};
  delete env.FEE_CLOUD_SHARESIGHT_CLIENT_ID;delete env.FEE_CLOUD_SHARESIGHT_CLIENT_SECRET;
  const fetchImpl=async url=>{const r=new Response(JSON.stringify({object:{sha:MAIN}}),{status:200});Object.defineProperty(r,'url',{value:url});return r;};
  const publish=async readCapture=>{
    const seen=[],saved=[];
    const result=await executeRatioCloud({env,event:d.event,fetchImpl,saveReceipt:async v=>{saved.push(v);},readCapture,
      publisher:{run:async({plan})=>{seen.push(plan);return {schema:'fee-console.ratio-cloud-safe-result.v1',status:'PUBLISHED_CONFIRMED',stage:'COMPLETE',claim:'OWNED',patchAttempts:1,bodySha256:'c'.repeat(64),contentSha256:'d'.repeat(64),cleanup:'LOCAL_AND_PINNED_INPUTS'};}}});
    return {result,seen};
  };
  const ok=await publish(async()=>structuredClone(capture));
  assert.equal(ok.result.status,'PUBLISHED_CONFIRMED');
  assert.deepEqual(ok.seen,[{mode:'publish',previousBodySha256:'b'.repeat(64),bundleId:capture.bundleId,original:capture.original,input:capture.input,library:null,fee:FEE}]);
  // No capture, a refused capture, or one from another run, main or plan: the publisher is never reached.
  for(const bad of [undefined,async()=>{throw Error('missing');},async()=>({...capture,runId:'1'}),async()=>({...capture,mainSha:'b'.repeat(40)}),async()=>({...capture,planSha256:'0'.repeat(64)}),
    async()=>({...capture,status:'REFUSED',stage:'UPLOAD',code:'RATIO_CAPTURE_TRANSPORT',bundleId:null,original:null,input:null}),async()=>({...capture,bundleId:'f'.repeat(64)})]){
    const r=await publish(bad);assert.deepEqual([r.result.status,r.result.stage,r.seen.length],['REFUSED','PLAN',0]);
  }
  // The preflight needs neither the capture nor any financial credential.
  const pre=await executeRatioCloud({env:{...d.env,GITHUB_TOKEN:'synthetic-repository-token-not-real-123'},event:d.event,fetchImpl,saveReceipt:async()=>{},preflight:true});
  assert.deepEqual(pre,{preflight:true,mode:'publish-api',due:true});
});

// month-end:v1 (owner request 2026-11-29). Synthetic figures only.
test('the month-end reading only ever adds: refused, absent or unusable, the capture is what it was without it',async()=>{
  const monthRoute=route('asset',MONTH_END,false).replace('&end_date='+D+'&','&end_date='+MONTH_END+'&');
  const whole=await run();assert.equal(Object.hasOwn(JSON.parse(whole.objects.get(whole.result.original.name)).allocation,'monthEnd'),true);
  for(const edit of [r=>r.delete(monthRoute),r=>r.set(monthRoute,{report:null}),r=>{r.get(monthRoute).report.holdings=[];},r=>{r.get(monthRoute).report.holdings[0].value='x';}]){
    const {result,objects}=await run(routes(edit));
    assert.deepEqual([result.status,result.stage,result.code],['CAPTURED','COMPLETE',null]);assert.equal(result.requests,whole.result.requests);
    const raw=JSON.parse(objects.get(result.original.name)),prepared=JSON.parse(objects.get(result.input.name));
    assert.equal(Object.hasOwn(raw.allocation,'monthEnd'),false);assert.equal(Object.hasOwn(prepared.classification.assetAllocation,'monthEnd'),false);
    createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  }
});

// shadow:v1 (owner request 2026-11-29). Synthetic figures only.
test('the shadow reading carries each held fund\'s own buys and sells to the report date by the benchmark line, and only ever adds',async()=>{
  // Asked of the member with the fewest rows, never of the consolidated view.
  const rowsOf=a=>[...base().report.holdings,...base().report.cash_accounts].filter(r=>String(r.portfolio.id)===String(a.id)).length,carrier=[...accounts].sort((x,y)=>rowsOf(x)-rowsOf(y)||String(x.id).localeCompare(String(y.id)))[0].id;
  const chart=(from,code='SPY.NYSE')=>`${API}/api/v3/portfolios/${carrier}/performance_index_chart?benchmark_code=${code}&consolidated=false&end_date=${D}&grouping=ungrouped&start_date=${from}`;
  const lineOf=(end,mid=12000,code='SPY.NYSE')=>({dates:['2020-03-04','2023-01-01',D],lines:[{label:'x',type:'PORTFOLIO',values:[10000,10500,11000]},{label:LABEL[code],type:'BENCHMARK',values:[10000,mid,end]}]});
  const tradeUrls=accounts.map(a=>`${API}/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${D}`);
  const withFlows=(extra=()=>{})=>routes((r,b)=>{
    for(const url of tradeUrls)for(const t of r.get(url).trades)t.value=100;
    r.set(chart('2020-03-04'),lineOf(15000));
    extra(r,b);});
  const funds=prepared=>prepared.classification.fundDistributions.flatMap(f=>f.groups.flatMap(g=>g.holdings));
  const plain=await run();
  // The log's note is fixed words and counts only.
  {const {track,...rest}=plain.shadow;assert.deepEqual(rest,{status:'DROPPED',reason:'NO_FLOWS',days:0,done:0,plan:null});assert.notEqual(track,'KEPT');}
  // Without the planned mix's own lines the benchmark reading stands alone, and the note says the plan was not read.
  {const alone=await run(withFlows());assert.equal(alone.shadow.status,'KEPT');assert.deepEqual([alone.shadow.reason,alone.shadow.days,alone.shadow.done],[null,1,1]);assert.notEqual(alone.shadow.plan,'KEPT');assert.notEqual(alone.shadow.plan,null);}
  {const {result,calls,objects}=await run(withFlows());
    assert.deepEqual([result.status,result.stage,result.code],['CAPTURED','COMPLETE',null]);assert.equal(result.requests,plain.result.requests+2);
    assert.equal(calls.filter(c=>c.url.includes('performance_index_chart')&&c.url.includes('/'+carrier+'/')).length,2);
    const raw=JSON.parse(objects.get(result.original.name)),prepared=JSON.parse(objects.get(result.input.name)),held=funds(prepared);
    assert.deepEqual(Object.keys(raw.allocation.shadow).sort(),['benchmark','flows','growth','through']);assert.deepEqual([raw.allocation.shadow.benchmark,raw.allocation.shadow.through],['SPY.NYSE',D]);
    assert.deepEqual(raw.allocation.shadow.growth,[{from:'2020-03-04',ppm:1500000}]);assert.equal(raw.allocation.shadow.flows.length,held.length);assert.equal(raw.allocation.shadow.flows.every(f=>f.cents===10000&&f.date==='2020-03-04'),true);
    // Only hedge and evergreen funds are compared; every one of them carries 100.00 grown by half.
    assert.ok(held.length>=2);assert.equal(held.every(h=>h.shadowCents===15000),true);
    createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
    // The month-end reading is built from the same original and is not disturbed by it.
    assert.equal(prepared.classification.assetAllocation.monthEnd.asOf,MONTH_END);}
  // A sale is a negative flow; a fund with any other kind of record, an unconfirmed one or a wrongly signed amount is left out alone.
  {const first=tradeUrls.find(u=>plain&&true),{result,objects}=await run(withFlows((r,b)=>{
      const fund=b.report.holdings.find(h=>h.group_name==='对冲基金'),url=`${API}/api/v3/portfolios/${fund.portfolio.id}/trades.json?consolidated=false&end_date=${D}`,list=r.get(url).trades;
      list.push({id:1,holding_id:fund.id,transaction_date:'2020-03-04',description_code:'SELL',state:'confirmed',value:-40});
      const other=b.report.holdings.find(h=>h.group_name==='常青基金'),otherUrl=`${API}/api/v3/portfolios/${other.portfolio.id}/trades.json?consolidated=false&end_date=${D}`;
      r.get(otherUrl).trades.push({id:2,holding_id:other.id,transaction_date:'2020-03-04',description_code:'SPLIT',state:'confirmed',value:5});}));
    const prepared=JSON.parse(objects.get(result.input.name)),held=funds(prepared);assert.equal(result.status,'CAPTURED');
    assert.equal(held.filter(h=>h.shadowCents===9000).length,1);assert.equal(held.filter(h=>!Object.hasOwn(h,'shadowCents')).length,1);assert.equal(held.filter(h=>h.shadowCents===15000).length,held.length-2);assert.ok(first);}
  // Dropped whole, with the capture otherwise identical: no benchmark line, a refused line, a line that is not positive, no flows at all.
  for(const extra of [r=>r.delete(chart('2020-03-04')),r=>{r.get(chart('2020-03-04')).lines=[];},r=>{r.get(chart('2020-03-04')).lines[1].values=[0,12000,15000];},r=>{r.get(chart('2020-03-04')).lines[1].values=[10000,10000,10000];},r=>{r.get(chart('2020-03-04')).dates=['2020-03-04',D];},r=>{r.get(chart('2020-03-04')).lines[1].label=LABEL['MXUS.LSE'];},r=>{delete r.get(chart('2020-03-04')).lines[1].label;},r=>{r.get(chart('2020-03-04')).lines.push({type:'BENCHMARK',values:[1,2]});},r=>{for(const url of tradeUrls)for(const t of r.get(url).trades)delete t.value;}]){
    const {result,objects,shadow}=await run(withFlows(extra)),raw=JSON.parse(objects.get(result.original.name)),prepared=JSON.parse(objects.get(result.input.name));
    assert.equal(shadow.status,'DROPPED');assert.match(shadow.reason,/^(NO_FLOWS|BENCHMARK|HTTP|TYPE|SIZE|BODY|JSON|TIMEOUT|ABORTED|CONFIG|OTHER)$/);assert.deepEqual(Object.keys(shadow).sort(),['days','done','plan','reason','status','track']);assert.equal(shadow.plan,null);
    assert.deepEqual([result.status,result.code],['CAPTURED',null]);assert.equal(Object.hasOwn(raw.allocation,'shadow'),false);assert.equal(funds(prepared).some(h=>Object.hasOwn(h,'shadowCents')),false);
    assert.equal(Object.hasOwn(raw.allocation,'monthEnd'),true);
  }
});

// shadow-plan:v1 (owner decision 2026-11-29). Synthetic figures only.
test('the planned stock mix is a second yardstick on top of the benchmark reading, and its refusal leaves that reading alone',async()=>{
  const rowsOf=a=>[...base().report.holdings,...base().report.cash_accounts].filter(r=>String(r.portfolio.id)===String(a.id)).length,carrier=[...accounts].sort((x,y)=>rowsOf(x)-rowsOf(y)||String(x.id).localeCompare(String(y.id)))[0].id;
  const chart=(from,code)=>`${API}/api/v3/portfolios/${carrier}/performance_index_chart?benchmark_code=${code}&consolidated=false&end_date=${D}&grouping=ungrouped&start_date=${from}`;
  const lineOf=(end,mid=12000,code='SPY.NYSE')=>({dates:['2020-03-04','2023-01-01',D],lines:[{label:'x',type:'PORTFOLIO',values:[10000,10500,11000]},{label:LABEL[code],type:'BENCHMARK',values:[10000,mid,end]}]});
  const tradeUrls=accounts.map(a=>`${API}/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${D}`);
  // Five parts in basis points that add to the whole; QQQ and EFA stand in for the two the provider cannot supply.
  assert.deepEqual(RATIO_SHADOW_PLAN.map(p=>[...p]),[['MXUS.LSE',3960],['USSC.LSE',540],['QQQ.NASDAQ',2000],['EFA.NYSE',2300],['EIMI.LSE',1200]]);assert.equal(RATIO_SHADOW_PLAN.reduce((n,p)=>n+p[1],0),10000);
  const ends={'MXUS.LSE':20000,'USSC.LSE':10000,'QQQ.NASDAQ':30000,'EFA.NYSE':12000,'EIMI.LSE':5000};
  const withPlan=(extra=()=>{})=>routes((r,b)=>{
    for(const url of tradeUrls)for(const t of r.get(url).trades)t.value=100;
    r.set(chart('2020-03-04','SPY.NYSE'),lineOf(15000));for(const [code,end]of Object.entries(ends))r.set(chart('2020-03-04',code),lineOf(end,end===10000?9000:12000,code));
    extra(r,b);});
  const funds=prepared=>prepared.classification.fundDistributions.flatMap(f=>f.groups.flatMap(g=>g.holdings));
  const {result,objects,shadow,calls}=await run(withPlan());
  assert.equal(result.status,'CAPTURED');{const {track,...rest}=shadow;assert.deepEqual(rest,{status:'KEPT',reason:null,days:1,done:1,plan:'KEPT'});}assert.equal(calls.filter(c=>c.url.includes('performance_index_chart')&&c.url.includes('/'+carrier+'/')).length,6);
  const raw=JSON.parse(objects.get(result.original.name)),prepared=JSON.parse(objects.get(result.input.name));
  assert.deepEqual(raw.allocation.shadow.plan.parts.map(p=>[p.code,p.bp,p.growth]),Object.entries(ends).map(([code,end],i)=>[code,RATIO_SHADOW_PLAN[i][1],[{from:'2020-03-04',ppm:end*100}]]));
  // 100.00 in the mix: 0.396×2 + 0.054×1 + 0.2×3 + 0.23×1.2 + 0.12×0.5 = 1.782 times.
  assert.equal(funds(prepared).every(h=>h.shadowCents===15000&&h.planCents===17820),true);
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  // One part missing, refused, without prices at all, or without prices for its first stretch: the plan is dropped, the benchmark reading stays.
  for(const extra of [r=>r.delete(chart('2020-03-04','EFA.NYSE')),r=>{r.get(chart('2020-03-04','QQQ.NASDAQ')).lines=[];},r=>{r.get(chart('2020-03-04','USSC.LSE')).lines[1].label=LABEL['MXUS.LSE'];},r=>{r.get(chart('2020-03-04','MXUS.LSE')).lines[1].values=[10000,10000,10000];},r=>{const c=r.get(chart('2020-03-04','EIMI.LSE'));c.dates=['2020-03-04','2020-06-01',D];c.lines[1].values=[10000,10000,12000];c.lines[0].values=[1,1,1];}]){
    const got=await run(withPlan(extra)),original=JSON.parse(got.objects.get(got.result.original.name)),input=JSON.parse(got.objects.get(got.result.input.name));
    assert.equal(got.result.status,'CAPTURED');assert.equal(got.shadow.status,'KEPT');assert.notEqual(got.shadow.plan,'KEPT');
    assert.equal(Object.hasOwn(original.allocation.shadow,'plan'),false);assert.equal(funds(input).every(h=>h.shadowCents===15000&&!Object.hasOwn(h,'planCents')),true);
  }
});

// plan-track:v1 (owner question 2026-11-29), as corrected after its first real run. Synthetic figures only.
const trackFixture=()=>{
  const tracked=accounts.find(a=>a.name===RATIO_TRACK_ACCOUNT),codes=['SPY.NYSE',...RATIO_SHADOW_PLAN.map(p=>p[0])];
  const rowsOf=a=>[...base().report.holdings,...base().report.cash_accounts].filter(r=>String(r.portfolio.id)===String(a.id)).length,carrier=[...accounts].sort((x,y)=>rowsOf(x)-rowsOf(y)||String(x.id).localeCompare(String(y.id)))[0];
  const url=(pid,from,code)=>`${API}/api/v3/portfolios/${pid}/performance_index_chart?benchmark_code=${code}&consolidated=false&end_date=${D}&grouping=ungrouped&start_date=${from}`;
  const own=from=>url(tracked.id,from,'SPY.NYSE'),other=(from,code)=>url(carrier.id,from,code);
  const ends={'SPY.NYSE':15000,'MXUS.LSE':20000,'USSC.LSE':10000,'QQQ.NASDAQ':30000,'EFA.NYSE':12000,'EIMI.LSE':5000},FIRST='2020-03-04',YEAR='2025-11-10';
  // The account's own chart carries a benchmark line under whatever name the provider's cache holds; it is never read.
  const ownLine=(from,end)=>({dates:[from,'2026-06-01',D],lines:[{label:'IB-HK',type:'PORTFOLIO',values:[10000,10400,end]},{label:LABEL['EIMI.LSE'],type:'BENCHMARK',values:[10000,9000,7777]}]});
  const otherLine=(from,code,end)=>({dates:[from,'2026-06-01',D],lines:[{label:'x',type:'PORTFOLIO',values:[10000,10000,10000]},{label:LABEL[code],type:'BENCHMARK',values:[10000,end===10000?9000:11000,end]}]});
  const map=(extra=()=>{})=>routes((r,b)=>{r.set(own(FIRST),ownLine(FIRST,13000));r.set(own(YEAR),ownLine(YEAR,10500));for(const code of codes){r.set(other(FIRST,code),otherLine(FIRST,code,ends[code]));r.set(other(YEAR,code),otherLine(YEAR,code,ends[code]/2+5000));}extra(r,b);});
  return {tracked,carrier,codes,own,other,map,FIRST,YEAR};
};
test('the tracked account\'s own line comes from its own chart and every benchmark line from the lightest member, each under its own name',async()=>{
  const {tracked,carrier,codes,own,other,map,FIRST,YEAR}=trackFixture();assert.notEqual(tracked.id,carrier.id);
  assert.deepEqual(Object.keys(RATIO_BENCHMARK_NAMES),codes);for(const code of codes)assert.ok(LABEL[code].includes(RATIO_BENCHMARK_NAMES[code]));
  // No name is part of another benchmark's, so one line cannot pass for another.
  for(const a of codes)for(const b of codes)if(a!==b)assert.equal(LABEL[a].includes(RATIO_BENCHMARK_NAMES[b]),false,a+' '+b);
  const plain=await run();
  const {result,objects,shadow,calls,pauses}=await run(map());
  assert.deepEqual([result.status,result.code,shadow.track],['CAPTURED',null,'KEPT']);assert.deepEqual(pauses,[]);assert.equal(result.requests,plain.result.requests+13);
  // One request to the account per window, for its own line only; then the six benchmark lines, one after another, from the lightest member.
  assert.deepEqual(calls.filter(c=>c.url.includes('performance_index_chart')).map(c=>c.url),[FIRST,YEAR].flatMap(from=>[own(from),...codes.map(code=>other(from,code))]));
  const raw=JSON.parse(objects.get(result.original.name)),prepared=JSON.parse(objects.get(result.input.name));
  assert.deepEqual(raw.allocation.planTrack.windows.map(w=>[w.from,w.accountPpm,w.lines.map(l=>l.code).join()]),[[FIRST,1300000,codes.join()],[YEAR,1050000,codes.join()]]);
  // The mix: 0.396x2 + 0.054x1 + 0.2x3 + 0.23x1.2 + 0.12x0.5 = 1.782; and with each line halved toward one, 1.391. The
  // benchmark line inside the account's own chart (7777) is nowhere in the result.
  assert.deepEqual(prepared.classification.assetAllocation.planTrack,{account:'IB-HK',windows:[{from:FIRST,accountPpm:1300000,benchmarkPpm:1500000,planPpm:1782000},{from:YEAR,accountPpm:1050000,benchmarkPpm:1250000,planPpm:1391000}]});
  assert.equal(JSON.stringify(raw.allocation.planTrack).includes('7777'),false);
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  // Dropped whole, the capture otherwise identical: a line under another benchmark's name (the fault of the first real
  // run), a line without a name, a line missing, the account line not moving, a benchmark without figures.
  for(const extra of [r=>{r.get(other(FIRST,'MXUS.LSE')).lines[1].label=LABEL['SPY.NYSE'];},r=>{for(const code of codes)r.get(other(YEAR,code)).lines[1].label=LABEL['SPY.NYSE'];},r=>{delete r.get(other(YEAR,'EFA.NYSE')).lines[1].label;},
    r=>r.delete(other(YEAR,'EFA.NYSE')),r=>r.delete(own(YEAR)),r=>{r.get(own(FIRST)).lines[0].values=[10000,10000,10000];},r=>{r.get(other(YEAR,'EIMI.LSE')).lines[1].values=[10000,10000,10000];}]){
    const got=await run(map(extra)),original=JSON.parse(got.objects.get(got.result.original.name)),input=JSON.parse(got.objects.get(got.result.input.name));
    assert.deepEqual([got.result.status,got.result.code],['CAPTURED',null]);assert.notEqual(got.shadow.track,'KEPT');assert.match(String(got.shadow.track),/^(SHAPE|BENCHMARK|BUILD|HTTP|TYPE|SIZE|BODY|JSON|TIMEOUT|ABORTED|CONFIG|OTHER)$/);
    assert.equal(Object.hasOwn(original.allocation,'planTrack'),false);assert.equal(Object.hasOwn(input.classification.assetAllocation,'planTrack'),false);assert.equal(Object.hasOwn(original.allocation,'monthEnd'),true);
  }
});
test('an optional chart request the provider refuses is asked once more after a pause, and never twice',async()=>{
  const {other,map,YEAR}=trackFixture(),busyUrl=other(YEAR,'EFA.NYSE');
  const plain=await run(map());assert.equal(plain.shadow.track,'KEPT');
  // Refused once: one pause, one more request, the reading is kept and is what it was.
  {const got=await run(map(),{stubOptions:{busy:new Map([[busyUrl,1]])}});
    assert.deepEqual([got.result.status,got.shadow.track,got.pauses.length],['CAPTURED','KEPT',1]);assert.ok(got.pauses[0]>=5000&&got.pauses[0]<=30000);assert.equal(got.result.requests,plain.result.requests+1);
    assert.deepEqual(JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation.planTrack,JSON.parse(plain.objects.get(plain.result.input.name)).classification.assetAllocation.planTrack);}
  // Refused twice: not asked a third time; the reading is dropped with its reason and the capture is otherwise whole.
  {const got=await run(map(),{stubOptions:{busy:new Map([[busyUrl,2]])}});
    assert.deepEqual([got.result.status,got.result.code,got.shadow.track,got.pauses.length],['CAPTURED',null,'HTTP',1]);
    assert.equal(Object.hasOwn(JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation,'planTrack'),false);}
});
