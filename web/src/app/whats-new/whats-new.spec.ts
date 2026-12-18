import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { EMPTY_STATE } from '@worklog/model';
import type { MigrationView } from '@worklog/model';
import type { Release } from '@worklog/whats-new';
import { RELEASES } from '@worklog/whats-new';
import { WhatsNew } from './whats-new';

// the first release, fixed: later releases do not change what these tests see
const SHOWN = RELEASES.slice(-1);

const OLDER: Release = {
  id: '2026-11-01',
  date: '2026-11-01',
  items: [{ title: 'Старое', subtitle: 'раньше', text: 'Было раньше.', icon: '★', tint: 'gray', image: 'whats-new/old.png', alt: 'старый кадр' }],
};

const MOVE: Release = {
  id: '2026-12-20',
  date: '2026-12-20',
  items: [
    {
      title: 'Программа',
      subtitle: 'без git',
      text: 'Можно перейти.',
      icon: '★',
      tint: 'blue',
      image: 'whats-new/move.png',
      alt: 'кадр',
      prompt: { clone: 'переведи worklog на программу', program: 'Вы уже в программе' },
    },
  ],
};

const MIGRATION = { method: 'GET', url: '/api/migration' };
const CLONE_VIEW: MigrationView = { mode: 'clone', clone: null, remind: false };

