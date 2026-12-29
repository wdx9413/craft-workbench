import assert from 'node:assert/strict';
import test from 'node:test';
import { createPilotPage } from '../web/pilot-page.js';

function context(overrides = {}) {
  const calls = [];
  const base = {
    state: { page: 'home', settings: null, composer: { folder: '' }, execution: {}, folderGroups: [] },
    api: (path) => { calls.push(path); return Promise.resolve({ order: [], labels: {}, buckets: {}, tasks: [] }); },
    toast: () => {}, fail: () => {}, go: () => {}, openTask: () => {},
    importNativeSession: () => Promise.resolve({}), mountAgentWorkspace: () => {},
    workspacePathOf: () => '/ws', folderNameOf: () => 'ws', renderFolderTree: () => {},
    asideBlock: (title) => '<aside>' + title + '</aside>', openInlineOn: () => {}, dismissInline: () => {},
    settled: (p, fallback) => Promise.resolve(p).catch(() => fallback),
    icon: () => '<i></i>', esc: (v) => String(v ?? ''), label: (_m, v) => String(v ?? ''),
    pill: (v) => v, head: (t) => t, emptyState: (t) => t,
    countChip: (v) => String(v), host: { setTimeout: () => 0, clearTimeout: () => {} }, doc: null,
    writePilotSession: () => {}
  };
  return { ...base, ...overrides, calls };
}

test('viewPilot is a minimal superagent surface with internal roles hidden in details', async () => {
  const pages = createPilotPage(context());
  const view = await pages.viewPilot();
  assert.match(view.html, /pilot-shell/u);
  assert.match(view.html, /自动编排/u);
  assert.match(view.html, /pilot-composer/u);
  assert.doesNotMatch(view.html, /Mainer|Router|Worker|Reviewer/u);
  assert.doesNotMatch(view.html, /领航员模型/u);
  assert.doesNotMatch(view.html, /改派执行模板/u);
  assert.match(view.aside, /领航员边界/u);
  assert.doesNotMatch(view.aside, /Mainer|Router|Worker|Reviewer/u);
});

test('viewPilot samples fill the composer and clarify options stay selectable', async () => {
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '', onclick: null }, '#pilot-form': { onsubmit: null },
    '#pilot-input': { value: '', oninput: null, focus() { nodes['#pilot-input'].focused = true; } },
    '#pilot-send': { disabled: true }, '#pilot-queue-state': { textContent: '' },
    '#pilot-provider': { value: 'auto' }, '#pilot-permission': { value: 'auto' },
    '#pilot-settings': { hidden: true }, '#pilot-plus': { setAttribute() {} },
    '#pilot-clarify': { innerHTML: '', hidden: true,
      querySelectorAll: (selector: string) => selector === '[data-clarify-opt]' ? clarifyOptions : [],
      querySelector: (selector: string) => selector === '#clarify-submit' ? submit : null },
  };
  const clarifyOptions = ['Admin-UI', 'H5-Portal'].map((value, index) => ({
    getAttribute: () => value, classList: { add() {} }, disabled: false, selected: index === 0,
    onclick: null as null | (() => void),
  }));
  const submit = { onclick: null as null | (() => void) };
  const bodies: any[] = [];
  const pages = createPilotPage(context({
    state: { page: 'pilot', settings: null, composer: { folder: '', models: [] }, execution: {}, folderGroups: [], pilotSessionId: '' },
    host: { setTimeout: () => 0, clearTimeout: () => {} },
    api: (path: string, options?: any) => {
      if (path === '/api/pilot/sessions' && options?.method === 'POST') return Promise.resolve({ session: { id: 'session-clarify' } });
      if (path.endsWith('/turns/auto')) { bodies.push(options?.body); return Promise.resolve({ status: 'blocked', questions: [{ title: '选择工程', questions: ['重构哪一端？'], options: ['Admin-UI', 'H5-Portal'] }] }); }
      return Promise.resolve({ turns: [], tasks: [], routes: [], reviews: [], results: [], progress: { counts: {}, result_facts: {} } });
    },
  }));
  const sampleButton = { getAttribute: () => '审查当前仓库', onclick: null as null | (() => void) };
  const view = await pages.viewPilot();
  view.mounts[0]({
    isConnected: true,
    querySelector: (selector: string) => nodes[selector] ?? null,
    querySelectorAll: (selector: string) => selector === '[data-pilot-sample]' ? [sampleButton] : [],
  } as never);
  await flush();
  sampleButton.onclick!();
  assert.equal(nodes['#pilot-input'].value, '审查当前仓库');
  assert.equal(nodes['#pilot-input'].focused, true);
  nodes['#pilot-form'].onsubmit({ preventDefault() {} });
  await flush();
  await flush();
  assert.equal(nodes['#pilot-clarify'].hidden, false);
  clarifyOptions[0].onclick!();
  clarifyOptions[1].onclick!();
  submit.onclick!();
  await flush();
  await flush();
  assert.match(String(bodies[1]?.input || ''), /Admin-UI/u);
});

