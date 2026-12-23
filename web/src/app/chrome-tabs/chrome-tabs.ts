import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, signal } from '@angular/core';
import { baseBranch, onboardingPrompts, TERMINAL_OPEN_LABELS } from '@worklog/model';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from '../core/api';
import type { AgentLauncher } from '../core/api';
import { messageOf } from '../core/error-message';
import { ProfileStore } from '../core/profile-store';
import { WorklogStore } from '../core/worklog-store';
import { Prompt } from '../onboarding/prompt';
import { Tooltip } from '../tooltip/tooltip';

const GAP_PX = 8;
/** as in the styles */
const WIDTH_PX = 340;

/** «Разобрать вкладки Chrome»: a bubble with what the agent will do, the phrase and the launch */
@Component({
  selector: 'wl-chrome-tabs',
  imports: [Prompt, Tooltip],
  templateUrl: './chrome-tabs.html',
  styleUrl: './chrome-tabs.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'wl-chrome-tabs',
    '(document:keydown.escape)': 'close()',
    '(document:pointerdown)': 'closeOutside($event)',
    '(window:resize)': 'place()',
  },
})
export class ChromeTabs {
  private readonly api = inject(ApiClient);
  private readonly worklog = inject(WorklogStore);
  private readonly profiles = inject(ProfileStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly open = signal(false);
  private readonly launcher = signal<AgentLauncher | null>(null);
  protected readonly sending = signal(false);
  protected readonly failure = signal<string | null>(null);
  /** fixed, so a narrow pane does not cut the bubble off */
  protected readonly spot = signal({ right: 0, top: 0 });

  protected readonly phrase = computed(() => onboardingPrompts(this.profiles.profile(), this.worklog.state().directions).tabs);
  protected readonly canLaunch = computed(() => (this.launcher()?.agents.length ?? 0) > 0);
  protected readonly hint = computed(() => {
    const launcher = this.launcher();
    return launcher === null ? '' : `Откроется ${TERMINAL_OPEN_LABELS[launcher.terminal]}`;
  });

  protected toggle(): void {
    if (this.open()) {
      this.close();
      return;
    }
    this.failure.set(null);
    this.launcher.set(null);
    this.open.set(true);
    this.place();
    firstValueFrom(this.api.agentLauncher()).then(
      launcher => this.launcher.set(launcher),
      () => this.launcher.set(null),
    );
  }

  protected close(): void {
    this.open.set(false);
  }

  protected closeOutside(event: Event): void {
    if (this.open() && event.target instanceof Node && !this.host.nativeElement.contains(event.target)) this.close();
  }

  protected place(): void {
    if (!this.open()) return;
    const box = this.host.nativeElement.getBoundingClientRect();
    const right = Math.min(window.innerWidth - box.right, window.innerWidth - GAP_PX - WIDTH_PX);
    this.spot.set({ right: Math.max(GAP_PX, right), top: box.bottom + GAP_PX });
  }

  protected launch(): void {
    const launcher = this.launcher();
    if (launcher === null || this.sending()) return;
    this.sending.set(true);
    this.failure.set(null);
    this.worklog
      .startAgent({ template: 'tabs', include: [], extra: '', branch: baseBranch(this.profiles.profile()), agent: launcher.defaultAgent })
      .then(
        () => this.open.set(false),
        error => this.failure.set(messageOf(error, 'Не удалось запустить агента')),
      )
      .finally(() => this.sending.set(false));
  }
}
