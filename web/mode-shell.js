export const PILOT_SESSION_KEY = 'craft.pilotSessionId';

export function shouldOfferOnboarding(modelCount, completed, initialHash, currentHash, skipped) {
  if (modelCount || completed || skipped || initialHash !== currentHash) return false;
  const params = new URLSearchParams(initialHash.replace(/^#/, ''));
  return !['page', 'task', 'project', 'plugin', 'focus'].some(key => params.has(key));
}

export function readPilotSession(storage) {
  try {
    const value = storage && typeof storage.getItem === 'function' ? storage.getItem(PILOT_SESSION_KEY) : null;
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value) ? value : '';
  } catch (_) { return ''; }
}

export function writePilotSession(storage, sessionId) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return;
    if (typeof sessionId === 'string' && sessionId) storage.setItem(PILOT_SESSION_KEY, sessionId);
    else if (typeof storage.removeItem === 'function') storage.removeItem(PILOT_SESSION_KEY);
  } catch (_) { /* storage off */ }
}
