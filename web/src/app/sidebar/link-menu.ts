import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { ContextMenu } from '../context-menu/context-menu';
import type { MenuItem, Point } from '../context-menu/context-menu';
import { LinkDescription } from '../link-description/link-description';

/** The right-click menu of a sidebar link; `editing`: a bubble with the description field in its place */
@Component({
  selector: 'wl-link-menu',
  imports: [ContextMenu, LinkDescription],
  templateUrl: './link-menu.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-link-menu' },
})
export class LinkMenu {
  readonly at = input.required<Point>();
  readonly url = input.required<string>();
  readonly description = input<string | undefined>();
  readonly editing = input(false);
  readonly edit = output<void>();
  readonly save = output<string>();
  readonly remove = output<void>();
  readonly closed = output<void>();

  private readonly copyFailed = signal(false);
  protected readonly items = computed<MenuItem[]>(() => [
    { label: this.description() === undefined ? 'Добавить описание' : 'Изменить описание', run: () => this.edit.emit() },
    { label: this.copyFailed() ? 'Не скопировалось' : 'Скопировать адрес', run: () => this.copy() },
    { label: 'Удалить ссылку', danger: true, run: () => this.remove.emit() },
  ]);

  private copy(): void {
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
