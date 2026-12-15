import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MigrationStrip } from './migration-strip';
import { MigrationStore } from './migration-store';

const GET = { method: 'GET', url: '/api/migration' };

describe('MigrationStore', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [MigrationStrip], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('полоса и остальное окно берут режим из одного запроса', async () => {
    TestBed.createComponent(MigrationStrip).detectChanges();
    const store = TestBed.inject(MigrationStore);
    expect(store.mode()).toBeNull();
    http.expectOne(GET).flush({ mode: 'program', clone: null, remind: false });
    await new Promise(resolve => setTimeout(resolve));
    expect(store.mode()).toBe('program');
  });

  it('без ответа сервера режим неизвестен', async () => {
    const store = TestBed.inject(MigrationStore);
    http.expectOne(GET).flush({ error: 'нет' }, { status: 503, statusText: 'Unavailable' });
    await new Promise(resolve => setTimeout(resolve));
    expect(store.mode()).toBeNull();
  });
});
