import { DOCUMENT } from '@angular/common';
import { afterRenderEffect, ChangeDetectionStrategy, Component, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { PaletteStore } from '../palette/palette-store';

const EDGE = 6;

export interface Point {
  x: number;
  y: number;
}

export interface MenuItem {
  label: string;
  danger?: boolean;
  run: () => void;
}

/** A right-click menu at the pointer; `editing`: a bubble with the projected field in its place */
@Component({
  selector: 'wl-context-menu',
  templateUrl: './context-menu.html',
  styleUrl: './context-menu.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'wl-context-menu',
    '(document:keydown.escape)': 'escape()',
    '(document:pointerdown)': 'closeOutside($event)',
    '(document:wheel)': 'closeOutside($event)',
    '(window:resize)': 'closeUnlessEditing()',
    '(window:blur)': 'closeUnlessEditing()',
  },
})
export class ContextMenu {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly document = inject(DOCUMENT);

  readonly at = input.required<Point>();
  readonly label = input.required<string>();
  readonly items = input.required<readonly MenuItem[]>();
  readonly editing = input(false);
  readonly closed = output<void>();

  private readonly box = viewChild.required<ElementRef<HTMLElement>>('box');
  private readonly before = this.document.activeElement;
  protected readonly spot = signal({ left: 0, top: 0 });

  constructor() {
    const palette = inject(PaletteStore);
    effect(() => {
      if (palette.open()) untracked(() => this.closeUnlessEditing());
    });
    afterRenderEffect(() => {
      const { x, y } = this.at();
      const box = this.box().nativeElement;
      const { width, height } = box.getBoundingClientRect();
      const { clientWidth, clientHeight } = this.document.documentElement;
      this.spot.set({ left: Math.max(EDGE, Math.min(x, clientWidth - width - EDGE)), top: Math.max(EDGE, Math.min(y, clientHeight - height - EDGE)) });
      // the field takes the focus by itself
      if (!this.editing()) box.focus({ preventScroll: true });
    });
  }

  // back to what opened the menu; the field of an editing bubble leaves by itself
  protected escape(): void {
    const { before } = this;
    const inside = this.host.nativeElement.contains(this.document.activeElement);
    this.closed.emit();
    if (!this.editing() && inside && before instanceof HTMLElement) before.focus({ preventScroll: true });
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
    const items = Array.from(this.box().nativeElement.querySelectorAll<HTMLElement>('.cm__item'));
    const current = items.findIndex(item => item === this.document.activeElement);
    const next = current === -1 && by === -1 ? items.length - 1 : (current + by + items.length) % items.length;
    items[next]?.focus();
  }
}
