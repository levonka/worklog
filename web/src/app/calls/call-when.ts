import type { Call } from '@worklog/model';

const WEEKDAY = new Intl.DateTimeFormat('ru', { weekday: 'short' });
const DAY = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long' });

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** «пт 27 ноября, 11:10 · 1 ч 54 мин» */
export function callWhen(call: Pick<Call, 'startedAt' | 'durationMin'>): string {
  const d = new Date(call.startedAt);
  const at = `${WEEKDAY.format(d)} ${DAY.format(d)}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (call.durationMin === undefined) return at;
  const hours = Math.floor(call.durationMin / 60);
  const minutes = call.durationMin % 60;
  const length = hours === 0 ? `${minutes} мин` : minutes === 0 ? `${hours} ч` : `${hours} ч ${minutes} мин`;
  return `${at} · ${length}`;
}
