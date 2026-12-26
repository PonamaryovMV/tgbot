import { escapeHtml, showToast, triggerHaptic } from "./state.js";
import {
  tasksState, isoDate, shiftDate, registerTasksHooks, notifyStateChanged,
  getFilteredTasks, matchesScope, getTaskStatusKey, isTaskOverdue,
  toggleTaskDone, undoDeleteTask, updatePrefs, hydrateTaskImages
} from "./tasks-state.js";
import {
  openNewTaskModal, openListModal, renderDetailSheet, renderTaskFormSheet,
  renderListFormSheet, renderLightbox, handleModalClick, handleModalChange, handleModalSubmit
} from "./tasks-modals.js";

const SVG = {
  back: `<svg class="tk-ico tk-ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 18l-6-6 6-6"/></svg>`,
  search: `<svg class="tk-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>`,
  plus: `<svg class="tk-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14"/></svg>`,
  tasks: `<svg class="tk-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>`,
  lists: `<svg class="tk-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>`,
  cal: `<svg class="tk-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="3"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>`,
  bell: `<svg class="tk-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8a6 6 0 10-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/></svg>`,
  repeat: `<svg class="tk-ico tk-ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 014-4h14M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 01-4 4H3"/></svg>`,
  check: `<svg class="tk-ico tk-ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M5 13l4 4L19 7"/></svg>`,
  copy: `<svg class="tk-ico tk-ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>`,
  settings: `<svg class="tk-ico tk-ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>`
};
const DOW_SHORT = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
const MONTHS_RU = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const TIMEZONES = ["Europe/Moscow", "Europe/Kaliningrad", "Asia/Yekaterinburg", "Asia/Novosibirsk", "Asia/Vladivostok", "Europe/Istanbul", "Asia/Tbilisi", "Asia/Almaty", "UTC"];
const esc = v => escapeHtml(String(v ?? ""));

function shortDateRu(iso) {
  if (!iso) return "";
  const today = isoDate();
  if (iso === today) return "Сегодня";
  if (iso === shiftDate(today, 1)) return "Завтра";
  if (iso === shiftDate(today, -1)) return "Вчера";
  const [, m, d] = iso.split("-");
  return `${d}.${m}`;
}

function renderTaskCard(t) {
  const mode = tasksState.prefs.card_view_mode === "PROGRESS" ? "PROGRESS" : "COMPACT";
  const status = getTaskStatusKey(t);
  const done = t.status === "DONE";
  const subs = t.subtasks || [];
  const subsDone = subs.filter(s => s.done).length;
  const pct = subs.length ? Math.round((subsDone / subs.length) * 100) : 0;
  const list = tasksState.lists.find(l => l.id === t.list_id);
  const firstImg = (t.images || [])[0];
  const imgAttr = firstImg ? (/^data:|^https?:/.test(String(firstImg)) ? `src="${esc(firstImg)}"` : `data-task-img="${esc(firstImg)}" src=""`) : "";

  const metaParts = [];
  if (t.due_date) {
    const cls = isTaskOverdue(t) ? "tk-badge-overdue" : "";
    metaParts.push(`<span class="${cls}">${esc(shortDateRu(t.due_date))}${t.remind_time_local ? ` ${esc(t.remind_time_local)}` : ""}</span>`);
  }
  if (t.important && !done) metaParts.push(`<span class="tk-badge-imp">Важно</span>`);
  if (t.repeat_rule) metaParts.push(`<span>${SVG.repeat}</span>`);
  if (mode === "COMPACT" && subs.length) metaParts.push(`<span>${subsDone}/${subs.length}</span>`);
  if (list && !tasksState.listId) metaParts.push(`<span>${esc(list.title)}</span>`);
  (t.tags || []).slice(0, 2).forEach(tag => metaParts.push(`<span class="tk-tag">#${esc(tag)}</span>`));

  return `<div class="tk-card status-${status} ${mode === "PROGRESS" ? "variant-progress" : ""}" data-act="open-detail" data-id="${esc(t.id)}">
    <button type="button" class="tk-check ${done ? "checked" : ""}" data-act="toggle-done" data-id="${esc(t.id)}" aria-label="${done ? "Вернуть" : "Выполнить"}">${done ? SVG.check : ""}</button>
    <div class="tk-card-body">
      <div class="tk-card-title">${esc(t.title)}</div>
      ${mode === "PROGRESS" && t.note ? `<div class="tk-card-note">${esc(t.note)}</div>` : ""}
      ${metaParts.length ? `<div class="tk-card-meta">${metaParts.join("")}</div>` : ""}
      ${mode === "PROGRESS" && subs.length ? `<div class="tk-progress-wrap"><div class="tk-progress-bar"><span style="width:${pct}%"></span></div><span>${subsDone}/${subs.length}</span></div>` : ""}
    </div>
    ${firstImg ? `<img class="tk-thumb" ${imgAttr} alt="" />` : ""}
  </div>`;
}

