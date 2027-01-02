// All identifiers, names, dates and amounts below are synthetic. No network,
// credential, file or real Sharesight response is used by these tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createApiRatioSourceCore} from './fee-ratio-api-source.mjs';
import {createRatioSourceCore} from './fee-ratio-source-core.mjs';
import {createFeeRatioCore} from './fee-ratio-management.mjs';
import {createRatioSnapshotCore} from './fee-ratio-snapshot.mjs';
import {buildRatioModel} from './fee-ratio-packet.mjs';
import {createAggregateReturnsCore} from './fee-ratio-aggregate-returns.mjs';
import {createOfficialRatioSourceCore} from './fee-ratio-official-source.mjs';
import {createRankedExposureCore} from './xuan-ib-sharesight-exposure.mjs';
globalThis.fetch=async()=>{throw Error('OFFLINE_TEST_NETWORK_FORBIDDEN');};

const core=createApiRatioSourceCore();
// Field names follow the public Sharesight API V3 performance example, plus the
// consolidated custom-group fields (custom_group, limited) the response adds.
export function syntheticCapture(){
  const accounts=[{id:101,name:'IB-HK'},{id:102,name:'NOAH-HK'},...Array.from({length:8},(_,i)=>({id:201+i,name:'Synthetic '+i}))];
  const portfolio=a=>({id:a.id,consolidated:false,name:a.name});
  let hid=5000,cid=7000;
  const holding=(a,code,market,group,value,quantity=2)=>({id:hid++,instrument:{code,market_code:market,name:'Synthetic '+code,currency_code:'USD',...(market==='PRIVATE'?{}:{friendly_instrument_description_code:code==='TQQQ'?'exchange_traded_fund':'ordinary_shares'})},quantity,value,valid_position:true,limited:false,portfolio:portfolio(a),group_id:group.length,group_name:group,total_gain:0,total_gain_percent:0});
  const holdings=[];
  for(let i=0;i<3;i++)for(let j=0;j<5;j++)holdings.push(holding(accounts[i+2],'F'+i+j,'PRIVATE',['VC/PE','对冲基金','常青基金'][i],110-j));
  for(const [code,market,group,value]of [['VST','NYSE','美国底仓',40],['GOOG','NASDAQ','美国科技',41],['GOOX','NASDAQ','非美发达',42],['OTHER','TEST','新兴市场',43],['USSC','TEST','美国底仓',44.5],['TQQQ','NASDAQ','主题投资',130]])holdings.push(holding(accounts[0],code,market,group,value));
  holdings.push(holding(accounts[4],'GOOG','NASDAQ','美国科技',6.25,null));
  const cash=a=>({id:cid++,key:cid,name:'Synthetic USD cash',source:'manual',value:6,currency:{code:'USD'},portfolio:portfolio(a)});
  const cash_accounts=[cash(accounts[0]),cash(accounts[1])];
  const value=Math.round([...holdings,...cash_accounts].reduce((n,r)=>n+r.value*100,0))/100;
  return {schema:core.CAPTURE,provider:'Sharesight',view:{id:39000,name:'Synthetic All Together'},group:{id:880,name:'Synthetic asset class'},asOf:'2026-11-10',capturedAt:'2026-11-10T09:00:00.000Z',accounts,
    report:{id:'PerformanceReport_39000',portfolio_id:39000,portfolio_tz_name:'America/New_York',value,grouping:'custom_group_category',custom_group:{id:880,name:'Synthetic asset class'},currency:{code:'USD',id:5,symbol:'$',qualified_symbol:'US$'},start_date:'2026-11-10',end_date:'2026-11-10',include_sales:false,percentages_annualised:false,holdings,sub_totals:[],cash_accounts}};
}
const refused=(edit,code)=>{const c=syntheticCapture();edit(c);assert.throws(()=>core.project(c),{message:'RATIO_API_SOURCE_'+code});};

test('one classification report projects to exact cent rows, declared accounts and a disclosed total difference',()=>{
  const c=syntheticCapture(),before=JSON.stringify(c),p=core.project(c);
  assert.equal(JSON.stringify(c),before,'the captured object is never rewritten');
  assert.equal(p.asOf,'2026-11-10');assert.equal(p.responseGrouping,'custom_group_category');
  assert.deepEqual(p.view,{id:'39000',name:'Synthetic All Together'});assert.deepEqual(p.group,{id:'880',name:'Synthetic asset class'});
  assert.equal(p.positions.length,22);assert.equal(p.cashAccounts.length,2);assert.equal(p.rows.length,24);
  assert.deepEqual(p.positions[0],{sourceRow:1,account:'Synthetic 0',name:'Synthetic F00',valueUSD:110,sharesightCategory:'VC/PE',securityCode:'F00',market:'PRIVATE',quantity:2,assetType:null});
  assert.equal(p.positions.find(x=>x.securityCode==='TQQQ').assetType,'exchange_traded_fund');assert.equal(p.positions.find(x=>x.securityCode==='VST').assetType,'ordinary_shares');
  assert.deepEqual(p.cashAccounts[0],{sourceRow:23,account:'IB-HK',name:'Synthetic USD cash',valueUSD:6,sharesightCategory:'Cash Accounts'});
  assert.equal(p.positions.at(-1).quantity,null);
  assert.deepEqual(p.rows.map(r=>r.sourceRow),Array.from({length:24},(_,i)=>i+1));
  assert.equal(p.rows.every(r=>r.withinETF===null&&['Direct','Cash'].includes(r.ownership)),true,'no look-through row is ever created');
  assert.equal(p.totals.rowsCents,p.totals.positionsCents+p.totals.cashCents);assert.equal(p.totals.reportDeltaCents,0);
  assert.deepEqual(p.accountsWithoutRows,['Synthetic 3','Synthetic 4','Synthetic 5','Synthetic 6','Synthetic 7']);
  // The provider's own total may differ from its rows; it is disclosed, not hidden or tolerated away.
  const d=syntheticCapture();d.report.value+=0.07;assert.equal(core.project(d).totals.reportDeltaCents,7);
  // The request asks for custom_group; the response may echo either spelling.
  const g=syntheticCapture();g.report.grouping='custom_group';assert.equal(core.project(g).responseGrouping,'custom_group');
  // Identifiers may arrive as digit strings.
  const s=syntheticCapture();s.report.portfolio_id='39000';s.report.custom_group.id='880';s.report.holdings[0].portfolio.id='201';assert.equal(core.project(s).positions.length,22);
});

test('every refusal names the stage that stopped it',()=>{
  refused(c=>c.schema='other','CAPTURE');refused(c=>c.extra=true,'CAPTURE');refused(c=>c.provider='Other','CAPTURE');
  refused(c=>c.asOf='2026-02-30','CAPTURE');refused(c=>c.capturedAt='2026-11-10T09:00:00Z','CAPTURE');refused(c=>c.capturedAt='2026-11-09T15:59:59.000Z','CAPTURE');
  refused(c=>c.accounts.pop(),'SCOPE');refused(c=>c.accounts[1].id=101,'SCOPE');refused(c=>c.accounts[1].name='IB-HK','SCOPE');refused(c=>c.accounts[0].id=39000,'SCOPE');
  refused(c=>c.view.id=1.5,'SCOPE');refused(c=>c.view.id='039000','SCOPE');refused(c=>c.report.portfolio_id=39001,'SCOPE');
  refused(c=>c.report=null,'REPORT');refused(c=>delete c.report.sub_totals,'REPORT');refused(c=>c.report.value=1.234,'REPORT');
  refused(c=>c.report.start_date='2026-11-09','DATES');refused(c=>c.report.end_date='2026-11-11','DATES');refused(c=>c.report.include_sales=true,'DATES');
  refused(c=>c.report.grouping='market','GROUP');refused(c=>c.report.custom_group.id=881,'GROUP');refused(c=>c.report.custom_group.name='Other group','GROUP');refused(c=>delete c.report.custom_group,'GROUP');
  refused(c=>c.report.currency.code='NZD','CURRENCY');
  refused(c=>c.report.holdings[1].id=c.report.holdings[0].id,'HOLDING');refused(c=>c.report.holdings[0].instrument.code='','HOLDING');refused(c=>c.report.holdings[0].group_name=' padded','HOLDING');refused(c=>c.report.holdings[0].quantity=-1,'HOLDING');refused(c=>delete c.report.holdings[0].instrument,'HOLDING');
  refused(c=>c.report.holdings[0].limited=true,'HOLDING_LIMITED');refused(c=>delete c.report.holdings[0].limited,'HOLDING_LIMITED');
  refused(c=>c.report.holdings[0].valid_position=false,'HOLDING_POSITION');
  refused(c=>c.report.holdings[0].portfolio.id=999,'HOLDING_ACCOUNT');refused(c=>c.report.holdings[0].portfolio.name='IB-HK','HOLDING_ACCOUNT');refused(c=>c.report.holdings[0].portfolio.consolidated=true,'HOLDING_ACCOUNT');
  refused(c=>c.report.holdings[0].value=-1,'HOLDING_VALUE');refused(c=>c.report.holdings[0].value=1.005,'HOLDING_VALUE');refused(c=>c.report.holdings[0].value=null,'HOLDING_VALUE');refused(c=>c.report.holdings[0].value='110','HOLDING_VALUE');refused(c=>c.report.holdings[0].value=Infinity,'HOLDING_VALUE');
  refused(c=>{const h=structuredClone(c.report.holdings[15]);h.id=9999;c.report.holdings.push(h);},'HOLDING_DUPLICATE');
  refused(c=>c.report.cash_accounts[1].id=c.report.cash_accounts[0].id,'CASH');refused(c=>c.report.cash_accounts[0].name='','CASH');
  refused(c=>c.report.cash_accounts[0].portfolio.id=999,'CASH_ACCOUNT');
  refused(c=>c.report.cash_accounts[0].value=NaN,'CASH_VALUE');
  refused(c=>{const x=structuredClone(c.report.cash_accounts[0]);x.id=9998;c.report.cash_accounts.push(x);},'CASH_DUPLICATE');
  assert.deepEqual([...core.CODES].sort(),[...new Set(core.CODES)].sort());
});

// ---- the API source as its own signed kind, end to end on synthetic data ----
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const NOW=new Date('2026-11-10T10:00:00.000Z');
function apiOriginal(edit=()=>{}){
  const capture=syntheticCapture();capture.view.name='All Together';edit(capture);
  const p=core.project(capture),raw=core.toRaw(p,{reportSha256:'7'.repeat(64)}),bytes=Buffer.from(JSON.stringify(raw));
  const built=createOfficialRatioSourceCore().build(raw,{sourceSha256:sha(bytes),sourceBytes:bytes.length});
  const scope=sha(JSON.stringify([...raw.accounts].sort())),exposure={...createRankedExposureCore(),ALL_TOGETHER_SCOPE_SHA256:scope};
  return {p,raw,bytes,built,scope,exposure,ratio:createFeeRatioCore(exposure,crypto.webcrypto),source:createRatioSourceCore(()=>scope)};
}
async function apiSnapshot(edit){
  const f=apiOriginal(edit),facts=f.source.verifyBrowserSourceAssociations(f.raw,f.built.input,{scopeHash:f.scope,now:NOW});
  const manager=await f.ratio.deriveSnapshotManager('0'.repeat(32),Buffer.alloc(32,7).toString('base64url'),'synthetic-manager-token-not-real-123');
  const model=await buildRatioModel(f.built.input,{kind:'snapshot',targetDate:f.built.input.exposure.summary.asOf,feeAccountingThrough:null,now:NOW,viewCore:f.ratio,previewOnly:true});
  model.book.browserEvidence={...model.book.browserEvidence,integrity:'verified-original-api-association',associationId:'c'.repeat(64),managerScopeId:manager.recipient.scopeId,migrationPending:false,classificationDeltaCents:0,exposureDeltaCents:0};
  model.sourceDates=facts.sourceDates;model.classificationSummary=facts.classificationSummary;
  const inputBytes=Buffer.from(JSON.stringify(f.built.input)),snapshot=createRatioSnapshotCore(f.ratio,f.exposure,createRatioSourceCore,b=>JSON.parse(Buffer.from(b)),crypto.webcrypto);
  const args={originalBytes:new Uint8Array(f.bytes),inputBytes:new Uint8Array(inputBytes),model,recipient:manager.recipient,sourceSha256:sha(f.bytes),inputSha256:sha(inputBytes),now:NOW};
  const original=await snapshot.verifyOriginal(args),packet=await snapshot.candidate({model,recipient:manager.recipient,proof:original,now:NOW}),signed=await snapshot.authenticate(packet,original,manager,{profileSha256:'a'.repeat(64),now:NOW});
  return {...f,facts,manager,model,snapshot,args,signed};
}

