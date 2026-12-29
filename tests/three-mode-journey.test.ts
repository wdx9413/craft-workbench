import assert from 'node:assert/strict';
import test from 'node:test';
import { createPilotPage } from '../web/pilot-page.js';
import { createMockRuntime, mockContext, assertCalled } from './helpers/mock-runtime.js';
test('V1 e2e: 领航员 view is the shared pilot projection with a flight strip', async () => {
  const runtime = createMockRuntime({
    pilot: {
      thread_id: 'pilot-thread-1',
      outcomes: { total: 2, counts: { accepted: 1, accepted_with_edits: 1, rejected: 0 }, items: [] },
    },
  });
  const ctx = mockContext(runtime);
  const pages = createPilotPage(ctx);
  const pilot = await pages.viewPilot();
  assert.match(pilot.html, /pilot-shell/u);
  assert.match(pilot.html, /flight-strip/u);
  assert.match(pilot.html, /领航员会在内部拆解、排队、分派和复查/u);
  // the same Pilot thread identity is what 控制台 reads for failure/evolution
  assert.equal(runtime.state.pilot.thread_id, 'pilot-thread-1');
});
