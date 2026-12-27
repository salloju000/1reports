import type { Activity, ActivityKind, CategorySummary, Report } from "../types";
import { apiRequest, ApiError, csrfToken } from "./api";
import { isRetryableRead, isTransient, withRetry } from "./network";
import { isWorkspace, loadWorkspace, saveWorkspace, setFreshness, type SavedWorkspace } from "./workspaceCache";
import { queueFavorite, settleFavorite, withPendingFavorites } from "./pendingChanges";
import { recentReports } from "./activity";
import { filterCatalog } from "./catalog";
import type { ReportRepository } from "./contracts";
import { repository as emptyRepository } from "./emptyRepository";

type Entry = { id: string; name: string; category: string; updatedAt: string };
type Workspace = {
  reports: Entry[];
  favorites: string[];
  activity: { reportId: string; interactionId: string; kind: ActivityKind; at: string }[];
};

/** A workspace request; a read is retried when the network or the server is briefly unavailable. */
export async function workspaceRequest<T>(route: string, options: RequestInit = {}): Promise<T> {
  const send = async (signal: AbortSignal) => {
    const response = await apiRequest(route, { ...options, signal });
    if (!response.ok) throw ApiError.from(response);
    return response.json() as Promise<T>;
  };
  if (!options.method || options.method.toUpperCase() === "GET") return withRetry(send, options.signal ?? undefined);
  const timer = AbortSignal.timeout(15000);
  return send(options.signal ? AbortSignal.any([options.signal, timer]) : timer);
}

/** Marks a report as a favorite or not; sends the final state, so repeating it is harmless. */
export async function sendFavorite(id: string, favorite: boolean) {
  const signal = AbortSignal.timeout(15000);
  const token = await csrfToken(signal);
  const result = await workspaceRequest<{ favorite: boolean }>(`workspace/favorites/${id}`, {
    method: "PUT", signal,
    headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": token },
    body: JSON.stringify({ favorite }),
  });
  return result.favorite;
}

/** Fired when a workspace shown from the saved copy has been replaced by the server's current one. */
export const workspaceRefreshed = "hub-workspace-refreshed";

/**
 * Reads the signed-in person's workspace from the server. With an `owner`, the copy saved on the last visit is
 * shown at once while the first read is in flight (the page then updates itself), and a connection that drops or a
 * server that fails later falls back to that copy instead of an error.
 */
