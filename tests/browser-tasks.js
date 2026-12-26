import assert from "node:assert/strict";

export default async (page, baseUrl) => {
  const results = [];
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));

  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    const isLocalOrigin = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    if (isLocalOrigin) {
      await route.continue();
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseUrl}/?demo=1&module=hub`);
  await page.locator("#superappHubScreen").waitFor({ state: "visible" });
  await page.locator("#hubModuleTasksBtn").click();
  await page.locator("#tasksAppShell").waitFor({ state: "visible" });
  await page.locator("#tasksAppShell .tk-card").first().waitFor({ state: "visible" });
  results.push("open tasks from hub");

  // Scope filters
  for (const scope of ["all", "today", "week", "month", "nodate"]) {
    await page.locator(`#tasksAppShell [data-act="set-scope"][data-scope="${scope}"]`).click();
    const isActive = await page.locator(`#tasksAppShell [data-act="set-scope"][data-scope="${scope}"]`).evaluate(el => el.classList.contains("active"));
    assert(isActive, `Scope ${scope} must become active`);
  }
  await page.locator('#tasksAppShell [data-act="set-scope"][data-scope="all"]').click();
  results.push("scope filters");

  // Assignee filters
  for (const assignee of ["me", "unassigned", "all"]) {
    await page.locator(`#tasksAppShell [data-act="set-assignee"][data-val="${assignee}"]`).click();
    const isActive = await page.locator(`#tasksAppShell [data-act="set-assignee"][data-val="${assignee}"]`).evaluate(el => el.classList.contains("active"));
    assert(isActive, `Assignee ${assignee} must become active`);
  }
  results.push("assignee filters");

  // Tag chip filter
  const firstTag = page.locator('#tasksAppShell [data-act="toggle-tag"]').first();
  await firstTag.click();
  assert(await firstTag.evaluate(el => el.classList.contains("active")), "Tag chip must become active");
  await firstTag.click();
  assert(await firstTag.evaluate(el => !el.classList.contains("active")), "Tag chip must toggle off");
  results.push("tag chip filter");

  // Default card mode is COMPACT (Вариант A), switch to PROGRESS (Вариант B)
  assert(
    await page.locator("#tasksAppShell .tk-card.variant-progress").count() === 0,
    "Default card mode must be COMPACT (no .variant-progress)"
  );
  await page.locator('#tasksAppShell [data-act="tab"][data-tab="prefs"]').click();
  const compactActive = await page.locator('#tasksAppShell [data-act="set-card-mode"][data-mode="COMPACT"]').evaluate(el => el.classList.contains("active"));
  assert(compactActive, "COMPACT mode must be active by default in Сигналы");
  await page.locator('#tasksAppShell [data-act="set-card-mode"][data-mode="PROGRESS"]').click();
  const progressActive = await page.locator('#tasksAppShell [data-act="set-card-mode"][data-mode="PROGRESS"]').evaluate(el => el.classList.contains("active"));
  assert(progressActive, "PROGRESS mode must become active after click");
  await page.locator('#tasksAppShell [data-act="tab"][data-tab="tasks"]').click();
  assert(
    await page.locator("#tasksAppShell .tk-card.variant-progress").count() > 0,
    "Cards must reflect PROGRESS variant"
  );
  assert(
    await page.locator("#tasksAppShell .tk-progress-bar").count() > 0,
    "PROGRESS variant must render subtask progress bar"
  );
  results.push("card view mode COMPACT -> PROGRESS");

  // Toggle light and dark themes via Hub helper
  await page.evaluate(() => window.toggleHubTheme && window.toggleHubTheme());
  const firstTheme = await page.evaluate(() => document.body.getAttribute("data-theme"));
  assert(firstTheme === "light" || firstTheme === "dark", "Theme attribute must be light or dark");
  await page.evaluate(() => window.toggleHubTheme && window.toggleHubTheme());
  const secondTheme = await page.evaluate(() => document.body.getAttribute("data-theme"));
  assert(secondTheme !== firstTheme && (secondTheme === "light" || secondTheme === "dark"), "Theme must toggle cleanly");
  assert(await page.locator("#tasksAppShell").isVisible(), "Tasks shell stays visible after theme toggles");
  results.push("light and dark theme toggle");

  // Create a task via UI modal
  const taskTitle = "Проверить счетчики воды";
  await page.locator('#tasksAppShell .tk-topbar [data-act="new-task"]').click();
  await page.locator("#tkTaskForm").waitFor({ state: "visible" });
  await page.locator('#tkTaskForm input[name="title"]').fill(taskTitle);
  await page.locator('#tkTaskForm [data-act="draft-add-sub"]').click();
  await page.locator('#tkTaskForm [data-draft-sub="0"]').fill("Холодная вода");
  await page.locator('#tkTaskForm button[type="submit"]').click();
  await page.locator("#tasksAppShell .tk-card", { hasText: taskTitle }).waitFor({ state: "visible" });
  results.push("create task with subtask");

  // Open detail sheet, verify GCal link, toggle subtask
  await page.locator("#tasksAppShell .tk-card", { hasText: taskTitle }).click();
  await page.locator(".tk-sheet").waitFor({ state: "visible" });
  const gcalHref = await page.locator('.tk-sheet a[href*="calendar.google.com/calendar/render"]').getAttribute("href");
  assert(gcalHref && gcalHref.includes("calendar.google.com/calendar/render"), "Detail sheet must include Google Calendar link");
  const subBtn = page.locator('.tk-sheet [data-act="toggle-sub"]').first();
  await subBtn.click();
  assert(await subBtn.evaluate(el => el.classList.contains("checked")), "Subtask must be checked after toggle");
  results.push("detail sheet, GCal link, subtask toggle");

  // Complete task from detail sheet
  await page.locator('.tk-sheet [data-act="detail-toggle-done"]').click();
  const doneBtnText = await page.locator('.tk-sheet [data-act="detail-toggle-done"]').textContent();
  assert(doneBtnText.includes("Вернуть"), "Completed task button must switch to reopen");
  results.push("complete task");

  // Delete task + Undo ("Отменить")
  await page.locator('.tk-sheet [data-act="delete-task"]').click();
  await page.locator(".tk-undo-toast").waitFor({ state: "visible" });
  await page.locator('.tk-undo-toast [data-act="undo-delete"]').click();
  await page.locator('#tasksAppShell [data-act="toggle-done-section"]').click();
  await page.locator("#tasksAppShell .tk-card", { hasText: taskTitle }).waitFor({ state: "visible" });
  results.push("delete task and undo");

  // Viewport overflow checks: 320px and 1280px
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth
    }));
    assert(
      overflow.scrollWidth <= overflow.clientWidth + 2,
      `Horizontal overflow at ${width}px: ${overflow.scrollWidth} > ${overflow.clientWidth}`
    );
  }
  results.push("no horizontal overflow at 320px and 1280px");

  assert.equal(pageErrors.length, 0, `Page errors detected: ${pageErrors.join(" | ")}`);

  // Telegram-session contract E2E against strict backend routes/payloads
  const tgPage = await page.context().newPage();
  const tgErrors = [];
  const api404s = [];
  const apiCalls = [];
  tgPage.on("pageerror", error => tgErrors.push(error.message));

  await tgPage.addInitScript(() => {
    window.Telegram = {
      WebApp: {
        initData: "query_id=test&user=%7B%22id%22%3A101%2C%22first_name%22%3A%22%D0%90%D0%BB%D0%B8%D1%81%D0%B0%22%7D&auth_date=1700000000&hash=abc",
        initDataUnsafe: { user: { id: 101, first_name: "Алиса", username: "alice" }, start_param: "module_tasks" },
        colorScheme: "dark",
        ready() {},
        expand() {},
        HapticFeedback: { impactOccurred() {}, notificationOccurred() {} }
      }
    };
  });

  const store = {
    list: {
      id: "lst_1", title: "Семья", icon: "🏠", color: "#38BDF8", owner_id: "usr_101",
      invite_token: "task_abc123", is_archived: 0, role: "OWNER", open_count: 0, overdue_count: 0,
      members: [{ user_id: "usr_101", display_name: "Алиса", username: "alice", role: "OWNER" }]
    },
    tasks: [],
    prefs: { user_id: "usr_101", timezone: "Europe/Moscow", digest_enabled: 1, digest_time_local: "09:00", card_view_mode: "COMPACT" }
  };

  await tgPage.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      await route.continue();
      return;
    }
    const method = req.method();
    const path = url.pathname;
    if (path.startsWith("/api/tasks")) {
      apiCalls.push(`${method} ${path}`);
      const jsonResp = (data, status = 200) => route.fulfill({
        status,
        contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: JSON.stringify(data)
      });
      if (method === "OPTIONS") return jsonResp({}, 204);
      if (method === "GET" && path === "/api/tasks/lists") return jsonResp({ lists: [store.list] });
      if (method === "GET" && path === "/api/tasks") return jsonResp({ tasks: store.tasks, viewer_user_id: "usr_101" });
      if (method === "GET" && path === "/api/tasks/prefs") return jsonResp({ prefs: store.prefs });
      if (method === "PUT" && path === "/api/tasks/prefs") {
        Object.assign(store.prefs, JSON.parse(req.postData() || "{}"));
        return jsonResp({ prefs: store.prefs });
      }
      if (method === "POST" && path === "/api/tasks") {
        const body = JSON.parse(req.postData() || "{}");
        const task = {
          id: "tsk_1", list_id: body.list_id, created_by_user_id: "usr_101", assignee_user_id: body.assignee_user_id || null,
          title: body.title, note: body.note || "", is_important: body.is_important ? 1 : 0,
          due_date: body.due_date || null, remind_at_utc: body.remind_at_utc || null,
          recurrence_rule: body.recurrence_rule || null, notify_creator_on_done: body.notify_creator_on_done ? 1 : 0,
          status: "OPEN", tags: body.tags || [],
          subtasks: (body.subtasks || []).map((s, i) => ({ id: `sub_${i + 1}`, title: s.title, is_done: Boolean(s.is_done), sort_order: i })),
          photos: []
        };
        store.tasks.unshift(task);
        return jsonResp({ task }, 201);
      }
      const subM = path.match(/^\/api\/tasks\/([^/]+)\/subtasks\/([^/]+)$/);
      if (method === "PATCH" && subM) {
        const body = JSON.parse(req.postData() || "{}");
        assert.equal(typeof body.is_done, "boolean", "Subtask PATCH must send is_done boolean");
        const sub = store.tasks.find(t => t.id === subM[1])?.subtasks.find(s => s.id === subM[2]);
        if (!sub) return jsonResp({ error: "Not found" }, 404);
        sub.is_done = body.is_done;
        return jsonResp({ subtask: sub });
      }
      const restoreM = path.match(/^\/api\/tasks\/([^/]+)\/restore$/);
      if (method === "POST" && restoreM) {
        const task = store.tasks.find(t => t.id === restoreM[1]);
        return task ? jsonResp({ task }) : jsonResp({ error: "Not found" }, 404);
      }
      const taskM = path.match(/^\/api\/tasks\/([^/]+)$/);
      if (method === "PATCH" && taskM) {
        const body = JSON.parse(req.postData() || "{}");
        const task = store.tasks.find(t => t.id === taskM[1]);
        if (!task) return jsonResp({ error: "Not found" }, 404);
        if (body.status) task.status = body.status;
        return jsonResp({ task });
      }
      if (method === "DELETE" && taskM) {
        return jsonResp({ ok: true, id: taskM[1] });
      }
      api404s.push(`${method} ${path}`);
      return jsonResp({ error: "Not found" }, 404);
    }
    if (path.startsWith("/api/")) {
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: "{}" });
    }
    await route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
  });

  await tgPage.setViewportSize({ width: 390, height: 844 });
  await tgPage.goto(`${baseUrl}/?module=tasks`);
  await tgPage.locator("#tasksAppShell").waitFor({ state: "visible" });
  await tgPage.locator('#tasksAppShell .tk-topbar [data-act="new-task"]').click();
  await tgPage.locator("#tkTaskForm").waitFor({ state: "visible" });
  await tgPage.locator('#tkTaskForm input[name="title"]').fill("Купить молоко");
  await tgPage.locator('#tkTaskForm [data-act="draft-add-sub"]').click();
  await tgPage.locator('#tkTaskForm [data-draft-sub="0"]').fill("2 литра");
  await tgPage.locator('#tkTaskForm button[type="submit"]').click();
  await tgPage.locator("#tasksAppShell .tk-card", { hasText: "Купить молоко" }).waitFor({ state: "visible" });

  await tgPage.locator("#tasksAppShell .tk-card", { hasText: "Купить молоко" }).click();
  await tgPage.locator('.tk-sheet [data-act="toggle-sub"]').first().click();
  await tgPage.locator('.tk-sheet [data-act="detail-toggle-done"]').click();
  await tgPage.locator('.tk-sheet [data-act="detail-toggle-done"]').click();
  await tgPage.locator('.tk-sheet [data-act="delete-task"]').click();
  await tgPage.locator('.tk-undo-toast [data-act="undo-delete"]').click();

  await tgPage.locator('#tasksAppShell [data-act="tab"][data-tab="lists"]').click();
  await tgPage.locator("#tasksAppShell", { hasText: "Семья" }).waitFor({ state: "visible" });
  await tgPage.locator('#tasksAppShell [data-act="edit-list"]').first().click();
  const listModalText = await tgPage.locator("#tkListForm").textContent();
  assert(listModalText.includes("Алиса"), "List modal must render member display_name");
  assert(listModalText.includes("В архиве"), "List modal must show archive checkbox for OWNER role");
  await tgPage.close();

  assert.equal(api404s.length, 0, `Unexpected 404 calls: ${api404s.join(", ")}`);
  assert.equal(tgErrors.length, 0, `Telegram-session page errors: ${tgErrors.join(" | ")}`);
  assert(apiCalls.includes("POST /api/tasks"), "Must call POST /api/tasks");
  assert(apiCalls.includes("PATCH /api/tasks/tsk_1"), "Must call PATCH /api/tasks/:id");
  assert(apiCalls.includes("POST /api/tasks/tsk_1/restore"), "Must call POST /api/tasks/:id/restore");
  results.push("telegram-session strict API contract E2E");

  return { ok: true, results, pageErrors };
};
