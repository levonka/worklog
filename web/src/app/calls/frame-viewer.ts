import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/** a frame of a call over the window; Esc or a click outside closes it */
@Component({
  selector: 'wl-frame-viewer',
  templateUrl: './frame-viewer.html',
  styleUrl: './frame-viewer.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-frame-viewer', role: 'dialog', 'aria-modal': 'true', '(document:keydown.escape)': 'closed.emit()', '(click)': 'closed.emit()' },
})
export class FrameViewer {
  readonly src = input.required<string>();
  readonly caption = input.required<string>();
  readonly closed = output<void>();
}
