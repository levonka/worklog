import type { Colleague, Direction, EventKind, EventSource, WorklogState } from '@worklog/model';
import { compareText, localDate, ownDirections, renderMentions, todoLabel } from '@worklog/model';

export interface HistoryEntry {
  kind: 'event' | 'todo';
  at: string;
  text: string;
  direction: Direction | null;
  source: EventSource | null;
  eventKind: EventKind | null;
}

export interface HistoryDay {
  /** local date, YYYY-MM-DD */
  date: string;
  entries: HistoryEntry[];
}

function newestFirst(a: { at: string }, b: { at: string }): number {
  return compareText(b.at, a.at);
}

export function buildHistory(state: WorklogState): HistoryDay[] {
  const days = new Map<string, HistoryDay>();
  const day = (iso: string): HistoryDay => {
    const date = localDate(new Date(iso));
    let found = days.get(date);
    if (found === undefined) {
      found = { date, entries: [] };
      days.set(date, found);
    }
    return found;
  };

  // the onboarding example is no work: neither its events nor its done todo
  for (const direction of ownDirections(state.directions)) {
    for (const event of direction.events) {
      day(event.at).entries.push({ kind: 'event', at: event.at, text: event.text, direction, source: event.source, eventKind: event.kind });
    }
  }
  // a done todo with a direction is already there as its todo-done event
  for (const todo of state.todos) {
    if (!todo.done || todo.doneAt === undefined || todo.directionId !== undefined) continue;
    day(todo.doneAt).entries.push({ kind: 'todo', at: todo.doneAt, text: todoLabel(todo), direction: null, source: null, eventKind: null });
  }

  const result = [...days.values()].sort((a, b) => compareText(b.date, a.date));
  for (const item of result) item.entries.sort(newestFirst);
  return result;
}

function matches(texts: readonly (string | null | undefined)[], needle: string): boolean {
  return texts.some(text => text?.toLowerCase().includes(needle) ?? false);
}

function directionTexts(direction: Direction | null): string[] {
  return direction === null ? [] : [direction.title, ...direction.tickets.map(t => t.key)];
}

/** a mention is found by its raw text and by the name the screen shows */
export function filterHistory(days: HistoryDay[], query: string, colleagues: readonly Colleague[] = []): HistoryDay[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return days;
  const result: HistoryDay[] = [];
  for (const day of days) {
    const entries = day.entries.filter(e => matches([e.text, renderMentions(e.text, colleagues, 'plain'), ...directionTexts(e.direction)], needle));
    if (entries.length > 0) result.push({ date: day.date, entries });
  }
  return result;
}