test('viewPilot destroy stops polling and restores the message dock', async () => {
  let cleared = 0;
  let restored = false;
  const root = pilotNodes();
  const formParent = { insertBefore: () => {} };
  root.querySelector('#pilot-form').parentNode = formParent;
  const dock = { parentNode: formParent, appendChild: () => {} };
  const pages = createPilotPage(context({
    state: { page: 'pilot', settings: null, composer: { folder: '', models: [] }, execution: {}, folderGroups: [], pilotSessionId: 'destroy-session' },
    host: { setTimeout: () => 1, clearTimeout: () => { cleared += 1; } },
    api: () => Promise.resolve({ turns: [], tasks: [], routes: [], reviews: [], results: [], progress: { counts: { running: 1 } } }),
  }));
  const previousDocument = globalThis.document;
  (globalThis as any).document = { getElementById: (id: string) => (id === 'message-dock' ? dock : null) };
  const view = await pages.viewPilot();
  let mountResult: unknown;
  try {
    mountResult = view.mounts[0](root as never);
    await flush();
  } finally {
    (globalThis as any).document = previousDocument;
  }
  const teardown = (mountResult as { destroy?: () => void }).destroy;
  assert.equal(typeof teardown, 'function');
  dock.parentNode.appendChild = () => { restored = true; };
  teardown!();
  assert.ok(cleared >= 1);
  assert.equal(restored, true);
});

test('viewPilot flight strip renders four stages and drills into a stage log', async () => {
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '' }, '#pilot-form': {}, '#pilot-input': { value: '' },
    '#pilot-send': { disabled: true }, '#pilot-queue-state': { textContent: '' },
    '#pilot-provider': { value: 'auto' }, '#pilot-permission': { value: 'auto' },
    '#pilot-settings': { hidden: true }, '#pilot-plus': { setAttribute() {} },
    '#flight-strip': { innerHTML: '', querySelectorAll: (sel: string) => sel === '[data-flight]' ? flightNodes : [] },
    '#flight-drawer': { innerHTML: '', hidden: true, querySelector: () => null },
  };
  const flightNodes = ['coordination', 'assignment', 'worker', 'review'].map((key) => ({
    getAttribute: () => key, onclick: null as null | (() => void),
  }));
  const root = { isConnected: true, querySelector: (s: string) => nodes[s] ?? null };
  const status = {
    turns: [{ id: 't1', task_ids: ['task-1'], input: 'x', workspace_resolution: { source: 'session' } }],
    tasks: [{ id: 'task-1', title: 'x', goal: 'x', workspace_id: 'ws-1' }],
    routes: [{ task_id: 'task-1', queue_state: 'running' }], reviews: [],
    results: [], progress: { counts: { running: 1, queued: 0 }, result_facts: {} },
  };
  const pages = createPilotPage(context({
    state: { page: 'pilot', settings: null, composer: { folder: '', models: [] }, execution: {}, folderGroups: [], pilotSessionId: 's1' },
    host: { setTimeout: () => 0, clearTimeout: () => {} },
    api: (path: string) => Promise.resolve(path.endsWith('/status') ? status : { order: [], labels: {}, buckets: {}, tasks: [] }),
  }));
  const view = await pages.viewPilot();
  assert.match(view.html, /id="flight-strip"/u);
  assert.match(view.html, /id="flight-drawer"/u);
  view.mounts[0](root as never);
  await new Promise<void>((r) => setImmediate(r));
  assert.match(nodes['#flight-strip'].innerHTML, /协调中/u);
  assert.match(nodes['#flight-strip'].innerHTML, /Reviewer 审阅/u);
  flightNodes.find((n) => n.getAttribute() === 'assignment')!.onclick!();
  assert.match(nodes['#flight-drawer'].innerHTML, /目录来源：继承会话/u);
  // Click the worker stage to open the drill-down drawer.
  const worker = flightNodes.find((n) => n.getAttribute() === 'worker')!;
  worker.onclick!();
  assert.equal(nodes['#flight-drawer'].hidden, false);
  assert.match(nodes['#flight-drawer'].innerHTML, /运行 1/u);
  assert.match(nodes['#flight-drawer'].innerHTML, /打开任务详情/u);
  assert.doesNotMatch(nodes['#flight-drawer'].innerHTML, /在工作台打开任务/u);
});

