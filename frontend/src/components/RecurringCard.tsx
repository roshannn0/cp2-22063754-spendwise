import { Picker } from '@react-native-picker/picker';
import { useEffect, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { api, type RecurringSchedule } from '../lib/api';
import { Button } from './Button';
import { Field } from './Field';
import { Card, Label, Muted } from './Screen';
import { colors, spacing } from '../constants/theme';

const categories = ['Food', 'Transport', 'Housing', 'Study', 'Bills', 'Health', 'Other'];
function localDate() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function weekday(dateText: string) { const d = new Date(`${dateText}T12:00:00.000Z`); return d.getUTCDay() || 7; }
function validDate(value: string) { const d = new Date(`${value}T12:00:00.000Z`); return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value; }

export function RecurringCard({ onChanged, timezone: accountTimezone }: { onChanged: () => Promise<void>; timezone?: string }) {
  const [schedules, setSchedules] = useState<RecurringSchedule[]>([]);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [merchant, setMerchant] = useState('');
  const [category, setCategory] = useState('Bills');
  const [cadence, setCadence] = useState<'weekly' | 'monthly'>('monthly');
  const [nextDate, setNextDate] = useState(localDate());
  const [timezone, setTimezone] = useState(accountTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kuala_Lumpur');
  const [confirmValues, setConfirmValues] = useState<Record<string, { amount: string; date: string }>>({});
  const [busy, setBusy] = useState(false);

  async function load() { try { setSchedules(await api.recurringSchedules()); } catch { setSchedules([]); } }
  useEffect(() => { void (async () => { setSchedules(await api.cachedRecurringSchedules()); await load(); })(); }, []);
  useEffect(() => { if (accountTimezone) setTimezone(accountTimezone); }, [accountTimezone]);

  async function saveSchedule() {
    if (!name.trim() || !/^\d+(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0 || !validDate(nextDate)) {
      Alert.alert('Check the schedule', 'Enter a name, a positive amount with up to two decimals, and a real next due date.'); return;
    }
    setBusy(true);
    try {
      const date = new Date(`${nextDate}T12:00:00`);
      await api.createRecurringSchedule({ name: name.trim(), amount: Number(amount), merchant: merchant.trim(), category, cadence, due_day: cadence === 'weekly' ? weekday(nextDate) : date.getDate(), next_due_date: nextDate, timezone });
      setName(''); setAmount(''); setMerchant(''); setNextDate(localDate());
      await load(); await onChanged();
      Alert.alert('Schedule saved', 'It creates a reminder draft when due. Nothing will enter spending until you confirm it was paid.');
    } catch (error) { Alert.alert('Could not save schedule', error instanceof Error ? error.message : 'Try again with a connection.'); }
    finally { setBusy(false); }
  }

  async function confirm(schedule: RecurringSchedule) {
    const due = schedule.due;
    if (!due) return;
    const values = confirmValues[String(schedule.schedule_id)] ?? { amount: String(schedule.amount), date: due.due_date };
    if (!/^\d+(?:\.\d{1,2})?$/.test(values.amount) || Number(values.amount) <= 0 || !validDate(values.date)) return Alert.alert('Check the payment details', 'Enter a valid amount and actual payment date.');
    setBusy(true);
    try {
      const saved = await api.confirmRecurring(schedule.schedule_id, due.occurrence_id, { amount: Number(values.amount), occurred_on: values.date, client_entry_id: due.client_entry_id, merchant: schedule.merchant, category: schedule.category });
      await load(); await onChanged();
      Alert.alert(saved.sync_status ? 'Confirmation saved on this phone' : 'Payment confirmed', saved.sync_status ? 'It is waiting to sync. It will become a recorded transaction when the server confirms it.' : 'The payment is now a transaction and is included in recorded spending.');
    } catch (error) { Alert.alert('Could not confirm payment', error instanceof Error ? error.message : 'Try again.'); }
    finally { setBusy(false); }
  }

  async function skip(schedule: RecurringSchedule) {
    if (!schedule.due) return;
    Alert.alert('Skip this due payment?', 'No transaction will be created for this occurrence.', [
      { text: 'Keep draft', style: 'cancel' },
      { text: 'Skip occurrence', style: 'destructive', onPress: async () => { setBusy(true); try { await api.skipRecurring(schedule.schedule_id, schedule.due!.occurrence_id); await load(); } catch (error) { Alert.alert('Could not skip payment', error instanceof Error ? error.message : 'Try again.'); } finally { setBusy(false); } } },
    ]);
  }

  async function toggleActive(schedule: RecurringSchedule) {
    setBusy(true);
    try {
      await api.updateRecurringSchedule(schedule.schedule_id, { name: schedule.name, amount: schedule.amount, category: schedule.category, merchant: schedule.merchant, cadence: schedule.cadence, due_day: schedule.due_day, next_due_date: schedule.next_due_date, timezone: schedule.timezone, active: !schedule.active });
      await load();
    } catch (error) { Alert.alert('Could not change schedule', error instanceof Error ? error.message : 'Try again.'); }
    finally { setBusy(false); }
  }

  return <Card>
    <Label>Recurring-payment reminders</Label>
    <Muted>Schedules create due drafts only. Confirm the actual amount and date after you pay; unconfirmed plans do not count as spending.</Muted>
    {schedules.map((schedule) => <View key={schedule.schedule_id} style={styles.schedule}>
      <View style={styles.heading}><View style={styles.flex}><Text style={styles.name}>{schedule.name}</Text><Muted>{schedule.cadence} · {schedule.category} · next {schedule.next_due_date}{schedule.active ? '' : ' · paused'}</Muted></View><Button variant="quiet" onPress={() => toggleActive(schedule)}>{schedule.active ? 'Pause' : 'Resume'}</Button></View>
      {schedule.due ? <View style={styles.due}><Label>Payment due · {schedule.due.due_date}</Label><Muted>Expected {schedule.name} · {schedule.merchant || schedule.category}</Muted><Field label="Actual amount (RM)" keyboardType="decimal-pad" value={confirmValues[String(schedule.schedule_id)]?.amount ?? String(schedule.amount)} onChangeText={(value) => setConfirmValues((v) => ({ ...v, [String(schedule.schedule_id)]: { amount: value, date: v[String(schedule.schedule_id)]?.date ?? schedule.due!.due_date } }))} /><Field label="Actual payment date (YYYY-MM-DD)" value={confirmValues[String(schedule.schedule_id)]?.date ?? schedule.due.due_date} onChangeText={(value) => setConfirmValues((v) => ({ ...v, [String(schedule.schedule_id)]: { amount: v[String(schedule.schedule_id)]?.amount ?? String(schedule.amount), date: value } }))} /><View style={styles.actions}><Button onPress={() => confirm(schedule)} disabled={busy}>Paid · confirm</Button><Button variant="quiet" onPress={() => skip(schedule)} disabled={busy}>Skip</Button></View></View> : null}
    </View>)}
    <View style={styles.form}><Label>Create a schedule</Label><Field label="Schedule name" value={name} onChangeText={setName} placeholder="Rent, phone plan…" /><Field label="Expected amount (RM)" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} /><Field label="Merchant (optional)" value={merchant} onChangeText={setMerchant} /><Label>Category</Label><View style={styles.picker}><Picker accessibilityLabel="Recurring schedule category" selectedValue={category} onValueChange={setCategory}>{categories.map((value) => <Picker.Item key={value} label={value} value={value} />)}</Picker></View><Label>Frequency</Label><View style={styles.picker}><Picker accessibilityLabel="Schedule frequency" selectedValue={cadence} onValueChange={(value) => setCadence(value)}><Picker.Item label="Every week" value="weekly" /><Picker.Item label="Every month" value="monthly" /></Picker></View><Field label="Next due date (YYYY-MM-DD)" value={nextDate} onChangeText={setNextDate} /><Field label="Time zone (confirm your phone’s time zone)" value={timezone} onChangeText={setTimezone} autoCapitalize="none" /><Button onPress={saveSchedule} disabled={busy}>{busy ? 'Saving…' : 'Save reminder schedule'}</Button></View>
  </Card>;
}

const styles = StyleSheet.create({ schedule: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.sm, gap: spacing.sm }, heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs }, flex: { flex: 1, gap: 4 }, name: { color: colors.navy, fontWeight: '900', fontSize: 16 }, due: { backgroundColor: colors.goldSoft, borderRadius: 14, padding: spacing.sm, gap: spacing.sm }, actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }, form: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.md, gap: spacing.sm }, picker: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, overflow: 'hidden' } });
