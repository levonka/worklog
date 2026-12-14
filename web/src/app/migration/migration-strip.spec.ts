import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { MigrationView } from '@worklog/model';
import { MigrationStrip } from './migration-strip';

const GET = { method: 'GET', url: '/api/migration' };
const DISMISS = { method: 'POST', url: '/api/migration/dismiss' };
const CLONE = '/Users/someone/worklog';

describe('MigrationStrip', () => {
  let fixture: ComponentFixture<MigrationStrip>;
  let http: HttpTestingController;
  let host: HTMLElement;

  afterEach(() => {
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function load(view: MigrationView): Promise<void> {
    TestBed.configureTestingModule({ imports: [MigrationStrip], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MigrationStrip);
    host = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne(GET).flush(view);
    await settle();
  }

  const strip = (): HTMLElement | null => host.querySelector('.mgs');
  const hide = (): HTMLButtonElement | null => host.querySelector('.mgs__hide');

  it('показывает путь старой копии и фразу для агента, когда пора напомнить', async () => {
    await load({ mode: 'program', clone: CLONE, remind: true });
    expect(host.querySelector('.mgs__text')?.textContent?.trim()).toBe(`Старая копия Worklog ещё на диске: ${CLONE}. Если всё на месте, её можно удалить.`);
    expect(host.querySelector('.mgs .pr__text')?.textContent?.trim()).toBe('удали старую копию worklog');
    expect(hide()?.textContent?.trim()).toBe('Скрыть');
  });

  it('без напоминания полосы нет', async () => {
    await load({ mode: 'program', clone: CLONE, remind: false });
    expect(strip()).toBeNull();
  });

  it('«Скрыть» шлёт запрос и прячет полосу', async () => {
    await load({ mode: 'program', clone: CLONE, remind: true });
    hide()?.click();
    fixture.detectChanges();
    expect(strip()).toBeNull();
    http.expectOne(DISMISS).flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    expect(strip()).toBeNull();
  });

  it('без ответа сервера полосы нет', async () => {
    TestBed.configureTestingModule({ imports: [MigrationStrip], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MigrationStrip);
    host = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne(GET).flush({ error: 'нет' }, { status: 503, statusText: 'Unavailable' });
    await settle();
    expect(strip()).toBeNull();
  });
});
