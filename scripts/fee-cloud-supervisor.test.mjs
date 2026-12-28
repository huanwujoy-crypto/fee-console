import assert from "node:assert/strict";
import fs from "node:fs";
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from "node:test";
import { consecutiveFailures, diagnosticBody, isValidatedProducer, isIbReadOnlyDiagnostic } from "./fee-cloud-supervisor.mjs";

const run = (conclusion, id, event = "schedule") => ({
  id, status: "completed", conclusion, event,
  producerValidated: conclusion === 'success',
  created_at: `2026-10-01T0${id}:00:00Z`, html_url: `https://github.test/runs/${id}`,
});

test("supervisor escalates only consecutive scheduled or manual producer failures", () => {
  assert.equal(consecutiveFailures([run("failure", 3), run("failure", 2), run("success", 1)]), 2);
  assert.equal(consecutiveFailures([run("failure", 3), run("success", 2), run("failure", 1)]), 1);
  assert.equal(consecutiveFailures([run("failure", 3, "push"), run("failure", 2), run("failure", 1)]), 2);
});

test('outer workflow timeout counts as failure and cancellation does not manufacture one', () => {
  assert.equal(consecutiveFailures([run('timed_out',3),run('cancelled',2),run('timed_out',1)]),2);
  assert.match(diagnosticBody([run('timed_out',3),run('timed_out',1)]),/runs\/3/);
});

test('reviewed IB inspection neither escalates nor resets production failures, including historical scans', () => {
  const diagnostic={...run('failure',9,'workflow_dispatch'),display_title:'IB diagnostic 2026-11-04',
    head_branch:'main',head_sha:'a'.repeat(40),path:'.github/workflows/fee-cloud-producer.yml',actor:{id:283054367},run_attempt:1};
  assert.equal(isIbReadOnlyDiagnostic(diagnostic),true);
  const prior=[run('failure',2),run('failure',1)];
  for(const conclusion of ['failure','timed_out','success','cancelled']){
    const d={...diagnostic,conclusion,producerValidated:true};
    assert.equal(consecutiveFailures([d,...prior]),2);
    assert.doesNotMatch(diagnosticBody([d,...prior]),/runs\/9/);
  }
  for(const change of [d=>d.event='schedule',d=>d.head_branch='other',d=>d.path='other',
    d=>d.actor.id=1,d=>d.run_attempt=2,d=>d.head_sha='invalid',d=>d.display_title='Produce daily 2026-11-04']){
    const d=structuredClone(diagnostic);change(d);
    assert.equal(isIbReadOnlyDiagnostic(d),false);assert.equal(consecutiveFailures([d,...prior]),3);
  }
  const workflow=fs.readFileSync(new URL('../.github/workflows/fee-cloud-supervisor.yml',import.meta.url),'utf8');
  const expression=workflow.match(/    if: \$\{\{ (.+) \}\}/)[1];
  const eligible=Function('github','return ('+expression+')');
  assert.equal(eligible({event:{workflow_run:diagnostic}}),false);
  assert.equal(eligible({event:{workflow_run:{...diagnostic,display_title:'Fee cloud producer'}}}),true);
  assert.equal(eligible({event:{workflow_run:{...diagnostic,actor:{id:1}}}}),true);
});

test('Nov6 read-only inspection neither escalates nor resets production failure history', () => {
  const diagnostic={...run('failure',9,'workflow_dispatch'),display_title:'IB diagnostic 2026-11-06',
    head_branch:'main',head_sha:'a'.repeat(40),path:'.github/workflows/fee-cloud-producer.yml',actor:{id:283054367},run_attempt:1};
  const prior=[run('failure',2),run('failure',1)];
  assert.equal(isIbReadOnlyDiagnostic(diagnostic),true);
  for(const conclusion of ['failure','timed_out','success','cancelled']){
    const d={...diagnostic,conclusion,producerValidated:true};
    assert.equal(consecutiveFailures([d,...prior]),2);
    assert.doesNotMatch(diagnosticBody([d,...prior]),/runs\/9/);
  }
  const old={...diagnostic,id:8,display_title:'IB diagnostic 2026-11-04',html_url:'https://github.test/runs/8'};
  assert.equal(consecutiveFailures([diagnostic,old,...prior]),2);
  assert.doesNotMatch(diagnosticBody([diagnostic,old,...prior]),/runs\/(8|9)/);
});

test('Nov6 supervisor exception is exact and retains actor, event, attempt and code identity gates', () => {
  const diagnostic={...run('failure',9,'workflow_dispatch'),display_title:'IB diagnostic 2026-11-06',
    head_branch:'main',head_sha:'a'.repeat(40),path:'.github/workflows/fee-cloud-producer.yml',actor:{id:283054367},run_attempt:1};
  const prior=[run('failure',2),run('failure',1)];
  const changes=[d=>d.event='schedule',d=>d.head_branch='other',d=>d.path='other',d=>d.actor.id=1,
    d=>d.actor=null,d=>d.run_attempt=2,d=>delete d.run_attempt,d=>d.head_sha='invalid',
    ...['IB diagnostic 2026-11-05','IB diagnostic 2026-11-07','IB diagnostic 2026-11-06 ',
      'ib diagnostic 2026-11-06','IB diagnostic 2026-11-06 extra'].map(name=>d=>d.display_title=name)];
  for(const change of changes){
    const d=structuredClone(diagnostic);change(d);
    assert.equal(isIbReadOnlyDiagnostic(d),false);
    assert.equal(consecutiveFailures([d,...prior]),3);
    assert.match(diagnosticBody([d,...prior]),/runs\/9/);
  }
});

