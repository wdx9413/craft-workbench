import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {stageRuntime} from '../desktop/scripts/prepare-sidecar.mjs';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {queue,start} from '../scripts/desk.mjs';
import {openLedger,outcomes} from '../scripts/ledger.mjs';
import {executable} from '../scripts/pilot.mjs';
import {craftTurn,probeCraft} from '../scripts/craft-exec.mjs';
import {related,conversations} from '../desk/work.js';

// A real child process, with only the external API boundary replaced.
const cli=`import {appendFileSync,mkdirSync,readFileSync} from 'node:fs';
import {parseArgs as requireArgs} from 'node:util';
const args=process.argv.slice(2),mode=process.env.MODE;
const input=readFileSync(0,'utf8');
appendFileSync(process.env.CALLS,JSON.stringify({args,input,cwd:process.cwd(),task:process.env.CRAFT_WORKBENCH_TASK_ID,read:process.env.CRAFT_CTX_READ_ONLY})+'\\n');
const protocol='craft.exec.v1',model='api-test';
if(args.includes('--probe')){
  if(mode==='new-parent-repo')mkdirSync('../.git');
  if(mode==='old')console.log('wrong');
  else if(mode==='hang-probe')setTimeout(()=>{},30000);
  else if(mode==='bad-ready')console.log(JSON.stringify({protocol,ready:'true',model,reason:null,target:process.env.TARGET}));
  else if(mode==='bad-reason')console.log(JSON.stringify({protocol,ready:true,model,reason:{},target:process.env.TARGET}));
  else console.log(JSON.stringify({protocol,ready:mode!=='unconfigured',model:mode==='null-model'?null:model,reason:mode==='unconfigured'?'missing key':null,target:process.env.TARGET}));
}else{
  const {values}=requireArgs({args,allowPositionals:true,options:{json:{type:'boolean'},'read-only':{type:'boolean'},resume:{type:'string'},'expect-model':{type:'string'},'expect-target':{type:'string'}}});
  const sessionId=mode==='unsafe'?'../../wrong':mode==='different'?'other':values.resume??'_safe-01';
  const status=['blocked','failed'].includes(mode)?mode:'needs_review';
  const row={protocol,sessionId,status,text:'answer: '+input,model,usage:{input:4,output:2}};
  if(mode==='usage')row.usage.input=-1;
  if(mode==='long'){row.sessionId='long-answer';row.text='x'.repeat(32001);}
  if(mode?.startsWith('exit-')){
    row.status=mode==='exit-failed'?'failed':'blocked';
    if(row.status==='blocked'){row.sessionId=null;row.model=null;}
    if(mode==='exit-mixed')row.model=model;
    row.text='检查同一目录。 api_key='+['not','real'].join('-');
    process.stderr.write('internal diagnostic must not appear');
    process.exitCode=mode==='exit-other'?2:1;
  }
  if(mode?.includes('unsent')){
    row.dispatched=false;
    if(mode!=='exit-unsent-usage')delete row.usage;
    if(mode==='exit-unsent-ok')process.exitCode=0;
    if(mode==='exit-unsent-session'){row.sessionId=sessionId;row.model=model;}
  }
  if(mode==='control'){row.sessionId='control-only';row.text=String.fromCharCode(27);}
  if(mode==='noUsage')delete row.usage;
  if(mode==='version')row.protocol='other';
  if(mode==='unexpected')row.status='success';
  if(mode==='empty')row.text=' ';
  console.log(mode==='bad'?'bad':JSON.stringify(row));
  if(mode==='extra')console.log('{}');
  if(mode==='nonzero')process.exitCode=1;
  if(mode==='hang')setTimeout(()=>{},30000);
}`;
function fixture(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'craft-agent-')));
  const dirs=['one','two'].map(name=>join(root,name));
  for(const dir of dirs)mkdirSync(dir);
  const env={HOME:root,USERPROFILE:root,PATH:'',TARGET:'sha256:'+'a'.repeat(64),CRAFT_EXECUTABLE:join(root,'craft cli.mjs'),CALLS:join(root,'calls')};
  writeFileSync(env.CRAFT_EXECUTABLE,cli);
  writeFileSync(env.CALLS,'');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {root,dirs,env,calls:()=>readFileSync(env.CALLS,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))};
}
const submit=(opts={})=>({action:'submit',id:randomUUID(),kind:'research',permission:'read',project:0,client:'craft',expectModel:'api-test',expectTarget:'sha256:'+'a'.repeat(64),text:'只读分析 $HOME\n第二行',...opts});
async function waitFor(check){
  const end=Date.now()+8000;
  while(!check()){
    assert.ok(Date.now()<end,'timed out waiting for child process');
    await delay(15);
  }
}

