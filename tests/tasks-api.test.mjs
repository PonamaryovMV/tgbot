import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHmac } from "node:crypto";
import worker from "../expenses-worker.js";
import { handleTasksApi } from "../src/tasks/router.js";
import { computeNextOccurrence } from "../src/tasks/tasks-api.js";
import { TASK_SCHEMA_STATEMENTS } from "../src/tasks/schema.js";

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

function createMockKv() {
  const store = new Map();
  return {
    async put(key, value, opts = {}) {
      const buf = value instanceof Uint8Array
        ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
        : new TextEncoder().encode(String(value)).buffer;
      store.set(key, { value: buf, metadata: opts.metadata || {} });
    },
    async get(key, type = "text") {
      const entry = store.get(key);
      if (!entry) return null;
      if (type === "json") {
        try { return JSON.parse(new TextDecoder().decode(entry.value)); } catch { return null; }
      }
      if (type === "arrayBuffer") return entry.value;
      return new TextDecoder().decode(entry.value);
    },
    async getWithMetadata(key) {
      const entry = store.get(key);
      if (!entry) return { value: null, metadata: null };
      return { value: entry.value, metadata: entry.metadata };
    }
  };
}

function createEnv() {
  return {
    EXPENSES_DB: createTestD1(),
    DB: createMockKv(),
    BOT_USERNAME: "family_test_bot",
    WEBAPP_URL: "https://example.test/app"
  };
}

const ALICE = { id: 101, first_name: "Alice", username: "alice" };
const BOB = { id: 202, first_name: "Bob", username: "bob" };
const CHARLIE = { id: 303, first_name: "Charlie", username: "charlie" };

async function callApi(env, viewer, method, path, body = undefined) {
  const url = new URL(`https://example.test${path}`);
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const req = new Request(url.toString(), init);
  const res = await handleTasksApi(req, env, viewer, url);
  const contentType = res.headers.get("Content-Type") || "";
  const data = contentType.includes("application/json") ? await res.json() : await res.arrayBuffer();
  return { status: res.status, data, res };
}

test("lists CRUD, OWNER permissions, invite join idempotency, member removal/self-leave", async () => {
  const env = createEnv();

  // Create list
  const created = await callApi(env, ALICE, "POST", "/api/tasks/lists", {
    title: "Дом",
    icon: "🏡",
    color: "#22c55e"
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.list.title, "Дом");
  assert.equal(created.data.list.color, "#22C55E");
  assert.equal(created.data.list.role, "OWNER");
  const listId = created.data.list.id;
  const inviteToken = created.data.list.invite_token;

  // Bob joins idempotently
  const join1 = await callApi(env, BOB, "POST", "/api/tasks/join", { invite_token: inviteToken });
  assert.equal(join1.status, 200);
  assert.equal(join1.data.list.role, "MEMBER");
  assert.equal(join1.data.list.members.length, 2);

  const join2 = await callApi(env, BOB, "POST", "/api/tasks/join", { invite_token: inviteToken });
  assert.equal(join2.status, 200);
  assert.equal(join2.data.list.members.length, 2);

  const bobUserId = join1.data.list.members.find((m) => m.display_name === "Bob").user_id;
  const aliceUserId = join1.data.list.members.find((m) => m.display_name === "Alice").user_id;

  // MEMBER cannot rename/archive/invite
  assert.equal((await callApi(env, BOB, "PATCH", `/api/tasks/lists/${listId}`, { title: "Hack" })).status, 403);
  assert.equal((await callApi(env, BOB, "POST", `/api/tasks/lists/${listId}/invite`, { regenerate: true })).status, 403);

  // OWNER can rename, archive, and regenerate invite
  const renamed = await callApi(env, ALICE, "PATCH", `/api/tasks/lists/${listId}`, { title: "Квартира", is_archived: 1 });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.list.title, "Квартира");
  assert.equal(renamed.data.list.is_archived, 1);

  const inviteRes = await callApi(env, ALICE, "POST", `/api/tasks/lists/${listId}/invite`, { regenerate: true });
  assert.equal(inviteRes.status, 200);
  assert.notEqual(inviteRes.data.invite_token, inviteToken);
  assert.match(inviteRes.data.invite_url, /^https:\/\/t\.me\/family_test_bot\?start=task_/);

  // Cannot remove OWNER
  const rmOwner = await callApi(env, ALICE, "DELETE", `/api/tasks/lists/${listId}/members/${aliceUserId}`);
  assert.equal(rmOwner.status, 400);

  // Charlie joins; Bob cannot remove Charlie; Charlie can self-leave; Alice can remove Bob
  const cJoin = await callApi(env, CHARLIE, "POST", "/api/tasks/join", { invite_token: inviteRes.data.invite_token });
  const charlieUserId = cJoin.data.list.members.find((m) => m.display_name === "Charlie").user_id;
  assert.equal((await callApi(env, BOB, "DELETE", `/api/tasks/lists/${listId}/members/${charlieUserId}`)).status, 403);
  assert.equal((await callApi(env, CHARLIE, "DELETE", `/api/tasks/lists/${listId}/members/${charlieUserId}`)).status, 200);
  assert.equal((await callApi(env, ALICE, "DELETE", `/api/tasks/lists/${listId}/members/${bobUserId}`)).status, 200);

  const listsAfter = await callApi(env, ALICE, "GET", "/api/tasks/lists");
  assert.equal(listsAfter.data.lists[0].members.length, 1);
});

