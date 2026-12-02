import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Mention } from '../colleagues/mention';

export type TextPart = { kind: 'text' | 'code' | 'url'; value: string } | { kind: 'mention'; value: string; id: string };

// `code` in backquotes, a mention, or an address; trailing punctuation stays outside the address
const TOKEN = /`([^`\n]+)`|@\[([^\]\n]+)\]\(([a-z0-9]+)\)|https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]»]/g;

export function textParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > last) parts.push({ kind: 'text', value: text.slice(last, match.index) });
    if (match[1] !== undefined) parts.push({ kind: 'code', value: match[1] });
    else if (match[2] !== undefined && match[3] !== undefined) parts.push({ kind: 'mention', value: match[2], id: match[3] });
    else parts.push({ kind: 'url', value: match[0] });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ kind: 'text', value: text.slice(last) });
  return parts;
}

/** Plain text with its line breaks; `code`, mentions and addresses stand out, addresses open in Chrome */
@Component({
  selector: 'wl-rich-text',
  imports: [Mention],
  // one line: whitespace between the parts would show, the host keeps line breaks
  template: `@for (part of parts(); track $index) {@switch (part.kind) {@case ('code') {<code class="rt__code">{{ part.value }}</code>}@case ('url') {<a class="rt__link" [href]="part.value" target="_blank" rel="noopener">{{ part.value }}</a>}@case ('mention') {@if (part.kind === 'mention') {<wl-mention [colleagueId]="part.id" [name]="part.value" />}}@default {<span>{{ part.value }}</span>}}}`,
  styleUrl: './rich-text.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-rich-text' },
})
export class RichText {
  readonly text = input.required<string>();

  protected readonly parts = computed(() => textParts(this.text()));
}
