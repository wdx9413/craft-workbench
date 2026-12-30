import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,realpathSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

import {
  normalizeNote,discoverEnvironment,mergeDiscoveredNotes,
  isGitWorktree,gitRepoIdentity,summarizeFolderDescription
} from '../scripts/notes.mjs';
import {
  parseCodexQuota,parseCodexHooks,parseCodexModels,parseAgyQuota,
  defaultCodexProbe,hostManager,CLAUDE_MODELS
} from '../scripts/hosts.mjs';
import {argumentsFor,conversation} from '../scripts/native.mjs';
import {
  openLedger,defaultRoutingState,normalizeRoutingRule,
  detectRoutingInstruction,recordRoutingEvidence,matchRoutingRule
} from '../scripts/ledger.mjs';
import {queue,COOLDOWN_MS} from '../scripts/desk.mjs';
import {matchFolderNotes,needsFolderIntent,writeIntent} from '../desk/work.js';

function makeDir(t,name='wb-v2-'){
  const root=realpathSync(mkdtempSync(join(tmpdir(),name)));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}

function mockRunner(){
  const calls=[];
  const launch=(bin,args,options)=>{
    const child=new EventEmitter();
    child.stdout=new PassThrough();child.stdin=new PassThrough();
    child.kill=()=>{child.stopped=true;};
    child.lines=[];
    child.stdin.on('data',s=>child.lines.push(bin==='codex'?String(s):JSON.parse(s)));
    child.receive=m=>child.stdout.write(JSON.stringify(m)+'\n');
    child.finish=(text='ok',code=0)=>{
      if(!code&&!child.stopped){
        if(bin==='codex'){
          child.receive({type:'thread.started',thread_id:'t1'});
          child.receive({type:'turn.started'});
          child.receive({type:'item.completed',item:{type:'agent_message',id:'m1',text}});
          child.receive({type:'turn.completed'});
        }else if(bin==='claude'){
          child.receive({type:'control_response',response:{request_id:child.lines[0].request_id,subtype:'success',response:{current_permission_mode:'bypassPermissions'}}});
          child.receive({type:'system',subtype:'init',session_id:'s1',cwd:options.cwd,permissionMode:'bypassPermissions'});
          child.receive({type:'result',subtype:'success',result:text,session_id:'s1'});
        }else if(bin==='agy'){
          child.receive({id:1,result:{}});
          child.receive({id:2,result:{sessionId:'a1',modes:{currentModeId:'default'}}});
          child.receive({method:'session/update',params:{sessionId:'a1',update:{sessionUpdate:'agent_message_chunk',content:{text}}}});
          child.receive({id:4,result:{stopReason:'end_turn'}});
        }
      }
      child.emit('close',code);
    };
    calls.push({bin,args,options,child});
    return child;
  };
  return {calls,launch};
}

