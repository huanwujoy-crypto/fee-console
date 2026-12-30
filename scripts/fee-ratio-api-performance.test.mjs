// All identifiers, names, dates and figures below are synthetic. No network,
// credential, file or real Sharesight response is used by these tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createApiPerformanceCore} from './fee-ratio-api-performance.mjs';
import {createAggregateReturnsCore} from './fee-ratio-aggregate-returns.mjs';
globalThis.fetch=async()=>{throw Error('OFFLINE_TEST_NETWORK_FORBIDDEN');};

const core=createApiPerformanceCore(),ASOF='2026-11-10',ALL='2018-01-01',ONE='2025-11-10';
const accounts=Array.from({length:10},(_,i)=>({id:700+i,name:'Invented member '+i}));
// code, market, asset class, member index, first-buy date, earliest record kind
const POSITIONS=[
  ['VC-A','PRIVATE','VC/PE',2,'2019-01-02','BUY'],
  ['宏观-2020-01-Alpha','PRIVATE','对冲基金',3,'2020-02-03','BUY'],['宏观-2021-05-Beta','PRIVATE','对冲基金',4,'2021-06-07','BUY'],['Legacy hedge fund','PRIVATE','对冲基金',3,'2019-05-06','OPENING_BALANCE'],
  ['多策略-2022-03-Gamma','PRIVATE','对冲基金',3,'2022-04-05','BUY'],
  ['地产-2021-01-Delta','PRIVATE','常青基金',5,'2021-02-03','BUY'],['地产-2021-01-Delta','PRIVATE','常青基金',6,'2021-03-04','BUY'],['No date evergreen','PRIVATE','常青基金',5,'2022-08-09','BUY'],
  ['AAA','NYSE','美国底仓',0,'2019-03-04','OPENING_BALANCE'],['BBB','NASDAQ','美国科技',0,'2023-01-05','BUY'],['BBB','NASDAQ','美国科技',1,'2026-02-03','BUY'],
  ['CCC','LSE','非美发达',0,'2020-07-08','BUY'],['DDD','HKG','新兴市场',1,'2021-09-10','BUY'],['THEME','NYSE','主题投资',0,'2022-11-12','BUY'],['BOND','NYSE','防御资产',0,'2018-06-07','BUY']];
const holdingId=i=>4000+i,pid=p=>accounts[p[3]].id;
// The grouping each custom group puts a position in. Names are arbitrary on purpose.
const GROUPING={
  asset:p=>p[2],
  income:p=>p[2]==='对冲基金'?(p[0].startsWith('多策略')?'Bucket K':'Bucket M'):p[2]==='常青基金'?(p[0]==='No date evergreen'?'Bucket Z':'Bucket R'):p[2]==='VC/PE'?'Bucket V':'Anything else',
  stock:p=>['美国底仓','美国科技','非美发达','新兴市场'].includes(p[2])?'Equities':'Not equities',
  top:p=>p[0]==='地产-2021-01-Delta'?'Top evergreen':p[0]==='BBB'?'Top tech':'Rest'};
function report(group,period,edit=()=>{}){
  const holdings=POSITIONS.map((p,i)=>({id:holdingId(i),instrument:{code:p[0],market_code:p[1],name:'Invented '+p[0]},quantity:1,value:100+i,total_gain:10+i,total_gain_percent:1+i/4,limited:false,valid_position:true,portfolio:{id:pid(p),name:accounts[p[3]].name,consolidated:false},group_id:9,group_name:GROUPING[group](p)}));
  const names=[...new Set(holdings.map(h=>h.group_name))];
  const sub_totals=names.map((group_name,n)=>({group_id:9,group_name,value:500+n,total_gain:50+n,total_gain_percent:(period==='all'?5:2)+n/10+GROUPS.indexOf(group)}));
  const cash_accounts=[{id:8001,name:'Invented cash',value:25.5,total_gain:null,total_gain_percent:null,currency:{code:'USD'},portfolio:{id:accounts[0].id,name:accounts[0].name}},{id:8002,name:'Invented cash',value:30,total_gain:1.25,total_gain_percent:.5,currency:{code:'USD'},portfolio:{id:accounts[1].id,name:accounts[1].name}}];
  const r={portfolio_id:39,start_date:period==='all'?ALL:ONE,end_date:ASOF,include_sales:true,currency:{code:'USD'},percentages_annualised:period==='all',value:9999.99,total_gain:1234.56,total_gain_percent:period==='all'?6.78:3.21,holdings,sub_totals,cash_accounts};
  edit(r);return r;
}
const GROUPS=['asset','income','top','stock'];
function capture(edit=()=>{}){
  const c={schema:core.CAPTURE,asOf:ASOF,allStartDate:ALL,accounts:structuredClone(accounts),
    reports:Object.fromEntries(GROUPS.flatMap((g,gi)=>['all','oneYear'].map((p,pi)=>[g+'.'+p,{report:report(g,p),sha256:String((gi*2+pi+1)%10).repeat(64)}]))),
    holdings:{sha256:'a'.repeat(64),capturedAt:'2026-11-10T09:00:00.000Z',rows:POSITIONS.map((p,i)=>({portfolioId:pid(p),holding:{id:holdingId(i),inception_date:p[4]}}))},
    trades:{rows:POSITIONS.flatMap((p,i)=>[{portfolioId:pid(p),trade:{holding_id:holdingId(i),transaction_date:p[4],description_code:p[5],state:'confirmed'}},{portfolioId:pid(p),trade:{holding_id:holdingId(i),transaction_date:'2026-06-01',description_code:'BUY',state:'confirmed'}}])},
    cash:{sha256:'b'.repeat(64),capturedAt:'2026-11-10T09:01:00.000Z',accounts:[{portfolioId:accounts[0].id,cashAccountId:8001},{portfolioId:accounts[1].id,cashAccountId:8002}],
      transactions:[{cashAccountId:8001,dateTime:'2018-02-03T00:00:00.000Z'},{cashAccountId:8001,dateTime:'2024-01-01T00:00:00.000Z'},{cashAccountId:8002,dateTime:'2019-04-05T00:00:00.000Z'}]}};
  edit(c);return c;
}
const member=(i,code,market)=>({account:accounts[i].name,market,securityCode:code});
// The existing contract wants five targets for each of the three fund classes and none or five for the secondary market.
const absent=(category,n)=>({category,name:'Invented absent '+category+' '+n,members:[member(9,'ABSENT-'+category+'-'+n,'PRIVATE')],basis:'fund-holding'});
const FUND_TARGETS=[{category:'PE/VC',name:'Invented VC-A',members:[member(2,'VC-A','PRIVATE')],basis:'fund-holding'},...[1,2,3,4].map(n=>absent('PE/VC',n)),
  {category:'对冲基金',name:'Invented Gamma',members:[member(3,'多策略-2022-03-Gamma','PRIVATE')],basis:'fund-holding'},...[1,2,3,4].map(n=>absent('对冲基金',n)),
  {category:'常青基金',name:'Delta',members:[member(5,'地产-2021-01-Delta','PRIVATE'),member(6,'地产-2021-01-Delta','PRIVATE')],basis:'fund-holding'},...[1,2,3,4].map(n=>absent('常青基金',n))];