test('the ETFs the secondary ranking leaves out are ranked on their own, by the same provider type',async t=>{
  const etf=edit=>apiOriginal(edit).built.input.exposure.summary.secondaryEtfTop5;
  const type=(c,code,value)=>{for(const h of c.report.holdings)if(h.instrument.code===code)h.instrument.friendly_instrument_description_code=value;};
  // The one ETF of the fixture, with its accounts and value; it is not in the stock ranking.
  const base=apiOriginal().built.input.exposure.summary;
  assert.deepEqual(base.secondaryEtfTop5.map(r=>r.securityCode),['TQQQ']);assert.deepEqual(Object.keys(base.secondaryEtfTop5[0]).sort(),['accounts','market','name','securityCode','valueUSD']);
  assert.equal(base.classes[3].top5.some(r=>r.securityCode==='TQQQ'),false);
  // A report without any ETF has an empty ranking, not a missing one.
  assert.deepEqual(etf(c=>type(c,'TQQQ','ordinary_shares')),[]);
  // An earlier original without types has no ETF ranking at all, exactly as it was published.
  const raw=structuredClone(apiOriginal().raw);for(const r of raw.classification.positions)delete r.assetType;
  const bytes=Buffer.from(JSON.stringify(raw));assert.equal(Object.hasOwn(createOfficialRatioSourceCore().build(raw,{sourceSha256:sha(bytes),sourceBytes:bytes.length}).input.exposure.summary,'secondaryEtfTop5'),false);
  // The validating core refuses a ranking that is misplaced, overlaps the stock ranking, is unsorted or has extra fields.
  const exposureCore=createRankedExposureCore(),view=x=>exposureCore.buildRankedExposureView(x),good=structuredClone(apiOriginal().built.input.exposure);
  good.summary.secondaryEtfTop5.push({name:'Synthetic second ETF',securityCode:'ETF2',market:'TEST',accounts:[good.summary.accounts[0]],valueUSD:.01});
  assert.deepEqual(view(good).groups[3].etfTop.map(r=>r.securityCode),['TQQQ','ETF2']);assert.ok(view(good).groups[3].etfTop.every(r=>r.categoryWeightPct>0&&r.portfolioWeightPct>0));
  for(const edit of [x=>x.summary.secondaryEtfTop5.reverse(),x=>{x.summary.secondaryEtfTop5[0].extra=1;},x=>x.summary.secondaryEtfTop5.push({...x.summary.classes[3].top5[0]}),x=>{x.summary.secondaryEtfTop5[1]={...x.summary.secondaryEtfTop5[0]};},
    x=>{x.summary.secondaryEtfTop5[0].accounts=[];},x=>{x.summary.secondaryEtfTop5[0].valueUSD=x.summary.classes[3].totalValueUSD;},x=>{x.summary.secondaryEtfTop5=null;},x=>{x.summary.secondaryEtfTop5=Array.from({length:6},(_,i)=>({...x.summary.secondaryEtfTop5[0],name:'n'+i,securityCode:'C'+i}));}]){
    const bad=structuredClone(good);edit(bad);assert.throws(()=>view(bad));
  }
});
test('a leveraged product ranks with the stock it tracks at asset value, and two named ETFs are one row',()=>{
  // Synthetic positions cloned from the fixture's one ETF: same account, a new code, a new value.
  const add=(c,code,value)=>{const h=structuredClone(c.report.holdings.find(x=>x.instrument.code==='TQQQ'));h.id=9000+c.report.holdings.length;h.instrument.code=code;h.instrument.name='Synthetic '+code;h.value=value;c.report.holdings.push(h);c.report.value=Math.round((c.report.value+value)*100)/100;};
  const s=apiOriginal(c=>{add(c,'GGLL',10);add(c,'CSPX',20);add(c,'MXUS',30);}).built.input.exposure.summary;
  // GGLL joins the larger of the two share classes held, at 10 and not at twice 10; the other class is untouched.
  const goog=s.classes[3].top5.find(r=>r.securityCode==='GOOG'),googl=s.classes[3].top5.find(r=>r.securityCode==='GOOX');
  assert.equal(goog.valueUSD,57.25);assert.deepEqual(goog.sourceHoldings.map(h=>[h.securityCode,h.valueUSD]),[['GOOG',41],['GGLL',10],['GOOG',6.25]]);
  assert.equal(googl.valueUSD,42);assert.equal(Object.hasOwn(googl,'sourceHoldings'),false);
  assert.equal(s.classes[3].top5.filter(r=>r.securityCode!=='GOOG').some(r=>Object.hasOwn(r,'sourceHoldings')),false,'a row of one security carries no parts');
  // The ETF ranking no longer lists the leveraged product, and the two named ETFs are one row named after the larger.
  assert.deepEqual(s.secondaryEtfTop5.map(r=>[r.securityCode,r.valueUSD]),[['TQQQ',130],['MXUS',50]]);
  assert.deepEqual(s.secondaryEtfTop5[1].sourceHoldings.map(h=>[h.securityCode,h.valueUSD]),[['MXUS',30],['CSPX',20]]);
  assert.equal(Object.hasOwn(s.secondaryEtfTop5[0],'sourceHoldings'),false);
  // Nothing is counted twice: the class total is the sum of its positions and cash, as before.
  const plain=apiOriginal().built.input.exposure.summary;assert.equal(Math.round((s.classes[3].totalValueUSD-plain.classes[3].totalValueUSD)*100),6000);
  // A product whose stock is not held ranks under its own code, alone; only one of the two ETFs held is an ordinary row.
  const alone=apiOriginal(c=>{add(c,'TSLL',200);add(c,'CSPX',20);}).built.input.exposure.summary;
  assert.deepEqual(Object.keys(alone.classes[3].top5[0]).sort(),['accounts','market','name','securityCode','valueUSD']);assert.equal(alone.classes[3].top5[0].securityCode,'TSLL');assert.equal(alone.classes[3].top5[0].valueUSD,200);
  assert.deepEqual(alone.secondaryEtfTop5.map(r=>Object.keys(r).length),[5,5]);
  // The validating view keeps the parts, and refuses parts that do not add up, name one security only, or miss the row's own.
  const exposureCore=createRankedExposureCore(),view=x=>exposureCore.buildRankedExposureView(x),good=apiOriginal(c=>{add(c,'GGLL',10);add(c,'CSPX',20);add(c,'MXUS',30);}).built.input.exposure,v=view(good);
  assert.equal(v.groups[3].top.find(r=>r.securityCode==='GOOG').sourceHoldings.length,3);assert.equal(v.groups[3].etfTop[1].sourceHoldings.length,2);
  for(const edit of [x=>{x.summary.secondaryEtfTop5[1].sourceHoldings[0].valueUSD=31;},x=>{x.summary.secondaryEtfTop5[1].sourceHoldings.pop();},x=>{x.summary.secondaryEtfTop5[1].securityCode='ZZZZ';},
    x=>{const r=x.summary.classes[3].top5.find(r=>r.securityCode==='GOOG');r.sourceHoldings=r.sourceHoldings.filter(h=>h.securityCode==='GOOG');},x=>{x.summary.secondaryEtfTop5[0].sourceHoldings=structuredClone(x.summary.secondaryEtfTop5[1].sourceHoldings);}]){
    const bad=structuredClone(good);edit(bad);assert.throws(()=>view(bad));
  }
  // A merged row's return target is its own security alone: the provider has no return for the joined row, and none is
  // worked out. The other class and every single-security row keep the targets they had.
  const returns=createAggregateReturnsCore(),targets=returns.topTargets(good),codes=t=>[...new Set(t.members.map(m=>m.securityCode))];
  assert.deepEqual(codes(targets.find(t=>t.category==='二级市场'&&t.name==='Synthetic GOOG')),['GOOG']);assert.equal(targets.find(t=>t.category==='二级市场'&&t.name==='Synthetic GOOG').members.length,2,'both accounts that hold it');
  assert.deepEqual(codes(targets.find(t=>t.category==='二级市场ETF'&&t.name==='Synthetic MXUS')),['MXUS']);
  assert.equal(targets.some(t=>t.members.some(m=>['GGLL','CSPX'].includes(m.securityCode))),false);
  assert.deepEqual(targets.filter(t=>!['Synthetic GOOG','Synthetic MXUS'].includes(t.name)),returns.topTargets(good,null,true).filter(t=>!['Synthetic GOOG','Synthetic MXUS'].includes(t.name)));
  // Where the provider totals a joined row itself, the target is the whole row; this can be said row by row.
  const whole=returns.topTargets(good,null,true);assert.deepEqual(codes(whole.find(t=>t.name==='Synthetic GOOG')).sort(),['GGLL','GOOG']);assert.deepEqual(codes(whole.find(t=>t.name==='Synthetic MXUS')).sort(),['CSPX','MXUS']);
  const etfId=returns.topId({category:'二级市场ETF',name:'Synthetic MXUS'}),stockId=returns.topId({category:'二级市场',name:'Synthetic GOOG'}),mixed=returns.topTargets(good,null,new Set([etfId]));
  assert.deepEqual(codes(mixed.find(t=>t.name==='Synthetic MXUS')).sort(),['CSPX','MXUS']);assert.deepEqual(codes(mixed.find(t=>t.name==='Synthetic GOOG')),['GOOG']);
  // Reading: each joined row is expected in the form the stored targets use for it, and the check stays exact.
  const same=expected=>stored=>{assert.deepEqual(stored,expected);return 'ok';};
  for(const [stored,ids] of [[targets,[]],[whole,[stockId,etfId]],[mixed,[etfId]]])assert.deepEqual(returns.acceptTop(good,null,stored,same(stored)),{wholeRows:new Set(ids),value:'ok'});
  // Stored targets in neither form are expected as the own-security form, so the exact check refuses them.
  const odd=structuredClone(targets);odd.find(t=>t.name==='Synthetic GOOG').members.pop();assert.throws(()=>returns.acceptTop(good,null,odd,same(odd)));
  assert.throws(()=>returns.acceptTop(good,null,targets,()=>{throw Error('refused');}),{message:'refused'});
  assert.deepEqual(returns.acceptTop(apiOriginal().built.input.exposure,null,null,t=>t.length),{wholeRows:new Set(),value:21});
  // Writing: every joined row is asked for whole; a row the provider totals nothing for is asked again as its own security.
  const asked=[],run=lost=>t=>{asked.push(t);return {topHoldings:{reports:[{unavailable:[]},{unavailable:t.filter(x=>lost.includes(x.name)&&codes(x).length>1).map(x=>({target:{category:x.category,name:x.name},reason:'native-aggregate-not-provided'}))}]}};};
  returns.settleTop(good,run([]));assert.deepEqual(asked,[whole]);
  asked.length=0;returns.settleTop(good,run(['Synthetic GOOG']));assert.deepEqual(asked,[whole,mixed]);
  asked.length=0;returns.settleTop(good,run(['Synthetic GOOG','Synthetic MXUS']));assert.deepEqual(asked,[whole,targets]);
  // A row of one security that has no return does not start a second attempt.
  asked.length=0;returns.settleTop(good,t=>{asked.push(t);return {topHoldings:{reports:[{unavailable:[{target:{category:'二级市场',name:'Synthetic VST'},reason:'native-aggregate-not-provided'}]}]}};});assert.equal(asked.length,1);
  asked.length=0;returns.settleTop(apiOriginal().built.input.exposure,t=>{asked.push(t);return {};});assert.equal(asked.length,1);
});
test('only the provider\'s own asset type removes a holding from the secondary ranking',()=>{
  const top=edit=>apiOriginal(edit).built.input.exposure.summary.classes[3].top5.map(r=>r.securityCode);
  const type=(c,code,value)=>{for(const h of c.report.holdings)if(h.instrument.code===code){if(value===undefined)delete h.instrument.friendly_instrument_description_code;else h.instrument.friendly_instrument_description_code=value;}};
  assert.deepEqual(top(),['GOOG','USSC','OTHER','GOOX','VST']);
  // Every spelling the fee report already treats as an ETF, in any letter case.
  for(const spelling of ['exchange_traded_fund','exchange_traded_funds','etf','ETF','Exchange_Traded_Fund'])assert.deepEqual(top(c=>type(c,'TQQQ',spelling)),['GOOG','USSC','OTHER','GOOX','VST'],spelling);
  // Anything else still ranks: an ordinary share, another fund type, an unknown or a missing type. Never a name or a code.
  for(const other of ['ordinary_shares','managed_fund','bond','something_new',undefined,'','x'.repeat(129)])assert.deepEqual(top(c=>type(c,'TQQQ',other)),['TQQQ','GOOG','USSC','OTHER','GOOX'],String(other).slice(0,20));
  assert.deepEqual(top(c=>{type(c,'TQQQ','ordinary_shares');c.report.holdings.find(h=>h.instrument.code==='TQQQ').instrument.name='Synthetic ETF UCITS ETF';}),['TQQQ','GOOG','USSC','OTHER','GOOX']);
  // The other three classes are never filtered by type.
  assert.equal(apiOriginal(c=>type(c,'F00','etf')).built.input.exposure.summary.classes[0].top5[0].securityCode,'F00');
  // Fail closed rather than publish a wrong or short list: fewer than five non-ETF securities, or a report in which
  // no secondary position carries any type at all (the type field is missing, so nothing could be told apart).
  assert.throws(()=>apiOriginal(c=>type(c,'GOOG','etf')),{message:'RATIO_OFFICIAL_SOURCE_REFUSED'});
  assert.throws(()=>apiOriginal(c=>{for(const h of c.report.holdings)delete h.instrument.friendly_instrument_description_code;}),{message:'RATIO_OFFICIAL_SOURCE_REFUSED'});
  // An earlier API original, written before the type was kept, is still rebuilt exactly as it was published.
  const old=apiOriginal(),raw=structuredClone(old.raw);for(const r of raw.classification.positions)delete r.assetType;
  const bytes=Buffer.from(JSON.stringify(raw)),rebuilt=createOfficialRatioSourceCore().build(raw,{sourceSha256:sha(bytes),sourceBytes:bytes.length});
  assert.deepEqual(rebuilt.input.exposure.summary.classes[3].top5.map(r=>r.securityCode),['TQQQ','GOOG','USSC','OTHER','GOOX']);
  // A mixed original (some positions typed, some not) and a non-string type are refused.
  const mixed=structuredClone(old.raw);delete mixed.classification.positions[0].assetType;assert.throws(()=>createOfficialRatioSourceCore().build(mixed,{sourceSha256:'1'.repeat(64),sourceBytes:10}),{message:'RATIO_OFFICIAL_SOURCE_REFUSED'});
  const bad=structuredClone(old.raw);bad.classification.positions[0].assetType=7;assert.throws(()=>createOfficialRatioSourceCore().build(bad,{sourceSha256:'1'.repeat(64),sourceBytes:10}),{message:'RATIO_OFFICIAL_SOURCE_REFUSED'});
});
test('an API original projects to a direct top five for all four classes and names itself as an API source everywhere',()=>{
  const f=apiOriginal(),input=f.built.input,s=input.exposure.summary;
  assert.equal(f.raw.schemaVersion,'sharesight-api-full-v1');assert.equal(f.raw.source.transport,'official-api');assert.equal(Object.hasOwn(f.raw,'exposure'),false);
  assert.deepEqual(s.classes.map(g=>g.basis),['direct','direct','direct','direct']);
  // The secondary ranking never lists an ETF, however large: the largest holding here is one. The same security in
  // two accounts merges; different securities stay separate.
  assert.deepEqual(s.classes[3].top5.map(r=>[r.securityCode,r.valueUSD,r.accounts]),[['GOOG',47.25,['IB-HK','Synthetic 2']],['USSC',44.5,['IB-HK']],['OTHER',43,['IB-HK']],['GOOX',42,['IB-HK']],['VST',40,['IB-HK']]]);
  // The ETF is only left out of the ranking: it still counts in the class total and in the classification.
  assert.equal(s.classes[3].totalValueUSD,(13000+4725+4450+4300+4200+4000+1200)/100);
  assert.equal(f.raw.classification.positions.find(x=>x.securityCode==='TQQQ').assetType,'exchange_traded_fund');
  assert.equal(s.residualETFs.valueUSD,0);assert.equal(s.sourceReportSHA256,'7'.repeat(64));assert.equal(Object.hasOwn(s,'sourceXlsxSHA256'),false);
  assert.deepEqual([s.source.report,s.source.groupBy,s.source.show],['API V3 Performance','Custom group','All holdings']);assert.equal(input.exposure.retrievedAtBasis,'Sharesight API 响应接收时间');
  const p=input.book.provenance;
  assert.deepEqual([p.transport,p.observedAtBasis,p.reportTotalDeltaCents],['official-api','api-response-received',f.p.totals.reportDeltaCents]);
  for(const k of ['exposureCapturedAt','downloadCompletedAt'])assert.equal(Object.hasOwn(p,k),false,k);
  assert.equal(input.book.ib.holdings.every(h=>h.valueBasis==='api-report-value'),true);
  assert.equal(input.classification.totalValueUSD,f.p.totals.rowsCents/100);
  const view=f.exposure.buildRankedExposureView(input.exposure);
  assert.equal(view.groups[3].directOnly,true);assert.equal(view.sourceReportSha256,'7'.repeat(64));assert.equal(Object.hasOwn(view,'sourceXlsxSha256'),false);
  assert.doesNotMatch(JSON.stringify(input),/workbook|xlsx|mtime|libfile|Tools Exposure|preserved-browser-source/i);
});

test('the API original is rebuilt exactly; edits, the wrong basis, a large total difference, staleness and workbook labels are refused',()=>{
  const f=apiOriginal(),ok=()=>f.source.verifyBrowserSourceAssociations(f.raw,f.built.input,{scopeHash:f.scope,now:NOW});
  const facts=ok();assert.equal(Object.hasOwn(facts,'companyExposure'),false);assert.deepEqual(facts.sourceDates,{classification:'2026-11-10',exposure:'2026-11-10'});
  for(const mutate of [i=>i.classification.totalValueUSD++,i=>i.exposure.summary.classes[3].top5[0].valueUSD--,i=>i.book.provenance.transport='official-workbooks',i=>i.exposure.summary.source.report='Tools Exposure',i=>i.book.provenance.reportTotalDeltaCents++,i=>i.book.ib.holdings[0].valueBasis='preserved-browser-source']){
    const input=structuredClone(f.built.input);mutate(input);assert.throws(()=>f.source.verifyBrowserSourceAssociations(f.raw,input,{scopeHash:f.scope,now:NOW}));
  }
  assert.throws(()=>f.source.verifyBrowserSourceAssociations(f.raw,f.built.input,{scopeHash:'0'.repeat(64),now:NOW}));
  for(const at of ['2026-11-10T08:59:59.000Z','2026-11-11T21:00:01.000Z','2026-11-15T16:00:00.000Z'])assert.throws(()=>f.source.verifyBrowserSourceAssociations(f.raw,f.built.input,{scopeHash:f.scope,now:new Date(at)}),undefined,at);
  const official=createOfficialRatioSourceCore(),build=(raw,options={})=>{const b=Buffer.from(JSON.stringify(raw));return official.build(raw,{sourceSha256:sha(b),sourceBytes:b.length,...options});};
  assert.throws(()=>build(f.raw,{directSecondary:false}),/RATIO_OFFICIAL_SOURCE_REFUSED/);
  for(const edit of [r=>r.source.transport='official-workbook-exports',r=>r.classification.captureTimeBasis='original-download-file-mtime',r=>r.classification.reportTotalDeltaCents=101,r=>r.classification.reportTotalDeltaCents=.5,r=>r.sources.push({...r.sources[0]}),r=>r.sources[0].route='other',r=>r.coverage.etfLookThroughIncluded=true,r=>r.exposure={rows:[]},r=>r.classification.asOf='2026-11-11',r=>r.classification.positions[0].valueUSD=-1,r=>r.accounts.pop()]){
    const raw=structuredClone(f.raw);edit(raw);assert.throws(()=>build(raw),/RATIO_OFFICIAL_SOURCE_REFUSED/);
  }
  // An API summary cannot be passed off as, or mixed with, a workbook summary.
  for(const edit of [e=>{e.summary.sourceXlsxSHA256=e.summary.sourceReportSHA256;},e=>{e.summary.source.report='Tools Exposure';},e=>{e.retrievedAtBasis='原始官方导出文件mtime（非独立下载完成时间）';},e=>{e.summary.residualETFs={valueUSD:1,weightTotalPct:1/e.summary.totalValueUSD*100,weightSecondaryClassPct:1/e.summary.classes[3].totalValueUSD*100};},e=>{e.summary.classes[3].basis='Exposure individual security direct plus ETF look-through, includes cash in class denominator';}]){
    const e=structuredClone(f.built.input.exposure);edit(e);assert.throws(()=>f.exposure.buildRankedExposureView(e));
  }
  assert.throws(()=>core.toRaw({...f.p,view:{id:'1',name:'Other view'}},{reportSha256:'7'.repeat(64)}),{message:'RATIO_API_SOURCE_SCOPE'});
  assert.throws(()=>core.toRaw(f.p,{reportSha256:'short'}),{message:'RATIO_API_SOURCE_SCOPE'});
});

