import type { ActionFilters } from "@/lib/workspace/queries-pages";

const queueFields = ["channel", "status", "pageSize", "q", "assignee", "due", "view", "cursor"] as const;

type QueueLinkFilters = Omit<ActionFilters, "view"> & { view?: ActionFilters["view"] | "due" | "fixpack" };

function queueParams(filters: QueueLinkFilters, view: string): URLSearchParams {
  const query = new URLSearchParams();
  if (filters.location) query.set("location", filters.location);
  if (view === "due" || view === "fixpack") {
    query.set("view", view);
    return query;
  }
  if (filters.channel) query.set("channel", filters.channel);
  if (filters.status) query.set("status", filters.status);
  if (filters.pageSize) query.set("pageSize", String(filters.pageSize));
  if (filters.q) query.set("q", filters.q);
  if (filters.assignee) query.set("assignee", filters.assignee);
  if (filters.due) query.set("due", filters.due);
  if (view !== "all") query.set("view", view);
  return query;
}

function queryHref(path: string, query: URLSearchParams): string {
  return query.size ? `${path}?${query}` : path;
}

/** Status tabs keep filters. Due and Fix Pack keep only the location. */
export function actionQueueTabHref(base: string, filters: ActionFilters, view: string): string {
  return queryHref(`${base}/actions`, queueParams(filters, view));
}

export function actionFromQueueHref(base: string, actionId: string, location: string, filters: QueueLinkFilters): string {
  const returnParams = queueParams(filters, filters.view ?? "all");
  returnParams.delete("location");
  if (filters.cursor) returnParams.set("cursor", filters.cursor);
  const detailParams = new URLSearchParams({ location });
  if (returnParams.size) {
    returnParams.set("location", location);
    detailParams.set("queue", returnParams.toString());
  }
  return queryHref(`${base}/actions/${encodeURIComponent(actionId)}`, detailParams);
}

export function returnToActionQueueHref(base: string, location: string, queueReturn?: string): string {
  const query = new URLSearchParams();
  if (location) query.set("location", location);
  // Accept only filter values. The workspace path and resolved location come from the server.
  const previous = new URLSearchParams(queueReturn);
  for (const field of queueFields) {
    const value = previous.get(field);
    if (value && (field !== "cursor" || previous.get("location") === location)) query.set(field, value);
  }
  return queryHref(`${base}/actions`, query);
}