describe('WhatsNew', () => {
  let fixture: ComponentFixture<WhatsNew>;
  let http: HttpTestingController;
  let host: HTMLElement;

  /** the mode answer for the window; null leaves /api/migration unanswered */
  async function render(releases: readonly Release[], migration: MigrationView | null = CLONE_VIEW): Promise<void> {
    fixture = TestBed.createComponent(WhatsNew);
    fixture.componentRef.setInput('releases', releases);
    host = fixture.nativeElement;
    document.body.append(host);
    if (migration !== null) http.match(MIGRATION).forEach(request => request.flush(migration));
    await fixture.whenStable();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [WhatsNew], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    host.remove();
    http.verify();
    TestBed.resetTestingModule();
  });

  function text(element: Element | null): string {
    return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function shot(): HTMLImageElement {
    const image = host.querySelector('.wn__shot');
    if (!(image instanceof HTMLImageElement)) throw new Error('no picture');
    return image;
  }

  function part(selector: string): Element {
    const element = host.querySelector(selector);
    if (!element) throw new Error(`no ${selector}`);
    return element;
  }

  function expectSeen(): void {
    const request = http.expectOne({ method: 'PATCH', url: '/api/onboarding' });
    expect(request.request.body).toStrictEqual({ whatsNewSeen: RELEASES[0].id });
    request.flush({});
  }

  async function settle(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve));
    http.match({ method: 'GET', url: '/api/state' }).forEach(request => request.flush(EMPTY_STATE));
  }

  it('lists the items, shows the first one big and puts the focus on «Понятно»', async () => {
    await render(SHOWN);
    const items = Array.from(host.querySelectorAll('.wn__item'));
    expect(items.map(item => text(item.querySelector('.wn__item-title')))).toEqual(SHOWN[0].items.map(item => item.title));
    expect(items[0].classList).toContain('wn__item_on');
    expect(text(host.querySelector('.wn__date'))).toBe('Обновление 30 ноября');
    expect(shot().getAttribute('src')).toBe(SHOWN[0].items[0].image);
    expect(shot().alt).toBe(SHOWN[0].items[0].alt);
    expect(text(host.querySelector('.wn__count'))).toBe(`1 из ${SHOWN[0].items.length}`);
    expect(text(host.querySelector('.wn__title'))).toBe(SHOWN[0].items[0].title);
    expect(document.activeElement).toBe(host.querySelector('.wn__ok'));
  });

  it('a click and the arrow keys choose the item', async () => {
    await render(SHOWN);
    host.querySelectorAll<HTMLButtonElement>('.wn__item')[2].click();
    await fixture.whenStable();
    expect(shot().getAttribute('src')).toBe(SHOWN[0].items[2].image);

    const sheet = host.querySelector('.wn__sheet');
    const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    sheet?.dispatchEvent(down);
    await fixture.whenStable();
    expect(down.defaultPrevented).toBe(true);
    expect(text(host.querySelector('.wn__count'))).toBe(`4 из ${SHOWN[0].items.length}`);
    sheet?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    sheet?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await fixture.whenStable();
    expect(text(host.querySelector('.wn__count'))).toBe(`2 из ${SHOWN[0].items.length}`);
  });

  it('«Понятно», ✕ and a click outside close it and mark the releases seen', async () => {
    for (const selector of ['.wn__ok', '.wn__close', '.wn__backdrop']) {
      await render(SHOWN);
      host.querySelector<HTMLElement>(selector)?.click();
      expectSeen();
      await settle();
      host.remove();
    }
  });

  it('Escape closes it and stays inside the window', async () => {
    await render(SHOWN);
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    host.querySelector('.wn__sheet')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled();
    expectSeen();
    await settle();
  });

  it('holds the keyboard wherever the focus is: Escape and the arrows work, the window\'s shortcuts wait', async () => {
    await render(SHOWN);
    (document.activeElement instanceof HTMLElement ? document.activeElement : document.body).blur();
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await fixture.whenStable();
    expect(text(host.querySelector('.wn__count'))).toBe(`2 из ${SHOWN[0].items.length}`);
    const closeTab = new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', metaKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(closeTab);
    expect(closeTab.defaultPrevented).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.removeEventListener('keydown', outside);
    expect(outside).not.toHaveBeenCalled();
    expectSeen();
    await settle();
  });

  it('a tall picture stays inside its frame', async () => {
    await render(SHOWN);
    expect(getComputedStyle(shot()).maxHeight).toBe('290px');
  });

  it('a short picture leaves no empty frame under it', async () => {
    await render(SHOWN);
    expect(getComputedStyle(part('.wn__frame')).height).not.toBe('290px');
  });

  it('the button keeps its bottom space when the text scrolls', async () => {
    await render(SHOWN);
    expect(getComputedStyle(part('.wn__foot')).paddingBottom).toBe('20px');
  });

  it('several releases get a date over each', async () => {
    await render([...SHOWN, OLDER]);
    expect(Array.from(host.querySelectorAll('.wn__date_group')).map(text)).toEqual(['Обновление 30 ноября', 'Обновление 1 ноября']);
    expect(host.querySelectorAll('.wn__item')).toHaveLength(SHOWN[0].items.length + 1);
  });

  it('a single item has no list', async () => {
    await render([OLDER]);
    expect(host.querySelector('.wn__sheet')?.classList).toContain('wn__sheet_single');
    expect(host.querySelector('.wn__nav')).toBeNull();
    expect(text(host.querySelector('.wn__title'))).toBe('Старое');
  });

  describe('фраза для агента', () => {
    const phrase = (): string => text(host.querySelector('.wn__main .pr__text'));
    const programLine = (): Element | null => host.querySelector('.wn__program');

    it('в клоне показывает фразу с кнопкой «Скопировать»', async () => {
      await render([MOVE]);
      expect(phrase()).toBe('переведи worklog на программу');
      expect(text(host.querySelector('.wn__main .pr__copy'))).toBe('Скопировать');
      expect(programLine()).toBeNull();
    });

    it('в программе вместо фразы — «Вы уже в программе»', async () => {
      await render([MOVE], { mode: 'program', clone: null, remind: false });
      expect(host.querySelector('.wn__main wl-prompt')).toBeNull();
      expect(text(programLine())).toBe('Вы уже в программе');
    });

    it('пока режим неизвестен, нет ни фразы, ни строки, и без ответа сервера тоже', async () => {
      await render([MOVE], null);
      expect(host.querySelector('.wn__main wl-prompt')).toBeNull();
      expect(programLine()).toBeNull();
      http.expectOne(MIGRATION).flush({ error: 'нет' }, { status: 503, statusText: 'Unavailable' });
      await fixture.whenStable();
      expect(host.querySelector('.wn__main wl-prompt')).toBeNull();
      expect(programLine()).toBeNull();
    });

    it('фраза появляется, когда приходит ответ, что это клон', async () => {
      await render([MOVE], null);
      expect(host.querySelector('.wn__main wl-prompt')).toBeNull();
      http.expectOne(MIGRATION).flush(CLONE_VIEW);
      await new Promise(resolve => setTimeout(resolve));
      await fixture.whenStable();
      expect(phrase()).toBe('переведи worklog на программу');
      expect(programLine()).toBeNull();
    });

    it('у новинки без фразы её нет и в клоне', async () => {
      await render([OLDER]);
      expect(host.querySelector('.wn__main wl-prompt')).toBeNull();
      expect(programLine()).toBeNull();
    });
  });
});
