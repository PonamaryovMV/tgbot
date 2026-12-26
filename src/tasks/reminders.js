import { json } from "../../worker.js";
import { ensureTasksSchema, getExpensesDb } from "./schema.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

async function callTelegram(botToken, method, payload) {
  if (!botToken) return { ok: false, skipped: true };
  const endpoint = ["https://api.", "telegram.org/bot", botToken, "/", method].join("");
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    return res.ok ? { ok: true, status: res.status } : { ok: false, status: res.status };
  } catch (error) {
    return { ok: false, error: error?.message || "Network error" };
  }
}

export function getLocalDateTimeParts(date, timeZone = "Europe/Moscow") {
  const opts = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", { timeZone, ...opts });
  } catch {
    formatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow", ...opts });
  }
  const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return { localDate: `${parts.year}-${parts.month}-${parts.day}`, localTime: `${hour}:${parts.minute}` };
}

function shiftIsoDate(dateStr, days) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || null;
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

const getMutationChanges = (result) => Number(result?.meta?.changes ?? result?.changes ?? 0);

function buildReminderKeyboard(taskId) {
  return {
    inline_keyboard: [[
      { text: "✅ Готово", callback_data: `task_done:${taskId}` },
      { text: "⏰ На завтра", callback_data: `task_snooze:${taskId}:tomorrow` },
      { text: "⏰ +1 час", callback_data: `task_snooze:${taskId}:1h` }
    ]]
  };
}

function formatReminderMessage(task) {
  const important = Number(task.is_important) === 1 ? " ❗" : "";
  const lines = [`⏰ Напоминание${important}`, `${task.list_icon || "📋"} ${task.list_title || "Списки"}`, "", `• ${task.title}`];
  if (task.due_date) lines.push(`📅 Срок: ${task.due_date}`);
  if (task.note) {
    const snippet = String(task.note).trim().slice(0, 180);
    if (snippet) lines.push(`📝 ${snippet}`);
  }
  return lines.join("\n");
}

function formatDigestMessage(localDate, tasks) {
  const overdue = tasks.filter((t) => t.due_date < localDate);
  const today = tasks.filter((t) => t.due_date === localDate);
  const lines = [`🌅 Утренняя сводка на ${localDate}`];
  if (overdue.length > 0) {
    lines.push("", `🔴 Просрочено (${overdue.length}):`);
    for (const item of overdue.slice(0, 10)) {
      lines.push(`• ${Number(item.is_important) === 1 ? "❗ " : ""}${item.title} (${item.due_date})`);
    }
    if (overdue.length > 10) lines.push(`… и ещё ${overdue.length - 10}`);
  }
  if (today.length > 0) {
    lines.push("", `📅 Сегодня (${today.length}):`);
    for (const item of today.slice(0, 15)) {
      lines.push(`• ${Number(item.is_important) === 1 ? "❗ " : ""}${item.title}`);
    }
    if (today.length > 15) lines.push(`… и ещё ${today.length - 15}`);
  }
  return lines.join("\n");
}

async function processExactReminders(db, env, nowIso) {
  const { results: dueTasks = [] } = await db.prepare(
    `SELECT t.id, t.list_id, t.assignee_user_id, t.title, t.note, t.is_important, t.due_date,
            l.title AS list_title, l.icon AS list_icon
     FROM tasks t JOIN task_lists l ON l.id = t.list_id
     WHERE t.is_deleted = 0 AND t.status = 'OPEN' AND l.is_archived = 0
       AND t.remind_at_utc IS NOT NULL AND t.remind_at_utc <= ? AND t.remind_sent_at IS NULL
     ORDER BY t.remind_at_utc ASC LIMIT 100`
  ).bind(nowIso).all();

  let sentCount = 0;
  for (const task of dueTasks) {
    const claim = await db.prepare(
      `UPDATE tasks SET remind_sent_at = ?, updated_at = ?
       WHERE id = ? AND remind_sent_at IS NULL AND status = 'OPEN' AND is_deleted = 0`
    ).bind(nowIso, nowIso, task.id).run();
    if (getMutationChanges(claim) !== 1) continue;

    let recipients = [];
    if (task.assignee_user_id) {
      const user = await db.prepare("SELECT id, telegram_id, display_name FROM users WHERE id = ?")
        .bind(task.assignee_user_id).first();
      if (user?.telegram_id) recipients = [user];
    } else {
      const res = await db.prepare(
        `SELECT u.id, u.telegram_id, u.display_name
         FROM task_list_members m JOIN users u ON u.id = m.user_id WHERE m.list_id = ?`
      ).bind(task.list_id).all();
      recipients = (res?.results || []).filter((r) => r?.telegram_id);
    }

    const text = formatReminderMessage(task);
    const replyMarkup = buildReminderKeyboard(task.id);
    for (const recipient of recipients) {
      const outcome = await callTelegram(env?.BOT_TOKEN, "sendMessage", {
        chat_id: recipient.telegram_id, text, reply_markup: replyMarkup
      });
      if (outcome.ok) sentCount += 1;
    }
  }
  return sentCount;
}

