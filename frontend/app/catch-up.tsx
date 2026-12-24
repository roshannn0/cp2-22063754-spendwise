import { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { Picker } from '@react-native-picker/picker';
import { Button } from '../src/components/Button';
import { Field } from '../src/components/Field';
import { Navigation } from '../src/components/Navigation';
import { Card, Header, Label, Muted, Screen } from '../src/components/Screen';
import { colors, spacing } from '../src/constants/theme';
import { api, type CatchUpWeek } from '../src/lib/api';
import { scheduleCatchUpReminder } from '../src/lib/notifications';

type Draft = { key: string; amount: string; occurred_on: string; category: string; merchant: string };
const categories = ['Food', 'Transport', 'Housing', 'Study', 'Bills', 'Health', 'Other'];
function isoLocal(date: Date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
function mondayOf(date: Date) { const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()); day.setDate(day.getDate() - ((day.getDay() + 6) % 7)); return day; }
function shiftWeek(value: string, offset: number) { const date = new Date(`${value}T12:00:00`); date.setDate(date.getDate() + offset * 7); return isoLocal(date); }
function freshDraft(): Draft { return { key: `${Date.now()}-${Math.random()}`, amount: '', occurred_on: isoLocal(new Date()), category: 'Food', merchant: '' }; }
function money(amount: number) { return `RM${amount.toFixed(2)}`; }

export default function CatchUp() {
  const [weekStart, setWeekStart] = useState(() => isoLocal(mondayOf(new Date())));
  const [week, setWeek] = useState<CatchUpWeek | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([freshDraft()]);
  const [noSpendDays, setNoSpendDays] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const currentMonday = useMemo(() => isoLocal(mondayOf(new Date())), []);

  async function load() {
    try {
      const saved = await api.getCatchUp(weekStart);
      setWeek(saved);
      setNoSpendDays(saved.review?.no_spending_days ?? []);
    } catch (error) { Alert.alert('Could not load this week', error instanceof Error ? error.message : 'Try again when the API is available.'); }
  }
  useEffect(() => { void load(); }, [weekStart]);

  const allRows = week?.transactions ?? [];
  const expenses = allRows.filter((item) => item.direction === 'expense');
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(`${weekStart}T12:00:00`); date.setDate(date.getDate() + index); return isoLocal(date);
  });

  function patchDraft(key: string, patch: Partial<Draft>) { setDrafts((rows) => rows.map((row) => row.key === key ? { ...row, ...patch } : row)); }
  async function saveDrafts() {
    if (busy) return;
    setBusy(true);
    const keep: Draft[] = [];
    const errors: string[] = [];
    try {
      for (const row of drafts) {
        if (!row.amount && !row.merchant && row.category === 'Food') continue;
        if (!/^\d+(?:\.\d{1,2})?$/.test(row.amount) || Number(row.amount) <= 0) { keep.push(row); errors.push('Enter a positive amount with up to two decimals.'); continue; }
        if (row.occurred_on < weekStart || row.occurred_on > (week?.week_end ?? shiftWeek(weekStart, 0))) { keep.push(row); errors.push('Each expense date must be within the displayed week.'); continue; }
        try {
          await api.createTransaction({ occurred_at: `${row.occurred_on}T12:00:00.000Z`, amount: Number(row.amount), direction: 'expense', category: row.category, merchant: row.merchant.trim(), recurring: false, capture_source: 'catch_up' });
        } catch (error) { keep.push(row); errors.push(error instanceof Error ? error.message : 'Could not save one entry.'); }
      }
      setDrafts(keep.length ? keep : [freshDraft()]);
      await load();
      if (errors.length) Alert.alert('Some entries still need attention', `${errors.length} row(s) remain in the form. ${errors[0]}`);
      else Alert.alert('Entries saved', 'Any offline entries are safely waiting on this phone to sync. Review the week when you are ready.');
    } finally { setBusy(false); }
  }

  async function saveReview(status: 'complete' | 'uncertain' | 'no_spending') {
    if (busy) return;
    if (status === 'no_spending' && noSpendDays.length === 0) return Alert.alert('Choose a date first', 'Select the day or days you confirm had no spending.');
    const contradicted = noSpendDays.filter((day) => expenses.some((entry) => entry.direction === 'expense' && entry.occurred_at.slice(0, 10) === day));
    if (status === 'no_spending' && contradicted.length) return Alert.alert('Resolve the selected days', 'An expense is already recorded on a selected no-spending day. Remove that day from the selection or review the expense first.');
    setBusy(true);
    try {
      const result = await api.saveCatchUp({ week_start: weekStart, status, no_spending_days: status === 'no_spending' ? noSpendDays : [] }) as { queued?: boolean };
      await load();
      try {
        const appState = await api.state();
        // The review is already saved, even if this reminder fails.
        await scheduleCatchUpReminder({ enabled: appState.settings.catch_up_reminder_enabled ?? false, notificationsEnabled: appState.settings.notifications_enabled, weekday: appState.settings.catch_up_reminder_day ?? 6, hour: appState.settings.catch_up_reminder_hour ?? 18, minute: appState.settings.catch_up_reminder_minute ?? 0, timezone: appState.settings.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'Asia/Kuala_Lumpur', reviewedThisWeek: !result.queued && (status === 'complete' || status === 'no_spending') });
      } catch {}
      Alert.alert(result.queued ? 'Review saved on this phone' : 'Weekly review saved', result.queued ? 'It will sync when the connection returns.' : status === 'complete' ? 'You marked this week’s records complete. This is your confirmation, not an independent check.' : status === 'uncertain' ? 'This week is marked as uncertain.' : 'Your selected no-spending days were recorded.');
    } catch (error) { Alert.alert('Could not save review', error instanceof Error ? error.message : 'Try again.'); }
    finally { setBusy(false); }
  }

  function toggleDay(day: string) {
    if (expenses.some((entry) => entry.occurred_at.slice(0, 10) === day)) return Alert.alert('An expense is recorded', 'This date cannot be marked as no spending while an expense is listed.');
    setNoSpendDays((current) => current.includes(day) ? current.filter((value) => value !== day) : [...current, day].sort());
  }

  return <><Screen>
    <Header eyebrow="Weekly check-in" title="Catch up on your records" subtitle="An empty day is not automatically a missing day. Choose what best describes your records." />
    <Card><View style={styles.weekRow}><Button variant="quiet" onPress={() => setWeekStart((value) => shiftWeek(value, -1))}>Previous week</Button><View style={styles.flex}><Label>{weekStart} to {week?.week_end ?? shiftWeek(weekStart, 0)}</Label><Muted>Weeks run Monday to Sunday.</Muted></View><Button variant="quiet" disabled={weekStart >= currentMonday} onPress={() => setWeekStart((value) => shiftWeek(value, 1))}>Next</Button></View></Card>
    <Card><Label>Recorded expenses</Label>{expenses.length ? expenses.map((item) => <View key={`${item.id}-${item.client_entry_id ?? ''}`} style={styles.entry}><View style={styles.flex}><Text style={styles.entryTitle}>{item.merchant || item.category}</Text><Muted>{item.occurred_at.slice(0, 10)} · {item.category}{item.id < 0 ? ' · waiting to sync' : ''}</Muted></View><Text style={styles.money}>{money(item.amount)}</Text></View>) : <Muted>No expenses are recorded for this week. That does not tell us whether records are complete.</Muted>}</Card>
    <Card tone="blue"><Label>Add forgotten expenses</Label><Muted>Each row becomes a real dated entry. Successful rows leave the form; failed rows stay so you can correct or retry them.</Muted>{drafts.map((row) => <View key={row.key} style={styles.draft}><Field label="Amount (RM)" keyboardType="decimal-pad" value={row.amount} onChangeText={(value) => patchDraft(row.key, { amount: value })} /><Field label="Actual date (YYYY-MM-DD)" keyboardType="numeric" value={row.occurred_on} onChangeText={(value) => patchDraft(row.key, { occurred_on: value })} /><Label>Category</Label><View style={styles.picker}><Picker accessibilityLabel="Catch-up entry category" selectedValue={row.category} onValueChange={(value) => patchDraft(row.key, { category: value })}>{categories.map((category) => <Picker.Item key={category} label={category} value={category} />)}</Picker></View><Field label="Merchant (optional)" value={row.merchant} onChangeText={(value) => patchDraft(row.key, { merchant: value })} placeholder="Campus cafe" /><Button variant="quiet" onPress={() => setDrafts((current) => current.filter((item) => item.key !== row.key))}>Remove row</Button></View>)}<Button variant="secondary" onPress={() => setDrafts((rows) => [...rows, freshDraft()])}>＋ Add another expense</Button><Button onPress={saveDrafts} disabled={busy}>{busy ? 'Saving…' : 'Save expenses'}</Button></Card>
    <Card><Label>Confirm no-spending days (optional)</Label><Muted>Choose only dates you confirm had no expense. Income does not count as spending. A recorded expense blocks selection.</Muted>{days.map((day) => { const hasExpense = expenses.some((item) => item.occurred_at.slice(0, 10) === day); const selected = noSpendDays.includes(day); return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: selected, disabled: hasExpense }} key={day} onPress={() => toggleDay(day)} style={[styles.day, hasExpense && styles.dayDisabled]}><Text style={styles.dayMark}>{selected ? '✓' : hasExpense ? '•' : '○'}</Text><Text style={styles.dayText}>{day}{hasExpense ? ' · expense recorded' : ''}</Text></Pressable>; })}</Card>
    {week?.review ? <Card tone={week.review.needs_reconfirm ? 'gold' : 'green'}><Label>{week.review.needs_reconfirm ? 'This review needs checking again' : week.review.pending_sync ? 'Review saved on this phone' : 'Saved weekly review'}</Label><Muted>Status: {week.review.status.replace('_', ' ')}{week.review.needs_reconfirm ? ' · An entry changed in this week since the review.' : week.review.pending_sync ? ' · It will sync when the connection returns.' : ''}</Muted>{week.review.last_error ? <Muted>{week.review.last_error} Review this week and save your choice again.</Muted> : null}</Card> : <Card><Muted>This week has not been reviewed yet.</Muted></Card>}
    <Card><Label>How complete are your records?</Label><Muted>“Complete” is your own confirmation; it does not prove every purchase was recorded. You can choose uncertainty at any time.</Muted><Button onPress={() => saveReview('complete')} disabled={busy}>My records are complete</Button><Button variant="secondary" onPress={() => saveReview('uncertain')} disabled={busy}>I am not sure</Button><Button variant="quiet" onPress={() => saveReview('no_spending')} disabled={busy}>I had no spending on selected days</Button></Card>
  </Screen><Navigation /></>;
}

const styles = StyleSheet.create({ weekRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs }, flex: { flex: 1, gap: 4 }, entry: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.sm }, entryTitle: { color: colors.navy, fontWeight: '800' }, money: { color: colors.navy, fontWeight: '900' }, draft: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.sm, gap: spacing.xs }, picker: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, overflow: 'hidden' }, day: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, borderTopWidth: 1, borderTopColor: colors.border }, dayDisabled: { opacity: 0.65 }, dayMark: { color: colors.blue, fontSize: 18, fontWeight: '900', width: 25 }, dayText: { color: colors.navy, fontWeight: '700' } });