test("tasks CRUD and filters (all, overdue, today, week, month, date, nodate, list_id, assignee, tag, q, include_done)", async () => {
  const env = createEnv();
  const listA = (await callApi(env, ALICE, "POST", "/api/tasks/lists", { title: "Семья" })).data.list;
  const listB = (await callApi(env, ALICE, "POST", "/api/tasks/lists", { title: "Работа" })).data.list;
  const join = await callApi(env, BOB, "POST", "/api/tasks/join", { invite_token: listA.invite_token });
  const aliceId = join.data.list.members.find((m) => m.display_name === "Alice").user_id;

  const today = "2026-05-10";
  await callApi(env, ALICE, "POST", "/api/tasks", { list_id: listA.id, title: "Оплатить свет", due_date: "2026-05-08", assignee_user_id: aliceId, tags: ["счета"] });
  await callApi(env, ALICE, "POST", "/api/tasks", { list_id: listA.id, title: "Купить молоко", note: "2 литра", due_date: today, tags: ["покупки"] });
  await callApi(env, ALICE, "POST", "/api/tasks", { list_id: listA.id, title: "Врач", due_date: "2026-05-15", assignee_user_id: aliceId });
  await callApi(env, ALICE, "POST", "/api/tasks", { list_id: listA.id, title: "Техосмотр", due_date: "2026-05-28" });
  const nodateTask = (await callApi(env, ALICE, "POST", "/api/tasks", { list_id: listA.id, title: "Разобрать шкаф" })).data.task;
  await callApi(env, ALICE, "POST", "/api/tasks", { list_id: listB.id, title: "Отчёт", due_date: today });

  // Mark nodate task DONE
  await callApi(env, ALICE, "PATCH", `/api/tasks/${nodateTask.id}`, { status: "DONE" });

  const getTitles = async (qs) => (await callApi(env, ALICE, "GET", `/api/tasks?today=${today}&${qs}`)).data.tasks.map((t) => t.title);

  assert.equal((await getTitles("range=all")).length, 5);
  assert.equal((await getTitles("range=all&include_done=1")).length, 6);
  assert.deepEqual(await getTitles("range=overdue"), ["Оплатить свет"]);
  assert.deepEqual((await getTitles("range=today")).sort(), ["Купить молоко", "Отчёт"]);
  assert.equal((await getTitles("range=week")).length, 3);
  assert.equal((await getTitles("range=month")).length, 4);
  assert.deepEqual(await getTitles("range=date&date=2026-05-15"), ["Врач"]);
  assert.deepEqual(await getTitles("range=nodate&include_done=1"), ["Разобрать шкаф"]);
  assert.deepEqual(await getTitles(`list_id=${listB.id}`), ["Отчёт"]);
  assert.deepEqual((await getTitles("assignee=me")).sort(), ["Врач", "Оплатить свет"]);
  assert.equal((await getTitles("assignee=unassigned")).length, 3);
  assert.deepEqual(await getTitles("tag=покупки"), ["Купить молоко"]);
  assert.deepEqual(await getTitles("q=литра"), ["Купить молоко"]);
});

