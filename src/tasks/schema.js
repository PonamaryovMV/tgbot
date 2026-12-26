import { cleanPlainText } from "../../worker.js";
import {
  ExpensesApiError,
  getExpensesDb,
  sanitizeOptionalDateISO
} from "../expenses/schema.js";

export const TASK_STATUSES = Object.freeze(["OPEN", "DONE"]);
export const TASK_CARD_MODES = Object.freeze(["COMPACT", "PROGRESS"]);
export const TASK_RECURRENCE_BASE = Object.freeze(["DAILY", "WEEKDAYS", "WEEKLY", "MONTHLY"]);
export const MAX_TASK_PHOTOS = 3;
export const MAX_TASK_TAGS = 8;
export const MAX_TASK_SUBTASKS = 20;

export const TASK_SCHEMA_STATEMENTS = Object.freeze([
  `CREATE TABLE IF NOT EXISTS task_lists (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '🏠',
    color TEXT NOT NULL DEFAULT '#38BDF8',
    owner_id TEXT NOT NULL REFERENCES users(id),
    invite_token TEXT UNIQUE NOT NULL,
    is_archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS task_list_members (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id),
    role TEXT NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('OWNER', 'MEMBER')),
    joined_at TEXT NOT NULL,
    UNIQUE(list_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_task_list_members_user ON task_list_members(user_id)`,
  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
    created_by_user_id TEXT NOT NULL REFERENCES users(id),
    assignee_user_id TEXT REFERENCES users(id),
    title TEXT NOT NULL,
    note TEXT,
    is_important INTEGER NOT NULL DEFAULT 0,
    due_date TEXT,
    remind_at_utc TEXT,
    remind_sent_at TEXT,
    recurrence_rule TEXT,
    notify_creator_on_done INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE')),
    completed_at TEXT,
    completed_by_user_id TEXT REFERENCES users(id),
    is_deleted INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_list_status_due ON tasks(list_id, is_deleted, status, due_date)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_assignee_status ON tasks(assignee_user_id, is_deleted, status)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_remind_queue ON tasks(is_deleted, status, remind_sent_at, remind_at_utc)`,
  `CREATE TABLE IF NOT EXISTS task_photos (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    image_id TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_task_photos_task_id ON task_photos(task_id, sort_order)`,
  `CREATE TABLE IF NOT EXISTS task_subtasks (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    is_done INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_task_subtasks_task_id ON task_subtasks(task_id, sort_order)`,
  `CREATE TABLE IF NOT EXISTS task_tags (
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    PRIMARY KEY (task_id, tag)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_task_tags_tag ON task_tags(tag)`,
  `CREATE TABLE IF NOT EXISTS task_user_prefs (
    user_id TEXT PRIMARY KEY REFERENCES users(id),
    timezone TEXT NOT NULL DEFAULT 'Europe/Moscow',
    digest_enabled INTEGER NOT NULL DEFAULT 1,
    digest_time_local TEXT NOT NULL DEFAULT '09:00',
    digest_last_sent_date TEXT,
    card_view_mode TEXT NOT NULL DEFAULT 'COMPACT' CHECK (card_view_mode IN ('COMPACT', 'PROGRESS')),
    updated_at TEXT NOT NULL
  )`
]);

export const TASK_SCHEMA_SQL = TASK_SCHEMA_STATEMENTS.join(";\n") + ";";

const initializedDbs = new WeakSet();

/** Ensure all task tables exist in D1 (lazy fallback when migration hasn't been applied yet). */
export async function ensureTasksSchema(db) {
  if (!db || typeof db.prepare !== "function") {
    throw new ExpensesApiError(503, "D1 database EXPENSES_DB is not bound");
  }
  if (initializedDbs.has(db)) return;

  try {
    await db.prepare("SELECT 1 FROM task_user_prefs LIMIT 1").first();
    initializedDbs.add(db);
    return;
  } catch {
    // Table missing — initialize schema statements
  }

  for (const stmt of TASK_SCHEMA_STATEMENTS) {
    await db.prepare(stmt).run();
  }
  initializedDbs.add(db);
}

export { getExpensesDb, sanitizeOptionalDateISO };

export function sanitizeTaskListTitle(value) {
  const title = cleanPlainText(value, 60);
  if (!title) throw new ExpensesApiError(400, "List title is required");
  return title;
}

export function sanitizeTaskListIcon(value) {
  const icon = cleanPlainText(value, 8);
  return icon || "🏠";
}

export function sanitizeTaskListColor(value) {
  const raw = String(value || "").trim().toUpperCase();
  if (/^#[0-9A-F]{6}$/.test(raw)) return raw;
  return "#38BDF8";
}

export function sanitizeTaskTitle(value) {
  const title = cleanPlainText(value, 160);
  if (!title) throw new ExpensesApiError(400, "Task title is required");
  return title;
}

export function sanitizeTaskNote(value) {
  return cleanPlainText(value, 1000);
}

export function sanitizeTaskRecurrence(value) {
  if (value === undefined || value === null || value === "") return "";
  const raw = String(value).trim().toUpperCase();
  if (TASK_RECURRENCE_BASE.includes(raw)) return raw;
  const match = raw.match(/^WEEKDAYS:([1-7](?:,[1-7]){0,6})$/);
  if (match) {
    const days = [...new Set(match[1].split(",").map(Number))].sort((a, b) => a - b);
    return `WEEKDAYS:${days.join(",")}`;
  }
  throw new ExpensesApiError(400, "Invalid recurrence rule");
}

export function sanitizeTaskTags(value) {
  const rawItems = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,#\s]+/)
      : [];
  const tags = [];
  const seen = new Set();
  for (const item of rawItems) {
    const cleaned = cleanPlainText(String(item || "").replace(/^#+/, ""), 24).toLocaleLowerCase("ru-RU");
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    tags.push(cleaned);
    if (tags.length >= MAX_TASK_TAGS) break;
  }
  return tags;
}

export function sanitizeCardViewMode(value, fallback = "COMPACT") {
  const mode = String(value || fallback).trim().toUpperCase();
  if (!TASK_CARD_MODES.includes(mode)) {
    throw new ExpensesApiError(400, "Invalid card_view_mode (expected COMPACT or PROGRESS)");
  }
  return mode;
}

export function sanitizeDigestTime(value, fallback = "09:00") {
  if (value === undefined || value === null || value === "") return fallback;
  const raw = String(value).trim();
  const match = raw.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) {
    throw new ExpensesApiError(400, "Invalid digest time format (expected HH:MM)");
  }
  return `${match[1]}:${match[2]}`;
}

export function sanitizeTimezone(value, fallback = "Europe/Moscow") {
  const tz = cleanPlainText(value, 64) || fallback;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return tz;
  } catch {
    throw new ExpensesApiError(400, "Invalid IANA timezone");
  }
}

export function generateTaskInviteToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  return `task_${hex}`;
}
