import {createServer} from 'node:http';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {readFileSync,realpathSync,statSync,existsSync} from 'node:fs';
import {basename,dirname,join,sep,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {executable,brief,decide} from './pilot.mjs';
import {childEnvironment,hostManager,hosts} from './hosts.mjs';
import {argumentsFor,conversation,validSession} from './native.mjs';
import {openLedger,outcomes} from './ledger.mjs';

const live=j=>['running','approval','stopping'].includes(j.state);
const clean=s=>s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu,'');
function workspace(dir){
  const root=realpathSync(dir);
  const stat=statSync(root,{bigint:true});
  if(!stat.isDirectory() || root===dirname(root))throw Error('请指定项目目录');
  let lock=root;
  for(let p=root;p!==dirname(p);p=dirname(p)){
    if(existsSync(join(p,'.git'))){lock=p;break;}
  }
  return {root,lock,device:String(stat.dev),inode:String(stat.ino)};
}
function same(a,b){
  return a.root===b.root && a.inode===b.inode && a.device===b.device;
}
function overlaps(a,b){
  const x=a.toLowerCase()+sep,y=b.toLowerCase()+sep;
  return x.startsWith(y)||y.startsWith(x);
}
function terminate(child,force){
  try{
    if(process.platform==='win32' && child.pid){
      execFile(join(process.env.SystemRoot,'System32','taskkill.exe'),
        ['/PID',String(child.pid),'/T','/F'],{windowsHide:true},err=>{if(err)child.kill();});
    }else if(child.pid)process.kill(-child.pid,force?'SIGKILL':'SIGTERM');
    else child.kill();
  }catch{ /* wait for close, never release a running workspace */ }
}

