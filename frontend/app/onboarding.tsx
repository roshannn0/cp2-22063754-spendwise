import AsyncStorage from '@react-native-async-storage/async-storage';
import { Picker } from '@react-native-picker/picker';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, StyleSheet, Switch, Text, View } from 'react-native';
import { Button } from '../src/components/Button';
import { Card, Header, Label, Muted, Screen } from '../src/components/Screen';
import { Field } from '../src/components/Field';
import { colors, spacing } from '../src/constants/theme';
import { api } from '../src/lib/api';
import { prepareNotifications } from '../src/lib/notifications';

export default function Onboarding() {
  const router = useRouter();
  const [name, setName] = useState('Demo Student');
  const [budget, setBudget] = useState('1700');
  const [budgetCadence, setBudgetCadence] = useState<'monthly' | 'weekly'>('monthly');
  const [cadence, setCadence] = useState('monthly');
  const [income, setIncome] = useState('2400');
  const [notifications, setNotifications] = useState(true);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const period = useMemo(() => { const now = new Date(); const localDate = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`; if (budgetCadence === 'weekly') { const start = new Date(now); start.setDate(now.getDate() - now.getDay() + 1); const end = new Date(start); end.setDate(start.getDate() + 6); return { period_start: localDate(start), period_end: localDate(end) }; } const start = new Date(now.getFullYear(), now.getMonth(), 1); const end = new Date(now.getFullYear(), now.getMonth() + 1, 0); return { period_start: localDate(start), period_end: localDate(end) }; }, [budgetCadence]);

  async function finish() {
    const limit = Number(budget);
    if (!limit || limit <= 0) return Alert.alert('Check your budget', 'Enter a monthly budget greater than zero.');
    if (!consent) return Alert.alert('Consent required', 'Please confirm that you understand how manually entered data is used.');
    const categories = Object.fromEntries(Object.entries({ Food: .2, Transport: .1, Housing: .35, Study: .1, Bills: .1, Health: .05, Other: .1 }).map(([category, share]) => [category, Number((limit * share).toFixed(2))]));
    setBusy(true);
    try {
      await api.createBudget({ ...period, cadence: budgetCadence, monthly_limit: limit, categories, income_cadence: cadence, income_amount: Number(income) || null, consent_given: true });
      await api.settings({ display_name: name || 'Demo Student', notifications_enabled: notifications, notification_limit: 3, consent_given: true });
      if (notifications) await prepareNotifications();
      await AsyncStorage.setItem('spendwise.onboarded', 'true');
      router.replace('/dashboard');
    } catch (error) { Alert.alert('Could not save your plan', error instanceof Error ? error.message : 'Please start the backend and try again.'); }
    finally { setBusy(false); }
  }

  return <Screen><Header eyebrow="Welcome to Spendwise" title="A calmer view of your budget" subtitle="Set a recurring monthly or weekly budget, log spending manually, and understand what the forecast is showing you." /><Card tone="blue"><Text style={styles.heroTitle}>Your data stays in your hands</Text><Muted>This prototype does not connect to bank accounts. You decide what to enter, what to review, and whether a suggestion is useful.</Muted></Card><Card><Field label="Your display name" value={name} onChangeText={setName} placeholder="Demo Student" /><Field label="Budget amount (RM)" value={budget} onChangeText={setBudget} keyboardType="decimal-pad" /><Label>Budget repeats</Label><View style={styles.picker}><Picker selectedValue={budgetCadence} onValueChange={(value) => setBudgetCadence(value)}><Picker.Item label="Every month" value="monthly" /><Picker.Item label="Every week" value="weekly" /></Picker></View><Muted>Your budget automatically follows this cycle until you change it in Settings.</Muted><Label>Income cadence</Label><View style={styles.picker}><Picker selectedValue={cadence} onValueChange={setCadence}><Picker.Item label="Monthly" value="monthly" /><Picker.Item label="Weekly" value="weekly" /><Picker.Item label="Irregular / skip" value="irregular" /></Picker></View>{cadence !== 'irregular' ? <Field label="Approximate income (RM)" value={income} onChangeText={setIncome} keyboardType="decimal-pad" /> : null}</Card><Card><View style={styles.row}><View style={styles.flex}><Label>Attention notifications</Label><Muted>Allow neutral reminders when the forecast or anomaly review needs attention.</Muted></View><Switch value={notifications} onValueChange={setNotifications} trackColor={{ true: colors.blue }} /></View><View style={styles.row}><View style={styles.flex}><Label>Consent and retention</Label><Muted>I understand that manually entered data is stored for this prototype and used for forecasts, explanations, and review feedback.</Muted></View><Switch value={consent} onValueChange={setConsent} trackColor={{ true: colors.green }} /></View></Card><Button onPress={finish} disabled={busy}>{busy ? 'Saving your plan…' : 'Create my demo budget'}</Button><Text style={styles.footer}>You can change the budget cycle or amount later in Settings.</Text></Screen>;
}

const styles = StyleSheet.create({ heroTitle: { color: colors.navy, fontSize: 20, fontWeight: '800' }, picker: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, overflow: 'hidden' }, row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, flex: { flex: 1, gap: 4 }, footer: { color: colors.muted, textAlign: 'center', fontSize: 12, marginBottom: spacing.lg } });
