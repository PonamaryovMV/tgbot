import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { TASK_SCHEMA_STATEMENTS } from "../src/tasks/schema.js";
import { runTasksCron, tryHandleTasksCallbackQuery } from "../src/tasks/reminders.js";
import { buildSuperappStartKeyboard, tryHandleSuperappStartCommand } from "../src/expenses/core-api.js";

function createTestD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      telegram_id INTEGER UNIQUE NOT NULL,
      username TEXT,
      display_name TEXT NOT NULL,
      payment_phone TEXT,
      preferred_banks_json TEXT NOT NULL DEFAULT '[]',
      default_currency TEXT NOT NULL DEFAULT 'RUB',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  for (const stmt of TASK_SCHEMA_STATEMENTS) sqlite.exec(stmt);

  return {
    sqlite,
    prepare(sql) {
      let args = [];
      const stmtObj = {
        bind(...params) {
          args = params.map((p) => (p === undefined ? null : p));
          return stmtObj;
        },
        async first() {
          return sqlite.prepare(sql).get(...args) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...args) };
        },
        async run() {
          const info = sqlite.prepare(sql).run(...args);
          return { success: true, meta: { changes: Number(info.changes || 0) } };
        }
      };
      return stmtObj;
    }
  };
}

function seedFixture(db) {
  const now = "2026-05-10T05:00:00.000Z";
  const run = (sql, ...args) => db.sqlite.prepare(sql).run(...args);
  run("INSERT INTO users (id, telegram_id, username, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", "u-alice", 101, "alice", "Алиса", now, now);
  run("INSERT INTO users (id, telegram_id, username, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", "u-bob", 202, "bob", "Боб", now, now);
  run("INSERT INTO users (id, telegram_id, username, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", "u-out", 999, "outsider", "Чужой", now, now);

  run("INSERT INTO task_lists (id, title, icon, color, owner_id, invite_token, is_archived, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)", "l-1", "Семья", "🏠", "#38BDF8", "u-alice", "task_abcdef123456", now, now);
  run("INSERT INTO task_list_members (id, list_id, user_id, role, joined_at) VALUES (?, ?, ?, ?, ?)", "m-1", "l-1", "u-alice", "OWNER", now);
  run("INSERT INTO task_list_members (id, list_id, user_id, role, joined_at) VALUES (?, ?, ?, ?, ?)", "m-2", "l-1", "u-bob", "MEMBER", now);
}

function withMockFetch(handler, fn) {
  const prev = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve().then(fn).finally(() => { globalThis.fetch = prev; });
}

test("runTasksCron sends exact reminders to assignee or all members, deduplicates atomically, and survives 403", async () => {
  const db = createTestD1();
  seedFixture(db);
  const now = "2026-05-10T06:00:00.000Z";
  db.sqlite.prepare(
    `INSERT INTO tasks (id, list_id, created_by_user_id, assignee_user_id, title, due_date, remind_at_utc, status, is_deleted, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', 0, ?, ?)`
  ).run("t-assigned", "l-1", "u-alice", "u-bob", "Позвонить врачу", "2026-05-10", "2026-05-10T05:55:00.000Z", now, now);
  db.sqlite.prepare(
    `INSERT INTO tasks (id, list_id, created_by_user_id, assignee_user_id, title, due_date, remind_at_utc, status, is_deleted, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?, ?, 'OPEN', 0, ?, ?)`
  ).run("t-unassigned", "l-1", "u-alice", "Вынести мусор", "2026-05-10", "2026-05-10T05:50:00.000Z", now, now);

  const calls = [];
  await withMockFetch(async (url, init) => {
    const payload = JSON.parse(init.body);
    calls.push({ url, payload });
    // Simulate Bob blocking the bot (403)
    if (payload.chat_id === 202) return new Response("Forbidden", { status: 403 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }, async () => {
    const env = { EXPENSES_DB: db, BOT_TOKEN: "test-token", WEBAPP_URL: "https://example.test/app" };
    const first = await runTasksCron(env, new Date(now));
    // Only Alice's message for t-unassigned succeeded (Bob returned 403 for both)
    assert.equal(first.reminders_sent, 1);
    assert.equal(calls.length, 3); // 2 recipients for t-unassigned + 1 for t-assigned
    assert.ok(calls.some((c) => c.payload.chat_id === 101 && c.payload.reply_markup?.inline_keyboard?.[0]?.length === 3));

    // Second run deduplicates via remind_sent_at
    const second = await runTasksCron(env, new Date(now));
    assert.equal(second.reminders_sent, 0);
    assert.equal(calls.length, 3);
  });
});

test("runTasksCron morning digest respects timezone, digest_time_local, and digest_last_sent_date dedup", async () => {
  const db = createTestD1();
  seedFixture(db);
  const now = new Date("2026-05-10T06:05:00.000Z"); // 09:05 Europe/Moscow (+3), 08:05 Europe/Berlin (+2)
  const nowIso = now.toISOString();

  db.sqlite.prepare(
    "INSERT INTO task_user_prefs (user_id, timezone, digest_enabled, digest_time_local, updated_at) VALUES (?, ?, 1, ?, ?)"
  ).run("u-alice", "Europe/Moscow", "09:00", nowIso);
  db.sqlite.prepare(
    "INSERT INTO task_user_prefs (user_id, timezone, digest_enabled, digest_time_local, updated_at) VALUES (?, ?, 1, ?, ?)"
  ).run("u-bob", "Europe/Berlin", "09:00", nowIso);
  db.sqlite.prepare(
    `INSERT INTO tasks (id, list_id, created_by_user_id, assignee_user_id, title, due_date, status, is_deleted, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?, 'OPEN', 0, ?, ?)`
  ).run("t-today", "l-1", "u-alice", "Заплатить за интернет", "2026-05-10", nowIso, nowIso);
  db.sqlite.prepare(
    `INSERT INTO tasks (id, list_id, created_by_user_id, assignee_user_id, title, due_date, status, is_deleted, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?, 'OPEN', 0, ?, ?)`
  ).run("t-overdue", "l-1", "u-alice", "Купить корм", "2026-05-09", nowIso, nowIso);

  const sent = [];
  await withMockFetch(async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }, async () => {
    const env = { EXPENSES_DB: db, BOT_TOKEN: "test-token", WEBAPP_URL: "https://example.test/app" };
    const r1 = await runTasksCron(env, now);
    assert.equal(r1.digests_sent, 1); // Alice gets it (09:05 MSK), Bob does not (08:05 CEST)
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chat_id, 101);
    assert.match(sent[0].text, /Просрочено \(1\)/);
    assert.match(sent[0].text, /Сегодня \(1\)/);

    // Same day dedup
    const r2 = await runTasksCron(env, now);
    assert.equal(r2.digests_sent, 0);
    assert.equal(sent.length, 1);
  });
});

