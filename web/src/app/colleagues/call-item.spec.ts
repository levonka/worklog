import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { Agreement, Call, Colleague, Direction, WorklogState } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { EventFeed } from '../direction/event-feed';
import { WorklogStore } from '../core/worklog-store';
import { CallItem } from './call-item';

const AT = '2026-11-01T09:00:00.000Z';
const OLEG: Colleague = { id: 'a2', name: 'Олег Смирнов', areas: [], createdAt: AT, updatedAt: AT };
const CALL: Call = {
  id: 'k1',
  startedAt: '2026-12-01T12:00:00.000Z',
  durationMin: 30,
  participantIds: ['a2'],
  guests: [],
  directionIds: ['d1'],
  attended: true,
  forMe: [],
  topics: [],
  promises: [],
  open: [],
  next: [],
  frames: [],
  summary: 'формат статуса с @[Олег Смирнов](a2)',
  outcomes: ['бэк отдаёт status'],
  transcript: '',
  transcriptChars: 12,
  createdAt: AT,
  updatedAt: AT,
};
const AGREEMENT: Agreement = { id: 'g1', date: '2026-11-28', text: '409 — «повторите позже»', participantIds: ['a2'], directionId: 'd1', createdAt: AT };
const DIRECTION: Direction = {
  id: 'd1',
  title: 'Карта',
  status: 'in_progress',
  tickets: [],
  links: [],
  events: [{ id: 'e1', at: '2026-11-30T10:00:00.000Z', text: 'сверстал виджет', source: 'manual', kind: 'note' }],
  order: 0,
  createdAt: AT,
  updatedAt: AT,
};
const STATE: WorklogState = { ...EMPTY_STATE, colleagues: [OLEG], calls: [CALL], agreements: [AGREEMENT], directions: [DIRECTION] };

describe('CallItem и лента направления', () => {
  let http: HttpTestingController;

  async function load(): Promise<void> {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne('/api/state').flush(STATE);
    await loading;
  }

  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  async function callItem(): Promise<HTMLElement> {
    await load();
    const fixture = TestBed.createComponent(CallItem);
    fixture.componentRef.setInput('call', CALL);
    await fixture.whenStable();
    return fixture.nativeElement;
  }

  function button(host: HTMLElement, text: string): HTMLButtonElement {
    const found = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text));
    if (found === undefined) throw new Error(`${text} not found`);
    return found;
  }

  it('лента: созвон, событие и договорённость по времени, новое сверху', async () => {
    await load();
    const fixture = TestBed.createComponent(EventFeed);
    fixture.componentRef.setInput('direction', DIRECTION);
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    const items = [...host.querySelectorAll('.ef__event')].map(li => (li.classList.contains('ef__event_block') ? 'call' : li.textContent?.includes('🤝') ? 'agreement' : 'event'));
    expect(items).toEqual(['call', 'event', 'agreement']);
  });

  it('раскрытие и расшифровка по запросу', async () => {
    const host = await callItem();
    expect(host.textContent).toContain('Итоги: 1');
    host.querySelector<HTMLElement>('.ci__head')?.click();
    TestBed.tick();
    expect(host.querySelector('.ci__outcomes')?.textContent).toContain('бэк отдаёт status');
    button(host, 'Расшифровка').click();
    http.expectOne({ method: 'GET', url: '/api/calls/k1' }).flush({ ...CALL, transcript: 'Олег: привет' });
    await new Promise(resolve => setTimeout(resolve));
    TestBed.tick();
    expect(host.querySelector('.ci__transcript')?.textContent).toBe('Олег: привет');
  });

  it('правка итогов: пустые строки выкидываются, без изменений — без запроса', async () => {
    const host = await callItem();
    host.querySelector<HTMLElement>('.ci__head')?.click();
    TestBed.tick();
    button(host, 'Править').click();
    TestBed.tick();
    button(host, 'Сохранить').click();
    http.expectNone({ method: 'PATCH' });
    TestBed.tick();
    button(host, 'Править').click();
    TestBed.tick();
    const [, outcomes] = host.querySelectorAll('textarea');
    outcomes.value = 'а\n\n  б  ';
    button(host, 'Сохранить').click();
    const patch = http.expectOne({ method: 'PATCH', url: '/api/calls/k1' });
    expect(patch.request.body).toEqual({ summary: 'формат статуса с @[Олег Смирнов](a2)', outcomes: ['а', 'б'] });
  });
});
