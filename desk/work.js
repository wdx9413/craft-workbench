// One conversation in the sidebar, one native turn for each submission.
export const active = j => ['queued','running','approval','stopping'].includes(j.state);
export const attention = j => j.state==='approval' || j.state==='unknown';
export const workId = j => j.task || j.id;
export function conversations(jobs) {
  const groups=new Map();
  for(const job of jobs){
    const id=workId(job);
    if(!groups.has(id))groups.set(id,{id,turns:[]});
    const group=groups.get(id);
    group.turns.push(job);
    group.last=job;
  }
  return [...groups.values()].map(group=>{
    const {turns,last}=group;
    const title=turns.find(t=>!t.restored)?.title || turns[0].title;
    const section=attention(last)?'decision':
      ['accepted','cancelled'].includes(last.state)?'history':'current';
    return {...group,title,section};
  }).sort((a,b)=>b.last.created-a.last.created);
}

// Never attach a new goal to a session solely because it ran most recently.
export function destination(current,text,choice){
  if(!current)return 'new';
  if(choice)return choice;
  if(/^(?:另(?:一件事|外)|新任务|换个话题|顺便帮我|对了[，,])/u.test(text.trim()))return 'new';
  return 'continue';
}

export function recallDraft(drafts,key,project){
  const saved=drafts.get(key);
  return saved??{text:'',project,choice:''};
}

export function draftConflict(anchor,last,choice,project) {
  if(!anchor||choice==='new')return false;
  return !last||anchor.id!==last.id||anchor.client!==last.client||
    anchor.project!==last.project||last.project!==Number(project);
}
