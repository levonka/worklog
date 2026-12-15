import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Prompt } from '../onboarding/prompt';
import { MigrationStore } from './migration-store';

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
  private readonly store = inject(MigrationStore);

  protected readonly clone = this.store.reminder;
  protected readonly phrase = 'удали старую копию worklog';

  protected dismiss(): void {
    this.store.dismiss();
  }
}
