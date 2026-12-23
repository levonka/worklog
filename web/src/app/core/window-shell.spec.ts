import { announceTopBar } from './window-shell';

describe('window-shell', () => {
  const post = vi.fn();
  let page: HTMLElement;
  let listening: AbortController;

  beforeEach(() => {
    post.mockReset();
    vi.stubGlobal('webkit', { messageHandlers: { titleBar: { postMessage: post } } });
    page = document.createElement('div');
    page.innerHTML = '<div id="bar" data-window-drag><button><svg></svg></button><a href="#">a</a><div class="backdrop"></div><div role="dialog"></div></div><div id="dim" data-window-drag></div>';
    document.body.append(page);
    // the real window outlives a test: its listeners go with it
    listening = new AbortController();
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject) => add(type, listener, { signal: listening.signal }));
  });

  afterEach(() => {
    listening.abort();
    page.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function press(selector: string, init: MouseEventInit = {}): void {
    page.querySelector(selector)?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1, clientY: 20, ...init }));
  }

  it('без оболочки ничего не отправляется и не падает', () => {
    for (const webkit of [undefined, {}, { messageHandlers: {} }]) {
      vi.stubGlobal('webkit', webkit);
      expect(() => announceTopBar(window)).not.toThrow();
      expect(() => press('#bar')).not.toThrow();
    }
    expect(post).not.toHaveBeenCalled();
  });

  it('полоса объявляет себя оболочке', () => {
    announceTopBar(window);
    expect(post.mock.calls).toEqual([[{ kind: 'bar' }]]);
  });

  it('пустое место полосы и затемнение над ней тащат окно, двойное нажатие — действие заголовка', () => {
    announceTopBar(window);
    post.mockReset();
    press('#bar');
    press('#dim');
    press('#bar', { detail: 2 });
    expect(post.mock.calls).toEqual([[{ kind: 'drag' }], [{ kind: 'drag' }], [{ kind: 'zoom' }]]);
  });

  it('кнопки, ссылки, облачка, фон под облачком, правая кнопка и место ниже полосы окно не двигают', () => {
    announceTopBar(window);
    post.mockReset();
    for (const selector of ['button', 'svg', 'a', '.backdrop', '[role=dialog]']) press(`#bar ${selector}`);
    press('#bar', { button: 2 });
    press('#dim', { clientY: 40 });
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
