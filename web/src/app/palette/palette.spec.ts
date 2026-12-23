import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { Direction, Todo, WorklogState } from '@worklog/model';
import { EMPTY_STATE, ticketFromKey } from '@worklog/model';
import { TEST_PROFILE } from '@worklog/test-profile';
import { testCall } from '../calls/call.fixture';
import { CallNav } from '../core/call-nav';
import { ColleagueNav } from '../core/colleague-nav';
import { Reveal } from '../core/reveal';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { WhatsNewStore } from '../whats-new/whats-new-store';
import { Palette } from './palette';
import { FocusStore } from '../focus/focus-store';
import { PaletteEntries } from './palette-entries';
import { PaletteStore } from './palette-store';

const AT = '2026-11-01T09:00:00.000Z';
const NOW = new Date(2026, 10, 5, 15, 0);

function direction(id: string, title: string, fields: Partial<Direction> = {}): Direction {
  return { id, title, status: 'in_progress', tickets: [], links: [], events: [], order: 0, createdAt: AT, updatedAt: AT, ...fields };
}

function todo(id: string, text: string, fields: Partial<Todo> = {}): Todo {
  return { id, text, done: false, createdAt: AT, ...fields };
}

const STATE: WorklogState = {
  ...EMPTY_STATE,
  directions: [
    direction('map', 'Карта пунктов', { tickets: [ticketFromKey('APP-101', TEST_PROFILE)], links: [{ title: 'Макет витрины', url: 'https://design.test/1', kind: 'other' }] }),
    direction('stock', 'Склад', { events: [{ id: 'e1', at: AT, text: 'Привезли гирлянды', source: 'manual', kind: 'note' }] }),
  ],
  todos: [
    todo('t1', 'Полить фикус'),
    todo('t2', 'Отдать пропуск', { done: true, doneAt: new Date(2026, 9, 1, 12).toISOString() }),
    ...Array.from({ length: 8 }, (_, i) => todo(`r${i}`, `Отчёт ${i + 1}`)),
  ],
  linkGroups: [{ id: 'g', title: 'Каждый день', links: [{ title: 'Почта', url: 'https://mail.test/' }] }],
  notes: [{ id: 'n1', title: 'Сборка', body: 'Кэш лежит рядом', directionIds: [], files: [], urls: [], createdAt: AT, updatedAt: AT }],
  colleagues: [{ id: 'c1', name: 'Олег Смирнов', position: 'Бэкенд', areas: [], createdAt: AT, updatedAt: AT }],
  calls: [testCall({ id: 'k1', title: 'Планёрка', transcriptChars: 100 })],
};