test('flight drawer drills into the task in the workbench', async () => {
  const opened: string[] = [];
  const drawer = { innerHTML: '', hidden: true, querySelector: (selector: string) =>
    selector === '[data-flight-open]' ? openButton : null };
  const openButton = { getAttribute: () => 'task-drill', onclick: null as null | (() => void) };
  const flightNodes = ['coordination', 'assignment', 'worker', 'review'].map((key) => ({
    getAttribute: () => key, onclick: null as null | (() => void),
  }));
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '' }, '#pilot-form': {}, '#pilot-input': { value: '' },
    '#pilot-send': { disabled: true }, '#pilot-queue-state': { textContent: '' },
    '#pilot-provider': { value: 'auto' }, '#pilot-permission': { value: 'auto' },
    '#pilot-settings': { hidden: true }, '#pilot-plus': { setAttribute() {} },
    '#flight-strip': { innerHTML: '', querySelectorAll: () => flightNodes }, '#flight-drawer': drawer,
  };
  const status = {
    turns: [{ id: 't1', task_ids: ['task-drill'], input: 'x' }],
    tasks: [{ id: 'task-drill', title: '修复', goal: '修复', workspace_id: 'ws-1' }],
    routes: [{ task_id: 'task-drill', queue_state: 'running' }], reviews: [], results: [],
    progress: { counts: { running: 1, queued: 0 }, result_facts: {} },
  };
  const pages = createPilotPage(context({
    state: { page: 'pilot', settings: null, composer: { folder: '', models: [] }, execution: {}, folderGroups: [], pilotSessionId: 's1' },
    host: { setTimeout: () => 0, clearTimeout: () => {} }, openTask: (id: string) => opened.push(id),
    api: (path: string) => Promise.resolve(path.endsWith('/status') ? status : { order: [], labels: {}, buckets: {}, tasks: [] }),
  }));
  const view = await pages.viewPilot();
  view.mounts[0]({ isConnected: true, querySelector: (s: string) => nodes[s] ?? null } as never);
  await new Promise<void>((r) => setImmediate(r));
  flightNodes[2].onclick!();
  assert.equal(drawer.hidden, false);
  assert.ok(openButton.onclick, 'the drawer wired a real drill-down action');
  openButton.onclick!();
  assert.deepEqual(opened, ['task-drill']);
});

test('viewPilot shows where the working directory came from and flags duplicate work', async () => {
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '' }, '#pilot-form': {}, '#pilot-input': { value: '' },
    '#pilot-send': { disabled: true }, '#pilot-queue-state': { textContent: '' },
    '#pilot-provider': { value: 'auto' }, '#pilot-permission': { value: 'auto' },
    '#pilot-settings': { hidden: true }, '#pilot-plus': { setAttribute() {} },
    '#flight-strip': { innerHTML: '', querySelectorAll: () => [] },
    '#flight-drawer': { innerHTML: '', hidden: true },
  };
  const root = { isConnected: true, querySelector: (s: string) => nodes[s] ?? null };
  const status = {
    turns: [{ id: 't1', task_ids: ['task-1'], input: '修复登录',
      workspace_resolution: { source: 'intent', reason: '意图里提到了目录名', confidence: 0.77 },
      conflicts: [{ task_id: 'task-old', title: '修复登录', similarity: 0.8 }] }],
    tasks: [{ id: 'task-1', title: '修复登录', goal: '修复登录', workspace_id: 'ws-1' }],
    routes: [{ task_id: 'task-1', queue_state: 'queued' }], reviews: [],
    results: [], progress: { counts: { running: 0, queued: 1 }, result_facts: {} },
  };
  const pages = createPilotPage(context({
    state: { page: 'pilot', settings: null, composer: { folder: '', models: [] }, execution: {}, folderGroups: [], pilotSessionId: 's1' },
    host: { setTimeout: () => 0, clearTimeout: () => {} },
    api: (path: string) => Promise.resolve(path.endsWith('/status') ? status : { order: [], labels: {}, buckets: {}, tasks: [] }),
  }));
  const view = await pages.viewPilot();
  view.mounts[0](root as never);
  await new Promise<void>((r) => setImmediate(r));
  assert.match(nodes['#pilot-thread'].innerHTML, /已有 1 个未完成任务的目标和这次重合/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /最高重合 80%/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /修复登录/u);
});

test('viewPilot renders structured clarification cards when the Coordinator needs a choice', async () => {
  let submitted = 0;
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '' }, '#pilot-form': { onsubmit: null },
    '#pilot-input': { value: '重构前端', disabled: false, oninput: null, onkeydown: null },
    '#pilot-send': { disabled: false }, '#pilot-queue-state': { textContent: '' },
    '#pilot-provider': { value: 'auto' }, '#pilot-permission': { value: 'auto' },
    '#pilot-settings': { hidden: true }, '#pilot-plus': { setAttribute() {} },
    '#flight-strip': { innerHTML: '', querySelectorAll: () => [] },
    '#flight-drawer': { innerHTML: '', hidden: true },
    '#pilot-clarify': { innerHTML: '', hidden: true, querySelectorAll: () => [], querySelector: () => null },
  };
  const root = { isConnected: true, querySelector: (s: string) => nodes[s] ?? null };
  const pages = createPilotPage(context({
    state: { page: 'pilot', settings: null, composer: { folder: '', models: [] }, execution: {}, folderGroups: [], pilotSessionId: 's-clarify' },
    host: { setTimeout: () => 0, clearTimeout: () => {} },
    api: (path: string) => {
      if (path.endsWith('/turns/auto')) { submitted += 1; return Promise.resolve({ status: 'blocked', questions: [
        { title: '选择目标工程', questions: ['要重构哪个前端？'], options: ['Admin-UI', 'H5-Portal'] },
      ] }); }
      return Promise.resolve({ order: [], labels: {}, buckets: {}, tasks: [], turns: [], routes: [], reviews: [], results: [], progress: { counts: {}, result_facts: {} } });
    },
  }));
  const view = await pages.viewPilot();
  assert.match(view.html, /id="pilot-clarify"/u);
  view.mounts[0](root as never);
  await new Promise<void>((r) => setImmediate(r));
  nodes['#pilot-form'].onsubmit({ preventDefault() {} });
  await new Promise<void>((r) => setImmediate(r));
  await new Promise<void>((r) => setImmediate(r));
  assert.equal(submitted, 1);
  assert.equal(nodes['#pilot-clarify'].hidden, false);
  assert.match(nodes['#pilot-clarify'].innerHTML, /Admin-UI/u);
  assert.match(nodes['#pilot-clarify'].innerHTML, /H5-Portal/u);
});