function renderWeekStrip(baseTasks) {
  const today = isoDate();
  const activeDates = new Set(baseTasks.filter(t => t.status !== "DONE" && t.due_date).map(t => t.due_date));
  const cells = [];
  for (let i = -1; i <= 5; i++) {
    const d = shiftDate(today, i);
    const dt = new Date(`${d}T12:00:00`);
    const isActive = tasksState.scope === "date" && tasksState.selectedDate === d;
    cells.push(`<button type="button" class="tk-day-pill ${d === today ? "is-today" : ""} ${activeDates.has(d) ? "has-tasks" : ""} ${isActive ? "active" : ""}" data-act="pick-day" data-date="${d}">
      <span>${DOW_SHORT[dt.getDay()]}</span><strong>${dt.getDate()}</strong><span class="tk-dot"></span>
    </button>`);
  }
  return `<div class="tk-week-strip">${cells.join("")}</div>`;
}

const completingIds = new Set();
const SPARK_VECTORS = [[0, -24], [21, -12], [21, 12], [0, 24], [-21, 12], [-21, -12]];
function spawnCheckSparks(btn) {
  if (!btn) return;
  const r = btn.getBoundingClientRect();
  const host = document.createElement("div");
  host.className = "tk-spark-burst";
  host.style.left = `${r.left + r.width / 2}px`;
  host.style.top = `${r.top + r.height / 2}px`;
  SPARK_VECTORS.forEach(([dx, dy], i) => {
    const s = document.createElement("span");
    s.className = "tk-spark";
    s.style.setProperty("--dx", `${dx}px`);
    s.style.setProperty("--dy", `${dy}px`);
    if (i % 2 === 1) s.style.background = "var(--tk-accent)";
    host.appendChild(s);
  });
  document.body.appendChild(host);
  setTimeout(() => host.remove(), 480);
}