test('the staged desktop runtime can probe Craft outside the source tree and shuts down on stdin close',async t=>{
  const {root,env,calls}=fixture(t),dest=join(root,'app');
  await stageRuntime(dest,process.execPath);
  const child=spawn(join(dest,process.platform==='win32'?'node.exe':'node'),['scripts/desktop.mjs'],{
    cwd:dest,windowsHide:true,timeout:20000,env:{...env,SystemRoot:process.env.SystemRoot,CRAFT_DATA_DIR:join(root,'data'),TEMP:root,TMP:root}
  });
  const closed=once(child,'close');
  try{
    const lines=createInterface({input:child.stdout});
    const {value}=await lines[Symbol.asyncIterator]().next();
    assert.ok(value?.startsWith('Craft API: http://127.0.0.1:'),'the staged sidecar did not start');
    const {origin,hash}=new URL(value.slice('Craft API: '.length));
    const response=await fetch(origin+'/api/desk',{method:'POST',headers:{'Content-Type':'application/json',authorization:'Bearer '+hash.slice(7)},
      body:JSON.stringify({action:'craftProbe',project:0}),signal:AbortSignal.timeout(10000)});
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{ready:true,reason:null,model:'api-test',target:env.TARGET});
    assert.deepEqual(calls().map(call=>call.input),['']);
  }finally{child.stdin.end();await closed;}
  assert.equal(child.exitCode,0);
});

test('web and packaged API run an explicit craft request in one directory and resume only that session',async t=>{
  const {env,dirs,calls}=fixture(t);
  for(const desktop of [false,true]){
    const desk=await start(dirs,{env,quiet:true,desktop,discover(){throw Error();}});
    t.after(desk.close);
    const {origin,hash}=new URL(desk.url);
    const post=async body=>{
      const res=await fetch(origin+(desktop?'/api/desk':'/desk'),{method:'POST',body:JSON.stringify(body),headers:{
        ...(desktop?{}:{origin}),'Content-Type':'application/json',authorization:'Bearer '+hash.slice(desktop?7:1)}});
      return {code:res.status,...await res.json()};
    };
    const unrelated=await post({action:'notes',op:'discover',id:randomUUID()});
    assert.equal(unrelated.code,409);assert.equal(unrelated.errorCode,undefined);assert.match(unrelated.error,/核对/);
    assert.deepEqual(await post({action:'craftProbe',project:0}),{code:200,ready:true,reason:null,model:'api-test',target:env.TARGET});
    const first=submit();
    const sent=await post(first);
    assert.equal(sent.code,200);
    assert.deepEqual(sent.clients,[]);
    assert.equal(sent.defaultPilot,'');
    const complete=async id=>{
      let data;
      for(let i=0;i<200;i++){
        data=await post({action:'status'});
        if(data.jobs.at(-1)?.ended)break;
        await delay(25);
      }
      const job=data.jobs.at(-1);
      assert.equal(job.state,'review');assert.equal(job.outcome,'result');
      assert.equal(job.resumeCommand,'craft resume _safe-01');assert.equal(job.resumable,true);
      assert.equal(job.canHandoff,false);assert.equal(job.canEvaluate,true);
      assert.equal(job.model,'api-test');assert.equal(data.stats.execution.input,4*data.jobs.length);
      assert.equal(JSON.stringify(data).includes('answer:'),false);
      assert.equal((await post({action:'output',id})).text,'answer: '+first.text);
      assert.deepEqual(related(conversations(data.jobs),null,'继续',null),[]);
    };
    await complete(first.id);
    const duplicate=await post(submit({sessionId:'_safe-01'}));
    assert.equal(duplicate.code,409);assert.equal(duplicate.errorCode,'craft_owned');assert.match(duplicate.error,/历史/);
    assert.equal((await post(submit({parent:first.id,project:1}))).code,409);
    assert.equal((await post(submit({parent:first.id,client:'codex'}))).code,409);
    const second=submit({parent:first.id});
    assert.equal((await post(second)).code,200);
    await complete(second.id);
    const requests=calls().slice(-4);
    const args=['exec','--json','--read-only','--expect-model','api-test','--expect-target',env.TARGET];
    assert.deepEqual(requests.map(r=>r.args),[['exec','--probe'],[...args,'-'],['exec','--probe'],[...args,'--resume=_safe-01','-']]);
    assert.deepEqual(requests.map(r=>r.input),['',first.text,'',first.text]);
    assert.ok(requests.every(r=>r.cwd===dirs[0]&&r.read==='1'));
    assert.equal(requests.at(-1).task,first.id);
    assert.equal((await post({action:'accept',id:second.id})).stats.accepted,1);
  }
});

