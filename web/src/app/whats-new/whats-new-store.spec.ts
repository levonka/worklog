import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Direction, Onboarding, WorklogState } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';
import { Tour } from '../onboarding/tour';
import { RELEASES } from '@worklog/whats-new';
import { WhatsNewStore } from './whats-new-store';

const AT = '2026-11-01T09:00:00.000Z';
const NEWEST = RELEASES[0].id;

function direction(id: string, example = false): Direction {
  return { id, title: id, status: 'in_progress', tickets: [], links: [], events: [], order: 0, createdAt: AT, updatedAt: AT, ...(example ? { example: true } : {}) };
}

function state(onboarding: Onboarding, directions: Direction[] = []): WorklogState {
  return { ...EMPTY_STATE, directions, onboarding };
}

describe('WhatsNewStore', () => {
  let http: HttpTestingController;
  const touring = signal<object | null>(null);

  beforeEach(() => {
    touring.set(null);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), { provide: Tour, useValue: { current: touring } }] });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
  });

  async function start(loaded: WorklogState): Promise<WhatsNewStore> {
    const store = TestBed.inject(WhatsNewStore);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(loaded);
    await loading;
    // what the root does once the data is in
    store.autoShow();
    TestBed.tick();
    return store;
  }

  async function expectSeen(id: string): Promise<void> {
    const request = http.expectOne({ method: 'PATCH', url: '/api/onboarding' });
    expect(request.request.body).toStrictEqual({ whatsNewSeen: id });
    request.flush({});
    await new Promise(resolve => setTimeout(resolve));
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state({ whatsNewSeen: id }));
  }

  it('someone who used Worklog before sees every release', async () => {
    const store = await start(state({ tourClosedAt: AT }));
    expect(store.shown()).toEqual(RELEASES);

    store.close();
    expect(store.shown()).toBeNull();
    await expectSeen(NEWEST);
  });

  it('own directions count as using it before', async () => {
    const store = await start(state({}, [direction('d1')]));
    expect(store.shown()).toEqual(RELEASES);
  });

  it('a new install marks the releases seen without showing them', async () => {
    const store = await start(state({ exampleCreatedAt: AT }, [direction('example', true)]));
    expect(store.shown()).toBeNull();
    await expectSeen(NEWEST);
  });

  it('shows only releases newer than the seen one', async () => {
    expect((await start(state({ whatsNewSeen: NEWEST }))).shown()).toBeNull();
  });

  it('an older mark shows the newer releases', async () => {
    const store = await start(state({ whatsNewSeen: '2000-01-01', tourClosedAt: AT }));
    expect(store.shown()).toEqual(RELEASES.filter(release => release.id > '2000-01-01'));
  });

  it('waits for the tour to end', async () => {
    touring.set({});
    const store = await start(state({ tourClosedAt: AT }));
    expect(store.shown()).toBeNull();
    touring.set(null);
    TestBed.tick();
    expect(store.shown()).toEqual(RELEASES);
  });

  it('does nothing on its own until the window asks', async () => {
    const store = TestBed.inject(WhatsNewStore);
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state({ tourClosedAt: AT }));
    await loading;
    TestBed.tick();
    expect(store.shown()).toBeNull();
  });

  it('the sidebar opens the latest release when everything was seen, and closing it writes nothing', async () => {
    const store = await start(state({ whatsNewSeen: NEWEST }));
    store.open();
    expect(store.shown()).toEqual([RELEASES[0]]);
    store.close();
    http.expectNone({ method: 'PATCH', url: '/api/onboarding' });
  });
});