test('directory clarification resubmits original input with the selected workspace identity', async () => {
  const option: any = { getAttribute: () => 'ws-1', onclick: null, classList: { add() {}, remove() {} }, disabled: false };
  const confirm: any = { onclick: null }, skip: any = { onclick: null };
  const clarify: any = { innerHTML: '', hidden: true, querySelectorAll: (s: string) => s === '[data-clarify-workspace]' ? [option] : [], querySelector: (s: string) => s === '#clarify-submit' ? confirm : s === '#clarify-skip' ? skip : null };
  const input = '工作目录：/unknown，修复 /api/foo'; const bodies: any[] = [];
  const nodes: Record<string, any> = { '#pilot-thread': { innerHTML: '' }, '#pilot-form': {}, '#pilot-input': { value: input }, '#pilot-send': { disabled: false }, '#pilot-queue-state': {}, '#pilot-provider': { value: 'auto' }, '#pilot-permission': { value: 'auto' }, '#pilot-settings': {}, '#pilot-plus': { setAttribute() {} }, '#pilot-clarify': clarify };
  const pages = createPilotPage(context({ state: { page: 'pilot', settings: null, composer: { folder: '', models: [] }, execution: {}, folderGroups: [], pilotSessionId: 's' },
    api: (path: string, opts: any) => { if (path.endsWith('/turns/auto')) { bodies.push(opts.body); return Promise.resolve({ status: 'blocked', questions: [{ title: '选择目录', questions: ['请选择'], workspace_options: [{ workspace_id: 'ws-1', root_path: '/known' }] }] }); } return Promise.resolve({ turns: [], tasks: [], routes: [], reviews: [], results: [], progress: { counts: {}, result_facts: {} } }); } }));
  const view = await pages.viewPilot(); view.mounts[0]({ isConnected: true, querySelector: (s: string) => nodes[s] ?? null } as never);
  nodes['#pilot-form'].onsubmit({ preventDefault() {} }); await new Promise<void>(r => setImmediate(r)); await new Promise<void>(r => setImmediate(r));
  assert.match(clarify.innerHTML, /\/known/u); confirm.onclick(); assert.equal(bodies.length, 1);
  nodes['#pilot-input'].value = input + '，补充测试'; option.onclick(); confirm.onclick();
  await new Promise<void>(r => setImmediate(r)); await new Promise<void>(r => setImmediate(r));
  assert.equal(bodies[1].input, input + '，补充测试'); assert.equal(bodies[1].workspace_id, undefined);
  assert.equal(nodes['#pilot-input'].value, input + '，补充测试');
  option.onclick(); confirm.onclick(); await new Promise<void>(r => setImmediate(r)); await new Promise<void>(r => setImmediate(r));
  assert.equal(bodies[2].input, input + '，补充测试'); assert.equal(bodies[2].workspace_id, 'ws-1');
});

test('viewPilot reconciles running Worker state instead of trusting a frozen render', async () => {
  const apiCalls: string[] = [];
  let statusCalls = 0;
  let pending: (() => void) | null = null;
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '', onclick: null },
    '#pilot-form': { onsubmit: null },
    '#pilot-input': { value: '', disabled: false, oninput: null, onkeydown: null },
    '#pilot-send': { disabled: true },
    '#pilot-queue-state': { textContent: '' },
    '#pilot-provider': { value: 'auto' },
    '#pilot-permission': { value: 'auto' },
    '#pilot-settings': { hidden: true },
    '#pilot-plus': { setAttribute() {} },
  };
  const root = { isConnected: true, querySelector: (selector: string) => nodes[selector] ?? null };
  const pages = createPilotPage(context({
    state: {
      page: 'pilot', settings: { workbench: { pilotConcurrency: 2 } }, composer: { folder: '', models: [{ id: 'm', configured: true }] },
      execution: {}, folderGroups: [], pilotSessionId: 'session-1',
    },
    host: { setTimeout: (fn: () => void) => { pending = fn; return 1; }, clearTimeout: () => { pending = null; } },
    api: (path: string) => {
      apiCalls.push(path);
      if (path.endsWith('/providers')) return Promise.resolve({ providers: [{ id: 'codex', status: 'available' }] });
      if (path.endsWith('/status')) {
        statusCalls += 1;
        if (statusCalls > 1) return Promise.resolve({
          turns: [{ id: 'turn-1', task_ids: ['task-1'], input: '做一件事' }],
          tasks: [{ id: 'task-1', title: '做一件事', goal: '做一件事' }],
          routes: [{ task_id: 'task-1', executor_template: 'codex', queue_state: 'finished',
            worker: { state: 'completed' } }],
          reviews: [{ turn_id: 'turn-1', verdict: 'pass', checks: [] }],
          progress: { counts: { running: 0, queued: 0, failed: 0, blocked: 0 } },
        });
        return Promise.resolve({
          turns: [{ id: 'turn-1', task_ids: ['task-1'], input: '做一件事' }],
          tasks: [{ id: 'task-1', title: '做一件事', goal: '做一件事' }],
          routes: [{ task_id: 'task-1', executor_template: 'codex', queue_state: 'running',
            worker: { state: 'started' } }],
          reviews: [],
          progress: { counts: { running: 1, queued: 0, failed: 0, blocked: 0 } },
        });
      }
      if (path.endsWith('/reconcile')) return Promise.resolve({
        turns: [{ id: 'turn-1', task_ids: ['task-1'], input: '做一件事' }],
        tasks: [{ id: 'task-1', title: '做一件事', goal: '做一件事' }],
        routes: [{ task_id: 'task-1', executor_template: 'codex', queue_state: 'finished',
          worker: { state: 'completed' } }],
        reviews: [{ turn_id: 'turn-1', verdict: 'pass', checks: [] }],
        progress: { counts: { running: 0, queued: 0, failed: 0, blocked: 0 } },
      });
      return Promise.resolve({ turns: [], tasks: [], routes: [], reviews: [],
        progress: { counts: { running: 0, queued: 0 } } });
    },
  }));
  const view = await pages.viewPilot();
  view.mounts[0](root);
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pending !== null, true);
  const reconcileNow = pending!;
  pending = null;
  reconcileNow();
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(apiCalls.includes('/api/pilot/sessions/session-1/reconcile'));
  assert.match(nodes['#pilot-thread'].innerHTML, /已完成/u);
  assert.equal(pending, null);
});

