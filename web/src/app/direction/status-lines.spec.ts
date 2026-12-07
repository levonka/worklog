import type { WorkEvent } from '@worklog/model';
import { mergedStatusEvents } from './status-lines';

const AT = '2026-12-07T07:21:00.000Z';

function event(id: string, text: string, kind: WorkEvent['kind'], at = AT, source: WorkEvent['source'] = 'jira'): WorkEvent {
  return { id, at, text, kind, source };
}

describe('mergedStatusEvents', () => {
  it('склеивает смену этапа и переходы тикетов одного момента в одну строку', () => {
    const events = [
      event('1', 'APP-1: In Progress → In Review', 'jira-status'),
      event('2', 'WEB-2: In Progress → In Review', 'jira-status'),
      event('3', 'Статус: В мерж реквесте', 'status'),
      event('4', 'написал аналитику', 'note', AT, 'manual'),
    ];

    expect(mergedStatusEvents(events)).toEqual([
      { id: '1', at: AT, kind: 'status', source: 'jira', text: 'Статус: В мерж реквесте · APP-1, WEB-2: In Progress → In Review' },
      events[3],
    ]);
  });

  it('разные переходы одного момента идут через точку, одиночные и разновременные не трогаются', () => {
    const later = '2026-12-07T09:00:00.000Z';
    const events = [
      event('1', 'APP-1: In Progress → In Review', 'jira-status'),
      event('2', 'WEB-2: Open → In Progress', 'jira-status'),
      event('3', 'APP-1: In Review → Testing', 'jira-status', later),
    ];

    expect(mergedStatusEvents(events).map(item => item.text)).toEqual(['APP-1: In Progress → In Review · WEB-2: Open → In Progress', 'APP-1: In Review → Testing']);
  });
});