test('craft is excluded from automatic selection, permission escalation, pipelines, references and attachment paths',async t=>{
  const {env,dirs,calls}=fixture(t);
  const q=queue(dirs,{env,find:(name,e)=>name==='codex'?'codex':executable(name,e)});t.after(()=>q.close());
  assert.equal(q.suggest('research').client,'codex');
  for(const patch of [{permission:'ask'},{automatic:true},{allow:true},{attachmentIds:['file']},{extraDirs:[dirs[1]]},{refs:[{}]},
    {handoffFrom:randomUUID()},{pipeline:[{client:'codex'}]},{reviewOf:randomUUID()},{modelOverride:'x'},{sessionId:'../bad'},
    {sessionId:'a'.repeat(129)},{sessionId:''},{client:'codex',sessionId:'s'},{text:'修改文件'},{action:'routine',op:'create'},
    {text:'停止'},{text:'每天检查测试结果'},{text:'撤回上一条'},{text:'部署到生产环境'},{text:null},{briefing:true},{planning:true}]){
    assert.throws(()=>q.apply(submit(patch)),undefined,JSON.stringify(patch));
  }
  assert.deepEqual(calls(),[]);
  const first=submit({sessionId:'-imported_1'});q.apply(first);
  assert.throws(()=>q.apply({...submit(),action:'followup',parent:first.id,client:undefined}));
  await waitFor(()=>q.snapshot().jobs[0].ended);
  assert.equal(q.snapshot().jobs[0].resumeCommand,'craft resume -- -imported_1');
  assert.ok(calls().at(-1).args.includes('--resume=-imported_1'));
  assert.throws(()=>q.reference(first.id,0));
  assert.throws(()=>q.apply(submit({client:'codex',handoffFrom:first.id})));
  assert.throws(()=>q.apply(submit({parent:first.id,sessionId:'other'})));
  assert.equal(calls().length,2);
});

test('direct API checks the displayed model and target again before sending the question',async t=>{
  const {env,dirs,calls}=fixture(t);
  env.TARGET='sha256:'+'a'.repeat(64);
  const q=queue(dirs,{env});t.after(()=>q.close());
  const view=await q.craftProbe(0);
  assert.equal(view.target,env.TARGET);
  for(const patch of [{expectModel:'different'},{expectTarget:'sha256:'+'b'.repeat(64)},{expectModel:undefined},{expectTarget:undefined}]){
    q.apply(submit(patch));
    await waitFor(()=>q.snapshot().jobs.at(-1).ended);
    assert.equal(q.snapshot().jobs.at(-1).craftError,'changed');
  }
  assert.ok(calls().every(r=>!r.input));
  q.apply(submit({expectModel:view.model,expectTarget:view.target}));
  await waitFor(()=>q.snapshot().jobs.at(-1).ended);
  assert.deepEqual(calls().at(-1).args.slice(-3),['--expect-target',view.target,'-']);
  assert.equal(q.snapshot().jobs.at(-1).state,'review');
  env.TARGET='unsafe';assert.equal((await q.craftProbe(0)).ready,false);
  delete env.TARGET;assert.equal((await q.craftProbe(0)).ready,false);
});

test('creating a parent repository during a probe invalidates the directory lock before any goal is sent',async t=>{
  const {env,dirs,calls}=fixture(t);
  env.MODE='new-parent-repo';
  const q=queue(dirs,{env});t.after(()=>q.close());
  q.apply(submit());await waitFor(()=>q.snapshot().jobs.at(-1).ended);
  assert.equal(q.snapshot().jobs.at(-1).craftError,'directory');
  assert.equal(calls().length,1);
  assert.equal(calls()[0].input,'');
});

test('missing, incompatible, nested and unconfigured craft never receive a goal or invoke fallback',async t=>{
  const {env,dirs,calls}=fixture(t);
  const q=queue(dirs,{env,find:(name,e)=>name==='craft'&&e.MODE!=='missing'?executable(name,e):name==='codex'?'codex':undefined});
  t.after(()=>q.close());
  for(const [mode,reason] of [['missing','missing'],['unconfigured','unconfigured'],['old','invalid'],['nested','nested']]){
    env.MODE=mode;
    if(mode==='nested')env.CRAFT_WORKBENCH_TASK_ID='parent';
    const result=await q.craftProbe(0);
    assert.deepEqual(result,{ready:false,reason,model:null});
    q.apply(submit());
    await waitFor(()=>q.snapshot().jobs.at(-1).ended);
    const job=q.snapshot().jobs.at(-1);
    assert.equal(job.state,'failed');assert.equal(job.craftError,reason);assert.equal(job.canEvaluate,false);
  }
  assert.equal(calls().length,4);assert.ok(calls().every(r=>!r.input));
});

