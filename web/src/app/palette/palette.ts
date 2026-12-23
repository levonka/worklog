import { afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal, viewChild } from '@angular/core';
import type { ElementRef } from '@angular/core';
import { foldText, parseTodoInput, queryWords, ticketKeysIn } from '@worklog/model';
import { Clock } from '../core/clock';
import { messageOf } from '../core/error-message';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { newTodoOf, todoPartLabel } from '../todos/new-todo';
import type { PaletteEntry } from './palette-entries';
import { callKey, PaletteEntries } from './palette-entries';
import type { PaletteGroup } from './palette-search';
import { findItems, GROUP_TITLES } from './palette-search';
import { PaletteStore } from './palette-store';

const GROUP_ROWS = 5;
const SEARCH_DELAY_MS = 250;
/** one letter is in every transcript */
const SEARCH_FROM = 2;
const NEW_TODO = 'new-todo';
const NEW_DIRECTION = 'new-direction';

interface Row {
  key: string;
  title: string;
  icon: string;
  dot: string | null;
  meta: string;
  snippet: string | null;
  finished: boolean;
  run: () => void;
}

interface Block {
  /** none over the best match */
  title: string | null;
  rows: Row[];
}

/** ⌘K: finds anything in Worklog and does the frequent things; the field keeps the focus, the list is walked with the arrows */
@Component({
  selector: 'wl-palette',
  templateUrl: './palette.html',
  styleUrl: './palette.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-palette', '(keydown)': 'key($event)' },
})
export class Palette {
  private readonly palette = inject(PaletteStore);
  private readonly entries = inject(PaletteEntries);
  private readonly worklog = inject(WorklogStore);
  private readonly tabs = inject(TabsStore);
  private readonly clock = inject(Clock);

  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly list = viewChild.required<ElementRef<HTMLElement>>('list');

  protected readonly query = signal('');
  private readonly text = computed(() => this.query().trim());
  /** the groups shown whole */
  private readonly unfolded = signal<ReadonlySet<PaletteGroup>>(new Set());
  /** the selected row's key: it stays selected while the list changes around it */
  private readonly held = signal<string | null>(null);
  /** the row was picked with an arrow or the mouse */
  private readonly picked = signal(false);

  private readonly callHits = signal<ReadonlyMap<string, string>>(new Map());
  /** the server has not answered the current words yet */
  private readonly searching = signal(false);
  protected readonly searchFailed = signal(false);
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private searchRound = 0;
  /** Enter was pressed on «Новое дело» before the answer */
  protected readonly waiting = signal(false);

  protected readonly error = signal('');
  private readonly saving = signal(false);
  private closed = false;
  private pointer: { clientX: number; clientY: number } | null = null;

  protected readonly blocks = computed<Block[]>(() => {
    if (this.text() === '') {
      return [
        { title: 'Недавние', rows: this.palette.recent().map(direction => this.row(this.entries.direction(direction))) },
        { title: GROUP_TITLES.actions, rows: this.entries.actions().map(entry => this.row(entry)) },
      ].filter(block => block.rows.length > 0);
    }
    const { top, groups } = findItems(this.entries.all(), this.text(), this.callHits());
    const blocks: Block[] = top === null ? [] : [{ title: null, rows: [this.row(top.item)] }];
    for (const { group, rows } of groups) {
      if (group === 'actions') continue;
      const shown = this.unfolded().has(group) ? rows : rows.slice(0, GROUP_ROWS);
      const block = { title: GROUP_TITLES[group], rows: shown.map(found => this.row(found.item, found.snippet)) };
      if (shown.length < rows.length) block.rows.push(this.more(group, rows.length - shown.length, rows[shown.length].item.key));
      blocks.push(block);
    }
    const actions = groups.find(({ group }) => group === 'actions')?.rows ?? [];
    blocks.push({ title: GROUP_TITLES.actions, rows: [...actions.map(found => this.row(found.item)), this.newTodo(), this.newDirection()] });
    return blocks;
  });
  private readonly rows = computed(() => this.blocks().flatMap(block => block.rows));

  protected readonly selected = computed<Row | null>(() => {
    const rows = this.rows();
    const first = rows.at(0) ?? null;
    const held = this.held();
    // nothing was found and then something was: Enter must not create by itself
    if (!this.picked() && held === NEW_TODO) return first;
    return rows.find(row => row.key === held) ?? first;
  });
  protected readonly selectedId = computed(() => {
    const row = this.selected();
    return row === null ? null : this.idOf(row);
  });

  constructor() {
    afterNextRender(() => this.field().nativeElement.focus());
    afterRenderEffect(() => {
      const id = this.selectedId();
      const row = Array.from(this.list().nativeElement.querySelectorAll('.pl__row')).find(element => element.id === id);
      row?.scrollIntoView?.({ block: 'nearest' });
    });
    inject(DestroyRef).onDestroy(() => {
      this.closed = true;
      clearTimeout(this.searchTimer);
    });
  }

  protected idOf(row: Row): string {
    return `pl-${row.key}`;
  }

  protected typed(value: string): void {
    this.query.set(value);
    this.unfolded.set(new Set());
    this.error.set('');
    this.waiting.set(false);
    this.picked.set(false);
    this.searchCalls();
    this.held.set(this.rows().at(0)?.key ?? null);
    this.list().nativeElement.scrollTop = 0;
  }