test("recurrence rules and auto-spawn next_task with reset subtasks and copied tags", async () => {
  assert.equal(computeNextOccurrence("2026-05-10", "2026-05-10T09:00:00.000Z", "DAILY").due_date, "2026-05-11");
  assert.equal(computeNextOccurrence("2026-05-10", null, "DAILY").remind_at_utc, null);
  assert.equal(computeNextOccurrence("2026-05-08", null, "WEEKDAYS").due_date, "2026-05-11"); // Fri -> Mon
  assert.equal(computeNextOccurrence("2026-05-10", null, "WEEKLY").due_date, "2026-05-17");
  assert.equal(computeNextOccurrence("2026-01-31", null, "MONTHLY").due_date, "2026-02-28");
  assert.equal(computeNextOccurrence("2026-05-04", null, "WEEKDAYS:1,3,5").due_date, "2026-05-06"); // Mon -> Wed

  const env = createEnv();
  const list = (await callApi(env, ALICE, "POST", "/api/tasks/lists", { title: "Рутина" })).data.list;
  const created = (await callApi(env, ALICE, "POST", "/api/tasks", {
    list_id: list.id,
    title: "Уборка",
    due_date: "2026-05-10",
    remind_at_utc: "2026-05-10T09:00:00.000Z",
    recurrence_rule: "WEEKLY",
    tags: ["дом", "уборка"],
    subtasks: [{ title: "Пылесос", is_done: true }, { title: "Полы", is_done: false }]
  })).data.task;

  const doneRes = await callApi(env, ALICE, "PATCH", `/api/tasks/${created.id}`, { status: "DONE" });
  assert.equal(doneRes.status, 200);
  assert.equal(doneRes.data.task.status, "DONE");
  assert.ok(doneRes.data.next_task);
  assert.equal(doneRes.data.next_task.status, "OPEN");
  assert.equal(doneRes.data.next_task.due_date, "2026-05-17");
  assert.equal(doneRes.data.next_task.remind_at_utc, "2026-05-17T09:00:00.000Z");
  assert.deepEqual(doneRes.data.next_task.tags, ["дом", "уборка"]);
  assert.deepEqual(doneRes.data.next_task.subtasks.map((s) => ({ title: s.title, is_done: s.is_done })), [
    { title: "Пылесос", is_done: false },
    { title: "Полы", is_done: false }
  ]);
});

test("subtasks toggle, max 3 photos, KV ownership enforcement (403), image access (200 vs 403)", async () => {
  const env = createEnv();
  const list = (await callApi(env, ALICE, "POST", "/api/tasks/lists", { title: "Фотки" })).data.list;
  await callApi(env, BOB, "POST", "/api/tasks/join", { invite_token: list.invite_token });

  await env.DB.put("img:aliceimg123", new Uint8Array([1, 2, 3, 4]), {
    metadata: { ownerId: String(ALICE.id), contentType: "image/png" }
  });
  await env.DB.put("img:charlieimg1", new Uint8Array([5, 6, 7, 8]), {
    metadata: { ownerId: String(CHARLIE.id), contentType: "image/png" }
  });

  // Max 3 photos enforced
  const tooMany = await callApi(env, ALICE, "POST", "/api/tasks", {
    list_id: list.id,
    title: "Много фото",
    photo_image_ids: ["photo_0001", "photo_0002", "photo_0003", "photo_0004"]
  });
  assert.equal(tooMany.status, 400);

  // Foreign KV image rejected on POST (403)
  const stealPost = await callApi(env, ALICE, "POST", "/api/tasks", {
    list_id: list.id,
    title: "Чужое фото",
    photo_image_ids: ["charlieimg1"]
  });
  assert.equal(stealPost.status, 403);

  // Valid create with own photo + subtask
  const created = await callApi(env, ALICE, "POST", "/api/tasks", {
    list_id: list.id,
    title: "Ремонт",
    photo_image_ids: ["aliceimg123"],
    subtasks: ["Купить краску"]
  });
  assert.equal(created.status, 201);
  const taskId = created.data.task.id;
  const subId = created.data.task.subtasks[0].id;

  // Toggle subtask
  const toggled = await callApi(env, BOB, "PATCH", `/api/tasks/${taskId}/subtasks/${subId}`, { is_done: true });
  assert.equal(toggled.status, 200);
  assert.equal(toggled.data.subtask.is_done, true);

  // Foreign KV image rejected on PATCH (403)
  const stealPatch = await callApi(env, ALICE, "PATCH", `/api/tasks/${taskId}`, {
    photo_image_ids: ["aliceimg123", "charlieimg1"]
  });
  assert.equal(stealPatch.status, 403);

  // Bob (member) can keep existing Alice photo already attached to the task
  const keepExisting = await callApi(env, BOB, "PATCH", `/api/tasks/${taskId}`, {
    title: "Ремонт ванной",
    photo_image_ids: ["aliceimg123"]
  });
  assert.equal(keepExisting.status, 200);

  // GET /api/tasks/img/:imageId -> member 200, non-member 403
  const bobImg = await callApi(env, BOB, "GET", "/api/tasks/img/aliceimg123");
  assert.equal(bobImg.status, 200);
  const charlieImg = await callApi(env, CHARLIE, "GET", "/api/tasks/img/aliceimg123");
  assert.equal(charlieImg.status, 403);
});

