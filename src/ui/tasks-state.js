import {
  API_ORIGIN, tg, isTelegramSession, isBrowserDemo, startParam,
  tgUserId, telegramViewerName, readApiResponse, showToast, triggerHaptic
} from "./state.js";

const CARD_MODE_KEY = "tg_tasks_card_mode_v1";
const PREFS_DEFAULT = {
  card_view_mode: "COMPACT",
  digest_enabled: true,
  digest_time_local: "09:00",
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Moscow"
};
const isOffline = () => isBrowserDemo || !isTelegramSession || !API_ORIGIN;
let renderHook = () => {}, hubHook = () => {}, undoTimer = null;
const taskImageCache = new Map();

export const registerTasksHooks = hooks => {
  if (hooks.render) renderHook = hooks.render;
  if (hooks.syncHub) hubHook = hooks.syncHub;
};
export const isoDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const shiftDate = (baseIso, days) => {
  const [y, m, d] = baseIso.split("-").map(Number);
  return isoDate(new Date(y, m - 1, d + days));
};
const loadCardMode = () => { try { return localStorage.getItem(CARD_MODE_KEY) === "PROGRESS" ? "PROGRESS" : "COMPACT"; } catch { return "COMPACT"; } };
export const saveCardModeLocal = mode => { try { localStorage.setItem(CARD_MODE_KEY, mode === "PROGRESS" ? "PROGRESS" : "COMPACT"); } catch {} };

const now = new Date();
export const tasksState = {
  loaded: false, loading: false, tab: "tasks", scope: "all", selectedDate: isoDate(now),
  assignee: "all", tag: "", listId: "", search: "", searchOpen: false, showDone: false,
  calYear: now.getFullYear(), calMonth: now.getMonth(),
  prefs: { ...PREFS_DEFAULT, card_view_mode: loadCardMode() },
  lists: [], tasks: [], viewerUserId: null, lastDeleted: null, detailTaskId: null,
  editTaskId: null, editDraft: null, editingListId: null, lightboxUrl: "", justCompletedAt: 0
};

function normalizeList(l) {
  if (!l || typeof l !== "object") return l;
  return {
    ...l,
    my_role: l.my_role ?? l.role ?? "MEMBER",
    archived: Boolean(l.archived ?? l.is_archived),
    members: (l.members || []).map(m => ({ ...m, name: m.name || m.display_name || m.username || "Участник" }))
  };
}