const SECONDARY_TARGETS=[
  {category:'二级市场',name:'Invented BBB',members:[member(0,'BBB','NASDAQ'),member(1,'BBB','NASDAQ')],basis:'direct-holdings-only'},
  {category:'二级市场',name:'Invented AAA',members:[member(0,'AAA','NYSE')],basis:'direct-holdings-only'},
  {category:'二级市场',name:'Invented CCC',members:[member(0,'CCC','LSE')],basis:'direct-holdings-only'},
  {category:'二级市场',name:'Invented gone',members:[member(0,'GONE','NYSE')],basis:'direct-holdings-only'},
  {category:'二级市场',name:'Invented none',members:[],basis:'direct-holdings-only'}];
const TARGETS=[...FUND_TARGETS,...SECONDARY_TARGETS];
const build=(edit,targets=[])=>core.build(capture(edit),{topTargets:targets});
const rowOf=(p,period,name,parent=null)=>p.reports.find(r=>r.period===period).rows.find(r=>r.scope.name===name&&r.scope.parent===parent);
const each=(c,fn)=>{for(const k of Object.keys(c.reports))fn(c.reports[k].report,k);};

test('scopes follow which positions a sub-total covers, never the name of the custom group',()=>{
  const p=build();
  assert.equal(p.transport,'official-api');assert.deepEqual(p.reports.map(r=>[r.period,r.startDate,r.endDate,r.cashPerformance,r.additionalSources.length]),[['all',ALL,ASOF,'included',2],['oneYear',ONE,ASOF,'included',2]]);
  const all=p.reports[0],names=all.rows.map(r=>[r.scope.type,r.scope.name,r.scope.parent,r.members.length]);
  assert.deepEqual(names,[['classification','PE/VC',null,1],['classification','对冲基金',null,4],['classification','常青基金',null,3],['classification','美国底仓',null,1],['classification','美国科技',null,2],['classification','非美发达',null,1],['classification','新兴市场',null,1],['classification','主题投资',null,1],['classification','防御资产',null,1],
    ['portfolio','All Together',null,17],
    // "Bucket M" holds two dated 宏观 funds and one undated legacy fund: one strategy name, taken from the dated ones.
    ['fund-strategy','宏观','对冲基金',3],['fund-strategy','多策略','对冲基金',1],['fund-strategy','地产','常青基金',2],
    // No member of "Bucket Z" carries a dated name.
    ['fund-strategy','未分类','常青基金',1],
    ['classification','二级市场',null,7],['classification','股票市场',null,5]]);
  // Figures are the provider's own, with API identities and field locators.
  const view=createAggregateReturnsCore().build(p,{expectedAccounts:p.accounts,expectedAsOf:ASOF}),item=(name,parent=null)=>view.items.find(i=>i.scope.name===name&&i.scope.parent===parent).periods;
  assert.equal(item('对冲基金').all.nativePct,rowOf(p,'all','对冲基金').returnPct);
  assert.match(item('对冲基金').all.source.apiReportId,/^apireport_[a-f0-9]{32}$/);assert.equal(item('对冲基金').all.source.locator,'report.sub_totals[2].total_gain_percent');
  assert.deepEqual([item('All Together').all.nativePct,item('All Together').all.nativeAmountUSD,item('All Together').all.memberCount],[6.78,1234.56,17]);
  assert.equal(item('All Together').all.source.locator,'report[1].total_gain_percent');
  assert.doesNotMatch(JSON.stringify(p),/libfile_|Bucket|Anything else|Equities|workbook/);
});

