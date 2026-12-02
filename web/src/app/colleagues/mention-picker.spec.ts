import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Colleague } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';
import { MentionPicker, mentionQuery } from './mention-picker';

const AT = '2026-11-01T09:00:00.000Z';
const PEOPLE: Colleague[] = [
  { id: 'a2', name: 'Олег Смирнов', position: 'Бэкенд-разработчик', areas: ['бэк'], createdAt: AT, updatedAt: AT },
  { id: 'a3', name: 'Марина Соколова', position: 'QA', areas: [], createdAt: AT, updatedAt: AT },
  { id: 'a4', name: 'Игорь Лебедев', areas: [], archivedAt: AT, createdAt: AT, updatedAt: AT },
];

describe('mentionQuery', () => {
  it('слово после @ у курсора, в начале слова', () => {
    expect(mentionQuery('спросить @Оле', 13)).toEqual({ start: 9, query: 'Оле' });
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionQuery('с (@Мар', 7)).toEqual({ start: 3, query: 'Мар' });
    expect(mentionQuery('oleg@ex', 7)).toBeNull();
    expect(mentionQuery('@Олег Смирнов ', 14)).toBeNull();
    expect(mentionQuery('@раз два три четыре', 19)).toBeNull();
    expect(mentionQuery('без собаки', 10)).toBeNull();
  });
});

@Component({
  imports: [MentionPicker],
  template: `<input class="host-field" wlMentionPicker (keydown.enter)="saved.set(field.value)" #field />`,
})
class Host {
  readonly saved = signal<string | null>(null);
}

describe('MentionPicker', () => {
  afterEach(() => {
    document.querySelectorAll('.wl-picker').forEach(list => list.remove());
    TestBed.resetTestingModule();
  });

  async function render(): Promise<{ field: HTMLInputElement; host: Host }> {
    TestBed.configureTestingModule({ imports: [Host], providers: [provideHttpClient(), provideHttpClientTesting()] });
    const loading = TestBed.inject(WorklogStore).refresh();
    TestBed.inject(HttpTestingController).expectOne('/api/state').flush({ ...EMPTY_STATE, colleagues: PEOPLE });
    await loading;
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const field = fixture.nativeElement.querySelector('.host-field');
    if (!(field instanceof HTMLInputElement)) throw new Error('no field');
    return { field, host: fixture.componentInstance };
  }

  function http(): HttpTestingController {
    return TestBed.inject(HttpTestingController);
  }

  function type(field: HTMLInputElement, value: string): void {
    field.value = value;
    field.setSelectionRange(value.length, value.length);
    field.dispatchEvent(new Event('input'));
  }

  function press(field: HTMLInputElement, key: string): void {
    field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }

  function rows(): string[] {
    return [...document.querySelectorAll('.wl-picker__name')].map(row => row.textContent ?? '');
  }

  it('«@мар» показывает Марину; Enter вставляет её, а не сохраняет поле', async () => {
    const { field, host } = await render();
    type(field, 'спросить @мар');
    expect(rows()).toEqual(['Марина Соколова']);
    press(field, 'Enter');
    expect(field.value).toBe('спросить @Марина Соколова ');
    expect(host.saved()).toBeNull();
    expect(document.querySelector('.wl-picker')).toBeNull();
    press(field, 'Enter');
    expect(host.saved()).toBe('спросить @Марина Соколова ');
  });

  it('архивные после действующих, ↓ и Esc', async () => {
    const { field, host } = await render();
    type(field, '@');
    expect(rows()).toEqual(['Марина Соколова', 'Олег Смирнов', 'Игорь Лебедев']);
    press(field, 'ArrowDown');
    expect(document.querySelector('.wl-picker__row_on')?.textContent).toContain('Олег Смирнов');
    press(field, 'Escape');
    expect(document.querySelector('.wl-picker')).toBeNull();
    expect(host.saved()).toBeNull();
  });

  it('две метки подряд остаются раздельными', async () => {
    const { field } = await render();
    type(field, '@Олег');
    press(field, 'Enter');
    type(field, `${field.value}@мар`);
    press(field, 'Enter');
    expect(field.value).toBe('@Олег Смирнов @Марина Соколова ');
    expect(TestBed.inject(WorklogStore).withMentions(field.value.trim())).toBe('@[Олег Смирнов](a2) @[Марина Соколова](a3)');
  });

  it('после вставленного имени набор продолжается, Enter сохраняет поле', async () => {
    const { field, host } = await render();
    type(field, 'позвонить @Олег');
    press(field, 'Enter');
    type(field, `${field.value}завтра`);
    expect(document.querySelector('.wl-picker')).toBeNull();
    press(field, 'Enter');
    expect(host.saved()).toBe('позвонить @Олег Смирнов завтра');
    http().expectNone({ method: 'POST', url: '/api/colleagues' });
  });

  it('склонённое имя не предлагает завести коллегу, Enter уходит полю', async () => {
    const { field, host } = await render();
    type(field, 'спросить @Олегу');
    expect(document.querySelector('.wl-picker')).toBeNull();
    press(field, 'Enter');
    expect(host.saved()).toBe('спросить @Олегу');
  });

  it('незнакомое имя: «＋ Новый коллега» есть, но не выбран — Enter уходит полю', async () => {
    const { field, host } = await render();
    type(field, '@general');
    expect(rows()).toEqual(['＋ Новый коллега «general»']);
    expect(document.querySelector('.wl-picker__row_on')).toBeNull();
    press(field, 'Enter');
    expect(host.saved()).toBe('@general');
  });

  it('⌘Enter при открытом списке уходит полю, курсор внутри слова заменяет слово целиком', async () => {
    const { field, host } = await render();
    type(field, '@мар');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    expect(field.value).toBe('@мар');
    expect(host.saved()).toBeNull();
    field.value = '@Олег и всё';
    field.setSelectionRange(3, 3);
    field.dispatchEvent(new Event('input'));
    press(field, 'Enter');
    expect(field.value).toBe('@Олег Смирнов  и всё');
  });

  it('в адресе выбор не открывается', async () => {
    const { field } = await render();
    type(field, 'oleg@sm');
    expect(document.querySelector('.wl-picker')).toBeNull();
  });
});
