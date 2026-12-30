// The file is untrusted, local input. Never render HTML, persist it or submit it to the runtime.
export function mountTimeline(root) {
  const picker = root.querySelector('[data-trace-file]');
  const select = root.querySelector('[data-trace-run]');
  const status = root.querySelector('[data-trace-status]');
  const list = root.querySelector('[data-trace-list]');
  let runs = [], goals = [], sequence = 0;
  const node = (kind,text) => {
    const element = document.createElement(kind);
    element.textContent = text;
    return element;
  };
  const count = value => Number.isSafeInteger(value) && value>=0 ? value : '缺测';
  const label = value => typeof value==='string' && /^[a-zA-Z0-9_-]{1,40}$/.test(value) ? value : '未知';
  function show() {
    list.replaceChildren();
    const run = runs[Number(select.value)];
    if (!run) return;
    const state = !run.run ? '未区分执行轮次' : run.chainObserved===true ? '已记录验收与后续观察' : '链路缺测';
    const cost = Number.isFinite(run.costUsd) && run.costUsd>=0 ? '$'+run.costUsd : '缺测';
    list.append(node('p',state+' · Token '+count(run.measuredTokens)+' · 费用 '+cost));
    if (run.funnel) {
      const f=run.funnel;
      list.append(node('p','展示 '+count(f.displayed)+' 次 · 关联采用 '+count(f.adopted)+' 条 · 专项验证 '+count(f.verified)+' 条 · 反馈 '+count(f.feedback)+' 条'));
    }
    const goal=run.rows[0]?.goal;
    if(run.run && typeof goal==='string' && /^[a-f0-9]{24}$/.test(goal) && run.rows.every(row=>row.goal===goal)) {
      const work=goals.find(item=>item?.task===run.task && item.goal===goal);
      if(work) list.append(node('p','同一工作 · '+count(work.runs)+' 轮 · 召回 '+count(work.displayed)+' 次 · 采用 '+count(work.adopted)+' 条 · 验证 '+count(work.verified)+' 条 · 反馈 '+count(work.feedback)+' 条'));
    }
    const items=node('ol','');
    for (const row of run.rows.slice(0,500)) {
      const browser=row.browser;
      const detail = browser ? [browser.route,browser.reason,browser.login,browser.action,browser.readback]
        : row.decision ? [row.decision.selected,row.decision.reason] : [row.stage,row.result,row.feedback];
      const time = new Date(row.at).toLocaleTimeString('zh-CN',{hour12:false});
      const line=[time,label(row.host),label(row.plugin),label(row.cmd),...detail.filter(Boolean).map(label),label(row.outcome),row.ms===null?'耗时缺测':count(row.ms)+' ms'];
      items.append(node('li',line.join(' · ')));
    }
    list.append(items);
    if (run.rows.length>500) list.append(node('p','仅展示前 500 个事件，请缩短时间窗口。'));
  }
  select.onchange=show;
  picker.onchange=async () => {
    const ticket=++sequence;
    runs=[];
    select.replaceChildren();
    list.replaceChildren();
    select.disabled=true;
    status.textContent='请选择本机时间线报告。';
    const file=picker.files?.[0];
    if(!file) return;
    try {
      if(file.size>32*1024*1024) throw Error();
      const data=JSON.parse(await file.text());
      if(ticket!==sequence) return;
      if(data.format!=='craft.timeline' || !Array.isArray(data.runs) || data.runs.length>10000 ||
        !data.runs.every(r=>/^[a-f0-9]{24}$/.test(r.task) && Array.isArray(r.rows) && r.rows.every(row=>row && typeof row.at==='string'))) throw Error();
      const q=data.quality;
      status.textContent='事件 '+count(q.total)+' · 绑定任务 '+count(q.bound)+' · 绑定轮次 '+count(q.withRun)+
        ' · 跨插件轮次 '+count(q.multiPlugin)+' · 冲突 '+count(q.conflicts)+' · 损坏 '+count(q.malformed)+
        ' · 不可读 '+count(q.unavailable)+' · 重复 '+count(q.duplicates)+'。仅供诊断，不代表验收通过。';
      goals=Array.isArray(data.goals)?data.goals:[];
      runs=data.runs;
      runs.forEach((run,index)=>{
        const option=node('option',run.task.slice(0,12)+' / '+(run.run?label(run.run).slice(0,10):'未知轮次')+' · '+run.rows.length+' 个事件');
        option.value=String(index);
        select.append(option);
      });
      select.disabled=!runs.length;
      select.value='0';
      show();
    } catch {
      if(ticket===sequence) status.textContent='报告格式无效或超过 32 MiB，请重新导出。';
    }
  };
}