test('viewPilot retries after a reconcile failure', async () => {
  let pending: (() => void) | null = null;
  const failures: Error[] = [];
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '', onclick: null },
    '#pilot-form': { onsubmit: null },
    '#pilot-input': { value: '', disabled: false, oninput: null, onkeydown: null },
    '#pilot-send': { disabled: true },
    '#pilot-queue-state': { textContent: '' },
    '#pilot-provider': { value: 'auto' },
    '#pilot-permission': { value: 'auto' },
    '#pilot-settings': { hidden: true },
    '#pilot-plus': { setAttribute() {} },
  };
  const root = { isConnected: true, querySelector: (selector: string) => nodes[selector] ?? null };
  const pages = createPilotPage(context({
    state: { page: 'pilot', settings: { workbench: { pilotConcurrency: 2 } }, composer: { folder: '', models: [] },
      execution: {}, folderGroups: [], pilotSessionId: 'session-1' },
    host: { setTimeout: (fn: () => void) => { pending = fn; return 1; }, clearTimeout: () => { pending = null; } },
    fail: (error: Error) => failures.push(error),
    api: (path: string) => {
      if (path.endsWith('/providers')) return Promise.resolve({ providers: [] });
      if (path.endsWith('/reconcile')) return Promise.reject(new Error('session unavailable'));
      return Promise.resolve({ turns: [], tasks: [], routes: [], reviews: [],
        progress: { counts: { running: 1, queued: 0 } } });
    },
  }));
  const view = await pages.viewPilot();
  view.mounts[0](root);
  await new Promise((resolve) => setImmediate(resolve));
  pending!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(failures[0].message, 'session unavailable');
  assert.equal(pending !== null, true);
});

function pilotNodes() {
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '', onclick: null },
    '#pilot-form': { onsubmit: null },
    '#pilot-input': { value: '', disabled: false, oninput: null, onkeydown: null },
    '#pilot-send': { disabled: true },
    '#pilot-queue-state': { textContent: '' },
    '#pilot-provider': { value: 'auto' },
    '#pilot-permission': { value: 'auto' },
    '#pilot-settings': { hidden: true },
    '#pilot-plus': { setAttribute(name: string, value: string) { nodes['#pilot-plus'][name] = value; } },
  };
  return { isConnected: true, querySelector: (selector: string) => nodes[selector] ?? null };
}