test('craft waits for process close, rejects malformed packets and keeps blocked, failed and stopped turns out of acceptance',async t=>{
  const {env,dirs,calls}=fixture(t);
  const q=queue(dirs,{env});t.after(()=>q.close());
  for(const mode of ['extra','nonzero','bad','unsafe','different','version','unexpected','usage','empty','failed','blocked','hang']){
    env.MODE=mode;
    const request=submit(mode==='different'?{sessionId:'expected'}:{});
    q.apply(request);
    if(mode==='hang'){
      await waitFor(()=>calls().length===24);
      assert.equal(q.snapshot().jobs.at(-1).state,'running');
      q.apply({id:request.id,action:'stop'});
    }
    await waitFor(()=>q.snapshot().jobs.at(-1).ended);
    const job=q.snapshot().jobs.at(-1);
    assert.equal(job.state,mode==='blocked'?'review':mode==='hang'?'cancelled':'failed',mode);
    assert.equal(job.outcome,mode==='blocked'?'blocked':undefined,mode);
    assert.equal(job.canEvaluate,false);assert.equal(job.canHandoff,false);
    assert.equal(job.resumable,false);
    assert.throws(()=>q.apply({action:'accept',id:request.id}));
    if(!['failed','blocked'].includes(mode))assert.equal(q.output(request.id),'');
  }
  assert.equal(q.snapshot().stats.accepted,0);
});

test('a stop racing a valid final packet discards the result and signals just the direct Unix child',async t=>{
  const {env,dirs,calls}=fixture(t);
  let signal;
  const ledger={rows:()=>[],close(){},save(j){
    if(j.state==='running'&&j.started)queueMicrotask(()=>{
      const child=j.child;
      // Race the real stdout packet against cancellation before execFile resolves.
      child.stdout.once('data',()=>{
        const platform=Object.getOwnPropertyDescriptor(process,'platform');
        try{
          Object.defineProperty(process,'platform',{value:'linux'});
          t.mock.method(child,'kill',name=>{signal=name;return false;});
          q.apply({id:j.id,action:'stop'});
        }finally{Object.defineProperty(process,'platform',platform);}
      });
    });
  }};
  const q=queue(dirs,{env,ledger});t.after(()=>q.close());
  const request=submit();q.apply(request);
  await waitFor(()=>q.snapshot().jobs[0].ended);
  const [job]=q.snapshot().jobs;
  assert.equal(signal,'SIGKILL');assert.equal(job.state,'cancelled');
  assert.equal(job.resumable,false);assert.equal(job.canEvaluate,false);
  assert.equal(q.output(request.id),'');assert.equal(calls().filter(row=>row.input).length,1);
});

test('craft session command survives ledger restart without persisting the prompt or response',async t=>{
  const {env,dirs,root}=fixture(t),data=join(root,'db');
  const first=queue(dirs,{env,ledger:openLedger(data)});
  const request=submit();first.apply(request);
  await waitFor(()=>first.snapshot().jobs[0].ended);first.close();
  const ledger=openLedger(data);
  assert.ok(!JSON.stringify(ledger.rows()).includes(request.text.slice(0,4)));
  const q=queue(dirs,{env,ledger});
  try{
    const job=q.snapshot().jobs[0];
    assert.equal(job.resumeCommand,'craft resume _safe-01');assert.equal(job.canEvaluate,false);
    assert.throws(()=>q.apply(submit({sessionId:'_safe-01'})),/历史/);
    assert.equal(job.target,env.TARGET);assert.equal(job.model,'api-test');
    q.apply(submit({parent:request.id,expectModel:job.model,expectTarget:job.target}));await waitFor(()=>q.snapshot().jobs.at(-1).ended);
    assert.equal(q.snapshot().jobs.at(-1).task,request.id);
    assert.equal(q.snapshot().jobs.at(-1).outcome,'result');
  }finally{q.close();}
});

test('craft handles missing usage, long and control-only replies and rejects stale workspace probes',async t=>{
  const {env,dirs,root}=fixture(t);
  const q=queue(dirs,{env});t.after(()=>q.close());
  for(const mode of ['noUsage','long','control','null-model','bad-ready','bad-reason']){
    env.MODE=mode;q.apply(submit());
    await waitFor(()=>q.snapshot().jobs.at(-1).ended);
    const job=q.snapshot().jobs.at(-1);
    if(mode==='noUsage'){
      assert.equal(job.state,'review');assert.equal(job.usage,undefined);
      assert.equal(q.snapshot().stats.execution.measured,0);
    }else if(mode==='long'){
      assert.equal(job.outcome,'unchecked');assert.equal(job.canEvaluate,false);
    }else assert.equal(job.state,'failed');
  }
  assert.equal((await q.craftProbe(-1)).reason,'directory');
  rmSync(dirs[1],{recursive:true});
  assert.equal((await q.craftProbe(1)).reason,'directory');
  await assert.rejects(craftTurn(process.execPath,{root,permission:'ask'},env,1000,{}),/scope/);
  await assert.rejects(craftTurn(process.execPath,{root,permission:'read',session:'..'},env,1000,{}),/scope/);
  assert.equal((await probeCraft(process.execPath,root,env)).ready,false);
});

