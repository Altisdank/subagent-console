// What every data source shares: the error type, cursors and small helpers.

/** code: 'offline' | 'not-found' | 'unreadable' | 'no-logs' | 'too-big' */
export class SourceError extends Error {
  constructor(code, message, cause) {
    super(message || code);
    this.name = 'SourceError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

/** "3-1200" -> { gen: 3, off: 1200 }; anything else -> null. */
export function parseCursor(s) {
  const m = /^(\d{1,6})-(\d{1,15})$/.exec(String(s ?? ''));
  return m ? { gen: Number(m[1]), off: Number(m[2]) } : null;
}

/** "<sessionId>.<agentId>": neither part can hold a dot. */
export const sessionOf = (agentId) => String(agentId).split('.')[0];

/** One subscriber that throws must not stop the others, or the source. */
export function callHandler(handler, message) {
  try { handler(message); } catch (e) { console.error(e); }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
