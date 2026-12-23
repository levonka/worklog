import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/** the rules of a stylesheet without comments: selectors and the body of each block */
async function rules(file: string): Promise<{ selectors: string[]; body: string }[]> {
  const text = (await readFile(new URL(file, import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({ selectors: selectors.split(',').map(s => s.trim()), body }));
}

test('styles.scss: поля ввода не полупрозрачные, текст карточек выделяется', async () => {
  const all = await rules('../web/src/styles.scss');
  for (const field of ['input', 'textarea']) {
    const dim = all.filter(r => r.selectors.includes(field) && /opacity/.test(r.body));
    assert.deepEqual(dim, [], `${field} не должен получать opacity из общего правила`);
  }
  const selectable = all.find(r => r.selectors.includes('.wl-selectable'));
  assert.match(selectable?.body ?? '', /user-select:\s*text/);
});

test('заметка коллеги растёт по тексту, а не прокручивается в маленьком поле', async () => {
  const note = (await rules('../web/src/app/colleagues/colleague-card.scss')).filter(r => r.selectors.includes('.cc__note')).map(r => r.body).join('\n');
  assert.match(note, /field-sizing:\s*content/);
  assert.doesNotMatch(note, /max-height/);
});

test('открытое меню не занимает места там, где стоит: соседние кнопки не сдвигаются', async () => {
  const host = (await rules('../web/src/app/context-menu/context-menu.scss')).filter(r => r.selectors.includes(':host')).map(r => r.body).join('\n');
  assert.match(host, /display:\s*contents/);
});
