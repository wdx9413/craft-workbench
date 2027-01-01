#!/usr/bin/env node
// A terminal front door. Never evaluate shell text, read a transcript or inject into an existing pane.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync, openSync, closeSync, fstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const clients = ['codex', 'claude', 'agy'];
const waiting = new Set(['blocked']);
const directories = new WeakMap();
const safeId = value => typeof value === 'string' && /^[a-zA-Z0-9][\w:.-]{0,127}$/.test(value);
const clean = s => s.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '').slice(0,80);
function realPath(s) {
  try { return path.isAbsolute(s) && realpathSync(s); } catch { return false; }
}
export function executable(name, env, platform=process.platform) {
  const win=platform==='win32';
  const home=env.HOME || env.USERPROFILE || homedir();
  const dirs=[...(env.PATH||env.Path||'').split(path.delimiter),path.join(home,'.local','bin'),
    ...(win?[path.join(home,'AppData','Roaming','npm'),path.join(home,'.antigravity','bin')]:
      ['/opt/homebrew/bin','/usr/local/bin',path.join(home,'.antigravity','bin')])];
  const override=name==='craft'?env.CRAFT_EXECUTABLE:env['CRAFT_'+name.toUpperCase()+'_EXECUTABLE'];
  const candidates=[override];
  for(const dir of dirs) {
    if(name==='craft'&&override)break;
    if(!path.isAbsolute(dir))continue;
    // npm prepends project shims. They are not the user's native clients.
    if(/[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(dir))continue;
    candidates.push(path.join(dir,win?name+'.exe':name));
    if(win&&name==='craft')candidates.push(path.join(dir,'node_modules','craft','dist','core','cli.js'));
    if(win&&name==='claude')candidates.push(path.join(dir,'node_modules','@anthropic-ai','claude-code','bin','claude.exe'));
    if(win && name==='codex'){
      const vendor='vendor/'+(process.arch==='arm64'?'aarch64':'x86_64')+'-pc-windows-msvc/bin/codex.exe';
      const base=path.join(dir,'node_modules','@openai','codex');
      candidates.push(path.join(base,vendor),path.join(base,'node_modules','@openai','codex-win32-'+process.arch,vendor));
    }
  }
  for(const file of candidates){
    if(!file||!path.isAbsolute(file))continue;
    const craftScript=name==='craft'&&/\.[cm]?js$/i.test(file);
    if(win&&!craftScript&&!/\.exe$/i.test(file))continue;
    try {
      accessSync(file,craftScript?constants.R_OK:constants.X_OK);
      if(statSync(file).isFile())return file;
    } catch { /* try next trusted install location */ }
  }
}

export function inventory(raw, cwd) {
  if (!Array.isArray(raw)) throw Error('无法确认 herdr 窗格状态');
  return raw.flatMap(row => {
    if (!clients.includes(row?.agent)) return [];
    if (!safeId(row.pane_id)) throw Error('无效窗格编号');
    const root = realPath(row.foreground_cwd || row.cwd);
    const status = safeId(row.agent_status) ? row.agent_status : 'unknown';
    const item={pane:row.pane_id,client:row.agent,status,focused:row.focused===true,
      needsAttention:waiting.has(status),here:root===cwd,project:root ? clean(path.basename(root)) : '目录未知'};
    directories.set(item,root);
    return [item];
  }).sort((a,b)=>Number(b.needsAttention)-Number(a.needsAttention) || Number(b.here)-Number(a.here) ||
    Number(b.focused)-Number(a.focused) || a.pane.localeCompare(b.pane));
}

const kinds=['code','review','research','writing'];
export function brief(file) {
  if (!file) return {};
  if (!path.isAbsolute(file) || realpathSync(file)!==file) throw Error('简报须指定真实绝对路径');
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const st=fstatSync(fd);
    if (!st.isFile() || st.size>1024*1024 || st.nlink!==1 ||
        (process.getuid && (st.uid!==process.getuid() || (st.mode&0o077)))) throw Error('只接受本人私有简报');
    let data;
    try { data=JSON.parse(readFileSync(fd,'utf8')); }
    catch { throw Error('简报格式无效'); }
    const age=Date.now()-Date.parse(data.generated);
    if (data.status!=='ready' || !(age>=0 && age<=7200000) || data.week?.demo!==false ||
        data.today?.demo!==false || !Array.isArray(data.focus?.attention)) throw Error('简报过期或不可用，请刷新');
    const tasks=data.focus.attention.slice(0,3).map(({book,task,action})=>{
      if (![book,task].every(v=>typeof v==='string') || !['待决定','待验收','可领取','继续'].includes(action))
        throw Error('简报任务无效');
      return {book:clean(book),task:clean(task),action};
    });
    return {tasks,routing:data.week.routing};
  } finally { closeSync(fd); }
}