test('Craft Notes validates folder/web/device records, skips git worktrees, dedupes by repo and summarizes README',t=>{
  const root=makeDir(t);
  const repoMain=join(root,'craft-workbench');
  const repoDup=join(root,'craft-workbench-copy');
  const repoWt=join(root,'wt-branch');
  const projB=join(root,'eval-central');
  for(const d of [repoMain,repoDup,repoWt,projB])mkdirSync(d);

  // Main repo & duplicate checkout share same git origin URL.
  mkdirSync(join(repoMain,'.git'));
  writeFileSync(join(repoMain,'.git','config'),'[remote "origin"]\n\turl = git@github.com:org/craft-workbench.git\n');
  writeFileSync(join(repoMain,'package.json'),JSON.stringify({description:'Craft 桌面领航员应用'}));
  mkdirSync(join(repoDup,'.git'));
  writeFileSync(join(repoDup,'.git','config'),'[remote "origin"]\n\turl = https://github.com/org/craft-workbench.git\n');
  // Linked git worktree has `.git` as a file.
  writeFileSync(join(repoWt,'.git'),'gitdir: ../craft-workbench/.git/worktrees/wt-branch\n');
  // README prose extraction for eval-central.
  writeFileSync(join(projB,'README.md'),'# Eval Central\n\n评测中心核心服务，提供指标统计与任务调度。\n');

  assert.equal(isGitWorktree(repoMain),false);
  assert.equal(isGitWorktree(repoWt),true);
  assert.equal(isGitWorktree('/tmp/foo/.worktrees/bar'),true);
  assert.equal(gitRepoIdentity(repoMain),'github.com/org/craft-workbench');
  assert.equal(gitRepoIdentity(repoDup),'github.com/org/craft-workbench');
  assert.equal(summarizeFolderDescription(repoMain),'Craft 桌面领航员应用');
  assert.equal(summarizeFolderDescription(projB),'评测中心核心服务，提供指标统计与任务调度。');

  const wsFile=join(root,'workspaces.md');
  writeFileSync(wsFile,[
    '# comment',
    `craft-workbench ${repoMain}`,
    `craft-copy ${repoDup}`,
    `wt-branch ${repoWt}`,
    `eval-central ${projB}`,
    `missing ${join(root,'gone')}`
  ].join('\n'));

  const discovered=discoverEnvironment({
    env:{CRAFT_WORKSPACES_FILE:wsFile},
    osPlatform:'darwin',osArch:'arm64',osHost:'dev-mac',osRelease:'24.0'
  });
  const folders=discovered.filter(i=>i.kind==='folder');
  assert.deepEqual(folders.map(f=>f.name),['craft-workbench','eval-central']);
  assert.equal(folders[0].description,'Craft 桌面领航员应用');
  assert.equal(folders[1].description,'评测中心核心服务，提供指标统计与任务调度。');
  assert.equal(discovered.some(i=>i.kind==='app'),false);

  // Web notes validation.
  const webNote=normalizeNote({kind:'web',name:'OmniBench',target:'https://omnibench.example.com/tasks',description:'评测任务平台'});
  assert.equal(webNote.target,'https://omnibench.example.com/tasks');
  assert.throws(()=>normalizeNote({kind:'web',name:'bad',target:'javascript:alert(1)'}),/http/);
  assert.throws(()=>normalizeNote({kind:'web',name:'bad',target:'https://user:pass@example.com'}),/凭据|账号/);
  assert.throws(()=>normalizeNote({kind:'other',name:'x'}),/分类/);
  assert.throws(()=>normalizeNote({kind:'folder',name:'x',target:'relative/path'}),/绝对路径/);
  assert.throws(()=>normalizeNote({kind:'device',name:'mac',description:'token=sk-1234567890abcdefghijklmnop'}),/凭据/);

  const merged=mergeDiscoveredNotes([webNote],discovered);
  assert.equal(merged.filter(m=>m.kind==='web').length,1);
  assert.equal(merged.filter(m=>m.kind==='folder').length,2);
});

test('Craft Notes CRUD persists across restarts, filters legacy app entries and rejects manual worktree add',t=>{
  const root=makeDir(t);
  const dirA=join(root,'alpha');mkdirSync(dirA);
  const wtDir=join(root,'wt-alpha');mkdirSync(wtDir);
  writeFileSync(join(wtDir,'.git'),'gitdir: ../alpha/.git/worktrees/wt-alpha\n');
  const dataDir=join(root,'state');
  const {launch}=mockRunner();
  const fakeDiscover=()=>[
    {id:'device:local',kind:'device',name:'macbook',target:'local',description:'主力设备',status:'confirmed'},
    {id:'folder:alpha',kind:'folder',name:'alpha',target:dirA,description:'核心服务',status:'confirmed'}
  ];
  let q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir),discover:fakeDiscover});
  q.apply({id:randomUUID(),action:'notes',op:'discover'});
  q.apply({id:randomUUID(),action:'notes',op:'upsert',note:{kind:'web',name:'Cooper',target:'https://cooper.example.com',description:'团队文档库'}});
  assert.throws(()=>q.apply({id:randomUUID(),action:'notes',op:'upsert',note:{kind:'folder',name:'wt',target:wtDir}}),/worktree/);
  const web=q.snapshot().notes.find(n=>n.name==='Cooper');
  assert.ok(web);
  q.close();

  q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir),discover:fakeDiscover});
  t.after(()=>q.close());
  assert.equal(q.snapshot().notes.find(n=>n.name==='Cooper').target,'https://cooper.example.com/');
  q.apply({id:randomUUID(),action:'notes',op:'remove',note:{id:web.id}});
  assert.equal(q.snapshot().notes.some(n=>n.name==='Cooper'),false);
});

