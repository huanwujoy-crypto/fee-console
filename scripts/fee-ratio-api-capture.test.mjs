// Synthetic identifiers, names, amounts and credentials only. Every request
// below is answered by an in-memory stub; the real network is never reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {createOfficialRatioSourceCore} from './fee-ratio-official-source.mjs';
import {RATIO_BENCHMARK_LINES,runRatioApiCapture,RATIO_CAPTURE_BUDGET,RATIO_SHADOW_PLAN,RATIO_BENCHMARK_NAMES,RATIO_ACCOUNT_SHADOW,RATIO_ACCOUNT_SHADOW_MORE,RATIO_ACCOUNT_SHADOW_APART,RATIO_ACCOUNT_BUDGET,RATIO_RISK_BUDGET,RATIO_CAPTURE_CODES,RATIO_CAPTURE_STAGES,RATIO_CAPTURE_GROUPS,RATIO_CAPTURE_VIEW,RATIO_SET_ASIDE_ACCOUNTS} from './fee-ratio-api-capture.mjs';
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
const base=()=>{const c=syntheticCapture();c.accounts.find(a=>a.name==='Synthetic 5').name='NOAH-US';c.accounts.find(a=>a.name==='Synthetic 6').name='ANTARCTICA';c.accounts.find(a=>a.name==='Synthetic 7').name='UBS';c.view.name=RATIO_CAPTURE_VIEW;c.group.name=c.report.custom_group.name=RATIO_CAPTURE_GROUPS.asset;const seen=new Set([...c.report.holdings,...c.report.cash_accounts].map(r=>r.portfolio.id));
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
const monthRoute=(group,start)=>route(group,start,true).replace('&end_date='+D+'&','&end_date='+MONTH_END+'&');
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
    // month-end-returns:v1 — the asset and stock reports once more, ending at the month end.
    ...['asset','stock'].flatMap(g=>[[monthRoute(g,'2019-05-06'),{report:performanceReport(g,'2019-05-06',true)}],[monthRoute(g,'2025-10-31'),{report:performanceReport(g,'2025-10-31',false)}]]),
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
const run=async(map=routes(),{plan,env,stubOptions,scope=scopeSha,benchmarkLines}={})=>{
  const s=stub(map,stubOptions),d=dispatch(plan,env),pauses=[];let shadow=null;
  const result=await runRatioApiCapture({env:d.env,event:d.event,now:NOW,clock:()=>NOW.getTime(),fetchImpl:s.fetchImpl,onShadow:n=>{shadow=n;},sleep:async ms=>{pauses.push(ms);},...(scope===null?{}:{expectedScopeSha256:scope}),...(benchmarkLines===undefined?{}:{benchmarkLines})});
  return {result,shadow,pauses,...s,...d};
};
const leakFree=result=>{const text=JSON.stringify(result);for(const secret of [SECRET,CLIENT,TOKEN,STORAGE,'Synthetic','IB-HK','ANTARCTICA','UBS','TQQQ','39000','2020-03-04'])assert.equal(text.includes(secret),false,secret);};

test('one capture reads fixed routes, builds an API original with performance and pins both objects create-only',async()=>{
  const {result,calls,objects}=await run();
  assert.deepEqual([result.status,result.stage,result.code],['CAPTURED','COMPLETE',null]);
  // token + 3 discovery + classification + 10 holdings + 10 trades + 10 cash lists + one ledger per cash account + 8 reports + 2 combined reports + 2 uploads
  // …and, since month-end:v1, the classification once more at the previous month end
  // …and, since month-end-returns:v1, four more reports ending at the month end
  const expected=1+3+1+1+10+10+10+base().report.cash_accounts.length+8+2+4+2;assert.equal(result.requests,expected);assert.equal(calls.length,expected);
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
    assert.deepEqual(Object.keys(raw.allocation.monthEnd).sort(),['classification','reportSha256','returns']);assert.equal(raw.allocation.monthEnd.classification.asOf,MONTH_END);
    assert.deepEqual(Object.keys(then).sort(),['asOf','returns','totalCents','valueCents']);assert.equal(then.asOf,MONTH_END);assert.equal(then.totalCents,now.totalCents+100);
    assert.equal(then.valueCents.length,6);assert.equal(then.valueCents.reduce((n,v)=>n+v,0),then.totalCents);assert.equal(then.valueCents.filter((v,i)=>v!==now.groups[i].valueCents).length,1);}
  // What it pinned passes the same association check the publication step repeats.
  const facts=createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  assert.deepEqual(facts.sourceDates,{classification:D,exposure:D,performance:D});
  assert.doesNotMatch(original.toString(),/libfile_|workbook|xlsx|mtime/i);
  // The result is hashes and generations only, bound to this plan, main and run.
  leakFree(result);validateRatioCapture(result,{planSha256:result.planSha256,mainSha:MAIN,runId:RUN});
  assert.throws(()=>validateRatioCapture(result,{planSha256:result.planSha256,mainSha:MAIN,runId:'1'}));assert.throws(()=>validateRatioCapture({...result,extra:1}));assert.throws(()=>validateRatioCapture({...result,original:{...result.original,name:'inputs/x/original.json'}}));
});

