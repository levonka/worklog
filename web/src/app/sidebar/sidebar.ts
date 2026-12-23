import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import type { ElementRef } from '@angular/core';
import { ACTIVE_STATUSES, BIRTHDAY_WHEN, birthdayMark, withScheme } from '@worklog/model';
import type { UpdateCheckResult } from '@worklog/model';
import type { TabId } from '../core/tabs-layout';
import { ChromeTabs } from '../chrome-tabs/chrome-tabs';
import { Clock } from '../core/clock';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { ChatDirectsStore } from '../core/chat-directs';
import { Favicon } from '../favicon/favicon';
import { LinkDescription } from '../link-description/link-description';
import { Tour } from '../onboarding/tour';
import { Tooltip } from '../tooltip/tooltip';
import { WhatsNewStore } from '../whats-new/whats-new-store';
import { UpdateStore } from '../update/update-store';
import { inBackground } from '../core/background';
import { LinkMenu } from './link-menu';
import type { Point } from '../context-menu/context-menu';

export const ICON_COLORS = ['#3b82f6', '#7c3aed', '#e24329', '#0f766e', '#d97706', '#db2777', '#64748b', '#0ea5e9'] as const;

const NAV_TABS = ['todos', 'board', 'history', 'done', 'knowledge', 'colleagues', 'calls'] as const;
type NavTab = (typeof NAV_TABS)[number];
const CHECK_RESULTS: Record<UpdateCheckResult, string> = {
  none: 'Новой версии нет',
  unreachable: 'Не удалось проверить',
  available: 'Есть новая версия',
  'local-changes': 'Есть новая версия',
  'new-shell': 'Нужно установить новую версию',
};
const CHECK_RESULT_MS = 2_000;

interface NavItem {
  id: TabId;
  title: string;
  icon: string | null;
  count: number;
  /** what the count is, when it is not plain */
  countTitle: string | null;
  open: boolean;
  /** the colleagues whose birthday it is, for the 🎂 mark */
  birthday: string | null;
}

function iconLetter(title: string): string {
  return (Array.from(title.trim())[0] ?? '?').toUpperCase();
}

function iconColor(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) | 0;
  return ICON_COLORS[Math.abs(hash) % ICON_COLORS.length];
}

@Component({
  selector: 'wl-sidebar',
  imports: [ChromeTabs, Favicon, LinkDescription, LinkMenu, Tooltip],
  templateUrl: './sidebar.html',
  styleUrl: './sidebar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-sidebar', '[class.wl-sidebar_compact]': 'tabs.sidebarCompact()', '[style.width.px]': 'tabs.sidebarWidth()' },
})
export class Sidebar {
  private readonly worklog = inject(WorklogStore);
  protected readonly tabs = inject(TabsStore);
  private readonly tour = inject(Tour);
  protected readonly whatsNew = inject(WhatsNewStore);
  protected readonly updates = inject(UpdateStore);
  private readonly clock = inject(Clock);
  private readonly chatDirects = inject(ChatDirectsStore);

  private readonly titleInput = viewChild<ElementRef<HTMLInputElement>>('linkTitle');
  protected readonly addingTo = signal<string | null>(null);
  /** the link whose description is unfolded under it, as `groupId url` */
  protected readonly infoKey = signal<string | null>(null);
  protected readonly editingInfo = signal(false);
  private readonly menu = signal<{ key: string; at: Point } | null>(null);
  protected readonly menuEditing = signal(false);
  // a second Enter while the link is being saved would add it twice
  private readonly saving = signal(false);
  /** «Проверяю…», then the result for a moment; null: the line offers the check */
  protected readonly checkNote = signal<string | null>(null);

  protected readonly nav = computed<NavItem[]>(() => {
    const open = this.tabs.layout().tabs;
    const columns = this.worklog.columns();
    const counts: Record<NavTab, number> = {
      todos: this.worklog.nowTodos().length + this.worklog.soonTodos().length,
      board: ACTIVE_STATUSES.reduce((sum, status) => sum + columns[status].length, 0),
      history: 0,
      done: 0,
      knowledge: 0,
      colleagues: this.chatDirects.unread().size,
      calls: this.worklog.unreadCalls(),
    };
    const birthdays = this.worklog.birthdaysToday();
    const today = this.clock.today();
    return NAV_TABS.map(id => {
      const view = this.tabs.view(id);
      const birthday = id === 'colleagues' && birthdays.length > 0 ? `День рождения: ${birthdays.map(c => `${c.name} — ${BIRTHDAY_WHEN[birthdayMark(c.birthday, today) ?? 'today']}`).join(', ')}` : null;
      const countTitle = id === 'colleagues' ? 'С новыми сообщениями в чате' : null;
      return { id, ...view, count: counts[id], countTitle, open: open.includes(id), birthday };
    });
  });

