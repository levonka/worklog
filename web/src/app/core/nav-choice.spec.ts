import { TestBed } from '@angular/core/testing';
import { CallNav } from './call-nav';
import { ColleagueNav } from './colleague-nav';

describe('выбор коллеги и созвона переживает перезагрузку', () => {
  afterEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  function reload(): void {
    TestBed.resetTestingModule();
  }

  it('коллега: выбор и открытие сохраняются, сброс — убирается', () => {
    TestBed.inject(ColleagueNav).select('a2');
    reload();
    expect(TestBed.inject(ColleagueNav).selected()).toBe('a2');
    TestBed.inject(ColleagueNav).open('a3');
    reload();
    expect(TestBed.inject(ColleagueNav).selected()).toBe('a3');
    TestBed.inject(ColleagueNav).select(null);
    reload();
    expect(TestBed.inject(ColleagueNav).selected()).toBeNull();
  });

  it('созвон: выбор сохраняется отдельно от коллеги', () => {
    TestBed.inject(CallNav).select('k1');
    TestBed.inject(ColleagueNav).select('a2');
    reload();
    expect(TestBed.inject(CallNav).selected()).toBe('k1');
    expect(TestBed.inject(ColleagueNav).selected()).toBe('a2');
  });
});
