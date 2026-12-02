import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { mentionSegments } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';
import { Mention } from './mention';

/** One line of text with its mentions as chips */
@Component({
  selector: 'wl-mention-text',
  imports: [Mention],
  // one line: whitespace between the parts would show
  template: `@for (segment of segments(); track $index) {@if (segment.kind === 'mention') {<wl-mention [colleagueId]="segment.id" [name]="segment.name" />} @else {<span>{{ segment.text }}</span>}}`,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-mention-text' },
})
export class MentionText {
  private readonly store = inject(WorklogStore);

  readonly text = input.required<string>();

  protected readonly segments = computed(() => mentionSegments(this.text(), this.store.state().colleagues));
}
