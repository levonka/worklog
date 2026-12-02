import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { Call } from '@worklog/model';
import { inBackground } from '../core/background';
import { messageOf } from '../core/error-message';
import { WorklogStore } from '../core/worklog-store';
import { MentionPicker } from './mention-picker';
import { MentionText } from './mention-text';
import { Mention } from './mention';

const STAMP = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** A call: one line folded; opened, its notes, outcomes and the transcript, edited in place */
@Component({
  selector: 'wl-call-item',
  imports: [Mention, MentionText, MentionPicker],
  templateUrl: './call-item.html',
  styleUrl: './call-item.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-call-item', '[class.wl-call-item_open]': 'open()' },
})
export class CallItem {
  protected readonly store = inject(WorklogStore);

  readonly call = input.required<Call>();

  protected readonly open = signal(false);
  protected readonly editing = signal(false);
  protected readonly transcript = signal<string | null>(null);
  protected readonly transcriptError = signal<string | null>(null);
  protected readonly loading = signal(false);

  protected readonly stamp = computed(() => STAMP.format(new Date(this.call().startedAt)).replace(/\.,/, ','));
  protected readonly people = computed(() =>
    this.call().participantIds.map(id => ({ id, name: this.store.colleagueById(id)?.name ?? 'коллега удалён' })),
  );
  protected readonly typedSummary = computed(() => this.store.typed(this.call().summary));
  protected readonly typedOutcomes = computed(() => this.call().outcomes.map(o => this.store.typed(o)).join('\n'));
  protected readonly hasTranscript = computed(() => (this.call().transcriptChars ?? this.call().transcript.length) > 0);

  protected toggle(): void {
    if (this.editing()) return;
    this.open.update(open => !open);
  }

  protected save(summaryField: HTMLTextAreaElement, outcomesField: HTMLTextAreaElement): void {
    const summaryTyped = summaryField.value.trim();
    const outcomesTyped = outcomesField.value
      .split('\n')
      .map(line => line.trim())
      .filter(line => line !== '');
    if (summaryTyped === this.typedSummary().trim() && outcomesTyped.join('\n') === this.typedOutcomes()) {
      this.editing.set(false);
      return;
    }
    const summary = this.store.withMentions(summaryTyped);
    const outcomes = outcomesTyped.map(line => this.store.withMentions(line));
    if (summary === null || outcomes.some(line => line === null)) return;
    this.editing.set(false);
    inBackground(this.store.updateCall(this.call().id, { summary, outcomes: outcomes.filter(line => line !== null) }));
  }

  protected loadTranscript(): void {
    if (this.loading()) return;
    this.loading.set(true);
    this.transcriptError.set(null);
    this.store
      .transcript(this.call().id)
      .then(text => this.transcript.set(text))
      .catch((error: unknown) => this.transcriptError.set(messageOf(error, 'Не удалось загрузить расшифровку')))
      .finally(() => this.loading.set(false));
  }

  protected remove(): void {
    inBackground(this.store.deleteCall(this.call().id));
  }
}
