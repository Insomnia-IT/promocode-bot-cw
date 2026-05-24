import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      /**
       * Целевые пороги. Не блокируют CI, используются как ориентир.
       * handlers.ts и index.ts — интеграционные по природе (grammY runtime),
       * поэтому общий порог установлен на уровне покрытия бизнес-логики.
       */
      thresholds: {
        statements: 65,
        branches: 80,
        functions: 75,
        lines: 65,
      },
    },
  },
});