test('set-aside:v1 — an account named as set aside stays one of the ten members and none of its rows are counted',async()=>{
  const b=base(),tracked=['IB-HK','ANTARCTICA','UBS','NOAH-HK','NOAH-US'];
  // A member that so far holds only cash is given one holding of its own in every report, listing and trade list.
  const aside=accounts.find(a=>!tracked.includes(a.name)&&!b.report.holdings.some(h=>h.portfolio.id===a.id)),NAME='NOAH-EB-5',EXTRA=987654;
  assert.ok(aside,'the fixture has such an account');
  const withHolding=name=>routes(r=>{
    for(const [k,v] of r){
      if(v?.report?.holdings){const like=v.report.holdings[0],h={...structuredClone(like),id:EXTRA,value:800000,quantity:800000,portfolio:{id:aside.id,consolidated:false,name:aside.name},instrument:{...structuredClone(like.instrument),id:EXTRA,code:'SET-ASIDE',name:'Synthetic set aside'}};
        const c=structuredClone(v);c.report.holdings.push(h);c.report.value=Math.round(c.report.value*100+80000000)/100;
        if(Array.isArray(c.report.combined_holdings))c.report.combined_holdings.push({instrument:{...h.instrument},portfolios:[{id:aside.id,name:aside.name}],value:800000,total_gain_percent:1,id:null});
        r.set(k,c);}
      if(k===`${API}/api/v3/portfolios/${aside.id}/holdings?consolidated=false`)r.set(k,{holdings:[...v.holdings,{id:EXTRA,inception_date:'2024-01-25'}]});
      if(k===`${API}/api/v3/portfolios/${aside.id}/trades.json?consolidated=false&end_date=${D}`)r.set(k,{trades:[...v.trades,{id:EXTRA*10,holding_id:EXTRA,transaction_date:'2024-01-25',description_code:'BUY',state:'confirmed'}]});
      if(name&&k===API+'/api/v2/portfolios.json'){const c=structuredClone(v);for(const p of c.portfolios)if(p.id===aside.id)p.name=name;r.set(k,c);}
    }
  });
  const scope=sha(JSON.stringify(accounts.map(a=>a.id===aside.id?NAME:a.name).sort()));
  const plain=await run(),counted=await run(withHolding(null)),got=await run(withHolding(NAME),{scope});
  for(const x of [plain,counted,got])assert.deepEqual([x.result.status,x.result.stage,x.result.code],['CAPTURED','COMPLETE',null]);
  assert.equal(got.result.requests,counted.result.requests,'all ten are still read');
  const raw=x=>JSON.parse(x.objects.get(x.result.original.name)).allocation,before=raw(plain),with_=raw(counted),after=raw(got);
  // Under another name the holding is counted like any other.
  assert.ok(with_.classification.positions.some(p=>p.securityCode==='SET-ASIDE'&&p.valueUSD===800000));
  assert.equal(after.accounts.length,10);assert.ok(after.accounts.includes(NAME));
  const mine=x=>x.account===aside.name||x.account===NAME,bare=list=>list.filter(x=>!mine(x)).map(({sourceRow,...x})=>x);
  assert.equal([...after.classification.positions,...after.classification.cashAccounts,...after.monthEnd.classification.positions,...after.monthEnd.classification.cashAccounts].some(mine),false);
  assert.deepEqual(bare(after.classification.positions),bare(before.classification.positions),'every other row is what it was');
  assert.deepEqual(bare(after.classification.cashAccounts),bare(before.classification.cashAccounts));
  assert.equal(after.classification.reportTotalDeltaCents,before.classification.reportTotalDeltaCents,'the report total is lowered by the same rows');
  const input=x=>x.objects.get(x.result.input.name).toString();
  assert.equal(input(got).includes('SET-ASIDE'),false);assert.equal(input(counted).includes('SET-ASIDE'),true);
  assert.deepEqual(RATIO_SET_ASIDE_ACCOUNTS,[NAME]);
});
test('set-aside:v2 — the set-aside account may be taken out of the view itself and the ten-account scope still holds',async()=>{
  const b=base(),tracked=['IB-HK','ANTARCTICA','UBS','NOAH-HK','NOAH-US'],NAME='NOAH-EB-5';
  const aside=accounts.find(a=>!tracked.includes(a.name)&&!b.report.holdings.some(h=>h.portfolio.id===a.id)&&b.report.cash_accounts.some(c=>c.portfolio?.id===a.id));
  assert.ok(aside,'the fixture has a cash-only member');
  // Every report of the view loses that account's rows, and its total what they were worth.
  const outOfView=name=>routes(r=>{
    for(const [k,v] of r){
      if(Array.isArray(v?.report?.cash_accounts)){const c=structuredClone(v),gone=c.report.cash_accounts.filter(x=>x.portfolio?.id===aside.id);
        if(!gone.length)continue;
        c.report.cash_accounts=c.report.cash_accounts.filter(x=>x.portfolio?.id!==aside.id);
        if(typeof c.report.value==='number')c.report.value=(Math.round(c.report.value*100)-gone.reduce((n,x)=>n+Math.round(x.value*100),0))/100;
        r.set(k,c);}
      if(name&&k===API+'/api/v2/portfolios.json'){const c=structuredClone(v);for(const p of c.portfolios)if(p.id===aside.id)p.name=name;r.set(k,c);}
    }
  });
  const scope=sha(JSON.stringify(accounts.map(a=>a.id===aside.id?NAME:a.name).sort()));
  const plain=await run(),got=await run(outOfView(NAME),{scope}),other=await run(outOfView(null));
  assert.deepEqual([got.result.status,got.result.stage,got.result.code],['CAPTURED','COMPLETE',null]);
  // Under any other name a member missing from the view is still refused.
  assert.deepEqual([other.result.status,other.result.stage,other.result.code],['REFUSED','CLASSIFICATION','RATIO_CAPTURE_MEMBERS']);
  const raw=x=>JSON.parse(x.objects.get(x.result.original.name)).allocation,before=raw(plain),after=raw(got);
  assert.equal(after.accounts.length,10);assert.ok(after.accounts.includes(NAME));
  const mine=x=>x.account===aside.name||x.account===NAME,bare=list=>list.filter(x=>!mine(x)).map(({sourceRow,...x})=>x);
  assert.equal([...after.classification.positions,...after.classification.cashAccounts].some(mine),false);
  assert.deepEqual(bare(after.classification.positions),bare(before.classification.positions));
  assert.deepEqual(bare(after.classification.cashAccounts),bare(before.classification.cashAccounts));
  assert.equal(after.classification.reportTotalDeltaCents,before.classification.reportTotalDeltaCents);
});
// redeem-paid:v1 (owner request 2026-12-16). Synthetic figures only.
test('redeem-paid:v1 — recent fund sales are carried with the day the same amount reached cash in the same account',async()=>{
  const b=base(),fund=b.report.holdings.find(h=>['对冲基金','常青基金'].includes(h.group_name));assert.ok(fund);
  // The fund's account is given a cash account of its own (empty in the report) whose ledger holds the deposits.
  const cash={id:7999};
  const map=routes(r=>{
    r.get(`${API}/api/v2/portfolios/${fund.portfolio.id}/cash_accounts.json`).cash_accounts.push({id:cash.id,name:'Synthetic cash'});
    r.set(`${API}/api/v2/cash_accounts/${cash.id}/cash_account_transactions.json?to=${D}`,{cash_account_transactions:[{id:96,date_time:'2019-05-06T00:00:00.000Z',amount:6}]});
    r.get(`${API}/api/v3/portfolios/${fund.portfolio.id}/trades.json?consolidated=false&end_date=${D}`).trades.push(
      {id:91,holding_id:fund.id,transaction_date:'2026-10-30',description_code:'SELL',state:'confirmed',value:-1234.5},
      {id:92,holding_id:fund.id,transaction_date:'2026-11-06',description_code:'SELL',state:'confirmed',value:-50},
      {id:93,holding_id:fund.id,transaction_date:'2024-01-02',description_code:'SELL',state:'confirmed',value:-70});
    r.get(`${API}/api/v2/cash_accounts/${cash.id}/cash_account_transactions.json?to=${D}`).cash_account_transactions.push(
      {id:94,date_time:'2026-11-02T05:00:00.000Z',amount:999},{id:95,date_time:'2026-11-05T05:00:00.000Z',amount:1234.5});
  });
  const got=await run(map);
  assert.deepEqual([got.result.status,got.result.code],['CAPTURED',null]);
  const raw=JSON.parse(got.objects.get(got.result.original.name)).allocation.redeemPaid,a=JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation;
  const name=b.accounts.find(x=>x.id===fund.portfolio.id).name;
  assert.deepEqual(raw.items,[{category:fund.group_name,account:name,securityCode:fund.instrument.code,trade:'2026-10-30',cents:123450,paid:'2026-11-05'},{category:fund.group_name,account:name,securityCode:fund.instrument.code,trade:'2026-11-06',cents:5000,paid:null}]);
  assert.deepEqual(a.redeemPaid,raw);
  // Without any recent sale nothing is added, and the reading is what it was.
  const plain=await run();assert.equal(Object.hasOwn(JSON.parse(plain.objects.get(plain.result.original.name)).allocation,'redeemPaid'),false);
  // The builder refuses an entry out of shape.
  const whole=JSON.parse(got.objects.get(got.result.original.name)).allocation,build=edit=>{const x=structuredClone(whole);edit(x.redeemPaid.items[0]);return ()=>createOfficialRatioSourceCore().build(x,{sourceSha256:'0'.repeat(64),sourceBytes:1});};
  assert.doesNotThrow(build(()=>{}));
  for(const edit of [x=>{x.paid='2026-10-29';},x=>{x.trade='2026-11-11';},x=>{x.cents=0;},x=>{x.account='Nobody';},x=>{x.category='VC/PE';},x=>{x.extra=1;}])assert.throws(build(edit));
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
test('same-code:v1 — two sold positions the provider now lists under one code no longer cost the day\'s reading',async()=>{
  // The older one left before the trailing year began, so only the all-time reports list it.
  const OLD=990001,NEW=990002,seen=[];
  const twins=both=>routes((m,b)=>{
    const host=b.report.holdings.find(h=>!FUNDS.includes(h.group_name)&&!STOCK.includes(h.group_name)),at=host.portfolio.id;
    for(const [url,v] of m)if(url.includes('/performance?')&&url.includes('include_sales=true')){
      const own=v.report.holdings.find(h=>h.id===host.id),sold=id=>({...structuredClone(own),id,quantity:both?1:0,value:0,total_gain:1,total_gain_percent:2.5,instrument:{...own.instrument,id,code:'TWIN',market_code:'SWX',name:'Invented twin'}});
      v.report.holdings.push(...(url.endsWith('start_date=2019-05-06')||both?[sold(OLD),sold(NEW)]:[sold(NEW)]));seen.push(url);
    }
    for(const [id,day] of [[OLD,'2020-05-06'],[NEW,'2020-06-07']]){
      m.get(`${API}/api/v3/portfolios/${at}/holdings?consolidated=false`).holdings.push({id,inception_date:day});
      m.get(`${API}/api/v3/portfolios/${at}/trades.json?consolidated=false&end_date=${D}`).trades.push({id:id*10,holding_id:id,transaction_date:day,description_code:'BUY',state:'confirmed'});
    }
  });
  const got=await run(twins(false));assert.ok(seen.length>=10);
  assert.deepEqual([got.result.status,got.result.stage,got.result.code],['CAPTURED','COMPLETE',null]);
  const raw=JSON.parse(got.objects.get(got.result.original.name)),prepared=JSON.parse(got.objects.get(got.result.input.name)),plain=await run(),before=JSON.parse(plain.objects.get(plain.result.original.name));
  assert.deepEqual(Object.fromEntries(raw.performance.inceptionEvidence.members.filter(x=>x.market==='SWX').map(x=>[x.securityCode,x.startDate])),{TWIN:'2020-06-07',['TWIN ['+OLD+']']:'2020-05-06'});
  // The publication step's own check takes it; what is held and the ranking are what they were without the two.
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  assert.deepEqual(raw.allocation.classification.positions,before.allocation.classification.positions);
  assert.deepEqual(raw.performance.topHoldings.reports.map(r=>r.rows.map(x=>[x.target,x.returnPct])),before.performance.topHoldings.reports.map(r=>r.rows.map(x=>[x.target,x.returnPct])));
  leakFree(got.result);
  // Two still held under one code cannot be told apart: refused with the fixed code, and nothing is uploaded.
  const refused=await run(twins(true));assert.deepEqual([refused.result.status,refused.result.stage,refused.result.code,refused.objects.size],['REFUSED','BUILD','RATIO_API_PERFORMANCE_MEMBER',0]);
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
    assert.deepEqual([result.status,result.stage,result.code],['CAPTURED','COMPLETE',null]);assert.equal(result.requests,whole.result.requests-4);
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
  {const {status,reason,days,done,plan}=plain.shadow;assert.deepEqual({status,reason,days,done,plan},{status:'DROPPED',reason:'NO_FLOWS',days:0,done:0,plan:null});assert.equal(plain.shadow.track,null);assert.notEqual(plain.shadow.account,'KEPT');}
  // Without the planned mix's own lines the benchmark reading stands alone, and the note says the plan was not read.
  {const alone=await run(withFlows());assert.equal(alone.shadow.status,'KEPT');assert.deepEqual([alone.shadow.reason,alone.shadow.days,alone.shadow.done],[null,1,1]);assert.notEqual(alone.shadow.plan,'KEPT');assert.notEqual(alone.shadow.plan,null);}
  {const {result,calls,objects}=await run(withFlows());
    assert.deepEqual([result.status,result.stage,result.code],['CAPTURED','COMPLETE',null]);// The fund reading asks the benchmark and then the first part of the mix (absent here); the account reading asks the same two again.
    // …and the account reading asks for the absent one once more before giving up.
    // (each of the two readings now asks for the absent line a second time)
    // shared-lines:v1 — the account reading now goes first and the fund reading reuses the benchmark line it read.
    assert.equal(result.requests,plain.result.requests+5);
    assert.equal(calls.filter(c=>c.url.includes('performance_index_chart')&&c.url.includes('/'+carrier+'/')).length,5);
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
    assert.equal(shadow.status,'DROPPED');assert.match(shadow.reason,/^(NO_FLOWS|BENCHMARK|HTTP|TYPE|SIZE|BODY|JSON|TIMEOUT|ABORTED|CONFIG|OTHER)$/);assert.deepEqual(Object.keys(shadow).sort(),['account','accountApart','accountDays','accountMore','accountRequests','accountRetries','accountSkip','attribution','compare','days','done','holdings','library','payouts','plan','reason','rebalance','retries','risk','status','track']);assert.equal(shadow.plan,null);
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
  assert.deepEqual(RATIO_SHADOW_PLAN.map(p=>[...p]),[['MXUS.LSE',5720],['USSC.LSE',780],['QQQ.NASDAQ',0],['EFA.NYSE',2300],['EIMI.LSE',1200]]);assert.equal(RATIO_SHADOW_PLAN.reduce((n,p)=>n+p[1],0),10000);assert.equal(RATIO_SHADOW_PLAN.reduce((n,p)=>n+p[1],0),10000);
  const ends={'MXUS.LSE':20000,'USSC.LSE':10000,'QQQ.NASDAQ':30000,'EFA.NYSE':12000,'EIMI.LSE':5000};
  const withPlan=(extra=()=>{})=>routes((r,b)=>{
    for(const url of tradeUrls)for(const t of r.get(url).trades)t.value=100;
    r.set(chart('2020-03-04','SPY.NYSE'),lineOf(15000));for(const [code,end]of Object.entries(ends))r.set(chart('2020-03-04',code),lineOf(end,end===10000?9000:12000,code));
    extra(r,b);});
  const funds=prepared=>prepared.classification.fundDistributions.flatMap(f=>f.groups.flatMap(g=>g.holdings));
  const {result,objects,shadow,calls}=await run(withPlan());
  assert.equal(result.status,'CAPTURED');{const {status,reason,days,done,plan}=shadow;assert.deepEqual({status,reason,days,done,plan},{status:'KEPT',reason:null,days:1,done:1,plan:'KEPT'});}assert.equal(calls.filter(c=>c.url.includes('performance_index_chart')&&c.url.includes('/'+carrier+'/')).length,7);assert.match(String(shadow.rebalance),/^(HTTP|OTHER|BENCHMARK)$/);
  const raw=JSON.parse(objects.get(result.original.name)),prepared=JSON.parse(objects.get(result.input.name));
  assert.deepEqual(raw.allocation.shadow.plan.parts.map(p=>[p.code,p.bp,p.growth]),Object.entries(ends).map(([code,end],i)=>[code,RATIO_SHADOW_PLAN[i][1],[{from:'2020-03-04',ppm:end*100}]]));
  // 100.00 in the mix (plan-mix:2026-12): 0.572×2 + 0.078×1 + 0×3 + 0.23×1.2 + 0.12×0.5 = 1.558 times.
  assert.equal(funds(prepared).every(h=>h.shadowCents===15000&&h.planCents===15580),true);assert.equal(prepared.classification.assetAllocation.planMix,'2026-12');
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  // One part missing, refused, without prices at all, or without prices for its first stretch: the plan is dropped, the benchmark reading stays.
  for(const extra of [r=>r.delete(chart('2020-03-04','EFA.NYSE')),r=>{r.get(chart('2020-03-04','QQQ.NASDAQ')).lines=[];},r=>{r.get(chart('2020-03-04','USSC.LSE')).lines[1].label=LABEL['MXUS.LSE'];},r=>{r.get(chart('2020-03-04','MXUS.LSE')).lines[1].values=[10000,10000,10000];},r=>{const c=r.get(chart('2020-03-04','EIMI.LSE'));c.dates=['2020-03-04','2020-06-01',D];c.lines[1].values=[10000,10000,12000];c.lines[0].values=[1,1,1];}]){
    const got=await run(withPlan(extra)),original=JSON.parse(got.objects.get(got.result.original.name)),input=JSON.parse(got.objects.get(got.result.input.name));
    assert.equal(got.result.status,'CAPTURED');assert.equal(got.shadow.status,'KEPT');assert.notEqual(got.shadow.plan,'KEPT');
    assert.equal(Object.hasOwn(original.allocation.shadow,'plan'),false);assert.equal(funds(input).every(h=>h.shadowCents===15000&&!Object.hasOwn(h,'planCents')),true);
  }
});

// plan-track:v1 was withdrawn on 2026-11-29: the provider's index line of an account is diluted by later deposits.
test('the capture no longer reads any account\'s own chart, and an optional chart request refused once is asked again after a pause',async()=>{
  const ib=accounts.find(a=>a.name==='IB-HK');assert.ok(ib);
  const rowsOf=a=>[...base().report.holdings,...base().report.cash_accounts].filter(r=>String(r.portfolio.id)===String(a.id)).length,carrier=[...accounts].sort((x,y)=>rowsOf(x)-rowsOf(y)||String(x.id).localeCompare(String(y.id)))[0].id;
  const chart=(from,code)=>`${API}/api/v3/portfolios/${carrier}/performance_index_chart?benchmark_code=${code}&consolidated=false&end_date=${D}&grouping=ungrouped&start_date=${from}`;
  const line=code=>({dates:['2020-03-04','2023-01-01',D],lines:[{label:'x',type:'PORTFOLIO',values:[10000,10500,11000]},{label:LABEL[code],type:'BENCHMARK',values:[10000,12000,15000]}]});
  const tradeUrls=accounts.map(a=>`${API}/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${D}`),codes=['SPY.NYSE',...RATIO_SHADOW_PLAN.map(p=>p[0])];
  const map=()=>routes(r=>{for(const url of tradeUrls)for(const t of r.get(url).trades)t.value=100;for(const code of codes)r.set(chart('2020-03-04',code),line(code));});
  const plain=await run(map());
  {const {status,reason,days,done,plan,track}=plain.shadow;assert.deepEqual({status,reason,days,done,plan,track},{status:'KEPT',reason:null,days:1,done:1,plan:'KEPT',track:null});}assert.deepEqual(plain.pauses,[]);
  // Every chart request goes to the lightest member; none to the tracked account, and the original and the input carry no account reading.
  const charts=plain.calls.filter(c=>c.url.includes('performance_index_chart'));assert.equal(charts.length,7);assert.equal(charts.every(c=>c.url.includes('/'+carrier+'/')),true);
  assert.equal(Object.hasOwn(JSON.parse(plain.objects.get(plain.result.original.name)).allocation,'planTrack'),false);assert.equal(Object.hasOwn(JSON.parse(plain.objects.get(plain.result.input.name)).classification.assetAllocation,'planTrack'),false);
  // Refused once: one pause, one more request, the reading is what it was. Refused twice: not asked a third time, and that reading alone is dropped.
  {const got=await run(map(),{stubOptions:{busy:new Map([[chart('2020-03-04','EFA.NYSE'),1]])}});
    assert.deepEqual([got.result.status,got.shadow.plan,got.pauses.length],['CAPTURED','KEPT',1]);assert.ok(got.pauses[0]>=5000&&got.pauses[0]<=30000);assert.equal(got.result.requests,plain.result.requests+1);
    assert.equal(got.objects.get(got.result.input.name).toString(),plain.objects.get(plain.result.input.name).toString());}
  {const got=await run(map(),{stubOptions:{busy:new Map([[chart('2020-03-04','EFA.NYSE'),9]])}});
    assert.deepEqual([got.result.status,got.result.code,got.shadow.status,got.shadow.plan],['CAPTURED',null,'KEPT','HTTP']);assert.ok(got.pauses.length>=1);}
});

// account-shadow:v1 (owner request 2026-11-29). Synthetic figures only.
const accountFixture=()=>{
  const ib=accounts.find(a=>a.name===RATIO_ACCOUNT_SHADOW),codes=['SPY.NYSE',...RATIO_SHADOW_PLAN.map(p=>p[0])];
  const rowsOf=a=>[...base().report.holdings,...base().report.cash_accounts].filter(r=>String(r.portfolio.id)===String(a.id)).length,carrier=[...accounts].sort((x,y)=>rowsOf(x)-rowsOf(y)||String(x.id).localeCompare(String(y.id)))[0].id;
  const shift=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*86400000).toISOString().slice(0,10),apart=(a,b)=>Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000);
  // Each benchmark's close on any day: a different steady daily rate per benchmark, so no two lines agree.
  const rate={'SPY.NYSE':0.0004,'MXUS.LSE':0.0005,'USSC.LSE':0.0002,'QQQ.NASDAQ':0.0007,'EFA.NYSE':0.0003,'EIMI.LSE':-0.0001},close=(code,day)=>Math.exp(rate[code]*apart('2020-01-01',day));
  const url=(code,from,to)=>`${API}/api/v3/portfolios/${carrier}/performance_index_chart?benchmark_code=${code}&consolidated=false&end_date=${to}&grouping=ungrouped&start_date=${from}`;
  // What the provider answers: the first figure stands for the close of the day before the window; a window of up to
  // the tile length is daily, a longer one is thinned to its ends and a middle point.
  const answer=(code,from,to)=>{const n=apart(from,to),days=n<=RATIO_ACCOUNT_BUDGET.tileDays?Array.from({length:n+1},(_,i)=>shift(from,i)):[from,shift(from,Math.floor(n/2)),to],b=close(code,shift(from,-1));
    return {dates:days,lines:[{label:'x',type:'PORTFOLIO',values:days.map(()=>10000)},{label:LABEL[code],type:'BENCHMARK',values:days.map((x,i)=>i?Math.round(10000*close(code,x)/b):10000)}]};};
  // The account's own trades: one old day, a busy recent stretch with a sale, a transfer out and a same-day round trip, and one on the report date.
  const extra=[['2026-10-20','BUY',500],['2026-10-21','SELL',-200],['2026-10-21','BUY',50],['2026-11-05','TRANSFER_OUT',-80],['2026-11-06','BUY',40],['2026-11-06','SELL',-40],[D,'BUY',7]];
  const tradeUrl=`${API}/api/v3/portfolios/${ib.id}/trades.json?consolidated=false&end_date=${D}`;
  const map=(more=()=>{})=>routes((r,b)=>{
    const list=r.get(tradeUrl).trades,held=b.report.holdings.find(h=>String(h.portfolio.id)===String(ib.id));for(const tr of list)tr.value=100;
    for(const [day,kind,value]of extra)list.push({id:900000+list.length,holding_id:held.id,transaction_date:day,description_code:kind,state:'confirmed',value});
    // Every window the reading may ask, answered the way the provider answers.
    for(const code of codes){r.set(url(code,'2020-03-04',D),answer(code,'2020-03-04',D));for(let s='2026-10-18';s<D;){const e=shift(s,RATIO_ACCOUNT_BUDGET.tileDays)<D?shift(s,RATIO_ACCOUNT_BUDGET.tileDays):D;r.set(url(code,s,e),answer(code,s,e));s=e;}}
    more(r,b,list);});
  return {ib,carrier,codes,close,url,answer,map,tradeUrl,shift};
};
test('every trade of the tracked account is carried into the benchmark and the planned mix, a busy stretch read as overlapping daily windows',async()=>{
  const {ib,carrier,codes,close,url,map,shift}=accountFixture();
  const {result,objects,shadow,calls}=await run(map());
  assert.deepEqual([result.status,result.code,shadow.account],['CAPTURED',null,'KEPT']);
  const raw=JSON.parse(objects.get(result.original.name)),prepared=JSON.parse(objects.get(result.input.name)),a=raw.allocation.accountShadow;
  assert.deepEqual(Object.keys(a).sort(),['account','flows','lines','through']);assert.deepEqual([a.account,a.through],['IB-HK',D]);
  // Netted per day: the old day's own trades, the sale and purchase of one day together, the round trip gone, the report date's own flow kept.
  const old=a.flows[0];assert.equal(old.date,'2020-03-04');assert.ok(old.cents>=10000&&old.cents%10000===0);
  assert.deepEqual(a.flows.slice(1),[{date:'2026-10-20',cents:50000},{date:'2026-10-21',cents:-15000},{date:'2026-11-05',cents:-8000},{date:D,cents:700}]);
  // One window for the old day and two daily windows for the stretch, per benchmark; nothing is asked of the account itself.
  const asked=calls.filter(c=>c.url.includes('performance_index_chart')).map(c=>c.url),own=asked.filter(u=>u.includes('end_date=2026-11-05')||u.includes('start_date=2026-11-05'));
  assert.equal(asked.every(u=>u.includes('/'+carrier+'/')),true);assert.equal(asked.some(u=>u.includes('/'+ib.id+'/')),false);
  assert.deepEqual([...new Set(own)].sort(),codes.flatMap(code=>[url(code,'2026-10-18','2026-11-05'),url(code,'2026-11-05',D)]).sort());
  assert.deepEqual([shadow.accountDays,shadow.accountRequests],[5,codes.length*3]);
  // Growth from a trade day is the report date's close over the close of the day before the trade, to within the
  // provider's own rounding; a flow on the report date grows by nothing.
  assert.deepEqual(a.lines.map(l=>l.code),codes);
  for(const l of a.lines){
    assert.deepEqual(l.growth.map(g=>g.from),a.flows.map(f=>f.date));assert.equal(l.growth.at(-1).ppm,1000000);
    for(const g of l.growth.slice(0,-1)){const exact=close(l.code,D)/close(l.code,shift(g.from,-1))*1000000;assert.ok(Math.abs(g.ppm-exact)<=400,l.code+' '+g.from+' '+g.ppm+' '+exact);}
  }
  // What is kept beside the six classes: the holdings' value, the net money, and its two simulated amounts.
  const kept=prepared.classification.assetAllocation.accountShadow,cents=a.flows.map(x=>x.cents),sum=k=>cents.reduce((n,c,i)=>n+c*a.lines[k].growth[i].ppm/1000000,0);
  assert.deepEqual(Object.keys(kept).filter(k=>k!=='groups').sort(),['account','netCents','planCents','rateBp','shadowCents','valueCents']);assert.equal(kept.account,'IB-HK');
  // rate:v1 — each amount's yearly rate solves the flows grown day by day to that amount; checked here by growing them back.
  {const days=x=>Math.round((Date.parse(D)-Date.parse(x))/86400000),grown=bp=>a.flows.reduce((n,f)=>n+f.cents*Math.pow(1+bp/10000,days(f.date)/365),0);
    assert.equal(kept.rateBp.length,3);for(const [i,amount]of [kept.valueCents,kept.shadowCents,kept.planCents].entries()){assert.ok(Number.isSafeInteger(kept.rateBp[i]));assert.ok(Math.abs(grown(kept.rateBp[i])-amount)<=Math.abs(grown(kept.rateBp[i]+1)-grown(kept.rateBp[i]-1))+2,String(i));}
    assert.ok(kept.rateBp[0]<kept.rateBp[1]);}
  assert.equal(kept.netCents,cents.reduce((n,c)=>n+c,0));assert.equal(kept.shadowCents,Math.round(sum(0)));
  assert.equal(kept.planCents,Math.round(RATIO_SHADOW_PLAN.reduce((n,p,k)=>n+p[1]*sum(k+1),0)/10000));assert.notEqual(kept.planCents,kept.shadowCents);
  assert.equal(kept.valueCents,Math.round(base().report.holdings.filter(h=>String(h.portfolio.id)===String(ib.id)).reduce((n,h)=>n+h.value*100,0)));
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  leakFree(result);
});
test('the account reading only ever adds: an unusable record, window or line drops it and the capture is otherwise whole',async()=>{
  const {codes,url,map,tradeUrl}=accountFixture(),whole=await run(map());assert.equal(whole.shadow.account,'KEPT');
  const tile=url('EFA.NYSE','2026-10-18','2026-11-05');
  for(const more of [
    (r,b,list)=>{list.at(-1).description_code='BONUS';},(r,b,list)=>{list.at(-1).state='unconfirmed';},(r,b,list)=>{list.at(-1).value=-7;},(r,b,list)=>{list.at(-1).value='7';},(r,b,list)=>{list.at(-1).transaction_date='2026-11-11';},
    r=>r.delete(tile),r=>{r.get(tile).lines[1].label=LABEL['SPY.NYSE'];},r=>{r.get(tile).dates.splice(3,1);r.get(tile).lines.forEach(l=>l.values.splice(3,1));},r=>{r.get(tile).dates[0]='2026-10-19';},
    r=>{r.get(tile).lines[1].values=r.get(tile).lines[1].values.map(()=>10000);},r=>{r.get(tile).lines[1].values[4]=0;},r=>{r.get(url('QQQ.NASDAQ','2020-03-04',D)).lines.pop();}]){
    const got=await run(map(more)),original=JSON.parse(got.objects.get(got.result.original.name)),input=JSON.parse(got.objects.get(got.result.input.name));
    assert.deepEqual([got.result.status,got.result.code],['CAPTURED',null]);assert.notEqual(got.shadow.account,'KEPT');assert.match(String(got.shadow.account),/^(SHAPE|LINE|NAME|DATES|FLAT|DAILY|LINK|RANGE|BUILD|TIME|BUDGET|HTTP|TYPE|SIZE|BODY|JSON|TIMEOUT|ABORTED|CONFIG|OTHER)$/);
    assert.equal(Object.hasOwn(original.allocation,'accountShadow'),false);assert.equal(Object.hasOwn(input.classification.assetAllocation,'accountShadow'),false);assert.equal(Object.hasOwn(original.allocation,'monthEnd'),true);
  }
  // A split moves no money and is passed over; the reading is what it was.
  {const got=await run(map((r,b,list)=>{list.push({id:1,holding_id:list[0].holding_id,transaction_date:'2026-10-22',description_code:'SPLIT',state:'confirmed',value:0});}));
    assert.equal(got.shadow.account,'KEPT');assert.deepEqual(JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation.accountShadow,JSON.parse(whole.objects.get(whole.result.input.name)).classification.assetAllocation.accountShadow);}
  assert.ok(codes.length===6);
  // Each kind of unusable window is named in the note.
  for(const [more,reason]of [[r=>{r.get(tile).lines[1].label=LABEL['SPY.NYSE'];},'NAME'],[r=>{r.get(tile).lines.pop();},'LINE'],[r=>{r.get(tile).dates[0]='2026-10-19';},'DATES'],[r=>{r.get(tile).lines[1].values=r.get(tile).lines[1].values.map(()=>10000);},'FLAT'],
    [r=>{r.get(tile).dates.splice(3,1);r.get(tile).lines.forEach(l=>l.values.splice(3,1));},'DAILY']]){const got=await run(map(more)),retried=reason==='DAILY'?0:1;assert.equal(got.shadow.account,reason);assert.equal(got.shadow.accountRetries,retried);assert.equal(got.pauses.length,retried);}
});
// Follow-up after the second real run: an unusable answer the run before had read without trouble.
test('an unusable window is asked for once more, and the reading is then what it would have been',async()=>{
  const {url,answer,map}=accountFixture(),whole=await run(map());assert.deepEqual([whole.shadow.account,whole.shadow.accountRetries],['KEPT',0]);assert.deepEqual(whole.pauses,[]);
  const tile=url('QQQ.NASDAQ','2026-10-18','2026-11-05'),good=answer('QQQ.NASDAQ','2026-10-18','2026-11-05'),bad={dates:good.dates,lines:[good.lines[0]]};
  // The first answer has no benchmark line; the second is whole.
  let asked=0;const flaky=()=>{const m=map();const s=stub(m);const fetchImpl=async(u,init)=>{if(u===tile&&asked++===0){const body=new TextEncoder().encode(JSON.stringify(bad));let sent=false;
      return {url:u,status:200,redirected:false,ok:true,headers:{get:k=>k.toLowerCase()==='content-type'?'application/json':null},body:{getReader(){return {read:async()=>sent?{done:true}:(sent=true,{done:false,value:body}),cancel:async()=>{},releaseLock(){}};}}};}return s.fetchImpl(u,init);};return {...s,fetchImpl};};
  const s=flaky(),d=dispatch(),pauses=[];let note=null;
  const result=await runRatioApiCapture({env:d.env,event:d.event,now:NOW,clock:()=>NOW.getTime(),fetchImpl:s.fetchImpl,onShadow:n=>{note=n;},sleep:async ms=>{pauses.push(ms);},expectedScopeSha256:scopeSha});
  assert.deepEqual([result.status,note.account,note.accountRetries,pauses.length],['CAPTURED','KEPT',1,1]);assert.equal(note.accountRequests,whole.shadow.accountRequests+1);
  assert.deepEqual(JSON.parse(s.objects.get(result.input.name)).classification.assetAllocation.accountShadow,JSON.parse(whole.objects.get(whole.result.input.name)).classification.assetAllocation.accountShadow);
});

// Follow-up after three real runs dropped at three different windows.
test('a window that fails in transport is asked once more, and the first reason is the one the note keeps',async()=>{
  const {url,map}=accountFixture(),whole=await run(map()),tile=url('MXUS.LSE','2026-10-18','2026-11-05'),other=url('MXUS.LSE','2026-11-05',D);
  assert.equal(RATIO_ACCOUNT_BUDGET.parallel<=3,true);
  // Refused once at the provider (the request helper's own long pause), then whole: the reading is what it was.
  {const got=await run(map(),{stubOptions:{busy:new Map([[tile,1]])}});assert.equal(got.shadow.account,'KEPT');
    assert.deepEqual(JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation.accountShadow,JSON.parse(whole.objects.get(whole.result.input.name)).classification.assetAllocation.accountShadow);}
  // Refused four times: the helper's retry, then the window's own with the helper's again, then no more. The note says HTTP, not what a
  // window that finished afterwards would have written, and the capture is otherwise whole.
  {const got=await run(map(),{stubOptions:{busy:new Map([[tile,4]])}});
    assert.deepEqual([got.result.status,got.result.code,got.shadow.account,got.shadow.accountRetries],['CAPTURED',null,'HTTP',1]);
    assert.equal(Object.hasOwn(JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation,'accountShadow'),false);}
  // Two windows of one batch failing in different ways: whichever is named, it is one of theirs and never the plain word.
  {const got=await run(map(r=>{r.get(other).lines.pop();}),{stubOptions:{busy:new Map([[tile,9]])}});assert.match(got.shadow.account,/^(HTTP|LINE)$/);}
});

// shadow-scope:v1 (after an independent recheck, 2026-11-29). Synthetic figures only.
test('a compared fund says when it was last priced; a prepayment and a fund not priced since it was bought are left out',async()=>{
  const rowsOf=a=>[...base().report.holdings,...base().report.cash_accounts].filter(r=>String(r.portfolio.id)===String(a.id)).length,carrier=[...accounts].sort((x,y)=>rowsOf(x)-rowsOf(y)||String(x.id).localeCompare(String(y.id)))[0].id;
  const chart=code=>`${API}/api/v3/portfolios/${carrier}/performance_index_chart?benchmark_code=${code}&consolidated=false&end_date=${D}&grouping=ungrouped&start_date=2020-03-04`;
  const line=code=>({dates:['2020-03-04','2023-01-01',D],lines:[{label:'x',type:'PORTFOLIO',values:[10000,10500,11000]},{label:LABEL[code],type:'BENCHMARK',values:[10000,12000,15000]}]});
  const tradeUrls=accounts.map(a=>`${API}/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${D}`),codes=['SPY.NYSE',...RATIO_SHADOW_PLAN.map(p=>p[0])];
  const price=iid=>`${API}/api/v3/custom_investment/${iid}/prices?end_date=${D}&per_page=100`;
  const funds=b=>b.report.holdings.filter(h=>['对冲基金','常青基金'].includes(h.group_name));
  // Every fund gets an instrument id and a price history: the newest figure first, as the provider lists it.
  const map=(more=()=>{})=>routes((r,b)=>{
    for(const url of tradeUrls)for(const tr of r.get(url).trades)tr.value=100;for(const code of codes)r.set(chart(code),line(code));
    funds(b).forEach((h,i)=>{h.instrument.id=880000+i;r.set(price(880000+i),{id:880000+i,prices:[{id:1,last_traded_price:2,last_traded_on:'2026-09-30'},{id:2,last_traded_price:1,last_traded_on:'2026-06-30'}]});});
    more(r,b);});
  const held=p=>p.classification.fundDistributions.flatMap(x=>x.groups.flatMap(g=>g.holdings));
  const whole=await run(map()),raw=JSON.parse(whole.objects.get(whole.result.original.name)),prepared=JSON.parse(whole.objects.get(whole.result.input.name)),all=held(prepared);
  assert.deepEqual([whole.result.status,whole.shadow.status,whole.shadow.plan],['CAPTURED','KEPT','KEPT']);
  // One small request per fund; the original keeps the day, the input shows it on every compared fund.
  assert.equal(whole.calls.filter(c=>c.url.includes('/custom_investment/')).length,all.length);
  assert.equal(raw.allocation.shadow.prices.length,all.length);assert.equal(raw.allocation.shadow.prices.every(p=>p.on==='2026-09-30'&&Object.keys(p).sort().join()==='on,sourceRow'),true);
  assert.equal(all.every(h=>h.shadowCents===15000&&h.pricedOn==='2026-09-30'&&Number.isSafeInteger(h.planCents)),true);
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  // A holding named as a prepayment, and one whose newest price is no later than its first purchase, carry no simulated amount; the others are untouched.
  {const got=await run(map((r,b)=>{const list=funds(b);list[0].instrument.name='Synthetic Fund - 申购预付款';r.get(price(list[1].instrument.id)).prices=[{id:9,last_traded_price:1,last_traded_on:'2020-03-04'}];})),out=held(JSON.parse(got.objects.get(got.result.input.name)));
    const left=out.filter(h=>!Object.hasOwn(h,'shadowCents'));assert.equal(left.length,2);assert.equal(left.every(h=>!Object.hasOwn(h,'planCents')&&!Object.hasOwn(h,'pricedOn')),true);
    assert.equal(left.some(h=>h.name.includes('预付款')),true);assert.equal(out.filter(h=>h.shadowCents===15000&&h.pricedOn==='2026-09-30').length,out.length-2);}
  // The dates only ever add: one price list missing, refused or empty, and the reading is what it was without any date.
  for(const more of [(r,b)=>r.delete(price(funds(b)[0].instrument.id)),(r,b)=>{r.get(price(funds(b)[0].instrument.id)).prices='x';}]){
    const got=await run(map(more)),p=JSON.parse(got.objects.get(got.result.input.name)),o=JSON.parse(got.objects.get(got.result.original.name));
    assert.deepEqual([got.result.status,got.shadow.status],['CAPTURED','KEPT']);assert.equal(held(p).every(h=>h.shadowCents===15000),true);
    assert.equal(held(p).filter(h=>Object.hasOwn(h,'pricedOn')).length,Object.hasOwn(o.allocation.shadow,'prices')?o.allocation.shadow.prices.length:0);
  }
});

// month-end-returns:v1 (owner request 2026-11-29). Synthetic figures only.
test('the month-end reading carries each class\'s two returns as they stood that day, and a class that cannot be read shows nothing',async()=>{
  const whole=await run(),raw=JSON.parse(whole.objects.get(whole.result.original.name)),prepared=JSON.parse(whole.objects.get(whole.result.input.name));
  // Four reports in a fixed order, each with its own hash, group names and members; nothing else is kept from them.
  const R=raw.allocation.monthEnd.returns.reports;assert.deepEqual(R.map(r=>[r.group,r.period,r.start,r.annualised]),[['asset','all','2019-05-06',true],['stock','all','2019-05-06',true],['asset','oneYear','2025-10-31',false],['stock','oneYear','2025-10-31',false]]);
  assert.equal(R.every(r=>/^[a-f0-9]{64}$/.test(r.sha256)&&Object.keys(r).sort().join()==='annualised,group,members,period,sha256,start,subTotals'),true);
  assert.equal(whole.calls.filter(c=>c.url.includes('end_date='+MONTH_END)&&c.url.includes('include_sales=true')).length,4);
  const kept=prepared.classification.assetAllocation.monthEnd.returns,of=(r,name)=>{const hit=r.subTotals.filter(s=>s.name===name);return hit.length===1?hit[0].pct:null;};
  assert.deepEqual(Object.keys(kept).sort(),['allAnnualised','allStart','classes','oneYearAnnualised']);assert.deepEqual([kept.allStart,kept.allAnnualised,kept.oneYearAnnualised,kept.classes.length],['2019-05-06',true,false,6]);
  // Three fund classes, the defensive part of cash and the theme class by the asset report's group name; the stock class
  // from the one group of the stock report whose members are exactly the four stock groups.
  assert.deepEqual(kept.classes.map(c=>c.all),[of(R[0],'VC/PE'),of(R[0],'对冲基金'),of(R[0],'常青基金'),of(R[1],'Bucket equities'),of(R[0],'防御资产'),of(R[0],'主题投资')]);
  assert.deepEqual(kept.classes.map(c=>c.oneYear),[of(R[2],'VC/PE'),of(R[2],'对冲基金'),of(R[2],'常青基金'),of(R[3],'Bucket equities'),of(R[2],'防御资产'),of(R[2],'主题投资')]);
  // A class with no holding in this fixture has no group to read and shows nothing.
  assert.equal(kept.classes.slice(0,4).every(c=>typeof c.all==='number'&&typeof c.oneYear==='number'),true);
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  const classes=p=>JSON.parse(p.objects.get(p.result.input.name)).classification.assetAllocation.monthEnd.returns.classes;
  // A stock group that also holds something else, or a group name that appears twice: that class alone shows nothing.
  {const got=await run(routes(r=>{const rep=r.get(monthRoute('stock','2019-05-06')).report,other=rep.holdings.find(h=>h.group_name==='Bucket rest');other.group_name='Bucket equities';}));assert.equal(classes(got)[3].all,null);assert.equal(typeof classes(got)[3].oneYear,'number');assert.equal(typeof classes(got)[0].all,'number');}
  {const got=await run(routes(r=>{const rep=r.get(monthRoute('asset','2025-10-31')).report;rep.sub_totals.push({...rep.sub_totals.find(s=>s.group_name==='对冲基金')});}));assert.equal(classes(got)[1].oneYear,null);assert.equal(typeof classes(got)[1].all,'number');}
  // A return the provider leaves empty stays empty.
  {const got=await run(routes(r=>{r.get(monthRoute('asset','2019-05-06')).report.sub_totals.find(s=>s.group_name==='常青基金').total_gain_percent=null;}));assert.equal(classes(got)[2].all,null);assert.equal(typeof classes(got)[2].oneYear,'number');}
  // It only ever adds: one of the four reports missing, refused in shape or without the provider's own word on
  // annualising, and the month-end reading is what it was without any return.
  for(const edit of [r=>r.delete(monthRoute('stock','2025-10-31')),r=>{r.get(monthRoute('asset','2019-05-06')).report.sub_totals='x';},r=>{delete r.get(monthRoute('stock','2019-05-06')).report.percentages_annualised;}]){
    const got=await run(routes(edit)),o=JSON.parse(got.objects.get(got.result.original.name)),p=JSON.parse(got.objects.get(got.result.input.name));
    assert.deepEqual([got.result.status,got.result.code],['CAPTURED',null]);assert.equal(Object.hasOwn(o.allocation.monthEnd,'returns'),false);
    assert.deepEqual(Object.keys(p.classification.assetAllocation.monthEnd).sort(),['asOf','totalCents','valueCents']);assert.equal(p.classification.assetAllocation.monthEnd.asOf,MONTH_END);
  }
});

// Follow-up after a real run lost the planned mix to one refused request.
test('a fund line that fails is asked once more, so one refusal no longer costs the planned mix',async()=>{
  const rowsOf=a=>[...base().report.holdings,...base().report.cash_accounts].filter(r=>String(r.portfolio.id)===String(a.id)).length,carrier=[...accounts].sort((x,y)=>rowsOf(x)-rowsOf(y)||String(x.id).localeCompare(String(y.id)))[0].id;
  const chart=code=>`${API}/api/v3/portfolios/${carrier}/performance_index_chart?benchmark_code=${code}&consolidated=false&end_date=${D}&grouping=ungrouped&start_date=2020-03-04`;
  const line=code=>({dates:['2020-03-04','2023-01-01',D],lines:[{label:'x',type:'PORTFOLIO',values:[10000,10500,11000]},{label:LABEL[code],type:'BENCHMARK',values:[10000,12000,15000]}]});
  const tradeUrls=accounts.map(a=>`${API}/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${D}`),codes=['SPY.NYSE',...RATIO_SHADOW_PLAN.map(p=>p[0])];
  const map=()=>routes(r=>{for(const url of tradeUrls)for(const t of r.get(url).trades)t.value=100;for(const code of codes)r.set(chart(code),line(code));});
  const whole=await run(map());assert.deepEqual([whole.shadow.status,whole.shadow.plan,whole.shadow.retries],['KEPT','KEPT',0]);
  // Refused through the request helper's own retry (twice), then read on the line's second asking.
  {const got=await run(map(),{stubOptions:{busy:new Map([[chart('EFA.NYSE'),2]])}});
    // (shared-lines:v1: the account reading meets the refusal first and asks again; the fund reading reuses its line.)
    assert.deepEqual([got.result.status,got.shadow.status,got.shadow.plan,got.shadow.retries+got.shadow.accountRetries],['CAPTURED','KEPT','KEPT',1]);
    assert.equal(got.objects.get(got.result.input.name).toString(),whole.objects.get(whole.result.input.name).toString());}
  // Refused until both are spent: the planned mix alone is dropped, with its reason; the benchmark reading stays.
  {const got=await run(map(),{stubOptions:{busy:new Map([[chart('EFA.NYSE'),9]])}});
    assert.deepEqual([got.result.status,got.shadow.status,got.shadow.plan],['CAPTURED','KEPT','HTTP']);}
  // The benchmark line itself is given the same second asking.
  {const got=await run(map(),{stubOptions:{busy:new Map([[chart('SPY.NYSE'),2]])}});assert.deepEqual([got.shadow.status,got.shadow.plan],['KEPT','KEPT']);assert.ok(got.shadow.retries+got.shadow.accountRetries>=1);}
});

// account-shadow-more:v1 (owner request 2026-11-30). Synthetic figures only.
test('further accounts are read from the same lines at no extra cost, and one that cannot be read is left out alone',async()=>{
  const {map,close,shift}=accountFixture(),whole=await run(map());
  assert.deepEqual(RATIO_ACCOUNT_SHADOW_MORE,['ANTARCTICA','UBS']);assert.equal(whole.shadow.accountMore,0);assert.equal(Object.hasOwn(JSON.parse(whole.objects.get(whole.result.original.name)).allocation,'accountShadows'),false);
  const tradesOf=(r,name)=>r.get(`${API}/api/v3/portfolios/${accounts.find(a=>a.name===name).id}/trades.json?consolidated=false&end_date=${D}`).trades;
  const add=(list,rows)=>{for(const [day,kind,value,state='confirmed']of rows)list.push({id:800000+list.length+Math.abs(value),holding_id:1,transaction_date:day,description_code:kind,state,value});};
  const A=[['2026-10-25','BUY',300],['2026-11-01','SELL',-100],['2026-11-01','BUY',100]],U=[['2026-10-20','BUY',50],['2026-11-08','SELL',-20],[D,'BUY',5]];
  const got=await run(map(r=>{add(tradesOf(r,'ANTARCTICA'),A);add(tradesOf(r,'UBS'),U);}));
  assert.deepEqual([got.result.status,got.result.code,got.shadow.account,got.shadow.accountMore],['CAPTURED',null,'KEPT',2]);
  // Days inside the windows already read cost nothing more.
  assert.equal(got.result.requests,whole.result.requests);
  const raw=JSON.parse(got.objects.get(got.result.original.name)),prepared=JSON.parse(got.objects.get(got.result.input.name)),list=raw.allocation.accountShadows;
  assert.deepEqual(list.map(a=>[a.account,a.through,a.flows.map(x=>[x.date,x.cents])]),[['ANTARCTICA',D,[['2026-10-25',30000]]],['UBS',D,[['2026-10-20',5000],['2026-11-08',-2000],[D,500]]]]);
  // Growth is the report date's close over the close of the day before the flow, from the same lines as the first account.
  for(const a of list)for(const l of a.lines)for(const g of l.growth)assert.ok(g.from===D?g.ppm===1000000:Math.abs(g.ppm/1000000-close(l.code,D)/close(l.code,shift(g.from,-1)))<0.0002);
  const kept=prepared.classification.assetAllocation.accountShadows;assert.deepEqual(kept.map(k=>k.account),['ANTARCTICA','UBS']);
  for(const [i,k]of kept.entries()){const a=list[i],sum=n=>a.flows.reduce((s,x,j)=>s+x.cents*a.lines[n].growth[j].ppm/1000000,0);
    assert.deepEqual(Object.keys(k).sort(),['account','netCents','planCents','shadowCents','valueCents']);assert.equal(k.netCents,a.flows.reduce((n,x)=>n+x.cents,0));assert.equal(k.shadowCents,Math.round(sum(0)));
    assert.equal(k.planCents,Math.round(RATIO_SHADOW_PLAN.reduce((n,p,j)=>n+p[1]*sum(j+1),0)/10000));}
  // The first account's reading is what it was without them.
  assert.deepEqual(prepared.classification.assetAllocation.accountShadow,JSON.parse(whole.objects.get(whole.result.input.name)).classification.assetAllocation.accountShadow);assert.deepEqual(raw.allocation.accountShadow,JSON.parse(whole.objects.get(whole.result.original.name)).allocation.accountShadow);
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  // One further account with a record that cannot be carried: it alone is left out.
  {const one=await run(map(r=>{add(tradesOf(r,'ANTARCTICA'),A);add(tradesOf(r,'UBS'),[...U,['2026-11-11','BUY',9,'unconfirmed']]);})),p=JSON.parse(one.objects.get(one.result.input.name)).classification.assetAllocation;
    assert.deepEqual([one.shadow.account,one.shadow.accountMore,p.accountShadows.map(k=>k.account)],['KEPT',1,['ANTARCTICA']]);assert.deepEqual(p.accountShadows[0],kept[0]);}
  // Many old days would cost many more windows: the further accounts are left out and nothing else changes.
  {const old=Array.from({length:RATIO_ACCOUNT_BUDGET.moreWindows+2},(_,i)=>[shift('2021-01-01',i*40),'BUY',10]);
    const far=await run(map(r=>{add(tradesOf(r,'UBS'),old);})),p=JSON.parse(far.objects.get(far.result.input.name)).classification.assetAllocation;
    assert.deepEqual([far.result.status,far.shadow.account,far.shadow.accountMore,Object.hasOwn(p,'accountShadows')],['CAPTURED','KEPT',0,false]);assert.equal(far.result.requests,whole.result.requests);
    assert.deepEqual(p.accountShadow,JSON.parse(whole.objects.get(whole.result.input.name)).classification.assetAllocation.accountShadow);}
});

// shared-lines:v1 (2026-11-30, after a real run ran out of time). Synthetic figures only.
test('a fund day inside the account reading\'s daily windows is answered from them and asks nothing', async()=>{
  const {map,close,shift}=accountFixture();
  const valued=(r,b)=>{for(const a of accounts)for(const t of r.get(`${API}/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${D}`).trades)if(t.value===undefined)t.value=100;};
  const before=await run(map((r,b)=>{valued(r,b);}));
  assert.deepEqual([before.shadow.status,before.shadow.plan,before.shadow.account],['KEPT','KEPT','KEPT']);
  const got=await run(map((r,b)=>{valued(r,b);const fund=b.report.holdings.find(h=>['对冲基金','常青基金'].includes(h.group_name)&&String(h.portfolio.id)!=='101');
    r.get(`${API}/api/v3/portfolios/${fund.portfolio.id}/trades.json?consolidated=false&end_date=${D}`).trades.push({id:700001,holding_id:fund.id,transaction_date:'2026-10-25',description_code:'BUY',state:'confirmed',value:70});}));
  assert.deepEqual([got.result.status,got.shadow.status,got.shadow.plan,got.shadow.account,got.shadow.days],['CAPTURED','KEPT','KEPT','KEPT',before.shadow.days+1]);
  // Not one request more, and none for a window of that day's own.
  assert.equal(got.result.requests,before.result.requests);assert.equal(got.calls.some(c=>c.url.includes('start_date=2026-10-25')),false);
  const s=JSON.parse(got.objects.get(got.result.original.name)).allocation.shadow,spy=s.growth.find(g=>g.from==='2026-10-25');
  assert.ok(Math.abs(spy.ppm/1000000-close('SPY.NYSE',D)/close('SPY.NYSE',shift('2026-10-25',-1)))<0.0002);
  for(const p of s.plan.parts)assert.ok(Math.abs(p.growth.find(g=>g.from==='2026-10-25').ppm/1000000-close(p.code,D)/close(p.code,shift('2026-10-25',-1)))<0.0002);
});

// plan-rebalance:v1 (owner request 2026-11-30). Synthetic figures only.
test('the planned mix is put back to its parts each new year when every 1 January has its line, and is held otherwise',async()=>{
  const {map,close,shift,url,answer}=accountFixture(),years=['2021','2022','2023','2024','2025','2026'].map(y=>y+'-01-01'),plan=RATIO_SHADOW_PLAN.map(p=>p[0]);
  const held=await run(map());assert.equal(held.shadow.account,'KEPT');assert.notEqual(held.shadow.rebalance,'KEPT');
  {const h=JSON.parse(held.objects.get(held.result.input.name)).classification.assetAllocation;assert.equal(Object.hasOwn(h,'planRebalance'),false);assert.equal(Object.hasOwn(JSON.parse(held.objects.get(held.result.original.name)).allocation,'planAnchors'),false);}
  const withYears=(more=()=>{})=>map((r,b,list)=>{for(const code of plan)for(const y of years)r.set(url(code,y,D),answer(code,y,D));more(r,b,list);});
  const got=await run(withYears());
  assert.deepEqual([got.result.status,got.shadow.account,got.shadow.rebalance],['CAPTURED','KEPT','KEPT']);
  // One window per part and year, and only for the planned mix's own parts.
  assert.equal(got.result.requests,held.result.requests-1+plan.length*years.length);
  const raw=JSON.parse(got.objects.get(got.result.original.name)).allocation,kept=JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation;
  assert.deepEqual([raw.planAnchors.through,raw.planAnchors.dates,raw.planAnchors.parts.map(p=>p.code)],[D,years,plan]);assert.equal(kept.planRebalance,'yearly');
  // The amount, worked out directly from the closes: each year's parts grow apart, then are put back to their weights.
  const w=RATIO_SHADOW_PLAN.map(p=>p[1]/10000),grow=(from,to)=>plan.reduce((n,code,i)=>n+w[i]*close(code,to)/close(code,from),0);
  const worth=day=>{if(day===D)return 1;const stops=[shift(day,-1),...years.filter(y=>y>day).map(y=>shift(y,-1)),D];let g=1;for(let i=1;i<stops.length;i++)g*=grow(stops[i-1],stops[i]);return g;};
  const expected=raw.accountShadow.flows.reduce((n,f)=>n+f.cents*worth(f.date),0);
  assert.ok(Math.abs(kept.accountShadow.planCents-expected)<=Math.abs(expected)*0.002+2);
  // Rebalancing is not holding: with parts that grow at different rates the two amounts differ, and the benchmark's does not change.
  const before=JSON.parse(held.objects.get(held.result.input.name)).classification.assetAllocation.accountShadow;
  assert.notEqual(kept.accountShadow.planCents,before.planCents);assert.equal(kept.accountShadow.shadowCents,before.shadowCents);assert.equal(kept.accountShadow.netCents,before.netCents);
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(JSON.parse(got.objects.get(got.result.original.name)),JSON.parse(got.objects.get(got.result.input.name)),{scopeHash:scopeSha,now:NOW});
  // One year's line missing or without prices: the mix is held as before, and nothing else changes.
  for(const edit of [r=>r.delete(url('EFA.NYSE','2023-01-01',D)),r=>{r.get(url('EIMI.LSE','2025-01-01',D)).lines[1].values=[10000,10000,10000];}]){
    const lost=await run(withYears(edit)),a=JSON.parse(lost.objects.get(lost.result.input.name)).classification.assetAllocation;
    assert.deepEqual([lost.result.status,lost.shadow.account],['CAPTURED','KEPT']);assert.notEqual(lost.shadow.rebalance,'KEPT');assert.equal(Object.hasOwn(a,'planRebalance'),false);assert.deepEqual(a.accountShadow,before);
  }
  // The builder refuses anchors that skip a year, stop short of the report year, start too late, or are not growth figures.
  const build=edit=>{const a=structuredClone(raw);edit(a.planAnchors,a);return ()=>createOfficialRatioSourceCore().build(a,{sourceSha256:'0'.repeat(64),sourceBytes:1});};
  assert.doesNotThrow(build(()=>{}));
  for(const edit of [p=>{p.dates.splice(2,1);p.parts.forEach(x=>x.ppm.splice(2,1));},p=>{p.dates.pop();p.parts.forEach(x=>x.ppm.pop());},p=>{p.dates.shift();p.parts.forEach(x=>x.ppm.shift());},p=>{p.parts[0].ppm[1]=0;},p=>{p.parts[1].code='SPY.NYSE';},
    p=>{p.through='2026-01-01';},p=>{p.parts.pop();},p=>{p.dates[0]='2021-01-02';},p=>{p.extra=1;},(p,a)=>{delete a.accountShadow;delete a.accountShadows;if(a.shadow)delete a.shadow.plan;}])assert.throws(build(edit));
});

// benchmark-library:v1 (2026-11-30, after a run that took five minutes for seven hundred windows). Synthetic figures only.
test('the repository\'s own benchmark library is whole: one figure per trading day, ending at par',()=>{
  const L=RATIO_BENCHMARK_LINES;assert.match(L.through,/^\d{4}-\d{2}-\d{2}$/);assert.deepEqual(Object.keys(L.lines),['SPY.NYSE',...RATIO_SHADOW_PLAN.map(p=>p[0])]);
  for(const days of Object.values(L.calendars)){assert.ok(days.length>1000);assert.equal(days.at(-1),L.through);assert.deepEqual(days,[...new Set(days)].sort());assert.equal(days.every(x=>/^\d{4}-\d{2}-\d{2}$/.test(x)),true);}
  for(const line of Object.values(L.lines)){const days=L.calendars[line.calendar];assert.equal(line.price.length,days.length);assert.equal(line.price.every(n=>Number.isSafeInteger(n)&&n>0&&n<1e9),true);assert.equal(line.price.at(-1),1000000);
    if(line.cash!==null){assert.equal(line.cash.length,days.length);assert.equal(line.cash.every(n=>Number.isSafeInteger(n)&&n>=0),true);assert.equal(line.cash.at(-1),0);assert.equal(line.cash.every((n,i)=>i===0||n<=line.cash[i-1]*1.2+1),true);}}
  // A report date before the library's last day never uses it.
  assert.ok(L.through>D);
});
test('days the library holds are answered from it, the provider is asked one window per benchmark for the stretch after, and further accounts cost nothing',async()=>{
  const {map,close,shift,url,answer,codes}=accountFixture(),E='2026-11-01',days=[];for(let x='2020-01-01';x<=E;x=shift(x,1))days.push(x);
  // A library in the provider's own terms: every calendar day a trading day, no dividends but one line's.
  const library=(edit=()=>{})=>{const L={through:E,calendars:{ALL:days},lines:Object.fromEntries(codes.map(code=>[code,{calendar:'ALL',price:days.map(x=>Math.round(close(code,E)/close(code,x)*1000000)),cash:null}]))};edit(L);return L;};
  const tails=r=>{for(const code of codes){r.set(url(code,shift(E,1),D),answer(code,shift(E,1),D));r.set(url(code,'2026-11-05',D),answer(code,'2026-11-05',D));r.set(url(code,'2026-11-03',D),answer(code,'2026-11-03',D));}};
  const whole=await run(map()),got=await run(map(tails),{benchmarkLines:library()});
  assert.deepEqual([got.result.status,got.result.code,got.shadow.account],['CAPTURED',null,'KEPT']);assert.ok(got.shadow.library>0);assert.equal(whole.shadow.library,0);
  // No window for any day the library holds; one per benchmark for the stretch after, and one more for the one flow day after it.
  const charts=got.calls.filter(c=>c.url.includes('performance_index_chart'));
  assert.equal(charts.some(c=>c.url.includes('start_date=2020-03-04')||c.url.includes('start_date=2026-10-')),false);
  assert.equal(charts.filter(c=>c.url.includes('start_date='+shift(E,1))).length,codes.length);assert.ok(got.result.requests<whole.result.requests);
  // The same amounts as reading every window, to within the rounding of the provider's index figures.
  const a=p=>JSON.parse(p.objects.get(p.result.input.name)).classification.assetAllocation.accountShadow,x=a(got),y=a(whole);
  assert.deepEqual([x.account,x.netCents,x.valueCents],[y.account,y.netCents,y.valueCents]);assert.ok(Math.abs(x.shadowCents-y.shadowCents)<=Math.abs(y.shadowCents)*0.0005+2);
  // Every 1 January is in the library too, so the planned mix is rebalanced yearly without a single window for it.
  assert.equal(got.shadow.rebalance,'KEPT');
  {const plan=RATIO_SHADOW_PLAN.map(p=>p[0]),w=RATIO_SHADOW_PLAN.map(p=>p[1]/10000),years=['2021','2022','2023','2024','2025','2026'].map(n=>n+'-01-01'),grow=(from,to)=>plan.reduce((n,code,i)=>n+w[i]*close(code,to)/close(code,from),0);
    const worth=day=>{if(day===D)return 1;const stops=[shift(day,-1),...years.filter(n=>n>day).map(n=>shift(n,-1)),D];let g=1;for(let i=1;i<stops.length;i++)g*=grow(stops[i-1],stops[i]);return g;};
    const flows=JSON.parse(got.objects.get(got.result.original.name)).allocation.accountShadow.flows,expected=flows.reduce((n,f)=>n+f.cents*worth(f.date),0);assert.ok(Math.abs(x.planCents-expected)<=Math.abs(expected)*0.002+2);}
  // Dividends received before the library's last day are added as cash, not grown.
  {const paid=await run(map(tails),{benchmarkLines:library(L=>{L.lines['SPY.NYSE'].cash=days.map((_,i)=>i===days.length-1?0:50000);})}),raw=JSON.parse(paid.objects.get(paid.result.original.name)).allocation.accountShadow,base=JSON.parse(got.objects.get(got.result.original.name)).allocation.accountShadow;
    const old=f=>f.findIndex(g=>g.from==='2020-03-04');assert.equal(raw.lines[0].growth[old(raw.lines[0].growth)].ppm,base.lines[0].growth[old(base.lines[0].growth)].ppm+50000);
    assert.deepEqual(raw.lines[1],base.lines[1]);}
  // The further accounts' days are all in the library: both are read, and it costs not one request more.
  {const tradesOf=(r,name)=>r.get(`${API}/api/v3/portfolios/${accounts.find(a=>a.name===name).id}/trades.json?consolidated=false&end_date=${D}`).trades;
    const add=(list,rows)=>{for(const [day,kind,value]of rows)list.push({id:600000+list.length+Math.abs(value),holding_id:1,transaction_date:day,description_code:kind,state:'confirmed',value});};
    const old=Array.from({length:60},(_,i)=>[shift('2021-01-01',i*30),'BUY',10+i]);
    const more=await run(map(r=>{tails(r);add(tradesOf(r,'ANTARCTICA'),old);add(tradesOf(r,'UBS'),[['2024-03-05','BUY',70],['2025-07-01','SELL',-30]]);}),{benchmarkLines:library()});
    assert.deepEqual([more.shadow.account,more.shadow.accountMore],['KEPT',2]);assert.equal(more.result.requests,got.result.requests);
    const p=JSON.parse(more.objects.get(more.result.input.name)).classification.assetAllocation;assert.deepEqual(p.accountShadows.map(k=>k.account),['ANTARCTICA','UBS']);assert.deepEqual(p.accountShadow,x);
    const u=p.accountShadows[1],expected=7000*close('SPY.NYSE',D)/close('SPY.NYSE','2024-03-04')-3000*close('SPY.NYSE',D)/close('SPY.NYSE','2025-06-30');assert.ok(Math.abs(u.shadowCents-expected)<=Math.abs(expected)*0.0005+2);}
  // The stretch after the library cannot be read: the readings that need it are dropped, and the capture itself stands.
  {const lost=await run(map(r=>{tails(r);r.delete(url('QQQ.NASDAQ',shift(E,1),D));}),{benchmarkLines:library()});assert.deepEqual([lost.result.status,lost.result.code],['CAPTURED',null]);assert.notEqual(lost.shadow.account,'KEPT');}
  // A library that is not whole is not used at all: every window is asked as before.
  for(const edit of [L=>{L.lines['EFA.NYSE'].price.pop();},L=>{L.through='2026-12-01';},L=>{L.calendars.ALL=L.calendars.ALL.slice(0,-1);},L=>{delete L.lines['EIMI.LSE'];}]){
    const plain=await run(map(tails),{benchmarkLines:library(edit)});assert.equal(plain.shadow.account,'KEPT');assert.equal(plain.shadow.library,0);assert.equal(plain.result.requests,whole.result.requests);
    assert.deepEqual(a(plain),y);}
});

// risk-monthly:v1 (owner request 2026-11-30). Synthetic figures only.
test('monthly measures: an account worth exactly what the benchmark would be worth measures the same as the benchmark',async()=>{
  const {map,close,shift,url,answer,codes,ib}=accountFixture(),E='2026-11-01',days=[];for(let x='2020-01-01';x<=E;x=shift(x,1))days.push(x);
  const library={through:E,calendars:{ALL:days},lines:Object.fromEntries(codes.map(code=>[code,{calendar:'ALL',price:days.map(x=>Math.round(close(code,E)/close(code,x)*1000000)),cash:null}]))};
  const tails=r=>{for(const code of codes)for(const from of [shift(E,1),'2026-11-05','2026-11-03'])r.set(url(code,from,D),answer(code,from,D));};
  // Without the month-end reports the measures are simply absent; without the library they are not attempted.
  const bare=await run(map(tails),{benchmarkLines:library}),flows=JSON.parse(bare.objects.get(bare.result.original.name)).allocation.accountShadow.flows;
  assert.equal(bare.shadow.account,'KEPT');assert.notEqual(bare.shadow.risk,'KEPT');assert.notEqual(bare.shadow.risk,null);assert.equal(Object.hasOwn(JSON.parse(bare.objects.get(bare.result.input.name)).classification.assetAllocation,'risk'),false);
  assert.equal((await run(map())).shadow.risk,null);
  const months=[];for(let y=2020,m=3;;m===12?(m=1,y++):m++){const end=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);if(end>=D)break;months.push(end);}
  assert.equal(months.length,80);assert.deepEqual([months[0],months.at(-1)],['2020-03-31','2026-10-31']);
  const monthUrl=end=>route('asset',end,false).replace('&end_date='+D+'&','&end_date='+end+'&');
  // The account's holdings at each month end: exactly the benchmark's amount for the same flows.
  const worth=(end,code='SPY.NYSE')=>flows.filter(x=>x.date<=end).reduce((n,x)=>n+x.cents*close(code,end)/close(code,shift(x.date,-1)),0);
  const withMonths=(more=()=>{})=>map((r,b)=>{tails(r);for(const end of months){const rep=structuredClone(b.report);let first=true;for(const h of rep.holdings)if(String(h.portfolio.id)===String(ib.id)){h.value=first?Math.round(worth(end))/100:0;first=false;}r.set(monthUrl(end),{report:rep});}more(r);});
  const got=await run(withMonths(),{benchmarkLines:library});
  assert.deepEqual([got.result.status,got.result.code,got.shadow.account,got.shadow.risk],['CAPTURED',null,'KEPT','KEPT']);
  // One report per month end and nothing else: the benchmark's side comes from the library.
  // (The first run spent one batch on reports that were not there; and rewriting the last month end's report here drops this
  // fixture's own month-end reading, which is the same request, and with it that reading's four further reports.)
  assert.equal(got.result.requests-bare.result.requests,months.length-RATIO_RISK_BUDGET.parallel-4);
  const raw=JSON.parse(got.objects.get(got.result.original.name)).allocation.riskMonthly,risk=JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation.risk;
  assert.deepEqual([raw.through,raw.months,raw.accounts.map(a=>a.account),raw.growth.map(g=>g.code)],[D,months,['IB-HK'],codes]);assert.equal(raw.accounts[0].cents.length,80);
  assert.deepEqual([risk.from,risk.to,risk.months,risk.riskFreeBp,risk.scopes.map(s=>[s.name,s.months])],['2020-03-31','2026-10-31',80,400,[['IB-HK',80]]]);
  const [actual,bench,plan]=risk.scopes[0].rows;for(const row of [actual,bench,plan])assert.deepEqual(Object.keys(row),['volBp','sharpeCenti','drawdownBp','worstBp','autoCenti','quarterSharpeCenti','returnBp']);assert.ok(Math.abs(actual.returnBp-bench.returnBp)<=3&&bench.returnBp>1000&&bench.returnBp<2000);
  // risk-quarterly:v1 — eighty months give twenty-six quarters; an account that is the benchmark has the benchmark's figures here too.
  assert.ok(Math.abs(actual.autoCenti-bench.autoCenti)<=3);assert.ok(Math.abs(actual.quarterSharpeCenti-bench.quarterSharpeCenti)<=Math.abs(bench.quarterSharpeCenti)*0.05+5);assert.ok(Math.abs(bench.autoCenti)<=100);
  assert.ok(Math.abs(actual.volBp-bench.volBp)<=2);assert.ok(Math.abs(actual.drawdownBp-bench.drawdownBp)<=2);assert.ok(Math.abs(actual.worstBp-bench.worstBp)<=2);assert.ok(Math.abs(actual.sharpeCenti-bench.sharpeCenti)<=Math.abs(bench.sharpeCenti)*0.05+5);
  // A steadily rising line never falls from a high, and the mix, whose parts grow at other rates, measures differently.
  assert.equal(bench.drawdownBp,0);assert.ok(bench.worstBp>0);assert.ok(bench.volBp>0);assert.notDeepEqual(plan,bench);
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(JSON.parse(got.objects.get(got.result.original.name)),JSON.parse(got.objects.get(got.result.input.name)),{scopeHash:scopeSha,now:NOW});
  // A fall in one month shows as a drawdown and a worst month for the account alone.
  {const dip=await run(withMonths(r=>{const rep=r.get(monthUrl('2023-06-30')).report,h=rep.holdings.find(x=>String(x.portfolio.id)===String(ib.id));h.value=Math.round(h.value*80)/100;}),{benchmarkLines:library}),rows=JSON.parse(dip.objects.get(dip.result.input.name)).classification.assetAllocation.risk.scopes[0].rows;
    assert.ok(rows[0].drawdownBp>=1900&&rows[0].drawdownBp<=2100);assert.ok(rows[0].worstBp<=-1900);assert.deepEqual(rows[1],bench);assert.deepEqual(rows[2],plan);assert.ok(rows[0].volBp>actual.volBp);assert.ok(rows[0].sharpeCenti<actual.sharpeCenti);}
  // A further account is measured from its own first month, and the sum of the accounts is a scope of its own.
  {const ubs=accounts.find(x=>x.name==='UBS'),U=[['2024-03-05',7000],['2025-07-01',-3000]],worthU=end=>U.filter(x=>x[0]<=end).reduce((n,x)=>n+x[1]*close('SPY.NYSE',end)/close('SPY.NYSE',shift(x[0],-1)),0);
    const both=await run(withMonths(r=>{const list=r.get(`${API}/api/v3/portfolios/${ubs.id}/trades.json?consolidated=false&end_date=${D}`).trades;for(const [day,cents]of U)list.push({id:500000+list.length,holding_id:1,transaction_date:day,description_code:cents>0?'BUY':'SELL',state:'confirmed',value:cents/100});
      for(const end of months){const rep=r.get(monthUrl(end)).report,like=rep.holdings.find(h=>String(h.portfolio.id)===String(ib.id));rep.holdings.push({...like,id:990000,portfolio:{id:ubs.id,consolidated:false,name:'UBS'},value:Math.round(worthU(end))/100});}}),{benchmarkLines:library});
    const k=JSON.parse(both.objects.get(both.result.input.name)).classification.assetAllocation.risk;
    assert.deepEqual([both.shadow.accountMore,both.shadow.accountSkip,both.shadow.risk],[1,'FLOWS','KEPT']);assert.deepEqual(k.scopes.map(s=>[s.name,s.months]),[['IB-HK',80],['UBS',32],['合计',80]]);
    assert.deepEqual(k.scopes[0].rows,risk.scopes[0].rows);const [ua,ub]=k.scopes[1].rows;assert.ok(Math.abs(ua.volBp-ub.volBp)<=2);assert.equal(ub.drawdownBp,0);assert.ok(Math.abs(ua.worstBp-ub.worstBp)<=2);
    const [ta,tb]=k.scopes[2].rows;assert.ok(Math.abs(ta.volBp-tb.volBp)<=2);assert.ok(Math.abs(ta.worstBp-tb.worstBp)<=2);}
  // risk-tail:v1 — a library that stops before the last month end no longer drops the measures: that one month end is
  // asked as a window of its own, one request per benchmark, and the figures are the same ones.
  {const E2='2026-10-25',days2=days.filter(x=>x<=E2),library2={through:E2,calendars:{ALL:days2},lines:Object.fromEntries(codes.map(code=>[code,{calendar:'ALL',price:days2.map(x=>Math.round(close(code,E2)/close(code,x)*1000000)),cash:null}]))};
    const late=r=>{for(const code of codes)for(const from of [shift(E2,1),'2026-11-01'])r.set(url(code,from,D),answer(code,from,D));};
    const short=await run(withMonths(late),{benchmarkLines:library2}),k=JSON.parse(short.objects.get(short.result.input.name)).classification.assetAllocation.risk;
    assert.deepEqual([short.result.status,short.shadow.account,short.shadow.risk],['CAPTURED','KEPT','KEPT']);
    assert.equal(short.result.requests-got.result.requests,codes.length);
    assert.deepEqual([k.from,k.to,k.months],[risk.from,risk.to,risk.months]);
    for(const i of [0,1,2])for(const key of ['volBp','drawdownBp','worstBp'])assert.ok(Math.abs(k.scopes[0].rows[i][key]-risk.scopes[0].rows[i][key])<=3);
    // Without an answer for that window the measures are absent, as before, and nothing else is lost.
    const none=await run(withMonths(r=>{for(const code of codes)r.set(url(code,shift(E2,1),D),answer(code,shift(E2,1),D));}),{benchmarkLines:library2});
    assert.deepEqual([none.result.status,none.shadow.account],['CAPTURED','KEPT']);assert.notEqual(none.shadow.risk,'KEPT');}
  // One month's report missing or not a report: the measures are absent and nothing else changes.
  for(const edit of [r=>r.delete(monthUrl('2024-02-29')),r=>{r.get(monthUrl('2025-01-31')).report.holdings='x';},r=>{r.get(monthUrl('2021-05-31')).report.holdings.find(x=>String(x.portfolio.id)===String(ib.id)).value='1';}]){
    const lost=await run(withMonths(edit),{benchmarkLines:library}),a=JSON.parse(lost.objects.get(lost.result.input.name)).classification.assetAllocation;
    assert.deepEqual([lost.result.status,lost.shadow.account],['CAPTURED','KEPT']);assert.notEqual(lost.shadow.risk,'KEPT');assert.equal(Object.hasOwn(a,'risk'),false);
    assert.deepEqual(a.accountShadow,JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation.accountShadow);
  }
  // The builder refuses months that skip, stop at or after the report date, start in another month than the first flow, or figures out of shape.
  const whole=JSON.parse(got.objects.get(got.result.original.name)).allocation,build=edit=>{const a=structuredClone(whole);edit(a.riskMonthly,a);return ()=>createOfficialRatioSourceCore().build(a,{sourceSha256:'0'.repeat(64),sourceBytes:1});};
  assert.doesNotThrow(build(()=>{}));
  for(const edit of [R=>{R.months.splice(5,1);R.accounts[0].cents.splice(5,1);R.growth.forEach(g=>g.ppm.splice(5,1));},R=>{R.months.shift();R.accounts[0].cents.shift();R.growth.forEach(g=>g.ppm.shift());},R=>{R.months[79]='2026-10-30';},R=>{R.accounts[0].cents[3]=1.5;},R=>{R.growth[2].ppm[7]=0;},
    R=>{R.growth.pop();},R=>{R.accounts[0].account='UBS';},R=>{R.through='2026-11-09';},R=>{R.extra=1;},(R,a)=>{delete a.accountShadow;}])assert.throws(build(edit));
});

