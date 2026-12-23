import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { TabsStore } from '../core/tabs-store';
import { PaletteStore } from '../palette/palette-store';
import { Tour } from '../onboarding/tour';
import { UpdateStore } from '../update/update-store';
import { WhatsNewStore } from '../whats-new/whats-new-store';
import { TopBar } from './top-bar';

describe('TopBar', () => {
  let fixture: ComponentFixture<TopBar>;
  let http: HttpTestingController;
  let host: HTMLElement;
  let tabs: TabsStore;

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({ imports: [TopBar], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    tabs = TestBed.inject(TabsStore);
    fixture = TestBed.createComponent(TopBar);
    host = fixture.nativeElement;
    document.body.append(host);
    await fixture.whenStable();
  });

  afterEach(() => {
    vi.useRealTimers();
    host.remove();
    localStorage.clear();
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  function button(label: string): HTMLButtonElement {
    const found = host.querySelector(`button[aria-label="${label}"]`);
    if (!(found instanceof HTMLButtonElement)) throw new Error(`${label} not found`);
    return found;
  }

  function menu(): string[] {
    return Array.from(host.querySelectorAll('.cm__item')).map(item => item.textContent?.trim() ?? '');
  }

  // as the mouse does it: the press comes before the click
  function press(element: HTMLElement): void {
    element.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    element.click();
    fixture.detectChanges();
  }

  function pick(label: string): void {
    press(button('Справка'));
    const item = Array.from(host.querySelectorAll<HTMLElement>('.cm__item')).find(element => element.textContent?.trim() === label);
    if (item === undefined) throw new Error(`${label} not found`);
    press(item);
  }

  async function allowUpdates(): Promise<void> {
    const loading = TestBed.inject(UpdateStore).load();
    http.expectOne({ method: 'GET', url: '/api/update' }).flush({ check: 'none', version: 'aaa111', run: null });
    await loading;
    fixture.detectChanges();
  }

  it('кнопка панели скрывает и показывает её', () => {
    press(button('Скрыть боковую панель'));
    expect(tabs.sidebarHidden()).toBe(true);
    press(button('Показать боковую панель'));
    expect(tabs.sidebarHidden()).toBe(false);
  });

  it('«Интеграции» и «Настройки» открывают свои вкладки', () => {
    press(button('Интеграции'));
    expect(tabs.layout().active).toBe('integrations');
    press(button('Настройки'));
    expect(tabs.layout().active).toBe('settings');
  });

  it('значок подсвечен, пока его вкладка на экране, в любой из двух панелей', () => {
    const lit = (): boolean => button('Настройки').classList.contains('tp__btn_on');
    expect(lit()).toBe(false);

    tabs.openTab('settings');
    fixture.detectChanges();
    expect(lit()).toBe(true);
    tabs.openTab('board');
    fixture.detectChanges();
    expect(lit()).toBe(false);

    tabs.splitRight('settings');
    fixture.detectChanges();
    expect(tabs.layout().split).toBe('settings');
    expect(lit()).toBe(true);
  });

  it('проверка обновлений есть в меню справки, только когда она доступна', async () => {
    press(button('Справка'));
    expect(menu()).toEqual(['Что нового', 'Как пользоваться']);
    await allowUpdates();
    expect(menu()).toEqual(['Что нового', 'Как пользоваться', 'Проверить обновления']);
  });

  it('повторный клик по справке закрывает меню', () => {
    press(button('Справка'));
    expect(button('Справка').getAttribute('aria-expanded')).toBe('true');
    press(button('Справка'));
    expect(menu()).toEqual([]);
    press(button('Справка'));
    expect(menu()).not.toEqual([]);
  });

  it('«Что нового» открывает окно с выпусками и закрывает меню', () => {
    const open = vi.spyOn(TestBed.inject(WhatsNewStore), 'open').mockImplementation(() => undefined);
    pick('Что нового');
    expect(open).toHaveBeenCalledOnce();
    expect(menu()).toEqual([]);
  });

  it('«Как пользоваться» запускает экскурсию и больше ничего не меняет', () => {
    const start = vi.spyOn(TestBed.inject(Tour), 'start').mockImplementation(() => undefined);
    pick('Как пользоваться');
    expect(start).toHaveBeenCalledOnce();
    http.expectNone({ method: 'PATCH', url: '/api/onboarding' });
  });

  it('«Проверить обновления» показывает ход и итог на две секунды', async () => {
    await allowUpdates();
    vi.useFakeTimers();
    const note = (): string => host.querySelector('.tp__note[role="status"]')?.textContent?.trim() ?? '';
    const answers = [
      ['none', 'none', 'Новой версии нет'],
      ['unreachable', 'none', 'Не удалось проверить'],
      ['available', 'available', 'Есть новая версия'],
    ] as const;
    for (const [result, found, text] of answers) {
      pick('Проверить обновления');
      expect(note()).toBe('Проверяю…');
      http.expectOne({ method: 'POST', url: '/api/update/check' }).flush({ result, status: { check: found, version: 'aaa111', run: null } });
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(note()).toBe(text);

      await vi.advanceTimersByTimeAsync(2_000);
      fixture.detectChanges();
      expect(note()).toBe('');
    }
  });

  it('за полосу и её пустой промежуток окно перетаскивается', () => {
    expect(host.hasAttribute('data-window-drag')).toBe(true);
    expect(host.querySelector('.tp__spacer')?.hasAttribute('data-window-drag')).toBe(true);
    expect(host.querySelector('button[data-window-drag]')).toBeNull();
  });

  it('кнопка поиска открывает палитру и на две секунды показывает итог', () => {
    vi.useFakeTimers();
    const palette = TestBed.inject(PaletteStore);
    press(button('Найти или сделать'));
    expect(palette.open()).toBe(true);
    palette.close();
    palette.say('Дело добавлено');
    fixture.detectChanges();
    expect(button('Найти или сделать').textContent).toContain('Дело добавлено');
    vi.advanceTimersByTime(2_000);
    fixture.detectChanges();
    expect(button('Найти или сделать').textContent).toContain('Найти или сделать…');
  });

  it('меню справки закрывается, когда открывается палитра', () => {
    press(button('Справка'));
    expect(menu()).not.toEqual([]);
    TestBed.inject(PaletteStore).toggle();
    fixture.detectChanges();
    TestBed.tick();
    fixture.detectChanges();
    expect(menu()).toEqual([]);
  });

  it('итог палитры не прячется в тесноте и не заперт в кнопке', () => {
    TestBed.inject(PaletteStore).say('Дело добавлено');
    fixture.detectChanges();
    expect(button('Найти или сделать').classList.contains('tp__find_note')).toBe(true);
    const status = Array.from(host.querySelectorAll('[role="status"]')).find(element => element.textContent?.includes('Дело добавлено'));
    expect(status).toBeDefined();
    expect(status?.closest('button')).toBeNull();
  });

  it('Esc в меню справки возвращает фокус на её кнопку', () => {
    button('Справка').focus();
    press(button('Справка'));
    TestBed.tick();
    expect(document.activeElement?.classList.contains('cm__menu')).toBe(true);
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(menu()).toEqual([]);
    expect(document.activeElement).toBe(button('Справка'));
  });
});
