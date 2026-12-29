// Explicit, local CLI surface. Never route a Craft task through a different executor.
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {readFileSync,realpathSync,statSync,existsSync} from 'node:fs';
import {basename,dirname,join,sep} from 'node:path';
import {executable,brief,decide} from './pilot.mjs';

const commands={
  codex:['exec','--sandbox','read-only','--ephemeral','-'],
  claude:['-p','--permission-mode','dontAsk','--tools','Read,Grep,Glob','--disallowedTools','mcp__*','--no-session-persistence','--max-turns','10'],
  agy:['--mode','plan','--sandbox','--disable-slash-commands','--print']
};
const live=j=>['running','stopping'].includes(j.state);
const clean=s=>s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu,'');
function workspace(dir){
  const root=realpathSync(dir);
  if(!statSync(root).isDirectory() || root===dirname(root)) throw Error('请指定项目目录');
  let cursor=root;
  while(cursor!==dirname(cursor)){
    if(existsSync(join(cursor,'.git'))) return {root,lock:cursor};
    cursor=dirname(cursor);
  }
  return {root,lock:root};
}
function overlaps(a,b){
  const x=a.toLowerCase()+sep,y=b.toLowerCase()+sep;
  return x.startsWith(y)||y.startsWith(x);
}

export function queue(dirs,{env=process.env,launch=spawn,find=executable,notify=()=>{},timeout=900000}={}){
  if(!dirs.length || dirs.length>12) throw Error('可指定 1 至 12 个工作区');
  const projects=dirs.map(workspace);
  const bins=Object.fromEntries(Object.keys(commands).map(c=>[c,find(c,env)]));
  const excluded=(env.CRAFT_PILOT_EXHAUSTED||'').split(',').map(s=>s.trim()).filter(Boolean);
  const clients=Object.keys(bins).filter(c=>bins[c]&&!excluded.includes(c));
  if(!clients.length) throw Error('没有可用客户端');
  const jobs=new Map();
  let rev=0;
  function changed(){notify(++rev);}
  function suggest(kind,agent){
    if(!['code','review','research','writing'].includes(kind)) throw Error('任务类型无效');
    let routing;
    try {routing=brief(env.CRAFT_PILOT_BRIEF).routing;} catch { /* no usable history */ }
    const panes=[...jobs.values()].filter(live).map(j=>({client:j.client,status:'working'}));
    const plan=decide({command:'new',kind,routing,agent},panes,clients,env.CRAFT_PILOT_AGENT);
    if(!agent&&!env.CRAFT_PILOT_AGENT&&plan.reason.startsWith('目录'))
      plan.reason=panes.length?'优先使用当前工作台中较空闲的客户端':'暂无足够的同类验收样本，按可用顺序选择';
    return plan;
  }
  function stop(job,reason){
    if(job.state==='queued'){job.state='cancelled';job.text='';changed();return;}
    if(job.state!=='running')return;
    job.state='stopping';job.reason=reason;changed();
    const signal=name=>{
      try {
        if(process.platform!=='win32' && job.child.pid) process.kill(-job.child.pid,name);
        else job.child.kill(name);
      } catch { /* wait for close before releasing the project */ }
    };
    signal('SIGTERM');
    job.force=setTimeout(()=>signal('SIGKILL'),3000);
  }
  function execute(j){
    j.state='running';
    const childEnv={...env};
    // Never inherit another repository's Git location, task, session or handoff lease.
    for(const key of Object.keys(childEnv)){
      if(/^(?:GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|CEILING_DIRECTORIES|CONFIG(?:_.*)?)|SC_(?:TASK_ID|SESSION_ID|HANDOFF_FILE|WORKTREE|PROJECT_ROOT)|CODEX_THREAD_ID|CLAUDE_CODE_SESSION_ID|CRAFT_CTX_PROJECT_BINDING|CRAFT_PILOT_BRIEF)$/i.test(key)) delete childEnv[key];
    }
    childEnv.PWD=projects[j.project].root;
    const dir=projects[j.project];
    let child;
    try {
      const current=workspace(dir.root);
      if(current.root!==dir.root||current.lock!==dir.lock)throw Error();
      child=j.child=launch(bins[j.client],commands[j.client],{cwd:dir.root,env:childEnv,
        detached:process.platform!=='win32',shell:false,stdio:['pipe','pipe','ignore']});
    } catch {j.state='failed';j.reason='启动失败，请检查工作区和客户端';j.text='';return;}
    j.timer=setTimeout(()=>stop(j,'已超时，请核对客户端状态'),timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',part=>{
      if(j.output.length<32000)j.output+=clean(part).slice(0,32000-j.output.length);
      if(j.output.length>=32000) j.clipped=true;
    });
    child.on('error',()=>{j.reason='无法确认客户端运行状态';});
    child.stdin.on('error',()=>{j.reason='客户端未确认接收，请勿直接重试';});
    child.on('close',code=>{
      clearTimeout(j.timer);clearTimeout(j.force);
      j.state=j.state==='stopping'?'cancelled':code===0&&j.output.trim()&&!j.reason?'review':'failed';
      if(j.state==='failed')j.reason ||= '未收到完整结果，请在原客户端核对';
      delete j.child;delete j.timer;delete j.force;
      pump();
    });
    child.stdin.end(j.text+'\n');
    j.text='';
  }
  function pump(){
    const active=[...jobs.values()].filter(live);
    for(const j of jobs.values()){
      if(active.length>=2)break;
      if(j.state!=='queued'||active.some(x=>overlaps(projects[j.project].lock,projects[x.project].lock)))continue;
      execute(j);
      if(live(j))active.push(j);
    }
    changed();
  }
  function apply({action,id,project,client,kind,text}){
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw Error('请求编号无效');
    const old=jobs.get(id);
    if(action==='submit'){
      if(old)throw Error('已接收过此编号，请核对任务');
      if(jobs.size>=100)throw Error('已达本次工作台上限，请核对结果后重开');
      if(!Number.isInteger(project)||!projects[project]||!clients.includes(client)||
         typeof text!=='string'||!text.trim()||text.length>6000||clean(text)!==text)throw Error('请检查项目、客户端和输入');
      suggest(kind,client);
      jobs.set(id,{id,project,client,kind,text,title:text.trim().slice(0,96),output:'',state:'queued'});
      pump();
    }else if(old&&action==='stop')stop(old,'已请求停止，请核对实际进度');
    else if(old&&action==='archive'&&!live(old)&&old.state!=='queued'){
      jobs.set(id,{id,state:'archived'});changed();
    }else throw Error('任务状态已变化');
  }
  function snapshot(){
    return {rev,clients,projects:projects.map(({root})=>({name:clean(basename(root)),path:clean(root)})),
      jobs:[...jobs.values()].filter(j=>j.state!=='archived').map(({id,title,project,client,kind,state,reason,clipped})=>
        ({id,title,project,client,kind,state,reason,clipped}))};
  }
  return {apply,snapshot,suggest,output:id=>jobs.get(id)?.output||'',close(){
    for(const job of jobs.values())if(job.state==='queued')stop(job);
    for(const job of jobs.values())if(live(job))stop(job,'工作台关闭');
  }};
}

