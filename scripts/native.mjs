import {randomUUID} from 'node:crypto';

export function argumentsFor({client, permission, session}) {
  if (client==='codex') return ['app-server','--listen','stdio://'];
  if (client==='agy') return ['acp','--sandbox'];
  return ['-p','--verbose','--input-format','stream-json','--output-format','stream-json',
    '--include-partial-messages','--permission-prompt-tool','stdio',
    ...(permission==='ask'?['--permission-mode','manual']:
      ['--permission-mode','dontAsk','--tools','Read,Grep,Glob','--disallowedTools','mcp__*']),
    ...(session?['--resume',session]:[])];
}

function check(ok) {
  if (!ok) throw Error('原生会话、权限或执行结果不符，请核对客户端');
}
export const validSession=value=>typeof value==='string' && /^[a-z0-9][\w:.-]{0,159}$/i.test(value);

// A channel lives for one turn. Never forward a permission request from a different turn.
export function conversation(job, io) {
  const {client,permission,cwd}=job;
  const editing=permission==='ask';
  const question=(label,respond)=>{
    if (!editing || !label || label.length>4096) return respond(false);
    io.ask(label,respond);
  };
  let id=job.session;
  function bind(value) {
    check(validSession(value) && (!id || id===value));
    id=value;
    io.session(value);
  }
  let streamed=false;
  const delta=s=>{if(typeof s==='string'&&s){streamed=true;io.text(s);}};
  if (client==='claude') {
    const setup=randomUUID();
    io.write({type:'control_request',request_id:setup,request:{subtype:'initialize'}});
    let started=false,ready=false;
    return m=>{
      if (m.type==='control_response' && m.response?.request_id===setup) {
        check(!started && m.response.subtype==='success');
        const mode=m.response.response?.current_permission_mode;
        check(!mode || mode===(editing?'manual':'dontAsk') || (editing && mode==='default'));
        started=true;
        io.write({type:'user',message:{role:'user',content:job.text}});
      } else if (m.type==='system' && m.subtype==='init') {
        check(started && m.cwd===cwd && (editing?['manual','default'].includes(m.permissionMode):m.permissionMode==='dontAsk'));
        bind(m.session_id);ready=true;
      } else if(m.type==='control_request') {
        const r=m.request;
        check(typeof m.request_id==='string');
        const reply=allow=>io.write({type:'control_response',response:{subtype:'success',request_id:m.request_id,
          response:allow?{behavior:'allow',updatedInput:r.input}:{behavior:'deny',message:'未获本次授权'}}});
        if(!ready||r?.subtype!=='can_use_tool')return reply(false);
        question(r.tool_name+' '+JSON.stringify(r.input),reply);
      } else if (m.type==='stream_event' && m.event?.delta?.type==='text_delta') {
        check(ready && m.session_id===id);delta(m.event.delta.text);
      } else if(m.type==='result') {
        check(ready && m.session_id===id && m.subtype==='success' && !m.is_error);
        if(!streamed)delta(m.result);
        io.done();
      }
    };
  }
  const acp=client==='agy';
  const send=msg=>io.write(acp?{jsonrpc:'2.0',...msg}:msg);
  let waiting,turn;
  const rendered=new Set();
  function request(n,method,params) {
    waiting=n;send({id:n,method,params});
  }
  request(1,'initialize',acp?{protocolVersion:1,clientCapabilities:{}}:
    {clientInfo:{name:'craft-workbench',version:'1'},capabilities:{experimentalApi:true}});
  const policy=editing?{sandbox:'workspace-write',approvalPolicy:'on-request',approvalsReviewer:'user'}:
    {sandbox:'read-only',approvalPolicy:'never'};
  const prompt=()=>request(4,'session/prompt',{sessionId:id,prompt:[{type:'text',text:job.text}]});
  return m=>{
    const p=m.params||{};
    if(m.method && m.id!=null) {
      if(acp && m.method==='session/request_permission') {
        check(waiting===4 && id===p.sessionId);
        const option=p.options.find(o=>o.kind==='allow_once');
        return question(option && JSON.stringify(p.toolCall),allow=>send({id:m.id,result:{outcome:
          allow?{outcome:'selected',optionId:option.optionId}:{outcome:'cancelled'}}}));
      }
      if(!acp && ['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(m.method)) {
        check(turn && p.threadId===id && p.turnId===turn);
        const label=JSON.stringify({command:p.command,cwd:p.cwd,path:p.grantRoot,reason:p.reason,item:p.itemId});
        return question(label,allow=>send({id:m.id,result:{decision:allow?'accept':'decline'}}));
      }
      return send({id:m.id,error:{code:-32601,message:'Unsupported request'}});
    }
    if(m.method) {
      if(acp) {
        if(waiting===4 && m.method==='session/update' && p.sessionId===id &&
          p.update?.sessionUpdate==='agent_message_chunk')delta(p.update.content?.text);
        return;
      }
      if(!turn || p.threadId!==id)return;
      if(m.method==='item/agentMessage/delta' && p.turnId===turn){
        if(streamed&&!rendered.has(p.itemId))delta('\n\n');
        rendered.add(p.itemId);delta(p.delta);
      }
      if(m.method==='item/completed' && p.turnId===turn && p.item?.type==='agentMessage' && !rendered.has(p.item.id)){
        if(streamed)delta('\n\n');
        rendered.add(p.item.id);delta(p.item.text);
      }
      if(m.method==='turn/completed') {
        check(p.turn?.id===turn && p.turn.status==='completed');io.done();
      }
      return;
    }
    if(!acp && m.id===50){
      const hooks=m.result?.data?.[0]?.hooks;
      if(Array.isArray(hooks)){
        const craft=hooks.filter(h=>h.pluginId?.endsWith('@craft-marketplace'));
        io.hooks?.({total:craft.length,trusted:craft.filter(h=>h.enabled&&h.trustStatus==='trusted').length});
      }
      return;
    }
    check(waiting && m.id===waiting && !m.error && m.result!=null);
    const r=m.result;
    waiting=null;
    switch(m.id) {
      case 1:
        if(acp){
          check(!id || r.agentCapabilities?.loadSession);
          request(2,id?'session/load':'session/new',{cwd,mcpServers:[],...(id?{sessionId:id}:{})});
        }else{
          send({method:'initialized'});
          if(io.hooks)send({id:50,method:'hooks/list',params:{cwds:[cwd]}});
          request(2,id?'thread/resume':'thread/start',{cwd,...policy,...(id?{threadId:id}:{ephemeral:false})});
        }
        break;
      case 2:
        if(acp){
          bind(r.sessionId??id);
          const modeId=editing?'default':'plan';
          if(r.modes?.currentModeId===modeId)prompt();
          else request(3,'session/set_mode',{sessionId:id,modeId});
        }else{
          check(r.cwd===cwd && r.thread?.ephemeral===false && r.sandbox?.type===(editing?'workspaceWrite':'readOnly') &&
            !r.sandbox.networkAccess && !r.sandbox.writableRoots?.length && r.approvalPolicy===policy.approvalPolicy &&
            (!editing || r.approvalsReviewer==='user'));
          bind(r.thread.id);
          request(3,'turn/start',{threadId:id,input:[{type:'text',text:job.text}]});
        }
        break;
      case 3:
        if(acp)prompt();
        else {check(validSession(r.turn?.id));turn=r.turn.id;}
        break;
      case 4:
        check(r.stopReason==='end_turn');io.done();
    }
  };
}
