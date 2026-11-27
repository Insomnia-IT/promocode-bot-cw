import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.{ts,js}'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'dashboard/**/*.js'],
      /**
       * Целевые пороги. Не блокируют CI, используются как ориентир.
       * handlers.ts и index.ts — интеграционные по природе (grammY runtime),
       * поэтому общий порог установлен на уровне покрытия бизнес-логики.
       */
      thresholds: {
        statements: 80,
        branches: 80,
        functions: 90,
        lines: 75,
      },
    },
  },
});