test('three-client execution flags use full-auto dangerously modes while read-only keeps sandboxes',()=>{
  const codexAsk=argumentsFor({client:'codex',permission:'ask',model:'gpt-6.3-astra',effort:'xhigh'});
  assert.ok(codexAsk.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(codexAsk.includes('--dangerously-bypass-hook-trust'));
  assert.ok(codexAsk.includes('-m')&&codexAsk.includes('gpt-6.3-astra'));
  assert.ok(codexAsk.includes('model_reasoning_effort="xhigh"'));

  const claudeAsk=argumentsFor({client:'claude',permission:'ask',model:'opus',effort:'medium',session:'s1'});
  assert.ok(claudeAsk.includes('--dangerously-skip-permissions'));
  assert.ok(claudeAsk.includes('--model')&&claudeAsk.includes('opus'));
  assert.ok(claudeAsk.includes('--effort')&&claudeAsk.includes('medium'));
  assert.ok(claudeAsk.includes('--resume'));

  const claudeRead=argumentsFor({client:'claude',permission:'read'});
  assert.ok(claudeRead.includes('dontAsk'));
  assert.equal(claudeRead.includes('--dangerously-skip-permissions'),false);

  const agyAsk=argumentsFor({client:'agy',permission:'ask'});
  assert.deepEqual(agyAsk,['acp','--dangerously-skip-permissions']);
  const agyRead=argumentsFor({client:'agy',permission:'read'});
  assert.deepEqual(agyRead,['acp','--sandbox']);

  const sent=[],output=[];
  let done=false;
  const recv=conversation({client:'claude',permission:'ask',cwd:'/p',text:'edit'},{
    write:m=>sent.push(m),text:s=>output.push(s),session:()=>{},ask:()=>{},done:()=>{done=true;}
  });
  recv({type:'control_response',response:{request_id:sent[0].request_id,subtype:'success',response:{current_permission_mode:'bypassPermissions'}}});
  recv({type:'system',subtype:'init',cwd:'/p',session_id:'s1',permissionMode:'bypassPermissions'});
  recv({type:'result',subtype:'success',session_id:'s1',result:'updated'});
  assert.deepEqual(output,['updated']);
  assert.equal(done,true);
});

test('host quota (including real Agy TSV format), live Codex model list, login status and launcher work cleanly',async()=>{
  assert.deepEqual(parseCodexQuota({rateLimits:{primary:{usedPercent:1,windowDurationMins:10080,resetsAt:1799200810},secondary:{usedPercent:40,windowDurationMins:300,resetsAt:1799100000}}}),{
    remainingPercent:99,windowMins:10080,resetsAt:1799200810,
    secondary:{remainingPercent:60,windowMins:300,resetsAt:1799100000}
  });
  assert.equal(parseCodexQuota({}),null);

  assert.deepEqual(parseCodexModels({data:[{id:'gpt-6.3-astra'},{slug:'gpt-6.2-sol'},{id:'gpt-6.3-astra'}]}),['gpt-6.3-astra','gpt-6.2-sol']);

  // Real `agy usage --json` TSV response shape.
  const agyLive=parseAgyQuota({
    status:'SUCCESS',
    response:'Gemini Models\tWeekly Limit Remaining\t74%\t2027-01-04T07:36:47Z\nGemini Models\tFive Hour Limit Remaining\t73%\t2026-12-30T08:06:16Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t\n'
  });
  assert.equal(agyLive.remainingPercent,73);
  assert.equal(agyLive.resetsAt,'2026-12-30T08:06:16Z');
  assert.match(agyLive.detail,/74%.*73%|73%.*74%/);

  assert.equal(parseAgyQuota({remainingPercent:72}).remainingPercent,72);
  assert.equal(parseAgyQuota({used_percent:25}).remainingPercent,75);
  assert.equal(parseAgyQuota({models:[{remainingFraction:0.8},{remainingFraction:0.35}]}).remainingPercent,35);
  assert.equal(parseAgyQuota({unknown:true}),null);

  assert.deepEqual(parseCodexHooks({data:[{hooks:[
    {enabled:true,trustStatus:'trusted',pluginId:'craft-context@craft-marketplace'},
    {enabled:true,trustStatus:'untrusted',pluginId:'craft-super-code@craft-marketplace'},
    {enabled:false,trustStatus:'untrusted',pluginId:'disabled-plugin'}
  ]}]}),{untrustedCount:1,craftOnly:true});

  // defaultCodexProbe fetches quota, hooks, and models cleanly.
  const probeRes=await defaultCodexProbe('codex',{},tmpdir(),500,()=>{
    const child=new EventEmitter();
    child.stdout=new PassThrough();
    child.stdin=new PassThrough();
    child.kill=()=>{child.killed=true;};
    child.stdin.on('data',chunk=>{
      for(const line of String(chunk).split('\n').filter(Boolean)){
        const req=JSON.parse(line);
        if(req.id===1)child.stdout.write(JSON.stringify({id:1,result:{}})+'\n');
        if(req.id===2)child.stdout.write(JSON.stringify({id:2,result:{rateLimits:{primary:{usedPercent:12,windowDurationMins:300,resetsAt:1800000000}}}})+'\n');
        if(req.id===3)child.stdout.write(JSON.stringify({id:3,result:{data:[{hooks:[{enabled:true,trustStatus:'untrusted',pluginId:'craft-slim@craft-marketplace'}]}]}})+'\n');
        if(req.id===4)child.stdout.write(JSON.stringify({id:4,result:{data:[{id:'gpt-6.3-astra'},{id:'gpt-6-luna'}]}})+'\n');
      }
    });
    return child;
  });
  assert.equal(probeRes.quota.remainingPercent,88);
  assert.deepEqual(probeRes.models,['gpt-6.3-astra','gpt-6-luna']);

  const m=hostManager({codex:'codex',agy:'agy',claude:'claude'},{},async(bin,args)=>{
    if(args[0]==='login'&&args[1]==='--status')return {stdout:''};
    if(args[0]==='login'||args[0]==='auth')return {stdout:'{"loggedIn":true}'};
    if(args[0]==='usage')return {stdout:JSON.stringify({response:'Gemini Models\tFive Hour Limit Remaining\t64%\t2026-12-30T10:00:00Z'})};
    if(args[0]==='plugin')return {stdout:bin==='codex'?'{"installed":[]}':'[]'};
    throw Error('unsupported');
  },{
    codex:async()=>({quota:{remainingPercent:88,resetsAt:1799200810},hooks:{untrustedCount:1,craftOnly:true},models:['gpt-6.3-astra']})
  });
  const list=await m.status();
  assert.equal(list.find(h=>h.client==='codex').quota.remainingPercent,88);
  assert.equal(list.find(h=>h.client==='agy').login,'ready');
  assert.equal(list.find(h=>h.client==='agy').quota.remainingPercent,64);
  assert.equal(list.find(h=>h.client==='claude').quota,null);
  assert.deepEqual(await m.models('codex'),['gpt-6.3-astra']);
  assert.deepEqual(await m.models('claude'),CLAUDE_MODELS);

  const spawned=[];
  const res=m.launchLogin('claude',(bin,args)=>{spawned.push([bin,...args]);return {unref(){}};});
  assert.equal(res.started,true);
  assert.deepEqual(spawned,[['claude','auth','login']]);
});

test('priority order (codex -> agy -> claude), manual reorder, 24h cooldown failover and routing evolution',t=>{
  const root=makeDir(t);
  const dirA=join(root,'proj');mkdirSync(dirA);
  const dataDir=join(root,'db');
  const {calls,launch}=mockRunner();
  let q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir)});

  // Default order is codex -> agy -> claude.
  assert.deepEqual(q.snapshot().settings.order,['codex','agy','claude']);
  assert.equal(q.snapshot().defaultPilot,'codex');

  // Reordering moves Antigravity to the top -> becomes defaultPilot immediately.
  q.apply({id:randomUUID(),action:'settings',value:{order:['agy','codex','claude']}});
  assert.equal(q.snapshot().defaultPilot,'agy');
  assert.equal(q.suggest('research',undefined,0,'分析问题').client,'agy');

  // When a client fails unexpectedly, it enters a 24h automatic cooldown and falls over to next in order!
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'research',text:'第一次尝试'});
  assert.equal(calls.at(-1).bin,'agy');
  calls.at(-1).child.finish('',1);
  assert.ok(q.snapshot().settings.cooldowns.agy>Date.now()+COOLDOWN_MS-60000);
  assert.equal(q.snapshot().defaultPilot,'codex');
  assert.equal(q.suggest('research',undefined,0,'下一次任务').client,'codex');

  // Manual cooldown clear restores Antigravity immediately.
  q.apply({id:randomUUID(),action:'settings',value:{clearCooldown:'agy'}});
  assert.equal(q.snapshot().defaultPilot,'agy');

  // Routing rules: Chinese built-in scene, negation guard, custom keyword, manual suppression.
  const builtIn=normalizeRoutingRule({scenario:'代码开发',client:'claude'});
  assert.equal(builtIn.kind,'code');
  assert.equal(matchRoutingRule([builtIn],'code','修复这个报错',['codex','agy','claude']).client,'claude');
  assert.equal(detectRoutingInstruction('以后不要用 Codex 写代码'),null);
  assert.deepEqual(detectRoutingInstruction('以后写方案优先用 Claude'),{kind:'writing',scenario:'方案与写作',client:'claude'});

  q.apply({id:randomUUID(),action:'submit',project:0,kind:'writing',text:'以后写方案优先用 Claude'});
  calls.at(-1).child.finish('好的');
  assert.equal(q.suggest('writing',undefined,0,'写一个方案').client,'claude');
  const ruleId=q.snapshot().routing.rules[0].id;
  q.apply({id:randomUUID(),action:'routing',op:'remove',rule:{id:ruleId}});
  assert.equal(q.snapshot().routing.rules.length,0);
  q.close();

  // Persists reordered priority across restarts.
  q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir)});
  t.after(()=>q.close());
  assert.deepEqual(q.snapshot().settings.order,['agy','codex','claude']);
});

