import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { Call, Colleague, WorklogState } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { CallNav } from '../core/call-nav';
import { WorklogStore } from '../core/worklog-store';
import { CallCard } from './call-card';
import { testCall } from './call.fixture';

const AT = '2026-11-01T09:00:00.000Z';
const OLEG: Colleague = { id: 'a2', name: 'Олег Смирнов', areas: [], createdAt: AT, updatedAt: AT };

const FULL = testCall({
  id: 'k1',
  title: 'Планёрка',
  startedAt: new Date(2026, 10, 27, 11, 10).toISOString(),
  durationMin: 114,
  participantIds: ['a2'],
  guests: ['Пётр'],
  attended: false,
  summary: 'обзор',
  forMe: ['поменять кэш'],
  promises: [{ id: 'p1', colleagueId: 'a2', text: 'схема' }],
  topics: [{ title: 'Склад', at: 406, text: 'остатки' }],
  outcomes: ['релиз в среду'],
  open: ['кто платит'],
  next: ['бюджет'],
  frames: [{ file: 'f1.jpg', at: 1030, caption: 'схема старта' }],
  recording: '/tmp/call.mov',
  transcriptChars: 30,
});

describe('CallCard', () => {
  let http: HttpTestingController;

  async function render(call: Call, state: Partial<WorklogState> = {}): Promise<HTMLElement> {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne('/api/state').flush({ ...EMPTY_STATE, colleagues: [OLEG], calls: [call], ...state });
    await loading;
    const fixture = TestBed.createComponent(CallCard);
    fixture.componentRef.setInput('call', call);
    document.body.append(fixture.nativeElement);
    await fixture.whenStable();
    return fixture.nativeElement;
  }

  function button(host: HTMLElement, text: string): HTMLButtonElement {
    const found = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text));
    if (found === undefined) throw new Error(`${text} not found`);
    return found;
  }

  function settle(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve));
  }

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
    document.body.replaceChildren();
  });

  it('шапка и блоки по порядку, пустые не показываются', async () => {
    const host = await render(FULL);
    expect(host.querySelector('.ccd__title')?.textContent).toBe('Планёрка');
    expect(host.querySelector('.ccd__when')?.textContent).toContain('1 ч 54 мин');
    expect(host.textContent).toContain('меня не было');
    expect(host.querySelector('.ccd__guest')?.textContent).toBe('Пётр');
    const heads = [...host.querySelectorAll('.ccd__block-title')].map(h => h.textContent?.trim());
    expect(heads).toEqual(['О чём говорили', 'Что касается меня', 'Обещали', 'Темы', 'Договорились', 'Не решили', 'На следующий раз']);
    const bare = await (async () => {
      TestBed.resetTestingModule();
      return render(testCall({ id: 'k2', guests: ['Пётр'], summary: 'коротко' }));
    })();
    expect([...bare.querySelectorAll('.ccd__block-title')].map(h => h.textContent?.trim())).toEqual(['О чём говорили']);
    expect(bare.querySelector('.ccd__tabs')).toBeNull();
    expect(bare.textContent).not.toContain('Прочитано');
  });

  it('«Прочитано» и галочка обещания', async () => {
    const host = await render(FULL);
    button(host, 'Прочитано').click();
    expect(http.expectOne({ method: 'POST', url: '/api/calls/k1/read' }).request.body).toEqual({ read: true });
    host.querySelector<HTMLInputElement>('.ccd__promise input')?.click();
    expect(http.expectOne({ method: 'POST', url: '/api/calls/k1/promises/p1' }).request.body).toEqual({ done: true });
  });

  it('таймкод темы открывает расшифровку и подсвечивает строку', async () => {
    const host = await render(FULL);
    button(host, '06:46').click();
    http.expectOne({ method: 'GET', url: '/api/calls/k1' }).flush({ ...FULL, transcript: '[00:00:01] привет\n[00:06:40] про склад\n[00:07:10] дальше' });
    await settle();
    TestBed.tick();
    expect(host.querySelector('.ccd__tab_on')?.textContent).toContain('Расшифровка');
    expect(host.querySelector('.ccd__line_on')?.textContent).toContain('про склад');
  });

  it('таймкод при расшифровке без времени открывает вкладку без ошибки', async () => {
    const host = await render(FULL);
    button(host, '06:46').click();
    http.expectOne({ method: 'GET', url: '/api/calls/k1' }).flush({ ...FULL, transcript: 'просто текст' });
    await settle();
    TestBed.tick();
    expect(host.querySelector('.ccd__tab_on')?.textContent).toContain('Расшифровка');
    expect(host.querySelector('.ccd__line')?.textContent).toContain('просто текст');
  });

  it('«▶ Запись»: ответ сервера показывается под кнопками', async () => {
    const host = await render(FULL);
    button(host, 'Запись').click();
    http.expectOne({ method: 'POST', url: '/api/calls/k1/recording' }).flush({ error: 'Файл записи не найден: /tmp/call.mov' }, { status: 404, statusText: 'Not Found' });
    await settle();
    TestBed.tick();
    expect(host.querySelector('.ccd__error')?.textContent).toContain('Файл записи не найден: /tmp/call.mov');
  });

  it('серия: «← прошлый» открывает соседний созвон', async () => {
    const prev = testCall({ id: 'k0', title: 'планёрка', startedAt: new Date(2026, 10, 20, 11, 10).toISOString(), guests: ['Пётр'] });
    const host = await render(FULL, { calls: [prev, FULL] });
    button(host, 'прошлый').click();
    expect(TestBed.inject(CallNav).selected()).toBe('k0');
  });

  it('кадр открывается крупно, Esc закрывает', async () => {
    const host = await render(FULL);
    button(host, 'Кадры').click();
    TestBed.tick();
    const thumb = host.querySelector<HTMLImageElement>('.ccd__frame img');
    expect(thumb?.getAttribute('src')).toBe('/api/call-frame?call=k1&file=f1.jpg');
    host.querySelector<HTMLButtonElement>('.ccd__frame')?.click();
    TestBed.tick();
    expect(host.querySelector('.wl-frame-viewer')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    TestBed.tick();
    expect(host.querySelector('.wl-frame-viewer')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('.ccd__frame'));
  });

  function field<T extends HTMLElement>(host: HTMLElement, label: string, type: new () => T): T {
    const found = host.querySelector(`[aria-label="${label}"]`);
    if (!(found instanceof type)) throw new Error(`${label} not found`);
    return found;
  }

  async function editing(call: Call, state: Partial<WorklogState> = {}): Promise<HTMLElement> {
    const host = await render(call, state);
    button(host, 'Править').click();
    TestBed.tick();
    return host;
  }

  it('правка: только изменённые поля уходят одним PATCH', async () => {
    const host = await editing(FULL);
    field(host, 'Название', HTMLInputElement).value = 'Планёрка склада';
    field(host, 'Темы', HTMLTextAreaElement).value = '[06:46] Склад — остатки\n[10:00] Касса';
    button(host, 'Сохранить').click();
    const patch = http.expectOne({ method: 'PATCH', url: '/api/calls/k1' });
    expect(patch.request.body).toEqual({ title: 'Планёрка склада', topics: [{ title: 'Склад', at: 406, text: 'остатки' }, { title: 'Касса', at: 600, text: '' }] });
  });

  it('правка: обещание коллеги показано как @Имя и без изменений не шлётся', async () => {
    const renamed = { ...OLEG, name: 'Олег Смирнов-Лебедев' };
    const host = await editing(FULL, { colleagues: [renamed] });
    expect(field(host, 'Обещали', HTMLTextAreaElement).value).toBe('@Олег Смирнов-Лебедев: схема');
    button(host, 'Сохранить').click();
    http.expectNone({ method: 'PATCH' });
    TestBed.tick();
    expect(host.querySelector('[aria-label="Обещали"]')).toBeNull();
  });

  it('правка: неразборчивая тема — подсказка с форматом, запроса нет', async () => {
    const host = await editing(FULL);
    field(host, 'Темы', HTMLTextAreaElement).value = '[7:99] X';
    button(host, 'Сохранить').click();
    http.expectNone({ method: 'PATCH' });
    TestBed.tick();
    expect(host.querySelector('.ccd__edit-error')?.textContent).toContain('[мм:сс] Заголовок — текст');
  });

  it('правка: Esc без запроса, снятая «меня не было» шлёт attended', async () => {
    const host = await editing(FULL);
    field(host, 'Название', HTMLInputElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    TestBed.tick();
    http.expectNone({ method: 'PATCH' });
    expect(host.querySelector('[aria-label="Название"]')).toBeNull();
    button(host, 'Править').click();
    TestBed.tick();
    field(host, 'Меня не было', HTMLInputElement).click();
    button(host, 'Сохранить').click();
    expect(http.expectOne({ method: 'PATCH', url: '/api/calls/k1' }).request.body).toEqual({ attended: true });
  });

  it('без расшифровки таймкод темы — просто текст', async () => {
    const host = await render(testCall({ id: 'k3', guests: ['Пётр'], topics: [{ title: 'Склад', at: 420, text: '' }] }));
    expect([...host.querySelectorAll('button')].some(b => b.textContent?.includes('07:00'))).toBe(false);
    expect(host.querySelector('.ccd__topic-head')?.textContent).toContain('07:00');
  });

  it('по расшифровке без таймкодов строка не подсвечивается', async () => {
    const host = await render(FULL);
    button(host, '06:46').click();
    http.expectOne({ method: 'GET', url: '/api/calls/k1' }).flush({ ...FULL, transcript: 'просто текст' });
    await settle();
    TestBed.tick();
    expect(host.querySelector('.ccd__line_on')).toBeNull();
  });

  it('клик по имени и тексту обещания галочку не ставит', async () => {
    const host = await render(FULL);
    host.querySelector<HTMLElement>('.ccd__promise-text')?.click();
    host.querySelector<HTMLElement>('.ccd__promise .wl-mention')?.click();
    http.expectNone({ method: 'POST', url: '/api/calls/k1/promises/p1' });
    expect(host.querySelector('.ccd__promise input')?.getAttribute('aria-label')).toBe('Выполнено: схема');
  });

  it('таймкод, нажатый во время загрузки расшифровки, подсвечивает строку после ответа', async () => {
    const host = await render(FULL);
    button(host, 'Расшифровка').click();
    TestBed.tick();
    button(host, 'Конспект').click();
    TestBed.tick();
    button(host, '06:46').click();
    http.expectOne({ method: 'GET', url: '/api/calls/k1' }).flush({ ...FULL, transcript: '[00:00:01] привет\n[00:06:40] про склад' });
    await settle();
    TestBed.tick();
    expect(host.querySelector('.ccd__line_on')?.textContent).toContain('про склад');
  });

  it('при правке вкладок нет', async () => {
    const host = await editing(FULL);
    expect(host.querySelector('.ccd__tabs')).toBeNull();
  });

  it('правка: ответ 400 оставляет форму с набранным и текстом ошибки', async () => {
    const host = await editing(FULL);
    field(host, 'Название', HTMLInputElement).value = 'Новое имя';
    button(host, 'Сохранить').click();
    TestBed.tick();
    expect(button(host, 'Сохранить').disabled).toBe(true);
    http.expectOne({ method: 'PATCH', url: '/api/calls/k1' }).flush({ error: 'Название слишком длинное' }, { status: 400, statusText: 'Bad Request' });
    await settle();
    http.expectOne('/api/state').flush({ ...EMPTY_STATE, colleagues: [OLEG], calls: [FULL] });
    await settle();
    TestBed.tick();
    expect(field(host, 'Название', HTMLInputElement).value).toBe('Новое имя');
    expect(host.querySelector('.ccd__edit-error')?.textContent).toContain('Название слишком длинное');
    expect(TestBed.inject(WorklogStore).actionError()).toBeNull();
    expect(button(host, 'Сохранить').disabled).toBe(false);
    button(host, 'Сохранить').click();
    http.expectOne({ method: 'PATCH', url: '/api/calls/k1' }).flush({ ...FULL, title: 'Новое имя' });
    await settle();
    http.expectOne('/api/state').flush({ ...EMPTY_STATE, colleagues: [OLEG], calls: [{ ...FULL, title: 'Новое имя' }] });
    await settle();
    TestBed.tick();
    expect(host.querySelector('[aria-label="Название"]')).toBeNull();
  });

  it('вкладки связаны со своим содержимым', async () => {
    const host = await render(FULL);
    const on = host.querySelector('.ccd__tab_on');
    const panel = host.querySelector('[role="tabpanel"]');
    expect(on?.getAttribute('aria-controls')).toBe(panel?.id);
    expect(panel?.getAttribute('aria-labelledby')).toBe(on?.id);
  });

  it('расшифровка из обрывков показывается абзацами, таймкод подсвечивает абзац', async () => {
    const host = await render(FULL);
    button(host, '06:46').click();
    http.expectOne({ method: 'GET', url: '/api/calls/k1' }).flush({ ...FULL, transcript: '[00:06:40] Про склад,\n[00:06:45] то есть остатки.\n[00:07:30] Дальше' });
    await settle();
    TestBed.tick();
    expect([...host.querySelectorAll('.ccd__line-text')].map(l => l.textContent)).toEqual(['Про склад, то есть остатки.', 'Дальше']);
    expect(host.querySelector('.ccd__line_on')?.textContent).toContain('то есть остатки');
  });

  it('реплики с именем говорящего', async () => {
    const host = await render(FULL);
    button(host, 'Расшифровка').click();
    http.expectOne({ method: 'GET', url: '/api/calls/k1' }).flush({ ...FULL, transcript: '[00:00:02] Олег Смирнов: Начнём.\n[00:00:09] Пётр Волков: Да.' });
    await settle();
    TestBed.tick();
    expect([...host.querySelectorAll('.ccd__line-speaker')].map(s => s.textContent?.trim())).toEqual(['Олег Смирнов', 'Пётр Волков']);
    expect(host.querySelector('.ccd__line-text')?.textContent).toBe('Начнём.');
  });

  it('без вкладок нет и tabpanel', async () => {
    const host = await render(testCall({ id: 'k2', guests: ['Пётр'], summary: 'коротко' }));
    expect(host.querySelector('[role="tabpanel"]')).toBeNull();
  });
});