async function flush(count = 8) {
  for (let i = 0; i < count; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

test('viewPilot creates a blocked Pilot session, exposes local controls and opens tasks', async () => {
  const calls: { path: string; body?: any }[] = [];
  const opened: string[] = [];
  const notices: string[] = [];
  const state = { page: 'pilot', settings: null, composer: { folder: 'project', models: [] },
    execution: {}, folderGroups: [], pilotSessionId: '' };
  const pages = createPilotPage(context({
    state, openTask: (id: string) => opened.push(id), toast: (message: string) => notices.push(message),
    api: (path: string, options?: any) => {
      calls.push({ path, body: options?.body });
      if (path.endsWith('/providers')) return Promise.reject(new Error('offline'));
      if (path.endsWith('/api/pilot/sessions')) return Promise.resolve({ session: { id: 'session-new' } });
      if (path.endsWith('/turns/auto')) return Promise.resolve({ status: 'blocked' });
      return Promise.resolve({ turns: [], tasks: [], routes: [], reviews: [], progress: { counts: {} } });
    },
  }));
  const view = await pages.viewPilot();
  const root = pilotNodes();
  view.mounts[0](root);
  root.querySelector('#pilot-form').onsubmit({ preventDefault() {} });
  await flush();
  assert.equal(calls.some((call) => call.path.endsWith('/turns/auto')), false);
  root.querySelector('#pilot-input').value = '  ';
  root.querySelector('#pilot-input').oninput();
  assert.equal(root.querySelector('#pilot-send').disabled, true);
  root.querySelector('#pilot-input').value = '做一件事';
  root.querySelector('#pilot-input').oninput();
  assert.equal(root.querySelector('#pilot-send').disabled, false);
  root.querySelector('#pilot-plus').onclick();
  assert.equal(root.querySelector('#pilot-settings').hidden, false);
  assert.equal(root.querySelector('#pilot-plus')['aria-expanded'], 'true');
  root.querySelector('#pilot-input').onkeydown({ key: 'Enter', shiftKey: true });
  root.querySelector('#pilot-input').onkeydown({ key: 'Enter', isComposing: true });
  let prevented = false;
  root.querySelector('#pilot-input').onkeydown({ key: 'Enter', preventDefault() { prevented = true; } });
  await flush();
  assert.equal(prevented, true);
  assert.ok(notices.some((message) => message.includes('澄清')));
  root.querySelector('#pilot-thread').onclick({ target: { closest: () => ({ getAttribute: () => 'task-1' }) } });
  root.querySelector('#pilot-thread').onclick({ target: { closest: () => null } });
  assert.deepEqual(opened, ['task-1']);
});

test('viewPilot submits the selected Worker and the configured Craft model', async () => {
  const calls: { path: string; body?: any }[] = [];
  const savedSessions: string[] = [];
  const state = { page: 'pilot', settings: { workbench: { pilotConcurrency: 1 } },
    composer: { folder: 'project', models: [{ id: 'model-1', configured: true }] },
    execution: {}, folderGroups: [], pilotSessionId: '' };
  const pages = createPilotPage(context({
    state,
    writePilotSession: (_storage: unknown, sessionId: string) => savedSessions.push(sessionId),
    api: (path: string, options?: any) => {
      calls.push({ path, body: options?.body });
      if (path.endsWith('/providers')) return Promise.resolve({ providers: [
        { id: 'codex', status: 'available' }, { id: 'plugin', status: 'plugin' }, { id: 'missing', status: 'not_found' },
      ] });
      if (path.endsWith('/api/pilot/sessions')) return Promise.resolve({ session: { id: 'session-new' } });
      if (path.endsWith('/turns/auto')) return Promise.resolve({ status: 'created' });
      return Promise.resolve({ turns: [], tasks: [], routes: [], reviews: [], progress: { counts: {} } });
    },
  }));
  const view = await pages.viewPilot();
  const root = pilotNodes();
  root.querySelector('#pilot-provider').value = 'codex';
  root.querySelector('#pilot-permission').value = 'ask';
  root.querySelector('#pilot-input').value = '做一件事';
  view.mounts[0](root);
  await flush();
  root.querySelector('#pilot-form').onsubmit({ preventDefault() {} });
  await flush();
  const auto = calls.find((call) => call.path.endsWith('/turns/auto'));
  const dispatch = calls.find((call) => call.path.endsWith('/dispatch'));
  assert.equal(auto?.body.executor, 'codex');
  assert.equal(auto?.body.permission, 'ask');
  // 领航员不借用工作台选的工作区；目录由 Coordinator 按意图识别。
  const session = calls.find((call) => call.path === '/api/pilot/sessions');
  assert.equal(session?.body.workspace_id, undefined);
  assert.equal(auto?.body.workspace_id, undefined);
  assert.deepEqual(dispatch?.body, { permission: 'ask', craft_model: 'model-1' });
  assert.deepEqual(savedSessions, ['session-new']);
});

test('viewPilot renders result cards with evidence, acceptance and final review', async () => {
  const adoptionCalls: Array<{ path: string; body?: unknown }> = [];
  const pages = createPilotPage(context({
    state: { page: 'pilot', settings: null, composer: { folder: '' }, execution: {}, folderGroups: [], pilotSessionId: 'session-edge' },
    esc: (value: unknown) => String(value ?? '').replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;').replace(/'/gu, '&#39;'),
    api: (path: string, init?: unknown) => {
      if (path === '/api/workbench/pilot/adoption') { adoptionCalls.push({ path, body: init && (init as { body?: unknown }).body }); return Promise.resolve({}); }
      if (path.endsWith('/providers')) return Promise.resolve({});
      return Promise.resolve({
        turns: [{ id: 'turn-edge', task_ids: ['task-empty', 'task-running', 'task-blocked', 'task-failed', 'task-done'],
          input: 'edge' }, { id: 'turn-two' }],
        tasks: [{ id: 'task-empty' }],
        results: [{ task_id: 'task-empty', headline: '待验收', verdict: 'awaiting_verification', summary: '已有回复，等待验收',
          provenance: 'task_message', latest_message: '# 来源\n- https://shop.example/item（访问时间：2026-11-09T09:00:00Z）\n访问失败：public page request timed out\n<script>alert(1)</script>',
          artifacts: [{ name: 'report.md' }], evidence: [{ claim: '测试通过', confidence: 'confirmed' }],
          acceptance: [{ result: 'passed', summary: '报告存在' }], attention: [{ reason: '人工确认' }] },
          { task_id: 'task-done', headline: '已交付', verdict: 'passed', summary: '验收通过',
            provenance: 'task_outcome', latest_message: null, artifacts: [], evidence: [], acceptance: [], attention: [] }],
        routes: [{ task_id: 'task-empty', queue_state: 'queued', worker: { state: 'unknown' } }, { task_id: 'task-running', queue_state: 'running', worker: { state: 'started' } },
          { task_id: 'task-blocked', queue_state: 'blocked', worker: { state: 'awaiting_approval' } }, { task_id: 'task-failed', queue_state: 'finished',
            worker: { state: 'failed', reason: 'missing CLI' } }, { task_id: 'task-done', queue_state: 'finished',
            executor_template: 'plugin-x', worker: { state: 'completed' } }],
        reviews: [{ turn_id: 'turn-edge', phase: 'plan', verdict: 'pass', checks: [] },
          { turn_id: 'turn-edge', phase: 'final', verdict: 'pass', checks: [{ ok: true }] },
          { turn_id: 'turn-two', verdict: 'other', checks: [{ ok: false }] }],
        progress: { counts: { running: 1, queued: 1, failed: 1, blocked: 1 },
          result_facts: { passed: 1, awaiting_verification: 2, needs_attention: 1 } },
      });
    },
  }));
  const view = await pages.viewPilot();
  const queueState = { textContent: '' };
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '', onclick: null },
    '#pilot-form': { onsubmit: null },
    '#pilot-input': { value: '', oninput: null, onkeydown: null },
    '#pilot-send': { disabled: true },
    '#pilot-queue-state': queueState,
  };
  const root = { isConnected: true, querySelector: (selector: string) => nodes[selector] ?? null };
  view.mounts[0](root);
  await flush();
  assert.match(nodes['#pilot-thread'].innerHTML, /排队中/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /执行中/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /待核对/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /执行失败/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /已完成/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /正在执行/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /等待你批准/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /执行结果待确认/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /执行结束，等待验收/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /other/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /plugin-x/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /已交付/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /这次交付你怎么用了/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /直接采纳/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /改过再用/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /驳回重来/u);
  const adopt = { getAttribute: (k: string) => k === 'data-task' ? 'task-done' : k === 'data-adoption' ? 'accepted' : null };
  nodes['#pilot-thread'].onclick({ target: { closest: (s: string) => s === '[data-adoption]' ? adopt : null } });
  await flush();
  assert.equal((adoptionCalls[0]?.body as { verdict: string }).verdict, 'accepted');
  assert.match(nodes['#pilot-thread'].innerHTML, /最终复查/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /查看结果与依据/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /产物：report\.md/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /依据：测试通过/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /class="pilot-result-message"/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /https:\/\/shop\.example\/item/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /2026-11-09T09:00:00Z/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /public page request timed out/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /验收：passed/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /待办：人工确认/u);
  assert.match(queueState.textContent, /已交付 1/u);
  assert.match(queueState.textContent, /待验收 2/u);
});