test('a rate is annualised only on the provider flag and a full year held; start dates and opening balances come from the listing and trades',()=>{
  const p=build(),unit=(period,name,parent=null)=>rowOf(p,period,name,parent).unit;
  // 美国科技 has a member first bought within the last year.
  assert.deepEqual([unit('all','对冲基金'),unit('all','美国科技'),unit('oneYear','对冲基金'),unit('oneYear','美国科技')],['p.a.','unknown','period','period']);
  assert.equal(build(c=>each(c,(r,k)=>{if(k.endsWith('.all'))r.percentages_annualised=false;})).reports[0].rows.every(r=>r.unit==='unknown'),true);
  assert.equal(build(c=>each(c,(r,k)=>{if(k.endsWith('.oneYear'))r.percentages_annualised=true;})).reports[1].rows.every(r=>r.unit==='unknown'),true);
  const e=p.inceptionEvidence,kind=code=>e.members.find(m=>m.securityCode===code).dateKind;
  assert.equal(e.schema,'fee-console.ratio-inception-source.v2');assert.deepEqual(e.sourceCaptures.map(s=>s.sourceKind),['sharesight-api-holdings','sharesight-api-holdings']);
  assert.deepEqual([kind('AAA'),kind('Legacy hedge fund'),kind('BBB'),kind('Invented cash')],['holding-opening-balance','holding-opening-balance','holding-inception','cash-first-transaction']);
  assert.deepEqual(e.members.filter(m=>m.market==='CASH').map(m=>m.startDate).sort(),['2018-02-03','2019-04-05']);
  const view=createAggregateReturnsCore().build(p,{expectedAccounts:p.accounts,expectedAsOf:ASOF}),period=name=>view.items.find(i=>i.scope.name===name&&i.scope.parent===null).periods.all;
  assert.deepEqual([period('美国底仓').investmentStartDate,period('美国底仓').investmentStartBasis],['2019-03-04','opening-balance-record']);
  // The whole portfolio starts with a cash transaction, which is not an opening-balance holding.
  assert.deepEqual([period('All Together').investmentStartDate,Object.hasOwn(period('All Together'),'investmentStartBasis')],['2018-02-03',false]);
});

