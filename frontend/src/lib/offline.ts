import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AppState, Transaction } from './types';

export type PendingEntry = {
  client_entry_id: string;
  account_id: string;
  payload: Record<string, unknown>;
  local_id: number;
  created_at: string;
  attempt_count: number;
  next_retry_at: string | null;
  state: 'waiting' | 'sign_in_required' | 'needs_correction' | 'retry_later';
  last_error?: string;
};

export type LocalFavorite = { id: number; name: string; amount: number | null; category: string; merchant: string; direction: string; sort_order: number };
export type LocalRecurringSchedule = { schedule_id: number; name: string; amount: number; category: string; merchant: string; cadence: 'weekly' | 'monthly'; due_day: number; next_due_date: string; timezone: string; active: boolean; due: { occurrence_id: number; due_date: string; client_entry_id: string } | null };
export type LocalCatchUpWeek = { week_start: string; week_end: string; transactions: Transaction[]; review: { status: string; no_spending_days: string[]; needs_reconfirm: boolean; pending_sync?: boolean; last_error?: string } | null };
type PendingReview = { account_id: string; payload: { week_start: string; status: string; no_spending_days: string[] }; attempt_count: number; next_retry_at: string | null; last_error?: string; needs_attention?: boolean };
type LocalData = { state: AppState | null; pending: PendingEntry[]; favorites: LocalFavorite[]; schedules: LocalRecurringSchedule[]; weeks: Record<string, LocalCatchUpWeek>; pending_reviews: Record<string, PendingReview>; updated_at: string | null };
const key = (userId: string) => `spendwise.local.v1:${userId}`;
const empty = (): LocalData => ({ state: null, pending: [], favorites: [], schedules: [], weeks: {}, pending_reviews: {}, updated_at: null });

function unconfirmedEntries(pending: PendingEntry[], transactions: Transaction[]): PendingEntry[] {
  const confirmedById = new Map(transactions.filter((entry) => entry.client_entry_id)
    .map((entry) => [entry.client_entry_id, entry]));
  return pending.filter((item) => {
    const saved = confirmedById.get(item.client_entry_id);
    if (!saved) return true;
    const local = localTransaction(item);
    return Date.parse(local.occurred_at) !== Date.parse(saved.occurred_at)
      || local.amount !== saved.amount || local.merchant.trim() !== saved.merchant
      || local.category.trim() !== saved.category || local.direction !== saved.direction
      || local.recurring !== saved.recurring || local.capture_source !== (saved.capture_source ?? 'manual')
      || (local.correction_state === 'one_off') !== (saved.correction_state === 'one_off');
  });
}

export async function readLocal(userId: string): Promise<LocalData> {
  const raw = await AsyncStorage.getItem(key(userId));
  if (!raw) return empty();
  try {
    const parsed = JSON.parse(raw) as Partial<LocalData>;
    const pending = unconfirmedEntries(parsed.pending ?? [], parsed.state?.transactions ?? []);
    return { ...empty(), ...parsed, weeks: parsed.weeks ?? {}, pending_reviews: parsed.pending_reviews ?? {}, pending, favorites: parsed.favorites ?? [], schedules: parsed.schedules ?? [] };
  }
  catch { return empty(); }
}

export async function writeLocal(userId: string, data: LocalData): Promise<void> {
  await AsyncStorage.setItem(key(userId), JSON.stringify(data));
}

export async function clearLocal(userId: string): Promise<void> {
  await AsyncStorage.removeItem(key(userId));
}

export async function cacheState(userId: string, state: AppState): Promise<void> {
  const data = await readLocal(userId);
  const pending = unconfirmedEntries(data.pending, state.transactions);
  await writeLocal(userId, { ...data, state, pending, updated_at: new Date().toISOString() });
}

export async function pendingCount(userId: string): Promise<number> {
  return (await readLocal(userId)).pending.length;
}

export async function pendingTransactions(userId: string, confirmed: Transaction[] = []): Promise<Transaction[]> {
  return unconfirmedEntries((await readLocal(userId)).pending, confirmed).map(localTransaction);
}

export async function cachedFavorites(userId: string): Promise<LocalFavorite[]> {
  return (await readLocal(userId)).favorites;
}

export async function cacheFavorites(userId: string, favorites: LocalFavorite[]): Promise<void> {
  const data = await readLocal(userId);
  await writeLocal(userId, { ...data, favorites });
}

