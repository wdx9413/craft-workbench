import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,readdirSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {arch,hostname,platform,release,homedir,tmpdir} from 'node:os';
import {basename,dirname,isAbsolute,join,sep} from 'node:path';
import {executable} from './pilot.mjs';

export const NOTE_KINDS=['folder','web','app','device'];
export const NOTE_STATUSES=['observed','confirmed','revoked'];
export const FOLDER_ROLES=['project','root'];
// Only skip OS internals, package caches, and build artifacts during home scanning
// (never artificially block user directories like Desktop, Downloads, or Documents).
const SKIP_HOME_ROOTS=new Set(['library','applications','movies','music','pictures']);
const SKIP_PACKAGE_EXT=/\.(?:app|bundle|framework|photoslibrary|musiclibrary|tvlibrary|localized|xcodeproj|xcworkspace|playground|dmg|sparsebundle)$/i;
const SKIP_SCAN_DIRS=new Set([
  'node_modules','.git','.worktrees','worktrees','dist','build','target',
  'coverage','.pnpm-store','.next','.nuxt','.venv','venv','__pycache__',
  'vendor','.archify','.scratch','.super-code','.idea','.vscode',
  'cloudstorage','parallels','virtualbox vms'
]);
const COMPOUND_STOPWORDS=new Set([
  'ai-native','read-only','write-only','end-to-end','real-time','non-blocking',
  'long-term','short-term','full-stack','front-end','back-end','open-source',
  'cross-repo','cross-review','multi-step','auto-evolve','fast-exec','sub-agent',
  'pre-commit','ci-cd','utf-8','zh-cn','en-us','stream-json','node-test',
  'gpt-4','gpt-5','claude-3','claude-4','gemini-2','gemini-3','o3-mini'
]);
const SINGLE_STOPWORDS=new Set([
  'codex','claude','agy','antigravity','ainative','git','repo','repos','http','https',
  'json','yaml','toml','html','css','node','npm','pnpm','yarn','python','java','rust',
  'bash','shell','zsh','test','tests','spec','code','docs','readme','config','build',
  'start','stop','open','close','create','update','delete','remove','review','check',
  'plan','draft','summary','report','status','error','issue','branch','commit','merge',
  'push','pull','diff','main','master','local','remote','server','client','agent','agents',
  'skill','skills','plugin','plugins','model','models','prompt','token','tokens','quota',
  'folder','folders','workspace','workspaces','project','projects','file','files','path'
]);
const MAX_SCAN_DIRS=1200;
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

export function repoNameFromId(repoId){
  if(typeof repoId!=='string'||!repoId.trim())return '';
  const seg=repoId.trim().replace(/\/+$/,'').split('/').filter(Boolean).at(-1)||'';
  return clean(seg).trim();
}

export function normalizeAliases(raw){
  const list=Array.isArray(raw)
    ? raw
    : (typeof raw==='string'?raw.split(/[,，、\n]+/):[]);
  const out=[];
  const seen=new Set();
  for(const item of list){
    if(typeof item!=='string')continue;
    const trimmed=clean(item).trim();
    if(!trimmed||trimmed.length>80||SECRET.test(trimmed))continue;
    const key=trimmed.toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);
    out.push(trimmed);
    if(out.length>=16)break;
  }
  return out;
}

export function isStaleTempFolder(dir,{exists=existsSync,realpath=realpathSync,tempDir=tmpdir()}={}){
  if(typeof dir!=='string'||!dir.trim())return false;
  const roots=[tempDir];
  try{
    const real=realpath(tempDir);
    if(real&&real!==tempDir)roots.push(real);
  }catch{ /* use raw tmpdir */ }
  const normDir=dir.toLowerCase();
  const inTemp=roots.some(r=>normDir.startsWith(r.toLowerCase().replace(/[\\/]+$/,'')+sep));
  if(!inTemp)return false;
  return !exists(dir);
}