test('an API source signs as its own kind without a Library version, renders API wording only, and cannot be relabelled either way',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  assert.equal(result.source.kind,'complete-official-api-association');assert.equal(Object.hasOwn(result.source,'libraryVersion'),false);
  assert.deepEqual(result.source.sourceDates,{classification:'2026-11-10',exposure:'2026-11-10'});assert.equal(Object.hasOwn(result.model,'companyExposure'),false);
  const html=f.ratio.render(result.model);
  for(const text of ['来源：Sharesight 官方 API（合并视图 All Together 分类报表）','API 响应逐行投影、账户范围与响应字节哈希已核验。','API 响应接收 2026-11-10T09:00:00.000Z','报表总额与逐行合计相差 0.00 USD','时间依据 Sharesight API 响应接收时间','持仓来源截至 2026-11-10','资产分类与持仓均截至 2026-11-10，取自同一份 API 报表','二级市场 · 股票前五','二级市场 · ETF前五','不做ETF穿透，ETF按其自身市值列示'])assert.ok(html.includes(text),text);
  // The stock and ETF rankings show the security code, with the name as the hover title; fund rankings keep names.
  const ranking=h=>html.split('<h3>二级市场 · '+h+'</h3>')[1].split('</section>')[0];
  assert.match(ranking('股票前五'),/data-security-code="GOOG" title="Synthetic GOOG">1\. GOOG</);assert.doesNotMatch(ranking('股票前五'),/\d\. Synthetic /);
  assert.match(ranking('ETF前五'),/data-security-code="TQQQ" title="Synthetic TQQQ">1\. TQQQ</);assert.doesNotMatch(ranking('ETF前五'),/\d\. Synthetic /);
  assert.match(html.split('<h3>PE/VC · 持仓前五</h3>')[1].split('</section>')[0],/>1\. Synthetic /);
  assert.doesNotMatch(html,/工作簿|mtime|Library|浏览器快照|Exposure 估值|ETF Residual|Top500|公司经济敞口|undefined/);
  // Signing refuses a Library version on an API original, and any relabelling of the kind or the sealed model.
  await assert.rejects(f.snapshot.verifyOriginal({...f.args,libraryVersion:0}),/RATIO_SNAPSHOT_REFUSED/);
  const library=structuredClone(f.model);library.book.browserEvidence.integrity='verified-original-library-association';library.book.browserEvidence.sourceVersion=0;
  await assert.rejects(f.ratio.validateModel(library));
  const company=structuredClone(f.model);company.companyExposure={};await assert.rejects(f.ratio.validateModel(company));
  for(const edit of [b=>{b.source.kind='complete-official-workbook-association';},b=>{b.source.kind='complete-official-workbook-association';b.source.libraryVersion=0;},b=>{b.source.libraryVersion=0;},b=>{delete b.source.datePolicy;}]){
    const packet=structuredClone(f.signed);edit(packet.body);await assert.rejects(f.snapshot.verify(packet,f.manager,{now:NOW}),/RATIO_SNAPSHOT_REFUSED/);
  }
  const stale=await f.snapshot.verify(f.signed,f.manager,{now:new Date('2026-11-12T00:00:00.000Z')});assert.equal(stale.stale,true);
});

// ---- API performance beside an API allocation, in one original ----
const REPORT_ID=n=>'apireport_'+String(n).repeat(32);
function apiPerformance(accounts,edit=()=>{}){
  const member=(securityCode,market)=>({account:'IB-HK',market,securityCode});
  const stock=[member('VST','NYSE'),member('USSC','TEST')],tech=[member('GOOG','NASDAQ')];
  const row=(name,members,n,returnPct,unit)=>({scope:{type:'classification',name,parent:null},members,sourceSheet:'sub_totals',sourceRow:n,returnPct,unit,termEvidence:{type:'unknown'}});
  const report=(period,startDate,n,unit)=>({period,startDate,endDate:'2026-11-10',includeClosed:true,calculationMethod:'sharesight-native',currency:'USD',cashPerformance:'unknown',
    source:{apiReportId:REPORT_ID(n),sha256:String(n).repeat(64),locator:'report.sub_totals'},rows:[row('美国底仓',stock,1,7.25,unit),row('美国科技',tech,2,-3.5,unit)],unavailable:[{scope:{type:'portfolio',name:'All Together',parent:null},reason:'native-aggregate-not-provided'}]});
  const dated=(m,startDate,dateKind,n)=>({...m,startDate,dateKind,sourceFileId:REPORT_ID(3),sourceLocator:'holdings['+n+'].inception_date'});
  const performance={schema:'fee-console.ratio-performance-source.v2',provider:'Sharesight',transport:'official-api',currency:'USD',asOf:'2026-11-10',accounts:[...accounts],
    reports:[report('all','2018-01-01',1,'p.a.'),report('oneYear','2025-11-10',2,'period')],
    inceptionEvidence:{schema:'fee-console.ratio-inception-source.v2',capturedAt:'2026-11-10T09:01:00.000Z',includeClosed:true,sources:[{apiReportId:REPORT_ID(3),sha256:'3'.repeat(64),locator:'member holdings listings'}],
      sourceCaptures:[{apiReportId:REPORT_ID(3),capturedAt:'2026-11-10T09:01:00.000Z',sourceKind:'sharesight-api-holdings'}],
      members:[dated(stock[0],'2019-03-04','holding-opening-balance',1),dated(stock[1],'2020-06-01','holding-inception',2),dated(tech[0],'2021-02-03','holding-inception',3)]}};
  edit(performance);return performance;
}
function apiWrapped(edit){
  const a=apiOriginal(),performance=apiPerformance(a.raw.accounts,edit);
  const raw={schemaVersion:'sharesight-private-performance-v1',accounts:[...a.raw.accounts],allocation:a.raw,performance,performanceCapturedAt:'2026-11-10T09:02:00.000Z'},bytes=Buffer.from(JSON.stringify(raw));
  const allocation=createOfficialRatioSourceCore().build(a.raw,{sourceSha256:sha(bytes),sourceBytes:bytes.length}).input;
  return {...a,raw,bytes,performance,input:{...allocation,schema:'fee-console.ratio-sources.v3',performance:structuredClone(performance)}};
}
test('API performance is carried only beside an API allocation; refs, locators and first-buy kinds are API ones and an opening-balance start is flagged',()=>{
  const f=apiWrapped(),facts=f.source.verifyBrowserSourceAssociations(f.raw,f.input,{scopeHash:f.scope,now:NOW});
  assert.deepEqual(facts.sourceDates,{classification:'2026-11-10',exposure:'2026-11-10',performance:'2026-11-10'});assert.equal(Object.hasOwn(facts,'companyExposure'),false);
  const view=createAggregateReturnsCore().build(f.performance,{expectedAccounts:f.raw.accounts,expectedAsOf:'2026-11-10'}),item=name=>view.items.find(i=>i.scope.name===name).periods;
  // The earliest member of this class began as an opening balance: that recorded date is used and marked.
  assert.deepEqual([item('美国底仓').all.investmentStartDate,item('美国底仓').all.investmentStartBasis,item('美国底仓').all.status,item('美国底仓').oneYear.status],['2019-03-04','opening-balance-record','annualised','period-return']);
  assert.deepEqual([item('美国科技').all.investmentStartDate,Object.hasOwn(item('美国科技').all,'investmentStartBasis')],['2021-02-03',false]);
  assert.deepEqual(item('美国底仓').all.source,{apiReportId:REPORT_ID(1),sha256:'1'.repeat(64),locator:'sub_totals[1].total_gain_percent'});
  assert.doesNotMatch(JSON.stringify(view),/libfile_|!O|!N|browser-first-recorded-buy|workbook/i);
  // The start-date line says when its start is an opening-balance record, and only then.
  const returns=createAggregateReturnsCore(),line=name=>returns.renderInline(returns.select(view,{type:'classification',name,parent:null}));
  assert.match(line('美国底仓'),/2019-03-04 至 2026-11-10（起点为 Sharesight 期初余额记录日，可能晚于实际买入）/);assert.match(line('美国科技'),/2021-02-03 至 2026-11-10(?!（起点)/);
  // Neither kind passes as the other, in whole or in part.
  const build=p=>createAggregateReturnsCore().build(p,{expectedAccounts:f.raw.accounts,expectedAsOf:'2026-11-10'});
  for(const edit of [p=>{delete p.transport;},p=>{p.transport='official-workbooks';},p=>{p.reports[0].source={libraryFileId:'libfile_'+'1'.repeat(32),version:0,sha256:'1'.repeat(64),locator:'x'};},p=>{p.inceptionEvidence.sourceCaptures[0].sourceKind='browser-first-recorded-buy';},p=>{p.inceptionEvidence.sourceCaptures[0].sourceKind='verified-historical-archive';},p=>{p.inceptionEvidence.schema='fee-console.ratio-inception-source.v1';delete p.inceptionEvidence.sourceCaptures;},p=>{p.inceptionEvidence.members[0].dateKind='browser-first-recorded-buy';},p=>{p.inceptionEvidence.members[0].startDate='2017-12-31';},p=>{p.inceptionEvidence.members.pop();}])
    {const p=apiPerformance(f.raw.accounts,edit);assert.throws(()=>build(p),/RATIO_PERFORMANCE_REFUSED/);}
  // A workbook performance source may not use the API-only opening-balance kind.
  const workbook=apiPerformance(f.raw.accounts,p=>{delete p.transport;for(const r of p.reports)r.source={libraryFileId:'libfile_'+r.source.apiReportId.slice(-32),version:0,sha256:r.source.sha256,locator:'Native Total cells'};delete p.inceptionEvidence;});
  assert.equal(build(workbook).items.length,3);
  // Mixed originals are refused by the association check in both directions.
  const mixed=apiWrapped();mixed.raw.performance=workbook;mixed.input.performance=structuredClone(workbook);
  assert.throws(()=>mixed.source.verifyBrowserSourceAssociations(mixed.raw,mixed.input,{scopeHash:mixed.scope,now:NOW}),/RATIO_BROWSER_EVIDENCE_REFUSED/);
  const edited=structuredClone(f.input);edited.performance.reports[0].rows[0].returnPct=8;
  assert.throws(()=>f.source.verifyBrowserSourceAssociations(f.raw,edited,{scopeHash:f.scope,now:NOW}));
});

test('an API original with performance signs as the API kind and its signed dates include performance',async()=>{
  const f=apiWrapped(),facts=f.source.verifyBrowserSourceAssociations(f.raw,f.input,{scopeHash:f.scope,now:NOW});
  const manager=await f.ratio.deriveSnapshotManager('0'.repeat(32),Buffer.alloc(32,7).toString('base64url'),'synthetic-manager-token-not-real-123');
  const model=await buildRatioModel(f.input,{kind:'snapshot',targetDate:f.input.exposure.summary.asOf,feeAccountingThrough:null,now:NOW,viewCore:f.ratio,previewOnly:true});
  model.book.browserEvidence={...model.book.browserEvidence,integrity:'verified-original-api-association',associationId:'c'.repeat(64),managerScopeId:manager.recipient.scopeId,migrationPending:false,classificationDeltaCents:0,exposureDeltaCents:0};
  model.sourceDates=facts.sourceDates;model.classificationSummary=facts.classificationSummary;model.performance=facts.performance;
  const inputBytes=Buffer.from(JSON.stringify(f.input)),snapshot=createRatioSnapshotCore(f.ratio,f.exposure,createRatioSourceCore,b=>JSON.parse(Buffer.from(b)),crypto.webcrypto);
  const args={originalBytes:new Uint8Array(f.bytes),inputBytes:new Uint8Array(inputBytes),model,recipient:manager.recipient,sourceSha256:sha(f.bytes),inputSha256:sha(inputBytes),now:NOW};
  const original=await snapshot.verifyOriginal(args),signed=await snapshot.authenticate(await snapshot.candidate({model,recipient:manager.recipient,proof:original,now:NOW}),original,manager,{profileSha256:'a'.repeat(64),now:NOW});
  const result=await snapshot.verify(signed,manager,{now:NOW});
  assert.equal(result.source.kind,'complete-official-api-association');assert.deepEqual(result.source.sourceDates,{classification:'2026-11-10',exposure:'2026-11-10',performance:'2026-11-10'});
  assert.equal(result.model.performance.transport,'official-api');
  const html=f.ratio.render(result.model);assert.match(html,/来源：Sharesight 官方 API/);assert.doesNotMatch(html,/工作簿|mtime|Library|undefined/);
  await assert.rejects(snapshot.verifyOriginal({...args,libraryVersion:0}),/RATIO_SNAPSHOT_REFUSED/);
  // The sealed model cannot pair an API book with workbook-labelled performance.
  const relabelled=structuredClone(model);delete relabelled.performance.transport;await assert.rejects(f.ratio.validateModel(relabelled));
});
// Owner 2026-11-18: one account now carries a margin balance, so its cash is negative and stays that way.
test('a negative cash balance in one account is carried as given, from the report to the rendered page',async()=>{
  const margin=c=>{const a=c.accounts[5];c.report.cash_accounts.push({id:7999,key:7999,name:'Synthetic margin cash',source:'manual',value:-3,currency:{code:'USD'},portfolio:{id:a.id,consolidated:false,name:a.name}});c.report.value=Math.round(c.report.value*100-300)/100;};
  const c=syntheticCapture();margin(c);const p=core.project(c);
  assert.deepEqual(p.cashAccounts.map(r=>r.valueUSD),[6,6,-3]);
  const f=await apiSnapshot(margin),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),html=f.ratio.render(result.model);
  assert.match(html,/<span>Synthetic 3<\/span><span>USD -3\.00<\/span>/);assert.doesNotMatch(html,/NaN|undefined/);
  // A value that is not a number is still refused.
  refused(x=>x.report.cash_accounts[0].value=NaN,'CASH_VALUE');
});

