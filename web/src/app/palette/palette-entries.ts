import { DOCUMENT } from '@angular/common';
import { computed, inject, Injectable } from '@angular/core';
import type { Direction, Todo } from '@worklog/model';
import { callSearchTexts, callTitle, isExample, ownDirections, STATUS_LABELS } from '@worklog/model';
import { callWhen } from '../calls/call-when';
import { inBackground } from '../core/background';
import { CallNav } from '../core/call-nav';
import { ColleagueNav } from '../core/colleague-nav';
import { Reveal } from '../core/reveal';
import { statusDot } from '../core/status-dot';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { FocusStore } from '../focus/focus-store';
import { Tour } from '../onboarding/tour';
import { NAV_TABS } from '../sidebar/nav-tabs';
import { UpdateCheck } from '../update/update-check';
import { UpdateStore } from '../update/update-store';
import { WhatsNewStore } from '../whats-new/whats-new-store';
import type { PaletteItem } from './palette-search';

export interface PaletteEntry extends PaletteItem {
  icon: string;
  /** the status colour of a direction, in place of the icon */
  dot: string | null;
  /** on the right: what tells it from the ones named alike */
  meta: string;
  run: () => void;
  /** nothing else opens: the focus goes back to where it was */
  stays?: true;
}

interface FocusAct {
  title: string;
  act: 'pause' | 'resume' | 'skip-break';
}

const DONE = 'Готово';

/** a call's key: the server's hits are matched by it */
export function callKey(id: string): string {
  return `call:${id}`;
}

/** Everything the palette can open or do now */
@Injectable({ providedIn: 'root' })
export class PaletteEntries {
  private readonly worklog = inject(WorklogStore);
  private readonly tabs = inject(TabsStore);
  private readonly reveal = inject(Reveal);
  private readonly calls = inject(CallNav);
  private readonly colleagues = inject(ColleagueNav);
  private readonly focus = inject(FocusStore);
  private readonly tour = inject(Tour);
  private readonly whatsNew = inject(WhatsNewStore);
  private readonly updates = inject(UpdateStore);
  private readonly updateCheck = inject(UpdateCheck);
  private readonly document = inject(DOCUMENT);

  /** the countdown ticks every second, what can be done with it does not */
  private readonly focusAction = computed<FocusAct | null>(
    () => {
      const view = this.focus.view();
      if (view === null || view.phase === 'idle') return null;
      if (view.phase === 'break') return { title: 'Помидор: пропустить перерыв', act: 'skip-break' };
      return view.paused ? { title: 'Помидор: продолжить', act: 'resume' } : { title: 'Помидор: пауза', act: 'pause' };
    },
    { equal: (a, b) => a?.act === b?.act },
  );

  readonly actions = computed<PaletteEntry[]>(() => {
    const action = (key: string, icon: string, title: string, run: () => void, stays = false): PaletteEntry => ({
      key: `action:${key}`, group: 'actions', title, texts: [], finished: false, at: '', icon, dot: null, meta: '', run, ...(stays ? { stays: true } : {}),
    });
    const list: PaletteEntry[] = [];
    const focus = this.focusAction();
    if (focus !== null) list.push(action('focus', '🍅', focus.title, () => inBackground(this.focus.act(focus.act)), true));
    list.push(
      action('settings', '⚙︎', 'Настройки', () => this.tabs.openTab('settings')),
      action('integrations', '🧩︎', 'Интеграции', () => this.tabs.openTab('integrations')),
      action('whats-new', '✦', 'Что нового', () => this.whatsNew.open()),
      action('tour', '?', 'Как пользоваться', () => this.tour.start()),
    );
    if (this.updates.enabled()) list.push(action('update', '↻', 'Проверить обновления', () => this.updateCheck.run(), true));
    list.push(action('sidebar', '◧', this.tabs.sidebarHidden() ? 'Показать боковую панель' : 'Скрыть боковую панель', () => this.tabs.toggleSidebar(), true));
    return list;
  });

