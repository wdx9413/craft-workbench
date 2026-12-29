import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockServer } from '../scripts/mock-runtime-server.mjs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const PAGES = ['pilot','approvals','settings','task','projects','plugins','models','onboard'].map(page=>({page}));
test('every deep link loads the app entry over real HTTP', async () => {
  const server = createMockServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    for (const { page } of PAGES) {
      const response = await fetch(`${base}/index.html#page=${page}`);
      const html = await response.text();
      assert.equal(response.status, 200, `deep link to ${page} must load`);
      assert.ok(html.includes('./app.js'), `${page} must load the app entry`);
      assert.ok(html.includes('<title>'), `${page} must carry a document title`);
    }
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('every navigation control is reachable without a token on an open runtime', async () => {
  const server = createMockServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    for (const path of ['/api/workbench/summary', '/api/home', '/api/settings']) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 200, `${path} must answer on an open runtime`);
    }
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('task and folder deep links keep their identity parameters', async () => {
  const server = createMockServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    // A task deep link must carry both the page and the task id: openTask()
    // writes page=task&task=<id>, and hashchange must restore the selection.
    const task = await fetch(`${base}/index.html#page=task&task=t-1`);
    assert.equal(task.status, 200);
    const app = await readFile(resolve('web/app.js'), 'utf8');
    assert.match(app, /page=task&task=' \+ encodeURIComponent\(taskId\)/u);
    assert.match(app, /state\.page = params\.get\('page'\) \|\| state\.page/u);
    assert.match(app, /state\.selectedTask = params\.get\('task'\) \|\| null/u);
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test('hash navigation handler never sends or restarts a task', async () => {
  const app = await readFile(resolve('web/app.js'), 'utf8');
  const body = app.split("window.addEventListener('hashchange', function () {")[1]!.split('\n  });')[0]!;
  assert.doesNotMatch(body, /api\(|dispatch|resume|retry|permission_mode|grant/u);
});

test('the hatch sheet opens after the page paints and receives its panel', async () => {
  const app = await readFile(resolve('web/app.js'), 'utf8');
  // Writing the sheet before go() lands in the outgoing DOM; the pending sheet
  // must run after paint, and it must receive the panel node.
  assert.match(app, /openSheetAfterPaint\('objects', function \(panel\)/u);
  assert.match(app, /pending\.run\(\$\('aside-panel'\)\)/u);
});
