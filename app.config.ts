/**
 * Публичная конфигурация бота (коммитится в git).
 *
 * Эти настройки общие для всех окружений (staging / production).
 * Секреты (BOT_TOKEN, WEBHOOK_SECRET, AGREEMOD_*, ADMINS) хранятся отдельно —
 * через .vars-файлы (--secrets-file при деплое) или .dev.vars для локальной разработки.
 */

import type { AppPublicConfig } from './src/config';

const appConfig: AppPublicConfig = {
  /** Интервал антиспама в секундах (защита от двойного нажатия кнопок) */
  requestLimitSeconds: 0.5,

  /**
   * UUID HR-направления в базе Agreemod для идентификации HR-волонтёров.
   *
   * Используется direction-based HR-детекция: проверяем наличие этого UUID
   * в массивах volunteer/organize ответа /contacts/search.
   *
   * На текущий момент Agreemod API возвращает названия ролей вместо UUID направлений
   * (баг agreemod_v2). Пока баг не исправлен — используется fallback на hardcoded-списки.
   * После фикса API этот UUID начнёт работать автоматически.
   */
  hrDirectionUuid: '5597c445-8212-4852-a73a-237fe0afb812',

  /**
   * Виды скидок (подтипы билетов).
   *
   * category: 'percentage' | 'fixed'
   *   - percentage: процентная скидка, не архивируется при загрузке новых кодов
   *   - fixed: фиксированная цена, архивируется по запросу администратора
   *
   * При добавлении нового вида — добавить запись в массив, задеплоить.
   */
  discountTypes: [
    { id: 'percentage', buttonText: '20%', category: 'percentage' as const },
    { id: 'first_wave_price', buttonText: 'Цена первой волны', category: 'fixed' as const },
    { id: 'minimal_price', buttonText: 'Минимальная цена', category: 'fixed' as const },
  ],

  /** Лимиты (-1 = безлимит, 0 = нет доступа, N = лимит) */
  limits: {
    org: { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
    hr: { total: -1, percentage: -1, first_wave_price: 0, minimal_price: 0 },
    volunteer: { total: 5, percentage: 5, first_wave_price: 0, minimal_price: 0 },
  },

  /** Максимальное количество кодов в одном файле загрузки (защита от мусорных файлов) */
  maxUploadCodes: 20000,
};

export default appConfig;
