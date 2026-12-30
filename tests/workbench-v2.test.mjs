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
  isGitWorktree,gitRepoIdentity,repoNameFromId,normalizeAliases,
  isStaleTempFolder,isContainerRootDir,extractFolderQueries,resolveFoldersForPrompt,
  windowsDevRoots,summarizeFolderDescription,extractNoteSignals
} from '../scripts/notes.mjs';
import {
  parseCodexQuota,parseCodexHooks,parseCodexModels,parseCodexModelCatalog,
  readClaudeModelCatalog,parseClaudeQuota,parseAgyQuota,parseAgyModelCatalog,
  isExplicitLoggedOut,defaultCodexProbe,quotaWindowExpired,hostManager,CLAUDE_MODELS
} from '../scripts/hosts.mjs';
import {argumentsFor,conversation,resolveAgyModelId,readNativeTranscript,readNativeSessionMetrics} from '../scripts/native.mjs';
import {
  openLedger,outcomes,defaultRoutingState,normalizeRoutingRule,
  detectRoutingInstruction,recordRoutingEvidence,matchRoutingRule
} from '../scripts/ledger.mjs';
import {decide} from '../scripts/pilot.mjs';
import {queue,start,COOLDOWN_MS,STALE_SESSION_MS,ROLLOVER_COMPACTIONS,ROLLOVER_CONTEXT_PCT,staleSessionRotation} from '../scripts/desk.mjs';
import {matchFolderNotes,needsFolderIntent,writeIntent,related,conversations} from '../desk/work.js';
import {LOCALES,DICT,initLocale,getLocale,setLocale,t} from '../desk/i18n.js';

function makeDir(t,name='wb-v2-'){
  const root=realpathSync(mkdtempSync(join(tmpdir(),name)));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}

function mockRunner(){
  const calls=[];
  const launch=(bin,args,options)=>{
    const child=new EventEmitter();
    child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();
    child.kill=()=>{child.stopped=true;child.emit('close',null);};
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
      }else if(code&&text){
        child.stderr.write(text);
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
    osPlatform:'darwin',osArch:'arm64',osHost:'dev-mac',osRelease:'24.0',
    find:()=>undefined
  });
  const folders=discovered.filter(i=>i.kind==='folder');
  assert.deepEqual(folders.map(f=>f.name),['craft-workbench','eval-central']);
  assert.equal(folders[0].description,'Craft 桌面领航员应用');
  assert.equal(folders[1].description,'评测中心核心服务，提供指标统计与任务调度。');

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
  const codexParsed=parseCodexQuota({rateLimits:{primary:{usedPercent:1,windowDurationMins:10080,resetsAt:1799200810},secondary:{usedPercent:40,windowDurationMins:300,resetsAt:1799100000}}});
  assert.equal(codexParsed.remainingPercent,60);
  assert.equal(codexParsed.windows.length,2);
  assert.equal(codexParsed.windows[0].label,'5 小时额度');
  assert.equal(codexParsed.windows[0].remainingPercent,60);
  assert.equal(codexParsed.windows[1].label,'本周额度');
  assert.equal(codexParsed.windows[1].remainingPercent,99);
  assert.equal(parseCodexQuota({}),null);

  assert.deepEqual(parseCodexModels({data:[{id:'gpt-6.3-astra'},{slug:'gpt-6.2-sol'},{id:'gpt-6.3-astra'}]}),['gpt-6.3-astra','gpt-6.2-sol']);

  // Real `agy usage --json` TSV response shape.
  const agyLive=parseAgyQuota({
    status:'SUCCESS',
    response:'Gemini Models\tWeekly Limit Remaining\t74%\t2027-01-04T07:36:47Z\nGemini Models\tFive Hour Limit Remaining\t73%\t2026-12-30T08:06:16Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t\n'
  });
  assert.equal(agyLive.remainingPercent,73);
  assert.equal(agyLive.resetsAt,'2026-12-30T08:06:16Z');
  assert.deepEqual(agyLive.windows.map(w=>[w.label,w.remainingPercent]),[['5 小时额度',73],['本周额度',74]]);
  assert.equal(agyLive.extraGroups[0].name,'Claude / GPT');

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

  // Ordinary non-quota failure must NOT lock out the tool for 24h!
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'research',text:'普通单次失败'});
  assert.equal(calls.at(-1).bin,'agy');
  calls.at(-1).child.finish('',1);
  assert.equal(q.snapshot().settings.cooldowns.agy,undefined);
  assert.equal(q.snapshot().defaultPilot,'agy');

  // Quota/rate-limit failure enters 24h automatic cooldown and fails over to next in order.
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'research',text:'额度受限尝试'});
  assert.equal(calls.at(-1).bin,'agy');
  calls.at(-1).child.finish('Error 429: rate_limit quota exceeded',1);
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
  // Archive tabs: folder, web, app, device.
  const archiveTabs=[...html.matchAll(/data-archive-tab="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(archiveTabs,['folder','web','app','device']);
  // Settings tabs: tools, routing, and bottom labs.
  const settingsTabs=[...html.matchAll(/data-settings-tab="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(settingsTabs,['tools','routing','labs']);
});

test('multi-step pipeline handoff, manual tool handoff, labs toggles, image attachments and live activity stream',t=>{
  const root=makeDir(t);
  const dirA=join(root,'proj');mkdirSync(dirA);
  const attachDir=join(root,'attachments');
  const {calls,launch}=mockRunner();
  const q=queue([dirA],{env:{},find:n=>n,launch,attachmentsDir:attachDir});
  t.after(()=>q.close());

  // 1. Configure 2-step pipeline: 写方案 -> Agy 起草 -> Codex 评审并修改.
  q.apply({
    id:randomUUID(),action:'routing',op:'upsert',
    rule:{
      scenario:'写方案',
      steps:[{client:'agy',action:'起草方案'},{client:'codex',action:'评审并修改'}]
    }
  });
  const plan=q.suggest('writing',undefined,0,'帮我写方案：工作台架构');
  assert.equal(plan.client,'agy');
  assert.equal(plan.steps.length,2);

  // Submitting starts Step 1 on Agy; clean completion auto-chains Step 2 on Codex under SAME task!
  const firstId=randomUUID();
  q.apply({id:firstId,action:'submit',project:0,kind:'writing',permission:'ask',text:'帮我写方案：工作台架构'});
  assert.equal(calls.at(-1).bin,'agy');
  // Emit live tool activity during Step 1.
  calls.at(-1).child.receive({id:1,result:{}});
  calls.at(-1).child.receive({id:2,result:{sessionId:'a1',modes:{currentModeId:'default'}}});
  calls.at(-1).child.receive({method:'session/update',params:{sessionId:'a1',update:{sessionUpdate:'tool_call',title:'read_file'}}});
  assert.equal(q.snapshot().jobs.find(j=>j.id===firstId).activity.count,1);
  calls.at(-1).child.receive({method:'session/update',params:{sessionId:'a1',update:{sessionUpdate:'agent_message_chunk',content:{text:'方案初稿内容'}}}});
  calls.at(-1).child.receive({id:4,result:{stopReason:'end_turn'}});
  calls.at(-1).child.emit('close',0);

  // Step 2 automatically spawned on Codex with handoff context and same task ID!
  assert.equal(calls.at(-1).bin,'codex');
  const step2Job=q.snapshot().jobs.at(-1);
  assert.equal(step2Job.task,firstId);
  assert.equal(step2Job.handoffFrom,firstId);
  assert.match(calls.at(-1).child.lines[0],/方案初稿内容/);
  calls.at(-1).child.finish('已评审并完善方案');

  // 2. If Step 1 asks a decision (【请你决定】), pipeline stops cleanly without chaining Step 2!
  const blockedId=randomUUID();
  q.apply({id:blockedId,action:'submit',project:0,kind:'writing',permission:'read',briefing:true,text:'帮我写方案：新模块'});
  const countBefore=calls.length;
  calls.at(-1).child.finish('草稿中\n\n【请你决定】面向内部还是外部？\n【建议】内部\n【影响】披露范围不同');
  assert.equal(calls.length,countBefore);

  // 3. Manual one-click handoff (换工具继续) from completed turn to Claude.
  const handoffId=randomUUID();
  q.apply({id:handoffId,action:'submit',project:0,kind:'writing',client:'claude',permission:'ask',handoffFrom:step2Job.id,text:'再润色一下摘要'});
  assert.equal(calls.at(-1).bin,'claude');
  assert.equal(q.snapshot().jobs.find(j=>j.id===handoffId).task,firstId);
  assert.equal(calls.at(-1).options.env.CRAFT_GOAL_ID,firstId);
  assert.equal(calls.at(-1).options.env.CRAFT_RUN_ID,handoffId);
  calls.at(-1).child.finish('润色完成');

  // 4. Image attachment upload passes -i to Codex and rejects invalid MIME.
  const tinyPng=Buffer.from('89504e470d0a1a0a0000000d49484452','hex').toString('base64');
  const savedImg=q.saveAttachment({name:'bug.png',mime:'image/png',dataBase64:tinyPng});
  assert.throws(()=>q.saveAttachment({name:'x.exe',mime:'application/octet-stream',dataBase64:tinyPng}),/仅支持/);
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'code',client:'codex',attachmentIds:[savedImg.id],text:'看截图修问题'});
  assert.ok(calls.at(-1).args.includes('-i'));
  assert.ok(calls.at(-1).args.includes(savedImg.path));
  calls.at(-1).child.finish('修好了');

  // 5. Labs switches: disabling fastExec switches execution flags back to controlled sandboxes; disabling autoEvolve stops auto-rules.
  q.apply({id:randomUUID(),action:'settings',value:{labs:{fastExec:false,autoEvolve:false,multiStep:false}}});
  const controlled=argumentsFor({client:'codex',permission:'ask',fastExec:false,bypassHookTrust:false});
  assert.ok(controlled.includes('workspace-write'));
  assert.equal(controlled.includes('--dangerously-bypass-approvals-and-sandbox'),false);
  const controlledClaude=argumentsFor({client:'claude',permission:'ask',fastExec:false});
  assert.ok(controlledClaude.includes('acceptEdits'));
  assert.equal(q.suggest('writing',undefined,0,'帮我写方案：测试').steps,undefined);
});

