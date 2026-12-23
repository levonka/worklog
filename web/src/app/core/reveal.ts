import { afterRenderEffect, effect, ElementRef, inject, Injectable, signal, untracked } from '@angular/core';
import { WorklogStore } from './worklog-store';

export type RevealKind = 'todo' | 'note' | 'history';

const MARK = 'wl-found';
/** as long as its animation in styles.scss */
const MARK_MS = 1_600;

/** What the palette asked a screen to show: the screen may open only after the request, so it waits here */
@Injectable({ providedIn: 'root' })
export class Reveal {
  private readonly current = signal<{ kind: RevealKind; value: string } | null>(null);

  readonly target = this.current.asReadonly();

  /** `value`: the id of a todo or a note, the search words of the history */
  show(kind: RevealKind, value: string): void {
    this.current.set({ kind, value });
  }

  done(): void {
    this.current.set(null);
  }
}

/** For a screen's constructor: `prepare` unfolds what hides the row marked `data-reveal`, then the row is scrolled to and marked for a moment */
export function revealRows(kind: 'todo' | 'note', prepare: (id: string) => void, accepts: () => boolean = () => true): void {
  const reveal = inject(Reveal);
  const worklog = inject(WorklogStore);
  const host = inject<ElementRef<HTMLElement>>(ElementRef);
  const wanted = (): string | null => {
    const target = reveal.target();
    return target !== null && target.kind === kind && accepts() ? target.value : null;
  };
  effect(() => {
    const id = wanted();
    if (id !== null) untracked(() => prepare(id));
  });
  afterRenderEffect(() => {
    // the row may come with the data
    worklog.state();
    const id = wanted();
    if (id === null) return;
    const row = Array.from(host.nativeElement.querySelectorAll('[data-reveal]')).find(element => element.getAttribute('data-reveal') === id);
    if (row === undefined) return;
    reveal.done();
    row.scrollIntoView?.({ block: 'center' });
    row.classList.add(MARK);
    setTimeout(() => row.classList.remove(MARK), MARK_MS);
  });
}
