import { escapeHtml, tgUserId, showToast } from "./state.js";
import {
  tasksState, isoDate, notifyStateChanged, buildGoogleCalendarUrl,
  toggleTaskDone, toggleSubtask, saveTask, deleteTaskWithUndo,
  saveList, removeListMember, uploadTaskPhoto
} from "./tasks-state.js";

const LIST_COLORS = ["#38BDF8", "#22D3EE", "#34D399", "#F59E0B", "#F43F5E", "#A78BFA", "#EC4899"];
const REPEAT_LABELS = { DAILY: "Каждый день", WEEKDAYS: "По будням", WEEKLY: "Каждую неделю", MONTHLY: "Каждый месяц" };

function esc(v) { return escapeHtml(String(v ?? "")); }

export function openNewTaskModal(preset = {}) {
  tasksState.editTaskId = "__new__";
  const defaultList = tasksState.listId || tasksState.lists[0]?.id || "";
  tasksState.editDraft = {
    title: "",
    list_id: preset.list_id || defaultList,
    assignee_user_id: "",
    due_date: preset.due_date ?? (tasksState.scope === "date" ? tasksState.selectedDate : isoDate()),
    remind_time_local: "",
    repeat_rule: "",
    tagsText: "",
    note: "",
    important: false,
    notify_creator_on_done: false,
    subtasks: [],
    images: []
  };
  notifyStateChanged();
}

export function openEditTaskModal(taskId) {
  const t = tasksState.tasks.find(x => x.id === taskId);
  if (!t) return;
  tasksState.detailTaskId = null;
  tasksState.editTaskId = t.id;
  tasksState.editDraft = {
    title: t.title || "",
    list_id: t.list_id || "",
    assignee_user_id: t.assignee_user_id == null ? "" : String(t.assignee_user_id),
    due_date: t.due_date || "",
    remind_time_local: t.remind_time_local || "",
    repeat_rule: t.repeat_rule || "",
    tagsText: (t.tags || []).join(", "),
    note: t.note || "",
    important: Boolean(t.important),
    notify_creator_on_done: Boolean(t.notify_creator_on_done),
    subtasks: (t.subtasks || []).map(s => ({ ...s })),
    images: [...(t.images || [])]
  };
  notifyStateChanged();
}

export function openListModal(listId = "__new__") {
  tasksState.editingListId = listId;
  notifyStateChanged();
}

export function closeAllModals() {
  tasksState.detailTaskId = null;
  tasksState.editTaskId = null;
  tasksState.editDraft = null;
  tasksState.editingListId = null;
  tasksState.lightboxUrl = "";
  notifyStateChanged();
}

function getListById(id) {
  return tasksState.lists.find(l => l.id === id) || null;
}

function findMemberName(list, userId) {
  if (userId == null) return "Общая";
  const m = list?.members?.find(x => String(x.user_id) === String(userId));
  return m?.name || m?.display_name || "Участник";
}