// fund-compare:v1 (owner request 2026-12-01). Synthetic figures only.
test('every hedge and evergreen fund, sold ones included, is set beside the same money in the benchmark over the same days',async()=>{
  const {map,close,shift,url,answer,codes}=accountFixture(),E='2026-11-01',P='2026-09-30',days=[];for(let x='2020-01-01';x<=E;x=shift(x,1))days.push(x);
  const library={through:E,calendars:{ALL:days},lines:Object.fromEntries(codes.map(code=>[code,{calendar:'ALL',price:days.map(x=>Math.round(close(code,E)/close(code,x)*1000000)),cash:null}]))};
  const tails=r=>{for(const code of codes)for(const from of [shift(E,1),'2026-11-05','2026-11-03'])r.set(url(code,from,D),answer(code,from,D));};
  const price=iid=>`${API}/api/v3/custom_investment/${iid}/prices?end_date=${D}&per_page=100`,funds=b=>b.report.holdings.filter(h=>['对冲基金','常青基金'].includes(h.group_name));
  const ends=[];for(let y=2020,m=3;;m===12?(m=1,y++):m++){const end=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);if(end>P)break;ends.push(end);}
  // A fund that is the benchmark: its values are the benchmark's closes, and it was bought for what it is now worth, carried back.
  const series=(n=1)=>[...ends].reverse().map((on,i)=>({id:i+1,last_traded_price:close('SPY.NYSE',on)**n,last_traded_on:on})),back=close('SPY.NYSE',P)/close('SPY.NYSE','2020-03-03');
  const all=r=>r.get(route('asset','2019-05-06',true)).report.holdings;
  const build=(more=()=>{})=>map((r,b)=>{tails(r);
    funds(b).forEach((h,i)=>{h.instrument.id=880000+i;r.set(price(880000+i),{id:880000+i,prices:series()});});
    for(const h of all(r)){h.payout_gain=0;const own=b.report.holdings.find(x=>x.id===h.id);if(own)h.instrument={...own.instrument};}
    for(const a of accounts)for(const t of r.get(`${API}/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${D}`).trades){const h=funds(b).find(x=>x.id===t.holding_id);if(h)t.value=Math.round(h.value/back*100)/100;}
    more(r,b);});
  const got=await run(build(),{benchmarkLines:library});
  assert.deepEqual([got.result.status,got.result.code,got.shadow.compare],['CAPTURED',null,'KEPT']);
  const raw=JSON.parse(got.objects.get(got.result.original.name)),prepared=JSON.parse(got.objects.get(got.result.input.name)),F=prepared.classification.assetAllocation.fundCompare;
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw,prepared,{scopeHash:scopeSha,now:NOW});
  const items=F.classes.flatMap(k=>k.items),year=Math.round((Math.exp(0.0004*365)-1)*10000);assert.ok(items.length>1);
  // The same yearly rate as the benchmark, and a monthly movement that is the benchmark's own.
  for(const x of items){assert.equal(x.held,true);assert.deepEqual([x.from,x.to],['2020-03-04',P]);assert.ok(Math.abs(x.rateBp[0]-x.rateBp[1])<=2&&Math.abs(x.rateBp[1]-year)<=4);assert.ok(x.rateBp[2]<x.rateBp[1]);assert.ok(Math.abs(x.betaCenti-100)<=3);assert.equal(x.betaMonths,ends.length-1);
    // price-risk:v1 — a value that only rises has no fall and no falling month, counted from the month of the first purchase.
    assert.deepEqual([x.drawBp,x.downMonths],[0,0]);assert.ok(Object.is(x.drawBp,0)&&x.priceMonths>=3&&x.priceMonths<=x.betaMonths);}
  // fund-swing:v1 (owner request 2026-12-09) — a fund that is the benchmark falls, swings and has its worst month as the
  // benchmark does over the same months; the benchmark never falls here, so there is no share of its falls.
  for(const x of items){assert.ok(Object.is(x.spyDrawBp,0));assert.equal(x.stepMonths,x.priceMonths);assert.ok(Math.abs(x.volBp-x.spyVolBp)<=2&&Math.abs(x.worstBp-x.spyWorstBp)<=2&&x.worstBp>0,'swing '+[x.volBp,x.spyVolBp,x.worstBp,x.spyWorstBp]);assert.equal(Object.hasOwn(x,'downCapturePct')||Object.hasOwn(x,'spyDownMonths'),false);}
  // A benchmark that falls every other month: a fund that is it takes all of each fall, one that moves by the square root of
  // it about half, and one that only rises takes none (a share below nought). The same months, the same benchmark.
  {const wig=x=>Number(x.slice(5,7))%2?1:0.95,lib={...library,lines:{...library.lines,'SPY.NYSE':{...library.lines['SPY.NYSE'],price:days.map(x=>Math.round(close('SPY.NYSE',E)*wig(E)/(close('SPY.NYSE',x)*wig(x))*1000000))}}};
    const level=on=>close('SPY.NYSE',on)*wig(on);
    const s=await run(build((r,b)=>{for(const p of r.get(price(880000)).prices)p.last_traded_price=level(p.last_traded_on);for(const p of r.get(price(880001)).prices)p.last_traded_price=Math.sqrt(level(p.last_traded_on));}),{benchmarkLines:lib});
    const list=JSON.parse(s.objects.get(s.result.input.name)).classification.assetAllocation.fundCompare.classes.flatMap(k=>k.items);
    const same=list.filter(x=>Math.abs(x.downCapturePct-100)<=2),half=list.filter(x=>x.downCapturePct>=47&&x.downCapturePct<=54),rest=list.filter(x=>x.downCapturePct<0);
    assert.deepEqual([same.length,half.length,rest.length],[1,1,list.length-2],'shares '+list.map(x=>x.downCapturePct));
    for(const x of list){assert.ok(x.spyDownMonths>=Math.floor(x.stepMonths/2)-1&&x.spyDownMonths<=Math.ceil(x.stepMonths/2)+1,'falling months '+x.spyDownMonths);assert.ok(x.spyDrawBp<-300&&x.spyWorstBp<-300&&x.spyVolBp>1500,'benchmark '+[x.spyDrawBp,x.spyWorstBp,x.spyVolBp]);}
    assert.ok(Math.abs(same[0].volBp-same[0].spyVolBp)<=5&&Math.abs(same[0].worstBp-same[0].spyWorstBp)<=2&&Math.abs(same[0].drawBp-same[0].spyDrawBp)<=2);
    assert.ok(Math.abs(half[0].volBp/half[0].spyVolBp-0.5)<0.03&&half[0].worstBp>half[0].spyWorstBp&&half[0].drawBp>half[0].spyDrawBp);}
  for(const k of F.classes){assert.equal(k.all.count,k.items.length);assert.deepEqual(k.all,k.held);assert.equal(Object.hasOwn(k,'sold'),false);}
  // capital-moves:v1 (owner request 2027-01-01) — capital a fund calls and capital it hands back are that day's money in and out. One such
  // record used to take the whole fund out of both comparisons; it now stays in both, with the money counted on each side.
  {const moved=[['2023-04-12','CAPITAL_CALL',20],['2024-05-10','CAPITAL_RETURN',-12.5]],s=await run(build((r,b)=>{const h=funds(b)[0],list=r.get(`${API}/api/v3/portfolios/${h.portfolio.id}/trades.json?consolidated=false&end_date=${D}`).trades;
      for(const [day,kind,value]of moved)list.push({id:910000+list.length,holding_id:h.id,transaction_date:day,description_code:kind,state:'confirmed',value});}),{benchmarkLines:library});
    const A=JSON.parse(s.objects.get(s.result.original.name)).allocation,p=JSON.parse(s.objects.get(s.result.input.name)),code=funds(base())[0].instrument.code,item=A.fundCompare.items.find(i=>i.securityCode===code),want=[['2023-04-12',2000],['2024-05-10',-1250]];
    assert.deepEqual([s.shadow.status,s.shadow.compare,A.fundCompare.items.length],['KEPT','KEPT',raw.allocation.fundCompare.items.length]);
    assert.deepEqual(item.flows.slice(1).map(x=>[x.date,x.cents]),want);assert.deepEqual(A.shadow.flows.filter(x=>x.sourceRow===item.sourceRow).slice(1).map(x=>[x.date,x.cents]),want);
    const carried=q=>q.classification.fundDistributions.flatMap(x=>x.groups.flatMap(g=>g.holdings)).find(h=>h.securityCode===code).shadowCents,more=want.reduce((n,[day,cents])=>n+cents*close('SPY.NYSE',D)/close('SPY.NYSE',shift(day,-1)),0);
    assert.ok(Math.abs(carried(p)-carried(prepared)-more)<=3,'carried '+(carried(p)-carried(prepared))+' '+more);}
  // Units moved out to another account are money out for an account but not for a fund: that fund is left out of both, and it alone.
  {const s=await run(build((r,b)=>{const h=funds(b)[0];r.get(`${API}/api/v3/portfolios/${h.portfolio.id}/trades.json?consolidated=false&end_date=${D}`).trades.push({id:920001,holding_id:h.id,transaction_date:'2024-05-10',description_code:'TRANSFER_OUT',state:'confirmed',value:-12.5});}),{benchmarkLines:library});
    const A=JSON.parse(s.objects.get(s.result.original.name)).allocation,was=raw.allocation,code=funds(base())[0].instrument.code,row=was.fundCompare.items.find(i=>i.securityCode===code).sourceRow;
    assert.deepEqual(A.fundCompare.items.map(i=>i.securityCode),was.fundCompare.items.map(i=>i.securityCode).filter(x=>x!==code));assert.deepEqual(A.shadow.flows,was.shadow.flows.filter(x=>x.sourceRow!==row));}
  // now-estimate:v1 (owner question 2026-12-02) - each held fund is carried from its last priced day to the report date the way
  // its twin moved. These funds move one for one with the benchmark, so the estimate is the benchmark's own growth over those days.
  {const lag=Math.round((Date.parse(D+'T00:00:00Z')-Date.parse(P+'T00:00:00Z'))/86400000),grown=Math.exp(0.0004*lag);assert.ok(lag>0);for(const x of items){assert.ok(Number.isSafeInteger(x.valueCents)&&x.valueCents>0&&Number.isSafeInteger(x.estCents));assert.ok(Math.abs(x.estCents/x.valueCents-grown)<=0.002,'estimate '+x.estCents/x.valueCents+' '+grown);}}
  // The values were already being read, one request per fund; nothing more is asked while none has been sold.
  assert.equal(got.calls.filter(c=>c.url.includes('/custom_investment/')).length,items.length);
  // A sold fund comes from the all-time report: it ends on the day it was sold, counts in the whole, and costs one request.
  const sold=(edit=()=>{})=>build((r,b)=>{const like=funds(b)[0],row={...like,id:990001,value:0,quantity:0,payout_gain:5,instrument:{...like.instrument,id:890001,code:'多策略-2022-01-Sold',name:'Synthetic Sold'},group_name:like.group_name};
    all(r).push(row);
    // A sold fund is in every report of the same window, in that report's own grouping.
    for(const g of ['income','top','stock'])r.get(route(g,'2019-05-06',true)).report.holdings.push({...row,group_name:GROUPING[g](like.group_name)});
    r.get(combinedRoute('2019-05-06')).report.holdings.push({...row,group_name:GROUPING.top(like.group_name)});
    r.get(`${API}/api/v3/portfolios/${like.portfolio.id}/holdings?consolidated=false`).holdings.push({id:990001,inception_date:'2022-01-03'});r.get(`${API}/api/v3/portfolios/${like.portfolio.id}/trades.json?consolidated=false&end_date=${D}`).trades.push({id:77,holding_id:990001,transaction_date:'2022-01-03',description_code:'BUY',state:'confirmed',value:100},{id:78,holding_id:990001,transaction_date:'2023-06-30',description_code:'SELL',state:'confirmed',value:-101},{id:79,holding_id:990001,transaction_date:'2022-06-30',description_code:'SELL',state:'confirmed',value:0});
    r.set(price(890001),{id:890001,prices:series(-1).filter(p=>p.last_traded_on>='2022-01-31'&&p.last_traded_on<='2023-06-30')});edit(r,b,row);});
  {const s=await run(sold(),{benchmarkLines:library});
    assert.deepEqual([s.result.code,s.shadow.compare],[null,'KEPT']);assert.equal(s.calls.filter(c=>c.url.includes('/custom_investment/')).length,items.length+1);
    const k=JSON.parse(s.objects.get(s.result.input.name)).classification.assetAllocation.fundCompare.classes.find(x=>Object.hasOwn(x,'sold')),x=k.items.find(i=>!i.held);
    assert.deepEqual([k.sold.count,k.all.count,k.held.count,x.name,x.securityCode,x.from,x.to],[1,k.held.count+1,k.items.length-1,'Synthetic Sold','多策略-2022-01-Sold','2022-01-03','2023-06-30']);
    // In 100, out 101 and 5 paid: 6 gained over 543 days, carried forward at one daily rate. It moves against the benchmark.
    assert.ok(Math.abs(x.rateBp[0]-Math.round((1.06**(365/543)-1)*10000))<=1);assert.ok(Math.abs(x.rateBp[1]-year)<=4);assert.ok(Math.abs(x.betaCenti+100)<=4);assert.equal(x.betaMonths,17);
    // It only fell: every counted month is a falling one, and the deepest fall is the whole way down from the first value.
    assert.deepEqual([x.downMonths,x.priceMonths],[17,17]);assert.ok(Math.abs(x.drawBp-Math.round((Math.exp(-0.0004*515)-1)*10000))<=30,'fall '+x.drawBp);
    assert.ok(k.all.rateBp[0]<k.held.rateBp[0]);assert.ok(Math.abs(k.sold.betaCenti+100)<=4);
    // A fund no longer held has no value to carry forward.
    assert.equal(Object.hasOwn(x,'estCents')||Object.hasOwn(x,'valueCents'),false);assert.ok(k.items.filter(i=>i.held).every(i=>Object.hasOwn(i,'estCents')));
    // sold-gap:v1 — what went in, what came back with the payout, and the difference from the benchmark's side on the day it was sold; held funds carry none.
    assert.deepEqual([x.inCents,x.outCents],[10000,10600]);assert.ok(Number.isSafeInteger(x.gapCents)&&Math.abs(x.gapCents)<5000);assert.ok(k.items.filter(i=>i.held).every(i=>!Object.hasOwn(i,'gapCents')));
    // gap-trend:v1 — one point a month up to the report date; the sold fund's difference stays in every month after it left.
    const t=k.trend,held=k.items.filter(i=>i.held);assert.ok(t.days.length>=12);assert.equal(t.days.at(-1),D);assert.deepEqual([t.gapCents.length,t.netCents.length],[t.days.length,t.days.length]);
    // whole-months:v1 — the months before the report's stand on their calendar ends, one point a month.
    assert.ok(t.days.slice(0,-1).filter(x=>new Date(Date.parse(x+'T00:00:00Z')+86400000).toISOString().slice(8,10)==='01').length>=10);assert.equal(new Set(t.days.map(x=>x.slice(0,7))).size,t.days.length);
    assert.ok(t.days.every((d,i)=>i===0||d>t.days[i-1]));assert.ok(t.netCents.at(-1)>0&&t.netCents.every(Number.isSafeInteger)&&t.gapCents.every(Number.isSafeInteger));}
  // month-ends-past-library:v1 — a library that stops before the month's first day: that day is asked as a window of its
  // own (or read from closes already held), at most one a benchmark, so the month before still stands on its calendar end.
  {const E2='2026-10-15',days2=days.filter(x=>x<=E2),lib={through:E2,calendars:{ALL:days2},lines:Object.fromEntries(codes.map(code=>[code,{calendar:'ALL',price:days2.map(x=>Math.round(close(code,E2)/close(code,x)*1000000)),cash:null}]))};
    const s=await run(build(r=>{for(const code of codes)for(const from of [shift(E2,1),'2026-11-01'])r.set(url(code,from,D),answer(code,from,D));}),{benchmarkLines:lib});
    assert.deepEqual([s.result.code,s.shadow.compare],[null,'KEPT']);
    const F2=JSON.parse(s.objects.get(s.result.input.name)).classification.assetAllocation.fundCompare,asked=s.calls.filter(c=>c.url.includes('start_date=2026-11-01'));
    assert.ok(asked.length<=codes.length);for(const k of F2.classes)assert.ok(k.trend.days.includes('2026-10-31'),'month end '+k.trend.days.slice(-3));
    for(const k of F.classes)assert.ok(k.trend.days.includes('2026-10-31'));}
  // Without the sold fund's values it is still compared, only without the movement; a record out of shape leaves that one fund out.
  {const s=await run(sold(r=>r.delete(price(890001))),{benchmarkLines:library}),x=JSON.parse(s.objects.get(s.result.input.name)).classification.assetAllocation.fundCompare.classes.flatMap(k=>k.items).find(i=>!i.held);assert.equal(s.shadow.compare,'KEPT');assert.equal(Object.hasOwn(x,'betaCenti'),false);assert.equal(Object.hasOwn(x,'drawBp')||Object.hasOwn(x,'priceMonths'),false);}
  for(const edit of [(r,b)=>{r.get(`${API}/api/v3/portfolios/${funds(b)[0].portfolio.id}/trades.json?consolidated=false&end_date=${D}`).trades.at(-2).state='unconfirmed';},(r,b,row)=>{row.instrument.name='Synthetic - 申购预付款';},(r,b,row)=>{row.value=1;},(r,b,row)=>{delete row.payout_gain;}]){
    const s=await run(sold(edit),{benchmarkLines:library});assert.deepEqual([s.result.code,s.shadow.compare],[null,'KEPT']);assert.equal(JSON.parse(s.objects.get(s.result.input.name)).classification.assetAllocation.fundCompare.classes.some(k=>k.items.some(i=>!i.held)),false);}
  // A first value far from the rest is a placeholder and not a month's movement; fewer than twelve months give no figure.
  {const s=await run(build((r,b)=>{r.get(price(880000)).prices.at(-1).last_traded_price=0.01;r.get(price(880001)).prices.splice(12);}),{benchmarkLines:library}),list=JSON.parse(s.objects.get(s.result.input.name)).classification.assetAllocation.fundCompare.classes.flatMap(k=>k.items);
    assert.deepEqual(list.map(x=>x.betaMonths??0).sort((a,b)=>a-b).slice(0,2),[0,ends.length-2]);assert.ok(list.every(x=>!Object.hasOwn(x,'betaCenti')||Math.abs(x.betaCenti-100)<=3));}
  // It only ever adds: without dates of value there is nothing to compare up to, and the rest of the capture is what it was.
  {const s=await run(build((r,b)=>r.delete(price(funds(b)[0].instrument.id))),{benchmarkLines:library}),p=JSON.parse(s.objects.get(s.result.input.name)).classification.assetAllocation;assert.deepEqual([s.result.code,s.shadow.status],[null,'KEPT']);assert.equal(Object.hasOwn(p,'fundCompare'),false);const {fundCompare:_,...rest}=prepared.classification.assetAllocation;assert.deepEqual(p,rest);}
  // The builder refuses a comparison that is not its own report's.
  const build2=edit=>{const a=structuredClone(raw.allocation);edit(a.fundCompare,a);return ()=>createOfficialRatioSourceCore().build(a,{sourceSha256:'0'.repeat(64),sourceBytes:1});};
  assert.doesNotThrow(build2(()=>{}));
  for(const edit of [f=>{f.through='2026-11-09';},f=>{f.extra=1;},f=>{f.days.reverse();},f=>{f.growth.pop();},f=>{f.growth[0].ppm.pop();},f=>{f.growth[1].ppm[0]=0;},f=>{f.items=[];},f=>{f.items.push(structuredClone(f.items[0]));},f=>{f.items[0].account='Another';},
    f=>{f.items[0].category='PE/VC';},f=>{f.items[0].sourceRow=99999;},f=>{f.items[0].to='2026-11-11';},f=>{f.items[0].to='2020-01-01';},f=>{f.items[0].flows[0].cents=0;},f=>{f.items[0].flows[0].cents=-100;},f=>{f.items[0].flows[0].date='2020-03-05';},f=>{f.items[0].prices[0][1]=0;},f=>{f.items[0].prices.reverse();},f=>{f.items[0].payoutCents=1.5;},f=>{f.items[0].name='';}])assert.throws(build2(edit));
  // An earlier snapshot has no such comparison and is read as before.
  assert.doesNotThrow(build2((f,a)=>{delete a.fundCompare;}));
  // every-fund-counts:v1 (owner request 2026-12-29) — a fund valued five days after it was bought, a twentieth lower, has no yearly
  // rate within reach. The whole way from the reports it keeps its place: in the counts, in the money still invested, in the
  // difference, with the day of its value and its estimate. Only its rate is left out, and it stands after those that have one.
  const input=s=>JSON.parse(s.objects.get(s.result.input.name)).classification.assetAllocation.fundCompare,DAY='2026-11-05',grown=(from,to=D)=>close('SPY.NYSE',to)/close('SPY.NYSE',shift(from,-1));
  {let id,cost;const s=await run(build((r,b)=>{const h=funds(b)[0],t=r.get(`${API}/api/v3/portfolios/${h.portfolio.id}/trades.json?consolidated=false&end_date=${D}`).trades.find(x=>x.holding_id===h.id);id=h.instrument.code;cost=Math.round(h.value/0.95*100);
      t.transaction_date=DAY;t.value=cost/100;r.get(`${API}/api/v3/portfolios/${h.portfolio.id}/holdings?consolidated=false`).holdings.find(x=>x.id===h.id).inception_date=DAY;r.get(price(h.instrument.id)).prices=[{id:2,last_traded_price:95,last_traded_on:D},{id:1,last_traded_price:100,last_traded_on:DAY}];}),{benchmarkLines:library});
    assert.deepEqual([s.result.code,s.shadow.compare],[null,'KEPT']);const k=input(s).classes[0],was=F.classes[0],x=k.items.find(i=>i.securityCode===id),old=was.items.find(i=>i.securityCode===id);
    createRatioSourceCore(names=>sha(JSON.stringify(names.map(n=>n.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(JSON.parse(s.objects.get(s.result.original.name)),JSON.parse(s.objects.get(s.result.input.name)),{scopeHash:scopeSha,now:NOW});
    assert.deepEqual([k.items.length,k.all.count,k.held.count],[was.items.length,was.items.length,was.items.length]);assert.equal(k.items.at(-1),x);
    assert.deepEqual([x.from,x.to,x.held,Object.hasOwn(x,'rateBp'),x.valueCents,Number.isSafeInteger(x.estCents)],[DAY,D,true,false,old.valueCents,true]);assert.ok(k.items.slice(0,-1).every(i=>Object.hasOwn(i,'rateBp')));
    const put=c=>raw.allocation.fundCompare.items.find(i=>i.securityCode===c).flows[0].cents;assert.equal(k.trend.netCents.at(-1),was.trend.netCents.at(-1)-put(id)+cost);assert.equal(k.trend.netCents.at(-2),was.trend.netCents.at(-2)-put(id));
    assert.ok(Math.abs(k.trend.gapCents.at(-1)-was.trend.gapCents.at(-1)-(old.valueCents-cost*grown(DAY))+(old.valueCents-put(id)*grown('2020-03-04')))<=3,'the difference it adds');}
  // One that came to nothing is a loss of all that was put in, not a fund that never was; as many funds come out as went in.
  {const a=structuredClone(raw.allocation),lost={...structuredClone(a.fundCompare.items[1]),sourceRow:null,name:'Synthetic Lost',securityCode:'F19',payoutCents:0,flows:[{date:'2024-03-01',cents:70000}],to:'2025-06-30',prices:[]};a.fundCompare.items.push(lost);
    const k=createOfficialRatioSourceCore().build(a,{sourceSha256:'0'.repeat(64),sourceBytes:1}).input.classification.assetAllocation.fundCompare.classes,x=k[0].items.at(-1),side=70000*grown('2024-03-01','2025-06-30');
    assert.equal(k.flatMap(c=>c.items).length,a.fundCompare.items.length);assert.deepEqual([x.name,x.held,Object.hasOwn(x,'rateBp'),x.inCents,x.outCents,k[0].all.count,k[0].held.count],['Synthetic Lost',false,false,70000,0,6,5]);
    assert.ok(Math.abs(x.gapCents+side)<=2&&Math.abs(k[0].trend.gapCents.at(-1)-F.classes[0].trend.gapCents.at(-1)+side)<=2);assert.deepEqual(k[1],F.classes[1]);}
  // trend-lean:v1 (owner request 2026-12-25) — a fund bought with a 2% fee and nine tenths of it sold later, its price flat.
  // What is left is a tenth, so a fee put on the history as a whole would take a sixth off every month before the sale.
  {const a=structuredClone(raw.allocation),it=a.fundCompare.items[0],B=Math.round(Number(a.classification.positions.find(r=>r.sourceRow===it.sourceRow).valueUSD)*100),put=Math.round(10*B/0.98),grow=(from,to)=>close('SPY.NYSE',to)/close('SPY.NYSE',shift(from,-1));
    Object.assign(it,{payoutCents:0,flows:[{date:'2022-03-01',cents:put},{date:'2024-07-01',cents:-9*B}],prices:it.prices.map(p=>[p[0],100])});a.fundCompare.items=[it];
    const t=createOfficialRatioSourceCore().build(a,{sourceSha256:'0'.repeat(64),sourceBytes:1}).input.classification.assetAllocation.fundCompare.classes[0].trend,worth=t.days.map((d,i)=>(t.gapCents[i]+put*grow('2022-03-01',d)-(d>='2024-07-01'?9*B*grow('2024-07-01',d):0))/B);
    const before=worth.filter((_,i)=>t.days[i]<'2024-07-01'),after=worth.filter((_,i)=>t.days[i]>='2024-07-01');assert.ok(before.length>=25&&after.length>=25);
    assert.ok(before.every(v=>Math.abs(v-10)<0.12),'before the sale '+Math.min(...before));assert.ok(after.every(v=>Math.abs(v-1)<0.02),'after it '+Math.max(...after));}
});

// month-worth:v1 (owner request 2026-12-30). Synthetic figures only.
test('a fund kept in another currency stands at each past month end at what it was worth in dollars that day, and nothing more is asked for',async()=>{
  const {map,close,shift,url,answer,codes,ib}=accountFixture(),E='2026-11-01',days=[];for(let x='2020-01-01';x<=E;x=shift(x,1))days.push(x);
  const library={through:E,calendars:{ALL:days},lines:Object.fromEntries(codes.map(code=>[code,{calendar:'ALL',price:days.map(x=>Math.round(close(code,E)/close(code,x)*1000000)),cash:null}]))};
  const months=[];for(let y=2020,m=3;;m===12?(m=1,y++):m++){const end=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);if(end>=D)break;months.push(end);}
  const price=iid=>`${API}/api/v3/custom_investment/${iid}/prices?end_date=${D}&per_page=100`,monthUrl=end=>route('asset',end,false).replace('&end_date='+D+'&','&end_date='+end+'&'),funds=b=>b.report.holdings.filter(h=>['对冲基金','常青基金'].includes(h.group_name));
  // Every fund was bought for what it is worth now and its own value has never moved. One is kept in another currency, whose dollars have.
  const moved=end=>Number(end.slice(5,7))%2?1.1:0.9;let id;
  const build=(currency,more=()=>{})=>map((r,b)=>{
    for(const code of codes)for(const from of [shift(E,1),'2026-11-05','2026-11-03'])r.set(url(code,from,D),answer(code,from,D));
    funds(b).forEach((h,i)=>{h.instrument.id=880000+i;h.instrument.currency_code=i?'USD':currency;r.set(price(880000+i),{id:880000+i,prices:[...months].reverse().map((on,k)=>({id:k+1,last_traded_price:100,last_traded_on:on}))});});id=funds(b)[0].id;
    for(const h of r.get(route('asset','2019-05-06',true)).report.holdings){h.payout_gain=0;const own=b.report.holdings.find(x=>x.id===h.id);if(own)h.instrument={...own.instrument};}
    for(const a of accounts)for(const t of r.get(`${API}/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${D}`).trades){const h=funds(b).find(x=>x.id===t.holding_id);if(h)t.value=h.value;}
    for(const end of months){const rep=structuredClone(b.report);let first=true;for(const h of rep.holdings){if(String(h.portfolio.id)===String(ib.id)){h.value=first?100*close('SPY.NYSE',end):0;first=false;}else if(h.id===id)h.value=Math.round(h.value*100*moved(end))/100;}r.set(monthUrl(end),{report:rep});}
    more(r,b);});
  const home=await run(build('USD'),{benchmarkLines:library}),away=await run(build('EUR'),{benchmarkLines:library});
  const raw=s=>JSON.parse(s.objects.get(s.result.original.name)),input=s=>JSON.parse(s.objects.get(s.result.input.name)),items=s=>raw(s).allocation.fundCompare.items,classes=s=>input(s).classification.assetAllocation.fundCompare.classes;
  for(const s of [home,away])assert.deepEqual([s.result.status,s.result.code,s.shadow.compare],['CAPTURED',null,'KEPT']);
  // The reports were being read already, one a month end: the same requests either way.
  const asked=s=>s.calls.map(c=>c.url).filter(u=>u.startsWith(API)).sort();assert.deepEqual(asked(away),asked(home));assert.equal(away.result.requests,home.result.requests);assert.ok(months.every(end=>asked(away).includes(monthUrl(end))));
  // Kept for that one fund only: every month end since it was bought and before the report date, in whole cents.
  assert.equal(items(home).some(i=>Object.hasOwn(i,'monthEnds')),false);const own=items(away).filter(i=>Object.hasOwn(i,'monthEnds')),book=own[0].flows[0].cents;assert.equal(own.length,1);
  assert.deepEqual(own[0].monthEnds,months.map(end=>[end,Math.round(book*moved(end))]));
  // The class's line moves by exactly what the currency did, month by month; the latest point, the money put in, every other
  // figure of the class and the other class are what they were.
  const k=classes(away).findIndex(c=>c.name===own[0].category),was=classes(home)[k],now=classes(away)[k];
  assert.deepEqual([now.trend.days,now.trend.netCents],[was.trend.days,was.trend.netCents]);assert.ok(now.trend.days.length>=months.length);assert.equal(now.trend.gapCents.at(-1),was.trend.gapCents.at(-1));
  now.trend.days.forEach((day,i)=>assert.ok(Math.abs(now.trend.gapCents[i]-was.trend.gapCents[i]-(day<D?Math.round(book*moved(day))-book:0))<=1,day));
  assert.deepEqual({...now,trend:null},{...was,trend:null});assert.deepEqual(classes(away).filter((_,i)=>i!==k),classes(home).filter((_,i)=>i!==k));
  // The page works it out again from the same evidence.
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw(away),input(away),{scopeHash:scopeSha,now:NOW});
  // One month's report missing: none of them is used, and the line is the one the fund's own values give.
  {const s=await run(build('EUR',r=>r.delete(monthUrl('2024-02-29'))),{benchmarkLines:library});assert.deepEqual([s.result.code,s.shadow.compare],[null,'KEPT']);assert.equal(items(s).some(i=>Object.hasOwn(i,'monthEnds')),false);assert.deepEqual(classes(s),classes(home));}
  // The builder takes whole amounts on days in order before the report date, and refuses anything else; nothing at all is a value.
  const at=items(away).findIndex(i=>Object.hasOwn(i,'monthEnds')),rebuild=edit=>{const a=structuredClone(raw(away).allocation);edit(a.fundCompare.items[at]);return ()=>createOfficialRatioSourceCore().build(a,{sourceSha256:'0'.repeat(64),sourceBytes:1});};
  for(const edit of [()=>{},x=>{x.monthEnds[3][1]=0;},x=>{x.monthEnds.splice(5,7);},x=>{delete x.monthEnds;}])assert.doesNotThrow(rebuild(edit));
  for(const edit of [x=>{x.monthEnds=[];},x=>{x.monthEnds={};},x=>{x.monthEnds=null;},x=>{x.monthEnds.reverse();},x=>{x.monthEnds.push([D,1]);},x=>{x.monthEnds[2]=[...x.monthEnds[1]];},x=>{x.monthEnds[2][1]=1.5;},x=>{x.monthEnds[2][1]=-1;},x=>{x.monthEnds[2][1]=1e15;},x=>{x.monthEnds[2].push(1);},x=>{x.monthEnds[2][0]='2020-13-01';},x=>{x.monthEnd=x.monthEnds;}])assert.throws(rebuild(edit));
});

