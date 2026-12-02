import type { Colleague } from '../shared/model.ts';

/** an id, the name (with or without `@`, any case), or — unless `exact` — a part of the name only one colleague has */
export function resolveColleague(colleagues: readonly Colleague[], ref: string, exact = false): Colleague {
  const byId = colleagues.find(c => c.id === ref);
  if (byId) return byId;
  const needle = ref.trim().replace(/^@/, '').toLowerCase();
  const byName = colleagues.find(c => c.name.toLowerCase() === needle);
  if (byName) return byName;
  if (exact) throw new Error(`Нужно полное имя или id: ${ref}`);
  const found = colleagues.filter(c => c.name.toLowerCase().includes(needle));
  if (found.length === 1) return found[0];
  if (found.length === 0) throw new Error(`Коллега не найден: ${ref}`);
  throw new Error(`Подходят несколько коллег: ${found.map(c => `${c.id} ${c.name}`).join('; ')}`);
}