// The `top` grouping read again with report_combined=true: the same report plus the provider's own row per security.
function withCombined(c,{ids='object',edit=()=>{}}={}){
  for(const [n,period] of ['all','oneYear'].entries()){
    const r=structuredClone(c.reports['top.'+period].report),merged=new Map();
    for(const h of r.holdings){const k=h.instrument.market_code+'|'+h.instrument.code,old=merged.get(k)||{instrument:{...h.instrument},portfolios:[],value:0,quantity:0,group_name:h.group_name,total_gain_percent:(period==='all'?40:4)+merged.size/8,id:null,limited:null,valid_position:null};
      old.portfolios.push(ids==='object'?{id:h.portfolio.id,name:h.portfolio.name}:h.portfolio.id);old.value+=h.value;merged.set(k,old);}
    r.report_combined=true;r.combined_holdings=[...merged.values()];edit(r,period);
    c.reports['topCombined.'+period]={report:r,sha256:String(8+n).repeat(64)};
  }
}
const noBucket=c=>each(c,(r,k)=>{if(k.startsWith('top.')){for(const h of r.holdings)if(h.group_name==='Top tech')h.group_name='Rest';r.sub_totals=r.sub_totals.filter(x=>x.group_name!=='Top tech');}});
test('a security held in several accounts takes the provider\'s own combined row; nothing else changes',()=>{
  // BBB sits in two accounts and, here, in no bucket of its own: without the combined reading it has no figure.
  const before=core.build(capture(noBucket),{topTargets:TARGETS});
  assert.ok(before.topHoldings.reports[0].unavailable.some(u=>u.target.name==='Invented BBB'));
  for(const ids of ['object','bare']){
    const p=core.build(capture(c=>{noBucket(c);withCombined(c,{ids});}),{topTargets:TARGETS});
    for(const [n,period] of ['all','oneYear'].entries()){
      const top=p.topHoldings.reports[n],row=top.rows.find(r=>r.target.name==='Invented BBB');
      assert.ok(row,period);assert.equal(row.sourceSheet,'report.combined_holdings');assert.equal(row.memberEvidence.length,2);assert.deepEqual(row.memberEvidence.map(e=>e.account).sort(),[accounts[0].name,accounts[1].name].sort());
      // The provider's figure for the merged security, taken as given: not either account's own row, nor a mean of them.
      assert.equal(row.returnPct,capture(c=>{noBucket(c);withCombined(c);}).reports['topCombined.'+period].report.combined_holdings.find(h=>h.instrument.code==='BBB').total_gain_percent);
      const own=report('top',period).holdings.filter(h=>h.instrument.code==='BBB').map(h=>h.total_gain_percent);assert.equal(own.length,2);assert.equal(own.includes(row.returnPct),false);assert.notEqual(row.returnPct,(own[0]+own[1])/2);
      // One additional source per period, and it is the combined reading for every row that needs one.
      assert.equal(top.additionalSources.length,1);assert.equal(top.additionalSources[0].locator,'api-v3-performance-custom-group topCombined.'+period);
      assert.deepEqual([...new Set(top.rows.filter(r=>r.sourceFileId).map(r=>r.sourceFileId))],[top.additionalSources[0].apiReportId]);
      // The fund sub-total and every single-account row are exactly what they were.
      const same=r=>({...r,sourceFileId:undefined}),old=before.topHoldings.reports[n];
      for(const name of ['Invented VC-A','Invented Gamma','Delta','Invented AAA','Invented CCC'])assert.deepEqual(same(top.rows.find(r=>r.target.name===name)),same(old.rows.find(r=>r.target.name===name)),name);
      assert.equal(top.unavailable.length,old.unavailable.length-1);
    }
    // The viewer's own core accepts it against the same targets and shows the figure.
    const view=createAggregateReturnsCore().build(p,{expectedAccounts:p.accounts,expectedAsOf:ASOF,topTargets:TARGETS});
    assert.equal(Number.isFinite(view.topHoldings.items.find(i=>i.target.name==='Invented BBB').periods.all.nativePct),true);
  }
  // With a bucket of its own, the matching sub-total stays the figure, exactly as before; the combined row only fills a gap.
  const withBucket=core.build(capture(),{topTargets:TARGETS}).topHoldings.reports[0],both=core.build(capture(c=>withCombined(c)),{topTargets:TARGETS}).topHoldings.reports[0];
  for(const name of ['Invented BBB','Delta']){const a=both.rows.find(r=>r.target.name===name),b=withBucket.rows.find(r=>r.target.name===name);assert.equal(a.sourceSheet,'report.sub_totals');assert.equal(a.returnPct,b.returnPct);assert.equal(a.sourceRow,b.sourceRow);}
  assert.equal(both.additionalSources.length,1);
});
test('a combined reading that is not an exact repeat, or a combined row that does not fit, changes nothing',()=>{
  const plain=core.build(capture(noBucket),{topTargets:TARGETS});
  const sameAsPlain=edit=>assert.deepEqual(core.build(capture(c=>{noBucket(c);withCombined(c,{edit});}),{topTargets:TARGETS}),plain);
  // Not an exact repeat of the plain `top` report: ignored as a whole.
  sameAsPlain(r=>{r.holdings[0].total_gain_percent+=1;});sameAsPlain(r=>{r.sub_totals[0].total_gain_percent+=1;});sameAsPlain(r=>{r.holdings[13].group_name='Elsewhere';r.sub_totals.push({group_id:9,group_name:'Elsewhere',value:1,total_gain:1,total_gain_percent:1});});
  sameAsPlain(r=>{delete r.combined_holdings;});sameAsPlain(r=>{r.combined_holdings='x';});
  // The row for the security does not fit: no return, two rows, an account missing or unknown, an unlisted holder, a bad shape.
  const bbb=r=>r.combined_holdings.find(h=>h?.instrument?.code==='BBB');
  for(const edit of [r=>{bbb(r).total_gain_percent=null;},r=>{bbb(r).total_gain_percent='7';},r=>{r.combined_holdings.push(structuredClone(bbb(r)));},r=>{bbb(r).portfolios.pop();},
    r=>{bbb(r).portfolios.push({id:999999});},r=>{bbb(r).portfolios.push({id:accounts[4].id});},r=>{bbb(r).portfolios=[];},r=>{bbb(r).portfolios='x';},r=>{bbb(r).portfolios.push(bbb(r).portfolios[0]);},
    r=>{bbb(r).instrument.code='OTHER';},r=>{r.combined_holdings=r.combined_holdings.filter(h=>h.instrument.code!=='BBB');},r=>{r.combined_holdings.unshift(null,7,'x');bbb(r).total_gain_percent=NaN;}]){
    const got=core.build(capture(c=>{noBucket(c);withCombined(c,{edit});}),{topTargets:TARGETS});
    for(const n of [0,1]){assert.equal(got.topHoldings.reports[n].rows.some(r=>r.target.name==='Invented BBB'),false);assert.ok(got.topHoldings.reports[n].unavailable.some(u=>u.target.name==='Invented BBB'&&u.reason==='native-aggregate-not-provided'));
      assert.deepEqual(got.reports[n],plain.reports[n]);}
  }
  // Half a pair, or a combined entry that is not a report of the same window, is refused like any other bad report.
  assert.throws(()=>core.build(capture(c=>{withCombined(c);delete c.reports['topCombined.oneYear'];}),{topTargets:TARGETS}),{message:'RATIO_API_PERFORMANCE_REPORT'});
  assert.throws(()=>core.build(capture(c=>{withCombined(c);c.reports['topCombined.all'].report.start_date='2001-01-01';}),{topTargets:TARGETS}),{message:'RATIO_API_PERFORMANCE_REPORT'});
  assert.throws(()=>core.build(capture(c=>{withCombined(c);c.reports['topCombined.all'].sha256='x';}),{topTargets:TARGETS}),{message:'RATIO_API_PERFORMANCE_REPORT'});
});
test('top five: one holding uses its own row, several accounts use the matching sub-total, anything else is unavailable',()=>{
  const p=core.build(capture(),{topTargets:TARGETS}),top=p.topHoldings.reports[0];
  assert.deepEqual(top.rows.map(r=>[r.target.name,r.sourceSheet,r.memberEvidence.length,Boolean(r.sourceFileId),r.unit]),[['Invented VC-A','report.holdings',1,false,'p.a.'],['Invented Gamma','report.holdings',1,false,'p.a.'],['Delta','report.sub_totals',2,true,'p.a.'],
    ['Invented BBB','report.sub_totals',2,true,'unknown'],['Invented AAA','report.holdings',1,false,'p.a.'],['Invented CCC','report.holdings',1,false,'p.a.']]);
  assert.equal(top.unavailable.length,14);
  assert.deepEqual(top.unavailable.slice(-2),[{target:{category:'二级市场',name:'Invented gone'},reason:'native-aggregate-not-provided'},{target:{category:'二级市场',name:'Invented none'},reason:'no-direct-holding'}]);
  assert.equal(top.rows[4].returnPct,report('asset','all').holdings[8].total_gain_percent);assert.equal(top.additionalSources.length,1);
  // The viewer's own core accepts it against the same targets.
  const view=createAggregateReturnsCore().build(p,{expectedAccounts:p.accounts,expectedAsOf:ASOF,topTargets:TARGETS});assert.equal(view.topHoldings.targets.length,20);
  // A sub-total that also covers another instrument is not that target's figure.
  const mixed=core.build(capture(c=>each(c,(r,k)=>{if(k.startsWith('top.'))r.holdings[13].group_name='Top tech';})),{topTargets:TARGETS});
  assert.equal(mixed.topHoldings.reports[0].rows.some(r=>r.target.name==='Invented BBB'),false);
  assert.ok(mixed.topHoldings.reports[0].unavailable.some(u=>u.target.name==='Invented BBB'&&u.reason==='native-aggregate-not-provided'));
  // An evergreen fund's redeemed lot sits in the same provider sub-total under the same dated name, with a code no
  // current holding has. The sub-total is still that fund's figure; a lot of any other name in it is not.
  const lot=name=>c=>each(c,(r,k)=>{r.holdings[7].instrument={code:name,market_code:'PRIVATE',name:'Invented '+name};
    if(k.startsWith('top.'))r.holdings[7].group_name='Top evergreen';
    if(k.startsWith('income.')){r.holdings[7].group_name='Bucket R';r.sub_totals=r.sub_totals.filter(s=>s.group_name!=='Bucket Z');}});
  const redeemed=core.build(capture(lot('地产-2019-06-Delta')),{topTargets:TARGETS}).topHoldings.reports[0],delta=redeemed.rows.find(r=>r.target.name==='Delta');
  assert.deepEqual([delta.sourceSheet,delta.memberEvidence.length,delta.returnPct],['report.sub_totals',3,top.rows[2].returnPct]);
  assert.deepEqual(delta.memberEvidence.map(e=>e.securityCode).sort(),['地产-2019-06-Delta','地产-2021-01-Delta','地产-2021-01-Delta']);
  const other=core.build(capture(lot('地产-2019-06-Epsilon')),{topTargets:TARGETS}).topHoldings.reports[0];
  assert.equal(other.rows.some(r=>r.target.name==='Delta'),false);assert.ok(other.unavailable.some(u=>u.target.name==='Delta'));
  // Without targets there is no top-five section at all.
  assert.equal(Object.hasOwn(build(),'topHoldings'),false);
});

