// padding, icon, close button and gaps of a tab, plus room for a few letters of its title
const TAB_GAP = 2;
const TAB_WITH_TITLE = 104;

export function tabsCompact(width: number, count: number): boolean {
  if (width <= 0 || count === 0) return false;
  return (width - TAB_GAP * (count - 1)) / count < TAB_WITH_TITLE;
}
