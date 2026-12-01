// the «Что нового» releases: read by the window and by scripts/whats-new.test.ts; no imports

export const WHATS_NEW_TINTS = ['blue', 'purple', 'orange', 'teal', 'green', 'gray'] as const;
export type WhatsNewTint = (typeof WHATS_NEW_TINTS)[number];

export interface WhatsNewItem {
  title: string;
  /** one line under the title in the list */
  subtitle: string;
  text: string;
  /** one character on the tinted tile */
  icon: string;
  tint: WhatsNewTint;
  /** from the site root: whats-new/<release id>/<name>.png, 1080 px wide, taken in the demo */
  image: string;
  alt: string;
}

export interface Release {
  /** YYYY-MM-DD, a suffix -2 for a second one that day; compared as text */
  id: string;
  /** YYYY-MM-DD */
  date: string;
  items: WhatsNewItem[];
}

/** newest first */
export const RELEASES: readonly Release[] = [
  {
    id: '2026-12-01',
    date: '2026-12-01',
    items: [
      {
        title: 'Дела на фоне',
        subtitle: 'Видно, что идёт параллельно',
        text: 'Запустили что-то долгое по делу, например ревью или сборку? Выберите в меню дела «Идёт на фоне». В строке вкладок появится «⟳ на фоне» со списком всего, что сейчас идёт само, вместе с работающими агентами. Отметка снимается крестиком или когда дело готово.',
        icon: '⟳',
        tint: 'teal',
        image: 'whats-new/2026-12-01/background.png',
        alt: 'Счётчик «2 на фоне» в строке вкладок и облачко со списком дел на фоне',
      },
    ],
  },
  {
    id: '2026-11-30',
    date: '2026-11-30',
    items: [
      {
        title: 'Текущее дело и помидоры',
        subtitle: 'Таймер в строке вкладок',
        text: 'Нажмите ▶ у дела, и оно станет текущим, а в строке вкладок пойдёт помидор на 25 минут. О конце помидора и перерыва скажут звук и уведомление, а дело запомнит, сколько помидоров на него ушло.',
        icon: '▶',
        tint: 'blue',
        image: 'whats-new/2026-11-30/focus.png',
        alt: 'Таблетка текущего дела с таймером и облачко с кольцом помидора',
      },
      {
        title: 'Быстрый ввод',
        subtitle: '«завтра в 15 от Ани»',
        text: 'Пишите дело как говорите: срок, время, «от кого» и ссылка сами раскладываются по полям. Что распознано, видно плашками до Enter, а ✕ оставит слова в тексте.',
        icon: '⌨',
        tint: 'purple',
        image: 'whats-new/2026-11-30/quick-input.png',
        alt: 'Строка нового дела с плашками срока, времени, «от кого» и ссылки',
      },
      {
        title: 'Заметка к делу',
        subtitle: 'Контекст прямо под делом',
        text: 'Пара строк контекста раскрывается под делом и правится прямо там. Добавить заметку можно из меню дела, а при поручении дела агенту она уходит вместе с ним.',
        icon: '≡',
        tint: 'orange',
        image: 'whats-new/2026-11-30/note.png',
        alt: 'Дело с раскрытой заметкой',
      },
      {
        title: 'Отложить',
        subtitle: 'На следующий рабочий день',
        text: 'Один пункт меню переносит срок дела на завтра, а в пятницу — сразу на понедельник.',
        icon: '→',
        tint: 'teal',
        image: 'whats-new/2026-11-30/postpone.png',
        alt: 'Меню дела с пунктом «Отложить до завтра»',
      },
      {
        title: 'Ссылка, время, повтор',
        subtitle: 'Теперь и из меню дела',
        text: 'Ссылку, время и повтор можно поставить и поменять у уже записанного дела. Правка повторяющегося дела меняет и само правило — кроме срока.',
        icon: '↗',
        tint: 'green',
        image: 'whats-new/2026-11-30/repeat.png',
        alt: 'Меню повтора дела с выбранными днями недели',
      },
      {
        title: '«Сделано сегодня» раскрыто',
        subtitle: 'Сделанное за день видно сразу',
        text: 'Список сделанного сегодня под делами открыт с самого начала; свернуть его по-прежнему можно.',
        icon: '✓',
        tint: 'gray',
        image: 'whats-new/2026-11-30/done-today.png',
        alt: 'Раскрытый список «Сделано сегодня» под делами',
      },
    ],
  },
];