// between-days:v1 (owner request 2026-12-31). Synthetic figures only.
test('what the benchmark did up to a past day does not change with today\'s market: dividends once paid stay cash',async()=>{
  const {map,close,shift,url,answer,codes,ib}=accountFixture(),E='2026-11-01',P='2026-09-30',F0='2020-03-04',days=[];for(let x='2020-01-01';x<=E;x=shift(x,1))days.push(x);
  // Three of the lines pay a dividend four times a year. The benchmark also falls through the summer of 2022 and comes back in 2023.
  const share={'SPY.NYSE':0.02,'QQQ.NASDAQ':0.004,'EFA.NYSE':0.03},dip=x=>x<'2022-04-01'||x>='2023-10-01'?1:x<'2022-10-01'?1.15-0.05*Number(x.slice(5,7)):0.85;
  const at=(code,x)=>close(code,x)*(code==='SPY.NYSE'?dip(x):1),pays=(code,x)=>share[code]&&/-(03|06|09|12)-10$/.test(x)?share[code]*at(code,x):0,paidBy=Object.fromEntries(codes.map(code=>{let n=0;return [code,new Map(days.map(x=>[x,n+=pays(code,x)]))];}));
  const library={through:E,calendars:{ALL:days},lines:Object.fromEntries(codes.map(code=>[code,{calendar:'ALL',price:days.map(x=>Math.round(at(code,E)/at(code,x)*1000000)),cash:share[code]?days.map(x=>Math.round((paidBy[code].get(E)-paidBy[code].get(x))/at(code,x)*1000000)):null}]))};
  // The answer straight from the closes: the price at the end and every dividend from the first day to the last, over the close before.
  const paidTo=(code,x)=>paidBy[code].get(x>E?E:x),exact=(from,to,code='SPY.NYSE')=>(at(code,to)+paidTo(code,to)-paidTo(code,shift(from,-1)))/at(code,shift(from,-1));
  const months=[];for(let y=2020,m=3;;m===12?(m=1,y++):m++){const end=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);if(end>=D)break;months.push(end);}
  const price=iid=>`${API}/api/v3/custom_investment/${iid}/prices?end_date=${D}&per_page=100`,monthUrl=end=>route('asset',end,false).replace('&end_date='+D+'&','&end_date='+end+'&'),funds=b=>b.report.holdings.filter(h=>['对冲基金','常青基金'].includes(h.group_name));
  // The first fund moves by half of each month's move of the benchmark; every other fund's value never moves. The account is
  // worth at each month end what its flows would be worth in the benchmark.
  const priced=months.filter(x=>x<=P),half=[100];for(let i=1;i<priced.length;i++)half.push(half[i-1]*(1+0.5*(exact(shift(priced[i-1],1),priced[i])-1)));
  const flows=JSON.parse(await run(map()).then(s=>s.objects.get(s.result.original.name))).allocation.accountShadow.flows,held=end=>flows.filter(f=>f.date<=end).reduce((n,f)=>n+f.cents*exact(f.date,end),0);let first;
  const build=(today=1)=>map((r,b)=>{
    for(const code of codes)for(const from of [shift(E,1),'2026-11-05','2026-11-03']){const a=answer(code,from,D),v=a.lines[1].values;v[v.length-1]=Math.round(v.at(-1)*today);r.set(url(code,from,D),a);}
    funds(b).forEach((h,i)=>{h.instrument.id=880000+i;r.set(price(880000+i),{id:880000+i,prices:priced.map((on,k)=>({id:k+1,last_traded_price:i?100:half[k],last_traded_on:on})).reverse()});});first=funds(b)[0];
    for(const h of r.get(route('asset','2019-05-06',true)).report.holdings){h.payout_gain=0;const own=b.report.holdings.find(x=>x.id===h.id);if(own)h.instrument={...own.instrument};}
    for(const a of accounts)for(const t of r.get(`${API}/api/v3/portfolios/${a.id}/trades.json?consolidated=false&end_date=${D}`).trades){const h=funds(b).find(x=>x.id===t.holding_id);if(h)t.value=h===first?Math.round(h.value*10000/half.at(-1))/100:h.value;}
    for(const end of months){const rep=structuredClone(b.report);let top=true;for(const h of rep.holdings)if(String(h.portfolio.id)===String(ib.id)){h.value=top?Math.round(held(end))/100:0;top=false;}r.set(monthUrl(end),{report:rep});}});
  const plain=await run(build(),{benchmarkLines:library}),up=await run(build(1.05),{benchmarkLines:library}),raw=s=>JSON.parse(s.objects.get(s.result.original.name)),input=s=>JSON.parse(s.objects.get(s.result.input.name)),asset=s=>input(s).classification.assetAllocation;
  for(const s of [plain,up])assert.deepEqual([s.result.status,s.result.code,s.shadow.risk,s.shadow.compare],['CAPTURED',null,'KEPT','KEPT']);
  // The dividend part is kept beside a figure only for a line that pays: the library's own up to its last day, nought after it.
  const F=raw(plain).allocation.fundCompare,M=raw(plain).allocation.riskMonthly,own=(code,x)=>x>E?0:library.lines[code].cash[days.indexOf(shift(x,-1))];
  assert.deepEqual(F.growth.map(g=>Object.hasOwn(g,'cash')),codes.map(code=>Boolean(share[code])));for(const g of F.growth)if(g.cash)assert.deepEqual(g.cash,F.days.map(x=>own(g.code,x)));
  assert.deepEqual(M.cash,{flows:[flows.map(f=>f.date===D?0:own('SPY.NYSE',f.date))],months:months.map(x=>own('SPY.NYSE',shift(x,1)))});
  // Every month of each class is what the closes say, and stays that when the market is five percent higher on the report date.
  const worst=(list,f)=>list.reduce((n,x)=>Math.max(n,Math.abs(f(x))),0),expected=(k,e)=>F.items.filter(i=>i.category===k.name).reduce((n,i)=>{const c=i.flows[0].cents,own=e>=i.prices[0][0]?i.prices.filter(p=>p[0]<=e).at(-1)[1]/i.prices[0][1]:1;return n+c*own-c*exact(F0,e);},0);
  assert.ok(F.items.every(i=>i.flows.length===1&&i.flows[0].date===F0));
  asset(plain).fundCompare.classes.forEach((k,j)=>{const t=k.trend,now=asset(up).fundCompare.classes[j],size=F.items.filter(i=>i.category===k.name).reduce((n,i)=>n+i.flows[0].cents,0);assert.equal(t.days.length,months.length+1);assert.equal(t.days.at(-1),D);
    for(const [i,e]of t.days.entries())if(e<D){assert.ok(Math.abs(t.gapCents[i]-expected(k,e))<=size*0.00001+3,e+' '+t.gapCents[i]+' '+expected(k,e));assert.ok(Math.abs(now.trend.gapCents[i]-t.gapCents[i])<=size*0.00001+3,'moved with today '+e);}
    assert.ok(t.gapCents.at(-1)-now.trend.gapCents.at(-1)>size*0.05,'the newest point follows today');
    // So do the yearly rates up to a fund's last value, the benchmark's and the mix's (put back each new year), and how the fund moved with the benchmark.
    const years=['2021','2022','2023','2024','2025','2026'].map(y=>y+'-01-01'),stops=[F0,...years,shift(P,1)],span=Math.round((Date.parse(P)-Date.parse(F0))/86400000),yearly=g=>(g**(365/span)-1)*10000;
    const mix=stops.slice(1).reduce((g,b,i)=>g*RATIO_SHADOW_PLAN.reduce((n,[code,bp])=>n+bp/10000*exact(stops[i],shift(b,-1),code),0),1);
    for(const [i,x]of k.items.entries()){assert.ok(Math.abs(x.rateBp[1]-yearly(exact(F0,P)))<=1&&Math.abs(x.rateBp[2]-yearly(mix))<=1,'rates '+x.rateBp+' '+yearly(exact(F0,P))+' '+yearly(mix));const {estCents,...a}=x,{estCents:_,...b}=now.items[i];assert.deepEqual(b,a);}
  });
  // The benchmark's falls, swing and worst month beside a fund: each move is that of its own days, dividends in between included.
  const moves=priced.slice(1).map((e,i)=>exact(shift(priced[i],1),e)-1),mean=moves.reduce((a,b)=>a+b,0)/moves.length,swing=Math.sqrt(moves.reduce((a,b)=>a+(b-mean)**2,0)/(moves.length-1)*12),fall=Math.min(...priced.flatMap((a,i)=>priced.slice(i+1).map(b=>exact(shift(a,1),b)-1)));
  const x=asset(plain).fundCompare.classes.flatMap(k=>k.items).find(i=>i.securityCode===first.instrument.code&&i.betaCenti!==0);assert.ok(fall<-0.15&&Math.min(...moves)<-0.03&&moves.filter(v=>v<0).length>=4);
  assert.ok(Math.abs(x.spyDrawBp-fall*10000)<=1&&Math.abs(x.spyWorstBp-Math.min(...moves)*10000)<=1&&Math.abs(x.spyVolBp-swing*10000)<=1,[x.spyDrawBp,fall,x.spyWorstBp,Math.min(...moves),x.spyVolBp,swing].join(' '));assert.deepEqual([x.betaCenti,x.downCapturePct],[50,50]);
  // The account that is the benchmark measures as the benchmark does, and neither moves with today.
  const [mine,bench]=asset(plain).risk.scopes[0].rows;for(const key of ['volBp','drawdownBp','worstBp','returnBp'])assert.ok(Math.abs(mine[key]-bench[key])<=2,key+' '+mine[key]+' '+bench[key]);assert.ok(bench.drawdownBp>1000);assert.deepEqual(asset(up).risk.scopes[0].rows.slice(0,2),asset(plain).risk.scopes[0].rows.slice(0,2));
  // The page works it out again from the same evidence, with the very same code.
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(raw(plain),input(plain),{scopeHash:scopeSha,now:NOW});assert.ok(fs.readFileSync(new URL('../index.html',import.meta.url),'utf8').includes(createOfficialRatioSourceCore.toString()));
  // An earlier snapshot has no such part. It is read, to the last digit, as the quotient of its two figures, which is what moved past months.
  const rebuild=(s,edit)=>{const a=structuredClone(raw(s).allocation);edit(a);return createOfficialRatioSourceCore().build(a,{sourceSha256:'0'.repeat(64),sourceBytes:1}).input.classification.assetAllocation;},strip=a=>{for(const g of a.fundCompare.growth)delete g.cash;delete a.riskMonthly.cash;};
  const older=[plain,up].map(s=>rebuild(s,strip)),lines=[plain,up].map(s=>{const f=raw(s).allocation.fundCompare;return x=>f.growth[0].ppm[f.days.indexOf(x)];});
  older.forEach((o,n)=>o.fundCompare.classes.forEach((k,j)=>{const now=asset([plain,up][n]).fundCompare.classes[j].trend;assert.equal(k.trend.gapCents.at(-1),now.gapCents.at(-1));
    k.trend.days.forEach((e,i)=>{if(e<D)assert.ok(Math.abs(k.trend.gapCents[i]-now.gapCents[i]-F.items.filter(x=>x.category===k.name).reduce((m,x)=>m+x.flows[0].cents*(exact(F0,e)-lines[n](F0)/lines[n](shift(e,1))),0))<=30,e);});}));
  {const [a,b]=older.map(o=>o.fundCompare.classes[0].trend.gapCents),mid=months.indexOf('2023-06-30');assert.ok(Math.abs(a[mid]-b[mid])>100,'the quotient moved a month long over');assert.notDeepEqual(older[0].risk.scopes[0].rows[1],older[1].risk.scopes[0].rows[1]);}
  // A fund that takes four times each month's move has just that share of it, to the last digit shown.
  {const four=[100];for(let i=1;i<priced.length;i++)four.push(four[i-1]*(1+4*(exact(shift(priced[i-1],1),priced[i])-1)));const n=F.items.findIndex(i=>i.securityCode===first.instrument.code);
    for(const s of [plain,up]){const y=rebuild(s,a=>{a.fundCompare.items[n].prices=priced.map((on,i)=>[on,Math.round(four[i]*1e6)/1e6]);}).fundCompare.classes.flatMap(k=>k.items).find(i=>i.securityCode===first.instrument.code&&i.betaMonths);assert.deepEqual([y.betaCenti,y.downCapturePct],[400,400]);}}
  // A sold fund stands beside the same days too.
  {const lost={...structuredClone(F.items[1]),sourceRow:null,name:'Synthetic Sold',securityCode:'S19',payoutCents:0,flows:[{date:'2022-03-01',cents:70000},{date:'2024-06-01',cents:-60000}],to:'2024-06-30',prices:[]},side=70000*exact('2022-03-01','2024-06-30')-60000*exact('2024-06-01','2024-06-30');
    for(const s of [plain,up])assert.ok(Math.abs(rebuild(s,a=>{a.fundCompare.items.push(lost);}).fundCompare.classes.flatMap(k=>k.items).find(i=>i.name==='Synthetic Sold').gapCents+side)<=2);}
  // The builder refuses a part that is not one: of another length, not whole, below nought, as large as its figure, or in the wrong place.
  assert.doesNotThrow(()=>rebuild(plain,()=>{}));
  for(const edit of [a=>a.fundCompare.growth[0].cash.pop(),a=>{a.fundCompare.growth[0].cash[0]=1.5;},a=>{a.fundCompare.growth[0].cash[0]=-1;},a=>{a.fundCompare.growth[0].cash[2]=a.fundCompare.growth[0].ppm[2];},a=>{a.fundCompare.growth[0].cash=null;},a=>{a.fundCompare.growth[0].paid=[];},a=>{a.fundCompare.cash=a.fundCompare.growth[0].cash;},
    a=>a.riskMonthly.cash.months.pop(),a=>a.riskMonthly.cash.flows.push([]),a=>a.riskMonthly.cash.flows[0].pop(),a=>{a.riskMonthly.cash.months[1]='1';},a=>{a.riskMonthly.cash.flows[0][0]=-1;},a=>{a.riskMonthly.cash.extra=1;},a=>{a.riskMonthly.cash=null;},a=>{a.riskMonthly.cash=[];},a=>{a.riskMonthly.cash={};}])assert.throws(()=>rebuild(plain,edit));
});

