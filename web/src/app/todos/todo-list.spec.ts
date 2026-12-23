import { CdkDrag, CdkDropList } from '@angular/cdk/drag-drop';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { testCall } from '../calls/call.fixture';
import { CallNav } from '../core/call-nav';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { Direction, Status, Todo, WorklogState } from '@worklog/model';
import { AgentSheet } from '../core/agent-sheet';
import { DragCancel } from '../core/drag-cancel';
import { DropHint } from '../core/drop-hint';
import { TabsStore } from '../core/tabs-store';
import { Reveal } from '../core/reveal';
import { WorklogStore } from '../core/worklog-store';
import { FocusSignal } from '../focus/focus-signal';
import { canReloadNow } from '../update/update-store';
import { TodoList } from './todo-list';
import { dueOf } from './todo-row';

const AT = '2026-11-01T09:00:00.000Z';
const NOW = new Date(2026, 10, 5, 15, 0);

const SEO_TASK = 'Завести задачу бэку на фикс SEO-текста';
const MR = 'Ответить на комментарии в MR !2741';
const TRANSLATE = 'Доступ к Translate — заявка GLPI #35111';
const SEO_ADMIN = 'Добавить перевод SEO-текста в админку';
const DEVOPS_DONE = 'Создать задачу девопсам через дашборд';

function direction(id: string, title: string, status: Status, order: number): Direction {
  return { id, title, status, tickets: [], links: [], events: [], order, createdAt: AT, updatedAt: AT };
}

function todo(id: string, text: string, fields: Partial<Todo> = {}): Todo {
  return { id, text, done: false, createdAt: AT, ...fields };
}

// the list order is the order of `todos`; done todos sit between the open ones, as they do on disk
const STATE: WorklogState = {
  directions: [
    direction('seo', 'SEO-текст', 'waiting', 0),
    direction('stores', 'Фильтры каталога', 'in_progress', 1),
    direction('unify', 'Переезд сервисов', 'in_progress', 0),
    direction('old', 'Старое направление', 'done', 0),
  ],
  todos: [
    todo('t1', SEO_TASK, { directionId: 'seo', requestedBy: 'Олега', due: '2026-11-03' }),
    todo('d1', DEVOPS_DONE, { directionId: 'seo', done: true, doneAt: new Date(2026, 10, 5, 10, 0).toISOString() }),
    todo('t2', MR, { directionId: 'unify', due: '2026-11-05' }),
    todo('t3', TRANSLATE),
    todo('d0', 'Сделано вчера', { done: true, doneAt: new Date(2026, 10, 4, 18, 0).toISOString() }),
    todo('t4', SEO_ADMIN, { directionId: 'seo', requestedBy: 'Олега', due: '2026-11-09' }),
  ],
  repeats: [],
  linkGroups: [], colleagues: [], calls: [], agreements: [],
  notes: [],
  runs: [],
};

function withTodo(id: string, fields: Partial<Todo>): WorklogState {
  return { ...STATE, todos: STATE.todos.map(item => (item.id === id ? { ...item, ...fields } : item)) };
}