test('minimalist UI contract: greeting + starters, single-list history, 3-tab work-map archive, 2-tab ultra-clean settings',()=>{
  const notes=[
    {id:'f1',kind:'folder',name:'craft-workbench',target:'/work/craft-workbench',description:'桌面领航员应用界面',status:'confirmed'},
    {id:'f2',kind:'folder',name:'eval-central',target:'/work/eval-central',description:'评测中心主服务',status:'confirmed'}
  ];
  assert.deepEqual(matchFolderNotes(notes,[],'看看 craft-workbench 的顶栏').map(m=>m.name),['craft-workbench']);
  assert.equal(needsFolderIntent('帮我润色这段周报文案'),false);
  assert.equal(writeIntent('把顶栏的旧按钮删掉并跑单测'),true);
  assert.equal(writeIntent('不要修改代码，只分析原因'),false);

  const html=readFileSync(new URL('../desk/index.html',import.meta.url),'utf8');
  // Removed clutter must never appear.
  assert.doesNotMatch(html,/随手问|id="focus"|id="scope"|id="permission"|id="project"|我的工作和偏好|自动学到|开发完成后交叉复核|长对话自动接续|系统应用|待确认|今天先做什么|historyNew/);
  // Home has greeting & starters, plus agenda.
  assert.match(html,/id="greeting"/);
  assert.match(html,/id="starters"/);
  // Topbar icons: Book for Archive, Gear for Settings, with tooltips.
  assert.match(html,/<use href="#icon-book"\/>/);
  assert.match(html,/<use href="#icon-gear"\/>/);
  // Archive tabs: folder, web, device.
  const archiveTabs=[...html.matchAll(/data-archive-tab="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(archiveTabs,['folder','web','device']);
  // Settings tabs: strictly tools and routing.
  const settingsTabs=[...html.matchAll(/data-settings-tab="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(settingsTabs,['tools','routing']);
});
