import assert from 'node:assert/strict';
import test from 'node:test';
import { PILOT_SESSION_KEY, readPilotSession, writePilotSession, shouldOfferOnboarding } from '../web/mode-shell.js';
const memoryStorage = () => {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
};

test('onboarding does not interrupt explicit links or navigation while configuration loads', () => {
  assert.equal(shouldOfferOnboarding(0, null, '#token=x', '#token=x'), true);
  assert.equal(shouldOfferOnboarding(1, null, '#token=x', '#token=x'), false);
  assert.equal(shouldOfferOnboarding(0, 'done', '#token=x', '#token=x'), false);
  assert.equal(shouldOfferOnboarding(0, null, '#token=x', '#token=x&page=tasks'), false);
  for (const key of ['page', 'task', 'project', 'plugin', 'focus']) {
    const hash = `#token=x&${key}=id`;
    assert.equal(shouldOfferOnboarding(0, null, hash, hash), false);
  }
});

test('a skipped onboarding is not shown again after restart', () => {
  assert.equal(shouldOfferOnboarding(0, null, '#token=x', '#token=x', '2026-10-01T00:00:00Z'), false);
});

test('Pilot thread identity survives reload without trusting arbitrary localStorage', () => {
  const s = memoryStorage();
  assert.equal(readPilotSession({}), '');
  assert.doesNotThrow(() => writePilotSession({}, 'session'));
  assert.equal(readPilotSession(s), '');
  writePilotSession(s, 'pilot_session_abc-123');
  assert.equal(readPilotSession(s), 'pilot_session_abc-123');
  s.setItem(PILOT_SESSION_KEY, '../../etc/passwd');
  assert.equal(readPilotSession(s), '');
  assert.equal(readPilotSession({ getItem: () => { throw new Error('quota'); } }), '');
  s.setItem(PILOT_SESSION_KEY, '');
  writePilotSession(s, 'valid-id');
  writePilotSession(s, '');
  assert.equal(s.getItem(PILOT_SESSION_KEY), null);
  const broken = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => { throw new Error('quota'); } };
  assert.doesNotThrow(() => writePilotSession(broken, 'x'));
});
