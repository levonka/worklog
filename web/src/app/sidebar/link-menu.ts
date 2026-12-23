import { DOCUMENT } from '@angular/common';
import { afterRenderEffect, ChangeDetectionStrategy, Component, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { LinkDescription } from '../link-description/link-description';

const EDGE = 6;

export interface Point {
  x: number;
  y: number;
}

/** The right-click menu of a sidebar link; `editing`: a bubble with the description field in its place */
@Component({
  selector: 'wl-link-menu',
  imports: [LinkDescription],
  templateUrl: './link-menu.html',
  styleUrl: './link-menu.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'wl-link-menu',
    '(document:keydown.escape)': 'closed.emit()',
    '(document:pointerdown)': 'closeOutside($event)',
    '(document:wheel)': 'closeOutside($event)',
    '(window:resize)': 'closeUnlessEditing()',
    '(window:blur)': 'closeUnlessEditing()',
  },
})
export class LinkMenu {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly document = inject(DOCUMENT);

  readonly at = input.required<Point>();
  readonly url = input.required<string>();
  readonly description = input<string | undefined>();
  readonly editing = input(false);
  readonly edit = output<void>();
  readonly save = output<string>();
  readonly remove = output<void>();
  readonly closed = output<void>();

  private readonly box = viewChild.required<ElementRef<HTMLElement>>('box');
  protected readonly spot = signal({ left: 0, top: 0 });
  protected readonly copyFailed = signal(false);

  constructor() {
    afterRenderEffect(() => {
      const { x, y } = this.at();
      const box = this.box().nativeElement;
      const { width, height } = box.getBoundingClientRect();
      const { clientWidth, clientHeight } = this.document.documentElement;
      this.spot.set({ left: Math.max(EDGE, Math.min(x, clientWidth - width - EDGE)), top: Math.max(EDGE, Math.min(y, clientHeight - height - EDGE)) });
      // the description field takes the focus by itself
      if (!this.editing()) box.focus({ preventScroll: true });
    });
  }

  protected closeOutside(event: Event): void {
    if (event.target instanceof Node && !this.host.nativeElement.contains(event.target)) this.closeUnlessEditing();
  }

  /** the field saves on blur and closes the bubble itself */
  protected closeUnlessEditing(): void {
    if (!this.editing()) this.closed.emit();
  }

  protected step(event: Event, by: 1 | -1): void {
    event.preventDefault();
    const items = Array.from(this.box().nativeElement.querySelectorAll<HTMLElement>('.lm__item'));
    const current = items.findIndex(item => item === this.document.activeElement);
    const next = current === -1 && by === -1 ? items.length - 1 : (current + by + items.length) % items.length;
    items[next]?.focus();
  }

  protected copy(): void {
    const url = this.url();
    // the clipboard may be missing altogether, not only refuse
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(url))
      .then(
        () => this.closed.emit(),
        () => this.copyFailed.set(true),
      );
  }
}