export function renderDetailSheet() {
  const t = tasksState.tasks.find(x => x.id === tasksState.detailTaskId);
  if (!t) return "";
  const list = getListById(t.list_id);
  const done = t.status === "DONE";
  const gcal = buildGoogleCalendarUrl(t);
  const subs = (t.subtasks || []).map(s => `
    <div class="tk-sub-row">
      <button type="button" class="tk-check ${s.done ? "checked" : ""}" data-act="toggle-sub" data-id="${esc(t.id)}" data-sub="${esc(s.id)}">${s.done ? "✓" : ""}</button>
      <span style="flex:1;font-size:13.5px;${s.done ? "text-decoration:line-through;color:var(--tk-muted);" : ""}">${esc(s.title)}</span>
    </div>`).join("");
  const imgs = (t.images || []).slice(0, 3).map(ref => {
    const isDirect = /^data:|^https?:/.test(String(ref));
    const attr = isDirect ? `src="${esc(ref)}"` : `data-task-img="${esc(ref)}" src=""`;
    return `<div class="tk-photo-tile"><img ${attr} alt="Фото" data-act="lightbox" data-ref="${esc(ref)}" /></div>`;
  }).join("");
  const tags = (t.tags || []).map(tag => `<span class="tk-tag">#${esc(tag)}</span>`).join(" ");

  return `<div class="tk-sheet-backdrop" data-act="close-backdrop">
    <div class="tk-sheet" role="dialog" aria-modal="true">
      <div class="tk-sheet-head">
        <h3>${esc(t.title)}</h3>
        <button type="button" class="tk-icon-btn" data-act="close-modal" aria-label="Закрыть">✕</button>
      </div>
      <div class="tk-card-meta" style="margin-bottom:10px;">
        ${list ? `<span>${esc(list.title)}</span>` : ""}
        <span>${esc(findMemberName(list, t.assignee_user_id))}</span>
        ${t.due_date ? `<span>${esc(t.due_date)}${t.remind_time_local ? ` ${esc(t.remind_time_local)}` : ""}</span>` : "<span>Без даты</span>"}
        ${t.repeat_rule ? `<span class="tk-tag">${esc(REPEAT_LABELS[t.repeat_rule] || t.repeat_rule)}</span>` : ""}
        ${t.important ? `<span class="tk-badge-imp">Важно</span>` : ""}
      </div>
      ${tags ? `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:10px;">${tags}</div>` : ""}
      ${t.note ? `<p style="font-size:13.5px;line-height:1.45;margin:0 0 12px;white-space:pre-wrap;">${esc(t.note)}</p>` : ""}
      ${subs ? `<div style="margin-bottom:12px;">${subs}</div>` : ""}
      ${imgs ? `<div class="tk-photo-row" style="margin-bottom:12px;">${imgs}</div>` : ""}
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;">
        <button type="button" class="tk-btn tk-btn-accent" data-act="detail-toggle-done" data-id="${esc(t.id)}">${done ? "Вернуть в работу" : "Выполнено"}</button>
        <button type="button" class="tk-btn" data-act="open-edit-task" data-id="${esc(t.id)}">Изменить</button>
        <a class="tk-btn" href="${esc(gcal)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">↗ В Google Календарь</a>
        <button type="button" class="tk-btn tk-btn-danger" data-act="delete-task" data-id="${esc(t.id)}">Удалить</button>
      </div>
    </div>
  </div>`;
}

export function renderTaskFormSheet() {
  const d = tasksState.editDraft;
  if (!tasksState.editTaskId || !d) return "";
  const isNew = tasksState.editTaskId === "__new__";
  const listOpts = tasksState.lists.map(l => `<option value="${esc(l.id)}" ${l.id === d.list_id ? "selected" : ""}>${esc(l.title)}</option>`).join("");
  const activeList = getListById(d.list_id);
  const memberOpts = [`<option value="">Общая</option>`]
    .concat((activeList?.members || []).map(m => `<option value="${esc(m.user_id)}" ${String(m.user_id) === String(d.assignee_user_id) ? "selected" : ""}>${esc(m.name)}</option>`))
    .join("");
  const subsHtml = (d.subtasks || []).map((s, i) => `
    <div class="tk-sub-row">
      <input type="text" value="${esc(s.title)}" data-draft-sub="${i}" placeholder="Подзадача" style="flex:1;padding:6px 8px;" />
      <button type="button" class="tk-icon-btn" data-act="draft-rm-sub" data-idx="${i}">✕</button>
    </div>`).join("");
  const imgsHtml = (d.images || []).slice(0, 3).map((ref, i) => {
    const isDirect = /^data:|^https?:/.test(String(ref));
    const attr = isDirect ? `src="${esc(ref)}"` : `data-task-img="${esc(ref)}" src=""`;
    return `<div class="tk-photo-tile"><img ${attr} alt="Фото" /><button type="button" class="tk-photo-rm" data-act="draft-rm-img" data-idx="${i}">×</button></div>`;
  }).join("");

  return `<div class="tk-sheet-backdrop" data-act="close-backdrop">
    <form class="tk-sheet" id="tkTaskForm" role="dialog" aria-modal="true">
      <div class="tk-sheet-head">
        <h3>${isNew ? "Новая задача" : "Редактировать задачу"}</h3>
        <button type="button" class="tk-icon-btn" data-act="close-modal">✕</button>
      </div>
      <div class="tk-field"><label>Название *</label><input name="title" required maxlength="140" value="${esc(d.title)}" placeholder="Что нужно сделать?" /></div>
      <div class="tk-grid-2">
        <div class="tk-field"><label>Список</label><select name="list_id" id="tkDraftList">${listOpts || `<option value="">Личный</option>`}</select></div>
        <div class="tk-field"><label>Исполнитель</label><select name="assignee_user_id">${memberOpts}</select></div>
      </div>
      <div class="tk-grid-2">
        <div class="tk-field"><label>Срок</label><input type="date" name="due_date" value="${esc(d.due_date)}" /></div>
        <div class="tk-field"><label>Напомнить в</label><input type="time" name="remind_time_local" value="${esc(d.remind_time_local)}" /></div>
      </div>
      <div class="tk-grid-2">
        <div class="tk-field"><label>Повтор</label>
          <select name="repeat_rule">
            <option value="">Без повтора</option>
            ${Object.entries(REPEAT_LABELS).map(([k, v]) => `<option value="${k}" ${d.repeat_rule === k ? "selected" : ""}>${v}</option>`).join("")}
          </select>
        </div>
        <div class="tk-field"><label>Теги (через запятую)</label><input name="tagsText" value="${esc(d.tagsText)}" placeholder="дом, покупки" /></div>
      </div>
      <div class="tk-field"><label>Заметка</label><textarea name="note" rows="2" placeholder="Подробности">${esc(d.note)}</textarea></div>
      <div style="display:flex;gap:14px;flex-wrap:wrap;margin-bottom:10px;font-size:13px;">
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" name="important" ${d.important ? "checked" : ""} /> Важная задача</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" name="notify_creator_on_done" ${d.notify_creator_on_done ? "checked" : ""} /> Уведомить о выполнении</label>
      </div>
      <div class="tk-field">
        <label>Подзадачи</label>
        ${subsHtml}
        <button type="button" class="tk-btn" style="margin-top:6px;padding:6px 10px;" data-act="draft-add-sub">+ Подзадача</button>
      </div>
      <div class="tk-field">
        <label>Фото (${(d.images || []).length}/3)</label>
        <div class="tk-photo-row">${imgsHtml}</div>
        ${(d.images || []).length < 3 ? `<input type="file" accept="image/*" id="tkPhotoInput" style="margin-top:6px;font-size:12px;" />` : ""}
      </div>
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button type="button" class="tk-btn" style="flex:1;" data-act="close-modal">Отмена</button>
        <button type="submit" class="tk-btn tk-btn-accent" style="flex:2;">${isNew ? "Создать" : "Сохранить"}</button>
      </div>
    </form>
  </div>`;
}

export function renderListFormSheet() {
  if (!tasksState.editingListId) return "";
  const isNew = tasksState.editingListId === "__new__";
  const l = isNew ? { title: "", color: LIST_COLORS[0], icon: "list", archived: false, my_role: "OWNER" } : getListById(tasksState.editingListId);
  if (!l) return "";
  const colorDots = LIST_COLORS.map(c => `<button type="button" class="tk-color-dot ${l.color === c ? "active" : ""}" style="background:${c};" data-act="pick-list-color" data-color="${c}"></button>`).join("");
  const meId = String(tasksState.viewerUserId ?? tgUserId);
  const membersHtml = !isNew ? (l.members || []).map(m => {
    const isSelf = String(m.user_id) === meId;
    return `
    <div class="tk-sub-row">
      <span style="flex:1;font-size:13px;">${esc(m.name || m.display_name || "Участник")} <small style="color:var(--tk-muted);">(${esc(m.role)})</small></span>
      ${(l.my_role === "OWNER" && !isSelf) || isSelf
        ? `<button type="button" class="tk-btn tk-btn-danger" style="padding:4px 8px;font-size:11.5px;" data-act="rm-member" data-list="${esc(l.id)}" data-user="${esc(m.user_id)}">${isSelf ? "Выйти" : "Убрать"}</button>`
        : ""}
    </div>`;
  }).join("") : "";

  return `<div class="tk-sheet-backdrop" data-act="close-backdrop">
    <form class="tk-sheet" id="tkListForm" role="dialog" aria-modal="true">
      <div class="tk-sheet-head">
        <h3>${isNew ? "Новый список" : "Настройки списка"}</h3>
        <button type="button" class="tk-icon-btn" data-act="close-modal">✕</button>
      </div>
      <div class="tk-field"><label>Название *</label><input name="title" required maxlength="60" value="${esc(l.title)}" placeholder="Например: Семья" /></div>
      <div class="tk-field"><label>Цвет</label><input type="hidden" name="color" id="tkListColorInput" value="${esc(l.color || LIST_COLORS[0])}" /><div class="tk-color-row">${colorDots}</div></div>
      ${!isNew && l.my_role === "OWNER" ? `<label style="display:flex;align-items:center;gap:6px;margin-bottom:10px;font-size:13px;"><input type="checkbox" name="archived" ${l.archived ? "checked" : ""} /> В архиве</label>` : ""}
      ${membersHtml ? `<div class="tk-field"><label>Участники</label>${membersHtml}</div>` : ""}
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button type="button" class="tk-btn" style="flex:1;" data-act="close-modal">Отмена</button>
        <button type="submit" class="tk-btn tk-btn-accent" style="flex:2;">Сохранить</button>
      </div>
    </form>
  </div>`;
}

export function renderLightbox() {
  if (!tasksState.lightboxUrl) return "";
  return `<div class="tk-lightbox" data-act="close-lightbox"><img src="${esc(tasksState.lightboxUrl)}" alt="Просмотр" /></div>`;
}

function syncDraftFromForm(form) {
  if (!form || !tasksState.editDraft) return;
  const fd = new FormData(form);
  tasksState.editDraft.title = String(fd.get("title") || "");
  tasksState.editDraft.list_id = String(fd.get("list_id") || "");
  tasksState.editDraft.assignee_user_id = String(fd.get("assignee_user_id") || "");
  tasksState.editDraft.due_date = String(fd.get("due_date") || "");
  tasksState.editDraft.remind_time_local = String(fd.get("remind_time_local") || "");
  tasksState.editDraft.repeat_rule = String(fd.get("repeat_rule") || "");
  tasksState.editDraft.tagsText = String(fd.get("tagsText") || "");
  tasksState.editDraft.note = String(fd.get("note") || "");
  tasksState.editDraft.important = Boolean(form.querySelector('[name="important"]')?.checked);
  tasksState.editDraft.notify_creator_on_done = Boolean(form.querySelector('[name="notify_creator_on_done"]')?.checked);
  form.querySelectorAll("[data-draft-sub]").forEach(inp => {
    const idx = Number(inp.dataset.draftSub);
    if (tasksState.editDraft.subtasks[idx]) tasksState.editDraft.subtasks[idx].title = inp.value;
  });
}

export async function handleModalClick(act, el) {
  if (act === "close-modal" || act === "close-backdrop") { closeAllModals(); return true; }
  if (act === "close-lightbox") { tasksState.lightboxUrl = ""; notifyStateChanged(); return true; }
  if (act === "lightbox") { tasksState.lightboxUrl = el.getAttribute("src") || el.dataset.ref || ""; notifyStateChanged(); return true; }
  if (act === "open-edit-task") { openEditTaskModal(el.dataset.id); return true; }
  if (act === "detail-toggle-done") { await toggleTaskDone(el.dataset.id); return true; }
  if (act === "toggle-sub") { await toggleSubtask(el.dataset.id, el.dataset.sub); return true; }
  if (act === "delete-task") { await deleteTaskWithUndo(el.dataset.id); return true; }
  if (act === "draft-add-sub") {
    syncDraftFromForm(document.getElementById("tkTaskForm"));
    tasksState.editDraft.subtasks.push({ id: `s_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, title: "", done: false });
    notifyStateChanged(); return true;
  }
  if (act === "draft-rm-sub") {
    syncDraftFromForm(document.getElementById("tkTaskForm"));
    tasksState.editDraft.subtasks.splice(Number(el.dataset.idx), 1);
    notifyStateChanged(); return true;
  }
  if (act === "draft-rm-img") {
    syncDraftFromForm(document.getElementById("tkTaskForm"));
    tasksState.editDraft.images.splice(Number(el.dataset.idx), 1);
    notifyStateChanged(); return true;
  }
  if (act === "pick-list-color") {
    const inp = document.getElementById("tkListColorInput");
    if (inp) inp.value = el.dataset.color;
    document.querySelectorAll(".tk-color-dot").forEach(b => b.classList.toggle("active", b === el));
    return true;
  }
  if (act === "rm-member") { await removeListMember(el.dataset.list, el.dataset.user); return true; }
  return false;
}