// account-shadow-apart:v1 (owner request 2026-11-30). Synthetic figures only.
test('accounts shown apart are answered by the library, stay out of the sum and the measures, and ask nothing of their own',async()=>{
  const {map,close,shift,url,answer,codes}=accountFixture(),E='2026-11-01',days=[];for(let x='2017-01-01';x<=E;x=shift(x,1))days.push(x);
  assert.deepEqual(RATIO_ACCOUNT_SHADOW_APART,['NOAH-HK','NOAH-US']);
  const library={through:E,calendars:{ALL:days},lines:Object.fromEntries(codes.map(code=>[code,{calendar:'ALL',price:days.map(x=>Math.round(close(code,E)/close(code,x)*1000000)),cash:null}]))};
  const tails=r=>{for(const code of codes)for(const from of [shift(E,1),'2026-11-05','2026-11-03'])r.set(url(code,from,D),answer(code,from,D));};
  const noah=accounts.find(a=>a.name==='NOAH-HK'),tradesOf=r=>r.get(`${API}/api/v3/portfolios/${noah.id}/trades.json?consolidated=false&end_date=${D}`).trades;
  // An opening balance, buys, a sale, and a sale of no value, which moves no money and is passed over.
  const N=[['2017-12-15','OPENING_BALANCE',900],['2019-06-03','BUY',400],['2021-09-30','SELL',-250],['2023-02-01','SELL',0],['2025-05-20','BUY',60]];
  const set=(r,rows)=>{const list=tradesOf(r);list.length=0;for(const [day,kind,value,state='confirmed']of rows)list.push({id:400000+list.length,holding_id:1,transaction_date:day,description_code:kind,state,value});};
  const before=await run(map(r=>{tails(r);set(r,[]);}),{benchmarkLines:library}),got=await run(map(r=>{tails(r);set(r,N);}),{benchmarkLines:library});
  assert.deepEqual([got.result.status,got.result.code,got.shadow.account,got.shadow.accountApart,got.shadow.accountMore],['CAPTURED',null,'KEPT',1,0]);assert.equal(before.shadow.accountApart,0);
  assert.equal(got.result.requests,before.result.requests);
  const raw=JSON.parse(got.objects.get(got.result.original.name)).allocation,kept=JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation;
  assert.deepEqual(raw.accountShadowsApart.map(a=>[a.account,a.flows.map(x=>[x.date,x.cents])]),[['NOAH-HK',[['2017-12-15',90000],['2019-06-03',40000],['2021-09-30',-25000],['2025-05-20',6000]]]]);
  const k=kept.accountShadowsApart;assert.deepEqual(k.map(x=>x.account),['NOAH-HK']);assert.deepEqual(Object.keys(k[0]).sort(),['account','netCents','planCents','shadowCents','valueCents']);assert.equal(k[0].netCents,111000);
  const expected=raw.accountShadowsApart[0].flows.reduce((n,x)=>n+x.cents*close('SPY.NYSE',D)/close('SPY.NYSE',shift(x.date,-1)),0);assert.ok(Math.abs(k[0].shadowCents-expected)<=Math.abs(expected)*0.0005+2);
  assert.equal(k[0].valueCents,Math.round([...base().report.holdings].filter(h=>String(h.portfolio.id)===String(noah.id)).reduce((n,h)=>n+h.value,0)*100));
  // Its flows are the oldest, and the yearly anchors reach back to them: the mix is still rebalanced for every reading.
  assert.deepEqual([before.shadow.rebalance,got.shadow.rebalance],['KEPT','KEPT']);assert.equal(raw.planAnchors.dates[0],'2018-01-01');assert.equal(kept.planRebalance,'yearly');
  // Neither the first account's reading nor the further accounts' list knows of it.
  assert.deepEqual(kept.accountShadow,JSON.parse(before.objects.get(before.result.input.name)).classification.assetAllocation.accountShadow);assert.equal(Object.hasOwn(kept,'accountShadows'),false);assert.equal(Object.hasOwn(raw,'accountShadows'),false);
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(JSON.parse(got.objects.get(got.result.original.name)),JSON.parse(got.objects.get(got.result.input.name)),{scopeHash:scopeSha,now:NOW});
  // A day before the library, an unconfirmed record, another kind of record or one signed the wrong way: it is left out, at no cost, and nothing else changes.
  for(const [rows,why]of [[[['2016-06-01','BUY',10],...N],'COST'],[[...N,['2024-01-05','BUY',5,'unconfirmed']],'FLOWS'],[[...N,['2024-01-05','TRANSFER_IN',5]],'FLOWS'],[[...N,['2024-01-05','CAPITAL_RETURN',5]],'FLOWS'],[[...N,['2024-01-05','CAPITAL_CALL',-5]],'FLOWS']]){
    const lost=await run(map(r=>{tails(r);set(r,rows);}),{benchmarkLines:library}),a=JSON.parse(lost.objects.get(lost.result.input.name)).classification.assetAllocation;
    assert.deepEqual([lost.shadow.account,lost.shadow.accountApart],['KEPT',0]);assert.match(String(lost.shadow.accountSkip),/^(FLOWS|COST)$/);assert.ok(why);assert.equal(Object.hasOwn(a,'accountShadowsApart'),false);assert.equal(lost.result.requests,before.result.requests);assert.deepEqual(a.accountShadow,kept.accountShadow);
  }
  // Without the library nothing of it is read.
  {const plain=await run(map(r=>{set(r,N);}));assert.deepEqual([plain.shadow.account,plain.shadow.accountApart],['KEPT',0]);}
  // The builder refuses it without the first account, out of order or under another name.
  const build=edit=>{const a=structuredClone(raw);edit(a);return ()=>createOfficialRatioSourceCore().build(a,{sourceSha256:'0'.repeat(64),sourceBytes:1});};
  assert.doesNotThrow(build(()=>{}));
  for(const edit of [a=>{delete a.accountShadow;delete a.riskMonthly;delete a.planAnchors;},a=>{a.accountShadowsApart[0].account='UBS';},a=>{a.accountShadowsApart.push(structuredClone(a.accountShadowsApart[0]));},a=>{a.accountShadowsApart=[];},a=>{a.accountShadowsApart[0].extra=1;}])assert.throws(build(edit));
});

