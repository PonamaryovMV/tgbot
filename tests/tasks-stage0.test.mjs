import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  TASK_SCHEMA_STATEMENTS,
  ensureTasksSchema,
  sanitizeTaskListTitle,
  sanitizeTaskListColor,
  sanitizeTaskTitle,
  sanitizeTaskRecurrence,
  sanitizeTaskTags,
  sanitizeCardViewMode,
  sanitizeDigestTime,
  sanitizeTimezone,
  generateTaskInviteToken
} from "../src/tasks/schema.js";

test("0004_tasks_schema.sql defines all expected tables and indexes", async () => {
  const sql = await readFile(new URL("../migrations/0004_tasks_schema.sql", import.meta.url), "utf8");
  for (const name of [
    "task_lists",
    "task_list_members",
    "tasks",
    "task_photos",
    "task_subtasks",
    "task_tags",
    "task_user_prefs",
    "idx_tasks_remind_queue",
    "card_view_mode"
  ]) {
    assert.ok(sql.includes(name), `Migration should include ${name}`);
  }
  assert.equal(TASK_SCHEMA_STATEMENTS.length, 14);
});

test("ensureTasksSchema creates schema lazily once per db instance", async () => {
  const executed = [];
  let prefsTableReady = false;
  const mockDb = {
    prepare(sql) {
      return {
        async first() {
          if (sql.includes("FROM task_user_prefs") && !prefsTableReady) {
            throw new Error("no such table: task_user_prefs");
          }
          return { 1: 1 };
        },
        async run() {
          executed.push(sql);
          if (sql.includes("CREATE TABLE IF NOT EXISTS task_user_prefs")) {
            prefsTableReady = true;
          }
          return { success: true };
        }
      };
    }
  };

  await ensureTasksSchema(mockDb);
  assert.equal(executed.length, TASK_SCHEMA_STATEMENTS.length);

  // Second call is cached in WeakSet and runs 0 statements
  await ensureTasksSchema(mockDb);
  assert.equal(executed.length, TASK_SCHEMA_STATEMENTS.length);
});

test("task sanitizers validate and normalize inputs", () => {
  assert.equal(sanitizeTaskListTitle("  Семья  "), "Семья");
  assert.throws(() => sanitizeTaskListTitle("   "), /required/i);

  assert.equal(sanitizeTaskListColor("#ff5500"), "#FF5500");
  assert.equal(sanitizeTaskListColor("bad"), "#38BDF8");

  assert.equal(sanitizeTaskTitle("  Купить   молоко "), "Купить молоко");
  assert.throws(() => sanitizeTaskTitle(""), /required/i);

  assert.equal(sanitizeTaskRecurrence("daily"), "DAILY");
  assert.equal(sanitizeTaskRecurrence("weekdays:5,1,3,1"), "WEEKDAYS:1,3,5");
  assert.equal(sanitizeTaskRecurrence(""), "");
  assert.throws(() => sanitizeTaskRecurrence("YEARLY"), /Invalid recurrence/);

  assert.deepEqual(
    sanitizeTaskTags("#Дом, покупки, #дом,   Срочно "),
    ["дом", "покупки", "срочно"]
  );

  assert.equal(sanitizeCardViewMode(undefined), "COMPACT");
  assert.equal(sanitizeCardViewMode("progress"), "PROGRESS");
  assert.throws(() => sanitizeCardViewMode("GRID"), /Invalid card_view_mode/);

  assert.equal(sanitizeDigestTime("08:30"), "08:30");
  assert.throws(() => sanitizeDigestTime("25:00"), /Invalid digest time/);

  assert.equal(sanitizeTimezone("Europe/Moscow"), "Europe/Moscow");
  assert.throws(() => sanitizeTimezone("Mars/Olympus"), /Invalid IANA timezone/);

  assert.match(generateTaskInviteToken(), /^task_[0-9a-f]{12}$/);
});
