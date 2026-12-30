import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {arch,hostname,platform,release,homedir} from 'node:os';
import {basename,isAbsolute,join} from 'node:path';
import {executable} from './pilot.mjs';

export const NOTE_KINDS=['folder','web','app','device'];
export const NOTE_STATUSES=['observed','confirmed','revoked'];
const SECRET=/(?:\b(?:api[_-]?(?:key|secret)|access[_-]?token|secret[_-]?key|authorization|password|passwd|pwd)\b\s*[:=]\s*\S{4,}|\bsk-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|https?:\/\/[^\s/:@]+:[^\s/@]+@)/iu;
const CONTROL=/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu;
const clean=s=>s.replace(CONTROL,'');

function assertCleanText(value,label,max,required=false){
  if(value===undefined||value===null){
    if(required)throw Error(label+'不能为空');
    return '';
  }
  if(typeof value!=='string'||value.length>max||clean(value)!==value)throw Error(label+'格式无效');
  const trimmed=value.trim();
  if(required&&!trimmed)throw Error(label+'不能为空');
  if(trimmed&&SECRET.test(trimmed))throw Error(label+'不能包含凭据或密钥');
  return trimmed;
}

function validateWebUrl(raw){
  let parsed;
  try{parsed=new URL(raw);}catch{throw Error('请输入完整的 https:// 或 http:// 网址');}
  if(!['http:','https:'].includes(parsed.protocol))throw Error('网页仅支持 http:// 或 https:// 地址');
  if(parsed.username||parsed.password)throw Error('网址不能包含账号或密码');
  return parsed.toString();
}

export function isGitWorktree(dir,{lstat=lstatSync}={}){
  if(typeof dir!=='string')return false;
  const parts=dir.split(/[\\/]+/);
  if(parts.includes('.worktrees')||parts.includes('worktrees'))return true;
  try{
    const gitEntry=lstat(join(dir,'.git'));
    // In a linked Git worktree, `.git` is a file containing `gitdir: ...`, whereas the main repo has a `.git` directory.
    return gitEntry.isFile();
  }catch{return false;}
}

