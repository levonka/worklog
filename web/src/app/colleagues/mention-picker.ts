import { DOCUMENT } from '@angular/common';
import { DestroyRef, Directive, ElementRef, inject } from '@angular/core';
import type { Colleague } from '@worklog/model';
import { colleagueMatches, parseMentions } from '@worklog/model';
import { inBackground } from '../core/background';
import { WorklogStore } from '../core/worklog-store';

const MAX_ROWS = 8;
const MAX_WORDS = 3;
const GAP = 4;
const ROOM = 280;
const EDGE = 4;
const BLUR_CLOSE_MS = 150;
// what may stand right before the `@` of a mention: not a letter, so `a@b.com` opens nothing
const BEFORE_AT = /[\s("«„']/;
const WORD_TAIL = /^[\p{L}\p{N}-]*/u;
const CARET_KEYS = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
const QUERY = /^[\p{L}\p{N}-]*(?: [\p{L}\p{N}-]+)*$/u;

/** the `@слово` right before the caret at a word start, up to three words; null when there is none */
export function mentionQuery(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at === -1 || (at > 0 && !BEFORE_AT.test(before[at - 1]))) return null;
  const query = before.slice(at + 1);
  if (!QUERY.test(query) || query.split(' ').length > MAX_WORDS) return null;
  return { start: at, query };
}

type Option = { kind: 'colleague'; colleague: Colleague } | { kind: 'new'; name: string };

/** `@` in the field opens a list of colleagues; the choice goes in as `@Полное Имя `, which the field saves as a mention */
@Directive({
  selector: 'input[wlMentionPicker], textarea[wlMentionPicker]',
  host: { '(input)': 'update()', '(click)': 'update()', '(keyup)': 'caretMoved($event)', '(blur)': 'closeSoon()' },
})
export class MentionPicker {
  private readonly field = inject<ElementRef<HTMLInputElement | HTMLTextAreaElement>>(ElementRef).nativeElement;
  private readonly store = inject(WorklogStore);
  private readonly document = inject(DOCUMENT);

  private list: HTMLElement | null = null;
  private options: Option[] = [];
  private active = 0;
  private found: { start: number; query: string } | null = null;
  private blurTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // before the field's own Enter and Escape: with the list open they belong to it
    const keydown = (event: Event): void => {
      if (event instanceof KeyboardEvent) this.key(event);
    };
    this.field.addEventListener('keydown', keydown, true);
    inject(DestroyRef).onDestroy(() => {
      this.field.removeEventListener('keydown', keydown, true);
      clearTimeout(this.blurTimer);
      this.close();
    });
  }

  protected update(): void {
    clearTimeout(this.blurTimer);
    this.found = mentionQuery(this.field.value, this.field.selectionStart ?? this.field.value.length);
    if (this.found === null) {
      this.close();
      return;
    }
    const query = this.found.query.trim();
    const lower = query.toLowerCase();
    const colleagues = this.store.colleagues();
    // more than one word only while it is the start of someone's name: «@Олег Смирнов завтра» is text again
    if (query.includes(' ') && !colleagues.some(c => c.name.toLowerCase().startsWith(lower))) {
      this.close();
      return;
    }
    // a name or surname starting with the query comes before a match inside a word or in the role
    const starts = (c: Colleague): number => (c.name.toLowerCase().split(' ').some(word => word.startsWith(lower)) ? 0 : 1);
    const matching = colleagues.filter(colleague => colleagueMatches(colleague, query)).sort((a, b) => starts(a) - starts(b));
    const active = matching.filter(c => c.archivedAt === undefined);
    const archived = matching.filter(c => c.archivedAt !== undefined);
    this.options = [...active, ...archived].slice(0, MAX_ROWS).map(colleague => ({ kind: 'colleague', colleague }));
    // a declined or partial name of someone («@Олегу») is no new colleague: saving it says whom it may be
    const parsed = parseMentions(`@${query}`, colleagues);
    const someone = 'error' in parsed || parsed.text !== `@${query}`;
    if (query !== '' && !someone) this.options.push({ kind: 'new', name: query });
    if (this.options.length === 0) {
      this.close();
      return;
    }
    // «＋ Новый коллега» alone is offered, not chosen: Enter then belongs to the field
    this.active = this.options[0].kind === 'colleague' ? 0 : -1;
    this.render();
  }

  protected closeSoon(): void {
    clearTimeout(this.blurTimer);
    this.blurTimer = setTimeout(() => this.close(), BLUR_CLOSE_MS);
  }

  protected caretMoved(event: Event): void {
    if (event instanceof KeyboardEvent && CARET_KEYS.includes(event.key)) this.update();
  }

  private key(event: KeyboardEvent): void {
    if (this.list === null || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step !== 0) {
      this.active = this.active < 0 ? (step > 0 ? 0 : this.options.length - 1) : (this.active + step + this.options.length) % this.options.length;
      this.render();
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      if (this.active < 0) {
        this.close();
        return;
      }
      this.choose(this.options[this.active]);
    } else if (event.key === 'Escape') {
      this.close();
    } else {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  private choose(option: Option | undefined): void {
    if (option === undefined) return;
    if (option.kind === 'colleague') {
      this.insert(option.colleague.name);
      return;
    }
    this.close();
    inBackground(this.store.createColleague(option.name).then(id => (id === '' ? undefined : this.insert(option.name))));
  }

  private insert(name: string): void {
    const found = this.found;
    if (found === null) return;
    const value = this.field.value;
    const caret = found.start + 1 + found.query.length;
    // the caret inside a word: the rest of it goes too
    const end = caret + (WORD_TAIL.exec(value.slice(caret))?.[0].length ?? 0);
    const typed = `@${name} `;
    this.field.value = value.slice(0, found.start) + typed + value.slice(end);
    const after = found.start + typed.length;
    this.field.focus();
    this.field.setSelectionRange(after, after);
    this.close();
    // fields that keep a draft read it from their input event
    this.field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  private render(): void {
    const list = this.list ?? this.document.createElement('div');
    if (this.list === null) {
      list.className = 'wl-picker';
      list.setAttribute('role', 'listbox');
      this.document.body.append(list);
      this.list = list;
    }
    list.replaceChildren(
      ...this.options.map((option, index) => {
        const row = this.document.createElement('button');
        row.type = 'button';
        row.className = index === this.active ? 'wl-picker__row wl-picker__row_on' : 'wl-picker__row';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(index === this.active));
        const name = this.document.createElement('span');
        name.className = 'wl-picker__name';
        const note = this.document.createElement('span');
        note.className = 'wl-picker__note';
        if (option.kind === 'colleague') {
          name.textContent = option.colleague.name;
          note.textContent = [option.colleague.position, option.colleague.archivedAt === undefined ? undefined : 'в архиве'].filter(part => part !== undefined).join(' · ');
        } else {
          name.textContent = `＋ Новый коллега «${option.name}»`;
        }
        row.append(name, note);
        // the field keeps the focus: a click must not blur it
        row.addEventListener('mousedown', event => event.preventDefault());
        row.addEventListener('click', () => this.choose(option));
        return row;
      }),
    );
    const rect = this.field.getBoundingClientRect();
    const view = this.document.documentElement;
    list.style.left = `${Math.max(EDGE, Math.min(rect.left, view.clientWidth - list.offsetWidth - EDGE))}px`;
    // the side with room for the whole list, else the roomier one; the list scrolls within it
    const roomBelow = view.clientHeight - rect.bottom - GAP - EDGE;
    const roomAbove = rect.top - GAP - EDGE;
    const below = roomBelow >= Math.min(list.scrollHeight, ROOM) || roomBelow >= roomAbove;
    list.style.maxHeight = `${Math.min(ROOM, below ? roomBelow : roomAbove)}px`;
    list.style.top = below ? `${rect.bottom + GAP}px` : '';
    list.style.bottom = below ? '' : `${view.clientHeight - rect.top + GAP}px`;
  }

  private close(): void {
    this.list?.remove();
    this.list = null;
  }
}