test('anything that does not fit exactly is refused with a fixed code',()=>{
  const refused=(edit,code,targets=[])=>assert.throws(()=>build(edit,targets),{message:'RATIO_API_PERFORMANCE_'+code},code);
  refused(c=>{c.schema='other';},'CAPTURE');refused(c=>{c.accounts.pop();},'CAPTURE');refused(c=>{c.allStartDate='2026-12-01';},'CAPTURE');
  refused(c=>{delete c.reports['top.oneYear'];},'REPORT');refused(c=>{c.reports['asset.all'].report.include_sales=false;},'REPORT');refused(c=>{c.reports['asset.all'].report.end_date='2026-11-09';},'REPORT');
  refused(c=>{c.reports['asset.all'].report.currency.code='HKD';},'REPORT');refused(c=>{c.reports['asset.all'].report.sub_totals.pop();},'REPORT');refused(c=>{c.reports['asset.all'].report.sub_totals[0].total_gain_percent=null;},'REPORT');
  refused(c=>{c.reports['asset.all'].report.holdings[0].limited=true;},'MEMBER');refused(c=>{c.reports['asset.all'].report.holdings[0].portfolio.id=999;},'MEMBER');
  refused(c=>{const h=c.reports['asset.all'].report.holdings;h.push({...h[0],id:4999});},'MEMBER');
  // The income grouping covers one position fewer than the asset grouping.
  refused(c=>{c.reports['income.all'].report.holdings.pop();},'MEMBER');
  // One income sub-total mixing two fund classes, or two strategies.
  refused(c=>each(c,(r,k)=>{if(k.startsWith('income.'))r.holdings[5].group_name='Bucket M';}),'STRATEGY');
  refused(c=>each(c,(r,k)=>{if(k.startsWith('income.')){r.holdings[4].group_name='Bucket M';r.sub_totals=r.sub_totals.filter(s=>s.group_name!=='Bucket K');}}),'STRATEGY');
  // Two sub-totals that would both be the same strategy of the same class.
  refused(c=>each(c,(r,k)=>{if(k.startsWith('income.')){r.holdings[2].group_name='Bucket M2';r.sub_totals.push({group_name:'Bucket M2',total_gain_percent:1});}}),'STRATEGY');
  // The secondary market split in two.
  refused(c=>each(c,(r,k)=>{if(k.startsWith('income.')){r.holdings[14].group_name='Other half';r.sub_totals.push({group_name:'Other half',total_gain_percent:1});}}),'SECONDARY');
  // No stock sub-total is exactly the four stock classes.
  refused(c=>each(c,(r,k)=>{if(k.startsWith('stock.'))r.holdings[13].group_name='Equities';}),'STOCK');
  refused(c=>{c.holdings.rows.pop();},'INCEPTION');refused(c=>{c.holdings.rows[0].holding.inception_date='2026-12-01';},'INCEPTION');
  // The listed date must be the earliest confirmed record's date.
  refused(c=>{c.trades.rows[0].trade.transaction_date='2018-12-31';},'INCEPTION');
  refused(c=>{c.cash.accounts.pop();},'CASH');refused(c=>{c.cash.transactions=c.cash.transactions.filter(t=>t.cashAccountId!==8002);},'CASH');refused(c=>{c.cash.transactions[0].dateTime='not a date';},'CASH');
  // A position bought before the requested all-time window fails the existing source contract.
  refused(c=>{c.allStartDate='2019-06-01';each(c,(r,k)=>{if(k.endsWith('.all'))r.start_date='2019-06-01';});},'CONTRACT');
  assert.equal(new Set(core.CODES).size,core.CODES.length);
});