function rankByHistory(pool, stats) {
  // Compare like-for-like first pass rates aligned with Kit's reviewed denominator.
  // Partial costs are never treated as free.
  const denomOf=row=>Number.isSafeInteger(row?.reviewed)?row.reviewed:row?.accepted;
  const complete=pool.every(c=>{
    const row=stats?.[c];
    const denom=denomOf(row);
    return row && ['accepted','first','measured','tokens'].every(k=>Number.isSafeInteger(row[k]) && row[k]>=0)
      && Number.isSafeInteger(denom) && denom>=3 && row.accepted<=denom && row.first<=row.accepted && row.measured<=row.accepted;
  });
  if (!complete || pool.length<2) return false;
  const costs=pool.every(c=>stats[c].accepted>0 && stats[c].measured===stats[c].accepted);
  pool.sort((a,b)=>{
    const x=stats[a], y=stats[b];
    return y.first/denomOf(y)-x.first/denomOf(x) ||
      (costs ? x.tokens/x.accepted-y.tokens/y.accepted : 0);
  });
  const winner=stats[pool[0]];
  const winDenom=denomOf(winner);
  return '同类验收首过 '+winner.first+'/'+winDenom+
    (costs?'，平均 '+Math.round(winner.tokens/winner.accepted)+' Token':'，消耗缺测，未比较 Token');
}

function parse(args) {
  const options={command:args[0] || 'status'};
  if (!['status','next','go','new','resume','focus'].includes(options.command)) throw Error('使用 status、next、go、new、resume 或 focus');
  for (let i=1;i<args.length;i++) {
    const arg=args[i];
    if (arg==='--json') options.json=true;
    else if (arg==='--plan') options.plan=true;
    else if (arg==='--kind' && ['new','go'].includes(options.command) && !options.kind && kinds.includes(args[i+1])) options.kind=args[++i];
    else if (arg==='--brief' && ['new','go','status'].includes(options.command) && !options.file && args[i+1]) options.file=args[++i];
    else if (arg==='--agent' && !options.agent && clients.includes(args[i+1])) options.agent=args[++i];
    else if (!options.id && ['focus','resume'].includes(options.command) && safeId(arg)) options.id=arg;
    else throw Error('无效参数。只接受指定客户端和会话或窗格编号');
  }
  if (['focus','resume'].includes(options.command) && !options.id) throw Error('缺少编号');
  if (options.command==='resume' && !options.agent) throw Error('恢复会话须指定原客户端 --agent');
  if (['focus','next','status'].includes(options.command) && options.agent) throw Error('该操作无需 --agent');
  return options;
}

export function decide(opts, panes, available, preference) {
  const {command,id,agent}=opts;
  if (command==='status') return {action:'status'};
  if (command==='next') {
    if (!panes) throw Error('无法读取 herdr，未切换窗格');
    const blocked=panes.filter(p=>p.needsAttention);
    if (!blocked.length) return {action:'quiet'};
    if (blocked.length>1) return {action:'choose',choices:blocked.map(p=>p.pane)};
    return {action:'focus',pane:blocked[0].pane,client:blocked[0].client};
  }
  if (command==='focus') {
    const target=panes?.filter(p=>p.pane===id);
    if (target?.length!==1) throw Error('找不到唯一目标窗格');
    return {action:'focus',pane:id,client:target[0].client};
  }
  if (command==='go') {
    if (!panes) throw Error('无法读取 herdr。确认需要独立会话时使用 new');
    const local=panes.filter(p=>p.here && (!agent || p.client===agent));
    if (panes.some(p=>!directories.get(p) && (!agent || p.client===agent)))
      throw Error('有窗格目录无法核实。请用 focus 选择，或用 new 明确新开');
    if (local.length>1) return {action:'choose',choices:local.map(p=>p.pane)};
    if (local.length===1) return {action:'focus',pane:local[0].pane,client:local[0].client};
  }
  const preferred=agent || preference;
  if (preferred && !available.includes(preferred)) throw Error('指定的客户端不可用，未改用其他客户端');
  // Prefer familiar clients for this directory, then the one with fewer active panes.
  const score = client => (panes || []).reduce((n,p)=>n+(p.client!==client ? 0 :
    (p.here ? 1 : 0) - (p.status==='working' || p.needsAttention ? 2 : 0)),0);
  const pool=available.filter(c=>!opts.exhausted?.includes(c)).sort((a,b)=>score(b)-score(a));
  if (preferred && !pool.includes(preferred)) throw Error('指定客户端额度已用尽，未切换');
  if (available.length && !pool.length) throw Error('可用客户端额度均已用尽');
  const history=!preferred && opts.kind && rankByHistory(pool,opts.routing?.[opts.kind]);
  const client=preferred || pool[0];
  if (!client) throw Error('未找到可执行的 codex、claude 或 agy');
  const argv=command==='resume' ? [{codex:'resume',claude:'--resume',agy:'--conversation'}[client],id] : [];
  return {action:command==='resume'?'resume':'new',client,argv,
    reason:agent?'指定客户端':preference?'用户偏好':history || '目录使用情况和运行中的窗格数'};
}