function executionFixture() {
  const now = new Date();
  const execution={id:99,status:'completed',conclusion:'success',event:'schedule',head_branch:'main',head_sha:'a'.repeat(40),
    created_at:new Date(now.getTime()-60000).toISOString(),updated_at:now.toISOString()};
  return {run:execution,jobs:{total_count:1,jobs:[{run_id:execution.id,head_sha:execution.head_sha,status:'completed',conclusion:'success',
    steps:['Read, calculate and validate the encrypted candidate','Create a signed owner candidate']
      .map(name=>({name,status:'completed',conclusion:'success'}))}]}};
}

test('execution reset requires actual source/writer/signing steps and matching job/run identity', () => {
  const f=executionFixture();assert.equal(isValidatedProducer(f.run,f.jobs),true);
  const mutations=[f=>f.jobs.jobs[0].steps[0].conclusion='skipped',f=>f.jobs.jobs[0].steps[1].conclusion='skipped',
    f=>f.jobs.total_count=2,f=>f.jobs.jobs[0].steps.push({...f.jobs.jobs[0].steps[0]}),
    f=>f.run.head_branch='candidate',f=>f.jobs.jobs[0].run_id=1,f=>f.jobs.jobs[0].head_sha='b'.repeat(40),
    f=>f.jobs.jobs[0].status='in_progress',f=>f.jobs.jobs[0].conclusion='failure'];
  for(const change of mutations){const x=executionFixture();change(x);assert.equal(isValidatedProducer(x.run,x.jobs),false);}
  const skip={...run('success',2),producerValidated:false};
  assert.equal(consecutiveFailures([skip,run('failure',3),run('failure',1)]),2);
});
test('public period gate success alone is never validated financial execution',()=>{
  const f=executionFixture();f.jobs.jobs[0].name='produce';
  f.jobs.jobs.push({name:'period',run_id:f.run.id,head_sha:f.run.head_sha,status:'completed',conclusion:'success',steps:[{name:'Plan weekly or final monthly coverage without financial credentials',status:'completed',conclusion:'success'}]});f.jobs.total_count=2;
  assert.equal(isValidatedProducer(f.run,f.jobs),true);
  for(const change of [x=>x.jobs.jobs[0].conclusion='skipped',x=>x.jobs.jobs[1].conclusion='skipped',x=>x.jobs.jobs[1].conclusion='failure',x=>x.jobs.jobs[1].head_sha='b'.repeat(40),x=>x.jobs.jobs[0].name='period',x=>x.jobs.jobs[1].name='unrelated']){
    const x=structuredClone(f);change(x);assert.equal(isValidatedProducer(x.run,x.jobs),false);
  }
});

test('the current producer run shape is recognised: named producing job among skipped gates and diagnostics',()=>{
  const f=executionFixture(),id=f.run.id,sha=f.run.head_sha,job=(name,conclusion,steps=[])=>({name,run_id:id,head_sha:sha,status:'completed',conclusion,steps});
  const produce={...f.jobs.jobs[0],name:'Produce daily 2026-11-16'};
  const jobs=()=>({jobs:[job('ratio-preflight','success'),job('period','success',[{name:'Plan daily coverage and month-end archive without financial credentials',status:'completed',conclusion:'success'}]),
    job('Fee source probe','skipped'),job('IB diagnostic 2026-11-06','skipped'),job('once-admit','skipped'),structuredClone(produce),job('once-finish','skipped'),job('ratio','success')]});
  const shaped=change=>{const j=jobs();change?.(j);j.total_count=j.jobs.length;return isValidatedProducer(f.run,j);};
  assert.equal(shaped(),true);
  // A day that was not due or already published runs no producing job: that is not a validated execution.
  assert.equal(shaped(j=>{j.jobs[5].conclusion='skipped';}),false);
  // Any failed job, a missing gate, a second producing job, an unnamed producer or a skipped step is refused.
  for(const change of [j=>{j.jobs[7].conclusion='failure';},j=>{j.jobs[1].conclusion='skipped';},j=>{j.jobs.splice(1,1);},
    j=>{j.jobs.push({...structuredClone(produce),name:'Produce weekly 2026-11-13'});},j=>{j.jobs[5].name='Produce something';},
    j=>{j.jobs[5].steps[1].conclusion='skipped';},j=>{j.jobs[5].status='in_progress';},j=>{j.jobs[0].run_id=1;}])assert.equal(shaped(change),false);
});

