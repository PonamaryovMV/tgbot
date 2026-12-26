import { json } from "../../worker.js";
import { ExpensesApiError } from "../expenses/schema.js";
import {
  sanitizeOptionalDateISO,
  sanitizeTaskListTitle,
  sanitizeTaskListIcon,
  sanitizeTaskListColor,
  generateTaskInviteToken
} from "./schema.js";

export function getLocalTodayISO(timezone = "Europe/Moscow") {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || "Europe/Moscow",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export async function resolveUserToday(db, userId, queryToday) {
  const explicit = sanitizeOptionalDateISO(queryToday);
  if (explicit) return explicit;
  const pref = await db
    .prepare("SELECT timezone FROM task_user_prefs WHERE user_id = ?")
    .bind(userId)
    .first();
  return getLocalTodayISO(pref?.timezone || "Europe/Moscow");
}

export async function requireListMembership(db, listId, userId, { requireOwner = false } = {}) {
  const listRow = await db
    .prepare("SELECT * FROM task_lists WHERE id = ?")
    .bind(listId)
    .first();
  if (!listRow) {
    throw new ExpensesApiError(404, "List not found");
  }
  const member = await db
    .prepare("SELECT * FROM task_list_members WHERE list_id = ? AND user_id = ?")
    .bind(listId, userId)
    .first();
  if (!member) {
    throw new ExpensesApiError(403, "You are not a member of this list");
  }
  if (requireOwner && member.role !== "OWNER") {
    throw new ExpensesApiError(403, "Only list owner can perform this action");
  }
  return { listRow, member };
}

async function loadMembersByListIds(db, listIds) {
  const byList = new Map();
  if (!listIds.length) return byList;
  const placeholders = listIds.map(() => "?").join(", ");
  const res = await db
    .prepare(
      `SELECT m.list_id, m.user_id, m.role, m.joined_at, u.display_name, u.username
       FROM task_list_members m
       JOIN users u ON u.id = m.user_id
       WHERE m.list_id IN (${placeholders})
       ORDER BY CASE WHEN m.role = 'OWNER' THEN 0 ELSE 1 END, m.joined_at ASC`
    )
    .bind(...listIds)
    .all();

  for (const row of Array.isArray(res?.results) ? res.results : []) {
    if (!byList.has(row.list_id)) byList.set(row.list_id, []);
    byList.get(row.list_id).push({
      user_id: row.user_id,
      display_name: row.display_name || "Пользователь",
      username: row.username || "",
      role: row.role || "MEMBER"
    });
  }
  return byList;
}

function formatListRow(row, members) {
  return {
    id: row.id,
    title: row.title,
    icon: row.icon || "🏠",
    color: row.color || "#38BDF8",
    owner_id: row.owner_id,
    invite_token: row.invite_token,
    is_archived: Number(row.is_archived) ? 1 : 0,
    role: row.role || "MEMBER",
    open_count: Number(row.open_count) || 0,
    overdue_count: Number(row.overdue_count) || 0,
    members
  };
}

async function loadSingleList(db, listId, userId, today) {
  const row = await db
    .prepare(
      `SELECT l.id, l.title, l.icon, l.color, l.owner_id, l.invite_token, l.is_archived,
              m.role,
              (SELECT COUNT(*) FROM tasks t
               WHERE t.list_id = l.id AND t.is_deleted = 0 AND t.status = 'OPEN') AS open_count,
              (SELECT COUNT(*) FROM tasks t
               WHERE t.list_id = l.id AND t.is_deleted = 0 AND t.status = 'OPEN'
                 AND t.due_date IS NOT NULL AND t.due_date != '' AND t.due_date < ?) AS overdue_count
       FROM task_lists l
       JOIN task_list_members m ON m.list_id = l.id
       WHERE l.id = ? AND m.user_id = ?`
    )
    .bind(today, listId, userId)
    .first();
  if (!row) return null;
  const membersMap = await loadMembersByListIds(db, [listId]);
  return formatListRow(row, membersMap.get(listId) || []);
}

function buildTaskInviteUrl(env, inviteToken) {
  const botUsername = String(env?.BOT_USERNAME || "").trim().replace(/^@/, "");
  if (botUsername) {
    return `https://t.me/${botUsername}?start=${inviteToken}`;
  }
  if (env?.WEBAPP_URL) {
    const base = env.WEBAPP_URL.endsWith("/") ? env.WEBAPP_URL : `${env.WEBAPP_URL}/`;
    const u = new URL(base);
    u.searchParams.set("module", "tasks");
    u.searchParams.set("invite", inviteToken);
    return u.toString();
  }
  return `?module=tasks&invite=${inviteToken}`;
}

export async function handleTaskListsRoute(request, db, user, path, method, url, env = null) {
  if (path === "/api/tasks/lists" && method === "GET") {
    const today = await resolveUserToday(db, user.id, url.searchParams.get("today"));
    const res = await db
      .prepare(
        `SELECT l.id, l.title, l.icon, l.color, l.owner_id, l.invite_token, l.is_archived,
                m.role,
                (SELECT COUNT(*) FROM tasks t
                 WHERE t.list_id = l.id AND t.is_deleted = 0 AND t.status = 'OPEN') AS open_count,
                (SELECT COUNT(*) FROM tasks t
                 WHERE t.list_id = l.id AND t.is_deleted = 0 AND t.status = 'OPEN'
                   AND t.due_date IS NOT NULL AND t.due_date != '' AND t.due_date < ?) AS overdue_count
         FROM task_lists l
         JOIN task_list_members m ON m.list_id = l.id
         WHERE m.user_id = ?
         ORDER BY l.is_archived ASC, l.created_at ASC`
      )
      .bind(today, user.id)
      .all();

    const rows = Array.isArray(res?.results) ? res.results : [];
    const membersMap = await loadMembersByListIds(db, rows.map(r => r.id));
    const lists = rows.map(r => formatListRow(r, membersMap.get(r.id) || []));
    return json({ lists });
  }

  if (path === "/api/tasks/lists" && method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new ExpensesApiError(400, "Invalid JSON payload");
    }
    const title = sanitizeTaskListTitle(body.title);
    const icon = sanitizeTaskListIcon(body.icon);
    const color = sanitizeTaskListColor(body.color);
    const now = new Date().toISOString();
    const listId = crypto.randomUUID();
    const inviteToken = generateTaskInviteToken();

    await db
      .prepare(
        `INSERT INTO task_lists (
          id, title, icon, color, owner_id, invite_token, is_archived, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .bind(listId, title, icon, color, user.id, inviteToken, now, now)
      .run();

    await db
      .prepare(
        `INSERT INTO task_list_members (id, list_id, user_id, role, joined_at)
         VALUES (?, ?, ?, 'OWNER', ?)`
      )
      .bind(crypto.randomUUID(), listId, user.id, now)
      .run();

    const today = await resolveUserToday(db, user.id, null);
    const list = await loadSingleList(db, listId, user.id, today);
    return json({ list }, 201);
  }

  if (path === "/api/tasks/join" && method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new ExpensesApiError(400, "Invalid JSON payload");
    }
    const token = String(body.invite_token || "").trim();
    if (!token) {
      throw new ExpensesApiError(400, "invite_token is required");
    }
    const listRow = await db
      .prepare("SELECT * FROM task_lists WHERE invite_token = ?")
      .bind(token)
      .first();
    if (!listRow) {
      throw new ExpensesApiError(404, "Invite token is invalid");
    }

    const existing = await db
      .prepare("SELECT id FROM task_list_members WHERE list_id = ? AND user_id = ?")
      .bind(listRow.id, user.id)
      .first();
    if (!existing) {
      await db
        .prepare(
          `INSERT INTO task_list_members (id, list_id, user_id, role, joined_at)
           VALUES (?, ?, ?, 'MEMBER', ?)`
        )
        .bind(crypto.randomUUID(), listRow.id, user.id, new Date().toISOString())
        .run();
    }

    const today = await resolveUserToday(db, user.id, null);
    const list = await loadSingleList(db, listRow.id, user.id, today);
    return json({ list });
  }

  const inviteMatch = path.match(/^\/api\/tasks\/lists\/([A-Za-z0-9_-]+)\/invite$/);
  if (inviteMatch && method === "POST") {
    const listId = inviteMatch[1];
    const { listRow } = await requireListMembership(db, listId, user.id, { requireOwner: true });
    const body = await request.json().catch(() => ({}));
    let token = listRow.invite_token;
    if (body?.regenerate) {
      token = generateTaskInviteToken();
      await db
        .prepare("UPDATE task_lists SET invite_token = ?, updated_at = ? WHERE id = ?")
        .bind(token, new Date().toISOString(), listId)
        .run();
    }
    return json({
      invite_token: token,
      invite_url: buildTaskInviteUrl(env, token)
    });
  }

  const memberMatch = path.match(/^\/api\/tasks\/lists\/([A-Za-z0-9_-]+)\/members\/([A-Za-z0-9_-]+)$/);
  if (memberMatch && method === "DELETE") {
    const [, listId, targetUserId] = memberMatch;
    const { member: actor } = await requireListMembership(db, listId, user.id);
    const target = await db
      .prepare("SELECT * FROM task_list_members WHERE list_id = ? AND user_id = ?")
      .bind(listId, targetUserId)
      .first();
    if (!target) {
      throw new ExpensesApiError(404, "Member not found");
    }
    if (target.role === "OWNER") {
      throw new ExpensesApiError(400, "Cannot remove list owner");
    }
    if (actor.role !== "OWNER" && actor.user_id !== targetUserId) {
      throw new ExpensesApiError(403, "Only list owner can remove other members");
    }

    await db
      .prepare("DELETE FROM task_list_members WHERE list_id = ? AND user_id = ?")
      .bind(listId, targetUserId)
      .run();
    await db
      .prepare(
        `UPDATE tasks SET assignee_user_id = NULL, updated_at = ?
         WHERE list_id = ? AND assignee_user_id = ? AND status = 'OPEN'`
      )
      .bind(new Date().toISOString(), listId, targetUserId)
      .run();

    return json({ ok: true });
  }

  const listMatch = path.match(/^\/api\/tasks\/lists\/([A-Za-z0-9_-]+)$/);
  if (listMatch && method === "PATCH") {
    const listId = listMatch[1];
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      throw new ExpensesApiError(400, "Invalid JSON payload");
    }
    const { listRow } = await requireListMembership(db, listId, user.id, { requireOwner: true });

    const title = body.title !== undefined ? sanitizeTaskListTitle(body.title) : listRow.title;
    const icon = body.icon !== undefined ? sanitizeTaskListIcon(body.icon) : listRow.icon;
    const color = body.color !== undefined ? sanitizeTaskListColor(body.color) : listRow.color;
    const isArchived = body.is_archived !== undefined
      ? (body.is_archived ? 1 : 0)
      : Number(listRow.is_archived || 0);

    await db
      .prepare(
        `UPDATE task_lists
         SET title = ?, icon = ?, color = ?, is_archived = ?, updated_at = ?
         WHERE id = ?`
      )
      .bind(title, icon, color, isArchived, new Date().toISOString(), listId)
      .run();

    const today = await resolveUserToday(db, user.id, null);
    const list = await loadSingleList(db, listId, user.id, today);
    return json({ list });
  }

  return null;
}