describe('TodoList', () => {
  let fixture: ComponentFixture<TodoList>;
  let http: HttpTestingController;
  let host: HTMLElement;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    TestBed.configureTestingModule({ imports: [TodoList], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(STATE);
    await loading;
    fixture = TestBed.createComponent(TodoList);
    host = fixture.nativeElement;
    await fixture.whenStable();
  });

  afterEach(() => {
    vi.useRealTimers();
    // jsdom has no elementsFromPoint: the drop tests put their own on the document
    Reflect.deleteProperty(document, 'elementsFromPoint');
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  function query<T extends Element>(selector: string, type: new () => T, root: ParentNode = host): T {
    const element = root.querySelector(selector);
    if (!(element instanceof type)) throw new Error(`${selector} not found`);
    return element;
  }

  function text(element: Element | null): string {
    return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function rowTexts(selector: string): string[] {
    return Array.from(host.querySelectorAll(`${selector} .wl-todo-row`)).map(row => text(row.querySelector('.tr__text')));
  }

  const openTexts = (): string[] => rowTexts('.tl__list');
  const doneTexts = (): string[] => rowTexts('.tl__done');

  function row(todoText: string): HTMLElement {
    const found = Array.from(host.querySelectorAll('.wl-todo-row')).find(candidate => text(candidate.querySelector('.tr__text')) === todoText);
    if (!(found instanceof HTMLElement)) throw new Error(`row "${todoText}" not found`);
    return found;
  }

  function menuItems(root: HTMLElement): HTMLButtonElement[] {
    return Array.from(root.querySelectorAll('.tr__item')).filter(item => item instanceof HTMLButtonElement);
  }

  function menuItem(root: HTMLElement, label: string): HTMLButtonElement {
    const item = menuItems(root).find(candidate => text(candidate) === label);
    if (item === undefined) throw new Error(`menu item "${label}" not found`);
    return item;
  }

  async function openMenu(root: HTMLElement, panel?: string): Promise<void> {
    query('.tr__more', HTMLButtonElement, root).click();
    await fixture.whenStable();
    if (panel === undefined) return;
    menuItem(root, panel).click();
    await fixture.whenStable();
  }

  function settle(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve));
  }

  // every write is followed by a state refresh
  async function answerRefresh(state: WorklogState = STATE): Promise<void> {
    await settle();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state);
    await settle();
    await fixture.whenStable();
  }

  async function expectPatch(id: string, body: object): Promise<void> {
    const request = http.expectOne({ method: 'PATCH', url: `/api/todos/${id}` });
    expect(request.request.body).toStrictEqual(body);
    request.flush({});
    await answerRefresh();
  }

  async function reload(state: WorklogState): Promise<void> {
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state);
    await loading;
    await fixture.whenStable();
  }

  function press(element: HTMLElement, key: string): void {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  }

  function dropList(): CdkDropList {
    return fixture.debugElement.query(By.directive(CdkDropList)).injector.get(CdkDropList);
  }

  // what CDK emits when the row of `id` is released at `currentIndex`, over the list or elsewhere
  function drop(id: string, previousIndex: number, currentIndex: number, overList: boolean, dropPoint = { x: 0, y: 0 }): void {
    const item = fixture.debugElement
      .queryAll(By.directive(CdkDrag))
      .map(element => element.injector.get(CdkDrag))
      .find(candidate => candidate.data === id);
    if (item === undefined) throw new Error(`drag ${id} not found`);
    const list = dropList();
    list.dropped.emit({
      item,
      previousIndex,
      currentIndex,
      container: list,
      previousContainer: list,
      isPointerOverContainer: overList,
      distance: { x: 400, y: 0 },
      dropPoint,
      event: new MouseEvent('mouseup'),
    });
  }

  function dragRow(id: string) {
    const found = fixture.debugElement.queryAll(By.directive(CdkDrag)).find(element => element.injector.get(CdkDrag).data === id);
    if (found === undefined) throw new Error(`row ${id} not found`);
    return found;
  }

  it('an empty list says how to add a todo; with todos done today it says there are no open ones', async () => {
    expect(host.querySelector('.tl__empty')).toBeNull();
    const store = TestBed.inject(WorklogStore);

    let loading = store.refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({ ...STATE, todos: STATE.todos.filter(item => item.id === 'd0') });
    await loading;
    await fixture.whenStable();
    expect(text(host.querySelector('.tl__empty'))).toContain('Впишите дело в строку выше');

    loading = store.refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({ ...STATE, todos: STATE.todos.filter(item => item.id === 'd1') });
    await loading;
    await fixture.whenStable();
    expect(text(host.querySelector('.tl__empty'))).toBe('Открытых дел нет');

    fixture.componentRef.setInput('directionId', 'stores');
    await fixture.whenStable();
    expect(host.querySelector('.tl__empty')).toBeNull();
  });

  it('open rows carry data-todo-id, done rows do not', async () => {
    expect(Array.from(host.querySelectorAll('[data-todo-id]')).map(element => element.getAttribute('data-todo-id'))).toEqual(['t1', 't2', 't3', 't4']);
    expect(host.querySelectorAll('.wl-todo-row_done').length).toBeGreaterThan(0);
    expect(host.querySelectorAll('.wl-todo-row_done[data-todo-id]')).toHaveLength(0);
  });

  it('dragging a todo over the card of another direction marks the card; over its own card or empty space it does not', () => {
    const hint = TestBed.inject(DropHint);
    const card = document.createElement('div');
    document.body.append(card);
    document.elementsFromPoint = () => [card, document.body];
    try {
      card.setAttribute('data-direction-id', 'unify');
      dragRow('t1').triggerEventHandler('cdkDragMoved', { pointerPosition: { x: 640, y: 120 } });
      expect(hint.target()).toEqual({ kind: 'direction', directionId: 'unify' });
      dragRow('t1').triggerEventHandler('cdkDragEnded', {});
      expect(hint.target()).toBeNull();

      card.setAttribute('data-direction-id', 'seo');
      dragRow('t1').triggerEventHandler('cdkDragMoved', { pointerPosition: { x: 640, y: 120 } });
      expect(hint.target()).toBeNull();

      document.elementsFromPoint = () => [document.body];
      dragRow('t3').triggerEventHandler('cdkDragMoved', { pointerPosition: { x: 640, y: 120 } });
      expect(hint.target()).toBeNull();
    } finally {
      card.remove();
    }
  });

  it('Esc during a todo drag cancels it: the drop that follows changes nothing', () => {
    const card = document.createElement('div');
    card.setAttribute('data-direction-id', 'unify');
    document.body.append(card);
    document.elementsFromPoint = () => [card, document.body];
    try {
      dragRow('t1').triggerEventHandler('cdkDragStarted', {});
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      drop('t1', 0, 2, true);
      dragRow('t1').triggerEventHandler('cdkDragStarted', {});
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      drop('t1', 0, 0, false, { x: 640, y: 120 });

      http.expectNone({ method: 'POST', url: '/api/todos/t1/move' });
      http.expectNone({ method: 'PATCH', url: '/api/todos/t1' });
      expect(openTexts()).toEqual([SEO_TASK, MR, TRANSLATE, SEO_ADMIN]);
    } finally {
      card.remove();
      TestBed.inject(DragCancel).consume();
    }
  });

  it('a row under a dragged card is marked and names the direction', async () => {
    TestBed.inject(DropHint).show({ kind: 'todo', todoId: 't3', directionId: 'unify' });
    await fixture.whenStable();
    expect(Array.from(host.querySelectorAll('.wl-todo-row_target')).map(element => element.getAttribute('data-todo-id'))).toEqual(['t3']);
    expect(host.querySelector('[data-todo-id="t3"] .tr__drop-hint')?.textContent?.trim()).toBe('→ Переезд сервисов');
    expect(host.querySelectorAll('.tr__drop-hint')).toHaveLength(1);
  });

  it('open rows have a six-dot grip, done rows an empty one', async () => {
    const grip = host.querySelector('[data-todo-id="t1"] .tr__grip');
    expect(grip?.getAttribute('title')).toBe('Перетащить в списке или на карточку направления');
    expect(grip?.querySelectorAll('svg circle')).toHaveLength(6);
    expect(host.querySelector('.wl-todo-row_done .tr__grip')?.childElementCount).toBe(0);
  });

  it('todo text can be selected and copied', () => {
    const texts = Array.from(host.querySelectorAll('.tr__text'));
    expect(texts.length).toBeGreaterThan(0);
    for (const element of texts) expect(element.classList).toContain('wl-selectable');
  });

  it('adds todo on Enter and clears input', async () => {
    const field = query('.tl__new', HTMLInputElement);
    expect(field.placeholder).toBe('＋ Новое дело…');
    field.focus();

    field.value = '   ';
    press(field, 'Enter');
    http.expectNone({ method: 'POST', url: '/api/todos' });

    field.value = '  Пнуть девопсов по INFRA-2208 ';
    press(field, 'Enter');

    const request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toStrictEqual({ text: 'Пнуть девопсов по INFRA-2208' });
    expect(field.value).toBe('');
    expect(document.activeElement).toBe(field);
    request.flush({});
    await answerRefresh();
  });

  it('gives the text back when adding fails', async () => {
    const field = query('.tl__new', HTMLInputElement);
    field.value = 'Пнуть девопсов';
    press(field, 'Enter');

    http.expectOne({ method: 'POST', url: '/api/todos' }).flush({ error: 'Данные заняты' }, { status: 409, statusText: 'Conflict' });
    await answerRefresh();

    expect(field.value).toBe('Пнуть девопсов');
  });

  it('shows direction label and "от Олега"', () => {
    expect(openTexts()).toEqual([SEO_TASK, MR, TRANSLATE, SEO_ADMIN]);

    const seo = row(SEO_TASK);
    expect(text(seo.querySelector('.tr__dir'))).toBe('SEO-текст');
    expect(seo.querySelector('.tr__dir .tr__dot')).not.toBeNull();
    expect(text(seo.querySelector('.tr__who'))).toBe('от Олега');

    const loose = row(TRANSLATE);
    expect(text(loose.querySelector('.tr__tags'))).toBe('без направления');
    expect(loose.querySelector('.tr__dot')).toBeNull();
    expect(loose.querySelector('.tr__who')).toBeNull();
  });

  it('shows the due date, red when it is today or overdue', () => {
    const due = (todoText: string): Element => query('.tr__due', HTMLElement, row(todoText));

    expect(text(due(MR))).toBe('до сегодня');
    expect(due(MR).classList).toContain('tr__due_late');
    expect(text(due(SEO_TASK))).toBe('3 нояб');
    expect(due(SEO_TASK).classList).toContain('tr__due_late');
    expect(text(due(SEO_ADMIN))).toBe('до пн');
    expect(due(SEO_ADMIN).classList).not.toContain('tr__due_late');
    expect(row(TRANSLATE).querySelector('.tr__due')).toBeNull();
  });

  it('due labels: today, tomorrow, yesterday, a weekday within 6 days, then the date', () => {
    const today = new Date(2026, 10, 5);
    const label = (due: string): string => dueOf(due, today).label;
    expect([label('2026-11-05'), label('2026-11-06'), label('2026-11-04')]).toEqual(['сегодня', 'завтра', 'вчера']);
    expect([label('2026-11-07'), label('2026-11-11')]).toEqual(['сб', 'ср']);
    expect([label('2026-11-12'), label('2026-11-03')]).toEqual(['12 нояб', '3 нояб']);
  });

  it('marks a todo made by a repeat rule with ↻ and its days', async () => {
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({
      ...withTodo('t3', { repeatId: 'r1' }),
      repeats: [{ id: 'r1', text: TRANSLATE, days: ['mon'], createdAt: NOW.toISOString() }],
    });
    await loading;
    await fixture.whenStable();
    expect(query('.tr__repeat', HTMLElement, row(TRANSLATE)).title).toBe('Повторяется по понедельникам');
    expect(row(MR).querySelector('.tr__repeat')).toBeNull();
  });

  it('shows the time and the link of a todo; the link opens in a new tab', async () => {
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(withTodo('t3', { time: '12:00', url: 'https://meet.example.com/f416' }));
    await loading;
    await fixture.whenStable();
    expect(query('.tr__time', HTMLElement, row(TRANSLATE)).textContent?.trim()).toBe('12:00');
    const link = query('.tr__link', HTMLAnchorElement, row(TRANSLATE));
    expect(link.href).toBe('https://meet.example.com/f416');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener');
    expect(link.textContent?.trim()).toBe('↗ meet.example.com');
    expect(row(MR).querySelector('.tr__link')).toBeNull();
    expect(row(MR).querySelector('.tr__time')).toBeNull();
  });

  it('a malformed due date is shown as it is', async () => {
    expect(dueOf('2026-02-30', new Date(2026, 10, 5))).toEqual({ label: '2026-02-30', late: false, overdue: false });
    expect(dueOf('когда-нибудь', new Date(2026, 10, 5))).toEqual({ label: 'когда-нибудь', late: false, overdue: false });

    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(withTodo('t3', { due: 'когда-нибудь' }));
    await loading;
    await fixture.whenStable();
    expect(text(query('.tr__due', HTMLElement, row(TRANSLATE)))).toBe('до когда-нибудь');
    expect(openTexts()).toEqual([SEO_TASK, MR, TRANSLATE, SEO_ADMIN]);
  });

  it('checking a todo calls setTodoDone and moves it to Сделано сегодня', async () => {
    const toggle = query('.tl__done-toggle', HTMLButtonElement);
    expect(text(toggle)).toBe('Сделано сегодня 1');
    expect(doneTexts()).toEqual([DEVOPS_DONE]);

    query('.tr__check', HTMLButtonElement, row(SEO_TASK)).click();

    const request = http.expectOne({ method: 'PATCH', url: '/api/todos/t1' });
    expect(request.request.body).toStrictEqual({ done: true });
    request.flush({});
    await answerRefresh(withTodo('t1', { done: true, doneAt: NOW.toISOString() }));

    expect(openTexts()).toEqual([MR, TRANSLATE, SEO_ADMIN]);
    expect(text(toggle)).toBe('Сделано сегодня 2');
    expect(doneTexts()).toEqual([SEO_TASK, DEVOPS_DONE]);
  });

  it('«Сделано сегодня» is open at start and folds on click', async () => {
    const toggle = query('.tl__done-toggle', HTMLButtonElement);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(doneTexts()).toEqual([DEVOPS_DONE]);

    toggle.click();
    await fixture.whenStable();

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(doneTexts()).toEqual([]);
  });

  it('сделанные сегодня повторяющиеся дела собраны в строку «рутина», если их два и больше', async () => {
    const doneAt = new Date(2026, 10, 5, 9, 0).toISOString();
    await reload({
      ...STATE,
      todos: [...STATE.todos, todo('r1', 'Проверить почту', { done: true, doneAt, repeatId: 'p1' }), todo('r2', 'Дейлик', { done: true, doneAt, repeatId: 'p2' })],
    });

    expect(doneTexts()).toEqual([DEVOPS_DONE]);
    const routine = query('.tl__routine', HTMLButtonElement);
    expect(text(routine.querySelector('.tl__done-count'))).toBe('2');
    expect(text(routine.querySelector('.tl__routine-names'))).toBe('Проверить почту, Дейлик');

    routine.click();
    await fixture.whenStable();
    expect(doneTexts()).toEqual([DEVOPS_DONE, 'Проверить почту', 'Дейлик']);
    expect(routine.getAttribute('aria-expanded')).toBe('true');
  });

  it('одно повторяющееся дело в «рутину» не сворачивается', async () => {
    await reload(withTodo('d1', { repeatId: 'p1' }));

    expect(doneTexts()).toEqual([DEVOPS_DONE]);
    expect(host.querySelector('.tl__routine')).toBeNull();
  });

  it('unchecking a done todo returns it to the list', async () => {
    const done = row(DEVOPS_DONE);
    expect(query('.tr__check', HTMLButtonElement, done).getAttribute('aria-checked')).toBe('true');

    query('.tr__check', HTMLButtonElement, done).click();

    const request = http.expectOne({ method: 'PATCH', url: '/api/todos/d1' });
    expect(request.request.body).toStrictEqual({ done: false });
    request.flush({});
    await answerRefresh(withTodo('d1', { done: false, doneAt: undefined }));

    expect(openTexts()).toEqual([SEO_TASK, DEVOPS_DONE, MR, TRANSLATE, SEO_ADMIN]);
    expect(host.querySelector('.tl__done')).toBeNull();
  });

  it('reorders by drop inside the list, at the place of the todo it lands on', async () => {
    drop('t1', 0, 0, true);
    http.expectNone({ method: 'POST', url: '/api/todos/t1/move' });

    // visible [t1, t2, t3, t4] are [0, 2, 3, 5] in the whole list
    drop('t1', 0, 1, true);
    await fixture.whenStable();

    expect(openTexts()).toEqual([MR, SEO_TASK, TRANSLATE, SEO_ADMIN]);
    const request = http.expectOne({ method: 'POST', url: '/api/todos/t1/move' });
    expect(request.request.body).toStrictEqual({ index: 2 });
    request.flush(null, { status: 204, statusText: 'No Content' });
    await answerRefresh();
  });

  it('reorders upwards too', async () => {
    drop('t4', 3, 1, true);
    await fixture.whenStable();

    expect(openTexts()).toEqual([SEO_TASK, SEO_ADMIN, MR, TRANSLATE]);
    const request = http.expectOne({ method: 'POST', url: '/api/todos/t4/move' });
    expect(request.request.body).toStrictEqual({ index: 2 });
    request.flush(null, { status: 204, statusText: 'No Content' });
    await answerRefresh();
  });

  it('со спрятанными делами место берётся по делу, на которое бросили', async () => {
    await reload(withTodo('t2', { due: '2026-12-01', onDay: true }));
    // visible [t1, t3, t4] are [0, 3, 5] in the whole list
    drop('t4', 2, 1, true);
    await fixture.whenStable();

    expect(openTexts()).toEqual([SEO_TASK, SEO_ADMIN, TRANSLATE]);
    const request = http.expectOne({ method: 'POST', url: '/api/todos/t4/move' });
    expect(request.request.body).toStrictEqual({ index: 3 });
    request.flush(null, { status: 204, statusText: 'No Content' });
    await answerRefresh();
  });

  it('дела «скоро» и «позже» не перетаскиваются и без ручки', async () => {
    await reload({
      ...STATE,
      todos: STATE.todos.map(item =>
        item.id === 't3' ? { ...item, due: '2026-11-06', onDay: true } : item.id === 't2' ? { ...item, due: '2026-12-01', onDay: true } : item,
      ),
    });
    query('.tl__later-toggle', HTMLButtonElement).click();
    await fixture.whenStable();
    const dragged = fixture.debugElement.queryAll(By.directive(CdkDrag)).map(element => element.injector.get(CdkDrag).data);
    expect(dragged).toEqual(['t1', 't4']);
    expect(row(TRANSLATE).querySelector('.tr__grip svg')).toBeNull();
    expect(row(MR).querySelector('.tr__grip svg')).toBeNull();
    expect(row(SEO_ADMIN).querySelector('.tr__grip svg')).not.toBeNull();
  });

  it('дела «скоро» — по датам', async () => {
    vi.setSystemTime(new Date(2026, 10, 6, 10));
    window.dispatchEvent(new Event('focus'));
    await reload({
      ...STATE,
      todos: STATE.todos.map(item =>
        item.id === 't2' ? { ...item, due: '2026-11-09', onDay: true } : item.id === 't3' ? { ...item, due: '2026-11-07', onDay: true } : item,
      ),
    });
    expect(rowTexts('.tl__soon')).toEqual([TRANSLATE, MR]);
  });

  it('drop outside list over element with data-direction-id links the todo', async () => {
    const card = document.createElement('div');
    card.setAttribute('data-direction-id', 'unify');
    const title = document.createElement('span');
    card.append(title);
    document.body.append(card);
    const elementsFromPoint = vi.fn<(x: number, y: number) => Element[]>(() => [title, card, document.body]);
    document.elementsFromPoint = elementsFromPoint;

    try {
      drop('t3', 2, 0, false, { x: 640, y: 120 });

      expect(elementsFromPoint).toHaveBeenCalledWith(640, 120);
      http.expectNone({ method: 'POST', url: '/api/todos/t3/move' });
      await expectPatch('t3', { directionId: 'unify' });
    } finally {
      card.remove();
    }
  });

  it('drop outside the list away from cards, or on its own card, changes nothing', () => {
    const card = document.createElement('div');
    card.setAttribute('data-direction-id', 'seo');
    document.body.append(card);
    let underPointer: Element[] = [document.body];
    document.elementsFromPoint = () => underPointer;

    try {
      drop('t3', 2, 0, false, { x: 640, y: 120 });
      underPointer = [card, document.body];
      drop('t1', 0, 2, false, { x: 640, y: 120 });

      http.expectNone({ method: 'PATCH', url: '/api/todos/t3' });
      http.expectNone({ method: 'PATCH', url: '/api/todos/t1' });
      http.expectNone({ method: 'POST', url: '/api/todos/t1/move' });
      expect(openTexts()).toEqual([SEO_TASK, MR, TRANSLATE, SEO_ADMIN]);
    } finally {
      card.remove();
    }
  });

  it('with directionId input shows only that direction\'s todos', async () => {
    fixture.componentRef.setInput('directionId', 'seo');
    await fixture.whenStable();

    expect(openTexts()).toEqual([SEO_TASK, SEO_ADMIN]);
    expect(host.querySelector('.tr__dir')).toBeNull();
    expect(text(query('.tl__done-toggle', HTMLButtonElement))).toBe('Сделано сегодня 1');

    const field = query('.tl__new', HTMLInputElement);
    field.value = 'Проверить перевод на стенде';
    press(field, 'Enter');
    const request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toStrictEqual({ text: 'Проверить перевод на стенде', directionId: 'seo' });
    request.flush({});
    await answerRefresh();

    fixture.componentRef.setInput('directionId', 'unify');
    await fixture.whenStable();
    expect(openTexts()).toEqual([MR]);
    expect(host.querySelector('.tl__done')).toBeNull();
  });

  it('упоминания: плашки в строке, поле правки с @Имя, склонённое имя не уходит', async () => {
    const oleg = { id: 'a2', name: 'Олег Смирнов', areas: [], createdAt: AT, updatedAt: AT };
    await reload({ ...STATE, colleagues: [oleg], todos: [todo('t3', 'спросить @[Олег Смирнов](a2) про доступ', { requestedBy: '@[Олег Смирнов](a2)' })] });
    const mentioned = row('спросить Олег Смирнов про доступ');
    expect(mentioned.querySelectorAll('.wl-mention')).toHaveLength(2);
    expect(mentioned.textContent).not.toContain('@[');
    query('.tr__text', HTMLElement, mentioned).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await fixture.whenStable();
    const editor = query('.tr__edit', HTMLInputElement, mentioned);
    expect(editor.value).toBe('спросить @Олег Смирнов про доступ');
    press(editor, 'Enter');
    await fixture.whenStable();
    http.expectNone({ method: 'PATCH' });
    query('.tr__text', HTMLElement, mentioned).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await fixture.whenStable();
    const again = query('.tr__edit', HTMLInputElement, mentioned);
    again.value = 'спросить @Олегу про доступ';
    press(again, 'Enter');
    await fixture.whenStable();
    http.expectNone({ method: 'PATCH' });
    expect(TestBed.inject(WorklogStore).actionError()).toContain('Олег Смирнов');
    again.value = 'спросить @Олег Смирнов и всё';
    press(again, 'Enter');
    await expectPatch('t3', { text: 'спросить @[Олег Смирнов](a2) и всё' });
  });

  it('double click edits the text: Enter and leaving the field save, Escape cancels', async () => {
    const translate = row(TRANSLATE);
    query('.tr__text', HTMLElement, translate).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await fixture.whenStable();

    const editor = query('.tr__edit', HTMLInputElement, translate);
    expect(editor.value).toBe(TRANSLATE);
    expect(document.activeElement).toBe(editor);
    editor.value = '  Доступ к Translate получить ';
    press(editor, 'Enter');
    await fixture.whenStable();

    expect(translate.querySelector('.tr__edit')).toBeNull();
    await expectPatch('t3', { text: 'Доступ к Translate получить' });

    query('.tr__text', HTMLElement, translate).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await fixture.whenStable();
    const again = query('.tr__edit', HTMLInputElement, translate);
    again.value = 'Не то';
    press(again, 'Escape');
    await fixture.whenStable();

    expect(translate.querySelector('.tr__edit')).toBeNull();
    expect(text(translate.querySelector('.tr__text'))).toBe(TRANSLATE);
    http.expectNone({ method: 'PATCH', url: '/api/todos/t3' });

    query('.tr__text', HTMLElement, translate).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await fixture.whenStable();
    const left = query('.tr__edit', HTMLInputElement, translate);
    left.value = 'Доступ к Translate оформить';
    left.dispatchEvent(new FocusEvent('blur'));
    await fixture.whenStable();

    expect(translate.querySelector('.tr__edit')).toBeNull();
    await expectPatch('t3', { text: 'Доступ к Translate оформить' });
  });

  it('menu «Направление ▸» links the todo to a direction or to none', async () => {
    const translate = row(TRANSLATE);
    await openMenu(translate);
    expect(menuItems(translate).map(text)).toEqual([
      '✦ Поручить агенту',
      'Идёт на фоне',
      'Отложить на завтра',
      'Направление ▸',
      'Кто попросил',
      'Срок',
      'Время',
      'Ссылка',
      'Повтор ▸',
      'Заметка',
      'Удалить',
    ]);

    menuItem(translate, 'Направление ▸').click();
    await fixture.whenStable();
    // the board order, without finished directions
    expect(menuItems(translate).map(text)).toEqual(['Без направления', 'Переезд сервисов', 'Фильтры каталога', 'SEO-текст']);
    expect(menuItem(translate, 'Без направления').classList).toContain('tr__item_current');

    menuItem(translate, 'Фильтры каталога').click();
    await fixture.whenStable();
    expect(translate.querySelector('.tr__menu')).toBeNull();
    await expectPatch('t3', { directionId: 'stores' });

    const seo = row(SEO_TASK);
    await openMenu(seo, 'Направление ▸');
    expect(menuItem(seo, 'SEO-текст').classList).toContain('tr__item_current');
    menuItem(seo, 'Без направления').click();
    await expectPatch('t1', { directionId: null });
  });

  it('«от кого» с упоминанием: склонённое имя оставляет меню с текстом, полное — уходит меткой', async () => {
    const oleg = { id: 'a2', name: 'Олег Смирнов', areas: [], createdAt: AT, updatedAt: AT };
    await reload({ ...STATE, colleagues: [oleg] });
    const translate = row(TRANSLATE);
    await openMenu(translate, 'Кто попросил');
    const who = query('.tr__menu input', HTMLInputElement, translate);
    who.value = '@Олегу';
    press(who, 'Enter');
    await fixture.whenStable();
    http.expectNone({ method: 'PATCH' });
    expect(query('.tr__menu input', HTMLInputElement, translate).value).toBe('@Олегу');
    who.value = '@Олег Смирнов';
    press(who, 'Enter');
    await expectPatch('t3', { requestedBy: '@[Олег Смирнов](a2)' });
  });

  it('новое дело «… от @Олег Смирнов» — «от кого» меткой', async () => {
    const oleg = { id: 'a2', name: 'Олег Смирнов', areas: [], createdAt: AT, updatedAt: AT };
    await reload({ ...STATE, colleagues: [oleg] });
    const field = query('.tl__new', HTMLInputElement);
    field.value = 'проверить статус от @Олег Смирнов';
    press(field, 'Enter');
    const request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toStrictEqual({ text: 'проверить статус', requestedBy: '@[Олег Смирнов](a2)' });
  });

  it('дело из созвона: метка с датой открывает созвон во вкладке «Созвоны»', async () => {
    await reload({ ...STATE, calls: [testCall({ id: 'k1', startedAt: new Date(2026, 11, 1, 15, 0).toISOString(), directionIds: ['seo'] })], todos: [todo('t3', TRANSLATE, { callId: 'k1' })] });
    const mark = query('.tr__call', HTMLButtonElement, row(TRANSLATE));
    expect(mark.textContent).toBe('📞 созвон 1 дек');
    mark.click();
    expect(TestBed.inject(CallNav).selected()).toBe('k1');
    expect(TestBed.inject(TabsStore).layout().active).toBe('calls');
  });

  it('menu sets who asked and the due date', async () => {
    const translate = row(TRANSLATE);
    await openMenu(translate, 'Кто попросил');
    const who = query('.tr__menu input', HTMLInputElement, translate);
    expect(document.activeElement).toBe(who);
    who.value = ' Ани ';
    press(who, 'Enter');
    await fixture.whenStable();
    expect(translate.querySelector('.tr__menu')).toBeNull();
    await expectPatch('t3', { requestedBy: 'Ани' });

    const seo = row(SEO_TASK);
    await openMenu(seo, 'Кто попросил');
    const asked = query('.tr__menu input', HTMLInputElement, seo);
    expect(asked.value).toBe('Олега');
    asked.value = '';
    press(asked, 'Enter');
    await expectPatch('t1', { requestedBy: null });

    await openMenu(translate, 'Срок');
    const date = query('.tr__menu input[type="date"]', HTMLInputElement, translate);
    date.value = '2026-11-07';
    press(date, 'Enter');
    await expectPatch('t3', { due: '2026-11-07' });

    await openMenu(seo, 'Срок');
    expect(query('.tr__menu input[type="date"]', HTMLInputElement, seo).value).toBe('2026-11-03');
    menuItem(seo, 'Убрать срок').click();
    await expectPatch('t1', { due: null });
  });

  it('a half-typed or empty date keeps the due date and the menu', async () => {
    const seo = row(SEO_TASK);
    await openMenu(seo, 'Срок');
    const date = query('.tr__menu input[type="date"]', HTMLInputElement, seo);
    date.value = '';
    press(date, 'Enter');
    menuItem(seo, 'Сохранить').click();
    await fixture.whenStable();

    http.expectNone({ method: 'PATCH', url: '/api/todos/t1' });
    expect(seo.querySelector('.tr__menu')).not.toBeNull();
  });

  it('«Отложить» moves the due date to the next workday', async () => {
    const translate = row(TRANSLATE);
    await openMenu(translate, 'Отложить на завтра');
    expect(translate.querySelector('.tr__menu')).toBeNull();
    await expectPatch('t3', { due: '2026-11-06', onDay: true });

    // Friday and Saturday wait for Monday; on Sunday Monday is tomorrow
    for (const [day, label] of [[6, 'Отложить на понедельник'], [7, 'Отложить на понедельник'], [8, 'Отложить на завтра']] as const) {
      vi.setSystemTime(new Date(2026, 10, day, 10));
      window.dispatchEvent(new Event('focus'));
      await fixture.whenStable();
      await openMenu(translate, label);
      await expectPatch('t3', { due: '2026-11-09', onDay: true });
    }
  });

  it('у повторяющегося дела срок — его день, без «до»', async () => {
    await reload(withTodo('t3', { due: '2026-11-05', repeatId: 'r1' }));
    expect(text(query('.tr__due', HTMLElement, row(TRANSLATE)))).toBe('сегодня');
  });

  it('дело «в день» на следующий рабочий день — в конце, бледное и без перетаскивания', async () => {
    await reload(withTodo('t3', { due: '2026-11-06', onDay: true }));
    expect(openTexts()).toEqual([SEO_TASK, MR, SEO_ADMIN]);
    expect(rowTexts('.tl__soon')).toEqual([TRANSLATE]);
    expect(row(TRANSLATE).classList).toContain('tl__row_soon');
    expect(text(query('.tr__due', HTMLElement, row(TRANSLATE)))).toBe('завтра');
  });

  it('дела «в день» позже — под свёрнутой строкой «Позже», по датам', async () => {
    await reload({
      ...STATE,
      todos: STATE.todos.map(item =>
        item.id === 't3' ? { ...item, due: '2027-04-01', onDay: true } : item.id === 't2' ? { ...item, due: '2026-11-20', onDay: true } : item,
      ),
    });
    expect(openTexts()).toEqual([SEO_TASK, SEO_ADMIN]);
    expect(rowTexts('.tl__later')).toEqual([]);
    const toggle = query('.tl__later-toggle', HTMLButtonElement);
    expect(text(toggle)).toBe('Позже 2');
    toggle.click();
    await fixture.whenStable();
    expect(rowTexts('.tl__later')).toEqual([MR, TRANSLATE]);
  });

  it('только дела «позже» — «Открытых дел нет»', async () => {
    await reload({ ...STATE, todos: [todo('t3', TRANSLATE, { due: '2027-04-01', onDay: true })] });
    expect(text(host.querySelector('.tl__empty'))).toBe('Открытых дел нет');
  });

  it('в меню срока — «В этот день» и «До этого дня»', async () => {
    const admin = row(SEO_ADMIN);
    await openMenu(admin, 'Срок');
    expect(menuItem(admin, 'До этого дня').getAttribute('aria-pressed')).toBe('true');
    expect(menuItem(admin, 'В этот день').getAttribute('aria-pressed')).toBe('false');
    menuItem(admin, 'В этот день').click();
    await expectPatch('t4', { onDay: true });

    const translate = row(TRANSLATE);
    await openMenu(translate, 'Срок');
    expect(menuItems(translate).map(text)).not.toContain('В этот день');
  });

  it('новое дело «в пт» — «в день», «до пт» — срок', async () => {
    const field = query('.tl__new', HTMLInputElement);
    type(field, 'Позвонить в пт');
    await fixture.whenStable();
    expect(Array.from(host.querySelectorAll('.tl__chip')).map(text)).toEqual(['срок: завтра ✕']);
    press(field, 'Enter');
    let request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toStrictEqual({ text: 'Позвонить', due: '2026-11-06', onDay: true });
    request.flush({});
    await answerRefresh();

    type(field, 'Позвонить до пт');
    await fixture.whenStable();
    expect(Array.from(host.querySelectorAll('.tl__chip')).map(text)).toEqual(['срок: до завтра ✕']);
    press(field, 'Enter');
    request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toStrictEqual({ text: 'Позвонить', due: '2026-11-06' });
    request.flush({});
    await answerRefresh();
  });

  it('a done todo has neither «Отложить» nor «Повтор»', async () => {
    const done = row(DEVOPS_DONE);
    await openMenu(done);
    const labels = menuItems(done).map(text);
    expect(labels).not.toContain('Отложить на завтра');
    expect(labels).not.toContain('Повтор ▸');
  });

  it('menu sets and removes the time', async () => {
    const translate = row(TRANSLATE);
    await openMenu(translate, 'Время');
    const time = query('.tr__menu input[type="time"]', HTMLInputElement, translate);
    expect(document.activeElement).toBe(time);
    time.value = '';
    press(time, 'Enter');
    await fixture.whenStable();
    http.expectNone({ method: 'PATCH', url: '/api/todos/t3' });
    expect(translate.querySelector('.tr__menu')).not.toBeNull();

    time.value = '11:30';
    press(time, 'Enter');
    await expectPatch('t3', { time: '11:30' });

    const timed = withTodo('t3', { time: '11:30' });
    await reload(timed);
    await openMenu(row(TRANSLATE), 'Время');
    expect(query('.tr__menu input[type="time"]', HTMLInputElement, row(TRANSLATE)).value).toBe('11:30');
    menuItem(row(TRANSLATE), 'Убрать время').click();
    await expectPatch('t3', { time: null });
  });

  it('menu sets, clears and removes the link', async () => {
    const translate = row(TRANSLATE);
    await openMenu(translate, 'Ссылка');
    const link = query('.tr__menu input', HTMLInputElement, translate);
    link.value = ' git.example.com/mr/42 ';
    press(link, 'Enter');
    await expectPatch('t3', { url: 'git.example.com/mr/42' });

    await reload(withTodo('t3', { url: 'https://git.example.com/mr/42' }));
    await openMenu(row(TRANSLATE), 'Ссылка');
    const filled = query('.tr__menu input', HTMLInputElement, row(TRANSLATE));
    expect(filled.value).toBe('https://git.example.com/mr/42');
    filled.value = '';
    press(filled, 'Enter');
    await expectPatch('t3', { url: null });

    await reload(withTodo('t3', { url: 'https://git.example.com/mr/42' }));
    await openMenu(row(TRANSLATE), 'Ссылка');
    menuItem(row(TRANSLATE), 'Убрать ссылку').click();
    await expectPatch('t3', { url: null });
  });

  it('menu «Повтор ▸» makes, changes and removes the rule of a todo', async () => {
    const translate = row(TRANSLATE);
    await openMenu(translate, 'Повтор ▸');
    expect(menuItem(translate, 'Не повторять').classList).toContain('tr__item_current');
    menuItem(translate, 'По будням').click();
    let request = http.expectOne({ method: 'PUT', url: '/api/todos/t3/repeat' });
    expect(request.request.body).toStrictEqual({ days: ['mon', 'tue', 'wed', 'thu', 'fri'] });
    request.flush({});
    await answerRefresh();

    await openMenu(row(TRANSLATE), 'Повтор ▸');
    menuItem(row(TRANSLATE), 'По дням недели').click();
    await fixture.whenStable();
    const days = Array.from(row(TRANSLATE).querySelectorAll('.tr__day'));
    expect(days.map(text)).toEqual(['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс']);
    expect(menuItem(row(TRANSLATE), 'Сохранить').disabled).toBe(true);
    for (const day of [days[4], days[0]]) if (day instanceof HTMLButtonElement) day.click();
    await fixture.whenStable();
    menuItem(row(TRANSLATE), 'Сохранить').click();
    request = http.expectOne({ method: 'PUT', url: '/api/todos/t3/repeat' });
    expect(request.request.body).toStrictEqual({ days: ['mon', 'fri'] });
    request.flush({});
    await answerRefresh();

    const repeated: WorklogState = {
      ...withTodo('t3', { repeatId: 'r1' }),
      repeats: [{ id: 'r1', text: TRANSLATE, days: ['mon', 'fri'], createdAt: AT }],
    };
    await reload(repeated);
    await openMenu(row(TRANSLATE));
    expect(text(row(TRANSLATE).querySelector('.tr__hint'))).toBe('↻ меняется для всех повторов');
    expect(row(MR).querySelector('.tr__hint')).toBeNull();
    menuItem(row(TRANSLATE), 'Повтор ▸').click();
    await fixture.whenStable();
    expect(menuItem(row(TRANSLATE), 'По дням недели').classList).toContain('tr__item_current');
    expect(Array.from(row(TRANSLATE).querySelectorAll('.tr__day_on')).map(text)).toEqual(['пн', 'пт']);
    menuItem(row(TRANSLATE), 'Не повторять').click();
    http.expectOne({ method: 'DELETE', url: '/api/todos/t3/repeat' }).flush({});
    await answerRefresh(repeated);
  });

  it('a note opens under the todo and is edited in place', async () => {
    await reload(withTodo('t3', { note: 'Аня скинула пример' }));
    const translate = row(TRANSLATE);
    const toggle = query('.tr__note-toggle', HTMLButtonElement, translate);
    expect(text(toggle)).toBe('≡ заметка');
    expect(translate.querySelector('.tr__note')).toBeNull();
    toggle.click();
    await fixture.whenStable();
    expect(text(translate.querySelector('.tr__note'))).toBe('Аня скинула пример');
    toggle.click();
    await fixture.whenStable();
    expect(translate.querySelector('.tr__note')).toBeNull();

    toggle.click();
    await fixture.whenStable();
    query('.tr__note', HTMLElement, translate).click();
    await fixture.whenStable();
    let editor = query('.tr__note-edit', HTMLTextAreaElement, translate);
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe('Аня скинула пример');
    editor.value = 'Аня скинула пример\nформат как у списка';
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    await expectPatch('t3', { note: 'Аня скинула пример\nформат как у списка' });
    // the answer to the save above holds the old note
    await reload(withTodo('t3', { note: 'Аня скинула пример' }));

    query('.tr__note', HTMLElement, row(TRANSLATE)).click();
    await fixture.whenStable();
    editor = query('.tr__note-edit', HTMLTextAreaElement, row(TRANSLATE));
    editor.value = 'Аня скинула пример';
    editor.dispatchEvent(new FocusEvent('blur'));
    await fixture.whenStable();
    http.expectNone({ method: 'PATCH', url: '/api/todos/t3' });

    query('.tr__note', HTMLElement, row(TRANSLATE)).click();
    await fixture.whenStable();
    editor = query('.tr__note-edit', HTMLTextAreaElement, row(TRANSLATE));
    editor.value = '  ';
    editor.dispatchEvent(new FocusEvent('blur'));
    await expectPatch('t3', { note: null });
  });

  it('Escape drops a note edit, and the blur after it saves nothing', async () => {
    await reload(withTodo('t3', { note: 'Аня скинула пример' }));
    const translate = row(TRANSLATE);
    query('.tr__note-toggle', HTMLButtonElement, translate).click();
    await fixture.whenStable();
    query('.tr__note', HTMLElement, translate).click();
    await fixture.whenStable();
    const editor = query('.tr__note-edit', HTMLTextAreaElement, translate);
    editor.value = 'другое';
    press(editor, 'Escape');
    editor.dispatchEvent(new FocusEvent('blur'));
    await fixture.whenStable();
    http.expectNone({ method: 'PATCH', url: '/api/todos/t3' });
    expect(translate.querySelector('.tr__note-edit')).toBeNull();
    expect(text(translate.querySelector('.tr__note'))).toBe('Аня скинула пример');
  });

  it('menu «Заметка» opens an empty note in focus; leaving it empty saves nothing', async () => {
    const translate = row(TRANSLATE);
    await openMenu(translate, 'Заметка');
    const editor = query('.tr__note-edit', HTMLTextAreaElement, translate);
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe('');
    editor.dispatchEvent(new FocusEvent('blur'));
    await fixture.whenStable();
    http.expectNone({ method: 'PATCH', url: '/api/todos/t3' });
    expect(translate.querySelector('.tr__note-edit')).toBeNull();
  });

  function type(field: HTMLInputElement, value: string): void {
    field.value = value;
    field.dispatchEvent(new Event('input'));
  }

  it('the new-todo field reads the due date, the time, the requester and the link into chips', async () => {
    const field = query('.tl__new', HTMLInputElement);
    type(field, 'Завести задачу на бэк завтра в 15:00 от Ани https://jira.example.com/browse/APP-7');
    await fixture.whenStable();
    expect(Array.from(host.querySelectorAll('.tl__chip')).map(text)).toEqual(['срок: завтра ✕', '15:00 ✕', 'от Ани ✕', '↗ jira.example.com ✕']);
    expect(text(host.querySelector('.tl__hint'))).toBe('Enter создаст дело «Завести задачу на бэк»');

    press(field, 'Enter');
    const request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toStrictEqual({
      text: 'Завести задачу на бэк',
      due: '2026-11-06',
      onDay: true,
      time: '15:00',
      requestedBy: 'Ани',
      url: 'https://jira.example.com/browse/APP-7',
    });
    request.flush({});
    await answerRefresh();
    expect(field.value).toBe('');
    expect(host.querySelector('.tl__chip')).toBeNull();
    expect(host.querySelector('.tl__hint')).toBeNull();
  });

  it('✕ on a chip leaves its words in the text until the field is used for the next todo', async () => {
    const field = query('.tl__new', HTMLInputElement);
    type(field, 'Завести задачу на бэк завтра');
    await fixture.whenStable();
    query('.tl__chip-x', HTMLButtonElement).click();
    await fixture.whenStable();
    expect(host.querySelector('.tl__chip')).toBeNull();
    press(field, 'Enter');
    let request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toStrictEqual({ text: 'Завести задачу на бэк завтра' });
    request.flush({});
    await answerRefresh();

    type(field, 'Позвонить завтра');
    await fixture.whenStable();
    expect(Array.from(host.querySelectorAll('.tl__chip')).map(text)).toEqual(['срок: завтра ✕']);
    press(field, 'Enter');
    request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toStrictEqual({ text: 'Позвонить', due: '2026-11-06', onDay: true });
    request.flush({});
    await answerRefresh();
  });

  it('clearing the field by hand reads cancelled pieces again', async () => {
    const field = query('.tl__new', HTMLInputElement);
    type(field, 'Позвонить завтра');
    await fixture.whenStable();
    query('.tl__chip-x', HTMLButtonElement).click();
    await fixture.whenStable();
    type(field, '');
    type(field, 'Отчёт в пт');
    await fixture.whenStable();
    expect(Array.from(host.querySelectorAll('.tl__chip')).map(text)).toEqual(['срок: завтра ✕']);
  });

  it('a direction list adds its direction to a parsed todo; a plain line has no chips', async () => {
    fixture.componentRef.setInput('directionId', 'seo');
    await fixture.whenStable();
    const field = query('.tl__new', HTMLInputElement);
    type(field, 'Проверить перевод в 12');
    await fixture.whenStable();
    press(field, 'Enter');
    let request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toStrictEqual({ text: 'Проверить перевод', time: '12:00', directionId: 'seo' });
    request.flush({});
    await answerRefresh();

    type(field, 'Проверить перевод на стенде');
    await fixture.whenStable();
    expect(host.querySelector('.tl__chips')).toBeNull();
    expect(host.querySelector('.tl__hint')).toBeNull();
    press(field, 'Enter');
    request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toStrictEqual({ text: 'Проверить перевод на стенде', directionId: 'seo' });
    request.flush({});
    await answerRefresh();
  });

  it('▶ makes an open todo current and starts a pomodoro; the current one is marked and counts its pomodoros', async () => {
    const prepare = vi.spyOn(TestBed.inject(FocusSignal), 'prepare').mockImplementation(() => undefined);
    expect(row(DEVOPS_DONE).querySelector('.tr__play')).toBeNull();
    query('.tr__play', HTMLButtonElement, row(TRANSLATE)).click();
    expect(prepare).toHaveBeenCalled();
    const request = http.expectOne({ method: 'POST', url: '/api/focus' });
    expect(request.request.body).toStrictEqual({ action: 'start', todoId: 't3' });
    request.flush({});
    const focused: WorklogState = {
      ...STATE,
      focus: { current: { todoId: 't3', phase: 'focus', round: 1, endsAt: new Date(NOW.getTime() + 25 * 60_000).toISOString() }, counts: { t3: 3, d1: 2 }, day: '2026-11-05', today: 5 },
    };
    await answerRefresh(focused);

    expect(row(TRANSLATE).classList).toContain('wl-todo-row_current');
    expect(row(TRANSLATE).querySelector('.tr__play')).toBeNull();
    expect(row(MR).classList).not.toContain('wl-todo-row_current');
    expect(text(row(TRANSLATE).querySelector('.tr__tomatoes'))).toBe('● 3');
    expect(text(row(DEVOPS_DONE).querySelector('.tr__tomatoes'))).toBe('● 2');
    expect(row(MR).querySelector('.tr__tomatoes')).toBeNull();
  });

  it('the menu opens upwards when the row is near the bottom of the pane', async () => {
    const pane = document.createElement('div');
    pane.className = 'pn__body';
    document.body.append(pane);
    pane.append(host);
    vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600));
    const low = row(SEO_ADMIN);
    const high = row(SEO_TASK);
    vi.spyOn(low, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 500, 400, 40));
    vi.spyOn(high, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 400, 40));

    await openMenu(low);
    expect(query('.tr__menu', HTMLElement, low).classList).toContain('tr__menu_up');
    await openMenu(high);
    expect(query('.tr__menu', HTMLElement, high).classList).not.toContain('tr__menu_up');
    pane.remove();
  });

  it('menu «Удалить» deletes the todo and Escape closes the menu', async () => {
    const translate = row(TRANSLATE);
    await openMenu(translate);
    // the open menu holds back the reload into a new version
    document.body.append(host);
    expect(canReloadNow(document)).toBe(false);
    host.remove();
    press(menuItem(translate, 'Срок'), 'Escape');
    await fixture.whenStable();
    expect(translate.querySelector('.tr__menu')).toBeNull();

    await openMenu(translate);
    menuItem(translate, 'Удалить').click();

    http.expectOne({ method: 'DELETE', url: '/api/todos/t3' }).flush(null, { status: 204, statusText: 'No Content' });
    await answerRefresh({ ...STATE, todos: STATE.todos.filter(item => item.id !== 't3') });
    expect(openTexts()).toEqual([SEO_TASK, MR, SEO_ADMIN]);
  });

  it('marks a todo as running in the background, shows since when, and takes the mark off', async () => {
    await openMenu(row(SEO_ADMIN), 'Идёт на фоне');
    const since = new Date(2026, 10, 5, 10, 0).toISOString();
    const request = http.expectOne({ method: 'PATCH', url: '/api/todos/t4' });
    expect(request.request.body).toEqual({ background: true });
    request.flush(todo('t4', SEO_ADMIN, { backgroundSince: since }));
    await answerRefresh({ ...STATE, todos: STATE.todos.map(item => (item.id === 't4' ? { ...item, backgroundSince: since } : item)) });

    const tag = query('.tr__bg', HTMLElement, row(SEO_ADMIN));
    expect([text(tag), tag.title]).toEqual(['⟳ с 10:00', 'Идёт на фоне']);
    expect(row(SEO_ADMIN).classList).toContain('wl-todo-row_bg');
    expect(row(SEO_TASK).classList).not.toContain('wl-todo-row_bg');
    await openMenu(row(SEO_ADMIN), 'Снять «на фоне»');
    await expectPatch('t4', { background: false });
  });

  it('offers no background mark for a done todo', async () => {
    await openMenu(row(DEVOPS_DONE));
    expect(menuItems(row(DEVOPS_DONE)).map(item => text(item))).not.toContain('Идёт на фоне');
  });

  it('hands a todo to the agent and shows the running agent with a way to take the mark off', async () => {
    const seo = row(SEO_ADMIN);
    await openMenu(seo, '✦ Поручить агенту');
    expect(TestBed.inject(AgentSheet).target()).toEqual({ todoId: 't4', directionId: 'seo' });

    const running: WorklogState = {
      ...STATE,
      runs: [{ id: 'r1', template: 'execute', todoId: 't4', directionId: 'seo', branch: 'feature/APP-7301', title: 'x', startedAt: new Date(2026, 10, 5, 14, 20).toISOString() }],
    };
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(running);
    await loading;
    await fixture.whenStable();
    const tag = query('.tr__agent', HTMLElement, row(SEO_ADMIN));
    expect([text(tag), tag.title]).toEqual(['✦ с 14:20', 'Агент работает · ветка feature/APP-7301']);

    await openMenu(row(SEO_ADMIN), 'Снять отметку агента');
    http.expectOne({ method: 'POST', url: '/api/agent/runs/r1/finish' }).flush({});
    await answerRefresh();
  });
  it('клик по сроку и по времени открывает их правку', async () => {
    const seo = row(SEO_TASK);
    query('button.tr__due', HTMLButtonElement, seo).click();
    await fixture.whenStable();
    const date = query('.tr__menu input[type="date"]', HTMLInputElement, seo);
    expect(date.value).toBe('2026-11-03');
    date.value = '2026-11-07';
    press(date, 'Enter');
    await expectPatch('t1', { due: '2026-11-07' });

    await reload(withTodo('t3', { time: '12:00' }));
    const translate = row(TRANSLATE);
    query('button.tr__time', HTMLButtonElement, translate).click();
    await fixture.whenStable();
    expect(query('.tr__menu input[type="time"]', HTMLInputElement, translate).value).toBe('12:00');
  });

  it('✕ на плашках «на фоне» и агента снимает их', async () => {
    const since = new Date(2026, 10, 5, 10, 0).toISOString();
    const running: WorklogState = {
      ...STATE,
      todos: STATE.todos.map(item => (item.id === 't4' ? { ...item, backgroundSince: since } : item)),
      runs: [{ id: 'r1', template: 'execute', todoId: 't4', directionId: 'seo', branch: 'feature/APP-7301', title: 'x', startedAt: new Date(2026, 10, 5, 14, 20).toISOString() }],
    };
    await reload(running);

    query('button[aria-label="Снять «на фоне»"]', HTMLButtonElement, row(SEO_ADMIN)).click();
    const request = http.expectOne({ method: 'PATCH', url: '/api/todos/t4' });
    expect(request.request.body).toStrictEqual({ background: false });
    request.flush({});
    await answerRefresh({ ...running, todos: STATE.todos });

    query('button[aria-label="Снять отметку агента"]', HTMLButtonElement, row(SEO_ADMIN)).click();
    http.expectOne({ method: 'POST', url: '/api/agent/runs/r1/finish' }).flush({});
    await answerRefresh();
  });

  describe('показать дело из палитры', () => {
    const scrolled = vi.fn();

    beforeEach(() => {
      scrolled.mockReset();
      Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrolled });
    });

    afterEach(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });

    async function show(state: WorklogState, id: string): Promise<void> {
      const loading = TestBed.inject(WorklogStore).refresh();
      http.expectOne({ method: 'GET', url: '/api/state' }).flush(state);
      await loading;
      TestBed.inject(Reveal).show('todo', id);
      await fixture.whenStable();
    }

    it('открытое дело на виду и подсвечено, просьба выполнена один раз', async () => {
      await show(STATE, 't3');
      expect(row(TRANSLATE).classList.contains('wl-found')).toBe(true);
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(TestBed.inject(Reveal).target()).toBeNull();
    });

    it('дело из свёрнутого «Позже» раскрывает его', async () => {
      await show(withTodo('t3', { due: '2026-12-20', onDay: true }), 't3');
      expect(row(TRANSLATE).classList.contains('wl-found')).toBe(true);
    });

    it('сделанное сегодня раскрывает «Сделано сегодня»', async () => {
      query('.tl__done-toggle', HTMLButtonElement).click();
      await fixture.whenStable();
      expect(doneTexts()).toEqual([]);
      await show(STATE, 'd1');
      expect(row(DEVOPS_DONE).classList.contains('wl-found')).toBe(true);
    });

    it('список внутри направления чужую просьбу не забирает', async () => {
      fixture.componentRef.setInput('directionId', 'seo');
      await show(STATE, 't1');
      expect(TestBed.inject(Reveal).target()).toEqual({ kind: 'todo', value: 't1' });
      expect(row(SEO_TASK).classList.contains('wl-found')).toBe(false);
    });
  });
});
