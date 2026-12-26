-- Migration 0004: Family Tasks ("Списки") module schema
-- Target D1: tg_expenses_d1 (reuses existing `users` table)

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS task_lists (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '🏠',
  color TEXT NOT NULL DEFAULT '#38BDF8',
  owner_id TEXT NOT NULL REFERENCES users(id),
  invite_token TEXT UNIQUE NOT NULL,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_list_members (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('OWNER', 'MEMBER')),
  joined_at TEXT NOT NULL,
  UNIQUE(list_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_task_list_members_user
  ON task_list_members(user_id);

CREATE TABLE IF NOT EXISTS tasks (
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
);

CREATE INDEX IF NOT EXISTS idx_tasks_list_status_due
  ON tasks(list_id, is_deleted, status, due_date);

CREATE INDEX IF NOT EXISTS idx_tasks_assignee_status
  ON tasks(assignee_user_id, is_deleted, status);

CREATE INDEX IF NOT EXISTS idx_tasks_remind_queue
  ON tasks(is_deleted, status, remind_sent_at, remind_at_utc);

CREATE TABLE IF NOT EXISTS task_photos (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  image_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_task_photos_task_id
  ON task_photos(task_id, sort_order);

CREATE TABLE IF NOT EXISTS task_subtasks (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  is_done INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_task_subtasks_task_id
  ON task_subtasks(task_id, sort_order);

CREATE TABLE IF NOT EXISTS task_tags (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (task_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_task_tags_tag
  ON task_tags(tag);

CREATE TABLE IF NOT EXISTS task_user_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  timezone TEXT NOT NULL DEFAULT 'Europe/Moscow',
  digest_enabled INTEGER NOT NULL DEFAULT 1,
  digest_time_local TEXT NOT NULL DEFAULT '09:00',
  digest_last_sent_date TEXT,
  card_view_mode TEXT NOT NULL DEFAULT 'COMPACT' CHECK (card_view_mode IN ('COMPACT', 'PROGRESS')),
  updated_at TEXT NOT NULL
);