test('agy login timeout never misclassifies as missing and quota refreshes asynchronously without blocking status',async()=>{
  assert.equal(isExplicitLoggedOut('agy',{killed:true,signal:'SIGPIPE',code:null,stdout:'',stderr:''}),false);
  assert.equal(isExplicitLoggedOut('agy',{code:'ETIMEDOUT',stdout:'',stderr:''}),false);
  assert.equal(isExplicitLoggedOut('agy',{code:1,stdout:'Not signed in.\n',stderr:''}),true);
  assert.equal(isExplicitLoggedOut('agy',{code:1,stdout:'',stderr:''}),true);

  let loginAttempts=0;
  let releaseUsage;
  const usageStarted=new Promise(r=>{releaseUsage=r;});
  const updates=[];
  const invoke=async(bin,args)=>{
    if(args[0]==='plugin')return {stdout:'[]'};
    if(args[0]==='login'&&args[1]==='--status'){
      loginAttempts++;
      const err=Object.assign(new Error('timeout'),{killed:true,signal:'SIGPIPE',code:null,stdout:'',stderr:''});
      throw err;
    }
    if(args[0]==='usage'&&args[1]==='--json'){
      releaseUsage();
      await new Promise(r=>setTimeout(r,180));
      return {stdout:JSON.stringify({response:'Gemini Models\tFive Hour Limit Remaining\t64%\t2026-12-30T08:06:16Z'})};
    }
    throw new Error('unexpected');
  };
  const mgr=hostManager({agy:'/bin/agy'},{},invoke,undefined,u=>updates.push(u));
  const status=await mgr.status();
  const agy=status.find(h=>h.client==='agy');
  // Retried once after timeout, never falsely marked 'missing', returned without waiting for slow usage.
  assert.equal(loginAttempts,2);
  assert.equal(agy.login,'unknown');
  assert.equal(agy.quota,null);
  await usageStarted;
  await new Promise(r=>setTimeout(r,220));
  const quotaUpdates=updates.filter(u=>u.quota);
  assert.equal(quotaUpdates.length,1);
  assert.equal(quotaUpdates[0].client,'agy');
  assert.equal(quotaUpdates[0].login,'ready');
  assert.equal(quotaUpdates[0].quota.remainingPercent,64);
  assert.ok(updates.some(u=>u.client==='agy'&&u.quotaRefreshing===true));
  assert.ok(updates.some(u=>u.client==='agy'&&u.quotaRefreshing===false));
});

test('model catalog extracts Codex per-model reasoning efforts and Claude underlying proxy models without reading secrets',t=>{
  const codexCat=parseCodexModelCatalog({
    data:[
      {
        id:'gpt-6.3-astra',displayName:'GPT-6.3-Astra',isDefault:true,defaultReasoningEffort:'medium',
        supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'medium'},{reasoningEffort:'high'},{reasoningEffort:'max'}]
      },
      {id:'mini-no-effort',displayName:'Mini Fast',supportedReasoningEfforts:[]},
      {id:'internal-hidden',displayName:'Hidden',hidden:true,supportedReasoningEfforts:[{reasoningEffort:'low'}]}
    ]
  });
  assert.equal(codexCat.length,2);
  assert.deepEqual(codexCat[0].efforts,['low','medium','high','max']);
  assert.equal(codexCat[0].isDefault,true);
  assert.deepEqual(codexCat[1].efforts,[]);

  // Standard Anthropic Claude user -> native Claude models with effort levels.
  const cleanHome=makeDir(t);
  const nativeCat=readClaudeModelCatalog({},cleanHome);
  assert.deepEqual(nativeCat.map(m=>m.id),['opus','sonnet','haiku']);
  assert.deepEqual(nativeCat[0].efforts,['low','medium','high','max']);

  // Custom proxy Claude settings -> displays real underlying models (GLM/DeepSeek/Qwen/Kimi) and marks effort unsupported.
  const proxyHome=makeDir(t);
  mkdirSync(join(proxyHome,'.claude'),{recursive:true});
  writeFileSync(join(proxyHome,'.claude','settings.json'),JSON.stringify({
    model:'haiku',
    env:{
      ANTHROPIC_AUTH_TOKEN:'sk-secret-must-never-appear',
      ANTHROPIC_DEFAULT_OPUS_MODEL:'glm-5.4-nexus[1m]',
      ANTHROPIC_DEFAULT_OPUS_MODEL_NAME:'glm-5.4-nexus',
      ANTHROPIC_DEFAULT_SONNET_MODEL:'deepseek-v4.1-flash[1m]',
      ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME:'qwen4-max-nexus',
      ANTHROPIC_DEFAULT_FABLE_MODEL_NAME:'kimi-k3.1-pro-nexus'
    }
  }));
  const proxyCat=readClaudeModelCatalog({},proxyHome);
  assert.deepEqual(proxyCat.map(m=>m.id),['opus','sonnet','haiku','fable']);
  assert.equal(proxyCat.find(m=>m.id==='opus').label,'glm-5.4-nexus');
  assert.equal(proxyCat.find(m=>m.id==='sonnet').label,'deepseek-v4.1-flash');
  assert.equal(proxyCat.find(m=>m.id==='haiku').isDefault,true);
  assert.deepEqual(proxyCat.find(m=>m.id==='opus').efforts,[]);
  assert.ok(proxyCat.find(m=>m.id==='opus').effortNote);
  assert.doesNotMatch(JSON.stringify(proxyCat),/sk-secret/);
});

test('Antigravity ACP model catalog parses per-model efforts and sends session/set_model before prompt',()=>{
  const sessionResult={
    sessionId:'s-agy-1',
    models:{
      currentModelId:'gemini-4-neon-high',
      availableModels:[
        {modelId:'gemini-4-neon-low',name:'Gemini Neon (Low)'},
        {modelId:'gemini-4-neon-medium',name:'Gemini Neon (Medium)'},
        {modelId:'gemini-4-neon-high',name:'Gemini Neon (High)'},
        {modelId:'gemini-4-neon-xhigh',name:'Gemini Neon (XHigh)'},
        {modelId:'gemini-4-carbon-low',name:'Gemini Carbon (Low)'},
        {modelId:'gemini-4-carbon-high',name:'Gemini Carbon (High)'},
        {modelId:'gemini-pro-orchestrator-neon',name:'Orchestrator (Neon)'}
      ]
    },
    configOptions:[
      {
        id:'model',currentValue:'gemini-4-neon',
        options:[
          {value:'gemini-4-neon',name:'Gemini Neon'},
          {value:'gemini-4-carbon',name:'Gemini Carbon'},
          {value:'gemini-pro-orchestrator-neon',name:'Orchestrator (Neon)'}
        ]
      },
      {id:'thought_level',currentValue:'high',options:[{value:'low'},{value:'medium'},{value:'high'},{value:'xhigh'}]}
    ]
  };
  const cat=parseAgyModelCatalog(sessionResult);
  assert.deepEqual(cat.map(m=>m.id),['gemini-4-neon','gemini-4-carbon','gemini-pro-orchestrator-neon']);
  assert.deepEqual(cat[0].efforts,['low','medium','high','xhigh']);
  assert.equal(cat[0].isDefault,true);
  assert.equal(cat[0].defaultEffort,'high');
  assert.deepEqual(cat[1].efforts,['low','high']);
  assert.deepEqual(cat[2].efforts,[]);

  assert.equal(resolveAgyModelId('gemini-4-neon','medium',sessionResult.models),'gemini-4-neon-medium');
  assert.equal(resolveAgyModelId('','low',sessionResult.models),'gemini-4-neon-low');
  assert.equal(resolveAgyModelId('gemini-pro-orchestrator-neon','',sessionResult.models),'gemini-pro-orchestrator-neon');
  assert.equal(resolveAgyModelId('gemini-4-neon','high',sessionResult.models),'');

  // Verify ACP conversation sends session/set_model (id:5) before session/prompt (id:4).
  const sent=[];
  let done=false;
  const recv=conversation({client:'agy',permission:'ask',cwd:'/tmp',text:'hello',model:'gemini-4-neon',effort:'medium'},{
    write:m=>sent.push(m),
    session:()=>{},
    text:()=>{},
    ask:()=>{},
    done:()=>{done=true;}
  });
  recv({id:1,result:{}});
  recv({id:2,result:{sessionId:'s-agy-1',modes:{currentModeId:'default'},models:sessionResult.models}});
  assert.equal(sent.at(-1).method,'session/set_model');
  assert.equal(sent.at(-1).params.modelId,'gemini-4-neon-medium');
  recv({id:5,result:{}});
  assert.equal(sent.at(-1).method,'session/prompt');
  recv({id:4,result:{stopReason:'end_turn'}});
  assert.equal(done,true);
});