export async function start(dirs,options={}){
  const token=randomBytes(32).toString('hex');
  const tasks=queue(dirs.length?dirs:[process.cwd()],options);
  const assets=new Map(['index.html','desk.js','desk.css'].map(name=>[name,readFileSync(new URL('../desk/'+name,import.meta.url))]));
  let origin;
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
    const json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
    if(!origin||'http://'+req.headers.host!==origin)return json({},403);
    const key=req.url==='/'?'index.html':req.url.slice(1);
    if(req.method==='GET'&&assets.has(key)){
      res.writeHead(200,{'Content-Type':({'index.html':'text/html','desk.js':'text/javascript','desk.css':'text/css'})[key]+';charset=utf-8'});
      return res.end(assets.get(key));
    }
    if(req.method!=='POST'||key!=='desk'||req.headers.origin!==origin||
       req.headers.authorization!=='Bearer '+token||req.headers['content-type']!=='application/json')return json({},403);
    try{
      let body='';
      req.setEncoding('utf8');
      for await(const chunk of req){body+=chunk;if(body.length>32000)return json({},413);}
      const request=JSON.parse(body);
      if(request.action==='suggest')return json(tasks.suggest(request.kind));
      if(request.action==='output')return json({text:tasks.output(request.id)});
      if(request.action!=='status')tasks.apply(request);
      const snapshot=tasks.snapshot();
      return json(request.action==='status'&&request.rev===snapshot.rev?{rev:snapshot.rev}:snapshot);
    }catch{return json({error:'请求未完成，请核对任务状态、客户端和输入。'},400);}
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  const url=origin+'/#'+token;
  const close=()=>{server.close();tasks.close();};
  if(!options.quiet){
    console.log('领航员 · 仅本机使用，请勿转发链接\n'+url+'\n按 Ctrl+C 停止后台任务并关闭服务。');
    process.once('SIGINT',close);process.once('SIGTERM',close);
  }
  return {url,close};
}