export function isContainerRootDir(dir,{exists=existsSync,readdir=readdirSync,lstat=lstatSync}={}){
  if(typeof dir!=='string'||!dir.trim())return false;
  try{if(exists(join(dir,'.git')))return false;}catch{ /* ignore */ }
  let repos=0;
  const inspect=(parent,depth)=>{
    if(repos>=2||depth>2)return;
    let entries=[];
    try{entries=readdir(parent,{withFileTypes:true});}catch{return;}
    for(const entry of entries.slice(0,40)){
      if(repos>=2)return;
      if(!entry.isDirectory())continue;
      const name=entry.name;
      if(name.startsWith('.')||SKIP_SCAN_DIRS.has(name.toLowerCase()))continue;
      const full=join(parent,name);
      try{
        if(exists(join(full,'.git'))&&!isGitWorktree(full,{lstat})){
          repos++;
          continue;
        }
      }catch{ /* ignore */ }
      if(depth<2)inspect(full,depth+1);
    }
  };
  inspect(dir,1);
  return repos>=2;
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
  const role=kind==='folder'?(input.role??existing?.role??'project'):undefined;
  if(kind==='folder'&&!FOLDER_ROLES.includes(role))throw Error('文件夹角色无效');
  const repoId=input.repoId??existing?.repoId??'';
  const repoName=kind==='folder'
    ? assertCleanText(input.repoName??existing?.repoName??repoNameFromId(repoId),'仓库名',80,false)
    : '';
  const aliases=kind==='folder'
    ? normalizeAliases(input.aliases!==undefined?input.aliases:(existing?.aliases||[]))
    : [];
  const now=Date.now();
  return {
    id:typeof input.id==='string'&&input.id.trim()?input.id.trim().slice(0,80):(existing?.id||randomUUID()),
    kind,
    name,
    target,
    description,
    status,
    repoId,
    ...(kind==='folder'?{role,repoName,aliases}:{}),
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
            repoName:repoNameFromId(repoId),
            role:isContainerRootDir(real,{exists,lstat})?'root':'project',
            aliases:[],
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
      if(candidate.kind==='folder'&&candidate.repoName&&!prev.repoName){
        prev.repoName=candidate.repoName;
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

export function extractFolderQueries(text){
  if(typeof text!=='string')return [];
  const normalized=text.normalize('NFKC');
  if(!normalized.trim())return [];
  const out=[];
  const seen=new Set();
  const push=item=>{
    const key=item.kind+':'+item.value.toLowerCase();
    if(seen.has(key))return;
    seen.add(key);
    out.push(item);
  };

  // 1. Explicit inline local paths (~/... or /Users/... or /home/... or C:\... or D:/...).
  // Consume paths as units. Their directory names are not additional
  // repository requests, including when the path uses Windows separators.
  const pathStart=/(?:~[\\/]|\/(?:Users|home|Volumes|opt|srv|workspace|private|tmp)[\\/]|[A-Za-z]:[\\/])/;
  const quoted=/["'“‘](PREFIX[^"'”’\r\n]+)["'”’]/.source;
  const plain=/PREFIX[^\s"'“”‘’<>()（）【】、,;。]+/.source;
  const inlinePath=new RegExp((quoted+'|'+plain).replaceAll('PREFIX',pathStart.source),'gu');
  const withoutUrls=normalized.replace(/https?:\/\/[^\s"'<>()（）【】]+/gi,' ')
    .replace(inlinePath,(path,explicit)=>{
      const raw=explicit||path.replace(/[.,;!?，。；！？]+$/,'');
      if(raw.length>=3)push({kind:'path',raw,value:raw,strict:true});
      return ' ';
    });

  // 2. Wildcard prefix patterns like `craft-*`.
  for(const m of withoutUrls.matchAll(/(?<![a-z0-9_.-])([a-z0-9][a-z0-9_.-]{1,40})\*(?=[\s,，。、；;：:！？?!()（）【】]|$)/gi)){
    const prefix=m[1].toLowerCase();
    if(/[a-z]/.test(prefix))push({kind:'wildcard',raw:m[0],value:prefix,strict:true});
  }

  // 3. Kebab/snake identifiers like `personal-agent-kit`, `my-agents`, `craft-workbench`.
  for(const m of withoutUrls.matchAll(/(?<![a-z0-9_./-])([a-z0-9]+(?:[-_][a-z0-9]+)+)(?![a-z0-9_.-]|\*)/gi)){
    const raw=m[1];
    const lower=raw.toLowerCase();
    if(!/[a-z]/.test(lower)||lower.length<4||COMPOUND_STOPWORDS.has(lower))continue;
    if(/^\d+[-_]\d+/.test(lower))continue;
    push({kind:'repo',raw,value:lower,strict:true});
  }

  // 4. Standalone English words (len >= 4, non-stopword) used for matching aliases/suffixes like `workbench`,
  //    marked strict:false so ordinary English prose is never flagged as an unresolved repo.
  for(const m of withoutUrls.matchAll(/(?<![a-z0-9_./-])([a-z][a-z0-9]{3,32})(?![a-z0-9_.-]|\*)/gi)){
    const raw=m[1];
    const lower=raw.toLowerCase();
    if(SINGLE_STOPWORDS.has(lower))continue;
    push({kind:'word',raw,value:lower,strict:false});
  }

  return out;
}

function candidateKeysFor(entry){
  const keys=new Set();
  const add=v=>{
    if(typeof v!=='string')return;
    const t=v.trim().normalize('NFKC').toLowerCase();
    if(t.length>=2)keys.add(t);
  };
  add(entry.name);
  add(entry.base);
  add(entry.repoName);
  for(const a of entry.aliases||[])add(a);
  return [...keys];
}

function matchesQuery(entry,query){
  const keys=candidateKeysFor(entry);
  if(query.kind==='wildcard'){
    const p=query.value;
    const bare=p.replace(/[-_]+$/,'');
    return keys.some(k=>k.startsWith(p)||(bare.length>=3&&k===bare));
  }
  if(query.kind==='repo'){
    return keys.some(k=>k===query.value);
  }
  if(query.kind==='word'){
    return keys.some(k=>{
      if(k===query.value)return true;
      const segs=k.split(/[-_.]+/).filter(Boolean);
      return segs.length>1&&segs.at(-1)===query.value;
    });
  }
  if(query.kind==='path'){
    return entry.path.toLowerCase()===query.resolvedPath?.toLowerCase();
  }
  return false;
}

function isSafeParentRoot(dirPath,resolvedHome){
  if(!dirPath||dirPath===dirname(dirPath))return false;
  if(resolvedHome){
    const normHome=resolvedHome.toLowerCase().replace(/[\\/]+$/,'');
    const normDir=dirPath.toLowerCase().replace(/[\\/]+$/,'');
    // Never walk upward to $HOME or any ancestor of $HOME (e.g. /Users, /home, /var/folders/.../T).
    if(normDir===normHome||normHome.startsWith(normDir+sep))return false;
  }
  return true;
}

const WINDOWS_DEV_ROOT_NAMES=['work','code','dev','projects','repos','src','workspace','github','gitlab'];

export function windowsDevRoots({platform=process.platform,drives=['C:','D:','E:','F:','G:'],exists=existsSync}={}){
  if(platform!=='win32')return [];
  const roots=[];
  for(const drive of drives){
    const prefix=drive.endsWith('\\')||drive.endsWith('/')?drive:drive+'\\';
    for(const name of WINDOWS_DEV_ROOT_NAMES){
      const candidate=prefix+name;
      try{if(exists(candidate))roots.push(candidate);}catch{ /* ignore unavailable drive */ }
    }
  }
  return roots;
}

function scanSafeLocalRepos({
  notes=[],env=process.env,home,platform=process.platform,drives,
  exists=existsSync,readdir=readdirSync,readFile=readFileSync,realpath=realpathSync,stat=statSync,lstat=lstatSync
}={}){
  const resolvedHome=home??env.HOME??env.USERPROFILE??homedir();
  const seenPaths=new Set();
  const seenRepos=new Set();
  const found=[];
  let visited=0;

  const inspectRepo=dir=>{
    try{
      const real=realpath(dir);
      const key=real.toLowerCase();
      if(seenPaths.has(key))return false;
      if(!stat(real).isDirectory())return false;
      if(isGitWorktree(real,{lstat}))return false;
      const hasGit=exists(join(real,'.git'));
      if(!hasGit)return false;
      const repoId=gitRepoIdentity(real,{exists,readFile});
      if(repoId&&seenRepos.has(repoId))return true;
      seenPaths.add(key);
      if(repoId)seenRepos.add(repoId);
      const base=clean(basename(real));
      const repoName=repoNameFromId(repoId);
      found.push({
        id:'folder:'+key,
        name:base.startsWith('.')&&repoName?repoName:base,
        base,
        path:real,
        repoId,
        repoName,
        description:'',
        aliases:base.startsWith('.')&&repoName?[base,repoName]:[]
      });
      return true;
    }catch{return false;}
  };

  const scanRoot=(rootDir,maxDepth,allowNonGitLeaf=false)=>{
    if(!rootDir||visited>=MAX_SCAN_DIRS)return;
    const walk=(cur,depth)=>{
      if(visited>=MAX_SCAN_DIRS||depth>maxDepth)return;
      visited++;
      let entries=[];
      try{entries=readdir(cur,{withFileTypes:true});}catch{return;}
      for(const entry of entries){
        if(visited>=MAX_SCAN_DIRS)return;
        if(!entry.isDirectory())continue;
        const name=entry.name;
        const lower=name.toLowerCase();
        if(name.startsWith('.')||SKIP_SCAN_DIRS.has(lower)||SKIP_PACKAGE_EXT.test(name))continue;
        const full=join(cur,name);
        if(inspectRepo(full))continue;
        const beforeCount=found.length;
        if(depth<maxDepth){
          walk(full,depth+1);
        }
        if(allowNonGitLeaf&&found.length===beforeCount){
          try{
            const real=realpath(full);
            const key=real.toLowerCase();
            if(!seenPaths.has(key)&&stat(real).isDirectory()){
              seenPaths.add(key);
              const base=clean(basename(real));
              found.push({id:'folder:'+key,name:base,base,path:real,repoId:'',repoName:'',description:'',aliases:[]});
            }
          }catch{ /* ignore */ }
        }
      }
    };
    walk(rootDir,1);
  };

  // Tier 1: Registered search roots & safe neighborhoods of existing folder notes.
  const rootQueue=[];
  const queuedRoots=new Set();
  const enqueue=(dir,depth,allowNonGit=false,explicitRoot=false)=>{
    if(!dir||dir===dirname(dir))return;
    if(!explicitRoot&&!isSafeParentRoot(dir,resolvedHome))return;
    try{
      const real=realpath(dir);
      if(!explicitRoot&&!isSafeParentRoot(real,resolvedHome))return;
      const key=real.toLowerCase();
      if(queuedRoots.has(key))return;
      queuedRoots.add(key);
      rootQueue.push({dir:real,depth,allowNonGit,scanned:false});
    }catch{ /* ignore missing */ }
  };

  for(const n of notes){
    if(n.kind!=='folder'||n.status==='revoked'||!n.target)continue;
    if(n.role==='root'){
      enqueue(n.target,2,true,true);
      continue;
    }
    const parent=dirname(n.target);
    if(isSafeParentRoot(parent,resolvedHome)){
      enqueue(parent,1,false,false);
      const grand=dirname(parent);
      enqueue(grand,2,false,false);
    }
  }
  for(const item of rootQueue){
    item.scanned=true;
    scanRoot(item.dir,item.depth,item.allowNonGit);
  }

  // Tier 2a: Always check level-1 hidden dot-git repos directly under $HOME (e.g. ~/.agents -> my-agents) — instant (~1ms).
  if(resolvedHome&&exists(resolvedHome)){
    let topEntries=[];
    try{topEntries=readdir(resolvedHome,{withFileTypes:true});}catch{topEntries=[];}
    for(const entry of topEntries){
      if(!entry.isDirectory())continue;
      if(entry.name.startsWith('.'))inspectRepo(join(resolvedHome,entry.name));
    }
  }

  return {
    tier1:found,
    scanHomeFull(){
      if(!resolvedHome||!exists(resolvedHome))return found;
      const walkHome=(cur,depth)=>{
        if(visited>=MAX_SCAN_DIRS||depth>4)return;
        visited++;
        let entries=[];
        try{entries=readdir(cur,{withFileTypes:true});}catch{return;}
        for(const entry of entries){
          if(visited>=MAX_SCAN_DIRS)return;
          if(!entry.isDirectory())continue;
          const name=entry.name;
          const lower=name.toLowerCase();
          if(SKIP_SCAN_DIRS.has(lower)||SKIP_PACKAGE_EXT.test(name))continue;
          if(depth===1&&SKIP_HOME_ROOTS.has(lower))continue;
          const full=join(cur,name);
          if(name.startsWith('.')){
            if(depth===1)inspectRepo(full);
            continue;
          }
          if(inspectRepo(full))continue;
          if(depth<4)walkHome(full,depth+1);
        }
      };
      walkHome(resolvedHome,1);
      for(const winRoot of windowsDevRoots({platform,drives,exists})){
        if(visited>=MAX_SCAN_DIRS)break;
        scanRoot(winRoot,2,false);
      }
      return found;
    }
  };
}

export function resolveFoldersForPrompt({
  text,notes=[],projects=[],env=process.env,home,platform=process.platform,drives,
  exists=existsSync,readdir=readdirSync,readFile=readFileSync,realpath=realpathSync,stat=statSync,lstat=lstatSync
}={}){
  const input=String(text||'').trim();
  if(!input)return {matched:[],discovered:[],unresolved:[]};
  const resolvedHome=home??env.HOME??env.USERPROFILE??homedir();
  const queries=extractFolderQueries(input).map(q=>{
    if(q.kind!=='path')return q;
    let p=q.value;
    if(p==='~'||p.startsWith('~/')||p.startsWith('~\\'))p=join(resolvedHome,p.slice(2));
    try{return {...q,resolvedPath:realpath(p)};}catch{return {...q,resolvedPath:p};}
  });

  // Build Tier 0 archive catalog (skip revoked, root containers, and missing folders).
  const archiveCatalog=[];
  const archiveByPath=new Set();
  const archiveByRepo=new Set();
  for(const n of notes){
    if(n.kind!=='folder'||n.status==='revoked'||!n.target||n.role==='root')continue;
    if(!exists(n.target))continue;
    const key=n.target.toLowerCase();
    if(archiveByPath.has(key))continue;
    archiveByPath.add(key);
    const repoId=n.repoId||gitRepoIdentity(n.target,{exists,readFile});
    if(repoId)archiveByRepo.add(repoId);
    const projectIndex=projects.findIndex(p=>!p.inbox&&p.path?.toLowerCase()===key);
    const base=n.target.split(/[\\/]/).filter(Boolean).at(-1)||'';
    const cardAliases=projectIndex>=0?(projects[projectIndex].card?.aliases||''):'';
    archiveCatalog.push({
      id:n.id,
      name:n.name,
      path:n.target,
      description:n.description||'',
      repoId,
      repoName:n.repoName||repoNameFromId(repoId),
      aliases:normalizeAliases([...(n.aliases||[]),...normalizeAliases(cardAliases)]),
      base,
      projectIndex,
      source:'archive',
      matchedBy:[]
    });
  }
  for(const [i,p] of projects.entries()){
    if(p.inbox||!p.path||!exists(p.path))continue;
    const key=p.path.toLowerCase();
    if(archiveByPath.has(key))continue;
    archiveByPath.add(key);
    const repoId=gitRepoIdentity(p.path,{exists,readFile});
    if(repoId)archiveByRepo.add(repoId);
    const base=p.path.split(/[\\/]/).filter(Boolean).at(-1)||'';
    archiveCatalog.push({
      id:'project:'+i,
      name:p.name||base,
      path:p.path,
      description:p.card?.goal||'',
      repoId,
      repoName:repoNameFromId(repoId),
      aliases:normalizeAliases(p.card?.aliases||''),
      base,
      projectIndex:i,
      source:'archive',
      matchedBy:[]
    });
  }

  const matchedMap=new Map();
  const satisfiedQueries=new Set();
  const lowerInput=input.normalize('NFKC').toLowerCase();

  // Direct substring match for CJK/multi-word archive names & aliases.
  for(const entry of archiveCatalog){
    for(const key of candidateKeysFor(entry)){
      const isAscii=/^[a-z0-9_.-]+$/.test(key);
      const hit=isAscii
        ? lowerInput.split(/[^a-z0-9_.-]+/).includes(key)
        : lowerInput.includes(key);
      if(hit){
        if(!matchedMap.has(entry.path.toLowerCase()))matchedMap.set(entry.path.toLowerCase(),{...entry,matchedBy:[]});
      }
    }
  }
  for(const q of queries){
    for(const entry of archiveCatalog){
      if(matchesQuery(entry,q)){
        const k=entry.path.toLowerCase();
        const item=matchedMap.get(k)||{...entry,matchedBy:[]};
        if(!item.matchedBy.includes(q.raw))item.matchedBy.push(q.raw);
        matchedMap.set(k,item);
        // Wildcard queries like `craft-*` should still trigger safe scan to discover sibling craft-* repos!
        if(q.kind!=='wildcard')satisfiedQueries.add(q);
      }
    }
  }

  // Decide whether to run safe bounded discovery: whenever there is any wildcard query,
  // any unsatisfied query (strict or word), or inline path not yet in archive.
  const pendingQueries=queries.filter(q=>q.kind==='wildcard'||!satisfiedQueries.has(q));
  const discoveredMap=new Map();

  if(pendingQueries.length){
    // First check explicit inline paths directly.
    for(const q of pendingQueries){
      if(q.kind!=='path'||!q.resolvedPath)continue;
      try{
        const real=realpath(q.resolvedPath);
        if(!stat(real).isDirectory())continue;
        const key=real.toLowerCase();
        if(archiveByPath.has(key)){satisfiedQueries.add(q);continue;}
        const repoId=gitRepoIdentity(real,{exists,readFile});
        const base=clean(basename(real));
        discoveredMap.set(key,{
          id:'folder:'+key,
          name:base,
          path:real,
          description:summarizeFolderDescription(real,{exists,readFile}),
          repoId,
          repoName:repoNameFromId(repoId),
          aliases:[],
          role:isContainerRootDir(real,{exists,readdir,lstat})?'root':'project',
          source:'discovered',
          matchedBy:[q.raw]
        });
        satisfiedQueries.add(q);
      }catch{ /* path does not exist -> remains unresolved */ }
    }

    const scanner=scanSafeLocalRepos({notes,env,home:resolvedHome,platform,drives,exists,readdir,readFile,realpath,stat,lstat});
    const collectMatches=list=>{
      for(const cand of list){
        const key=cand.path.toLowerCase();
        if(archiveByPath.has(key))continue;
        if(cand.repoId&&archiveByRepo.has(cand.repoId))continue;
        for(const q of pendingQueries){
          if(q.kind==='path')continue;
          if(matchesQuery(cand,q)){
            const item=discoveredMap.get(key)||{
              id:cand.id,
              name:cand.name,
              path:cand.path,
              description:cand.description||summarizeFolderDescription(cand.path,{exists,readFile}),
              repoId:cand.repoId,
              repoName:cand.repoName,
              aliases:cand.aliases,
              role:'project',
              source:'discovered',
              matchedBy:[]
            };
            if(!item.matchedBy.includes(q.raw))item.matchedBy.push(q.raw);
            discoveredMap.set(key,item);
            satisfiedQueries.add(q);
          }
        }
      }
    };
    // Fast Tier 1 first (archive neighborhoods + registered roots + ~/.agents).
    collectMatches(scanner.tier1);
    // Only walk full depth-4 $HOME if any strict/word query is still unsatisfied!
    const stillUnsatisfied=pendingQueries.some(q=>q.kind!=='path'&&q.kind!=='wildcard'&&!satisfiedQueries.has(q))
      ||pendingQueries.some(q=>q.kind==='wildcard'&&![...matchedMap.values(),...discoveredMap.values()].some(e=>e.matchedBy.includes(q.raw)));
    if(stillUnsatisfied){
      collectMatches(scanner.scanHomeFull());
    }
  }

  // Only flag strict repo/wildcard/path queries that matched neither archive nor safe scan.
  const unresolved=[];
  for(const q of queries){
    if(!q.strict)continue;
    if(q.kind==='wildcard'){
      const anyHit=[...matchedMap.values(),...discoveredMap.values()].some(e=>e.matchedBy.includes(q.raw));
      if(!anyHit)unresolved.push(q.raw);
    }else if(!satisfiedQueries.has(q)){
      unresolved.push(q.raw);
    }
  }

  return {
    matched:[...matchedMap.values()],
    discovered:[...discoveredMap.values()],
    unresolved
  };
}
