import baseWorker, {
  ApiError,
  json,
  verifyTelegramInitData,
  upsertUserDirectory
} from "./worker.js";
import {
  EXPENSE_SCHEMA_SQL,
  ExpensesApiError,
  getExpensesDb,
  getExpensesErrorResponse,
  getExpensesCorsHeaders,
  withExpensesCors
} from "./src/expenses/schema.js";
import {
  distributeExactMinor,
  computeOperationSplits,
  buildSettlementUnits,
  computeEventSettlementPlan
} from "./src/expenses/splits.js";
import {
  ensureUserProfile,
  buildEventCsvExport
} from "./src/expenses/queries.js";
import {
  handleCoreApi,
  buildSuperappStartKeyboard,
  tryHandleSuperappStartCommand
} from "./src/expenses/core-api.js";
import { handleEventsRoute } from "./src/expenses/events-api.js";
import { handleOperationsRoute } from "./src/expenses/operations-api.js";
import { handleTasksApi } from "./src/tasks/router.js";
import { runTasksCron, tryHandleTasksCallbackQuery } from "./src/tasks/reminders.js";

async function dispatchExpensesApi(request, env, viewer, url) {
  const db = getExpensesDb(env);
  const path = url.pathname;
  const method = request.method;
  if (env?.DB) {
    await upsertUserDirectory(env, viewer);
  }
  const user = await ensureUserProfile(db, viewer);

  const eventRes = await handleEventsRoute(request, db, user, path, method, env);
  if (eventRes) return eventRes;

  const opRes = await handleOperationsRoute(request, db, user, path, method);
  if (opRes) return opRes;

  throw new ExpensesApiError(404, "Not found");
}

export async function handleExpensesApi(request, env, viewer, url) {
  try {
    return await dispatchExpensesApi(request, env, viewer, url);
  } catch (error) {
    if (error instanceof ApiError) {
      return json({ error: error.message }, error.status);
    }
    const mapped = getExpensesErrorResponse(error);
    if (mapped) return mapped;
    throw error;
  }
}

export * from "./worker.js";

export {
  EXPENSE_SCHEMA_SQL,
  handleCoreApi,
  handleTasksApi,
  runTasksCron,
  tryHandleTasksCallbackQuery,
  getExpensesErrorResponse,
  distributeExactMinor,
  computeOperationSplits,
  buildSettlementUnits,
  computeEventSettlementPlan,
  buildEventCsvExport,
  buildSuperappStartKeyboard
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (
      url.pathname.startsWith("/api/core/") ||
      url.pathname.startsWith("/api/expenses/") ||
      url.pathname === "/api/tasks" ||
      url.pathname.startsWith("/api/tasks/")
    ) {
      const cors = getExpensesCorsHeaders(request);
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: cors });
      }

      try {
        const viewer = await verifyTelegramInitData(
          request.headers.get("X-Telegram-Init-Data") || "",
          env?.BOT_TOKEN || ""
        );
        const response = url.pathname.startsWith("/api/core/")
          ? await handleCoreApi(request, env, viewer, url)
          : (url.pathname === "/api/tasks" || url.pathname.startsWith("/api/tasks/"))
            ? await handleTasksApi(request, env, viewer, url)
            : await handleExpensesApi(request, env, viewer, url);
        return withExpensesCors(response, cors);
      } catch (error) {
        const mapped = getExpensesErrorResponse(error);
        if (mapped) return withExpensesCors(mapped, cors);
        const status = Number.isInteger(error?.status) ? error.status : 500;
        return json({ error: error?.message || "Internal server error" }, status, cors);
      }
    }

    const callbackResponse = await tryHandleTasksCallbackQuery(request, env);
    if (callbackResponse) return callbackResponse;

    const startResponse = await tryHandleSuperappStartCommand(request, env);
    if (startResponse) return startResponse;

    return await baseWorker.fetch(request, env, ctx);
  },

  async scheduled(event, env, ctx) {
    const promise = runTasksCron(env);
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(promise);
    }
    return await promise;
  }
};