test('routing rules support per-step model/effort overrides across pipeline steps and persistent rule reordering',t=>{
  const root=makeDir(t);
  const dirA=join(root,'proj');mkdirSync(dirA);
  const dataDir=join(root,'db');
  const {calls,launch}=mockRunner();
  let q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir)});

  // Rule 1: 写方案 -> Agy (gemini-4-neon, high) -> Codex (gpt-6.2-sol, low)
  q.apply({
    id:randomUUID(),action:'routing',op:'upsert',
    rule:{
      scenario:'写方案',
      steps:[
        {client:'agy',action:'起草方案',model:'gemini-4-neon',effort:'high'},
        {client:'codex',action:'评审并修改',model:'gpt-6.2-sol',effort:'low'}
      ]
    }
  });
  // Rule 2: 代码评审 -> Claude (opus)
  q.apply({
    id:randomUUID(),action:'routing',op:'upsert',
    rule:{
      scenario:'代码评审',
      steps:[{client:'claude',action:'深度审查',model:'opus'}]
    }
  });
  const [r1,r2]=q.snapshot().routing.rules;
  assert.equal(r1.steps[0].model,'gemini-4-neon');
  assert.equal(r1.steps[1].model,'gpt-6.2-sol');
  assert.equal(r1.steps[1].effort,'low');
  assert.equal(r2.steps[0].model,'opus');

  // Reorder rules (move r2 ahead of r1) and verify persistence across restart.
  q.apply({id:randomUUID(),action:'routing',op:'reorder',rule:{ids:[r2.id,r1.id]}});
  assert.deepEqual(q.snapshot().routing.rules.map(r=>r.id),[r2.id,r1.id]);

  // Execute Rule 2 -> verify Claude receives --model opus.
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'review',text:'代码评审一下当前改动'});
  assert.equal(calls.at(-1).bin,'claude');
  assert.ok(calls.at(-1).args.includes('--model'));
  assert.ok(calls.at(-1).args.includes('opus'));
  calls.at(-1).child.finish('评审完成');

  // Execute Rule 1 -> Step 1 sends Agy session/set_model, Step 2 passes Codex -m gpt-6.2-sol & low effort!
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'writing',permission:'ask',text:'写方案：架构升级'});
  assert.equal(calls.at(-1).bin,'agy');
  const agyChild=calls.at(-1).child;
  agyChild.receive({id:1,result:{}});
  agyChild.receive({id:2,result:{
    sessionId:'s-pipe-1',
    modes:{currentModeId:'default'},
    models:{currentModelId:'gemini-4-carbon-medium',availableModels:[{modelId:'gemini-4-neon-high'}]}
  }});
  assert.equal(agyChild.lines.at(-1).method,'session/set_model');
  assert.equal(agyChild.lines.at(-1).params.modelId,'gemini-4-neon-high');
  agyChild.receive({id:5,result:{}});
  agyChild.receive({method:'session/update',params:{sessionId:'s-pipe-1',update:{sessionUpdate:'agent_message_chunk',content:{text:'初稿'}}}});
  agyChild.receive({id:4,result:{stopReason:'end_turn'}});
  agyChild.emit('close',0);

  // Step 2 on Codex got step-level model & effort override!
  assert.equal(calls.at(-1).bin,'codex');
  assert.ok(calls.at(-1).args.includes('-m'));
  assert.ok(calls.at(-1).args.includes('gpt-6.2-sol'));
  assert.ok(calls.at(-1).args.includes('model_reasoning_effort="low"'));
  calls.at(-1).child.finish('已完善');
  q.close();

  // Reopen ledger and verify reordered rules + step model/effort persisted.
  q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir)});
  t.after(()=>q.close());
  assert.deepEqual(q.snapshot().routing.rules.map(r=>r.id),[r2.id,r1.id]);
  assert.equal(q.snapshot().routing.rules[1].steps[1].model,'gpt-6.2-sol');
});

test('multi-window quota parsing extracts 5-hour + weekly windows for Codex Plus/Pro and Antigravity groups',()=>{
  // Codex Plus/Pro with both 5h (300m) and weekly (10080m) windows.
  const codexDual=parseCodexQuota({
    rateLimits:{
      planType:'plus',
      primary:{usedPercent:22,windowDurationMins:300,resetsAt:1800000000},
      secondary:{usedPercent:10,windowDurationMins:10080,resetsAt:1800500000}
    }
  });
  assert.equal(codexDual.remainingPercent,78);
  assert.equal(codexDual.windows.length,2);
  assert.equal(codexDual.windows[0].label,'5 小时额度');
  assert.equal(codexDual.windows[0].remainingPercent,78);
  assert.equal(codexDual.windows[1].label,'本周额度');
  assert.equal(codexDual.windows[1].remainingPercent,90);

  // Antigravity structured command.data.groups with Gemini (5h + weekly) and Claude/GPT extra pool.
  const agyDual=parseAgyQuota({
    command:{
      name:'usage',
      data:{
        groups:[
          {
            name:'Gemini Models',
            buckets:[
              {id:'gemini-weekly',window:'weekly',remaining_fraction:0.6488,reset_time:'2027-01-04T07:36:47Z'},
              {id:'gemini-5h',window:'5h',remaining_fraction:0.3511,reset_time:'2026-12-30T08:06:16Z'}
            ]
          },
          {
            name:'Claude and GPT models',
            buckets:[
              {id:'3p-weekly',window:'weekly',remaining_fraction:1},
              {id:'3p-5h',window:'5h',remaining_fraction:1}
            ]
          }
        ]
      }
    }
  });
  assert.equal(agyDual.remainingPercent,35);
  assert.equal(agyDual.windows.length,2);
  assert.equal(agyDual.windows[0].label,'5 小时额度');
  assert.equal(agyDual.windows[0].remainingPercent,35);
  assert.equal(agyDual.windows[0].resetsAt,'2026-12-30T08:06:16Z');
  assert.equal(agyDual.windows[1].label,'本周额度');
  assert.equal(agyDual.windows[1].remainingPercent,65);
  assert.equal(agyDual.windows[1].resetsAt,'2027-01-04T07:36:47Z');
  assert.equal(agyDual.extraGroups.length,1);
  assert.equal(agyDual.extraGroups[0].name,'Claude / GPT');

  // Claude Pro/Max stream-json rate_limit_event (both incremental single-window and unifiedWindows).
  const c1=parseClaudeQuota({type:'rate_limit_event',rate_limit_info:{rateLimitType:'five_hour',utilization:0.28,resetsAt:1800000000}});
  assert.equal(c1.remainingPercent,72);
  assert.deepEqual(c1.windows.map(w=>[w.label,w.remainingPercent]),[['5 小时额度',72]]);
  const c2=parseClaudeQuota({type:'rate_limit_event',rate_limit_info:{rateLimitType:'seven_day',utilization:0.15,resetsAt:1800500000}},c1);
  assert.equal(c2.remainingPercent,72);
  assert.deepEqual(c2.windows.map(w=>[w.label,w.remainingPercent]),[['5 小时额度',72],['本周额度',85]]);

  // Verify Claude conversation() forwards rate_limit_event to io.quota cleanly.
  let seenQuota=null;
  const recvClaude=conversation({client:'claude',permission:'read',cwd:'/tmp',text:'hi'},{
    write:()=>{},session:()=>{},text:()=>{},ask:()=>{},done:()=>{},
    quota:q=>{seenQuota=q;}
  });
  recvClaude({type:'rate_limit_event',rate_limit_info:{unifiedWindows:{five_hour:{utilization:0.2,resetsAt:1800000000},seven_day:{utilization:0.1,resetsAt:1800500000}}}});
  assert.ok(seenQuota);
  const c3=parseClaudeQuota(seenQuota);
  assert.deepEqual(c3.windows.map(w=>[w.label,w.remainingPercent]),[['5 小时额度',80],['本周额度',90]]);
});

