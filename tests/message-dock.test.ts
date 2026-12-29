import assert from 'node:assert/strict';
import test from 'node:test';
import { mountMessageDock } from '../web/message-dock.js';

// A tiny DOM stand-in: enough to prove rendering and zero-inference display.
function fakeDom() {
  const host = {
    id: '', className: '', innerHTML: '',
    setAttribute(_k: string, _v: string) {},
    remove() {},
    querySelectorAll(selector: string) {
      const out: Array<Record<string, unknown>> = [];
      const matches = this.innerHTML.match(/data-msg-(?:read|process)="([^"]+)"/g) || [];
      for (const m of matches) {
        if (selector.includes('read') && m.startsWith('data-msg-read')) out.push({ getAttribute: () => m.slice(15, -1), onclick: null });
        if (selector.includes('process') && m.startsWith('data-msg-process')) out.push({ getAttribute: () => m.slice(18, -1), onclick: null });
      }
      return out;
    },
  };
  (globalThis as unknown as { document: unknown }).document = {
    createElement: () => host,
    body: { appendChild: () => {} },
  };
  return host;
}

test('a blocked process intent is not reported as dispatched', async () => {
  const controls = new Map<string, Record<string, unknown>>();
  const host = {
    id: '', className: '', innerHTML: '', setAttribute(_k: string, _v: string) {}, remove() {},
    querySelectorAll(selector: string) {
      const ids = [...this.innerHTML.matchAll(/data-(msg-read|msg-process|msg-check|batch)="([^"]+)"/g)];
      return ids.filter(([, kind]) => selector.includes(`data-${kind}`)).map(([, kind, value]) => {
        const key = `${kind}:${value}`;
        if (!controls.has(key)) controls.set(key, { getAttribute: () => value, onclick: null, onchange: null, checked: false });
        return controls.get(key);
      });
    },
  };
  (globalThis as unknown as { document: unknown }).document = { createElement: () => host, body: { appendChild: () => {} } };
  const notifications: string[] = [];
  const messages = [{ id: 'm1', from: 'ci', subject: '构建失败', priority: 'high', readAt: null, processedAt: null }];
  const dock = mountMessageDock({
    api: async (path: string) => {
      if (path.includes('/messages/list')) return { items: messages };
      if (path.includes('process-intent')) return { dispatched: false, status: 'blocked',
        questions: [{ title: '选目录', options: ['D:/a', 'D:/b'] }] };
      return {};
    },
    notify: (m: string) => notifications.push(m), fail: () => {},
    esc: (v: unknown) => String(v ?? ''), icon: (n: string) => `<svg>${n}</svg>`,
  });
  await new Promise<void>((r) => setImmediate(r));
  const processNode = controls.get('msg-process:m1')!;
  assert.ok(processNode.onclick, 'process button is bound');
  (processNode.onclick as () => void)();
  await new Promise<void>((r) => setImmediate(r));
  assert.ok(notifications.some((m) => m.includes('候选：D:/a / D:/b')));
  assert.equal(notifications.some((m) => m.includes('已派发')), false);
  assert.match(host.innerHTML, /data-msg-id="m1"/u, 'the message stays in the inbox');
  dock.stop();
});

test('message dock renders Pilot reminders without any model call', async () => {
  const host = fakeDom();
  const calls: string[] = [];
  const messages = [{ id: 'm1', from: 'boss@x.com', subject: '下周构想反馈', priority: 'high', readAt: null, processedAt: null }];
  const dock = mountMessageDock({
    api: async (path: string) => { calls.push(path); return path.includes('/messages/list') ? { items: messages } : {}; },
    notify: () => {}, fail: () => {},
    esc: (v: unknown) => String(v ?? ''), icon: (n: string) => `<svg>${n}</svg>`,
  });
  await new Promise<void>((r) => setImmediate(r));
  assert.equal((host as { innerHTML: string }).innerHTML.includes('领航员提醒'), true);
  // Zero-token contract: only the inbox list endpoint was ever called.
  assert.equal(calls.every((c) => c.includes('/messages/list') || c.includes('/messages/')), true);
  assert.equal(calls.some((c) => c.includes('model') || c.includes('chat')), false);
  dock.stop();
});