test('actual supervisor closes its issue only after a validated execution, and a new failure posts a comment that notifies', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fee-supervisor-test-'));
  try {
    for(const scenario of ['skip','validated','failure-after-recovery','failure-after-skip','timed-out']) {
      const f=executionFixture(),out=path.join(dir,'observations.json'),preload=path.join(dir,'mock.mjs');
      fs.writeFileSync(preload,`import fs from 'node:fs';const f=${JSON.stringify(f)},scenario=${JSON.stringify(scenario)},observed={mutations:[],jobs:[]};
const flush=()=>fs.writeFileSync(${JSON.stringify(out)},JSON.stringify(observed));
globalThis.fetch=async(url,init={})=>{
 let value;
 if(init.method){observed.mutations.push({method:init.method,body:JSON.parse(init.body)});flush();value={};}
 else if(url.includes('fee-cloud-producer.yml/runs'))value={workflow_runs:scenario==='timed-out'?
   [{...f.run,id:2,conclusion:'timed_out'},{...f.run,id:1,conclusion:'timed_out'}]:scenario.startsWith('failure-')?
   [{...f.run,id:3,conclusion:'failure'},{...f.run,id:2,producerValidated:true},{...f.run,id:1,conclusion:'failure'}]:[f.run]};
 else if(url.includes('/issues?'))value=scenario==='failure-after-recovery'?[]:[{number:1,title:'[fee-cloud] producer needs Codex diagnosis'}];
 else if(url.includes('/jobs?')){const id=Number(new URL(url).pathname.split('/').at(-2));observed.jobs.push(id);flush();value=f.jobs;value.jobs[0].run_id=id;
   if(scenario==='skip'||scenario==='failure-after-skip')value.jobs[0].steps[0].conclusion='skipped';}
 else throw Error('publication or financial request forbidden in supervisor fixture');
 const r=new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});Object.defineProperty(r,'url',{value:url});return r;
};`);
      fs.writeFileSync(out,JSON.stringify({mutations:[],jobs:[]}));
      const result=spawnSync(process.execPath,['--import',preload,new URL('./fee-cloud-supervisor.mjs',import.meta.url).pathname],{
        encoding:'utf8',timeout:10000,env:{PATH:process.env.PATH,GITHUB_REPOSITORY:'huanwujoy-crypto/fee-console',GITHUB_TOKEN:'synthetic-observer-token'}});
      assert.equal(result.status,0,result.stderr);
      const observed=JSON.parse(fs.readFileSync(out));
      assert.doesNotMatch(result.stdout,/HEALTHY/);
      assert.equal(observed.jobs.length,scenario==='timed-out'?0:1);
      // Escalating on an open issue edits its body and adds a comment (only the comment notifies). A validated
      // execution with nothing failed since comments and closes. A skipped run closes nothing.
      assert.equal(observed.mutations.length,['failure-after-skip','timed-out','validated'].includes(scenario)?2:0,scenario);
      const closed=observed.mutations.filter(m=>m.body.state==='closed');
      assert.equal(closed.length,scenario==='validated'?1:0,scenario);
      if(scenario==='validated'){assert.match(result.stdout,/FEE_SUPERVISOR_RECOVERED/);assert.match(observed.mutations[0].body.body,/自动发布已恢复/);assert.equal(observed.mutations[0].method,'POST');}
      if(['failure-after-skip','timed-out'].includes(scenario)){assert.deepEqual(observed.mutations.map(m=>m.method),['PATCH','POST']);assert.match(observed.mutations[1].body.body,/@huanwujoy-crypto/);assert.match(observed.mutations[1].body.body,/Failures in a row: 2/);}
      if(scenario==='failure-after-recovery')assert.match(result.stdout,/WAITING failures=1/);
      if(['failure-after-skip','timed-out'].includes(scenario))assert.match(result.stdout,/ESCALATED failures=2/);
    }
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test("diagnostic issue is amount-free and forbids direct ledger repair", () => {
  const body = diagnosticBody([run("failure", 3), run("failure", 2)]);
  assert.match(body, /Codex repair candidate only/);
  assert.match(body, /^@huanwujoy-crypto /);
  assert.match(body, /Do not edit the formal encrypted ledger/);
  assert.match(body, /https:\/\/github\.test\/runs\/3/);
  assert.doesNotMatch(body, /\$[0-9]/);
});

test("supervisor workflow has no source or ledger secrets", () => {
  const workflow = fs.readFileSync(new URL("../.github/workflows/fee-cloud-supervisor.yml", import.meta.url), "utf8");
  assert.match(workflow, /workflow_run:/);
  assert.match(workflow, /Fee console cloud producer/);
  assert.match(workflow, /actions: read/);
  assert.match(workflow, /issues: write/);
  assert.doesNotMatch(workflow, /FEE_DATA_KEY|FEE_ECON_GIST_ID|SHARESIGHT|id-token: write/);
});

// Public-only observation must also detect a producer that never started.
import './fee-observation.test.mjs';
