import type { Colleague, JiraTone } from '@worklog/model';
import { BIRTHDAY_WHEN, birthdayMark, JIRA_TONES } from '@worklog/model';

/** two letters of the name for the round avatar */
export function initials(name: string): string {
  return name
    .split(' ')
    .filter(part => part !== '')
    .slice(0, 2)
    .map(part => part[0].toUpperCase())
    .join('');
}

/** the same colour for a colleague every time */
export function toneOf(id: string): JiraTone {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 1_000_003;
  return JIRA_TONES[hash % JIRA_TONES.length];
}

/** «сегодня», «в субботу»…; nothing for the archived */
export function birthdayWhen(colleague: Colleague, today: Date): string | null {
  if (colleague.archivedAt !== undefined) return null;
  const mark = birthdayMark(colleague.birthday, today);
  return mark === null ? null : BIRTHDAY_WHEN[mark];
}

/** `MM-DD` / `YYYY-MM-DD` → `ДД.ММ` / `ДД.ММ.ГГГГ` */
export function birthdayShown(birthday: string | undefined): string {
  if (birthday === undefined) return '';
  const [month, day] = birthday.slice(-5).split('-');
  return birthday.length === 10 ? `${day}.${month}.${birthday.slice(0, 4)}` : `${day}.${month}`;
}

const TYPED_BIRTHDAY = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?$/;

/** `ДД.ММ` or `ДД.ММ.ГГГГ` → what the server keeps; null when it is not one */
export function birthdayTyped(raw: string): string | null {
  const match = TYPED_BIRTHDAY.exec(raw.trim());
  if (match === null) return null;
  const monthDay = `${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  return match[3] === undefined ? monthDay : `${match[3]}-${monthDay}`;
}