  private readonly data = computed<PaletteEntry[]>(() => {
    const state = this.worklog.state();
    const plain = (text: string | undefined): string => this.worklog.plain(text ?? '');
    const entry = (fields: Omit<PaletteEntry, 'dot' | 'finished' | 'at' | 'meta'> & Partial<PaletteEntry>): PaletteEntry => ({ dot: null, finished: false, at: '', meta: '', ...fields });
    const titleOf = new Map(state.directions.map(direction => [direction.id, direction.title]));
    const todoIds = new Set(state.todos.map(todo => todo.id));

    return [
      ...NAV_TABS.map(id => {
        const { title, icon } = this.tabs.view(id);
        return entry({ key: `tab:${id}`, group: 'sections', title, texts: [], icon: icon ?? '', run: () => this.tabs.openTab(id) });
      }),
      ...state.directions.map(direction => this.direction(direction)),
      ...state.todos.map(todo =>
        entry({
          key: `todo:${todo.id}`, group: 'todos', title: plain(todo.text), texts: [plain(todo.note), plain(todo.requestedBy)],
          finished: todo.done, at: todo.doneAt ?? todo.createdAt, icon: todo.done ? '✓' : '○',
          meta: todo.done ? DONE : (titleOf.get(todo.directionId ?? '') ?? ''),
          run: () => this.openTodo(todo),
        }),
      ),
      ...state.notes.map(note =>
        entry({
          key: `note:${note.id}`, group: 'notes', title: note.title, at: note.updatedAt, icon: '📖︎',
          texts: [plain(note.body), ...note.files.map(file => file.path), ...note.urls.flatMap(url => [url.title ?? '', url.url])],
          run: () => {
            this.reveal.show('note', note.id);
            this.tabs.openTab('knowledge');
          },
        }),
      ),
      ...state.colleagues.map(colleague =>
        entry({
          key: `colleague:${colleague.id}`, group: 'colleagues', title: colleague.name, icon: '👤︎', finished: colleague.archivedAt !== undefined,
          texts: [colleague.position ?? '', colleague.team ?? '', colleague.contact ?? '', plain(colleague.note), ...colleague.areas],
          meta: colleague.archivedAt === undefined ? (colleague.position ?? '') : 'В архиве',
          run: () => this.colleagues.open(colleague.id),
        }),
      ),
      ...state.calls.map(call =>
        entry({
          key: callKey(call.id), group: 'calls', title: callTitle(call, state.colleagues), texts: callSearchTexts(call, state.colleagues),
          at: call.startedAt, icon: '📞︎', meta: callWhen(call), run: () => this.calls.open(call.id),
        }),
      ),
      ...state.linkGroups.flatMap(group =>
        group.links.map(link =>
          entry({
            key: `link:${group.id} ${link.url}`, group: 'links', title: link.title, texts: [link.url, link.description ?? '', group.title], icon: '↗', meta: group.title,
            run: () => this.openLink(link.url), stays: true,
          }),
        ),
      ),
      ...ownDirections(state.directions).flatMap(direction =>
        direction.events
          // a done todo is among the todos already
          .filter(event => event.todoId === undefined || !todoIds.has(event.todoId))
          .map(event =>
            entry({
              key: `event:${event.id}`, group: 'history', title: direction.title, texts: [plain(event.text)], at: event.at, owner: direction.id, icon: '', dot: statusDot(direction.status),
              run: () => this.tabs.openTab(`direction:${direction.id}`),
            }),
          ),
      ),
    ];
  });

  readonly all = computed(() => [...this.data(), ...this.actions()]);

  direction(direction: Direction): PaletteEntry {
    const keys = direction.tickets.map(ticket => ticket.key);
    return {
      key: `direction:${direction.id}`,
      group: 'directions',
      title: direction.title,
      texts: [...keys, ...direction.links.flatMap(link => [link.title, link.url, link.description ?? ''])],
      finished: direction.status === 'done',
      at: direction.updatedAt,
      owner: direction.id,
      icon: '',
      dot: statusDot(direction.status),
      meta: [...keys.slice(0, 1), STATUS_LABELS[direction.status]].join(' · '),
      run: () => this.tabs.openTab(`direction:${direction.id}`),
    };
  }

  // «Дела» keep what was done today; the older is only in the history
  private openTodo(todo: Todo): void {
    const listed = !todo.done || this.worklog.doneToday().includes(todo);
    const direction = todo.directionId === undefined ? undefined : this.worklog.directionById(todo.directionId);
    if (!listed && direction !== undefined && isExample(direction)) {
      // the history leaves the onboarding example out
      this.tabs.openTab(`direction:${direction.id}`);
      return;
    }
    this.reveal.show(listed ? 'todo' : 'history', listed ? todo.id : this.worklog.plain(todo.text));
    this.tabs.openTab(listed ? 'todos' : 'history');
  }

  // a click on a real link: the root sends chat links to the chat's app
  private openLink(url: string): void {
    const anchor = this.document.createElement('a');
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener';
    this.document.body.append(anchor);
    anchor.click();
    anchor.remove();
  }
}