test('a broken input pipe invalidates an otherwise successful response',async t=>{
  const {env,dirs}=fixture(t);
  const job={root:dirs[0],permission:'read',text:'inspect',task:randomUUID(),
    set child(child){queueMicrotask(()=>child.stdin.emit('error',Object.assign(Error('pipe closed'),{code:'EPIPE'})));}};
  const probe=await probeCraft(env.CRAFT_EXECUTABLE,job.root,env);
  await assert.rejects(craftTurn(env.CRAFT_EXECUTABLE,job,env,8000,probe),/Invalid Craft stream/);
});

test('closing during a probe neither dispatches the question nor leaves a workspace locked',async t=>{
  const {env,dirs,calls}=fixture(t);env.MODE='hang-probe';
  let closed=false;
  const q=queue(dirs,{env,ledger:{rows:()=>[],save(){},close(){closed=true;}}});
  q.apply(submit());await waitFor(()=>calls().length===1);
  q.close();await waitFor(()=>closed);
  assert.equal(q.snapshot().jobs.at(-1).state,'cancelled');
  assert.equal(calls().length,1);assert.equal(calls()[0].input,'');
});

test('explicit legacy access survives restart, while absent preferences and exhausted craft fail closed',async t=>{
  const {root,dirs,env}=fixture(t),configPath=join(root,'config.json');
  for(const [labs,expected] of [[{fastExec:true},true],[{fastExec:false},false],[{},false],[{fastExec:true,unrestrictedExec:false},false]]){
    writeFileSync(configPath,JSON.stringify({labs}));
    const q=queue(dirs,{env:{...env,CRAFT_PILOT_EXHAUSTED:'craft'},configPath});
    assert.equal(q.snapshot().settings.labs.unrestrictedExec,expected);
    assert.equal((await q.craftProbe(0)).ready,false);q.close();
  }
  const local=join(root,'node_modules','.bin');mkdirSync(local,{recursive:true});
  writeFileSync(join(local,'craft.exe'),'not a CLI');
  assert.equal(executable('craft',{HOME:root,PATH:local},'win32'),undefined);
  const global=join(root,'node_modules','craft','dist','core');mkdirSync(global,{recursive:true});
  writeFileSync(join(global,'cli.js'),'');
  assert.equal(executable('craft',{HOME:root,PATH:root},'win32'),join(global,'cli.js'));
  assert.equal(executable('craft',{HOME:root,PATH:root,CRAFT_EXECUTABLE:'relative'},'win32'),undefined);
  const shell=join(root,'craft.cmd');writeFileSync(shell,'not executable by Desk');
  assert.equal(executable('craft',{HOME:root,PATH:root,CRAFT_EXECUTABLE:shell},'win32'),undefined);
  writeFileSync(configPath,JSON.stringify({labs:{unrestrictedExec:true}}));
  const old=queue(dirs,{env,configPath,ledger:{rows:()=>[],guidance:()=>({labs:{fastExec:false}}),close(){}}});
  try{assert.equal(old.snapshot().settings.labs.unrestrictedExec,false);}finally{old.close();}
});

test('exit 1 preserves only valid blocked or failed diagnostics, never success or raw stderr',async t=>{
  const {env,dirs,calls}=fixture(t);
  const q=queue(dirs,{env});t.after(()=>q.close());
  for(const mode of ['exit-blocked','exit-failed','exit-mixed','exit-other','nonzero']){
    env.MODE=mode;
    const item=submit();q.apply(item);await waitFor(()=>q.snapshot().jobs.at(-1).ended);
    const job=q.snapshot().jobs.at(-1);
    assert.equal(job.outcome,mode==='exit-blocked'?'blocked':undefined);
    assert.equal(job.state,mode==='exit-blocked'?'review':'failed');
    assert.equal(job.canEvaluate,false);assert.equal(job.canHandoff,false);assert.equal(job.resumable,false);
    assert.equal(q.output(item.id),['exit-blocked','exit-failed'].includes(mode)?'检查同一目录。 [REDACTED]':'');
    assert.doesNotMatch(JSON.stringify(q.snapshot()),/not-real|internal diagnostic/);
  }
  assert.equal(calls().filter(row=>row.input).length,5);
});

