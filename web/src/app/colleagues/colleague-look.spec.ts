import { birthdayShown, birthdayTyped } from './colleague-look';

describe('birthdayShown', () => {
  it('месяц без числа — «в октябре»', () => {
    expect(birthdayShown('10')).toBe('в октябре');
    expect(birthdayShown('01')).toBe('в январе');
  });

  it('день и месяц, как раньше', () => {
    expect(birthdayShown('10-05')).toBe('05.10');
    expect(birthdayShown('1990-10-05')).toBe('05.10.1990');
    expect(birthdayShown(undefined)).toBe('');
  });
});

describe('birthdayTyped', () => {
  it('номер месяца — два знака', () => {
    expect(birthdayTyped('10')).toBe('10');
    expect(birthdayTyped('3')).toBe('03');
  });

  it('13 — не месяц', () => {
    expect(birthdayTyped('13')).toBeNull();
    expect(birthdayTyped('0')).toBeNull();
  });

  it('день и месяц, как раньше', () => {
    expect(birthdayTyped('5.3')).toBe('03-05');
    expect(birthdayTyped('05.03.1990')).toBe('1990-03-05');
    expect(birthdayTyped('не дата')).toBeNull();
  });
});
