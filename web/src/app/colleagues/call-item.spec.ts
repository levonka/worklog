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

  it('свёрнутая строка: название и «не прочитано», раскрытие — карточка созвона', async () => {
    await load();
    const fixture = TestBed.createComponent(CallItem);
    fixture.componentRef.setInput('call', { ...CALL, title: 'Планёрка', attended: false });
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('.ci__title')?.textContent).toBe('Планёрка');
    expect(host.textContent).toContain('не прочитано');
    expect(host.querySelector('.wl-call-card')).toBeNull();
    host.querySelector<HTMLElement>('.ci__head')?.click();
    TestBed.tick();
    expect(host.querySelector('.wl-call-card .ccd__list')?.textContent).toContain('бэк отдаёт status');
  });

  it('созвон с двумя направлениями — в ленте каждого', async () => {
    const other: Direction = { ...DIRECTION, id: 'd2', title: 'Промокоды', events: [] };
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne('/api/state').flush({ ...STATE, directions: [DIRECTION, other], calls: [{ ...CALL, directionIds: ['d1', 'd2'] }] });
    await loading;
    for (const direction of [DIRECTION, other]) {
      const fixture = TestBed.createComponent(EventFeed);
      fixture.componentRef.setInput('direction', direction);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('.ef__event_block')).not.toBeNull();
    }
  });

  it('карточка в правке не сворачивается по клику на шапку', async () => {
    const host = await callItem();
    const head = host.querySelector<HTMLElement>('.ci__head');
    head?.click();
    TestBed.tick();
    button(host, 'Править').click();
    TestBed.tick();
    head?.click();
    TestBed.tick();
    expect(host.querySelector('[aria-label="Название"]')).not.toBeNull();
    expect(head?.getAttribute('aria-disabled')).toBe('true');
    button(host, 'Отмена').click();
    TestBed.tick();
    head?.click();
    TestBed.tick();
    expect(host.querySelector('.wl-call-card')).toBeNull();
  });
});

