import type { WorkEvent } from '@worklog/model';

const TRANSITION = /^(.+?): (.+ → .+)$/;

function isStatusLike(event: WorkEvent): boolean {
  return event.kind === 'status' || event.kind === 'jira-status';
}

/** one line for what changed in one moment: «Статус: В мерж реквесте · APP-1, WEB-2: In Progress → In Review» */
function mergedText(events: readonly WorkEvent[]): string {
  const statuses = events.filter(event => event.kind === 'status').map(event => event.text);
  const transitions = new Map<string, string[]>();
  const other: string[] = [];
  for (const event of events.filter(item => item.kind === 'jira-status')) {
    const match = TRANSITION.exec(event.text);
    if (match === null) other.push(event.text);
    else transitions.set(match[2], [...(transitions.get(match[2]) ?? []), match[1]]);
  }
  return [...statuses, ...[...transitions].map(([change, keys]) => `${keys.join(', ')}: ${change}`), ...other].join(' · ');
}

/** status changes written in the same moment — a Jira poll that moved several tickets and the stage — become one event */
export function mergedStatusEvents(events: readonly WorkEvent[]): WorkEvent[] {
  const moments = new Map<string, WorkEvent[]>();
  for (const event of events.filter(isStatusLike)) moments.set(event.at, [...(moments.get(event.at) ?? []), event]);
  const merged: WorkEvent[] = [];
  for (const event of events) {
    const moment = isStatusLike(event) ? (moments.get(event.at) ?? []) : [event];
    if (moment.length === 1) merged.push(event);
    else if (moment[0] === event) {
      const source = moment.some(item => item.source === 'jira') ? 'jira' : event.source;
      merged.push({ id: event.id, at: event.at, kind: 'status', source, text: mergedText(moment) });
    }
  }
  return merged;
}
