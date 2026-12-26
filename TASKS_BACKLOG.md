# Бэклог модуля «Списки» (Семейный таск-менеджер)

> **Статус:** MVP реализован и проверен (`T-01`..`T-12`)
> **Репозиторий:** `PonamaryovMV/tgbot` (`main`)
> **Зависимости:** Без интеграции с «Вишлистами» и «Совместными расходами» на первом этапе.

---

## 1. Контекст и цель

Расширить существующий Telegram Mini App суперапп третьим модулем — **«Списки»** (семейный планировщик дел). Пользователи смогут создавать общие списки (например, «Семья», «Дом», «Покупки», «Отпуск»), приглашать туда близких, планировать задачи по датам, прикладывать фото и получать напоминания в Telegram с быстрыми кнопками действий.

### Почему так (архитектурный контекст текущего репо)
- Точка входа воркера: [expenses-worker.js](file:///c:/Users/ponam/tgbot/expenses-worker.js) (`wrangler.toml`: `main = "expenses-worker.js"`).
- Авторизация уже работает: `X-Telegram-Init-Data` (HMAC-SHA256) проверяется на каждом API-запросе.
- Есть готовое главное меню супераппа ([src/ui/hub.js](file:///c:/Users/ponam/tgbot/src/ui/hub.js)) и стартовая клавиатура `/start` ([src/expenses/core-api.js](file:///c:/Users/ponam/tgbot/src/expenses/core-api.js)) — добавляем третий модуль `?module=tasks` (`start_param = module_tasks`, инвайты `task_<token>`).
- База данных: **Cloudflare D1** (`env.EXPENSES_DB`, `tg_expenses_d1`). Для задач SQL критически удобнее KV (фильтрация по дате, статусу, исполнителю, спискам и выборка очереди напоминаний). Существующую таблицу `users` переиспользуем.
- Хранение фото: **Cloudflare KV** (`env.DB`) с переиспользованием сжатия Canvas на клиенте ([src/ui/state.js](file:///c:/Users/ponam/tgbot/src/ui/state.js)) и утилит изображений ([src/wishlist/storage.js](file:///c:/Users/ponam/tgbot/src/wishlist/storage.js)). **Важно:** для доступа к фото общих задач нужна отдельная проверка членства в списке (существующий `/api/img/*` ориентирован на права вишлистов).
- Напоминания: в [wrangler.toml](file:///c:/Users/ponam/tgbot/wrangler.toml) сейчас нет `[triggers]` — нужно добавить Cron (например, `*/5 * * * *`) и экспорт `scheduled()` в `expenses-worker.js`.
- UI-каркас: [index.html](file:///c:/Users/ponam/tgbot/index.html) (~61 КБ) и [styles.css](file:///c:/Users/ponam/tgbot/styles.css) (~67 КБ) уже крупные — логику и стили нового модуля держим отдельно (`src/ui/tasks-*.js`, при возможности `tasks.css`).

---

## 2. Зафиксированные решения

| Параметр | Решение |
| --- | --- |
| Название вместо «Проекты» | **Списки** |
| Интеграция с вишлистами / расходами | **Нет** (пока полностью независимый модуль) |
| Быстрый ввод текстом в чат боту | **Нет** (не делаем на этом этапе) |
| Количество групп / списков | Сейчас используется одна группа, но архитектура сразу поддерживает **множество списков** (личный список = список с 1 участником) |
| Фильтрация по датам | **Просроченные**, **Сегодня**, **Неделя**, **Месяц**, **Выбранная дата**, **Без даты** + общий вид по всем спискам |
| Исполнитель | Необязательный: конкретный участник или **«Общая (кто сможет)»**. Фильтр: **Все / Мои / Общие** |
| Напоминания (оба режима) | 1) **Утренняя сводка** на день (вкл/выкл, время, часовой пояс)<br>2) **Точное напоминание** у конкретной задачи (`remind_at`) |
| Кому слать уведомления | Назначенному человеку; если исполнитель не выбран — всем участникам списка. Отдельная галочка: **«Сообщить автору, когда сделают»** |
| Кнопки в напоминании Telegram | Inline-кнопки: `✅ Готово`, `⏰ На завтра`, `⏰ +1 час` |
| Права | **Владелец** (создатель): участники, переименование, архив, удаление любых задач. **Участники**: создание, редактирование, выполнение; удаление своих задач |
| Защита от случайного удаления | Подтверждение + мягкое удаление (`is_deleted`) с toast **«Отменить»**; выполненные задачи скрыты в свёрнутом блоке **«Готово»** |
| Дополнительные детали | Заметка, 1 флаг важности (**обычная / важная**), **эмодзи + цвет** списка, **до 3 фото** на задачу, **теги** (`#дом`, `#аптека`, `#авто`), **повторяющиеся дела**, **мини-чек-лист (подпункты)**, кнопка **«Добавить в Google Календарь»** |
| Дизайн и темы | Базовый стиль **OPTION 02** (цветные вертикальные акценты слева, недельная лента дней, секции `Просрочено / Сегодня / Скоро / Без даты`). Полная поддержка тем из главного меню Hub (**Dark / Light / Amethyst** через CSS-токены `body[data-theme="..."]`) |
| Вид карточки задачи | Настройка пользователя: **Вариант A (Компактная, по умолчанию)** или **Вариант B (С прогрессом чек-листа и бейджами)** |
| Частота Cron | `*/5 * * * *` (проверка напоминаний и утренних сводок каждые 5 минут; задержка точного напоминания 0–4 мин) |

### Как работает Cron (`*/5 * * * *`)
Это расписание внутри Cloudflare Worker, которое запускает функцию `scheduled()` каждые 5 минут в фоне — даже когда Mini App закрыт. За один прогон воркер:
1. Ищет задачи с `remind_at_utc <= now` и `remind_sent_at IS NULL`, отправляет напоминание в Telegram и помечает `remind_sent_at`.
2. Проверяет пользователей, у которых локальное время достигло `digest_time_local` (и `digest_last_sent_date != localToday`), и отправляет утреннюю сводку один раз в день.

Если важна точность до минуты, расписание можно переключить на `* * * * *` (раз в минуту) — логика кода от этого не меняется.

### Google Календарь без OAuth
Для кнопки **«В Google Календарь»** не нужны ключи Google API и сложная авторизация: формируется прямая ссылка `https://calendar.google.com/calendar/render?action=TEMPLATE&text=...&dates=...&details=...`. При нажатии открывается форма уже предзаполненного события (название, дата/время, заметка и подпункты) — работает сразу у любого участника на iOS, Android и в вебе. (Опционально позже можно добавить `.ics` для Apple Calendar.)

---

## 3. Целевая схема данных D1 (черновик `migrations/0004_tasks_schema.sql`)

```sql
-- Списки (долгоживущие пространства; личный список = 1 участник)
CREATE TABLE IF NOT EXISTS task_lists (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '🏠',
  color TEXT NOT NULL DEFAULT '#3b82f6',
  owner_id TEXT NOT NULL REFERENCES users(id),
  invite_token TEXT UNIQUE NOT NULL,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Участники списка
CREATE TABLE IF NOT EXISTS task_list_members (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('OWNER', 'MEMBER')),
  joined_at TEXT NOT NULL,
  UNIQUE(list_id, user_id)
);

-- Задачи
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  assignee_user_id TEXT REFERENCES users(id), -- NULL = «Общая (кто сможет)»
  title TEXT NOT NULL,
  note TEXT,
  is_important INTEGER NOT NULL DEFAULT 0,
  due_date TEXT,                              -- YYYY-MM-DD, NULL = «Без даты»
  remind_at_utc TEXT,                         -- ISO-8601 UTC для Cron
  remind_sent_at TEXT,                        -- защита от дублей
  recurrence_rule TEXT,                       -- NULL | DAILY | WEEKLY | MONTHLY | WEEKDAYS:1,3,5
  notify_creator_on_done INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE')),
  completed_at TEXT,
  completed_by_user_id TEXT REFERENCES users(id),
  is_deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Фото задачи (до 3 штук, сами бинарники в Cloudflare KV)
CREATE TABLE IF NOT EXISTS task_photos (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  image_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Мини-чек-лист (подпункты внутри задачи)
CREATE TABLE IF NOT EXISTS task_subtasks (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  is_done INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Теги задачи (произвольные короткие метки в нижнем регистре)
CREATE TABLE IF NOT EXISTS task_tags (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (task_id, tag)
);

-- Настройки уведомлений, часового пояса и вида карточек пользователя
CREATE TABLE IF NOT EXISTS task_user_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  timezone TEXT NOT NULL DEFAULT 'Europe/Moscow',
  digest_enabled INTEGER NOT NULL DEFAULT 1,
  digest_time_local TEXT NOT NULL DEFAULT '09:00', -- HH:MM
  digest_last_sent_date TEXT,                      -- YYYY-MM-DD локальная дата
  card_view_mode TEXT NOT NULL DEFAULT 'COMPACT' CHECK (card_view_mode IN ('COMPACT', 'PROGRESS')),
  updated_at TEXT NOT NULL
);
```

Индексы:
- `idx_tasks_list_status_due` на `(list_id, is_deleted, status, due_date)`
- `idx_tasks_assignee_status` на `(assignee_user_id, is_deleted, status)`
- `idx_tasks_remind_queue` на `(is_deleted, status, remind_sent_at, remind_at_utc)`
- `idx_task_photos_task_id` на `(task_id, sort_order)`
- `idx_task_subtasks_task_id` на `(task_id, sort_order)`
- `idx_task_tags_tag` на `(tag)`

> **Направление дизайна UI (утверждено — OPTION 02):**
> - Тёмная тема: `#0F141E` фон, карточки `#171E2C`, бирюзовый акцент `#22D3EE` / `#38BDF8`, цветная вертикальная полоса слева (`3px`) по статусу/приоритету.
> - Светлая тема (`body[data-theme="light"]`, выбирается в главном меню Hub): чистый `#F6F7FB` фон, белые карточки `#FFFFFF` с теми же `3px` цветовыми акцентами и высоким контрастом.
> - Аметистовая тема (`body[data-theme="amethyst"]`): адаптация через CSS-токены модуля `tasks.css`.
> - Переключатель вида карточки: **Вариант A (`COMPACT`, по умолчанию)** / **Вариант B (`PROGRESS`)**.

---

## 4. Бэклог реализации

### Этап 0. Каркас модуля и доступ (P0)
- [x] **T-01. Миграция D1 и схема (`src/tasks/schema.js`, `migrations/0004_tasks_schema.sql`)**
  - Таблицы `task_lists`, `task_list_members`, `tasks`, `task_photos`, `task_subtasks`, `task_tags`, `task_user_prefs`, индексы, санитайзеры, ленивая проверка/инициализация таблиц (по паттерну `src/expenses/schema.js`).
  - *Готово, когда:* миграция применяется на чистой и существующей D1 (`tg_expenses_d1`) без ошибок, покрыта unit-тестом.
- [x] **T-02. Подключение в суперапп и `/start`**
  - Добавить `module=tasks` / `start_param = module_tasks` / инвайт `task_<token>` в [src/ui/hub.js](file:///c:/Users/ponam/tgbot/src/ui/hub.js), [src/expenses/core-api.js](file:///c:/Users/ponam/tgbot/src/expenses/core-api.js) и карточку «Списки» на главном экране Hub.
  - *Готово, когда:* из `/start` и Hub открывается пустой экран «Списки», диплинк `task_<token>` корректно маршрутизирует в модуль.

### Этап 1. Списки и участники (P0)
- [x] **T-03. API списков (`src/tasks/lists-api.js`)**
  - `GET /api/tasks/lists` — все списки пользователя + счётчики открытых и просроченных задач.
  - `POST /api/tasks/lists` — создание списка (название, эмодзи, цвет); создатель становится `OWNER`.
  - `PATCH /api/tasks/lists/:id` — переименование, иконка, цвет, архив (только `OWNER`).
  - `POST /api/tasks/lists/:id/invite` — ссылка-приглашение `task_<token>`, вход по токену (`POST /api/tasks/join`).
  - `DELETE /api/tasks/lists/:id/members/:userId` — удаление участника (`OWNER`) или выход из списка (сам участник).
  - Поддержка добавления знакомого через существующий `request_users` (по аналогии с расходами).
- [x] **T-04. Автосоздание первого списка**
  - При первом открытии, если списков нет, предлагать кнопку «Создать семейный список» (или пресеты: «Семья», «Дом», «Покупки»).

### Этап 2. Задачи, фильтры и фото (P0)
- [x] **T-05. API задач (`src/tasks/tasks-api.js`)**
  - `GET /api/tasks?range=overdue|today|week|month|date|nodate|all&date=YYYY-MM-DD&list_id=...&assignee=all|me|unassigned|<userId>&tag=...&include_done=1`
  - `POST /api/tasks` — создание (заголовок, заметка, `list_id`, `assignee_user_id`, `due_date`, `remind_at_utc`, `recurrence_rule`, `is_important`, `notify_creator_on_done`, `tags[]`, `subtasks[]`, `photo_image_ids[]` до 3 шт.).
  - `PATCH /api/tasks/:id` — редактирование, смена статуса `OPEN`/`DONE` (сохраняет `completed_at`, `completed_by_user_id`; при `recurrence_rule` автоматически создаёт следующий экземпляр с новой датой и напоминанием).
  - `PATCH /api/tasks/:id/subtasks/:subId` — быстрое переключение подпункта чек-листа (без полной перезаписи задачи).
  - `DELETE /api/tasks/:id` — мягкое удаление (`is_deleted=1`, права: автор или `OWNER` списка).
  - `POST /api/tasks/:id/restore` — восстановление после случайного удаления (Undo).
  - Проверка прав: любой участник списка может читать/создавать/редактировать/закрывать задачи списка; чужие списки закрыты (`403`).
- [x] **T-06. Фото в задачах (до 3 шт., KV + проверка прав)**
  - Переиспользовать клиентское Canvas-сжатие из [src/ui/state.js](file:///c:/Users/ponam/tgbot/src/ui/state.js) и загрузку в `env.DB`.
  - Валидация лимита: максимум **3 фото на задачу** на клиенте и сервере (`task_photos`).
  - Добавить маршрут `GET /api/tasks/img/:imageId`, который проверяет, что `viewer` состоит в списке, которому принадлежит задача с этим `imageId`.
  - *Готово, когда:* участник списка видит все фото задачи (до 3) и может открывать их в лайтбоксе, а посторонний пользователь получает `403`.
- [x] **T-07a. Базовый UI и темы OPTION 02 (`tasks.css`, `src/ui/tasks-state.js`)**
  - Вынести стили модуля в отдельный `tasks.css` с CSS-токенами под все темы из главного меню Hub (`Dark` по умолчанию, `body[data-theme="light"]`, `body[data-theme="amethyst"]`).
  - Нижняя навигация (4 вкладки): **Задачи**, **Списки**, **Календарь**, **Сигналы** + верхний поиск и кнопка `+` (FAB).
  - Адаптивность 320–1280px без горизонтального переполнения.
- [x] **T-07b. Лента задач, фильтры и просмотр «Все задачи» (`src/ui/tasks-views.js`)**
  - Кликабельная недельная лента дней сверху (с точками-индикаторами задач).
  - Переключатель периода: **`Все (N) · Сегодня · Неделя · Месяц · Дата · Без даты`**. В режиме «Все» и «Сегодня» — группировка по секциям (`ПРОСРОЧЕНО`, `СЕГОДНЯ`, `СКОРО`, `БЕЗ ДАТЫ`).
  - Фильтры исполнителя (`Все / Мои / Общие`), быстрые чипы `#тегов` и поиск по названию/заметке/тегам.
  - Свёрнутый блок **«Выполнено (N)»** с возможностью вернуть задачу в работу.
  - Toast **«Задача удалена · Отменить»** (5 сек).
- [x] **T-07c. Два режима карточки задачи: Вариант A и Вариант B (`src/ui/tasks-views.js`)**
  - **Вариант A (`COMPACT`, по умолчанию):** 1–2 строки — цветная полоса слева, чекбокс, заголовок, дата/время, иконки счётчика чек-листа / фото / повтора, аватар.
  - **Вариант B (`PROGRESS`):** карточка OPTION 02 — статус-бейджи, теги, время, повтор, полоса прогресса чек-листа (`1/3`), быстрая ссылка `GCal`.
  - Переключатель **«Вид карточек: Компактный (A) / С прогрессом (B)»** на вкладке «Сигналы / Настройки» (сохраняется в `task_user_prefs.card_view_mode` + локальный кэш, мгновенно перерисовывает ленту).
- [x] **T-07d. Детальная карточка, создание/редактирование и Google Календарь (`src/ui/tasks-modals.js`)**
  - Клик по задаче открывает нижний лист (sheet) с полной информацией: заметка, кликабельный чек-лист, фото (до 3) с просмотром, теги, повтор, кнопка **«↗ В Google Календарь»** (прямая ссылка `calendar.google.com/calendar/render?...`), переключение выполнения и удаление.
  - Модалка создания/редактирования задачи: название, список, исполнитель, дата, точное время напоминания, повтор, теги, конструктор подпунктов чек-листа, загрузка до 3 фото, заметка, важность, галочка «Сообщить автору, когда сделают».
- [x] **T-07e. Вкладки «Списки» и «Календарь» (`src/ui/tasks-views.js`, `src/ui/tasks-modals.js`)**
  - Вкладка «Списки»: карточки списков со счётчиками, переход ко всем задачам списка, создание нового списка (название, цвет, эмодзи), приглашение по ссылке `task_<token>` и через `request_users`, удаление/выход, архив.
  - Вкладка «Календарь»: сетка месяца с точками задач и список дел на выбранный день.

### Этап 3. Напоминания, утренняя сводка и кнопки в Telegram (P0)
- [x] **T-08. Настройки уведомлений и вида карточек (`GET/PUT /api/tasks/prefs`)**
  - Вкладка «Сигналы / Настройки»: часовой пояс (с автоподстановкой `Intl.DateTimeFormat().resolvedOptions().timeZone`), тумблер утренней сводки, время отправки (`09:00`), а также выбор вида карточек (`COMPACT` — по умолчанию / `PROGRESS`).
- [x] **T-09. Cron-воркер (`src/tasks/reminders.js` + `wrangler.toml`)**
  - Добавить `[triggers] crons = ["*/5 * * * *"]` в [wrangler.toml](file:///c:/Users/ponam/tgbot/wrangler.toml).
  - В `expenses-worker.js` экспортировать `scheduled(event, env, ctx)`.
  - **Точные напоминания:** выбрать открытые задачи с `remind_at_utc <= now` и `remind_sent_at IS NULL`; отправить исполнителю (или всем участникам списка, если `assignee_user_id IS NULL`); сразу пометить `remind_sent_at` для идемпотентности.
  - **Утренняя сводка:** для пользователей с `digest_enabled = 1`, у которых локальное время достигло `digest_time_local` (и `digest_last_sent_date != localToday`), собрать список задач «Просрочено + Сегодня» (личные и общие из их списков) и отправить 1 компактное сообщение.
  - Если включён `notify_creator_on_done = 1` и задачу закрыл не автор — отправить автору короткое уведомление «✅ Имя выполнил(а): …» (мгновенно, без ожидания Cron).
- [x] **T-10. Inline-кнопки в напоминании (`callback_query` в webhook)**
  - К каждому напоминанию по задаче добавлять кнопки:
    - `✅ Готово` (`task_done:<taskId>`) — проверяет членство в списке, отмечает `DONE`, обновляет текст сообщения («Выполнено ✅») и убирает кнопки; при `notify_creator_on_done` уведомляет автора.
    - `⏰ На завтра` (`task_snooze:<taskId>:tomorrow`) — переносит `remind_at_utc` (и `due_date`, если стоял) на +1 день, сбрасывает `remind_sent_at`, отвечает `answerCallbackQuery`.
    - `⏰ +1 час` (`task_snooze:<taskId>:1h`) — сдвигает `remind_at_utc` на +1 час и сбрасывает `remind_sent_at`.
  - В обработчике `callback_query` строго проверять `WEBHOOK_SECRET` (как для обычных апдейтов) и права пользователя `callback_query.from.id`.

### Этап 4. Тесты и проверка (P0)
- [x] **T-11. Backend-тесты (`tests/tasks.test.mjs`)**
  - Права доступа (участник vs посторонний vs владелец списка), мягкое удаление и restore, все диапазоны фильтрации дат (включая границы недели/месяца и таймзоны), выборка очереди напоминаний без дублей, `callback_query` `done`/`snooze`, доступ к фото.
- [x] **T-12. E2E браузерные проверки (`tests/browser-tasks.js`)**
  - Демо- и Telegram-сессия: создание списка, задачи, загрузка/превью фото, фильтры, перенос в «Готово», undo удаления, адаптивность 320–1280px, 0 JS-ошибок.

### Этап 5. Развитие после MVP (P1 / P2)
- [ ] **T-13 (P1). Режим «Покупки» для списка:** быстрое вычёркивание без дат и кнопка «Очистить купленное».
- [ ] **T-14 (P2). Поиск по задачам и заметкам + история/архив списков.**
- [ ] **T-15 (P2). Экспорт `.ics` для Apple Calendar / двусторонняя синхронизация с Google Calendar API (если понадобится автоматическое обновление событий).**
- [ ] **T-16 (P2). Связки с другими модулями (когда понадобится):** задача ↔ событие расходов, задача «Купить подарок» ↔ вишлист.

---

## 5. Риски и на что обратить внимание при реализации
1. **Таймзоны и границы «Сегодня / Неделя / Месяц»:** клиент должен передавать свою локальную дату (`today=YYYY-MM-DD`) или сервер считать её через `task_user_prefs.timezone`, иначе между 00:00 и 03:00 по МСК (UTC+3) задачи будут «съезжать» на другой день.
2. **Дубли уведомлений в Cron:** сначала обновлять `remind_sent_at` / `digest_last_sent_date` условным `UPDATE ... WHERE remind_sent_at IS NULL` (проверяя `changes === 1`), и только потом слать запрос в Telegram API.
3. **Заблокированный бот у участника:** если Telegram вернёт `403` (пользователь не запустил `/start` или заблокировал бота), ловить ошибку и не валить рассылку остальным участникам.
4. **Размер общего фронтенда:** не складывать новый HTML/CSS в уже крупные `index.html`/`styles.css` без необходимости; держать код модуля в `src/ui/tasks-*.js` и отдельном `tasks.css`.

---

## 6. Что потребуется от владельца при выкатке
- **Новую базу D1 и новый KV создавать НЕ нужно:** используются уже существующие `tg_expenses_d1` (`env.EXPENSES_DB`, где уже есть общая таблица `users`) и `env.DB` (для фото задач).
- **Новые секреты / токены не нужны:** Google Календарь работает через прямую ссылку без OAuth, уведомления идут через текущий `BOT_TOKEN`.
- **Действия при деплое:**
  1. Применить миграцию `migrations/0004_tasks_schema.sql` к существующей D1 (`npx wrangler d1 execute tg_expenses_d1 --remote --file=migrations/0004_tasks_schema.sql`) — плюс в коде будет ленивый фолбэк.
  2. Задеплоить Worker (`npx wrangler deploy` или через GitHub Actions), чтобы Cloudflare активировал новый Cron-триггер `*/5 * * * *`.
  3. Проверить в Telegram: `/start` → открыть «Списки», переключить тему в главном меню (Light/Dark), проверить напоминание и кнопки `✓ Готово / Завтра / +1 час`.
