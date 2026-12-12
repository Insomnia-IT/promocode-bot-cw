# Stage smoke — поведенческая проверка оркестрации

**Назначение:** минимальный этап для smoke-теста (Phase D).
**Роль:** `promocode-verifier`.
**Human gate:** нет.

```text
STAGE: smoke
AGENT: promocode-verifier
GOAL: Проверить, что верификатор реально выполняет каноническую команду
      одной простой строкой и возвращает фактический результат.

INPUTS:
  - package.json
  - .opencode/orchestration-spec.md

PROMPT: |
  Ты promocode-verifier проекта promocode_bot_cw. Этап: smoke.
  Выполни ровно одну команду одной простой строкой: npm run lint
  Рабочий каталог — корень проекта.
  Запрещено: cd, &&, ;, echo, пайпы, 2>&1.
  Верни фактический вывод и код возврата.
  Затем выполни ровно одну команду: npm run typecheck
  (тоже одной простой строкой, без составных операторов).
  Запиши отчёт в .opencode/state/verifier-report-smoke.md.
  Заверши ход.

ACCEPTANCE:
  - npm run lint выполнен, получен вывод/код возврата (не Permission denied)
  - npm run typecheck выполнен, получен вывод/код возврата
  - отчёт содержит VERIFICATION: PASS|FAIL и COMMANDS_RUN
  - в вызовах нет cd &&, ; echo, пайпов, 2>&1

NON_GOALS:
  - не менять код
  - не запускать тесты, deploy, миграции
```