test('same-code:v1 — two positions of one account under one code stay two, each with its own dates, whichever window lists them',()=>{
  // THEME is row 13: each twin sits in the same account and the same groups. [holding number, quantity, first buy, only in the all-time window]
  const HOST=13,twins=list=>c=>{for(const [n,quantity,first,past=false] of list){
    each(c,(r,k)=>{if(!past||k.endsWith('.all'))r.holdings.push({...structuredClone(r.holdings[HOST]),id:n,quantity,total_gain_percent:-n/1000,instrument:{code:'TWIN',market_code:'SWX',name:'Invented twin'}});});
    if(!c.holdings.rows.some(x=>x.holding.id===n)){c.holdings.rows.push({portfolioId:pid(POSITIONS[HOST]),holding:{id:n,inception_date:first}});c.trades.rows.push({portfolioId:pid(POSITIONS[HOST]),trade:{holding_id:n,transaction_date:first,description_code:'BUY',state:'confirmed'}});}
  }};
  const plain=build(),viewer=createAggregateReturnsCore(),dated=p=>Object.fromEntries(p.inceptionEvidence.members.filter(m=>m.securityCode.startsWith('TWIN')).map(m=>[m.securityCode,m.startDate]));
  const inTheme=(p,period)=>rowOf(p,period,'主题投资').members.map(m=>m.securityCode).sort();
  const OLD=[5001,0,'2025-08-01',true],NEW=[5002,0,'2025-09-01'];
  for(const list of [[OLD,NEW],[NEW,OLD]]){
    // Both sold, the older one before the trailing year began: the one opened last keeps the code, in both windows.
    const p=build(twins(list));
    assert.deepEqual(dated(p),{TWIN:'2025-09-01','TWIN [5001]':'2025-08-01'});
    assert.deepEqual([inTheme(p,'all'),inTheme(p,'oneYear')],[['THEME','TWIN','TWIN [5001]'],['THEME','TWIN']]);
    // The provider's own figures are taken as they stand; only who is counted in them grows by the two.
    for(const [n,extra] of [[0,2],[1,1]])for(const [i,x] of p.reports[n].rows.entries()){
      const before=plain.reports[n].rows[i];assert.deepEqual([x.scope,x.returnPct,x.sourceRow],[before.scope,before.returnPct,before.sourceRow]);
      assert.equal(x.members.length-before.members.length,['主题投资','All Together','二级市场'].includes(x.scope.name)?extra:0,x.scope.name);
    }
    assert.deepEqual(p.holdingReturns,plain.holdingReturns);
    const view=viewer.build(p,{expectedAccounts:p.accounts,expectedAsOf:ASOF});
    assert.equal(view.items.find(x=>x.scope.name==='主题投资').periods.all.memberCount,3);
  }
  // One still held keeps the code whatever its number; the sold one takes the longer name.
  assert.deepEqual(dated(build(twins([[5001,3,'2025-08-01'],NEW]))),{TWIN:'2025-08-01','TWIN [5002]':'2025-09-01'});
  assert.deepEqual(dated(build(twins([OLD,[5002,3,'2025-09-01']]))),{TWIN:'2025-09-01','TWIN [5001]':'2025-08-01'});
  // Three of them, and numbers of different lengths: the last opened is the largest number, not the last in the alphabet.
  assert.deepEqual(dated(build(twins([[999,0,'2025-07-01'],OLD,NEW]))),{TWIN:'2025-09-01','TWIN [5001]':'2025-08-01','TWIN [999]':'2025-07-01'});
  // Two still held, a quantity that is not known, or one position listed twice: refused as before.
  for(const list of [[[5001,3,'2025-08-01'],[5002,3,'2025-09-01']],[[5001,null,'2025-08-01'],[5002,3,'2025-09-01']],[[5001,undefined,'2025-08-01'],[5002,null,'2025-09-01']],[NEW,NEW]])
    assert.throws(()=>build(twins(list)),{message:'RATIO_API_PERFORMANCE_MEMBER'});
  // Held in any one of the reports is held: a report that says otherwise does not turn it into a sold one.
  assert.throws(()=>build(c=>{twins([[5001,0,'2025-08-01'],[5002,3,'2025-09-01']])(c);c.reports['asset.all'].report.holdings.find(h=>h.id===5001).quantity=3;}),{message:'RATIO_API_PERFORMANCE_MEMBER'});
  // Another account's position under the same code is no twin: nobody is renamed.
  const elsewhere=build(c=>{twins([NEW])(c);each(c,r=>{r.holdings.push({...structuredClone(r.holdings[HOST]),id:5003,quantity:3,portfolio:{id:accounts[1].id,name:accounts[1].name,consolidated:false},instrument:{code:'TWIN',market_code:'SWX',name:'Invented twin'}});});
    c.holdings.rows.push({portfolioId:accounts[1].id,holding:{id:5003,inception_date:'2025-09-03'}});c.trades.rows.push({portfolioId:accounts[1].id,trade:{holding_id:5003,transaction_date:'2025-09-03',description_code:'BUY',state:'confirmed'}});});
  assert.deepEqual(elsewhere.inceptionEvidence.members.filter(m=>m.securityCode.startsWith('TWIN')).map(m=>[m.account,m.securityCode,m.startDate]),[[accounts[0].name,'TWIN','2025-09-01'],[accounts[1].name,'TWIN','2025-09-03']]);
});
test('same-code:v1 — a top-five security that shares its code with a sold position keeps its own row and takes no merged figure',()=>{
  // Account 0 holds BBB; a second, sold position of the same account now carries that code too.
  const twin=c=>{each(c,r=>{r.holdings.push({...structuredClone(r.holdings[9]),id:5009,quantity:0,total_gain_percent:-77});});
    c.holdings.rows.push({portfolioId:accounts[0].id,holding:{id:5009,inception_date:'2025-09-09'}});c.trades.rows.push({portfolioId:accounts[0].id,trade:{holding_id:5009,transaction_date:'2025-09-09',description_code:'BUY',state:'confirmed'}});};
  const reasons=p=>p.topHoldings.reports.map(r=>[r.rows.some(x=>x.target.name==='Invented BBB'),r.unavailable.find(u=>u.target.name==='Invented BBB')?.reason]);
  // Held in two accounts: neither the bucket's sub-total nor the provider's merged row is that security alone, so neither is shown.
  // The merged row is tried both ways: naming the account once for each position, and once only.
  const once={edit:r=>{const row=r.combined_holdings.find(h=>h.instrument.code==='BBB');row.portfolios=row.portfolios.filter((x,i,all)=>all.findIndex(y=>y.id===x.id)===i);assert.equal(row.portfolios.length,2);}};
  for(const edit of [c=>{twin(c);},c=>{twin(c);withCombined(c);},c=>{noBucket(c);twin(c);withCombined(c);},c=>{noBucket(c);twin(c);withCombined(c,once);}])
    assert.deepEqual(reasons(core.build(capture(edit),{topTargets:TARGETS})),[[false,'native-aggregate-not-provided'],[false,'native-aggregate-not-provided']]);
  // Held in one account: the row of the position still held, never the sold one's.
  const alone=TARGETS.map(t=>t.name==='Invented BBB'?{...t,members:[member(0,'BBB','NASDAQ')]}:t),p=core.build(capture(twin),{topTargets:alone});
  for(const [n,period] of ['all','oneYear'].entries()){const x=p.topHoldings.reports[n].rows.find(r=>r.target.name==='Invented BBB');
    assert.deepEqual([x.returnPct,x.sourceRow,x.memberEvidence.map(m=>m.securityCode)],[report('asset',period).holdings[9].total_gain_percent,10,['BBB']]);}
  assert.ok(createAggregateReturnsCore().build(p,{expectedAccounts:p.accounts,expectedAsOf:ASOF,topTargets:alone}));
});