test('viewPilot submit handles missing controls and stops polling after detach', async () => {
  const calls: string[] = [];
  let pending: (() => void) | null = null;
  const pages = createPilotPage(context({
    state: { page: 'pilot', settings: null, composer: { folder: '' }, execution: {}, folderGroups: [], pilotSessionId: '' },
    api: (path: string) => { calls.push(path); return Promise.resolve({ session: { id: 'no-controls' }, turns: [],
      tasks: [], routes: [], reviews: [], progress: { counts: {} } }); },
  }));
  const view = await pages.viewPilot();
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '', onclick: null }, '#pilot-form': { onsubmit: null },
    '#pilot-input': { value: 'no controls', oninput: null, onkeydown: null }, '#pilot-send': { disabled: false },
  };
  const root = { isConnected: true, querySelector: (selector: string) => nodes[selector] ?? null };
  view.mounts[0](root);
  nodes['#pilot-form'].onsubmit({ preventDefault() {} });
  await flush();
  const auto = calls.find((path) => path.endsWith('/turns/auto'));
  assert.equal(Boolean(auto), true);
  assert.equal(calls.some((path) => path.endsWith('/dispatch')), true);

  const timerPages = createPilotPage(context({
    state: { page: 'pilot', settings: null, composer: { folder: '' }, execution: {}, folderGroups: [],
      pilotSessionId: 'detached-session' },
    host: { setTimeout: (fn: () => void) => { pending = fn; return 1; }, clearTimeout: () => { pending = null; } },
    api: () => Promise.resolve({ turns: [], tasks: [], routes: [], reviews: [],
      progress: { counts: { running: 1 } } }),
  }));
  const timerView = await timerPages.viewPilot();
  const timerRoot = pilotNodes();
  timerView.mounts[0](timerRoot);
  await flush();
  assert.equal(pending !== null, true);
  timerRoot.isConnected = false;
  pending!();
  await flush();
});
test('viewPilot shows the release gate chain when a delivered task has evaluation, signoff and canary records', async () => {
  const pages = createPilotPage(context({
    state: { page: 'pilot', settings: null, composer: { folder: '' }, execution: {}, folderGroups: [], pilotSessionId: 'session-release' },
    api: (path: string) => {
      if (path.endsWith('/providers')) return Promise.resolve({});
      return Promise.resolve({
        turns: [{ id: 'turn-release', task_ids: ['task-release'], input: 'release' }],
        tasks: [{ id: 'task-release' }],
        results: [{ task_id: 'task-release', headline: '已交付', verdict: 'passed', summary: '验收通过',
          provenance: 'task_outcome', latest_message: null, artifacts: [], evidence: [], acceptance: [], attention: [],
          release: { status: 'released', reason: '已发布', evaluation_run_id: 'run-1', signoff_id: 'signoff-1',
            canary_id: 'canary-1', publication_allowed: false } }],
        routes: [{ task_id: 'task-release', queue_state: 'finished', executor_template: 'craft', worker: { state: 'completed' } }],
        reviews: [{ turn_id: 'turn-release', phase: 'final', verdict: 'pass', checks: [] }],
        progress: { counts: { running: 0, queued: 0 }, result_facts: { passed: 1 } },
      });
    },
  }));
  const view = await pages.viewPilot();
  const nodes: Record<string, any> = {
    '#pilot-thread': { innerHTML: '', onclick: null }, '#pilot-form': { onsubmit: null },
    '#pilot-input': { value: '', oninput: null, onkeydown: null }, '#pilot-send': { disabled: true },
    '#pilot-queue-state': { textContent: '' },
  };
  const root = { isConnected: true, querySelector: (selector: string) => nodes[selector] ?? null };
  view.mounts[0](root);
  await flush();
  assert.match(nodes['#pilot-thread'].innerHTML, /发布门禁明细/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /评估：run-1/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /签署：signoff-1/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /灰度：canary-1/u);
  assert.match(nodes['#pilot-thread'].innerHTML, /是否可发布：否/u);
});
test('in-flight Pilot submission preserves next draft, uses original permissions and never double dispatches',async()=>{
  let finish!: (value: unknown)=>void;
  const promise = new Promise(resolve=>{finish=resolve;});
  const calls: any[]=[];
  const pages=createPilotPage(context({
    state:{page:'pilot',settings:null,composer:{folder:'',models:[]},execution:{},folderGroups:[],pilotSessionId:'s'},
    api:(path:string,opts:any)=>{
      calls.push({path,body:opts?.body});
      if(path.endsWith('/turns/auto'))return promise;
      return Promise.resolve({turns:[],tasks:[],routes:[],reviews:[],progress:{counts:{}}});
    }
  }));
  const view=await pages.viewPilot();
  const root=pilotNodes();
  const input=root.querySelector('#pilot-input'),form=root.querySelector('#pilot-form');
  const permission=root.querySelector('#pilot-permission');
  input.value='first';permission.value='ask';
  view.mounts[0](root);
  form.onsubmit({preventDefault(){}});
  permission.value='full';input.value='second';input.oninput();
  form.onsubmit({preventDefault(){}});
  await flush();
  assert.equal(calls.filter(c=>c.path.endsWith('/turns/auto')).length,1);
  finish({status:'created'});await flush();
  assert.equal(input.value,'second');
  assert.deepEqual(calls.filter(c=>c.path.endsWith('/dispatch')).map(c=>c.body.permission),['ask']);
  assert.equal(root.querySelector('#pilot-send').disabled,false);
});