test('a confirmed pre-dispatch rejection preserves only the owning parent session; a user may resume after restart',async t=>{
  const {env,dirs,root,calls}=fixture(t),data=join(root,'db');
  let q=queue(dirs,{env,ledger:openLedger(data)});
  const send=async options=>{
    const item=submit(options);q.apply(item);await waitFor(()=>q.snapshot().jobs.at(-1).ended);
    return q.snapshot().jobs.at(-1);
  };
  try{
    env.MODE='exit-unsent';
    const imported=await send({sessionId:'unconfirmed'});assert.equal(imported.resumable,false);
    delete env.MODE;
    const first=await send({});
    env.MODE='exit-unsent';
    const blocked=await send({parent:first.id});
    assert.equal(blocked.craftError,'changed');assert.equal(blocked.canEvaluate,false);
    assert.equal(blocked.started,undefined);assert.equal(blocked.resumeCommand,first.resumeCommand);
    assert.equal(blocked.target,env.TARGET);assert.equal(blocked.model,'api-test');
    q.close();q=queue(dirs,{env,ledger:openLedger(data)});
    assert.deepEqual(q.snapshot().jobs.map(j=>j.resumable),[false,false,true]);
    assert.throws(()=>q.apply(submit({sessionId:'_safe-01'})),/历史/);
    assert.throws(()=>q.apply(submit({parent:first.id})));
    assert.equal(calls().filter(c=>c.input).length,3);
    delete env.MODE;
    const again=await send({parent:blocked.id});assert.equal(again.outcome,'result');
    assert.equal(calls().at(-1).task,first.id);assert.ok(calls().at(-1).args.includes('--resume=_safe-01'));
    env.MODE='exit-blocked';
    const unknown=await send({parent:again.id});assert.equal(unknown.resumable,false);
    assert.equal(unknown.outcome,'blocked');assert.ok(unknown.started);
    assert.equal(calls().filter(c=>c.input).length,5);
  }finally{q.close();}
});

test('inconsistent pre-dispatch packets never restore or advertise a session',async t=>{
  const {env,dirs}=fixture(t);
  for(const mode of ['exit-unsent-usage','exit-unsent-ok','exit-unsent-session','unsent']){
    env.MODE=mode;
    const q=queue(dirs,{env});t.after(()=>q.close());
    q.apply(submit());await waitFor(()=>q.snapshot().jobs[0].ended);
    const [job]=q.snapshot().jobs;
    assert.equal(job.craftError,'invalid',mode);assert.equal(job.resumable,false);assert.equal(job.canEvaluate,false);
  }
});

test('only the newest turn of the owning task can resume a Craft session in a workspace',async t=>{
  const {env,dirs,calls}=fixture(t);
  const q=queue(dirs,{env});t.after(()=>q.close());
  const first=submit();q.apply(first);await waitFor(()=>q.snapshot().jobs[0].ended);
  const sessionId='_safe-01';
  assert.throws(()=>q.apply(submit({sessionId})),/历史/);
  const second=submit({parent:first.id});q.apply(second);
  await waitFor(()=>q.snapshot().jobs.at(-1).ended);
  assert.equal(calls().at(-1).task,first.id);assert.ok(calls().at(-1).args.includes('--resume='+sessionId));
  assert.throws(()=>q.apply(submit({parent:first.id})));
  assert.throws(()=>q.apply(submit({sessionId})),/历史/);
  const other=submit({sessionId,project:1});q.apply(other);
  assert.throws(()=>q.apply(submit({sessionId,project:1})),/历史/);
  await waitFor(()=>q.snapshot().jobs.at(-1).ended);
  assert.equal(q.snapshot().jobs.at(-1).task,other.id);
  assert.deepEqual(q.snapshot().jobs.map(j=>j.resumable),[false,true,true]);
  assert.equal(calls().length,6);
  q.apply(submit());await waitFor(()=>q.snapshot().jobs.at(-1).ended);
  assert.equal(q.snapshot().jobs.at(-1).craftError,'owned');
  assert.equal(q.snapshot().jobs.at(-1).canEvaluate,false);
});

