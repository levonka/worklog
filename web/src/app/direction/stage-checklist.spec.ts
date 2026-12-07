import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { Direction, Note, Todo, WorklogState } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';
import { StageChecklist } from './stage-checklist';

const DIRECTION: Direction = {
  id: 'd1',
  title: 'Карта',
  status: 'in_progress',
  stage: 'in_progress',
  tickets: [],
  links: [],
  events: [],
  order: 0,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
};

const NOTE: Note = {
  id: 'n1',
  title: 'Перед ревью',
  body: 'Что сделать:\n1. упростить код\n2. обновить README\n3. написать в чат',
  directionIds: [],
  files: [],
  urls: [],
  beforeStage: 'in_review',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
};

const DONE_README: Todo = { id: 't1', text: 'Обновить README', done: true, doneAt: '2026-11-02T10:00:00.000Z', directionId: 'd1', createdAt: '2026-11-01T10:00:00.000Z' };

const STATE: WorklogState = { ...EMPTY_STATE, directions: [DIRECTION], notes: [NOTE], todos: [DONE_README] };

describe('StageChecklist', () => {
  let fixture: ComponentFixture<StageChecklist>;
  let host: HTMLElement;
  let http: HttpTestingController;

  async function setup(state: WorklogState, direction: Direction = DIRECTION): Promise<void> {
    http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state);
    await loading;
    fixture = TestBed.createComponent(StageChecklist);
    fixture.componentRef.setInput('direction', direction);
    host = fixture.nativeElement;
    await fixture.whenStable();
  }

  function text(element: Element | null): string {
    return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function button(label: string): HTMLButtonElement {
    const found = Array.from(host.querySelectorAll('button')).find(item => text(item) === label);
    if (found === undefined) throw new Error(`button "${label}" not found`);
    return found;
  }

  async function answerTodo(body: object): Promise<void> {
    const request = http.expectOne({ method: 'POST', url: '/api/todos' });
    expect(request.request.body).toEqual(body);
    request.flush({});
    await new Promise(resolve => setTimeout(resolve));
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(STATE);
    await new Promise(resolve => setTimeout(resolve));
    await fixture.whenStable();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [StageChecklist], providers: [provideHttpClient(), provideHttpClientTesting()] });
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  it('свёрнут в строку со счётом; раскрытый даёт пункты в дела по одному', async () => {
    await setup(STATE);

    const head = host.querySelector<HTMLButtonElement>('.sc__head');
    expect([text(head?.querySelector('.sc__title') ?? null), text(head?.querySelector('.sc__count') ?? null)]).toEqual(['Перед «В мерж реквесте»: Перед ревью', '1 из 3 в делах']);
    expect(host.querySelector('.sc__item')).toBeNull();

    head?.click();
    await fixture.whenStable();
    expect(Array.from(host.querySelectorAll('.sc__item'), item => [text(item.querySelector('.sc__text')), text(item.querySelector('.sc__add, .sc__added'))])).toEqual([
      ['упростить код', '＋ в дела'],
      ['обновить README', '✓ в делах'],
      ['написать в чат', '＋ в дела'],
    ]);

    host.querySelector<HTMLButtonElement>('.sc__item .sc__add')?.click();
    await answerTodo({ text: 'упростить код', directionId: 'd1' });
  });

  it('«Добавить все» заводит дела только из недостающих пунктов', async () => {
    await setup(STATE);
    host.querySelector<HTMLButtonElement>('.sc__head')?.click();
    await fixture.whenStable();

    button('Добавить недостающие в дела').click();
    await answerTodo({ text: 'упростить код', directionId: 'd1' });
    await answerTodo({ text: 'написать в чат', directionId: 'd1' });
  });

  it('чек-листа нет, когда следующий этап другой', async () => {
    await setup(STATE, { ...DIRECTION, stage: 'in_review', status: 'in_review' });

    expect(host.querySelector('.sc__head')).toBeNull();
  });
  it('пустой чек-лист не показывается, повторы пунктов слиты в один', async () => {
    const empty: Note = { ...NOTE, id: 'n2', title: 'Пустой', body: '' };
    const twice: Note = { ...NOTE, id: 'n3', title: 'Дважды', body: '- собрать архив\n- Собрать архив' };
    await setup({ ...STATE, notes: [empty, twice] });

    expect(Array.from(host.querySelectorAll('.sc__title'), item => text(item))).toEqual(['Перед «В мерж реквесте»: Дважды']);
    expect(text(host.querySelector('.sc__count'))).toBe('0 из 1 в делах');
  });

  it('второй клик, пока дело заводится, не заводит его ещё раз', async () => {
    await setup(STATE);
    host.querySelector<HTMLButtonElement>('.sc__head')?.click();
    await fixture.whenStable();

    const add = host.querySelector<HTMLButtonElement>('.sc__item .sc__add');
    add?.click();
    await fixture.whenStable();
    expect(add?.disabled).toBe(true);
    add?.click();

    await answerTodo({ text: 'упростить код', directionId: 'd1' });
  });
});