test('each fund position keeps its own native return for both windows, dated by its own first buy',()=>{
  const p=build(),h=p.holdingReturns,viewer=createAggregateReturnsCore();
  assert.equal(h.schema,'fee-console.ratio-holding-returns-source.v1');assert.deepEqual(h.reports.map(r=>r.period),['all','oneYear']);
  // The seven fund positions are rows 2..8 of the asset report; no other class contributes a row.
  for(const r of h.reports){
    assert.deepEqual(r.rows.map(x=>x.sourceRow),[2,3,4,5,6,7,8]);assert.deepEqual(r.rows.map(x=>x.returnPct),[1,2,3,4,5,6,7].map(i=>1+i/4));
    assert.deepEqual(r.rows.map(x=>x.parent),['对冲基金','对冲基金','对冲基金','对冲基金','常青基金','常青基金','常青基金']);
    assert.ok(r.rows.every(x=>Object.keys(x).sort().join()==='member,parent,returnPct,sourceRow,unit'&&x.unit===(r.period==='all'?'p.a.':'period')));
  }
  const view=viewer.build(p,{expectedAccounts:p.accounts,expectedAsOf:ASOF}),pick=(i,code)=>viewer.selectHolding(view,member(i,code,'PRIVATE'));
  assert.equal(view.holdings.length,7);
  const alpha=pick(3,'宏观-2020-01-Alpha');
  assert.deepEqual([alpha.parent,alpha.periods.all.status,alpha.periods.all.nativePct,alpha.periods.all.investmentStartDate,alpha.periods.all.endDate,alpha.periods.oneYear.status,alpha.periods.oneYear.nativePct,alpha.periods.oneYear.startDate],
    ['对冲基金','annualised',1.25,'2020-02-03',ASOF,'period-return',1.25,ONE]);
  assert.equal(Object.hasOwn(alpha.periods.oneYear,'investmentStartDate'),false);
  // An opening-balance record is said to be one; two lots of one product stay two rows with their own dates.
  assert.equal(pick(3,'Legacy hedge fund').periods.all.investmentStartBasis,'opening-balance-record');
  assert.deepEqual([pick(5,'地产-2021-01-Delta'),pick(6,'地产-2021-01-Delta')].map(x=>[x.periods.all.nativePct,x.periods.all.investmentStartDate]),[[2.25,'2021-02-03'],[2.5,'2021-03-04']]);
  // The account may arrive HTML-escaped from the exposure summary; anything unknown finds nothing.
  assert.equal(viewer.selectHolding(view,member(9,'Nothing','PRIVATE')),null);assert.equal(viewer.selectHolding({items:[]},member(3,'宏观-2020-01-Alpha','PRIVATE')),null);assert.equal(viewer.selectHolding(view,null),null);
  const html=viewer.renderHolding(alpha);
  assert.match(html,/^<span class="ratio-holding-yield"><span class="ratio-holding-yield-figure"><span>全部<\/span><strong>1\.25%<\/strong><small>年化<\/small><\/span><span class="ratio-holding-yield-figure"><span>近一年<\/span><strong>1\.25%<\/strong><\/span><span class="ratio-holding-yield-since">首次买入 2020-02-03<\/span><\/span>$/);
  assert.match(viewer.renderHolding(pick(3,'Legacy hedge fund')),/期初记录 2019-05-06/);assert.match(viewer.renderHolding(null),/收益率 —/);

  // Bought within the last year: never annualised, and marked as under one year in both windows.
  const young=build(c=>{c.holdings.rows[7].holding.inception_date='2026-03-02';c.trades.rows.find(r=>r.trade.holding_id===holdingId(7)&&r.trade.transaction_date==='2022-08-09').trade.transaction_date='2026-03-02';});
  assert.deepEqual(young.holdingReturns.reports.map(r=>r.rows.find(x=>x.sourceRow===8).unit),['unknown','period']);
  const youngItem=viewer.selectHolding(viewer.build(young,{expectedAccounts:young.accounts,expectedAsOf:ASOF}),member(5,'No date evergreen','PRIVATE'));
  assert.deepEqual([youngItem.periods.all.status,youngItem.periods.oneYear.status,youngItem.periods.all.investmentStartDate],['under-one-year','under-one-year','2026-03-02']);
  assert.match(viewer.renderHolding(youngItem),/全部<\/span><strong>2\.75%<\/strong><small>未满一年<\/small>.*近一年<\/span><strong>2\.75%<\/strong><small>未满一年<\/small>/);

  // A position without a usable figure is left out; with none at all the block is absent and the source is still valid.
  const gap=build(c=>each(c,(r,k)=>{if(k.startsWith('asset.'))r.holdings[1].total_gain_percent=null;}));
  assert.deepEqual(gap.holdingReturns.reports.map(r=>r.rows.map(x=>x.sourceRow)),[[3,4,5,6,7,8],[3,4,5,6,7,8]]);
  const none=build(c=>each(c,(r,k)=>{if(k.startsWith('asset.'))for(const i of [1,2,3,4,5,6,7])r.holdings[i].total_gain_percent=null;}));
  assert.equal(Object.hasOwn(none,'holdingReturns'),false);assert.equal(Object.hasOwn(viewer.build(none,{expectedAccounts:none.accounts,expectedAsOf:ASOF}),'holdings'),false);
  const old=structuredClone(p);delete old.holdingReturns;assert.equal(Object.hasOwn(viewer.build(old,{expectedAccounts:old.accounts,expectedAsOf:ASOF}),'holdings'),false);

  // The viewer refuses anything that is not exactly this shape or not bound to a fund-strategy row of the same period.
  const refuse=change=>{const bad=structuredClone(p);change(bad.holdingReturns,bad);assert.throws(()=>viewer.build(bad,{expectedAccounts:bad.accounts,expectedAsOf:ASOF}),/RATIO_PERFORMANCE_REFUSED/);};
  refuse(h=>{h.schema='x';});refuse(h=>{h.extra=1;});refuse(h=>{h.reports.pop();});refuse(h=>{h.reports[1].period='all';});refuse(h=>{h.reports[0].note=1;});
  refuse(h=>{h.reports[0].rows[0].name='x';});refuse(h=>{h.reports[0].rows[0].returnPct='1';});refuse(h=>{h.reports[0].rows[0].returnPct=Infinity;});refuse(h=>{h.reports[0].rows[0].unit='unavailable';});
  refuse(h=>{h.reports[0].rows[0].sourceRow=0;});refuse(h=>{h.reports[0].rows[1].sourceRow=h.reports[0].rows[0].sourceRow;});refuse(h=>{h.reports[0].rows.push(structuredClone(h.reports[0].rows[0]));});
  refuse(h=>{h.reports[0].rows[0].parent='常青基金';});refuse(h=>{h.reports[0].rows[0].member=member(0,'AAA','NYSE');});refuse(h=>{h.reports[0].rows[0].member.extra=1;});
  // A position bought within the year cannot be labelled annualised.
  assert.throws(()=>{const bad=structuredClone(young);bad.holdingReturns.reports[0].rows.find(x=>x.sourceRow===8).unit='p.a.';viewer.build(bad,{expectedAccounts:bad.accounts,expectedAsOf:ASOF});},/RATIO_PERFORMANCE_REFUSED/);
  // The top-five block is built from the same source and is unaffected by the new rows.
  const withTop=build(undefined,TARGETS);assert.ok(withTop.topHoldings&&withTop.holdingReturns);
  assert.equal(viewer.build(withTop,{expectedAccounts:withTop.accounts,expectedAsOf:ASOF,topTargets:TARGETS}).holdings.length,7);
});
