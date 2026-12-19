export const SIDEBAR_DEFAULT = 210;
/** icons only */
export const SIDEBAR_COMPACT = 52;
export const SIDEBAR_MIN = 160;
export const SIDEBAR_MAX = 320;
/** dragged below this the sidebar falls to icons */
const SNAP = 120;
const KEY_STEP_FROM_ICONS = SIDEBAR_MIN;

/** the width a dragged edge gives: icons, or a width between the minimum and the maximum */
export function sidebarWidthFor(raw: number): number {
  if (!Number.isFinite(raw)) return SIDEBAR_DEFAULT;
  if (raw < SNAP) return SIDEBAR_COMPACT;
  return Math.round(Math.max(SIDEBAR_MIN, Math.min(raw, SIDEBAR_MAX)));
}

/** an arrow key on the edge: from icons straight to the minimum width, and back */
export function nudgeSidebarWidth(current: number, delta: number): number {
  if (current === SIDEBAR_COMPACT) return delta > 0 ? KEY_STEP_FROM_ICONS : SIDEBAR_COMPACT;
  return current + delta < SIDEBAR_MIN ? SIDEBAR_COMPACT : sidebarWidthFor(current + delta);
}
