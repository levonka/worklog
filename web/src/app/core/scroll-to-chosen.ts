import { afterRenderEffect, ElementRef, inject } from '@angular/core';

/** once, when the list first shows the chosen row (after ⌘R the choice comes back from storage): scrolls it into view; later clicks do not move the list */
export function scrollToChosenOnce(chosen: () => unknown, selector: string): void {
  const host = inject<ElementRef<HTMLElement>>(ElementRef);
  const ref = afterRenderEffect(() => {
    if (chosen() === null) return;
    const row = host.nativeElement.querySelector(selector);
    if (row === null) return;
    row.scrollIntoView?.({ block: 'nearest' });
    ref.destroy();
  });
}
