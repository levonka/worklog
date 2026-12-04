import { tabsCompact } from './tab-width';

describe('tabsCompact', () => {
  it('вкладкам хватает места на название — обычный вид', () => {
    expect(tabsCompact(800, 4)).toBe(false);
    expect(tabsCompact(800, 0)).toBe(false);
  });

  it('на вкладку меньше места, чем на значок, название и крестик — только значки', () => {
    expect(tabsCompact(800, 9)).toBe(true);
    expect(tabsCompact(300, 3)).toBe(true);
  });

  it('ширина ещё не измерена — обычный вид', () => {
    expect(tabsCompact(0, 9)).toBe(false);
  });
});
