/**
 * Единый каталог всех пользовательских текстов.
 *
 * ВСЕ строки, которые видит пользователь, находятся здесь.
 * Другие файлы НЕ должны содержать пользовательских текстов
 * (кроме конфигурируемых названий кнопок скидок из AppConfig.discountTypes).
 *
 * Тексты перенесены дословно из оригинального бота:
 * https://github.com/Insomnia-IT/promocode_bot/tree/dev
 */

export const TEXTS = {
  /** /start — приветствие */
  start: (name: string): string => `Привет, ${name}! Начнем раздавать подарки? ;)`,

  /** /help — инструкция */
  help: (name: string): string =>
    `Привет ${name}! Я помогу тебе пригласить твоих друзей и подруг, напарников и бродяг к нам на фестиваль! \nЕсли уже готов получить промокод - жми /claim \n`,

  /** /claim — доступ запрещён (пользователь не найден ни в одной роли) */
  claimDenied:
    'Получение промокодов доступно только волонтёрам и организаторам, ' +
    'зарегистрированным на этот год. Обратись к своему HR, чтобы ' +
    'тебя отметили как волонтера или организатора.',

  /** /claim — нет доступных типов скидок (все лимиты 0 для роли) */
  noAvailableTypes: 'У вас нет доступа ни к одному типу скидок.',

  /** /claim — выбор типа скидки */
  chooseDiscountType: 'Выберите тип скидки:',

  /** Нажата кнопка с неизвестным callback_data */
  unknownDiscountType: 'Запрошен неизвестный тип промокода',

  /** Пользователь выбрал тип скидки */
  selectedDiscount: (buttonText: string): string => `Выбран тип промокода: ${buttonText}`,

  /** Лимит промокодов исчерпан */
  limitExceeded: 'Вы исчерпали лимит промокодов данного типа',

  /** Промокоды выбранного типа закончились */
  noCodesLeft: 'Промокоды выбранного типа закончились',

  /** Промокод выдан */
  codeIssued: (code: string): string => `Промокод: ${code}`,

  /** Загрузка файла — ошибка скачивания */
  fileDownloadError: (status: number): string => `Ошибка скачивания: ${status}`,

  /** Загрузка файла — ошибка парсинга */
  fileError: (error: string): string => `Ошибка! ${error}`,

  /** Загрузка файла — успех */
  fileSuccess: (loaded: number, skipped: number, details?: string): string => {
    const base = `Данные успешно загружены. Загружено: ${loaded}.`;
    if (skipped === 0) return base;
    const skipMsg = `Пропущено: ${skipped}.`;
    return details ? `${base} ${skipMsg}\n${details}` : `${base} ${skipMsg}`;
  },

  /** Загрузка файла — провал */
  fileFail: 'Ошибка! Данные не загружены!',
  /** У пользователя не настроен @username в Telegram */
  noUsername:
    'Чтобы получить код, нужно настроить username в ' +
    'своём профиле телеграм, а потом сообщить его ' +
    'своему HR, чтобы он зарегистрировал тебя.',

  /** Операция не разрешена (не админ) */
  notAllowed: 'Вам не позволена эта операция.',

  /** Пользователь не найден ни в Agreemod API, ни в hardcoded-списках */
  userNotFound:
    'Прости, не узнаю тебя. Получение промокодов доступно ' +
    'только волонтёрам и организаторам, зарегистрированным ' +
    'на этот год. Обратись к своему HR, чтобы тебя зарегистрировали. ' +
    'Также это необходимо, если ты менял username в Телеграме. \n\n' +
    'Обрати внимание, что обновление данных после регистрации может занять до часа.',

  /** Антиспам */
  doNotSpam: 'Do not spam',

  /** Устаревшая inline-кнопка (callback query без обработчика) */
  staleCallback: `Кнопка устарела, используйте /claim`,

  // ─── Диалог загрузки ───

  /** Диалог загрузки — незавершённая загрузка */
  uploadExisting: (date: string): string =>
    `У вас есть незавершённая загрузка от ${date}. Продолжить или отменить?`,

  /** Диалог загрузки — выбор типа */
  uploadChooseType: (count: number): string =>
    `Кодов к загрузке: ${count}. К какому типу билетов этот файл?`,

  /** Диалог загрузки — подтверждение */
  uploadConfirm: (typeName: string, loadCount: number, archiveCount: number): string => {
    const lines = [`Операция:\n  • К загрузке: ${loadCount} кодов типа "${typeName}"`];
    if (archiveCount > 0) {
      lines.push(`  • К архивации: ${archiveCount} неиспользованных кодов этого типа`);
    }
    lines.push('Выполнить?');
    return lines.join('\n');
  },

  /** Диалог загрузки — завершено */
  uploadComplete: (loaded: number, archived: number): string =>
    archived > 0
      ? `Загружено: ${loaded}. Архивировано: ${archived}.`
      : `Загружено: ${loaded}.`,

  /** Диалог загрузки — отменено */
  uploadCancelled: `Загрузка отменена.`,

  // ─── /archive ───

  /** /archive — подтверждение */
  archiveConfirm: (typeName: string, count: number): string =>
    `Архивировать ${count} неиспользованных кодов типа "${typeName}"?`,

  /** /archive — завершено */
  archiveComplete: (typeName: string, count: number): string =>
    `Архивировано: ${count} кодов типа "${typeName}".`,
} as const;
