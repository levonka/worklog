/** the screens of the sidebar, in its order */
export const NAV_TABS = ['todos', 'board', 'history', 'done', 'knowledge', 'colleagues', 'calls'] as const;
export type NavTab = (typeof NAV_TABS)[number];