async function processMorningDigests(db, env, now, nowIso) {
  const { results: prefsList = [] } = await db.prepare(
    `SELECT p.user_id, p.timezone, p.digest_time_local, p.digest_last_sent_date, u.telegram_id, u.display_name
     FROM task_user_prefs p JOIN users u ON u.id = p.user_id WHERE p.digest_enabled = 1`
  ).all();

  let digestsSent = 0;
  for (const pref of prefsList) {
    if (!pref?.telegram_id) continue;
    const { localDate, localTime } = getLocalDateTimeParts(now, pref.timezone || "Europe/Moscow");
    if (localTime < (pref.digest_time_local || "09:00") || pref.digest_last_sent_date === localDate) continue;

    const claim = await db.prepare(
      `UPDATE task_user_prefs SET digest_last_sent_date = ?, updated_at = ?
       WHERE user_id = ? AND (digest_last_sent_date IS NULL OR digest_last_sent_date != ?)`
    ).bind(localDate, nowIso, pref.user_id, localDate).run();
    if (getMutationChanges(claim) !== 1) continue;

    const { results: tasks = [] } = await db.prepare(
      `SELECT t.id, t.title, t.due_date, t.is_important, l.title AS list_title, l.icon AS list_icon
       FROM tasks t
       JOIN task_lists l ON l.id = t.list_id
       JOIN task_list_members m ON m.list_id = t.list_id AND m.user_id = ?
       WHERE t.is_deleted = 0 AND t.status = 'OPEN' AND l.is_archived = 0
         AND t.due_date IS NOT NULL AND t.due_date <= ?
         AND (t.assignee_user_id = ? OR t.assignee_user_id IS NULL)
       ORDER BY t.due_date ASC, t.is_important DESC, t.created_at ASC LIMIT 30`
    ).bind(pref.user_id, localDate, pref.user_id).all();
    if (tasks.length === 0) continue;

    const payload = { chat_id: pref.telegram_id, text: formatDigestMessage(localDate, tasks) };
    if (env?.WEBAPP_URL) {
      const normalized = env.WEBAPP_URL.endsWith("/") ? env.WEBAPP_URL : `${env.WEBAPP_URL}/`;
      const tasksUrl = new URL(normalized);
      tasksUrl.searchParams.set("module", "tasks");
      payload.reply_markup = { inline_keyboard: [[{ text: "📋 Открыть списки", web_app: { url: tasksUrl.toString() } }]] };
    }

    const outcome = await callTelegram(env?.BOT_TOKEN, "sendMessage", payload);
    if (outcome.ok) digestsSent += 1;
  }
  return digestsSent;
}

export async function runTasksCron(env, nowDate = new Date()) {
  const db = getExpensesDb(env);
  await ensureTasksSchema(db);
  const now = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const nowIso = now.toISOString();
  const remindersSent = await processExactReminders(db, env, nowIso);
  const digestsSent = await processMorningDigests(db, env, now, nowIso);
  return { ok: true, reminders_sent: remindersSent, digests_sent: digestsSent };
}