test('a failed preflight keeps the prior session usable after restoring its endpoint, without resending',async t=>{
  const {env,dirs,calls}=fixture(t);
  const q=queue(dirs,{env});t.after(()=>q.close());
  const initial=submit();q.apply(initial);await waitFor(()=>q.snapshot().jobs.at(-1).ended);
  const target=env.TARGET;
  env.TARGET='sha256:'+'b'.repeat(64);
  q.apply(submit({parent:initial.id}));await waitFor(()=>q.snapshot().jobs.at(-1).ended);
  const stopped=q.snapshot().jobs.at(-1);
  assert.equal(stopped.state,'failed');assert.equal(stopped.craftError,'changed');
  assert.equal(stopped.canEvaluate,false);assert.equal(stopped.resumable,true);
  assert.equal(stopped.resumeCommand,'craft resume _safe-01');
  assert.equal(calls().filter(row=>row.input).length,1);
  env.TARGET=target;
  q.apply(submit({parent:stopped.id,expectModel:stopped.model,expectTarget:stopped.target,text:'请继续核对'}));
  await waitFor(()=>q.snapshot().jobs.at(-1).ended);
  assert.equal(q.snapshot().jobs.at(-1).outcome,'result');
  assert.deepEqual(calls().filter(row=>row.input).map(row=>row.input),[initial.text,'请继续核对']);
});

test('a failed start checkpoint and a cancelled queued follow-up both preserve the confirmed destination',async t=>{
  const {env,dirs,calls}=fixture(t);
  const first=submit(),failed=submit({parent:first.id}),later=submit({parent:failed.id});
  const ledger={rows:()=>[],close(){},save(j){
    if(j.id===failed.id&&j.started&&j.state==='running')throw Error('disk full');
  }};
  const q=queue(dirs,{env,ledger});t.after(()=>q.close());
  q.apply(first);await waitFor(()=>q.snapshot().jobs[0].ended);
  const original=q.snapshot().jobs[0];
  q.apply(failed);await waitFor(()=>q.snapshot().jobs[1].ended);
  const blocked=q.snapshot().jobs[1];
  assert.equal(blocked.craftError,'storage');assert.equal(blocked.started,undefined);
  assert.equal(blocked.resumable,true);assert.equal(blocked.target,original.target);
  assert.equal(q.snapshot().stats.execution.runs,1);
  q.apply(submit({sessionId:'unrelated'}));q.apply(later);
  assert.equal(q.snapshot().jobs.at(-1).state,'queued');
  q.apply({action:'stop',id:later.id});
  const last=q.snapshot().jobs.at(-1);
  assert.equal(last.state,'cancelled');assert.equal(last.resumable,true);
  assert.equal(last.target,original.target);assert.equal(last.model,original.model);
  assert.equal(last.resumeCommand,original.resumeCommand);
  q.apply(submit({parent:last.id,expectModel:last.model,expectTarget:last.target}));
  await waitFor(()=>q.snapshot().jobs.at(-1).ended);
  assert.equal(q.snapshot().jobs.at(-1).outcome,'result');
  assert.equal(calls().filter(r=>r.task===first.id&&r.input).length,2);
});

test('an import with a damaged reply cannot be submitted again under a new task, even after restart', async t=>{
  const {env,dirs,root,calls}=fixture(t),db=join(root,'import');
  let q=queue(dirs,{env,ledger:openLedger(db)});
  try{
    env.MODE='bad';
    const item=submit({sessionId:'terminal-session'});q.apply(item);
    await waitFor(()=>q.snapshot().jobs[0].ended);
    for(let i=0;i<2;i++){
      const [row]=q.snapshot().jobs;
      assert.equal(row.state,'failed');assert.equal(row.resumable,false);
      assert.equal(row.resumeCommand,undefined);assert.equal(row.canEvaluate,false);
      assert.throws(()=>q.apply(submit({sessionId:item.sessionId})),/历史/);
      assert.throws(()=>q.apply(submit({parent:item.id})));
      if(i===0){q.close();q=queue(dirs,{env,ledger:openLedger(db)});}
    }
    assert.equal(calls().filter(r=>r.input).length,1);
  }finally{q.close();}
});

test('a bare continue only follows a matching read-only Craft turn after restart',async t=>{
  const {env,dirs,root,calls}=fixture(t),db=join(root,'continue');
  const first=submit();let q=queue(dirs,{env,ledger:openLedger(db)});
  try{
    for(const text of ['继续','请继续吧。','Continue','続けて'])assert.throws(()=>q.apply(submit({text})));
    q.apply(first);await waitFor(()=>q.snapshot().jobs[0].ended);q.close();
    q=queue(dirs,{env,ledger:openLedger(db)});
    const follow=submit({parent:first.id,text:'继续'});
    for(const patch of [{permission:'ask'},{parent:randomUUID()},{project:1},{text:'继续修改'},{text:'继续执行'},{text:'继续，写入文件'},
      {text:'continue and edit files'},{text:'继续，部署到生产环境'},{text:'停止'}])assert.throws(()=>q.apply({...follow,...patch}));
    q.apply(follow);await waitFor(()=>q.snapshot().jobs.at(-1).ended);
    assert.equal(q.snapshot().jobs.at(-1).outcome,'result');
    assert.throws(()=>q.apply({...follow,id:randomUUID()}));
    assert.equal(calls().length,4);
    const last=calls().at(-1);
    assert.equal(last.input,'继续');assert.equal(last.task,first.id);
    assert.ok(last.args.includes('--read-only')&&last.args.includes('--resume=_safe-01'));
  }finally{q.close();}
});

