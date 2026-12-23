import { inject, Injectable, signal } from '@angular/core';
import type { UpdateCheckResult } from '@worklog/model';
import { inBackground } from '../core/background';
import { UpdateStore } from './update-store';

const RESULTS: Record<UpdateCheckResult, string> = {
  none: 'Новой версии нет',
  unreachable: 'Не удалось проверить',
  available: 'Есть новая версия',
  'local-changes': 'Есть новая версия',
  shell: 'Есть новая версия',
  'new-shell': 'Есть новая версия',
};
const RESULT_MS = 2_000;

/** A check asked for by hand, from the help menu or the palette; the top bar shows how it goes */
@Injectable({ providedIn: 'root' })
export class UpdateCheck {
  private readonly updates = inject(UpdateStore);
  private readonly text = signal<string | null>(null);

  /** «Проверяю…», then the result for a moment; null: no check runs */
  readonly note = this.text.asReadonly();

  run(): void {
    if (this.text() !== null) return;
    this.text.set('Проверяю…');
    inBackground(
      this.updates.checkNow().then(result => {
        this.text.set(RESULTS[result]);
        setTimeout(() => this.text.set(null), RESULT_MS);
      }),
    );
  }
}