test('readable workbench.json config persists, hot-reloads edits, stale coding sessions rotate, and running followups auto-continue',async t=>{
  const root=makeDir(t);
  const dirA=join(root,'proj');mkdirSync(dirA);
  const dataDir=join(root,'db');
  const cfgFile=join(root,'workbench.json');
  const {calls,launch}=mockRunner();

  // 1. Config file auto-created & updated on UI actions.
  const q=queue([dirA],{env:{},find:n=>n,launch,ledger:openLedger(dataDir),configPath:cfgFile});
  t.after(()=>q.close());
  assert.equal(q.snapshot().configPath,cfgFile);
  q.apply({id:randomUUID(),action:'settings',value:{order:['claude','codex','agy'],labs:{fastExec:false}}});
  const savedDoc=JSON.parse(readFileSync(cfgFile,'utf8'));
  assert.deepEqual(savedDoc.order,['claude','codex','agy']);
  assert.equal(savedDoc.labs.fastExec,false);

  // Hot reload external edit to workbench.json.
  savedDoc.order=['agy','codex','claude'];
  savedDoc.labs.fastExec=true;
  writeFileSync(cfgFile,JSON.stringify(savedDoc,null,2)+'\n');
  await new Promise(r=>setTimeout(r,350));
  assert.deepEqual(q.snapshot().settings.order,['agy','codex','claude']);
  assert.equal(q.snapshot().settings.labs.fastExec,true);

  // 2. Stale coding session rotation (24h expired write OR Git HEAD moved).
  const now=Date.now();
  const basePrev={state:'review',permission:'ask',output:'已完成修改',goal:'修 bug',title:'修 bug',ended:now-1000,gitHead:'main@aaa111'};
  assert.equal(staleSessionRotation(basePrev,'main@aaa111',now),'');
  assert.match(staleSessionRotation(basePrev,'main@bbb222',now),/repo_changed/);
  assert.match(staleSessionRotation({...basePrev,ended:now-STALE_SESSION_MS-1000},'main@aaa111',now),/stale_24h/);

  // 3. Running follow-up queues cleanly and auto-launches when current turn finishes.
  const id1=randomUUID();
  q.apply({id:id1,action:'submit',project:0,kind:'code',client:'codex',text:'先分析代码'});
  assert.equal(q.snapshot().jobs.find(j=>j.id===id1).state,'running');
  const fuId=randomUUID();
  q.apply({id:fuId,action:'followup',parent:id1,text:'顺便补上单测',permission:'read'});
  assert.equal(q.snapshot().jobs.find(j=>j.id===id1).pendingFollowup.text,'顺便补上单测');
  // Cancel works cleanly, then re-queue and finish turn 1 to verify auto-dispatch!
  q.apply({id:randomUUID(),action:'cancelFollowup',parent:id1});
  assert.equal(q.snapshot().jobs.find(j=>j.id===id1).pendingFollowup,null);
  q.apply({id:fuId,action:'followup',parent:id1,text:'顺便补上单测',permission:'read'});
  const countBefore=calls.length;
  calls.at(-1).child.finish('分析完成');
  assert.equal(calls.length,countBefore+1);
  const fuJob=q.snapshot().jobs.find(j=>j.id===fuId);
  assert.equal(fuJob.task,id1);
  assert.equal(fuJob.state,'running');
  calls.at(-1).child.finish('单测补完了');

  // 4. Recent-only related() excludes accepted or >12h tasks, and frameless clean HTML contract holds.
  const groups=conversations([
    {id:'t1',task:'t1',title:'修复模型下拉',state:'review',project:0,client:'codex',resumable:true,created:now-3600*1000},
    {id:'t2',task:'t2',title:'修复模型样式',state:'accepted',project:0,client:'codex',resumable:true,created:now-1000},
    {id:'t3',task:'t3',title:'修复模型加载',state:'review',project:0,client:'codex',resumable:true,created:now-20*3600*1000}
  ]);
  assert.deepEqual(related(groups,0,'修复模型',null,{recentOnly:true,now}).map(g=>g.id),['t1']);

  const html=readFileSync(new URL('../desk/index.html',import.meta.url),'utf8');
  assert.match(html,/id="winControlsMac"/);
  assert.match(html,/id="winControlsWin"/);
  assert.match(html,/id="followupBanner"/);
  assert.match(html,/id="configPathHint"/);
  assert.doesNotMatch(html,/Craft 领航员|id="context"/);
});

test('Craft Notes curated AI-native app discovery, conversational auto-extraction, host cache, and 1-line history summaries',t=>{
  const root=makeDir(t);
  const dirA=join(root,'proj');mkdirSync(dirA);
  const cacheFile=join(root,'host-cache.json');

  // 1. Curated AI-native app discovery only includes whitelisted tools found locally.
  const discovered=discoverEnvironment({
    env:{},home:root,osPlatform:'darwin',
    exists:p=>p==='/Applications/Obsidian.app',
    find:name=>name==='dws'?'/usr/local/bin/dws':undefined
  });
  const appNames=discovered.filter(n=>n.kind==='app').map(n=>n.name);
  assert.deepEqual(appNames.sort(),['Obsidian','SmartWork / D-Chat (dws)']);

  // 2. Conversational extraction: explicit "记住" promotes immediately, implicit promotes on 2nd task, secrets skipped.
  assert.equal(extractNoteSignals('记住我的 api_key=sk-1234567890abcdef123456').length,0);
  const sigs=extractNoteSignals('记住常用网页 https://eval.example.com/dashboard 和 Obsidian');
  assert.ok(sigs.some(s=>s.kind==='web'&&s.target==='https://eval.example.com/dashboard'&&s.explicit));
  assert.ok(sigs.some(s=>s.kind==='app'&&s.name==='Obsidian'&&s.explicit));

  // Pre-seed host cache and verify queue() immediately restores cached quotas & model catalogs at boot (0ms).
  writeFileSync(cacheFile,JSON.stringify({
    quotas:{agy:{remainingPercent:42,windows:[{label:'5 小时额度',window:'5h',remainingPercent:42}]}},
    modelCatalogs:{agy:[{id:'gemini-4-neon',label:'Gemini Neon',isDefault:true,efforts:['low','medium','high','xhigh']}]}
  }));
  const {calls,launch}=mockRunner();
  const q=queue([dirA],{env:{},find:n=>n,launch,hostCachePath:cacheFile});
  t.after(()=>q.close());
  assert.equal(q.snapshot().quotas.agy.remainingPercent,42);
  assert.equal(q.snapshot().modelCatalogs.agy[0].id,'gemini-4-neon');

  // Explicit remember promotes web & app immediately; implicit promotes after 2 distinct tasks; reply generates in-memory 1-line summary without leaking into status polling.
  const sumId=randomUUID();
  q.apply({id:sumId,action:'submit',project:0,kind:'research',briefing:true,text:'记住这个平台 https://eval.example.com/home'});
  calls.at(-1).child.finish('已经查看平台首页并梳理完核心指标\n\n【结果】平台指标正常\n【核验】已核对接口');
  assert.ok(q.snapshot().notes.some(n=>n.kind==='web'&&n.target==='https://eval.example.com/home'));
  assert.equal(q.summaries()[sumId],'平台指标正常');
  assert.equal(JSON.stringify(q.snapshot()).includes('平台指标正常'),false);

  // Implicit mention of Figma across 2 distinct tasks auto-promotes to notes.
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'research',text:'看看 Figma 里的设计稿'});
  calls.at(-1).child.finish('第一轮查看完成');
  assert.equal(q.snapshot().notes.some(n=>n.kind==='app'&&n.name==='Figma'),false);
  q.apply({id:randomUUID(),action:'submit',project:0,kind:'research',text:'对照 Figma 再核对一下按钮间距'});
  calls.at(-1).child.finish('间距核对完毕');
  assert.ok(q.snapshot().notes.some(n=>n.kind==='app'&&n.name==='Figma'));
});

test('quotaWindowExpired detects past reset timestamps and refreshQuota pushes live background updates',async()=>{
  const now=Date.parse('2026-12-30T08:20:00Z');
  assert.equal(quotaWindowExpired({windows:[{window:'5h',remainingPercent:11,resetsAt:'2026-12-30T08:06:16Z'}]},now),true);
  assert.equal(quotaWindowExpired({windows:[{window:'5h',remainingPercent:96,resetsAt:'2026-12-30T13:06:16Z'}]},now),false);
  assert.equal(quotaWindowExpired({resetsAt:Math.floor(now/1000)-10},now),true);

  let agyCalls=0;
  const updates=[];
  const invoke=async(bin,args)=>{
    if(args[0]==='usage'){
      agyCalls++;
      await new Promise(r=>setTimeout(r,20));
      return {stdout:JSON.stringify({
        command:{name:'usage',data:{groups:[{
          name:'Gemini Models',
          buckets:[
            {window:'5h',remaining_fraction:agyCalls===1?0.11:0.96,reset_time:agyCalls===1?'2026-12-30T08:06:16Z':'2026-12-30T13:06:16Z'},
            {window:'weekly',remaining_fraction:0.58,reset_time:'2027-01-04T07:36:47Z'}
          ]
        }]}}
      })};
    }
    return {stdout:'[]'};
  };
  const hm=hostManager({agy:'/usr/local/bin/agy'},{},invoke,undefined,u=>updates.push(u));
  const first=await hm.refreshQuota('agy',true);
  assert.equal(first.quota.remainingPercent,11);
  assert.equal(first.refreshing,false);
  // Because the 5h window reset_time is already in the past, non-forced refreshQuota must re-fetch immediately.
  const second=await hm.refreshQuota('agy',false);
  assert.equal(agyCalls,2);
  assert.equal(second.quota.windows.find(w=>w.window==='5h')?.remainingPercent,96);
  assert.equal(second.quota.remainingPercent,58);
  assert.ok(updates.some(u=>u.client==='agy'&&u.quotaRefreshing===true));
  assert.ok(updates.some(u=>u.client==='agy'&&u.quotaRefreshing===false));
  assert.ok(updates.some(u=>u.client==='agy'&&u.quota?.windows?.some(w=>w.window==='5h'&&w.remainingPercent===96)));
});