// Owner's source 2026-11-28: a loan recorded as negative cash exceeded the cash and defensive assets together.
test('the cash class may total below zero and is shown with its sign; no other class may',async()=>{
  // Synthetic: twelve more stocks so the two rankings stay inside the class total, and a loan of 300 against 12 of cash.
  const loan=c=>{for(let i=0;i<12;i++){const h=structuredClone(c.report.holdings.find(x=>x.instrument.code==='VST'));h.id=9100+i;h.instrument.code='S'+i;h.instrument.name='Synthetic S'+i;h.value=200;c.report.holdings.push(h);c.report.value=Math.round(c.report.value*100+20000)/100;}
    const a=c.accounts[5];c.report.cash_accounts.push({id:7999,key:7999,name:'Synthetic loan',source:'manual',value:-300,currency:{code:'USD'},portfolio:{id:a.id,consolidated:false,name:a.name}});c.report.value=Math.round(c.report.value*100-30000)/100;};
  const f=await apiSnapshot(loan),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),html=f.ratio.render(result.model),groups=result.model.classificationSummary.assetAllocation.groups;
  assert.deepEqual(groups.map(g=>[g.name,g.valueCents<0]),[['PE/VC',false],['对冲基金',false],['常青基金',false],['股票市场',false],['现金类',true],['主题投资',false]]);
  const cash=groups[4];assert.equal(cash.valueCents,-28800);
  assert.match(html,/-7\.06%／5%<\/small><\/td><td><span class="ratio-money-precise">-288\.00<\/span><small class="ratio-target-gap"[^>]*>\(\+491\.93\)<\/small>/);assert.doesNotMatch(html,/NaN|undefined|Infinity/);
  assert.match(html,/data-exit-rows="[^"]*-28800[^"]*"/);
  // cash-borrowed:v1 — the loan is kept beside the net figure, and the row adds the class before borrowing (12.00).
  assert.equal(cash.borrowedCents,-30000);assert.deepEqual(groups.map(g=>Object.hasOwn(g,'borrowedCents')),[false,false,false,false,true,false]);
  assert.match(html,/-7\.06%／5%<\/small><\/td>/);assert.ok(html.includes('</tr><tr class="ratio-adjust-row"><td colspan="3"><span class="ratio-adjust"><span>不含借款</span><b>0.29%</b><b>12.00</b></span></td></tr>'));assert.equal(html.split('不含借款').length,2);assert.doesNotMatch(html,/ratio-cash-gross/);
  // A snapshot published before this field still validates and simply has no second line.
  {const old=structuredClone(result.model);delete old.classificationSummary.assetAllocation.groups[4].borrowedCents;await f.ratio.validateModel(old);assert.doesNotMatch(f.ratio.render(old),/不含借款/);}
  // The field is refused anywhere else, when it is not below zero, and when it would leave the rest of the class negative.
  for(const edit of [g=>{g[3].borrowedCents=-1;},g=>{g[4].borrowedCents=0;},g=>{g[4].borrowedCents=30000;},g=>{g[4].borrowedCents=-28799;},g=>{g[4].borrowedCents=-300.5;}]){const bad=structuredClone(result.model);edit(bad.classificationSummary.assetAllocation.groups);await assert.rejects(f.ratio.validateModel(bad));}
  // The same sign on any other class is still refused.
  for(const i of [0,1,2,3,5]){const bad=structuredClone(result.model);const g=bad.classificationSummary.assetAllocation.groups;g[i].valueCents=-Math.abs(g[i].valueCents)-1;await assert.rejects(f.ratio.validateModel(bad));}
});
test('the page shows each ranking\'s subtotal and names every security of a merged row',async()=>{
  const add=(c,code,value)=>{const h=structuredClone(c.report.holdings.find(x=>x.instrument.code==='TQQQ'));h.id=9000+c.report.holdings.length;h.instrument.code=code;h.instrument.name='Synthetic '+code;h.value=value;c.report.holdings.push(h);c.report.value=Math.round((c.report.value+value)*100)/100;};
  const f=await apiSnapshot(c=>{add(c,'GGLL',10);add(c,'CSPX',20);add(c,'MXUS',30);}),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),html=f.ratio.render(result.model);
  const ranking=h=>html.split('<h3>'+h+'</h3>')[1].split('</section>')[0];
  // Stocks: 57.25 + 44.50 + 43 + 42 + 40 = 226.75 of a class of 418.75 (synthetic).
  assert.match(ranking('二级市场 · 股票前五'),/<p class="ratio-top-sum">前五合计 [^<]*226\.75 · 占本类 54\.15%<\/p>/);
  assert.match(ranking('二级市场 · 股票前五'),/title="Synthetic GOOG">1\. Alphabet<span class="ratio-top-codes">GOOG · GGLL<\/span>/);assert.match(ranking('二级市场 · 股票前五'),/合并持仓 · 3笔/);
  // ETFs: fewer than five rows say how many they are.
  assert.match(ranking('二级市场 · ETF前五'),/<p class="ratio-top-sum">共 2 项合计 [^<]*180\.00 · 占本类 42\.99%<\/p>/);
  assert.match(ranking('二级市场 · ETF前五'),/2\. 美国大中盘<span class="ratio-top-codes">MXUS · CSPX<\/span>/);
  // A row of one security has neither a name of its own nor a second line.
  assert.match(ranking('二级市场 · 股票前五'),/>2\. USSC<span class="ratio-holding-accounts">/);
  // The three fund classes carry the same line.
  for(const h of ['PE/VC','对冲基金','常青基金'])assert.match(ranking(h+' · 持仓前五'),/class="ratio-top-sum">前五合计 /);
  assert.ok(html.includes('同一公司的不同股份类别合并为一行，其个股杠杆产品按自身市值并入；CSPX 与 MXUS 合并为一行。'));
});

test('the share classes of one company are one named row, and a name belongs to joined rows only',()=>{
  // Synthetic: a second share class and a sixth stock beside the fixture's five, and the leveraged product.
  const add=(c,from,code,value)=>{const h=structuredClone(c.report.holdings.find(x=>x.instrument.code===from));h.id=9000+c.report.holdings.length;h.instrument.code=code;h.instrument.name='Synthetic '+code;h.value=value;c.report.holdings.push(h);c.report.value=Math.round((c.report.value+value)*100)/100;};
  const built=apiOriginal(c=>{add(c,'VST','GOOGL',30);add(c,'VST','SIXTH',20);add(c,'TQQQ','GGLL',10);add(c,'TQQQ','CSPX',20);}).built.input.exposure,s=built.summary,row=s.classes[3].top5[0];
  // GOOG 41 + 6.25, GOOGL 30 and GGLL 10 are one row of 87.25, led by the larger share class and named once.
  assert.deepEqual([row.securityCode,row.name,row.label,row.valueUSD],['GOOG','Synthetic GOOG','Alphabet',87.25]);
  assert.deepEqual(row.sourceHoldings.map(h=>[h.securityCode,h.valueUSD]),[['GOOG',41],['GOOGL',30],['GGLL',10],['GOOG',6.25]]);
  assert.deepEqual(s.classes[3].top5.map(r=>r.securityCode),['GOOG','USSC','OTHER','GOOX','VST']);
  // A larger second class leads the row instead; the leveraged product never does while a share class is held.
  const other=apiOriginal(c=>{add(c,'VST','GOOGL',90);add(c,'VST','SIXTH',20);add(c,'TQQQ','GGLL',500);}).built.input.exposure.summary.classes[3].top5[0];
  assert.deepEqual([other.securityCode,other.label,other.valueUSD],['GOOGL','Alphabet',637.25]);
  // One of two named ETFs held alone is an ordinary row: no parts and no name.
  assert.deepEqual(Object.keys(s.secondaryEtfTop5.find(r=>r.securityCode==='CSPX')).sort(),['accounts','market','name','securityCode','valueUSD']);
  // The view carries the name; a name on a single-security row, an empty or marked-up one, or one on a fund row is refused.
  const exposureCore=createRankedExposureCore(),view=x=>exposureCore.buildRankedExposureView(x);
  assert.equal(view(built).groups[3].top[0].label,'Alphabet');assert.equal(Object.hasOwn(view(built).groups[3].top[1],'label'),false);
  for(const edit of [x=>{x.summary.classes[3].top5[1].label='Alone';},x=>{x.summary.classes[3].top5[0].label='';},x=>{x.summary.classes[3].top5[0].label='<b>x</b>';},x=>{x.summary.classes[3].top5[0].label='x'.repeat(25);},
    x=>{x.summary.classes[2].top5[0].label='Fund';},x=>{x.summary.secondaryEtfTop5[0].label='Alone';}]){const bad=structuredClone(built);edit(bad);assert.throws(()=>view(bad));}
  // Return targets: the whole row is all three securities, its own security is the leading share class alone.
  const returns=createAggregateReturnsCore(),codes=t=>[...new Set(t.members.map(m=>m.securityCode))].sort(),pick=list=>list.find(t=>t.category==='二级市场'&&t.name==='Synthetic GOOG');
  assert.deepEqual(codes(pick(returns.topTargets(built,null,true))),['GGLL','GOOG','GOOGL']);assert.deepEqual(codes(pick(returns.topTargets(built))),['GOOG']);
});

// leverage-exposure:v1 (owner request 2026-11-28). The synthetic fixture holds one 3x product worth 130 in the theme class.
test('a stock class with a leveraged product also shows its exposure at the product\'s multiple',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),html=f.ratio.render(result.model),asset=result.model.classificationSummary.assetAllocation,groups=asset.groups,g=groups[5];
  // Twice the product's own value is added as exposure; the class's assets and the six-class total are untouched.
  assert.deepEqual(groups.map(x=>Object.hasOwn(x,'leveragedExtraCents')),[false,false,false,false,false,true]);
  assert.equal(g.valueCents,13000);assert.equal(g.leveragedExtraCents,26000);assert.equal(groups.reduce((n,x)=>n+x.valueCents,0),asset.totalCents);
  assert.ok(html.includes('</tr><tr class="ratio-adjust-row"><td colspan="3"><span class="ratio-adjust"><span>杠杆折算</span><b>'+(39000/asset.totalCents*100).toFixed(2)+'%</b><b>390.00</b></span></td></tr>'));assert.equal(html.split('<tr class="ratio-adjust-row">').length,2);assert.doesNotMatch(html,/NaN|undefined|Infinity/);
  // A snapshot without the field validates and shows no second line (only the note mentions the term).
  {const old=structuredClone(result.model);delete old.classificationSummary.assetAllocation.groups[5].leveragedExtraCents;await f.ratio.validateModel(old);assert.doesNotMatch(f.ratio.render(old),/ratio-adjust-row/);}
  // Refused on a class that holds no stocks, when not above zero, when not whole cents, and beyond what a 3x product can add.
  for(const edit of [x=>{x[2].leveragedExtraCents=1;},x=>{x[4].leveragedExtraCents=1;},x=>{x[5].leveragedExtraCents=0;},x=>{x[5].leveragedExtraCents=-5;},x=>{x[5].leveragedExtraCents=1.5;},x=>{x[5].leveragedExtraCents=26001;}]){const bad=structuredClone(result.model);edit(bad.classificationSummary.assetAllocation.groups);await assert.rejects(f.ratio.validateModel(bad));}
  // The stock class may carry it too.
  {const ok=structuredClone(result.model);ok.classificationSummary.assetAllocation.groups[3].leveragedExtraCents=100;await f.ratio.validateModel(ok);}
});

// month-end:v1 (owner request 2026-11-29). Synthetic figures only.
test('a snapshot may carry the six totals of the previous month end, shown as a second body beside a two-way switch',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),asset=result.model.classificationSummary.assetAllocation,asOf=result.model.classificationSummary.asOf;
  // Without it nothing of the kind is rendered: an earlier snapshot reads exactly as before.
  {const html=f.ratio.render(result.model);assert.doesNotMatch(html,/ratio-month-switch|ratio-month-end/);}
  const prior=new Date(Date.UTC(Number(asOf.slice(0,4)),Number(asOf.slice(5,7))-1,0)).toISOString().slice(0,10);
  const withMonth=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;a.monthEnd={asOf:prior,totalCents:100000,valueCents:[30000,20000,25000,20000,-5000,10000]};edit?.(a.monthEnd,m);return m;};
  const model=withMonth();await f.ratio.validateModel(model);const html=f.ratio.render(model);
  assert.ok(html.includes('<div class="ratio-month-switch" role="group" aria-label="显示哪一天的数字"><button type="button" data-ratio-month="1">上月末 '+prior+'</button><button type="button" data-ratio-month="0">最新 '+asOf+'</button></div><table class="ratio-overview-table">'));
  // The latest body stays first and untouched; the month-end body follows with its own shares, signed cash and target gaps, and no returns.
  const table=html.slice(html.indexOf('<table class="ratio-overview-table">'),html.indexOf('</table>')),bodies=table.split('<tbody');
  assert.equal(bodies.length,3);assert.ok(bodies[1].startsWith('>'));assert.ok(bodies[2].startsWith(' class="ratio-month-end">'));
  assert.equal(bodies[2].split('<tr>').length,7);assert.doesNotMatch(bodies[2],/ratio-adjust-row|ratio-return-compact/);
  assert.match(bodies[2],/PE\/VC<small class="ratio-overview-weights">30\.00%／0%<\/small><\/td><td><span class="ratio-money-precise">300\.00<\/span><small class="ratio-target-gap"[^>]*>\(-300\.00\)<\/small><\/td><td><\/td><\/tr>/);
  assert.match(bodies[2],/-5\.00%／5%<\/small><\/td><td><span class="ratio-money-precise">-50\.00<\/span><small class="ratio-target-gap"[^>]*>\(\+100\.00\)<\/small>/);
  assert.ok(html.includes('<div class="ratio-total-summary ratio-month-end"><div class="ratio-total-heading"><h3>总资产（USD）· 截至 '+prior+'</h3><div class="ratio-total-value"><span class="ratio-money-precise">1,000.00</span></div></div></div>'));
  assert.equal(f.ratio.render(result.model),html.replace(/<div class="ratio-month-switch".*?<\/div>/,'').replace(/<tbody class="ratio-month-end">.*?<\/tbody>/,'').replace(/<div class="ratio-total-summary ratio-month-end">.*?<\/div><\/div><\/div>/,''));
  assert.doesNotMatch(html,/NaN|undefined|Infinity/);
  // Refused shapes: any other day, a total that is not the sum, a negative class other than cash, a wrong count, an extra key.
  const day=n=>new Date(Date.parse(prior+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
  for(const edit of [e=>{e.asOf=day(-1);},e=>{e.asOf=day(1);},e=>{e.asOf=asOf;},e=>{e.asOf=day(-31);},e=>{e.asOf='2026-13-01';},e=>{e.totalCents=100001;},e=>{e.totalCents=0;e.valueCents=[0,0,0,0,0,0];},e=>{e.valueCents[0]=-30000;e.totalCents=40000;},
    e=>{e.valueCents=e.valueCents.slice(0,5);e.totalCents=90000;},e=>{e.valueCents[1]=20000.5;},e=>{e.extra=1;},e=>{delete e.asOf;},(e,m)=>{m.classificationSummary.assetAllocation.monthEnd=null;}])
    await assert.rejects(f.ratio.validateModel(withMonth(edit)));
});

// shadow:v1 (owner request 2026-11-29). Synthetic figures only.
test('a fund may carry a simulated benchmark value, shown as its own folded table and plainly called a simulation',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),before=f.ratio.render(result.model);
  assert.doesNotMatch(before,/ratio-shadow|影子/);
  const withShadow=edit=>{const m=structuredClone(result.model),hedge=m.classificationSummary.fundDistributions[1].groups[0].holdings;hedge[0].shadowCents=9000;hedge[1].shadowCents=12000;hedge[2].shadowCents=-500;edit?.(hedge,m);return m;};
  const model=withShadow();await f.ratio.validateModel(model);const html=f.ratio.render(model);
  const hedge=model.classificationSummary.fundDistributions[1].groups[0].holdings,cards=html.split('<section class="card ratio-fund-distribution">');
  // Only the hedge card has it; the evergreen card and everything outside the folded block are byte for byte what they were.
  assert.equal(html.split('<details class="ratio-shadow">').length,2);assert.doesNotMatch(cards[1],/ratio-shadow/);assert.match(cards[2],/<details class="ratio-shadow"><summary>持有期间对照 · 标普 500（模拟）<\/summary>/);
  assert.equal(html.replace(/<details class="ratio-shadow">.*?<\/details><\/details>/,''),before);
  const block=html.slice(html.indexOf('<details class="ratio-shadow">')),money=n=>Math.round(n/100).toLocaleString('en-US');
  const actual=hedge[0].valueCents+hedge[1].valueCents+hedge[2].valueCents;
  assert.ok(block.includes('已比较 3 笔：实际合计 USD '+money(actual)+'，投标普合计 USD 205；另有 '+(hedge.length-3)+' 笔未比较。'));
  // Largest difference first; a fund ahead of its shadow is marked one way, a fund behind it the other; a negative shadow is shown as such.
  const rows=block.slice(block.indexOf('<tbody>'),block.indexOf('</tbody>')).split('<tr>').slice(1),gaps=[hedge[2],hedge[0],hedge[1]].map(h=>h.valueCents-h.shadowCents);
  assert.equal(rows.length,3);assert.deepEqual(gaps,[...gaps].sort((a,b)=>b-a));
  assert.ok(rows[0].includes('<td>−5</td><td class="risk-ok">+'+money(gaps[0])+'</td>'));assert.ok(rows[1].includes('<td>'+money(hedge[0].valueCents)+'</td><td>90</td><td class="risk-ok">+'+money(gaps[1])+'</td>'));
  assert.ok(rows[2].includes('<td>120</td><td class="risk-bad">−'+money(-gaps[2])+'</td>'));
  assert.ok(block.includes('<tfoot><tr><td>合计</td><td>'+money(actual)+'</td><td>205</td><td class="risk-ok">+'+money(actual-20500)+'</td></tr></tfoot>'));
  assert.match(block,/这是模拟，不是 Sharesight 的原值。/);assert.match(block,/未计入分红派息、税费和交易成本/);assert.match(block,/仅供比较，不构成买卖建议。/);assert.doesNotMatch(html,/NaN|undefined|Infinity/);
  // Refused: not a whole number of cents, out of range, or not a number.
  for(const edit of [h=>{h[0].shadowCents=1.5;},h=>{h[0].shadowCents=1e15;},h=>{h[0].shadowCents='9000';},h=>{h[0].shadowCents=null;},h=>{h[0].shadowFlows=1;}])await assert.rejects(f.ratio.validateModel(withShadow(edit)));
});