export function gitRepoIdentity(dir,{exists=existsSync,readFile=readFileSync}={}){
  try{
    const cfgPath=join(dir,'.git','config');
    if(!exists(cfgPath))return '';
    const raw=readFile(cfgPath,'utf8');
    const originBlock=/\[remote\s+"origin"\]([\s\S]*?)(?:\n\[|$)/.exec(raw);
    const urlMatch=/^\s*url\s*=\s*(.+)$/m.exec(originBlock?originBlock[1]:raw);
    if(!urlMatch)return '';
    const url=urlMatch[1].trim().replace(/\.git$/i,'').replace(/^ssh:\/\//i,'').replace(/^https?:\/\/[^@/]+@/i,'').replace(/^https?:\/\//i,'').replace(/^git@/i,'').replace(/:/g,'/').toLowerCase();
    return url;
  }catch{return '';}
}

export function summarizeFolderDescription(dir,{exists=existsSync,readFile=readFileSync}={}){
  // 1. Try package.json description first if concise and meaningful.
  try{
    const pkgPath=join(dir,'package.json');
    if(exists(pkgPath)){
      const pkg=JSON.parse(readFile(pkgPath,'utf8'));
      if(typeof pkg.description==='string'){
        const desc=clean(pkg.description).trim();
        if(desc.length>=6&&desc.length<=160&&!SECRET.test(desc))return desc;
      }
    }
  }catch{ /* fall through */ }

  // 2. Try first clean prose line in CONTEXT.md or README.md.
  for(const filename of ['CONTEXT.md','README.md','readme.md']){
    try{
      const filePath=join(dir,filename);
      if(!exists(filePath))continue;
      const lines=readFile(filePath,'utf8').slice(0,4000).split(/\r?\n/u);
      let inFrontmatter=false,inFence=false;
      for(let idx=0;idx<lines.length;idx++){
        const raw=lines[idx].trim();
        if(idx===0&&raw==='---'){inFrontmatter=true;continue;}
        if(inFrontmatter){if(raw==='---')inFrontmatter=false;continue;}
        if(/^(?:```|~~~)/.test(raw)){inFence=!inFence;continue;}
        if(inFence||!raw)continue;
        if(/^(?:#|>|!\[|\[!\[|<|\||[-*]{3,}|<!--)/.test(raw))continue;
        const plain=clean(raw)
          .replace(/\[([^\]]+)\]\([^)]+\)/g,'$1')
          .replace(/[*_`~]/g,'')
          .replace(/\s+/g,' ')
          .trim();
        if(plain.length>=8&&!SECRET.test(plain)){
          return plain.length>120?plain.slice(0,119)+'…':plain;
        }
      }
    }catch{ /* try next doc */ }
  }
  return '';
}

export function normalizeNote(input,existing){
  if(!input||typeof input!=='object')throw Error('档案条目无效');
  const kind=input.kind??existing?.kind;
  if(!NOTE_KINDS.includes(kind))throw Error('不支持的档案分类');
  const name=assertCleanText(input.name??existing?.name,'名称',80,true);
  let target=assertCleanText(input.target??existing?.target,'位置或标识',400,kind==='folder'||kind==='web');
  if(kind==='folder'&&target&&!isAbsolute(target))throw Error('文件夹需要绝对路径');
  if(kind==='web')target=validateWebUrl(target);
  const description=assertCleanText(input.description??existing?.description,'描述',800,false);
  const status=input.status??existing?.status??'confirmed';
  if(!NOTE_STATUSES.includes(status))throw Error('档案状态无效');
  const now=Date.now();
  return {
    id:typeof input.id==='string'&&input.id.trim()?input.id.trim().slice(0,80):(existing?.id||randomUUID()),
    kind,
    name,
    target,
    description,
    status,
    repoId:input.repoId??existing?.repoId??'',
    createdAt:existing?.createdAt||now,
    updatedAt:now
  };
}

const CURATED_APPS=[
  {id:'ego-browser',name:'ego-browser',cli:'ego-browser',macApp:'/Applications/Ego.app',desc:'AI 自动化浏览器，可复用登录态查证网页与操作页面'},
  {id:'chrome',name:'Google Chrome',cli:'google-chrome',macApp:'/Applications/Google Chrome.app',desc:'主力浏览器，可用于网页查证与本地预览'},
  {id:'obsidian',name:'Obsidian',macApp:'/Applications/Obsidian.app',desc:'本地 Markdown 知识库，适合沉淀笔记、方案与复盘'},
  {id:'smartwork-cli',name:'SmartWork / D-Chat (dws)',cli:'dws',desc:'内部消息、文档、日程与知识图谱协作 CLI'},
  {id:'gh',name:'GitHub CLI (gh)',cli:'gh',desc:'GitHub 仓库、PR 与 Issue 自动化协作工具'},
  {id:'docker',name:'Docker',cli:'docker',macApp:'/Applications/Docker.app',desc:'本地容器运行与测试环境'}
];

const MENTIONED_APPS=[
  {re:/\bobsidian\b/i,name:'Obsidian',target:'obsidian',desc:'本地 Markdown 知识库，对话中高频使用'},
  {re:/\bego-?browser\b|\bego-?lite\b/i,name:'ego-browser',target:'ego-browser',desc:'AI 自动化浏览器入口'},
  {re:/\bfigma\b/i,name:'Figma',target:'figma',desc:'界面设计与原型协作工具'},
  {re:/\bnotion\b/i,name:'Notion',target:'notion',desc:'在线文档与知识库'},
  {re:/\blinear\b/i,name:'Linear',target:'linear',desc:'研发任务与需求追踪工具'},
  {re:/飞书|\bfeishu\b|\blark\b/i,name:'飞书',target:'feishu',desc:'办公协同与云文档工具'},
  {re:/\bdocker\b/i,name:'Docker',target:'docker',desc:'容器与本地服务环境'},
  {re:/\bplaywright\b/i,name:'Playwright',target:'playwright',desc:'浏览器自动化与页面验收工具'}
];

export function extractNoteSignals(text){
  if(typeof text!=='string')return [];
  const trimmed=text.trim();
  if(!trimmed||trimmed.length>4000||SECRET.test(trimmed))return [];
  const explicit=/(?:记住|记一下|记入档案|加到档案|保存到档案|以后都用)/.test(trimmed);
  const out=[];
  const seen=new Set();

  // 1. Safe http/https URLs (skip localhost/loopback and credentialed URLs).
  for(const m of trimmed.matchAll(/https?:\/\/[^\s"'<>()（）【】]+/gi)){
    const raw=m[0].replace(/[.,;!?，。；！？]+$/,'');
    try{
      const parsed=new URL(raw);
      if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password)continue;
      if(/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i.test(parsed.hostname))continue;
      const originUrl=parsed.origin+(parsed.pathname&&parsed.pathname!=='/'?parsed.pathname:'');
      const key='web:'+originUrl.toLowerCase();
      if(seen.has(key))continue;
      seen.add(key);
      out.push({
        key,
        kind:'web',
        name:parsed.hostname.replace(/^www\./i,''),
        target:originUrl,
        description:'对话中提到的常用工作网页',
        explicit
      });
    }catch{ /* ignore invalid URL */ }
  }

  // 2. Curated AI-native apps mentioned in conversation.
  for(const app of MENTIONED_APPS){
    if(!app.re.test(trimmed))continue;
    const key='app:'+app.target;
    if(seen.has(key))continue;
    seen.add(key);
    out.push({key,kind:'app',name:app.name,target:app.target,description:app.desc,explicit});
  }

  // 3. Explicit remote device / SSH host mention (e.g., "ssh dev-gpu-01" or "开发机 dev-02").
  const hostMatch=/(?:ssh\s+(?:[a-z0-9._-]+@)?|开发机\s*|测试机\s*|服务器\s*)([a-z][a-z0-9._-]{2,32})/i.exec(trimmed);
  if(hostMatch){
    const host=hostMatch[1];
    if(!/^(?:localhost|github\.com|gitlab\.com)$/i.test(host)){
      const key='device:'+host.toLowerCase();
      if(!seen.has(key)){
        seen.add(key);
        out.push({key,kind:'device',name:host,target:host,description:'对话中提到的远程开发/测试设备',explicit});
      }
    }
  }
  return out;
}

export function discoverEnvironment({
  env=process.env,home,osPlatform=platform(),osArch=arch(),osHost=hostname(),osRelease=release(),
  exists=existsSync,readFile=readFileSync,realpath=realpathSync,stat=statSync,lstat=lstatSync,find=executable
}={}){
  const items=[];
  const resolvedHome=home??env.HOME??env.USERPROFILE??homedir();
  const deviceLabel=osHost&&osHost!=='localhost'?osHost:(osPlatform==='darwin'?'Mac 本机':osPlatform==='win32'?'Windows 本机':'本机设备');
  const osName=osPlatform==='darwin'?'macOS':osPlatform==='win32'?'Windows':osPlatform;
  items.push({
    id:'device:local',
    kind:'device',
    name:deviceLabel,
    target:'local',
    description:`当前本机（${osName} ${osArch} ${osRelease}）`,
    status:'confirmed'
  });

  // Curated AI-Native apps only (never scans general /Applications clutter).
  for(const app of CURATED_APPS){
    const hasCli=app.cli&&typeof find==='function'?!!find(app.cli,env,osPlatform):false;
    const hasMac=osPlatform==='darwin'&&app.macApp&&exists(app.macApp);
    if(!hasCli&&!hasMac)continue;
    items.push({
      id:'app:'+app.id,
      kind:'app',
      name:app.name,
      target:app.cli||app.macApp||app.id,
      description:app.desc,
      status:'confirmed'
    });
  }

  // Read-only discovery from ~/.agents/.local/workspaces.md if present.
  // Automatically skips Git worktrees and deduplicates checkouts of the same Git repository.
  const mapPath=env.CRAFT_WORKSPACES_FILE||(resolvedHome?join(resolvedHome,'.agents','.local','workspaces.md'):'');
  const seenRepos=new Set();
  const seenPaths=new Set();
  try{
    if(mapPath&&exists(mapPath)){
      const raw=readFile(mapPath,'utf8');
      for(const line of raw.split(/\r?\n/u)){
        const trimmed=line.trim();
        if(!trimmed||trimmed.startsWith('#'))continue;
        const idx=trimmed.indexOf(' ');
        if(idx<=0)continue;
        const label=clean(trimmed.slice(0,idx)).trim();
        const dirPath=trimmed.slice(idx+1).trim();
        if(!label||!dirPath||!isAbsolute(dirPath))continue;
        try{
          const real=realpath(dirPath);
          if(!stat(real).isDirectory())continue;
          if(isGitWorktree(real,{lstat}))continue;
          const lowerPath=real.toLowerCase();
          if(seenPaths.has(lowerPath))continue;
          const repoId=gitRepoIdentity(real,{exists,readFile});
          if(repoId&&seenRepos.has(repoId))continue;
          seenPaths.add(lowerPath);
          if(repoId)seenRepos.add(repoId);
          const desc=summarizeFolderDescription(real,{exists,readFile});
          items.push({
            id:'folder:'+lowerPath,
            kind:'folder',
            name:label||basename(real),
            target:real,
            description:desc,
            repoId,
            status:'confirmed'
          });
        }catch{ /* Skip missing or non-directory entries. */ }
      }
    }
  }catch{ /* Ignore unreadable workspaces map. */ }
  return items;
}

export function mergeDiscoveredNotes(existing,discovered){
  const byKey=new Map();
  const byRepo=new Set();
  for(const item of existing){
    if(!NOTE_KINDS.includes(item.kind))continue;
    const key=item.kind+':'+(item.target||item.name).toLowerCase();
    byKey.set(key,item);
    if(item.kind==='folder'&&item.repoId)byRepo.add(item.repoId);
  }
  const merged=existing.filter(item=>NOTE_KINDS.includes(item.kind));
  for(const candidate of discovered){
    if(!NOTE_KINDS.includes(candidate.kind))continue;
    const key=candidate.kind+':'+(candidate.target||candidate.name).toLowerCase();
    const prev=byKey.get(key);
    if(prev){
      // Upgrade legacy boilerplate descriptions ("工作区目录（xxx）") or observed status cleanly.
      const boilerplate=/^工作区目录（[^）]+）$/.test(prev.description||'');
      if((boilerplate||!prev.description)&&candidate.description){
        prev.description=candidate.description;
        prev.status='confirmed';
        prev.updatedAt=Date.now();
      }
      continue;
    }
    if(candidate.kind==='folder'&&candidate.repoId&&byRepo.has(candidate.repoId))continue;
    const normalized=normalizeNote(candidate);
    byKey.set(key,normalized);
    if(normalized.repoId)byRepo.add(normalized.repoId);
    merged.push(normalized);
  }
  return merged;
}