function normalizeTask(t) {
  if (!t || typeof t !== "object") return t;
  const photos = Array.isArray(t.photos) ? t.photos : [];
  const images = Array.isArray(t.images)
    ? t.images
    : photos.map(p => (typeof p === "string" ? p : p?.url || (p?.image_id ? `/api/tasks/img/${p.image_id}` : ""))).filter(Boolean);
  const subtasks = Array.isArray(t.subtasks)
    ? t.subtasks.map((s, i) => ({ ...s, id: s.id || `sub_${i}_${Date.now()}`, done: Boolean(s.done ?? s.is_done) }))
    : [];
  let remindTime = t.remind_time_local || "";
  if (!remindTime && t.remind_at_utc) {
    const dt = new Date(t.remind_at_utc);
    if (!Number.isNaN(dt.getTime())) {
      remindTime = `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
    }
  }
  return {
    ...t,
    important: Boolean(t.important ?? t.is_important),
    repeat_rule: t.repeat_rule ?? t.recurrence_rule ?? "",
    remind_time_local: remindTime,
    notify_creator_on_done: Boolean(t.notify_creator_on_done),
    images,
    subtasks
  };
}

const authHeaders = (json = false) => ({
  "X-Telegram-Init-Data": tg?.initData || "",
  ...(json ? { "Content-Type": "application/json" } : {})
});
const apiFetch = async (path, opts = {}) => readApiResponse(await fetch(`${API_ORIGIN}${path}`, {
  ...opts,
  headers: { ...authHeaders(Boolean(opts.body && !(opts.body instanceof FormData))), ...(opts.headers || {}) }
}));

const demoSvg = () => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#0E7490"/><circle cx="190" cy="40" r="24" fill="#22D3EE" opacity=".45"/><text x="20" y="90" fill="#F8FAFC" font-family="sans-serif" font-size="18" font-weight="700">Список покупок</text></svg>`)}`;

function seedDemoData() {
  const today = isoDate();
  const me = { user_id: tgUserId, name: telegramViewerName || "Максим", role: "OWNER" };
  const anna = { user_id: 2002, name: "Анна", role: "MEMBER" };
  tasksState.lists = [{
    id: "demo_list_family", title: "Семья", icon: "home", color: "#38BDF8",
    invite_token: "task_demo_family_2026", archived: false, my_role: "OWNER",
    members: [me, anna], open_count: 5, overdue_count: 1
  }];
  tasksState.tasks = [
    { id: "dt1", list_id: "demo_list_family", title: "Оплатить интернет", note: "Договор №4410, до конца дня", status: "OPEN", due_date: shiftDate(today, -1), remind_time_local: "10:00", important: true, assignee_user_id: me.user_id, creator_user_id: anna.user_id, tags: ["дом", "счета"], repeat_rule: "MONTHLY", notify_creator_on_done: true, subtasks: [], images: [] },
    { id: "dt2", list_id: "demo_list_family", title: "Купить продукты на неделю", note: "Проверить остатки молока и сыра", status: "OPEN", due_date: today, remind_time_local: "18:30", important: false, assignee_user_id: null, creator_user_id: me.user_id, tags: ["покупки"], repeat_rule: null, notify_creator_on_done: false, subtasks: [{ id: "s1", title: "Молоко и йогурт", done: true }, { id: "s2", title: "Хлеб на закваске", done: false }, { id: "s3", title: "Яблоки и зелень", done: false }], images: [demoSvg()] },
    { id: "dt3", list_id: "demo_list_family", title: "Записать кота к ветеринару", note: "Ежегодная прививка", status: "OPEN", due_date: shiftDate(today, 2), remind_time_local: "11:00", important: true, assignee_user_id: anna.user_id, creator_user_id: me.user_id, tags: ["питомец"], repeat_rule: null, notify_creator_on_done: true, subtasks: [], images: [] },
    { id: "dt4", list_id: "demo_list_family", title: "Полить цветы на балконе", note: "", status: "OPEN", due_date: today, remind_time_local: "09:30", important: false, assignee_user_id: me.user_id, creator_user_id: me.user_id, tags: ["дом"], repeat_rule: "DAILY", notify_creator_on_done: false, subtasks: [], images: [] },
    { id: "dt5", list_id: "demo_list_family", title: "Разобрать шкаф в прихожей", note: "Отложить зимние куртки", status: "OPEN", due_date: null, remind_time_local: null, important: false, assignee_user_id: null, creator_user_id: me.user_id, tags: ["уборка"], repeat_rule: null, notify_creator_on_done: false, subtasks: [{ id: "s4", title: "Собрать пакет в благотворительность", done: false }], images: [] },
    { id: "dt6", list_id: "demo_list_family", title: "Забрать посылку из ПВЗ", note: "Код в SMS", status: "DONE", due_date: today, remind_time_local: null, important: false, assignee_user_id: me.user_id, creator_user_id: me.user_id, tags: ["покупки"], repeat_rule: null, notify_creator_on_done: false, subtasks: [], images: [] }
  ];
  tasksState.loaded = true;
}

export function getTaskCounts() {
  const today = isoDate();
  const open = tasksState.tasks.filter(t => t.status !== "DONE" && !t.deleted_at);
  return { open: open.length, overdue: open.filter(t => t.due_date && t.due_date < today).length };
}
export function notifyStateChanged() { hubHook(getTaskCounts()); renderHook(); }

export async function loadTasksWorkspace(force = false) {
  if (tasksState.loading) return;
  if (tasksState.loaded && !force) { notifyStateChanged(); return; }
  if (isOffline()) { if (!tasksState.loaded) seedDemoData(); notifyStateChanged(); return; }
  tasksState.loading = true;
  try {
    const [listsRes, tasksRes, prefsRes] = await Promise.all([
      apiFetch("/api/tasks/lists"), apiFetch("/api/tasks?range=all&include_done=1"), apiFetch("/api/tasks/prefs").catch(() => null)
    ]);
    tasksState.lists = Array.isArray(listsRes?.lists) ? listsRes.lists.map(normalizeList) : [];
    tasksState.tasks = Array.isArray(tasksRes?.tasks) ? tasksRes.tasks.map(normalizeTask) : [];
    if (tasksRes?.viewer_user_id) tasksState.viewerUserId = tasksRes.viewer_user_id;
    if (prefsRes?.prefs) {
      tasksState.prefs = { ...PREFS_DEFAULT, ...prefsRes.prefs };
      saveCardModeLocal(tasksState.prefs.card_view_mode);
    }
    tasksState.loaded = true;
  } catch (err) { showToast(err.message || "Не удалось загрузить задачи"); }
  finally { tasksState.loading = false; notifyStateChanged(); }
}

export const isTaskOverdue = t => t.status !== "DONE" && Boolean(t.due_date) && t.due_date < isoDate();
export const getTaskStatusKey = t =>
  t.status === "DONE" ? "done" : isTaskOverdue(t) ? "overdue" : t.important ? "important" : (t.assignee_user_id == null ? "shared" : "personal");

export function getFilteredTasks() {
  const q = tasksState.search.trim().toLowerCase();
  return tasksState.tasks.filter(t => {
    if (t.deleted_at) return false;
    if (tasksState.listId && t.list_id !== tasksState.listId) return false;
    if (tasksState.assignee === "me") {
      const me = tasksState.viewerUserId;
      const matchesMe = me ? t.assignee_user_id === me : Number(t.assignee_user_id) === Number(tgUserId);
      if (!matchesMe) return false;
    }
    if (tasksState.assignee === "unassigned" && t.assignee_user_id != null) return false;
    if (tasksState.tag && !(t.tags || []).includes(tasksState.tag)) return false;
    return !q || `${t.title || ""} ${t.note || ""} ${(t.tags || []).join(" ")}`.toLowerCase().includes(q);
  });
}

export function matchesScope(t, scope = tasksState.scope, sel = tasksState.selectedDate) {
  const today = isoDate();
  if (scope === "all") return true;
  if (scope === "nodate") return !t.due_date;
  if (scope === "date") return t.due_date === sel;
  if (scope === "today") return Boolean(t.due_date) && t.due_date <= today;
  if (scope === "week") return Boolean(t.due_date) && t.due_date <= shiftDate(today, 6);
  if (scope === "month") return Boolean(t.due_date) && t.due_date.slice(0, 7) === today.slice(0, 7);
  return true;
}

export function buildGoogleCalendarUrl(task) {
  const base = "https://calendar.google.com/calendar/render?action=TEMPLATE";
  const text = encodeURIComponent(task.title || "Задача");
  const lines = [task.note || "", ...(task.subtasks || []).map(s => `${s.done ? "[x]" : "[ ]"} ${s.title}`)].filter(Boolean);
  const details = encodeURIComponent(lines.join("\n"));
  if (!task.due_date) return `${base}&text=${text}&details=${details}`;
  const compact = task.due_date.replace(/-/g, "");
  let dates = `${compact}/${shiftDate(task.due_date, 1).replace(/-/g, "")}`;
  if (task.remind_time_local && /^\d{2}:\d{2}$/.test(task.remind_time_local)) {
    const [hh, mm] = task.remind_time_local.split(":").map(Number);
    dates = `${compact}T${String(hh).padStart(2, "0")}${String(mm).padStart(2, "0")}00/${compact}T${String((hh + 1) % 24).padStart(2, "0")}${String(mm).padStart(2, "0")}00`;
  }
  return `${base}&text=${text}&dates=${dates}&details=${details}`;
}

export async function getProtectedTaskImageUrl(ref) {
  const val = String(ref || "");
  if (!val || /^data:|^blob:|^https?:/.test(val) || isOffline()) return val;
  if (taskImageCache.has(val)) return taskImageCache.get(val);
  try {
    const res = await fetch(`${API_ORIGIN}${val.startsWith("/api/") ? val : `/api/tasks/img/${encodeURIComponent(val)}`}`, { headers: authHeaders() });
    if (!res.ok) return "";
    const url = URL.createObjectURL(await res.blob());
    taskImageCache.set(val, url);
    return url;
  } catch { return ""; }
}

export async function hydrateTaskImages(root) {
  if (!root) return;
  await Promise.all([...root.querySelectorAll("img[data-task-img]")].map(async img => {
    const url = await getProtectedTaskImageUrl(img.getAttribute("data-task-img"));
    if (url && img.isConnected) img.src = url;
  }));
}

export async function uploadTaskPhoto(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Ошибка чтения файла"));
    reader.onload = e => {
      const img = new Image();
      img.onerror = () => reject(new Error("Некорректное изображение"));
      img.onload = () => {
        const MAX = 800; let w = img.width, h = img.height;
        if (w > h && w > MAX) { h = Math.round((h * MAX) / w); w = MAX; }
        else if (h >= w && h > MAX) { w = Math.round((w * MAX) / h); h = MAX; }
        const c = document.createElement("canvas"); c.width = w; c.height = h;
        c.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(c.toDataURL("image/jpeg", 0.78));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
  if (isOffline()) return dataUrl;
  const fd = new FormData();
  fd.append("file", await (await fetch(dataUrl)).blob(), "task-photo.jpg");
  const res = await apiFetch("/api/img", { method: "POST", body: fd });
  return res.image_id || res.url || dataUrl;
}

export async function toggleTaskDone(id, opts = {}) {
  const t = tasksState.tasks.find(x => x.id === id); if (!t) return;
  const next = t.status === "DONE" ? "OPEN" : "DONE";
  t.status = next;
  if (!opts.skipHaptic) triggerHaptic(next === "DONE" ? "success" : "light");
  if (!isOffline()) {
    try {
      const res = await apiFetch(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify({ status: next }) });
      if (res?.task) {
        const i = tasksState.tasks.findIndex(x => x.id === id);
        if (i >= 0) tasksState.tasks[i] = normalizeTask(res.task);
      }
      if (res?.next_task) tasksState.tasks.unshift(normalizeTask(res.next_task));
    }
    catch (err) { t.status = next === "DONE" ? "OPEN" : "DONE"; showToast(err.message); }
  }
  notifyStateChanged();
}

export async function toggleSubtask(taskId, subId) {
  const sub = tasksState.tasks.find(x => x.id === taskId)?.subtasks?.find(s => s.id === subId);
  if (!sub) return;
  sub.done = !sub.done;
  if (!isOffline()) {
    try { await apiFetch(`/api/tasks/${taskId}/subtasks/${subId}`, { method: "PATCH", body: JSON.stringify({ is_done: sub.done }) }); }
    catch (err) { sub.done = !sub.done; showToast(err.message); }
  }
  notifyStateChanged();
}

export async function saveTask(payload, editId = null) {
  if (isOffline()) {
    const norm = normalizeTask(payload);
    if (editId) { const i = tasksState.tasks.findIndex(x => x.id === editId); if (i >= 0) tasksState.tasks[i] = normalizeTask({ ...tasksState.tasks[i], ...norm }); }
    else tasksState.tasks.unshift(normalizeTask({ ...norm, id: `dt_${Date.now()}`, status: "OPEN", creator_user_id: tgUserId }));
    notifyStateChanged(); return true;
  }
  try {
    const res = await apiFetch(editId ? `/api/tasks/${editId}` : "/api/tasks", { method: editId ? "PATCH" : "POST", body: JSON.stringify(payload) });
    if (res?.task) {
      const norm = normalizeTask(res.task);
      const i = tasksState.tasks.findIndex(x => x.id === norm.id);
      if (i >= 0) tasksState.tasks[i] = norm; else tasksState.tasks.unshift(norm);
    }
    notifyStateChanged(); return true;
  } catch (err) { showToast(err.message || "Ошибка сохранения"); return false; }
}

export async function deleteTaskWithUndo(id) {
  const t = tasksState.tasks.find(x => x.id === id); if (!t) return;
  t.deleted_at = Date.now(); tasksState.lastDeleted = { id, title: t.title }; tasksState.detailTaskId = null;
  if (undoTimer) clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { tasksState.lastDeleted = null; notifyStateChanged(); }, 5000);
  if (!isOffline()) { try { await apiFetch(`/api/tasks/${id}`, { method: "DELETE" }); } catch (err) { showToast(err.message); } }
  notifyStateChanged();
}

export async function undoDeleteTask() {
  const d = tasksState.lastDeleted; if (!d) return;
  const t = tasksState.tasks.find(x => x.id === d.id); if (t) delete t.deleted_at;
  tasksState.lastDeleted = null; if (undoTimer) clearTimeout(undoTimer);
  if (!isOffline()) { try { await apiFetch(`/api/tasks/${d.id}/restore`, { method: "POST" }); } catch (err) { showToast(err.message); } }
  notifyStateChanged();
}

export async function saveList(payload, editId = null) {
  if (isOffline()) {
    if (editId) { const l = tasksState.lists.find(x => x.id === editId); if (l) Object.assign(l, payload); }
    else tasksState.lists.push({ ...payload, id: `dl_${Date.now()}`, invite_token: `task_demo_${Date.now()}`, my_role: "OWNER", members: [{ user_id: tgUserId, name: telegramViewerName || "Максим", role: "OWNER" }], archived: false });
    notifyStateChanged(); return true;
  }
  try {
    const res = await apiFetch(editId ? `/api/tasks/lists/${editId}` : "/api/tasks/lists", { method: editId ? "PATCH" : "POST", body: JSON.stringify(payload) });
    if (res?.list) {
      const norm = normalizeList(res.list);
      const i = tasksState.lists.findIndex(x => x.id === norm.id);
      if (i >= 0) tasksState.lists[i] = norm; else tasksState.lists.push(norm);
    }
    notifyStateChanged(); return true;
  } catch (err) { showToast(err.message || "Ошибка списка"); return false; }
}

export async function removeListMember(listId, memberUserId) {
  const l = tasksState.lists.find(x => x.id === listId);
  if (l) l.members = (l.members || []).filter(m => String(m.user_id) !== String(memberUserId));
  if (!isOffline()) {
    try { await apiFetch(`/api/tasks/lists/${listId}/members/${memberUserId}`, { method: "DELETE" }); } catch (err) { showToast(err.message); }
  }
  notifyStateChanged();
}

export async function updatePrefs(patch) {
  tasksState.prefs = { ...tasksState.prefs, ...patch };
  if (patch.card_view_mode) saveCardModeLocal(patch.card_view_mode);
  notifyStateChanged();
  if (!isOffline()) {
    try { await apiFetch("/api/tasks/prefs", { method: "PUT", body: JSON.stringify(tasksState.prefs) }); }
    catch (err) { showToast(err.message || "Не удалось сохранить настройки"); }
  }
}

export async function checkPendingTaskInvite() {
  const inv = String(new URLSearchParams(window.location.search).get("invite") || "").trim();
  const raw = typeof startParam === "string" ? startParam.trim() : "";
  const token = inv.startsWith("task_") ? inv : (raw.startsWith("task_") ? raw : "");
  if (!token || isOffline()) return;
  try {
    await apiFetch("/api/tasks/join", { method: "POST", body: JSON.stringify({ invite_token: token }) });
    showToast("Вы присоединились к списку"); await loadTasksWorkspace(true);
  } catch (err) { showToast(err.message || "Не удалось войти в список"); }
}