// shadow-plan:v1 (owner decision 2026-11-29). Synthetic figures only.
// plan-off:v1 (owner decision 2026-12-02) — the planned mix is no longer shown as a yardstick; a snapshot still carries it.
test('a snapshot that carries the planned mix still shows each fund against the benchmark alone',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  const build=edit=>{const m=structuredClone(result.model),h=m.classificationSummary.fundDistributions[1].groups[0].holdings;h[0].shadowCents=9000;h[0].planCents=13000;h[1].shadowCents=12000;h[1].planCents=8000;edit?.(h);return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model),h=model.classificationSummary.fundDistributions[1].groups[0].holdings;
  const block=html.slice(html.indexOf('<details class="ratio-shadow">')),usd=n=>Math.round(n/100).toLocaleString('en-US'),actual=h[0].valueCents+h[1].valueCents;
  assert.match(block,/<summary>持有期间对照 · 标普 500（模拟）<\/summary>/);assert.ok(block.includes('<table class="ratio-shadow-table"><thead><tr><th>基金</th><th>实际</th><th>投标普</th><th>差额</th></tr></thead>'));
  assert.ok(block.includes('实际合计 USD '+usd(actual)+'，投标普合计 USD 210；另有 '+(h.length-2)+' 笔未比较。'));
  // Each row: the fund, the benchmark amount, and the difference with its sign and colour.
  const cell=(a,o)=>'<td>'+usd(o)+'</td><td class="'+(a-o>=0?'risk-ok':'risk-bad')+'">'+(a-o>=0?'+':'−')+usd(Math.abs(a-o))+'</td>';
  // first-buy:v1 — a snapshot without each fund's own figures has no first-buy date to show, and shows none.
  {const rows=block.slice(0,block.indexOf('</tbody>')).split('<tr><td>').slice(1);assert.equal(rows.length,2);for(const r of rows)assert.doesNotMatch(r,/首次买入|期初记录/);}
  assert.ok(block.includes('<td>'+usd(h[0].valueCents)+'</td>'+cell(h[0].valueCents,9000)+'</tr>'));assert.ok(block.includes('<td>'+usd(h[1].valueCents)+'</td>'+cell(h[1].valueCents,12000)+'</tr>'));
  assert.ok(block.includes('<tfoot><tr><td>合计</td><td>'+usd(actual)+'</td>'+cell(actual,21000)+'</tr></tfoot>'));
  assert.doesNotMatch(html,/计划组合|对计划|ratio-shadow-both/);assert.match(block,/这是模拟，不是 Sharesight 的原值。/);assert.match(block,/不构成买卖建议。/);
  // With or without the planned amounts the page is the same.
  {const partial=build(x=>{delete x[0].planCents;delete x[1].planCents;});await f.ratio.validateModel(partial);assert.equal(f.ratio.render(partial),html);}
  // Refused: the plan without the benchmark reading beside it, or not a whole number of cents.
  for(const edit of [x=>{delete x[0].shadowCents;},x=>{x[0].planCents=0.5;},x=>{x[0].planCents=1e15;},x=>{x[0].planCents=null;}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// plan-track:v1 was withdrawn on 2026-11-29. A snapshot published that day may still carry the reading.
test('a snapshot that still carries the withdrawn account reading validates, and nothing of it is shown',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),before=f.ratio.render(result.model);
  const build=edit=>{const m=structuredClone(result.model);m.classificationSummary.assetAllocation.planTrack={account:'IB-HK',windows:[{from:'2022-05-02',accountPpm:1291500,benchmarkPpm:1844300,planPpm:1793500},{from:'2025-11-10',accountPpm:1029400,benchmarkPpm:1082700,planPpm:1083600}]};edit?.(m.classificationSummary.assetAllocation.planTrack);return m;};
  const model=build();await f.ratio.validateModel(model);
  // Byte for byte the page without it: no table, no figure, no wording of the withdrawn comparison.
  const html=f.ratio.render(model);assert.equal(html,before);assert.doesNotMatch(html,/ratio-track|\u65f6\u95f4\u52a0\u6743|29\.15|79\.35|84\.43/);
  // Its shape is still checked, so a malformed one is refused rather than carried.
  for(const edit of [t=>{t.account='Schwab-HK';},t=>{t.windows=[];},t=>{t.windows.reverse();},t=>{t.windows[0].planPpm=0;},t=>{t.windows[0].extra=1;}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// account-shadow:v1 (owner request 2026-11-29). Synthetic figures only.
test('the comparison card may show one account\'s holdings against what the same money would be worth in the benchmark',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),before=f.ratio.render(result.model);
  assert.doesNotMatch(before,/ratio-account-shadow/);
  const build=edit=>{const m=structuredClone(result.model);m.classificationSummary.assetAllocation.accountShadow={account:'IB-HK',valueCents:431500000,netCents:396500000,shadowCents:473000000,planCents:428000000};edit?.(m.classificationSummary.assetAllocation.accountShadow);return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model);
  // It closes the stock card and nothing else changes.
  assert.equal(html.split('<details class="ratio-shadow ratio-account-shadow">').length,2);assert.equal(html.replace(/<section class="card ratio-compare">.*?<\/section>/,''),before);
  const card=html.slice(html.indexOf('<section class="card ratio-compare">'));assert.ok(card.slice(0,card.indexOf('</section>')).includes('<summary>影子账户 · IB-HK（模拟）</summary>'));
  // idle-cash:v1 — what the comparison leaves out on both sides is said under the amounts, once for each set of accounts.
  assert.ok(html.includes('净投入证券 USD 3,965,000，现值 USD 4,315,000；同样的钱放在标普 500 为 USD 4,730,000。</p><p class="ratio-shadow-sum ratio-idle-cash">账户里闲着的现金，两边都没算。</p><table'));assert.equal(html.split('ratio-idle-cash').length,2);
  // Behind the benchmark: the cell says so, with the benchmark's own amount underneath. The planned mix is not shown.
  assert.ok(html.includes('<thead><tr><th>账户</th><th>现值</th><th>对标普</th></tr></thead><tbody><tr><td>IB-HK</td><td>4,315,000</td><td class="risk-bad">−415,000<small>4,730,000</small></td></tr></tbody>'));
  const note=html.slice(html.indexOf('<details class="ratio-shadow ratio-account-shadow">'));
  assert.match(note,/这是模拟，不是 Sharesight 的原值。/);assert.match(note,/含已清仓的持仓/);assert.match(note,/影子怎么读（6 条）/);assert.doesNotMatch(note.slice(0,note.indexOf('</details></details>')),/计划|QQQ/);assert.match(note,/已收到的派息按现金计入实际一侧/);assert.match(note,/不构成买卖建议。/);
  assert.doesNotMatch(html,/NaN|undefined|Infinity|时间加权/);
  // A negative net or shadow is a legitimate reading and is shown as such.
  {const m=build(s=>{s.netCents=-100000;s.shadowCents=-250000;});await f.ratio.validateModel(m);assert.ok(f.ratio.render(m).includes('<td class="risk-ok">+4,317,500<small>−2,500</small></td>'));}
  // Refused: another account, an account outside the ten, a value below zero, an amount that is not whole cents, a missing or extra key.
  for(const edit of [s=>{s.account='Schwab-HK';},s=>{s.account='Invented';},s=>{s.valueCents=-1;},s=>{s.shadowCents=0.5;},s=>{s.planCents=1e15;},s=>{delete s.netCents;},s=>{s.through='2026-11-10';}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// shadow-scope:v1 (after an independent recheck, 2026-11-29). Synthetic figures only.
test('the shadow table shows under each fund the day its value was last priced, and says what is left out',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  const build=edit=>{const m=structuredClone(result.model),h=m.classificationSummary.fundDistributions[1].groups[0].holdings;h[0].shadowCents=9000;h[0].planCents=13000;h[0].pricedOn='2026-09-30';h[1].shadowCents=12000;h[1].planCents=8000;edit?.(h);return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model),h=model.classificationSummary.fundDistributions[1].groups[0].holdings;
  const block=html.slice(html.indexOf('<details class="ratio-shadow">'));
  // The priced fund says so beside its account; the other shows its account alone.
  assert.ok(block.includes('<small>'+h[0].account+' · 净值 2026-09-30</small></td>'));assert.equal(block.split(' · 净值 ').length,2);assert.ok(block.includes('<small>'+h[1].account+'</small></td>'));
  assert.match(block,/名称注明预付款的；买入后尚无新净值的。/);assert.match(block,/差额含这段时间指数的涨跌。/);assert.doesNotMatch(html,/NaN|undefined/);
  // The single-yardstick table shows it too.
  {const m=build(x=>{delete x[0].planCents;delete x[1].planCents;});await f.ratio.validateModel(m);const one=f.ratio.render(m);assert.doesNotMatch(one,/ratio-shadow-both/);assert.ok(one.includes(' · 净值 2026-09-30</small>'));assert.match(one,/买入后尚无新净值的。/);}
  // Refused: the day without a simulated amount beside it, after the report date, or not a date.
  for(const edit of [x=>{delete x[0].shadowCents;delete x[0].planCents;},x=>{x[0].pricedOn='2026-11-11';},x=>{x[0].pricedOn='2026-9-30';},x=>{x[0].pricedOn=20260930;}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// month-end-returns:v1 (owner request 2026-11-29). Synthetic figures only.
test('the month-end body shows each class\'s two returns as they stood that day, with the note that says how to read them',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),asOf=result.model.classificationSummary.asOf;
  const prior=new Date(Date.UTC(Number(asOf.slice(0,4)),Number(asOf.slice(5,7))-1,0)).toISOString().slice(0,10);
  const build=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;a.monthEnd={asOf:prior,totalCents:100000,valueCents:[30000,20000,25000,20000,-5000,10000],
    returns:{allStart:'2017-12-15',allAnnualised:true,oneYearAnnualised:false,classes:[{all:7.4,oneYear:19.81},{all:9.02,oneYear:8.51},{all:8.86,oneYear:10.75},{all:12.98,oneYear:-2.05},{all:3.09,oneYear:null},{all:null,oneYear:null}]}};edit?.(a.monthEnd.returns,a.monthEnd);return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model);
  const body=html.slice(html.indexOf('<tbody class="ratio-month-end">'),html.indexOf('</table>')),rows=body.split('<tr>').slice(1);assert.equal(rows.length,6);
  const cell=(a,y)=>'<td><div class="ratio-return-compact"><span class="ratio-return-compact-line"><span>全部：</span>'+a+'</span><span class="ratio-return-compact-line"><span>近一年：</span>'+y+'</span></div></td></tr>';
  // The all-time figure carries the provider's mark for annualised; the one-year figure does not; a missing one is a dash.
  // A figure is marked annualised only where the latest reading marks the same class and window; here it marks none.
  assert.doesNotMatch(f.ratio.render(result.model),/<small>年化<\/small>/);
  assert.ok(rows[0].endsWith(cell('<strong>7.40%</strong>','<strong>19.81%</strong>')));assert.ok(rows[3].endsWith(cell('<strong>12.98%</strong>','<strong>-2.05%</strong>')));
  assert.ok(rows[4].endsWith(cell('<strong>3.09%</strong>','<strong>—</strong>')));assert.ok(rows[5].includes(cell('<strong>—</strong>','<strong>—</strong>')));assert.doesNotMatch(body,/%<\/strong>\*/);
  // The note belongs to the month-end reading, sits right under the table, and says what the figures are and are not.
  // The note belongs to the month-end reading and sits right under the table, folded: five short numbered points.
  const note=html.slice(html.indexOf('</tbody></table><details class="ratio-month-end ratio-month-note">'));assert.ok(note.startsWith('</tbody></table><details class="ratio-month-end ratio-month-note"><summary>收益率怎么读（5 条）</summary><ol><li>取自 Sharesight 截至 '+prior+' 的报表；“全部”自 2017-12-15 起。</li>'));
  const points=note.slice(0,note.indexOf('</ol>')).split('<li>').slice(1);assert.equal(points.length,5);assert.equal(points.every(p=>p.endsWith('</li>')&&p.length<=60),true);
  assert.match(points[1],/带 \* 的是年化；不带 \* 的，报表未注明是否年化。/);assert.match(points[3],/基金补录净值后，数字会修正。/);assert.match(points[4],/^都按资金加权：钱多的时候分量重，不能和指数涨幅直接比。/);assert.doesNotMatch(html,/累计收益÷累计投入|后来追加的资金拉低/);assert.equal(html.split('<details class="ratio-month-end ratio-month-note">').length,2);assert.doesNotMatch(html,/NaN|undefined|Infinity/);
  // The latest body is untouched, and without the returns the month-end cells are empty as before.
  {const m=build((r,e)=>{delete e.returns;});await f.ratio.validateModel(m);const plain=f.ratio.render(m);assert.doesNotMatch(plain,/ratio-month-note|收益率怎么读/);assert.equal(plain.slice(plain.indexOf('<tbody class="ratio-month-end">'),plain.indexOf('</table>')).split('<td></td></tr>').length,7);
    assert.equal(html.slice(0,html.indexOf('<tbody class="ratio-month-end">')),plain.slice(0,plain.indexOf('<tbody class="ratio-month-end">')));}
  // Refused: five classes, a figure that is not a number, a start after the month end, a missing flag, an extra key.
  for(const edit of [r=>{r.classes.pop();},r=>{r.classes[0].all='7.4';},r=>{r.classes[1].oneYear=Infinity;},r=>{r.allStart=asOf;},r=>{delete r.allAnnualised;},r=>{r.oneYearAnnualised='no';},r=>{r.classes[2].month=1;},r=>{r.extra=1;}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// fold-notes:v1 (owner request 2026-11-30): every long explanation on the page is a folded list of short numbered points.
test('the long explanations are folded lists of short points, with the words that matter kept',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),html=f.ratio.render(result.model);
  assert.doesNotMatch(html,/class="ratio-shadow-note"/);
  const notes=html.split('<details class="fold-note">').slice(1).map(x=>x.slice(0,x.indexOf('</details>')));assert.ok(notes.length>=1);
  for(const n of notes){
    const title=n.slice('<summary>'.length,n.indexOf('</summary>')),points=n.slice(n.indexOf('<ol>')+4,n.indexOf('</ol>')).split('<li>').slice(1);
    assert.match(title,/^[^<]{2,8}（\d 条）$/);assert.equal(Number(title.match(/（(\d) 条）/)[1]),points.length);
    assert.equal(points.every(p=>p.endsWith('</li>')&&p.length<=75&&!p.includes('<li>')),true);
  }
  const rank=notes.find(n=>n.startsWith('<summary>排名口径'));assert.ok(rank);assert.match(rank,/<li>不做ETF穿透、不乘杠杆倍数。<\/li>/);
});

// account-shadow-more:v1 (owner request 2026-11-30). Synthetic figures only.
test('further accounts join the first as rows of one table with their sum, and are refused out of order or without the first',async()=>{
  // Two of the synthetic accounts that hold nothing carry the further accounts' names for this test.
  const f=await apiSnapshot(c=>{c.accounts.find(x=>x.name==='Synthetic 6').name='ANTARCTICA';c.accounts.find(x=>x.name==='Synthetic 7').name='UBS';}),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  const build=edit=>{const m=structuredClone(result.model);
    const a=m.classificationSummary.assetAllocation;a.accountShadow={account:'IB-HK',valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000};
    a.accountShadows=[{account:'ANTARCTICA',valueCents:200000,netCents:180000,shadowCents:190000,planCents:210000},{account:'UBS',valueCents:300000,netCents:290000,shadowCents:330000,planCents:320000}];edit?.(a);
    // The accounts together are the amounts added, kept beside the list; a test that edits the list keeps them in step unless it sets them itself.
    if(Array.isArray(a.accountShadows)&&a.accountShadow&&!Object.hasOwn(a,'accountShadowSum')){const all=[a.accountShadow,...a.accountShadows];a.accountShadowSum=Object.fromEntries(['valueCents','netCents','shadowCents','planCents'].map(k=>[k,all.reduce((n,x)=>n+x[k],0)]));}return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model);
  const only=build(a=>{delete a.accountShadows;});await f.ratio.validateModel(only);const before=f.ratio.render(only),unnamed=h=>h.replace(/<p class="ratio-shadow-sum ratio-shadow-missing">.*?<\/p>/,'');
  // It follows the first account's block in the stock card and nothing else changes, but for the line that names who is missing.
  assert.equal(html.split('<details class="ratio-shadow ratio-whole-shadow">').length,2);assert.equal(unnamed(html.replace(/<details class="ratio-shadow ratio-whole-shadow">.*?<\/details><\/details>/,'')),unnamed(before));assert.doesNotMatch(before,/ratio-whole-shadow/);
  const block=html.slice(html.indexOf('<details class="ratio-shadow ratio-whole-shadow">'));
  assert.ok(block.startsWith('<details class="ratio-shadow ratio-whole-shadow"><summary>影子账户 · 3 个账户合计（模拟）</summary><p class="ratio-shadow-sum">净投入 USD 8,200，现值 USD 9,000；同样的钱放在标普 500 为 USD 9,700。</p>'));
  assert.ok(block.includes('<tbody><tr><td>IB-HK</td><td>4,000</td><td class="risk-bad">−500<small>4,500</small></td></tr><tr><td>ANTARCTICA</td><td>2,000</td><td class="risk-ok">+100<small>1,900</small></td></tr><tr><td>UBS</td><td>3,000</td><td class="risk-bad">−300<small>3,300</small></td></tr></tbody>'));
  assert.ok(block.includes('<tfoot><tr><td>合计</td><td>9,000</td><td class="risk-bad">−700<small>9,700</small></td></tr></tfoot>'));
  assert.match(block,/这是模拟，不是 Sharesight 的原值。仅供比较，不构成买卖建议。/);assert.match(block,/同一天卖出一只、买入另一只，影子不动。/);assert.doesNotMatch(html,/NaN|undefined|Infinity/);
  // One further account alone is fine.
  {const m=build(a=>{a.accountShadows.pop();});await f.ratio.validateModel(m);assert.match(f.ratio.render(m),/<summary>影子账户 · 2 个账户合计（模拟）<\/summary>/);}
  // Refused: out of order, twice, a name outside the list, the first account missing, an empty list, an extra key, a figure that is not whole.
  for(const edit of [a=>{a.accountShadows.reverse();},a=>{a.accountShadows[1]={...a.accountShadows[0]};},a=>{a.accountShadows[0].account='NOAH-HK';},a=>{delete a.accountShadow;},a=>{a.accountShadows=[];},a=>{a.accountShadows[0].extra=1;},a=>{a.accountShadows[1].planCents=1.5;},a=>{a.accountShadows[1].valueCents=-1;}])await assert.rejects(f.ratio.validateModel(build(edit)));
  // The fund tables say what they answer.
  assert.doesNotMatch(html,/<summary>影子账户 · 标普/);
});

// plan-rebalance:v1 (owner request 2026-11-30). Synthetic figures only.
test('the mark saying the planned mix was put back each year is still read, and no longer changes the page',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  const build=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;a.accountShadow={account:'IB-HK',valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000};edit?.(a);return m;};
  const held=build();await f.ratio.validateModel(held);const before=f.ratio.render(held);
  const yearly=build(a=>{a.planRebalance='yearly';});await f.ratio.validateModel(yearly);const html=f.ratio.render(yearly);
  // plan-off:v1 — the planned mix is not shown, so neither wording is; the mark itself is still checked.
  assert.equal(html,before);assert.doesNotMatch(html,/再平衡|计划组合/);
  for(const bad of ['monthly',true,''])await assert.rejects(f.ratio.validateModel(build(a=>{a.planRebalance=bad;})));
});

// risk-monthly:v1 (owner request 2026-11-30). Synthetic figures only.
test('the monthly measures show as one small table per scope under the account comparison, and are refused out of shape',async()=>{
  const f=await apiSnapshot(c=>{c.accounts.find(x=>x.name==='Synthetic 6').name='ANTARCTICA';c.accounts.find(x=>x.name==='Synthetic 7').name='UBS';}),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),asOf=result.model.classificationSummary.asOf;
  const row=(volBp,sharpeCenti,drawdownBp,worstBp)=>({volBp,sharpeCenti,drawdownBp,worstBp});
  const build=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;a.accountShadow={account:'IB-HK',valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000};
    a.risk={from:'2022-05-31',to:'2026-09-30',months:53,riskFreeBp:400,scopes:[{name:'IB-HK',months:53,rows:[row(1234,56,1890,-905),row(1650,81,2412,-931),row(1502,-7,2000,-1000)]},{name:'合计',months:53,rows:[row(800,120,950,-410),row(1600,80,2400,-930),row(1500,70,2000,-880)]}]};edit?.(a.risk,a);return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model);
  const plain=build((r,a)=>{delete a.risk;});await f.ratio.validateModel(plain);const before=f.ratio.render(plain);
  assert.equal(html.split('<details class="ratio-shadow ratio-risk">').length,2);assert.equal(html.replace(/<details class="ratio-shadow ratio-risk">.*?<\/details><\/details>/,''),before);assert.doesNotMatch(before,/ratio-risk/);
  const block=html.slice(html.indexOf('<details class="ratio-shadow ratio-risk">'));
  assert.ok(block.startsWith('<details class="ratio-shadow ratio-risk"><summary>风险指标 · 按月（模拟对照）</summary><p class="ratio-shadow-sum">2022-05 至 2026-09，最长 53 个月；无风险利率按年化 4% 计。</p>'));
  assert.ok(block.includes('<thead><tr><th>IB-HK<small>53 个月</small></th><th>实际</th><th>标普</th></tr></thead><tbody><tr><td>年化波动</td><td>12.3%</td><td>16.5%</td></tr><tr><td>夏普比率</td><td>0.56</td><td>0.81</td></tr><tr><td>最大回撤</td><td>−18.9%</td><td>−24.1%</td></tr><tr><td>最差单月</td><td>−9.1%</td><td>−9.3%</td></tr></tbody>'));
  assert.ok(block.includes('<th>合计<small>53 个月</small></th>'));assert.match(block,/指标怎么读（9 条）/);assert.match(block,/净值是管理人评估的，不是每天交易出来的/);assert.doesNotMatch(block,/按月或按季报净值/);
  // Rows published before the two further figures existed have four figures each and show four lines, as here.
  assert.doesNotMatch(block,/<td>夏普（按季）<\/td>|<td>月收益相关性<\/td>/);assert.doesNotMatch(html,/NaN|undefined|Infinity/);
  // Refused: without the account reading, an unknown or misplaced scope, two rows, a figure out of range or not whole, another rate, too few months, dates out of order.
  for(const edit of [(r,a)=>{delete a.accountShadow;},r=>{r.scopes[0].name='NOAH-HK';},r=>{r.scopes.reverse();},r=>{r.scopes[0].rows.pop();},r=>{r.scopes[0].rows[0].drawdownBp=10001;},r=>{r.scopes[0].rows[1].volBp=-1;},r=>{r.scopes[1].rows[2].sharpeCenti=0.5;},
    r=>{r.riskFreeBp=300;},r=>{r.months=12;},r=>{r.from='2026-10-31';},r=>{r.to=asOf;},r=>{r.scopes=[];},r=>{r.scopes[0].months=54;},r=>{r.scopes[1].months=12;},r=>{r.scopes[0].rows[0].extra=1;},r=>{r.scopes[0].name='UBS';r.scopes[1].name='ANTARCTICA';}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// compare-card:v1 and account-shadow-apart:v1 (2026-11-30). Synthetic figures only.
test('the comparison is a card of its own after the stock card, and accounts shown apart sit in it without joining the sum',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),asOf=result.model.classificationSummary.asOf,plainHtml=f.ratio.render(result.model);
  assert.doesNotMatch(plainHtml,/ratio-compare/);
  const build=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;a.accountShadow={account:'IB-HK',valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000};
    a.accountShadowsApart=[{account:'NOAH-HK',valueCents:900000,netCents:500000,shadowCents:1200000,planCents:800000}];edit?.(a);return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model);
  // One card, right after the stock card and before the fund cards; the stock card itself is as it was.
  assert.equal(html.split('<section class="card ratio-compare">').length,2);assert.equal(html.replace(/<section class="card ratio-compare">.*?<\/section>/,''),plainHtml);
  const card=html.slice(html.indexOf('<section class="card ratio-compare">'));
  assert.ok(card.startsWith('<section class="card ratio-compare"><h2>机会成本对照</h2><p>模拟 · 截至 '+asOf+' · 同样的钱若放在标普 500</p><p class="ratio-shadow-sum ratio-shadow-missing"><b>缺 ANTARCTICA、UBS、NOAH-US</b>：这次没有算出来，各账户的表和合计里都没有。</p><details class="ratio-shadow ratio-account-shadow">'));
  assert.ok(html.indexOf('ratio-stock-allocation')<html.indexOf('ratio-compare'));assert.ok(html.indexOf('ratio-compare')<html.indexOf('ratio-fund-distribution'));
  const block=card.slice(card.indexOf('<details class="ratio-shadow ratio-apart-shadow">'));
  assert.ok(block.startsWith('<details class="ratio-shadow ratio-apart-shadow"><summary>另列 · NOAH-HK（模拟）</summary><p class="ratio-shadow-sum">以 PE/VC 为主，估值滞后；只比金额，不计入上面的合计和风险指标。</p><p class="ratio-shadow-sum ratio-idle-cash">等着付款（例如 CALL 款）的现金，两边都没算：标普那边也是付款当天才买进。</p><table'));
  assert.ok(block.includes('<tbody><tr><td>NOAH-HK<small>净投入 5,000</small></td><td>9,000</td><td class="risk-bad">−3,000<small>12,000</small></td></tr></tbody></table>'));
  assert.doesNotMatch(block.slice(0,block.indexOf('</table>')),/<tfoot>/);assert.match(block,/另列怎么读（6 条）/);
  // What comes back from a fund and what is still called are both said, and no longer that nothing more goes in.
  assert.ok(block.includes('只跟随每天的净买卖额；基金退回的本金按卖出算。')&&block.includes('不再投新产品；已承诺的 CALL 款，付出去当天计入。'));assert.doesNotMatch(block,/不再新增投入/);assert.doesNotMatch(html,/ratio-whole-shadow|NaN|undefined|Infinity/);
  // Refused: without the first account, an account of the other list, twice, an empty list, a figure that is not whole.
  for(const edit of [a=>{delete a.accountShadow;},a=>{a.accountShadowsApart[0].account='IB-HK';},a=>{a.accountShadowsApart.push({...a.accountShadowsApart[0]});},a=>{a.accountShadowsApart=[];},a=>{a.accountShadowsApart[0].shadowCents=0.5;},a=>{a.accountShadowsApart[0].extra=1;}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// account-missing:v1 (owner request 2027-01-01). Synthetic figures only.
test('an account that could not be worked out is named at the top of its card, and nothing is said when every one is there',async()=>{
  const ALL=['ANTARCTICA','UBS','NOAH-HK','NOAH-US'],f=await apiSnapshot(c=>{for(const [from,to]of [['Synthetic 5','NOAH-US'],['Synthetic 6','ANTARCTICA'],['Synthetic 7','UBS']])c.accounts.find(x=>x.name===from).name=to;}),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  const row=(account,n)=>({account,valueCents:n*1000,netCents:n*900,shadowCents:n*1100,planCents:n*1000});
  const card=async(...gone)=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation,there=ALL.filter(n=>!gone.includes(n)),more=there.filter(n=>!n.startsWith('NOAH')).map(n=>row(n,2)),apart=there.filter(n=>n.startsWith('NOAH')).map(n=>row(n,3));
    a.accountShadow=row('IB-HK',4);if(more.length){a.accountShadows=more;a.accountShadowSum=Object.fromEntries(['valueCents','netCents','shadowCents','planCents'].map(k=>[k,[a.accountShadow,...more].reduce((n,x)=>n+x[k],0)]));}if(apart.length)a.accountShadowsApart=apart;
    await f.ratio.validateModel(m);const html=f.ratio.render(m),at=html.indexOf('<section class="card ratio-compare">');return html.slice(at,html.indexOf('</section>',at));};
  {const whole=await card();assert.doesNotMatch(whole,/ratio-shadow-missing|缺 /);for(const name of ALL)assert.ok(whole.includes('<td>'+name));}
  for(const gone of [['NOAH-HK'],['UBS'],['NOAH-HK','NOAH-US'],['ANTARCTICA','UBS'],ALL]){
    const html=await card(...gone);
    assert.ok(html.includes('同样的钱若放在标普 500</p><p class="ratio-shadow-sum ratio-shadow-missing"><b>缺 '+gone.join('、')+'</b>：这次没有算出来，各账户的表和合计里都没有。</p><details'),gone.join());
    // Named there and nowhere else: no row, no heading.
    for(const name of ALL)assert.equal(html.split(name).length===2&&!html.includes('<td>'+name),gone.includes(name),name);
  }
});

// rate:v1 (owner question 2026-11-30). Synthetic figures only.
test('yearly rates sit under the amounts, and the sum of accounts must be the amounts added',async()=>{
  const f=await apiSnapshot(c=>{c.accounts.find(x=>x.name==='Synthetic 6').name='ANTARCTICA';}),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  const build=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;a.accountShadow={account:'IB-HK',valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000,rateBp:[510,1248,-30]};
    a.accountShadows=[{account:'ANTARCTICA',valueCents:200000,netCents:180000,shadowCents:190000,planCents:210000}];a.accountShadowSum={valueCents:600000,netCents:530000,shadowCents:640000,planCents:590000,rateBp:[610,900,750]};edit?.(a);return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model);
  const first=html.slice(html.indexOf('<details class="ratio-shadow ratio-account-shadow">'));
  assert.ok(first.includes('。</p><p class="ratio-shadow-sum ratio-shadow-rate">资金加权年化：实际 5.1%，标普 12.5%。</p><p class="ratio-shadow-sum ratio-idle-cash">账户里闲着的现金，两边都没算。</p><table'));
  const whole=html.slice(html.indexOf('<details class="ratio-shadow ratio-whole-shadow">'));
  assert.ok(whole.includes('<p class="ratio-shadow-sum ratio-shadow-rate">资金加权年化：实际 6.1%，标普 9.0%。</p><p class="ratio-shadow-sum ratio-idle-cash">账户里闲着的现金，两边都没算。</p><table'));
  // plan-off:v1 — the gap is no longer split by the planned mix, with rates or without.
  assert.doesNotMatch(html,/ratio-shadow-split|计划/);
  {const m=build(a=>{delete a.accountShadow.rateBp;delete a.accountShadowSum.rateBp;});await f.ratio.validateModel(m);const plain=f.ratio.render(m);assert.doesNotMatch(plain,/ratio-shadow-rate|ratio-shadow-split/);}
  // Refused: a sum that is not the amounts added, a sum without further accounts or further accounts without a sum, rates out of shape.
  for(const edit of [a=>{a.accountShadowSum.valueCents++;},a=>{a.accountShadowSum.planCents=0;},a=>{delete a.accountShadows;},a=>{a.accountShadow.rateBp=[1,2];},a=>{a.accountShadowSum.rateBp=[1,2,0.5];},a=>{a.accountShadows[0].rateBp=[1,2,2000000];},a=>{a.accountShadowSum.extra=1;}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// account-payouts:v1 and gap-attribution:v1 (2026-11-30). Synthetic figures only.
test('payouts move every gap of the account by their amount, and the group table adds up to the account',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  const build=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;
    a.accountShadow={account:'IB-HK',valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000,payoutCents:30000,groups:[{name:'主题投资',valueCents:50000,netCents:120000,shadowCents:150000},{name:'美国底仓',valueCents:300000,netCents:260000,shadowCents:290000},{name:'防御资产',valueCents:50000,netCents:-30000,shadowCents:10000}]};edit?.(a.accountShadow,a);return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model);
  const first=html.slice(html.indexOf('<details class="ratio-shadow ratio-account-shadow">'));
  // The account's side is its holdings plus the payouts: 4,000 + 300 against 4,500.
  assert.ok(first.includes('现值 USD 4,000，另收派息 USD 300；同样的钱放在标普 500 为 USD 4,500'));
  assert.ok(first.includes('<tbody><tr><td>IB-HK</td><td>4,000</td><td class="risk-bad">−200<small>4,500</small></td></tr></tbody>'));
  // The groups, the most behind first, with a total that is the account's own amounts (payouts are not split by group).
  const g=html.slice(html.indexOf('<details class="ratio-shadow ratio-gap-groups">'));
  assert.ok(g.startsWith('<details class="ratio-shadow ratio-gap-groups"><summary>差额从哪里来 · IB-HK（对标普）</summary>'));
  assert.ok(g.includes('<tbody><tr><td>主题投资</td><td>1,200</td><td>500</td><td class="risk-bad">−1,000<small>1,500</small></td></tr><tr><td>美国底仓</td><td>2,600</td><td>3,000</td><td class="risk-ok">+100<small>2,900</small></td></tr><tr><td>防御资产</td><td>−300</td><td>500</td><td class="risk-ok">+400<small>100</small></td></tr></tbody><tfoot><tr><td>合计</td><td>3,500</td><td>4,000</td><td class="risk-bad">−500<small>4,500</small></td></tr></tfoot>'));
  assert.match(g,/分组怎么读（6 条）/);assert.ok(html.indexOf('ratio-account-shadow')<html.indexOf('ratio-gap-groups'));assert.doesNotMatch(html,/NaN|undefined|Infinity/);
  // group-payouts:v1 — payouts per group: each gap takes its own group's payouts and the total is the account's own gap.
  {const paid=s=>{[20000,10000,0].forEach((v,i)=>{s.groups[i].payoutCents=v;});},m=build(paid);await f.ratio.validateModel(m);const t=f.ratio.render(m),q=t.slice(t.indexOf('<details class="ratio-shadow ratio-gap-groups">'));
    assert.ok(q.includes('<th>分组</th><th>净投入</th><th>现值</th><th>派息</th><th>对标普</th>'));
    assert.ok(q.includes('<tbody><tr><td>主题投资</td><td>1,200</td><td>500</td><td>200</td><td class="risk-bad">−800<small>1,500</small></td></tr><tr><td>美国底仓</td><td>2,600</td><td>3,000</td><td>100</td><td class="risk-ok">+200<small>2,900</small></td></tr><tr><td>防御资产</td><td>−300</td><td>500</td><td>0</td><td class="risk-ok">+400<small>100</small></td></tr></tbody><tfoot><tr><td>合计</td><td>3,500</td><td>4,000</td><td>300</td><td class="risk-bad">−200<small>4,500</small></td></tr></tfoot>'));
    assert.match(q,/合计的差额与上面一致/);assert.doesNotMatch(q,/略大/);assert.doesNotMatch(t,/NaN|undefined|Infinity/);assert.match(g,/略大/);
    for(const edit of [s=>{s.groups[0].payoutCents++;},s=>{delete s.groups[1].payoutCents;},s=>{s.groups[2].payoutCents=0.5;},s=>{delete s.payoutCents;}])await assert.rejects(f.ratio.validateModel(build(s=>{paid(s);edit(s);})));}
  // gap-holdings:v1 — each group opened into its holdings, the most behind first, a closed one marked; all groups or none.
  {const open=s=>{[20000,10000,0].forEach((v,i)=>{s.groups[i].payoutCents=v;});
      s.groups[0].holdings=[{name:'AAA',valueCents:50000,netCents:40000,shadowCents:45000,payoutCents:0},{name:'ZZZ',valueCents:0,netCents:80000,shadowCents:105000,payoutCents:20000}];
      s.groups[1].holdings=[{name:'BBB',valueCents:300000,netCents:260000,shadowCents:290000,payoutCents:10000}];s.groups[2].holdings=[{name:'CCC',valueCents:50000,netCents:-30000,shadowCents:10000,payoutCents:0}];};
    const m=build(open);await f.ratio.validateModel(m);const t=f.ratio.render(m),q=t.slice(t.indexOf('<details class="ratio-shadow ratio-gap-groups">'));
    assert.ok(q.includes('</tfoot></table><p class="ratio-shadow-sum">点开一组，看差额来自组里的哪几只。</p><details class="fold-note ratio-gap-holdings"><summary>主题投资 · 2 只 · −800</summary>'));
    assert.ok(q.includes('<th>持仓</th><th>净投入</th><th>现值</th><th>派息</th><th>对标普</th></tr></thead><tbody><tr><td>ZZZ<small>已清仓</small></td><td>800</td><td>0</td><td>200</td><td class="risk-bad">−850<small>1,050</small></td></tr><tr><td>AAA</td><td>400</td><td>500</td><td>0</td><td class="risk-ok">+50<small>450</small></td></tr></tbody></table></details>'));
    assert.ok(q.includes('<summary>美国底仓 · 1 只 · +200</summary>'));assert.match(q,/分组怎么读（7 条）/);assert.match(q,/是选的东西不如标普，还是买卖的时点，这里分不开。/);assert.doesNotMatch(t,/NaN|undefined|Infinity/);
    assert.doesNotMatch(g,/ratio-gap-holdings|点开一组/);
    for(const edit of [s=>{s.groups[0].holdings[0].valueCents++;},s=>{s.groups[0].holdings[1].netCents--;},s=>{s.groups[0].holdings[1].shadowCents+=100;},s=>{s.groups[0].holdings[0].payoutCents++;},s=>{s.groups[0].holdings.reverse();},s=>{delete s.groups[1].holdings;},
      s=>{s.groups[2].holdings=[];},s=>{s.groups[2].holdings[0].name='';},s=>{s.groups[2].holdings[0].extra=1;},s=>{delete s.groups[2].holdings[0].payoutCents;},s=>{s.groups[2].holdings[0].valueCents=0.5;}])await assert.rejects(f.ratio.validateModel(build(s=>{open(s);edit(s);})));}
  // Without either, the page is what it was.
  {const m=build(s=>{delete s.payoutCents;delete s.groups;});await f.ratio.validateModel(m);const plain=f.ratio.render(m);assert.doesNotMatch(plain,/另收派息|ratio-gap-groups/);assert.ok(plain.includes('<td class="risk-bad">−500<small>4,500</small></td></tr></tbody>'));}
  // Refused: groups that do not add up, are out of order or out of shape; a payout that is not whole.
  for(const edit of [s=>{s.groups[0].valueCents++;},s=>{s.groups[1].netCents--;},s=>{s.groups[2].shadowCents+=100;},s=>{s.groups.reverse();},s=>{s.groups[0].name='';},s=>{s.groups[0].extra=1;},s=>{s.groups=[];},s=>{s.payoutCents=1.5;},s=>{s.payoutCents='300';}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// Regression, 2026-11-30: the page of one version must read the snapshot the version before it published. A change made
// the sum of accounts mandatory beside the further accounts; the live snapshot had the accounts and no sum, so the new
// page refused it and the publisher, which reads the live snapshot first, refused to publish over it.
test('a snapshot published before the sum of accounts existed is still read, with the sum worked out on the page',async()=>{
  const f=await apiSnapshot(c=>{c.accounts.find(x=>x.name==='Synthetic 6').name='ANTARCTICA';c.accounts.find(x=>x.name==='Synthetic 7').name='UBS';}),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;
  // Exactly the shape published on 2026-11-30 afternoon: five keys per account, no rates, no payouts, no sum, with the measures and the yearly flag.
  a.accountShadow={account:'IB-HK',valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000};
  a.accountShadows=[{account:'ANTARCTICA',valueCents:200000,netCents:180000,shadowCents:190000,planCents:210000},{account:'UBS',valueCents:300000,netCents:290000,shadowCents:330000,planCents:320000}];
  a.planRebalance='yearly';
  a.risk={from:'2022-05-31',to:'2026-09-30',months:53,riskFreeBp:400,scopes:[{name:'IB-HK',months:53,rows:[1,2,3].map(()=>({volBp:1500,sharpeCenti:50,drawdownBp:1500,worstBp:-900}))}]};
  await f.ratio.validateModel(m);const html=f.ratio.render(m);
  const whole=html.slice(html.indexOf('<details class="ratio-shadow ratio-whole-shadow">'));
  assert.ok(whole.includes('净投入 USD 8,200，现值 USD 9,000；同样的钱放在标普 500 为 USD 9,700。</p>'));
  assert.ok(whole.includes('<tfoot><tr><td>合计</td><td>9,000</td><td class="risk-bad">−700<small>9,700</small></td></tr></tfoot>'));
  assert.doesNotMatch(html,/ratio-shadow-rate|NaN|undefined/);
  // The sum is still never accepted on its own.
  {const x=structuredClone(m),b=x.classificationSummary.assetAllocation;delete b.accountShadows;b.accountShadowSum={valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000};await assert.rejects(f.ratio.validateModel(x));}
});

// risk-quarterly:v1 (owner question 2026-11-30). Synthetic figures only.
test('the quarterly Sharpe figure and the month-to-month correlation show when every line of a scope has them',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  const row=(q,a)=>({volBp:1500,sharpeCenti:80,drawdownBp:1200,worstBp:-600,...(a===undefined?{}:{autoCenti:a}),...(q===undefined?{}:{quarterSharpeCenti:q})});
  const build=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;a.accountShadow={account:'IB-HK',valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000};
    a.risk={from:'2022-05-31',to:'2026-09-30',months:53,riskFreeBp:400,scopes:[{name:'IB-HK',months:53,rows:[row(75,-4),row(212,31),row(-9,0)]}]};edit?.(a.risk);return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model),block=html.slice(html.indexOf('<details class="ratio-shadow ratio-risk">'));
  assert.ok(block.includes('<tr><td>夏普比率</td><td>0.80</td><td>0.80</td></tr><tr><td>夏普（按季）</td><td>0.75</td><td>2.12</td></tr><tr><td>最大回撤</td>'));
  assert.ok(block.includes('<tr><td>最差单月</td><td>−6.0%</td><td>−6.0%</td></tr><tr><td>月收益相关性</td><td>−0.04</td><td>0.31</td></tr></tbody>'));
  assert.match(block,/两者都不明显，就说明低波动不是报得慢造成的。/);
  // risk-return:v1 — the yearly return leads the table when every line has it; one line without it and it is not shown;
  // an older model without it reads as before (above).
  {const m=build(r=>{r.scopes[0].rows.forEach((x,i)=>{x.returnBp=[650,-1230,900][i];});});await f.ratio.validateModel(m);const h=f.ratio.render(m);
    assert.ok(h.includes('</tr></thead><tbody><tr><td>年化收益</td><td>6.5%</td><td>−12.3%</td></tr><tr><td>年化波动</td>'));assert.match(h,/年化收益＝各月收益连乘后折成每年/);
    const one=build(r=>{r.scopes[0].rows[0].returnBp=650;});await f.ratio.validateModel(one);assert.doesNotMatch(f.ratio.render(one),/<td>年化收益<\/td>/);
    for(const bad of [1000001,-1000001,1.5,'650'])await assert.rejects(f.ratio.validateModel(build(r=>{r.scopes[0].rows[0].returnBp=bad;})));}
  // A scope where one line lacks a figure shows neither that line nor a gap.
  {const m=build(r=>{delete r.scopes[0].rows[1].quarterSharpeCenti;});await f.ratio.validateModel(m);const h=f.ratio.render(m);assert.doesNotMatch(h,/<td>夏普（按季）<\/td>/);assert.match(h,/<td>月收益相关性<\/td>/);}
  // Refused: out of range or not whole.
  for(const edit of [r=>{r.scopes[0].rows[0].autoCenti=101;},r=>{r.scopes[0].rows[0].autoCenti=0.5;},r=>{r.scopes[0].rows[2].quarterSharpeCenti=100001;},r=>{r.scopes[0].rows[2].quarterSharpeCenti='1';}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// plan-mix:2026-12 (owner decision 2026-11-30). Synthetic figures only.
test('the mark saying which mix the planned amounts were worked out with is still read, and no longer changes the page',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW});
  const build=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;a.accountShadow={account:'IB-HK',valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000};a.planRebalance='yearly';edit?.(a);return m;};
  const old=build();await f.ratio.validateModel(old);const before=f.ratio.render(old);
  const now=build(a=>{a.planMix='2026-12';});await f.ratio.validateModel(now);const html=f.ratio.render(now);
  // plan-off:v1 — neither mix is named any more; the mark itself is still checked.
  assert.equal(html,before);assert.doesNotMatch(html,/57\.2%|39\.6%|计划组合/);
  for(const bad of ['2026-11',1,''])await assert.rejects(f.ratio.validateModel(build(a=>{a.planMix=bad;})));
});

// now-estimate:v1 (owner question 2026-12-02). Synthetic figures only.
test('held funds carried to the report date show by class beside their values, with what that does to the accounts\' gap',async()=>{
  const f=await apiSnapshot(c=>{c.accounts.find(x=>x.name==='Synthetic 6').name='ANTARCTICA';}),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),asOf=result.model.classificationSummary.asOf;
  const day=n=>new Date(Date.parse(asOf+'T00:00:00Z')-n*86400000).toISOString().slice(0,10);
  const item=(account,name,held,to,extra={})=>({held,account,name,securityCode:name,from:'2024-01-02',to,rateBp:[500,900,800],...extra});
  const build=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;
    a.accountShadow={account:'IB-HK',valueCents:400000,netCents:350000,shadowCents:450000,planCents:380000};a.accountShadows=[{account:'ANTARCTICA',valueCents:200000,netCents:180000,shadowCents:190000,planCents:210000}];
    a.accountShadowSum={valueCents:600000,netCents:530000,shadowCents:640000,planCents:590000};
    a.fundCompare={classes:[{name:'对冲基金',all:{count:3,rateBp:[500,900,800]},held:{count:2,rateBp:[500,900,800]},sold:{count:1,rateBp:[500,900,800]},items:[item('ANTARCTICA','H1',true,day(30),{valueCents:100000,estCents:103000}),item('ANTARCTICA','H2',true,day(60),{valueCents:300000,estCents:297000}),item('ANTARCTICA','H3',false,day(90))]},
      {name:'常青基金',all:{count:1,rateBp:[500,900,800]},held:{count:1,rateBp:[500,900,800]},items:[item(m.exposure.summary.accounts.find(x=>x!=='IB-HK'&&x!=='ANTARCTICA'),'E1',true,day(10),{valueCents:50000,estCents:50500})]}]};edit?.(a.fundCompare,a);return m;};
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model);
  const plain=build(c=>{for(const k of c.classes)for(const x of k.items){delete x.valueCents;delete x.estCents;}});await f.ratio.validateModel(plain);const before=f.ratio.render(plain);
  // One folded block in the comparison card, after the accounts' sum; nothing else changes.
  assert.equal(html.split('<details class="ratio-shadow ratio-now">').length,2);assert.equal(html.replace(/<details class="ratio-shadow ratio-now">.*?<\/details><\/details>/,''),before);assert.doesNotMatch(before,/ratio-now/);
  assert.ok(html.indexOf('ratio-whole-shadow')<html.indexOf('ratio-now'));
  const block=html.slice(html.indexOf('<details class="ratio-shadow ratio-now">'));
  assert.ok(block.startsWith('<details class="ratio-shadow ratio-now"><summary>把基金估到今天（估算）</summary>'));
  // Each class: how many funds, how long ago their values stop on average by value, the values, the estimate, the change.
  assert.ok(block.includes('<tbody><tr><td>对冲基金<small>2 只 · 净值平均停在 53 天前</small></td><td>4,000</td><td>4,000</td><td class="risk-ok">+0<small>+0.0%</small></td></tr><tr><td>常青基金<small>1 只 · 净值平均停在 10 天前</small></td><td>500</td><td>505</td><td class="risk-ok">+5<small>+1.0%</small></td></tr></tbody>'));
  assert.ok(block.includes('<tfoot><tr><td>合计<small>3 只 · 净值平均停在 48 天前</small></td><td>4,500</td><td>4,505</td><td class="risk-ok">+5<small>+0.1%</small></td></tr></tfoot>'));
  // The accounts' gap, as it stands and with the funds of those accounts carried forward: here the two in ANTARCTICA cancel out.
  assert.ok(block.includes('<p class="ratio-shadow-sum ratio-now-gap">上面 2 个账户合计与标普的差额：按账面 −400；把其中的基金估到今天后，约 −400。</p>'));
  {const m=build(c=>{c.classes[0].items[0].estCents=110000;});await f.ratio.validateModel(m);assert.ok(f.ratio.render(m).includes('按账面 −400；把其中的基金估到今天后，约 −330。</p>'));}
  {const m=build(c=>{c.classes[0].items[1].estCents=250000;});await f.ratio.validateModel(m);const h=f.ratio.render(m);assert.ok(h.includes('<td class="risk-bad">−470<small>−11.8%</small></td>'));assert.ok(h.includes('约 −870。</p>'));}
  // It is said to be an estimate and gives no instruction.
  assert.match(block,/这是估算，不是净值，也不是 Sharesight 的原值/);assert.match(block,/不构成买卖建议。/);assert.doesNotMatch(html,/NaN|undefined|Infinity/);
  // Refused: one of the pair without the other, on a fund no longer held, not whole, below zero, or a value of nothing.
  for(const edit of [c=>{delete c.classes[0].items[0].estCents;},c=>{delete c.classes[0].items[0].valueCents;},c=>{Object.assign(c.classes[0].items[2],{valueCents:1,estCents:1});},c=>{c.classes[0].items[0].estCents=0.5;},c=>{c.classes[0].items[0].estCents=-1;},c=>{c.classes[0].items[0].valueCents=0;},c=>{c.classes[0].items[0].estCents=1e15;}])await assert.rejects(f.ratio.validateModel(build(edit)));
});

// fund-compare:v1 (owner request 2026-12-01). Synthetic figures only.
test('the report carries each fund\'s figures over the same days out of sight, only on its own class card, and an earlier snapshot none',async()=>{
  const f=await apiSnapshot(),result=await f.snapshot.verify(f.signed,f.manager,{now:NOW}),account=result.model.exposure.summary.accounts[0];
  const fund=(extra={})=>({held:true,account,name:'Synthetic Fund <1>',securityCode:'多策略-2024-01-One',from:'2024-01-05',to:'2025-01-31',rateBp:[885,1900,1800],betaCenti:30,betaMonths:14,drawBp:-425,downMonths:3,priceMonths:12,...extra}),{betaCenti:_b,betaMonths:_m,drawBp:_d,downMonths:_n,priceMonths:_p,...bare}=fund({held:false,name:'Synthetic Sold',securityCode:'宏观-2023-01-Two',rateBp:[-40,2000,1900]});
  const build=edit=>{const m=structuredClone(result.model),a=m.classificationSummary.assetAllocation;a.fundCompare={classes:[{name:'对冲基金',all:{count:2,rateBp:[500,1950,1850],betaCenti:30},held:{count:1,rateBp:[885,1900,1800],betaCenti:30},sold:{count:1,rateBp:[-40,2000,1900]},items:[fund(),bare]}]};edit?.(a.fundCompare,a);return m;};
  await f.ratio.validateModel(result.model);const before=f.ratio.render(result.model);assert.doesNotMatch(before,/ratio-fund-compare/);
  const model=build();await f.ratio.validateModel(model);const html=f.ratio.render(model),list=html.match(/<ul class="ratio-fund-compare" hidden>.*?<\/ul>/g);
  // Out of sight, once, on the hedge card; everything else on the page is what it was.
  assert.equal(list.length,1);assert.equal(html.replace(list[0],''),before);
  assert.ok(list[0].includes('<li data-group="all" data-count="2" data-rates="500 1950 1850" data-beta="30"></li>'));assert.ok(list[0].includes('<li data-group="sold" data-count="1" data-rates="-40 2000 1900"></li>'));
  assert.match(list[0],/<li data-fund="held" data-strategy="多策略" data-name="[^"<>]*" data-from="2024-01-05" data-to="2025-01-31" data-rates="885 1900 1800" data-beta="30" data-months="14" data-draw="-425" data-down="3" data-steps="12"><\/li>/);
  // price-risk:v1 — the three come together or not at all, and a snapshot made before them still stands.
  assert.doesNotMatch(list[0].match(/<li data-fund="sold"[^>]*>/)[0],/data-draw/);await f.ratio.validateModel(build(F=>{for(const n of ['drawBp','downMonths','priceMonths'])delete F.classes[0].items[0][n];}));await f.ratio.validateModel(build(F=>{Object.assign(F.classes[0].items[0],{drawBp:0,downMonths:0,priceMonths:3});}));assert.match(list[0],/<li data-fund="sold" data-strategy="宏观" [^>]*data-rates="-40 2000 1900"><\/li>/);
  // every-fund-counts:v1 (owner request 2026-12-29) — a fund may stand without a yearly rate: it is counted and carried like the
  // others, only that one figure is missing from the hidden list, and the rest of the page is the same.
  {const blank=build(F=>{delete F.classes[0].items[0].rateBp;});await f.ratio.validateModel(blank);assert.equal(f.ratio.render(blank),html.replace(' data-rates="885 1900 1800" data-beta="30" data-months="14"',' data-beta="30" data-months="14"'));}
  // fund-swing:v1 (owner request 2026-12-09) — the benchmark's fall, the swing pair and the share of falls are optional, each a
  // set of its own standing on the one before; the hidden list carries them for the page, and a snapshot without them stands.
  {const full={spyDrawBp:-1934,volBp:456,spyVolBp:1584,worstBp:-214,spyWorstBp:-926,stepMonths:12,downCapturePct:-31,spyDownMonths:4},swung=build(F=>{Object.assign(F.classes[0].items[0],full);});
    await f.ratio.validateModel(swung);const li=f.ratio.render(swung).match(/<li data-fund="held"[^>]*>/)[0];
    assert.ok(li.endsWith(' data-draw="-425" data-down="3" data-steps="12" data-spy-draw="-1934" data-swing="456 1584 -214 -926 12" data-capture="-31 4">'),li);
    await f.ratio.validateModel(build(F=>{Object.assign(F.classes[0].items[0],{spyDrawBp:0});}));await f.ratio.validateModel(build(F=>{Object.assign(F.classes[0].items[0],{volBp:0,spyVolBp:0,worstBp:0,spyWorstBp:0,stepMonths:12});}));
    for(const edit of [x=>{x.spyDrawBp=1;},x=>{x.spyDrawBp=-10001;},x=>{x.spyDrawBp=-1.5;},x=>{delete x.drawBp;delete x.downMonths;delete x.priceMonths;},x=>{delete x.volBp;},x=>{x.stepMonths=11;},x=>{x.stepMonths=13;},x=>{x.volBp=-1;},x=>{x.worstBp=-10001;},
      x=>{delete x.spyDownMonths;},x=>{x.spyDownMonths=3;},x=>{x.spyDownMonths=13;},x=>{x.downCapturePct=100001;},x=>{for(const k of ['volBp','spyVolBp','worstBp','spyWorstBp','stepMonths'])delete x[k];}])
      await assert.rejects(f.ratio.validateModel(build(F=>{Object.assign(F.classes[0].items[0],full);edit(F.classes[0].items[0]);})));}
  for(const edit of [F=>{F.extra=1;},F=>{F.classes=[];},F=>{F.classes[0].name='PE/VC';},F=>{F.classes.push(structuredClone(F.classes[0]));},F=>{delete F.classes[0].all;},F=>{F.classes[0].all.count=3;},F=>{F.classes[0].sold.count=0;},F=>{F.classes[0].items=[];},F=>{F.classes[0].items[0].account='Another';},
    F=>{F.classes[0].items[0].to='2099-01-01';},F=>{F.classes[0].items[0].from='2025-02-01';},F=>{F.classes[0].items[0].rateBp=[1,2];},F=>{F.classes[0].items[0].rateBp[0]=1.5;},F=>{F.classes[0].items[0].rateBp=null;},F=>{F.classes[0].items[0].rateBp=undefined;},F=>{delete F.classes[0].all.rateBp;},F=>{delete F.classes[0].held.rateBp;},F=>{F.classes[0].items[0].betaCenti=1001;},F=>{delete F.classes[0].items[0].betaMonths;},F=>{F.classes[0].items[0].betaMonths=11;},F=>{F.classes[0].items[0].held=1;},F=>{F.classes[0].items[0].name='';},F=>{F.classes[0].held.betaCenti=0.5;},F=>{F.classes[0].items[0].drawBp=1;},F=>{F.classes[0].items[0].drawBp=-10001;},F=>{delete F.classes[0].items[0].priceMonths;},F=>{F.classes[0].items[0].downMonths=13;},F=>{F.classes[0].items[0].priceMonths=2;},F=>{F.classes[0].items[1].drawBp=-5;}])await assert.rejects(f.ratio.validateModel(build(edit)));
  // sold-gap:v1, gap-trend:v1 (owner request 2026-12-08) — a sold fund's money beside the benchmark's side, and the class's
  // difference month by month, both out of sight on the class card for the funds page to set out. Synthetic figures.
  {const more=build(F=>{const {drawBp:_gone,...sold}=F.classes[0].items[1];F.classes[0].items[1]=sold;Object.assign(sold,{inCents:4000000,outCents:4300000,gapCents:-520000});F.classes[0].trend={days:['2024-01-31','2024-02-29','2024-03-31','2024-04-30'],gapCents:[0,100000,-250000,-1234500],netCents:[5000000,5000000,9000000,9000000]};});
    await f.ratio.validateModel(more);const h=f.ratio.render(more);assert.doesNotMatch(h,/NaN|undefined|Infinity/);
    assert.ok(h.includes('<div class="ratio-sold-gap" hidden><p class="ratio-shadow-sum">已清仓 1 笔：投入合计 USD 40,000，收回合计 USD 43,000。差额算到各自卖出日，之后不再变动。</p>'));
    assert.match(h,/<small>[^<]* · 卖出 2025-01-31<\/small><\/td><td>40,000<\/td><td>43,000<\/td><td class="risk-bad">−5,200<\/td><\/tr><\/tbody>/);
    {const it=more.classificationSummary.assetAllocation.fundCompare.classes[0].items[1];assert.ok(it.from&&h.includes(' · 首次买入 '+it.from+' · 卖出 2025-01-31</small>'),'first-buy:v1 — a sold fund also says when it was first bought');}
    const t=h.match(/<div class="ratio-gap-trend" hidden>[^]*?<\/p><\/div>/)[0];
    // class-mean:v1 — the mean of the month-ends' money still invested rides on the chart's axis for the fund page to read.
    assert.match(t,/<div class="ratio-gap-trend-axis" data-trend-day="2024-04-30" data-trend-gap="−1\.2 万" data-trend-mean="\d[\d,]*" data-trend-since="\d{4}-\d{2}" data-trend-now="\d[\d,]*" data-trend-left="[^"<>]+"><span>/);
    // left-out:v1 (owner request 2026-12-29) — what the class holds and the comparison does not carry is named with its amount, the
    // largest first. One carried is not named, one of two alike still is, and where nothing is left out nothing is said.
    {const rows=more.classificationSummary.fundDistributions.find(x=>x.name==='对冲基金').groups.flatMap(g=>g.holdings),carried=h=>({held:true,account:h.account,name:h.name,securityCode:h.securityCode,from:'2024-01-02',to:'2024-03-31',rateBp:[1,2,3]});
      const left=async(list,alike)=>{const m=structuredClone(more),k=m.classificationSummary.assetAllocation.fundCompare.classes[0];if(alike){const [x,y]=m.classificationSummary.fundDistributions.find(d=>d.name==='对冲基金').groups.flatMap(g=>g.holdings);Object.assign(y,{account:x.account,name:x.name,securityCode:x.securityCode});}k.items.push(...list);k.all.count+=list.length;k.held.count+=list.length;await f.ratio.validateModel(m);return f.ratio.render(m).match(/ data-trend-left="([^"]*)"/)?.[1]??null;};
      const names=rows.map(h=>[h.valueCents,h.securityCode]).sort((a,b)=>b[0]-a[0]),said=await left([]);assert.ok(rows.length>2);assert.equal(said.split('、').length,rows.length);assert.deepEqual(said.split('、').map((s,i)=>s.endsWith(' USD '+Math.round(names[i][0]/100).toLocaleString('en-US'))&&s.includes(names[i][1])),rows.map(()=>true),said);
      assert.equal(await left(rows.map(carried)),null);assert.equal(await left(rows.slice(1).map(carried)),said.split('、')[names.findIndex(n=>n[1]===rows[0].securityCode)]);assert.equal((await left([carried(rows[0])],true)).split('、').length,rows.length-1);assert.equal(await left([carried(rows[0]),...rows.map((h,i)=>carried(i===1?rows[0]:h)).slice(1)],true),null);assert.equal((await left(rows.map(h=>({...carried(h),account:h.account===account?result.model.exposure.summary.accounts[1]:account})))).split('、').length,rows.length);}
    // nav-priced:v1 (owner request 2027-01-02) — beside the units of a line, the day they were last priced, as the comparison has it: one day for
    // all the lots of the line, or none is named; a fund the comparison does not carry keeps its units without a day.
    {const lines=async edit=>{const m=structuredClone(more),k=m.classificationSummary.assetAllocation.fundCompare.classes[0],h=m.classificationSummary.fundDistributions.find(d=>d.name==='对冲基金').groups.flatMap(g=>g.holdings),items=h.map(x=>({held:true,account:x.account,name:x.name,securityCode:x.securityCode,from:'2024-01-02',to:'2024-03-31',rateBp:[1,2,3]}));
      for(const [i,x] of h.entries())x.units=i+1;edit?.(items,h);k.items.push(...items);k.all.count+=items.length;k.held.count+=items.length;await f.ratio.validateModel(m);return h.map(x=>f.ratio.render(m).split('<li class="ratio-fund-holding"').slice(1).find(l=>l.includes('data-security-code="'+x.securityCode+'"')).match(/^[^>]*/)[0]);};
      const all=await lines();assert.ok(all.length>2);assert.deepEqual(all,all.map((_,i)=>' data-source-count="1" data-units="'+(i+1)+'" data-priced="2024-03-31"'));
      const some=await lines(l=>{l[0].to='2024-02-29';l.splice(1,1);});assert.deepEqual(some.slice(0,3),[' data-source-count="1" data-units="1" data-priced="2024-02-29"',' data-source-count="1" data-units="2"',' data-source-count="1" data-units="3" data-priced="2024-03-31"']);
      assert.deepEqual((await lines((l,h)=>{delete h[0].units;})).slice(0,2),[' data-source-count="1"',' data-source-count="1" data-units="2" data-priced="2024-03-31"'],'a day without units says nothing');}
    // Four chips: now, three months, the lowest; a year only when there are more than twelve months.
    // month-chip:v1 — the change since the point before the last one, with the day it is counted from.
    // trend-day:v1 — the last point says the day it runs to: in its box, at the end of the axis and on a line of its own.
    assert.match(t,/<small>04-30<\/small><\/div><div><span>近 1 个月<\/span><b class="risk-(ok|bad)">[+−]?[\d.,]+ 万<\/b><small>\d\d-\d\d 起<\/small><\/div><div><span>近 3 个月<\/span>/);
    assert.ok(t.includes('<div><span>近 3 个月</span><b class="risk-bad">−1.2 万</b></div><div><span>最低</span><b class="risk-bad">−1.2 万</b><small>2024-04</small></div>'));assert.doesNotMatch(t,/近 12 个月/);
    // One place to touch for each month, with that month's words ready; the last month's words stand until one is touched.
    assert.equal(t.split('data-trend-words=').length-1,4);assert.ok(t.includes('<span>2024-01</span><span>上：累计差额　下：当月变化</span><span>2024-04-30</span>'));assert.ok(t.includes('data-trend-words="2024-03-31\n累计 −2,500，当月 −3,500，在投 90,000"'));assert.ok(t.includes('data-trend-words="2024-01-31\n累计 +0，在投 50,000"'));
    assert.ok(t.endsWith('<p class="ratio-gap-trend-read" data-trend-read>2024-04-30\n累计 −12,345，当月 −9,845，在投 90,000</p></div>'));
    assert.equal(t.split('<rect class="up"').length-1,1);assert.equal(t.split('<rect class="down"').length-1,2);assert.match(t,/<svg viewBox="0 0 320 150" role="img" aria-label="对冲基金对标普的累计金额差额，按月，自 2024-01 至 2024-04-30">/);
    // Without them the page is what it was.
    assert.equal(h.replace(/<div class="ratio-sold-gap" hidden>.*?<\/table><\/div>/,'').replace(t,''),html);
    for(const edit of [F=>{delete F.classes[0].items[1].inCents;},F=>{F.classes[0].items[1].inCents=0;},F=>{F.classes[0].items[1].outCents=-1;},F=>{F.classes[0].items[1].gapCents=0.5;},F=>{Object.assign(F.classes[0].items[0],{inCents:1,outCents:1,gapCents:1});},F=>{F.classes[0].trend.days.pop();},F=>{F.classes[0].trend.days[1]='2024-01-31';},F=>{F.classes[0].trend.days[3]='2099-01-01';},F=>{F.classes[0].trend.gapCents[0]=0.5;},F=>{F.classes[0].trend.extra=1;},F=>{F.classes[0].trend={days:['2024-01-31','2024-02-29'],gapCents:[0,1],netCents:[1,1]};},F=>{F.classes[0].trend.netCents='x';}])
      await assert.rejects(f.ratio.validateModel((()=>{const m=structuredClone(more);edit(m.classificationSummary.assetAllocation.fundCompare);return m;})()));}
});
