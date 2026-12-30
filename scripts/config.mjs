import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync,watch} from 'node:fs';
import {dirname,join} from 'node:path';
import {homedir} from 'node:os';

export function defaultConfigPath(env=process.env){
  const base=env.CRAFT_DATA_DIR||join(homedir(),'.craft_data');
  return join(base,'workbench.json');
}

export function openConfigStore(filePath,{onChange}={}){
  if(!filePath)return null;
  let lastWritten='';
  let watcher=null;
  let debounce=0;

  function read(){
    if(!existsSync(filePath))return null;
    try{
      const raw=readFileSync(filePath,'utf8');
      if(!raw.trim())return null;
      const parsed=JSON.parse(raw);
      return parsed&&typeof parsed==='object'?parsed:null;
    }catch{
      return null;
    }
  }

  function write(doc){
    if(!doc||typeof doc!=='object')return;
    const payload=JSON.stringify({version:1,...doc},null,2)+'\n';
    if(payload===lastWritten)return;
    const dir=dirname(filePath);
    mkdirSync(dir,{recursive:true,mode:0o700});
    const tmp=join(dir,`.workbench.${process.pid}.${Date.now()}.tmp`);
    writeFileSync(tmp,payload,{mode:0o600});
    renameSync(tmp,filePath);
    lastWritten=payload;
  }

  function startWatching(){
    if(watcher||!onChange)return;
    const dir=dirname(filePath);
    try{
      mkdirSync(dir,{recursive:true,mode:0o700});
      const targetName=filePath.split(/[\\/]/).pop();
      watcher=watch(dir,{persistent:false},(_event,filename)=>{
        if(filename&&filename!==targetName)return;
        clearTimeout(debounce);
        debounce=setTimeout(()=>{
          if(!existsSync(filePath))return;
          try{
            const raw=readFileSync(filePath,'utf8');
            if(!raw.trim()||raw===lastWritten)return;
            const parsed=JSON.parse(raw);
            if(parsed&&typeof parsed==='object'){
              lastWritten=raw;
              onChange(parsed);
            }
          }catch{ /* ignore mid-edit partial JSON */ }
        },180);
        debounce.unref?.();
      });
      watcher.on?.('error',()=>{ /* ignore watch platform errors */ });
    }catch{ /* watcher is best-effort */ }
  }

  function close(){
    clearTimeout(debounce);
    try{watcher?.close();}catch{ /* ignore */ }
    watcher=null;
  }

  return {path:filePath,read,write,startWatching,close};
}

export function openHostCache(filePath){
  if(!filePath)return null;
  function read(){
    if(!existsSync(filePath))return null;
    try{
      const raw=readFileSync(filePath,'utf8');
      const parsed=JSON.parse(raw);
      return parsed&&typeof parsed==='object'?parsed:null;
    }catch{return null;}
  }
  function write(doc){
    if(!doc||typeof doc!=='object')return;
    try{
      const dir=dirname(filePath);
      mkdirSync(dir,{recursive:true,mode:0o700});
      const tmp=join(dir,`.host-cache.${process.pid}.${Date.now()}.tmp`);
      writeFileSync(tmp,JSON.stringify({updatedAt:Date.now(),...doc},null,2)+'\n',{mode:0o600});
      renameSync(tmp,filePath);
    }catch{ /* best-effort cache */ }
  }
  return {read,write};
}
