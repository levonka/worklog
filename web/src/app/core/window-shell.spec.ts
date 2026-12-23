import { announceTopBar, pressTopBar } from './window-shell';

describe('window-shell', () => {
  const post = vi.fn();
  let bar: HTMLElement;

  beforeEach(() => {
    post.mockReset();
    vi.stubGlobal('webkit', { messageHandlers: { titleBar: { postMessage: post } } });
    bar = document.createElement('div');
    bar.innerHTML = '<span data-window-drag></span><button><svg></svg></button><a href="#">a</a><wl-pill><div class="backdrop"></div><div role="dialog"></div></wl-pill>';
    bar.addEventListener('mousedown', event => pressTopBar(window, event));
    document.body.append(bar);
  });

  afterEach(() => {
    bar.remove();
    vi.unstubAllGlobals();
  });

  function press(target: Element, init: MouseEventInit = {}): void {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1, ...init }));
  }

  it('без оболочки ничего не отправляется и не падает', () => {
    for (const webkit of [undefined, {}, { messageHandlers: {} }]) {
      vi.stubGlobal('webkit', webkit);
      expect(() => announceTopBar(window)).not.toThrow();
      expect(() => press(bar)).not.toThrow();
    }
    expect(post).not.toHaveBeenCalled();
  });

  it('полоса объявляет себя оболочке', () => {
    announceTopBar(window);
    expect(post.mock.calls).toEqual([[{ kind: 'bar' }]]);
  });

  it('нажатие на пустое место тащит окно, двойное — действие заголовка', () => {
    press(bar);
    press(bar.querySelector('[data-window-drag]') ?? bar);
    press(bar, { detail: 2 });
    expect(post.mock.calls).toEqual([[{ kind: 'drag' }], [{ kind: 'drag' }], [{ kind: 'zoom' }]]);
  });

  it('кнопки, ссылки, облачка, фон под облачком и правая кнопка мыши окно не двигают', () => {
    for (const element of Array.from(bar.querySelectorAll('button, svg, a, .backdrop, [role=dialog]'))) press(element);
    press(bar, { button: 2 });
    expect(post).not.toHaveBeenCalled();
  });
});

describe('window-shell: Windows', () => {
  const post = vi.fn();
  let dark: boolean;
  let themeChanged: () => void;

  beforeEach(() => {
    post.mockReset();
    dark = false;
    themeChanged = () => undefined;
    vi.stubGlobal('chrome', { webview: { postMessage: post } });
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return dark;
      },
      addEventListener: (_type: string, listener: () => void) => (themeChanged = listener),
    }));
    document.documentElement.style.setProperty('--wl-sidebar', ' #ececf0');
  });

  afterEach(() => {
    document.documentElement.style.removeProperty('--wl-sidebar');
    vi.unstubAllGlobals();
  });

  it('цвет полосы уходит оболочке, когда страница загрузилась со стилями, и снова при смене темы', () => {
    announceTopBar(window);
    window.dispatchEvent(new Event('load'));
    expect(post).toHaveBeenLastCalledWith({ type: 'titleBar', color: '#ececf0', dark: 'false' });

    dark = true;
    document.documentElement.style.setProperty('--wl-sidebar', '#2a2a2e');
    themeChanged();
    expect(post).toHaveBeenLastCalledWith({ type: 'titleBar', color: '#2a2a2e', dark: 'true' });
  });

  it('в обычном Chrome ничего не отправляется', () => {
    vi.stubGlobal('chrome', {});
    expect(() => {
      announceTopBar(window);
      window.dispatchEvent(new Event('load'));
      themeChanged();
    }).not.toThrow();
    expect(post).not.toHaveBeenCalled();
  });
});
