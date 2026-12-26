# Current Context

- **Цель:** Развитие Telegram Mini App (`PonamaryovMV/tgbot`, ветка `main`) — вишлисты, совместные расходы и семейный таск-менеджер «Списки».
- **Репозиторий / ветка:** `PonamaryovMV/tgbot` (`main`)
- **Последнее изменение:** Патч контракта и роутинга модуля «Таски» (`Списки`): добавлены alias-роуты `POST /api/tasks/:id/done|reopen` в `src/tasks/tasks-api.js`, нормализация списков/участников (`role`→`my_role`, `is_archived`→`archived`, `display_name`→`name`, строковые `user_id`) в `src/ui/tasks-state.js` и `src/ui/tasks-modals.js`, cache-busting `?v=20261226-2` в `index.html`.
- **Что работает и проверено:**
  - `npm run test:worker` — exit 0: **20/20** вишлистов, **12/12** расходов, **14/14** задач (добавлен тест роутинга `expenses-worker.js` `fetch()` с HMAC `initData` для `/api/tasks`, `/done`, `/reopen`, подзадач, restore и prefs).
  - `npm run test:browser` — exit 0: `telegramReport` (16), `demoReport` (22), `tasksReport` (**12/12**, добавлен строгий Telegram-session контрактный E2E с проверкой `0` 404 и `pageErrors: []`), вёрстка 320px и 1280px без overflow.
- **Файлы в фокусе:** `src/tasks/tasks-api.js`, `src/ui/tasks-state.js`, `src/ui/tasks-modals.js`, `index.html`, `tests/tasks-api.test.mjs`, `tests/browser-tasks.js`.
- **Следующий шаг:** Проверить в Telegram после автодеплоя Pages/Worker; при необходимости развивать P1/P2 (`T-13`..`T-16`).