test('file and folder path attachments resolve real paths, display kind, and pass full paths to Codex and other clients',t=>{
  const root=makeDir(t);
  const proj=join(root,'workspace');mkdirSync(proj);
  const subFolder=join(root,'docs-dir');mkdirSync(subFolder);
  const xlsxFile=join(root,'报表-2026.xlsx');writeFileSync(xlsxFile,'dummy');
  const pngFile=join(root,'preview.png');writeFileSync(pngFile,Buffer.from('89504e470d0a1a0a','hex'));
  const {calls,launch}=mockRunner();
  const q=queue([proj],{env:{},find:n=>n,launch});
  t.after(()=>q.close());

  const fRec=q.saveAttachment({path:xlsxFile});
  assert.equal(fRec.kind,'file');
  assert.equal(fRec.path,xlsxFile);
  assert.equal(fRec.name,'报表-2026.xlsx');

  const dRec=q.saveAttachment({path:`"${subFolder}"`});
  assert.equal(dRec.kind,'folder');
  assert.equal(dRec.path,subFolder);

  const iRec=q.saveAttachment({path:'file://'+pngFile});
  assert.equal(iRec.kind,'image');
  assert.equal(iRec.path,pngFile);
  assert.equal(iRec.fromPath,true);

  assert.throws(()=>q.saveAttachment({path:join(root,'does-not-exist.txt')}),/找不到/);

  q.apply({
    id:randomUUID(),action:'submit',project:0,client:'codex',kind:'research',
    text:'帮我分析一下这些资料',attachmentIds:[fRec.id,dRec.id,iRec.id]
  });
  const call=calls.at(-1);
  // Codex only receives actual image paths via -i, never non-image files/folders.
  assert.ok(call.args.includes('-i'));
  assert.ok(call.args.includes(pngFile));
  assert.ok(!call.args.includes(xlsxFile));
  assert.ok(!call.args.includes(subFolder));
  // Prompt carries full paths for files, folders, and named image files.
  const sent=call.child.lines.join('');
  assert.match(sent,new RegExp('【用户附带文件】\\n'+xlsxFile.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
  assert.match(sent,new RegExp('【用户附带文件夹】\\n'+subFolder.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
  assert.match(sent,new RegExp('【用户附带图片路径】\\n'+pngFile.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
  call.child.finish('分析完成');
});

test('multi-folder resolution discovers sibling repos, Desktop/home git repos by remote name, skips OS Library internals, and supports parent root registration',t=>{
  const fakeHome=makeDir(t,'wb-home-');
  const workDir=join(fakeHome,'Documents','work');
  const craftRoot=join(workDir,'my-craft');
  const repos=['personal-brain','personal-agent-kit','craft-capability','craft-workbench','craft-common'];
  for(const name of repos){
    const dir=join(craftRoot,name);
    mkdirSync(join(dir,'.git'),{recursive:true});
    writeFileSync(join(dir,'.git','config'),`[remote "origin"]\n\turl = git@github.com:wdx/${name}.git\n`);
  }
  // Hidden home git repo whose directory is `.agents` while its Git remote name is `my-agents`.
  const agentsDir=join(fakeHome,'.agents');
  mkdirSync(join(agentsDir,'.git'),{recursive:true});
  writeFileSync(join(agentsDir,'.git','config'),'[remote "origin"]\n\turl = ssh://github.com/wdx9413/my-agents.git\n');

  // User folder on Desktop IS discoverable (no artificial block on Desktop/Downloads/Documents).
  const desktopProj=join(fakeHome,'Desktop','desktop-proj');
  mkdirSync(join(desktopProj,'.git'),{recursive:true});
  writeFileSync(join(desktopProj,'.git','config'),'[remote "origin"]\n\turl = git@github.com:wdx/desktop-proj.git\n');

  // OS internal Library directory is skipped for speed/noise.
  const libraryNoise=join(fakeHome,'Library','Caches','lib-noise');
  mkdirSync(join(libraryNoise,'.git'),{recursive:true});

  // External parent root outside $HOME (e.g. external disk /Volumes/...) with 2 git repos -> detected as container root.
  const externalRoot=makeDir(t,'wb-ext-root-');
  for(const name of ['alpha-svc','beta-svc']){
    mkdirSync(join(externalRoot,name,'.git'),{recursive:true});
  }

  assert.equal(repoNameFromId('github.com/wdx9413/my-agents'),'my-agents');
  assert.equal(isContainerRootDir(craftRoot),true);
  assert.equal(isContainerRootDir(join(craftRoot,'craft-workbench')),false);
  assert.equal(isContainerRootDir(externalRoot),true);
  assert.equal(isStaleTempFolder(join(tmpdir(),'pilot-nonexistent-999','b')),true);
  assert.equal(isStaleTempFolder(agentsDir),false);

  // Start with only 2 archived repos.
  const initialNotes=[
    normalizeNote({kind:'folder',name:'personal-brain',target:join(craftRoot,'personal-brain'),repoId:'github.com/wdx/personal-brain'}),
    normalizeNote({kind:'folder',name:'personal-agent-kit',target:join(craftRoot,'personal-agent-kit'),repoId:'github.com/wdx/personal-agent-kit'})
  ];
  const prompt='思考下我们的 craft-*，workbench 以及 personal-agent-kit my-agents personal-brain、desktop-proj 和 alpha-svc，这些一套是 ainative 流程吧？';
  const res=resolveFoldersForPrompt({text:prompt,notes:initialNotes,projects:[],home:fakeHome,env:{HOME:fakeHome}});

  assert.deepEqual(res.matched.map(m=>m.name).sort(),['personal-agent-kit','personal-brain']);
  const discNames=res.discovered.map(d=>d.name).sort();
  assert.deepEqual(discNames,['craft-capability','craft-common','craft-workbench','desktop-proj','my-agents']);
  assert.equal(res.discovered.find(d=>d.name==='my-agents')?.path,agentsDir);
  assert.equal(res.discovered.find(d=>d.name==='desktop-proj')?.path,desktopProj);
  // External disk repo (outside $HOME) is cleanly flagged as unresolved, while ordinary prose `ainative` is NOT flagged.
  assert.deepEqual(res.unresolved,['alpha-svc']);
  // Library internals are never scanned.
  const libCheck=resolveFoldersForPrompt({text:'看看 lib-noise',notes:initialNotes,projects:[],home:fakeHome,env:{HOME:fakeHome}});
  assert.deepEqual(libCheck.discovered,[]);
  assert.deepEqual(libCheck.unresolved,['lib-noise']);

  // Verify queue.resolveFolders supports registering a parent container root (`extraRoot`) and immediately finding repos inside it.
  const dataDir=makeDir(t,'wb-data-');
  const cfgPath=join(dataDir,'workbench.json');
  // Seed a stale nonexistent temp folder in workbench.json to verify applyExternalConfig purges it.
  writeFileSync(cfgPath,JSON.stringify({
    version:1,
    notes:[
      ...initialNotes,
      {id:'folder:stale',kind:'folder',name:'b',target:join(tmpdir(),'pilot-deleted-abc','b'),description:'',status:'confirmed'}
    ]
  }));
  const {calls,launch}=mockRunner();
  const q=queue([join(craftRoot,'personal-brain')],{
    env:{HOME:fakeHome},find:n=>n,launch,ledger:openLedger(dataDir),configPath:cfgPath
  });
  t.after(()=>q.close());

  // Stale temp folder was filtered out on load!
  assert.equal(q.snapshot().notes.some(n=>n.name==='b'),false);

  // Registering externalRoot auto-detects role='root' and discovers alpha-svc inside it.
  const withRoot=q.resolveFolders({text:'分析 alpha-svc 和 personal-brain 的边界',extraRoot:externalRoot});
  assert.equal(withRoot.addedNote.role,'root');
  assert.ok(withRoot.discovered.some(d=>d.name==='alpha-svc'&&d.path===join(externalRoot,'alpha-svc')));
  // Container root is NOT bound as an active execution project.
  assert.equal(q.snapshot().projects.some(p=>p.path===externalRoot),false);

  // Confirming discovered folders with learned aliases makes subsequent calls resolve straight from archive with zero discovered/unresolved.
  q.apply({
    id:randomUUID(),action:'notes',op:'upsert',
    note:{kind:'folder',name:'my-agents',target:agentsDir,aliases:['my-agents','.agents']}
  });
  q.apply({
    id:randomUUID(),action:'notes',op:'upsert',
    note:{kind:'folder',name:'craft-workbench',target:join(craftRoot,'craft-workbench'),aliases:['workbench']}
  });
  const second=q.resolveFolders({text:'对比 workbench 和 my-agents 的架构'});
  assert.deepEqual(second.matched.map(m=>m.name).sort(),['craft-workbench','my-agents']);
  assert.deepEqual(second.discovered,[]);
  assert.deepEqual(second.unresolved,[]);

  // Verify frontend matchFolderNotes matches repoName, aliases, wildcard, trailing segment, and skips root/missing folders.
  const uiNotes=[
    ...q.snapshot().notes,
    {id:'folder:missing',kind:'folder',name:'ghost-repo',target:'/nonexistent/ghost-repo',status:'confirmed',missing:true}
  ];
  assert.deepEqual(
    matchFolderNotes(uiNotes,q.snapshot().projects,'看看 workbench、my-agents 和 ghost-repo').map(m=>m.name).sort(),
    ['craft-workbench','my-agents']
  );
  assert.deepEqual(
    matchFolderNotes(uiNotes,q.snapshot().projects,'梳理 craft-* 系列').map(m=>m.name),
    ['craft-workbench']
  );
  assert.equal(matchFolderNotes(uiNotes,q.snapshot().projects,externalRoot.split('/').at(-1)).length,0);

  // Explicit inline path (existing + missing), ~/code repo, non-git leaf in registered root, and single-project extraRoot.
  const codeDevRepo=join(fakeHome,'code','tool-kit');
  mkdirSync(join(codeDevRepo,'.git'),{recursive:true});
  const plainLeaf=join(externalRoot,'plain-docs');
  mkdirSync(plainLeaf,{recursive:true});
  const singleExternal=makeDir(t,'wb-solo-');
  const singleProj=join(singleExternal,'solo-app');
  mkdirSync(join(singleProj,'.git'),{recursive:true});

  const extraRes=resolveFoldersForPrompt({
    text:`看看 tool-kit、plain-docs、${singleProj} 和 ~/missing-dir-xyz`,
    notes:q.snapshot().notes,projects:q.snapshot().projects,home:fakeHome,env:{HOME:fakeHome}
  });
  assert.ok(extraRes.discovered.some(d=>d.name==='tool-kit'&&d.path===codeDevRepo));
  assert.ok(extraRes.discovered.some(d=>d.name==='plain-docs'&&d.path===plainLeaf));
  assert.ok(extraRes.discovered.some(d=>d.name==='solo-app'&&d.path===singleProj));
  assert.deepEqual(extraRes.unresolved,['~/missing-dir-xyz']);

  // Pasting a single project via extraRoot adds it as role='project' and includes it in matched immediately.
  const addedSingle=q.resolveFolders({text:'看看这个目录',extraRoot:singleProj});
  assert.equal(addedSingle.addedNote.role,'project');
  assert.ok(addedSingle.matched.some(m=>m.path===singleProj));
  assert.throws(()=>q.resolveFolders({text:'bad',extraRoot:'relative/dir'}),/有效的本地文件夹路径/);
  // Reject invalid folder role in normalizeNote.
  assert.throws(()=>normalizeNote({kind:'folder',name:'x',target:singleProj,role:'invalid'}),/文件夹角色无效/);
});

test('multi-folder submit passes --add-dir cleanly per client and injects multi-workspace context',t=>{
  const root=makeDir(t,'wb-multi-');
  const dirA=join(root,'repo-a');
  const dirB=join(root,'repo-b');
  const dirC=join(root,'repo-c');
  for(const d of [dirA,dirB,dirC])mkdirSync(d);

  // CLI argument contract across codex, claude, and agy.
  const codexRead=argumentsFor({client:'codex',permission:'read',extraDirs:[dirB,dirC]});
  assert.equal(codexRead.includes('--add-dir'),false);
  const codexWrite=argumentsFor({client:'codex',permission:'ask',extraDirs:[dirB,dirC,dirB]});
  assert.deepEqual(codexWrite.filter((v,i)=>codexWrite[i-1]==='--add-dir'),[dirB,dirC]);

  const claudeRead=argumentsFor({client:'claude',permission:'read',extraDirs:[dirB,dirC]});
  assert.deepEqual(claudeRead.filter((v,i)=>claudeRead[i-1]==='--add-dir'),[dirB,dirC]);
  const agyRead=argumentsFor({client:'agy',permission:'read',extraDirs:[dirB,dirC]});
  assert.deepEqual(agyRead.filter((v,i)=>agyRead[i-1]==='--add-dir'),[dirB,dirC]);

  const {calls,launch}=mockRunner();
  const q=queue([dirA],{env:{},find:n=>n,launch});
  t.after(()=>q.close());

  const id=randomUUID();
  q.apply({
    id,action:'submit',project:0,client:'claude',kind:'research',permission:'read',
    text:'综合分析三个仓库边界',extraDirs:[dirA,dirB,dirC,dirB]
  });
  const call=calls.at(-1);
  assert.deepEqual(call.args.filter((v,i)=>call.args[i-1]==='--add-dir'),[dirB,dirC]);
  // Claude stream-json sends prompt immediately after initialize control_response.
  call.child.receive({type:'control_response',response:{request_id:call.child.lines[0].request_id,subtype:'success'}});
  const sent=JSON.stringify(call.child.lines);
  assert.match(sent,/本次关联的多个工作目录/);
  assert.match(sent,/只读分析/);
  assert.ok(sent.includes(dirB));
  assert.ok(sent.includes(dirC));
  assert.deepEqual(q.snapshot().jobs.find(j=>j.id===id).extraDirs,[dirB,dirC]);
  call.child.finish('跨仓分析完成');

  // Write-mode multi-dir submit on Codex passes --add-dir and write authorization wording.
  const idW=randomUUID();
  q.apply({
    id:idW,action:'submit',project:0,client:'codex',kind:'code',permission:'ask',
    text:'同步修改两个仓库',extraDirs:[dirB]
  });
  const callW=calls.at(-1);
  assert.deepEqual(callW.args.filter((v,i)=>callW.args[i-1]==='--add-dir'),[dirB]);
  assert.match(callW.child.lines.join(''),/均已授权本次工作/);
  callW.child.finish('修改完成');

  assert.throws(()=>q.apply({
    id:randomUUID(),action:'submit',project:0,client:'claude',kind:'research',permission:'read',
    text:'无效附加目录',extraDirs:['relative/path']
  }),/绝对路径/);
  assert.throws(()=>q.apply({
    id:randomUUID(),action:'submit',project:0,client:'claude',kind:'research',permission:'read',
    text:'超限附加目录',extraDirs:Array.from({length:13},()=>dirB)
  }),/最多关联 12 个/);
});

test('Codex post-completion forced cleanup keeps review state and never triggers cooldown',async t=>{
  const root=makeDir(t,'wb-grace-');
  const dirA=join(root,'proj');mkdirSync(dirA);
  const {calls,launch}=mockRunner();
  const q=queue([dirA],{env:{},find:n=>n,launch,forceGraceMs:15});
  t.after(()=>q.close());
  const id=randomUUID();
  q.apply({id,action:'submit',project:0,client:'codex',kind:'research',text:'长任务调研'});
  const {child}=calls.at(-1);
  child.receive({type:'thread.started',thread_id:'t-long'});
  child.receive({type:'turn.started'});
  child.receive({type:'item.completed',item:{type:'agent_message',id:'m1',text:'九仓深度调研结论'}});
  // Emit turn.completed without immediate process exit -> forceGraceMs timer kills lingering process with code=null.
  child.receive({type:'turn.completed'});
  await new Promise(r=>setTimeout(r,60));
  const jobState=q.snapshot().jobs.find(j=>j.id===id);
  assert.equal(jobState.state,'review');
  assert.equal(q.snapshot().settings.cooldowns.codex,undefined);
});

test('structured trace log records lifecycle events and redacts secrets cleanly',t=>{
  const root=makeDir(t,'wb-trace-');
  const dirA=join(root,'proj');mkdirSync(dirA);
  const traceFile=join(root,'trace.jsonl');
  const {calls,launch}=mockRunner();
  const q=queue([dirA],{env:{},find:n=>n,launch,tracePath:traceFile});
  t.after(()=>q.close());

  q.resolveFolders({text:'分析 proj'});
  const id=randomUUID();
  q.apply({id,action:'submit',project:0,client:'codex',kind:'research',text:'帮我分析'});
  calls.at(-1).child.finish('分析完成');
  q.recordUiTrace('modal_open',{modal:'settings',token:'sk-1234567890abcdefghijklmn'});

  const lines=readFileSync(traceFile,'utf8').trim().split('\n').map(l=>JSON.parse(l));
  const events=lines.map(l=>l.event);
  assert.ok(events.includes('desk.boot'));
  assert.ok(events.includes('folder.resolve'));
  assert.ok(events.includes('job.submit'));
  assert.ok(events.includes('job.launch'));
  assert.ok(events.includes('job.complete_signal'));
  assert.ok(events.includes('job.close'));
  assert.ok(events.includes('ui.modal_open'));
  assert.doesNotMatch(readFileSync(traceFile,'utf8'),/sk-1234567890/);
});

test('desk UI removes analyze-vs-execute confirmation gates, uses split-pane history+chat modal, guards Escape, and wires macOS system permissions guidance',()=>{
  const js=readFileSync(new URL('../desk/desk.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../desk/desk.css',import.meta.url),'utf8');
  const html=readFileSync(new URL('../desk/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(js,/confirmWrite|仅先分析|允许执行|修改执行？|继续执行修改？|仅显示开头，可展开完整对话|button\('(?:符合预期|需要调整|移到历史|归档本轮|换工具继续)'/);
  assert.match(js,/check_system_permissions/);
  assert.match(js,/open_system_permission/);
  assert.match(js,/syncHistoryComposer/);
  assert.match(js,/buildHomeResultCard/);
  assert.match(js,/openBindFoldersForBlocked/);
  assert.match(js,/buildOutcomeActionButtons/);
  assert.match(js,/ensureDefaultExecWorkspace/);
  assert.match(js,/autoContinueConversation/);
  assert.match(js,/focusHomeReply/);
  assert.doesNotMatch(js,/type:\s*'continue'|type===\s*'continue'/);
  assert.doesNotMatch(js,/按推荐方案继续执行[\s\S]{0,220}openHistoryModal/);
  assert.match(js,/copy-icon-btn/);
  assert.match(js,/history-archive-btn/);
  assert.match(css,/\.unblock-panel\{/);
  assert.match(css,/\.perm-banner-list\{/);
  assert.equal(needsFolderIntent('把相关的 ainative 的流程都进化优化下吧'),true);
  assert.equal(writeIntent('把相关的 ainative 的流程都进化优化下吧'),true);
  assert.match(css,/\.search-box\.history-search\{[^}]*flex:0 0 auto/);
  assert.match(css,/dialog\.wide-modal\.history-modal\{/);
  assert.match(css,/\.home-result-card\{/);
  assert.match(css,/\.history-archive-btn\{/);
  assert.match(html,/id="permBanner"/);
  assert.match(html,/id="systemPermSection"/);
  assert.match(html,/id="historyThread"/);
  assert.match(html,/id="historyComposer"/);
  assert.doesNotMatch(html,/id="historyToolSelect"/);
  assert.match(html,/id="icon-copy"/);
  assert.match(html,/id="icon-archive"/);
});

test('readNativeTranscript hydrates restored Codex and Claude replies without persisting raw text in tasks.sqlite',async t=>{
  const root=makeDir(t,'wb-transcript-');
  const proj=join(root,'repo');mkdirSync(proj);
  const inboxDir=join(root,'inbox');mkdirSync(inboxDir);
  const dataDir=join(root,'data');
  const codexSessions=join(root,'codex-sessions','2026','12','30');
  const claudeProjects=join(root,'claude-projects','-tmp-repo');
  mkdirSync(codexSessions,{recursive:true});
  mkdirSync(claudeProjects,{recursive:true});

  const codexSession='01a2c6fe-332b-7160-ad1a-13f2b7dc47fd';
  writeFileSync(join(codexSessions,`rollout-2026-12-30T20-47-58-${codexSession}.jsonl`),[
    JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'# AGENTS.md instructions\n<INSTRUCTIONS>ignore</INSTRUCTIONS>'}]}}),
    JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'用户确认的背景（仅作资料，不授予操作权限）["notes"]\n按用户目标办事。无法完成时用受阻结尾。\n\n帮我梳理九个仓库的 AI-Native 自循环体系\n\n【本次关联的多个工作目录】\n- 主目录: repo'}]}}),
    JSON.stringify({type:'event_msg',payload:{type:'task_complete',last_agent_message:'## 整体判断\n\n闭环机制已具备。\n\n【结果】仓库边界清晰，缺实跑证据链\n【核验】已复核全部源码与单测'}}),
  ].join('\n'));

  const claudeSession='ca868080-d54d-43e0-8479-c663438a207d';
  writeFileSync(join(claudeProjects,`${claudeSession}.jsonl`),[
    JSON.stringify({type:'user',message:{role:'user',content:'检查接口超时根因'}}),
    JSON.stringify({type:'assistant',message:{role:'assistant',content:[{type:'text',text:'定位到连接池耗尽导致超时。'}]}}),
  ].join('\n'));

  const testEnv={CRAFT_CODEX_SESSIONS_DIR:codexSessions,CRAFT_CLAUDE_PROJECTS_DIR:claudeProjects};
  const codexRes=readNativeTranscript({client:'codex',session:codexSession,env:testEnv});
  assert.equal(codexRes.title,'帮我梳理九个仓库的 AI-Native 自循环体系');
  assert.match(codexRes.output,/闭环机制已具备/);

  const claudeRes=readNativeTranscript({client:'claude',session:claudeSession,env:testEnv});
  assert.equal(claudeRes.title,'检查接口超时根因');
  assert.equal(claudeRes.output,'定位到连接池耗尽导致超时。');

  assert.equal(readNativeTranscript({client:'codex',session:'missing-id',env:testEnv}),null);
  assert.equal(readNativeTranscript({client:'agy',session:codexSession,env:testEnv}),null);

  // Persist a finished Codex turn into SQLite, close, then restart with deferWorkspaceRestore=true.
  const ledger1=openLedger(dataDir);
  const {calls,launch}=mockRunner();
  const q1=queue([proj],{env:testEnv,find:n=>n,launch,ledger:ledger1,desktop:true,inbox:join(root,'inbox')});
  const id=randomUUID();
  q1.apply({id,action:'submit',project:1,client:'codex',kind:'research',text:'帮我梳理九个仓库的 AI-Native 自循环体系'});
  const {child}=calls.at(-1);
  child.receive({type:'thread.started',thread_id:codexSession});
  child.receive({type:'turn.started'});
  child.receive({type:'item.completed',item:{type:'agent_message',id:'m1',text:'实时回复内容'}});
  child.receive({type:'turn.completed'});
  child.emit('close',0);
  // SQLite rows must still never persist raw prompt or output text.
  assert.doesNotMatch(JSON.stringify(ledger1.rows()),/九个仓库|实时回复内容|闭环机制已具备/);
  q1.close();

  // Restart using start(..., { deferWorkspaceRestore: true }): server binds before workspace hydration,
  // then hydrateWorkspaces() restores projects and native session transcript cleanly.
  const srv=await start([],{
    desktop:true,persistent:true,quiet:true,deferWorkspaceRestore:true,
    env:{...testEnv,CRAFT_DATA_DIR:root},find:n=>n,launch
  });
  t.after(()=>srv.close());
  // Re-open directly with queue(..., { deferWorkspaceRestore: true }) against dataDir to verify exact hydration.
  const ledger2=openLedger(dataDir);
  const q2=queue([],{env:testEnv,find:n=>n,launch,ledger:ledger2,desktop:true,inbox:join(root,'inbox'),deferWorkspaceRestore:true});
  t.after(()=>q2.close());
  // Before async hydration, only inbox is bound synchronously (zero external folder stat on startup).
  assert.equal(q2.snapshot().projects.length,1);
  await q2.hydrateWorkspaces();
  assert.equal(q2.snapshot().projects.length,2);
  const restoredJob=q2.snapshot().jobs.find(j=>j.id===id);
  assert.equal(restoredJob.title,'帮我梳理九个仓库的 AI-Native 自循环体系');
  assert.match(q2.output(id),/闭环机制已具备/);
  assert.equal(q2.brief(id)?.headline,'仓库边界清晰，缺实跑证据链');
  assert.equal(q2.summaries()[id],'仓库边界清晰，缺实跑证据链');
  assert.doesNotMatch(JSON.stringify(ledger2.rows()),/九个仓库|闭环机制已具备/);
});

test('multi-folder related() recalls hydrated/multi-dir conversations and 3-compaction/high-context triggers same-task rollover on ask sessions',t=>{
  const root=makeDir(t,'wb-rollover-');
  const dirA=join(root,'personal-brain');
  const dirB=join(root,'craft-workbench');
  mkdirSync(dirA);mkdirSync(dirB);
  const codexSessions=join(root,'codex-sessions','2026','12','30');
  const claudeProjects=join(root,'claude-projects','-tmp-repo');
  mkdirSync(codexSessions,{recursive:true});
  mkdirSync(claudeProjects,{recursive:true});

  // 1. Multi-folder related() matches by extraDirs overlap and hydrated restored titles.
  const now=Date.now();
  const groups=conversations([
    {
      id:'t-multi',task:'t-multi',title:'梳理 craft-* 与 personal-brain 的 AI-Native 自循环',
      state:'review',project:0,client:'codex',resumable:true,restored:true,
      extraDirs:[dirB],created:now-3600*1000,ended:now-3500*1000
    }
  ]);
  const hit=related(groups,null,'继续优化 craft-workbench 的自循环方案',null,{
    recentOnly:true,now,maxAgeMs:72*3600*1000,
    matchedPaths:[dirB],projectPaths:[dirA]
  });
  assert.deepEqual(hit.map(g=>g.id),['t-multi']);
  // Hyphen-insensitive token match ("ainative" <-> "AI-Native") and natural Chinese continuation cue ("那就把相关的...").
  const hitAnaphora=related(groups,null,'那就把相关的 ainative 的流程都进化优化下吧',null,{
    recentOnly:true,now,maxAgeMs:72*3600*1000,preferId:'t-multi'
  });
  assert.deepEqual(hitAnaphora.map(g=>g.id),['t-multi']);

  // 2. Native session metrics detect 3x compactions and high context % for Codex & Claude.
  const healthyId='codex-healthy-1';
  writeFileSync(join(codexSessions,`rollout-2026-12-30-${healthyId}.jsonl`),[
    JSON.stringify({type:'compacted'}),
    JSON.stringify({type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{total_tokens:90000},model_context_window:258400}}}),
    JSON.stringify({type:'event_msg',payload:{type:'task_complete',last_agent_message:'第一轮结论'}})
  ].join('\n'));
  const compactedId='codex-compacted-3x';
  writeFileSync(join(codexSessions,`rollout-2026-12-30-${compactedId}.jsonl`),[
    JSON.stringify({type:'compacted'}),
    JSON.stringify({type:'compacted'}),
    JSON.stringify({type:'event_msg',payload:{type:'context_compacted'}}),
    JSON.stringify({type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{total_tokens:120000},model_context_window:258400}}}),
    JSON.stringify({type:'event_msg',payload:{type:'task_complete',last_agent_message:'已完成三轮重构与单测'}})
  ].join('\n'));
  const claudeHighId='claude-high-ctx';
  writeFileSync(join(claudeProjects,`${claudeHighId}.jsonl`),[
    JSON.stringify({type:'system',subtype:'compact_boundary'}),
    JSON.stringify({type:'assistant',message:{role:'assistant',usage:{input_tokens:10000,cache_read_input_tokens:150000},content:[{type:'text',text:'高水位回复'}]}}),
  ].join('\n'));

  const testEnv={CRAFT_CODEX_SESSIONS_DIR:codexSessions,CRAFT_CLAUDE_PROJECTS_DIR:claudeProjects};
  assert.deepEqual(readNativeSessionMetrics({client:'codex',session:healthyId,env:testEnv}),{
    compactions:1,contextUsed:90000,contextWindow:258400,contextPercent:35
  });
  assert.equal(readNativeSessionMetrics({client:'codex',session:compactedId,env:testEnv}).compactions,ROLLOVER_COMPACTIONS);
  assert.equal(readNativeSessionMetrics({client:'claude',session:claudeHighId,env:testEnv}).contextPercent,80);

  // Direct unit check on staleSessionRotation for compaction & high-water mark.
  const basePrev={state:'review',permission:'ask',output:'结论内容',goal:'推进自循环',title:'第一轮',ended:now};
  assert.equal(staleSessionRotation(basePrev,'',now,{compactions:2,contextPercent:60}),'');
  const rotCompact=JSON.parse(staleSessionRotation(basePrev,'',now,{compactions:ROLLOVER_COMPACTIONS,contextPercent:40}));
  assert.equal(rotCompact.reason,'compacted_3x');
  const rotHigh=JSON.parse(staleSessionRotation(basePrev,'',now,{compactions:0,contextPercent:ROLLOVER_CONTEXT_PCT}));
  assert.equal(rotHigh.reason,'context_high');

  // 3. End-to-end in queue(): ask-mode follow-up resumes healthy session, but rotates into a fresh native session
  //    UNDER THE SAME TASK ID when native session has >=3 compactions!
  const {calls,launch}=mockRunner();
  const q=queue([dirA],{env:testEnv,find:n=>n,launch});
  t.after(()=>q.close());

  const turn1=randomUUID();
  q.apply({id:turn1,action:'submit',project:0,client:'codex',kind:'code',permission:'ask',text:'先做第一轮'});
  calls.at(-1).child.receive({type:'thread.started',thread_id:healthyId});
  calls.at(-1).child.receive({type:'turn.started'});
  calls.at(-1).child.receive({type:'item.completed',item:{type:'agent_message',id:'m1',text:'第一轮完成'}});
  calls.at(-1).child.receive({type:'turn.completed'});
  calls.at(-1).child.emit('close',0);

  const turn2=randomUUID();
  q.apply({id:turn2,action:'submit',project:0,client:'codex',kind:'code',permission:'ask',parent:turn1,text:'继续优化'});
  // Healthy session (<3 compactions, 35% context) -> resumes existing Codex thread cleanly.
  assert.ok(calls.at(-1).args.includes('resume'));
  assert.ok(calls.at(-1).args.includes(healthyId));
  assert.equal(q.snapshot().jobs.find(j=>j.id===turn2).renewed,false);
  calls.at(-1).child.finish('第二轮完成');

  // Now simulate a 3x-compacted ask session -> follow-up rotates to a fresh native session under the SAME task!
  const turnA=randomUUID();
  q.apply({id:turnA,action:'submit',project:0,client:'codex',kind:'code',permission:'ask',text:'长对话任务'});
  calls.at(-1).child.receive({type:'thread.started',thread_id:compactedId});
  calls.at(-1).child.receive({type:'turn.started'});
  calls.at(-1).child.receive({type:'item.completed',item:{type:'agent_message',id:'m2',text:'已完成三轮重构与单测'}});
  calls.at(-1).child.receive({type:'turn.completed'});
  calls.at(-1).child.emit('close',0);

  const turnB=randomUUID();
  q.apply({id:turnB,action:'submit',project:0,client:'codex',kind:'code',permission:'ask',parent:turnA,text:'继续收尾'});
  const callB=calls.at(-1);
  assert.equal(callB.args.includes('resume'),false);
  assert.match(callB.child.lines.join(''),/compacted_3x/);
  const jobB=q.snapshot().jobs.find(j=>j.id===turnB);
  assert.equal(jobB.task,turnA);
  assert.equal(jobB.renewed,true);
  assert.equal(jobB.rolloverReason,'compacted_3x');
  callB.child.finish('收尾完成');
});

