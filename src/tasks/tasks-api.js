import { cleanPlainText, json } from "../../worker.js";
import { ExpensesApiError } from "../expenses/schema.js";
import {
  TASK_STATUSES,
  sanitizeOptionalDateISO,
  sanitizeTaskTitle,
  sanitizeTaskNote,
  sanitizeTaskRecurrence,
  sanitizeTaskTags
} from "./schema.js";
import { requireListMembership, resolveUserToday } from "./lists-api.js";
import {
  VALID_RANGES,
  addDaysISO,
  computeNextOccurrence,
  sanitizeOptionalRemindAt,
  parsePhotoIds,
  parseTagsInput,
  parseSubtasksInput,
  assertListMemberUser,
  assertTaskPhotosOwned,
  hydrateTasks,
  loadTaskById,
  writeTaskRelations,
  notifyCreatorTaskDone,
  handlePrefsRoute,
  handleTaskImageGet
} from "./tasks-helpers.js";

export { computeNextOccurrence };

export async function handleTasksRoute(request, db, user, path, method, url, env = null) {
  if (path === "/api/tasks/prefs") {
    return await handlePrefsRoute(request, db, user, method);
  }

  const imgMatch = path.match(/^\/api\/tasks\/img\/([A-Za-z0-9_-]+)$/);
  if (imgMatch && method === "GET") {
    return await handleTaskImageGet(db, env, user, imgMatch[1]);
  }

  if (path === "/api/tasks" && method === "GET") {
    const sp = url.searchParams;
    const range = (sp.get("range") || "all").trim().toLowerCase();
    if (!VALID_RANGES.has(range)) throw new ExpensesApiError(400, "Invalid range parameter");

    const today = await resolveUserToday(db, user.id, sp.get("today"));
    const listId = cleanPlainText(sp.get("list_id"), 64);
    if (listId) await requireListMembership(db, listId, user.id);

    const where = ["t.is_deleted = 0"];
    const params = [user.id];

    if (listId) {
      where.push("t.list_id = ?");
      params.push(listId);
    }
    const includeDone = sp.get("include_done") === "1" || sp.get("include_done") === "true";
    if (!includeDone) {
      where.push("t.status = 'OPEN'");
    }

    if (range === "overdue") {
      where.push("t.due_date IS NOT NULL AND t.due_date != '' AND t.due_date < ?");
      params.push(today);
    } else if (range === "today") {
      where.push("t.due_date = ?");
      params.push(today);
    } else if (range === "week") {
      where.push("t.due_date >= ? AND t.due_date <= ?");
      params.push(today, addDaysISO(today, 6));
    } else if (range === "month") {
      where.push("t.due_date >= ? AND t.due_date <= ?");
      params.push(today, addDaysISO(today, 29));
    } else if (range === "date") {
      const targetDate = sanitizeOptionalDateISO(sp.get("date"));
      if (!targetDate) throw new ExpensesApiError(400, "date=YYYY-MM-DD is required for range=date");
      where.push("t.due_date = ?");
      params.push(targetDate);
    } else if (range === "nodate") {
      where.push("(t.due_date IS NULL OR t.due_date = '')");
    }

    const assignee = (sp.get("assignee") || "all").trim();
    if (assignee === "me") {
      where.push("t.assignee_user_id = ?");
      params.push(user.id);
    } else if (assignee === "unassigned") {
      where.push("t.assignee_user_id IS NULL");
    } else if (assignee && assignee !== "all") {
      where.push("t.assignee_user_id = ?");
      params.push(assignee);
    }

    const rawTag = sp.get("tag");
    if (rawTag && rawTag.trim()) {
      const [normTag] = sanitizeTaskTags([rawTag]);
      if (normTag) {
        where.push("EXISTS (SELECT 1 FROM task_tags tt WHERE tt.task_id = t.id AND tt.tag = ?)");
        params.push(normTag);
      }
    }

    const res = await db
      .prepare(
        `SELECT t.*, u.display_name AS assignee_name
         FROM tasks t
         JOIN task_list_members m ON m.list_id = t.list_id AND m.user_id = ?
         LEFT JOIN users u ON u.id = t.assignee_user_id
         WHERE ${where.join(" AND ")}
         ORDER BY
           CASE WHEN t.status = 'DONE' THEN 1 ELSE 0 END ASC,
           CASE WHEN t.due_date IS NULL OR t.due_date = '' THEN 1 ELSE 0 END ASC,
           t.due_date ASC,
           t.is_important DESC,
           t.created_at DESC`
      )
      .bind(...params)
      .all();

    let tasks = await hydrateTasks(db, Array.isArray(res?.results) ? res.results : []);
    const q = cleanPlainText(sp.get("q"), 100).toLocaleLowerCase("ru-RU");
    if (q) {
      tasks = tasks.filter(t =>
        t.title.toLocaleLowerCase("ru-RU").includes(q)
        || t.note.toLocaleLowerCase("ru-RU").includes(q)
        || t.tags.some(tag => tag.includes(q))
      );
    }
    return json({ tasks, viewer_user_id: user.id });
  }

  if (path === "/api/tasks" && method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") throw new ExpensesApiError(400, "Invalid JSON payload");

    const listId = cleanPlainText(body.list_id, 64);
    if (!listId) throw new ExpensesApiError(400, "list_id is required");
    await requireListMembership(db, listId, user.id);

    const title = sanitizeTaskTitle(body.title);
    const note = sanitizeTaskNote(body.note);
    const assigneeId = await assertListMemberUser(db, listId, cleanPlainText(body.assignee_user_id, 64) || null);
    const dueDate = sanitizeOptionalDateISO(body.due_date) || null;
    const remindAtUtc = sanitizeOptionalRemindAt(body.remind_at_utc);
    const recurrenceRule = sanitizeTaskRecurrence(body.recurrence_rule) || null;
    const isImportant = body.is_important ? 1 : 0;
    const notifyCreator = body.notify_creator_on_done ? 1 : 0;
    const tags = parseTagsInput(body.tags);
    const subtasks = parseSubtasksInput(body.subtasks);
    const photoIds = parsePhotoIds(body.photo_image_ids);
    await assertTaskPhotosOwned(env, user, photoIds);
    const now = new Date().toISOString();
    const taskId = crypto.randomUUID();

    await db
      .prepare(
        `INSERT INTO tasks (
          id, list_id, created_by_user_id, assignee_user_id, title, note, is_important,
          due_date, remind_at_utc, remind_sent_at, recurrence_rule, notify_creator_on_done,
          status, completed_at, completed_by_user_id, is_deleted, deleted_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'OPEN', NULL, NULL, 0, NULL, ?, ?)`
      )
      .bind(
        taskId, listId, user.id, assigneeId, title, note, isImportant,
        dueDate, remindAtUtc, recurrenceRule, notifyCreator, now, now
      )
      .run();

    await writeTaskRelations(db, taskId, { tags, subtasks, photoIds }, now, false);
    const task = await loadTaskById(db, taskId);
    return json({ task }, 201);
  }

  const subMatch = path.match(/^\/api\/tasks\/([A-Za-z0-9_-]+)\/subtasks\/([A-Za-z0-9_-]+)$/);
  if (subMatch && method === "PATCH") {
    const [, taskId, subId] = subMatch;
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") throw new ExpensesApiError(400, "Invalid JSON payload");

    const taskRow = await db.prepare("SELECT * FROM tasks WHERE id = ? AND is_deleted = 0").bind(taskId).first();
    if (!taskRow) throw new ExpensesApiError(404, "Task not found");
    await requireListMembership(db, taskRow.list_id, user.id);

    const subRow = await db
      .prepare("SELECT * FROM task_subtasks WHERE id = ? AND task_id = ?")
      .bind(subId, taskId)
      .first();
    if (!subRow) throw new ExpensesApiError(404, "Subtask not found");

    const isDone = body.is_done !== undefined ? (body.is_done ? 1 : 0) : Number(subRow.is_done || 0);
    const title = body.title !== undefined ? sanitizeTaskTitle(body.title) : subRow.title;
    await db.prepare("UPDATE task_subtasks SET is_done = ?, title = ? WHERE id = ?").bind(isDone, title, subId).run();
    await db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").bind(new Date().toISOString(), taskId).run();

    return json({
      subtask: { id: subRow.id, title, is_done: Boolean(isDone), sort_order: Number(subRow.sort_order) || 0 }
    });
  }

  const restoreMatch = path.match(/^\/api\/tasks\/([A-Za-z0-9_-]+)\/restore$/);
  if (restoreMatch && method === "POST") {
    const taskId = restoreMatch[1];
    const taskRow = await db.prepare("SELECT * FROM tasks WHERE id = ?").bind(taskId).first();
    if (!taskRow) throw new ExpensesApiError(404, "Task not found");
    const { member } = await requireListMembership(db, taskRow.list_id, user.id);
    if (taskRow.created_by_user_id !== user.id && member.role !== "OWNER") {
      throw new ExpensesApiError(403, "Only task creator or list owner can restore this task");
    }
    await db
      .prepare("UPDATE tasks SET is_deleted = 0, deleted_at = NULL, updated_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), taskId)
      .run();
    const task = await loadTaskById(db, taskId);
    return json({ task });
  }

  const statusAliasMatch = path.match(/^\/api\/tasks\/([A-Za-z0-9_-]+)\/(done|reopen)$/);
  const taskMatch = path.match(/^\/api\/tasks\/([A-Za-z0-9_-]+)$/);
  if ((statusAliasMatch && method === "POST") || (taskMatch && method === "PATCH")) {
    const taskId = statusAliasMatch ? statusAliasMatch[1] : taskMatch[1];
    const body = statusAliasMatch
      ? { status: statusAliasMatch[2] === "done" ? "DONE" : "OPEN" }
      : await request.json().catch(() => null);
    if (!body || typeof body !== "object") throw new ExpensesApiError(400, "Invalid JSON payload");

    const existing = await db.prepare("SELECT * FROM tasks WHERE id = ? AND is_deleted = 0").bind(taskId).first();
    if (!existing) throw new ExpensesApiError(404, "Task not found");
    await requireListMembership(db, existing.list_id, user.id);

    const targetListId = body.list_id !== undefined ? cleanPlainText(body.list_id, 64) : existing.list_id;
    if (targetListId !== existing.list_id) await requireListMembership(db, targetListId, user.id);

    const title = body.title !== undefined ? sanitizeTaskTitle(body.title) : existing.title;
    const note = body.note !== undefined ? sanitizeTaskNote(body.note) : (existing.note || "");
    const assigneeId = body.assignee_user_id !== undefined
      ? await assertListMemberUser(db, targetListId, cleanPlainText(body.assignee_user_id, 64) || null)
      : existing.assignee_user_id;
    const dueDate = body.due_date !== undefined ? (sanitizeOptionalDateISO(body.due_date) || null) : existing.due_date;
    const remindAtUtc = body.remind_at_utc !== undefined ? sanitizeOptionalRemindAt(body.remind_at_utc) : existing.remind_at_utc;
    const remindSentAt = body.remind_at_utc !== undefined && remindAtUtc !== existing.remind_at_utc ? null : existing.remind_sent_at;
    const recurrenceRule = body.recurrence_rule !== undefined ? (sanitizeTaskRecurrence(body.recurrence_rule) || null) : existing.recurrence_rule;
    const isImportant = body.is_important !== undefined ? (body.is_important ? 1 : 0) : Number(existing.is_important || 0);
    const notifyCreator = body.notify_creator_on_done !== undefined ? (body.notify_creator_on_done ? 1 : 0) : Number(existing.notify_creator_on_done || 0);

    let status = existing.status;
    if (body.status !== undefined) {
      const next = String(body.status).trim().toUpperCase();
      if (!TASK_STATUSES.includes(next)) throw new ExpensesApiError(400, "Invalid task status");
      status = next;
    }

    const now = new Date().toISOString();
    const transitionedToDone = existing.status === "OPEN" && status === "DONE";
    const completedAt = transitionedToDone ? now : (status === "OPEN" ? null : existing.completed_at);
    const completedBy = transitionedToDone ? user.id : (status === "OPEN" ? null : existing.completed_by_user_id);

    const tags = body.tags !== undefined ? parseTagsInput(body.tags) : undefined;
    const subtasks = body.subtasks !== undefined ? parseSubtasksInput(body.subtasks) : undefined;
    const photoIds = body.photo_image_ids !== undefined ? parsePhotoIds(body.photo_image_ids) : undefined;

    if (photoIds !== undefined && photoIds.length > 0 && env?.DB) {
      const existingPhotosRes = await db.prepare("SELECT image_id FROM task_photos WHERE task_id = ?").bind(taskId).all();
      const existingPhotoIds = new Set((existingPhotosRes?.results || []).map(r => r.image_id));
      await assertTaskPhotosOwned(env, user, photoIds, existingPhotoIds);
    }

    await db
      .prepare(
        `UPDATE tasks
         SET list_id = ?, assignee_user_id = ?, title = ?, note = ?, is_important = ?,
             due_date = ?, remind_at_utc = ?, remind_sent_at = ?, recurrence_rule = ?,
             notify_creator_on_done = ?, status = ?, completed_at = ?, completed_by_user_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .bind(
        targetListId, assigneeId, title, note, isImportant,
        dueDate, remindAtUtc, remindSentAt, recurrenceRule,
        notifyCreator, status, completedAt, completedBy, now, taskId
      )
      .run();

    await writeTaskRelations(db, taskId, { tags, subtasks, photoIds }, now, true);
    const updatedTask = await loadTaskById(db, taskId);

    let nextTask = null;
    if (transitionedToDone && recurrenceRule) {
      const nextOcc = computeNextOccurrence(dueDate, remindAtUtc, recurrenceRule);
      const nextId = crypto.randomUUID();
      await db
        .prepare(
          `INSERT INTO tasks (
            id, list_id, created_by_user_id, assignee_user_id, title, note, is_important,
            due_date, remind_at_utc, remind_sent_at, recurrence_rule, notify_creator_on_done,
            status, completed_at, completed_by_user_id, is_deleted, deleted_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'OPEN', NULL, NULL, 0, NULL, ?, ?)`
        )
        .bind(
          nextId, targetListId, existing.created_by_user_id, assigneeId, title, note, isImportant,
          nextOcc.due_date, nextOcc.remind_at_utc, recurrenceRule, notifyCreator, now, now
        )
        .run();
      await writeTaskRelations(
        db,
        nextId,
        { tags: updatedTask.tags, subtasks: updatedTask.subtasks.map(s => ({ title: s.title, is_done: 0 })) },
        now,
        false
      );
      nextTask = await loadTaskById(db, nextId);
    }

    if (transitionedToDone && notifyCreator && user.id !== existing.created_by_user_id) {
      await notifyCreatorTaskDone(db, env, { ...existing, title }, user);
    }

    return json(nextTask ? { task: updatedTask, next_task: nextTask } : { task: updatedTask });
  }

  if (taskMatch && method === "DELETE") {
    const taskId = taskMatch[1];
    const taskRow = await db.prepare("SELECT * FROM tasks WHERE id = ? AND is_deleted = 0").bind(taskId).first();
    if (!taskRow) throw new ExpensesApiError(404, "Task not found");
    const { member } = await requireListMembership(db, taskRow.list_id, user.id);
    if (taskRow.created_by_user_id !== user.id && member.role !== "OWNER") {
      throw new ExpensesApiError(403, "Only task creator or list owner can delete this task");
    }
    const now = new Date().toISOString();
    await db
      .prepare("UPDATE tasks SET is_deleted = 1, deleted_at = ?, updated_at = ? WHERE id = ?")
      .bind(now, now, taskId)
      .run();
    return json({ ok: true, id: taskId });
  }

  return null;
}