export function createLiveRepository(owner?: string): ReportRepository {
  let pending: Promise<Workspace> | undefined;
  // The saved copy stands in until the first answer from the server.
  let starting = owner ? loadWorkspace(owner) : undefined;
  // The last answer, for a browser that can't keep a saved copy (storage blocked or full).
  let last: { data: SavedWorkspace; savedAt: string } | undefined;
  // The answer that replaced the saved copy, reused by the reads the refresh sets off.
  let refreshed: { data: Workspace; until: number } | undefined;
  // Answers that are the saved copy standing in for a failed read: never reused as current.
  const fallbacks = new WeakSet<Workspace>();

  function request() {
    if (!pending) {
      pending = workspaceRequest<Workspace>("workspace").then(data => {
        // Said here, or it would surface later as a failure that looks like a lost connection.
        if (!isWorkspace(data)) throw new Error("Invalid workspace response.");
        if (owner) saveWorkspace(owner, data);
        last = { data, savedAt: new Date().toISOString() };
        setFreshness({ state: "live" });
        return data;
      }, (failure: unknown) => {
        // Before anything reads again: the saved copy has had its turn as the first answer.
        starting = undefined;
        const saved = owner && isRetryableRead(failure) ? loadWorkspace(owner) ?? last : undefined;
        if (!saved) throw failure;
        setFreshness({ state: "saved", savedAt: saved.savedAt, refreshing: false });
        const data = saved.data as Workspace;
        fallbacks.add(data);
        return data;
      }).finally(() => { pending = undefined; });
    }
    return pending;
  }
  /** Shows an answer that replaces the saved copy on screen; false if it is itself the saved copy. */
  function announce(data: Workspace) {
    if (fallbacks.has(data)) return false;
    refreshed = { data, until: Date.now() + 1500 };
    window.dispatchEvent(new Event(workspaceRefreshed));
    return true;
  }
  function read() {
    if (refreshed && Date.now() < refreshed.until) return Promise.resolve(refreshed.data);
    if (starting) {
      const saved = starting.data as Workspace;
      const first = !pending;
      // Announced on the first read, not when the repository is made: that happens while a page renders.
      if (first) setFreshness({ state: "saved", savedAt: starting.savedAt, refreshing: true });
      const answer = request();
      if (first) void answer.then(data => {
        starting = undefined;
        announce(data);
      }, () => { starting = undefined; });
      return Promise.resolve(saved);
    }
    return request();
  }
  async function snapshot() {
    const data = await read();
    const categories = new Map<string, CategorySummary>();
    const usage = new Map<string, number>();
    for (const event of data.activity) {
      if (event.kind === "run-completed") usage.set(event.reportId, (usage.get(event.reportId) ?? 0) + 1);
    }
    const reports = data.reports.map((entry): Report => {
      const category = categories.get(entry.category) ?? {
        id: entry.category, name: entry.category, description: "", department: "", color: "slate", reportCount: 0,
      };
      category.reportCount++;
      categories.set(entry.category, category);
      return {
        id: entry.id, name: entry.name, categoryId: entry.category, code: "", description: "",
        department: "", reportType: "Crystal", outputFormats: ["PDF"], owner: "",
        typicalExecutionTimeSeconds: 0, updatedAt: entry.updatedAt, createdAt: entry.updatedAt,
        keywords: [], parameters: [], lastUsedAt: "", usageCount: usage.get(entry.id) ?? 0,
      };
    });
    const activity = data.activity.map((event): Activity => ({
      ...event, id: `${event.reportId}/${event.interactionId}/${event.kind}`, source: "server",
    }));
    return { ...data, favorites: withPendingFavorites(owner, data.favorites), reports, activity,
      categories: [...categories.values()] };
  }
  return {
    ...emptyRepository,
    async refresh() {
      return announce(await request());
    },
    async getReports(query, ids) {
      const data = await snapshot();
      return filterCatalog(
        ids ? data.reports.filter(report => ids.includes(report.id)) : data.reports,
        query, Object.fromEntries(data.categories.map(category => [category.id, category.name])),
        new Date().toISOString(),
      );
    },
    async getReport(id) {
      return (await snapshot()).reports.find(report => report.id === id);
    },
    async getMetadata() {
      const data = await snapshot();
      return {
        total: data.reports.length, categories: data.categories, departments: [],
        reportTypes: data.reports.length ? ["Crystal"] : [], user: null, notifications: [],
      };
    },
    async getCategories() {
      return (await snapshot()).categories;
    },
    async getDashboard() {
      const data = await snapshot();
      const recent = recentReports(data.activity, data.reports, data.categories);
      return {
        total: data.reports.length, categoryCount: data.categories.length,
        favoriteCount: data.favorites.length, recent,
        frequent: data.reports.filter(report => report.usageCount > 0)
          .sort((left, right) => right.usageCount - left.usageCount).slice(0, 5),
        lastAccess: Object.fromEntries(recent.map(item => [item.report.id, item.accessedAt])),
      };
    },
    async getRecentReports() {
      const data = await snapshot();
      return recentReports(data.activity, data.reports, data.categories);
    },
    async getActivity() {
      const data = await snapshot();
      const reports = new Map(data.reports.map(report => [report.id, report]));
      return data.activity.map(event => ({
        ...event, report: reports.get(event.reportId), categoryName: reports.get(event.reportId)?.categoryId,
      }));
    },
    async getFavorites() {
      return (await snapshot()).favorites;
    },
    async toggleFavorite(id) {
      const favorite = !(await snapshot()).favorites.includes(id);
      refreshed = undefined;
      try {
        await sendFavorite(id, favorite);
        if (owner) settleFavorite(owner, id);
      } catch (failure) {
        // No connection: keep the choice on this device and send it when the connection returns.
        if (!owner || !isTransient(failure)) throw failure;
        queueFavorite(owner, id, favorite);
      }
      return favorite;
    },
  };
}
