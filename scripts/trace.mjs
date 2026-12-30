import {appendFileSync,existsSync,mkdirSync,renameSync,statSync} from 'node:fs';
import {dirname} from 'node:path';

const MAX_TRACE_BYTES=2*1024*1024;
const SECRET=/(?:\b(?:api[_-]?(?:key|secret)|access[_-]?token|secret[_-]?key|authorization|password|passwd|pwd)\b\s*[:=]\s*\S{4,}|\bsk-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._~+/=-]{12,}|https?:\/\/[^\s/:@]+:[^\s/@]+@)/giu;
const CONTROL=/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu;

export function sanitizeTraceValue(value,depth=0){
  if(depth>3)return '[depth]';
  if(value===null||value===undefined)return value;
  if(typeof value==='boolean'||typeof value==='number')return Number.isFinite(value)||typeof value==='boolean'?value:null;
  if(typeof value==='string'){
    return value.replace(CONTROL,'').replace(SECRET,'[REDACTED]').slice(0,400);
  }
  if(Array.isArray(value)){
    return value.slice(0,16).map(v=>sanitizeTraceValue(v,depth+1));
  }
  if(typeof value==='object'){
    const out={};
    for(const [k,v] of Object.entries(value).slice(0,24)){
      if(/(?:api[_-]?key|secret[_-]?key|access[_-]?key|private[_-]?key|token|secret|password|passwd|authorization|cookie)/i.test(k)&&typeof v==='string'){
        out[k]='[REDACTED]';
      }else{
        out[k]=sanitizeTraceValue(v,depth+1);
      }
    }
    return out;
  }
  return String(value).slice(0,120);
}

export function openTraceLog(filePath,{maxBytes=MAX_TRACE_BYTES}={}){
  if(!filePath)return {path:'',record(){}};
  let writes=0;
  function maybeRotate(){
    if(++writes%50!==0)return;
    try{
      if(existsSync(filePath)&&statSync(filePath).size>maxBytes){
        renameSync(filePath,filePath.replace(/\.jsonl$/i,'')+'.prev.jsonl');
      }
    }catch{ /* best-effort rotation */ }
  }
  function record(event,fields={}){
    if(typeof event!=='string'||!event.trim())return;
    try{
      mkdirSync(dirname(filePath),{recursive:true,mode:0o700});
      const entry={
        ts:new Date().toISOString(),
        event:event.trim().slice(0,64),
        ...sanitizeTraceValue(fields&&typeof fields==='object'?fields:{})
      };
      appendFileSync(filePath,JSON.stringify(entry)+'\n',{mode:0o600});
      maybeRotate();
    }catch{ /* telemetry must never break workbench execution */ }
  }
  return {path:filePath,record};
}
