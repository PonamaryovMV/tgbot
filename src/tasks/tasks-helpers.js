import { assertInternalImageOwnership, cleanPlainText, json } from "../../worker.js";
import { ExpensesApiError } from "../expenses/schema.js";
import {
  MAX_TASK_PHOTOS,
  MAX_TASK_TAGS,
  MAX_TASK_SUBTASKS,
  sanitizeTaskTags,
  sanitizeCardViewMode,
  sanitizeDigestTime,
  sanitizeTimezone
} from "./schema.js";

export const IMAGE_ID_RE = /^[a-z0-9_-]{8,64}$/i;
export const VALID_RANGES = new Set(["all", "overdue", "today", "week", "month", "date", "nodate"]);

export function addDaysISO(dateISO, days) {
  const [y, m, d] = dateISO.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function addMonthsISO(dateISO, months) {
  const [y, m, d] = dateISO.split("-").map(Number);
  const targetMonth = m - 1 + months;
  const lastDay = new Date(Date.UTC(y, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, targetMonth, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

export function isoWeekday(dateISO) {
  const [y, m, d] = dateISO.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 ? 7 : day;
}

export function computeNextOccurrence(dueDate, remindAtUtc, rule) {
  if (!rule) return { due_date: null, remind_at_utc: null };
  const baseDate = dueDate || (remindAtUtc ? remindAtUtc.slice(0, 10) : new Date().toISOString().slice(0, 10));
  let nextDate;

  if (rule === "DAILY") nextDate = addDaysISO(baseDate, 1);
  else if (rule === "WEEKLY") nextDate = addDaysISO(baseDate, 7);
  else if (rule === "MONTHLY") nextDate = addMonthsISO(baseDate, 1);
  else if (rule === "WEEKDAYS" || rule.startsWith("WEEKDAYS:")) {
    const allowed = rule === "WEEKDAYS"
      ? new Set([1, 2, 3, 4, 5])
      : new Set(rule.slice("WEEKDAYS:".length).split(",").map(Number));
    nextDate = addDaysISO(baseDate, 1);
    for (let i = 1; i <= 7; i++) {
      const candidate = addDaysISO(baseDate, i);
      if (allowed.has(isoWeekday(candidate))) { nextDate = candidate; break; }
    }
  } else {
    return { due_date: null, remind_at_utc: null };
  }

  let nextRemind = null;
  if (remindAtUtc) {
    const diffMs = Date.parse(`${nextDate}T00:00:00.000Z`) - Date.parse(`${baseDate}T00:00:00.000Z`);
    const shifted = new Date(Date.parse(remindAtUtc) + diffMs);
    if (!Number.isNaN(shifted.getTime())) nextRemind = shifted.toISOString();
  }
  return { due_date: nextDate, remind_at_utc: nextRemind };
}

export function sanitizeOptionalRemindAt(value) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Date.parse(String(value).trim());
  if (Number.isNaN(parsed)) throw new ExpensesApiError(400, "Invalid remind_at_utc");
  return new Date(parsed).toISOString();
}

export function parsePhotoIds(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ExpensesApiError(400, "photo_image_ids must be an array");
  const ids = [];
  const seen = new Set();
  for (const item of raw) {
    const id = String(item || "").trim();
    if (!id) continue;
    if (!IMAGE_ID_RE.test(id)) throw new ExpensesApiError(400, "Invalid photo image_id");
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (ids.length > MAX_TASK_PHOTOS) {
    throw new ExpensesApiError(400, `Maximum ${MAX_TASK_PHOTOS} photos per task`);
  }
  return ids;
}

export function parseTagsInput(raw) {
  if (raw === undefined || raw === null) return [];
  if (Array.isArray(raw) && raw.length > MAX_TASK_TAGS) {
    throw new ExpensesApiError(400, `Maximum ${MAX_TASK_TAGS} tags per task`);
  }
  return sanitizeTaskTags(raw);
}

export function parseSubtasksInput(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ExpensesApiError(400, "subtasks must be an array");
  if (raw.length > MAX_TASK_SUBTASKS) {
    throw new ExpensesApiError(400, `Maximum ${MAX_TASK_SUBTASKS} subtasks per task`);
  }
  const result = [];
  for (const item of raw) {
    const rawTitle = typeof item === "string" ? item : item?.title;
    const title = cleanPlainText(rawTitle, 160);
    if (!title) continue;
    result.push({ title, is_done: typeof item === "object" && item?.is_done ? 1 : 0 });
  }
  return result;
}

export async function assertListMemberUser(db, listId, assigneeUserId) {
  if (!assigneeUserId) return null;
  const m = await db
    .prepare("SELECT user_id FROM task_list_members WHERE list_id = ? AND user_id = ?")
    .bind(listId, assigneeUserId)
    .first();
  if (!m) throw new ExpensesApiError(400, "Assignee is not a member of this list");
  return assigneeUserId;
}

export async function assertTaskPhotosOwned(env, user, photoIds, existingPhotoIds = new Set()) {
  if (!env?.DB || !photoIds?.length) return;
  const existing = existingPhotoIds instanceof Set ? existingPhotoIds : new Set(existingPhotoIds);
  for (const imageId of photoIds) {
    if (existing.has(imageId)) continue;
    await assertInternalImageOwnership(env, user.telegram_id, `/api/img/${imageId}`);
  }
}

export async function hydrateTasks(db, rows) {
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  const ph = ids.map(() => "?").join(", ");
  const [tagsRes, subsRes, photosRes] = await Promise.all([
    db.prepare(`SELECT task_id, tag FROM task_tags WHERE task_id IN (${ph}) ORDER BY tag ASC`).bind(...ids).all(),
    db.prepare(`SELECT id, task_id, title, is_done, sort_order FROM task_subtasks WHERE task_id IN (${ph}) ORDER BY sort_order ASC, created_at ASC`).bind(...ids).all(),
    db.prepare(`SELECT id, task_id, image_id, sort_order FROM task_photos WHERE task_id IN (${ph}) ORDER BY sort_order ASC, created_at ASC`).bind(...ids).all()
  ]);

  const tagsMap = new Map();
  for (const r of Array.isArray(tagsRes?.results) ? tagsRes.results : []) {
    if (!tagsMap.has(r.task_id)) tagsMap.set(r.task_id, []);
    tagsMap.get(r.task_id).push(r.tag);
  }
  const subsMap = new Map();
  for (const r of Array.isArray(subsRes?.results) ? subsRes.results : []) {
    if (!subsMap.has(r.task_id)) subsMap.set(r.task_id, []);
    subsMap.get(r.task_id).push({
      id: r.id, title: r.title, is_done: Boolean(Number(r.is_done)), sort_order: Number(r.sort_order) || 0
    });
  }
  const photosMap = new Map();
  for (const r of Array.isArray(photosRes?.results) ? photosRes.results : []) {
    if (!photosMap.has(r.task_id)) photosMap.set(r.task_id, []);
    photosMap.get(r.task_id).push({
      id: r.id, image_id: r.image_id, url: `/api/tasks/img/${r.image_id}`, sort_order: Number(r.sort_order) || 0
    });
  }

  return rows.map(r => ({
    id: r.id, list_id: r.list_id, created_by_user_id: r.created_by_user_id,
    assignee_user_id: r.assignee_user_id || null, assignee_name: r.assignee_name || null,
    title: r.title, note: r.note || "", is_important: Number(r.is_important) ? 1 : 0,
    due_date: r.due_date || null, remind_at_utc: r.remind_at_utc || null,
    remind_sent_at: r.remind_sent_at || null, recurrence_rule: r.recurrence_rule || null,
    notify_creator_on_done: Number(r.notify_creator_on_done) ? 1 : 0,
    status: r.status || "OPEN", completed_at: r.completed_at || null,
    completed_by_user_id: r.completed_by_user_id || null,
    created_at: r.created_at, updated_at: r.updated_at,
    tags: tagsMap.get(r.id) || [], subtasks: subsMap.get(r.id) || [], photos: photosMap.get(r.id) || []
  }));
}

export async function loadTaskById(db, taskId) {
  const row = await db
    .prepare("SELECT t.*, u.display_name AS assignee_name FROM tasks t LEFT JOIN users u ON u.id = t.assignee_user_id WHERE t.id = ?")
    .bind(taskId)
    .first();
  if (!row) return null;
  const [hydrated] = await hydrateTasks(db, [row]);
  return hydrated;
}

export async function writeTaskRelations(db, taskId, { tags, subtasks, photoIds }, now, replace = false) {
  if (tags !== undefined) {
    if (replace) await db.prepare("DELETE FROM task_tags WHERE task_id = ?").bind(taskId).run();
    for (const tag of tags) {
      await db.prepare("INSERT OR IGNORE INTO task_tags (task_id, tag) VALUES (?, ?)").bind(taskId, tag).run();
    }
  }
  if (subtasks !== undefined) {
    if (replace) await db.prepare("DELETE FROM task_subtasks WHERE task_id = ?").bind(taskId).run();
    for (let i = 0; i < subtasks.length; i++) {
      await db.prepare("INSERT INTO task_subtasks (id, task_id, title, is_done, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), taskId, subtasks[i].title, subtasks[i].is_done ? 1 : 0, i, now).run();
    }
  }
  if (photoIds !== undefined) {
    if (replace) await db.prepare("DELETE FROM task_photos WHERE task_id = ?").bind(taskId).run();
    for (let i = 0; i < photoIds.length; i++) {
      await db.prepare("INSERT INTO task_photos (id, task_id, image_id, sort_order, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), taskId, photoIds[i], i, now).run();
    }
  }
}

export async function notifyCreatorTaskDone(db, env, taskRow, actor) {
  if (!env?.BOT_TOKEN) return;
  try {
    const creator = await db.prepare("SELECT telegram_id FROM users WHERE id = ?").bind(taskRow.created_by_user_id).first();
    if (!creator?.telegram_id) return;
    const text = `✅ ${actor.display_name || "Участник"} выполнил(а): ${taskRow.title}`;
    const apiUrl = ["https://api.", "telegram.org/bot", env.BOT_TOKEN, "/sendMessage"].join("");
    await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: creator.telegram_id, text })
    });
  } catch {
    // Best-effort notification: ignore 403/network errors silently
  }
}

export async function handlePrefsRoute(request, db, user, method) {
  const defaults = { user_id: user.id, timezone: "Europe/Moscow", digest_enabled: 1, digest_time_local: "09:00", card_view_mode: "COMPACT" };
  if (method === "GET") {
    const row = await db
      .prepare("SELECT user_id, timezone, digest_enabled, digest_time_local, card_view_mode FROM task_user_prefs WHERE user_id = ?")
      .bind(user.id).first();
    return json({
      prefs: row
        ? {
            user_id: row.user_id,
            timezone: row.timezone || defaults.timezone,
            digest_enabled: Number(row.digest_enabled ?? 1) ? 1 : 0,
            digest_time_local: row.digest_time_local || defaults.digest_time_local,
            card_view_mode: row.card_view_mode || defaults.card_view_mode
          }
        : defaults
    });
  }
  if (method === "PUT") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") throw new ExpensesApiError(400, "Invalid JSON payload");
    const existing = await db.prepare("SELECT * FROM task_user_prefs WHERE user_id = ?").bind(user.id).first();
    const timezone = body.timezone !== undefined ? sanitizeTimezone(body.timezone) : (existing?.timezone || defaults.timezone);
    const digestEnabled = body.digest_enabled !== undefined ? (body.digest_enabled ? 1 : 0) : Number(existing?.digest_enabled ?? 1);
    const digestTimeLocal = body.digest_time_local !== undefined ? sanitizeDigestTime(body.digest_time_local) : (existing?.digest_time_local || defaults.digest_time_local);
    const cardViewMode = body.card_view_mode !== undefined ? sanitizeCardViewMode(body.card_view_mode) : (existing?.card_view_mode || defaults.card_view_mode);
    const now = new Date().toISOString();
    await db.prepare(
      `INSERT INTO task_user_prefs (user_id, timezone, digest_enabled, digest_time_local, card_view_mode, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET timezone = excluded.timezone, digest_enabled = excluded.digest_enabled,
         digest_time_local = excluded.digest_time_local, card_view_mode = excluded.card_view_mode, updated_at = excluded.updated_at`
    ).bind(user.id, timezone, digestEnabled, digestTimeLocal, cardViewMode, now).run();
    return json({ prefs: { user_id: user.id, timezone, digest_enabled: digestEnabled, digest_time_local: digestTimeLocal, card_view_mode: cardViewMode } });
  }
  return null;
}

export async function handleTaskImageGet(db, env, user, imageId) {
  if (!IMAGE_ID_RE.test(imageId)) throw new ExpensesApiError(400, "Invalid image ID");
  const access = await db.prepare(
    `SELECT 1 AS ok FROM task_photos tp JOIN tasks t ON t.id = tp.task_id
     JOIN task_list_members m ON m.list_id = t.list_id
     WHERE tp.image_id = ? AND t.is_deleted = 0 AND m.user_id = ? LIMIT 1`
  ).bind(imageId, user.id).first();
  if (!access) throw new ExpensesApiError(403, "You do not have access to this image");
  if (!env?.DB) throw new ExpensesApiError(503, "Image storage is not configured");
  const { value, metadata } = await env.DB.getWithMetadata(`img:${imageId}`, "arrayBuffer");
  if (!value) return json({ error: "Image not found" }, 404);
  return new Response(value, {
    status: 200,
    headers: {
      "Content-Type": metadata?.contentType || "application/octet-stream",
      "Content-Length": String(value.byteLength),
      "Cache-Control": "private, max-age=3600",
      "Vary": "X-Telegram-Init-Data",
      "ETag": `"${imageId}"`,
      "X-Content-Type-Options": "nosniff"
    }
  });
}
