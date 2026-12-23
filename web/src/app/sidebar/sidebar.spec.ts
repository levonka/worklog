import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { testCall } from '../calls/call.fixture';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { Todo, WorklogState } from '@worklog/model';
import { TabsStore } from '../core/tabs-store';
import { ChatDirectsStore } from '../core/chat-directs';
import { WorklogStore } from '../core/worklog-store';
import { Tour } from '../onboarding/tour';
import { WhatsNewStore } from '../whats-new/whats-new-store';
import { UpdateStore } from '../update/update-store';
import { ICON_COLORS, Sidebar } from './sidebar';

const STATE: WorklogState = {
  directions: [],
  todos: [],
  repeats: [],
  linkGroups: [
    { id: 'g1', title: 'Каждый день', links: [{ title: 'Почта', url: 'https://mail.test' }, { title: 'почтовый ящик', url: 'https://box.test' }] },
    { id: 'g2', title: 'Разработка', links: [{ title: 'Jenkins', url: 'https://ci.test' }] },
  ],
  notes: [],
  runs: [],
  colleagues: [],
  calls: [],
  agreements: [],
};

describe('Sidebar', () => {
  let fixture: ComponentFixture<Sidebar>;
  let http: HttpTestingController;
  let host: HTMLElement;

  beforeEach(async () => {
    localStorage.clear();
    TestBed.configureTestingModule({ imports: [Sidebar], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(STATE);
    await loading;
    fixture = TestBed.createComponent(Sidebar);
    host = fixture.nativeElement;
    await fixture.whenStable();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.querySelectorAll('.wl-tooltip').forEach(tip => tip.remove());
    localStorage.clear();
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  function query<T extends Element>(selector: string, type: new () => T): T {
    const element = host.querySelector(selector);
    if (!(element instanceof type)) throw new Error(`${selector} not found`);
    return element;
  }

  function tipOver(element: Element): string | null {
    element.dispatchEvent(new MouseEvent('mouseenter'));
    const tip = document.body.querySelector('.wl-tooltip')?.textContent ?? null;
    element.dispatchEvent(new MouseEvent('mouseleave'));
    return tip;
  }

  function settle(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve));
  }

  function texts(selector: string): string[] {
    return Array.from(host.querySelectorAll(selector)).map(node => node.textContent?.trim() ?? '');
  }

  // under fake timers: the answers settle, then the view follows
  async function render(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  }

  // every write is followed by a state refresh
  async function answerRefresh(): Promise<void> {
    await settle();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(STATE);
    await settle();
  }

  function press(input: HTMLInputElement, key: string): void {
    input.dispatchEvent(new KeyboardEvent('keydown', { key }));
  }

  it('нигде в боковой панели нет системных подсказок title', () => {
    expect(host.querySelectorAll('[title]').length).toBe(0);
  });

  it('подсказки ссылки наши: адрес, а в узкой панели название', async () => {
    const mail = query('.sb__link-anchor', HTMLAnchorElement);
    expect(tipOver(mail)).toBe('https://mail.test');

    TestBed.inject(TabsStore).setSidebarWidth(40);
    await fixture.whenStable();
    expect(tipOver(query('.sb__link-anchor', HTMLAnchorElement))).toBe('Почта');
  });

  it('в узкой панели у ссылки с описанием подсказка — название и описание', async () => {
    const described: WorklogState = { ...STATE, linkGroups: [{ id: 'g1', title: 'Корпоративное', links: [{ title: 'КЭДО', url: 'https://ks.test/', description: 'Кадровые документы' }] }] };
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(described);
    await loading;
    TestBed.inject(TabsStore).setSidebarWidth(40);
    await fixture.whenStable();
    expect(tipOver(query('.sb__link-anchor', HTMLAnchorElement))).toBe('КЭДО — Кадровые документы');
  });

  it('пункты меню получают подсказку только в узкой панели', async () => {
    const item = query('.sb__item', HTMLButtonElement);
    expect(tipOver(item)).toBeNull();

    TestBed.inject(TabsStore).setSidebarWidth(40);
    await fixture.whenStable();
    expect(tipOver(query('.sb__item', HTMLButtonElement))).toBe('Дела');
  });

  it('ширина панели — из хранилища, а предельно узкая переходит в режим значков', async () => {
    const tabs = TestBed.inject(TabsStore);
    expect(host.style.width).toBe('210px');
    expect(host.classList.contains('wl-sidebar_compact')).toBe(false);

    tabs.setSidebarWidth(300);
    await fixture.whenStable();
    expect(host.style.width).toBe('300px');
    expect(host.classList.contains('wl-sidebar_compact')).toBe(false);

    tabs.setSidebarWidth(40);
    await fixture.whenStable();
    expect(host.style.width).toBe('52px');
    expect(host.classList.contains('wl-sidebar_compact')).toBe(true);
  });

  it('в узкой панели нижние ссылки убраны', async () => {
    TestBed.inject(TabsStore).setSidebarWidth(40);
    await fixture.whenStable();
    expect(host.querySelectorAll('.sb__foot button').length).toBe(0);
  });

  it('в узкой панели названия остаются в разметке для чтения с экрана', async () => {
    TestBed.inject(TabsStore).setSidebarWidth(40);
    await fixture.whenStable();
    expect(texts('.sb__link-anchor .sb__label')).toEqual(['Почта', 'почтовый ящик', 'Jenkins']);
    expect(query('.sb__item', HTMLButtonElement).textContent).toContain('Дела');
  });

  it('у «Дела» не считаются дела «в день», которые ещё впереди', async () => {
    const todo = (id: string, fields: Partial<Todo> = {}): Todo => ({ id, text: id, done: false, createdAt: '2026-11-01T09:00:00.000Z', ...fields });
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({ ...STATE, todos: [todo('now'), todo('later', { due: '2099-04-01', onDay: true }), todo('deadline', { due: '2099-04-01' })] });
    await loading;
    await fixture.whenStable();
    expect(host.querySelector('.sb__item .sb__count')?.textContent?.trim()).toBe('2');
  });

  it('marks open tabs and opens a tab from the navigation', async () => {
    TestBed.inject(TabsStore).closeTab('board');
    await fixture.whenStable();
    const items = Array.from(host.querySelectorAll('.sb__item'));
    expect(items.map(item => [item.textContent?.trim(), item.classList.contains('sb__item_open')])).toEqual([
      ['☑︎Дела', true],
      ['▦Доска', false],
      ['🕘︎История', false],
      ['✓︎Сделано', false],
      ['📖︎Знания', false],
      ['👥︎Коллеги', false],
      ['📞︎Созвоны', false],
    ]);

    query('.sb__item:nth-child(2)', HTMLButtonElement).click();
    await fixture.whenStable();

    expect(TestBed.inject(TabsStore).layout().active).toBe('board');
    expect(host.querySelector('.sb__item:nth-child(2)')?.classList.contains('sb__item_open')).toBe(true);
  });

  it('nav lists История and Сделано and opens their tabs', async () => {
    query('.sb__item:nth-child(3)', HTMLButtonElement).click();
    await fixture.whenStable();
    expect(TestBed.inject(TabsStore).layout().active).toBe('history');
    query('.sb__item:nth-child(4)', HTMLButtonElement).click();
    await fixture.whenStable();
    expect(TestBed.inject(TabsStore).layout().active).toBe('done');
  });

  it('shows links with a letter icon whose colour depends only on the title', () => {
    const links = Array.from(host.querySelectorAll('.sb__link-anchor'));
    expect(links.map(link => [link.textContent?.trim(), link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')])).toEqual([
      ['ППочта', 'https://mail.test', '_blank', 'noopener'],
      ['Ппочтовый ящик', 'https://box.test', '_blank', 'noopener'],
      ['JJenkins', 'https://ci.test', '_blank', 'noopener'],
    ]);
    const colours = Array.from(host.querySelectorAll<HTMLElement>('.sb__fav')).map(fav => fav.style.background);
    expect(colours.every(colour => colour !== '')).toBe(true);

    fixture.destroy();
    const again = TestBed.createComponent(Sidebar);
    again.detectChanges();
    expect(Array.from(again.nativeElement.querySelectorAll('.sb__fav')).map(fav => (fav instanceof HTMLElement ? fav.style.background : ''))).toEqual(colours);
  });

  it('adds a link to the group from the inline form', async () => {
    query('.sb__group:nth-of-type(2) .sb__group-add', HTMLButtonElement).click();
    await fixture.whenStable();
    const [title, url] = Array.from(host.querySelectorAll('.sb__input')).filter(input => input instanceof HTMLInputElement);
    expect(document.activeElement).toBe(title);

    title.value = 'Swagger';
    press(title, 'Enter');
    expect(document.activeElement).toBe(url);
    url.value = ' swagger.test/ui ';
    press(url, 'Enter');

    const request = http.expectOne({ method: 'POST', url: '/api/link-groups' });
    expect(request.request.body).toEqual({ groupTitle: 'Разработка', title: 'Swagger', url: 'https://swagger.test/ui' });
    request.flush({});
    await answerRefresh();
    await fixture.whenStable();

    expect(host.querySelector('.sb__form')).toBeNull();
  });

  it.each([
    ['host:port', 'dev.shop.test:4200/ru/live', 'https://dev.shop.test:4200/ru/live'],
    ['localhost with a port', 'localhost:4200', 'https://localhost:4200'],
    ['an explicit scheme', 'http://localhost:4300/', 'http://localhost:4300/'],
    ['mailto', 'mailto:team@mail.test', 'mailto:team@mail.test'],
  ])('saves %s as a link that opens', async (_case, typed, expected) => {
    query('.sb__group-add', HTMLButtonElement).click();
    await fixture.whenStable();
    const [title, url] = Array.from(host.querySelectorAll('.sb__input')).filter(input => input instanceof HTMLInputElement);
    title.value = 'Стенд';
    url.value = typed;
    press(url, 'Enter');

    const request = http.expectOne({ method: 'POST', url: '/api/link-groups' });
    expect(request.request.body).toEqual({ groupTitle: 'Каждый день', title: 'Стенд', url: expected });
    request.flush({});
    await answerRefresh();
  });

  it('closes the form on Escape without saving', async () => {
    query('.sb__group-add', HTMLButtonElement).click();
    await fixture.whenStable();

    press(query('.sb__input', HTMLInputElement), 'Escape');
    await fixture.whenStable();

    expect(host.querySelector('.sb__form')).toBeNull();
  });

  it('removes a link by its ✕', async () => {
    query('.sb__group:nth-of-type(2) .sb__remove', HTMLButtonElement).click();

    const request = http.expectOne(req => req.method === 'DELETE' && req.url === '/api/link-groups/g2/links');
    expect(request.request.params.get('url')).toBe('https://ci.test');
    request.flush(null);
    await answerRefresh();
  });

  it('a second Enter while the link is saved sends nothing more', async () => {
    query('.sb__group-add', HTMLButtonElement).click();
    await fixture.whenStable();
    const [title, url] = Array.from(host.querySelectorAll('.sb__input')).filter(input => input instanceof HTMLInputElement);
    title.value = 'Стенд';
    url.value = 'stand.test';
    press(url, 'Enter');
    press(url, 'Enter');

    const [request] = http.match({ method: 'POST', url: '/api/link-groups' });
    expect(http.match({ method: 'POST', url: '/api/link-groups' })).toEqual([]);
    request.flush({});
    await answerRefresh();
    await fixture.whenStable();
    expect(host.querySelector('.sb__form')).toBeNull();
  });

  it('a saved link closes the form only if the same group is still open', async () => {
    query('.sb__group:nth-of-type(1) .sb__group-add', HTMLButtonElement).click();
    await fixture.whenStable();
    const [title, url] = Array.from(host.querySelectorAll('.sb__input')).filter(input => input instanceof HTMLInputElement);
    title.value = 'Стенд';
    url.value = 'stand.test';
    press(url, 'Enter');
    query('.sb__group:nth-of-type(2) .sb__group-add', HTMLButtonElement).click();

    http.expectOne({ method: 'POST', url: '/api/link-groups' }).flush({});
    await answerRefresh();
    await fixture.whenStable();
    expect(host.querySelector('.sb__group:nth-of-type(2) .sb__form')).not.toBeNull();
  });

  it('icon colours come from the palette and match for the same title in different groups', async () => {
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({
      ...STATE,
      linkGroups: [
        { id: 'g1', title: 'Раз', links: [{ title: 'Почта', url: 'https://mail.test' }] },
        { id: 'g2', title: 'Два', links: [{ title: 'Почта', url: 'https://mail2.test' }] },
      ],
    });
    await loading;
    await fixture.whenStable();

    const probe = document.createElement('span');
    const palette = ICON_COLORS.map(colour => {
      probe.style.background = colour;
      return probe.style.background;
    });
    const [first, second] = Array.from(host.querySelectorAll<HTMLElement>('.sb__fav')).map(fav => fav.style.background);
    expect(palette).toContain(first);
    expect(second).toBe(first);
  });

  it('ⓘ unfolds a link description and a link without one opens straight into its field', async () => {
    const described: WorklogState = {
      ...STATE,
      linkGroups: [{ id: 'g1', title: 'Корпоративное', links: [{ title: 'КЭДО', url: 'https://ks.test/', description: 'Кадровые документы: `отпуска`' }, { title: 'GLPI', url: 'https://it.test/' }] }],
    };
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(described);
    await loading;
    await fixture.whenStable();

    const [kedo, glpi] = Array.from(host.querySelectorAll('.sb__info'));
    expect([kedo.textContent, glpi.textContent]).toEqual(['ⓘ', '✎']);
    expect(tipOver(query('.sb__link-anchor', HTMLAnchorElement))).toBe('Кадровые документы: `отпуска`');

    (kedo as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(query('.sb__desc .rt__code', HTMLElement).textContent).toBe('отпуска');

    (glpi as HTMLButtonElement).click();
    await fixture.whenStable();
    const field = query('.sb__desc textarea', HTMLTextAreaElement);
    field.value = '  Заявки в IT ';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true }));
    await settle();
    const request = http.expectOne({ method: 'PATCH', url: '/api/link-groups/g1/links' });
    expect(request.request.body).toEqual({ url: 'https://it.test/', description: 'Заявки в IT' });
    request.flush({});
    await answerRefresh();
  });

  function rightClick(selector: string): MouseEvent {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 30 });
    query(selector, HTMLAnchorElement).dispatchEvent(event);
    return event;
  }

  function menuItem(text: string): HTMLButtonElement {
    const item = Array.from(host.querySelectorAll('.cm__item')).find(node => node.textContent?.trim() === text);
    if (!(item instanceof HTMLButtonElement)) throw new Error(`${text} not found`);
    return item;
  }

  it('в узкой панели у ссылок нет кнопок описания и удаления', async () => {
    expect(host.querySelectorAll('.sb__info, .sb__remove').length).toBe(6);
    TestBed.inject(TabsStore).setSidebarWidth(40);
    await fixture.whenStable();
    expect(host.querySelectorAll('.sb__info, .sb__remove').length).toBe(0);
  });

  it('правая кнопка на ссылке открывает своё меню, Esc и клик мимо закрывают', async () => {
    expect(rightClick('.sb__link-anchor').defaultPrevented).toBe(true);
    await fixture.whenStable();
    expect(texts('.cm__item')).toEqual(['Добавить описание', 'Скопировать адрес', 'Удалить ссылку']);
    expect(query('.sb__link-anchor', HTMLAnchorElement).getAttribute('aria-expanded')).toBe('true');

    expect(tipOver(query('.sb__link-anchor', HTMLAnchorElement))).toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await fixture.whenStable();
    expect(host.querySelector('.cm__menu')).toBeNull();

    rightClick('.sb__link-anchor');
    await fixture.whenStable();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await fixture.whenStable();
    expect(host.querySelector('.cm__menu')).toBeNull();
  });

  it('стрелки ходят по пунктам меню ссылки по кругу', async () => {
    rightClick('.sb__link-anchor');
    await fixture.whenStable();
    const menu = query('.cm__menu', HTMLElement);
    const step = (key: string): string | undefined => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      return document.activeElement?.textContent?.trim();
    };
    expect([step('ArrowDown'), step('ArrowDown'), step('ArrowUp'), step('ArrowUp')]).toEqual(['Добавить описание', 'Скопировать адрес', 'Добавить описание', 'Удалить ссылку']);
  });

  it('«Удалить ссылку» в меню удаляет её', async () => {
    rightClick('.sb__group:nth-of-type(2) .sb__link-anchor');
    await fixture.whenStable();
    menuItem('Удалить ссылку').click();
    await fixture.whenStable();
    expect(host.querySelector('.cm__menu')).toBeNull();

    const request = http.expectOne(req => req.method === 'DELETE' && req.url === '/api/link-groups/g2/links');
    expect(request.request.params.get('url')).toBe('https://ci.test');
    request.flush(null);
    await answerRefresh();
  });

  it('«Скопировать адрес» закрывает меню, а при отказе буфера говорит об этом', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    try {
      rightClick('.sb__link-anchor');
      await fixture.whenStable();
      menuItem('Скопировать адрес').click();
      await settle();
      await fixture.whenStable();
      menuItem('Не скопировалось').click();
      await settle();
      await fixture.whenStable();
      expect(writeText.mock.calls).toEqual([['https://mail.test'], ['https://mail.test']]);
      expect(host.querySelector('.cm__menu')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('описание из меню: в широкой панели поле под ссылкой', async () => {
    rightClick('.sb__link-anchor');
    await fixture.whenStable();
    menuItem('Добавить описание').click();
    await fixture.whenStable();
    expect(host.querySelector('.cm__menu')).toBeNull();
    expect(host.querySelector('.sb__desc textarea')).not.toBeNull();
  });

  it('описание из меню: в узкой панели поле в облачке', async () => {
    TestBed.inject(TabsStore).setSidebarWidth(40);
    await fixture.whenStable();
    rightClick('.sb__link-anchor');
    await fixture.whenStable();
    menuItem('Добавить описание').click();
    await fixture.whenStable();
    expect(host.querySelector('.sb__desc')).toBeNull();
    const field = query('.cm__edit textarea', HTMLTextAreaElement);
    // the click beside must reach the field as a blur, which saves
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await fixture.whenStable();
    field.value = 'Рабочая почта';
    field.dispatchEvent(new Event('blur'));
    await fixture.whenStable();
    expect(host.querySelector('.cm__edit')).toBeNull();
    const request = http.expectOne({ method: 'PATCH', url: '/api/link-groups/g1/links' });
    expect(request.request.body).toEqual({ url: 'https://mail.test', description: 'Рабочая почта' });
    request.flush({});
    await answerRefresh();
  });

  it('Как пользоваться sits at the very bottom, under the link groups, not among the sections', () => {
    expect(host.querySelector('.sb__nav .sb__foot-link')).toBeNull();
    expect(host.lastElementChild?.lastElementChild?.textContent?.trim()).toBe('Как пользоваться');
  });

  it('the bottom holds Разобрать вкладки Chrome, then Как пользоваться', () => {
    expect(texts('.sb__foot button')).toEqual(['Разобрать вкладки Chrome', 'Интеграции', 'Настройки', 'Что нового', 'Как пользоваться']);
  });

  it('Интеграции opens its tab', () => {
    const open = vi.spyOn(TestBed.inject(TabsStore), 'openTab');
    Array.from(host.querySelectorAll<HTMLButtonElement>('.sb__foot-link'))
      .find(button => button.textContent?.trim() === 'Интеграции')
      ?.click();
    expect(open).toHaveBeenCalledWith('integrations');
  });

  it('Настройки opens its tab', () => {
    const open = vi.spyOn(TestBed.inject(TabsStore), 'openTab');
    Array.from(host.querySelectorAll<HTMLButtonElement>('.sb__foot-link'))
      .find(button => button.textContent?.trim() === 'Настройки')
      ?.click();
    expect(open).toHaveBeenCalledWith('settings');
  });

  it('Что нового opens the window with the releases', () => {
    const open = vi.spyOn(TestBed.inject(WhatsNewStore), 'open').mockImplementation(() => undefined);
    Array.from(host.querySelectorAll<HTMLButtonElement>('.sb__foot-link'))
      .find(button => button.textContent?.trim() === 'Что нового')
      ?.click();
    expect(open).toHaveBeenCalled();
  });

  it('Проверить обновления checks now and tells the result for two seconds', async () => {
    expect(texts('.sb__foot-link')).toEqual(['Интеграции', 'Настройки', 'Что нового', 'Как пользоваться']);
    vi.useFakeTimers();
    const updates = TestBed.inject(UpdateStore);
    const loading = updates.load();
    http.expectOne({ method: 'GET', url: '/api/update' }).flush({ check: 'none', version: 'aaa111', run: null });
    await loading;
    await render();
    const check = query('.sb__foot-link', HTMLButtonElement);
    expect(check.textContent?.trim()).toBe('Проверить обновления');

    const answers = [
      ['none', 'none', 'Новой версии нет'],
      ['unreachable', 'none', 'Не удалось проверить'],
      ['available', 'available', 'Есть новая версия'],
    ] as const;
    for (const [result, found, text] of answers) {
      check.click();
      await render();
      expect(check.textContent?.trim()).toBe('Проверяю…');
      expect(check.disabled).toBe(true);
      http.expectOne({ method: 'POST', url: '/api/update/check' }).flush({ result, status: { check: found, version: 'aaa111', run: null } });
      await render();
      expect(check.textContent?.trim()).toBe(text);

      await vi.advanceTimersByTimeAsync(2_000);
      await render();
      expect(check.textContent?.trim()).toBe('Проверить обновления');
      expect(check.disabled).toBe(false);
    }
    expect(updates.status()?.check).toBe('available');
  });

  it('Как пользоваться only starts the tour and leaves hidden first steps hidden', async () => {
    const start = vi.spyOn(TestBed.inject(Tour), 'start').mockImplementation(() => undefined);
    const help = query('.sb__foot-link:last-child', HTMLButtonElement);
    expect(help.textContent?.trim()).toContain('Как пользоваться');
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({ ...STATE, onboarding: { stepsHidden: true } });
    await loading;

    help.click();

    expect(start).toHaveBeenCalledTimes(1);
    http.expectNone({ method: 'PATCH', url: '/api/onboarding' });
  });
});

describe('Sidebar: коллеги', () => {
  afterEach(() => TestBed.resetTestingModule());

  async function render(colleagues: WorklogState['colleagues']): Promise<HTMLElement> {
    TestBed.configureTestingModule({ imports: [Sidebar], providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({ ...STATE, colleagues });
    await loading;
    const fixture = TestBed.createComponent(Sidebar);
    await fixture.whenStable();
    return fixture.nativeElement;
  }

  const today = new Date();
  const monthDay = `${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const AT = '2026-11-01T09:00:00.000Z';

  it('у пункта «Коллеги» 🎂, когда у кого-то день рождения', async () => {
    const host = await render([{ id: 'a3', name: 'Марина Соколова', areas: [], birthday: monthDay, createdAt: AT, updatedAt: AT }]);
    const mark = host.querySelector('.sb__birthday');
    expect(mark?.textContent).toBe('🎂');
    expect(mark?.hasAttribute('title')).toBe(false);
    mark?.dispatchEvent(new MouseEvent('mouseenter'));
    expect(document.body.querySelector('.wl-tooltip')?.textContent).toBe('День рождения: Марина Соколова — сегодня');
    mark?.dispatchEvent(new MouseEvent('mouseleave'));
  });

  it('у архивного 🎂 нет', async () => {
    const host = await render([{ id: 'a3', name: 'Марина Соколова', areas: [], birthday: monthDay, archivedAt: AT, createdAt: AT, updatedAt: AT }]);
    expect(host.querySelector('.sb__birthday')).toBeNull();
  });
});

describe('Sidebar: созвоны', () => {
  afterEach(() => TestBed.resetTestingModule());

  async function countOf(calls: WorklogState['calls']): Promise<string | null> {
    TestBed.configureTestingModule({ imports: [Sidebar], providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({ ...STATE, calls });
    await loading;
    const fixture = TestBed.createComponent(Sidebar);
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    const item = Array.from(host.querySelectorAll<HTMLElement>('.sb__item')).find(el => el.textContent?.includes('Созвоны'));
    return item?.querySelector('.sb__count')?.textContent ?? null;
  }

  it('у пункта «Созвоны» — число непрочитанных', async () => {
    expect(await countOf([testCall({ attended: false })])).toBe('1');
  });

  it('без непрочитанных счётчика нет', async () => {
    expect(await countOf([testCall()])).toBeNull();
  });
});

describe('Sidebar: переписки', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('у пункта «Коллеги» — число коллег с новыми сообщениями в чате', async () => {
    const origin = 'https://chat.example.com';
    const at = '2026-12-01T10:00:00.000Z';
    TestBed.configureTestingModule({ imports: [Sidebar], providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({
      ...STATE,
      colleagues: [
        { id: 'a1', name: 'Олег Смирнов', areas: [], chat: `${origin}/direct/olegs`, chatReadAt: at, createdAt: at, updatedAt: at },
        { id: 'a2', name: 'Вера Котова', areas: [], chat: `${origin}/direct/vera`, chatReadAt: at, createdAt: at, updatedAt: at },
      ],
    });
    await loading;
    const directs = TestBed.inject(ChatDirectsStore).load();
    http.expectOne({ method: 'GET', url: '/api/chat/directs' }).flush({
      origin,
      directs: [
        { roomId: 'r1', login: 'olegs', messages: 2, lastAt: '2026-12-02T10:00:00.000Z' },
        { roomId: 'r2', login: 'vera', messages: 2, lastAt: at },
      ],
      checkedAt: at,
      error: null,
    });
    await directs;
    const fixture = TestBed.createComponent(Sidebar);
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    const item = Array.from(host.querySelectorAll<HTMLElement>('.sb__item')).find(el => el.textContent?.includes('Коллеги'));
    const count = item?.querySelector('.sb__count');
    expect(count?.textContent).toBe('1');
    expect(count?.hasAttribute('title')).toBe(false);
    count?.dispatchEvent(new MouseEvent('mouseenter'));
    expect(document.body.querySelector('.wl-tooltip')?.textContent).toBe('С новыми сообщениями в чате');
    count?.dispatchEvent(new MouseEvent('mouseleave'));
  });
});