function renderTasksTab() {
  const base = getFilteredTasks();
  const openBase = base.filter(t => t.status !== "DONE");
  const today = isoDate();
  const scopes = [
    ["all", `Все (${openBase.length})`], ["today", "Сегодня"], ["week", "Неделя"],
    ["month", "Месяц"], ["date", "Дата"], ["nodate", "Без даты"]
  ];
  const allTags = [...new Set(tasksState.tasks.flatMap(t => t.tags || []))].slice(0, 12);
  const activeList = tasksState.lists.find(l => l.id === tasksState.listId);
  const scoped = base.filter(t => matchesScope(t));
  const open = scoped.filter(t => t.status !== "DONE");
  const done = scoped.filter(t => t.status === "DONE");

  let bodyHtml = "";
  if (tasksState.scope === "all" || tasksState.scope === "today") {
    const groups = [
      ["ПРОСРОЧЕНО", "overdue", open.filter(t => t.due_date && t.due_date < today)],
      ["СЕГОДНЯ", "today", open.filter(t => t.due_date === today)],
      ["СКОРО", "", open.filter(t => t.due_date && t.due_date > today)],
      ["БЕЗ ДАТЫ", "", open.filter(t => !t.due_date)]
    ];
    bodyHtml = groups.filter(g => g[2].length).map(([label, cls, list]) =>
      `<div class="tk-group-head ${cls}"><span>${label}</span><span>${list.length}</span></div>${list.map(renderTaskCard).join("")}`
    ).join("");
  } else {
    bodyHtml = open.map(renderTaskCard).join("");
  }
  if (!bodyHtml) {
    bodyHtml = `<div class="tk-empty"><strong>Здесь пока пусто</strong><span>Нажмите «+», чтобы добавить задачу</span></div>`;
  }
  const bump = tasksState.justCompletedAt && Date.now() - tasksState.justCompletedAt < 900 ? "tk-done-bump" : "";
  const doneSection = done.length
    ? `<button type="button" class="tk-collapse-btn ${bump}" data-act="toggle-done-section"><span>Выполнено (${done.length})</span><span>${tasksState.showDone ? "Скрыть" : "Показать"}</span></button>${tasksState.showDone ? done.map(renderTaskCard).join("") : ""}`
    : "";

  return `${activeList ? `<div class="tk-scroll-row"><button type="button" class="tk-pill active" data-act="clear-list">${esc(activeList.title)} ✕</button></div>` : ""}
    ${renderWeekStrip(base)}
    <div class="tk-scroll-row">${scopes.map(([k, lbl]) => `<button type="button" class="tk-pill ${tasksState.scope === k ? "active" : ""}" data-act="set-scope" data-scope="${k}">${lbl}</button>`).join("")}</div>
    ${tasksState.scope === "date" ? `<div class="tk-date-picker-row"><input type="date" id="tkCustomDate" value="${esc(tasksState.selectedDate)}" /></div>` : ""}
    <div class="tk-seg">
      <button type="button" class="${tasksState.assignee === "all" ? "active" : ""}" data-act="set-assignee" data-val="all">Все</button>
      <button type="button" class="${tasksState.assignee === "me" ? "active" : ""}" data-act="set-assignee" data-val="me">Мои</button>
      <button type="button" class="${tasksState.assignee === "unassigned" ? "active" : ""}" data-act="set-assignee" data-val="unassigned">Общие</button>
    </div>
    ${allTags.length ? `<div class="tk-scroll-row tk-tag-row">${allTags.map(tag => `<button type="button" class="tk-tag-chip ${tasksState.tag === tag ? "active" : ""}" data-act="toggle-tag" data-tag="${esc(tag)}">#${esc(tag)}</button>`).join("")}</div>` : ""}
    ${bodyHtml}${doneSection}`;
}

function renderListsTab() {
  if (!tasksState.lists.length) {
    return `<div class="tk-empty"><strong>Списков пока нет</strong><p style="font-size:13px;margin:6px 0 12px;">Создайте общий список для семьи или домашних дел.</p><button type="button" class="tk-btn tk-btn-accent" data-act="new-list">Создать семейный список</button></div>`;
  }
  const today = isoDate();
  const cards = tasksState.lists.map(l => {
    const lTasks = tasksState.tasks.filter(t => !t.deleted_at && t.list_id === l.id && t.status !== "DONE");
    const overdue = lTasks.filter(t => t.due_date && t.due_date < today).length;
    return `<div class="tk-list-card" data-act="open-list" data-id="${esc(l.id)}">
      <span class="tk-list-dot" style="background:${esc(l.color || "#38BDF8")}"></span>
      <div class="tk-list-meta">
        <strong>${esc(l.title)} ${l.archived ? "<small>(архив)</small>" : ""}</strong>
        <small>Открыто: ${lTasks.length}${overdue ? ` · Просрочено: ${overdue}` : ""} · Участников: ${(l.members || []).length || 1}</small>
      </div>
      <div class="tk-list-actions">
        ${l.invite_token ? `<button type="button" class="tk-icon-btn" title="Копировать инвайт" data-act="copy-invite" data-token="${esc(l.invite_token)}">${SVG.copy}</button>` : ""}
        <button type="button" class="tk-icon-btn" title="Настройки" data-act="edit-list" data-id="${esc(l.id)}">${SVG.settings}</button>
      </div>
    </div>`;
  }).join("");
  return `${cards}<button type="button" class="tk-btn tk-btn-accent" style="width:100%;margin-top:6px;" data-act="new-list">+ Список</button>`;
}

