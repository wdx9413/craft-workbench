import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {childEnvironment} from './hosts.mjs';
import {sanitizeTraceValue} from './trace.mjs';
import {craftSession} from '../desk/work.js';

const run=promisify(execFile);
const protocol='craft.exec.v1';
const modelName=value=>typeof value==='string'&&!!value.trim()&&!/[\x00-\x1f\x7f]/u.test(value);
const unavailable=reason=>({ready:false,reason,model:null});

// The API client speaks one packet per process. Do not publish a partial response before close.
async function packet(bin,args,cwd,env,timeout,job,input=''){
  const nodeScript=/\.[cm]?js$/i.test(bin);
  const childEnv={...childEnvironment(env,cwd),CRAFT_CTX_READ_ONLY:'1',CRAFT_TRACE:'off'};
  if(job)childEnv.CRAFT_WORKBENCH_TASK_ID=job.task;
  const pending=run(nodeScript?process.execPath:bin,nodeScript?[bin,...args]:args,{
    env:childEnv,cwd,windowsHide:true,shell:false,timeout,killSignal:'SIGKILL',maxBuffer:1024*1024,encoding:'buffer'
  });
  const child=pending.child;
  if(job)job.child=child;
  let inputFailed=false;
  child.stdin.on('error',()=>{inputFailed=true;});
  child.stdin.end(input);
  const {stdout,code}=await pending.catch(error=>{
    // The CLI reports application failures on stdout with exit 1, never parse stderr.
    if(error.code!==1||error.killed||args[1]!=='--json')throw error;
    return error;
  });
  const line=new TextDecoder('utf-8',{fatal:true}).decode(stdout).replace(/\r?\n$/u,'');
  if(inputFailed||/[\r\n]/u.test(line))throw Error('Invalid Craft stream');
  const data=JSON.parse(line);
  if(data?.protocol!==protocol||code===1&&!['blocked','failed'].includes(data.status)||
     data.dispatched===false&&code!==1)throw Error('Invalid Craft protocol');
  return data;
}

export async function probeCraft(bin,cwd,env,job){
  if(env.CRAFT_WORKBENCH_TASK_ID)return unavailable('nested');
  if(!bin)return unavailable('missing');
  try{
    const row=await packet(bin,['exec','--probe'],cwd,env,8000,job);
    const {model,target}=row;
    if(typeof row.ready!=='boolean'||(row.reason!==null&&typeof row.reason!=='string'))return unavailable('invalid');
    if(!row.ready)return unavailable('unconfigured');
    if(!modelName(model)||typeof target!=='string'||!/^sha256:[a-f0-9]{64}$/.test(target))return unavailable('invalid');
    return {ready:true,reason:null,model,target};
  }catch{return unavailable('invalid');}
}

export async function craftTurn(bin,job,env,timeout,probe){
  const session=job.session||job.importSession;
  if(job.permission!=='read'||(session&&!craftSession(session)))throw Error('Invalid Craft scope');
  const args=['exec','--json','--read-only','--expect-model',probe.model,
    '--expect-target',probe.target,...(session?[`--resume=${session}`]:[]),'-'];
  const row=await packet(bin,args,job.root,env,timeout,job,job.text);
  const {sessionId,status,text,model,usage}=row;
  const blockedBeforeSession=status==='blocked'&&sessionId===null&&model===null;
  if(!blockedBeforeSession&&(!craftSession(sessionId)||(session&&sessionId!==session)||model!==probe.model)||
     !['needs_review','blocked','failed'].includes(status)||typeof text!=='string'||!text.trim())throw Error('Invalid Craft result');
  if(usage!==undefined&&![usage?.input,usage?.output,usage?.input+usage?.output].every(n=>Number.isSafeInteger(n)&&n>=0))
    throw Error('Invalid Craft usage');
  if(row.dispatched===false&&(!blockedBeforeSession||usage!==undefined))throw Error('Conflicting Craft result');
  return {sessionId,status,text:status==='needs_review'?text:sanitizeTraceValue(text),model,dispatched:row.dispatched,
    usage:usage&&{input:usage.input,output:usage.output}};
}
