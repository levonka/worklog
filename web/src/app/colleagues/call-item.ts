import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { Call } from '@worklog/model';
import { callTitle, isCallUnread } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';
import { CallCard } from '../calls/call-card';
import { callWhen } from '../calls/call-when';
import { MentionText } from './mention-text';

/** A call in a feed or a history: one line folded, the full card opened */
@Component({
  selector: 'wl-call-item',
  imports: [MentionText, CallCard],
  templateUrl: './call-item.html',
  styleUrl: './call-item.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-call-item', '[class.wl-call-item_open]': 'open()' },
})
export class CallItem {
  private readonly store = inject(WorklogStore);

  readonly call = input.required<Call>();

  protected readonly open = signal(false);
  protected readonly editing = signal(false);
  protected readonly title = computed(() => callTitle(this.call(), this.store.state().colleagues));
  protected readonly when = computed(() => callWhen(this.call()));
  protected readonly unread = computed(() => isCallUnread(this.call()));

  protected toggle(): void {
    if (this.editing()) return;
    this.open.update(open => !open);
  }
}