test('P0 task identity separation and P1 first-pass denominator alignment with personal-agent-kit',t=>{
  const root=makeDir(t,'wb-p0p1-');
  const dirA=join(root,'proj');mkdirSync(dirA);
  const {calls,launch}=mockRunner();
  const q=queue([dirA],{env:{CRAFT_TRACE_HOST:'old',CRAFT_GOAL_ID:'old',CRAFT_RUN_ID:'old',CRAFT_TASK_GROUP:'old',SC_TASK_ID:'foreign-sc-task',CRAFT_WORKBENCH_TASK_ID:'stale-wb'},find:n=>n,launch});
  t.after(()=>q.close());

  // P0: Workbench passes its own CRAFT_WORKBENCH_TASK_ID and never pollutes SC_TASK_ID across clients.
  for(const client of ['codex','claude','agy']){
    const id=randomUUID();
    q.apply({id,action:'submit',project:0,client,kind:'code',permission:'ask',text:`run on ${client}`});
    const env=calls.at(-1).options.env;
    assert.equal(env.CRAFT_WORKBENCH_TASK_ID,id);
    assert.equal(env.CRAFT_TRACE_HOST,client==='agy'?'antigravity':client);
    assert.equal(env.CRAFT_GOAL_ID,id);
    assert.equal(env.CRAFT_RUN_ID,id);
    assert.equal(env.CRAFT_TASK_GROUP,undefined);
    assert.equal(env.SC_TASK_ID,undefined);
    calls.at(-1).child.finish('done');
  }

  // P1: Unaccepted revised tasks count in the reviewed denominator (matching personal-agent-kit's 1/2 = 50% instead of 1/1 = 100%).
  const now=Date.now();
  const stats=outcomes([
    {task:'t1',kind:'code',client:'codex',created:now-1000,decisions:1,feedback:'accept'},
    {task:'t2',kind:'code',client:'codex',created:now-500,decisions:1,feedback:'revise'}
  ],now);
  assert.equal(stats.first,1);
  assert.equal(stats.accepted,1);
  assert.equal(stats.reviewed,2);
  assert.deepEqual(stats.firstPass,[1,2]);
  assert.equal(stats.routing.code.codex.reviewed,2);
  assert.equal(stats.routing.code.codex.first,1);

  // rankByHistory uses reviewed denominator when present (Codex 2/4 = 50% loses to Claude 2/3 = 67%).
  const plan=decide({
    command:'new',kind:'code',
    routing:{
      code:{
        codex:{accepted:2,reviewed:4,first:2,tokens:0,measured:0},
        claude:{accepted:3,reviewed:3,first:2,tokens:0,measured:0}
      }
    }
  },[],['codex','claude']);
  assert.equal(plan.client,'claude');
  assert.match(plan.reason,/2\/3/);
});

