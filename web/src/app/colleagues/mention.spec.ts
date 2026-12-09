import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { Colleague, WorklogState } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { ColleagueNav } from '../core/colleague-nav';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { MentionText } from './mention-text';

const AT = '2026-11-01T09:00:00.000Z';
const OLEG: Colleague = { id: 'a2', name: 'Олег Смирнов', position: 'Бэкенд-разработчик', areas: ['бэк'], createdAt: AT, updatedAt: AT };

describe('MentionText', () => {
  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  async function render(text: string, colleagues: Colleague[]): Promise<HTMLElement> {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const state: WorklogState = { ...EMPTY_STATE, colleagues };
    const loading = TestBed.inject(WorklogStore).refresh();
    TestBed.inject(HttpTestingController).expectOne('/api/state').flush(state);
    await loading;
    const fixture = TestBed.createComponent(MentionText);
    fixture.componentRef.setInput('text', text);
    await fixture.whenStable();
    return fixture.nativeElement;
  }

  it('текст и плашка с текущим именем', async () => {
    const host = await render('спросить @[Олег](a2) про статус', [OLEG]);
    expect(host.textContent).toBe('спросить Олег Смирнов про статус');
    expect(host.querySelectorAll('.wl-mention')).toHaveLength(1);
  });

  it('склонённое имя в метке остаётся склонённым', async () => {
    const host = await render('позвонить @[Олегу Смирнову](a2)', [OLEG]);
    expect(host.textContent).toBe('позвонить Олегу Смирнову');
  });

  it('клик по плашке открывает коллегу во вкладке «Коллеги»', async () => {
    const host = await render('@[Олег Смирнов](a2)', [OLEG]);
    host.querySelector<HTMLElement>('.wl-mention')?.click();
    expect(TestBed.inject(ColleagueNav).selected()).toBe('a2');
    expect(TestBed.inject(TabsStore).layout().active).toBe('colleagues');
  });

  it('пропавший коллега — серая плашка с именем из метки, клик ничего не делает', async () => {
    const host = await render('@[Ушедший](zz9)', [OLEG]);
    const chip = host.querySelector<HTMLElement>('.wl-mention');
    expect(chip?.classList.contains('wl-mention_unknown')).toBe(true);
    expect(chip?.textContent).toBe('Ушедший');
    chip?.click();
    expect(TestBed.inject(ColleagueNav).selected()).toBeNull();
  });

  it('наведение показывает карточку с должностью и зонами', async () => {
    const host = await render('@[Олег Смирнов](a2)', [OLEG]);
    vi.useFakeTimers();
    try {
      host.querySelector('.wl-mention')?.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(400);
      TestBed.tick();
      const card = document.querySelector('.mn__card');
      expect(card?.textContent).toContain('Бэкенд-разработчик');
      expect(card?.textContent).toContain('бэк');
      expect(card?.querySelector('button')?.textContent).toBe('Открыть карточку');
    } finally {
      vi.useRealTimers();
    }
  });

  it('наведение: самое старое невыполненное обещание и «ещё N»', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const base = { participantIds: [], guests: ['Пётр'], directionIds: [], attended: true, summary: '', forMe: [], topics: [], open: [], next: [], frames: [], outcomes: [], transcript: '', createdAt: AT, updatedAt: AT };
    const calls = [
      { ...base, id: 'k2', startedAt: '2026-11-20T10:00:00.000Z', promises: [{ id: 'p2', colleagueId: 'a2', text: 'позже' }] },
      { ...base, id: 'k1', startedAt: '2026-11-10T10:00:00.000Z', promises: [{ id: 'p1', colleagueId: 'a2', text: 'раньше' }, { id: 'p0', colleagueId: 'a2', text: 'сделано', doneAt: AT }] },
    ];
    const loading = TestBed.inject(WorklogStore).refresh();
    TestBed.inject(HttpTestingController).expectOne('/api/state').flush({ ...EMPTY_STATE, colleagues: [OLEG], calls });
    await loading;
    const fixture = TestBed.createComponent(MentionText);
    fixture.componentRef.setInput('text', '@[Олег Смирнов](a2)');
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    vi.useFakeTimers();
    try {
      host.querySelector('.wl-mention')?.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(400);
      TestBed.tick();
      expect(document.querySelector('.mn__card-promise')?.textContent).toBe('🤞 обещал: раньше · ещё 1');
    } finally {
      vi.useRealTimers();
    }
  });
});

