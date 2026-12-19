import { nudgeSidebarWidth, SIDEBAR_COMPACT, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, sidebarWidthFor } from './sidebar-width';

describe('sidebarWidthFor', () => {
  it('keeps a width between the minimum and the maximum as it is', () => {
    expect(sidebarWidthFor(SIDEBAR_DEFAULT)).toBe(SIDEBAR_DEFAULT);
    expect(sidebarWidthFor(SIDEBAR_MIN)).toBe(SIDEBAR_MIN);
    expect(sidebarWidthFor(SIDEBAR_MAX)).toBe(SIDEBAR_MAX);
  });

  it('allows a sidebar wider than the usual one, but not without limit', () => {
    expect(SIDEBAR_MAX).toBeGreaterThan(SIDEBAR_DEFAULT);
    expect(sidebarWidthFor(900)).toBe(SIDEBAR_MAX);
  });

  it('snaps to icons once dragged well below the minimum', () => {
    expect(sidebarWidthFor(100)).toBe(SIDEBAR_COMPACT);
    expect(sidebarWidthFor(0)).toBe(SIDEBAR_COMPACT);
    expect(sidebarWidthFor(-20)).toBe(SIDEBAR_COMPACT);
  });

  it('holds the minimum between the snap point and the minimum', () => {
    expect(sidebarWidthFor(140)).toBe(SIDEBAR_MIN);
  });

  it('rounds to whole pixels and takes the default for a broken value', () => {
    expect(sidebarWidthFor(200.6)).toBe(201);
    expect(sidebarWidthFor(Number.NaN)).toBe(SIDEBAR_DEFAULT);
  });
});

describe('nudgeSidebarWidth', () => {
  it('moves the width by the step', () => {
    expect(nudgeSidebarWidth(200, 16)).toBe(216);
    expect(nudgeSidebarWidth(200, -16)).toBe(184);
  });

  it('goes from icons to the minimum width and from the minimum to icons', () => {
    expect(nudgeSidebarWidth(SIDEBAR_COMPACT, 16)).toBe(SIDEBAR_MIN);
    expect(nudgeSidebarWidth(SIDEBAR_MIN, -16)).toBe(SIDEBAR_COMPACT);
    expect(nudgeSidebarWidth(SIDEBAR_COMPACT, -16)).toBe(SIDEBAR_COMPACT);
  });

  it('stops at the maximum', () => {
    expect(nudgeSidebarWidth(SIDEBAR_MAX, 16)).toBe(SIDEBAR_MAX);
  });
});