function renderCalendarTab() {
  const { calYear: y, calMonth: m, selectedDate: sel } = tasksState;
  const firstDow = (new Date(y, m, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const today = isoDate();
  const datesWithTasks = new Set(tasksState.tasks.filter(t => !t.deleted_at && t.status !== "DONE" && t.due_date).map(t => t.due_date));
  const cells = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map(d => `<div class="tk-cal-dow">${d}</div>`);
  for (let i = 0; i < firstDow; i++) cells.push(`<div class="tk-cal-cell empty"></div>`);
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    cells.push(`<button type="button" class="tk-cal-cell ${iso === today ? "today" : ""} ${iso === sel ? "active" : ""}" data-act="cal-pick" data-date="${iso}">
      <span>${d}</span>${datesWithTasks.has(iso) ? `<span class="tk-cal-dot"></span>` : ""}
    </button>`);
  }
  const dayTasks = tasksState.tasks.filter(t => !t.deleted_at && t.due_date === sel);
  return `<div class="tk-cal-head">
      <button type="button" class="tk-icon-btn" data-act="cal-prev">‹</button>
      <strong>${MONTHS_RU[m]} ${y}</strong>
      <button type="button" class="tk-icon-btn" data-act="cal-next">›</button>
    </div>
    <div class="tk-cal-grid">${cells.join("")}</div>
    <div class="tk-group-head"><span>Задачи на ${esc(shortDateRu(sel))}</span><span>${dayTasks.length}</span></div>
    ${dayTasks.length ? dayTasks.map(renderTaskCard).join("") : `<div class="tk-empty"><strong>На эту дату задач нет</strong></div>`}`;
}

function renderPrefsTab() {
  const p = tasksState.prefs;
  const tzOpts = TIMEZONES.includes(p.timezone) ? TIMEZONES : [p.timezone, ...TIMEZONES];
  return `<div class="tk-pref-card">
      <strong style="font-size:14px;">Вид карточек задач</strong>
      <div class="tk-mode-grid">
        <button type="button" class="tk-mode-opt ${p.card_view_mode !== "PROGRESS" ? "active" : ""}" data-act="set-card-mode" data-mode="COMPACT">
          <strong>Вариант A: Компактная</strong><small>Плотные строки, фокус на списке</small>
        </button>
        <button type="button" class="tk-mode-opt ${p.card_view_mode === "PROGRESS" ? "active" : ""}" data-act="set-card-mode" data-mode="PROGRESS">
          <strong>Вариант B: С прогрессом</strong><small>Заметка и шкала подзадач</small>
        </button>
      </div>
    </div>
    <div class="tk-pref-card">
      <div class="tk-pref-row">
        <div><strong style="font-size:14px;">Утренний дайджест</strong><div style="font-size:12px;color:var(--tk-muted);">Сводка задач на сегодня в Telegram</div></div>
        <input type="checkbox" id="tkDigestToggle" ${p.digest_enabled ? "checked" : ""} style="width:20px;height:20px;" />
      </div>
      <div class="tk-pref-row">
        <label for="tkDigestTime" style="font-size:13px;">Время отправки</label>
        <input type="time" id="tkDigestTime" value="${esc(p.digest_time_local || "09:00")}" style="padding:6px 8px;border-radius:8px;border:1px solid var(--tk-border);background:var(--tk-bg);color:var(--tk-text);" />
      </div>
      <div class="tk-pref-row">
        <label for="tkTimezone" style="font-size:13px;">Часовой пояс</label>
        <select id="tkTimezone" style="padding:6px 8px;border-radius:8px;border:1px solid var(--tk-border);background:var(--tk-bg);color:var(--tk-text);max-width:190px;">
          ${tzOpts.map(tz => `<option value="${esc(tz)}" ${p.timezone === tz ? "selected" : ""}>${esc(tz)}</option>`).join("")}
        </select>
      </div>
    </div>`;
}

export function renderTasksApp() {
  const root = document.getElementById("tasksAppShell");
  if (!root) return;
  const tabHtml = tasksState.tab === "lists" ? renderListsTab()
    : tasksState.tab === "calendar" ? renderCalendarTab()
    : tasksState.tab === "prefs" ? renderPrefsTab()
    : renderTasksTab();
  const undoHtml = tasksState.lastDeleted
    ? `<div class="tk-undo-toast"><span>Задача удалена</span><button type="button" data-act="undo-delete">Отменить</button></div>`
    : "";

  const titleMap = { tasks: "Таски", lists: "Списки", calendar: "Календарь", prefs: "Сигналы" };
  root.innerHTML = `<div class="tk-topbar">
      <button type="button" class="tk-back-btn" data-act="go-hub" aria-label="Меню">${SVG.back}</button>
      <h1 class="tk-topbar-title">${titleMap[tasksState.tab] || "Таски"}</h1>
      <button type="button" class="tk-icon-btn" data-act="toggle-search" aria-label="Поиск">${SVG.search}</button>
      <button type="button" class="tk-icon-btn tk-primary" data-act="new-task" aria-label="Новая задача">${SVG.plus}</button>
    </div>
    ${tasksState.searchOpen ? `<div class="tk-search-bar"><input id="tkSearchInput" type="search" value="${esc(tasksState.search)}" placeholder="Поиск по задачам и тегам..." /><button type="button" class="tk-icon-btn" data-act="clear-search">✕</button></div>` : ""}
    ${tabHtml}
    <nav class="tk-bottom-nav" aria-label="Разделы задач">
      <button type="button" class="tk-nav-btn ${tasksState.tab === "tasks" ? "active" : ""}" data-act="tab" data-tab="tasks">${SVG.tasks}<span>Задачи</span></button>
      <button type="button" class="tk-nav-btn ${tasksState.tab === "lists" ? "active" : ""}" data-act="tab" data-tab="lists">${SVG.lists}<span>Списки</span></button>
      <button type="button" class="tk-nav-btn ${tasksState.tab === "calendar" ? "active" : ""}" data-act="tab" data-tab="calendar">${SVG.cal}<span>Календарь</span></button>
      <button type="button" class="tk-nav-btn ${tasksState.tab === "prefs" ? "active" : ""}" data-act="tab" data-tab="prefs">${SVG.bell}<span>Сигналы</span></button>
    </nav>
    ${undoHtml}${renderDetailSheet()}${renderTaskFormSheet()}${renderListFormSheet()}${renderLightbox()}`;
  hydrateTaskImages(root);
}

let initialized = false;
export function initTasksModule() {
  if (initialized) return;
  initialized = true;
  registerTasksHooks({
    render: renderTasksApp,
    syncHub: ({ open, overdue }) => {
      const o = document.getElementById("hubTasksOpenCount");
      const v = document.getElementById("hubTasksOverdueCount");
      if (o) o.textContent = String(open);
      if (v) v.textContent = String(overdue);
    }
  });
  const root = document.getElementById("tasksAppShell");
  if (!root) return;
  root.addEventListener("click", async e => {
    const el = e.target.closest("[data-act]");
    if (!el) return;
    const act = el.dataset.act;
    if (act === "close-backdrop" && e.target !== el) return;
    if (await handleModalClick(act, el)) return;
    if (act === "go-hub") { window.openSuperappHub?.(); return; }
    if (act === "tab") { tasksState.tab = el.dataset.tab; notifyStateChanged(); return; }
    if (act === "toggle-search") { tasksState.searchOpen = !tasksState.searchOpen; notifyStateChanged(); return; }
    if (act === "clear-search") { tasksState.search = ""; tasksState.searchOpen = false; notifyStateChanged(); return; }
    if (act === "new-task") { openNewTaskModal(); return; }
    if (act === "new-list") { openListModal("__new__"); return; }
    if (act === "edit-list") { openListModal(el.dataset.id); return; }
    if (act === "open-list") { tasksState.listId = el.dataset.id; tasksState.scope = "all"; tasksState.tab = "tasks"; notifyStateChanged(); return; }
    if (act === "clear-list") { tasksState.listId = ""; notifyStateChanged(); return; }
    if (act === "copy-invite") {
      try { await navigator.clipboard.writeText(el.dataset.token); showToast("Инвайт скопирован"); } catch { showToast(el.dataset.token); }
      return;
    }
    if (act === "toggle-done") {
      const id = el.dataset.id;
      const t = tasksState.tasks.find(x => x.id === id);
      if (!t) return;
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      if (t.status !== "DONE" && !reduced) {
        if (completingIds.has(id)) return;
        completingIds.add(id);
        triggerHaptic("success");
        el.classList.add("checked", "tk-check-pop");
        el.innerHTML = SVG.check;
        spawnCheckSparks(el);
        const card = el.closest(".tk-card");
        if (card) {
          card.style.maxHeight = `${card.offsetHeight}px`;
          void card.offsetHeight;
          card.classList.add("tk-completing");
          setTimeout(() => card.classList.add("tk-collapsing"), 220);
        }
        setTimeout(async () => {
          completingIds.delete(id);
          tasksState.justCompletedAt = Date.now();
          await toggleTaskDone(id, { skipHaptic: true });
        }, 460);
        return;
      }
      await toggleTaskDone(id);
      return;
    }
    if (act === "open-detail") { tasksState.detailTaskId = el.dataset.id; notifyStateChanged(); return; }
    if (act === "pick-day") { tasksState.scope = "date"; tasksState.selectedDate = el.dataset.date; notifyStateChanged(); return; }
    if (act === "set-scope") { tasksState.scope = el.dataset.scope; notifyStateChanged(); return; }
    if (act === "set-assignee") { tasksState.assignee = el.dataset.val; notifyStateChanged(); return; }
    if (act === "toggle-tag") { tasksState.tag = tasksState.tag === el.dataset.tag ? "" : el.dataset.tag; notifyStateChanged(); return; }
    if (act === "toggle-done-section") { tasksState.showDone = !tasksState.showDone; notifyStateChanged(); return; }
    if (act === "undo-delete") { await undoDeleteTask(); return; }
    if (act === "cal-pick") { tasksState.selectedDate = el.dataset.date; notifyStateChanged(); return; }
    if (act === "cal-prev") { tasksState.calMonth--; if (tasksState.calMonth < 0) { tasksState.calMonth = 11; tasksState.calYear--; } notifyStateChanged(); return; }
    if (act === "cal-next") { tasksState.calMonth++; if (tasksState.calMonth > 11) { tasksState.calMonth = 0; tasksState.calYear++; } notifyStateChanged(); return; }
    if (act === "set-card-mode") { await updatePrefs({ card_view_mode: el.dataset.mode }); }
  });
  root.addEventListener("input", e => {
    if (e.target.id === "tkSearchInput") {
      tasksState.search = e.target.value;
      const pos = e.target.selectionStart;
      notifyStateChanged();
      const next = document.getElementById("tkSearchInput");
      if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
    }
  });
  root.addEventListener("change", async e => {
    if (await handleModalChange(e)) return;
    if (e.target.id === "tkCustomDate") { tasksState.selectedDate = e.target.value || isoDate(); notifyStateChanged(); }
    if (e.target.id === "tkDigestToggle") await updatePrefs({ digest_enabled: e.target.checked });
    if (e.target.id === "tkDigestTime") await updatePrefs({ digest_time_local: e.target.value || "09:00" });
    if (e.target.id === "tkTimezone") await updatePrefs({ timezone: e.target.value });
  });
  root.addEventListener("submit", handleModalSubmit);
  renderTasksApp();
}