export async function tryHandleTasksCallbackQuery(request, env, nowDate = new Date()) {
  if (request.method !== "POST") return null;
  const url = new URL(request.url);
  if (url.pathname !== "/" && url.pathname !== "/webhook") return null;

  const secretHeader = env?.WEBHOOK_SECRET || "";
  if (secretHeader && request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secretHeader) return null;

  const rawBody = await request.clone().text().catch(() => "");
  if (!rawBody) return null;
  let update;
  try { update = JSON.parse(rawBody); } catch { return null; }

  const cb = update?.callback_query;
  const data = String(cb?.data || "");
  if (!cb?.id || (!data.startsWith("task_done:") && !data.startsWith("task_snooze:"))) return null;

  const doneMatch = data.match(/^task_done:([A-Za-z0-9_-]{1,64})$/);
  const snoozeMatch = data.match(/^task_snooze:([A-Za-z0-9_-]{1,64}):(tomorrow|1h)$/);
  if (!doneMatch && !snoozeMatch) return null;

  const taskId = doneMatch ? doneMatch[1] : snoozeMatch[1];
  const db = getExpensesDb(env);
  await ensureTasksSchema(db);

  const actorTgId = Number(cb.from?.id || 0);
  const actor = actorTgId
    ? await db.prepare("SELECT id, telegram_id, display_name FROM users WHERE telegram_id = ?").bind(actorTgId).first()
    : null;
  const task = await db.prepare(
    `SELECT t.*, l.title AS list_title, l.icon AS list_icon
     FROM tasks t JOIN task_lists l ON l.id = t.list_id WHERE t.id = ? AND t.is_deleted = 0`
  ).bind(taskId).first();

  if (!task) {
    await callTelegram(env?.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: cb.id, text: "Задача не найдена" });
    return json({ ok: true });
  }

  const membership = actor
    ? await db.prepare("SELECT id FROM task_list_members WHERE list_id = ? AND user_id = ?").bind(task.list_id, actor.id).first()
    : null;
  if (!membership) {
    await callTelegram(env?.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: cb.id, text: "Нет доступа к этой задаче", show_alert: true });
    return json({ ok: true });
  }

  const now = nowDate instanceof Date ? nowDate : new Date(nowDate);
  const nowIso = now.toISOString();
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;

  if (doneMatch) {
    if (task.status !== "DONE") {
      await db.prepare("UPDATE tasks SET status = 'DONE', completed_at = ?, completed_by_user_id = ?, updated_at = ? WHERE id = ?")
        .bind(nowIso, actor.id, nowIso, task.id).run();
      if (Number(task.notify_creator_on_done) === 1 && task.created_by_user_id && task.created_by_user_id !== actor.id) {
        const creator = await db.prepare("SELECT telegram_id FROM users WHERE id = ?").bind(task.created_by_user_id).first();
        if (creator?.telegram_id) {
          await callTelegram(env?.BOT_TOKEN, "sendMessage", {
            chat_id: creator.telegram_id,
            text: `✅ ${actor.display_name || "Участник"} выполнил(а): ${task.title}`
          });
        }
      }
    }
    if (chatId && messageId) {
      await callTelegram(env?.BOT_TOKEN, "editMessageText", {
        chat_id: chatId, message_id: messageId, text: `✅ Выполнено: ${task.title}`, reply_markup: { inline_keyboard: [] }
      });
    }
    await callTelegram(env?.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: cb.id, text: "Отмечено как выполнено ✅" });
    return json({ ok: true });
  }

  const mode = snoozeMatch[2];
  let nextRemindAt;
  let nextDueDate = task.due_date || null;
  if (mode === "1h") {
    nextRemindAt = new Date(now.getTime() + HOUR_MS).toISOString();
  } else {
    const parsedPrev = task.remind_at_utc ? Date.parse(task.remind_at_utc) : NaN;
    const candidate = Number.isFinite(parsedPrev) ? parsedPrev + DAY_MS : now.getTime() + DAY_MS;
    nextRemindAt = new Date(candidate > now.getTime() ? candidate : now.getTime() + DAY_MS).toISOString();
    if (task.due_date) nextDueDate = shiftIsoDate(task.due_date, 1);
  }

  await db.prepare("UPDATE tasks SET remind_at_utc = ?, remind_sent_at = NULL, due_date = ?, updated_at = ? WHERE id = ?")
    .bind(nextRemindAt, nextDueDate, nowIso, task.id).run();

  const label = mode === "tomorrow" ? "на завтра" : "на +1 час";
  if (chatId && messageId) {
    await callTelegram(env?.BOT_TOKEN, "editMessageText", {
      chat_id: chatId, message_id: messageId, text: `⏰ Отложено ${label}: ${task.title}`, reply_markup: { inline_keyboard: [] }
    });
  }
  await callTelegram(env?.BOT_TOKEN, "answerCallbackQuery", {
    callback_query_id: cb.id,
    text: mode === "tomorrow" ? "Перенесено на завтра ⏰" : "Напомню через 1 час ⏰"
  });
  return json({ ok: true });
}
