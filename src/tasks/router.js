import { ApiError, json, upsertUserDirectory } from "../../worker.js";
import { ExpensesApiError, getExpensesErrorResponse } from "../expenses/schema.js";
import { ensureUserProfile } from "../expenses/queries.js";
import { getExpensesDb, ensureTasksSchema } from "./schema.js";
import { handleTaskListsRoute } from "./lists-api.js";
import { handleTasksRoute } from "./tasks-api.js";

async function dispatchTasksApi(request, env, viewer, url) {
  const db = getExpensesDb(env);
  await ensureTasksSchema(db);
  if (env?.DB) {
    await upsertUserDirectory(env, viewer);
  }
  const user = await ensureUserProfile(db, viewer);
  const path = url.pathname;
  const method = request.method;

  const listRes = await handleTaskListsRoute(request, db, user, path, method, url, env);
  if (listRes) return listRes;

  const taskRes = await handleTasksRoute(request, db, user, path, method, url, env);
  if (taskRes) return taskRes;

  throw new ExpensesApiError(404, "Not found");
}

export async function handleTasksApi(request, env, viewer, url) {
  try {
    return await dispatchTasksApi(request, env, viewer, url);
  } catch (error) {
    if (error instanceof ApiError) {
      return json({ error: error.message }, error.status);
    }
    const mapped = getExpensesErrorResponse(error);
    if (mapped) return mapped;
    throw error;
  }
}
