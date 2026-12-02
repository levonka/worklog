import type { HistoryFilter, HistoryKind } from '@worklog/model';

export const HISTORY_ICONS: Record<HistoryKind, string> = {
  call: '📞',
  promise: '🤞',
  agreement: '🤝',
  event: '●',
  todo: '○',
  direction: '⏳',
  note: '📖',
};

export const HISTORY_FILTER_LABELS: Record<HistoryFilter, string> = {
  all: 'все',
  calls: 'созвоны',
  promises: 'обещания',
  agreements: 'договорённости',
  tasks: 'задачи',
  notes: 'знания',
};

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'] as const;

/** «2 дек» for an ISO time or a YYYY-MM-DD date */
export function historyDay(at: string): string {
  const date = at.length === 10 ? new Date(`${at}T12:00:00`) : new Date(at);
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
}
