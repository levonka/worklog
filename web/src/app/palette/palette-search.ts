import { compareText, foldText, queryWords, textSnippet } from '@worklog/model';

/** in the order the palette shows them */
export const PALETTE_GROUPS = ['sections', 'directions', 'todos', 'notes', 'colleagues', 'calls', 'links', 'history', 'actions'] as const;
export type PaletteGroup = (typeof PALETTE_GROUPS)[number];

export const GROUP_TITLES: Record<PaletteGroup, string> = {
  sections: 'Разделы',
  directions: 'Направления',
  todos: 'Дела',
  notes: 'Знания',
  colleagues: 'Коллеги',
  calls: 'Созвоны',
  links: 'Ссылки',
  history: 'История',
  actions: 'Действия',
};

export interface PaletteItem {
  key: string;
  group: PaletteGroup;
  title: string;
  /** what else is searched, as the screen shows it */
  texts: string[];
  /** done or archived: paler, at the end of its group */
  finished: boolean;
  /** ISO: the fresher goes first among equals */
  at: string;
  /** the direction's id, for a direction and its events */
  owner?: string;
}

/** 0 — the title starts with the query, 1 — the words start words of the title, 2 — they are in the title, 3 — some are only in the other texts */
export type Rank = 0 | 1 | 2 | 3;

export interface Found<T extends PaletteItem = PaletteItem> {
  item: T;
  rank: Rank;
  /** the place outside the title that matched */
  snippet: string | null;
}

export interface PaletteResult<T extends PaletteItem = PaletteItem> {
  /** the best match by title, out of its group; null when nothing matched by title */
  top: Found<T> | null;
  groups: { group: PaletteGroup; rows: Found<T>[] }[];
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

function startsWord(text: string, word: string): boolean {
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    if (at === 0 || !WORD_CHAR.test(text[at - 1])) return true;
  }
  return false;
}

function match<T extends PaletteItem>(item: T, phrase: string, words: readonly string[]): Found<T> | null {
  const title = foldText(item.title);
  const elsewhere = words.filter(word => !title.includes(word));
  if (elsewhere.length === 0) {
    const rank = title.startsWith(phrase) ? 0 : words.every(word => startsWord(title, word)) ? 1 : 2;
    return { item, rank, snippet: null };
  }
  const texts = item.texts.map(foldText);
  if (elsewhere.some(word => !texts.some(text => text.includes(word)))) return null;
  const index = texts.findIndex(text => text.includes(elsewhere[0]));
  return { item, rank: 3, snippet: textSnippet(item.texts[index], texts[index].indexOf(elsewhere[0]), elsewhere[0].length) };
}

function better(a: Found, b: Found): number {
  return Number(a.item.finished) - Number(b.item.finished) || a.rank - b.rank || compareText(b.item.at, a.item.at);
}

/** one event of a direction, the newest, and none when the direction itself is found */
function withoutRepeats<T extends PaletteItem>(events: readonly Found<T>[], directions: readonly Found<T>[]): Found<T>[] {
  const seen = new Set(directions.map(found => found.item.owner));
  return [...events]
    .sort((a, b) => compareText(b.item.at, a.item.at))
    .filter(({ item }) => {
      if (seen.has(item.owner)) return false;
      seen.add(item.owner);
      return true;
    });
}

/** `callHits`: calls the server found by their transcripts, by item key, with the place */
export function findItems<T extends PaletteItem>(items: readonly T[], query: string, callHits: ReadonlyMap<string, string>): PaletteResult<T> {
  const words = queryWords(query);
  if (words.length === 0) return { top: null, groups: [] };
  const phrase = foldText(query).trim();
  const byGroup = new Map<PaletteGroup, Found<T>[]>(PALETTE_GROUPS.map(group => [group, []]));
  for (const item of items) {
    const snippet = callHits.get(item.key);
    const found = match(item, phrase, words) ?? (snippet === undefined ? null : { item, rank: 3 as const, snippet });
    if (found !== null) byGroup.get(item.group)?.push(found);
  }
  byGroup.set('history', withoutRepeats(byGroup.get('history') ?? [], byGroup.get('directions') ?? []));

  const groups = PALETTE_GROUPS.map(group => ({ group, rows: (byGroup.get(group) ?? []).sort(better) }));
  // the sort is stable: the groups' own order settles what the ranks and dates do not
  const byTitle = groups.flatMap(({ rows }) => rows).filter(found => found.rank < 3);
  const open = byTitle.filter(found => !found.item.finished);
  const top = (open.length > 0 ? open : byTitle).sort((a, b) => a.rank - b.rank).at(0) ?? null;
  return { top, groups: groups.map(({ group, rows }) => ({ group, rows: rows.filter(found => found !== top) })).filter(({ rows }) => rows.length > 0) };
}
