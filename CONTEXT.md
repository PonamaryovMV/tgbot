# Current Context

- **Цель:** Развитие Telegram Mini App (`PonamaryovMV/tgbot`, ветка `main`) — вишлисты, совместные расходы и семейный таск-менеджер «Списки».
- **Репозиторий / ветка:** `PonamaryovMV/tgbot` (`main`)
- **Последнее изменение:** Завершена и полностью проверена реализация MVP модуля **«Списки»** (`T-01`..`T-12`):
  - **Backend (D1 + KV + Cron):** схема `migrations/0004_tasks_schema.sql` и `src/tasks/schema.js` (210 строк), роутер `src/tasks/router.js` (38 строк), API списков и инвайтов `src/tasks/lists-api.js` (313 строк), API задач/подзадач/повторов/фото/prefs `src/tasks/tasks-api.js` (334 строки), Cron-напоминания, утренний дайджест и inline-кнопки `src/tasks/reminders.js` (283 строки).
  - **Frontend (OPTION 02 + темы Hub Dark/Light/Amethyst):** `tasks.css` (208 строк), `src/ui/tasks-state.js` (286 строк), `src/ui/tasks-helpers.js` (287 строк), `src/ui/tasks-views.js` (312 строк), `src/ui/tasks-modals.js` (343 строки). Поддержаны режимы карточек `COMPACT` (Вариант A, по умолчанию) и `PROGRESS` (Вариант B), фильтры по периоду/исполнителю/`#тегам`, Google Календарь без OAuth, Undo удаления.
  - **E2E тесты:** добавлен `tests/browser-tasks.js`, подключён к `tests/browser-runner.mjs` (`tasksReport`).
- **Что работает и проверено:**
  - `npm run test:worker` — exit 0: **20/20** групп тестов вишлистов, **12/12** тестов расходов, **13/13** тестов задач.
  - `npm run test:browser` — exit 0: `telegramReport` (16 проверок), `demoReport` (22 проверки), `tasksReport` (11 проверок, `pageErrors: []`), вёрстка 320px и 1280px без горизонтального переполнения.
- **Файлы в фокусе:** `migrations/0004_tasks_schema.sql`, `src/tasks/*.js`, `src/ui/tasks-*.js`, `tasks.css`, `tests/browser-tasks.js`, `tests/browser-runner.mjs`, `TASKS_BACKLOG.md`.
- **Следующий шаг:** Применить `migrations/0004_tasks_schema.sql` к `tg_expenses_d1`, задеплоить Worker с Cron `*/5 * * * *`, проверить в Telegram; при необходимости развивать P1/P2 (`T-13`..`T-16`).
