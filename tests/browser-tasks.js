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

  return { ok: true, results, pageErrors };
};
