import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { EMPTY_STATE } from '@worklog/model';
import type { Colleague } from '@worklog/model';
import { ChatDirectsStore } from './chat-directs';
import { WorklogStore } from './worklog-store';

const ORIGIN = 'https://chat.example.com';
const AT = '2026-12-01T10:00:00.000Z';
const OLEG: Colleague = { id: 'a1', name: 'Олег Смирнов', areas: [], chat: `${ORIGIN}/direct/olegs`, chatReadAt: '2026-12-03T09:00:00.000Z', createdAt: AT, updatedAt: AT };

describe('ChatDirectsStore', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('коллега с сообщением новее отметки — непрочитан; отметка сдвинулась — уже нет', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const worklog = TestBed.inject(WorklogStore);
    const chat = TestBed.inject(ChatDirectsStore);
    let loading = worklog.refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({ ...EMPTY_STATE, colleagues: [OLEG] });
    await loading;
    expect(chat.unread().size).toBe(0);
    loading = chat.load();
    http.expectOne({ method: 'GET', url: '/api/chat/directs' }).flush({ origin: ORIGIN, directs: [{ roomId: 'r1', login: 'olegs', messages: 3, lastAt: '2026-12-05T09:00:00.000Z' }], checkedAt: AT, error: null });
    await loading;
    expect([...chat.unread()]).toEqual(['a1']);
    loading = worklog.refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush({ ...EMPTY_STATE, colleagues: [{ ...OLEG, chatReadAt: '2026-12-05T09:00:00.000Z' }] });
    await loading;
    expect(chat.unread().size).toBe(0);
    http.verify();
  });
});
