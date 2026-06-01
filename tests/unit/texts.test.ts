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

  it('help содержит инструкцию', () => {
    const text = TEXTS.help('Bob');
    expect(text).toContain('Bob');
    expect(text).toContain('/claim');
  });

  it('fileSuccess без пропусков', () => {
    expect(TEXTS.fileSuccess(10, 0)).toBe('Данные успешно загружены. Загружено: 10.');
  });

  it('fileSuccess с пропусками без деталей', () => {
    expect(TEXTS.fileSuccess(10, 3)).toContain('Пропущено: 3.');
  });

  it('fileSuccess с пропусками и деталями', () => {
    const result = TEXTS.fileSuccess(10, 3, 'строка 1: ошибка\nстрока 2: ошибка');
    expect(result).toContain('Пропущено: 3.');
    expect(result).toContain('строка 1: ошибка');
  });

  it('uploadMissingType перечисляет типы', () => {
    expect(TEXTS.uploadMissingType('20%, FP, MP')).toContain('20%, FP, MP');
  });

  it('archiveConfirm показывает тип и количество', () => {
    const text = TEXTS.archiveConfirm('FP', 5);
    expect(text).toContain('5');
    expect(text).toContain('FP');
  });

  it('archiveComplete показывает тип и количество', () => {
    const text = TEXTS.archiveComplete('20%', 10);
    expect(text).toContain('10');
    expect(text).toContain('20%');
  });
});
