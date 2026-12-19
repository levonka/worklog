import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { nudgeSidebarWidth, SIDEBAR_COMPACT, SIDEBAR_MAX } from '../core/sidebar-width';
import { TabsStore } from '../core/tabs-store';

const KEY_STEP = 16;

/** the sidebar's right edge: dragged, it sets the width, narrow enough it makes the sidebar icons only */
@Component({
  selector: 'wl-sidebar-edge',
  template: `<div
    class="se__grip"
    [class.se__grip_drag]="dragging()"
    role="separator"
    aria-orientation="vertical"
    aria-label="Ширина боковой панели"
    tabindex="0"
    [attr.aria-valuenow]="tabs.sidebarWidth()"
    [attr.aria-valuemin]="min"
    [attr.aria-valuemax]="max"
    (pointerdown)="start($event)"
    (pointermove)="move($event)"
    (pointerup)="stop()"
    (pointercancel)="stop()"
    (dblclick)="tabs.resetSidebarWidth()"
    (keydown)="key($event)"
  ></div>`,
  styleUrl: './sidebar-edge.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-sidebar-edge' },
})
export class SidebarEdge {
  protected readonly tabs = inject(TabsStore);

  protected readonly min = SIDEBAR_COMPACT;
  protected readonly max = SIDEBAR_MAX;
  protected readonly dragging = signal(false);
  private startX = 0;
  private startWidth = 0;

  protected start(event: PointerEvent): void {
    if (event.button !== 0 || !(event.currentTarget instanceof Element)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    this.startX = event.clientX;
    this.startWidth = this.tabs.sidebarWidth();
    this.dragging.set(true);
  }

  protected move(event: PointerEvent): void {
    if (!this.dragging()) return;
    this.tabs.setSidebarWidth(this.startWidth + event.clientX - this.startX);
  }

  protected stop(): void {
    this.dragging.set(false);
  }

  protected key(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    this.tabs.setSidebarWidth(nudgeSidebarWidth(this.tabs.sidebarWidth(), event.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP));
  }
}
