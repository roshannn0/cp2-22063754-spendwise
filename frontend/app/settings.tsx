import AsyncStorage from '@react-native-async-storage/async-storage';
import { Picker } from '@react-native-picker/picker';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Share, StyleSheet, Switch, View } from 'react-native';
import { Button } from '../src/components/Button';
import { Field } from '../src/components/Field';
import { Navigation } from '../src/components/Navigation';
import { Card, Header, Label, Muted, Screen } from '../src/components/Screen';
import { colors, spacing } from '../src/constants/theme';
import { api } from '../src/lib/api';
import { mondayStartInTimezone, notifyAttention, prepareNotifications, scheduleCatchUpReminder } from '../src/lib/notifications';
import type { AppState } from '../src/lib/types';

export default function Settings() {
  const router = useRouter();
  const [state, setState] = useState<AppState | null>(null);
  const [limit, setLimit] = useState('3');
  const [name, setName] = useState('');
  const [budgetAmount, setBudgetAmount] = useState('');
  const [budgetCadence, setBudgetCadence] = useState<'monthly' | 'weekly'>('monthly');
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kuala_Lumpur');
  const [catchUpReminder, setCatchUpReminder] = useState(false);
  const [reminderDay, setReminderDay] = useState(6);
  const [reminderTime, setReminderTime] = useState('18:00');

  async function load() {
    try {
      const next = await api.state();
      setState(next);
      setLimit(String(next.settings.notification_limit));
      setName(next.settings.display_name);
      setBudgetAmount(next.budget ? String(next.budget.monthly_limit) : '');
      setBudgetCadence(next.budget?.cadence ?? 'monthly');
      setTimezone(next.settings.timezone ?? 'Asia/Kuala_Lumpur');
      setCatchUpReminder(next.settings.catch_up_reminder_enabled ?? false);
      setReminderDay(next.settings.catch_up_reminder_day ?? 6);
      setReminderTime(`${String(next.settings.catch_up_reminder_hour ?? 18).padStart(2, '0')}:${String(next.settings.catch_up_reminder_minute ?? 0).padStart(2, '0')}`);
    } catch (e) {
      Alert.alert('Could not load settings', e instanceof Error ? e.message : 'Try again.');
    }
  }

  useEffect(() => { void (async () => { const cached = await api.cachedState(); if (cached) setState(cached); await load(); })(); }, []);

  if (!state) return <Screen><Header title="Settings" /></Screen>;

  async function save(patch: object): Promise<boolean> {
    try {
      const next = await api.settings(patch);
      setState((current) => current ? { ...current, settings: { ...current.settings, ...next } } : current);
      return true;
    } catch (e) {
      Alert.alert('Could not save setting', e instanceof Error ? e.message : 'Try again.');
      return false;
    }
  }

  async function changeNotificationSetting(value: boolean) {
    if (value) await prepareNotifications();
    if (!(await save({ notifications_enabled: value }))) return;
    let reviewed = false;
    if (value && catchUpReminder) {
      const activeTimezone = state?.settings.timezone ?? timezone;
      const start = mondayStartInTimezone(activeTimezone);
      try { const week = await api.getCatchUp(start); reviewed = Boolean(week.review && !week.review.needs_reconfirm && ['complete', 'no_spending'].includes(week.review.status)); } catch {}
    }
    await scheduleCatchUpReminder({ enabled: catchUpReminder, notificationsEnabled: value, weekday: reminderDay, hour: Number(reminderTime.slice(0, 2)) || 18, minute: Number(reminderTime.slice(3, 5)) || 0, timezone: state?.settings.timezone ?? timezone, reviewedThisWeek: reviewed });
  }

  async function saveBudget() {
    const amount = Number(budgetAmount);
    if (!amount || amount <= 0) {
      Alert.alert('Check your budget', 'Enter a budget amount greater than zero.');
      return;
    }
    try {
      await api.updateBudget({ monthly_limit: amount, cadence: budgetCadence });
      const next = await api.state();
      setState(next);
      setBudgetAmount(String(next.budget?.monthly_limit ?? amount));
      setBudgetCadence(next.budget?.cadence ?? budgetCadence);
      Alert.alert('Budget updated', `Your ${budgetCadence === 'weekly' ? 'weekly' : 'monthly'} budget is now active.`);
    } catch (e) {
      Alert.alert('Could not update budget', e instanceof Error ? e.message : 'Try again.');
    }
  }

  async function exportData() {
    try {
      const data = await api.exportData();
      await Share.share({ title: 'Spendwise data export', message: JSON.stringify(data, null, 2) });
    } catch (e) {
      Alert.alert('Export failed', e instanceof Error ? e.message : 'Try again.');
    }
  }

  async function deleteData() {
    const pending = await api.pendingCount();
    const note = pending ? ` This also removes ${pending} unsynced entr${pending === 1 ? 'y' : 'ies'} from this phone.` : '';
    Alert.alert('Delete this account’s data?', `This removes the server budget, transactions, and feedback.${note}`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete data', style: 'destructive', onPress: async () => { try { await api.deleteData(); await api.clearLocalAccount(); await AsyncStorage.removeItem('spendwise.onboarded'); router.replace('/onboarding'); } catch (error) { Alert.alert('Could not delete data', error instanceof Error ? error.message : 'Try again.'); } } },
    ]);
  }

  async function reset() {
    const next = await api.resetDemo();
    setState(next);
    setBudgetAmount(String(next.budget?.monthly_limit ?? ''));
    setBudgetCadence(next.budget?.cadence ?? 'monthly');
    Alert.alert('Demo reset', 'Synthetic demonstration entries have been restored for the active budget.');
  }

  async function signOut() {
    const pending = await api.pendingCount();
    const finish = async () => { await api.logout(); await AsyncStorage.removeItem('spendwise.onboarded'); router.replace('/auth'); };
    if (!pending) return finish();
    Alert.alert('Entries are waiting to sync', `${pending} saved entr${pending === 1 ? 'y is' : 'ies are'} on this phone. They will stay with this account if you sign out.`, [
      { text: 'Stay signed in', style: 'cancel' },
      { text: 'Sign out and keep entries', onPress: () => { void finish(); } },
    ]);
  }

  async function saveCatchUpReminder() {
    const match = /^(\d{2}):(\d{2})$/.exec(reminderTime);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return Alert.alert('Check the reminder time', 'Use 24-hour time, such as 18:30.');
    try {
      const next = await api.settings({ catch_up_reminder_enabled: catchUpReminder, catch_up_reminder_day: reminderDay, catch_up_reminder_hour: Number(match[1]), catch_up_reminder_minute: Number(match[2]), timezone });
      setState((current) => current ? { ...current, settings: { ...current.settings, ...next } } : current);
      const weekStart = mondayStartInTimezone(timezone);
      const week = await api.getCatchUp(weekStart);
      const reviewed = Boolean(week.review && !week.review.needs_reconfirm && ['complete', 'no_spending'].includes(week.review.status));
      const scheduled = await scheduleCatchUpReminder({ enabled: catchUpReminder, notificationsEnabled: state?.settings.notifications_enabled ?? false, weekday: reminderDay, hour: Number(match[1]), minute: Number(match[2]), timezone, reviewedThisWeek: reviewed });
      Alert.alert(catchUpReminder ? (scheduled ? 'Reminder saved' : 'Reminder not scheduled') : 'Reminder turned off', scheduled ? 'A single gentle reminder is set for your chosen day and time. The app will set another when you use it.' : catchUpReminder ? 'Check notification permission and your device settings.' : 'Weekly reminders are disabled.');
    } catch (error) { Alert.alert('Could not save reminder', error instanceof Error ? error.message : 'Try again.'); }
  }

  return <><Screen>
    <Header eyebrow="Control and transparency" title="Settings" subtitle="Understand what is stored, manage your active budget, and control alerts." />
    <Card tone="blue">
      <Label>Active budget</Label>
      <Muted>This budget repeats automatically each cycle. All graphs, forecasts, missions, and entries use this active budget period.</Muted>
      {state.budget ? <>
        <Field label="Budget amount (RM)" value={budgetAmount} onChangeText={setBudgetAmount} keyboardType="decimal-pad" />
        <Label>Budget repeats</Label>
        <View style={styles.picker}><Picker selectedValue={budgetCadence} onValueChange={(value) => setBudgetCadence(value)}><Picker.Item label="Every month" value="monthly" /><Picker.Item label="Every week" value="weekly" /></Picker></View>
        <Button variant="secondary" onPress={saveBudget}>Save budget</Button>
      </> : <Muted>Create a budget from onboarding before editing it here.</Muted>}
    </Card>
    <Card>
      <Label>Profile</Label>
      <Field label="Display name" value={name} onChangeText={setName} />
      <Button variant="secondary" onPress={() => save({ display_name: name })}>Save profile</Button>
      <Field label="Account time zone" value={timezone} onChangeText={setTimezone} autoCapitalize="none" />
      <Button variant="quiet" onPress={() => setTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kuala_Lumpur')}>Use this phone’s time zone</Button>
      <Button variant="secondary" onPress={() => save({ timezone })}>Save time zone</Button>
      <Button variant="quiet" onPress={signOut}>Log out</Button>
    </Card>
    <Card>
      <View style={styles.row}><View style={styles.flex}><Label>Real device notifications</Label><Muted>Uses Expo Notifications for local phone alerts. Detailed financial information stays inside the app.</Muted></View><Switch value={state.settings.notifications_enabled} onValueChange={changeNotificationSetting} trackColor={{ true: colors.blue }} /></View>
      <Field label="Maximum attention alerts per period" value={limit} onChangeText={setLimit} keyboardType="numeric" />
      <Button variant="secondary" onPress={() => save({ notification_limit: Number(limit) || 0 })}>Save notification limit</Button>
      <Button variant="quiet" onPress={() => notifyAttention('Spendwise test notification', 'This is a neutral local notification from your prototype.')}>Send test notification</Button>
    </Card>
    <Card>
      <View style={styles.row}><View style={styles.flex}><Label>Weekly catch-up reminder</Label><Muted>Optional local reminder. Completing a review moves the next reminder to the following week.</Muted></View><Switch accessibilityLabel="Enable weekly catch-up reminder" value={catchUpReminder} onValueChange={setCatchUpReminder} trackColor={{ true: colors.blue }} /></View>
      <Label>Reminder day</Label><View style={styles.picker}><Picker selectedValue={reminderDay} onValueChange={setReminderDay}>{['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day, index) => <Picker.Item key={day} label={day} value={index} />)}</Picker></View>
      <Field label="Local time (24-hour, HH:MM)" value={reminderTime} onChangeText={setReminderTime} placeholder="18:00" />
      <Muted>The reminder uses your account time zone: {timezone}</Muted>
      <Button variant="secondary" onPress={saveCatchUpReminder}>Save reminder preferences</Button>
    </Card>
    <Card>
      <Label>What the prototype stores</Label>
      <Muted>Manually entered budgets, transactions, preferences, forecast metadata, model version labels, and feedback responses. Synthetic development data is only used to make the demo immediately usable; it is not a bank feed.</Muted>
      <Muted>Offline entries, cached screens, favourites, schedules, and queued weekly reviews are stored in this app’s private phone storage, separated by account. They are not encrypted at rest; this prototype stores no password in that cache. Use only on a trusted test device and press Delete my data to clear the local account cache.</Muted>
      <Muted>Production use needs encrypted local storage and a formal privacy review.</Muted>
      <Button variant="secondary" onPress={exportData}>Export my data</Button>
    </Card>
    <Card tone="blue"><Label>Model transparency</Label><Muted>Spendwise can train a forecast after one current expense that is not marked one-off, two completed weeks or months with eligible expenses, and one usable training example from that history. Until then, it estimates future spending from your current pace.</Muted></Card>
    <Card>
      <Label>Data controls</Label>
      <Muted>Reset restores the seeded development-only records for the demo account. For a personal account, reset clears your local budget so you can start again.</Muted>
      <Button variant="quiet" onPress={reset}>Reset my budget</Button>
      <Button variant="danger" onPress={deleteData}>Delete my data</Button>
    </Card>
  </Screen><Navigation /></>;
}

const styles = StyleSheet.create({ row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, flex: { flex: 1, gap: 4 }, picker: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, overflow: 'hidden', marginVertical: spacing.xs } });
