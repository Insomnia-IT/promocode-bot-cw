/**
 * Публичная конфигурация бота (коммитится в git).
 *
 * Эти настройки общие для всех окружений (staging / production).
 * Секреты (BOT_TOKEN, WEBHOOK_SECRET, AGREEMOD_*) хранятся отдельно —
 * через .vars-файлы (--secrets-file при деплое) или .dev.vars для локальной разработки.
 */

import type { AppPublicConfig } from './src/config';

const appConfig: AppPublicConfig = {
  /** Интервал антиспама в секундах (защита от двойного нажатия кнопок) */
  requestLimitSeconds: 0.5,

  /**
   * Идентификация HR-волонтёра в Agreemod API.
   * - v2: названия ролей через запятую (из participation_role.name в базе Agreemod)
   * - v1: UUID направления HR_SERVICE (опционально, для обратной совместимости)
   */
  hrRoleNames: [],
  hrDirectionUuid: '25cbe86e-2a0f-4685-b0b1-b8d496d96923',

  /** Лимиты (-1 = безлимит, 0 = нет доступа, N = лимит) */
  limits: {
    org:       { total: -1, percentage: -1, first_wave_price: -1, minimal_price: -1 },
    hr:        { total: -1, percentage: -1, first_wave_price: 0,  minimal_price: 0 },
    volunteer: { total: 5,  percentage: 5,  first_wave_price: 0,  minimal_price: 0 },
  },

  /** Тексты кнопок скидок в /claim */
  discountButtons: {
    percentage:       '20%',
    first_wave_price: 'Цена первой волны',
    minimal_price:    'Минимальная цена',
  },
};

export default appConfig;
