import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ChatApp } from './chat-app';

const ORIGIN = 'https://chat.example.com';
const LINK = `${ORIGIN}/direct/AbCdEfGhIjKlMnOpQ?msg=Zx9Yw8`;
const OPEN_REQUEST = { method: 'POST', url: '/api/chat-app/open' };

describe('ChatApp', () => {
  let chatApp: ChatApp;
  let http: HttpTestingController;
  let host: HTMLElement;

  async function ready(origin: string | null, app: boolean): Promise<void> {
    const loading = chatApp.load();
    http.expectOne({ method: 'GET', url: '/api/chat-app' }).flush({ origin, app });
    await loading;
  }

  function click(href: string, init: MouseEventInit = {}, inside = false): MouseEvent {
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.target = '_blank';
    const target = inside ? anchor.appendChild(document.createElement('span')) : anchor;
    host.appendChild(anchor);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    target.dispatchEvent(event);
    return event;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    chatApp = TestBed.inject(ChatApp);
    http = TestBed.inject(HttpTestingController);
    host = document.body.appendChild(document.createElement('div'));
    host.addEventListener('click', event => chatApp.handleClick(event));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    host.remove();
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('левый клик по ссылке на чат уходит на сервер вместо браузера', async () => {
    await ready(ORIGIN, true);
    const event = click(LINK);
    expect(event.defaultPrevented).toBe(true);
    const request = http.expectOne(OPEN_REQUEST);
    expect(request.request.body).toEqual({ url: LINK });
    request.flush(null, { status: 204, statusText: 'No Content' });
  });

  it('клик по элементу внутри ссылки тоже считается', async () => {
    await ready(ORIGIN, true);
    expect(click(LINK, {}, true).defaultPrevented).toBe(true);
    http.expectOne(OPEN_REQUEST).flush(null, { status: 204, statusText: 'No Content' });
  });

  it('с клавишей-модификатором, не левой кнопкой и уже отменённый клик не трогает', async () => {
    await ready(ORIGIN, true);
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      expect(click(LINK, init).defaultPrevented).toBe(false);
    }
    host.addEventListener('click', event => event.preventDefault(), { capture: true });
    click(LINK);
    http.expectNone(OPEN_REQUEST);
  });

  it('чужие адреса, подделка поддомена и ссылки не из чата остаются браузеру', async () => {
    await ready(ORIGIN, true);
    for (const href of ['https://other.example.com/direct/olegs', 'https://chat.example.com.evil.example.org/direct/olegs', ORIGIN, 'http://chat.example.com/direct/olegs']) {
      expect(click(href).defaultPrevented).toBe(false);
    }
    const plain = document.createElement('button');
    host.appendChild(plain);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    plain.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    http.expectNone(OPEN_REQUEST);
  });

  it('без приложения, без адреса и до ответа сервера ссылка идёт в браузер', async () => {
    expect(click(LINK).defaultPrevented).toBe(false);
    await ready(ORIGIN, false);
    expect(click(LINK).defaultPrevented).toBe(false);
    await ready(null, true);
    expect(click(LINK).defaultPrevented).toBe(false);
    http.expectNone(OPEN_REQUEST);
  });

  it('ошибка сервера открывает ссылку в браузере', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await ready(ORIGIN, true);
    click(LINK);
    http.expectOne(OPEN_REQUEST).flush({ error: 'нет' }, { status: 409, statusText: 'Conflict' });
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith(LINK, '_blank', 'noopener'));
  });

  it('load не падает без ответа и оставляет браузер', async () => {
    const loading = chatApp.load();
    http.expectOne({ method: 'GET', url: '/api/chat-app' }).flush('down', { status: 502, statusText: 'Bad Gateway' });
    await loading;
    expect(click(LINK).defaultPrevented).toBe(false);
  });
});
