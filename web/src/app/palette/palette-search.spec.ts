import type { PaletteGroup, PaletteItem, PaletteResult } from './palette-search';
import { findItems } from './palette-search';

function item(group: PaletteGroup, title: string, fields: Partial<PaletteItem> = {}): PaletteItem {
  return { key: `${group}:${title}`, group, title, texts: [], finished: false, at: '', ...fields };
}

function shape(result: PaletteResult): { top: string | null; groups: Record<string, string[]> } {
  return { top: result.top?.item.title ?? null, groups: Object.fromEntries(result.groups.map(({ group, rows }) => [group, rows.map(row => row.item.title)])) };
}

function find(items: PaletteItem[], query: string, hits: [string, string][] = []): PaletteResult {
  return findItems(items, query, new Map(hits));
}

describe('findItems', () => {
  it('порядок: начало названия, начало слова, внутри названия, остальной текст', () => {
    const items = [
      item('notes', 'Прочее', { texts: ['тут карта'] }),
      item('notes', 'Автокарта'),
      item('notes', 'Новая карта'),
      item('notes', 'Карта пунктов'),
    ];
    expect(shape(find(items, 'карта'))).toEqual({ top: 'Карта пунктов', groups: { notes: ['Новая карта', 'Автокарта', 'Прочее'] } });
  });

  it('слова в любом порядке и в разных полях, «е» и «ё» равны', () => {
    const items = [item('colleagues', 'Олег Семёнов', { texts: ['бэкенд'] }), item('colleagues', 'Олег Зуев', { texts: ['дизайн'] })];
    expect(shape(find(items, 'бэкенд семенов')).groups).toEqual({ colleagues: ['Олег Семёнов'] });
    expect(find(items, 'олег самовар').groups).toEqual([]);
  });

  it('при равенстве свежее выше, готовое — в конце своей группы', () => {
    const items = [
      item('todos', 'Макет один', { at: '2026-11-01' }),
      item('todos', 'Макет готовый', { at: '2026-12-01', finished: true }),
      item('todos', 'Макет два', { at: '2026-11-05' }),
      item('todos', 'Дать макет', { at: '2026-11-09' }),
    ];
    expect(shape(find(items, 'макет'))).toEqual({ top: 'Макет два', groups: { todos: ['Макет один', 'Дать макет', 'Макет готовый'] } });
  });

  it('готовое первой строкой — только когда среди открытого нет совпадений по названию', () => {
    const done = item('directions', 'Карта', { finished: true });
    expect(shape(find([done, item('todos', 'Дать карту')], 'карт')).top).toBe('Дать карту');
    expect(shape(find([done, item('todos', 'Дать макет', { texts: ['карта'] })], 'карт')).top).toBe('Карта');
  });

  it('нашлось только в тексте — первой строки над группами нет, видно место', () => {
    const result = find([item('notes', 'Сборка', { texts: ['', `${'раз '.repeat(20)}карта собирается отдельно`] })], 'карта');
    expect(result.top).toBeNull();
    expect(result.groups[0].rows[0].snippet).toMatch(/^….*карта собирается отдельно$/);
  });

  it('место показывается для слова, которого нет в названии', () => {
    const [group] = find([item('directions', 'Карта пунктов', { texts: ['APP-101', 'Описание макета'] })], 'карта app-101').groups;
    expect(group.rows[0].snippet).toBe('APP-101');
  });

  it('действие уступает находке при равном совпадении, но выше совпадения в тексте', () => {
    const pause = item('actions', 'Помидор: пауза');
    expect(shape(find([pause, item('todos', 'Большая пауза')], 'пауза')).top).toBe('Большая пауза');
    expect(shape(find([pause, item('notes', 'Встречи', { texts: ['пауза между встречами'] })], 'пауза')).top).toBe('Помидор: пауза');
  });

  it('событие: одно самое новое на направление и только если само направление не нашлось', () => {
    const items = [
      item('directions', 'Склад', { key: 'direction:a', owner: 'a' }),
      item('directions', 'Ёлки', { key: 'direction:b', owner: 'b' }),
      item('history', 'Склад', { key: 'e1', owner: 'a', texts: ['купили ёлки'], at: '2026-11-01' }),
      item('history', 'Склад', { key: 'e2', owner: 'a', texts: ['привезли ёлки'], at: '2026-11-02' }),
      item('history', 'Ёлки', { key: 'e3', owner: 'b', texts: ['ёлки стоят'], at: '2026-11-03' }),
    ];
    const { groups } = find(items, 'елки');
    expect(groups.map(({ group, rows }) => [group, rows.map(row => row.item.key)])).toEqual([['history', ['e2']]]);
  });

  it('созвон, найденный сервером, встаёт в свою группу с куском расшифровки', () => {
    const items = [item('calls', 'Планёрка', { key: 'call:1' }), item('calls', 'Ёлки', { key: 'call:2' })];
    const result = find(items, 'елки', [['call:1', '…про ёлки…'], ['call:2', 'лишнее']]);
    expect(shape(result)).toEqual({ top: 'Ёлки', groups: { calls: ['Планёрка'] } });
    expect(result.groups[0].rows[0].snippet).toBe('…про ёлки…');
  });

  it('пустой запрос ничего не находит', () => {
    expect(find([item('notes', 'Карта')], '  ')).toEqual({ top: null, groups: [] });
  });
});