// apart-recent-days:v1 and capital-moves:v1 (owner request 2027-01-01). Synthetic figures only.
test('a payment after the library ends no longer leaves its account out, and capital called or handed back is money in or out',async()=>{
  const {map,close,shift,url,answer,codes}=accountFixture(),upTo=E=>{const days=[];for(let x='2017-01-01';x<=E;x=shift(x,1))days.push(x);
    return {through:E,calendars:{ALL:days},lines:Object.fromEntries(codes.map(code=>[code,{calendar:'ALL',price:days.map(x=>Math.round(close(code,E)/close(code,x)*1000000)),cash:null}]))};};
  // Every window from a day after the library's last to the report date may be asked for.
  const open=(r,E)=>{for(const code of codes)for(let x=shift(E,1);x<D;x=shift(x,1))r.set(url(code,x,D),answer(code,x,D));};
  const set=(r,name,rows)=>{const list=r.get(`${API}/api/v3/portfolios/${accounts.find(a=>a.name===name).id}/trades.json?consolidated=false&end_date=${D}`).trades;list.length=0;for(const [day,kind,value]of rows)list.push({id:400000+list.length,holding_id:1,transaction_date:day,description_code:kind,state:'confirmed',value});};
  const go=async(E,hk,us=[])=>{const s=await run(map(r=>{open(r,E);set(r,'NOAH-HK',hk);set(r,'NOAH-US',us);}),{benchmarkLines:upTo(E)}),input=s.objects.get(s.result.input.name),original=s.objects.get(s.result.original.name);
    assert.deepEqual([s.result.status,s.result.code,s.shadow.account],['CAPTURED',null,'KEPT']);
    return {s,input:JSON.parse(input),original:JSON.parse(original),kept:JSON.parse(input).classification.assetAllocation,apart:JSON.parse(original).allocation.accountShadowsApart||[]};};
  const N=[['2018-03-06','OPENING_BALANCE',900],['2020-02-03','CAPITAL_CALL',50],['2022-08-15','CAPITAL_RETURN',-35]],late=[['2026-11-04','BUY',30],['2026-11-06','CAPITAL_RETURN',-12],['2026-11-08','CAPITAL_CALL',4],[D,'CAPITAL_RETURN',-3]];
  // Paid in, called and handed back after the library's last day, and on the report date itself: kept, and not one request more.
  const none=await go('2026-11-01',[]),got=await go('2026-11-01',[...N,...late]);
  assert.deepEqual([none.s.shadow.accountApart,got.s.shadow.accountApart,got.s.result.requests],[0,1,none.s.result.requests]);
  assert.deepEqual(got.apart.map(a=>[a.account,a.flows.map(x=>[x.date,x.cents])]),[['NOAH-HK',[['2018-03-06',90000],['2020-02-03',5000],['2022-08-15',-3500],['2026-11-04',3000],['2026-11-06',-1200],['2026-11-08',400],[D,-300]]]]);
  const exact=(code,x)=>x===D?1:close(code,D)/close(code,shift(x,-1));
  for(const l of got.apart[0].lines)for(const g of l.growth)assert.ok(Math.abs(g.ppm/1000000/exact(l.code,g.from)-1)<0.0003,l.code+' '+g.from);
  const k=got.kept.accountShadowsApart[0],spy=got.apart[0].flows.reduce((n,x)=>n+x.cents*exact('SPY.NYSE',x.date),0);assert.equal(k.netCents,93400);assert.ok(Math.abs(k.shadowCents-spy)<=Math.abs(spy)*0.0003+2);
  // The first account is what it was, but for the rounding of a window of another length.
  for(const key of ['valueCents','netCents'])assert.equal(got.kept.accountShadow[key],none.kept.accountShadow[key]);assert.ok(Math.abs(got.kept.accountShadow.shadowCents-none.kept.accountShadow.shadowCents)<=2);
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(got.original,got.input,{scopeHash:scopeSha,now:NOW});
  // Lone days far from the recent windows cost one window a benchmark each: as many as the further accounts may, and not one more.
  const E='2026-05-01',lone=n=>Array.from({length:n},(_,i)=>[shift('2026-05-05',i*25),'BUY',10]),L=RATIO_ACCOUNT_BUDGET.moreWindows,plain=await go(E,[]),recent=[['2026-10-28','BUY',20]];
  {const s=await go(E,[...N,...lone(L)]);assert.deepEqual([s.apart.map(a=>a.account),s.s.result.requests-plain.s.result.requests],[['NOAH-HK'],L*codes.length]);}
  // One too many leaves that account out at no cost, and only that one: the other is read, and the first is what it was.
  {const s=await go(E,[...N,...lone(L+1)],[...N,...recent]);assert.deepEqual([s.apart.map(a=>a.account),s.s.result.requests],[['NOAH-US'],plain.s.result.requests]);assert.deepEqual(s.kept.accountShadow,plain.kept.accountShadow);}
  // The limit is one for both: what the first of them has used up the second cannot use again, though days already covered stay free.
  {const s=await go(E,[...N,...lone(L)],[...N,['2026-05-09','BUY',10]]);assert.deepEqual(s.apart.map(a=>a.account),['NOAH-HK']);}
  {const s=await go(E,[...N,...lone(L)],[...N,...lone(2),...recent]);assert.deepEqual([s.apart.map(a=>a.account),s.s.result.requests-plain.s.result.requests],[['NOAH-HK','NOAH-US'],L*codes.length]);}
});