describe('Palette', () => {
  let fixture: ComponentFixture<Palette>;
  let http: HttpTestingController;
  let host: HTMLElement;
  let palette: PaletteStore;

  async function load(state: WorklogState): Promise<void> {
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state);
    await loading;
  }

  beforeEach(async () => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(NOW);
    TestBed.configureTestingModule({ imports: [Palette], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    await load(STATE);
    palette = TestBed.inject(PaletteStore);
    palette.toggle();
    fixture = TestBed.createComponent(Palette);
    host = fixture.nativeElement;
    document.body.append(host);
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    host.remove();
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  function field(): HTMLInputElement {
    const input = host.querySelector('input');
    if (input === null) throw new Error('нет поля');
    return input;
  }

  function type(text: string): void {
    field().value = text;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  }

  function press(key: string): void {
    field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    fixture.detectChanges();
  }

  const clean = (element: Element | null | undefined): string => element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const titles = (): string[] => Array.from(host.querySelectorAll('.pl__title')).map(clean);
  const selected = (): string => clean(host.querySelector('[aria-selected="true"] .pl__title'));
  const error = (): string => clean(host.querySelector('.pl__error'));

  /** the pause after typing passes and the server answers */
  async function answer(hits: { id: string; snippet: string }[] | null): Promise<void> {
    await vi.advanceTimersByTimeAsync(250);
    const request = http.expectOne(r => r.url === '/api/call-search');
    if (hits === null) request.flush({ error: 'нет связи' }, { status: 500, statusText: 'Error' });
    else request.flush(hits);
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  }

  async function settle(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
    for (const request of http.match({ method: 'GET', url: '/api/state' })) request.flush(STATE);
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  }

  const layout = (): (string | null)[] => {
    const { active, split } = TestBed.inject(TabsStore).layout();
    return [active, split];
  };

  it('поле сразу в фокусе, пустая палитра показывает действия', () => {
    expect(document.activeElement).toBe(field());
    expect(titles()).toEqual(['Настройки', 'Интеграции', 'Что нового', 'Как пользоваться', 'Скрыть боковую панель']);
  });

  it('направление по номеру задачи и по ссылке внутри', () => {
    type('app-101');
    expect(selected()).toBe('Карта пунктов');
    type('витрин');
    expect(clean(host.querySelector('[aria-selected="true"] .pl__snippet'))).toBe('Макет витрины');
    press('Enter');
    expect(layout()).toContain('direction:map');
    expect(palette.open()).toBe(false);
  });

  it('раздел, дело, старое дело, заметка, коллега, созвон, событие ведут на свои места', () => {
    const reveal = TestBed.inject(Reveal);
    const go = (text: string): void => {
      if (!palette.open()) palette.toggle();
      type(text);
      press('Enter');
      expect(palette.open()).toBe(false);
    };
    go('знания');
    expect(layout()).toContain('knowledge');
    go('фикус');
    expect(reveal.target()).toEqual({ kind: 'todo', value: 't1' });
    expect(layout()).toContain('todos');
    go('пропуск');
    expect(reveal.target()).toEqual({ kind: 'history', value: 'Отдать пропуск' });
    expect(layout()).toContain('history');
    go('кэш');
    expect(reveal.target()).toEqual({ kind: 'note', value: 'n1' });
    go('бэкенд олег');
    expect(TestBed.inject(ColleagueNav).selected()).toBe('c1');
    go('планерка');
    expect(TestBed.inject(CallNav).selected()).toBe('k1');
    go('гирлянды');
    expect(layout()).toContain('direction:stock');
  });

  it('старое дело учебного примера ведёт в его направление: в «Истории» примера нет', async () => {
    await load({
      ...STATE,
      directions: [...STATE.directions, direction('ex', 'Учебное', { example: true })],
      todos: [todo('x', 'Попробовать галочку', { directionId: 'ex', done: true, doneAt: AT })],
    });
    vi.setSystemTime(new Date(2026, 11, 1));
    type('галочку');
    press('Enter');
    expect(layout()).toContain('direction:ex');
    expect(TestBed.inject(Reveal).target()).toBeNull();
  });

  it('идущий помидор не пересчитывает палитру каждую секунду', async () => {
    const focus = { current: { todoId: 't1', phase: 'focus' as const, round: 1, endsAt: new Date(NOW.getTime() + 600_000).toISOString() }, today: 0, day: '2026-11-05', counts: {} };
    await load({ ...STATE, focus });
    const entries = TestBed.inject(PaletteEntries);
    const store = TestBed.inject(FocusStore);
    TestBed.tick();
    const before = entries.all();
    expect(entries.actions().at(0)?.title).toBe('Помидор: пауза');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.view()?.leftMs).toBe(595_000);
    expect(entries.all()).toBe(before);
  });

  it('ссылка панели открывается щелчком по ссылке, как из панели', () => {
    const clicked: string[] = [];
    const listen = (event: Event): void => {
      if (event.target instanceof HTMLAnchorElement) clicked.push(`${event.target.href} ${event.target.target} ${event.target.rel}`);
      event.preventDefault();
    };
    document.addEventListener('click', listen);
    type('почта');
    press('Enter');
    document.removeEventListener('click', listen);
    expect(clicked).toEqual(['https://mail.test/ _blank noopener']);
  });

  it('стрелки ходят по кругу, Esc закрывает', () => {
    type('фикус');
    expect(titles()).toEqual(['Полить фикус', 'Новое дело «фикус»', 'Новое направление «фикус»']);
    press('ArrowUp');
    expect(selected()).toBe('Новое направление «фикус»');
    press('ArrowDown');
    expect(selected()).toBe('Полить фикус');
    press('Escape');
    expect(palette.open()).toBe(false);
  });

  it('мышь выделяет, только когда сдвинулась: после прокрутки WebKit шлёт движение с прежним местом', () => {
    type('фикус');
    const move = (index: number, clientY: number): void => {
      host.querySelectorAll('.pl__row')[index].dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY }));
      fixture.detectChanges();
    };
    move(1, 90);
    expect(selected()).toBe('Полить фикус');
    move(2, 90);
    expect(selected()).toBe('Полить фикус');
    move(1, 91);
    expect(selected()).toBe('Новое дело «фикус»');
    press('ArrowUp');
    move(2, 91);
    expect(selected()).toBe('Полить фикус');
  });

  it('новая буква возвращает список к началу', () => {
    type('отч');
    const list = host.querySelector('.pl__list');
    if (list === null) throw new Error('нет списка');
    list.scrollTop = 200;
    type('отче');
    expect(list.scrollTop).toBe(0);
  });

  it('в группе пять строк, «ещё N» раскрывает остальные на месте', () => {
    type('отчет');
    expect(titles()).toHaveLength(1 + 5 + 1 + 2);
    expect(titles()[6]).toBe('ещё 2');
    for (let i = 0; i < 6; i++) press('ArrowDown');
    expect(selected()).toBe('ещё 2');
    press('Enter');
    expect(palette.open()).toBe(true);
    expect(titles()).not.toContain('ещё 2');
    expect(selected()).toBe(titles()[6]);
  });

  it('действие запускается по названию', () => {
    type('боков');
    press('Enter');
    expect(TestBed.inject(TabsStore).sidebarHidden()).toBe(true);
    palette.toggle();
    type('что нового');
    press('Enter');
    expect(TestBed.inject(WhatsNewStore).shown()).not.toBeNull();
  });

  it('помидор: только то, что сейчас возможно', async () => {
    const focus = { current: { todoId: 't1', phase: 'focus' as const, round: 1, endsAt: new Date(NOW.getTime() + 600_000).toISOString() }, today: 0, day: '2026-11-05', counts: {} };
    await load({ ...STATE, focus });
    type('помидор');
    expect(titles()[0]).toBe('Помидор: пауза');
    press('Enter');
    http.expectOne(r => r.method === 'POST' && r.url.startsWith('/api/focus')).flush({});
  });

  it('новое дело: распознанное видно, экран прежний, итог на кнопке', async () => {
    const before = layout();
    type('Купить молоко завтра');
    await answer([]);
    expect(selected()).toBe('Новое дело «Купить молоко»');
    expect(clean(host.querySelector('[aria-selected="true"] .pl__meta'))).toContain('завтра');
    press('Enter');
    press('Enter');
    const request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toEqual({ text: 'Купить молоко', due: '2026-11-06', onDay: true });
    request.flush({});
    await settle();
    expect(palette.open()).toBe(false);
    expect(palette.note()).toBe('Дело добавлено');
    expect(layout()).toEqual(before);
  });

  it('новое направление с задачами из текста открывается', async () => {
    type('Переезд APP-7');
    press('ArrowDown');
    expect(selected()).toBe('Новое направление «Переезд APP-7»');
    press('Enter');
    const request = http.expectOne({ method: 'POST', url: '/api/directions' });
    expect(request.request.body).toEqual({ title: 'Переезд APP-7', tickets: ['APP-7'] });
    request.flush(direction('new', 'Переезд APP-7'));
    await settle();
    expect(layout()).toContain('direction:new');
  });

  it('не удалось: палитра открыта, текст цел, причина под полем, а не в полосе ошибок', async () => {
    type('Купить молоко');
    await answer([]);
    press('Enter');
    http.expectOne({ method: 'POST', url: '/api/todos' }).flush({ error: 'Диск полон' }, { status: 500, statusText: 'Error' });
    await settle();
    expect(palette.open()).toBe(true);
    expect(field().value).toBe('Купить молоко');
    expect(error()).toBe('Диск полон');
    expect(TestBed.inject(WorklogStore).actionError()).toBeNull();
    type('Купить молоко 2');
    expect(error()).toBe('');
  });

  describe('ничего не нашлось, расшифровки ещё ищутся', () => {
    it('Enter ждёт: нашёлся созвон — выделен, дело не создано', async () => {
      type('самовар');
      press('Enter');
      http.expectNone({ method: 'POST', url: '/api/todos' });
      await answer([{ id: 'k1', snippet: '…про самовар…' }]);
      expect(selected()).toBe('Планёрка');
      expect(palette.open()).toBe(true);
      http.expectNone({ method: 'POST', url: '/api/todos' });
    });

    it('Enter ждёт: пусто или ошибка — дело создаётся', async () => {
      for (const hits of [[], null]) {
        type('самовар');
        press('Enter');
        await answer(hits);
        http.expectOne({ method: 'POST', url: '/api/todos' }).flush({ error: 'нет' }, { status: 500, statusText: 'Error' });
        await settle();
      }
    });

    it('строка выбрана самим человеком — дело создаётся сразу', () => {
      type('самовар');
      press('ArrowDown');
      press('ArrowUp');
      press('Enter');
      http.expectOne({ method: 'POST', url: '/api/todos' });
    });

    it('новая буква отменяет ожидание', async () => {
      type('самовар');
      press('Enter');
      type('самовары');
      await answer([]);
      http.expectNone({ method: 'POST', url: '/api/todos' });
    });
  });

  it('поздний ответ на прежний запрос не попадает в новый, ошибка — тихая строка', async () => {
    type('самовар');
    await vi.advanceTimersByTimeAsync(250);
    const old = http.expectOne(r => r.url === '/api/call-search');
    type('фикус');
    old.flush([{ id: 'k1', snippet: 'про самовар' }]);
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(titles()).not.toContain('Планёрка');
    await answer(null);
    expect(host.textContent).toContain('Не удалось поискать в расшифровках');
    expect(selected()).toBe('Полить фикус');
  });

  it('данные обновились: выделение держится за строку, исчезла — первая', async () => {
    type('отчет');
    press('ArrowDown');
    const kept = selected();
    await load({ ...STATE, todos: [todo('z', 'Отчёт свежий', { createdAt: '2026-11-04T09:00:00.000Z' }), ...STATE.todos] });
    fixture.detectChanges();
    expect(titles()[0]).toBe('Отчёт свежий');
    expect(selected()).toBe(kept);
    await load({ ...STATE, todos: [todo('z', 'Отчёт свежий')] });
    fixture.detectChanges();
    expect(selected()).toBe('Отчёт свежий');
  });
});