test('remount does not reissue a pending turn or change its accepted dispatch',async()=>{
  let finish!: (value:unknown)=>void;
  const pending=new Promise(resolve=>{finish=resolve;});
  const calls:string[]=[];
  const state={page:'pilot',settings:null,composer:{folder:'',models:[]},execution:{},folderGroups:[],pilotSessionId:'s'};
  const pages=createPilotPage(context({state,api:(path:string)=>{
    calls.push(path);
    if(path.endsWith('/turns/auto'))return pending;
    return Promise.resolve({turns:[],tasks:[],routes:[],reviews:[],progress:{counts:{}}});
  }}));
  const first=pilotNodes();
  first.querySelector('#pilot-input').value='one';
  const mount=(await pages.viewPilot()).mounts[0](first);
  first.querySelector('#pilot-form').onsubmit({preventDefault(){}});
  await flush();mount.destroy();
  const second=pilotNodes();
  second.querySelector('#pilot-input').value='two';
  (await pages.viewPilot()).mounts[0](second);
  second.querySelector('#pilot-form').onsubmit({preventDefault(){}});
  assert.equal(second.querySelector('#pilot-send').disabled,true);
  finish({status:'created'});await flush();await flush();
  assert.equal(calls.filter(p=>p.endsWith('/turns/auto')).length,1);
  assert.equal(calls.filter(p=>p.endsWith('/dispatch')).length,1);
  assert.equal(second.querySelector('#pilot-send').disabled,false);
  assert.equal(second.querySelector('#pilot-input').value,'two');
});