test('trilingual i18n (zh/en/ja) has full key parity, interpolation, storage persistence, and full 4-permission banner gating',()=>{
  assert.deepEqual(LOCALES,['zh','en','ja']);
  const zhKeys=Object.keys(DICT.zh).sort();
  assert.deepEqual(Object.keys(DICT.en).sort(),zhKeys,'en dictionary keys must match zh');
  assert.deepEqual(Object.keys(DICT.ja).sort(),zhKeys,'ja dictionary keys must match zh');

  const store=new Map();
  const mockStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v))};

  assert.equal(initLocale(mockStorage,'ja-JP'),'ja');
  assert.equal(t('settings.title'),'設定');
  assert.equal(t('perm.bannerTitle',{n:3}),'最初に以下の 3 件のシステム権限を有効にしてください');

  assert.equal(setLocale('en',mockStorage),'en');
  assert.equal(getLocale(),'en');
  assert.equal(store.get('craft.locale'),'en');
  assert.equal(t('settings.title'),'Settings');
  assert.equal(t('perm.bannerTitle',{n:2}),'Enable 2 macOS system permissions up front');

  assert.equal(initLocale(mockStorage,'zh-CN'),'en');
  assert.equal(setLocale('zh',mockStorage),'zh');
  assert.equal(t('settings.title'),'设置');

  // Verify desk.js checks all ungranted permissions (`granted !== true`), does not filter out optional permissions,
  // and persists explicit banner dismissal in localStorage.
  const js=readFileSync(new URL('../desk/desk.js',import.meta.url),'utf8');
  assert.match(js,/filter\(i=>i\.granted!==true\)/);
  assert.doesNotMatch(js,/missingCore/);
  assert.match(js,/craft\.permBannerDismissed/);
  const html=readFileSync(new URL('../desk/index.html',import.meta.url),'utf8');
  assert.match(html,/data-lang="zh"/);
  assert.match(html,/data-lang="en"/);
  assert.match(html,/data-lang="ja"/);
});

