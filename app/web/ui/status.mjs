// From the data's status to the word, mark and group a person sees. Silence is never "done".
import { t } from './i18n.mjs';
import { dur, durCoarse, hm, firstSentence, when } from './format.mjs';
import { activitySentence } from './steps.mjs';
import { S, now, isLive } from './store.mjs';

const QUIET_AFTER = 60000;
// "stalled" already means that the program is gone or has been silent for too long; after this it is not called active
const STALLED_FOR = 3600000;
const GIVEN_UP = 24 * 3600000;

export function quietMs(a) { return Math.max(0, now() - (a.lastActivityAt || now())); }

/** running | quiet | waiting | idle | completed | failed | killed | noResult | wasRunning | pending */
export function markOf(a) {
  switch (a.status) {
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    case 'stopped': return 'killed';
    case 'pending': return 'pending';
    case 'idle': return 'idle';
    case 'waiting': return 'waiting';
    case 'running':
    case 'stalled':
      if (!isLive()) return a.status === 'running' && S.source && S.source.savedAt ? 'wasRunning' : 'noResult';
      if (quietMs(a) > (a.status === 'stalled' ? STALLED_FOR : GIVEN_UP)) return 'noResult';
      return a.status === 'stalled' || quietMs(a) > QUIET_AFTER ? 'quiet' : 'running';
    default: return 'pending';
  }
}
export function wordOf(a) {
  const m = markOf(a);
  if (m === 'quiet') return t('status.quietFor', { duration: durCoarse(quietMs(a)) });
  if (m === 'wasRunning') return t('status.wasRunningShort');
  return t('status.' + m);
}
export function longWordOf(a) { return markOf(a) === 'wasRunning' ? t('status.wasRunning') : wordOf(a); }

const GROUP = { running: 'active', quiet: 'active', waiting: 'active', idle: 'active', pending: 'active', wasRunning: 'active', completed: 'done', failed: 'ended', killed: 'ended', noResult: 'ended' };
export function groupOf(a) { return GROUP[markOf(a)]; }
export function isActive(a) { return Boolean(a) && isLive() && (a.status === 'running' || a.status === 'stalled') && markOf(a) !== 'noResult'; }

export function elapsedMs(a) {
  if (!a.startedAt) return null;
  const m = markOf(a);
  const end = a.endedAt || (m === 'running' || m === 'quiet' || m === 'waiting' ? now() : a.lastActivityAt) || a.startedAt;
  return Math.max(0, end - a.startedAt);
}
export function endOf(a) { return a.endedAt || (isActive(a) ? now() : a.lastActivityAt) || a.startedAt; }

/** The one sentence under an agent's name. */
export function nowLine(a, cwd) {
  switch (markOf(a)) {
    case 'quiet': if (a.status === 'stalled') return t('roster.nowSilent'); // falls through
    case 'running': case 'wasRunning': return activitySentence(a.activity, cwd).join('');
    case 'waiting': return t('roster.nowWaiting');
    case 'idle': return a.kind === 'main' ? '' : t('roster.nowIdle');
    case 'pending': return t('roster.nowPending');
    case 'failed': return outcome(a) || t('roster.nowFailed');
    case 'killed': return t('roster.nowKilled');
    case 'noResult': return t('roster.nowNoResult');
    default: return outcome(a) || (a.endedAt ? t('roster.nowDone', { time: when(a.endedAt, now()) }) : '');
  }
}
function outcome(a) { return S.outcomes.get(a.id) || (typeof a.outcome === 'string' && a.outcome ? firstSentence(a.outcome) : ''); }

/** The line under the title of the opened agent. */
export function headLine(a) {
  const d = elapsedMs(a);
  const duration = d === null ? '' : dur(d);
  const time = a.startedAt ? when(a.startedAt, now()) : '';
  switch (markOf(a)) {
    case 'running': return t('agent.lineRunning', { time, duration });
    case 'quiet': return t('agent.lineQuiet', { duration: durCoarse(quietMs(a)), time });
    case 'completed': return a.startedAt && a.endedAt ? t(hm(a.startedAt) === hm(a.endedAt) ? 'agent.lineCompletedAt' : 'agent.lineCompleted', { duration, from: time, to: hm(a.endedAt) }) : t('status.completed') + '.';
    case 'failed': return t('agent.lineFailed', { duration });
    case 'killed': return t('agent.lineKilled', { duration });
    case 'waiting': return t('agent.lineWaiting', { time: when(a.lastActivityAt, now()) });
    case 'idle': return t('agent.lineIdle', { time: when(a.lastActivityAt, now()) });
    case 'wasRunning': return t('status.wasRunning') + '.';
    case 'noResult': return t('statusHelp.noResult');
    default: return t('agent.linePending');
  }
}