test('an interrupted Craft dispatch retains ownership but does not offer to repeat the question',async t=>{
  const {env,dirs,root,calls}=fixture(t),db=join(root,'ledger');
  const item=submit();let q=queue(dirs,{env,ledger:openLedger(db)});
  try{
    q.apply(item);await waitFor(()=>q.snapshot().jobs[0].ended);q.close();
    const store=openLedger(db);
    const [row]=store.rows();
    store.save({...row,state:'running',ended:undefined,outcome:undefined});store.close();
    q=queue(dirs,{env,ledger:openLedger(db)});
    const [unknown]=q.snapshot().jobs;
    assert.equal(unknown.state,'unknown');assert.equal(unknown.resumeCommand,undefined);
    q.apply({action:'reconcile',id:item.id,allow:true});
    assert.equal(q.snapshot().jobs[0].resumable,false);
    assert.throws(()=>q.apply(submit({parent:item.id})));
    assert.throws(()=>q.apply(submit({sessionId:row.session})),/历史/);
    assert.equal(calls().filter(r=>r.input).length,1);
  }finally{q.close();}
});

test('a queued import cannot steal a session returned by an earlier running turn',async t=>{
  const {env,dirs,calls}=fixture(t);
  const q=queue(dirs,{env});t.after(()=>q.close());
  const first=submit();q.apply(first);
  q.apply(submit({sessionId:'_safe-01'}));
  assert.equal(q.snapshot().jobs[1].state,'queued');
  await waitFor(()=>q.snapshot().jobs[1].ended);
  assert.equal(q.snapshot().jobs[1].craftError,'owned');
  assert.equal(q.snapshot().jobs[0].resumable,true);
  assert.equal(calls().length,2);
});

test('a failed Craft ledger save never publishes success, leaks a rejection or strands the next turn',async t=>{
  for(const fault of ['running','started','result','persistent']){
    const {env,dirs,calls}=fixture(t);
    const first=submit();
    const ledger={rows:()=>[],close(){},save(j){
      if(j.id!==first.id||j.state==='queued')return;
      if(fault==='persistent'||fault==='running'&&j.state==='running'||fault==='started'&&j.started&&j.state==='running'||fault==='result'&&j.state==='review')throw Error('disk full');
    }};
    const q=queue(dirs,{env,ledger});t.after(()=>q.close());
    q.apply(first);q.apply(submit({sessionId:'next'}));
    await waitFor(()=>q.snapshot().jobs.at(-1).ended);
    const [bad,good]=q.snapshot().jobs;
    assert.equal(bad.state,'failed');assert.equal(bad.craftError,'storage');
    assert.equal(bad.canEvaluate,false);assert.equal(bad.outcome,undefined);assert.equal(q.output(first.id),'');
    assert.equal(good.state,'review');assert.equal(q.snapshot().stats.accepted,0);
    assert.equal(calls().filter(r=>r.input).length,fault==='result'?2:1);
  }
});

test('weekly stats separate actual decisions from interruption rounds and returned from accepted goals',()=>{
  const now=Date.now(),base={kind:'research',client:'codex',automatic:true,created:now-50,started:now-40,ended:now,state:'review',outcome:'result'};
  const rows=[{id:'one',decisions:2,confirmedRisk:true},{id:'two',outcome:'choice'},{id:'three'},
    {id:'four',state:'accepted',feedback:'accept'},{id:'five',state:'revise',feedback:'revise'},
    {id:'six',state:'failed',outcome:undefined},{id:'seven',outcome:'blocked'},{id:'eight',outcome:'unchecked'},
    {id:'nine',state:'running',ended:undefined,outcome:undefined}];
  const stats=outcomes(rows.map(row=>({...base,...row})),now);
  assert.equal(stats.decisions,3);assert.equal(stats.execution.interruptions,5);
  assert.equal(stats.execution.untouched,3);assert.equal(stats.execution.untouchedAccepted,1);
  assert.equal(stats.reviewed,2);assert.equal(stats.unreviewed,7);assert.equal(stats.tasks,9);
  assert.deepEqual(stats.firstPass,[1,2]);
});