export function run(args, {env=process.env,cwd=process.cwd(),spawn=spawnSync,find=executable,write=console.log}={}) {
  const opts=parse(args);
  let tasks,routing,warning;
  if (['status','new','go'].includes(opts.command)) {
    try { ({tasks,routing}=brief(opts.file || env.CRAFT_PILOT_BRIEF)); }
    catch (error) {
      if (opts.file) throw error;
      warning='已忽略不可用的本机简报，请核对路径、权限和刷新时间';
    }
  }
  opts.routing=routing;
  opts.exhausted=env.CRAFT_PILOT_EXHAUSTED?.split(',').map(s=>s.trim()) || [];
  if (opts.exhausted.some(c=>!clients.includes(c))) throw Error('额度排除名单无效');
  const bins=Object.fromEntries([...clients,'herdr'].map(k=>[k,find(k,env)]));
  const list=()=>{
    if (!bins.herdr) return null;
    const result=spawn(bins.herdr,['agent','list'],{encoding:'utf8',timeout:2000,maxBuffer:1024*1024,cwd});
    if (result.status!==0) return null;
    try { return inventory(JSON.parse(result.stdout).result.agents,realpathSync(cwd)); } catch { return null; }
  };
  const panes=list();
  const available=clients.filter(c=>bins[c]);
  const plan=decide(opts,panes,available,env.CRAFT_PILOT_AGENT);
  const attention=panes?.filter(p=>p.needsAttention).length;
  if (opts.json) write(JSON.stringify({available,panes,attention,tasks,warning,plan}));
  else {
    if (warning) write(warning);
    if (plan.action==='quiet') write('没有被阻塞的窗格，留在当前任务。');
    else if (plan.action==='status' || plan.action==='choose') {
      const rows=plan.choices ? panes.filter(p=>plan.choices.includes(p.pane)) : panes;
      write(rows ? '待处理 '+attention+' · 执行中 '+panes.filter(p=>p.status==='working').length+' · 共 '+panes.length+' 个窗格' : 'herdr 状态不可用');
      const limit=plan.choices ? rows.length : Math.min(3, Math.max(attention||0,3-(tasks?.length||0)));
      for (const p of rows?.slice(0,limit) || [])
        write([p.needsAttention?'!':p.focused?'*':' ',p.pane,p.client,p.project,p.status].join('  '));
      if (!plan.choices) for (const task of tasks?.slice(0,3-Math.min(rows?.length||0,limit)) || [])
        write([task.action,task.book,task.task].join(' · '));
      if (plan.choices) write('有多个候选会话，请用 focus 窗格编号 选择');
      else write('可用客户端 '+(available.join(' · ')||'无')+'。go 回到项目，new 新开会话，--json 查看全部。');
    } else write([plan.action,plan.client,plan.pane || plan.reason].join(' · '));
  }
  if (opts.json || opts.plan || ['status','choose','quiet'].includes(plan.action)) return 0;
  if (plan.action==='focus') {
    const before=panes.find(p=>p.pane===plan.pane);
    const current=list();
    const after=current?.find(p=>p.pane===plan.pane);
    if (opts.command!=='focus' && decide(opts,current,available,env.CRAFT_PILOT_AGENT).pane!==plan.pane)
      throw Error('候选已变化，请重新查看状态');
    if (!after || after.client!==before.client || after.here!==before.here || directories.get(after)!==directories.get(before))
      throw Error('目标已变化，请重新查看状态');
    const result=spawn(bins.herdr,['agent','focus',plan.pane],{cwd,timeout:3000,encoding:'utf8'});
    if (result.status!==0) throw Error('聚焦失败，未新建或重试');
    return 0;
  }
  const result=spawn(bins[plan.client],plan.argv,{cwd,stdio:'inherit'});
  if (result.error || result.status===null) throw Error('客户端未正常退出，未自动重试');
  return result.status;
}
async function main(){
  if(process.argv[2]!=='desk'){
    process.exitCode=run(process.argv.slice(2));
    return;
  }
  const {start}=await import('./desk.mjs');
  await start(process.argv.slice(3),{persistent:true});
}
// desk imports routing helpers from this module. Complete module evaluation first.
if(realPath(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
