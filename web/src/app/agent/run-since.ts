import type { AgentRun } from '@worklog/model';

const TIME = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' });

/** «с 14:20», with the date when it started before `today` */
export function runSince(run: AgentRun, today: Date): string {
  return sinceLabel(run.startedAt, today);
}

/** started on an earlier day: the tab was most likely closed without taking the mark off */
export function isStaleRun(run: AgentRun, today: Date): boolean {
  return new Date(run.startedAt).getTime() < today.getTime();
}

export const STALE_RUN_TITLE = 'Запущен не сегодня — скорее всего, агент уже закончил. Снимите отметку';

export function sinceLabel(startedAt: string, today: Date): string {
  const started = new Date(startedAt);
  const time = TIME.format(started);
  return started.getTime() >= today.getTime() ? `с ${time}` : `с ${DAY.format(started).replace(/\.$/, '')} ${time}`;
}
