import { ChangeDetectionStrategy, Component, computed, DOCUMENT, inject, signal } from '@angular/core';
import type { AppBundleState } from '@worklog/model';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from '../core/api';
import { inBackground } from '../core/background';
import { messageOf } from '../core/error-message';
import { inWorklogApp } from '../core/worklog-app';

/** In the Chrome window: Worklog is an app of its own now — open it, or build it first */
@Component({
  selector: 'wl-app-bundle-strip',
  templateUrl: './app-bundle-strip.html',
  styleUrl: './app-bundle-strip.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-app-bundle-strip' },
})
export class AppBundleStrip {
  private readonly api = inject(ApiClient);
  private readonly document = inject(DOCUMENT);

  protected readonly state = signal<AppBundleState | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly opened = signal(false);
  protected readonly shown = computed(() => {
    const state = this.state();
    return state === 'ours' || state === 'missing' || state === 'no-swiftc';
  });

  constructor() {
    if (inWorklogApp(this.document.defaultView)) return;
    inBackground(this.load());
  }

  protected open(): void {
    inBackground(this.openApp());
  }

  private async load(): Promise<void> {
    try {
      this.state.set((await firstValueFrom(this.api.getAppBundle())).state);
    } catch {
      // without an answer the window simply stays in Chrome
    }
  }

  private async openApp(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await firstValueFrom(this.api.openAppBundle());
      this.opened.set(true);
      // Chrome closes a window whose history has one entry; otherwise the strip says it can be closed
      this.document.defaultView?.close();
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось открыть приложение Worklog'));
    } finally {
      this.busy.set(false);
    }
  }
}
