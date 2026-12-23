import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { Direction } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { RELEASES } from '@worklog/whats-new';
import { AgentSheet } from '../core/agent-sheet';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { Tour } from '../onboarding/tour';
import { WhatsNewStore } from '../whats-new/whats-new-store';
import { PaletteStore } from './palette-store';

const AT = '2026-11-01T09:00:00.000Z';

function direction(id: string): Direction {
  return { id, title: id.toUpperCase(), status: 'in_progress', tickets: [], links: [], events: [], order: 0, createdAt: AT, updatedAt: AT };
}

describe('PaletteStore', () => {
  let http: HttpTestingController;

  function setUp(): void {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  }

  async function load(ids: string[]): Promise<void> {
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({ ...EMPTY_STATE, directions: ids.map(direction) });
    await loading;
    TestBed.tick();
  }

  function visit(...ids: string[]): void {
    for (const id of ids) {
      TestBed.inject(TabsStore).openTab(`direction:${id}`);
      TestBed.tick();
    }
  }

  const recent = (): string[] => TestBed.inject(PaletteStore).recent().map(item => item.id);

  beforeEach(() => {
    localStorage.clear();
    setUp();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
    document.body.replaceChildren();
  });

  it('под экскурсией, «Что нового» и поручением не открывается', () => {
    const palette = TestBed.inject(PaletteStore);
    const tour = TestBed.inject(Tour);
    tour.show('welcome');
    palette.toggle();
    expect(palette.open()).toBe(false);
    tour.close();
    http.match(() => true);

    const whatsNew = TestBed.inject(WhatsNewStore);
    whatsNew.shown.set(RELEASES.slice(0, 1));
    palette.toggle();
    expect(palette.open()).toBe(false);
    whatsNew.shown.set(null);

    const sheet = TestBed.inject(AgentSheet);
    sheet.open({});
    palette.toggle();
    expect(palette.open()).toBe(false);
    sheet.close();
    palette.toggle();
    expect(palette.open()).toBe(true);
  });

  it('недавние: последние первыми, без показанного и удалённых, не больше пяти', async () => {
    TestBed.inject(PaletteStore);
    await load(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    visit('a', 'b', 'c', 'd', 'e', 'f', 'g', 'a');
    expect(recent()).toEqual(['g', 'f', 'e', 'd', 'c']);
    await load(['a', 'b', 'c', 'f']);
    expect(recent()).toEqual(['f', 'c', 'b']);
  });

  it('недавние переживают перезапуск окна', async () => {
    TestBed.inject(PaletteStore);
    await load(['a', 'b']);
    visit('a', 'b');
    TestBed.resetTestingModule();
    setUp();
    TestBed.inject(PaletteStore);
    await load(['a', 'b']);
    expect(recent()).toEqual(['a']);
  });

  it('фокус возвращается туда, где был', async () => {
    const palette = TestBed.inject(PaletteStore);
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    palette.toggle();
    field.blur();
    palette.close();
    TestBed.tick();
    expect(document.activeElement).toBe(field);
  });
});
