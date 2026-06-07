/**
 * @vitest-environment node
 * @see src/texts.ts
 */
import { describe, expect, it } from 'vitest';
import { TEXTS } from '../../src/texts';

describe('texts', () => {
  it('start приветствует пользователя', () => {
    expect(TEXTS.start('Alice')).toContain('Alice');
  });

  it('help содержит инструкцию для обычного пользователя', () => {
    const text = TEXTS.help('Bob', false);
    expect(text).toContain('Bob');
    expect(text).toContain('/claim');
    expect(text).not.toContain('/stat');
  });

  it('help для админа показывает админские команды', () => {
    const text = TEXTS.help('Bob', true);
    expect(text).toContain('/stat');
    expect(text).toContain('/metrics');
    expect(text).toContain('/showconfig');
    expect(text).toContain('/archive');
    expect(text).toContain('XLSX');
    expect(text).toContain('CSV');
  });

  it('pendingTypeSelection с категорией percentage', () => {
    const text = TEXTS.pendingTypeSelection(10, '0.2', 'percentage');
    expect(text).toContain('Загружено 10');
    expect(text).toContain('0.2');
    expect(text).toContain('вероятно, проценты');
    expect(text).toContain('Выберите тип скидки');
  });

  it('pendingTypeSelection с категорией fixed', () => {
    const text = TEXTS.pendingTypeSelection(5, '10200', 'fixed');
    expect(text).toContain('Загружено 5');
    expect(text).toContain('10200');
    expect(text).toContain('фиксированная скидка');
  });

  it('pendingTypeSelection с null категорией', () => {
    const text = TEXTS.pendingTypeSelection(3, '200', null);
    expect(text).toContain('Загружено 3');
    expect(text).not.toContain('вероятно');
    expect(text).not.toContain('фиксированная');
  });

  it('pendingTypeSelection с null rawValue', () => {
    const text = TEXTS.pendingTypeSelection(3, null, null);
    expect(text).toBe(
      'Загружено 3 промокодов.\n\nВыберите тип скидки, чтобы завершить загрузку, или нажмите «Отмена»:'
    );
  });

  it('pendingBlocked содержит количество и подсказку', () => {
    expect(TEXTS.pendingBlocked(7, null, null)).toContain('7');
    expect(TEXTS.pendingBlocked(7, null, null)).toContain('незавершённая загрузка');
    expect(TEXTS.pendingBlocked(5, '0.2', 'percentage')).toContain('0.2');
    expect(TEXTS.pendingBlocked(5, '0.2', 'percentage')).toContain('вероятно, проценты');
    expect(TEXTS.pendingBlocked(5, '10200', 'fixed')).toContain('фиксированная скидка');
  });

  it('pendingBlocked с неизвестной категорией', () => {
    const text = TEXTS.pendingBlocked(3, '200', null);
    expect(text).toContain('3');
    expect(text).toContain('200');
    expect(text).not.toContain('вероятно');
    expect(text).not.toContain('фиксированная');
    expect(text).toContain('Сначала выберите тип скидки');
  });

  it('codesAdded с архивацией', () => {
    expect(TEXTS.codesAdded(5, '20%', 2)).toContain('5');
    expect(TEXTS.codesAdded(5, '20%', 2)).toContain('20%');
    expect(TEXTS.codesAdded(5, '20%', 2)).toContain('Архивировано старых: 2');
  });

  it('codesAdded без архивации', () => {
    expect(TEXTS.codesAdded(5, 'Цена первой волны', 0)).not.toContain('Архивировано');
  });

  it('uploadCancelled', () => {
    expect(TEXTS.uploadCancelled).toBe('Загрузка отменена.');
  });

  it('noParticipation содержит имя и текст отказа', () => {
    const text = TEXTS.noParticipation('Иван');
    expect(text).toContain('Иван');
    expect(text).toContain('зарегистрированным');
    expect(text).toContain('HR');
  });

  it('noUsername', () => {
    expect(TEXTS.noUsername).toContain('username');
  });
});
