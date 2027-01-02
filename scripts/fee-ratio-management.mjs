import {createFeeCompanyExposureCore} from './fee-ratio-company-exposure.mjs';
import {createAggregateReturnsCore} from './fee-ratio-aggregate-returns.mjs';
export function createFeeRatioCore(exposureCore,cryptoImpl=globalThis.crypto){
  const companyCore=createFeeCompanyExposureCore(),returnsCore=createAggregateReturnsCore();
  const SCHEMA='fee-console.ratio-view.v1',RECIPIENT='fee-console.ratio-recipient.v1',ENVELOPE='fee-console.ratio-manager-envelope.v1';
  const DOMAIN='fee-console/ratio-management/manager-recipient/v1',MAX=2*1024*1024;
  const fail=()=>{throw Error('RATIO_MANAGER_REFUSED');};
  const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
  const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
  const bytes=s=>new TextEncoder().encode(s),hex=b=>[...new Uint8Array(b)].map(n=>n.toString(16).padStart(2,'0')).join('');
  const digest=async v=>hex(await cryptoImpl.subtle.digest('SHA-256',bytes(typeof v==='string'?v:canonical(v))));
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function encode(a){let out='',bits=0,v=0;for(const n of a){v=(v<<8)|n;bits+=8;while(bits>=6){bits-=6;out+=alphabet[(v>>>bits)&63];}}if(bits)out+=alphabet[(v<<(6-bits))&63];return out;}
  function decode(s){if(typeof s!=='string'||!s.length||s.length>MAX*2||!/^[A-Za-z0-9_-]+$/.test(s))fail();const out=[];let bits=0,v=0;for(const c of s){v=(v<<6)|alphabet.indexOf(c);bits+=6;if(bits>=8){bits-=8;out.push((v>>>bits)&255);}}const a=Uint8Array.from(out);if(encode(a)!==s)fail();return a;}
  const join=(...xs)=>{const out=new Uint8Array(xs.reduce((s,x)=>s+x.length,0));let at=0;for(const x of xs){out.set(x,at);at+=x.length;}return out;};
  const date=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
  const instant=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)&&Number.isFinite(Date.parse(s));
  const cents=n=>Number.isSafeInteger(n)&&n>=0&&n<=1e14;
  const text=s=>typeof s==='string'&&s.length>0&&s.length<=500&&!/[\u0000-\u001f\u007f]/.test(s);
  async function validateRecipient(r,scopeId){
    if(!exact(r,['schema','algorithm','scopeId','publicKey','recipientId'])||r.schema!==RECIPIENT||r.algorithm!=='X25519-HKDF-SHA256-AES256GCM'||!/^[a-f0-9]{64}$/.test(r.scopeId)||scopeId&&r.scopeId!==scopeId||decode(r.publicKey).length!==32||!decode(r.publicKey).some(n=>n))fail();
    const {recipientId,...body}=r;if(await digest(body)!==recipientId)fail();return structuredClone(r);
  }
  async function recipientScope(gid){if(typeof gid!=='string'||!/^([a-f0-9]{20}|[a-f0-9]{32})$/.test(gid))fail();return digest([DOMAIN,'scope',gid]);}
  async function deriveManager(gid,feeKey,managerToken){
    if(typeof gid!=='string'||!/^[a-f0-9]{20,32}$/.test(gid)||typeof feeKey!=='string'||typeof managerToken!=='string'||managerToken.length<20||managerToken.length>8192||/[\s\u0000-\u001f]/.test(managerToken))fail();
    const keyBytes=decode(feeKey.replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''));if(keyBytes.length!==32)fail();
    const normalizedKey=encode(keyBytes);keyBytes.fill(0);
    const scopeId=await recipientScope(gid),seed=new Uint8Array(await cryptoImpl.subtle.digest('SHA-256',bytes(canonical([DOMAIN,gid,normalizedKey,managerToken]))));
    const der=join(Uint8Array.from([48,46,2,1,0,48,5,6,3,43,101,110,4,34,4,32]),seed);let privateKey;
    try{privateKey=await cryptoImpl.subtle.importKey('pkcs8',der,{name:'X25519'},false,['deriveBits']);}finally{seed.fill(0);der.fill(0);}
    // RFC7748 base point u=9 gives the public key without exporting private d.
    const base=new Uint8Array(32);base[0]=9;
    const baseKey=await cryptoImpl.subtle.importKey('raw',base,{name:'X25519'},false,[]),pub=new Uint8Array(await cryptoImpl.subtle.deriveBits({name:'X25519',public:baseKey},privateKey,256));
    const body={schema:RECIPIENT,algorithm:'X25519-HKDF-SHA256-AES256GCM',scopeId,publicKey:encode(pub)};
    return {privateKey,recipient:{...body,recipientId:await digest(body)}};
  }
  async function deriveSnapshotManager(gid,feeKey,managerToken){
    const manager=await deriveManager(gid,feeKey,managerToken);
    const raw=decode(feeKey.replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''));
    const normalized=encode(raw);raw.fill(0);
    const seed=new Uint8Array(await cryptoImpl.subtle.digest('SHA-256',bytes(canonical(['fee-console/ratio-snapshot/manager-authentication/v1',gid,normalized,managerToken]))));
    try{return {...manager,authenticationKey:await cryptoImpl.subtle.importKey('raw',seed,{name:'HMAC',hash:'SHA-256'},false,['sign','verify'])};}finally{seed.fill(0);}
  }
  async function contentKey(privateKey,publicKey,salt,context){
    const shared=new Uint8Array(await cryptoImpl.subtle.deriveBits({name:'X25519',public:publicKey},privateKey,256));
    try{if(!shared.some(n=>n))fail();const material=await cryptoImpl.subtle.importKey('raw',shared,'HKDF',false,['deriveKey']);return await cryptoImpl.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt,info:bytes(canonical([DOMAIN,context]))},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}finally{shared.fill(0);}
  }
  async function validateModel(m){
    const official=m?.schema==='fee-console.ratio-view.v2';
    if(!exact(m,['schema','source','report','exposure','book','limitations',...(Object.hasOwn(m||{},'companyExposure')?['companyExposure']:[]),...(official?['sourceDates','classificationSummary']:[]),...(Object.hasOwn(m||{},'performance')?['performance']:[])])||![SCHEMA,'fee-console.ratio-view.v2'].includes(m.schema)||m.source!=='Sharesight'||!Array.isArray(m.limitations)||m.limitations.length>50||!m.limitations.every(text))fail();
    const p=m.report;if(!exact(p,['kind','targetDate','feeAccountingThrough','generatedAt'])||!['weekly','monthly','weekly-monthly','snapshot'].includes(p.kind)||!date(p.targetDate)||!(p.feeAccountingThrough===null||date(p.feeAccountingThrough))||!instant(p.generatedAt))fail();
    if(new TextEncoder().encode(canonical(m)).length>MAX)fail();
    const exp=exposureCore.buildRankedExposureView(m.exposure);
    if(!exp.retrievedAt||Date.parse(exp.retrievedAt)>Date.parse(p.generatedAt)||exp.valuationDate>p.targetDate)fail();
    if(official){
      const d=m.sourceDates,c=m.classificationSummary,labels=['PE/VC','对冲基金','常青基金','二级市场'];
      if(!exact(d,['classification','exposure',...(Object.hasOwn(m,'performance')?['performance']:[])])||![d.classification,d.exposure].every(date)||d.classification>d.exposure||d.exposure!==exp.valuationDate||p.targetDate!==d.exposure||m.book?.asOf!==d.classification||m.exposure.schema!=='xuan.sharesight-exposure-ranked.v2')fail();
      if(!exact(c,['schema','asOf','currency','basis','totalValueUSD','classes','gold',...(Object.hasOwn(c,'fundDistributions')?['fundDistributions']:[]),...(Object.hasOwn(c,'assetAllocation')?['assetAllocation']:[])])||c.schema!=='fee-console.classification-overview.v1'||c.asOf!==d.classification||c.currency!=='USD'||!['complete-official-classification-row-sum','complete-official-classification-excluding-benchmark-only.v1'].includes(c.basis)||!Number.isFinite(c.totalValueUSD)||c.totalValueUSD<=0||!Array.isArray(c.classes)||c.classes.length!==4||c.classes.some((g,i)=>!exact(g,['name','totalValueUSD'])||g.name!==labels[i]||!Number.isFinite(g.totalValueUSD)||g.totalValueUSD<0)||Math.round(c.classes.reduce((s,g)=>s+g.totalValueUSD,0)*100)!==Math.round(c.totalValueUSD*100)||!exact(c.gold,['rule','valueUSD',...(Object.hasOwn(c.gold,'secondaryIncluded')?['secondaryIncluded']:[])])||c.gold.rule!=='physical-gold-etf.GLD.NYSE.v1'||!Number.isFinite(c.gold.valueUSD)||c.gold.valueUSD<0||c.gold.valueUSD>c.totalValueUSD||Object.hasOwn(c.gold,'secondaryIncluded')&&(typeof c.gold.secondaryIncluded!=='boolean'||c.gold.secondaryIncluded&&c.gold.valueUSD>c.classes[3].totalValueUSD))fail();
      if(Object.hasOwn(c,'assetAllocation')){
        const a=c.assetAllocation,labels=['PE/VC','对冲基金','常青基金','股票市场','现金类','主题投资'],targets=[0,15,35,40,8,2],accounts=new Set(m.exposure.summary.accounts);
        if(!exact(a,['totalCents','groups',...(Object.hasOwn(a||{},'monthEnd')?['monthEnd']:[]),...(Object.hasOwn(a||{},'planTrack')?['planTrack']:[]),...(Object.hasOwn(a||{},'accountShadow')?['accountShadow']:[]),...(Object.hasOwn(a||{},'accountShadows')?['accountShadows']:[]),...(Object.hasOwn(a||{},'planRebalance')?['planRebalance']:[]),...(Object.hasOwn(a||{},'risk')?['risk']:[]),...(Object.hasOwn(a||{},'accountShadowsApart')?['accountShadowsApart']:[]),...(Object.hasOwn(a||{},'accountShadowSum')?['accountShadowSum']:[]),...(Object.hasOwn(a||{},'planMix')?['planMix']:[]),...(Object.hasOwn(a||{},'fundCompare')?['fundCompare']:[]),...(Object.hasOwn(a||{},'redeemPaid')?['redeemPaid']:[])])||!cents(a.totalCents)||a.totalCents!==Math.round(c.totalValueUSD*100)||!Array.isArray(a.groups)||a.groups.length!==6)fail();
        // account-shadow:v1 — one account's holdings, the net money put into them, and that money's two simulated amounts. Optional.
        if(Object.hasOwn(a,'accountShadow')){
          const s=a.accountShadow,whole=n=>Number.isSafeInteger(n)&&Math.abs(n)<=1e14;
          if(!exact(s,['account','valueCents','netCents','shadowCents','planCents',...(Object.hasOwn(s||{},'rateBp')?['rateBp']:[]),...(Object.hasOwn(s||{},'payoutCents')?['payoutCents']:[]),...(Object.hasOwn(s||{},'groups')?['groups']:[])])||Object.hasOwn(s||{},'rateBp')&&(!Array.isArray(s.rateBp)||s.rateBp.length!==3||s.rateBp.some(n=>!Number.isSafeInteger(n)||Math.abs(n)>1000000))||Object.hasOwn(s||{},'payoutCents')&&(!Number.isSafeInteger(s.payoutCents)||Math.abs(s.payoutCents)>1e14)||Object.hasOwn(s||{},'groups')&&(!Array.isArray(s.groups)||s.groups.length<1||s.groups.length>60||s.groups.some((g,i)=>!exact(g,['name','valueCents','netCents','shadowCents',...(Object.hasOwn(g||{},'payoutCents')?['payoutCents']:[]),...(Object.hasOwn(g||{},'holdings')?['holdings']:[])])||typeof g.name!=='string'||!g.name||g.name.length>80||i>0&&g.name<=s.groups[i-1].name||![g.valueCents,g.netCents,g.shadowCents].every(whole)||Object.hasOwn(g,'payoutCents')!==Object.hasOwn(s.groups[0],'payoutCents')||Object.hasOwn(g,'payoutCents')&&!whole(g.payoutCents))||Object.hasOwn(s.groups[0]||{},'payoutCents')&&s.groups.reduce((n,g)=>n+g.payoutCents,0)!==s.payoutCents||s.groups.reduce((n,g)=>n+g.valueCents,0)!==s.valueCents||s.groups.reduce((n,g)=>n+g.netCents,0)!==s.netCents||Math.abs(s.groups.reduce((n,g)=>n+g.shadowCents,0)-s.shadowCents)>s.groups.length+1)||s.account!=='IB-HK'||!accounts.has(s.account)||!cents(s.valueCents)||![s.netCents,s.shadowCents,s.planCents].every(whole))fail();
        }
        // gap-holdings:v1 — every group opened into its holdings, or none: the holdings add up to their group.
        if(a.accountShadow&&Object.hasOwn(a.accountShadow,'groups')){
          const G=a.accountShadow.groups,whole=n=>Number.isSafeInteger(n)&&Math.abs(n)<=1e14,paid=Object.hasOwn(G[0],'payoutCents');
          for(const g of G){
            if(Object.hasOwn(g,'holdings')!==Object.hasOwn(G[0],'holdings'))fail();
            if(!Object.hasOwn(g,'holdings'))continue;
            const L=g.holdings;
            if(!Array.isArray(L)||L.length<1||L.length>200||L.some((h,i)=>!exact(h,['name','valueCents','netCents','shadowCents',...(paid?['payoutCents']:[])])||typeof h.name!=='string'||!h.name||h.name.length>40||i>0&&h.name<=L[i-1].name||![h.valueCents,h.netCents,h.shadowCents].every(whole)||paid&&!whole(h.payoutCents))
              ||L.reduce((n,h)=>n+h.valueCents,0)!==g.valueCents||L.reduce((n,h)=>n+h.netCents,0)!==g.netCents||paid&&L.reduce((n,h)=>n+h.payoutCents,0)!==g.payoutCents||Math.abs(L.reduce((n,h)=>n+h.shadowCents,0)-g.shadowCents)>L.length+1)fail();
          }
        }
        // rate:v1 — the accounts together: present exactly when there are further accounts, and equal to their amounts added.
        // (A snapshot published before rate:v1 has the further accounts without the sum, and must still be read: the sum is
        // optional beside them, and never present without them.)
        if(Object.hasOwn(a,'accountShadowSum')&&!Object.hasOwn(a,'accountShadows'))fail();
        if(Object.hasOwn(a,'accountShadowSum')){
          const t=a.accountShadowSum,all=[a.accountShadow,...(Array.isArray(a.accountShadows)?a.accountShadows:[])];
          if(!exact(t,['valueCents','netCents','shadowCents','planCents',...(Object.hasOwn(t||{},'payoutCents')?['payoutCents']:[]),...(Object.hasOwn(t||{},'rateBp')?['rateBp']:[])])||all.some(x=>Object.hasOwn(x||{},'payoutCents')!==Object.hasOwn(t||{},'payoutCents'))||Object.hasOwn(t,'rateBp')&&(!Array.isArray(t.rateBp)||t.rateBp.length!==3||t.rateBp.some(n=>!Number.isSafeInteger(n)||Math.abs(n)>1000000))
            ||['valueCents','netCents','shadowCents','planCents',...(Object.hasOwn(t,'payoutCents')?['payoutCents']:[])].some(k=>!Number.isSafeInteger(t[k])||t[k]!==all.reduce((n,x)=>n+(x?.[k]??NaN),0)))fail();
        }
        // account-shadow-apart:v1 — accounts shown apart, the same four amounts each, in a fixed order. Optional, and only beside the first.
        if(Object.hasOwn(a,'accountShadowsApart')){
          const APART=['NOAH-HK','NOAH-US'],list=a.accountShadowsApart,whole=n=>Number.isSafeInteger(n)&&Math.abs(n)<=1e14;
          if(!Object.hasOwn(a,'accountShadow')||!Array.isArray(list)||list.length<1||list.length>APART.length)fail();
          for(const [i,s]of list.entries())if(!exact(s,['account','valueCents','netCents','shadowCents','planCents',...(Object.hasOwn(s||{},'rateBp')?['rateBp']:[]),...(Object.hasOwn(s||{},'payoutCents')?['payoutCents']:[])])||Object.hasOwn(s||{},'rateBp')&&(!Array.isArray(s.rateBp)||s.rateBp.length!==3||s.rateBp.some(n=>!Number.isSafeInteger(n)||Math.abs(n)>1000000))||Object.hasOwn(s||{},'payoutCents')&&(!Number.isSafeInteger(s.payoutCents)||Math.abs(s.payoutCents)>1e14)||!APART.includes(s.account)||i>0&&APART.indexOf(s.account)<=APART.indexOf(list[i-1].account)||!accounts.has(s.account)||!cents(s.valueCents)||![s.netCents,s.shadowCents,s.planCents].every(whole))fail();
        }
        // risk-monthly:v1 — four measures for each scope's three lines. Optional, and only beside the first account's reading.
        if(Object.hasOwn(a,'risk')){
          const r=a.risk,NAMES=['IB-HK','ANTARCTICA','UBS','合计'],whole=Number.isSafeInteger;
          if(!Object.hasOwn(a,'accountShadow')||!exact(r,['from','to','months','riskFreeBp','scopes'])||!date(r.from)||!date(r.to)||r.from>=r.to||r.to>=c.asOf||!whole(r.months)||r.months<13||r.months>240||r.riskFreeBp!==400||!Array.isArray(r.scopes)||r.scopes.length<1||r.scopes.length>NAMES.length)fail();
          for(const [i,sc]of r.scopes.entries()){
            if(!exact(sc,['name','months','rows'])||!whole(sc.months)||sc.months<13||sc.months>r.months||!NAMES.includes(sc.name)||i>0&&NAMES.indexOf(sc.name)<=NAMES.indexOf(r.scopes[i-1].name)||sc.name!=='合计'&&!accounts.has(sc.name)||!Array.isArray(sc.rows)||sc.rows.length!==3)fail();
            for(const row of sc.rows)if(!exact(row,['volBp','sharpeCenti','drawdownBp','worstBp',...(Object.hasOwn(row||{},'autoCenti')?['autoCenti']:[]),...(Object.hasOwn(row||{},'quarterSharpeCenti')?['quarterSharpeCenti']:[]),...(Object.hasOwn(row||{},'returnBp')?['returnBp']:[])])||!Object.values(row).every(whole)||Object.hasOwn(row,'returnBp')&&Math.abs(row.returnBp)>1000000||Object.hasOwn(row,'autoCenti')&&Math.abs(row.autoCenti)>100||Object.hasOwn(row,'quarterSharpeCenti')&&Math.abs(row.quarterSharpeCenti)>100000||row.volBp<0||row.volBp>1000000||Math.abs(row.sharpeCenti)>100000||row.drawdownBp<0||row.drawdownBp>10000||Math.abs(row.worstBp)>1000000)fail();
          }
        }
        // fund-compare:v1 — each hedge and evergreen fund's yearly rate beside the benchmark's and the planned mix's over the same
        // days, sold funds included. Optional: an earlier snapshot has none.
        // redeem-paid:v1 — the funds' recent sales and the day each reached cash, where it did. Optional.
        if(Object.hasOwn(a,'redeemPaid')){const p=a.redeemPaid;if(!exact(p,['items'])||!Array.isArray(p.items)||p.items.length<1||p.items.length>200||!p.items.every(x=>exact(x,['category','account','securityCode','trade','cents','paid'])&&['对冲基金','常青基金'].includes(x.category)&&accounts.has(x.account)&&typeof x.securityCode==='string'&&x.securityCode.trim()!==''&&x.securityCode.length<=300&&date(x.trade)&&x.trade<=c.asOf&&Number.isSafeInteger(x.cents)&&x.cents>0&&x.cents<=1e14&&(x.paid===null||date(x.paid)&&x.paid>=x.trade&&x.paid<=c.asOf)))fail();}
        if(Object.hasOwn(a,'fundCompare')){
          const whole=n=>Number.isSafeInteger(n)&&Math.abs(n)<=1000000,three=r=>Array.isArray(r)&&r.length===3&&r.every(whole),NAMES=['对冲基金','常青基金'],SWING=['volBp','spyVolBp','worstBp','spyWorstBp','stepMonths'],f=a.fundCompare;
          if(!exact(f,['classes'])||!Array.isArray(f.classes)||f.classes.length<1||f.classes.length>NAMES.length)fail();
          for(const [i,k]of f.classes.entries()){
            const groups=['all','held','sold'].filter(g=>Object.hasOwn(k||{},g));
            if(Object.hasOwn(k||{},'trend')){const t=k.trend;if(!exact(t,['days','gapCents','netCents'])||!Array.isArray(t.days)||t.days.length<3||t.days.length>400||!t.days.every((x,j)=>date(x)&&x<=c.asOf&&(j===0||x>t.days[j-1]))||![t.gapCents,t.netCents].every(list=>Array.isArray(list)&&list.length===t.days.length&&list.every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=1e14)))fail();}
            if(!exact(k,['name','items',...groups,...(Object.hasOwn(k||{},'trend')?['trend']:[])])||!groups.includes('all')||!NAMES.includes(k.name)||i>0&&NAMES.indexOf(k.name)<=NAMES.indexOf(f.classes[i-1].name)||!Array.isArray(k.items)||k.items.length<1||k.items.length>400)fail();
            for(const x of k.items)if(!exact(x,['held','account','name','securityCode','from','to',...(Object.hasOwn(x||{},'rateBp')?['rateBp']:[]),...(Object.hasOwn(x||{},'betaCenti')||Object.hasOwn(x||{},'betaMonths')?['betaCenti','betaMonths']:[]),...(['drawBp','downMonths','priceMonths'].some(n=>Object.hasOwn(x||{},n))?['drawBp','downMonths','priceMonths']:[]),...(Object.hasOwn(x||{},'spyDrawBp')?['spyDrawBp']:[]),...(SWING.some(n=>Object.hasOwn(x||{},n))?SWING:[]),...(['downCapturePct','spyDownMonths'].some(n=>Object.hasOwn(x||{},n))?['downCapturePct','spyDownMonths']:[]),...(Object.hasOwn(x||{},'valueCents')||Object.hasOwn(x||{},'estCents')?['valueCents','estCents']:[]),...(['inCents','outCents','gapCents'].some(n=>Object.hasOwn(x||{},n))?['inCents','outCents','gapCents']:[])])||typeof x.held!=='boolean'||Object.hasOwn(x,'gapCents')&&(x.held!==false||![x.inCents,x.outCents,x.gapCents].every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=1e14)||x.inCents<1||x.outCents<0)||Object.hasOwn(x,'estCents')&&(x.held!==true||![x.valueCents,x.estCents].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1e14)||x.valueCents<1)||!accounts.has(x.account)||![x.name,x.securityCode].every(v=>text(v)&&v.length<=300)||!date(x.from)||!date(x.to)||x.from>x.to||x.to>c.asOf||Object.hasOwn(x,'rateBp')&&!three(x.rateBp)
              ||Object.hasOwn(x,'betaCenti')&&(!Number.isSafeInteger(x.betaCenti)||Math.abs(x.betaCenti)>1000||!Number.isSafeInteger(x.betaMonths)||x.betaMonths<12||x.betaMonths>400)
              ||Object.hasOwn(x,'drawBp')&&(!Number.isSafeInteger(x.drawBp)||x.drawBp>0||x.drawBp<-10000||!Number.isSafeInteger(x.priceMonths)||x.priceMonths<3||x.priceMonths>400||!Number.isSafeInteger(x.downMonths)||x.downMonths<0||x.downMonths>x.priceMonths)
              ||Object.hasOwn(x,'spyDrawBp')&&(!Object.hasOwn(x,'drawBp')||!Number.isSafeInteger(x.spyDrawBp)||x.spyDrawBp>0||x.spyDrawBp<-10000)
              ||Object.hasOwn(x,'volBp')&&(!Object.hasOwn(x,'drawBp')||![x.volBp,x.spyVolBp].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1000000)||![x.worstBp,x.spyWorstBp].every(n=>Number.isSafeInteger(n)&&n>=-10000&&n<=1000000)||!Number.isSafeInteger(x.stepMonths)||x.stepMonths<12||x.stepMonths>x.priceMonths)
              ||Object.hasOwn(x,'downCapturePct')&&(!Object.hasOwn(x,'volBp')||!Number.isSafeInteger(x.downCapturePct)||Math.abs(x.downCapturePct)>100000||!Number.isSafeInteger(x.spyDownMonths)||x.spyDownMonths<4||x.spyDownMonths>x.stepMonths))fail();
            for(const g of groups){
              const p=k[g],n=k.items.filter(x=>g==='all'||x.held===(g==='held')).length;
              if(!exact(p,['count','rateBp',...(Object.hasOwn(p||{},'betaCenti')?['betaCenti']:[])])||p.count!==n||n<1||!three(p.rateBp)||Object.hasOwn(p,'betaCenti')&&(!Number.isSafeInteger(p.betaCenti)||Math.abs(p.betaCenti)>1000))fail();
            }
          }
        }
        // plan-mix:2026-12 — says which mix the planned amounts were worked out with; absent, the mix before it.
        if(Object.hasOwn(a,'planMix')&&a.planMix!=='2026-12')fail();
        // plan-rebalance:v1 — says the planned mix was put back to its parts each new year; absent, it was bought and held.
        if(Object.hasOwn(a,'planRebalance')&&a.planRebalance!=='yearly')fail();
        // account-shadow-more:v1 — further accounts, the same four amounts each, in a fixed order. Optional, and only beside the first.
        if(Object.hasOwn(a,'accountShadows')){
          const MORE=['ANTARCTICA','UBS'],list=a.accountShadows,whole=n=>Number.isSafeInteger(n)&&Math.abs(n)<=1e14;
          if(!Object.hasOwn(a,'accountShadow')||!Array.isArray(list)||list.length<1||list.length>MORE.length)fail();
          for(const [i,s]of list.entries())if(!exact(s,['account','valueCents','netCents','shadowCents','planCents',...(Object.hasOwn(s||{},'rateBp')?['rateBp']:[]),...(Object.hasOwn(s||{},'payoutCents')?['payoutCents']:[])])||Object.hasOwn(s||{},'rateBp')&&(!Array.isArray(s.rateBp)||s.rateBp.length!==3||s.rateBp.some(n=>!Number.isSafeInteger(n)||Math.abs(n)>1000000))||Object.hasOwn(s||{},'payoutCents')&&(!Number.isSafeInteger(s.payoutCents)||Math.abs(s.payoutCents)>1e14)||!MORE.includes(s.account)||i>0&&MORE.indexOf(s.account)<=MORE.indexOf(list[i-1].account)||!accounts.has(s.account)||!cents(s.valueCents)||![s.netCents,s.shadowCents,s.planCents].every(whole))fail();
        }
        // plan-track:v1 — one account's own index line beside the benchmark and the planned mix, as growth over one or two windows. Optional.
        if(Object.hasOwn(a,'planTrack')){
          const t=a.planTrack,ppm=n=>Number.isSafeInteger(n)&&n>=1&&n<=1000000000;
          if(!exact(t,['account','windows'])||t.account!=='IB-HK'||!Array.isArray(t.windows)||t.windows.length<1||t.windows.length>2
            ||t.windows.some((w,i)=>!exact(w,['from','accountPpm','benchmarkPpm','planPpm'])||!date(w.from)||w.from>=c.asOf||i>0&&w.from<=t.windows[i-1].from||![w.accountPpm,w.benchmarkPpm,w.planPpm].every(ppm)))fail();
        }
        // month-end:v1 — the six totals as they stood at the last day of the previous month. Optional: an earlier snapshot has none.
        if(Object.hasOwn(a,'monthEnd')){
          const e=a.monthEnd,next=d=>new Date(Date.parse(d+'T00:00:00Z')+86400000).toISOString().slice(0,10);
          if(!exact(e,['asOf','totalCents','valueCents',...(Object.hasOwn(e||{},'returns')?['returns']:[])])||!date(e.asOf)||e.asOf>=c.asOf||next(e.asOf)!==c.asOf.slice(0,7)+'-01'||!cents(e.totalCents)||e.totalCents<=0||!Array.isArray(e.valueCents)||e.valueCents.length!==6
            ||e.valueCents.some((v,i)=>!cents(i===4?Math.abs(v):v))||e.valueCents.reduce((n,v)=>n+v,0)!==e.totalCents)fail();
          // month-end-returns:v1 — each class's two returns at that day as the provider states them; a class may have neither.
          if(Object.hasOwn(e,'returns')){
            const r=e.returns,pct=v=>v===null||typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=1000000;
            if(!exact(r,['allStart','allAnnualised','oneYearAnnualised','classes'])||!date(r.allStart)||r.allStart>e.asOf||typeof r.allAnnualised!=='boolean'||typeof r.oneYearAnnualised!=='boolean'
              ||!Array.isArray(r.classes)||r.classes.length!==6||r.classes.some(x=>!exact(x,['all','oneYear'])||!pct(x.all)||!pct(x.oneYear)))fail();
          }
        }
        for(const [i,g]of a.groups.entries()){
          const loan=i===4&&g!==null&&typeof g==='object'&&Object.hasOwn(g,'borrowedCents');
          if(loan&&!(Number.isSafeInteger(g.borrowedCents)&&g.borrowedCents<0&&cents(g.valueCents-g.borrowedCents)))fail();
          const lev=(i===3||i===5)&&g!==null&&typeof g==='object'&&Object.hasOwn(g,'leveragedExtraCents');
          if(lev&&!(Number.isSafeInteger(g.leveragedExtraCents)&&g.leveragedExtraCents>0&&g.leveragedExtraCents<=2*g.valueCents))fail();
          if(!exact(g,['name','valueCents','targetPct','accounts',...(loan?['borrowedCents']:[]),...(lev?['leveragedExtraCents']:[])])||g.name!==labels[i]||g.targetPct!==targets[i]||!cents(i===4?Math.abs(g.valueCents):g.valueCents)||!Array.isArray(g.accounts)||g.accounts.length>accounts.size)fail();
          const seen=new Set();let total=0,prior=Infinity;
          for(const r of g.accounts){if(!exact(r,['name','valueCents'])||!accounts.has(r.name)||seen.has(r.name)||!cents(Math.abs(r.valueCents))||r.valueCents>prior)fail();seen.add(r.name);total+=r.valueCents;prior=r.valueCents;}
          if(!Number.isSafeInteger(total)||total!==g.valueCents||i<3&&g.valueCents!==Math.round(c.classes[i].totalValueUSD*100))fail();
        }
        if(a.groups.reduce((n,g)=>n+g.valueCents,0)!==a.totalCents||a.groups.slice(3).reduce((n,g)=>n+g.valueCents,0)!==Math.round(c.classes[3].totalValueUSD*100))fail();
      }
      if(Object.hasOwn(c,'fundDistributions')){
        if(!Array.isArray(c.fundDistributions)||c.fundDistributions.length!==2)fail();
        const detailed=c.fundDistributions.some(f=>f.groups?.some(g=>Object.hasOwn(g,'holdings'))),sourceRows=new Set(),accounts=new Set(m.exposure.summary.accounts);
        const sourceText=s=>typeof s==='string'&&s.length>0&&s.length<=1000&&!/[\u0000-\u001f\u007f]/.test(s);
        for(const [i,f]of c.fundDistributions.entries()){
          if(!exact(f,['name','totalCents','groups'])||f.name!==['常青基金','对冲基金'][i]||!cents(f.totalCents)||f.totalCents!==Math.round(c.classes.find(g=>g.name===f.name).totalValueUSD*100)||!Array.isArray(f.groups)||f.groups.length>5000)fail();
          const seen=new Set();let total=0,prior=Infinity;
          for(const g of f.groups){
            if(!exact(g,['name','valueCents',...(detailed?['holdings']:[])])||!text(g.name)||seen.has(g.name)||!cents(g.valueCents)||g.valueCents>prior)fail();seen.add(g.name);total+=g.valueCents;prior=g.valueCents;
            if(detailed){
              if(!Array.isArray(g.holdings)||g.holdings.length>5000)fail();let held=0,previous=Infinity;
              for(const h of g.holdings){
                // shadow:v1 — a fund may carry what its own buys and sells would be worth in the fixed benchmark. Optional, and it may be below zero.
                if(Object.hasOwn(h||{},'shadowCents')&&!(Number.isSafeInteger(h.shadowCents)&&Math.abs(h.shadowCents)<=1e14))fail();
                // shadow-plan:v1 — and, only beside it, the same against the owner's planned stock mix.
                if(Object.hasOwn(h||{},'planCents')&&!(Object.hasOwn(h,'shadowCents')&&Number.isSafeInteger(h.planCents)&&Math.abs(h.planCents)<=1e14))fail();
                // shadow-scope:v1 — and, only beside it, the day the fund's own value was last priced.
                if(Object.hasOwn(h||{},'pricedOn')&&!(Object.hasOwn(h,'shadowCents')&&date(h.pricedOn)&&h.pricedOn<=c.asOf))fail();
                // nav-priced:v1 — and how many units the row is. Optional: a snapshot made before this has none.
                if(Object.hasOwn(h||{},'units')&&!(typeof h.units==='number'&&Number.isFinite(h.units)&&h.units>0&&h.units<=1e12))fail();
                if(!exact(h,['sourceRow','account','name','securityCode','market','valueCents',...(Object.hasOwn(h||{},'shadowCents')?['shadowCents']:[]),...(Object.hasOwn(h||{},'planCents')?['planCents']:[]),...(Object.hasOwn(h||{},'pricedOn')?['pricedOn']:[]),...(Object.hasOwn(h||{},'units')?['units']:[])])||!Number.isSafeInteger(h.sourceRow)||h.sourceRow<1||sourceRows.has(h.sourceRow)||!accounts.has(h.account)||![h.name,h.securityCode,h.market].every(sourceText)||!cents(h.valueCents)||h.valueCents>previous)fail();
                sourceRows.add(h.sourceRow);held+=h.valueCents;previous=h.valueCents;
              }
              if(!Number.isSafeInteger(held)||held!==g.valueCents)fail();
            }
          }
          if(!Number.isSafeInteger(total)||total!==f.totalCents)fail();
        }
      }
    }else if(m.exposure.schema==='xuan.sharesight-exposure-ranked.v2'||['official-workbooks','official-api'].includes(m.book?.browserEvidence?.transport))fail();
    if(Object.hasOwn(m,'performance')){
      const apiBook=m.book?.browserEvidence?.transport==='official-api';
      if(!official||m.performance.asOf!==m.sourceDates.performance||m.performance.asOf>m.report.targetDate||apiBook!==(m.performance.transport==='official-api'))fail();
      const checked=topTargets=>returnsCore.build(m.performance,{expectedAccounts:m.exposure.summary.accounts.map(x=>x.replaceAll('&amp;','&')),expectedAsOf:m.sourceDates.performance,...(topTargets?{topTargets}:{})});
      if(m.companyExposure||apiBook)returnsCore.acceptTop(m.exposure,m.companyExposure?companyCore.validate(m.companyExposure,m.exposure,m.book?.sourceSha256).top:null,m.performance.topHoldings?.targets,checked);else checked(null);
    }
    const scope=await digest(m.exposure.summary.accounts.map(x=>x.replaceAll('&amp;','&')).sort());
    if(scope!==exposureCore.ALL_TOGETHER_SCOPE_SHA256)fail();
    if(m.book!==null){
      const b=m.book,browser=Object.hasOwn(b,'browserEvidence');if(!exact(b,['source','asOf','retrievedAt','sourceSha256','ibCashCents','noahCashCents','allocation','holdings',...(browser?['browserEvidence']:[])])||b.source!=='Sharesight'||!date(b.asOf)||!instant(b.retrievedAt)||b.asOf>p.targetDate||Date.parse(b.retrievedAt)>Date.parse(p.generatedAt)||!/^[a-f0-9]{64}$/.test(b.sourceSha256))fail();
      if(![b.ibCashCents,b.noahCashCents].every(v=>v===null||cents(v)))fail();
      if(b.allocation!==null){const a=b.allocation;if(!exact(a,['totalCents','categories','usscCents','cashLike'])||!cents(a.totalCents)||a.totalCents<=0||!cents(a.usscCents)||!Array.isArray(a.categories)||a.categories.length!==4||!Array.isArray(a.cashLike))fail();
        const labels=['美国底仓','美国科技','非美发达','新兴市场'],targets=[45,20,23,12];
        if(a.categories.some((c,i)=>!exact(c,['label','valueCents','targetPct'])||c.label!==labels[i]||c.targetPct!==targets[i]||!cents(c.valueCents))||a.categories.reduce((s,c)=>s+c.valueCents,0)!==a.totalCents||a.usscCents>a.categories[0].valueCents)fail();
        if(a.cashLike.some(c=>!exact(c,['symbol','valueCents'])||!['VGSH','VGIT','TLT'].includes(c.symbol)||!cents(c.valueCents))||new Set(a.cashLike.map(c=>c.symbol)).size!==a.cashLike.length)fail();
      }
      if(b.holdings!==null&&(!Array.isArray(b.holdings)||b.holdings.length>5000||b.holdings.some(h=>!exact(h,['name','symbol','valueCents','category',...(browser?['market','quantity','valueBasis','nameBasis']:[])])||!text(h.name)||!text(h.symbol)||!text(h.category)||!cents(h.valueCents)||browser&&(!text(h.market)||!(h.quantity===null||Number.isFinite(h.quantity)&&h.quantity>=0)||!(b.browserEvidence?.transport==='official-api'?['api-report-value']:['preserved-browser-source','same-export-underlying-plus-residual']).includes(h.valueBasis)||!['source-code-only','source-name'].includes(h.nameBasis)))))fail();
      if(browser&&official&&b.browserEvidence?.transport==='official-api'){
        // A Sharesight API source: its own transport, time basis and verified
        // label, no file mtime or Library version, and never the workbook's.
        const e=b.browserEvidence,verified=e.integrity==='verified-original-api-association';
        if(!exact(e,['transport','observedAtBasis','classificationCapturedAt','reportTotalDeltaCents','fullSourceBytes','fullSourceSha256','transferStatus','limitations','integrity',...(verified?['associationId','managerScopeId','migrationPending','classificationDeltaCents','exposureDeltaCents']:[])])||e.observedAtBasis!=='api-response-received'||!instant(e.classificationCapturedAt)||e.classificationCapturedAt!==b.retrievedAt||e.classificationCapturedAt!==m.exposure.retrievedAt||Date.parse(e.classificationCapturedAt)>Date.parse(p.generatedAt)||!Number.isSafeInteger(e.reportTotalDeltaCents)||Math.abs(e.reportTotalDeltaCents)>100||!['declared-not-verified-on-this-device','verified-original-api-association'].includes(e.integrity)||e.fullSourceSha256!==b.sourceSha256||!Number.isSafeInteger(e.fullSourceBytes)||e.fullSourceBytes<1||e.fullSourceBytes>5*1024*1024||!text(e.transferStatus)||!Array.isArray(e.limitations)||!e.limitations.every(text)||!Object.hasOwn(m.exposure.summary,'sourceReportSHA256')||Object.hasOwn(m,'companyExposure')||verified&&(!/^[a-f0-9]{64}$/.test(e.associationId)||!/^[a-f0-9]{64}$/.test(e.managerScopeId)||e.migrationPending!==false||e.classificationDeltaCents!==0||e.exposureDeltaCents!==0))fail();
      }else if(browser&&official){
        const e=b.browserEvidence,verified=e.integrity==='verified-original-library-association';
        if(!exact(e,['transport','observedAtBasis','classificationCapturedAt','exposureCapturedAt','downloadCompletedAt','fullSourceBytes','fullSourceSha256','transferStatus','limitations','integrity',...(verified?['associationId','managerScopeId','sourceVersion','migrationPending','classificationDeltaCents','exposureDeltaCents']:[])])||e.transport!=='official-workbooks'||e.observedAtBasis!=='original-download-file-mtime'||e.downloadCompletedAt!==null||![e.classificationCapturedAt,e.exposureCapturedAt].every(instant)||e.classificationCapturedAt!==b.retrievedAt||e.exposureCapturedAt!==m.exposure.retrievedAt||[e.classificationCapturedAt,e.exposureCapturedAt].some(s=>Date.parse(s)>Date.parse(p.generatedAt))||!['declared-not-verified-on-this-device','verified-original-library-association'].includes(e.integrity)||e.fullSourceSha256!==b.sourceSha256||!Number.isSafeInteger(e.fullSourceBytes)||e.fullSourceBytes<1||e.fullSourceBytes>5*1024*1024||!text(e.transferStatus)||!Array.isArray(e.limitations)||!e.limitations.every(text)||verified&&(!/^[a-f0-9]{64}$/.test(e.associationId)||!/^[a-f0-9]{64}$/.test(e.managerScopeId)||!Number.isSafeInteger(e.sourceVersion)||e.sourceVersion<0||typeof e.migrationPending!=='boolean'||![e.classificationDeltaCents,e.exposureDeltaCents].every(Number.isSafeInteger)))fail();
      }else if(browser){const e=b.browserEvidence,verified=e.integrity==='verified-original-library-association',time=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(s)&&Number.isFinite(Date.parse(s));
        if(!exact(e,['transport','observedAtBasis','exportCreatedAt','exportLastWrittenAt','classificationSavedAt','fullSourceBytes','fullSourceSha256','transferStatus','limitations','integrity',...(verified?['associationId','managerScopeId','sourceVersion','migrationPending','classificationDeltaCents','exposureDeltaCents']:[])])||e.transport!=='browser-export-and-ui'||e.observedAtBasis!=='original-export-download-time'||!['declared-not-verified-on-this-device','verified-original-library-association'].includes(e.integrity)||verified&&(!/^[a-f0-9]{64}$/.test(e.associationId)||!/^[a-f0-9]{64}$/.test(e.managerScopeId)||!Number.isSafeInteger(e.sourceVersion)||e.sourceVersion<0||typeof e.migrationPending!=='boolean'||![e.classificationDeltaCents,e.exposureDeltaCents].every(Number.isSafeInteger))||e.fullSourceSha256!==b.sourceSha256||!Number.isSafeInteger(e.fullSourceBytes)||e.fullSourceBytes<1||e.fullSourceBytes>5*1024*1024||![e.exportCreatedAt,e.exportLastWrittenAt,e.classificationSavedAt].every(time)||[e.exportCreatedAt,e.exportLastWrittenAt,e.classificationSavedAt].some(s=>Date.parse(s)>Date.parse(p.generatedAt))||!text(e.transferStatus)||!Array.isArray(e.limitations)||e.limitations.length>50||!e.limitations.every(text))fail();
      }
    }
    if(Object.hasOwn(m,'companyExposure')){
      if(m.book?.browserEvidence?.integrity!=='verified-original-library-association')fail();
      companyCore.validate(m.companyExposure,m.exposure,m.book.sourceSha256);
    }
    return structuredClone(m);
  }
  function validateBinding(b,model){
    if(!exact(b,['schema','revision','previousCipherSha256','feeReceiptId','feeAsOf','sourceDate'])||b.schema!=='fee-console.ratio-binding.v1'||!/^[-a-f0-9]{36}$/.test(b.revision)||!(b.previousCipherSha256===null||/^[a-f0-9]{64}$/.test(b.previousCipherSha256))||!(b.feeReceiptId===null||/^[a-f0-9]{64}$/.test(b.feeReceiptId))||!date(b.feeAsOf)||!date(b.sourceDate))fail();
    if(model&&(b.sourceDate!==model.report.targetDate||b.feeAsOf!==(model.report.feeAccountingThrough||model.report.targetDate)))fail();
    return b;
  }
  async function publication(envelope,model){
    validateBinding(envelope.binding,model);
    return {schema:'fee-console.ratio-publication.v1',binding:structuredClone(envelope.binding),scopeId:envelope.scopeId,recipientId:envelope.recipientId,cipherSha256:await digest(envelope),generatedAt:model.report.generatedAt};
  }
  async function validatePublication(envelope,p,fee,watermark=null){
    if(!exact(p,['schema','binding','scopeId','recipientId','cipherSha256','generatedAt'])||p.schema!=='fee-console.ratio-publication.v1'||!instant(p.generatedAt)||!fee||p.binding.feeReceiptId!==fee.receiptId||p.binding.feeAsOf!==fee.asOf||p.binding.sourceDate>fee.asOf)fail();
    validateBinding(p.binding);
    if(canonical(p.binding)!==canonical(envelope.binding)||p.scopeId!==envelope.scopeId||p.recipientId!==envelope.recipientId||await digest(envelope)!==p.cipherSha256)fail();
    if(watermark){
      if(!exact(watermark,['sourceDate','feeAsOf','generatedAt','revision','cipherSha256'])||!date(watermark.sourceDate)||!date(watermark.feeAsOf)||!instant(watermark.generatedAt)||!/^[a-f0-9]{64}$/.test(watermark.cipherSha256))fail();
      if(p.binding.sourceDate<watermark.sourceDate||p.binding.feeAsOf<watermark.feeAsOf||p.generatedAt<watermark.generatedAt||(p.generatedAt===watermark.generatedAt&&p.cipherSha256!==watermark.cipherSha256))fail();
    }
    return {sourceDate:p.binding.sourceDate,feeAsOf:p.binding.feeAsOf,generatedAt:p.generatedAt,revision:p.binding.revision,cipherSha256:p.cipherSha256};
  }
  async function seal(model,recipient,binding=null){
    const m=await validateModel(model),r=await validateRecipient(recipient),pair=await cryptoImpl.subtle.generateKey({name:'X25519'},false,['deriveBits']);
    if(['verified-original-library-association','verified-original-api-association'].includes(m.book?.browserEvidence?.integrity)&&m.book.browserEvidence.managerScopeId!==r.scopeId)fail();
    binding=validateBinding(binding||{schema:'fee-console.ratio-binding.v1',revision:cryptoImpl.randomUUID(),previousCipherSha256:null,feeReceiptId:null,feeAsOf:m.report.feeAccountingThrough||m.report.targetDate,sourceDate:m.report.targetDate},m);
    const salt=cryptoImpl.getRandomValues(new Uint8Array(32)),iv=cryptoImpl.getRandomValues(new Uint8Array(12));
    const context={schema:ENVELOPE,binding:structuredClone(binding),algorithm:r.algorithm,scopeId:r.scopeId,recipientId:r.recipientId,ephemeralPublicKey:encode(new Uint8Array(await cryptoImpl.subtle.exportKey('raw',pair.publicKey))),salt:encode(salt)};
    const pub=await cryptoImpl.subtle.importKey('raw',decode(r.publicKey),{name:'X25519'},false,[]),key=await contentKey(pair.privateKey,pub,salt,context),aad=bytes(canonical(context)),plain=bytes(canonical(m));
    try{const ciphertext=new Uint8Array(await cryptoImpl.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,plain));const check=new Uint8Array(await cryptoImpl.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad},key,ciphertext));if(hex(check)!==hex(plain))fail();check.fill(0);return {...context,iv:encode(iv),ciphertext:encode(ciphertext)};}finally{plain.fill(0);}
  }
  async function open(envelope,manager){
    try{
      if(!exact(envelope,['schema','algorithm','scopeId','recipientId','ephemeralPublicKey','salt','iv','ciphertext','binding'])||envelope.schema!==ENVELOPE||envelope.algorithm!=='X25519-HKDF-SHA256-AES256GCM'||envelope.scopeId!==manager.recipient.scopeId||envelope.recipientId!==manager.recipient.recipientId)fail();
      validateBinding(envelope.binding);
      const {iv,ciphertext,...context}=envelope,salt=decode(context.salt),nonce=decode(iv),cipher=decode(ciphertext),pubBytes=decode(context.ephemeralPublicKey);
      if(salt.length!==32||nonce.length!==12||pubBytes.length!==32||cipher.length<16||cipher.length>MAX+16)fail();
      const pub=await cryptoImpl.subtle.importKey('raw',pubBytes,{name:'X25519'},false,[]),key=await contentKey(manager.privateKey,pub,salt,context),plain=new Uint8Array(await cryptoImpl.subtle.decrypt({name:'AES-GCM',iv:nonce,additionalData:bytes(canonical(context))},key,cipher));
      try{const m=await validateModel(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain)));validateBinding(envelope.binding,m);if(['verified-original-library-association','verified-original-api-association'].includes(m.book?.browserEvidence?.integrity)&&m.book.browserEvidence.managerScopeId!==envelope.scopeId)fail();return m;}finally{plain.fill(0);}
    }catch{fail();}
  }
  const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money=n=>n===null?'未取得':'USD '+(n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  // negative-cash-class:v1 (2026-11-28). A loan recorded as negative cash can exceed the cash held, so the cash
  // class alone may total below zero; it is shown with its sign. Every other amount is still refused if negative.
  function preciseUsd(valueCents,signed=false){
    if(!cents(signed?Math.abs(valueCents):valueCents))fail();
    const value=BigInt(Math.abs(valueCents)),label=(valueCents<0?'-':'')+(value/100n).toLocaleString('en-US')+'.'+(value%100n).toString().padStart(2,'0');
    return '<span class="ratio-money-precise">'+label+'</span>';
  }
  // Display-only comparison with an existing target. Allocate the remainder
  // cents in fixed row order; no position, source or executable budget changes.
  function targetGaps(totalCents,rows){
    if(!cents(totalCents)||totalCents===0||!Array.isArray(rows)||!rows.length||rows.some(r=>!cents(Math.abs(r.valueCents))||!Number.isSafeInteger(r.targetPct)||r.targetPct<0||r.targetPct>100)||rows.reduce((n,r)=>n+r.targetPct,0)!==100||rows.reduce((n,r)=>n+BigInt(r.valueCents),0n)!==BigInt(totalCents))return null;
    const total=BigInt(totalCents),targets=rows.map((r,i)=>{const numerator=total*BigInt(r.targetPct);return {i,value:numerator/100n,remainder:numerator%100n};});
    let left=total-targets.reduce((n,t)=>n+t.value,0n);
    for(const t of [...targets].sort((x,y)=>x.remainder===y.remainder?x.i-y.i:x.remainder>y.remainder?-1:1)){if(left===0n)break;t.value++;left--;}
    return targets.map((t,i)=>t.value-BigInt(rows[i].valueCents));
  }
  function targetGap(value,basis){
    if(typeof value!=='bigint')return '<small class="ratio-target-gap" title="目标差额：基数未取得">(—)</small>';
    const abs=value<0n?-value:value,label=(value>0n?'+':value<0n?'-':'')+(abs/100n).toLocaleString('en-US')+'.'+(abs%100n).toString().padStart(2,'0');
    return '<small class="ratio-target-gap" title="'+esc('目标差额（USD）；基数：'+basis)+'" aria-label="'+esc('目标差额 USD '+label)+'">('+label+')</small>';
  }

  function fundHoldingDisplayName(raw,securityCode=''){
    if(typeof raw!=='string')return '';
    const original=raw.trim();
    // Official ranked rows may append [securityCode · market] to distinguish
    // repeated Sharesight names. Only a dated source code is shortened here.
    const afterMonth=(value,allowPrefix=false)=>{
      // Sharesight custom codes may prepend a strategy/platform before the date.
      // Choose the first delimited date marker, then keep the full fund suffix,
      // including internal hyphens, share classes and any later date-like text.
      if(allowPrefix){const marker=value.match(/(?:^|[-–—_:：/\s])(?=(?:19|20)\d{2}(?:[-/.]|年))/);if(!marker)return;value=value.slice(marker.index+marker[0].length);}
      return (value.match(/^(?:19|20)\d{2}[-/.](?:0[1-9]|1[0-2])(?:\s*[-–—_:：/]\s*|\s+)(\S[\s\S]*)$/)?.[1]||value.match(/^(?:19|20)\d{2}年(?:0?[1-9]|1[0-2])月\s*(?:[-–—_:：/]\s*)?(\S[\s\S]*)$/)?.[1])?.trim();
    };
    const sourceProject=typeof securityCode==='string'?afterMonth(securityCode.trim(),true):null;
    if(sourceProject)return sourceProject;
    const knownSuffix=/\s+·\s+(?:OTHER|NASDAQ|NYSE|SWX)$/;
    for(const [open,close] of [['[',']'],['【','】'],['（','）'],['(',')']]){
      if(!original.endsWith(close))continue;
      const start=original.indexOf(open);
      if(start<0)continue;
      const content=original.slice(start+open.length,-close.length).trim();
      if(!afterMonth(content,true))continue;
      const marker=content.lastIndexOf(' · '),generated=open==='['&&start>0&&original[start-1]===' '&&marker>=0;
      const code=generated?content.slice(0,marker):content.replace(knownSuffix,'');
      return afterMonth(code,true)||original;
    }
    const project=afterMonth(original);
    // Without the app's wrapper, preserve unrecognized suffixes and project
    // punctuation. Never split project names on their own digits or hyphens.
    return project?.replace(knownSuffix,'').trim()||original;
  }

  function renderRatioModel(m){
    const view=exposureCore.buildRankedExposureView(m.exposure),classification=m.classificationSummary;
    const performance=m.performance?returnsCore.build(m.performance,{expectedAccounts:m.exposure.summary.accounts.map(x=>x.replaceAll('&amp;','&')),expectedAsOf:m.sourceDates.performance}):null;
    const topScope=performance?.topHoldings?returnsCore.acceptTop(m.exposure,m.companyExposure?companyCore.validate(m.companyExposure,m.exposure,m.book?.sourceSha256).top:null,m.performance.topHoldings.targets,t=>returnsCore.buildTop(m.performance.topHoldings,m.performance,t)):null;
    const topReturns=(category,name)=>returnsCore.renderTop(returnsCore.selectTop(performance,{category,name}));
    const returns=(name,parent=null)=>performance?returnsCore.renderInline(returnsCore.select(performance,{type:parent?'fund-strategy':name==='All Together'?'portfolio':'classification',name,parent})):'';
    // 现金类 is the 防御资产 holdings plus the cash accounts, and the provider reports no return covering both.
    // Owner decision 2026-11-15: when that is so, show the 防御资产 figure it does report, and say what it leaves out.
    // Nothing is derived or combined here.
    // Owner decision 2026-11-15: the row is shown as 现金防御类. Only the label changes; the stored class name stays 现金类.
    const assetLabel=name=>name==='现金类'?'现金防御类':name;
    const compactReturns=name=>{
      if(!performance)return '';
      const shown=item=>Object.values(item.periods).some(p=>Number.isFinite(p?.nativePct));
      const item=returnsCore.select(performance,{type:name==='All Together'?'portfolio':'classification',name,parent:null});
      if(name==='现金类'&&!shown(item)){
        const part=returnsCore.select(performance,{type:'classification',name:'防御资产',parent:null});
        if(shown(part))return returnsCore.renderCompact(part)+'<small class="ratio-return-part-note">不含现金账户</small>';
      }
      return returnsCore.renderCompact(item,{showAmount:name==='All Together',amountCurrency:name!=='All Together'});
    };
    const benchmarkCount=performance?Math.max(0,...Object.values(returnsCore.select(performance,{type:'portfolio',name:'All Together',parent:null}).periods).map(p=>p.benchmarkMemberCount||0)):0;
    const overviewView=classification?{valuationDate:classification.asOf,portfolioTotalUsd:classification.totalValueUSD,groups:classification.classes.map(g=>({category:g.name,totalUsd:g.totalValueUSD}))}:view;
    const delta=overviewView.groups.reduce((n,g)=>n+g.totalUsd,0)-overviewView.portfolioTotalUsd;
    const b=m.book,a=b?.allocation,ib=b?.ibCashCents??null,noah=b?.noahCashCents??null,pool=ib===null||noah===null?null:ib+noah;
    const company=m.companyExposure?companyCore.validate(m.companyExposure,m.exposure,b?.sourceSha256):null;
    const detail=(label,body)=>'<details><summary>'+label+'</summary>'+body+'</details>';
    const gold=classification?'<p class="ratio-gold"><span>黄金（GLD）：'+money(Math.round(classification.gold.valueUSD*100))+'</span><span>占比 '+(classification.gold.valueUSD/classification.totalValueUSD*100).toFixed(2)+'% · '+(classification.gold.secondaryIncluded?'包含在二级市场中':'包含在四类资产合计中')+'</span></p>':'';
    // asset-targets:2026-12 (owner decision 2026-12-25) — hedge and evergreen funds at most 5% each, the cash and defensive
    // class at 5%, and everything else is stock: 85%, with no target of its own for themes. As with the stock classes, the
    // snapshot's own field stays as it was, because every earlier page checks it, and the page shows the targets in force.
    const ASSET_TARGETS={'PE/VC':0,'对冲基金':5,'常青基金':5,'股票市场':85,'现金类':5,'主题投资':0},kept=classification?.assetAllocation;
    const asset=kept?{...kept,groups:kept.groups.map(g=>({...g,targetPct:Object.hasOwn(ASSET_TARGETS,g.name)?ASSET_TARGETS[g.name]:g.targetPct}))}:kept,benchmarkExcluded=classification?.basis==='complete-official-classification-excluding-benchmark-only.v1';
    const commonReturnNotes=(performance?'<details class="ratio-overview-return-notes"><summary>收益说明</summary><ol class="ratio-return-note-list"><li>收益沿用 Sharesight 对应范围的官方原值，含已平仓；不平均百分比、不按当前市值加权重算。收益金额为同一官方合计的美元期间收益，非年化金额。</li><li>仅凭官方证据标注年化、期间收益或未满一年；无标记时未确认年化。— 表示来源或匹配小计缺失，不代表0%。</li>'+(asset?'<li>总资产的“全部”也是年化，按资金加权：钱多的年份分量重，不能和指数涨幅直接比。</li>':'')+'<li>股票前五只显示直接持仓收益，不含 ETF 穿透敞口，也不乘杠杆倍数。各项实际起止日、账户范围及特殊缺项可展开“详情”。</li>'+(benchmarkCount?'<li>总资产收益含 '+benchmarkCount+' 项程序取值模拟基准；'+(benchmarkExcluded?'资产配置已排除它们，口径不同。':'此历史快照的资产总额保留原口径。')+'</li>':'')+'</ol></details>':'');
    const legacyOverview='<section class="card ratio-asset-overview"><h2>四类资产配置总览</h2><p>All Together · 10账户 · USD · 资产分类截至 '+esc(overviewView.valuationDate)+'</p>'+overviewView.groups.map(g=>'<div><strong>'+esc(g.category)+'</strong> · '+money(Math.round(g.totalUsd*100))+' · '+(g.totalUsd/overviewView.portfolioTotalUsd*100).toFixed(2)+'%<div role="meter" aria-label="'+esc(g.category)+'占总资产" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+(g.totalUsd/overviewView.portfolioTotalUsd*100).toFixed(4)+'" style="height:8px;background:#edf0f5;margin:6px 0 12px"><span style="display:block;height:100%;background:#4778b8;width:'+Math.max(0,Math.min(100,g.totalUsd/overviewView.portfolioTotalUsd*100))+'%"></span></div></div>').join('')+gold+'<p>类别合计与总资产舍入差 '+delta.toFixed(2)+' USD，保留原差异。</p>'+commonReturnNotes+'</section>';
    const assetGaps=asset?targetGaps(asset.totalCents,asset.groups):null;
    // cash-borrowed:v1 — the cash class before borrowing, as a second small line; the row itself stays net so the six rows still add up.
    const beforeLoan=g=>Object.hasOwn(g,'borrowedCents')?g.valueCents-g.borrowedCents:null;
    // leverage-exposure:v1 — the class with its leveraged products counted at their multiple, as a second small line; the row itself stays at asset value.
    const withLeverage=g=>Object.hasOwn(g,'leveragedExtraCents')?g.valueCents+g.leveragedExtraCents:null;
    // adjust-row:v1 (owner request 2026-11-29) — each of the two adjusted readings is one full-width line under its class, label once, share and amount together.
    const adjustRow=(label,cents)=>cents===null?'':'<tr class="ratio-adjust-row"><td colspan="3"><span class="ratio-adjust"><span>'+label+'</span>'+(asset.totalCents>0?'<b>'+(cents/asset.totalCents*100).toFixed(2)+'%</b>':'')+'<b>'+(cents/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+'</b></span></td></tr>';
    const assetRows=asset?.groups.map((g,i)=>'<tr><td>'+esc(assetLabel(g.name))+'<small class="ratio-overview-weights">'+(asset.totalCents>0?(g.valueCents/asset.totalCents*100).toFixed(2)+'%':'—')+'／'+g.targetPct+'%</small></td><td>'+preciseUsd(g.valueCents,g.name==='现金类')+targetGap(assetGaps?.[i],'All Together 六类资产总额')+'</td><td>'+compactReturns(g.name)+'</td></tr>'+adjustRow('不含借款',beforeLoan(g))+adjustRow('杠杆折算',withLeverage(g))).join('');
    // month-end:v1 — a second body with the six totals of the previous month end, and a two-way switch the page drives.
    // The latest body stays first, so a reader without the page's script or style still sees the latest figures.
    const monthEnd=asset&&Object.hasOwn(asset,'monthEnd')?asset.monthEnd:null,monthGaps=monthEnd?targetGaps(monthEnd.totalCents,monthEnd.valueCents.map((valueCents,i)=>({valueCents,targetPct:asset.groups[i].targetPct}))):null;
    // month-end-returns:v1 — the same two lines the latest reading shows, as they stood at the month end.
    const monthReturns=monthEnd&&Object.hasOwn(monthEnd,'returns')?monthEnd.returns:null,monthPct=(v,annualised)=>v===null?'<strong>—</strong>':'<strong>'+v.toFixed(2)+'%</strong>'+(annualised?'*':'');
    // The mark follows the latest reading's own rule: a figure is called annualised only where the latest reading, on the
    // evidence it requires, calls the same class and window annualised. The provider's flag alone is not enough.
    const monthMarked=(i,key)=>{
      if(!performance)return false;
      try{
        const name=asset.groups[i].name,shown=item=>Object.values(item.periods).some(p=>Number.isFinite(p?.nativePct));
        let item=returnsCore.select(performance,{type:'classification',name,parent:null});
        if(name==='现金类'&&!shown(item))item=returnsCore.select(performance,{type:'classification',name:'防御资产',parent:null});
        return item.periods[key]?.status==='annualised';
      }catch{return false;}
    };
    const monthReturn=i=>monthReturns?'<div class="ratio-return-compact"><span class="ratio-return-compact-line"><span>全部：</span>'+monthPct(monthReturns.classes[i].all,monthReturns.allAnnualised&&monthMarked(i,'all'))+'</span><span class="ratio-return-compact-line"><span>近一年：</span>'+monthPct(monthReturns.classes[i].oneYear,monthReturns.oneYearAnnualised&&monthMarked(i,'oneYear'))+'</span></div>':'';
    // Owner request 2026-11-29: the note was one long paragraph. It is now a folded list of short numbered points, so the
    // table is followed by one line and the reading opens it when wanted.
    const monthNote=monthReturns?'<details class="ratio-month-end ratio-month-note"><summary>收益率怎么读（5 条）</summary><ol><li>取自 Sharesight 截至 '+esc(monthEnd.asOf)+' 的报表；“全部”自 '+esc(monthReturns.allStart)+' 起。</li><li>带 * 的是年化；不带 * 的，报表未注明是否年化。</li><li>现金防御类不含现金账户。</li><li>基金补录净值后，数字会修正。</li><li>都按资金加权：钱多的时候分量重，不能和指数涨幅直接比。</li></ol></details>':'';
    const monthRows=monthEnd?'<tbody class="ratio-month-end">'+asset.groups.map((g,i)=>'<tr><td>'+esc(assetLabel(g.name))+'<small class="ratio-overview-weights">'+(monthEnd.valueCents[i]/monthEnd.totalCents*100).toFixed(2)+'%／'+g.targetPct+'%</small></td><td>'+preciseUsd(monthEnd.valueCents[i],g.name==='现金类')+targetGap(monthGaps?.[i],'All Together 六类资产总额')+'</td><td>'+monthReturn(i)+'</td></tr>').join('')+'</tbody>':'';
    const monthSwitch=monthEnd?'<div class="ratio-month-switch" role="group" aria-label="显示哪一天的数字"><button type="button" data-ratio-month="1">上月末 '+esc(monthEnd.asOf)+'</button><button type="button" data-ratio-month="0">最新 '+esc(classification.asOf)+'</button></div>':'';
    const monthTotal=monthEnd?'<div class="ratio-total-summary ratio-month-end"><div class="ratio-total-heading"><h3>总资产（USD）· 截至 '+esc(monthEnd.asOf)+'</h3><div class="ratio-total-value">'+preciseUsd(monthEnd.totalCents)+'</div></div></div>':'';
    const assetAccounts=asset?.groups.map(g=>'<section><h3>'+esc(assetLabel(g.name))+'</h3><ul>'+g.accounts.map(r=>'<li><span>'+esc(r.name)+'</span><span>'+money(r.valueCents)+'</span></li>').join('')+'</ul>'+(g.accounts.length?'':'<p>本类暂无持仓。</p>')+'</section>').join('');
    const totalSummary=asset?'<div class="ratio-total-summary"><div class="ratio-total-heading"><h3>总资产（USD）</h3><div class="ratio-total-value">'+preciseUsd(asset.totalCents)+'</div></div>'+(performance?'<div class="ratio-total-returns"><p class="ratio-total-returns-label">收益率 / 收益金额（USD）</p>'+compactReturns('All Together')+'</div>':'')+'</div>':'';
    // pe-exit:v1 (owner request 2026-11-27) — the six classes' own values and reference targets, handed to the page's
    // small calculator of where a PE/VC exit would go. Nothing here is computed; the calculator is display only.
    const exitPlanData=asset&&assetGaps&&asset.groups.some(g=>g.name==='PE/VC'&&g.valueCents>0)?'<div class="ratio-exit-plan" data-exit-rows="'+esc(JSON.stringify(asset.groups.map(g=>[assetLabel(g.name),g.valueCents,g.targetPct])))+'"></div>':'';
    const overview=asset?'<section class="card ratio-asset-overview ratio-six-allocation"><h2>资产配置总览</h2><p>All Together · 10账户 · USD · 资产分类截至 '+esc(classification.asOf)+'</p><p class="ratio-overview-units">分类下方为当前占比／参考目标；市值下方括号为目标差额。</p>'+monthSwitch+'<table class="ratio-overview-table"><thead><tr><th>分类</th><th>市值（USD）</th><th>收益率</th></tr></thead><tbody>'+assetRows+'</tbody>'+monthRows+'</table>'+monthNote+totalSummary+monthTotal+exitPlanData+'<div class="ratio-overview-disclosures">'+commonReturnNotes+'<details class="ratio-asset-notes"><summary>分类、账户与参考目标</summary><p>六类互斥，按同日直接资产市值归类。股票市场仅含美国底仓、美国科技、非美发达、新兴市场；现金防御类为 Cash Accounts 加全部防御资产，主题投资单列。穿透和杠杆敞口不另加总。</p><p>“杠杆折算”把杠杆产品按其每日目标倍数计入后的敞口，仅在持有杠杆产品时显示；它不是资产，不计入六类合计与占比分母，倍数为产品的每日目标，长期持有的实际结果会偏离。</p>'+(benchmarkExcluded?'<p>Citi-HK &amp; 地产四期中的 QQQ／SPY 仅作基准取值，已从投资资产、占比分母及穿透中排除；其他账户的真实持仓保留。</p>':'')+'<p>参考目标合计100%。目标差额＝本模块基数×目标比例−当前市值；尾数美分按最大余数分配。正号表示低于目标，负号表示高于目标；仅作配置比较，未计预算、资本承诺或交易限制。PE/VC目标0%不代表卖出指令。对冲基金和常青基金的目标是上限：低于它时的正号只表示还有多少空间，不是要补足。</p><p>黄金（GLD）：'+money(Math.round(classification.gold.valueUSD*100))+'；已计入所属分类，不另加总。</p>'+assetAccounts+(performance?'<section class="ratio-secondary-return-supplement"><h3>二级市场整体收益</h3><p>此范围含股票、防御和主题投资，不等于上方股票市场子集；现金收益沿用原报表设置。</p>'+returns('二级市场')+'</section><p class="ratio-return-date">收益截至 '+esc(performance.asOf)+'；收益口径见本页统一说明。</p>':'')+'</details></div></section>':legacyOverview;
    // Owner request 2026-11-15: the stock and ETF rankings show the security code, not the company name. The name stays
    // as the hover title and remains the key of the row's return. Two rows with one code are told apart by market.
    const shown=(r,rows,byCode)=>{if(!(byCode&&r.securityCode))return r.name;if(r.label)return r.label;
      // top-merged:v1 (owner request 2026-11-26) — a row that joins different securities names each of them, its own first.
      const codes=[...new Set([r.securityCode,...(r.sourceHoldings||[]).map(h=>h.securityCode)])];
      return codes.length>1?codes.join('＋'):r.securityCode+(rows.filter(x=>x.securityCode===r.securityCode).length>1?' · '+r.market:'');};
    // top-sum:v1 (owner request 2026-11-26) — what the listed rows add up to, and their share of the class.
    const topSum=(rows,g)=>{const c=rows.reduce((n,r)=>n+Math.round(r.valueUsd*100),0);return rows.length&&g.totalUsd>0?'<p class="ratio-top-sum">'+(rows.length===5?'前五':'共 '+rows.length+' 项')+'合计 '+money(c)+' · 占本类 '+(c/Math.round(g.totalUsd*100)*100).toFixed(2)+'%</p>':'';};
    // joined-label:v1 (owner request 2026-11-27) — a joined row that has a name shows it, with its codes on a second line.
    const joinedCodes=(r,byCode)=>byCode&&r.label&&r.sourceHoldings?'<span class="ratio-top-codes">'+esc([...new Set([r.securityCode,...r.sourceHoldings.map(h=>h.securityCode)])].join(' · '))+'</span>':'';
    // merged-row-return:v1 — a merged row's return is its own security's; the row says so and names what is left out.
    const returnScope=(r,byCode,category)=>{const others=byCode&&r.securityCode&&topScope&&!topScope.wholeRows.has(returnsCore.topId({category,name:r.name}))?[...new Set((r.sourceHoldings||[]).map(h=>h.securityCode))].filter(c=>c!==r.securityCode):[];
      return others.length&&performance?.topHoldings?'<span class="ratio-return-scope">下方收益率仅为 '+esc(r.securityCode)+'，不含 '+esc(others.join('、'))+'</span>':'';};
    const table=(rows,category,byCode=false)=>'<table><thead><tr><th>名称</th><th>USD金额</th><th>占总资产／占本类资产</th></tr></thead><tbody>'+rows.map((r,i)=>'<tr><td data-security-code="'+esc(r.securityCode||'')+'"'+(byCode&&r.securityCode?' title="'+esc(r.name)+'"':'')+'>'+(i+1)+'. '+esc(shown(r,rows,byCode))+joinedCodes(r,byCode)+(r.accounts?.length?'<span class="ratio-holding-accounts">'+esc(r.accounts.join(' · '))+'</span>':'')+(r.sourceHoldings?.length>1?'<details><summary>合并持仓 · '+r.sourceHoldings.length+'笔</summary><ul>'+r.sourceHoldings.map(h=>'<li>'+esc(h.securityCode)+' · '+money(Math.round(h.valueUSD*100))+'<span class="ratio-holding-accounts">'+esc(h.account)+'</span></li>').join('')+'</ul></details>':'')+returnScope(r,byCode,category)+topReturns(category,r.name)+'</td><td>'+money(Math.round(r.valueUsd*100))+'</td><td>'+r.portfolioWeightPct.toFixed(2)+'%／'+r.categoryWeightPct.toFixed(2)+'%</td></tr>').join('')+'</tbody></table>';
    // A snapshot whose secondary class is declared 'direct' ranks actually held
    // securities at asset value. Company look-through is rendered for older
    // snapshots only; it never replaces a direct ranking.
    const directSecondary=view.groups[3].directOnly===true;
    const groups=view.groups.map((g,i)=>'<section><h3>'+esc(g.category)+(i===3&&!directSecondary?(company?.top?' · 公司经济敞口前五':' · 原证券口径前五'):i===3&&g.etfTop?' · 股票前五':' · 持仓前五')+'</h3><p>Exposure截至 '+esc(view.valuationDate)+' · 本类资产 '+money(Math.round(g.totalUsd*100))+'</p>'+(i===3&&!directSecondary&&company?.top?companyCore.render(m.companyExposure,m.exposure,b?.sourceSha256,r=>topReturns('二级市场',r.name)):topSum(g.top,g)+table(g.top,g.category,i===3&&directSecondary))+'</section>'+(i===3&&directSecondary&&g.etfTop?'<section><h3>'+esc(g.category)+' · ETF前五</h3><p>Exposure截至 '+esc(view.valuationDate)+' · 本类资产 '+money(Math.round(g.totalUsd*100))+'</p>'+(g.etfTop.length?topSum(g.etfTop,g)+table(g.etfTop,returnsCore.ETF_TOP,true):'<p>本类暂无 ETF 持仓。</p>')+'</section>':'')).join('');
    const companyStatus=directSecondary?'<details class="fold-note"><summary>排名口径（4 条）</summary><ol><li>四类均按实际持有的证券或基金市值排名。</li><li>'+(view.groups[3].etfTop?'二级市场按 Sharesight 资产类型分列股票前五与ETF前五，两者都计入本类资产。':'二级市场前五不含ETF，ETF仍计入本类资产。')+'</li><li>不做ETF穿透、不乘杠杆倍数。</li><li>同一公司的不同股份类别合并为一行，其个股杠杆产品按自身市值并入；CSPX 与 MXUS 合并为一行。</li></ol></details>':company?.top?'<p class="ratio-key-status">公司经济敞口含显式杠杆，比例可能超过100%；不改变总资产、类别资产及管理费。</p>':company?companyCore.render(m.companyExposure,m.exposure,b?.sourceSha256):'<p class="ratio-key-status">旧快照仅有证券前五，未由同份完整原件重算公司排名；不猜测合并后的前五。</p>';
    const exposure='<section class="card sharesight-exposure"><h2>All Together · 四类前五</h2>'+companyStatus+groups+'</section>';
    // stock-plan:v1 (owner decision 2026-12-02) — the stock classes carry no target any more. The owner's plan: keep one broad
    // United States index fund and the funds already held outside the United States, add to and take from neither of the two
    // outside classes, and move what is not an index fund in the two United States classes into that one fund when it suits.
    // So the card shows the United States as one row beside the two outside classes, with shares and no target, and under it
    // what the United States part is made of: the fund itself, the other index funds, and the rest. Which codes are index
    // funds is the owner's naming, kept here as a list; the amounts are the holdings' own. The snapshot keeps its target
    // field as it was, since every earlier page checks it.
    // stock-plan:v2 (owner 2026-12-02, later the same day) — within the United States part only the one fund is added to; the
    // other index funds already held are neither added to nor taken from, like the two outside classes.
    const STOCK_CORE='CSPX',STOCK_INDEX=['MXUS','USSC','EQAC'],STOCK_HOME=['美国底仓','美国科技'],STOCK_KEEP=['非美发达','新兴市场'];
    const stockShare=v=>a.totalCents>0?(v/a.totalCents*100).toFixed(2)+'%':'—',stockCode=h=>String(h.symbol).toUpperCase().split('.')[0];
    const stockLines=a?[{label:'美国',note:'底仓＋科技',valueCents:a.categories.filter(c=>STOCK_HOME.includes(c.label)).reduce((n,c)=>n+c.valueCents,0)},...a.categories.filter(c=>STOCK_KEEP.includes(c.label)).map(c=>({label:c.label,note:'已买 ETF · 不增不减',valueCents:c.valueCents}))]:null;
    const rows=a?stockLines.map(c=>'<tr><td>'+esc(c.label)+'<span class="ratio-stock-ref">'+c.note+'</span></td><td>'+preciseUsd(c.valueCents)+'</td><td>'+stockShare(c.valueCents)+'</td></tr>').join(''):'';
    // What the United States part is made of. Shown only when the holdings are there and add up to the two classes exactly.
    const homeCents=stockLines?stockLines[0].valueCents:0,homeHeld=a&&Array.isArray(b.holdings)?b.holdings.filter(h=>STOCK_HOME.includes(h.category)):null;
    const homeSum=list=>list.reduce((n,h)=>n+h.valueCents,0),homePct=v=>(v/homeCents*100).toFixed(1)+'%',homeUsd=v=>Math.round(v/100).toLocaleString('en-US');
    const homeParts=homeHeld&&homeCents>0&&homeSum(homeHeld)===homeCents?[['core',STOCK_CORE,'只增加这一只',h=>stockCode(h)===STOCK_CORE],['index','其它指数 ETF',null,h=>STOCK_INDEX.includes(stockCode(h))],['rest','非指数','择机换成 '+STOCK_CORE,h=>stockCode(h)!==STOCK_CORE&&!STOCK_INDEX.includes(stockCode(h))]].map(([key,label,note,own])=>{const list=homeHeld.filter(own).sort((x,y)=>y.valueCents-x.valueCents||(x.symbol<y.symbol?-1:1));return {key,label,note:note??['不增不减',...new Set(list.map(stockCode))].join(' · '),list,cents:homeSum(list)};}):null;
    const homeRest=homeParts?homeParts[2].list:[];
    const split=homeParts?'<div class="ratio-stock-split"><p class="ratio-stock-split-title">美国部分的构成</p><div class="ratio-stock-split-bar" role="img" aria-label="美国部分：'+esc(homeParts.map(p=>p.label+' '+homePct(p.cents)).join('，'))+'">'+homeParts.filter(p=>p.cents>0).map(p=>'<span class="ratio-stock-split-'+p.key+'" style="flex:'+p.cents+' 0 0"></span>').join('')+'</div><ul class="ratio-stock-split-list">'+homeParts.map(p=>'<li><i class="ratio-stock-split-'+p.key+'"></i><span>'+esc(p.label)+'<small>'+esc(p.note)+'</small></span><b>'+homePct(p.cents)+'</b><span>'+homeUsd(p.cents)+'</span></li>').join('')+'</ul>'+(homeRest.length?'<details class="ratio-stock-rest"><summary>非指数持仓（'+homeRest.length+' 只）</summary><ul>'+homeRest.map(h=>'<li><span>'+esc(stockCode(h))+'</span><span>'+homeUsd(h.valueCents)+'</span><span>'+homePct(h.valueCents)+'</span></li>').join('')+'</ul></details>':'')+'</div>':'';
    // stock-lanes:v1 (owner request 2026-12-03) — the whole account, cash and the two classes outside the stock classes
    // included, laid out by what the owner means to do with each part rather than by class: add to one fund, keep what is
    // held, move what is not an index fund into that fund, leave the theme class after cutting the loss, and hold cash and
    // defensive assets in reserve. Shown when every holding falls in one of the five and the account's cash is known; the
    // three rows and the split above remain for a snapshot without them. It lays out what is there and how far along it
    // is; it names no trade and no time.
    const LANES=[['add','加','只增加'],['keep','守','不增不减'],['swap','换','择机换成 '+STOCK_CORE],['exit','退','止损后不再投资'],['spare','备','现金与防御']];
    const laneOf=h=>STOCK_HOME.includes(h.category)?(stockCode(h)===STOCK_CORE?'add':STOCK_INDEX.includes(stockCode(h))?'keep':'swap'):STOCK_KEEP.includes(h.category)?'keep':h.category==='主题投资'?'exit':h.category==='防御资产'?'spare':null;
    const laneHeld=homeParts&&Number.isSafeInteger(ib)&&ib>=0&&b.holdings.every(h=>laneOf(h)!==null)?b.holdings:null,laneTotal=laneHeld?homeSum(laneHeld)+ib:0;
    const lanes=laneHeld&&laneTotal>0?LANES.map(([key,mark,note])=>{const list=laneHeld.filter(h=>laneOf(h)===key).sort((x,y)=>y.valueCents-x.valueCents||(x.symbol<y.symbol?-1:1));return {key,mark,note,list,cents:homeSum(list)+(key==='spare'?ib:0)};}):null;
    const lanePct=v=>(v/laneTotal*100).toFixed(1)+'%',laneUsd=n=>(n<0?'−':'')+homeUsd(Math.abs(n)),laneCents=key=>lanes.find(l=>l.key===key).cents;
    // The theme class's own money in and value now, where the account comparison carries them by group.
    const laneExit=lanes&&asset&&Object.hasOwn(asset,'accountShadow')&&asset.accountShadow.account==='IB-HK'&&Object.hasOwn(asset.accountShadow,'groups')?asset.accountShadow.groups.find(g=>g.name==='主题投资')||null:null;
    const board=lanes?'<div class="ratio-lanes"><p class="ratio-lanes-open"><span>还没处理完（换＋退）</span><b>'+homeUsd(laneCents('swap')+laneCents('exit'))+'</b><small>占账户 '+lanePct(laneCents('swap')+laneCents('exit'))+'</small></p><div class="ratio-lanes-bar" role="img" aria-label="'+esc(lanes.map(l=>l.mark+' '+lanePct(l.cents)).join('，'))+'">'+lanes.filter(l=>l.cents>0).map(l=>'<span class="ratio-lane-'+l.key+'" style="flex:'+l.cents+' 0 0"></span>').join('')+'</div>'+lanes.map(l=>{
      const codes=[...(l.key==='spare'?['现金']:[]),...new Set(l.list.map(stockCode))],named=codes.length?codes.slice(0,4).join(' · ')+(codes.length>4?' 等 '+codes.length+' 项':''):l.key==='exit'?'已退出':l.key==='swap'?'已换完':'无';
      const lines=l.key==='exit'&&l.cents>0?(laneExit?'<p class="ratio-lane-line">净投入 '+laneUsd(laneExit.netCents)+'，现值 '+laneUsd(laneExit.valueCents)+'，相差 '+(laneExit.valueCents-laneExit.netCents>=0?'+':'−')+homeUsd(Math.abs(laneExit.valueCents-laneExit.netCents))+'（未计派息）。</p>':'')+'<p class="ratio-lane-line">全部退出后，“备”由 '+lanePct(laneCents('spare'))+' 变为 '+lanePct(laneCents('spare')+l.cents)+'。</p>':'';
      const items=(l.key==='spare'?'<li><span>现金</span><span>'+homeUsd(ib)+'</span><span>'+lanePct(ib)+'</span></li>':'')+l.list.map(h=>'<li><span>'+esc(stockCode(h))+'</span><span>'+homeUsd(h.valueCents)+'</span><span>'+lanePct(h.valueCents)+'</span></li>').join('');
      return '<details class="ratio-lane" data-lane="'+l.key+'"><summary><i class="ratio-lane-'+l.key+'"></i><span><b>'+l.mark+'</b>'+esc(l.note)+'<small>'+esc(named)+'</small></span><b>'+lanePct(l.cents)+'</b><span>'+homeUsd(l.cents)+'</span></summary>'+lines+(items?'<ul>'+items+'</ul>':'')+'</details>';
    }).join('')+'</div>':'';
    const alloc=rows?(board||'<table class="ratio-stock-table"><thead><tr><th>分类</th><th>当前市值（USD）</th><th>占比</th></tr></thead><tbody>'+rows+'</tbody></table>'+split):'<p>Sharesight 完整分类持仓未取得。</p>';
    const stockNote=board?'<details class="fold-note"><summary>这张卡怎么读（6 条）</summary><ol><li>方针是你 2026-12-02 定的；五道就是方针里的五种处理。</li><li>加＝只增加 '+STOCK_CORE+'；守＝已买的指数 ETF 与非美、新兴市场 ETF，不增不减。</li><li>换＝美国的非指数持仓，择机换成 '+STOCK_CORE+'；退＝主题投资，止损后不再投资。</li><li>备＝现金加防御资产。占比以整个 IB-HK 账户（全部持仓加现金）为基数。</li><li>指数 ETF 按你的说法划：'+[STOCK_CORE,...STOCK_INDEX].join('、')+'；可改。</li><li>只陈列现状与进度。何时换、何时退由你决定，不构成买卖建议。</li></ol></details>':'<details class="fold-note"><summary>这张卡怎么读（6 条）</summary><ol><li>方针是你 2026-12-02 定的：非美发达、新兴市场已买的 ETF 不增不减，长期持有。</li><li>美国部分只增加 '+STOCK_CORE+'；已买的其它指数 ETF 不增不减。</li><li>美国底仓和美国科技里的非指数部分，择机换成 '+STOCK_CORE+'。</li><li>不设参考目标，不再显示目标差额；占比只是现状。</li><li>指数 ETF 按你的说法划：'+[STOCK_CORE,...STOCK_INDEX].join('、')+'；其余列为非指数，可改。</li><li>只陈列现状。换不换、何时换由你决定，不构成买卖建议。</li></ol></details>';
    const allocation='<section class="card ratio-stock-allocation"><h2>股票四类配置</h2><p class="ratio-stock-asof">数据截至 '+(a?esc(b.asOf):'未取得')+'</p>'+(rows?'<p class="ratio-stock-plan">方针：只增加 '+STOCK_CORE+'；已买的其它指数 ETF 和非美发达、新兴市场 ETF 不增不减；不设比例。</p>':'')+(board?'<p>仅 IB-HK 一个账户：全部持仓加现金为基数，与总览分母不同。</p>':'<p>仅 IB-HK 四类股票市值为基数；不含现金、防御及主题投资，与总览分母不同。</p>')+alloc+(rows?stockNote:'')+'</section>';
    // plan-track:v1 — the account's own time-weighted growth beside what the planned mix and the benchmark did over the
    // same window: each yardstick's growth, and under it the account's lead or lag in percentage points.
    // Withdrawn 2026-11-29: the provider's index line of an account is diluted by later deposits, so this comparison was not
    // one. A snapshot that still carries the reading validates, and nothing of it is shown.
    const planTrack=null,trackPct=n=>{const v=n/10000-100;return (v>=0?'+':'−')+Math.abs(v).toFixed(2)+'%';};
    const trackCell=(own,other)=>{const gap=(own-other)/10000;return '<td>'+trackPct(other)+'<small class="'+(gap>=0?'risk-ok':'risk-bad')+'">'+(gap>=0?'领先 ':'落后 ')+Math.abs(gap).toFixed(2)+'</small></td>';};
    const track=planTrack?'<details class="ratio-track"><summary>对照计划组合 · 时间加权</summary><table class="ratio-track-table"><thead><tr><th>区间</th><th>'+esc(planTrack.account)+'</th><th>计划组合</th><th>标普 500</th></tr></thead><tbody>'+planTrack.windows.map(w=>'<tr><td>自 '+esc(w.from)+'</td><td>'+trackPct(w.accountPpm)+'</td>'+trackCell(w.accountPpm,w.planPpm)+trackCell(w.accountPpm,w.benchmarkPpm)+'</tr>').join('')+'</tbody></table><p class="ratio-track-note">三列都是 Sharesight 自己的指数线从区间起点到 '+esc(classification.asOf)+' 的涨跌幅，按时间加权，不受存入、取出时点和金额的影响；小字是 '+esc(planTrack.account)+' 比该列领先或落后的百分点。'+esc(planTrack.account)+' 一列反映的是实际选了什么、什么时候买卖。计划组合＝MXUS 39.6%、USSC 5.4%、QQQ 20%、EFA 23%、EIMI 12%，区间起点按此比例买入并一直持有，不再平衡；QQQ 代替 EQAC、EFA 代替 EXUS。只有计划组合这一列是按比例合成的。仅供比较，不构成买卖建议。</p></details>':'';
    // account-shadow:v1 — the account's holdings beside what the net money put into them would be worth in the benchmark and
    // in the planned mix: each cell is the account's difference from that yardstick, with the yardstick's amount underneath.
    const accountShadow=asset&&Object.hasOwn(asset,'accountShadow')?asset.accountShadow:null,accountUsd=n=>(n<0?'−':'')+Math.round(Math.abs(n)/100).toLocaleString('en-US');
    const accountCell=(actual,other)=>'<td class="'+(actual-other>=0?'risk-ok':'risk-bad')+'">'+(actual-other>=0?'+':'−')+Math.round(Math.abs(actual-other)/100).toLocaleString('en-US')+'<small>'+accountUsd(other)+'</small></td>';
    // rate:v1 — the yearly rates beside the amounts.
    // plan-off:v1 (owner decision 2026-12-02) — the planned mix is no longer the owner's plan: its column, its rate and the
    // split of the gap by it are no longer shown. The snapshot keeps the planned amounts, which every earlier page checks.
    const ratePc=bp=>(bp<0?'−':'')+(Math.abs(bp)/100).toFixed(1)+'%',gapUsd=n=>(n<0?'−':'+')+Math.round(Math.abs(n)/100).toLocaleString('en-US');
    const had=r=>r.valueCents+(r.payoutCents||0),paidNote=r=>Object.hasOwn(r,'payoutCents')?'，另收派息 USD '+accountUsd(r.payoutCents):'';
    const rateLine=r=>Object.hasOwn(r,'rateBp')?'<p class="ratio-shadow-sum ratio-shadow-rate">资金加权年化：实际 '+ratePc(r.rateBp[0])+'，标普 '+ratePc(r.rateBp[1])+'。</p>':'';
    // idle-cash:v1 (owner question 2026-12-25) — cash that waits in an account is on neither side of these comparisons: the
    // benchmark is bought and sold on the days the account buys and sells. Said where the amounts are, not only in the notes.
    const idleLine='<p class="ratio-shadow-sum ratio-idle-cash">账户里闲着的现金，两边都没算。</p>';
    const accountBlock=accountShadow?'<details class="ratio-shadow ratio-account-shadow"><summary>影子账户 · '+esc(accountShadow.account)+'（模拟）</summary><p class="ratio-shadow-sum">净投入证券 USD '+accountUsd(accountShadow.netCents)+'，现值 USD '+accountUsd(accountShadow.valueCents)+paidNote(accountShadow)+'；同样的钱放在标普 500 为 USD '+accountUsd(accountShadow.shadowCents)+'。</p>'+rateLine(accountShadow)+idleLine+'<table class="ratio-shadow-table ratio-shadow-both"><thead><tr><th>账户</th><th>现值</th><th>对标普</th></tr></thead><tbody><tr><td>'+esc(accountShadow.account)+'</td><td>'+accountUsd(accountShadow.valueCents)+'</td>'+accountCell(had(accountShadow),accountShadow.shadowCents)+'</tr></tbody></table><details class="fold-note"><summary>影子怎么读（6 条）</summary><ol><li>这是模拟，不是 Sharesight 的原值。仅供比较，不构成买卖建议。</li><li>净投入＝全部已确认的买入减去卖出和转出，含已清仓的持仓；转出按当天金额算作取出。</li><li>影子＝把每天的净买卖额按同日同额换成标普 500，用它的涨幅算到 '+esc(classification.asOf)+'；涨幅取自公开行情与 Sharesight 的基准线。</li><li>每格上面是账户现值减影子，为正表示账户更多；下面小字是影子金额。</li><li>已收到的派息按现金计入实际一侧，与标普一侧的算法相同；账户内未投入的现金、税费和交易成本不计入。金额取整到美元。</li><li>买卖当天的涨跌按开盘前成交计。</li></ol></details></details>':'';
    // gap-attribution:v1 — the first account's gap to the benchmark by group, the most behind first.
    const gapGroups=accountShadow&&Object.hasOwn(accountShadow,'groups')?[...accountShadow.groups].sort((a,b)=>(a.valueCents+(a.payoutCents||0)-a.shadowCents)-(b.valueCents+(b.payoutCents||0)-b.shadowCents)||(a.name<b.name?-1:1)):null,gapPaid=!!gapGroups&&Object.hasOwn(gapGroups[0],'payoutCents');
    const groupsBlock=gapGroups?'<details class="ratio-shadow ratio-gap-groups"><summary>差额从哪里来 · '+esc(accountShadow.account)+'（对标普）</summary><p class="ratio-shadow-sum">把这个账户的每笔买卖按你在 Sharesight 里的分组各算一遍，落后最多的排在前面。</p><table class="ratio-shadow-table"><thead><tr><th>分组</th><th>净投入</th><th>现值</th>'+(gapPaid?'<th>派息</th>':'')+'<th>对标普</th></tr></thead><tbody>'+gapGroups.map(g=>'<tr><td>'+esc(g.name)+'</td><td>'+accountUsd(g.netCents)+'</td><td>'+accountUsd(g.valueCents)+'</td>'+(gapPaid?'<td>'+accountUsd(g.payoutCents)+'</td>':'')+accountCell(g.valueCents+(gapPaid?g.payoutCents:0),g.shadowCents)+'</tr>').join('')+'</tbody><tfoot><tr><td>合计</td><td>'+accountUsd(accountShadow.netCents)+'</td><td>'+accountUsd(accountShadow.valueCents)+'</td>'+(gapPaid?'<td>'+accountUsd(accountShadow.payoutCents)+'</td>':'')+accountCell(accountShadow.valueCents+(gapPaid?accountShadow.payoutCents:0),accountShadow.shadowCents)+'</tr></tfoot></table>'+(gapGroups.every(g=>Object.hasOwn(g,'holdings'))?/* gap-holdings:v1 */'<p class="ratio-shadow-sum">点开一组，看差额来自组里的哪几只。</p>'+gapGroups.map(g=>{const gap=x=>x.valueCents+(gapPaid?x.payoutCents:0)-x.shadowCents,list=[...g.holdings].sort((x,y)=>gap(x)-gap(y)||(x.name<y.name?-1:1));return '<details class="fold-note ratio-gap-holdings"><summary>'+esc(g.name)+' · '+list.length+' 只 · '+(gap(g)>=0?'+':'−')+Math.round(Math.abs(gap(g))/100).toLocaleString('en-US')+'</summary><table class="ratio-shadow-table"><thead><tr><th>持仓</th><th>净投入</th><th>现值</th>'+(gapPaid?'<th>派息</th>':'')+'<th>对标普</th></tr></thead><tbody>'+list.map(h=>'<tr><td>'+esc(h.name)+(h.valueCents===0?'<small>已清仓</small>':'')+'</td><td>'+accountUsd(h.netCents)+'</td><td>'+accountUsd(h.valueCents)+'</td>'+(gapPaid?'<td>'+accountUsd(h.payoutCents)+'</td>':'')+accountCell(h.valueCents+(gapPaid?h.payoutCents:0),h.shadowCents)+'</tr>').join('')+'</tbody></table></details>';}).join(''):'')+'<details class="fold-note"><summary>分组怎么读（'+(gapGroups.every(g=>Object.hasOwn(g,'holdings'))?7:6)+' 条）</summary><ol><li>这是模拟，不是 Sharesight 的原值。仅供比较，不构成买卖建议。</li><li>分组用的是你在 Sharesight 里自己设的资产分组，已清仓的持仓按它当时所在的分组计入。</li><li>每组的“对标普”＝'+(gapPaid?'该组现值加上该组持仓收到的派息，':'该组现值')+'减去“同样的买卖换成标普”的金额；净投入为负表示该组卖出的钱多于买入的钱。</li><li>各组相加等于上面账户的现值和标普金额，这张表只是换一种切法；'+(gapPaid?'派息按付息的那只持仓所在的分组计入（已清仓的也算），合计的差额与上面一致。':'派息没有分到各组，所以合计的差额比上面略大。')+'</li><li>债券、现金、黄金等是为降低波动而持有的，拿全股票的标普去比会显得落后，这不等于选错了。</li><li>这是对已发生结果的回看，时间短、样本少，不能直接推出以后该怎么做。</li>'+(gapGroups.every(g=>Object.hasOwn(g,'holdings'))?'<li>组里每只持仓的算法与组相同，相加等于该组；同一代码的多笔持仓合成一行。它只说明差额落在哪几只上：是选的东西不如标普，还是买卖的时点，这里分不开。</li>':'')+'</ol></details></details>':'';
    // account-shadow-more:v1 — the first account and the further ones as rows of one table, with their sum.
    const wholeRows=accountShadow&&Object.hasOwn(asset,'accountShadows')?[accountShadow,...asset.accountShadows]:null;
    const wholeBlock=wholeRows?(()=>{
      const t=Object.hasOwn(asset,'accountShadowSum')?asset.accountShadowSum:Object.fromEntries(['valueCents','netCents','shadowCents','planCents'].map(k=>[k,wholeRows.reduce((n,r)=>n+r[k],0)]));
      const row=(name,r,tag)=>'<tr><'+tag+'>'+name+'</'+tag+'><td>'+accountUsd(r.valueCents)+'</td>'+accountCell(had(r),r.shadowCents)+'</tr>';
      return '<details class="ratio-shadow ratio-whole-shadow"><summary>影子账户 · '+wholeRows.length+' 个账户合计（模拟）</summary><p class="ratio-shadow-sum">净投入 USD '+accountUsd(t.netCents)+'，现值 USD '+accountUsd(t.valueCents)+paidNote(t)+'；同样的钱放在标普 500 为 USD '+accountUsd(t.shadowCents)+'。</p>'+rateLine(t)+idleLine+'<table class="ratio-shadow-table ratio-shadow-both"><thead><tr><th>账户</th><th>现值</th><th>对标普</th></tr></thead><tbody>'+wholeRows.map(r=>row(esc(r.account),r,'td')).join('')+'</tbody><tfoot>'+row('合计',t,'td')+'</tfoot></table><details class="fold-note"><summary>合计怎么读（5 条）</summary><ol><li>这是模拟，不是 Sharesight 的原值。仅供比较，不构成买卖建议。</li><li>算法与上面单个账户的影子相同，各账户分别计算后相加。</li><li>影子只跟随每个账户每天的净买卖额：同一天卖出一只、买入另一只，影子不动。</li><li>卖出后隔几天才再买入的，影子也在场外等同样的天数。</li><li>基金净值更新滞后于股市；已收到的派息计入实际一侧，税费和交易成本不计入。</li></ol></details></details>';
    })():'';
    // risk-monthly:v1 — four measures per scope, for the account itself and for the same money in the benchmark and the mix.
    const risk=asset&&Object.hasOwn(asset,'risk')?asset.risk:null,pc=bp=>(bp<0?'−':'')+(Math.abs(bp)/100).toFixed(1)+'%';
    const riskBlock=risk?'<details class="ratio-shadow ratio-risk"><summary>风险指标 · 按月（模拟对照）</summary><p class="ratio-shadow-sum">'+esc(risk.from.slice(0,7))+' 至 '+esc(risk.to.slice(0,7))+'，最长 '+risk.months+' 个月；无风险利率按年化 '+(risk.riskFreeBp/100).toFixed(0)+'% 计。</p>'+risk.scopes.map(sc=>'<table class="ratio-shadow-table ratio-risk-table"><thead><tr><th>'+esc(sc.name)+'<small>'+sc.months+' 个月</small></th><th>实际</th><th>标普</th></tr></thead><tbody>'+(sc.rows.every(r=>Object.hasOwn(r,'returnBp'))?'<tr><td>年化收益</td>'+sc.rows.slice(0,2).map(r=>'<td>'+pc(r.returnBp)+'</td>').join('')+'</tr>':'')+'<tr><td>年化波动</td>'+sc.rows.slice(0,2).map(r=>'<td>'+pc(r.volBp)+'</td>').join('')+'</tr><tr><td>夏普比率</td>'+sc.rows.slice(0,2).map(r=>'<td>'+(r.sharpeCenti<0?'−':'')+(Math.abs(r.sharpeCenti)/100).toFixed(2)+'</td>').join('')+'</tr>'+(sc.rows.every(r=>Object.hasOwn(r,'quarterSharpeCenti'))?'<tr><td>夏普（按季）</td>'+sc.rows.slice(0,2).map(r=>'<td>'+(r.quarterSharpeCenti<0?'−':'')+(Math.abs(r.quarterSharpeCenti)/100).toFixed(2)+'</td>').join('')+'</tr>':'')+'<tr><td>最大回撤</td>'+sc.rows.slice(0,2).map(r=>'<td>'+pc(-r.drawdownBp)+'</td>').join('')+'</tr><tr><td>最差单月</td>'+sc.rows.slice(0,2).map(r=>'<td>'+pc(r.worstBp)+'</td>').join('')+'</tr>'+(sc.rows.every(r=>Object.hasOwn(r,'autoCenti'))?'<tr><td>月收益相关性</td>'+sc.rows.slice(0,2).map(r=>'<td>'+(r.autoCenti<0?'−':'')+(Math.abs(r.autoCenti)/100).toFixed(2)+'</td>').join('')+'</tr>':'')+'</tbody></table>').join('')+'<details class="fold-note"><summary>指标怎么读（9 条）</summary><ol><li>这是模拟对照，不是 Sharesight 的原值。仅供比较，不构成买卖建议。</li><li>“标普”是把同一账户的每笔净买卖换成标普 500 后的结果，与上面的影子账户同一口径。</li><li>月收益＝（月末市值－月初市值－当月净买入）÷（月初市值＋按在场天数加权的净买入）。</li><li>年化收益＝各月收益连乘后折成每年，不受资金进出时点影响；它和上面的“资金加权年化”口径不同，数字不会一样。旧数据没有这一行。</li><li>年化波动＝月收益的标准差×√12；夏普比率＝（月均收益－无风险利率）÷月标准差，再年化。</li><li>最大回撤按月末累计净值算，月内的回撤看不到；最差单月是单月收益的最低值。</li><li>ANTARCTICA、UBS 的基金绝大多数按月报净值，但净值是管理人评估的，不是每天交易出来的：这里量到的是账面净值的波动，偏低，不能和每日有价的资产直接比。</li><li>“夏普（按季）”把每三个月合成一期再算；“月收益相关性”看这个月的涨跌是否跟着上个月。净值若被往后平滑，相关性会明显为正，按季的夏普会明显低于按月的；两者都不明显，就说明低波动不是报得慢造成的。</li><li>不含现金派息和账户内未投入的现金；市值取 Sharesight 各月末的持仓估值，补录净值后会修正。</li></ol></details></details>':'';
    // account-missing:v1 (owner request 2027-01-01) — an account that could not be worked out used to be gone without a word. It is named.
    const missing=accountShadow?['ANTARCTICA','UBS','NOAH-HK','NOAH-US'].filter(name=>![...(asset.accountShadows||[]),...(asset.accountShadowsApart||[])].some(r=>r.account===name)):[];
    const missingLine=missing.length?'<p class="ratio-shadow-sum ratio-shadow-missing"><b>缺 '+missing.join('、')+'</b>：这次没有算出来，各账户的表和合计里都没有。</p>':'';
    // account-shadow-apart:v1 — accounts set beside the others but apart: amounts only, no sum with them.
    const apartRows=accountShadow&&Object.hasOwn(asset,'accountShadowsApart')?asset.accountShadowsApart:null;
    const apartBlock=apartRows?'<details class="ratio-shadow ratio-apart-shadow"><summary>另列 · '+apartRows.map(r=>esc(r.account)).join('、')+'（模拟）</summary><p class="ratio-shadow-sum">以 PE/VC 为主，估值滞后；只比金额，不计入上面的合计和风险指标。</p><p class="ratio-shadow-sum ratio-idle-cash">等着付款（例如 CALL 款）的现金，两边都没算：标普那边也是付款当天才买进。</p><table class="ratio-shadow-table ratio-shadow-both"><thead><tr><th>账户</th><th>现值</th><th>对标普</th></tr></thead><tbody>'+apartRows.map(r=>'<tr><td>'+esc(r.account)+'<small>净投入 '+accountUsd(r.netCents)+(Object.hasOwn(r,'payoutCents')?'；派息 '+accountUsd(r.payoutCents):'')+'</small></td><td>'+accountUsd(r.valueCents)+'</td>'+accountCell(had(r),r.shadowCents)+'</tr>').join('')+'</tbody></table><details class="fold-note"><summary>另列怎么读（6 条）</summary><ol><li>这是模拟，不是 Sharesight 的原值。仅供比较，不构成买卖建议。</li><li>算法与上面的影子账户相同：只跟随每天的净买卖额；基金退回的本金按卖出算。</li><li>现值是 Sharesight 里的最新估值；私募的估值更新慢，可能明显落后于实际。</li><li>已收到的派息（基金的分配常记在这里）按现金计入实际一侧，差额已包含它。</li><li>不再投新产品；已承诺的 CALL 款，付出去当天计入。这里只回看已经发生的结果。</li><li>与「基金 → 业绩对照 → PE/VC」的差额不同：这里算整个账户，含非 PE/VC 的持仓和已清仓的产品；派息收到后按原数计，标普那边不取出。那里只算 PE/VC 基金，派息当天从标普那边取出同样的钱。</li></ol></details></details>':'';
    // now-estimate:v1 (owner question 2026-12-02) — the held funds carried from their last priced day to the report date, by
    // class, beside their values, and what that does to the gap of the accounts above. Optional; an estimate, said to be one.
    const nowClasses=asset&&Object.hasOwn(asset,'fundCompare')?asset.fundCompare.classes.map(k=>({name:k.name,list:k.items.filter(x=>Object.hasOwn(x,'estCents'))})).filter(k=>k.list.length):[];
    const nowBlock=nowClasses.length?(()=>{
      const sum=(list,key)=>list.reduce((n,x)=>n+x[key],0),all=nowClasses.flatMap(k=>k.list),lag=x=>Math.round((Date.parse(classification.asOf+'T00:00:00Z')-Date.parse(x.to+'T00:00:00Z'))/86400000);
      const days=list=>Math.round(list.reduce((n,x)=>n+x.valueCents*lag(x),0)/sum(list,'valueCents'));
      const moved=(v,e)=>'<td class="'+(e>=v?'risk-ok':'risk-bad')+'">'+(e>=v?'+':'−')+accountUsd(Math.abs(e-v))+'<small>'+(e>=v?'+':'−')+(Math.abs(e-v)/v*100).toFixed(1)+'%</small></td>';
      const row=(name,list)=>'<tr><td>'+esc(name)+'<small>'+list.length+' 只 · 净值平均停在 '+days(list)+' 天前</small></td><td>'+accountUsd(sum(list,'valueCents'))+'</td><td>'+accountUsd(sum(list,'estCents'))+'</td>'+moved(sum(list,'valueCents'),sum(list,'estCents'))+'</tr>';
      const inWhole=wholeRows?all.filter(x=>wholeRows.some(r=>r.account===x.account)):[],T=wholeRows?(Object.hasOwn(asset,'accountShadowSum')?asset.accountShadowSum:Object.fromEntries(['valueCents','netCents','shadowCents','planCents'].map(k=>[k,wholeRows.reduce((n,r)=>n+r[k],0)]))):null;
      const gapLine=inWhole.length?'<p class="ratio-shadow-sum ratio-now-gap">上面 '+wholeRows.length+' 个账户合计与标普的差额：按账面 '+gapUsd(had(T)-T.shadowCents)+'；把其中的基金估到今天后，约 '+gapUsd(had(T)-T.shadowCents+sum(inWhole,'estCents')-sum(inWhole,'valueCents'))+'。</p>':'';
      return '<details class="ratio-shadow ratio-now"><summary>把基金估到今天（估算）</summary><p class="ratio-shadow-sum">基金净值停在各自最近一次报价那天，标普一侧却算到 '+esc(classification.asOf)+'。这里把每只基金的净值按它的替身往后推到同一天。</p><table class="ratio-shadow-table ratio-shadow-both"><thead><tr><th>类别</th><th>账面</th><th>估到今天</th><th>变化</th></tr></thead><tbody>'+nowClasses.map(k=>row(k.name,k.list)).join('')+'</tbody>'+(nowClasses.length>1?'<tfoot>'+row('合计',all)+'</tfoot>':'')+'</table>'+gapLine+'<details class="fold-note"><summary>估算怎么读（6 条）</summary><ol><li>这是估算，不是净值，也不是 Sharesight 的原值；页面其它数字都没有改。</li><li>推算＝现金年化 4%＋β×（同期标普涨跌−现金），从最近净值日算到 '+esc(classification.asOf)+'。</li><li>β 是该基金每月涨跌随标普的程度；不足 12 个月的用本类的 β，小于 0 的按 0。</li><li>常青基金的净值由管理人评估，β 很小，推算出来的基本只是现金利息。</li><li>基金这段时间自己的超额或落后（选股、费用）推不出来，要等新净值。</li><li>新净值一到，以净值为准；这里只是把日期对齐，不构成买卖建议。</li></ol></details></details>';
    })():'';
    // compare-card:v1 (2026-11-30) — the comparison and its measures leave the stock card for a card of their own, so the
    // owner's month-end view, which folds the stock card away, still shows them.
    const trackedAllocation=allocation+(accountBlock?'<section class="card ratio-compare"><h2>机会成本对照</h2><p>模拟 · 截至 '+esc(classification.asOf)+' · 同样的钱若放在标普 500</p>'+missingLine+accountBlock+groupsBlock+wholeBlock+nowBlock+apartBlock+riskBlock+'</section>':'');
    const distributions=(classification?.fundDistributions||[]).map(f=>{
      // Largest remainder in hundredths of a percent: displayed nonzero totals sum to 100%.
      const weights=f.groups.map((g,i)=>{const numerator=BigInt(g.valueCents)*10000n,denominator=BigInt(f.totalCents||1);return {i,bp:f.totalCents?Number(numerator/denominator):0,remainder:f.totalCents?numerator%denominator:0n};});
      let left=f.totalCents?10000-weights.reduce((n,w)=>n+w.bp,0):0;
      for(const w of [...weights].sort((a,b)=>a.remainder===b.remainder?a.i-b.i:a.remainder>b.remainder?-1:1)){if(left--<=0)break;w.bp++;}
      const bars=f.groups.map((g,i)=>{const pct=(weights[i].bp/100).toFixed(2);return '<div class="ratio-distribution-row"><div class="ratio-distribution-label"><span class="ratio-distribution-name">'+esc(g.name)+'</span><span class="ratio-distribution-values"><span class="ratio-distribution-metric ratio-distribution-market-value"><small>当前市值（USD）</small><span class="ratio-distribution-amount">'+preciseUsd(g.valueCents)+'</span></span><span class="ratio-distribution-metric ratio-distribution-weight"><small>占比</small><strong>'+pct+'%</strong></span></span></div><div class="ratio-distribution-track" role="meter" aria-label="'+esc(g.name)+'" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+pct+'"><i style="width:'+pct+'%"></i></div>'+returns(g.name,f.name)+'</div>';}).join('');
      const target=asset?.groups.find(g=>g.name===f.name)?.targetPct;
      // Each fund's own two returns and first-buy date, when the snapshot carries them. One product held in several
      // lots keeps one line with its total; the lots open underneath, oldest first, each with its own figures.
      const perFund=Array.isArray(performance?.holdings);
      // valued-on:v1 (owner request 2026-12-12) — beside the day a fund was first bought, the day of its latest value: the
      // returns run to the report's day, the value does not. Read from the comparison's own items; absent, nothing is added.
      const valuedIn=asset&&Object.hasOwn(asset,'fundCompare')?asset.fundCompare.classes.find(k=>k.name===f.name):null;
      const valuedOn=lot=>{
        const hit=valuedIn&&lot?valuedIn.items.filter(x=>x.held&&x.account===lot.account&&x.securityCode===lot.securityCode&&x.name===lot.name):[];
        return hit.length&&hit.every(x=>x.to===hit[0].to)?hit[0].to:'';
      };
      const valued=(html,lot)=>{const on=valuedOn(lot);return on&&html.includes('ratio-holding-yield-since')&&html.endsWith('</span></span>')?html.slice(0,-14)+' · 估值 '+esc(on)+'</span></span>':html;};
      // nav-priced:v1 (owner request 2027-01-02) — for the fund page to price a request made in shares: how many units a line
      // stands for, where every lot under it has them and all at one price, and the day of that price, where it is one day.
      const counted=h=>{
        const lots=h.lots,one=lots[0];if(!lots.every(l=>l.units>0&&l.valueCents>0&&Math.abs(l.valueCents*one.units/(l.units*one.valueCents)-1)<5e-4))return '';
        const on=valuedOn(one);return ' data-units="'+Number(lots.reduce((n,l)=>n+l.units,0).toFixed(6))+'"'+(on&&lots.every(l=>valuedOn(l)===on)?' data-priced="'+esc(on)+'"':'');
      };
      const fundYield=h=>{
        if(!perFund)return '';
        if(h.lots.length===1)return valued(returnsCore.renderHolding(returnsCore.selectHolding(performance,h.lots[0])),h.lots[0]);
        const lots=h.lots.map(lot=>({lot,item:returnsCore.selectHolding(performance,lot)})).sort((a,b)=>String(a.item?.periods.all?.investmentStartDate||'9999').localeCompare(String(b.item?.periods.all?.investmentStartDate||'9999'))||b.lot.valueCents-a.lot.valueCents);
        return '<details class="ratio-holding-lots"><summary>'+lots.length+' 笔 · 各笔收益率</summary><ul>'+lots.map(x=>'<li><span class="ratio-holding-lot-amount">'+money(x.lot.valueCents)+'</span>'+valued(returnsCore.renderHolding(x.item),x.lot)+'</li>').join('')+'</ul></details>';
      };
      const holdings=f.groups.map((g,i)=>{
        if(!g.holdings)return '';
        const accounts=new Map();for(const h of g.holdings){
          const a=accounts.get(h.account)||{name:h.account,valueCents:0,holdings:new Map()};
          const name=fundHoldingDisplayName(h.name,h.securityCode)||h.name,prior=a.holdings.get(name);
          a.valueCents+=h.valueCents;
          if(prior){prior.valueCents+=h.valueCents;prior.sourceCount++;prior.lots.push(h);}
          else a.holdings.set(name,{...h,name,sourceCount:1,lots:[h]});
          accounts.set(h.account,a);
        }
        return '<section class="ratio-distribution-category"><h3>'+esc(g.name)+' · '+(weights[i].bp/100).toFixed(2)+'%</h3>'+[...accounts.values()].sort((a,b)=>b.valueCents-a.valueCents||a.name.localeCompare(b.name)).map(a=>'<section class="ratio-distribution-account"><h4><span>'+esc(a.name)+'</span><span>'+money(a.valueCents)+'</span></h4><ul>'+[...a.holdings.values()].sort((a,b)=>b.valueCents-a.valueCents||a.name.localeCompare(b.name)).map(h=>'<li class="ratio-fund-holding" data-source-count="'+h.sourceCount+'"'+counted(h)+'><span class="ratio-fund-holding-name" data-security-code="'+esc(h.securityCode)+'" title="'+esc(h.name)+'">'+esc(h.name)+'</span><span>'+money(h.valueCents)+'</span>'+fundYield(h)+'</li>').join('')+'</ul></section>').join('')+'</section>';
      }).join('');
      // shadow:v1 — the simulation as its own folded table: each compared fund, what it is worth, what the same money
      // would be worth in the benchmark, and the difference; then the class totals over the compared funds only.
      // first-buy:v1 (owner request 2026-12-09) — one product bought in several lots is several rows of one name; the day
      // each was first bought, as the holdings list above already shows it, tells them apart.
      const firstBuy=h=>{const all=perFund?returnsCore.selectHolding(performance,h)?.periods?.all:null;return all?.investmentStartDate?(all.investmentStartBasis==='opening-balance-record'?'期初记录 ':'首次买入 ')+all.investmentStartDate:'';};
      const shadowed=f.groups.flatMap(g=>g.holdings||[]).filter(h=>Object.hasOwn(h,'shadowCents')).map(h=>({name:fundHoldingDisplayName(h.name,h.securityCode)||h.name,account:h.account,first:firstBuy(h),valueCents:h.valueCents,shadowCents:h.shadowCents,gap:h.valueCents-h.shadowCents,...(Object.hasOwn(h,'planCents')?{planCents:h.planCents}:{}),...(Object.hasOwn(h,'pricedOn')?{pricedOn:h.pricedOn}:{})})).sort((a,b)=>b.gap-a.gap||a.name.localeCompare(b.name)||a.account.localeCompare(b.account));
      const shadowGap=n=>'<td class="'+(n>=0?'risk-ok':'risk-bad')+'">'+(n>=0?'+':'−')+Math.round(Math.abs(n)/100).toLocaleString('en-US')+'</td>',shadowUsd=n=>(n<0?'−':'')+Math.round(Math.abs(n)/100).toLocaleString('en-US');
      const shadowActual=shadowed.reduce((n,h)=>n+h.valueCents,0),shadowTotal=shadowed.reduce((n,h)=>n+h.shadowCents,0),shadowLeft=f.groups.flatMap(g=>g.holdings||[]).length-shadowed.length;
      const shadow=shadowed.length?'<details class="ratio-shadow"><summary>持有期间对照 · 标普 500（模拟）</summary><p class="ratio-shadow-sum">已比较 '+shadowed.length+' 笔：实际合计 USD '+shadowUsd(shadowActual)+'，投标普合计 USD '+shadowUsd(shadowTotal)+(shadowLeft>0?'；另有 '+shadowLeft+' 笔未比较':'')+'。</p><table class="ratio-shadow-table"><thead><tr><th>基金</th><th>实际</th><th>投标普</th><th>差额</th></tr></thead><tbody>'+shadowed.map(h=>'<tr><td>'+esc(h.name)+'<small>'+esc(h.account)+(h.first?' · '+esc(h.first):'')+(h.pricedOn?' · 净值 '+esc(h.pricedOn):'')+'</small></td><td>'+shadowUsd(h.valueCents)+'</td><td>'+shadowUsd(h.shadowCents)+'</td>'+shadowGap(h.gap)+'</tr>').join('')+'</tbody><tfoot><tr><td>合计</td><td>'+shadowUsd(shadowActual)+'</td><td>'+shadowUsd(shadowTotal)+'</td>'+shadowGap(shadowActual-shadowTotal)+'</tr></tfoot></table><details class="fold-note"><summary>影子怎么读（7 条）</summary><ol><li>这是模拟，不是 Sharesight 的原值。仅供比较，不构成买卖建议。</li><li>这张表只回答持有期间选得如何：基金卖出时影子同时卖出。各账户整体的对照在“机会成本对照”卡片。</li><li>影子＝把每笔已确认的买入、卖出按同日同额换成 SPY，用 SPY 的涨幅算到 '+esc(classification.asOf)+'；涨幅取自公开行情与 Sharesight 的基准线。</li><li>差额为正表示基金多于影子。</li><li>未计入分红派息、税费和交易成本。金额取整到美元。</li><li>不比较的：有拆分、转出等其他记录的；名称注明预付款的；买入后尚无新净值的。</li><li>“净值”是该笔最近一次录入净值的日期；它早于 '+esc(classification.asOf)+' 时，差额含这段时间指数的涨跌。</li></ol></details></details>':'';
      // plan-off:v1 (owner decision 2026-12-02) — the planned mix is no longer the owner's plan, so it is no longer shown as a
      // yardstick: the table is the benchmark one. A snapshot still carries the planned amounts and still validates.
      const shadowBoth=shadow;
      // fund-compare:v1 — the figures only, out of sight: the page's hurdle card sets them out beside the viewer's own assumptions.
      const compared=asset&&Object.hasOwn(asset,'fundCompare')?asset.fundCompare.classes.find(k=>k.name===f.name):null,beta=x=>Object.hasOwn(x,'betaCenti')?' data-beta="'+x.betaCenti+'"':'';
      const compareData=compared?'<ul class="ratio-fund-compare" hidden>'+['all','held','sold'].filter(g=>Object.hasOwn(compared,g)).map(g=>'<li data-group="'+g+'" data-count="'+compared[g].count+'" data-rates="'+compared[g].rateBp.join(' ')+'"'+beta(compared[g])+'></li>').join('')+compared.items.map(x=>'<li data-fund="'+(x.held?'held':'sold')+'" data-strategy="'+esc(x.securityCode.split('-')[0])+'" data-name="'+esc(fundHoldingDisplayName(x.name,x.securityCode)||x.name)+'" data-from="'+x.from+'" data-to="'+x.to+'"'+(Object.hasOwn(x,'rateBp')?' data-rates="'+x.rateBp.join(' ')+'"':'')+beta(x)+(Object.hasOwn(x,'betaMonths')?' data-months="'+x.betaMonths+'"':'')+(Object.hasOwn(x,'drawBp')?' data-draw="'+x.drawBp+'" data-down="'+x.downMonths+'" data-steps="'+x.priceMonths+'"':'')+(Object.hasOwn(x,'spyDrawBp')?' data-spy-draw="'+x.spyDrawBp+'"':'')+(Object.hasOwn(x,'volBp')?' data-swing="'+[x.volBp,x.spyVolBp,x.worstBp,x.spyWorstBp,x.stepMonths].join(' ')+'"':'')+(Object.hasOwn(x,'downCapturePct')?' data-capture="'+x.downCapturePct+' '+x.spyDownMonths+'"':'')+'></li>').join('')+'</ul>':'';
      // sold-gap:v1 — the sold funds' money beside the benchmark's side, each up to the day it was sold. Out of sight here; the funds page sets it out.
      const soldRows=compared?compared.items.filter(x=>Object.hasOwn(x,'gapCents')).sort((a,b)=>a.gapCents-b.gapCents||(a.name<b.name?-1:1)):[];
      const soldGap=soldRows.length?'<div class="ratio-sold-gap" hidden><p class="ratio-shadow-sum">已清仓 '+soldRows.length+' 笔：投入合计 USD '+shadowUsd(soldRows.reduce((n,x)=>n+x.inCents,0))+'，收回合计 USD '+shadowUsd(soldRows.reduce((n,x)=>n+x.outCents,0))+'。差额算到各自卖出日，之后不再变动。</p><table class="ratio-shadow-table"><thead><tr><th>基金</th><th>投入</th><th>收回</th><th>差额</th></tr></thead><tbody>'+soldRows.map(x=>'<tr><td>'+esc(fundHoldingDisplayName(x.name,x.securityCode)||x.name)+'<small>'+esc(x.account)+' · 首次买入 '+esc(x.from)+' · 卖出 '+esc(x.to)+'</small></td><td>'+shadowUsd(x.inCents)+'</td><td>'+shadowUsd(x.outCents)+'</td>'+shadowGap(x.gapCents)+'</tr>').join('')+'</tbody><tfoot><tr><td>合计</td><td>'+shadowUsd(soldRows.reduce((n,x)=>n+x.inCents,0))+'</td><td>'+shadowUsd(soldRows.reduce((n,x)=>n+x.outCents,0))+'</td>'+shadowGap(soldRows.reduce((n,x)=>n+x.gapCents,0))+'</tr></tfoot></table></div>':'';
      // gap-trend:v1 — the class's difference from the benchmark's side month by month: the running difference as a filled
      // line about nought, each month's change as a bar under it, and one line of words for the month that is touched.
      // gap-share-off:v1 (owner decision 2026-12-18) — no 'cumulative ÷ invested' share: it set sold funds over held money.
      // trend-day:v1 (owner request 2026-12-25) — every point says the day it runs to, not only its month: the last one is
      // seldom a whole month, and a month alone cannot tell an old reading from a new one. The day has a line of its own.
      // left-out:v1 (owner request 2026-12-29) — a holding of the class that the comparison does not carry, one paid for but not
      // valued yet for instance, is named with its amount for the page to say so: no money is left out without a word.
      const leftOut=(()=>{
        const key=x=>[x.account,x.securityCode,x.name].join('\n'),seen=new Map();for(const x of compared?.items||[])if(x.held)seen.set(key(x),(seen.get(key(x))||0)+1);
        return f.groups.flatMap(g=>g.holdings||[]).filter(h=>{const n=seen.get(key(h))||0;if(n)seen.set(key(h),n-1);return !n&&h.valueCents!==0;}).sort((a,b)=>b.valueCents-a.valueCents).map(h=>(fundHoldingDisplayName(h.name,h.securityCode)||h.name)+' USD '+shadowUsd(h.valueCents)).join('、');
      })();
      const gapTrend=compared&&Object.hasOwn(compared,'trend')?(t=>{
        const n=t.days.length,W=320,H=150,L=6,R=6,T=10,B=98,S0=108,S1=144,g=t.gapCents.map(v=>v/100),hi=Math.max(0,...g),lo=Math.min(0,...g),span=hi-lo||1;
        const X=i=>L+(W-L-R)*i/(n-1),Y=v=>T+(B-T)*(hi-v)/span,q=v=>(Math.round(v*10)/10).toString(),zero=Y(0),sign=v=>(v>=0?'+':'−')+Math.round(Math.abs(v)).toLocaleString('en-US'),wan=v=>(v>0?'+':v<0?'−':'')+(Math.round(Math.abs(v)/1000)/10).toLocaleString('en-US')+' 万';
        const line=g.map((v,i)=>q(X(i))+','+q(Y(v))).join(' '),area='M'+q(X(0))+','+q(zero)+' L'+g.map((v,i)=>q(X(i))+','+q(Y(v))).join(' L')+' L'+q(X(n-1))+','+q(zero)+'Z';
        const step=g.map((v,i)=>i?v-g[i-1]:0),most=Math.max(1,...step.map(Math.abs)),mid=(S0+S1)/2,half=(S1-S0)/2,wide=Math.max(1,(W-L-R)/n*0.7);
        const bars=step.map((v,i)=>i?'<rect class="'+(v>=0?'up':'down')+'" x="'+q(X(i)-wide/2)+'" y="'+q(v>=0?mid-half*v/most:mid)+'" width="'+q(wide)+'" height="'+q(Math.max(0.6,half*Math.abs(v)/most))+'"/>':'').join('');
        const words=i=>t.days[i]+'\n累计 '+sign(g[i])+(i?'，当月 '+sign(step[i]):'')+(t.netCents[i]>0?'，在投 '+Math.round(t.netCents[i]/100).toLocaleString('en-US'):'');
        const hits=g.map((v,i)=>'<rect class="hit" x="'+q(X(i)-(W-L-R)/(n-1)/2)+'" y="0" width="'+q((W-L-R)/(n-1))+'" height="'+H+'" data-trend-x="'+q(X(i))+'" data-trend-words="'+esc(words(i))+'"/>').join('');
        const low=g.indexOf(Math.min(...g)),year=n>12?g[n-1]-g[n-13]:null,quarter=n>3?g[n-1]-g[n-4]:null,id='gap-trend-'+(f.name==='常青基金'?'e':'h');
        const chip=(label,v,sub)=>'<div><span>'+label+'</span><b class="'+(v>=0?'risk-ok':'risk-bad')+'">'+wan(v)+'</b>'+(sub?'<small>'+sub+'</small>':'')+'</div>';
        return '<div class="ratio-gap-trend" hidden><div class="ratio-gap-trend-chips">'+chip('现在',g[n-1],t.days[n-1].slice(5))+chip('近 1 个月',g[n-1]-g[n-2],t.days[n-2].slice(5)+' 起')+(quarter===null?'':chip('近 3 个月',quarter,''))+(year===null?'':chip('近 12 个月',year,''))+chip('最低',g[low],t.days[low].slice(0,7))+'</div>'
          +'<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc(f.name)+'对标普的累计金额差额，按月，自 '+esc(t.days[0].slice(0,7))+' 至 '+esc(t.days[n-1])+'"><defs><clipPath id="'+id+'-a"><rect x="0" y="0" width="'+W+'" height="'+q(zero)+'"/></clipPath><clipPath id="'+id+'-b"><rect x="0" y="'+q(zero)+'" width="'+W+'" height="'+q(H-zero)+'"/></clipPath></defs>'
          +'<path class="up" clip-path="url(#'+id+'-a)" d="'+area+'"/><path class="down" clip-path="url(#'+id+'-b)" d="'+area+'"/><line class="zero" x1="'+L+'" x2="'+(W-R)+'" y1="'+q(zero)+'" y2="'+q(zero)+'"/><polyline class="edge" points="'+line+'"/><line class="zero" x1="'+L+'" x2="'+(W-R)+'" y1="'+mid+'" y2="'+mid+'"/>'+bars
          +'<text x="'+L+'" y="'+q(Math.max(9,zero-3))+'">0</text><text x="'+(W-R-4)+'" y="'+q(hi>-lo?T+8:B-2)+'" text-anchor="end">'+esc(wan(hi>-lo?hi:lo))+'</text><line class="mark" data-trend-mark x1="'+q(X(n-1))+'" x2="'+q(X(n-1))+'" y1="0" y2="'+H+'"/>'+hits+'</svg>'
          +'<div class="ratio-gap-trend-axis" data-trend-day="'+esc(t.days[n-1])+'" data-trend-gap="'+esc(wan(g[n-1]))+'" data-trend-mean="'+Math.round(t.netCents.reduce((a,b)=>a+b,0)/n/100).toLocaleString('en-US')+'" data-trend-since="'+esc(t.days[0].slice(0,7))+'" data-trend-now="'+Math.round(t.netCents[n-1]/100).toLocaleString('en-US')+'"'+(n>36?' data-trend-mean3="'+Math.round(t.netCents.slice(-36).reduce((a,b)=>a+b,0)/36/100).toLocaleString('en-US')+'"':'')+(leftOut?' data-trend-left="'+esc(leftOut)+'"':'')+'><span>'+esc(t.days[0].slice(0,7))+'</span><span>上：累计差额　下：当月变化</span><span>'+esc(t.days[n-1])+'</span></div><p class="ratio-gap-trend-read" data-trend-read>'+esc(words(n-1))+'</p></div>';
      })(compared.trend):'';
      // redeem-paid:v1 — out of sight: the funds page marks a filed redemption as paid from these.
      const paidList=asset&&Object.hasOwn(asset,'redeemPaid')?asset.redeemPaid.items.filter(x=>x.category===f.name):[],paidData=paidList.length?'<ul class="ratio-redeem-paid" hidden>'+paidList.map(x=>'<li data-account="'+esc(x.account)+'" data-code="'+esc(x.securityCode)+'" data-trade="'+x.trade+'" data-cents="'+x.cents+'"'+(x.paid?' data-paid="'+x.paid+'"':'')+'></li>').join('')+'</ul>':'';
      const missing=f.groups.length&&!f.groups.some(g=>g.holdings)?'<p>此历史快照未包含账户及持仓明细，更新快照后可查看。</p>':'';
      return '<section class="card ratio-fund-distribution"><h2>'+esc(f.name)+'分布</h2><p>截至 '+esc(classification.asOf)+' · 占本类市值</p>'+(bars||'<p>本类暂无持仓。</p>')+'<details class="ratio-distribution-details"><summary>分类、账户与参考目标</summary><p>按 Sharesight 原始持仓名称首字段分类。上方百分比分母仅为'+esc(f.name)+'市值，不叠加穿透。</p><p>组合参考目标：'+(target===undefined?'未设置':target+'%（占总资产）')+'；各策略的参考目标未设置。</p><p>本类合计 '+money(f.totalCents)+(f.totalCents?' · 占比合计100.00%':' · 市值为零，占比均为0.00%')+'。明细按账户及市值降序列出，同分类、同账户、年月后完整名称相同的持仓合并合计；不同账户和不同份额名称分别列出。</p>'+(f.groups.some(g=>g.holdings)?perFund?'<p>各基金的收益率取自 Sharesight 对该笔持仓的原值：“全部”自首次买入日起算，“近一年”为最近十二个月；同一基金分多笔买入时逐笔列出，不合并、不平均。</p>':performance?'<p>此快照未包含各基金的收益率，下次发布后显示。</p>':'':'')+holdings+missing+'</details>'+shadowBoth+compareData+soldGap+gapTrend+paidData+'</section>';
    }).join('');
    const method='<p>黄金占比的分母为同日All Together分类来源总资产；已计入对应类别，不额外累加。常青按原始年月后的完整基金名聚合，份额类别和内部连字符保留，先合并全部持仓再选前五。</p>'+(benchmarkExcluded?'<p>指定Citi账户的QQQ／SPY仅作基准取值，不计入投资资产、占比分母和穿透；原始资料及基准用途保留。</p>':'<p>此历史快照仅排除了指定Citi基准的公司穿透，资产总额保留原口径。</p>')+'<p>'+(asset?'下方四类前五沿用原排名分组：二级市场为前三类以外全部资产，含现金，与上方六类中的股票市场范围不同。':'二级市场为前三类以外全部资产，含现金；')+(directSecondary?'二级市场前五与其余三类一致，按实际持有的证券市值降序；同一证券跨账户合并并保留账户，不同证券不合并。</p><p>ETF和杠杆产品按其自身实际市值列示，不穿透到底层公司，也不乘杠杆倍数。</p><p>管理费':'公司经济敞口只重算分子，不改变真实资产金额、NAV 或费用。仅明确证券及市场映射合并：VST（NYSE）与VSTL（NASDAQ）归Vistra，GOOG／GOOGL（NASDAQ）归Alphabet；未知证券保持独立。</p><p>VSTL按2倍、TQQQ按3倍经济敞口；来源已完整包含相同杠杆时不重复相乘。直接持仓按实际市值降序，穿透按经济敞口降序；各行保留账户。未穿透的残余不猜测归属到个股，ETF本体与底层不双计；真实资产、现金和费用不乘杠杆。</p><p>管理费')+'仍为嘉信＋Webull；Jenny&#39;s IB 收益及回撤独立考核，比例管理不扩大计费范围。</p>';
    const official=b?.browserEvidence?.transport==='official-workbooks',apiSource=b?.browserEvidence?.transport==='official-api';
    const verifiedSource=['verified-original-library-association','verified-original-api-association'].includes(b?.browserEvidence?.integrity);
    // An API source is described as what it is; it never borrows the workbook wording.
    const browserSource=apiSource?'<p>来源：Sharesight 官方 API（合并视图 All Together 分类报表） · 资产分类截至 '+esc(b.asOf)+'。'+(verifiedSource?'API 响应逐行投影、账户范围与响应字节哈希已核验。':'原始全量证据尚未接入本机核验，仅供私密预览，不能作为正式发布来源。')+'</p><p>API 响应接收 '+esc(b.browserEvidence.classificationCapturedAt)+'。报表总额与逐行合计相差 '+(Math.abs(b.browserEvidence.reportTotalDeltaCents)/100).toFixed(2)+' USD，按逐行合计列示。</p>':b?.browserEvidence?'<p>来源：'+(official?'Sharesight 官方工作簿导出':'原浏览器快照（非 API）')+' · 资产分类截至 '+esc(b.asOf)+'。'+(b.browserEvidence.integrity==='verified-original-library-association'?(official?'官方工作簿逐行投影与固定Library版本关联已核验；原工作簿哈希保留于受控转换记录。':'原件字节、Library版本、账户范围及逐行关联已在构建时核验。'):'原始全量证据尚未接入本机核验，仅供私密预览，不能作为正式发布来源。')+'</p>'+(official?'<p>分类原件mtime '+esc(b.browserEvidence.classificationCapturedAt)+'；Exposure原件mtime '+esc(b.browserEvidence.exposureCapturedAt)+'；独立下载完成时间未知。未用复制或查看时间刷新来源。</p>':'<p>原下载 '+esc(b.retrievedAt)+'；导出写入 '+esc(b.browserEvidence.exportLastWrittenAt)+'；分类保存 '+esc(b.browserEvidence.classificationSavedAt)+'，未用于改写快照时间。</p>'):'';
    const source=(apiSource?'<p>账户、持仓、现金及分类均以 Sharesight 记录为准；不读取券商、Flex 或邮件。</p><p>持仓估值 ':'<p>账户、持仓、现金、分类及 Exposure 均以 Sharesight 记录为准；不读取券商、Flex 或邮件。</p><p>Exposure 估值 ')+esc(view.valuationDate)+'；读取 '+esc(view.retrievedAt??'未取得')+'；时间依据 '+esc(view.retrievedAtBasis??'未取得')+'。</p>'+browserSource;
    const coverage=(apiSource?'<p>仅证明原时点开放持仓，不含闭仓／交易历史，不证明未来IB流量；不做ETF穿透，ETF按其自身市值列示。</p><p>报表估值日不是各私募基金的 NAV 日；未取得逐项 NAV 日期时保持未知。</p>':'<p>仅证明原时点开放持仓，不含闭仓／交易历史，不证明未来IB流量；Top500也不代表全ETF底层。</p><p>ETF Residual '+money(Math.round(view.residualUsd*100))+'（占总资产 '+view.residualPortfolioWeightPct.toFixed(2)+'%／占二级 '+view.residualCategoryWeightPct.toFixed(2)+'%）；残余不列作个股。</p><p>Exposure 快照日不是各私募基金的 NAV 日；未取得逐项 NAV 日期时保持未知。</p>')+[...view.limitations,...m.limitations,...(b?.browserEvidence?.limitations||[])].map(x=>'<p>'+esc(x)+'</p>').join('')+(!official&&b?.browserEvidence?.integrity==='verified-original-library-association'?'<p>分类与页面差 '+(b.browserEvidence.classificationDeltaCents/100).toFixed(2)+' USD；Exposure与页面差 '+(b.browserEvidence.exposureDeltaCents/100).toFixed(2)+' USD，保留原差异。</p>':'');
    const cash='<p>Sharesight IB-HK 账面现金：'+money(ib)+'</p><p>Sharesight NOAH-HK 账面现金：'+money(noah)+'</p><p>账面现金池：'+money(pool)+'</p><p>CALL 原额／50%预留／净规划预算：未取得；账面余额不等于实时购买力。</p><p>EXUS · EIMI · USSC：补仓金额未计算。USSC 的10%仅为原补仓预算参考，不是持仓目标。</p><p>现金类资产：'+(a?esc(a.cashLike.map(c=>c.symbol+' '+money(c.valueCents)).join(' · ')||'本次完整分类来源未见非零项'):'未取得')+'；不默认出售。</p><p>成交后投影未计算；没有完整订单证据时，内部风控保持未知。</p>';
    const status='<p class="ratio-key-status" role="status">预算／资本承诺未核实，未生成可执行补仓金额。'+(!b||b.browserEvidence&&!verifiedSource?'完整来源尚未通过本机核验。':'')+(b?.browserEvidence?.migrationPending?'来源转仓尚未核销，保留原账面持仓。':'')+'</p><p class="ratio-key-status">'+esc(view.transferStatus)+'</p>';
    return '<div class="ratio-report"><p>比例管理 · '+esc({weekly:'周报',monthly:'月报','weekly-monthly':'周报／月报',snapshot:'来源快照'}[m.report.kind])+' · 报告目标 '+esc(m.report.targetDate)+' · 非实时</p><p>'+(apiSource?'持仓':'Exposure ')+'来源截至 '+esc(view.valuationDate)+(view.valuationDate!==m.report.targetDate?' · 来源尚未覆盖本期':'')+'</p><p>生成 '+esc(m.report.generatedAt)+(m.report.feeAccountingThrough&&m.report.feeAccountingThrough!==m.report.targetDate?' · 管理费账务截至 '+esc(m.report.feeAccountingThrough)+'，两者日期不同':'')+'</p>'+(m.sourceDates?(apiSource?'<p class="ratio-key-status">资产分类与持仓均截至 '+esc(m.sourceDates.classification)+'，取自同一份 API 报表；管理费保持原日期。</p>':'<p class="ratio-key-status">资产分类截至 '+esc(m.sourceDates.classification)+' · 个股穿透截至 '+esc(m.sourceDates.exposure)+'；各自使用同日来源总额，管理费保持原日期。</p>'):'')+overview+trackedAllocation+distributions+status+exposure+detail('计算口径与合并规则',method)+detail('来源日期与核验记录',source)+detail('覆盖范围、残余与缺项',coverage)+detail('现金与补仓参考说明',cash)+'</div>';
  }
  // Authorization is checked before and after crypto; a late async result can
  // never repopulate a locked or switched manager pane.
  function controller({authorized,identity,onRender,onClear,verify=async()=>{}}){
    let generation=0,model=null;
    const clear=()=>{generation++;model=null;onClear();};
    return {clear,async show(envelope,derive){clear();if(!authorized())return false;const ticket=generation,who=identity();try{const manager=await derive();if(ticket!==generation||!authorized()||identity()!==who)return false;const value=await open(envelope,manager);const proof=await verify(envelope,value);if(ticket!==generation||!authorized()||identity()!==who)return false;model=value;onRender(renderRatioModel(model),model,proof);return true;}catch{if(ticket===generation)clear();return false;}},hasPlaintext(){return model!==null;}};
  }
  return {SCHEMA,RECIPIENT,ENVELOPE,DOMAIN,canonical,digest,encode,decode,recipientScope,deriveManager,deriveSnapshotManager,validateRecipient,validateModel,validateBinding,publication,validatePublication,seal,open,render:renderRatioModel,controller};
}