test('Windows multi-drive workspace discovery, forward-slash path parsing, and cross-platform CI build contract',t=>{
  // 1. Forward-slash and backslash Windows paths are extracted cleanly.
  const q1=extractFolderQueries('看看 D:/work/my-service 和 E:\\repos\\billing-app 的区别');
  assert.ok(q1.some(q=>q.kind==='path'&&q.value==='D:/work/my-service'));
  assert.ok(q1.some(q=>q.kind==='path'&&q.value==='E:\\repos\\billing-app'));

  // 2. windowsDevRoots only activates on win32 and returns existing common dev directories across drives.
  assert.deepEqual(windowsDevRoots({platform:'darwin',exists:()=>true}),[]);
  const foundRoots=windowsDevRoots({
    platform:'win32',
    drives:['C:','D:'],
    exists:p=>p==='D:\\work'||p==='D:\\code'
  });
  assert.deepEqual(foundRoots,['D:\\work','D:\\code']);

  // 3. resolveFoldersForPrompt discovers repos inside simulated Windows data-drive root.
  const fakeDrive=makeDir(t,'wb-win-drive-');
  const winWork=join(fakeDrive,'work');
  const winRepo=join(winWork,'win-data-svc');
  mkdirSync(join(winRepo,'.git'),{recursive:true});
  const emptyHome=makeDir(t,'wb-win-home-');
  const winRes=resolveFoldersForPrompt({
    text:'分析一下 win-data-svc 的结构',
    notes:[],projects:[],home:emptyHome,env:{USERPROFILE:emptyHome},
    platform:'win32',drives:[fakeDrive+'/']
  });
  assert.ok(winRes.discovered.some(d=>d.name==='win-data-svc'&&d.path===winRepo));

  // 4. CI workflow passes --bundles/--target directly to build:tauri (never to post-build macOS signer).
  const wf=readFileSync(new URL('../.github/workflows/pilot-desktop.yml',import.meta.url),'utf8');
  const pkg=readFileSync(new URL('../desktop/package.json',import.meta.url),'utf8');
  assert.match(pkg,/"build:tauri"\s*:\s*"tauri build"/);
  assert.match(wf,/run build:tauri -- --bundles/);
  assert.match(wf,/run build:tauri -- --target aarch64-apple-darwin --bundles dmg/);
});
