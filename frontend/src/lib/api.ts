import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AppState, AuthResponse, Transaction, User } from './types';
import { cacheCatchUpWeek, cacheFavorites, cacheSchedules, cacheState, cachedFavorites, cachedSchedules, clearCatchUpReview, clearLocal, deletePendingEntry, enqueueCatchUpReview, enqueueEntry, localCatchUpWeek, offlineState, pendingCount, pendingReviewCount, pendingTransactions, syncCatchUpReviews, syncQueue, updatePendingEntry } from './offline';

const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8000/api').replace(/\/+$/, '');
const TOKEN_KEY = 'spendwise.auth_token';
const USER_KEY = 'spendwise.account_id';

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let response: Response;
  try {
    const token = await AsyncStorage.getItem(TOKEN_KEY);
    response = await fetch(`${API_URL}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers ?? {}) },
      signal: options.signal ?? controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('The API request timed out. Check that Docker is running and that your phone can reach the laptop.');
    throw new Error('Could not reach the API. Check Docker, the API address in frontend/.env, and your network connection.');
  } finally { clearTimeout(timeout); }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const detail = body.detail;
    const message = typeof detail === 'string' ? detail : Array.isArray(detail)
      ? detail.map((issue) => typeof issue?.msg === 'string' ? issue.msg.replace(/^Value error, /, '') : 'Check your input.').join(' ')
      : 'Request failed';
    throw new Error(`${message} (${response.status})`);
  }
  return response.json() as Promise<T>;
}

function freshClientId(): string {
  return `entry-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

async function sendPending(payload: Record<string, unknown>): Promise<Transaction> {
  return request<Transaction>('/transactions', { method: 'POST', body: JSON.stringify(payload) });
}

export const api = {
  getToken: () => AsyncStorage.getItem(TOKEN_KEY),
  clearToken: async () => { await AsyncStorage.removeItem(TOKEN_KEY); },
  userId: () => AsyncStorage.getItem(USER_KEY),
  pendingCount: async () => { const id = await AsyncStorage.getItem(USER_KEY); return id ? pendingCount(id) : 0; },
  cachedState: async () => { const id = await AsyncStorage.getItem(USER_KEY); return id ? offlineState(id) : null; },
  cachedFavorites: async () => { const id = await AsyncStorage.getItem(USER_KEY); return id ? cachedFavorites(id) : []; },
  cachedRecurringSchedules: async () => { const id = await AsyncStorage.getItem(USER_KEY); return id ? cachedSchedules(id) : []; },
  pendingTransactions: async () => { const id = await AsyncStorage.getItem(USER_KEY); return id ? pendingTransactions(id) : []; },
  pendingReviewCount: async () => { const id = await AsyncStorage.getItem(USER_KEY); return id ? pendingReviewCount(id) : 0; },
  clearLocalAccount: async () => { const id = await AsyncStorage.getItem(USER_KEY); if (id) await clearLocal(id); },
  syncPending: async () => {
    const id = await AsyncStorage.getItem(USER_KEY);
    if (!id) return { synced: 0, remaining: 0 };
    const entries = await syncQueue(id, sendPending, true);
    const reviews = await syncCatchUpReviews(id, (payload) => request('/catch-up', { method: 'POST', body: JSON.stringify(payload) }), true);
    return { synced: entries.synced + reviews.synced, remaining: entries.remaining + reviews.remaining };
  },
  register: async (payload: { display_name: string; email: string; password: string }) => {
    const result = await request<AuthResponse>('/auth/register', { method: 'POST', body: JSON.stringify(payload) });
    await AsyncStorage.multiSet([[TOKEN_KEY, result.token], [USER_KEY, result.user.id]]);
    return result;
  },
  login: async (payload: { email: string; password: string }) => {
    const result = await request<AuthResponse>('/auth/login', { method: 'POST', body: JSON.stringify(payload) });
    await AsyncStorage.multiSet([[TOKEN_KEY, result.token], [USER_KEY, result.user.id]]);
    return result;
  },
  demoLogin: async () => {
    const result = await request<AuthResponse>('/auth/demo', { method: 'POST' });
    await AsyncStorage.multiSet([[TOKEN_KEY, result.token], [USER_KEY, result.user.id]]);
    return result;
  },
  me: () => request<{ user: User; needs_onboarding: boolean }>('/auth/me'),
  logout: async () => { try { await request('/auth/logout', { method: 'POST' }); } finally { await AsyncStorage.removeItem(TOKEN_KEY); } },
  state: async () => {
    const id = await AsyncStorage.getItem(USER_KEY);
    if (id) {
      await syncQueue(id, sendPending).catch(() => undefined);
      await syncCatchUpReviews(id, (payload) => request('/catch-up', { method: 'POST', body: JSON.stringify(payload) })).catch(() => undefined);
    }
    try {
      const serverState = await request<AppState>('/state');
      if (!id) return serverState;
      await cacheState(id, serverState);
      return (await offlineState(id)) ?? serverState;
    } catch (error) {
      const cached = id ? await offlineState(id) : null;
      if (cached) return cached;
      throw error;
    }
  },
  createBudget: (payload: object) => request('/budgets', { method: 'POST', body: JSON.stringify(payload) }),
  updateBudget: (payload: object) => request('/budget', { method: 'PUT', body: JSON.stringify(payload) }),
  createTransaction: async (input: object) => {
    const id = await AsyncStorage.getItem(USER_KEY);
    const source = input as Record<string, unknown>;
    const payload = { ...source, client_entry_id: source.client_entry_id ?? freshClientId() };
    try { return await sendPending(payload); }
    catch (error) {
      const message = error instanceof Error ? error.message : '';
      const isConnectionFailure = message.startsWith('Could not reach') || message.includes('timed out');
      if (!id || !isConnectionFailure) throw error;
      return enqueueEntry(id, payload);
    }
  },
  updateTransaction: async (transactionId: number, payload: object) => {
    if (transactionId < 0) {
      const id = await AsyncStorage.getItem(USER_KEY);
      if (!id) throw new Error('Sign in to edit this saved entry.');
      await updatePendingEntry(id, transactionId, payload as Record<string, unknown>);
      const local = await offlineState(id);
      const transaction = local?.transactions.find((entry) => entry.id === transactionId);
      if (!transaction) throw new Error('Saved entry could not be found.');
      return transaction;
    }
    return request<Transaction>(`/transactions/${transactionId}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  deleteTransaction: async (transactionId: number) => {
    if (transactionId < 0) {
      const id = await AsyncStorage.getItem(USER_KEY);
      if (!id) throw new Error('Sign in to remove this saved entry.');
      await deletePendingEntry(id, transactionId);
      return { deleted: true };
    }
    return request<{ deleted: boolean }>(`/transactions/${transactionId}`, { method: 'DELETE' });
  },
  settings: (payload: object) => request<AppState['settings']>('/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  feedback: (payload: object) => request('/feedback', { method: 'POST', body: JSON.stringify(payload) }),
  favorites: async () => {
    const id = await AsyncStorage.getItem(USER_KEY);
    try {
      const rows = await request<{ id: number; name: string; amount: number | null; category: string; merchant: string; direction: string; sort_order: number }[]>('/favorites');
      if (id) await cacheFavorites(id, rows);
      return rows;
    } catch (error) {
      const cached = id ? await cachedFavorites(id) : [];
      if (cached.length) return cached;
      throw error;
    }
  },
  createFavorite: (payload: object) => request('/favorites', { method: 'POST', body: JSON.stringify(payload) }),
  updateFavorite: (favoriteId: number, payload: object) => request(`/favorites/${favoriteId}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteFavorite: (favoriteId: number) => request(`/favorites/${favoriteId}`, { method: 'DELETE' }),
  createRecurringSchedule: (payload: object) => request('/recurring-schedules', { method: 'POST', body: JSON.stringify(payload) }),
  updateRecurringSchedule: (scheduleId: number, payload: object) => request(`/recurring-schedules/${scheduleId}`, { method: 'PUT', body: JSON.stringify(payload) }),
  recurringSchedules: async () => {
    const id = await AsyncStorage.getItem(USER_KEY);
    try { const rows = await request<RecurringSchedule[]>('/recurring-schedules'); if (id) await cacheSchedules(id, rows); return rows; }
    catch (error) { const cached = id ? await cachedSchedules(id) : []; if (cached.length) return cached; throw error; }
  },
  confirmRecurring: async (scheduleId: number, occurrenceId: number, payload: { amount?: number; occurred_on?: string; client_entry_id?: string; merchant?: string; category?: string } = {}) => {
    try { return await request<Transaction>(`/recurring-schedules/${scheduleId}/occurrences/${occurrenceId}/confirm`, { method: 'POST', body: JSON.stringify({ amount: payload.amount, occurred_on: payload.occurred_on }) }); }
    catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (!message.startsWith('Could not reach') && !message.includes('timed out')) throw error;
      const id = await AsyncStorage.getItem(USER_KEY);
      if (!id || !payload.client_entry_id || payload.amount == null || !payload.occurred_on) throw error;
      return api.createTransaction({ client_entry_id: payload.client_entry_id, capture_source: 'recurring', occurred_at: `${payload.occurred_on}T12:00:00.000Z`, amount: payload.amount, direction: 'expense', recurring: true, merchant: payload.merchant ?? '', category: payload.category ?? '' });
    }
  },
  skipRecurring: (scheduleId: number, occurrenceId: number) => request(`/recurring-schedules/${scheduleId}/occurrences/${occurrenceId}/skip`, { method: 'POST' }),
  getCatchUp: async (weekStart: string) => {
    const id = await AsyncStorage.getItem(USER_KEY);
    try {
      const server = await request<CatchUpWeek>(`/catch-up?week_start=${weekStart}`);
      if (id) await cacheCatchUpWeek(id, server);
      const local = id ? await localCatchUpWeek(id, weekStart) : null;
      const pending = id ? await pendingTransactions(id, server.transactions) : [];
      const extra = pending.filter((t) => t.direction === 'expense' && t.occurred_at.slice(0, 10) >= server.week_start && t.occurred_at.slice(0, 10) <= server.week_end);
      return { ...server, transactions: [...server.transactions, ...extra], review: local?.review && (local.review.pending_sync || local.review.needs_reconfirm) ? local.review : server.review };
    } catch (error) {
      const cached = id ? await localCatchUpWeek(id, weekStart) : null;
      if (!cached) throw error;
      const pending = id ? await pendingTransactions(id, cached.transactions) : [];
      const extra = pending.filter((t) => t.direction === 'expense' && t.occurred_at.slice(0, 10) >= cached.week_start && t.occurred_at.slice(0, 10) <= cached.week_end);
      return { ...cached, transactions: [...cached.transactions, ...extra] };
    }
  },
  saveCatchUp: async (payload: { week_start: string; status: string; no_spending_days: string[] }) => {
    try {
      const saved = await request<{ status?: string; no_spending_days?: string[] }>('/catch-up', { method: 'POST', body: JSON.stringify(payload) });
      const id = await AsyncStorage.getItem(USER_KEY);
      if (id) await clearCatchUpReview(id, payload.week_start, { status: saved.status ?? payload.status, no_spending_days: saved.no_spending_days ?? payload.no_spending_days, needs_reconfirm: false });
      return saved;
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '';
      const id = await AsyncStorage.getItem(USER_KEY);
      if (!id || (!message.startsWith('Could not reach') && !message.includes('timed out'))) throw error;
      await enqueueCatchUpReview(id, payload);
      return { queued: true, week_start: payload.week_start, status: payload.status };
    }
  },
  exportData: () => request<object>('/data/export'),
  deleteData: () => request<object>('/data', { method: 'DELETE' }),
  resetDemo: () => request<AppState>('/demo/reset', { method: 'POST' }),
};

export type RecurringSchedule = { schedule_id: number; name: string; amount: number; category: string; merchant: string; cadence: 'weekly' | 'monthly'; due_day: number; next_due_date: string; timezone: string; active: boolean; due: { occurrence_id: number; due_date: string; client_entry_id: string } | null };
export type CatchUpWeek = { week_start: string; week_end: string; transactions: Transaction[]; review: { status: string; no_spending_days: string[]; needs_reconfirm: boolean; pending_sync?: boolean; last_error?: string } | null };