export async function cachedSchedules(userId: string): Promise<LocalRecurringSchedule[]> {
  return (await readLocal(userId)).schedules;
}

export async function cacheSchedules(userId: string, schedules: LocalRecurringSchedule[]): Promise<void> {
  const data = await readLocal(userId);
  await writeLocal(userId, { ...data, schedules });
}

export async function pendingReviewCount(userId: string): Promise<number> {
  return Object.keys((await readLocal(userId)).pending_reviews).length;
}

export async function cacheCatchUpWeek(userId: string, week: LocalCatchUpWeek): Promise<void> {
  const data = await readLocal(userId);
  data.weeks[week.week_start] = week;
  data.pending = unconfirmedEntries(data.pending, week.transactions);
  await writeLocal(userId, data);
}

export async function localCatchUpWeek(userId: string, weekStart: string): Promise<LocalCatchUpWeek | null> {
  const data = await readLocal(userId);
  const week = data.weeks[weekStart] ?? null;
  const queued = data.pending_reviews[weekStart];
  if (!week && !queued) return null;
  const base = week ?? { week_start: weekStart, week_end: addDays(weekStart, 6), transactions: [], review: null };
  return {
    ...base,
    review: queued ? { status: queued.payload.status, no_spending_days: queued.payload.no_spending_days, needs_reconfirm: Boolean(queued.needs_attention), pending_sync: true, last_error: queued.last_error } : base.review,
  };
}

