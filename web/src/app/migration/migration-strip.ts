import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from '../core/api';
import { inBackground } from '../core/background';
import { Prompt } from '../onboarding/prompt';

/** A week after the move to the program: the old clone is still on disk, the agent can remove it */
@Component({
  selector: 'wl-migration-strip',
  imports: [Prompt],
  templateUrl: './migration-strip.html',
  styleUrl: './migration-strip.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-migration-strip' },
})
export class MigrationStrip {
  private readonly api = inject(ApiClient);

  protected readonly clone = signal<string | null>(null);
  protected readonly phrase = 'удали старую копию worklog';

  constructor() {
    inBackground(this.load());
  }

  protected dismiss(): void {
    this.clone.set(null);
    inBackground(firstValueFrom(this.api.dismissMigration()));
  }

  private async load(): Promise<void> {
    try {
      const view = await firstValueFrom(this.api.getMigration());
      this.clone.set(view.remind ? view.clone : null);
    } catch {
      // without an answer there is simply no reminder
    }
  }
}
