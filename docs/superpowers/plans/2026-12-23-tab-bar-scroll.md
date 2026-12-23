# Вкладки: минимальная ширина и перемотка - план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** название видно у любой вкладки, непоместившиеся доступны перемоткой.

**Architecture:** чистые функции перемотки в `tab-scroll.ts`, замеры и прокрутка в `TabBar`, остальное - CSS. Режим «только значки» (`tab-width.ts`) удаляется.

**Tech Stack:** Angular 22, CDK drag-drop, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-tab-bar-scroll-design.md`

## Global Constraints

- Вкладка направления 120-200 px; вкладки разделов («Дела», «Доска») не сжимаются: названия у них короткие.
- Стрелки только для мыши: `tabindex="-1"`, `aria-hidden`.
- Плавность только вне «Уменьшения движения» и не во время перетаскивания (CDK листает мелкими шагами).

## Review Focus

- Горизонтальный жест трекпада: остаётся системе, своя прокрутка не вмешивается.
- ⌘ или ⌃ с колесом: масштаб, не перемотка.
- Закрыли чужую вкладку или пришло обновление данных, пока полоса пролистана руками: полоса не прыгает.
- После ⌘R названия приходят позже раскладки и меняют ширину: выбранная вкладка всё равно видна.
- Все вкладки поместились: колесо ничего не перехватывает, стрелок нет.

### Task 1: Перемотка в полосе вкладок

**Files:** Create `web/src/app/tab-bar/tab-scroll.ts`, `tab-scroll.spec.ts`; Modify `tab-bar.{ts,html,scss,spec.ts}`; Delete `tab-width.ts`, `tab-width.spec.ts`

**Interfaces:**
- `hiddenSides(box: { scrollLeft; clientWidth; scrollWidth }): { left: boolean; right: boolean }` - с допуском 1 px на дробные размеры
- `wheelShift(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey' | 'metaKey'>, page: number): number` - 0, когда жест не наш
- `pageStep(page: number): number` - ширина без одной вкладки, но не меньше половины

- [x] Тесты функций и `TabBar` (стрелки по сторонам, листание, колесо, показ выбранной, без прыжка при закрытии чужой), увидеть падение
- [x] Реализация, тесты проходят
- [x] Проверка вживую в демо: много вкладок, светлая и тёмная тема, перетаскивание

### Task 2: Спека и «Что нового»

**Files:** `docs/specs/worklog.md` («Вкладки и разделение»), `shared/whats-new.ts` (выпуск `2026-12-23-3`), `web/public/whats-new/2026-12-23-3/tabs.png`

- [x] Текст, картинка из демо (1080 px, до 580 px и 300 КБ)
- [x] `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`; коммит
