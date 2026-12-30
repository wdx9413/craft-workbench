import {randomUUID} from 'node:crypto';
import {existsSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {arch,hostname,platform,release,homedir} from 'node:os';
import {basename,isAbsolute,join} from 'node:path';

export const NOTE_KINDS=['folder','device','app'];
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

export function normalizeNote(input,existing){
  if(!input||typeof input!=='object')throw Error('档案条目无效');
  const kind=input.kind??existing?.kind;
  if(!NOTE_KINDS.includes(kind))throw Error('不支持的档案分类');
  const name=assertCleanText(input.name??existing?.name,'名称',80,true);
  const target=assertCleanText(input.target??existing?.target,'位置或标识',400,kind==='folder');
  const description=assertCleanText(input.description??existing?.description,'描述',800,false);
  const status=input.status??existing?.status??'confirmed';
  if(!NOTE_STATUSES.includes(status))throw Error('档案状态无效');
  if(kind==='folder'&&target&&!isAbsolute(target))throw Error('文件夹需要绝对路径');
  const now=Date.now();
  return {
    id:typeof input.id==='string'&&input.id.trim()?input.id.trim().slice(0,80):(existing?.id||randomUUID()),
    kind,
    name,
    target,
    description,
    status,
    createdAt:existing?.createdAt||now,
    updatedAt:now
  };
}

const MAC_APPS=[
  ['Visual Studio Code','/Applications/Visual Studio Code.app','代码查看与编辑'],
  ['Cursor','/Applications/Cursor.app','AI 辅助代码编辑器'],
  ['Obsidian','/Applications/Obsidian.app','Markdown 知识库与笔记管理'],
  ['Google Chrome','/Applications/Google Chrome.app','网页预览与调试浏览器'],
  ['Safari','/Applications/Safari.app','系统默认网页浏览器'],
  ['iTerm','/Applications/iTerm.app','本地终端与命令行会话'],
  ['Terminal','/System/Applications/Utilities/Terminal.app','系统终端应用'],
  ['Microsoft Excel','/Applications/Microsoft Excel.app','电子表格与数据分析'],
  ['Microsoft Word','/Applications/Microsoft Word.app','文档阅读与排版'],
  ['Numbers','/Applications/Numbers.app','表格查看与编辑'],
  ['Finder','/System/Library/CoreServices/Finder.app','本地文件管理与定位'],
  ['D-Chat','/Applications/D-Chat.app','团队沟通与办公协作']
];

const WIN_APPS=[
  ['VS Code','C:\\Program Files\\Microsoft VS Code\\Code.exe','代码查看与编辑'],
  ['Google Chrome','C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','网页预览与调试浏览器'],
  ['Microsoft Edge','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe','系统默认网页浏览器']
];

export function discoverEnvironment({env=process.env,home,osPlatform=platform(),osArch=arch(),osHost=hostname(),osRelease=release(),exists=existsSync,readFile=readFileSync,realpath=realpathSync,stat=statSync}={}){
  const items=[];
  const resolvedHome=home??env.HOME??env.USERPROFILE??homedir();
  const deviceLabel=osHost||'本机设备';
  const osName=osPlatform==='darwin'?'macOS':osPlatform==='win32'?'Windows':osPlatform;
  items.push({
    id:'device:local',
    kind:'device',
    name:deviceLabel,
    target:'local',
    description:`当前本机设备（${osName} ${osArch} ${osRelease}），用于日常开发与本地文档处理`,
    status:'confirmed'
  });

  // Read-only discovery from ~/.agents/.local/workspaces.md if present.
  const mapPath=env.CRAFT_WORKSPACES_FILE||(resolvedHome?join(resolvedHome,'.agents','.local','workspaces.md'):'');
  try{
    if(exists(mapPath)){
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
          items.push({
            id:'folder:'+real.toLowerCase(),
            kind:'folder',
            name:label,
            target:real,
            description:`工作区目录（${basename(real)}）`,
            status:'observed'
          });
        }catch{ /* Skip missing or non-directory entries. */ }
      }
    }
  }catch{ /* Ignore unreadable workspaces map. */ }

  // Curated local apps only — never scan user home or private folders.
  const catalog=osPlatform==='darwin'?MAC_APPS:osPlatform==='win32'?WIN_APPS:[];
  for(const [name,appPath,description] of catalog){
    try{
      if(exists(appPath)){
        items.push({
          id:'app:'+name.toLowerCase().replace(/[^a-z0-9]+/g,'-'),
          kind:'app',
          name,
          target:appPath,
          description,
          status:'observed'
        });
      }
    }catch{ /* Ignore inaccessible app path. */ }
  }
  return items;
}

export function mergeDiscoveredNotes(existing,discovered){
  const byKey=new Map();
  for(const item of existing){
    const key=item.kind+':'+(item.target||item.name).toLowerCase();
    byKey.set(key,item);
  }
  const merged=[...existing];
  for(const candidate of discovered){
    const key=candidate.kind+':'+(candidate.target||candidate.name).toLowerCase();
    if(byKey.has(key))continue;
    const normalized=normalizeNote(candidate);
    byKey.set(key,normalized);
    merged.push(normalized);
  }
  return merged;
}