export function queue(dirs,{env=process.env,launch=spawn,find=executable,notify=()=>{},timeout=900000,ledger,desktop=false}={}){
  if(dirs.length>12 || (!desktop&&!dirs.length))throw Error('可指定 1 至 12 个工作区');
  const projects=dirs.map(workspace);
  const bins=Object.fromEntries(hosts.map(c=>[c,find(c,env)]));
  const excluded=(env.CRAFT_PILOT_EXHAUSTED||'').split(',').map(s=>s.trim());
  const clients=hosts.filter(c=>bins[c]&&!excluded.includes(c));
  const jobs=new Map();
  let signedOut=new Set();
  const manager=hostManager(bins,env);
  async function diagnose(){
    const results=await manager.status();
    signedOut=new Set(results.filter(h=>h.login==='missing').map(h=>h.client));
    return results;
  }
  const blocks=(j,dir)=>j.state==='unknown'&&overlaps(j.lock||j.root,dir.lock);
  const locked=dir=>[...jobs.values()].some(j=>blocks(j,dir));
  const unbound=j=>!visible(j)&&projects.some(dir=>blocks(j,dir));
  let rev=0,closing=false;
  const changed=()=>notify(++rev);
  function add(dir){
    if(typeof dir!=='string'||!isAbsolute(dir))throw Error('需要项目绝对路径');
    const entry=workspace(dir);
    const index=projects.findIndex(p=>same(p,entry));
    if(index!==-1)return index;
    if(projects.length>=12)throw Error('本次工作区数量已达上限');
    projects.push(entry);changed();return projects.length-1;
  }
  for(const row of ledger?.rows()||[]){
    if(live(row)||row.state==='queued'){
      row.state=row.state==='queued'?'cancelled':'unknown';ledger.save(row);
    }
    const job={...row,project:-1,restored:true,title:'历史任务 · '+row.id.slice(0,8),output:''};
    jobs.set(job.id,job);
    if(desktop&&!row.archived){
      try{if(same(row,workspace(row.root)))add(row.root);}catch{ /* missing directories stay unbound */ }
    }
  }
  function visible(j){return !j.archived&&projects.some(p=>same(j,p));}
  const stats=()=>outcomes([...jobs.values()].filter(j=>projects.some(p=>same(j,p))));
  function suggest(kind,agent){
    if(!['code','review','research','writing'].includes(kind))throw Error('任务类型无效');
    let routing=stats().routing;
    try{routing=brief(env.CRAFT_PILOT_BRIEF).routing||routing;}catch{ /* optional private brief */ }
    const panes=[...jobs.values()].filter(live).map(j=>({client:j.client,status:'working'}));
    const plan=decide({command:'new',kind,routing,agent},panes,clients.filter(c=>!signedOut.has(c)&&(c!=='agy'||agent==='agy')),env.CRAFT_PILOT_AGENT==='agy'?undefined:env.CRAFT_PILOT_AGENT);
    if(!agent&&!env.CRAFT_PILOT_AGENT&&plan.reason.startsWith('目录'))
      plan.reason=panes.length?'优先空闲客户端':'同类验收样本不足，按可用顺序选择';
    return plan;
  }
  const save=j=>{ledger?.save(j);changed();};
  function stop(j,reason){
    if(j.state==='queued'){j.state='cancelled';j.text='';save(j);return;}
    if(!live(j)||j.state==='stopping')return;
    j.state='stopping';j.reason=reason;j.requests=[];changed();
    terminate(j.child,false);
    j.force=setTimeout(()=>terminate(j.child,true),1500);
  }
  function execute(j){
    const dir=projects[j.project];
    let child;
    try{
      const now=workspace(dir.root);
      if(!same(dir,now)||dir.lock!==now.lock)throw Error();
      j.state='running';save(j);
      const envChild=childEnvironment(env,dir.root);
      envChild.SC_TASK_ID=j.task;
      child=j.child=launch(bins[j.client],argumentsFor(j),{cwd:dir.root,env:envChild,
        detached:process.platform!=='win32',windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']});
    }catch{
      j.state='failed';j.reason='启动失败，请检查工作区和客户端';j.text='';save(j);return;
    }
    let complete=false,buffer='';
    const abort=reason=>{if(!complete&&j.state!=='stopping'){j.error=true;stop(j,reason);}};
    j.timer=setTimeout(()=>stop(j,'已超时，请核对原生会话'),timeout);
    child.on('error',()=>abort('客户端启动或连接失败'));
    child.stdin.on('error',()=>abort('未确认接收，请核对原生会话'));
    child.stdout.setEncoding('utf8');
    child.stdout.on('error',()=>abort('客户端输出中断'));
    child.on('close',code=>{
      clearTimeout(j.timer);clearTimeout(j.force);
      if(j.state==='stopping')j.state=j.error?'failed':'cancelled';
      else if(complete&&j.output.trim()&&(j.client!=='codex'||code===0))j.state='review';
      else {j.state='failed';j.reason='未收到完整结果，请核对登录状态、权限和原生会话';}
      j.ended=Date.now();
      delete j.child;delete j.timer;delete j.force;j.requests=[];
      save(j);pump();
      if(closing&&![...jobs.values()].some(live))ledger?.close();
    });
    const receive=conversation({...j,cwd:dir.root},{
      write:m=>child.stdin.write(JSON.stringify(m)+'\n'),
      session:id=>{j.session=id;save(j);},
      input:text=>child.stdin.end(text),
      text:s=>{
        const part=clean(s);
        if(j.output.length+part.length>32000)j.clipped=true;
        j.output+=part.slice(0,32000-j.output.length);changed();
      },
      ask:(label,answer)=>{
        if(j.requests.length>=10)throw Error();
        j.requests.push({key:randomUUID(),label:clean(label),answer});
        j.state='approval';j.decisions++;save(j);
      },
      done:()=>{
        if(j.requests.length)throw Error();
        complete=true;clearTimeout(j.timer);
        if(!child.stdin.writableEnded)child.stdin.end();
        j.force=setTimeout(()=>terminate(child,true),j.client==='codex'?10000:1500);
      }
    });
    j.text='';
    child.stdout.on('data',part=>{
      if(complete||j.state==='stopping')return;
      try{
        buffer+=part;
        let n;
        while((n=buffer.indexOf('\n'))!==-1){
          const line=buffer.slice(0,n);buffer=buffer.slice(n+1);
          if(line.trim())receive(JSON.parse(line));
          if(complete)return;
        }
        if(buffer.length>8*1024*1024)throw Error();
      }catch{abort('原生客户端拒绝请求或返回异常，请检查权限和会话');}
    });
  }
  function pump(){
    if(closing)return;
    const active=[...jobs.values()].filter(live);
    for(const j of jobs.values()){
      if(active.length>=2)break;
      if(j.state!=='queued'||active.some(x=>overlaps(projects[j.project].lock,projects[x.project].lock)))continue;
      execute(j);
      if(live(j))active.push(j);
    }
    changed();
  }
  function apply({action,id,project,client,kind,text,parent,permission='read',key,allow}){
    if(closing || typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw Error('请求编号无效');
    const old=jobs.get(id);
    if(parent!=null&&(typeof parent!=='string'||!parent))throw Error('请确认原任务');
    if(action==='submit'){
      if(old)throw Error('已接收过此编号，请核对任务');
      if([...jobs.values()].filter(visible).length>=100)throw Error('请先归档已结束的任务');
      const dir=projects[project];
      if(!Number.isInteger(project)||!dir||!['read','ask'].includes(permission)||
         typeof text!=='string'||!text.trim()||text.length>6000||clean(text)!==text)throw Error('请检查项目、权限和输入');
      if(locked(dir))throw Error('工作区有中断任务，请先核对是否已停止');
      const prev=parent?jobs.get(parent):null;
      if(parent && (!prev || !visible(prev)||!same(prev,dir)||!validSession(prev.session)||client!==prev.client||
        !['review','accepted','revise','failed','cancelled'].includes(prev.state)||
        [...jobs.values()].some(x=>x.parent===parent)))throw Error('请从原会话的最新结果接续');
      if(client!==undefined && !clients.includes(client))throw Error('指定的客户端不可用');
      const plan=suggest(kind,client);
      const j={id,parent,task:prev?.task||id,session:prev?.session,project,client:plan.client,kind,permission,
        ...dir,text,title:text.trim().slice(0,96),output:'',state:'queued',requests:[],decisions:0,created:Date.now()};
      save(j);jobs.set(id,j);pump();return;
    }
    if(!old||(!visible(old)&&!unbound(old)))throw Error('找不到任务');
    if(old.state==='unknown'){
      if(action!=='reconcile'||allow!==true)throw Error('请核对原生任务');
      old.state='cancelled';save(old);return;
    }
    if(action==='stop')stop(old,'已请求停止，请核对实际进度');
    else if(action==='decide'&&old.state==='approval'&&old.requests[0].key===key&&typeof allow==='boolean'){
      const request=old.requests.shift();
      old.state=old.requests.length?'approval':'running';
      request.answer(allow);changed();
    }else if(['accept','revise'].includes(action)&&old.state==='review'&&!old.feedback){
      old.feedback=action;old.state=action==='accept'?'accepted':'revise';save(old);
    }else if(action==='archive'&&!live(old)&&old.state!=='queued'){
      old.archived=true;old.title='';old.output='';save(old);
    }else throw Error('任务状态已变化');
  }
  function snapshot(){
    const parents=new Set([...jobs.values()].map(j=>j.parent));
    return {rev,clients,stats:stats(),projects:projects.map(p=>({name:clean(basename(p.root)),path:clean(p.root),locked:locked(p)})),
      jobs:[...jobs.values()].filter(j=>visible(j)||unbound(j)).sort((a,b)=>a.created-b.created).map(j=>{
        const {id,title,client,kind,state,reason,clipped,restored,created,task,permission}=j;
        if(unbound(j))return {id,state,created,client,restored:true,resumable:false,
          title:'相关工作区存在中断任务 · '+id.slice(0,8),project:projects.findIndex(p=>blocks(j,p))};
        const approval=j.requests?.[0];
        return {id,title,client,kind,state,reason,clipped,restored,created,task,permission,
          project:projects.findIndex(p=>same(j,p)),resumable:!locked(projects.find(p=>same(j,p)))&&!!j.session&&!parents.has(id)&&!live(j)&&state!=='queued',
          approval:approval&&{key:approval.key,label:approval.label}};
      })};
  }
  return {apply,snapshot,suggest,add,manager,diagnose,output:id=>jobs.get(id)?.output||'',close(){
    if(closing)return;
    closing=true;
    for(const job of jobs.values())if(live(job)||job.state==='queued')stop(job,'工作台关闭');
    if(![...jobs.values()].some(live))ledger?.close();
  }};
}

export async function start(dirs,options={}){
  const desktop=!!options.desktop;
  const token=randomBytes(32).toString('base64url');
  const ledger=options.persistent?openLedger(join(process.env.CRAFT_DATA_DIR||join(homedir(),'.craft_data'),
    desktop?'pilot-desktop':'pilot-web')):null;
  let tasks;
  try{tasks=queue(dirs.length||desktop?dirs:[process.cwd()],{...options,ledger});}
  catch(e){ledger?.close();throw e;}
  const assets=desktop?new Map():new Map(['index.html','desk.js','work.js','desk.css'].map(name=>[name,readFileSync(new URL('../desk/'+name,import.meta.url))]));
  let origin,install;
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
    function json(data,status=200){
      const body=JSON.stringify(data);
      res.writeHead(status,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)});res.end(body);
    }
    if(!origin||'http://'+req.headers.host!==origin)return json({},403);
    const key=req.url==='/'?'index.html':req.url.slice(1);
    if(!desktop&&req.method==='GET'&&assets.has(key)){
      res.writeHead(200,{'Content-Type':({'index.html':'text/html','desk.js':'text/javascript','work.js':'text/javascript','desk.css':'text/css'})[key]+';charset=utf-8'});
      return res.end(assets.get(key));
    }
    if(req.method!=='POST'||key!==(desktop?'api/desk':'desk')||req.headers.origin!==(desktop?undefined:origin)||
       req.headers.authorization!=='Bearer '+token||req.headers['content-type']!=='application/json')return json({},403);
    try{
      let body='';
      req.setEncoding('utf8');
      for await(const chunk of req){body+=chunk;if(body.length>32000)return json({},413);}
      const r=JSON.parse(body);
      if(r.action==='suggest')return json(tasks.suggest(r.kind));
      if(r.action==='output')return json({text:tasks.output(r.id)});
      if(r.action==='hosts')return json({hosts:await tasks.diagnose(),install});
      if(r.action==='install'){
        if(r.confirm!==true||!hosts.includes(r.client)||install?.state==='busy')return json({},400);
        install={client:r.client,state:'busy'};
        tasks.manager.install(r.client,r.names).then(()=>install.state='ready',()=>install.state='failed');
        return json(install);
      }
      if(r.action==='add'&&desktop)return json({project:tasks.add(r.path),...tasks.snapshot()});
      if(r.action!=='status'){
        try{tasks.apply(r);}
        catch{return json({error:'未能处理请求，请核对登录、原会话和项目状态。'},409);}
      }
      const snapshot=tasks.snapshot();
      return json(r.action==='status'&&r.rev===snapshot.rev?{rev:snapshot.rev}:snapshot);
    }catch{return json({error:'请求未完成，请核对任务状态、客户端和输入。'},400);}
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  const url=origin+'/#'+(desktop?'token=':'')+token;
  const close=()=>{server.close();tasks.close();};
  if(!options.quiet){
    console.log(desktop?'Craft API: '+url:'领航员 · 仅本机使用，请勿转发链接\n'+url+'\n按 Ctrl+C 停止后台任务并关闭服务。');
    process.once('SIGINT',close);process.once('SIGTERM',close);
  }
  return {url,close};
}