function addDays(day: string, count: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

function mondayFor(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

export async function enqueueCatchUpReview(userId: string, payload: PendingReview['payload']): Promise<void> {
  const data = await readLocal(userId);
  data.pending_reviews[payload.week_start] = { account_id: userId, payload, attempt_count: 0, next_retry_at: null };
  await writeLocal(userId, data);
}

export async function clearCatchUpReview(userId: string, weekStart: string, review: LocalCatchUpWeek['review']): Promise<void> {
  const data = await readLocal(userId);
  delete data.pending_reviews[weekStart];
  if (data.weeks[weekStart]) data.weeks[weekStart].review = review;
  await writeLocal(userId, data);
}

export async function syncCatchUpReviews(userId: string, send: (payload: PendingReview['payload']) => Promise<unknown>, force = false): Promise<{ synced: number; remaining: number }> {
  const data = await readLocal(userId);
  let synced = 0;
  for (const [weekStart, review] of Object.entries(data.pending_reviews)) {
    if (review.account_id !== userId) continue;
    if (review.needs_attention || (!force && review.attempt_count >= 5)) continue;
    if (!force && review.next_retry_at && Date.now() < Date.parse(review.next_retry_at)) continue;
    try {
      await send(review.payload);
      delete data.pending_reviews[weekStart];
      if (data.weeks[weekStart]) data.weeks[weekStart].review = { status: review.payload.status, no_spending_days: review.payload.no_spending_days, needs_reconfirm: false };
      synced += 1;
      await writeLocal(userId, data);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not sync this weekly review.';
      review.last_error = message;
      if (message.includes('(400)') || message.includes('(409)') || message.includes('(422)')) review.needs_attention = true;
      else review.attempt_count += 1;
      review.next_retry_at = new Date(Date.now() + Math.min(3600, 15 * 2 ** Math.max(0, review.attempt_count - 1)) * 1000).toISOString();
      await writeLocal(userId, data);
      break;
    }
  }
  return { synced, remaining: Object.keys(data.pending_reviews).length };
}

function localTransaction(item: PendingEntry): Transaction {
  const p = item.payload;
  return {
    id: item.local_id,
    client_entry_id: item.client_entry_id,
    occurred_at: String(p.occurred_at),
    amount: Number(p.amount),
    direction: String(p.direction),
    merchant: String(p.merchant ?? ''),
    category: String(p.category),
    recurring: Boolean(p.recurring),
    correction_state: p.one_off ? 'one_off' : 'unreviewed',
    capture_source: String(p.capture_source ?? 'manual'),
    sync_status: item.state,
  };
}

export async function enqueueEntry(userId: string, payload: Record<string, unknown>): Promise<Transaction> {
  const data = await readLocal(userId);
  const id = String(payload.client_entry_id);
  const existing = data.pending.find((item) => item.client_entry_id === id);
  if (existing) return localTransaction(existing);
  const item: PendingEntry = {
    client_entry_id: id,
    account_id: userId,
    payload,
    local_id: -Math.floor(Math.random() * 2_000_000_000) - 1,
    created_at: new Date().toISOString(),
    attempt_count: 0,
    next_retry_at: null,
    state: 'waiting',
  };
  data.pending.push(item);
  if (item.payload.occurred_at) {
    const day = String(item.payload.occurred_at).slice(0, 10);
    const weekStart = mondayFor(day);
    const reviewedWeek = data.weeks[weekStart];
    if (reviewedWeek?.review) reviewedWeek.review.needs_reconfirm = true;
    const pendingReview = data.pending_reviews[weekStart];
    if (pendingReview) {
      const contradictsNoSpend = item.payload.direction === 'expense' && pendingReview.payload.no_spending_days.includes(day);
      pendingReview.last_error = contradictsNoSpend ? 'An offline expense conflicts with a no-spending confirmation.' : 'An entry changed after the weekly review was saved.';
      pendingReview.needs_attention = true;
    }
  }
  await writeLocal(userId, data);
  return localTransaction(item);
}

export async function updatePendingEntry(userId: string, localId: number, changes: Record<string, unknown>): Promise<void> {
  const data = await readLocal(userId);
  const item = data.pending.find((entry) => entry.local_id === localId);
  if (!item) throw new Error('This entry has already synced. Connect to edit it.');
  item.payload = { ...item.payload, ...changes };
  item.state = 'waiting';
  item.attempt_count = 0;
  item.next_retry_at = null;
  item.last_error = undefined;
  await writeLocal(userId, data);
}

export async function deletePendingEntry(userId: string, localId: number): Promise<void> {
  const data = await readLocal(userId);
  data.pending = data.pending.filter((entry) => entry.local_id !== localId);
  await writeLocal(userId, data);
}

export async function offlineState(userId: string): Promise<AppState | null> {
  const data = await readLocal(userId);
  if (!data.state) return null;
  const pendingIds = new Set(data.pending.map((item) => item.local_id));
  return {
    ...data.state,
    transactions: [...data.pending.map(localTransaction), ...data.state.transactions.filter((entry) => !pendingIds.has(entry.id))],
  };
}

export async function syncQueue(
  userId: string,
  send: (payload: Record<string, unknown>) => Promise<Transaction>,
  force = false,
): Promise<{ synced: number; remaining: number }> {
  let synced = 0;
  const queued = (await readLocal(userId)).pending;
  for (const item of queued) {
    if (item.account_id !== userId || item.state === 'sign_in_required' || item.state === 'needs_correction') continue;
    if (!force && item.state === 'retry_later') continue;
    if (!force && item.next_retry_at && Date.now() < Date.parse(item.next_retry_at)) continue;
    try {
      // Keep the local copy until the server confirms the save.
      const saved = await send(item.payload);
      const data = await readLocal(userId);
      const current = data.pending.find((pending) => pending.client_entry_id === item.client_entry_id);
      if (current && JSON.stringify(current.payload) === JSON.stringify(item.payload)) {
        data.pending = data.pending.filter((pending) => pending.client_entry_id !== item.client_entry_id);
      }
      if (data.state) {
        // Replace the cached copy with the confirmed entry.
        data.state = { ...data.state, transactions: [saved, ...data.state.transactions.filter((t) =>
          t.id !== saved.id && t.client_entry_id !== item.client_entry_id)] };
      }
      synced += 1;
      await writeLocal(userId, data);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not sync this entry.';
      const data = await readLocal(userId);
      const current = data.pending.find((pending) => pending.client_entry_id === item.client_entry_id);
      if (!current) break;
      if (JSON.stringify(current.payload) !== JSON.stringify(item.payload)) break;
      current.last_error = message;
      if (message.includes('(401)')) current.state = 'sign_in_required';
      else if (message.includes('(400)') || message.includes('(409)') || message.includes('(422)')) current.state = 'needs_correction';
      else {
        current.attempt_count += 1;
        if (current.attempt_count >= 5) current.state = 'retry_later';
        const delaySeconds = Math.min(3600, 15 * 2 ** Math.max(0, current.attempt_count - 1));
        current.next_retry_at = new Date(Date.now() + delaySeconds * 1000).toISOString();
      }
      await writeLocal(userId, data);
      break;
    }
  }
  return { synced, remaining: (await readLocal(userId)).pending.length };
}