  protected key(event: KeyboardEvent): void {
    if (event.isComposing) return;
    switch (event.key) {
      case 'ArrowDown':
        this.step(1);
        break;
      case 'ArrowUp':
        this.step(-1);
        break;
      case 'Enter':
        if (!event.repeat) this.enter();
        break;
      case 'Escape':
        this.close();
        break;
      case 'Tab':
        // the field is the only stop
        if (event.ctrlKey) return;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  // by movement: a row that came under a still mouse is not a choice, and WebKit sends a pointermove for it after every scroll
  protected point(row: Row, { clientX, clientY }: MouseEvent): void {
    const last = this.pointer;
    this.pointer = { clientX, clientY };
    if (last === null || (last.clientX === clientX && last.clientY === clientY)) return;
    if (this.selected()?.key !== row.key) this.pick(row);
  }

  protected press(event: Event): void {
    // the focus stays in the field
    if (event.target !== this.field().nativeElement) event.preventDefault();
  }

  protected click(row: Row): void {
    this.pick(row);
    this.start(row);
  }

  protected close(): void {
    this.palette.close();
  }

  private step(delta: 1 | -1): void {
    const rows = this.rows();
    if (rows.length === 0) return;
    const from = rows.findIndex(row => row.key === this.selected()?.key);
    this.pick(rows[(from + delta + rows.length) % rows.length]);
  }

  private pick(row: Row): void {
    this.held.set(row.key);
    this.picked.set(true);
    this.waiting.set(false);
  }

  private enter(): void {
    const row = this.selected();
    if (row === null) return;
    if (row.key === NEW_TODO && !this.picked() && this.searching()) this.waiting.set(true);
    else this.start(row);
  }

  // a second Enter while something is being saved would create it twice
  private start(row: Row): void {
    if (!this.saving()) row.run();
  }

  private searchCalls(): void {
    clearTimeout(this.searchTimer);
    const round = ++this.searchRound;
    const query = this.text();
    this.callHits.set(new Map());
    this.searchFailed.set(false);
    const worthIt = foldText(query).length >= SEARCH_FROM && queryWords(query).length > 0 && this.worklog.state().calls.some(call => (call.transcriptChars ?? 0) > 0);
    this.searching.set(worthIt);
    if (!worthIt) return;
    const answered = (): boolean => round === this.searchRound && !this.closed;
    this.searchTimer = setTimeout(() => {
      this.worklog.searchCallWords(query).then(
        hits => {
          if (!answered()) return;
          this.callHits.set(new Map(hits.map(hit => [callKey(hit.id), hit.snippet])));
          this.searched();
        },
        () => {
          if (!answered()) return;
          this.searchFailed.set(true);
          this.searched();
        },
      );
    }, SEARCH_DELAY_MS);
  }

  private searched(): void {
    this.searching.set(false);
    if (!this.waiting()) return;
    this.waiting.set(false);
    const row = this.selected();
    if (row?.key === NEW_TODO) this.start(row);
  }

  private row(entry: PaletteEntry, snippet: string | null = null): Row {
    const { key, title, icon, dot, meta, finished } = entry;
    const run = (): void => {
      this.palette.close(entry.stays === true);
      entry.run();
    };
    return { key, title, icon, dot, meta, finished, snippet, run };
  }

  private more(group: PaletteGroup, count: number, next: string): Row {
    const run = (): void => {
      this.unfolded.update(groups => new Set([...groups, group]));
      this.held.set(next);
    };
    return { key: `more:${group}`, title: `ещё ${count}`, icon: '', dot: null, meta: '', snippet: null, finished: true, run };
  }

  private newTodo(): Row {
    const today = this.clock.today();
    const parsed = parseTodoInput(this.text(), today);
    const run = (): void => {
      const body = newTodoOf(parsed, this.worklog);
      if (body === null) this.fail(this.worklog.actionError() ?? '');
      else this.save(this.worklog.addTodo(body), 'Не удалось добавить дело', () => {
        if (!this.closed) this.palette.close();
        this.palette.say('Дело добавлено');
      });
    };
    return { key: NEW_TODO, title: `Новое дело «${parsed.text}»`, icon: '＋', dot: null, meta: parsed.parts.map(part => todoPartLabel(part, today)).join(' · '), snippet: null, finished: false, run };
  }

  private newDirection(): Row {
    const title = this.text();
    const tickets = ticketKeysIn(title);
    const run = (): void =>
      this.save(this.worklog.createDirection(tickets.length === 0 ? { title } : { title, tickets }), 'Не удалось создать направление', id => {
        // closed meanwhile: the user has moved on
        if (this.closed) return;
        this.palette.close(false);
        this.tabs.openTab(`direction:${id}`);
      });
    return { key: NEW_DIRECTION, title: `Новое направление «${title}»`, icon: '＋', dot: null, meta: tickets.join(', '), snippet: null, finished: false, run };
  }

  private save<T>(request: Promise<T>, failure: string, done: (value: T) => void): void {
    this.saving.set(true);
    this.error.set('');
    request.then(done, (error: unknown) => {
      // closed meanwhile: the error strip says it
      if (!this.closed) this.fail(messageOf(error, failure));
    }).finally(() => this.saving.set(false));
  }

  // shown under the field: the error strip would say it a second time
  private fail(message: string): void {
    this.error.set(message);
    this.worklog.dismissProblem();
  }
}
