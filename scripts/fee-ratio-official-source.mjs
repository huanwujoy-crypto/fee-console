// Pure projection of complete, pinned official rows: downloaded workbooks or,
// as a separately labelled source, one Sharesight API report. This is not
// Sharesight authentication, a financial reader, an approval or a publisher.
export function createOfficialRatioSourceCore(){
  const RAW='sharesight-private-full-v2',RAW_API='sharesight-api-full-v1',INPUT='fee-console.ratio-sources.v2';
  const fail=()=>{throw Error('RATIO_OFFICIAL_SOURCE_REFUSED');};
  const exact=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join('|')===[...k].sort().join('|');
  const text=s=>typeof s==='string'&&s.length>0&&s.length<=1000&&!/[\u0000-\u001f\u007f]/.test(s);
  const date=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
  const instant=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)&&Number.isFinite(Date.parse(s));
  const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
  const canonical=o=>Array.isArray(o)?'['+o.map(canonical).join(',')+']':o&&typeof o==='object'?'{'+Object.keys(o).sort().map(k=>JSON.stringify(k)+':'+canonical(o[k])).join(',')+'}':JSON.stringify(o);
  const cents=n=>{if(typeof n!=='number'||!Number.isFinite(n)||Math.abs(n)>1e12||!/^[-]?\d+(?:\.\d{1,2})?$/.test(String(n)))fail();const c=Math.round(n*100);if(!Number.isSafeInteger(c))fail();return c;};
  const sum=rows=>{let total=0;for(const r of rows){total+=cents(r.valueUSD);if(!Number.isSafeInteger(total))fail();}return total/100;};
  const key=(a,c,m)=>JSON.stringify([a,c,m]);
  const four=s=>s==='VC/PE'?'PE/VC':s==='对冲基金'||s==='常青基金'?s:'二级市场';
  const names=['PE/VC','对冲基金','常青基金','二级市场'];
  const ETF_TYPES=new Set(['exchange_traded_fund','exchange_traded_funds','etf']);
  // Owner request (2026-11-26): a single-stock leveraged product ranks with the stock it tracks, at its own
  // asset value (never multiplied); index products stay ETFs. Two ETFs the owner treats as one line are one row.
  const LEVERAGED_STOCK={NVDL:['NVDA'],NVDU:['NVDA'],NVDX:['NVDA'],GGLL:['GOOGL','GOOG'],TSLL:['TSLA'],AVGX:['AVGO'],AVL:['AVGO'],VSTL:['VST'],MSFU:['MSFT'],AMZU:['AMZN'],METU:['META'],AAPU:['AAPL'],PLTU:['PLTR'],MSTU:['MSTR'],MSTX:['MSTR'],CONL:['COIN']};
  // leverage-exposure:v1 (owner request 2026-11-28). The daily multiple each leveraged product targets, so the six-class
  // overview can show the stock classes' exposure beside their assets. The same products as the page's risk card.
  const LEVERAGE_MULTIPLE={TQQQ:3,QLD:2,UPRO:3,SPXL:3,SSO:2,SOXL:3,TECL:3,NVDL:2,NVDU:2,NVDX:2,GGLL:2,TSLL:2,AVGX:2,AVL:2,VSTL:2,MSFU:2,AMZU:2,METU:2,AAPU:2,PLTU:2,MSTU:2,MSTX:2,CONL:2};
  const ETF_MERGED=[['CSPX','MXUS']];
  // Owner request (2026-11-27): the share classes of one company are one row, and a joined row carries a short
  // name of its own, chosen by its leading security. A joined row without a name here is shown by its codes.
  const STOCK_MERGED=[['GOOG','GOOGL']];
  const JOINED_LABEL={GOOG:'Alphabet',GOOGL:'Alphabet',NVDA:'NVIDIA',TSLA:'Tesla',AVGO:'Broadcom',VST:'Vistra',MSFT:'Microsoft',AMZN:'Amazon',META:'Meta',AAPL:'Apple',PLTR:'Palantir',MSTR:'Strategy',COIN:'Coinbase',CSPX:'美国大中盘',MXUS:'美国大中盘'};
  const mergedStock=r=>STOCK_MERGED.find(g=>g.includes(r.securityCode))||null;
  const leveragedStock=r=>Object.hasOwn(LEVERAGED_STOCK,r.securityCode)?LEVERAGED_STOCK[r.securityCode]:null;
  const mergedEtf=r=>ETF_MERGED.find(g=>g.includes(r.securityCode))||null;
  const holding=r=>({account:r.account,name:r.name,securityCode:r.securityCode,market:r.market,valueUSD:r.valueUSD});
  // A merged row keeps its parts only when it really joins different securities; its accounts follow its parts.
  const joined=(old,r)=>{if(!old.accounts.includes(r.account))old.accounts.push(r.account);old.accounts.sort();old.valueUSD=(cents(old.valueUSD)+cents(r.valueUSD))/100;const at=old.parts.find(h=>h.account===r.account&&h.securityCode===r.securityCode&&h.market===r.market);if(at)at.valueUSD=(cents(at.valueUSD)+cents(r.valueUSD))/100;else old.parts.push(holding(r));return old;};
  const settled=({parts,...row})=>new Set(parts.map(h=>h.securityCode+'|'+h.market)).size>1?{...row,...(Object.hasOwn(JOINED_LABEL,row.securityCode)?{label:JOINED_LABEL[row.securityCode]}:{}),sourceHoldings:parts}:row;
  // A joined row is identified by its largest security; a leveraged product leads only a row made of nothing else.
  const led=r=>{const by=new Map(),id=h=>h.securityCode+'|'+h.market,own=r.parts.some(h=>!leveragedStock(h))?r.parts.filter(h=>!leveragedStock(h)):r.parts;for(const h of own)by.set(id(h),(by.get(id(h))||0)+cents(h.valueUSD));
    const lead=[...own].sort((a,b)=>by.get(id(b))-by.get(id(a))||(id(a)<id(b)?-1:1))[0];return {...r,name:lead.name,securityCode:lead.securityCode,market:lead.market};};
  const BENCHMARK_EXCLUDED_BASIS='complete-official-classification-excluding-benchmark-only.v1';
  const LOOK_THROUGH_SECONDARY_BASIS='Exposure individual security direct plus ETF look-through, includes cash in class denominator';
  const benchmarkOnly=r=>r.account.replaceAll('&amp;','&')==='Citi-HK & 地产四期'&&['QQQ.NASDAQ','SPY.NYSE'].includes(r.securityCode+'.'+r.market);
  // Exact Sharesight dated-name suffix, not a fuzzy product/share-class alias.
  function evergreenName(r){
    for(const value of [r.securityCode,r.name]){
      const marker=value.match(/(?:^|[-–—_:：/\s])(?=(?:19|20)\d{2}(?:[-/.]|年))/);
      if(!marker)continue;
      const tail=value.slice(marker.index+marker[0].length);
      const name=tail.match(/^(?:19|20)\d{2}[-/.](?:0[1-9]|1[0-2])(?:\s*[-–—_:：/]\s*|\s+)(\S[\s\S]*)$/)?.[1]
        ||tail.match(/^(?:19|20)\d{2}年(?:0?[1-9]|1[0-2])月\s*(?:[-–—_:：/]\s*)?(\S[\s\S]*)$/)?.[1];
      if(name)return name.trim();
    }
    return null;
  }
  // Strategy is the first field of the original dated custom holding name.
  // Official exports preserve that name in securityCode, not the display alias.
  function strategyName(r){
    for(const value of [r.securityCode,r.name]){
      if(typeof value!=='string')continue;
      const dated=value.match(/^(.*?)((?:19|20)\d{2}[-/.](?:0[1-9]|1[0-2])[-–—_:：/\s]|(?:19|20)\d{2}年(?:0?[1-9]|1[0-2])月)/);
      if(!dated)continue;
      const first=dated[1].trim().split(/[-–—_:：/]+/u)[0].trim();
      return first||'未分类';
    }
    return '未分类';
  }
  // nav-priced:v1 (owner request 2027-01-02) — a fund's row also says how many units it is, where the source does, so that a
  // request made in shares can be priced at the latest value. A snapshot made before this has none and is rebuilt without.
  function fundDistributions(positions,includeFundHoldings,includeFundUnits){
    return ['常青基金','对冲基金'].map(name=>{
      const grouped=new Map();let totalCents=0;
      for(const r of positions.filter(p=>p.fourClass===name)){
        const category=strategyName(r),valueCents=cents(r.valueUSD);
        const group=grouped.get(category)||{name:category,valueCents:0,...(includeFundHoldings?{holdings:[]}: {})};
        totalCents+=valueCents;group.valueCents+=valueCents;
        if(includeFundHoldings)group.holdings.push({sourceRow:r.sourceRow,account:r.account,name:r.name,securityCode:r.securityCode,market:r.market,valueCents,...(includeFundUnits&&r.quantity>0?{units:r.quantity}:{})});
        grouped.set(category,group);
      }
      if(!Number.isSafeInteger(totalCents))fail();
      const groups=[...grouped.values()].sort((a,b)=>b.valueCents-a.valueCents||a.name.localeCompare(b.name));
      for(const g of groups)if(g.holdings)g.holdings.sort((a,b)=>b.valueCents-a.valueCents||a.account.localeCompare(b.account)||a.sourceRow-b.sourceRow);
      return {name,totalCents,groups};
    });
  }
  function assetAllocation(positions,cash){
    const labels=['PE/VC','对冲基金','常青基金','股票市场','现金类','主题投资'],targets=[0,15,35,40,8,2];
    const categories=new Map([['VC/PE',0],['对冲基金',1],['常青基金',2],['美国底仓',3],['美国科技',3],['非美发达',3],['新兴市场',3],['防御资产',4],['Cash Accounts',4],['主题投资',5]]);
    const groups=labels.map((name,i)=>({name,valueCents:0,targetPct:targets[i],accounts:new Map()}));
    // Use each direct classification row exactly once. Exposure, leverage and
    // reference targets never change actual assets or the account denominator.
    for(const r of positions.concat(cash)){
      const i=categories.get(r.sharesightCategory);if(i===undefined)fail();
      const g=groups[i],value=cents(r.valueUSD);g.valueCents+=value;
      // cash-borrowed:v1 (owner request 2026-11-28). Only a cash account may be below zero; their sum is kept so the page can show the class before borrowing.
      if(value<0)g.borrowedCents=(g.borrowedCents||0)+value;
      // leverage-exposure:v1 — what the leveraged products add beyond their own value, for the two classes that hold stocks. Assets and the denominator are untouched.
      if((i===3||i===5)&&value>0&&typeof r.securityCode==='string'&&Object.hasOwn(LEVERAGE_MULTIPLE,r.securityCode))g.leveragedExtraCents=(g.leveragedExtraCents||0)+value*(LEVERAGE_MULTIPLE[r.securityCode]-1);
      g.accounts.set(r.account,(g.accounts.get(r.account)||0)+value);
      if(!Number.isSafeInteger(g.valueCents))fail();
    }
    const totalCents=groups.reduce((n,g)=>n+g.valueCents,0);if(!Number.isSafeInteger(totalCents))fail();
    return {totalCents,groups:groups.map(g=>({...g,accounts:[...g.accounts].map(([name,valueCents])=>({name,valueCents})).sort((a,b)=>b.valueCents-a.valueCents||a.name.localeCompare(b.name))}))};
  }
  const sourceId=s=>{if(!exact(s,['file','sha256','libraryFileId','libraryVersion'])||!text(s.file)||!hex(s.sha256)||!/^libfile_[a-f0-9]{32}$/.test(s.libraryFileId)||!Number.isSafeInteger(s.libraryVersion)||s.libraryVersion<0)fail();};
  function capture(s){
    if(!date(s.asOf)||!instant(s.capturedAt)||s.captureTimeBasis!=='original-download-file-mtime'
      ||!(s.downloadCompletedAt===null||instant(s.downloadCompletedAt))||!(s.serverSuggestedOriginalFilename===null||text(s.serverSuggestedOriginalFilename))
      ||!text(s.dateEvidence)||!Number.isSafeInteger(s.canonicalDataRows)||s.canonicalDataRows<1||!Number.isSafeInteger(s.allWorksheetXmlRows)||s.allWorksheetXmlRows<s.canonicalDataRows)fail();
    const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const observed=[...s.dateEvidence.matchAll(/\b(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4})\b/g)].map(m=>m[3]+'-'+String(months.indexOf(m[2])+1).padStart(2,'0')+'-'+m[1].padStart(2,'0'));
    if(!observed.length||observed.some(d=>d!==s.asOf)||s.asOf>new Date(Date.parse(s.capturedAt)+8*3600000).toISOString().slice(0,10))fail();
  }
  function overview(positions,cash,asOf,includeFundDistributions,includeAssetAllocation,excludeBenchmarkOnly,includeFundHoldings,includeFundUnits){
    const all=positions.concat(cash),classes=names.map(name=>({name,totalValueUSD:sum(all.filter(r=>r.fourClass===name))}));
    // Venue-scoped GLD is the previously confirmed physical-gold ETF. Mining
    // companies and unrelated ETF names are not inferred to be gold.
    const goldRows=positions.filter(r=>r.securityCode==='GLD'&&r.market==='NYSE');
    const gold={rule:'physical-gold-etf.GLD.NYSE.v1',valueUSD:sum(goldRows),secondaryIncluded:goldRows.every(r=>r.fourClass==='二级市场')};
    return {schema:'fee-console.classification-overview.v1',asOf,currency:'USD',basis:excludeBenchmarkOnly?BENCHMARK_EXCLUDED_BASIS:'complete-official-classification-row-sum',totalValueUSD:sum(all),classes,gold,...(includeFundDistributions?{fundDistributions:fundDistributions(positions,includeFundHoldings,includeFundUnits)}:{}),...(includeAssetAllocation?{assetAllocation:assetAllocation(positions,cash)}:{})};
  }
  function build(raw,{sourceSha256,sourceBytes,includeFundDistributions=true,includeAssetAllocation=true,excludeBenchmarkOnly=true,includeFundHoldings=true,includeFundUnits=true,directSecondary=true}={}){
    if(typeof includeFundDistributions!=='boolean'||typeof includeAssetAllocation!=='boolean'||typeof excludeBenchmarkOnly!=='boolean'||typeof includeFundHoldings!=='boolean'||typeof includeFundUnits!=='boolean'||typeof directSecondary!=='boolean')fail();
    // The same projection serves two honestly distinct sources. An API source
    // is one consolidated classification report: it has no Exposure export, so
    // its direct and cash rows are the report's own rows at the same date, and
    // it can only ever produce the direct secondary ranking.
    const api=raw?.schemaVersion===RAW_API;let c,e,sources;
    if(api){
      if(!exact(raw,['schemaVersion','source','accounts','sources','classification','coverage','limitations',...(Object.hasOwn(raw||{},'monthEnd')?['monthEnd']:[]),...(Object.hasOwn(raw||{},'shadow')?['shadow']:[]),...(Object.hasOwn(raw||{},'planTrack')?['planTrack']:[]),...(Object.hasOwn(raw||{},'accountShadow')?['accountShadow']:[]),...(Object.hasOwn(raw||{},'accountShadows')?['accountShadows']:[]),...(Object.hasOwn(raw||{},'planAnchors')?['planAnchors']:[]),...(Object.hasOwn(raw||{},'riskMonthly')?['riskMonthly']:[]),...(Object.hasOwn(raw||{},'accountShadowsApart')?['accountShadowsApart']:[]),...(Object.hasOwn(raw||{},'attribution')?['attribution']:[]),...(Object.hasOwn(raw||{},'accountPayouts')?['accountPayouts']:[]),...(Object.hasOwn(raw||{},'fundCompare')?['fundCompare']:[]),...(Object.hasOwn(raw||{},'redeemPaid')?['redeemPaid']:[])])
        ||!exact(raw.source,['provider','view','transport'])||raw.source.provider!=='Sharesight'||raw.source.view!=='All Together'||raw.source.transport!=='official-api'
        ||!hex(sourceSha256)||!Number.isSafeInteger(sourceBytes)||sourceBytes<1||sourceBytes>5*1024*1024||directSecondary!==true
        ||!Array.isArray(raw.accounts)||raw.accounts.length!==10||!raw.accounts.every(text)||new Set(raw.accounts).size!==10
        ||!Array.isArray(raw.sources)||raw.sources.length!==1||!exact(raw.sources[0],['report','route','sha256'])||raw.sources[0].report!=='classification'||raw.sources[0].route!=='api-v3-performance-custom-group'||!hex(raw.sources[0].sha256)
        ||!Array.isArray(raw.limitations)||!raw.limitations.every(text))fail();
      const cov=raw.coverage;if(!exact(cov,['classificationComplete','limitedHoldingsIncluded','closedPositionsIncluded','transactionHistoryIncluded','etfLookThroughIncluded'])||cov.classificationComplete!==true||cov.limitedHoldingsIncluded!==false||cov.closedPositionsIncluded!==false||cov.transactionHistoryIncluded!==false||cov.etfLookThroughIncluded!==false)fail();
      c=raw.classification;
      // The report's own total may differ from the sum of its rows by rounding
      // only; the difference is carried and disclosed, never absorbed.
      if(!exact(c,['asOf','capturedAt','captureTimeBasis','reportTotalDeltaCents','positions','cashAccounts'])||!date(c.asOf)||!instant(c.capturedAt)||c.captureTimeBasis!=='api-response-received'
        ||c.asOf>new Date(Date.parse(c.capturedAt)+8*3600000).toISOString().slice(0,10)||!Number.isSafeInteger(c.reportTotalDeltaCents)||Math.abs(c.reportTotalDeltaCents)>100
        ||!Array.isArray(c.positions)||!Array.isArray(c.cashAccounts)||c.positions.length<1||c.positions.length+c.cashAccounts.length>100000)fail();
      const row=(r,ownership)=>({sourceRow:r?.sourceRow,account:r?.account,securityCode:ownership==='Cash'?null:r?.securityCode,market:ownership==='Cash'?null:r?.market,name:r?.name,withinETF:null,ownership,valueUSD:r?.valueUSD,sourcePercentage:null});
      e={asOf:c.asOf,capturedAt:c.capturedAt,rows:[...c.positions.map(r=>row(r,'Direct')),...c.cashAccounts.map(r=>row(r,'Cash'))]};
    }else{
    if(!exact(raw,['schemaVersion','source','accounts','sources','classification','exposure','coverage','limitations'])||raw.schemaVersion!==RAW
      ||!exact(raw.source,['provider','view','transport'])||raw.source.provider!=='Sharesight'||raw.source.view!=='All Together'||raw.source.transport!=='official-workbook-exports'
      ||!hex(sourceSha256)||!Number.isSafeInteger(sourceBytes)||sourceBytes<1||sourceBytes>5*1024*1024
      ||!Array.isArray(raw.accounts)||raw.accounts.length!==10||!raw.accounts.every(text)||new Set(raw.accounts).size!==10
      ||!Array.isArray(raw.sources)||raw.sources.length!==3||!Array.isArray(raw.limitations)||!raw.limitations.every(text))fail();
    raw.sources.forEach(sourceId);if(new Set(raw.sources.map(s=>s.file)).size!==3||new Set(raw.sources.map(s=>s.libraryFileId)).size!==3)fail();
    sources=new Map(raw.sources.map(s=>[s.file,s]));if(!['classification.xlsx','exposure.xlsx','capture-metadata.json'].every(s=>sources.has(s)))fail();
    const cov=raw.coverage;if(!exact(cov,['classificationCombinedComplete','exposureCombinedComplete','groupingSheetsAreDuplicates','closedPositionsIncluded','transactionHistoryIncluded','completeETFUniverseClaimed'])||cov.classificationCombinedComplete!==true||cov.exposureCombinedComplete!==true||cov.groupingSheetsAreDuplicates!==true||cov.closedPositionsIncluded!==false||cov.transactionHistoryIncluded!==false||cov.completeETFUniverseClaimed!==false)fail();
    c=raw.classification;e=raw.exposure;const metadata=['asOf','capturedAt','captureTimeBasis','downloadCompletedAt','serverSuggestedOriginalFilename','dateEvidence','canonicalDataRows','allWorksheetXmlRows'];
    if(!exact(c,[...metadata,'positions','cashAccounts'])||!exact(e,[...metadata,'rows']))fail();
    capture(c);capture(e);if(c.asOf>e.asOf)fail();
    if(!Array.isArray(c.positions)||!Array.isArray(c.cashAccounts)||c.positions.length+c.cashAccounts.length!==c.canonicalDataRows||!Array.isArray(e.rows)||e.rows.length!==e.canonicalDataRows||e.rows.length>100000)fail();
    }
    const accounts=new Set(raw.accounts),positions=[],cash=[],byKey=new Map(),cashByKey=new Map(),sourceRows=new Set();
    const common=r=>{if(!accounts.has(r.account)||!text(r.name)||!Number.isSafeInteger(r.sourceRow)||r.sourceRow<1||sourceRows.has(r.sourceRow)||!text(r.sharesightCategory)||cents(r.valueUSD)<0&&r.sharesightCategory!=='Cash Accounts')fail();sourceRows.add(r.sourceRow);};
    // An API original carries the provider's own asset type per position.
    // Either every position declares it or none does (an earlier original).
    const typed=api&&c.positions.length>0&&c.positions.some(r=>Object.hasOwn(r||{},'assetType'));
    for(const r of c.positions){
      if(!exact(r,['sourceRow','account','name','valueUSD','sharesightCategory','securityCode','market','quantity',...(typed?['assetType']:[])]))fail();common(r);
      if(typed&&!(r.assetType===null||text(r.assetType)&&r.assetType.length<=128))fail();
      if(!text(r.securityCode)||!text(r.market)||!(r.quantity===null||typeof r.quantity==='number'&&Number.isFinite(r.quantity)&&r.quantity>=0))fail();
      const k=key(r.account,r.securityCode,r.market);if(byKey.has(k))fail();const p={...r,fourClass:four(r.sharesightCategory)};byKey.set(k,p);positions.push(p);
    }
    for(const r of c.cashAccounts){
      if(!exact(r,['sourceRow','account','name','valueUSD','sharesightCategory']))fail();common(r);if(r.sharesightCategory!=='Cash Accounts')fail();
      const k=key(r.account,r.name,'cash');if(cashByKey.has(k))fail();const p={...r,fourClass:'二级市场'};cashByKey.set(k,p);cash.push(p);
    }
    const sourceDates={classification:c.asOf,exposure:e.asOf},assetPositions=excludeBenchmarkOnly?positions.filter(r=>!benchmarkOnly(r)):positions,classification=overview(assetPositions,cash,c.asOf,includeFundDistributions,includeAssetAllocation,excludeBenchmarkOnly,includeFundHoldings,includeFundUnits),allRows=[],cash30=[],direct30=new Map(),parents=new Map(),ids=new Set(),benchmarkRows=new Set();
    // plan-rebalance:v1 (owner request 2026-11-30) — the planned mix is put back to its fixed parts at the start of each
    // year. Besides each flow's own growth that takes each part's growth from every 1 January to the report date; growth
    // between two days is the quotient of two such figures. Without them the mix is bought and held, as before.
    const MIX=[5720,780,0,2300,1200],anchors=api&&Object.hasOwn(raw,'planAnchors')?(()=>{
      const p=raw.planAnchors,CODES=['MXUS.LSE','USSC.LSE','QQQ.NASDAQ','EFA.NYSE','EIMI.LSE'],ok=n=>Number.isSafeInteger(n)&&n>=1&&n<=1000000000;
      if(!includeAssetAllocation||!exact(p,['through','dates','parts'])||p.through!==c.asOf||!Array.isArray(p.dates)||p.dates.length<1||p.dates.length>40||!Array.isArray(p.parts)||p.parts.length!==CODES.length)fail();
      if(!Object.hasOwn(raw,'accountShadow')&&!Object.hasOwn(raw.shadow||{},'plan'))fail();
      for(const [i,x]of p.dates.entries())if(!date(x)||!x.endsWith('-01-01')||x>c.asOf||i>0&&Number(x.slice(0,4))!==Number(p.dates[i-1].slice(0,4))+1)fail();
      if(p.dates.at(-1).slice(0,4)!==c.asOf.slice(0,4))fail();
      for(const [k,part]of p.parts.entries())if(!exact(part,['code','ppm'])||part.code!==CODES[k]||!Array.isArray(part.ppm)||part.ppm.length!==p.dates.length||!part.ppm.every(ok))fail();
      return {dates:p.dates,ppm:p.parts.map(x=>x.ppm)};
    })():null;
    // What one unit put into the mix on a day has grown to: g is each part's own growth from that day, in millionths.
    const mixGrowth=(from,g)=>{
      const held=MIX.reduce((n,bp,i)=>n+bp*g[i],0)/10000000000;
      if(!anchors)return held;
      const at=anchors.dates.findIndex(x=>x>from);
      if(at<0)return held;
      // The first new year after the flow must be among the anchors, or a year would pass without its rebalancing.
      if(at===0&&Number(anchors.dates[0].slice(0,4))!==Number(from.slice(0,4))+1)fail();
      let grown=MIX.reduce((n,bp,i)=>n+bp*g[i]/anchors.ppm[i][at],0)/10000;
      for(let j=at+1;j<anchors.dates.length;j++)grown*=MIX.reduce((n,bp,i)=>n+bp*anchors.ppm[i][j-1]/anchors.ppm[i][j],0)/10000;
      return grown*MIX.reduce((n,bp,i)=>n+bp*anchors.ppm[i].at(-1),0)/10000000000;
    };
    // between-days:v1 (owner request 2026-12-31) — what an amount put into a benchmark on one day had become by a later one.
    // A figure runs to the report date: its price part, and the dividends paid since that day, kept as cash. The second
    // number of each pair is that dividend part. With it prices are set against prices and only the dividends paid between
    // the two days are added, as the provider's own line over those days has it; the plain quotient carried dividends long
    // paid out along with every later move, so past months changed a little each day. Where the part is not known (an
    // earlier snapshot, a benchmark that pays none) the quotient stands, to the last digit.
    const between=(amount,[a,p],[b,q])=>{if(p===null||q===null||!p&&!q)return amount*a/b;const x=(a-p)/(b-q);return amount*(x+(p-q*x)/1000000);};
    const dividendPart=(list,ppm)=>Array.isArray(list)&&list.length===ppm.length&&list.every((v,i)=>Number.isSafeInteger(v)&&v>=0&&v<ppm[i]);
    // shadow:v1 (owner request 2026-11-29) — a simulation, not a provider figure: each held hedge or evergreen fund's own buys
    // and sells, moved day for day and amount for amount into the fixed benchmark and carried to the report date by the
    // provider's benchmark line. Only the resulting amount is kept, on the fund's own row; a fund without flows has none.
    if(api&&Object.hasOwn(raw,'shadow')){
      const s=raw.shadow,growth=new Map(),held=new Map(),sums=new Map();
      if(!includeFundDistributions||!includeFundHoldings||!exact(s,['benchmark','through','flows','growth',...(Object.hasOwn(s||{},'plan')?['plan']:[]),...(Object.hasOwn(s||{},'prices')?['prices']:[])])||s.benchmark!=='SPY.NYSE'||s.through!==c.asOf||!Array.isArray(s.flows)||!Array.isArray(s.growth)||s.flows.length<1||s.flows.length>5000||s.growth.length>200)fail();
      const line=(list,into)=>{if(!Array.isArray(list)||list.length>200)fail();for(const g of list){if(!exact(g,['from','ppm'])||!date(g.from)||g.from>c.asOf||into.has(g.from)||!Number.isSafeInteger(g.ppm)||g.ppm<1||g.ppm>1000000000)fail();into.set(g.from,g.ppm);}return into;};
      line(s.growth,growth);
      // shadow-plan:v1 — the owner's planned stock mix as a second yardstick: fixed parts in basis points, each with its own
      // line, bought on the flow's day and held. QQQ stands in for EQAC and EFA for EXUS, whose own lines the provider lacks.
      const PLAN=[['MXUS.LSE',5720],['USSC.LSE',780],['QQQ.NASDAQ',0],['EFA.NYSE',2300],['EIMI.LSE',1200]],plan=Object.hasOwn(s,'plan')?[]:null,planSums=new Map();
      if(plan){
        if(!exact(s.plan,['parts'])||!Array.isArray(s.plan.parts)||s.plan.parts.length!==PLAN.length)fail();
        for(const [i,p]of s.plan.parts.entries()){if(!exact(p,['code','bp','growth'])||p.code!==PLAN[i][0]||p.bp!==PLAN[i][1])fail();plan.push(line(p.growth,new Map()));}
      }
      for(const f of classification.fundDistributions)for(const g of f.groups)for(const h of g.holdings)held.set(h.sourceRow,h);
      for(const f of s.flows){if(!exact(f,['sourceRow','date','cents'])||!held.has(f.sourceRow)||!growth.has(f.date)||!Number.isSafeInteger(f.cents)||f.cents===0||Math.abs(f.cents)>1e14||plan&&plan.some(m=>!m.has(f.date)))fail();sums.set(f.sourceRow,(sums.get(f.sourceRow)||0)+f.cents*growth.get(f.date)/1000000);
        if(plan)planSums.set(f.sourceRow,(planSums.get(f.sourceRow)||0)+f.cents*mixGrowth(f.date,plan.map(m=>m.get(f.date))));}
      // shadow-scope:v1 (after an independent recheck, 2026-11-29) — what is not a comparison is left out, and what is compared
      // says how old its own figure is. A holding named as a prepayment is money waiting to be invested, and a fund not
      // priced since its first purchase has nothing yet to set beside a benchmark; neither carries a simulated amount.
      const priced=new Map(),first=new Map();
      if(Object.hasOwn(s,'prices')){
        if(!Array.isArray(s.prices)||s.prices.length<1||s.prices.length>5000)fail();
        for(const p of s.prices){if(!exact(p,['sourceRow','on'])||!held.has(p.sourceRow)||priced.has(p.sourceRow)||!date(p.on)||p.on>c.asOf)fail();priced.set(p.sourceRow,p.on);}
      }
      for(const f of s.flows)if(!first.has(f.sourceRow)||f.date<first.get(f.sourceRow))first.set(f.sourceRow,f.date);
      const compared=row=>!held.get(row).name.includes('预付款')&&!(priced.has(row)&&priced.get(row)<=first.get(row));
      for(const [row,value]of sums){if(!compared(row))continue;const n=Math.round(value);if(!Number.isSafeInteger(n)||Math.abs(n)>1e14)fail();held.get(row).shadowCents=n;if(priced.has(row))held.get(row).pricedOn=priced.get(row);}
      for(const [row,value]of planSums){if(!compared(row))continue;const n=Math.round(value);if(!Number.isSafeInteger(n)||Math.abs(n)>1e14)fail();held.get(row).planCents=n;}
    }
    // account-shadow:v1 (owner request 2026-11-29) — a simulation, like the fund one, for one whole account: its net trade
    // flow of each day carried to the report date by the benchmark's line and by each part of the planned mix. What is kept
    // is four amounts: what the account's holdings are worth, the net money put into them, and that money's two shadows.
    if(api&&Object.hasOwn(raw,'accountShadow')){
      const PARTS=[['MXUS.LSE',5720],['USSC.LSE',780],['QQQ.NASDAQ',0],['EFA.NYSE',2300],['EIMI.LSE',1200]],ppm=n=>Number.isSafeInteger(n)&&n>=1&&n<=1000000000;
      // rate:v1 (owner question 2026-11-30) — the yearly rate at which an account's flows would have grown to a given
      // amount: what a sum is worth says little without how long the money was there. Days are compounded one by one with
      // multiplications only, so every engine arrives at the same figure, and the daily rate is found by halving.
      const power=(q,n)=>{let r=1,b=q;for(let k=n;k>0;k=Math.floor(k/2)){if(k%2)r*=b;b*=b;}return r;};
      const daysTo=x=>Math.round((Date.parse(c.asOf+'T00:00:00Z')-Date.parse(x+'T00:00:00Z'))/86400000);
      const rateOf=(flows,amount)=>{
        if(!(amount>0))return null;
        const over=q=>flows.reduce((n,x)=>n+x.cents*power(q,daysTo(x.date)),0)-amount;
        let lo=0.99,hi=1.01;if(!(over(lo)<0)||!(over(hi)>0))return null;
        for(let i=0;i<80;i++){const mid=(lo+hi)/2;if(over(mid)>0)hi=mid;else lo=mid;}
        const bp=Math.round((power((lo+hi)/2,365)-1)*10000);return Number.isSafeInteger(bp)&&Math.abs(bp)<=1000000?bp:null;
      };
      // account-payouts:v1 — what each account received in payouts so far, counted on its side as the benchmark's dividends are
      // on the benchmark's. Present for every account read or for none.
      const paid=Object.hasOwn(raw,'accountPayouts')?new Map():null,seen=[];
      if(paid){
        if(!Array.isArray(raw.accountPayouts)||raw.accountPayouts.length<1||raw.accountPayouts.length>8)fail();
        for(const p of raw.accountPayouts){if(!exact(p,['account','cents'])||!text(p.account)||paid.has(p.account)||!Number.isSafeInteger(p.cents)||Math.abs(p.cents)>1e14)fail();paid.set(p.account,p.cents);}
      }
      const rated=(item,flows)=>{const r=[item.valueCents+(item.payoutCents||0),item.shadowCents,item.planCents].map(v=>rateOf(flows,v));return r.every(x=>x!==null)?{...item,rateBp:r}:item;};
      const flowsOf=new Map();
      const carried=(a,names)=>{
      if(!includeAssetAllocation||!exact(a,['account','through','flows','lines'])||!names.includes(a.account)||!raw.accounts.includes(a.account)||a.through!==c.asOf||!Array.isArray(a.flows)||a.flows.length<1||a.flows.length>1500
        ||!Array.isArray(a.lines)||a.lines.length!==PARTS.length+1)fail();
      for(const [i,f]of a.flows.entries())if(!exact(f,['date','cents'])||!date(f.date)||f.date>c.asOf||i>0&&f.date<=a.flows[i-1].date||!Number.isSafeInteger(f.cents)||f.cents===0||Math.abs(f.cents)>1e14)fail();
      for(const [k,l]of a.lines.entries()){
        if(!exact(l,['code','growth'])||l.code!==(k?PARTS[k-1][0]:'SPY.NYSE')||!Array.isArray(l.growth)||l.growth.length!==a.flows.length)fail();
        for(const [i,g]of l.growth.entries())if(!exact(g,['from','ppm'])||g.from!==a.flows[i].date||!ppm(g.ppm)||g.from===c.asOf&&g.ppm!==1000000)fail();
      }
      let net=0,shadow=0,plan=0,value=0;
      for(const [i,f]of a.flows.entries()){net+=f.cents;shadow+=f.cents*a.lines[0].growth[i].ppm/1000000;plan+=f.cents*mixGrowth(f.date,PARTS.map((p,k)=>a.lines[k+1].growth[i].ppm));}
      for(const r of positions)if(r.account===a.account)value+=cents(r.valueUSD);
      const whole=n=>{const v=Math.round(n);if(!Number.isSafeInteger(v)||Math.abs(v)>1e14)fail();return v;};
      flowsOf.set(a.account,a.flows);seen.push(a.account);if(paid&&!paid.has(a.account))fail();
      return rated({account:a.account,valueCents:whole(value),netCents:whole(net),shadowCents:whole(shadow),planCents:whole(plan),...(paid?{payoutCents:paid.get(a.account)}:{})},a.flows);
      };
      classification.assetAllocation.accountShadow=carried(raw.accountShadow,['IB-HK']);
      // account-shadow-more:v1 (owner request 2026-11-30) — further accounts read the same way, in a fixed order.
      if(Object.hasOwn(raw,'accountShadows')){
        const MORE=['ANTARCTICA','UBS'],list=raw.accountShadows;
        if(!Array.isArray(list)||list.length<1||list.length>MORE.length)fail();
        const kept=list.map(a=>carried(a,MORE));
        if(kept.some((k,i)=>i>0&&MORE.indexOf(k.account)<=MORE.indexOf(kept[i-1].account)))fail();
        classification.assetAllocation.accountShadows=kept;
        // The accounts together: the four amounts added, and the rates of all their flows taken as one account's.
        const all=[classification.assetAllocation.accountShadow,...kept],sum={};
        for(const k of ['valueCents','netCents','shadowCents','planCents',...(paid?['payoutCents']:[])])sum[k]=all.reduce((n,x)=>n+x[k],0);
        classification.assetAllocation.accountShadowSum=rated(sum,all.flatMap(x=>flowsOf.get(x.account)));
      }
      // account-shadow-apart:v1 (owner request 2026-11-30) — accounts set beside the others but not among them.
      if(Object.hasOwn(raw,'accountShadowsApart')){
        const APART=['NOAH-HK','NOAH-US'],list=raw.accountShadowsApart;
        if(!Array.isArray(list)||list.length<1||list.length>APART.length)fail();
        const kept=list.map(a=>carried(a,APART));
        if(kept.some((k,i)=>i>0&&APART.indexOf(k.account)<=APART.indexOf(kept[i-1].account)))fail();
        classification.assetAllocation.accountShadowsApart=kept;
      }
      if(paid&&(paid.size!==seen.length||seen.some(name=>!paid.has(name))))fail();
    }else if(Object.hasOwn(raw||{},'accountShadows')||Object.hasOwn(raw||{},'accountShadowsApart')||Object.hasOwn(raw||{},'accountPayouts'))fail();
    // gap-attribution:v1 (owner question 2026-11-30) — the first account's flows once more, per group of the owner's own
    // classification, each carried into the benchmark. The groups' flows must add up to the account's own day by day,
    // and their amounts to the account's, so the breakdown is the same reading cut another way and nothing besides.
    if(api&&Object.hasOwn(raw,'attribution')){
      const T=raw.attribution,A=raw.accountShadow,ok=n=>Number.isSafeInteger(n)&&n>=1&&n<=1000000000;
      if(!includeAssetAllocation||!A||!exact(T,['account','through','dates','ppm','groups',...(Object.hasOwn(T||{},'payouts')?['payouts']:[]),...(Object.hasOwn(T||{},'holdings')?['holdings']:[])])||T.account!==A.account||T.through!==c.asOf||!Array.isArray(T.dates)||T.dates.length<1||T.dates.length>1500||!Array.isArray(T.ppm)||T.ppm.length!==T.dates.length
        ||!Array.isArray(T.groups)||T.groups.length<1||T.groups.length>40)fail();
      const own=new Map(A.flows.map((f,i)=>[f.date,[f.cents,A.lines[0].growth[i].ppm]]));
      for(const [i,x]of T.dates.entries())if(!date(x)||x>c.asOf||i>0&&x<=T.dates[i-1]||!ok(T.ppm[i])||x===c.asOf&&T.ppm[i]!==1000000||own.has(x)&&own.get(x)[1]!==T.ppm[i])fail();
      for(const [i,g]of T.groups.entries())if(!exact(g,['name','cents'])||!text(g.name)||g.name.length>80||i>0&&g.name<=T.groups[i-1].name||!Array.isArray(g.cents)||g.cents.length!==T.dates.length||g.cents.some(v=>!Number.isSafeInteger(v)||Math.abs(v)>1e14)||!g.cents.some(Boolean))fail();
      for(const [i,x]of T.dates.entries())if(T.groups.reduce((n,g)=>n+g.cents[i],0)!==(own.has(x)?own.get(x)[0]:0))fail();
      if(A.flows.some(f=>!T.dates.includes(f.date)))fail();
      const value=new Map();for(const r of positions)if(r.account===A.account)value.set(r.sharesightCategory,(value.get(r.sharesightCategory)||0)+cents(r.valueUSD));
      const flows=new Map(T.groups.map(g=>[g.name,g])),kept=classification.assetAllocation.accountShadow,paidBy=Object.hasOwn(T,'payouts')?new Map():null;
      // group-payouts:v1 (owner request 2026-12-05) — the account's payouts once more, per group of the holding that paid
      // them, so the breakdown's gaps add up to the account's own. Optional: a reading without it stays as it was.
      if(paidBy){
        if(!Number.isSafeInteger(kept.payoutCents)||!Array.isArray(T.payouts)||T.payouts.length<1||T.payouts.length>40)fail();
        for(const [i,p]of T.payouts.entries()){if(!exact(p,['name','cents'])||!text(p.name)||p.name.length>80||i>0&&p.name<=T.payouts[i-1].name||!Number.isSafeInteger(p.cents)||p.cents===0||Math.abs(p.cents)>1e14)fail();paidBy.set(p.name,p.cents);}
        if([...paidBy.values()].reduce((n,v)=>n+v,0)!==kept.payoutCents)fail();
      }
      const names=[...new Set([...flows.keys(),...value.keys(),...(paidBy?paidBy.keys():[])])].sort();
      const groups=names.map(name=>{const g=flows.get(name),net=g?g.cents.reduce((n,v)=>n+v,0):0,shadow=g?Math.round(g.cents.reduce((n,v,i)=>n+v*T.ppm[i]/1000000,0)):0;return {name,valueCents:Math.round(value.get(name)||0),netCents:net,shadowCents:shadow,...(paidBy?{payoutCents:paidBy.get(name)||0}:{})};});
      if(groups.some(g=>!Number.isSafeInteger(g.valueCents)||!Number.isSafeInteger(g.shadowCents)||Math.abs(g.shadowCents)>1e14)||groups.reduce((n,g)=>n+g.valueCents,0)!==kept.valueCents||groups.reduce((n,g)=>n+g.netCents,0)!==kept.netCents
        ||Math.abs(groups.reduce((n,g)=>n+g.shadowCents,0)-kept.shadowCents)>groups.length+1)fail();
      // gap-holdings:v1 (owner request 2026-12-06) — each group once more, per holding. The holdings' flows must add up to
      // their group's day by day, their payouts to the group's, and their values come from the same positions the
      // group's value does, so a group opened is that group and nothing besides. Optional: without it nothing changes.
      if(Object.hasOwn(T,'holdings')){
        const H=T.holdings,SEP="\n",order=(a,b)=>a.group<b.group||a.group===b.group&&a.code<b.code;
        if(!Array.isArray(H)||H.length<1||H.length>400)fail();
        for(const [i,h]of H.entries())if(!exact(h,['group','code','cents',...(paidBy?['payout']:[])])||!text(h.group)||h.group.length>80||!text(h.code)||h.code.length>40||h.code.includes(SEP)||i>0&&!order(H[i-1],h)||!Array.isArray(h.cents)||h.cents.length!==T.dates.length||h.cents.some(v=>!Number.isSafeInteger(v)||Math.abs(v)>1e14)
          ||paidBy&&(!Number.isSafeInteger(h.payout)||Math.abs(h.payout)>1e14)||!h.cents.some(Boolean)&&!(paidBy&&h.payout))fail();
        const inGroup=new Map();for(const h of H){if(!names.includes(h.group))fail();const list=inGroup.get(h.group)||[];list.push(h);inGroup.set(h.group,list);}
        const worth=new Map();for(const r of positions)if(r.account===A.account){const key=r.sharesightCategory+SEP+(text(r.securityCode)?r.securityCode:r.name);worth.set(key,(worth.get(key)||0)+cents(r.valueUSD));}
        for(const g of groups){
          const list=inGroup.get(g.name)||[],f=flows.get(g.name);
          for(const i of T.dates.keys())if(list.reduce((n,h)=>n+h.cents[i],0)!==(f?f.cents[i]:0))fail();
          if(paidBy&&list.reduce((n,h)=>n+h.payout,0)!==g.payoutCents)fail();
          const rows=new Map(list.map(h=>[h.code,{name:h.code,valueCents:0,netCents:h.cents.reduce((n,v)=>n+v,0),shadowCents:Math.round(h.cents.reduce((n,v,i)=>n+v*T.ppm[i]/1000000,0)),...(paidBy?{payoutCents:h.payout}:{})}]));
          for(const [key,v]of worth){const [group,code]=key.split(SEP);if(group!==g.name)continue;const row=rows.get(code)||{name:code,valueCents:0,netCents:0,shadowCents:0,...(paidBy?{payoutCents:0}:{})};row.valueCents+=Math.round(v);rows.set(code,row);}
          const out=[...rows.values()].sort((a,b)=>a.name<b.name?-1:1);
          if(!out.length||out.length>200||out.some(x=>![x.valueCents,x.netCents,x.shadowCents].every(Number.isSafeInteger)||Math.abs(x.shadowCents)>1e14)||out.reduce((n,x)=>n+x.valueCents,0)!==g.valueCents||out.reduce((n,x)=>n+x.netCents,0)!==g.netCents
            ||Math.abs(out.reduce((n,x)=>n+x.shadowCents,0)-g.shadowCents)>out.length+1)fail();
          g.holdings=out;
        }
      }
      classification.assetAllocation.accountShadow={...kept,groups};
    }
    if(anchors)classification.assetAllocation.planRebalance='yearly';
    // plan-mix:2026-12 — which mix the planned amounts were worked out with, so the page describes the mix that was used
    // and not the one its own code happens to know. A snapshot without the mark was worked out with the mix before it.
    if(includeAssetAllocation&&api&&(Object.hasOwn(raw,'accountShadow')||Object.hasOwn(raw.shadow||{},'plan')))classification.assetAllocation.planMix='2026-12';
    // risk-monthly:v1 (owner request 2026-11-30) — monthly returns of each tracked account and of the same money in the
    // benchmark and in the planned mix, and four measures drawn from each: yearly volatility, the Sharpe figure over a
    // fixed 4% a year, the deepest fall from a month-end high, and the worst month. A month's return is what the month
    // added beyond the money put in, over the opening amount plus that money weighted by the days it was there.
    if(api&&Object.hasOwn(raw,'riskMonthly')){
      const R=raw.riskMonthly,CODES=['SPY.NYSE','MXUS.LSE','USSC.LSE','QQQ.NASDAQ','EFA.NYSE','EIMI.LSE'],ok=n=>Number.isSafeInteger(n)&&n>=1&&n<=1000000000;
      const tracked=[raw.accountShadow,...(raw.accountShadows||[])],next=x=>new Date(Date.parse(x+'T00:00:00Z')+86400000).toISOString().slice(0,10);
      if(!includeAssetAllocation||!Object.hasOwn(raw,'accountShadow')||!exact(R,['through','months','accounts','growth',...(Object.hasOwn(R||{},'cash')?['cash']:[])])||R.through!==c.asOf||!Array.isArray(R.months)||R.months.length<13||R.months.length>240
        ||!Array.isArray(R.accounts)||R.accounts.length!==tracked.length||!Array.isArray(R.growth)||R.growth.length!==CODES.length)fail();
      const n=R.months.length,first=tracked.map(a=>a.flows[0].date).sort()[0];
      for(const [k,x]of R.months.entries())if(!date(x)||x>=c.asOf||next(x).slice(8)!=='01'||k>0&&next(R.months[k-1]).slice(0,7)!==x.slice(0,7))fail();
      if(R.months[0].slice(0,7)!==first.slice(0,7))fail();
      for(const [i,a]of R.accounts.entries())if(!exact(a,['account','cents'])||a.account!==tracked[i].account||!Array.isArray(a.cents)||a.cents.length!==n||a.cents.some(v=>!Number.isSafeInteger(v)||Math.abs(v)>1e14))fail();
      for(const [k,g]of R.growth.entries())if(!exact(g,['code','ppm'])||g.code!==CODES[k]||!Array.isArray(g.ppm)||g.ppm.length!==n||!g.ppm.every(ok))fail();
      // between-days:v1 — the dividend part of the benchmark's own figures: of each account's days, and of the month ends.
      const kept=Object.hasOwn(R,'cash')?R.cash:null;
      if(Object.hasOwn(R,'cash')&&(!exact(kept,['flows','months'])||!dividendPart(kept.months,R.growth[0].ppm)||!Array.isArray(kept.flows)||kept.flows.length!==tracked.length||!tracked.every((a,i)=>dividendPart(kept.flows[i],a.lines[0].growth.map(g=>g.ppm)))))fail();
      // What one unit put into the mix on a day was worth at month k's end: the same quotients, stopping at that month.
      const mixAt=(from,g,k)=>{
        const to=i=>R.growth[i+1].ppm[k],stops=anchors?anchors.dates.map((x,j)=>j).filter(j=>anchors.dates[j]>from&&anchors.dates[j]<=R.months[k]):[];
        if(!stops.length)return MIX.reduce((sum,bp,i)=>sum+bp*g[i]/to(i),0)/10000;
        let grown=MIX.reduce((sum,bp,i)=>sum+bp*g[i]/anchors.ppm[i][stops[0]],0)/10000;
        for(let j=1;j<stops.length;j++)grown*=MIX.reduce((sum,bp,i)=>sum+bp*anchors.ppm[i][stops[j-1]]/anchors.ppm[i][stops[j]],0)/10000;
        return grown*MIX.reduce((sum,bp,i)=>sum+bp*anchors.ppm[i][stops.at(-1)]/to(i),0)/10000;
      };
      const lines=tracked.map((a,i)=>{
        const actual=R.accounts[i].cents,bench=Array(n).fill(0),plan=Array(n).fill(0);
        for(const [j,f]of a.flows.entries())for(let k=0;k<n;k++)if(f.date<=R.months[k]){bench[k]+=between(f.cents,[a.lines[0].growth[j].ppm,kept?kept.flows[i][j]:0],[R.growth[0].ppm[k],kept?kept.months[k]:0]);plan[k]+=f.cents*mixAt(f.date,MIX.map((_,p)=>a.lines[p+1].growth[j].ppm),k);}
        return {name:a.account,flows:a.flows.filter(f=>f.date<=R.months[n-1]),series:[actual,bench,plan]};
      });
      // risk-quarterly:v1 (owner question 2026-11-30) — two further figures that say whether a calm line is calm or only
      // reported slowly: the Sharpe figure once more over quarters (three months compounded, counted back from the last
      // month, at least eight of them), and how far one month's return follows the month before. Smoothed values show as
      // a clearly positive figure there and as a quarterly Sharpe well below the monthly one.
      const more=(row,r,mean)=>{
        const out={...row},spread=r.reduce((a,b)=>a+(b-mean)**2,0);
        if(spread>0){const auto=Math.round(r.slice(1).reduce((a,b,i)=>a+(b-mean)*(r[i]-mean),0)/spread*100);if(Number.isSafeInteger(auto)&&Math.abs(auto)<=100)out.autoCenti=auto;}
        const q=Math.floor(r.length/3);
        if(q>=8){
          const rq=Array.from({length:q},(_,j)=>{const at=r.length-3*(q-j);return (1+r[at])*(1+r[at+1])*(1+r[at+2])-1;}),mq=rq.reduce((a,b)=>a+b,0)/q,sq=Math.sqrt(rq.reduce((a,b)=>a+(b-mq)**2,0)/(q-1));
          const sharpe=sq>0?Math.round((mq-0.01)/sq*2*100):null;if(Number.isSafeInteger(sharpe)&&Math.abs(sharpe)<=100000)out.quarterSharpeCenti=sharpe;
        }
        // risk-return:v1 (owner request 2026-12-06) — the months' returns compounded and put on a yearly footing: what the
        // Sharpe figure's numerator stands on. Time-weighted, so it is not the money-weighted figure shown above the table.
        {const grown=r.reduce((a,b)=>a*(1+b),1),yearly=grown>0?Math.round((grown**(12/r.length)-1)*10000):null;if(Number.isSafeInteger(yearly)&&Math.abs(yearly)<=1000000)out.returnBp=yearly;}
        return out;
      };
      const measure=(values,flows)=>{
        // A scope is measured from the month of its own first flow: before it there is nothing to measure.
        const r=[],begin=R.months.findIndex(x=>flows.some(f=>f.date<=x));if(begin<0||n-begin<13)return null;
        for(let k=begin;k<n;k++){
          const open=k?values[k-1]:0,from=k?R.months[k-1]:'0000-00-00',days=Number(R.months[k].slice(8));let put=0,weighted=0;
          for(const f of flows)if(f.date>from&&f.date<=R.months[k]){put+=f.cents;weighted+=f.cents*(days-Number(f.date.slice(8))+1)/days;}
          const base=open+weighted;if(!(base>0))return null;
          r.push((values[k]-open-put)/base);
        }
        const mean=r.reduce((a,b)=>a+b,0)/r.length,sd=Math.sqrt(r.reduce((a,b)=>a+(b-mean)**2,0)/(r.length-1));if(!(sd>0))return null;
        let index=1,peak=1,fall=0;for(const x of r){index*=1+x;if(index>peak)peak=index;if(1-index/peak>fall)fall=1-index/peak;}
        const row={volBp:Math.round(sd*Math.sqrt(12)*10000),sharpeCenti:Math.round((mean-0.04/12)/sd*Math.sqrt(12)*100),drawdownBp:Math.round(fall*10000),worstBp:Math.round(Math.min(...r)*10000)};
        return Object.values(row).every(Number.isSafeInteger)&&row.volBp<=1000000&&Math.abs(row.sharpeCenti)<=100000&&row.drawdownBp<=10000&&Math.abs(row.worstBp)<=1000000?{months:r.length,row:more(row,r,mean)}:null;
      };
      if(lines.length>1)lines.push({name:'合计',flows:lines.flatMap(l=>l.flows),series:[0,1,2].map(s=>Array.from({length:n},(_,k)=>lines.reduce((sum,l)=>sum+l.series[s][k],0)))});
      const scopes=[];
      for(const l of lines){const got=l.series.map(v=>measure(v,l.flows));if(got.every(Boolean))scopes.push({name:l.name,months:got[0].months,rows:got.map(g=>g.row)});}
      if(scopes.length)classification.assetAllocation.risk={from:R.months[0],to:R.months[n-1],months:n,riskFreeBp:400,scopes};
    }
    // fund-compare:v1 (owner request 2026-12-01) — each hedge and evergreen fund, sold ones included, beside what its own
    // buys and sells would have earned over the same days: the yearly rate of the fund, of the benchmark and of the planned
    // mix, each up to the day the fund was last priced (or last sold), and how far the fund's monthly values moved with the
    // benchmark's. Sold funds count, because a list of what is still held leaves out what was given up. A simulation.
    if(api&&Object.hasOwn(raw,'fundCompare')){
      const F=raw.fundCompare,CODES=['SPY.NYSE','MXUS.LSE','USSC.LSE','QQQ.NASDAQ','EFA.NYSE','EIMI.LSE'],CLASSES=['对冲基金','常青基金'],ok=n=>Number.isSafeInteger(n)&&n>=1&&n<=1000000000;
      const next=x=>new Date(Date.parse(x+'T00:00:00Z')+86400000).toISOString().slice(0,10),gap=(x,y)=>Math.round((Date.parse(y+'T00:00:00Z')-Date.parse(x+'T00:00:00Z'))/86400000);
      if(!includeAssetAllocation||!exact(F,['through','days','growth','items'])||F.through!==c.asOf||!Array.isArray(F.days)||F.days.length<1||F.days.length>2000||!Array.isArray(F.growth)||F.growth.length!==CODES.length||!Array.isArray(F.items)||F.items.length<1||F.items.length>400)fail();
      for(const [i,x]of F.days.entries())if(!date(x)||x>c.asOf||i>0&&x<=F.days[i-1])fail();
      for(const [k,g]of F.growth.entries())if(!exact(g,['code','ppm',...(Object.hasOwn(g||{},'cash')?['cash']:[])])||g.code!==CODES[k]||!Array.isArray(g.ppm)||g.ppm.length!==F.days.length||!g.ppm.every(ok)||Object.hasOwn(g,'cash')&&!dividendPart(g.cash,g.ppm))fail();
      const at=new Map(F.days.map((x,i)=>[x,i])),known=x=>x>c.asOf||at.has(x),ppm=(k,x)=>x>c.asOf?1000000:F.growth[k].ppm[at.get(x)];
      // A figure with its dividend part; none is known for a day that is not among these.
      const divided=(k,x)=>x>c.asOf||!F.growth[k].cash?0:at.has(x)?F.growth[k].cash[at.get(x)]:null,figure=(k,x)=>[ppm(k,x),divided(k,x)];
      // What one unit put in on a day was worth at the close of another day.
      const bench=(from,to)=>between(1,figure(0,from),figure(0,next(to)));
      const mix=(from,to)=>{
        const stops=anchors?anchors.dates.map((x,j)=>j).filter(j=>anchors.dates[j]>from&&anchors.dates[j]<=to):[],end=next(to),stop=(i,j)=>[anchors.ppm[i][j],divided(i+1,anchors.dates[j])];
        if(anchors&&anchors.dates[0]>from&&anchors.dates[0]<=to&&Number(anchors.dates[0].slice(0,4))!==Number(from.slice(0,4))+1)fail();
        if(!stops.length)return MIX.reduce((n,bp,i)=>n+between(bp,figure(i+1,from),figure(i+1,end)),0)/10000;
        let grown=MIX.reduce((n,bp,i)=>n+between(bp,figure(i+1,from),stop(i,stops[0])),0)/10000;
        for(let j=1;j<stops.length;j++)grown*=MIX.reduce((n,bp,i)=>n+between(bp,stop(i,stops[j-1]),stop(i,stops[j])),0)/10000;
        return grown*MIX.reduce((n,bp,i)=>n+between(bp,stop(i,stops.at(-1)),figure(i+1,end)),0)/10000;
      };
      const power=(q,n)=>{let r=1,b=q;for(let k=n;k>0;k=Math.floor(k/2)){if(k%2)r*=b;b*=b;}return r;};
      // The daily rate at which money in, carried forward, equals money out: multiplications only, found by halving.
      const rate=list=>{
        const last=list.map(x=>x.to).sort().at(-1),over=q=>list.reduce((n,x)=>n+x.flows.reduce((m,f)=>m+f.cents*power(q,gap(f.date,last)),0)-x.end*power(q,gap(x.to,last)),0);
        let lo=0.99,hi=1.01;if(!(over(lo)<0)||!(over(hi)>0))return null;
        for(let i=0;i<80;i++){const mid=(lo+hi)/2;if(over(mid)>0)hi=mid;else lo=mid;}
        const bp=Math.round((power((lo+hi)/2,365)-1)*10000);return Number.isSafeInteger(bp)&&Math.abs(bp)<=1000000?bp:null;
      };
      const rates=list=>{const r=[rate(list.map(x=>({...x,end:x.endCents}))),...[bench,mix].map(g=>rate(list.map(x=>({...x,end:x.flows.reduce((n,f)=>n+f.cents*g(f.date,x.to),0)}))))];return r.every(x=>x!==null)?r:null;};
      // How the fund's month moved with the benchmark's: the last value of each calendar month, months that follow one
      // another, at least twelve of them. A first value far from the rest is a placeholder and ends the series there.
      const beta=prices=>{
        let begin=prices.length-1;while(begin>0&&prices[begin][1]<=2*prices[begin-1][1]&&prices[begin-1][1]<=2*prices[begin][1])begin--;
        const ends=prices.slice(begin).filter((p,i,list)=>i===list.length-1||list[i+1][0].slice(0,7)!==p[0].slice(0,7)),x=[],y=[];
        for(let i=1;i<ends.length;i++){const [a,v]=ends[i-1],[b,w]=ends[i],days=gap(a,b);if(days<20||days>45||!known(next(a))||!known(next(b)))continue;x.push(bench(next(a),b)-1);y.push(w/v-1);}
        if(x.length<12)return null;
        const mx=x.reduce((n,v)=>n+v,0)/x.length,my=y.reduce((n,v)=>n+v,0)/y.length,spread=x.reduce((n,v)=>n+(v-mx)**2,0);if(!(spread>0))return null;
        const centi=Math.round(x.reduce((n,v,i)=>n+(v-mx)*(y[i]-my),0)/spread*100);return Number.isSafeInteger(centi)&&Math.abs(centi)<=1000?{betaCenti:centi===0?0:centi,betaMonths:x.length}:null;
      };
      // price-risk:v1 (owner request 2026-12-07) — from the same month-end values, since the owner's first purchase: the
      // deepest fall from a high, and how many of the counted steps fell. At least four values; the same placeholder rule.
      const priceRisk=(prices,from)=>{
        let begin=prices.length-1;while(begin>0&&prices[begin][1]<=2*prices[begin-1][1]&&prices[begin-1][1]<=2*prices[begin][1])begin--;
        const ends=prices.slice(begin).filter(p=>p[0]>=from.slice(0,7)).filter((p,i,list)=>i===list.length-1||list[i+1][0].slice(0,7)!==p[0].slice(0,7));
        if(ends.length<4)return null;
        let peak=0,draw=0,down=0;
        for(const [i,p]of ends.entries()){peak=Math.max(peak,p[1]);draw=Math.min(draw,p[1]/peak-1);if(i>0&&p[1]<ends[i-1][1])down++;}
        const bp=Math.round(draw*10000);if(!(Number.isSafeInteger(bp)&&bp<=0&&bp>=-10000))return null;
        const out={drawBp:bp===0?0:bp,downMonths:down,priceMonths:ends.length-1};
        // fund-swing:v1 (owner request 2026-12-09) — beside the fall, the benchmark's own fall over the very same month-ends;
        // and from the months that follow one another, how widely the fund's month swung, its worst month, and in the
        // benchmark's falling months how much of the benchmark's fall the fund took, each beside the benchmark's. Twelve
        // months for the swing, four of them falling ones for the share. Nothing more is asked for.
        if(ends.every(p=>known(next(p[0])))){let top=ends[0][0],low=0;for(const [day]of ends){const v=bench(next(top),day);if(v>1)top=day;else low=Math.min(low,v-1);}const s=Math.round(low*10000)+0;if(Number.isSafeInteger(s)&&s<=0&&s>=-10000)out.spyDrawBp=s;}
        const sx=[],sy=[];
        for(let i=1;i<ends.length;i++){const [a,v]=ends[i-1],[b,w]=ends[i],days=gap(a,b);if(days<20||days>45||!known(next(a))||!known(next(b)))continue;sx.push(bench(next(a),b)-1);sy.push(w/v-1);}
        if(sy.length>=12){
          const swing=list=>{const m=list.reduce((n,v)=>n+v,0)/list.length;return Math.round(Math.sqrt(list.reduce((n,v)=>n+(v-m)**2,0)/(list.length-1)*12)*10000)+0;};
          const row={volBp:swing(sy),spyVolBp:swing(sx),worstBp:Math.round(Math.min(...sy)*10000)+0,spyWorstBp:Math.round(Math.min(...sx)*10000)+0,stepMonths:sy.length};
          if(Object.values(row).every(Number.isSafeInteger)&&row.volBp<=1000000&&row.spyVolBp<=1000000&&row.worstBp>=-10000&&row.worstBp<=1000000&&row.spyWorstBp>=-10000&&row.spyWorstBp<=1000000){
            Object.assign(out,row);
            const fell=sx.map((v,i)=>v<0?i:-1).filter(i=>i>=0);
            if(fell.length>=4){const share=Math.round(fell.reduce((n,i)=>n+sy[i],0)/fell.reduce((n,i)=>n+sx[i],0)*100)+0;if(Number.isSafeInteger(share)&&Math.abs(share)<=100000)Object.assign(out,{downCapturePct:share,spyDownMonths:fell.length});}
          }
        }
        return out;
      };
      const rowOf=new Map(positions.map(r=>[r.sourceRow,r])),used=new Set(),built=[];
      for(const it of F.items){
        const held=it?.sourceRow!==null;
        if(!exact(it,['sourceRow','category','account','name','securityCode','to','payoutCents','flows','prices',...(Object.hasOwn(it||{},'monthEnds')?['monthEnds']:[])])||!CLASSES.includes(it.category)||!raw.accounts.includes(it.account)||!text(it.name)||it.name.length>300||!text(it.securityCode)||it.securityCode.length>300||!date(it.to)||it.to>c.asOf
          ||!Number.isSafeInteger(it.payoutCents)||Math.abs(it.payoutCents)>1e14||!Array.isArray(it.flows)||it.flows.length<1||it.flows.length>500||!Array.isArray(it.prices)||it.prices.length>400)fail();
        if(held){const r=rowOf.get(it.sourceRow);if(!r||used.has(it.sourceRow)||r.sharesightCategory!==it.category||r.account!==it.account)fail();used.add(it.sourceRow);}
        for(const [i,f]of it.flows.entries())if(!exact(f,['date','cents'])||!date(f.date)||f.date>it.to||i>0&&f.date<it.flows[i-1].date||!Number.isSafeInteger(f.cents)||f.cents===0||Math.abs(f.cents)>1e14||!known(f.date))fail();
        if(it.flows[0].cents<0||!known(next(it.to)))fail();
        for(const [i,p]of it.prices.entries())if(!Array.isArray(p)||p.length!==2||!date(p[0])||p[0]>c.asOf||i>0&&p[0]<=it.prices[i-1][0]||typeof p[1]!=='number'||!Number.isFinite(p[1])||p[1]<=0||p[1]>1e12)fail();
        if(Object.hasOwn(it,'monthEnds')&&(!Array.isArray(it.monthEnds)||it.monthEnds.length<1||it.monthEnds.length>400||it.monthEnds.some((p,i,list)=>!Array.isArray(p)||p.length!==2||!date(p[0])||p[0]>=c.asOf||i>0&&p[0]<=list[i-1][0]||!Number.isSafeInteger(p[1])||p[1]<0||p[1]>1e14)))fail();
        const x={category:it.category,flows:it.flows,to:it.to,prices:it.prices,monthEnds:new Map(it.monthEnds||[]),payoutCents:it.payoutCents,bookCents:held?cents(rowOf.get(it.sourceRow).valueUSD):0,endCents:(held?cents(rowOf.get(it.sourceRow).valueUSD):0)+it.payoutCents,put:it.flows.reduce((n,f)=>n+Math.max(0,f.cents),0)},r=rates([x]),b=beta(it.prices),k=priceRisk(it.prices,it.flows[0].date);
        if(!Number.isSafeInteger(x.endCents))fail();
        // sold-gap:v1 (owner request 2026-12-08) — a sold fund's money beside the same buys and sells of the benchmark, up to
        // the day it was sold: what went in, what came back, and how much more or less that was than the benchmark's side.
        const sold=held?null:(()=>{const put=x.put,back=x.flows.reduce((n,f)=>n-Math.min(0,f.cents),0)+it.payoutCents,gapCents=Math.round(x.endCents-x.flows.reduce((n,f)=>n+f.cents*bench(f.date,it.to),0));
          return [put,back,gapCents].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=1e14)&&put>0&&back>=0?{inCents:put,outCents:back,gapCents:gapCents===0?0:gapCents}:null;})();
        // every-fund-counts:v1 (owner request 2026-12-29) — a fund valued only days after it was bought, or one that came to
        // nothing, may have no yearly rate within reach. It is counted all the same, its money above all: only the rate is left out.
        built.push({...x,held,out:{held,account:it.account,name:it.name,securityCode:it.securityCode,from:it.flows[0].date,to:it.to,...(r?{rateBp:r}:{}),...(b||{}),...(k||{}),...(sold||{})}});
      }
      // now-estimate:v1 (owner question 2026-12-02) — a held fund's value stops at its last priced day while the benchmark side
      // runs to the report date. Each held fund is carried forward from that day the way its twin moved: cash, and its own
      // measured sensitivity times what the benchmark did beyond cash (the class's, by money put in, where its own is not
      // measured; never below none). An estimate set beside the value, never in its place.
      const NOW_CASH=0.04;
      for(const name of CLASSES){
        const now=built.filter(x=>x.category===name&&x.held&&x.bookCents>0),seen=now.filter(x=>Object.hasOwn(x.out,'betaCenti')),weight=seen.reduce((n,x)=>n+x.put,0),shared=weight>0?seen.reduce((n,x)=>n+x.out.betaCenti*x.put,0)/weight:0;
        for(const x of now){
          const b=Math.max(0,Object.hasOwn(x.out,'betaCenti')?x.out.betaCenti:shared)/100,carry=NOW_CASH*gap(x.to,c.asOf)/365,grown=ppm(0,next(x.to))/1000000-1,est=Math.round(x.bookCents*(1+carry+b*(grown-carry)));
          if(!Number.isSafeInteger(est)||est<0||est>1e14)fail();
          x.out.valueCents=x.bookCents;x.out.estCents=est;
        }
      }
      const classes=[];
      for(const name of CLASSES){
        const own=x=>Object.hasOwn(x.out,'rateBp')?x.out.rateBp[0]:-1e9,mine=built.filter(x=>x.category===name).sort((a,b)=>(a.held===b.held?0:a.held?-1:1)||own(b)-own(a)||(a.out.name<b.out.name?-1:a.out.name>b.out.name?1:0)||(a.out.account<b.out.account?-1:a.out.account>b.out.account?1:0)||(a.out.from<b.out.from?-1:1));
        if(!mine.length)continue;
        const pooled=list=>{
          const r=list.length?rates(list):null;if(!r)return null;
          const seen=list.filter(x=>Object.hasOwn(x.out,'betaCenti')),weight=seen.reduce((n,x)=>n+x.put,0);
          return {count:list.length,rateBp:r,...(weight>0?{betaCenti:Math.round(seen.reduce((n,x)=>n+x.out.betaCenti*x.put,0)/weight)+0}:{})};
        };
        const groups={};for(const [key,list]of [['all',mine],['held',mine.filter(x=>x.held)],['sold',mine.filter(x=>!x.held)]]){const p=pooled(list);if(p)groups[key]=p;}
        // gap-trend:v1 (owner request 2026-12-08) — the class's money beside the benchmark's side, month by month: on the last
        // priced day of each month, what the funds were worth (each purchase carried by the fund's own values, a held fund
        // set to its reported value) less what the same buys and sells of the benchmark would have been worth. A sold fund
        // keeps the difference it left with. An estimate between the priced days; the benchmark runs on where a fund's
        // values stop. At least three months.
        const trend=(()=>{
          const rows=mine.map(x=>{
            let begin=x.prices.length-1;while(begin>0&&x.prices[begin][1]<=2*x.prices[begin-1][1]&&x.prices[begin-1][1]<=2*x.prices[begin][1])begin--;
            const p=x.prices.slice(Math.max(0,begin)),nav=day=>{let v=p.length?p[0][1]:1;for(const q of p){if(q[0]>day)break;v=q[1];}return v;};
            // trend-lean:v1 (owner request 2026-12-25) — amounts carried by the fund's own values miss its reported value a
            // little: a fee on the way in, another day's price on the way out. The miss is leaned on every purchase and every
            // sale alike. Put on the history as a whole, what is left after a large sale moved every month before it.
            const side=(day,s)=>x.flows.reduce((n,f)=>f.date<=day&&f.cents*s>0?n+f.cents*s*nav(day)/nav(f.date):n,0),into=x.held?side(x.to,1):0,out=x.held?side(x.to,-1):0,miss=into>0?(into-out-x.bookCents)/(into+out):0,lean=miss>-1&&miss<0.5?miss:0;
            // month-worth:v1 (owner request 2026-12-30) — a fund kept in another currency also moves with that currency, which its
            // own values do not show. At a past month end it stands at the amount reported for that very day, where there is one.
            return {x,worth:day=>x.monthEnds.get(day)??side(day,1)*(1-lean)-side(day,-1)*(1+lean)};
          });
          const first=mine.map(x=>x.flows[0].date).sort()[0],marks=new Map();
          for(const x of mine)for(const [day]of x.prices)if(day>=first&&known(next(day))&&!(marks.get(day.slice(0,7))>=day))marks.set(day.slice(0,7),day);
          // whole-months:v1 (owner request 2026-12-12) — a month ends on its last calendar day wherever the benchmark is known
          // there, so a month's change is that month's and nothing else's; a fund is carried at its latest value by then.
          // A month whose end is not known keeps its last priced day.
          {for(let y=Number(first.slice(0,4)),m=Number(first.slice(5,7));;){const month=String(y).padStart(4,'0')+'-'+String(m).padStart(2,'0');if(month>=c.asOf.slice(0,7))break;const end=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);if(end>=first&&end<c.asOf&&known(next(end)))marks.set(month,end);m++;if(m>12){m=1;y++;}}}
          marks.set(c.asOf.slice(0,7),c.asOf);
          const days=[...marks.values()].sort(),gapCents=[],netCents=[];
          for(const e of days){
            let gap=0,net=0;
            for(const r of rows){
              const x=r.x;if(x.flows[0].date>e)continue;
              if(!x.held&&e>=x.to){gap+=x.endCents-x.flows.reduce((n,f)=>n+f.cents*bench(f.date,x.to),0);continue;}
              gap+=r.worth(e)+(e>=x.to?x.payoutCents:0)-x.flows.reduce((n,f)=>f.date<=e?n+f.cents*bench(f.date,e):n,0);
              net+=x.flows.reduce((n,f)=>f.date<=e?n+f.cents:n,0);
            }
            gapCents.push(Math.round(gap)+0);netCents.push(Math.round(net)+0);
          }
          return days.length>=3&&days.length<=400&&[...gapCents,...netCents].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=1e14)?{days,gapCents,netCents}:null;
        })();
        if(Object.hasOwn(groups,'all'))classes.push({name,...groups,items:mine.map(x=>x.out),...(trend?{trend}:{})});
      }
      if(classes.length)classification.assetAllocation.fundCompare={classes};
    }
    // redeem-paid:v1 (owner request 2026-12-16) — the hedge and evergreen funds' recent sales as the provider records them,
    // each with the day the same amount reached cash in the same account, where it did. Carried as they are, for the funds page.
    if(api&&Object.hasOwn(raw,'redeemPaid')){
      const p=raw.redeemPaid;
      if(!includeAssetAllocation||!exact(p,['items'])||!Array.isArray(p.items)||p.items.length<1||p.items.length>200)fail();
      for(const x of p.items)if(!exact(x,['category','account','securityCode','trade','cents','paid'])||!['对冲基金','常青基金'].includes(x.category)||!raw.accounts.includes(x.account)||!text(x.securityCode)||x.securityCode.length>300
        ||!date(x.trade)||x.trade>c.asOf||!Number.isSafeInteger(x.cents)||x.cents<=0||x.cents>1e14||x.paid!==null&&(!date(x.paid)||x.paid<x.trade||x.paid>c.asOf))fail();
      classification.assetAllocation.redeemPaid={items:p.items.map(x=>({category:x.category,account:x.account,securityCode:x.securityCode,trade:x.trade,cents:x.cents,paid:x.paid}))};
    }
    // plan-track:v1 (owner question 2026-11-29) — one account's own index line, time-weighted, beside the benchmark and the
    // planned mix over the same window. The provider's lines are kept as growth figures; only the mix is combined here.
    if(api&&Object.hasOwn(raw,'planTrack')){
      const t=raw.planTrack,PARTS=[['MXUS.LSE',3960],['USSC.LSE',540],['QQQ.NASDAQ',2000],['EFA.NYSE',2300],['EIMI.LSE',1200]],ppm=n=>Number.isSafeInteger(n)&&n>=1&&n<=1000000000,out=[];
      if(!includeAssetAllocation||!exact(t,['account','through','windows'])||t.account!=='IB-HK'||t.through!==c.asOf||!Array.isArray(t.windows)||t.windows.length<1||t.windows.length>2)fail();
      for(const [i,w]of t.windows.entries()){
        if(!exact(w,['from','accountPpm','lines'])||!date(w.from)||w.from>=c.asOf||i>0&&w.from<=t.windows[i-1].from||!ppm(w.accountPpm)||!Array.isArray(w.lines)||w.lines.length!==PARTS.length+1
          ||w.lines.some((l,k)=>!exact(l,['code','ppm'])||l.code!==(k?PARTS[k-1][0]:'SPY.NYSE')||!ppm(l.ppm)))fail();
        const planPpm=Math.round(PARTS.reduce((n,p,k)=>n+p[1]*w.lines[k+1].ppm,0)/10000);if(!ppm(planPpm))fail();
        out.push({from:w.from,accountPpm:w.accountPpm,benchmarkPpm:w.lines[0].ppm,planPpm});
      }
      classification.assetAllocation.planTrack={account:t.account,windows:out};
    }
    // month-end:v1 (owner request 2026-11-29) — the same report read once more at the last day of the previous month, so the
    // six classes can also be shown as they stood then. It goes through this same builder; only its six totals are kept.
    if(api&&Object.hasOwn(raw,'monthEnd')){
      const m=raw.monthEnd,next=d=>new Date(Date.parse(d+'T00:00:00Z')+86400000).toISOString().slice(0,10);
      if(!includeAssetAllocation||!exact(m,['reportSha256','classification',...(Object.hasOwn(m||{},'returns')?['returns']:[])])||!hex(m.reportSha256)||!date(m.classification?.asOf)||m.classification.asOf>=c.asOf||next(m.classification.asOf)!==c.asOf.slice(0,7)+'-01')fail();
      const {monthEnd:_monthEnd,shadow:_shadow,planTrack:_planTrack,accountShadow:_accountShadow,accountShadows:_accountShadows,planAnchors:_planAnchors,riskMonthly:_riskMonthly,accountShadowsApart:_accountShadowsApart,attribution:_attribution,accountPayouts:_accountPayouts,fundCompare:_fundCompare,redeemPaid:_redeemPaid,...rest}=raw;
      const prior=build({...rest,sources:[{...raw.sources[0],sha256:m.reportSha256}],classification:m.classification},{sourceSha256,sourceBytes,includeFundDistributions:false,includeAssetAllocation:true,excludeBenchmarkOnly,includeFundHoldings:false,directSecondary}).classificationSummary.assetAllocation;
      classification.assetAllocation.monthEnd={asOf:m.classification.asOf,totalCents:prior.totalCents,valueCents:prior.groups.map(g=>g.valueCents)};
      // month-end-returns:v1 — each class's own two returns at that day, taken as the provider states them. Three classes and
      // the theme class are a group of the asset report by name; the defensive part of the cash class likewise (its cash
      // accounts carry no return); the stock class is the one group of the stock report whose members are exactly the four
      // stock groups of the asset report. A class that cannot be read this way shows nothing rather than a guess.
      if(Object.hasOwn(m,'returns')){
        const R=m.returns,ORDER=[['asset','all'],['stock','all'],['asset','oneYear'],['stock','oneYear']],STOCK=new Set(['美国底仓','美国科技','非美发达','新兴市场']),NAMES=['VC/PE','对冲基金','常青基金',null,'防御资产','主题投资'];
        if(!exact(R,['reports'])||!Array.isArray(R.reports)||R.reports.length!==4)fail();
        for(const [i,r]of R.reports.entries()){
          if(!exact(r,['group','period','start','annualised','sha256','subTotals','members'])||r.group!==ORDER[i][0]||r.period!==ORDER[i][1]||!date(r.start)||r.start>m.classification.asOf||typeof r.annualised!=='boolean'||!hex(r.sha256)
            ||!Array.isArray(r.subTotals)||r.subTotals.length>1000||!Array.isArray(r.members)||r.members.length>20000
            ||r.subTotals.some(s=>!exact(s,['name','pct'])||!text(s.name)||!(s.pct===null||typeof s.pct==='number'&&Number.isFinite(s.pct)&&Math.abs(s.pct)<=1000000))
            ||r.members.some(x=>!exact(x,['holdingId','name'])||typeof x.holdingId!=='string'||!/^[1-9]\d{0,14}$/.test(x.holdingId)||!text(x.name)))fail();
        }
        const one=(r,name)=>{const hit=r.subTotals.filter(s=>s.name===name);return hit.length===1?hit[0].pct:null;};
        const stock=(asset,r)=>{
          const group=new Map(asset.members.map(x=>[x.holdingId,x.name])),buckets=new Map();
          for(const x of r.members){const b=buckets.get(x.name)||[];b.push(group.get(x.holdingId));buckets.set(x.name,b);}
          const whole=[...buckets].filter(([,list])=>list.length>0&&list.every(g=>STOCK.has(g))),held=[...buckets.values()].flat().filter(g=>STOCK.has(g)).length;
          return whole.length===1&&whole[0][1].length===held?one(r,whole[0][0]):null;
        };
        const read=(asset,r)=>NAMES.map(name=>name===null?stock(asset,r):one(asset,name));
        const all=read(R.reports[0],R.reports[1]),year=read(R.reports[2],R.reports[3]);
        classification.assetAllocation.monthEnd.returns={allStart:R.reports[0].start,allAnnualised:R.reports[0].annualised&&R.reports[1].annualised,oneYearAnnualised:R.reports[2].annualised&&R.reports[3].annualised,classes:NAMES.map((_,i)=>({all:all[i],oneYear:year[i]}))};
      }
    }
    for(const r of e.rows){
      if(!exact(r,['sourceRow','account','securityCode','market','name','withinETF','ownership','valueUSD','sourcePercentage'])||!accounts.has(r.account)||!text(r.name)||!Number.isSafeInteger(r.sourceRow)||r.sourceRow<1||ids.has(r.sourceRow)||!(r.sourcePercentage===null||typeof r.sourcePercentage==='number'&&Number.isFinite(r.sourcePercentage)))fail();ids.add(r.sourceRow);cents(r.valueUSD);
      let owner;
      if(r.ownership==='Cash'){
        if(r.securityCode!==null||r.market!==null||r.withinETF!==null||!cashByKey.has(key(r.account,r.name,'cash')))fail();
        cash30.push({...r,fourClass:'二级市场'});allRows.push({...r,fourClass:'二级市场'});continue;
      }
      if(!['Direct','Underlying','Residual'].includes(r.ownership)||!text(r.securityCode)||!text(r.market))fail();
      if(r.ownership==='Underlying'){
        if(!text(r.withinETF))fail();owner=positions.find(p=>p.account===r.account&&p.securityCode+'.'+p.market===r.withinETF);
      }else owner=byKey.get(key(r.account,r.securityCode,r.market));
      if(!owner)fail();const item={...r,fourClass:owner.fourClass};allRows.push(item);if(benchmarkOnly(owner))benchmarkRows.add(r.sourceRow);
      if(r.ownership==='Direct'){
        if(r.withinETF!==null||r.valueUSD<0||direct30.has(key(r.account,r.securityCode,r.market)))fail();direct30.set(key(r.account,r.securityCode,r.market),{...owner,valueUSD:r.valueUSD,quantity:null});
      }else{
        const k=key(owner.account,owner.securityCode,owner.market),g=parents.get(k)||{owner,rows:[]};g.rows.push(item);parents.set(k,g);
      }
    }
    if(cash30.length!==cash.length||new Set(cash30.map(r=>key(r.account,r.name,'cash'))).size!==cash.length)fail();
    const allPositions30=[...direct30.values()];
    for(const [k,g]of parents){
      if(direct30.has(k)||g.rows.filter(r=>r.ownership==='Residual').length!==1||!g.rows.some(r=>r.ownership==='Underlying'))fail();
      const valueUSD=sum(g.rows);if(valueUSD<0)fail();allPositions30.push({...g.owner,valueUSD,quantity:null,instrumentType:'ETF',valueBasis:'same-export-underlying-plus-residual'});
    }
    // Validate every original row and its complete ETF association before
    // excluding benchmark-only assets from the derived investment view.
    if(allPositions30.length!==positions.length||cents(sum(allPositions30.concat(cash30)))!==cents(sum(allRows)))fail();
    const positions30=excludeBenchmarkOnly?allPositions30.filter(r=>!benchmarkOnly(r)):allPositions30,rows=excludeBenchmarkOnly?allRows.filter(r=>!benchmarkRows.has(r.sourceRow)):allRows;
    if(cents(sum(positions30.concat(cash30)))!==cents(sum(rows)))fail();
    const groups=names.map((name,i)=>{
      let top;
      // By default all four classes rank actually held positions at their
      // asset value, merged per security across accounts: an ETF ranks as the
      // ETF itself. An input prepared under the earlier secondary basis (ETF
      // look-through rows) is still reproduced exactly when it declares it.
      if(i<3||directSecondary){
        const grouped=new Map();
        // Owner rule (2026-11-14): the secondary-market ranking never lists an
        // ETF. Only the provider's own asset type decides; a position whose type
        // is unknown or anything else still ranks. ETFs stay in the class total.
        const ranked=positions30.filter(p=>p.fourClass===name);
        if(i===3&&typed&&!ranked.some(p=>p.assetType!==null))fail();
        const merging=i===3&&typed,late=[];
        for(const r of ranked.filter(p=>!(i===3&&typed&&ETF_TYPES.has(String(p.assetType).toLowerCase())&&!leveragedStock(p)))){
          if(merging&&leveragedStock(r)){late.push(r);continue;}
          const suffix=i===2?evergreenName(r):null,same=merging?mergedStock(r):null,k=suffix?JSON.stringify(['dated-fund-name',suffix]):same?JSON.stringify(['merged-stock',same[0]]):key('',r.securityCode,r.market);
          const old=grouped.get(k)||{name:suffix||r.name,securityCode:r.securityCode,market:r.market,accounts:[],valueUSD:0,...(i===2?{sourceHoldings:[]}: {}),...(merging?{parts:[]}:{})};
          if(merging){grouped.set(k,joined(old,r));continue;}
          if(!old.accounts.includes(r.account))old.accounts.push(r.account);old.accounts.sort();
          old.valueUSD=(cents(old.valueUSD)+cents(r.valueUSD))/100;
          if(i===2)old.sourceHoldings.push({account:r.account,name:r.name,securityCode:r.securityCode,market:r.market,valueUSD:r.valueUSD});
          grouped.set(k,old);
        }
        // The stock a leveraged product tracks is the largest directly held row with one of its codes in it; without one
        // the product ranks under its own code.
        const direct=[...grouped.values()];
        for(const r of late){
          const host=direct.filter(x=>x.parts.some(h=>leveragedStock(r).includes(h.securityCode))).sort((a,b)=>b.valueUSD-a.valueUSD||(a.securityCode+a.market<b.securityCode+b.market?-1:1))[0],k=key('',r.securityCode,r.market);
          if(host)joined(host,r);else grouped.set(k,joined(grouped.get(k)||{name:r.name,securityCode:r.securityCode,market:r.market,accounts:[],valueUSD:0,parts:[]},r));
        }
        const values=[...grouped.values()].map(r=>merging?settled(led(r)):r),counts=new Map();for(const r of values)counts.set(r.name,(counts.get(r.name)||0)+1);
        top=values.map(r=>({...r,name:r.name+(counts.get(r.name)>1?' ['+r.securityCode+' · '+r.market+']':'')}));
        for(const r of top)if(r.sourceHoldings)r.sourceHoldings.sort((a,b)=>b.valueUSD-a.valueUSD||canonical(a).localeCompare(canonical(b)));
      }
      else {const selected=new Map();for(const r of rows.filter(p=>p.fourClass===name&&(p.ownership==='Direct'||p.ownership==='Underlying'))){const k=key('',r.securityCode,r.market),old=selected.get(k)||{name:r.name,securityCode:r.securityCode,market:r.market,accounts:[],valueUSD:0};if(!old.accounts.includes(r.account))old.accounts.push(r.account);old.accounts.sort();old.valueUSD=(cents(old.valueUSD)+cents(r.valueUSD))/100;selected.set(k,old);}top=[...selected.values()];}
      top=top.sort((a,b)=>b.valueUSD-a.valueUSD||(a.name<b.name?-1:a.name>b.name?1:0)).slice(0,5);if(top.length!==5)fail();
      return {name,totalValueUSD:sum(positions30.concat(cash30).filter(r=>r.fourClass===name)),basis:i===3&&!directSecondary?LOOK_THROUGH_SECONDARY_BASIS:'direct',...(i===0?{sourceCategory:'VC/PE'}:{}),top5:top};
    });
    // Owner request (2026-11-15): the ETFs the secondary ranking leaves out are
    // ranked on their own, by the same provider asset type, merged per security
    // across accounts, at asset value. Fewer than five ETFs is a shorter list.
    let etfTop=null;
    if(directSecondary&&typed){
      const grouped=new Map();
      for(const r of positions30.filter(p=>p.fourClass===names[3]&&ETF_TYPES.has(String(p.assetType).toLowerCase())&&!leveragedStock(p))){
        const set=mergedEtf(r),k=set?JSON.stringify(['merged-etf',set[0]]):key('',r.securityCode,r.market);
        grouped.set(k,joined(grouped.get(k)||{name:r.name,securityCode:r.securityCode,market:r.market,accounts:[],valueUSD:0,parts:[]},r));
      }
      const values=[...grouped.values()].map(r=>{const row=settled(led(r));if(row.sourceHoldings)row.sourceHoldings.sort((a,b)=>b.valueUSD-a.valueUSD||canonical(a).localeCompare(canonical(b)));return row;}),counts=new Map();for(const r of values)counts.set(r.name,(counts.get(r.name)||0)+1);
      etfTop=values.map(r=>({...r,name:r.name+(counts.get(r.name)>1?' ['+r.securityCode+' · '+r.market+']':'')})).sort((a,b)=>b.valueUSD-a.valueUSD||(a.name<b.name?-1:a.name>b.name?1:0)).slice(0,5);
    }
    const total=sum(rows),residual=sum(rows.filter(r=>r.ownership==='Residual'));
    const exposure={schema:'xuan.sharesight-exposure-ranked.v2',summary:{asOf:e.asOf,currency:'USD',source:{provider:'Sharesight',view:'All Together',...(api?{report:'API V3 Performance',groupBy:'Custom group',show:'All holdings'}:{report:'Tools Exposure',groupBy:'No grouping',show:'Top 500'}),classification:'Investments→资产类别',url:null},totalValueUSD:total,accounts:[...raw.accounts],classes:groups,...(etfTop?{secondaryEtfTop5:etfTop}:{}),residualETFs:{valueUSD:residual,weightTotalPct:residual/total*100,weightSecondaryClassPct:residual/groups[3].totalValueUSD*100},limitations:[...raw.limitations,api?c.asOf+' 持仓与现金取自同一份Sharesight API分类报表；不含ETF穿透。':e.asOf+' Exposure分组沿用 '+c.asOf+' 资产类别标签；金额和比例分母取 '+e.asOf+' 完整Exposure原表。'],transferStatus:'按Sharesight现有记录显示；不新增或重复任何转仓和认购。',...(api?{sourceReportSHA256:raw.sources[0].sha256}:{sourceXlsxSHA256:sources.get('exposure.xlsx').sha256})},retrievedAt:e.capturedAt,retrievedAtBasis:api?'Sharesight API 响应接收时间':'原始官方导出文件mtime（非独立下载完成时间）'};
    const ibRows=positions.filter(r=>r.account==='IB-HK'),ibCash=cash.filter(r=>r.account==='IB-HK'),noahCash=cash.filter(r=>r.account==='NOAH-HK');if(!ibRows.length||!ibCash.length||!noahCash.length)fail();
    const provenance=api?{transport:'official-api',observedAtBasis:'api-response-received',classificationCapturedAt:c.capturedAt,reportTotalDeltaCents:c.reportTotalDeltaCents,fullSourceBytes:sourceBytes,fullSourceSha256:sourceSha256,transferStatus:exposure.summary.transferStatus,limitations:[...raw.limitations]}:{transport:'official-workbooks',observedAtBasis:'original-download-file-mtime',classificationCapturedAt:c.capturedAt,exposureCapturedAt:e.capturedAt,downloadCompletedAt:null,fullSourceBytes:sourceBytes,fullSourceSha256:sourceSha256,transferStatus:exposure.summary.transferStatus,limitations:[...raw.limitations]};
    const book={schema:'fee-console.ratio-sharesight-browser-book.v2',source:'Sharesight',currency:'USD',asOf:c.asOf,retrievedAt:c.capturedAt,sourceSha256,provenance,ib:{name:'IB-HK',holdings:ibRows.map(r=>({code:r.securityCode,market:r.market,group:r.sharesightCategory,valueUSD:r.valueUSD,quantity:r.quantity,name:r.name,valueBasis:api?'api-report-value':'preserved-browser-source'})),holdingsValueUSD:sum(ibRows),cashRows:ibCash.map(r=>({label:r.name,valueUSD:r.valueUSD,valueBasis:'portfolio-usd-converted'})),cashValueUSD:sum(ibCash),totalValueUSD:sum(ibRows.concat(ibCash))},noah:{name:'NOAH-HK',cashValueUSD:sum(noahCash),valueBasis:'portfolio-usd-converted'}};
    return {input:{schema:INPUT,classification,exposure,book},sourceDates,classificationSummary:classification,companyContext:{rows,positions:positions30},capturedAt:[c.capturedAt,e.capturedAt].sort()[0],targetDate:e.asOf};
  }
  return {RAW,RAW_API,INPUT,BENCHMARK_EXCLUDED_BASIS,LOOK_THROUGH_SECONDARY_BASIS,build,canonical};
}
