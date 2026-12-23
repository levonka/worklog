export interface ScrollBox {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
}

export interface HiddenSides {
  left: boolean;
  right: boolean;
}

const TAB_MIN = 120;
const LINE_HEIGHT = 16;

export function hiddenSides({ scrollLeft, clientWidth, scrollWidth }: ScrollBox): HiddenSides {
  // a pixel of slack: scrollLeft is fractional, the widths are rounded
  return { left: scrollLeft > 1, right: scrollWidth - clientWidth - scrollLeft > 1 };
}

/** how far a vertical wheel moves the bar; 0 leaves the event to the system: a sideways gesture or a zoom */
export function wheelShift(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey' | 'metaKey'>, page: number): number {
  if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return 0;
  if (event.deltaMode === 1) return event.deltaY * LINE_HEIGHT;
  return event.deltaMode === 2 ? event.deltaY * page : event.deltaY;
}

export function pageStep(page: number): number {
  return Math.max(page - TAB_MIN, page / 2);
}
