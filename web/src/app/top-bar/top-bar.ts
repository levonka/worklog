import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { UpdateCheckResult } from '@worklog/model';
import { BackgroundPill } from '../background/background-pill';
import { ContextMenu } from '../context-menu/context-menu';
import type { MenuItem, Point } from '../context-menu/context-menu';
import { inBackground } from '../core/background';
import type { TabId } from '../core/tabs-layout';
import { TabsStore } from '../core/tabs-store';
import { pressTopBar } from '../core/window-shell';
import { FocusPill } from '../focus/focus-pill';
import { Tour } from '../onboarding/tour';
import { Tooltip } from '../tooltip/tooltip';
import { UpdateButton } from '../update/update-button';
import { UpdateStore } from '../update/update-store';
import { WhatsNewStore } from '../whats-new/whats-new-store';

const CHECK_RESULTS: Record<UpdateCheckResult, string> = {
  none: 'Новой версии нет',
  unreachable: 'Не удалось проверить',
  available: 'Есть новая версия',
  'local-changes': 'Есть новая версия',
  'new-shell': 'Нужно установить новую версию',
};
const CHECK_RESULT_MS = 2_000;
const MENU_GAP = 4;

/** What belongs to the whole app, over the sidebar and the tabs: the sidebar's button, what runs now, integrations, help, settings */
@Component({
  selector: 'wl-top-bar',
  imports: [BackgroundPill, ContextMenu, FocusPill, Tooltip, UpdateButton],
  templateUrl: './top-bar.html',
  styleUrl: './top-bar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-top-bar', '(mousedown)': 'press($event)' },
})
export class TopBar {
  protected readonly tabs = inject(TabsStore);
  private readonly tour = inject(Tour);
  private readonly document = inject(DOCUMENT);
  private readonly whatsNew = inject(WhatsNewStore);
  private readonly updates = inject(UpdateStore);

  protected readonly toggleLabel = computed(() => (this.tabs.sidebarHidden() ? 'Показать боковую панель' : 'Скрыть боковую панель'));
  /** «Проверяю…», then the result for a moment; null: no check runs */
  protected readonly checkNote = signal<string | null>(null);

  protected readonly help = signal<Point | null>(null);
  protected readonly helpItems = computed<MenuItem[]>(() => {
    const items: MenuItem[] = [
      { label: 'Что нового', run: () => this.whatsNew.open() },
      { label: 'Как пользоваться', run: () => this.tour.start() },
    ];
    if (this.updates.enabled()) items.push({ label: 'Проверить обновления', run: () => this.checkUpdates() });
    return items.map(item => ({
      ...item,
      run: () => {
        this.help.set(null);
        item.run();
      },
    }));
  });
  // the menu closes on the press outside it, so the click that follows must not open it again
  private pressedOpen = false;

  protected shown(id: TabId): boolean {
    const { active, split } = this.tabs.layout();
    return id === active || id === split;
  }

  protected press(event: MouseEvent): void {
    if (this.document.defaultView !== null) pressTopBar(this.document.defaultView, event);
  }

  protected pressHelp(): void {
    this.pressedOpen = this.help() !== null;
  }

  protected toggleHelp(button: HTMLElement): void {
    const close = this.pressedOpen || this.help() !== null;
    this.pressedOpen = false;
    const { right, bottom } = button.getBoundingClientRect();
    this.help.set(close ? null : { x: right, y: bottom + MENU_GAP });
  }

  private checkUpdates(): void {
    if (this.checkNote() !== null) return;
    this.checkNote.set('Проверяю…');
    inBackground(
      this.updates.checkNow().then(result => {
        this.checkNote.set(CHECK_RESULTS[result]);
        setTimeout(() => this.checkNote.set(null), CHECK_RESULT_MS);
      }),
    );
  }
}