// account-payouts:v1 and gap-attribution:v1 (2026-11-30). Synthetic figures only.
test('payouts received are counted on the account\'s side, and the gap is cut by the owner\'s groups without a request more',async()=>{
  const {map,close,shift,url,answer,codes,ib}=accountFixture(),E='2026-11-01',days=[];for(let x='2020-01-01';x<=E;x=shift(x,1))days.push(x);
  const library={through:E,calendars:{ALL:days},lines:Object.fromEntries(codes.map(code=>[code,{calendar:'ALL',price:days.map(x=>Math.round(close(code,E)/close(code,x)*1000000)),cash:null}]))};
  const tails=r=>{for(const code of codes)for(const from of [shift(E,1),'2026-11-05','2026-11-03'])r.set(url(code,from,D),answer(code,from,D));};
  const all=r=>r.get(route('asset','2019-05-06',true)).report.holdings;
  const before=await run(map(tails),{benchmarkLines:library}),b=JSON.parse(before.objects.get(before.result.input.name)).classification.assetAllocation.accountShadow;
  // The fixture's report has no payout figures: the payouts are simply absent. The breakdown needs none.
  assert.deepEqual([before.shadow.account,before.shadow.attribution],['KEPT','KEPT']);assert.notEqual(before.shadow.payouts,'KEPT');assert.equal(Object.hasOwn(b,'payoutCents'),false);
  // Each group's flows carried into the benchmark; the groups add up to the account day by day and in every amount.
  const raw0=JSON.parse(before.objects.get(before.result.original.name)).allocation,T=raw0.attribution;
  assert.deepEqual(Object.keys(T).sort(),['account','dates','groups','holdings','ppm','through']);assert.deepEqual([T.account,T.through],['IB-HK',D]);assert.deepEqual(T.groups.map(g=>g.name),[...T.groups.map(g=>g.name)].sort());
  for(const [i,day]of T.dates.entries()){const own=raw0.accountShadow.flows.find(x=>x.date===day);assert.equal(T.groups.reduce((n,g)=>n+g.cents[i],0),own?own.cents:0);}
  assert.equal(raw0.accountShadow.flows.every(x=>T.dates.includes(x.date)),true);
  assert.deepEqual(b.groups.map(g=>Object.keys(g)),b.groups.map(()=>['name','valueCents','netCents','shadowCents','holdings']));
  // gap-holdings:v1 — every group opened into its holdings: named by code, in order, adding up to the group; no request more.
  assert.equal(before.shadow.holdings,'KEPT');assert.deepEqual(T.holdings.map(h=>Object.keys(h)),T.holdings.map(()=>['group','code','cents']));
  for(const g of T.groups)for(const i of T.dates.keys())assert.equal(T.holdings.filter(h=>h.group===g.name).reduce((n,h)=>n+h.cents[i],0),g.cents[i]);
  for(const g of b.groups){const L=g.holdings;assert.ok(L.length>=1);assert.deepEqual(L.map(h=>h.name),[...new Set(L.map(h=>h.name))].sort());assert.deepEqual(L.map(h=>Object.keys(h)),L.map(()=>['name','valueCents','netCents','shadowCents']));
    assert.equal(L.reduce((n,h)=>n+h.valueCents,0),g.valueCents);assert.equal(L.reduce((n,h)=>n+h.netCents,0),g.netCents);assert.ok(Math.abs(L.reduce((n,h)=>n+h.shadowCents,0)-g.shadowCents)<=L.length+1);}
  assert.ok(b.groups.some(g=>g.holdings.length>1));
  assert.equal(b.groups.reduce((n,g)=>n+g.valueCents,0),b.valueCents);assert.equal(b.groups.reduce((n,g)=>n+g.netCents,0),b.netCents);assert.ok(Math.abs(b.groups.reduce((n,g)=>n+g.shadowCents,0)-b.shadowCents)<=b.groups.length+1);
  // With payout figures: added up per account, closed holdings included, and counted in the account's rate.
  const got=await run(map(r=>{tails(r);for(const [i,h]of all(r).entries())h.payout_gain=String(h.portfolio.id)===String(ib.id)?1.25+i:7;}),{benchmarkLines:library});
  assert.deepEqual([got.result.status,got.shadow.account,got.shadow.payouts,got.shadow.attribution],['CAPTURED','KEPT','KEPT','KEPT']);assert.equal(got.result.requests,before.result.requests);
  const raw=JSON.parse(got.objects.get(got.result.original.name)).allocation,k=JSON.parse(got.objects.get(got.result.input.name)).classification.assetAllocation.accountShadow;
  const expected=Math.round(routes().get(route('asset','2019-05-06',true)).report.holdings.reduce((n,h,i)=>n+(String(h.portfolio.id)===String(ib.id)?1.25+i:0),0)*100);
  assert.deepEqual(raw.accountPayouts,[{account:'IB-HK',cents:expected}]);assert.ok(expected>0);assert.equal(k.payoutCents,expected);
  assert.deepEqual([k.valueCents,k.netCents,k.shadowCents,k.planCents],[b.valueCents,b.netCents,b.shadowCents,b.planCents]);assert.ok(k.rateBp[0]>b.rateBp[0]);assert.deepEqual(k.rateBp.slice(1),b.rateBp.slice(1));
  // group-payouts:v1 — the same payouts per group of the holding that paid them; everything else of the breakdown as it was.
  assert.deepEqual(k.groups.map(({payoutCents,holdings,...g})=>g),b.groups.map(({holdings,...g})=>g));
  assert.equal(got.shadow.holdings,'KEPT');for(const [i,g]of k.groups.entries()){assert.deepEqual(g.holdings.map(({payoutCents,...h})=>h),b.groups[i].holdings);assert.equal(g.holdings.reduce((n,h)=>n+h.payoutCents,0),g.payoutCents);}
  assert.deepEqual(raw.attribution.holdings.map(h=>Object.keys(h)),raw.attribution.holdings.map(()=>['group','code','cents','payout']));assert.equal(k.groups.every(g=>Number.isSafeInteger(g.payoutCents)),true);assert.equal(k.groups.reduce((n,g)=>n+g.payoutCents,0),expected);
  assert.deepEqual(raw.attribution.payouts.map(x=>x.name),[...raw.attribution.payouts.map(x=>x.name)].sort());assert.equal(raw.attribution.payouts.reduce((n,x)=>n+x.cents,0),expected);
  {const byGroup=new Map();for(const [i,h]of routes().get(route('asset','2019-05-06',true)).report.holdings.entries())if(String(h.portfolio.id)===String(ib.id))byGroup.set(h.group_name,(byGroup.get(h.group_name)||0)+Math.round((1.25+i)*100));
    for(const g of k.groups)assert.equal(g.payoutCents,byGroup.get(g.name)||0);}
  createRatioSourceCore(names=>sha(JSON.stringify(names.map(s=>s.replaceAll('&amp;','&')).sort()))).verifyBrowserSourceAssociations(JSON.parse(got.objects.get(got.result.original.name)),JSON.parse(got.objects.get(got.result.input.name)),{scopeHash:scopeSha,now:NOW});
  // One payout figure that is not a number: the payouts are absent, everything else as it was.
  {const lost=await run(map(r=>{tails(r);for(const h of all(r))h.payout_gain=7;all(r).find(h=>String(h.portfolio.id)===String(ib.id)).payout_gain=null;}),{benchmarkLines:library});
    assert.notEqual(lost.shadow.payouts,'KEPT');assert.deepEqual(JSON.parse(lost.objects.get(lost.result.input.name)).classification.assetAllocation.accountShadow,b);}
  // A trade of a holding the report does not know: the breakdown is absent and the account's reading stands.
  {const lost=await run(map((r,b0,list)=>{tails(r);list.push({id:1,holding_id:424242,transaction_date:'2026-10-22',description_code:'BUY',state:'confirmed',value:3});}),{benchmarkLines:library}),a=JSON.parse(lost.objects.get(lost.result.input.name)).classification.assetAllocation.accountShadow;
    assert.deepEqual([lost.result.status,lost.shadow.account],['CAPTURED','KEPT']);assert.notEqual(lost.shadow.attribution,'KEPT');assert.equal(Object.hasOwn(a,'groups'),false);assert.equal(a.netCents,b.netCents+300);}
  // The builder refuses a breakdown that does not add up to the account, and payouts that do not name exactly the accounts read.
  const build=edit=>{const a=structuredClone(raw);edit(a);return ()=>createOfficialRatioSourceCore().build(a,{sourceSha256:'0'.repeat(64),sourceBytes:1});};
  assert.doesNotThrow(build(()=>{}));
  for(const edit of [a=>{a.attribution.groups[0].cents[0]+=1;},a=>{a.attribution.ppm[0]+=1;},a=>{a.attribution.dates.pop();a.attribution.ppm.pop();a.attribution.groups.forEach(g=>g.cents.pop());},a=>{a.attribution.groups.reverse();},a=>{a.attribution.account='UBS';},a=>{a.attribution.extra=1;},
    a=>{a.attribution.payouts[0].cents+=1;},a=>{a.attribution.payouts=[];},a=>{a.attribution.payouts[0].cents=0;},a=>{a.attribution.payouts[0].extra=1;},a=>{a.attribution.payouts.push({...a.attribution.payouts[0]});},a=>{delete a.accountPayouts;},
    a=>{a.accountPayouts=[];},a=>{a.accountPayouts.push({account:'UBS',cents:1});},a=>{a.accountPayouts[0].account='NOAH-HK';},a=>{a.accountPayouts[0].cents=1.5;},a=>{a.accountPayouts[0].extra=1;}])assert.throws(build(edit));
  // gap-holdings:v1 — holdings that do not add up to their group, are out of order, or are not of the reading's shape are
  // refused; without them the same reading builds with its groups unopened.
  for(const edit of [a=>{a.attribution.holdings[0].cents[a.attribution.holdings[0].cents.findIndex(Boolean)]+=1;},a=>{a.attribution.holdings[0].payout+=1;},a=>{a.attribution.holdings.reverse();},a=>{a.attribution.holdings[0].group='No such group';},a=>{a.attribution.holdings[0].code='';},
    a=>{a.attribution.holdings[0].extra=1;},a=>{delete a.attribution.holdings[0].payout;},a=>{a.attribution.holdings=[];},a=>{a.attribution.holdings.pop();},a=>{a.attribution.holdings.push({...a.attribution.holdings.at(-1)});}])assert.throws(build(edit));
  {const a=structuredClone(raw);delete a.attribution.holdings;const m=createOfficialRatioSourceCore().build(a,{sourceSha256:'0'.repeat(64),sourceBytes:1}).input.classification.assetAllocation.accountShadow;
    assert.equal(m.groups.some(g=>Object.hasOwn(g,'holdings')),false);assert.deepEqual(m.groups,k.groups.map(({holdings,...g})=>g));}
});
