import { afterNextRender, ChangeDetectionStrategy, Component, computed, ElementRef, input, output, signal, viewChild } from '@angular/core';

/** a frame of a call over the window; Esc or a click outside closes it */
@Component({
  selector: 'wl-frame-viewer',
  templateUrl: './frame-viewer.html',
  styleUrl: './frame-viewer.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'wl-frame-viewer',
    'data-window-drag': '',
    role: 'dialog',
    'aria-modal': 'true',
    '[attr.aria-label]': 'label()',
    '(document:keydown.escape)': 'closed.emit()',
    '(click)': 'closed.emit()',
  },
})
export class FrameViewer {
  private readonly closeButton = viewChild.required<ElementRef<HTMLButtonElement>>('close');

  readonly src = input.required<string>();
  readonly caption = input.required<string>();
  readonly closed = output<void>();

  protected readonly missing = signal(false);
  protected readonly label = computed(() => (this.caption() ? `Кадр: ${this.caption()}` : 'Кадр'));

  constructor() {
    afterNextRender(() => this.closeButton().nativeElement.focus());
  }
}