test("tryHandleTasksCallbackQuery enforces secret, membership, task_done + creator notify, and snooze", async () => {
  const db = createTestD1();
  seedFixture(db);
  const now = new Date("2026-05-10T10:00:00.000Z");
  const nowIso = now.toISOString();
  db.sqlite.prepare(
    `INSERT INTO tasks (id, list_id, created_by_user_id, assignee_user_id, title, due_date, remind_at_utc, remind_sent_at, notify_creator_on_done, status, is_deleted, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'OPEN', 0, ?, ?)`
  ).run("t-1", "l-1", "u-alice", "u-bob", "Купить хлеб", "2026-05-10", "2026-05-10T09:00:00.000Z", nowIso, nowIso, nowIso);

  const env = { EXPENSES_DB: db, BOT_TOKEN: "test-token", WEBHOOK_SECRET: "sec123" };
  const makeCb = (fromId, data, secret = "sec123") => new Request("https://example.test/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secret },
    body: JSON.stringify({
      callback_query: {
        id: `cb-${Math.random()}`,
        from: { id: fromId },
        data,
        message: { chat: { id: fromId }, message_id: 55 }
      }
    })
  });

  const calls = [];
  await withMockFetch(async (url, init) => {
    calls.push({ url, payload: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }, async () => {
    // Wrong secret -> ignored (null)
    assert.equal(await tryHandleTasksCallbackQuery(makeCb(202, "task_done:t-1", "bad"), env, now), null);

    // Non-member rejected with alert
    const nonMemberRes = await tryHandleTasksCallbackQuery(makeCb(999, "task_done:t-1"), env, now);
    assert.equal(nonMemberRes.status, 200);
    assert.ok(calls.some((c) => c.url.endsWith("/answerCallbackQuery") && c.payload.show_alert === true));

    // Snooze 1h clears remind_sent_at
    await tryHandleTasksCallbackQuery(makeCb(202, "task_snooze:t-1:1h"), env, now);
    let row = db.sqlite.prepare("SELECT remind_at_utc, remind_sent_at, due_date FROM tasks WHERE id = 't-1'").get();
    assert.equal(row.remind_sent_at, null);
    assert.equal(row.remind_at_utc, "2026-05-10T11:00:00.000Z");

    // Snooze tomorrow shifts due_date by +1 and clears remind_sent_at
    await tryHandleTasksCallbackQuery(makeCb(202, "task_snooze:t-1:tomorrow"), env, now);
    row = db.sqlite.prepare("SELECT remind_at_utc, remind_sent_at, due_date FROM tasks WHERE id = 't-1'").get();
    assert.equal(row.remind_sent_at, null);
    assert.equal(row.due_date, "2026-05-11");

    // Done marks completed and notifies creator (Alice)
    calls.length = 0;
    await tryHandleTasksCallbackQuery(makeCb(202, "task_done:t-1"), env, now);
    row = db.sqlite.prepare("SELECT status, completed_by_user_id FROM tasks WHERE id = 't-1'").get();
    assert.equal(row.status, "DONE");
    assert.equal(row.completed_by_user_id, "u-bob");
    assert.ok(calls.some((c) => c.url.endsWith("/sendMessage") && c.payload.chat_id === 101 && c.payload.text.includes("Боб")));
  });
});

test("buildSuperappStartKeyboard and tryHandleSuperappStartCommand handle module_tasks and task_<token>", async () => {
  const kb = buildSuperappStartKeyboard("https://example.test/app");
  const buttons = kb.inline_keyboard.flat();
  assert.ok(buttons.some((b) => b.web_app?.url === "https://example.test/app/?module=tasks"));

  const env = { BOT_TOKEN: "test-token", WEBAPP_URL: "https://example.test/app", WEBHOOK_SECRET: "s" };
  const sent = [];
  await withMockFetch(async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }, async () => {
    const reqModule = new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "s" },
      body: JSON.stringify({ message: { chat: { id: 101 }, text: "/start module_tasks" } })
    });
    assert.equal((await tryHandleSuperappStartCommand(reqModule, env)).status, 200);
    assert.equal(sent[0].reply_markup.inline_keyboard[0][0].web_app.url, "https://example.test/app/?module=tasks");

    const reqInvite = new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "s" },
      body: JSON.stringify({ message: { chat: { id: 202 }, text: "/start task_abcdef123456" } })
    });
    assert.equal((await tryHandleSuperappStartCommand(reqInvite, env)).status, 200);
    assert.equal(
      sent[1].reply_markup.inline_keyboard[0][0].web_app.url,
      "https://example.test/app/?module=tasks&invite=task_abcdef123456"
    );
  });
});
