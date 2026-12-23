import type { ParsedTodoInput, TodoInputPart } from '@worklog/model';
import type { NewTodo } from '../core/api';
import type { WorklogStore } from '../core/worklog-store';
import { dueOf, hostOf } from './todo-row';

/** what goes to the server from a typed line; null: a name after @ is not clear, the reason is in the store's actionError */
export function newTodoOf(parsed: ParsedTodoInput, store: Pick<WorklogStore, 'withMentions'>): NewTodo | null {
  const { text: typed, fields } = parsed;
  const text = store.withMentions(typed);
  const requestedBy = fields.requestedBy === undefined ? undefined : store.withMentions(fields.requestedBy);
  if (text === null || requestedBy === null) return null;
  return { text, ...fields, ...(requestedBy === undefined ? {} : { requestedBy }) };
}

/** a recognised piece in words */
export function todoPartLabel(part: TodoInputPart, today: Date): string {
  switch (part.kind) {
    case 'due':
      return `срок: ${part.onDay ? '' : 'до '}${dueOf(part.value, today).label}`;
    case 'time':
      return part.value;
    case 'requestedBy':
      return `от ${part.value}`;
    case 'url':
      return `↗ ${hostOf(part.value)}`;
  }
}