export async function handleModalChange(e) {
  if (e.target.id === "tkDraftList") {
    syncDraftFromForm(document.getElementById("tkTaskForm"));
    tasksState.editDraft.assignee_user_id = "";
    notifyStateChanged();
    return true;
  }
  if (e.target.id === "tkPhotoInput" && e.target.files?.[0]) {
    syncDraftFromForm(document.getElementById("tkTaskForm"));
    try {
      const ref = await uploadTaskPhoto(e.target.files[0]);
      if (tasksState.editDraft && tasksState.editDraft.images.length < 3) {
        tasksState.editDraft.images.push(ref);
      }
      notifyStateChanged();
    } catch (err) { showToast(err.message || "Ошибка загрузки фото"); }
    return true;
  }
  return false;
}

export async function handleModalSubmit(e) {
  if (e.target.id === "tkTaskForm") {
    e.preventDefault();
    syncDraftFromForm(e.target);
    const d = tasksState.editDraft;
    if (!d?.title.trim()) { showToast("Введите название"); return; }
    const tags = d.tagsText.split(/[,;]+/).map(x => x.trim().replace(/^#/, "")).filter(Boolean).slice(0, 8);
    const photoIds = (d.images || [])
      .slice(0, 3)
      .map(v => String(v || "").replace(/^\/api\/(?:tasks\/)?img\//, ""))
      .filter(v => /^[A-Za-z0-9_-]{8,80}$/.test(v));
    let remindAtUtc = null;
    if (d.due_date && d.remind_time_local) {
      const dt = new Date(`${d.due_date}T${d.remind_time_local}:00`);
      if (!Number.isNaN(dt.getTime())) remindAtUtc = dt.toISOString();
    }
    const payload = {
      title: d.title.trim(),
      list_id: d.list_id || null,
      assignee_user_id: d.assignee_user_id ? String(d.assignee_user_id) : null,
      due_date: d.due_date || null,
      remind_time_local: d.remind_time_local || null,
      remind_at_utc: remindAtUtc,
      repeat_rule: d.repeat_rule || null,
      recurrence_rule: d.repeat_rule || null,
      tags, note: d.note.trim(),
      important: d.important,
      is_important: d.important,
      notify_creator_on_done: d.notify_creator_on_done,
      subtasks: (d.subtasks || []).filter(s => s.title.trim()).map(s => ({ title: s.title.trim(), is_done: Boolean(s.done ?? s.is_done) })),
      images: (d.images || []).slice(0, 3),
      photo_image_ids: photoIds
    };
    const editId = tasksState.editTaskId === "__new__" ? null : tasksState.editTaskId;
    if (await saveTask(payload, editId)) {
      closeAllModals();
      showToast(editId ? "Задача обновлена" : "Задача создана");
    }
    return;
  }
  if (e.target.id === "tkListForm") {
    e.preventDefault();
    const fd = new FormData(e.target);
    const title = String(fd.get("title") || "").trim();
    if (!title) return;
    const archived = Boolean(e.target.querySelector('[name="archived"]')?.checked);
    const payload = {
      title,
      color: String(fd.get("color") || LIST_COLORS[0]),
      archived,
      is_archived: archived
    };
    const editId = tasksState.editingListId === "__new__" ? null : tasksState.editingListId;
    if (await saveList(payload, editId)) {
      closeAllModals();
      showToast(editId ? "Список обновлён" : "Список создан");
    }
  }
}
