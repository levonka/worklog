import { hiddenSides, pageStep, wheelShift } from './tab-scroll';

const WHEEL = { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false };

describe('hiddenSides', () => {
  it('всё поместилось — скрытых вкладок нет', () => {
    expect(hiddenSides({ scrollLeft: 0, clientWidth: 800, scrollWidth: 800 })).toEqual({ left: false, right: false });
  });

  it('в начале, в середине и в конце полосы', () => {
    expect(hiddenSides({ scrollLeft: 0, clientWidth: 800, scrollWidth: 1200 })).toEqual({ left: false, right: true });
    expect(hiddenSides({ scrollLeft: 200, clientWidth: 800, scrollWidth: 1200 })).toEqual({ left: true, right: true });
    expect(hiddenSides({ scrollLeft: 400, clientWidth: 800, scrollWidth: 1200 })).toEqual({ left: true, right: false });
  });

  it('дробный остаток прокрутки — не скрытая вкладка', () => {
    expect(hiddenSides({ scrollLeft: 399.4, clientWidth: 800, scrollWidth: 1200 }).right).toBe(false);
  });
});

describe('wheelShift', () => {
  it('вертикальное колесо листает полосу', () => {
    expect(wheelShift({ ...WHEEL, deltaY: 100 }, 800)).toBe(100);
    expect(wheelShift({ ...WHEEL, deltaY: -3, deltaMode: 1 }, 800)).toBe(-48);
    expect(wheelShift({ ...WHEEL, deltaY: 1, deltaMode: 2 }, 800)).toBe(800);
  });

  it('горизонтальный жест и масштаб остаются системе', () => {
    expect(wheelShift({ ...WHEEL, deltaX: 40, deltaY: 5 }, 800)).toBe(0);
    expect(wheelShift({ ...WHEEL, deltaY: 100, ctrlKey: true }, 800)).toBe(0);
    expect(wheelShift({ ...WHEEL, deltaY: 100, metaKey: true }, 800)).toBe(0);
  });
});

describe('pageStep', () => {
  it('страница без одной вкладки, в узкой полосе — половина', () => {
    expect(pageStep(800)).toBe(680);
    expect(pageStep(200)).toBe(100);
  });
});
