import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { BackgroundPill } from '../background/background-pill';
import { ContextMenu } from '../context-menu/context-menu';
import type { MenuItem, Point } from '../context-menu/context-menu';
import { isWindows } from '../core/platform';
import type { TabId } from '../core/tabs-layout';
import { TabsStore } from '../core/tabs-store';
import { FocusPill } from '../focus/focus-pill';
import { Tour } from '../onboarding/tour';
import { Tooltip } from '../tooltip/tooltip';
import { PaletteStore } from '../palette/palette-store';
import { UpdateButton } from '../update/update-button';
import { UpdateCheck } from '../update/update-check';
import { UpdateStore } from '../update/update-store';
import { WhatsNewStore } from '../whats-new/whats-new-store';

const MENU_GAP = 4;

/** What belongs to the whole app, over the sidebar and the tabs: the sidebar's button, what runs now, integrations, help, settings */
@Component({
  selector: 'wl-top-bar',
  imports: [BackgroundPill, ContextMenu, FocusPill, Tooltip, UpdateButton],
  templateUrl: './top-bar.html',
  styleUrl: './top-bar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-top-bar', 'data-window-drag': '' },
})
export class TopBar {
  protected readonly tabs = inject(TabsStore);
  private readonly tour = inject(Tour);
  private readonly whatsNew = inject(WhatsNewStore);
  private readonly updates = inject(UpdateStore);

  protected readonly toggleLabel = computed(() => (this.tabs.sidebarHidden() ? 'Показать боковую панель' : 'Скрыть боковую панель'));
  protected readonly check = inject(UpdateCheck);
  protected readonly palette = inject(PaletteStore);
  protected readonly paletteKeys = isWindows() ? 'Ctrl+K' : '⌘K';

  protected readonly help = signal<Point | null>(null);
  protected readonly helpItems = computed<MenuItem[]>(() => {
    const items: MenuItem[] = [
      { label: 'Что нового', run: () => this.whatsNew.open() },
      { label: 'Как пользоваться', run: () => this.tour.start() },
    ];
    if (this.updates.enabled()) items.push({ label: 'Проверить обновления', run: () => this.check.run() });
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

  protected pressHelp(): void {
    this.pressedOpen = this.help() !== null;
  }

  protected toggleHelp(button: HTMLElement): void {
    const close = this.pressedOpen || this.help() !== null;
    this.pressedOpen = false;
    const { right, bottom } = button.getBoundingClientRect();
    this.help.set(close ? null : { x: right, y: bottom + MENU_GAP });
  }
}