  protected readonly groups = computed(() =>
    this.worklog.state().linkGroups.map(group => ({
      ...group,
      links: group.links.map(link => ({ ...link, key: `${group.id} ${link.url}`, letter: iconLetter(link.title), color: iconColor(link.title) })),
    })),
  );

  /** the link under the open menu; gone with the link itself */
  protected readonly menuLink = computed(() => {
    const menu = this.menu();
    if (menu === null) return null;
    for (const group of this.groups()) {
      const link = group.links.find(item => item.key === menu.key);
      if (link !== undefined) return { ...link, groupId: group.id, at: menu.at };
    }
    return null;
  });

  constructor() {
    afterRenderEffect(() => this.titleInput()?.nativeElement.focus());
  }

  /** a menu item is named by its tooltip only when the sidebar shows icons alone */
  protected itemTip(item: NavItem): string {
    if (!this.tabs.sidebarCompact()) return '';
    return item.birthday === null ? item.title : `${item.title} — ${item.birthday}`;
  }

  protected linkTip(link: { title: string; url: string; description?: string }): string {
    if (!this.tabs.sidebarCompact()) return link.description ?? link.url;
    return link.description === undefined ? link.title : `${link.title} — ${link.description}`;
  }

  protected startTour(): void {
    this.tour.start();
  }

  protected checkUpdates(): void {
    if (this.checkNote() !== null) return;
    this.checkNote.set('Проверяю…');
    inBackground(
      this.updates.checkNow().then(result => {
        this.checkNote.set(CHECK_RESULTS[result]);
        setTimeout(() => this.checkNote.set(null), CHECK_RESULT_MS);
      }),
    );
  }

  protected startAdding(groupId: string): void {
    this.addingTo.set(this.addingTo() === groupId ? null : groupId);
  }

  protected cancelAdding(): void {
    this.addingTo.set(null);
  }

  protected add(groupId: string, groupTitle: string, title: string, url: string): void {
    const name = title.trim();
    const address = url.trim();
    if (name === '' || address === '' || this.saving()) return;
    this.saving.set(true);
    const saved = this.worklog.addQuickLink(groupTitle, name, withScheme(address)).then(() => {
      if (this.addingTo() === groupId) this.addingTo.set(null);
    });
    inBackground(saved.finally(() => this.saving.set(false)));
  }

  /** a link with no description opens straight into its field */
  protected toggleInfo(key: string, empty: boolean): void {
    const closing = this.infoKey() === key;
    this.infoKey.set(closing ? null : key);
    this.editingInfo.set(!closing && empty);
  }

  protected openMenu(event: MouseEvent, key: string): void {
    event.preventDefault();
    this.menuEditing.set(false);
    this.menu.set({ key, at: { x: event.clientX, y: event.clientY } });
  }

  protected closeMenu(): void {
    this.menu.set(null);
    this.menuEditing.set(false);
  }

  /** under the link when there is room for text, in the menu's place in the icons-only sidebar */
  protected editFromMenu(key: string): void {
    if (this.tabs.sidebarCompact()) {
      this.menuEditing.set(true);
      return;
    }
    this.closeMenu();
    this.infoKey.set(key);
    this.editingInfo.set(true);
  }

  protected closeEditing(empty: boolean): void {
    this.editingInfo.set(false);
    if (empty) this.infoKey.set(null);
  }

  protected saveDescription(groupId: string, url: string, text: string): void {
    this.editingInfo.set(false);
    if (text === '') this.infoKey.set(null);
    inBackground(this.worklog.setQuickLinkDescription(groupId, url, text === '' ? null : text));
  }

  protected remove(groupId: string, url: string): void {
    inBackground(this.worklog.removeQuickLink(groupId, url));
  }
}
