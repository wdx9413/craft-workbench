import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,delimiter,dirname} from 'node:path';
import {executable} from './pilot.mjs';

const execute=promisify(execFile);
const market='craft-marketplace';
const source='https://github.com/wdx9413/craft-marketplace.git';
export const hosts=['codex','claude','agy'];
export const plugins=['craft-context','craft-super-code','craft-datasec','craft-slim','craft-codebase','craft-usage'];

export function pluginReport(client,data){
  const items=client==='codex'?data.installed:data;
  if(!Array.isArray(items))throw Error('无法解析插件清单');
  const missing=[],disabled=[],enabled=[],versions={};
  for(const key of plugins){
    const entry=items.find(x=>client==='agy'?x.name===key:(x.pluginId||x.id)===key+'@'+market);
    if(!entry)missing.push(key);
    else {
      versions[key]=entry.version;
      if(entry.enabled===true)enabled.push(key);
      else disabled.push(key);
    }
  }
  return {missing,disabled,enabled,versions,mixed:new Set(Object.values(versions)).size>1};
}

export function childEnvironment(env,cwd) {
  const clean={...env};
  for(const key of Object.keys(clean)) {
    if(/^(?:GIT_.*|SC_.*|CODEX_THREAD_ID|CLAUDE_CODE_SESSION_ID|CRAFT_CTX_PROJECT_BINDING|CRAFT_PILOT_BRIEF|NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE)$/i.test(key))delete clean[key];
  }
  clean.PWD=cwd;
  const pathKey=Object.keys(clean).find(k=>k.toLowerCase()==='path');
  if(pathKey)clean[pathKey]=[dirname(process.execPath),clean[pathKey]].join(delimiter);
  return clean;
}

export function hostManager(bins,env,invoke=execute) {
  let checking,installing;
  const cwd=tmpdir();
  const run=async(bin,args,timeout=10000)=>{
    const result=await invoke(bin,args,{cwd,env:childEnvironment(env,cwd),windowsHide:true,timeout,maxBuffer:4*1024*1024});
    return result.stdout;
  };
  async function inspect(client){
    const bin=bins[client];
    if(!bin)return {client,available:false};
    const report={client,available:true,login:'unknown'};
    const cli=(...argv)=>run(bin,argv);
    try{
      const raw=await cli('plugin','list','--json',...(client==='codex'?['--marketplace',market]:[]));
      report.plugins=pluginReport(client,JSON.parse(raw));
    }catch{report.error='无法读取插件清单，请核对客户端和市场';}
    try{
      if(client==='claude')report.login=JSON.parse(await cli('auth','status','--json')).loggedIn?'ready':'missing';
      if(client==='codex'){await cli('login','status');report.login='ready';}
    }catch(error){
      if(/not logged in|not signed in/i.test(String(error.stderr)+String(error.stdout)))report.login='missing';
    }
    return report;
  }
  const status=()=>checking??=Promise.all(hosts.map(inspect)).finally(()=>{checking=null;});
  async function install(client,names) {
    if(installing || !hosts.includes(client) || !Array.isArray(names) || !names.length ||
       names.some(n=>!plugins.includes(n)) || new Set(names).size!==names.length)throw Error('安装请求无效');
    installing=true;
    try{
      const before=await inspect(client);
      if(!names.every(n=>before.plugins?.missing.includes(n)))throw Error('插件状态已变化，请刷新');
      const bin=bins[client];
      if(client==='agy'){
        const git=executable('git',env);
        if(!git)throw Error('需要 Git 读取 Craft 市场');
        const folder=mkdtempSync(join(tmpdir(),'craft-plugins-'));
        try{
          await run(git,['clone','--depth','1','--',source,folder],90000);
          for(const name of names){
            const path=join(folder,'plugins',name);
            await run(bin,['plugin','validate',path]);
            await run(bin,['plugin','install',path],60000);
          }
        }finally{rmSync(folder,{recursive:true,force:true});}
      } else {
        const cli=(...args)=>run(bin,['plugin',...args],60000);
        const list=JSON.parse(await cli('marketplace','list','--json'));
        const current=(list.marketplaces??list).find(row=>row.name===market);
        if(!current)await cli('marketplace','add',source);
        const updated=current??(await (async()=>{
          const next=JSON.parse(await cli('marketplace','list','--json'));
          return (next.marketplaces??next).find(row=>row.name===market);
        })());
        if((updated?.marketplaceSource?.source||updated?.url)!==source)throw Error('市场来源不匹配');
        for(const name of names)await cli(client==='codex'?'add':'install',name+'@'+market);
      }
      const after=await inspect(client);
      if(!names.every(n=>after.plugins?.enabled.includes(n)))throw Error('安装未确认');
      return after;
    } finally{installing=false;}
  }
  return {status,install};
}