test("soft delete and restore permissions (creator or OWNER only)", async () => {
  const env = createEnv();
  const list = (await callApi(env, ALICE, "POST", "/api/tasks/lists", { title: "Семья" })).data.list;
  await callApi(env, BOB, "POST", "/api/tasks/join", { invite_token: list.invite_token });
  await callApi(env, CHARLIE, "POST", "/api/tasks/join", { invite_token: list.invite_token });

  const bobTask = (await callApi(env, BOB, "POST", "/api/tasks", { list_id: list.id, title: "Задача Боба" })).data.task;

  // Charlie (neither creator nor OWNER) cannot delete
  assert.equal((await callApi(env, CHARLIE, "DELETE", `/api/tasks/${bobTask.id}`)).status, 403);

  // Creator Bob can delete
  assert.equal((await callApi(env, BOB, "DELETE", `/api/tasks/${bobTask.id}`)).status, 200);
  assert.equal((await callApi(env, ALICE, "GET", "/api/tasks")).data.tasks.length, 0);

  // Charlie cannot restore
  assert.equal((await callApi(env, CHARLIE, "POST", `/api/tasks/${bobTask.id}/restore`)).status, 403);

  // OWNER Alice can restore
  const restored = await callApi(env, ALICE, "POST", `/api/tasks/${bobTask.id}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.data.task.id, bobTask.id);
});

test("GET/PUT /api/tasks/prefs defaults and validation", async () => {
  const env = createEnv();

  const initial = await callApi(env, ALICE, "GET", "/api/tasks/prefs");
  assert.equal(initial.status, 200);
  assert.equal(initial.data.prefs.card_view_mode, "COMPACT");
  assert.equal(initial.data.prefs.timezone, "Europe/Moscow");
  assert.equal(initial.data.prefs.digest_time_local, "09:00");

  // Invalid card_view_mode
  assert.equal((await callApi(env, ALICE, "PUT", "/api/tasks/prefs", { card_view_mode: "KANBAN" })).status, 400);
  assert.equal((await callApi(env, ALICE, "PUT", "/api/tasks/prefs", { digest_time_local: "29:99" })).status, 400);
  assert.equal((await callApi(env, ALICE, "PUT", "/api/tasks/prefs", { timezone: "Invalid/Zone" })).status, 400);

  const updated = await callApi(env, ALICE, "PUT", "/api/tasks/prefs", {
    card_view_mode: "PROGRESS",
    digest_time_local: "08:15",
    timezone: "Asia/Yekaterinburg"
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.prefs.card_view_mode, "PROGRESS");
  assert.equal(updated.data.prefs.digest_time_local, "08:15");
  assert.equal(updated.data.prefs.timezone, "Asia/Yekaterinburg");
});

function buildSignedInitData(user, botToken) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify(user)
  });
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  params.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return params.toString();
}

test("expenses-worker default fetch routes exact /api/tasks and /done /reopen aliases", async () => {
  const BOT_TOKEN = "123456:TEST_TOKEN";
  const env = { ...createEnv(), BOT_TOKEN };
  const initData = buildSignedInitData(ALICE, BOT_TOKEN);

  async function wfetch(method, path, body) {
    const req = new Request(`https://worker.test${path}`, {
      method,
      headers: { "X-Telegram-Init-Data": initData, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const res = await worker.fetch(req, env, {});
    return { status: res.status, data: res.status === 204 ? null : await res.json() };
  }

  assert.equal((await wfetch("OPTIONS", "/api/tasks")).status, 204);
  const listRes = await wfetch("POST", "/api/tasks/lists", { title: "Семья" });
  assert.equal(listRes.status, 201);
  assert.equal((await wfetch("GET", "/api/tasks/lists")).data.lists.length, 1);

  const created = await wfetch("POST", "/api/tasks", { list_id: listRes.data.list.id, title: "Тест", subtasks: ["Шаг 1"] });
  assert.equal(created.status, 201);
  const taskId = created.data.task.id;
  const subId = created.data.task.subtasks[0].id;
  assert.equal((await wfetch("GET", "/api/tasks?range=all&include_done=1")).status, 200);

  assert.equal((await wfetch("PATCH", `/api/tasks/${taskId}`, { status: "DONE" })).data.task.status, "DONE");
  assert.equal((await wfetch("PATCH", `/api/tasks/${taskId}`, { status: "OPEN" })).data.task.status, "OPEN");
  assert.equal((await wfetch("POST", `/api/tasks/${taskId}/done`)).data.task.status, "DONE");
  assert.equal((await wfetch("POST", `/api/tasks/${taskId}/reopen`)).data.task.status, "OPEN");
  assert.equal((await wfetch("PATCH", `/api/tasks/${taskId}/subtasks/${subId}`, { is_done: true })).data.subtask.is_done, true);
  assert.equal((await wfetch("DELETE", `/api/tasks/${taskId}`)).status, 200);
  assert.equal((await wfetch("POST", `/api/tasks/${taskId}/restore`)).status, 200);
  assert.equal((await wfetch("GET", "/api/tasks/prefs")).status, 200);
  assert.equal((await wfetch("PUT", "/api/tasks/prefs", { card_view_mode: "PROGRESS" })).data.prefs.card_view_mode, "PROGRESS");
});
